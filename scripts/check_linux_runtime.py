"""Check an already prepared Linux environment with its own Python interpreter.

Run with /path/to/venv/bin/python -I -B scripts/check_linux_runtime.py
Use a trusted environment because the probes import installed code.
Package provenance and release qualification are outside this check.
"""
import argparse
import os
from pathlib import Path
import platform
import re
import struct
import subprocess
import sys


REQUIREMENTS = Path(__file__).resolve().parents[1] / 'requirements.txt'
METADATA = 'from importlib.metadata import version; import sys; print(version(sys.argv[1]))'
IMPORTS = {
    'rdkit': 'import rdkit; from rdkit import Chem, rdBase; print(rdBase.rdkitVersion)',
    'numpy': 'import numpy; print(numpy.__version__)',
    'Pillow': 'import PIL; from PIL import Image; print(PIL.__version__)',
}


def linux_pins(text):
    """Accept the repository's exact pins and simple sys_platform markers only."""
    names = {name.lower(): name for name in IMPORTS}
    pins = {}
    for number, raw in enumerate(text.splitlines(), 1):
        line = re.split(r'(?:^|\s)#', raw, maxsplit=1)[0].strip()
        if not line:
            continue
        requirement, separator, marker = line.partition(';')
        if separator:
            match = re.fullmatch(r"""sys_platform\s*(==|!=)\s*(['"])(linux|win32)\2""",
                                 marker.strip())
            if not match:
                raise ValueError(f'line {number}: unsupported platform marker')
            operator, _, target = match.groups()
            applies = target == 'linux' if operator == '==' else target != 'linux'
            if not applies:
                continue
        match = re.fullmatch(r'([\w.-]+)\s*==\s*([0-9]+\.[0-9]+\.[0-9]+)', requirement.strip())
        if not match or match[1].lower() not in names:
            raise ValueError(f'line {number}: unsupported Linux requirement or non-exact pin')
        name = names[match[1].lower()]
        if name in pins:
            raise ValueError(f'line {number}: duplicate Linux pin for {name}')
        pins[name] = match[2]
    missing = IMPORTS.keys() - pins.keys()
    if missing:
        raise ValueError('missing Linux pins for ' + ', '.join(sorted(missing)))
    return pins


def probe(arguments):
    """Keep the venv executable path intact, including when it is a symlink."""
    command = [sys.executable, '-I', '-B', *arguments]
    try:
        result = subprocess.run(
            command, stdin=subprocess.DEVNULL, capture_output=True, timeout=30,
            encoding='utf-8', errors='replace', check=False,
            env={**os.environ, 'PIP_CONFIG_FILE': os.devnull},
        )
    except subprocess.TimeoutExpired as error:
        raise RuntimeError(f'timed out after {error.timeout}s') from error
    except (OSError, subprocess.SubprocessError) as error:
        raise RuntimeError(f'could not run probe: {error}') from error
    if result.returncode != 0:
        # pip reports conflicts on stdout, while import errors usually use stderr.
        detail = ' '.join(stream.strip()[-300:] for stream in (result.stdout, result.stderr)
                          if stream and stream.strip())
        raise RuntimeError(f'exit {result.returncode}: {detail or "no diagnostic"!r}')
    value = (result.stdout or '').removesuffix('\n')
    if not value.strip():
        raise RuntimeError('exit 0 without a result')
    return value


def check_versions(pins, *, imports=False):
    gate = 'import' if imports else 'distribution'
    passed = True
    for name, expected in pins.items():
        if imports:
            arguments = ['-c', IMPORTS[name]]
            if name == 'rdkit':
                # Only the native release string zero-pads the month.
                year, month, patch = expected.split('.')
                expected = f'{year}.{month.zfill(2)}.{patch}'
        else:
            arguments = ['-c', METADATA, name]
        try:
            observed = probe(arguments)
        except RuntimeError as error:
            print(f'FAIL {gate} {name}: expected {expected!r}, {error}')
            passed = False
        else:
            ok = observed == expected
            print(f'{"PASS" if ok else "FAIL"} {gate} {name}: '
                  f'expected {expected!r}, observed {observed[:200]!r}')
            passed = passed and ok
    return passed


def main(argv=None):
    argparse.ArgumentParser(description=__doc__).parse_args(argv)
    machine = platform.machine()
    bits = struct.calcsize('P') * 8
    implementation = sys.implementation.name
    version = '.'.join(map(str, sys.version_info[:3]))
    observed = f'{sys.platform} {machine} {bits}-bit {implementation} {version}'
    print(f'Interpreter: {sys.executable}')
    if not sys.executable or not os.path.isabs(sys.executable):
        print(f'FAIL platform: no absolute interpreter path, observed {sys.executable!r}')
        print('SKIP distributions, imports and pip check: interpreter unavailable')
        return 1
    if (sys.platform != 'linux' or machine.lower() not in ('x86_64', 'amd64')
            or bits != 64 or implementation != 'cpython' or sys.version_info[:2] != (3, 12)):
        print(f'FAIL platform: expected Linux x86-64 CPython 3.12, observed {observed}')
        print('SKIP distributions, imports and pip check: unsupported interpreter')
        return 1
    print(f'PASS platform: {observed}')
    try:
        pins = linux_pins(REQUIREMENTS.read_text(encoding='utf-8'))
    except (OSError, ValueError) as error:
        print(f'FAIL distributions: cannot establish Linux pins from {REQUIREMENTS}: {error}')
        print('SKIP imports and pip check: invalid requirements')
        return 1

    distributions_ok = check_versions(pins)
    imports_ok = check_versions(pins, imports=True)
    try:
        result = probe(['-m', 'pip', '--isolated', '--disable-pip-version-check',
                        '--no-cache-dir', '--no-input', 'check'])
    except RuntimeError as error:
        print(f'FAIL pip check: {error}')
        return 1
    print(f'PASS pip check: {result[:500]!r}')
    return 0 if distributions_ok and imports_ok else 1


if __name__ == '__main__':
    raise SystemExit(main())
