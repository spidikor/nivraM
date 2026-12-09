"""Optional PubChem retrieval and provider validation confined to one worker.

The application owns consent, single-flight admission and rate limiting. A
database name is exposed only with an exact supported structure match; this is
not independent validation of the provider's name-to-structure assignment.
"""
from __future__ import annotations

import copy
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import unicodedata
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import (HTTPRedirectHandler, HTTPSHandler, ProxyHandler,
                            Request, build_opener)

ENDPOINT = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/smiles/property/IUPACName,SMILES/JSON'
PROVIDER = 'PubChem (NCBI/NLM)'
MAX_SMILES = 16_384
MAX_INPUT = 65_536
MAX_OUTPUT = 131_072
MAX_WORKER_INPUT = 4_200_000
MAX_WORKER_OUTPUT = 300_000
MAX_RECORDS = 8
TIMEOUT_SECONDS = 15
MEMORY_BYTES = 1024 ** 3
CPU_SECONDS = 10.0
WARNINGS = (
    'PubChem may standardize the submitted structure. A different tautomer, charge, isotope, stereochemistry or fragment set is not accepted as a match.',
    'Atom maps are drawing annotations and are excluded from chemical-name identity matching; the drawing is never changed.',
    'A retrieved database IUPAC name is not independently validated as a preferred IUPAC name.',
)
ERRORS = {
    'not_found': 'not_found', 'service_unavailable': 'unavailable',
    'timeout': 'unavailable', 'network_unavailable': 'unavailable',
    'worker_unavailable': 'unavailable', 'ambiguous_records': 'ambiguous',
    'redirect_rejected': 'failed', 'invalid_response': 'failed',
    'response_limit': 'failed', 'invalid_input': 'failed', 'worker_failed': 'failed',
}


def _smiles(value):
    if (not isinstance(value, str) or not value or len(value) > MAX_SMILES
            or any(ord(c) < 33 or ord(c) > 126 for c in value)):
        raise ValueError('Unsupported SMILES value.')
    return value


def _record(value):
    if not isinstance(value, dict):
        raise ValueError('Invalid provider record.')
    cid, name = value.get('CID'), value.get('IUPACName')
    if (type(cid) is not int or not 0 < cid < 2 ** 63 or not isinstance(name, str)
            or not name or name != name.strip() or len(name.encode('utf-8')) > MAX_SMILES
            or any(unicodedata.category(c).startswith('C') for c in name)):
        raise ValueError('Invalid provider identity or name.')
    return {'CID': cid, 'IUPACName': name, 'SMILES': _smiles(value.get('SMILES'))}


def _error(code):
    return {'status': ERRORS[code], 'records': [], 'retrievedAt': None, 'errorCode': code}


def _sha256(value):
    return (isinstance(value, str) and len(value) == 64
            and all(c in '0123456789abcdef' for c in value))


def _record_digest(record):
    encoded = json.dumps(record, sort_keys=True, separators=(',', ':'),
                         ensure_ascii=True, allow_nan=False).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def _worker_limits(value):
    expected = {'installed': True, 'platform': 'windows', 'mechanism': 'job_object',
                'scope': 'current_worker_process', 'memory_bytes': MEMORY_BYTES,
                'cpu_user_time_100ns': int(CPU_SECONDS * 10_000_000),
                'cpu_seconds': CPU_SECONDS, 'active_process_limit': 1,
                'memory_metric': 'process_commit_bytes', 'cpu_metric': 'process_user_time',
                'kill_on_job_close': True, 'handle_inheritable': False,
                'assigned': True, 'verified': True, 'limit_flags': 0x210A}
    if not isinstance(value, dict) or value != expected:
        raise ValueError('Required PubChem worker limits were not verified.')
    if any(type(value[key]) is not bool for key in (
            'installed', 'kill_on_job_close', 'handle_inheritable', 'assigned', 'verified')):
        raise ValueError('Malformed PubChem worker limit receipt.')
    for key in ('memory_bytes', 'cpu_user_time_100ns', 'active_process_limit', 'limit_flags'):
        if type(value[key]) is not int:
            raise ValueError('Malformed numeric PubChem worker limit.')
    return dict(value)


