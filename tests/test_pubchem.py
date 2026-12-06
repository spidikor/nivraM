import copy
import hashlib
import io
import json
import socket
import subprocess
import unittest
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs

from nivram import pubchem
from nivram.chemistry import import_structure
from nivram.worker_processes import CancellationToken, WorkerCancelled, WorkerOutputLimit
from nivram.worker_resource_limits import ResourceLimitsUnavailable


def provider_body(smiles='CCO', name='ethanol', cid=702):
    return json.dumps({'PropertyTable': {'Properties': [
        {'CID': cid, 'SMILES': smiles, 'IUPACName': name}]}}).encode()


def worker_result(smiles='CCO', name='ethanol', cid=702, response_digest=None):
    return {'status': 'ok', 'records': [{'CID': cid, 'SMILES': smiles, 'IUPACName': name}],
            'retrievedAt': '2026-09-21T12:00:00+00:00', 'errorCode': None,
            'responseDigest': response_digest or hashlib.sha256(
                provider_body(smiles, name, cid)).hexdigest()}


def worker_limits():
    return {'installed': True, 'platform': 'windows', 'mechanism': 'job_object',
            'scope': 'current_worker_process', 'memory_bytes': pubchem.MEMORY_BYTES,
            'cpu_user_time_100ns': int(pubchem.CPU_SECONDS * 10_000_000),
            'cpu_seconds': pubchem.CPU_SECONDS, 'active_process_limit': 1,
            'memory_metric': 'process_commit_bytes', 'cpu_metric': 'process_user_time',
            'kill_on_job_close': True, 'handle_inheritable': False,
            'assigned': True, 'verified': True, 'limit_flags': 0x210A}


def completed_worker_result(submission, data=None):
    return pubchem._complete_worker_result(
        copy.deepcopy(submission), copy.deepcopy(data or worker_result()), worker_limits())


class Response:
    def __init__(self, raw, *, status=200, url=None):
        self.raw, self.status, self.url = raw, status, url or pubchem.ENDPOINT
        self.read_sizes, self.closed = [], False

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.closed = True

    def geturl(self):
        return self.url

    def read(self, limit):
        self.read_sizes.append(limit)
        return self.raw[:limit]


