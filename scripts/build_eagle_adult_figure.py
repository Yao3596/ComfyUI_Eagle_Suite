"""Pack the CC0 adult MakeHuman mesh, game-engine rig and morphs for Eagle."""

from argparse import ArgumentParser
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen
import base64
import gzip
import json
import struct

import numpy as np


REVISIONS = {
    'makehuman': 'a8bc2d54ff0ac92e78ff71431b1023eda42bf482',
    'mpfb2': 'd9648f3257a0b9712281d466245f30d656250154',
}
ASSETS = Path(__file__).resolve().parents[1] / 'prototypes' / 'eagle-pose-studio' / 'assets'
PACK = ASSETS / 'eagle-human-adult-v1.bin.gz'
RIG = 'rig.game_engine.json'
WEIGHTS = 'weights.game_engine.json'
LEVELS = ('min', 'average', 'max')
SEXES = ('female', 'male')
SOURCE_VARIANTS = ('african', 'asian', 'caucasian')
SURFACE_GROUPS = {
    'body', 'helper-l-eye', 'helper-r-eye', 'helper-upper-teeth', 'helper-lower-teeth', 'helper-tongue',
}
CHEST_DETAIL = (
    'breast-trans-down', 'breast-trans-up', 'breast-dist-incr', 'breast-dist-decr',
    'breast-point-incr', 'breast-point-decr', 'breast-volume-vert-down', 'breast-volume-vert-up',
)
MUSCLE_DETAIL = {
    'abs': ('stomach/stomach-tone',),
    'pectorals': ('torso/torso-muscle-pectoral',),
    'back': ('torso/torso-muscle-dorsi',),
    'arms': tuple(f'armslegs/{side}-{part}arm-muscle' for side in ('l', 'r') for part in ('upper', 'lower')),
    'legs': tuple(f'armslegs/{side}-{part}leg-muscle' for side in ('l', 'r') for part in ('upper', 'lower')),
}
DETAIL_DIRECTIONS = ('decr', 'incr')


def target_groups(sex):
    age = f'{sex}-young'
    return {
        'neutral': {origin: f'macrodetails/{origin}-{age}' for origin in SOURCE_VARIANTS},
        'weightMuscle': {
            f'{m}/{w}': f'macrodetails/universal-{age}-{m}muscle-{w}weight'
            for m in LEVELS for w in LEVELS if (m, w) != ('average', 'average')
        },
        'height': {direction: f'macrodetails/height/{age}-averagemuscle-averageweight-{direction}height'
                   for direction in ('min', 'max')},
        'chest': {direction: f'breast/{age}-averagemuscle-averageweight-{direction}cup-averagefirmness'
                  for direction in ('min', 'max') if sex == 'female'},
    }


def fetch_official(cache):
    sources = {
        'makehuman': (
            'makehuman/data/3dobjs/base.obj',
            'LICENSE.ASSETS.md',
            *[f'makehuman/data/targets/{path}.target'
              for sex in SEXES for group in target_groups(sex).values() for path in group.values()],
            *[f'makehuman/data/targets/breast/{name}.target' for name in CHEST_DETAIL],
            *[f'makehuman/data/targets/{name}-{direction}.target'
              for group in MUSCLE_DETAIL.values() for name in group for direction in DETAIL_DIRECTIONS],
        ),
        'mpfb2': (f'src/mpfb/data/rigs/standard/{RIG}', f'src/mpfb/data/rigs/standard/{WEIGHTS}'),
    }
    cache.mkdir(parents=True, exist_ok=True)

    def download(job):
        repository, path = job
        destination = cache / Path(path).name
        if destination.is_file():
            return
        revision = REVISIONS[repository]
        project = f'makehumancommunity/{repository}'
        addresses = (
            f'https://raw.githubusercontent.com/{project}/{revision}/{path}',
            f'https://api.github.com/repos/{project}/contents/{path}?ref={revision}',
        )
        for url in addresses:
            request = Request(url, headers={'Accept': 'application/vnd.github.raw+json'})
            try:
                with urlopen(request, timeout=8) as response:
                    data = response.read()
            except (TimeoutError, URLError) as error:
                failure = error
            else:
                destination.write_bytes(data)
                return
        raise RuntimeError(f'Could not fetch the pinned MakeHuman file {path}.') from failure

    jobs = [(repo, path) for repo, paths in sources.items() for path in paths]
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(download, jobs))