def _match(value, *, graph_hash, response_digest, record_digest):
    if not isinstance(value, dict) or value.get('status') not in ('matched', 'mismatch', 'failed'):
        raise ValueError('Invalid worker comparison.')
    binding = value.get('binding')
    if (not isinstance(binding, dict)
            or binding != {'graphHash': graph_hash, 'responseDigest': response_digest,
                           'recordDigest': record_digest}):
        raise ValueError('Invalid worker comparison binding.')
    warnings = value.get('warnings')
    if (not isinstance(warnings, list) or len(warnings) > 4
            or any(not isinstance(item, str) or not item or len(item.encode('utf-8')) > 512
                   or any(unicodedata.category(c).startswith('C') for c in item)
                   for item in warnings)):
        raise ValueError('Invalid worker comparison warnings.')
    if value['status'] == 'failed':
        if set(value) != {'status', 'warnings', 'binding'}:
            raise ValueError('Invalid failed worker comparison.')
        return {'status': 'failed', 'warnings': list(warnings)}
    if (set(value) != {'status', 'returnedSmiles', 'comparison', 'warnings', 'binding'}
            or value['comparison'] != 'Full supported molecular graph, including stereo, isotopes, formal charge, radicals and fragments; atom maps excluded'):
        raise ValueError('Invalid successful worker comparison.')
    return {'status': value['status'], 'returnedSmiles': _smiles(value['returnedSmiles']),
            'comparison': value['comparison'], 'warnings': list(warnings)}


def _validated_submission(submission):
    if not isinstance(submission, dict) or set(submission) != {'graph', 'inputIdentity', 'disclosure'}:
        raise ValueError('Invalid prepared PubChem submission.')
    try:
        prepared = prepare_submission(submission['graph'], submission['inputIdentity']['documentRevision'])
    except (KeyError, TypeError) as error:
        raise ValueError('Invalid prepared PubChem submission.') from error
    if prepared != submission:
        raise ValueError('The prepared PubChem submission changed; review it again.')
    return prepared


def prepare_submission(graph, document_revision):
    """Prepare the exact disclosure locally; does not authorize or send it."""
    from .chemistry import graph_to_mol
    from .properties import input_identity
    snapshot = copy.deepcopy(graph)
    molecule = graph_to_mol(snapshot)
    if not molecule.GetNumAtoms():
        raise ValueError('Draw a structure before requesting a database name.')
    identity = input_identity(snapshot, molecule, document_revision)
    smiles = _smiles(identity['smiles'])
    if len(urlencode({'smiles': smiles}).encode('ascii')) > MAX_INPUT:
        raise ValueError('The submitted structure exceeds the provider request limit.')
    return {'graph': snapshot, 'inputIdentity': identity, 'disclosure': {
        'version': 1, 'provider': PROVIDER, 'endpoint': ENDPOINT,
        'purpose': 'Retrieve the PubChem IUPAC name and structure, then compare the returned structure locally.',
        'cost': 'PubChem provides this service free of charge; an internet connection is required.',
        'submittedSmiles': smiles, 'warnings': list(WARNINGS),
    }}


def _worker_payload(value, graph_hash):
    keys = {'status', 'records', 'retrievedAt', 'errorCode', 'graphHash',
            'responseDigest', 'limits'}
    if (not isinstance(value, dict) or set(value) != keys
            or value['graphHash'] != graph_hash or not _sha256(graph_hash)):
        raise ValueError('Invalid worker response.')
    limits = _worker_limits(value['limits'])
    if value['status'] != 'ok':
        code = value['errorCode']
        if not isinstance(code, str) or code not in ERRORS:
            raise ValueError('Invalid worker failure.')
        expected = {**_error(code), 'graphHash': graph_hash,
                    'responseDigest': None, 'limits': limits}
        if value != expected:
            raise ValueError('Invalid worker failure.')
        return value
    records = value['records']
    timestamp = value['retrievedAt']
    if (not isinstance(records, list) or not 1 <= len(records) <= MAX_RECORDS
            or value['errorCode'] is not None or not isinstance(timestamp, str)
            or len(timestamp) > 40 or not _sha256(value['responseDigest'])):
        raise ValueError('Invalid worker records.')
    parsed = datetime.fromisoformat(timestamp)
    if parsed.tzinfo is None or parsed.utcoffset().total_seconds() != 0:
        raise ValueError('Invalid retrieval timestamp.')
    checked = []
    for record in records:
        if not isinstance(record, dict) or set(record) != {'CID', 'IUPACName', 'SMILES', 'match'}:
            raise ValueError('Invalid compared provider record.')
        normalized = _record({key: record[key] for key in ('CID', 'IUPACName', 'SMILES')})
        checked.append({**normalized, 'match': _match(record['match'], graph_hash=graph_hash,
                        response_digest=value['responseDigest'],
                        record_digest=_record_digest(normalized))})
    return {**value, 'records': checked}


