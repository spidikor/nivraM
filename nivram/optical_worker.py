"""One local, bounded MolScribe inference in a separately owned Python process.

This file is also an entrypoint for ``python -I -B optical_worker.py --model ...``.
Checkpoint hashing overlaps importing Torch; checkpoint loading and MolScribe
imports still require successful verification of the model's exact bytes.
The Python socket audit hook is defense in depth, not OS network isolation.
"""
import argparse
import base64
import contextlib
import hashlib
import io
import json
import math
import numbers
import os
import re
import stat
import struct
import sys
import zlib
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor


MODEL_BYTES = 1_134_173_494
MODEL_SHA256 = '32821fa4ba8d17f9a92e374601438c5e757947dbf1141e9ad0ef51cccfa1c501'
MAX_INPUT_BYTES = 6 * 1024 * 1024
MAX_PNG_BYTES = 4 * 1024 * 1024
MAX_EDGE = 2048
MAX_PIXELS = 1_000_000
MAX_SMILES_BYTES = 64 * 1024
MAX_MOLFILE_BYTES = 512 * 1024
MAX_OUTPUT_BYTES = 768 * 1024
PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'


class OpticalWorkerError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def failure(code, message):
    raise OpticalWorkerError(code, message)


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            failure('invalid_input', 'The optical request contains duplicate fields.')
        result[key] = value
    return result


