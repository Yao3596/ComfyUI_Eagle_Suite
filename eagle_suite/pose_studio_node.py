"""Serve the pose workbench and read its committed ComfyUI outputs."""

import asyncio
import hashlib
import io
import json
import logging
import math
import re
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np
import torch
from aiohttp import web
from PIL import Image

from . import moss_layout_node, pose_exmr, pose_inference, pose_mesh
from .moss_layout_node import asset_path
from .pose_model_node import existing_model_asset
from .route_registry import route


_STUDIO = Path(__file__).resolve().parents[1] / 'prototypes' / 'eagle-pose-studio'
_ROUTE = '/eagle_pose_studio/studio'
_MAX_STATE = 4 * 1024 * 1024
_MAX_CAPTURE = 64 * 1024 * 1024
_MAX_PIXELS = 32 * 1024 * 1024
_OUTPUTS = {'white': '白模图', 'depth': '深度图', 'pose': 'OpenPose 姿态图'}

# Matches the files served by the standalone pose_server.py.
_STATIC = {
    'index.html', 'pose.css', 'pose.js', 'pose-format.js', 'rig.js', 'pose-ik.js', 'pose-landmarks.js', 'human-model.js', 'pose-skinning.js',
    'pose-actions.js', 'pose-video.js', 'pose-mocap.js', 'pose-sequence.js', 'modular-body.js',
    'assets/quaternius-mannequin.glb', 'assets/quaternius-mannequin.SOURCES.md',
    'assets/quaternius-mannequin.LICENSE.txt', 'vendor/LICENSE.three',
    'assets/eagle-human-adult-v1.bin.gz', 'assets/eagle-human-adult-v1.SOURCES.md', 'assets/eagle-human-adult-v1.CC0-1.0.md',
    'vendor/three.module.js', 'vendor/three.core.js', 'vendor/OrbitControls.js',
    'vendor/TransformControls.js', 'vendor/loaders/GLTFLoader.js', 'vendor/utils/BufferGeometryUtils.js',
}
_MEDIA = {
    '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.glb': 'model/gltf-binary',
    '.json': 'application/json',
    '.gz': 'application/octet-stream', '.md': 'text/markdown', '.txt': 'text/plain', '.three': 'text/plain', '.webp': 'image/webp',
}
_ACTION_PREVIEW = re.compile(r'assets/action-previews/[a-z][a-z0-9-]*\.webp')
_LOCAL_MODEL = re.compile(r'assets/local-models/(?:catalog\.json|[a-zA-Z0-9][a-zA-Z0-9._-]*\.glb)')


def _rigless_actor(pose):
    if pose.get('modelRigless') is not True:
        return False
    model = pose.get('model')
    if model == 'linked-mesh':
        return existing_model_asset(pose.get('meshAsset')) is not None
    if not isinstance(model, str) or not _LOCAL_MODEL.fullmatch(f'assets/local-models/{model}.glb'):
        return False
    try:
        catalog_path = (_STUDIO / 'assets/local-models/catalog.json').resolve()
        model_path = (_STUDIO / f'assets/local-models/{model}.glb').resolve()
        if (not catalog_path.is_relative_to(_STUDIO) or not model_path.is_relative_to(_STUDIO)
                or not model_path.is_file() or catalog_path.stat().st_size > _MAX_STATE):
            return False
        catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
    except (OSError, ValueError, RecursionError):
        return False
    return isinstance(catalog, list) and any(
        isinstance(entry, dict) and entry.get('id') == model and entry.get('rigless') is True for entry in catalog
    )


def _lighting_document(pose):
    rig = pose.get('light_rig')
    if rig is not None:
        if (not isinstance(rig, dict) or rig.get('schema') != 'eagle-lighting' or
                type(rig.get('version')) is not int or rig['version'] != 1 or
                not isinstance(rig.get('lights'), list) or not all(isinstance(light, dict) for light in rig['lights'])):
            raise ValueError('已保存的光照 JSON 无效，请从工作台重新应用到节点。')
        return rig

    # Older workflows have local settings but no resolved world-space light targets.
    legacy = pose.get('lighting')
    result = {'schema': 'eagle-lighting', 'version': 1, 'source': 'missing', 'ambient': None, 'lights': []}
    if isinstance(legacy, dict) and legacy:
        result.update(source='legacy', ambient=legacy.get('ambient'))
        slots = legacy.get('slots')
        if isinstance(slots, dict):
            result['lights'] = [{**slot, 'id': name} for name, slot in slots.items() if isinstance(slot, dict)]
        else:
            result['settings'] = legacy
    return result