def _complete_worker_result(prepared, transport, limits):
    """Worker-only native comparison bound to the graph and raw response."""
    graph_hash = prepared['inputIdentity']['graphHash']
    limits = _worker_limits(limits)
    if not _sha256(graph_hash) or not isinstance(transport, dict):
        raise ValueError('Invalid PubChem worker binding.')
    if transport.get('status') != 'ok':
        code = transport.get('errorCode')
        if not isinstance(code, str) or code not in ERRORS or transport != _error(code):
            raise ValueError('Invalid provider failure.')
        return {**transport, 'graphHash': graph_hash,
                'responseDigest': None, 'limits': limits}
    if (set(transport) != {'status', 'records', 'retrievedAt', 'errorCode', 'responseDigest'}
            or not _sha256(transport['responseDigest']) or transport['errorCode'] is not None
            or not isinstance(transport['records'], list)
            or not 1 <= len(transport['records']) <= MAX_RECORDS):
        raise ValueError('Invalid provider result.')
    from .naming import validate_name_round_trip
    records = []
    for value in transport['records']:
        record = _record(value)
        try:
            comparison = validate_name_round_trip(copy.deepcopy(prepared['graph']), record['SMILES'])
        except Exception:
            comparison = {'status': 'failed', 'warnings': [
                'The returned structure could not be compared.']}
        comparison['binding'] = {'graphHash': graph_hash,
                                 'responseDigest': transport['responseDigest'],
                                 'recordDigest': _record_digest(record)}
        records.append({**record, 'match': comparison})
    return {**transport, 'records': records, 'graphHash': graph_hash, 'limits': limits}


def lookup_submission(submission, *, supervisor, cancellation_token):
    """Run transport and provider chemistry in one owned bounded worker."""
    from .worker_processes import WorkerCancelled, WorkerOutputLimit, WorkerProcessError
    supervisor.check_cancelled(cancellation_token)
    prepared = _validated_submission(submission)
    result = {'status': 'failed', 'provider': PROVIDER, 'inputIdentity': prepared['inputIdentity'],
              'name': None, 'nameKind': 'retrieved_database_iupac', 'preferredIUPACName': False,
              'records': [], 'warnings': list(WARNINGS), 'errorCode': None}
    if getattr(sys, 'frozen', False):
        worker = Path(sys.executable).with_name('nivram-worker.exe')
        if not worker.is_file():
            result.update(status='unavailable', errorCode='worker_unavailable')
            return result
        command = [str(worker), '--pubchem']
    else:
        command = [sys.executable, '-m', 'nivram.pubchem', '--worker']
    try:
        response = supervisor.run(command,
            input_text=json.dumps(prepared, ensure_ascii=True, allow_nan=False,
                                  separators=(',', ':')),
            timeout_seconds=TIMEOUT_SECONDS, cancellation_token=cancellation_token,
            max_input_bytes=MAX_WORKER_INPUT, max_stdout_bytes=MAX_WORKER_OUTPUT,
            max_stderr_bytes=1024)
        supervisor.check_cancelled(cancellation_token)
        if (response.returncode != 0 or not isinstance(response.stdout, str)
                or len(response.stdout.encode('utf-8')) > MAX_WORKER_OUTPUT):
            raise ValueError('Invalid worker output.')
        data = _worker_payload(json.loads(response.stdout), prepared['inputIdentity']['graphHash'])
    except WorkerCancelled:
        raise
    except subprocess.TimeoutExpired:
        result.update(status='unavailable', errorCode='timeout')
        return result
    except (OSError, ValueError, TypeError, RecursionError, WorkerOutputLimit, WorkerProcessError):
        result.update(status='failed', errorCode='worker_failed')
        return result
    if data['status'] != 'ok':
        result.update(status=data['status'], errorCode=data['errorCode'])
        return result
    for record in data['records']:
        supervisor.check_cancelled(cancellation_token)
        result['records'].append({
            'CID': record['CID'], 'retrievedAt': data['retrievedAt'],
            'submittedSmiles': prepared['disclosure']['submittedSmiles'],
            'returnedSmiles': record['SMILES'], 'returnedName': record['IUPACName'],
            'match': record['match'],
        })
    supervisor.check_cancelled(cancellation_token)
    if len(result['records']) != 1:
        result.update(status='ambiguous', errorCode='ambiguous_records')
    else:
        result['status'] = result['records'][0]['match']['status']
        if result['status'] == 'matched':
            result['name'] = result['records'][0]['returnedName']
        elif result['status'] == 'failed':
            result['errorCode'] = 'invalid_response'
    return result