def read_request(stream):
    raw = stream.read(MAX_INPUT_BYTES + 1)
    if not isinstance(raw, bytes) or not raw or len(raw) > MAX_INPUT_BYTES:
        failure('invalid_input', 'The optical request exceeds the supported input size.')
    try:
        request = json.loads(raw.decode('utf-8'), object_pairs_hook=_object,
                             parse_constant=lambda _: failure('invalid_input', 'The optical request is not valid JSON.'))
    except OpticalWorkerError:
        raise
    except (ValueError, UnicodeError, RecursionError):
        failure('invalid_input', 'The optical request is not valid JSON.')
    if not isinstance(request, dict) or set(request) != {'schemaVersion', 'pngBase64', 'inputSha256'}:
        failure('invalid_input', 'The optical request has unsupported fields.')
    if type(request['schemaVersion']) is not int or request['schemaVersion'] != 1:
        failure('invalid_input', 'The optical request version is unsupported.')
    encoded, digest = request['pngBase64'], request['inputSha256']
    if not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest):
        failure('invalid_input', 'The optical request requires an exact image digest.')
    if not isinstance(encoded, str) or not encoded or len(encoded) > 4 * ((MAX_PNG_BYTES + 2) // 3):
        failure('invalid_png', 'The PNG exceeds the supported byte limit.')
    try:
        png = base64.b64decode(encoded, validate=True)
    except (ValueError, UnicodeError):
        failure('invalid_png', 'The image encoding is not valid base64.')
    if len(png) > MAX_PNG_BYTES or base64.b64encode(png).decode('ascii') != encoded:
        failure('invalid_png', 'The PNG exceeds its limit or has a noncanonical encoding.')
    if hashlib.sha256(png).hexdigest() != digest:
        failure('input_mismatch', 'The PNG does not match the requested image digest.')
    return png, digest


def validate_png(png):
    """Check the bounded PNG container before asking Pillow to decompress it."""
    if not isinstance(png, bytes) or len(png) > MAX_PNG_BYTES or not png.startswith(PNG_SIGNATURE):
        failure('invalid_png', 'A supported PNG image is required.')
    offset, width, height, depth, color = 8, None, None, None, None
    seen_idat = False
    idat_finished = False
    seen_palette = False
    while offset < len(png):
        if len(png) - offset < 12:
            failure('invalid_png', 'The PNG container is truncated.')
        length = struct.unpack_from('>I', png, offset)[0]
        kind = png[offset + 4:offset + 8]
        end = offset + 12 + length
        if end > len(png) or not re.fullmatch(b'[A-Za-z]{4}', kind) or kind[2] & 32:
            failure('invalid_png', 'The PNG container has an invalid chunk.')
        chunk = png[offset + 8:offset + 8 + length]
        expected_crc = struct.unpack_from('>I', png, offset + 8 + length)[0]
        if zlib.crc32(kind + chunk) & 0xffffffff != expected_crc:
            failure('invalid_png', 'The PNG container failed its integrity check.')
        if offset == 8:
            if kind != b'IHDR' or length != 13:
                failure('invalid_png', 'The PNG header is invalid.')
            width, height, depth, color, compression, filtering, interlace = struct.unpack('>IIBBBBB', chunk)
            if not (0 < width <= MAX_EDGE and 0 < height <= MAX_EDGE and width * height <= MAX_PIXELS):
                failure('invalid_png', 'Use an image no larger than 2048 pixels per side and one million pixels.')
            if depth not in (8, 16) or color not in (2, 6) or compression or filtering or interlace:
                failure('invalid_png', 'Optical recognition requires a noninterlaced RGB or RGBA PNG.')
        elif kind == b'IHDR':
            failure('invalid_png', 'The PNG contains a repeated header.')
        if kind in (b'acTL', b'fcTL', b'fdAT'):
            failure('invalid_png', 'Use a single still PNG image.')
        if kind == b'PLTE':
            if seen_palette or seen_idat or not 0 < length <= 768 or length % 3:
                failure('invalid_png', 'The PNG palette chunk is invalid.')
            seen_palette = True
        if kind == b'IDAT':
            if idat_finished:
                failure('invalid_png', 'The PNG image chunks are not consecutive.')
            seen_idat = True
        elif seen_idat:
            idat_finished = True
        if not kind[0] & 32 and kind not in (b'IHDR', b'PLTE', b'IDAT', b'IEND'):
            failure('invalid_png', 'The PNG contains an unsupported required chunk.')
        if kind == b'IEND':
            if length or not seen_idat or end != len(png):
                failure('invalid_png', 'The PNG image end is invalid.')
            return width, height
        offset = end
    failure('invalid_png', 'The PNG image is incomplete.')


def decode_png(png):
    expected_size = validate_png(png)
    try:
        from PIL import Image
        with Image.open(io.BytesIO(png)) as image:
            if image.format != 'PNG' or image.size != expected_size or image.mode not in ('RGB', 'RGBA'):
                failure('invalid_png', 'The decoded PNG format is unsupported.')
            image.verify()
        with Image.open(io.BytesIO(png)) as image:
            image.load()
            # Transparency, including RGB tRNS, is always composited on white.
            rgba = image.convert('RGBA')
            white = Image.new('RGBA', rgba.size, (255, 255, 255, 255))
            return Image.alpha_composite(white, rgba).convert('RGB')
    except OpticalWorkerError:
        raise
    except Exception:
        failure('invalid_png', 'The PNG could not be decoded completely.')


@contextlib.contextmanager
def verified_model(path):
    """Keep the same handle from hashing through the restricted torch.load."""
    try:
        stream = open(path, 'rb')
    except OSError:
        failure('model_unavailable', 'The local optical model is unavailable.')
    with stream:
        try:
            metadata = os.fstat(stream.fileno())
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_size != MODEL_BYTES:
                failure('model_mismatch', 'The local optical model has an unexpected size.')
            digest = hashlib.sha256()
            total = 0
            while chunk := stream.read(1024 * 1024):
                total += len(chunk)
                if total > MODEL_BYTES:
                    failure('model_mismatch', 'The local optical model changed while being checked.')
                digest.update(chunk)
            if total != MODEL_BYTES or digest.hexdigest() != MODEL_SHA256:
                failure('model_mismatch', 'The local optical model failed its integrity check.')
            stream.seek(0)
        except OSError:
            failure('model_unavailable', 'The local optical model could not be read.')
        yield stream


def configure_offline():
    threads = str(min(4, max(1, os.cpu_count() or 1)))
    os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                      WANDB_MODE='disabled', TOKENIZERS_PARALLELISM='false', CUDA_VISIBLE_DEVICES='',
                      OMP_NUM_THREADS=threads, MKL_NUM_THREADS=threads, OPENBLAS_NUM_THREADS=threads)


def deny_python_network(event, _args):
    if event in {'socket.connect', 'socket.getaddrinfo', 'socket.gethostbyname',
                 'socket.gethostbyaddr', 'socket.sendto', 'socket.sendmsg'}:
        failure('network_disabled', 'Network access is disabled in the local optical worker.')


