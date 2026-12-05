import json
import unittest
from scripts.check_structure_fidelity import (CASES, COMPARATOR, SURFACES, check,
                                              meets_threshold, unique_fields)


class EvidenceTests(unittest.TestCase):
    def test_exact_floor_even_where_float_or_display_rounds_up(self):
        self.assertTrue(meets_threshold(1999, 2000))
        self.assertTrue(meets_threshold(1, 1))
        self.assertFalse(meets_threshold(1999 * 10**20 - 1, 2000 * 10**20))
        for pair in [(0, 0), (2, 1), (True, 1), (1.0, 1), (None, 1), (-1, -1)]:
            self.assertFalse(meets_threshold(*pair))
        with self.assertRaises(ValueError):
            json.loads('{"case":1,"case":2}', object_pairs_hook=unique_fields)

    def test_synthetic_records_cannot_trade_one_failure_for_other_perfect_scores(self):
        h = 'a' * 64
        inventory = {'cases': [{'case_id': str(i), 'source_sha256': h} for i in range(CASES)]}
        def row():
            checks = {k: dict(passed=True, receipt_sha256=h) for k in
                      ('reference_graph', 'editable_readback', 'input_decode',
                       'reference_bounds_and_edge_ink', 'region_ownership', 'fixed_scale')}
            return dict(source_sha256=h, **checks, surfaces={
                s: dict(build_sha256=h, capture_sha256=h, comparison_sha256=h,
                        matched=2000, union=2000) for s in SURFACES})
        rows = {str(i): row() for i in range(CASES)}
        evidence = dict(build_sha256=h, comparator_sha256=COMPARATOR, cases=rows)
        self.assertEqual(check(inventory, evidence, h), 2169)
        for key, value in [('matched', 1998), ('build_sha256', 'b' * 64),
                           ('capture_sha256', None), ('comparison_sha256', None)]:
            rows['0'] = row()
            rows['0']['surfaces']['svg-export'][key] = value
            with self.assertRaises(ValueError):
                check(inventory, evidence, h)
        rows['0'] = row()
        rows['0']['editable_readback']['passed'] = False
        with self.assertRaises(ValueError):
            check(inventory, evidence, h)
        rows['0'] = row()
        del rows['0']['surfaces']['app-canvas']
        with self.assertRaises(ValueError):
            check(inventory, evidence, h)
        del rows['0']
        with self.assertRaises(ValueError):
            check(inventory, evidence, h)
