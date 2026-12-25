"""Offline synthetic runtime observations. No package probe or pip process runs."""
from contextlib import redirect_stdout
import importlib.util
import io
import os
from pathlib import Path
import subprocess
from types import SimpleNamespace
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'check_linux_runtime.py'
spec = importlib.util.spec_from_file_location('check_linux_runtime', SCRIPT)
runtime = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runtime)


class LinuxRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.python = SimpleNamespace(
            executable='/synthetic env/bin/python', platform='linux',
            version_info=(3, 12, 14), implementation=SimpleNamespace(name='cpython'))
        self.enterContext(patch.object(runtime, 'sys', self.python))
        self.machine = self.enterContext(
            patch.object(runtime.platform, 'machine', return_value='x86_64'))
        self.pointer = self.enterContext(patch.object(runtime.struct, 'calcsize', return_value=8))
        self.enterContext(patch.object(subprocess, 'Popen', side_effect=AssertionError('real process')))
        self.run_mock = self.enterContext(patch.object(subprocess, 'run', side_effect=self.respond))
        self.metadata = {'rdkit': '2025.9.4', 'numpy': '2.3.5', 'Pillow': '13.0.0'}
        self.imports = {**self.metadata, 'rdkit': '2025.09.4'}
        self.pip = 'No broken requirements found.'

    def respond(self, command, **kwargs):
        args = command[3:]
        if args[:2] == ['-m', 'pip']:
            self.assertEqual(args[-1], 'check')
            response = self.pip
        elif args[:2] == ['-c', runtime.METADATA]:
            response = self.metadata[args[2]]
        else:
            probes = {code: name for name, code in runtime.IMPORTS.items()}
            response = self.imports[probes[args[1]]]
        if isinstance(response, Exception):
            raise response
        if isinstance(response, str):
            return subprocess.CompletedProcess(command, 0, response + '\n', '')
        return response

    def report(self, expected_exit=1):
        output = io.StringIO()
        with redirect_stdout(output):
            status = runtime.main([])
        self.assertEqual(status, expected_exit, output.getvalue())
        return output.getvalue()

    def test_complete_pass_uses_one_isolated_interpreter(self):
        report = self.report(expected_exit=0)
        self.assertIn('PASS platform', report)
        self.assertIn("PASS distribution rdkit: expected '2025.9.4'", report)
        self.assertIn("PASS import rdkit: expected '2025.09.4'", report)
        self.assertIn('PASS pip check', report)
        self.assertNotIn('FAIL', report)
        probes = []
        for call in self.run_mock.call_args_list:
            command, = call.args
            self.assertEqual(command[:3], [self.python.executable, '-I', '-B'])
            self.assertEqual(call.kwargs['stdin'], subprocess.DEVNULL)
            self.assertGreater(call.kwargs['timeout'], 0)
            self.assertFalse(call.kwargs.get('shell'))
            if command[3] == '-c':
                compile(command[4], '<synthetic probe>', 'exec')
                probes.append(command[3:])
            else:
                self.assertEqual(command[3:5], ['-m', 'pip'])
                self.assertIn('--isolated', command)
                self.assertIn('--disable-pip-version-check', command)
                self.assertIn('--no-cache-dir', command)
                self.assertEqual(call.kwargs['env']['PIP_CONFIG_FILE'], os.devnull)
        self.assertEqual(self.run_mock.call_count, 7)
        self.assertCountEqual(probes, [
            ['-c', runtime.METADATA, 'rdkit'], ['-c', runtime.METADATA, 'numpy'],
            ['-c', runtime.METADATA, 'Pillow'], ['-c', runtime.IMPORTS['rdkit']],
            ['-c', runtime.IMPORTS['numpy']], ['-c', runtime.IMPORTS['Pillow']],
        ])
        self.assertIn('from importlib.metadata import version', runtime.METADATA)
        self.assertIn('version(sys.argv[1])', runtime.METADATA)
        self.assertIn('from rdkit import Chem, rdBase', runtime.IMPORTS['rdkit'])
        self.assertIn('rdBase.rdkitVersion', runtime.IMPORTS['rdkit'])
        self.assertIn('import numpy', runtime.IMPORTS['numpy'])
        self.assertIn('import PIL', runtime.IMPORTS['Pillow'])

    def test_pip_success_does_not_override_dependency_failures(self):
        self.metadata['rdkit'] = subprocess.CompletedProcess([], 1, '', 'PackageNotFoundError: rdkit')
        self.imports['rdkit'] = subprocess.CompletedProcess([], 1, '', 'ModuleNotFoundError: rdkit')
        report = self.report()
        self.assertIn('FAIL distribution rdkit', report)
        self.assertIn('PackageNotFoundError', report)
        self.assertIn('FAIL import rdkit', report)
        self.assertIn('ModuleNotFoundError', report)
        self.assertIn('PASS pip check', report)

    def test_correct_metadata_does_not_mask_native_import_failure(self):
        self.imports['rdkit'] = subprocess.CompletedProcess(
            [], 1, '2025.09.4\n', 'ImportError: missing lib.so')
        report = self.report()
        self.assertIn('PASS distribution rdkit', report)
        self.assertIn('FAIL import rdkit', report)
        self.assertIn('missing lib.so', report)
        self.assertIn('PASS pip check', report)

    def test_missing_rdkit_and_wrong_pillow_are_both_reported(self):
        self.metadata['rdkit'] = subprocess.CompletedProcess([], 1, '', 'PackageNotFoundError')
        self.imports['rdkit'] = subprocess.CompletedProcess([], 1, '', 'ModuleNotFoundError')
        self.metadata['Pillow'] = self.imports['Pillow'] = '12.3.0'
        report = self.report()
        for gate in ('distribution', 'import'):
            self.assertIn(f'FAIL {gate} rdkit', report)
            self.assertIn(f'FAIL {gate} Pillow', report)
            self.assertIn(f'PASS {gate} numpy', report)
        self.assertIn("expected '13.0.0', observed '12.3.0'", report)
        self.assertIn('PASS pip check', report)

    def test_wrong_distribution_pins_even_when_imports_pass(self):
        for name, version in [('Pillow', '12.3.0'), ('numpy', '2.3.4'), ('rdkit', '2025.9.6'),
                              ('rdkit', '2025.09.4'), ('rdkit', '2025.9.4+local')]:
            with self.subTest(name=name, version=version), patch.dict(self.metadata, {name: version}):
                report = self.report()
                self.assertIn(f'FAIL distribution {name}', report)
                self.assertIn(f'observed {version!r}', report)
                self.assertIn(f'PASS import {name}', report)
                self.assertIn('PASS pip check', report)

    def test_import_versions_are_compared_exactly(self):
        for name, version in [('rdkit', '2025.9.4'), ('rdkit', '2025.09.4+local'),
                              ('rdkit', '2025.09.5'), ('numpy', '2.3.5 '), ('Pillow', '12.3.0')]:
            with self.subTest(name=name, version=version), patch.dict(self.imports, {name: version}):
                report = self.report()
                self.assertIn(f'FAIL import {name}', report)
                self.assertIn(f'observed {version!r}', report)

    def test_unavailable_probe_cannot_pass(self):
        for outcome, message in [(FileNotFoundError('missing interpreter'), 'missing interpreter'),
                                 (subprocess.TimeoutExpired(['probe'], 30), 'timed out'),
                                 ('', 'without a result')]:
            with self.subTest(outcome=outcome), patch.dict(self.metadata, {'numpy': outcome}):
                report = self.report()
                self.assertIn('FAIL distribution numpy', report)
                self.assertIn(message, report)
                self.assertIn('PASS pip check', report)

    def test_missing_failed_or_inconclusive_pip_check(self):
        for outcome, message in [
            (subprocess.CompletedProcess([], 1, '', 'No module named pip'), 'No module named pip'),
            (subprocess.CompletedProcess([], 1, 'dependency conflict', 'warning'), 'dependency conflict'),
            (FileNotFoundError('cannot start'), 'cannot start'),
            (subprocess.TimeoutExpired(['pip'], 30), 'timed out'),
            ('', 'without a result'),
        ]:
            with self.subTest(message=message):
                self.pip = outcome
                report = self.report()
                self.assertIn('FAIL pip check', report)
                self.assertIn(message, report)
                self.assertNotIn('FAIL import', report)
                self.assertNotIn('FAIL distribution', report)

    def test_platform_mismatch_stops_before_probes(self):
        for obj, attr, value in [
            (self.python, 'platform', 'win32'), (self.machine, 'return_value', 'aarch64'),
            (self.pointer, 'return_value', 4), (self.python.implementation, 'name', 'pypy'),
            (self.python, 'version_info', (3, 13, 0)), (self.python, 'executable', ''),
        ]:
            with self.subTest(attr=attr, value=value), patch.object(obj, attr, value):
                self.assertIn('FAIL platform', self.report())
                self.run_mock.assert_not_called()

    def test_pins_follow_linux_requirements_instead_of_a_second_version_list(self):
        with patch.object(runtime, 'REQUIREMENTS') as requirements:
            requirements.read_text.return_value = (
                '# Example change\nrdkit==2025.9.6+nivram.2; sys_platform == "win32"\n'
                "rdkit==2026.3.7; sys_platform != 'win32'\n"
                'numpy==2.4.0\npillow==13.1.0  # test pin\n')
            self.metadata = {'rdkit': '2026.3.7', 'numpy': '2.4.0', 'Pillow': '13.1.0'}
            self.imports = {**self.metadata, 'rdkit': '2026.03.7'}
            self.assertIn("expected '2026.03.7'", self.report(expected_exit=0))

    def test_unreadable_missing_ambiguous_or_unsupported_requirements(self):
        with patch.object(runtime, 'REQUIREMENTS') as requirements:
            requirements.read_text.side_effect = FileNotFoundError('requirements.txt missing')
            self.assertIn('requirements.txt missing', self.report())
            requirements.read_text.side_effect = None
            for line in ('', 'rdkit>=2025.9.4', 'rdkit==2025.9.4\nrdkit==2026.3.1',
                         'rdkit==2025.9.4; unknown == "yes"', 'rdkit==2025.9.4\nother==1.0.0'):
                with self.subTest(line=line):
                    requirements.read_text.return_value = 'numpy==2.3.5\nPillow==13.0.0\n' + line
                    self.assertIn('FAIL distributions', self.report())
            self.run_mock.assert_not_called()


if __name__ == '__main__':
    unittest.main()