def _json_text(document):
    """Keep vectors inline and wrap long OpenPose arrays on point boundaries."""
    encode = json.JSONEncoder(ensure_ascii=False, allow_nan=False).encode

    def format_value(value, indent='', key='', parent=''):
        if not value or not isinstance(value, (dict, list)):
            return encode(value)
        pad = indent + '  '
        if isinstance(value, dict):
            start, end = '{', '}'
            lines = (encode(name) + ': ' + format_value(item, pad, name, key) for name, item in value.items())
        elif all(type(n) in (int, float) for n in value):
            # Round only derived coordinates. Never quantize confidence, editable transforms or quaternions.
            if parent == 'joints_3d':
                value = [round(n, 6) or 0 for n in value]
            elif key.endswith('_keypoints_2d'):
                value = [n if i % 3 == 2 else round(n, 3) or 0 for i, n in enumerate(value)]
            if len(value) <= 9:
                return encode(value)
            width = 12 if key.endswith('_keypoints_3d') else 9
            start, end = '[', ']'
            lines = (encode(value[i:i + width])[1:-1] for i in range(0, len(value), width))
        else:
            start, end = '[', ']'
            lines = (format_value(item, pad, '', key) for item in value)
        return start + '\n' + pad + (',\n' + pad).join(lines) + '\n' + indent + end

    return format_value(document)


def _legacy_layout(pose, lighting, depth):
    """Old captures used a black background and a visible depth floor of 0.18."""
    image = depth[0, :, :, 0].numpy()
    height, width = image.shape
    # Only allocate row and column masks, even for high resolution captures.
    xs = np.flatnonzero(image.max(axis=0))
    ys = np.flatnonzero(image.max(axis=1))
    items = []
    caption = '空镜头'
    if xs.size and ys.size:
        static = pose.get('modelRigless') is True
        caption = '模型主体' if static else '人物'
        items.append({'label': 'object' if static else 'character', 'caption': caption,
                      'bbox': [int(xs[0]), int(ys[0]), int(xs[-1]) + 1, int(ys[-1]) + 1]})
    camera = pose.get('camera') if isinstance(pose.get('camera'), dict) else {}
    view = {k: camera[k] for k in ('azimuth', 'elevation', 'roll', 'distance', 'projection') if k in camera}
    people = pose['openpose']['people']
    return {
        'schema': 'eagle-layout', 'version': 1, 'width': width, 'height': height,
        'bbox_coord_space': 'abs', 'bbox_format': 'xyxy',
        'summary': {'caption': caption, 'canvas': 'single'}, 'prefix': '', 'suffix': '', 'items': items,
        'camera': camera, 'light_rig': lighting, 'view': view,
        'actor': {'model': pose.get('model'), 'position': pose.get('position'),
                  'rotation': pose.get('actorRotation'), 'rotation_order': pose.get('rotation_order'),
                  'joints_3d': pose.get('joints_3d', {}),
                  'pose_keypoints_2d': people[0]['pose_keypoints_2d'] if people else []},
    }


def _layout_documents(pose, dimensions, lighting, depth):
    generic = pose.get('universal_layout')
    if generic is None:
        generic = _legacy_layout(pose, lighting, depth)
    if (not isinstance(generic, dict) or generic.get('schema') != 'eagle-layout' or
            type(generic.get('version')) is not int or generic['version'] != 1 or
            (generic.get('width'), generic.get('height')) != dimensions or
            generic.get('bbox_coord_space') != 'abs' or generic.get('bbox_format') != 'xyxy' or
            not isinstance(generic.get('items'), list) or len(generic['items']) > 1):
        raise ValueError('已保存的通用布局与构图不符，请从工作台重新应用到节点。')
    # Compile with the director itself so its rounding and model-only fields are
    # authoritative even when the workflow carries a stale MOSS preview.
    summary, regions, prefix, suffix = moss_layout_node._layout(generic, dimensions)
    regions = moss_layout_node._scaled_regions(regions, dimensions, dimensions)
    _, moss = moss_layout_node._document_outputs(summary, regions, *dimensions, prefix, suffix)
    return moss, _json_text(generic)