def strict_state(module, state):
    if not isinstance(state, Mapping):
        failure('model_incompatible', 'The optical model contains invalid parameter data.')
    cleaned = {}
    for key, value in state.items():
        if not isinstance(key, str):
            failure('model_incompatible', 'The optical model contains invalid parameter names.')
        name = key.removeprefix('module.')
        if name in cleaned:
            failure('model_incompatible', 'The optical model has ambiguous parameter names.')
        cleaned[name] = value
    try:
        result = module.load_state_dict(cleaned, strict=True)
        if getattr(result, 'missing_keys', ()) or getattr(result, 'unexpected_keys', ()):
            failure('model_incompatible', 'The optical model parameters do not match this runtime.')
    except OpticalWorkerError:
        raise
    except Exception:
        failure('model_incompatible', 'The optical model parameters do not match this runtime.')


def load_predictor(stream, *, torch_module=None, interface_module=None):
    if torch_module is None:
        import torch as torch_module
    torch_module.set_num_threads(min(4, max(1, os.cpu_count() or 1)))
    torch_module.set_num_interop_threads(1)
    try:
        states = torch_module.load(stream, map_location='cpu', weights_only=True)
    except Exception:
        failure('model_incompatible', 'The model cannot be loaded with the required restricted weights loader.')
    if not isinstance(states, Mapping) or not isinstance(states.get('args'), dict) or not all(key in states for key in ('encoder', 'decoder')):
        failure('model_incompatible', 'The optical checkpoint has an unsupported structure.')
    if interface_module is None:
        from molscribe import interface as interface_module
    try:
        # Bypass upstream __init__/_get_model: both use a permissive loader.
        predictor = interface_module.MolScribe.__new__(interface_module.MolScribe)
        args = predictor._get_args(states['args'])
        args.no_pretrained = True
        predictor.device = torch_module.device('cpu')
        predictor.tokenizer = interface_module.get_tokenizer(args)
        predictor.encoder = interface_module.Encoder(args, pretrained=False)
        args.encoder_dim = predictor.encoder.n_features
        predictor.decoder = interface_module.Decoder(args, predictor.tokenizer)
        strict_state(predictor.encoder, states['encoder'])
        strict_state(predictor.decoder, states['decoder'])
        for module in (predictor.encoder, predictor.decoder):
            module.to(predictor.device)
            module.eval()
        predictor.transform = interface_module.get_transforms(args.input_size, augment=False)
        predictor.num_workers = 1
        return predictor
    except OpticalWorkerError:
        raise
    except Exception:
        failure('model_incompatible', 'The local optical model is incompatible with this runtime.')


def validated_prediction(prediction, input_sha256):
    if not isinstance(prediction, dict):
        failure('invalid_prediction', 'The optical engine returned an invalid result.')
    result = {'schemaVersion': 1, 'method': 'MolScribe', 'modelSha256': MODEL_SHA256, 'inputSha256': input_sha256}
    for key, limit in (('smiles', MAX_SMILES_BYTES), ('molfile', MAX_MOLFILE_BYTES)):
        value = prediction.get(key)
        if not isinstance(value, str) or not value.strip() or len(value) > limit or re.search('[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', value):
            failure('invalid_prediction', 'The optical engine did not return a supported molecular structure.')
        try:
            if len(value.encode('utf-8')) > limit:
                failure('invalid_prediction', 'The optical structure exceeds the supported output size.')
        except UnicodeError:
            failure('invalid_prediction', 'The optical engine returned invalid structure text.')
        result[key] = value
    confidence = prediction.get('confidence')
    if confidence is not None:
        if isinstance(confidence, bool) or not isinstance(confidence, numbers.Real):
            failure('invalid_prediction', 'The optical confidence value is invalid.')
        confidence = float(confidence)
        if not math.isfinite(confidence) or not 0 <= confidence <= 1:
            failure('invalid_prediction', 'The optical confidence value is invalid.')
    result['confidence'] = confidence
    return result


