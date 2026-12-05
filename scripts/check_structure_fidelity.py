"""Check completeness and exact arithmetic of independently verified 2D evidence.

This is a necessary evidence check. It cannot authenticate observations, approve
reference chemistry, run the frozen comparator or authorize qualification.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

CASES = 723
SURFACES = ('app-canvas', 'svg-export', 'png-export')
# NEVER round, average, or lower this per-case, per-surface minimum.
MIN_MATCHED, DENOMINATOR = 1999, 2000  # 99.95%
COMPARATOR = 'ac6b4885250849242e111a41a96806072b9cdfc54474d748516c4f9923ef3457'


def meets_threshold(matched, union):
    return (type(matched) is int and type(union) is int and 0 < union
            and 0 <= matched <= union and matched * DENOMINATOR >= union * MIN_MATCHED)


def digest(value):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value) is not None


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('Duplicate JSON field')
    return result


def check(inventory, evidence, build_sha256):
    if not digest(build_sha256) or evidence.get('build_sha256') != build_sha256:
        raise ValueError('Missing or different exact build')
    if evidence.get('comparator_sha256') != COMPARATOR:
        raise ValueError('Different or unidentified comparator')
    expected = {row['case_id']: row['source_sha256'] for row in inventory['cases']}
    if (len(expected) != CASES or len(inventory['cases']) != CASES or
            any(not key or not digest(value) for key, value in expected.items())):
        raise ValueError('Incomplete or duplicate reference inventory')
    rows = evidence['cases']
    if not isinstance(rows, dict) or rows.keys() != expected.keys():
        raise ValueError('Require every original case exactly once')
    for key, source in expected.items():
        row = rows[key]
        if row['source_sha256'] != source:
            raise ValueError(f'{key} source mismatch')
        # External checks must be complete for this build. A score cannot waive them.
        for field in ('reference_graph', 'editable_readback', 'input_decode',
                      'reference_bounds_and_edge_ink', 'region_ownership', 'fixed_scale'):
            if row[field]['passed'] is not True or not digest(row[field]['receipt_sha256']):
                raise ValueError(f'{key} missing verified {field}')
        surfaces = row['surfaces']
        if not isinstance(surfaces, dict) or set(surfaces) != set(SURFACES):
            raise ValueError(f'{key} requires all three surfaces')
        for name in SURFACES:
            obs = surfaces[name]
            if (obs.get('build_sha256') != build_sha256 or
                    not digest(obs.get('capture_sha256')) or
                    not digest(obs.get('comparison_sha256')) or
                    not meets_threshold(obs.get('matched'), obs.get('union'))):
                raise ValueError(f'{key} {name} lacks qualifying evidence')
    return len(rows) * len(SURFACES)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('inventory', type=Path)
    parser.add_argument('evidence', type=Path)
    parser.add_argument('--inventory-sha256', required=True)
    parser.add_argument('--build-sha256', required=True)
    args = parser.parse_args()
    try:
        raw = args.inventory.read_bytes()
        if hashlib.sha256(raw).hexdigest() != args.inventory_sha256:
            raise ValueError('Reference inventory digest mismatch')
        inventory = json.loads(raw, object_pairs_hook=unique_fields)
        evidence = json.loads(args.evidence.read_bytes(), object_pairs_hook=unique_fields)
        count = check(inventory, evidence, args.build_sha256)
    except (OSError, KeyError, TypeError, ValueError, AttributeError) as exc:
        print(f'BLOCKED — {exc}', file=sys.stderr)
        return 1
    print(f'{count} records meet the completeness and arithmetic checks. '
          'Independent receipt and provenance verification is still required.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