def _pose_state(raw):
    if not isinstance(raw, str) or len(raw) > _MAX_STATE:
        raise ValueError('姿态工作台数据过大或不是 JSON 文本。')
    try:
        state = json.loads(raw)
    except (ValueError, RecursionError) as exc:
        raise ValueError('无法读取已保存的姿态，请重新打开工作台并应用到节点。') from exc
    pose = state.get('pose') if isinstance(state, dict) else None
    assets = state.get('assets') if isinstance(state, dict) else None
    if not isinstance(pose, dict) or not isinstance(assets, dict) or not all(assets.get(kind) for kind in _OUTPUTS):
        raise ValueError('请打开姿态工作台并点击「应用到节点」，保存三张输出图后再运行。')
    if pose.get('schema') != 'eagle-pose' or type(pose.get('version')) is not int or pose['version'] != 1:
        raise ValueError('已保存的 Eagle 姿态版本无效，请从工作台重新应用到节点。')
    dimensions = pose.get('image_size')
    if (not isinstance(dimensions, list) or len(dimensions) != 2 or
            any(type(value) is not int or not 1 <= value <= 16384 for value in dimensions) or
            dimensions[0] * dimensions[1] > _MAX_PIXELS):
        raise ValueError('已保存的姿态图像尺寸无效。')
    openpose = pose.get('openpose')
    people = openpose.get('people') if isinstance(openpose, dict) else None
    if not isinstance(people, list) or (not people and not _rigless_actor(pose)):
        raise ValueError('已保存的 OpenPose JSON 缺少人物。')
    for person in people:
        points = person.get('pose_keypoints_2d') if isinstance(person, dict) else None
        if (not isinstance(points, list) or len(points) not in (54, 75) or
                not all(type(value) in (int, float) and abs(value) < 1e12 and math.isfinite(value) for value in points)):
            raise ValueError('已保存的 OpenPose 关键点无效。')
    return assets, tuple(dimensions), pose, _lighting_document(pose)


def _captured_image(digest, dimensions, label):
    try:
        path = asset_path(digest)
        with path.open('rb') as stored:
            data = stored.read(_MAX_CAPTURE + 1)
    except (ValueError, OSError, RuntimeError) as exc:
        raise ValueError(f'找不到已保存的「{label}」，请从工作台重新应用到节点。') from exc
    if not data or len(data) > _MAX_CAPTURE or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f'「{label}」的 PNG 内容损坏或超过大小限制。')
    try:
        with Image.open(io.BytesIO(data)) as image:
            if image.format != 'PNG' or getattr(image, 'is_animated', False):
                raise ValueError(f'「{label}」必须是单帧 PNG 图像。')
            if image.size != dimensions:
                raise ValueError(f'「{label}」和已保存的姿态图像尺寸不一致，请重新应用到节点。')
            pixels = np.asarray(image.convert('RGB'), dtype=np.float32) / 255.0
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError(f'无法读取「{label}」的 PNG 图像，请重新应用到节点。') from exc
    return torch.from_numpy(pixels).unsqueeze(0)


class EaglePoseStudio:
    CATEGORY = '🦅 Eagle Suite/图像'
    FUNCTION = 'run'
    RETURN_TYPES = ('IMAGE', 'IMAGE', 'IMAGE', 'STRING', 'STRING', 'STRING', 'STRING', 'STRING')
    RETURN_NAMES = (*_OUTPUTS.values(), 'Eagle 姿态 JSON', 'OpenPose JSON', '光照 JSON', 'MOSS JSON', '通用 JSON')
    DESCRIPTION = '输出白模、深度、OpenPose 图和姿态、光照及构图数据。通用 JSON 可接入 MOSS 布局导演并保留画布尺寸。'

    @classmethod
    def INPUT_TYPES(cls):
        return {
            'required': {'pose_state': ('STRING', {'default': '{}', 'multiline': True, 'dynamicPrompts': False})},
            'optional': {
                'reference_image': ('IMAGE,VIDEO', {
                    'lazy': True,
                    'display_name': '参考图像 / 视频',
                    'tooltip': '接入图像、图像批次或 VIDEO。打开工作台点「读取连线」进行姿态识别或动捕，执行时输出已应用的姿态。',
                }),
                'model_mesh': ('MESH', {
                    'display_name': '角色网格',
                    'tooltip': '连接上游三维网格，在姿势工作台中载入并应用。',
                    'lazy': True,
                }),
            },
        }

    def check_lazy_status(self, pose_state='{}', reference_image=None, model_mesh=None):
        # The editor resolves the model through the preview node before applying captures.
        return []

    def run(self, pose_state='{}', reference_image=None, model_mesh=None):
        # The workbench uses both optional inputs during editing. Execution reads the applied pose.
        assets, dimensions, pose, lighting = _pose_state(pose_state)
        try:
            documents = tuple(_json_text(doc) for doc in (pose, pose['openpose'], lighting))
        except (ValueError, RecursionError) as exc:
            raise ValueError('姿态 JSON 含无效数值，请从工作台重新应用到节点。') from exc
        images = tuple(_captured_image(assets[kind], dimensions, label) for kind, label in _OUTPUTS.items())
        return (*images, *documents, *_layout_documents(pose, dimensions, lighting, images[1]))