def model_input_image(image):
    """Map light ink on a dominant dark background to dark ink for inference."""
    from PIL import ImageOps

    gray = image.convert('L')
    histogram = gray.histogram()
    background = max(range(256), key=histogram.__getitem__)
    if background >= 128:
        return image
    low, high = gray.getextrema()
    if high - background <= background - low:
        return image

    # A frequent dark stroke (or a dark frame around a light page) is not
    # sufficient evidence of a dark canvas. Require both area and edge support.
    width, height = gray.size
    near_background = slice(max(0, background - 16), min(256, background + 17))
    if sum(histogram[near_background]) * 4 < width * height * 3:
        return image
    edges = ((0, 0, width, 1), (0, height - 1, width, height),
             (0, 0, 1, height), (width - 1, 0, width, height))
    edge_background = sum(sum(gray.crop(edge).histogram()[near_background]) for edge in edges)
    if edge_background * 4 < 3 * (2 * width + 2 * height):
        return image
    return ImageOps.autocontrast(ImageOps.invert(gray)).convert('RGB')


def located_ions(prediction, gap):
    """Each side must contain exactly one unbonded monatomic ion, with opposite charges."""
    if not isinstance(prediction, dict):
        return None
    import numpy as np
    atoms = prediction.get('atoms', [])
    if not isinstance(atoms, list) or len(atoms) != 2 or prediction.get('bonds') != []:
        return None
    sides = {}
    for atom in atoms:
        if not isinstance(atom, dict) or not isinstance(atom.get('atom_symbol'), str):
            return None
        label = re.fullmatch(r'\[([A-Z][a-z]?)([+-])\]', atom.get('atom_symbol', ''))
        x = atom.get('x')
        if label is None or any(isinstance(v, (bool, np.bool_)) or not isinstance(v, numbers.Real) or not 0 <= v <= 1 for v in (x, atom.get('y'))):
            return None
        if x < gap[0]:
            side = 'left'
        elif x > gap[1]:
            side = 'right'
        else:
            return None
        if side in sides:
            return None
        sides[side] = label.groups()
    if len(sides) != 2 or sides['left'][1] == sides['right'][1]:
        return None
    return sides


