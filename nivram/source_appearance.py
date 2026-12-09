"""Validate optional, passive source appearance evidence. Rendering trust is session-local."""
import math
import re

_FIELDS = {'version', 'revision', 'source', 'basis', 'observations', 'stale'}
_SOURCE = {'sha256', 'width', 'height', 'crop', 'frameId', 'background', 'method', 'methodVersion'}
_ROLES = {'id', 'role', 'bounds', 'producer', 'status', 'dependencies'}
_OPTIONAL = {'atomId', 'bondId', 'baseline', 'origin', 'emSize', 'fontId', 'paint', 'segment',
             'strokeWidth', 'lineCap', 'uncertaintyPx', 'confidence'}
_BACKGROUNDS = ('unknown', 'opaque-white', 'transparent', 'mixed-alpha', 'opaque-other')


def _need(test, message='Invalid source appearance evidence.'):
    if not test:
        raise ValueError(message)


def _fields(value, required, optional=()):
    _need(isinstance(value, dict) and required <= value.keys() and not (value.keys() - required - set(optional)))


def _text(value):
    return (isinstance(value, str) and 0 < len(value.encode('utf-16-le')) // 2 <= 128
            and not re.search(r'[\x00-\x1f\x7f]', value))


def _matches(value, pattern):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def _number(v, lo, hi):
    return type(v) in (int, float) and math.isfinite(v) and lo <= v <= hi


def _point(v, w, h):
    return isinstance(v, list) and len(v) == 2 and _number(v[0], 0, w) and _number(v[1], 0, h)


def _source(s):
    _fields(s, _SOURCE, {'cropSha256'})
    for k in ('sha256', 'cropSha256'):
        if k in s:
            _need(_matches(s[k], r'[0-9a-f]{64}'), 'Invalid source digest.')
    _need(all(type(s[k]) is int and 0 < s[k] <= 16384 for k in ('width', 'height')))
    _need(isinstance(s['crop'], list) and len(s['crop']) == 4 and all(type(n) is int for n in s['crop']))
    x, y, w, h = s['crop']
    _need(x >= 0 and y >= 0 and w > 0 and h > 0 and x + w <= s['width'] and y + h <= s['height'])
    _need(_matches(s['frameId'], r'[a-zA-Z0-9_.:-]{1,128}') and s['background'] in _BACKGROUNDS)
    _need(_text(s['method']) and _text(s['methodVersion']))


def _tokens(graph):
    return {'coverage', 'style', 'source', *('atom:' + a['id'] for a in graph['atoms']),
            *('bond:' + b['id'] for b in graph['bonds'])}


def _observation(o, source, available, ids):
    _fields(o, _ROLES, _OPTIONAL)
    _need(_matches(o['id'], r'[a-zA-Z0-9_.:-]{1,80}') and o['id'] not in ids)
    ids.add(o['id'])
    _need(o['role'] in ('region', 'bond', 'element', 'charge') and o['status'] in ('unverified', 'observed', 'bound'))
    _need(_text(o['producer']))
    w, h = source['crop'][2:]
    b = o['bounds']
    _need(isinstance(b, list) and len(b) == 4 and _point(b[:2], w, h) and _point(b[2:], w, h)
          and b[0] < b[2] and b[1] < b[3], 'Invalid observation bounds.')
    deps = o['dependencies']
    _need(isinstance(deps, list) and len(deps) <= 64 and all(type(k) is str and k in available for k in deps)
          and len(set(deps)) == len(deps))
    a, edge = o.get('atomId'), o.get('bondId')
    _need(a is None or isinstance(a, str) and 'atom:' + a in available)
    _need(edge is None or isinstance(edge, str) and 'bond:' + edge in available)
    _need(a is None or edge is None)
    if o['status'] == 'bound':
        _need(o['role'] != 'region' and (edge is not None if o['role'] == 'bond' else a is not None))
        _need(('atom:' + a if a is not None else 'bond:' + edge) in deps)
    p = o.get('origin')
    _need(p is None or _point(p, w, h))
    for field, lo, hi in [('baseline', 0, h), ('emSize', .01, 16384), ('strokeWidth', .01, 16384), ('uncertaintyPx', 0, 16384)]:
        _need(o.get(field) is None or _number(o[field], lo, hi))
    _need(o.get('fontId') is None or _text(o['fontId']))
    _need(o.get('paint') is None or _matches(o['paint'], r'#[a-fA-F0-9]{6}'))
    if o.get('confidence') is not None:
        val = o['confidence']
        _fields(val, {'definition', 'value'})
        _need(_text(val['definition']) and _number(val['value'], -math.inf, math.inf))
    seg = o.get('segment')
    _need(seg is None or isinstance(seg, list) and len(seg) == 4 and _point(seg[:2], w, h)
          and _point(seg[2:], w, h) and seg[:2] != seg[2:])
    _need(o.get('lineCap') in (None, 'butt'))
    _need(o['role'] == 'bond' or all(o.get(k) is None for k in ('segment', 'lineCap', 'strokeWidth')))


def _dirty(basis, document):
    old, new = basis['graph'], document['graph']
    allowed = _tokens(old)
    keys = set()
    if basis['style'] != document.get('style'):
        keys.add('style')
    for kind in ('atom', 'bond'):
        left = {e['id']: e for e in old[kind + 's']}
        right = {e['id']: e for e in new[kind + 's']}
        if left.keys() != right.keys():
            keys.add('coverage')
        for k in left.keys() | right.keys():
            a, b = left.get(k), right.get(k)
            if a == b:
                continue
            keys.add(kind + ':' + k)
            if kind == 'bond':
                for e in (a, b):
                    if e:
                        keys.update(('atom:' + e['begin'], 'atom:' + e['end']))
    for e in old['bonds'] + new['bonds']:
        if 'atom:' + e['begin'] in keys or 'atom:' + e['end'] in keys:
            keys.add('bond:' + e['id'])
    return keys & allowed


def validate_appearance(document, validate_basis):
    r = document['sourceAppearance']
    _fields(r, _FIELDS, {'authoredSource'})
    _need(type(r['version']) is int and r['version'] == 1, 'Unsupported source appearance version. Original file retained.')
    _need(type(r['revision']) is int and 0 <= r['revision'] < 2**53)
    s = r['source']
    _source(s)
    if 'authoredSource' in r:
        a = r['authoredSource']
        _source(a)
        _need(all(a[k] == s[k] for k in ('sha256', 'width', 'height', 'crop')))
        _need(not (a.get('cropSha256') and s.get('cropSha256')) or a['cropSha256'] == s['cropSha256'])
        _need(s['background'] not in ('opaque-white', 'transparent') or a['background'] == s['background'])
    basis = r['basis']
    _fields(basis, {'graph', 'style'})
    validate_basis({'schema': 'nivram/1', 'graph': basis['graph'], 'style': basis['style']})
    available, ids = _tokens(basis['graph']), set()
    _need(isinstance(r['observations'], list) and len(r['observations']) <= 2048)
    for o in r['observations']:
        _observation(o, s, available, ids)
    stale = r['stale']
    _need(isinstance(stale, list) and len(stale) <= len(available)
          and all(isinstance(k, str) and k in available for k in stale) and len(stale) == len(set(stale)))
    r['stale'] = sorted(set(stale) | _dirty(basis, document), key=lambda v: v.encode('utf-16-be'))
    return document


def legacy_project_copy(document):
    from .persistence import validate_project
    result = validate_project(document)
    result.pop('sourceAppearance', None)
    result['schema'] = 'nivram/1'
    return result
