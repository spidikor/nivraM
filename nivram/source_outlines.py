"""Design-unit outlines for graph labels using the exact installed Arial Regular face.

This narrow reader accepts only an OS-selected static TrueType file and simple
quadratic glyphs. Project data never supplies fonts, file paths or geometry.
"""
from __future__ import annotations

import hashlib
import re
import struct
from pathlib import Path

from .drawing_font import system_arial


def _require(condition):
    if not condition:
        raise ValueError('This exact font outline is unavailable in the source-size profile.')


def _u16(data, pos):
    return struct.unpack_from('>H', data, pos)[0]


def _i16(data, pos):
    return struct.unpack_from('>h', data, pos)[0]


def _u32(data, pos):
    return struct.unpack_from('>I', data, pos)[0]


def _tables(data):
    _require(data[:4] == b'\0\1\0\0' and 0 < _u16(data, 4) <= 128)
    tables = {}
    for i in range(_u16(data, 4)):
        tag, _, pos, size = struct.unpack_from('>4sIII', data, 12 + 16*i)
        _require(pos + size <= len(data) and tag not in tables)
        tables[tag] = memoryview(data)[pos:pos+size]
    return tables


def _bmp_cmap(table):
    for i in range(_u16(table, 2)):
        platform, encoding, pos = struct.unpack_from('>HHI', table, 4 + 8*i)
        if (platform == 0 or (platform, encoding) == (3, 1)) and _u16(table, pos) == 4:
            return table[pos:pos+_u16(table, pos+2)]
    raise ValueError('The source-size font has no supported Unicode mapping.')


def _glyph_id(cmap, char):
    cp = ord(char)
    count = _u16(cmap, 6)//2
    for i in range(count):
        if cp <= _u16(cmap, 14 + 2*i):
            start = _u16(cmap, 16 + 2*count + 2*i)
            _require(start <= cp)
            delta = _i16(cmap, 16 + 4*count + 2*i)
            addr = 16 + 6*count + 2*i
            off = _u16(cmap, addr)
            raw = _u16(cmap, addr + off + 2*(cp-start)) if off else cp
            _require(raw != 0)
            gid = (raw + delta) & 65535
            _require(gid != 0)
            return gid
    raise ValueError('The source-size font lacks a requested graph glyph.')


def _contour(points):
    # Insert implicit on-curve midpoints between adjacent off-curve controls.
    expanded = []
    for i, (x, y, on_curve) in enumerate(points):
        expanded.append((x, y, on_curve))
        nx, ny, next_on = points[(i+1) % len(points)]
        if not on_curve and not next_on:
            expanded.append(((x+nx)/2, (y+ny)/2, True))
    start = next(i for i, p in enumerate(expanded) if p[2])
    ring = expanded[start:] + expanded[:start+1]
    path = [f'M{ring[0][0]:g} {ring[0][1]:g}']
    i = 1
    while i < len(ring):
        x, y, on_curve = ring[i]
        if on_curve:
            path.append(f'L{x:g} {y:g}')
        else:
            i += 1
            ex, ey, _ = ring[i]
            path.append(f'Q{x:g} {y:g} {ex:g} {ey:g}')
        i += 1
    path.append('Z')
    return ''.join(path)


def _simple_glyph(glyph):
    contours, left, bottom, right, top = struct.unpack_from('>5h', glyph)
    _require(1 <= contours <= 128 and left < right and bottom < top)
    ends = [_u16(glyph, 10+2*i) for i in range(contours)]
    _require(ends == sorted(set(ends)) and ends[-1] < 4096)
    points = ends[-1]+1
    pos = 12 + contours*2 + _u16(glyph, 10+contours*2)
    flags = []
    while len(flags) < points:
        flag = glyph[pos]
        pos += 1
        repeat = 1
        if flag & 8:
            repeat += glyph[pos]
            pos += 1
        flags.extend([flag]*repeat)
    _require(len(flags) == points)
    coordinates = []
    for short, same in [(2, 16), (4, 32)]:
        axis, value = [], 0
        for flag in flags:
            if flag & short:
                value += glyph[pos] if flag & same else -glyph[pos]
                pos += 1
            elif not (flag & same):
                value += _i16(glyph, pos)
                pos += 2
            axis.append(value)
        coordinates.append(axis)
    xy = list(zip(*coordinates, (bool(f & 1) for f in flags)))
    start, paths = 0, []
    for end in ends:
        paths.append(_contour(xy[start:end+1]))
        start = end+1
    return {'path': ''.join(paths), 'bounds': [left, bottom, right, top]}


def source_glyph_outlines(request):
    """Only return paths for the finite character repertoire of chemical labels."""
    if set(request) != {'fontId', 'characters'}:
        raise ValueError('Invalid source-size outline request.')
    chars = request['characters']
    if not isinstance(chars, str) or not re.fullmatch(r'[A-Za-z1-8+\u2212]{1,62}', chars) or len(set(chars)) != len(chars):
        raise ValueError('Unsupported source-size graph characters.')
    data = Path(system_arial()).read_bytes()
    font_id = 'Arial-Regular:' + hashlib.sha256(data).hexdigest()
    if request['fontId'] != font_id:
        raise ValueError('The installed Arial Regular revision differs from the source evidence.')
    try:
        tables = _tables(data)
        head = tables[b'head']
        em = _u16(head, 18)
        loc_format = _i16(head, 50)
        _require(16 <= em <= 16384 and loc_format in (0, 1))
        n = _u16(tables[b'maxp'], 4)
        metrics = _u16(tables[b'hhea'], 34)
        _require(0 < metrics <= n)
        cmap = _bmp_cmap(tables[b'cmap'])
        glyphs = {}
        for char in chars:
            gid = _glyph_id(cmap, char)
            _require(0 < gid < n)
            loca = tables[b'loca']
            if loc_format:
                begin, end = (_u32(loca, i*4) for i in (gid, gid+1))
            else:
                begin, end = (2*_u16(loca, i*2) for i in (gid, gid+1))
            _require(begin < end <= len(tables[b'glyf']))
            outline = _simple_glyph(tables[b'glyf'][begin:end])
            outline['advance'] = _u16(tables[b'hmtx'], 4*min(gid, metrics-1))
            glyphs[char] = outline
        return {'schema':'nivram-source-outlines/1', 'fontId':font_id, 'unitsPerEm':em, 'glyphs':glyphs}
    except (struct.error, IndexError, KeyError, StopIteration) as exc:
        raise ValueError('The local font does not support the source-size outline profile.') from exc