def _request_authority(request):
    try:
        value = urlsplit(f'{request.scheme}://{request.host}')
        port = value.port or (443 if value.scheme == 'https' else 80)
    except ValueError as exc:
        raise ValueError('无法确认当前 ComfyUI 的服务地址。') from exc
    if not value.hostname or value.username is not None or value.path or value.query or value.fragment:
        raise ValueError('无法确认当前 ComfyUI 的服务地址。')
    return value.scheme, value.hostname, port


def _same_origin(request, authority):
    if request.headers.get('Sec-Fetch-Site') not in (None, 'none', 'same-origin'):
        return False
    origin = request.headers.get('Origin')
    if origin is None:
        return True
    try:
        parsed = urlsplit(origin)
        port = parsed.port or (443 if parsed.scheme == 'https' else 80)
        return (parsed.scheme, parsed.hostname, port) == authority and not (
            parsed.username is not None or parsed.path or parsed.query or parsed.fragment)
    except ValueError:
        return False


@route('GET', _ROUTE + '/api/models/status')
async def model_status(request):
    try:
        authority = _request_authority(request)
    except ValueError as exc:
        return web.json_response({'error': str(exc)}, status=400)
    if not _same_origin(request, authority):
        return web.json_response({'error': '请从同源姿态工作台读取模型状态。'}, status=403)
    models = await asyncio.to_thread(pose_inference.status)
    inventory = await asyncio.to_thread(pose_inference.mocap_inventory, statuses=models)
    exmr = await asyncio.to_thread(pose_exmr.status)
    return web.json_response({'models': models, 'inventory': inventory, 'exmr': exmr},
                             headers={'Cache-Control': 'no-store'})


@route('POST', _ROUTE + '/api/motion/exmr')
async def exmr_motion(request):
    try:
        authority = _request_authority(request)
    except ValueError as exc:
        return web.json_response({'error': str(exc)}, status=400)
    if not _same_origin(request, authority):
        return web.json_response({'error': '请从同源姿态工作台发起 ExMR 识别。'}, status=403)
    params = request.query
    if len(params) != 3 or set(params) != {'suffix', 'start', 'duration'}:
        return web.json_response({'error': '请提供视频扩展名、起始时间和片段时长。'}, status=400)
    try:
        clip = pose_exmr.parse_clip(params['suffix'], params['start'], params['duration'])
    except ValueError as exc:
        return web.json_response({'error': str(exc)}, status=400)
    limit = pose_exmr.MAX_VIDEO_BYTES
    too_large = {'error': '视频超过 256 MiB，请先截取较短的片段。'}
    if (request.content_length or 0) > limit:
        return web.json_response(too_large, status=413)
    with io.BytesIO() as data:
        async for chunk in request.content.iter_chunked(64 * 1024):
            if data.tell() + len(chunk) > limit:
                return web.json_response(too_large, status=413)
            data.write(chunk)
        if not data.tell():
            return web.json_response({'error': '请选择非空视频。'}, status=400)
        job = asyncio.create_task(pose_exmr.infer(data.getvalue(), *clip))
    try:
        # aiohttp does not always cancel handlers when the browser aborts a fetch.
        while not job.done():
            await asyncio.wait((job,), timeout=.25)
            if not job.done() and (request.transport is None or request.transport.is_closing()):
                return web.Response(status=499)
        result = job.result()
        payload = await asyncio.to_thread(json.dumps, result, allow_nan=False, separators=(',', ':'))
    except pose_exmr.Unavailable as exc:
        return web.json_response({'error': str(exc)}, status=503)
    except ValueError as exc:
        return web.json_response({'error': str(exc)}, status=422)
    except Exception:
        logging.getLogger(__name__).exception('Eagle Pose ExMR 推理失败')
        return web.json_response({'error': 'ExMR 未能返回动作，请查看服务端日志。'}, status=502)
    finally:
        if not job.done():
            job.cancel()
            await asyncio.gather(job, return_exceptions=True)
    return web.Response(text=payload, content_type='application/json', headers={'Cache-Control': 'no-store'})