def read_mesh(obj):
    vertices = []
    triangles = []
    groups = {}
    name = ''
    for line in obj.read_text(encoding='utf-8').splitlines():
        parts = line.split()
        if not parts:
            continue
        kind, *values = parts
        if kind == 'v':
            vertices.append(tuple(map(float, values[:3])))
        elif kind == 'g':
            name = values[0]
            groups.setdefault(name, set())
        elif kind == 'f':
            polygon = [int(item.split('/', 1)[0]) - 1 for item in values]
            groups[name].update(polygon)
            if name in SURFACE_GROUPS:
                for index in range(1, len(polygon) - 1):
                    triangles.extend((polygon[0], polygon[index], polygon[index + 1]))
    if len(vertices) != 19_158 or len(triangles) != 83_028 or not SURFACE_GROUPS <= groups.keys():
        raise ValueError('Unexpected MakeHuman topology.')
    return np.array(vertices, dtype=np.float32), np.array(triangles, dtype=np.uint16), groups


def read_rig(path, groups):
    definitions = json.loads(path.read_bytes())
    if len(definitions) != 53:
        raise ValueError('Expected the 53-bone MakeHuman game-engine rig.')
    bones = {}

    def bind_indices(endpoint):
        strategy = endpoint['strategy']
        if strategy == 'CUBE':
            return sorted(groups[endpoint['cube_name']])
        if strategy == 'MEAN':
            return endpoint['vertex_indices']
        raise ValueError(f'Unsupported MakeHuman bone endpoint strategy {strategy!r}.')

    def visit(name):
        if name not in bones:
            bone = definitions[name]
            parent = bone['parent'] or None
            if parent:
                visit(parent)
            bones[name] = [name, parent, bind_indices(bone['head']), bind_indices(bone['tail'])]

    for name in definitions:
        visit(name)
    return list(bones.values())


def read_skin(path, bones, size):
    data = json.loads(path.read_bytes())
    weights = data['weights']
    if data['license'] != 'CC0' or set(weights) != {bone[0] for bone in bones}:
        raise ValueError('Unexpected MakeHuman skin data.')
    influences = np.zeros((size, len(bones)), dtype=np.float32)
    for bone_index, (name, *_rest) in enumerate(bones):
        for vertex, weight in weights[name]:
            influences[vertex, bone_index] += weight
    indices = np.argsort(-influences, stable=True)[:, :4]
    values = np.take_along_axis(influences, indices, axis=1)
    unweighted = values[:, 0] <= 0
    indices[unweighted, 0] = next(i for i, bone in enumerate(bones) if bone[0] == 'Root')
    values[unweighted, 0] = 1
    values /= values.sum(axis=1, keepdims=True)
    return indices, values


def read_delta(path, size):
    raw = np.loadtxt(path, dtype=np.float32)
    delta = np.zeros((size, 3), dtype=np.float32)
    delta[raw[:, 0].astype(np.int32)] = raw[:, 1:4]
    return delta


def landmarks(vertices, groups, bones, dominant):
    surface = np.array(sorted(groups['body']))
    coords = vertices[surface]
    eyes = [sorted(groups[f'joint-{side}-eye-target']) for side in ('l', 'r')]
    eye_y = vertices[eyes, 1].mean()
    central = np.abs(coords[:, 0]) < .12
    nose_candidates = surface[central & (coords[:, 1] < eye_y - .10) & (coords[:, 1] > eye_y - .50)]
    nose = sorted(nose_candidates.tolist(), key=lambda i: -vertices[i, 2])[:2]
    nose_y = vertices[nose, 1].mean()
    mouth_candidates = surface[central & (coords[:, 1] < nose_y - .12) & (coords[:, 1] > nose_y - .23)]
    mouth = [int(max(mouth_candidates, key=lambda i: vertices[i, 2]))]
    result = {'face': {'nose': nose, 'mouth': mouth, 'leftEye': eyes[0], 'rightEye': eyes[1]}}
    bone_index = {bone[0]: i for i, bone in enumerate(bones)}
    for side in ('left', 'right'):
        foot = surface[dominant[surface] == bone_index['foot_' + side[0]]]
        toes = surface[dominant[surface] == bone_index['ball_' + side[0]]]
        floor = vertices[foot, 1].min()
        heel = foot[vertices[foot, 1] < floor + .26]
        values = np.abs(vertices[toes, 0])
        inner, outer = np.quantile(values, [.33, .66])
        result[side] = {
            'heel': sorted(heel.tolist(), key=lambda i: vertices[i, 2])[:2],
            'bigToe': sorted(toes[values <= inner].tolist(), key=lambda i: -vertices[i, 2])[:2],
            'smallToe': sorted(toes[values >= outer].tolist(), key=lambda i: -vertices[i, 2])[:2],
        }
    return result


