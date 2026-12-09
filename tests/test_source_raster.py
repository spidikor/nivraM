import base64
import hashlib
import io
import unittest

from PIL import Image
from nivram.source_raster import verify_source_raster


def png(im):
    stream = io.BytesIO()
    im.save(stream, 'PNG')
    raw = stream.getvalue()
    return base64.b64encode(raw).decode('ascii'), hashlib.sha256(raw).hexdigest()


class SourceRasterTest(unittest.TestCase):
    def setUp(self):
        self.source = Image.new('RGBA', (9, 7), 'white')
        self.source.putpixel((4, 3), (21, 60, 110, 255))
        self.crop = [2, 1, 5, 4]
        self.rendered = self.source.crop((2, 1, 7, 5))

    def check(self, original=None, rendered=None, frame=None, background='opaque-white'):
        encoded, digest = png(self.source if original is None else original)
        output, _ = png(self.rendered if rendered is None else rendered)
        return verify_source_raster(encoded, output, digest, self.crop if frame is None else frame, background)

    def test_crop_matches_absolute_rgba(self):
        answer = self.check()
        self.assertTrue(answer['identical'])
        self.assertEqual(answer['comparedPixels'], 20)

    def test_translation_and_paint_detected(self):
        self.assertFalse(self.check(frame=[1, 1, 5, 4])['identical'])
        self.rendered.putpixel((2, 2), (20, 60, 110, 255))
        self.assertFalse(self.check()['identical'])

    def test_hidden_rgb_is_compared(self):
        self.source.putpixel((3, 2), (7, 8, 9, 0))
        self.rendered = self.source.crop((2, 1, 7, 5))
        self.assertTrue(self.check(background='transparent')['identical'])
        self.rendered.putpixel((1, 1), (0, 0, 0, 0))
        self.assertFalse(self.check(background='transparent')['identical'])

    def test_background_and_frame_fail_closed(self):
        for frame in ([2.0, 1, 5, 4], [8, 1, 5, 4], [0, 0, 0, 4], [2, 1, 4, 4]):
            with self.subTest(frame=frame), self.assertRaises(ValueError):
                self.check(frame=frame)
        with self.assertRaises(ValueError):
            self.check(background='transparent')

    def test_malformed_png_or_digest(self):
        encoded, digest = png(self.source)
        for bad in ('AAAA', encoded[:-4], encoded + 'AAAA'):
            with self.subTest(), self.assertRaises(ValueError):
                verify_source_raster(bad, encoded, digest, self.crop, 'opaque-white')
        with self.assertRaises(ValueError):
            verify_source_raster(encoded, encoded, '0'*64, self.crop, 'opaque-white')