@route('POST', _ROUTE + '/api/motion/npz')
async def import_motion(request):
    from .pose_motion import MAX_UPLOAD_BYTES, decode_motion
    try:
        authority = _request_authority(request)
    except ValueError as exc:
        return web.json_response({'error': str(exc)}, status=400)
    if not _same_origin(request, authority):
        return web.json_response({'error': '请从同源姿态工作台导入动作。'}, status=403)
    too_large = {'error': 'NPZ 文件超过 32 MiB，请先截取动作片段。'}
    if (request.content_length or 0) > MAX_UPLOAD_BYTES:
        return web.json_response(too_large, status=413)
    data = bytearray()
    async for chunk in request.content.iter_chunked(64 * 1024):
        if len(data) + len(chunk) > MAX_UPLOAD_BYTES:
            return web.json_response(too_large, status=413)
        data.extend(chunk)
    try:
        payload = await asyncio.to_thread(lambda: json.dumps(decode_motion(bytes(data)), allow_nan=False, separators=(',', ':')))
    except ValueError as exc:
        return web.json_response({'error': str(exc)}, status=422)
    return web.Response(text=payload, content_type='application/json', headers={'Cache-Control': 'no-store'})


@route('POST', _ROUTE + '/api/models/{model}/detect')
async def model_detect(request):
    try:
        authority = _request_authority(request)
    except ValueError as exc:
        return web.json_response({'error': str(exc)}, status=400)
    if not _same_origin(request, authority):
        return web.json_response({'error': '请从同源姿态工作台发起识别。'}, status=403)
    max_size = pose_inference.MAX_IMAGE
    size_error = {'error': '请选择一张不超过 24 MiB 的参考图。'}
    if request.content_length is not None and request.content_length > max_size:
        return web.json_response(size_error, status=413)
    data = bytearray()
    async for chunk in request.content.iter_chunked(64 * 1024):
        if len(data) + len(chunk) > max_size:
            return web.json_response(size_error, status=413)
        data.extend(chunk)
    try:
        result = await asyncio.to_thread(pose_inference.detect, request.match_info['model'], bytes(data))
    except pose_inference.ModelUnavailable as exc:
        return web.json_response({'error': str(exc)}, status=503)
    except ValueError as exc:
        return web.json_response({'error': str(exc)}, status=422)
    except Exception:
        logging.getLogger(__name__).exception('Eagle Pose 本机模型推理失败')
        return web.json_response({'error': '本机姿态模型未能返回结果，请查看 ComfyUI 控制台。'}, status=502)
    return web.json_response(result)


@route('GET', _ROUTE + '/{path:.*}')
async def studio_file(request):
    name = request.match_info['path'] or 'index.html'
    if name == pose_mesh.RESOURCE:
        try:
            status, headers, body = await asyncio.to_thread(
                pose_mesh.mesh_response, _STUDIO, request.headers.get('If-None-Match'),
            )
        except FileNotFoundError:
            raise web.HTTPNotFound()
        headers.update({'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN'})
        return web.Response(status=status, headers=headers, body=body)
    if name not in _STATIC and not _ACTION_PREVIEW.fullmatch(name) and not _LOCAL_MODEL.fullmatch(name):
        raise web.HTTPNotFound()
    path = (_STUDIO / name).resolve()
    if not path.is_relative_to(_STUDIO) or not path.is_file():
        raise web.HTTPNotFound()
    return web.FileResponse(path, headers={
        'Cache-Control': 'no-cache', 'Content-Type': _MEDIA[Path(name).suffix],
        'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN',
    })