class _RedirectRejected(ValueError):
    pass


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        try:
            fp.close()
        finally:
            raise _RedirectRejected('Provider redirects are disabled.')


def _make_opener():
    # No ambient proxy credentials, cookies, authentication handlers or redirects.
    return build_opener(ProxyHandler({}), _NoRedirect(), HTTPSHandler(context=ssl.create_default_context()))


def _request_smiles(smiles):
    """Worker-only fixed HTTPS request, no retries/polling and no body logging."""
    try:
        encoded = urlencode({'smiles': _smiles(smiles)}).encode('ascii')
        if len(encoded) > MAX_INPUT:
            return _error('invalid_input')
        request = Request(ENDPOINT, data=encoded, method='POST', headers={
            'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json',
            'User-Agent': 'nivraM optional PubChem lookup',
        })
        with _make_opener().open(request, timeout=10) as response:
            if response.geturl() != ENDPOINT or 300 <= response.status < 400:
                return _error('redirect_rejected')
            if response.status == 404:
                return _error('not_found')
            if response.status in (202, 429) or response.status >= 500:
                return _error('service_unavailable')
            if response.status != 200:
                return _error('invalid_response')
            raw = response.read(MAX_OUTPUT + 1)
        if len(raw) > MAX_OUTPUT:
            return _error('response_limit')
        value = json.loads(raw)
        records = value['PropertyTable']['Properties']
        if not isinstance(records, list):
            return _error('invalid_response')
        if not records:
            return _error('not_found')
        if len(records) > MAX_RECORDS:
            return _error('ambiguous_records')
        return {'status': 'ok', 'records': [_record(record) for record in records],
                'retrievedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
                'errorCode': None, 'responseDigest': hashlib.sha256(raw).hexdigest()}
    except HTTPError as error:
        code = error.code
        error.close()
        return _error('not_found' if code == 404 else 'service_unavailable' if code == 429 or code >= 500
                      else 'redirect_rejected' if 300 <= code < 400 else 'invalid_response')
    except _RedirectRejected:
        return _error('redirect_rejected')
    except (TimeoutError, socket.timeout):
        return _error('timeout')
    except (URLError, OSError):
        return _error('network_unavailable')
    except (ValueError, TypeError, KeyError, UnicodeError, RecursionError):
        return _error('invalid_response')


def worker_main():
    """Retrieve and compare provider chemistry inside the bounded process."""
    from .worker_resource_limits import install_worker_limits, ResourceLimitsUnavailable
    code = 0
    try:
        limits = _worker_limits(install_worker_limits(
            memory_bytes=MEMORY_BYTES, cpu_seconds=CPU_SECONDS))
    except (ResourceLimitsUnavailable, ValueError):
        result, code = _error('worker_unavailable'), 1
    else:
        try:
            raw = sys.stdin.buffer.read(MAX_WORKER_INPUT + 1)
            if len(raw) > MAX_WORKER_INPUT:
                raise ValueError('Input limit.')
            value = json.loads(raw)
            prepared = _validated_submission(value)
        except Exception:
            result, code = _error('invalid_input'), 1
        else:
            try:
                transport = _request_smiles(prepared['disclosure']['submittedSmiles'])
                result = _complete_worker_result(prepared, transport, limits)
            except Exception:
                result, code = _error('worker_failed'), 1
    encoded = json.dumps(result, ensure_ascii=True, allow_nan=False)
    if len(encoded.encode('utf-8')) > MAX_WORKER_OUTPUT:
        encoded, code = json.dumps(_error('response_limit')), 1
    sys.stdout.write(encoded)
    return code


if __name__ == '__main__':
    raise SystemExit(worker_main() if sys.argv[1:] == ['--worker'] else 2)
