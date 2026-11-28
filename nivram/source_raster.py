"""Compare a source crop and rendered PNG in their original RGBA pixel frame."""
import base64
import hashlib
import io
import re
import struct
import zlib

from PIL import Image, ImageChops


def _static_png(encoded, max_bytes, max_pixels):
    if not isinstance(encoded, str) or len(encoded) > 4 * ((max_bytes + 2) // 3):
        raise ValueError('PNG exceeds the verification size limit.')
    raw = base64.b64decode(encoded, validate=True)
    if len(raw) > max_bytes or raw[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('A complete original PNG is required.')
    offset = 8
    while offset + 12 <= len(raw):
        length, kind = struct.unpack_from('>I4s', raw, offset)
        end = offset + 12 + length
        if end > len(raw) or zlib.crc32(raw[offset + 4:end - 4]) != struct.unpack_from('>I', raw, end - 4)[0]:
            raise ValueError('Invalid PNG chunk.')
        if kind in {b'acTL', b'fcTL', b'fdAT', b'iCCP', b'eXIf', b'cICP', b'gAMA', b'cHRM'}:
            raise ValueError('This animation, orientation or color profile cannot be verified.')
        offset = end
        if kind == b'IEND':
            break
    if offset != len(raw) or raw[-8:-4] != b'IEND':
        raise ValueError('Incomplete PNG or trailing data.')
    with Image.open(io.BytesIO(raw)) as im:
        if im.format != 'PNG' or im.width * im.height > max_pixels or max(im.size) > 16384:
            raise ValueError('PNG dimensions exceed the verification limit.')
        im.verify()
    with Image.open(io.BytesIO(raw)) as im:
        if raw[24] == 16:
            raise ValueError('16-bit source precision is unsupported.')
        return raw, im.convert('RGBA')


def verify_source_raster(original, rendered, digest, crop, background):
    if not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest):
        raise ValueError('An exact source digest is required.')
    raw, source = _static_png(original, 20 * 1024 * 1024, 16_000_000)
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError('Original PNG digest differs.')
    if not isinstance(crop, (tuple, list)) or len(crop) != 4 or any(type(i) is not int for i in crop):
        raise ValueError('Invalid integer crop frame.')
    x, y, w, h = crop
    if min(x, y) < 0 or min(w, h) < 1 or w*h > 1_000_000 or x+w > source.width or y+h > source.height:
        raise ValueError('Unsupported crop.')
    _, artwork = _static_png(rendered, 8 * 1024 * 1024, 1_000_000)
    if artwork.size != (w, h):
        raise ValueError('Rendered frame dimensions differ.')
    expected = source.crop((x, y, x+w, y+h))
    alpha_range = expected.getchannel('A').getextrema()
    pixels = expected.tobytes()
    if background == 'transparent':
        if alpha_range[0] != 0:
            raise ValueError('The crop contains no transparent background.')
    elif background == 'opaque-white':
        red, green, blue, _ = expected.split()
        minimum_rgb = ImageChops.darker(ImageChops.darker(red, green), blue)
        if alpha_range != (255, 255) or minimum_rgb.getextrema()[1] != 255:
            raise ValueError('The crop does not support an opaque white background.')
    else:
        raise ValueError('The source background is unverified.')
    return {'identical': pixels == artwork.tobytes(), 'crop': list(crop), 'sha256': digest,
            'width': w, 'height': h, 'channels': 'RGBA8', 'comparedPixels': w*h}
