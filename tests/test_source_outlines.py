"""Source face revision, path grammar, quadratic contours, and role glyph safeguards."""
import hashlib
from pathlib import Path
import unittest

from nivram.drawing_font import system_arial
from nivram.source_outlines import _contour, source_glyph_outlines


class SourceOutlineTests(unittest.TestCase):
    def test_independent_implied_midpoints_and_cyclic_contour(self):
        # A contour can start with two consecutive off-curve points.
        self.assertEqual(_contour([(0, 12, False), (8, 12, False), (8, 0, True), (0, 0, True)]),
                         'M4 12Q8 12 8 0L0 0Q0 12 4 12Z')

    def test_installed_face_simple_and_curved_graph_glyphs(self):
        face = 'Arial-Regular:' + hashlib.sha256(Path(system_arial()).read_bytes()).hexdigest()
        chars = 'IBrKHNaCl2+\u2212'
        result = source_glyph_outlines({'fontId': face, 'characters': chars})
        self.assertEqual(result['fontId'], face)
        self.assertEqual(set(result['glyphs']), set(chars))
        self.assertIn('Q', result['glyphs']['B']['path'])
        self.assertNotEqual(result['glyphs']['+']['path'], result['glyphs']['\u2212']['path'])
        for glyph in result['glyphs'].values():
            self.assertGreater(glyph['advance'], 0)
            self.assertRegex(glyph['path'],r'^M[MLQZ0-9 .-]+Z$')

    def test_unverified_revision_and_invalid_input(self):
        face = 'Arial-Regular:' + '0'*64
        with self.assertRaisesRegex(ValueError, 'differs'):
            source_glyph_outlines({'fontId': face, 'characters':'K'})
        for chars in ('', 'AA', 'url(#)', '<script>', 'I'*63):
            with self.subTest(chars=chars), self.assertRaisesRegex(ValueError, 'Unsupported'):
                source_glyph_outlines({'fontId': face, 'characters':chars})