class PubChemTests(unittest.TestCase):
    def setUp(self):
        self.guards = ExitStack()
        self.addCleanup(self.guards.close)
        self.guards.enter_context(patch.object(socket, 'socket', side_effect=AssertionError('No network in tests')))
        self.guards.enter_context(patch.object(subprocess, 'Popen', side_effect=AssertionError('No child in tests')))
        self.guards.enter_context(patch(
            'nivram.worker_resource_limits.install_worker_limits', return_value=worker_limits()))

    def submission(self, smiles='CCO'):
        return pubchem.prepare_submission(import_structure(smiles), 17)

    def lookup(self, original='CCO', returned='CCO', *, data=None, side_effect=None):
        submission = self.submission(original)
        runner = Mock()
        runner.run.side_effect = side_effect
        runner.run.return_value = SimpleNamespace(returncode=0, stdout=json.dumps(
            completed_worker_result(submission, worker_result(returned) if data is None else data)),
            stderr='')
        before = copy.deepcopy(submission)
        result = pubchem.lookup_submission(submission, supervisor=runner, cancellation_token=CancellationToken())
        self.assertEqual(submission, before)
        return result, runner

    def test_prepare_is_local_exact_disclosure_and_detached(self):
        graph = import_structure('C[C@H](O)F')
        before = copy.deepcopy(graph)
        with patch.object(pubchem, '_request_smiles', side_effect=AssertionError('Must remain local')):
            prepared = pubchem.prepare_submission(graph, 'revision-4')
        self.assertEqual(graph, before)
        self.assertIsNot(graph, prepared['graph'])
        self.assertEqual(prepared['disclosure']['submittedSmiles'], prepared['inputIdentity']['smiles'])
        self.assertEqual(prepared['disclosure']['endpoint'], pubchem.ENDPOINT)
        self.assertEqual(prepared['inputIdentity']['documentRevision'], 'revision-4')
        self.assertIn('free of charge', prepared['disclosure']['cost'])
        self.assertTrue(any('standardiz' in x.lower() for x in prepared['disclosure']['warnings']))

    def test_empty_graph_rejected_locally(self):
        with self.assertRaises(ValueError):
            pubchem.prepare_submission({'atoms': [], 'bonds': []}, 1)

    def test_lookup_worker_gets_exact_submission_and_limits(self):
        result, runner = self.lookup()
        self.assertEqual(result['status'], 'matched')
        self.assertEqual(result['name'], 'ethanol')
        self.assertEqual(result['nameKind'], 'retrieved_database_iupac')
        self.assertIs(result['preferredIUPACName'], False)
        args, kw = runner.run.call_args
        self.assertEqual(args[0][-3:], ['-m', 'nivram.pubchem', '--worker'])
        worker_input = json.loads(kw['input_text'])
        self.assertEqual(worker_input['disclosure']['submittedSmiles'], 'CCO')
        self.assertEqual(worker_input['inputIdentity']['graphHash'], result['inputIdentity']['graphHash'])
        self.assertEqual(worker_input['graph'], self.submission()['graph'])
        self.assertLessEqual(kw['timeout_seconds'], 20)
        self.assertLessEqual(kw['max_input_bytes'], 4_200_000)
        self.assertLessEqual(kw['max_stdout_bytes'], 300_000)
        self.assertEqual(runner.run.call_count, 1)
        record = result['records'][0]
        self.assertEqual((record['CID'], record['submittedSmiles'], record['returnedSmiles']), (702, 'CCO', 'CCO'))
        self.assertEqual(record['retrievedAt'], '2026-09-21T12:00:00+00:00')

    def test_supported_identity_dimensions_must_match(self):
        for original, returned in [('F/C=C/F', 'F/C=C\\F'), ('C[C@H](O)F', 'C[C@@H](O)F'),
                                   ('C[C@H](O)F', 'CC(O)F'), ('[13CH3]CO', 'CCO'),
                                   ('C[NH3+]', 'CN'), ('CC=O', 'C=CO'), ('CCO.O', 'CCO'),
                                   ('[CH3]', 'C')]:
            with self.subTest(original=original):
                result, _ = self.lookup(original, returned)
                self.assertEqual(result['status'], 'mismatch')
                self.assertIsNone(result['name'])

    def test_fragment_order_matches_without_dropping_fragments(self):
        result, _ = self.lookup('[Na+].[Cl-]', '[Cl-].[Na+]')
        self.assertEqual(result['status'], 'matched')

    def test_maps_remain_annotation_and_are_disclosed(self):
        result, _ = self.lookup('[CH3:7]CO', 'CCO')
        self.assertEqual(result['status'], 'matched')
        self.assertTrue(any('map' in x.lower() for x in result['records'][0]['match']['warnings']))
        self.assertIn(':7', result['inputIdentity']['smiles'])

    def test_ambiguous_records_never_promote_name(self):
        data = worker_result()
        data['records'].append({'CID': 123, 'SMILES': 'CO', 'IUPACName': 'methanol'})
        result, _ = self.lookup(data=data)
        self.assertEqual(result['status'], 'ambiguous')
        self.assertIsNone(result['name'])

    def test_invalid_returned_chemistry_cannot_match(self):
        result, _ = self.lookup(returned='not-a-SMILES')
        self.assertEqual(result['status'], 'failed')
        self.assertIsNone(result['name'])

    def test_parent_never_parses_provider_smiles(self):
        submission = self.submission()
        payload = completed_worker_result(submission)
        runner = Mock()
        runner.run.return_value = SimpleNamespace(returncode=0, stdout=json.dumps(payload), stderr='')
        with patch('nivram.naming.validate_name_round_trip',
                   side_effect=AssertionError('Provider chemistry must remain in the worker')):
            result = pubchem.lookup_submission(
                submission, supervisor=runner, cancellation_token=CancellationToken())
        self.assertEqual(result['status'], 'matched')
        self.assertEqual(result['name'], 'ethanol')

    def test_worker_comparison_bindings_are_required(self):
        submission = self.submission()
        for field, replacement in (('graphHash', '0' * 64),
                                   ('responseDigest', '1' * 64),
                                   ('recordDigest', '2' * 64)):
            payload = completed_worker_result(submission)
            if field == 'graphHash':
                payload[field] = replacement
            else:
                payload['records'][0]['match']['binding'][field] = replacement
            runner = Mock()
            runner.run.return_value = SimpleNamespace(
                returncode=0, stdout=json.dumps(payload), stderr='')
            with self.subTest(field=field):
                result = pubchem.lookup_submission(
                    submission, supervisor=runner, cancellation_token=CancellationToken())
                self.assertEqual(result['status'], 'failed')
                self.assertIsNone(result['name'])

    def test_parent_requires_verified_worker_quotas(self):
        submission = self.submission()
        payload = completed_worker_result(submission)
        payload['limits']['memory_bytes'] -= 1
        runner = Mock()
        runner.run.return_value = SimpleNamespace(
            returncode=0, stdout=json.dumps(payload), stderr='')
        result = pubchem.lookup_submission(
            submission, supervisor=runner, cancellation_token=CancellationToken())
        self.assertEqual(result['status'], 'failed')
        self.assertIsNone(result['name'])

    def test_submission_disclosure_tamper_rejected_before_worker(self):
        prepared = self.submission()
        prepared['disclosure']['submittedSmiles'] = 'CO'
        runner = Mock()
        with self.assertRaises(ValueError):
            pubchem.lookup_submission(prepared, supervisor=runner, cancellation_token=CancellationToken())
        runner.run.assert_not_called()

    def test_cancel_propagates_and_is_checked_after_worker(self):
        for when in ('before', 'after'):
            runner = Mock()
            runner.run.return_value = SimpleNamespace(returncode=0, stdout=json.dumps(worker_result()), stderr='')
            runner.check_cancelled.side_effect = [WorkerCancelled('cancel')] if when == 'before' else [None, WorkerCancelled('cancel')]
            with self.subTest(when=when), self.assertRaises(WorkerCancelled):
                pubchem.lookup_submission(self.submission(), supervisor=runner, cancellation_token=CancellationToken())
            self.assertEqual(runner.run.call_count, 0 if when == 'before' else 1)

    def test_timeout_and_output_failure_never_leak_exception_or_retry(self):
        for error in (subprocess.TimeoutExpired(['PRIVATE-COMMAND'], 15, output='PRIVATE-SMILES'),
                      WorkerOutputLimit('PRIVATE-SMILES'), OSError('PRIVATE-PATH')):
            with self.subTest(error=type(error).__name__):
                result, runner = self.lookup(side_effect=error)
                self.assertIn(result['status'], ('unavailable', 'failed'))
                self.assertIsNone(result['name'])
                self.assertNotIn('PRIVATE', json.dumps(result))
                self.assertEqual(runner.run.call_count, 1)

    def test_untrusted_worker_output_is_bounded_and_not_echoed(self):
        for output in ('PRIVATE' * 25000, 'PRIVATE-invalid-json', json.dumps({'status': 'PRIVATE'})):
            runner = Mock()
            runner.run.return_value = SimpleNamespace(returncode=0, stdout=output, stderr='PRIVATE-STDERR')
            result = pubchem.lookup_submission(self.submission(), supervisor=runner, cancellation_token=CancellationToken())
            self.assertEqual(result['status'], 'failed')
            self.assertNotIn('PRIVATE', json.dumps(result))

    def request(self, response=None, error=None):
        opener = Mock()
        opener.open.side_effect = error
        opener.open.return_value = response or Response(provider_body())
        with patch.object(pubchem, '_make_opener', return_value=opener):
            result = pubchem._request_smiles('CCO')
        return result, opener

    def test_fixed_https_post_exact_form_and_bounded_read(self):
        response = Response(provider_body())
        result, opener = self.request(response)
        self.assertEqual(result['status'], 'ok')
        req = opener.open.call_args.args[0]
        self.assertEqual(req.full_url, pubchem.ENDPOINT)
        self.assertEqual(req.get_method(), 'POST')
        self.assertEqual(parse_qs(req.data.decode()), {'smiles': ['CCO']})
        self.assertNotIn('Cookie', req.headers)
        self.assertNotIn('Authorization', req.headers)
        self.assertEqual(opener.open.call_count, 1)
        self.assertLessEqual(opener.open.call_args.kwargs['timeout'], 15)
        self.assertEqual(response.read_sizes, [131073])
        self.assertEqual(result['responseDigest'], hashlib.sha256(response.raw).hexdigest())
        self.assertTrue(response.closed)

    def test_redirect_handler_forbids_following(self):
        response_stream = io.BytesIO(b'PRIVATE-redirect-body')
        with self.assertRaises(pubchem._RedirectRejected):
            pubchem._NoRedirect().redirect_request(None, response_stream, 302, 'PRIVATE', {}, 'https://other.test/')
        self.assertTrue(response_stream.closed)

    def test_transport_uses_default_tls_without_ambient_proxy_or_cookie_handlers(self):
        context = object()
        with patch.object(pubchem.ssl, 'create_default_context', return_value=context) as tls, \
                patch.object(pubchem, 'build_opener', return_value='opener') as build:
            self.assertEqual(pubchem._make_opener(), 'opener')
        tls.assert_called_once_with()
        handlers = build.call_args.args
        self.assertEqual(len(handlers), 3)
        self.assertEqual(handlers[0].proxies, {})
        self.assertIsInstance(handlers[1], pubchem._NoRedirect)
        self.assertIs(handlers[2]._context, context)

    def test_timeout_tls_failure_and_unavailable_responses_are_private(self):
        for error in (TimeoutError('PRIVATE'), URLError('PRIVATE'), pubchem.ssl.SSLError('PRIVATE')):
            result, opener = self.request(error=error)
            self.assertEqual(result['status'], 'unavailable')
            self.assertNotIn('PRIVATE', json.dumps(result))
            self.assertEqual(opener.open.call_count, 1)

    def test_empty_many_records_and_untrusted_timestamp(self):
        for records, expected in ([], 'not_found'), ([{'CID': i + 1, 'SMILES': 'CCO', 'IUPACName': 'ethanol'} for i in range(9)], 'ambiguous'):
            result, _ = self.request(Response(json.dumps({'PropertyTable': {'Properties': records}}).encode()))
            self.assertEqual(result['status'], expected)
        for timestamp in ('PRIVATE', '2026-09-21T12:00:00', '2026-09-21T12:00:00+06:00'):
            data = worker_result()
            data['retrievedAt'] = timestamp
            result, _ = self.lookup(data=data)
            self.assertEqual(result['status'], 'failed')
            self.assertNotIn('PRIVATE', json.dumps(result))

    def test_frozen_worker_uses_explicit_packaged_route_or_reports_unavailable(self):
        submission = self.submission()
        runner = Mock()
        runner.run.return_value = SimpleNamespace(
            returncode=0, stdout=json.dumps(completed_worker_result(submission)), stderr='')
        with patch.object(pubchem.sys, 'frozen', True, create=True), \
                patch.object(pubchem.sys, 'executable', 'C:/synthetic/nivraM.exe'), \
                patch.object(pubchem.Path, 'is_file', return_value=True):
            result = pubchem.lookup_submission(
                submission, supervisor=runner, cancellation_token=CancellationToken())
        self.assertEqual(result['status'], 'matched')
        self.assertEqual(runner.run.call_args.args[0], ['C:\\synthetic\\nivram-worker.exe', '--pubchem'])
        runner.reset_mock()
        with patch.object(pubchem.sys, 'frozen', True, create=True), patch.object(pubchem.Path, 'is_file', return_value=False):
            result = pubchem.lookup_submission(self.submission(), supervisor=runner, cancellation_token=CancellationToken())
        self.assertEqual(result['status'], 'unavailable')
        runner.run.assert_not_called()

    def test_url_change_202_oversize_and_invalid_body_never_accepted(self):
        for response in (Response(provider_body(), url='https://other.test/'),
                         Response(provider_body(), status=202), Response(b'x' * 131073),
                         Response(b'PRIVATE HTML'), Response(b'[]')):
            with self.subTest(status=response.status, size=len(response.raw)):
                result, opener = self.request(response)
                self.assertNotEqual(result['status'], 'ok')
                self.assertNotIn('PRIVATE', json.dumps(result))
                self.assertTrue(response.closed)
                self.assertEqual(opener.open.call_count, 1)

    def test_http_errors_have_fixed_status_without_body_read_or_retry(self):
        for status, expected in [(404, 'not_found'), (429, 'unavailable'), (503, 'unavailable'), (400, 'failed'), (302, 'failed')]:
            body = io.BytesIO(b'PRIVATE-provider-error')
            error = HTTPError(pubchem.ENDPOINT, status, 'PRIVATE', {}, body)
            with self.subTest(status=status):
                result, opener = self.request(error=error)
                self.assertEqual(result['status'], expected)
                self.assertNotIn('PRIVATE', json.dumps(result))
                self.assertTrue(body.closed)
                self.assertEqual(opener.open.call_count, 1)

    def test_malformed_records_rejected(self):
        for value in (True, 0, -1, '702', None):
            result, _ = self.request(Response(provider_body(cid=value)))
            self.assertEqual(result['status'], 'failed')
        for name in ('', ' ', 'bad\nname', 'x' * 16385, {'nested': 'private'}):
            result, _ = self.request(Response(provider_body(name=name)))
            self.assertEqual(result['status'], 'failed')
        for smiles in ('', 'CCO hidden-name', 'x' * 16385, {'nested': 'private'}):
            result, _ = self.request(Response(provider_body(smiles=smiles)))
            self.assertEqual(result['status'], 'failed')

    def test_worker_rejects_nested_empty_oversized_or_extra_inputs_without_request(self):
        prepared = self.submission()
        extra = copy.deepcopy(prepared)
        extra['endpoint'] = 'https://other.test/'
        changed = copy.deepcopy(prepared)
        changed['inputIdentity']['smiles'] = 'CO'
        for payload in ({'smiles': {}}, extra, changed, []):
            stdin = SimpleNamespace(buffer=io.BytesIO(json.dumps(payload).encode()))
            stdout = io.StringIO()
            with patch.object(pubchem.sys, 'stdin', stdin), patch.object(pubchem.sys, 'stdout', stdout), \
                    patch.object(pubchem, '_request_smiles') as request:
                self.assertNotEqual(pubchem.worker_main(), 0)
            request.assert_not_called()
            self.assertEqual(json.loads(stdout.getvalue())['status'], 'failed')

    def test_worker_fails_closed_before_input_when_quotas_are_unavailable(self):
        stdin = SimpleNamespace(buffer=Mock())
        stdin.buffer.read.side_effect = AssertionError('Unbounded worker read its input')
        with patch('nivram.worker_resource_limits.install_worker_limits',
                   side_effect=ResourceLimitsUnavailable()), \
                patch.object(pubchem.sys, 'stdin', stdin), \
                patch.object(pubchem.sys, 'stdout', io.StringIO()) as out, \
                patch.object(pubchem, '_request_smiles') as request:
            self.assertNotEqual(pubchem.worker_main(), 0)
        stdin.buffer.read.assert_not_called()
        request.assert_not_called()
        self.assertEqual(json.loads(out.getvalue())['errorCode'], 'worker_unavailable')

    def test_worker_sends_only_valid_smiles_and_fixed_json(self):
        prepared = self.submission()
        encoded = json.dumps(prepared).encode()
        with patch.object(pubchem.sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(encoded))), \
                patch.object(pubchem.sys, 'stdout', io.StringIO()) as out, \
                patch.object(pubchem, '_request_smiles', return_value=worker_result()) as request:
            self.assertEqual(pubchem.worker_main(), 0)
        request.assert_called_once_with('CCO')
        result = json.loads(out.getvalue())
        self.assertEqual(result, completed_worker_result(prepared))
        self.assertEqual(result['records'][0]['match']['binding']['graphHash'],
                         prepared['inputIdentity']['graphHash'])


if __name__ == '__main__':
    unittest.main()