def ion_layout(predictor, pixels):
    """Use the pinned transform's actual padded ink crop and a single wide empty band."""
    import numpy as np
    height, width = pixels.shape[:2]
    if width < 2 * height:
        return None
    if not hasattr(predictor, 'transform'):
        return None
    transforms = list(predictor.transform.transforms)
    if len(transforms) < 2 or type(transforms[0]).__name__ != 'CropWhite' or type(transforms[1]).__name__ != 'Resize':
        return None
    cropped = transforms[0](image=pixels, keypoints=[])['image']
    h, w = cropped.shape[:2]
    if w < 2 * h or max(w,h) > MAX_EDGE + 16:
        return None
    ink_columns = np.flatnonzero(np.any(cropped < 255, axis=(0,2)))
    breaks = np.flatnonzero(np.diff(ink_columns) - 1 >= max(1, h // 2))
    if len(breaks) != 1:
        return None
    i = int(breaks[0])
    gap = (float(ink_columns[i]+1)/w, float(ink_columns[i+1])/w)
    return cropped, gap, transforms[1:]


def read_ion_glyph(crop, gap, side, charge):
    """Cross-check one isolated, single-letter ion against built-in vector glyphs."""
    import cv2
    import numpy as np
    width = crop.shape[1]
    split = round(width * sum(gap) / 2)
    band = crop[:, :split] if side == 'left' else crop[:, split:]
    gray = cv2.cvtColor(band, cv2.COLOR_RGB2GRAY)
    _, ink = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    count, component, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    if count != 3:
        return None
    # Otsu can omit a pale isotope or annotation. Count even the faintest nonwhite
    # RGB support. A detached region or a bridge between letter and charge makes
    # this limited two-component interpretation unusable.
    visible = np.any(band < 255, axis=2).astype('uint8')
    visible_count, groups = cv2.connectedComponents(visible, connectivity=8)
    if visible_count != 3:
        return None
    for i in (1, 2):
        assigned = np.unique(component[(groups == i) & (component != 0)])
        if len(assigned) != 1:
            return None
    letter, mark = sorted(range(1, count), key=lambda i: stats[i, cv2.CC_STAT_HEIGHT], reverse=True)
    x, y, w, h, _ = stats[letter]
    mx, my, mw, mh, _ = stats[mark]
    if h < 12 or my + mh / 2 >= y + h / 2 or mx < x + w or mh >= h or mw >= w:
        return None
    sign = component[my:my+mh, mx:mx+mw] == mark
    if charge == '-':
        if mw < 2 * mh or sign.mean() < 0.65:
            return None
    else:
        if not 0.6 <= mw / mh <= 1.6 or sign.mean(axis=0).max() < 0.8 or sign.mean(axis=1).max() < 0.8 or sign.mean() >= 0.8:
            return None
    def silhouette(mask):
        bx, by, bw, bh = cv2.boundingRect(mask)
        return cv2.resize(mask[by:by+bh, bx:bx+bw], (40, 60), interpolation=cv2.INTER_AREA) > 127
    image = silhouette((component == letter).astype('uint8') * 255)
    votes = []
    for face in (cv2.FONT_HERSHEY_SIMPLEX, cv2.FONT_HERSHEY_DUPLEX, cv2.FONT_HERSHEY_TRIPLEX):
        scores = []
        for symbol in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ':
            best = 0.0
            for thickness in (2, 4, 6, 8):
                canvas = np.zeros((100, 110), dtype=np.uint8)
                cv2.putText(canvas, symbol, (8, 78), face, 2.7, 255, thickness, cv2.LINE_AA)
                shape = silhouette(canvas)
                match = np.count_nonzero(image & shape) / np.count_nonzero(image | shape)
                best = max(best, match)
            scores.append((best, symbol))
        scores.sort(reverse=True)
        if scores[0][0] >= 0.55 and scores[0][0] - scores[1][0] >= 0.08:
            votes.append(scores[0][1])
    return next((value for value in votes if votes.count(value) >= 2), None)


def predict_depiction(predictor, pixels):
    try:
        layout = ion_layout(predictor, pixels)
    except (ValueError, RuntimeError, TypeError, AttributeError, KeyError):
        layout = None
    primary = predictor.predict_image(pixels, return_atoms_bonds=layout is not None, return_confidence=True)
    if layout is None:
        return primary
    crop, gap, remainder = layout
    before = located_ions(primary, gap)
    if before is None:
        return primary

    # A square frame gives the converter a physically isotropic coordinate system.
    # The padded crop spans the full width in both views. Its x coordinate and the
    # measured empty band therefore have the same normalized meaning in both.
    import albumentations as A
    import numpy as np
    height, width = crop.shape[:2]
    top = (width-height)//2
    square = np.pad(crop, ((top,width-height-top),(0,0),(0,0)),constant_values=255)
    original = predictor.transform
    try:
        predictor.transform = A.Compose(remainder, keypoint_params=A.KeypointParams(format='xy',remove_invisible=False))
        alternate = predictor.predict_image(square, return_atoms_bonds=True, return_confidence=True)
    except Exception:
        return primary
    finally:
        predictor.transform = original
    if not isinstance(alternate, dict) or not alternate.get('molfile') or not alternate.get('smiles'):
        return primary
    after = located_ions(alternate, gap)
    if after is None or any(before[side][1] != after[side][1] for side in before):
        return primary
    if sum(before[side][0] != after[side][0] for side in before) != 1:
        return primary
    # An optional second view must not replace a usable primary with malformed
    # text or a molfile inconsistent with its two spatially verified labels.
    try:
        from rdkit import Chem
        validated_prediction(alternate, '')
        expected = sorted('[' + element + charge + ']' for element, charge in after.values())
        if sorted(alternate['smiles'].split('.')) != expected:
            return primary
        mol = Chem.MolFromMolBlock(alternate['molfile'], sanitize=True, removeHs=False)
        if mol is None or mol.GetNumAtoms() != 2 or mol.GetNumBonds() or not mol.GetNumConformers():
            return primary
        atoms = sorted(mol.GetAtoms(), key=lambda atom: mol.GetConformer().GetAtomPosition(atom.GetIdx()).x)
        labels = [Chem.MolFragmentToSmiles(mol, atomsToUse=[atom.GetIdx()]) for atom in atoms]
        if labels != ['[' + ''.join(after[side]) + ']' for side in ('left','right')]:
            return primary
    except (OpticalWorkerError, ValueError, RuntimeError, TypeError, AttributeError):
        return primary
    # Verify the converter emitted the alternate's actual square-frame locations.
    ordered = sorted(alternate['atoms'], key=lambda atom: atom['x'])
    for raw, atom in zip(ordered, atoms):
        pos = mol.GetConformer().GetAtomPosition(atom.GetIdx())
        if abs(pos.x - 10 * raw['x']) > 0.00006 or abs(pos.y - (1 - 10 * raw['y'])) > 0.00006:
            return primary
    side = next(position for position in before if before[position] != after[position])
    baseline, proposed = before[side], after[side]
    try:
        observed = read_ion_glyph(crop, gap, side, baseline[1])
    except Exception:
        observed = None
    if observed == baseline[0]:
        return primary
    if observed != proposed[0]:
        failure('invalid_prediction', 'Conflicting optical identities for the ' + side
                + ' ion: [' + ''.join(baseline) + '] or [' + ''.join(proposed)
                + ']. The source glyph could not resolve them.')
    # Keep the entire alternate response, including its own coordinates, bonds and
    # confidence. Never transfer an element label onto another view's atom index.
    return alternate


def recognize(png, input_sha256, model_path):
    # Keep the reviewed crop and its provenance hash intact. Only the tensor
    # supplied to the predictor uses the normalized contrast and polarity.
    image = model_input_image(decode_png(png))
    with contextlib.ExitStack() as resources:
        with ThreadPoolExecutor(max_workers=1) as executor:
            checked = executor.submit(resources.enter_context, verified_model(model_path))
            try:
                import torch
            finally:
                # Join even when the import fails: the worker must finish using
                # the stack before it closes the verified handle. Verification
                # errors take precedence, and no weights are loaded early.
                stream = checked.result()
        predictor = load_predictor(stream, torch_module=torch)
        import numpy as np
        try:
            prediction = predict_depiction(predictor, np.asarray(image))
        except OpticalWorkerError:
            raise
        except Exception:
            failure('inference_failed', 'Local optical recognition failed to produce a structure.')
    return validated_prediction(prediction, input_sha256)


@contextlib.contextmanager
def library_output_to_stderr():
    """Reserve stdout for protocol JSON, including native-library fd writes."""
    saved_fd = None
    original_fd = None
    try:
        sys.stdout.flush()
        original_fd = sys.stdout.fileno()
        saved_fd = os.dup(original_fd)
        os.dup2(sys.stderr.fileno(), original_fd)
    except (AttributeError, OSError, io.UnsupportedOperation):
        if saved_fd is not None:
            os.close(saved_fd)
        saved_fd = None
    try:
        with contextlib.redirect_stdout(sys.stderr):
            yield
    finally:
        if saved_fd is not None:
            sys.stderr.flush()
            os.dup2(saved_fd, original_fd)
            os.close(saved_fd)


class _Parser(argparse.ArgumentParser):
    def error(self, _message):
        failure('invalid_arguments', 'Provide one native-owned local model checkpoint.')


def main(argv=None, *, stdin=None, stdout=None):
    stdin = sys.stdin.buffer if stdin is None else stdin
    stdout = sys.stdout if stdout is None else stdout
    exit_code = 0
    try:
        parser = _Parser(add_help=False)
        parser.add_argument('--model', required=True)
        args = parser.parse_args(argv)
        png, digest = read_request(stdin)
        configure_offline()
        sys.addaudithook(deny_python_network)
        with library_output_to_stderr():
            result = recognize(png, digest, args.model)
        encoded = json.dumps(result, ensure_ascii=True, allow_nan=False, separators=(',', ':'))
        if len(encoded.encode('utf-8')) + 1 > MAX_OUTPUT_BYTES:
            failure('invalid_prediction', 'The optical result exceeds the supported output size.')
    except OpticalWorkerError as error:
        exit_code = 2
        encoded = json.dumps({'schemaVersion': 1, 'error': {'code': error.code, 'message': error.message}}, separators=(',', ':'))
    except Exception:
        exit_code = 2
        encoded = json.dumps({'schemaVersion': 1, 'error': {'code': 'worker_failed', 'message': 'The local optical worker could not complete this request.'}}, separators=(',', ':'))
    stdout.write(encoded + '\n')
    stdout.flush()
    return exit_code


if __name__ == '__main__':
    raise SystemExit(main())