def make_pack(cache):
    vertices, faces, groups = read_mesh(cache / 'base.obj')
    bones = read_rig(cache / RIG, groups)
    indices, weights = read_skin(cache / WEIGHTS, bones, len(vertices))
    payload = bytearray()

    def write(values, dtype):
        payload.extend(bytes(-len(payload) % 4))
        span = [len(payload), values.size]
        payload.extend(values.astype(dtype).tobytes())
        return span

    def morph(delta):
        scale = float(np.abs(delta).max()) / 30000
        if not scale:
            raise ValueError('An adult shape target unexpectedly has no deformation.')
        return [*write(np.round(delta / scale), '<i2'), scale]

    def delta(name):
        return read_delta(cache / (Path(name).name + '.target'), len(vertices))

    header = {
        'version': 1,
        'vertices': len(vertices),
        'faces': write(faces, '<u2'),
        'skinIndices': write(indices, '<u2'),
        'skinWeights': write(weights, '<f4'),
        'bones': bones,
        'body': {},
    }
    for sex in SEXES:
        targets = target_groups(sex)
        origins = targets['neutral'].values()
        neutral = vertices + sum(delta(path) for path in origins) / len(origins)
        body = {
            'neutral': write(neutral, '<f4'),
            'weightMuscle': {key: morph(delta(path)) for key, path in targets['weightMuscle'].items()},
            'height': [morph(delta(path)) for path in targets['height'].values()],
        }
        if sex == 'female':
            body['chest'] = [morph(delta(path)) for path in targets['chest'].values()]
            body['chestLegacyScale'] = .45
            body['chestDetail'] = {
                'lift': [morph(delta('breast-trans-down')), morph(delta('breast-trans-up'))],
                'roundness': [
                    morph(delta('breast-point-incr') + .65 * delta('breast-volume-vert-down')),
                    morph(delta('breast-point-decr') + .65 * delta('breast-volume-vert-up')),
                ],
                'inward': [morph(delta('breast-dist-incr')), morph(delta('breast-dist-decr'))],
            }
            header['landmarks'] = landmarks(neutral, groups, bones, indices[:, 0])
        else:
            body['muscleDetail'] = {
                key: [morph(sum(delta(f'{path}-{direction}') for path in group)) for direction in DETAIL_DIRECTIONS]
                for key, group in MUSCLE_DETAIL.items()
            }
        header['body'][sex] = body
    encoded = json.dumps(header, separators=(',', ':')).encode()
    prefix = b'EGLHUM01' + struct.pack('<I', len(encoded)) + encoded
    return gzip.compress(prefix + bytes(-len(prefix) % 4) + payload, compresslevel=9, mtime=0)


def embed_figure(page, data):
    marker = b'<script id="eagle-human-mesh" type="application/octet-stream">'
    html = page.read_bytes()
    before, opening, remaining = html.partition(marker)
    _, closing, after = remaining.partition(b'</script>')
    if not opening or not closing or marker in after:
        raise ValueError(f'Expected one adult mesh data block in {page}')
    page.write_bytes(before + opening + base64.b64encode(data) + closing + after)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--source-cache', type=Path, required=True)
    parser.add_argument('--fetch', action='store_true', help='Fetch CC0 source files from the pinned official repositories')
    parser.add_argument('--output', type=Path, default=PACK)
    args = parser.parse_args()
    if args.fetch:
        fetch_official(args.source_cache)
    data = make_pack(args.source_cache)
    args.output.write_bytes(data)
    if args.output.resolve() == PACK:
        embed_figure(ASSETS.parent / 'index.html', data)
    print(f'{len(data)} bytes  SHA-256 {sha256(data).hexdigest()}  {args.output}')


if __name__ == '__main__':
    main()
