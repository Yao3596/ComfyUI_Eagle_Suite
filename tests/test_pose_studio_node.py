import asyncio
import hashlib
import importlib
import io
import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock

import pytest
import torch
from aiohttp import web
from PIL import Image


PACKAGE = ModuleType('eagle_pose_node_test_package')
PACKAGE.__path__ = [str(Path(__file__).resolve().parents[1] / 'eagle_suite')]
sys.modules.setdefault(PACKAGE.__name__, PACKAGE)
MODULE = importlib.import_module(f'{PACKAGE.__name__}.pose_studio_node')
NODE = MODULE.EaglePoseStudio()


def capture(size=(16, 20), color=(180, 90, 0), image_format='PNG'):
    data = io.BytesIO()
    Image.new('RGB', size, color).save(data, image_format)
    return data.getvalue()


def workflow_state(tmp_path, monkeypatch):
    monkeypatch.setattr(MODULE, 'asset_path', lambda digest: tmp_path / digest)

    def save(data):
        key = hashlib.sha256(data).hexdigest()
        (tmp_path / key).write_bytes(data)
        return key

    pose = {
        'schema': 'eagle-pose', 'version': 1, 'image_size': [16, 20],
        'openpose': {'version': 1.3, 'people': [{'pose_keypoints_2d': [3, 4, 1] * 18}]},
    }
    return {'pose': pose, 'assets': {kind: save(capture(color=(component, 0, 0)))
                                    for kind, component in zip(('white', 'depth', 'pose'), (20, 90, 180))}}, save


def test_pose_node_declares_optional_reference_image():
    inputs = NODE.INPUT_TYPES()
    assert list(inputs['required']) == ['pose_state']
    image_type, options = inputs.get('optional', {}).get('reference_image', (None, {}))
    assert image_type == 'IMAGE,VIDEO'
    assert options['lazy'] is True
    assert options['display_name'] == '参考图像 / 视频'


def test_pose_node_accepts_an_optional_mesh_without_changing_the_committed_outputs(tmp_path, monkeypatch):
    mesh_type, options = NODE.INPUT_TYPES().get('optional', {}).get('model_mesh', (None, {}))
    assert mesh_type == 'MESH'
    assert options['display_name'] == '角色网格'
    value, _ = workflow_state(tmp_path, monkeypatch)
    saved = NODE.run(json.dumps(value))
    connected = NODE.run(json.dumps(value), model_mesh=object())
    assert all(torch.equal(before, after) for before, after in zip(saved[:3], connected[:3]))
    assert connected[3:] == saved[3:]


@pytest.mark.parametrize('reference_connected', [False, True])
@pytest.mark.parametrize('retired_capture', [False, True])
def test_pose_node_returns_saved_images_and_json(tmp_path, monkeypatch, reference_connected, retired_capture):
    value, _ = workflow_state(tmp_path, monkeypatch)
    if retired_capture:
        value['assets']['lineart'] = '1' * 64
    detect = Mock()
    monkeypatch.setattr(MODULE.pose_inference, 'detect', detect)
    inputs = {'pose_state': json.dumps(value)}
    if reference_connected:
        inputs['reference_image'] = torch.ones((1, 7, 9, 3))
    result = NODE.run(**inputs)
    detect.assert_not_called()
    assert NODE.RETURN_TYPES == ('IMAGE',) * 3 + ('STRING',) * 5
    assert NODE.RETURN_NAMES == ('白模图', '深度图', 'OpenPose 姿态图', 'Eagle 姿态 JSON', 'OpenPose JSON',
                                 '光照 JSON', 'MOSS JSON', '通用 JSON')
    assert len(result) == 8
    for index, color in enumerate((20, 90, 180)):
        image = result[index]
        assert image.shape == (1, 20, 16, 3) and image.dtype == torch.float32
        assert image[0, 0, 0].tolist() == pytest.approx([color / 255, 0, 0])
    assert json.loads(result[3]) == value['pose']
    assert json.loads(result[4]) == value['pose']['openpose']
    lighting, moss, layout = map(json.loads, result[5:])
    assert lighting == {'schema': 'eagle-lighting', 'version': 1, 'source': 'missing', 'ambient': None, 'lights': []}
    assert layout['light_rig'] == lighting
    assert layout['items'][0]['bbox'] == [0, 0, 16, 20]
    assert layout['actor']['pose_keypoints_2d'] == [3, 4, 1] * 18
    assert moss['items'][0]['bbox'] == [-10, -8, 10, 8]


def test_pose_recompiles_moss_from_the_saved_layout_and_preserves_lights(tmp_path, monkeypatch):
    value, _ = workflow_state(tmp_path, monkeypatch)
    light_rig = {'schema': 'eagle-lighting', 'version': 1, 'lights': [{'id': 'key', 'intensity': 0.75}]}
    layout = {'schema': 'eagle-layout', 'version': 1, 'width': 16, 'height': 20,
              'bbox_coord_space': 'abs', 'bbox_format': 'xyxy',
              'items': [{'label': 'character', 'caption': '人物', 'bbox': [1, 4, 13, 19]}]}
    value['pose'].update(light_rig=light_rig, universal_layout=layout, moss={'items': []})
    result = NODE.run(json.dumps(value))
    assert json.loads(result[5]) == light_rig
    moss = json.loads(result[6])
    assert moss['bbox_coord_space'] == 'abs_centralized' and moss['bbox_format'] == 'yxyx'
    assert moss['items'][0]['bbox'] == [-6, -7, 9, 5]
    assert json.loads(result[7]) == layout
    layout['width'] = 17
    with pytest.raises(ValueError, match='通用布局'):
        NODE.run(json.dumps(value))
    layout['width'] = 16
    light_rig['lights'] = [None]
    with pytest.raises(ValueError, match='光照'):
        NODE.run(json.dumps(value))


def test_pose_node_requires_applied_captures_valid_format_and_matching_dimensions(tmp_path, monkeypatch):
    with pytest.raises(ValueError, match='应用到节点'):
        NODE.run('{}')
    value, save = workflow_state(tmp_path, monkeypatch)
    value['assets']['depth'] = save(capture(size=(15, 20)))
    with pytest.raises(ValueError, match='尺寸'):
        NODE.run(json.dumps(value))
    value['assets']['depth'] = save(capture(image_format='JPEG'))
    with pytest.raises(ValueError, match='PNG'):
        NODE.run(json.dumps(value))


def test_rejects_invalid_openpose_json_and_missing_capture(tmp_path, monkeypatch):
    value, _ = workflow_state(tmp_path, monkeypatch)
    white = value['assets'].pop('white')
    with pytest.raises(ValueError, match='应用到节点'):
        NODE.run(json.dumps(value))
    value['assets']['white'] = white
    value['pose']['openpose']['people'][0]['pose_keypoints_2d'].append(999)
    with pytest.raises(ValueError, match='OpenPose'):
        NODE.run(json.dumps(value))


def test_empty_openpose_is_allowed_only_for_a_persisted_linked_rigless_model(tmp_path, monkeypatch):
    models = importlib.import_module(f'{PACKAGE.__name__}.pose_model_node')
    model_root = tmp_path / 'models'
    monkeypatch.setattr(models, '_model_asset_root', lambda: model_root)
    value, _ = workflow_state(tmp_path, monkeypatch)
    pose = value['pose']
    pose['openpose']['people'] = []
    digest = models._persist_model_asset(b'glTF-example')
    pose.update(model='linked-mesh', modelRigless=True, meshAsset=digest)
    assert json.loads(NODE.run(json.dumps(value))[4])['people'] == []
    for bad in ({'modelRigless': False}, {'meshAsset': '2' * 64}, {'meshAsset': '../outside'}):
        value['pose'] = {**pose, **bad}
        with pytest.raises(ValueError, match='OpenPose'):
            NODE.run(json.dumps(value))


def test_empty_openpose_is_allowed_only_for_registered_local_rigless_models(tmp_path, monkeypatch):
    value, _ = workflow_state(tmp_path, monkeypatch)
    local = tmp_path / 'assets' / 'local-models'
    local.mkdir(parents=True)
    catalog = [{'id': 'stone-statue', 'rigless': True}, {'id': 'rigged-person', 'rigless': False}]
    (local / 'catalog.json').write_text(json.dumps(catalog), encoding='utf-8')
    (local / 'stone-statue.glb').touch()
    (local / 'rigged-person.glb').touch()
    monkeypatch.setattr(MODULE, '_STUDIO', tmp_path)
    pose = value['pose']
    pose['openpose']['people'] = []
    pose.update(model='stone-statue', modelRigless=True)
    assert json.loads(NODE.run(json.dumps(value))[4])['people'] == []
    for bad in ({'model': 'rigged-person'}, {'model': 'human-female'}, {'modelRigless': False}):
        value['pose'] = {**pose, **bad}
        with pytest.raises(ValueError, match='OpenPose'):
            NODE.run(json.dumps(value))


def request(headers=None, host='localhost:8760', payload=b'', model='wholebody'):
    async def iter_chunked(_):
        yield payload

    return SimpleNamespace(host=host, scheme='http', headers=headers or {}, content_length=len(payload),
                           transport=SimpleNamespace(get_extra_info=lambda key: ('127.0.0.1', 8760) if key == 'sockname' else None),
                           content=SimpleNamespace(iter_chunked=iter_chunked), match_info={'model': model})


def test_model_status_and_detection_use_eagle_models(monkeypatch):
    models = {'wholebody': {'available': True, 'detail': 'WholeBody CPU'},
              'sam3d': {'available': False, 'detail': 'Missing weights'}}
    detect = Mock(return_value={'pose': {'people': []}, 'provider': 'WholeBody'})
    monkeypatch.setattr(MODULE.pose_inference, 'status', lambda: models)
    monkeypatch.setattr(MODULE.pose_inference, 'detect', detect)

    status = asyncio.run(MODULE.model_status(request()))
    assert json.loads(status.body)['models'] == models
    assert 'smplx' in [item['id'] for item in json.loads(status.body)['inventory']]

    data = capture()
    accepted = asyncio.run(MODULE.model_detect(request({
        'Origin': 'http://localhost:8760', 'Content-Type': 'image/png',
    }, payload=data)))
    assert accepted.status == 200
    assert json.loads(accepted.body) == detect.return_value
    detect.assert_called_once_with('wholebody', data)

    for blocked in (request({'Origin': 'http://evil.invalid:8760'}, payload=data),
                    request({'Sec-Fetch-Site': 'cross-site'}, payload=data)):
        assert asyncio.run(MODULE.model_detect(blocked)).status == 403
    assert detect.call_count == 1


def test_local_inference_normalizes_image_and_rejects_unknown_models_and_corrupt_input(monkeypatch):
    module = importlib.import_module(f'{PACKAGE.__name__}.pose_inference')
    received = []

    def infer(path, model_root):
        with Image.open(path) as image:
            received.append((image.format, image.mode, image.size, model_root))
        return {'people': []}

    backend = SimpleNamespace(status=lambda model_root: {'available': True}, infer=infer)
    monkeypatch.setattr(module, '_backend', lambda model: backend)
    output = module.detect('wholebody', capture(image_format='JPEG'))
    assert received == [('PNG', 'RGB', (16, 20), None)]
    assert output['pose'] == {'people': []}
    with pytest.raises(ValueError, match='模型'):
        module.detect('missing', capture())
    with pytest.raises(ValueError, match='参考图'):
        module.detect('wholebody', b'broken input')


def test_pose_static_routes_accept_only_declared_assets():
    result = asyncio.run(MODULE.studio_file(SimpleNamespace(match_info={'path': 'vendor/loaders/GLTFLoader.js'})))
    assert isinstance(result, web.FileResponse)
    assert result.headers['Content-Type'] == 'text/javascript'
    human = asyncio.run(MODULE.studio_file(SimpleNamespace(match_info={'path': 'assets/eagle-human-adult-v1.bin.gz'})))
    assert isinstance(human, web.FileResponse)
    assert human.headers['Content-Type'] == 'application/octet-stream'
    with pytest.raises(web.HTTPNotFound):
        asyncio.run(MODULE.studio_file(SimpleNamespace(match_info={'path': '../README.md'})))


@pytest.mark.parametrize('name', ('pose-lineart.js', 'pose-lineart-guides.js'))
def test_pose_static_routes_do_not_serve_retired_lineart_modules(name, tmp_path, monkeypatch):
    (tmp_path / name).write_text('export {};', encoding='utf-8')
    monkeypatch.setattr(MODULE, '_STUDIO', tmp_path)
    with pytest.raises(web.HTTPNotFound):
        asyncio.run(MODULE.studio_file(SimpleNamespace(match_info={'path': name})))


def test_workbench_serves_the_model_inline_and_revalidates_it_without_resending_the_mesh():
    request = SimpleNamespace(match_info={'path': 'assets/eagle-human-adult-v1.mesh'}, headers={})
    result = asyncio.run(MODULE.studio_file(request))
    assert result.status == 200 and result.body.startswith(b'EGLHUM01')
    assert result.content_type == 'application/vnd.eagle.pose-mesh'
    assert result.headers['Content-Disposition'] == 'inline'
    request.headers['If-None-Match'] = result.headers['ETag']
    cached = asyncio.run(MODULE.studio_file(request))
    assert cached.status == 304 and not cached.body


def test_pose_previews_use_the_webp_type_and_fixed_asset_folder(tmp_path, monkeypatch):
    previews = tmp_path / 'assets' / 'action-previews'
    previews.mkdir(parents=True)
    (previews / 'two-hand-heart.webp').touch()
    (previews / 'other.txt').touch()
    (tmp_path / 'outside.webp').touch()
    monkeypatch.setattr(MODULE, '_STUDIO', tmp_path)
    result = asyncio.run(MODULE.studio_file(SimpleNamespace(match_info={'path': 'assets/action-previews/two-hand-heart.webp'})))
    assert result.headers['Content-Type'] == 'image/webp'
    for path in ('assets/action-previews/missing.webp', 'assets/action-previews/other.txt', 'assets/action-previews/../../outside.webp'):
        with pytest.raises(web.HTTPNotFound):
            asyncio.run(MODULE.studio_file(SimpleNamespace(match_info={'path': path})))


def test_studio_serves_the_local_actor_catalog_and_glbs_only(tmp_path, monkeypatch):
    local = tmp_path / 'assets' / 'local-models'
    local.mkdir(parents=True)
    for name in ('catalog.json', 'twin-arms.glb', 'source.txt'):
        (local / name).touch()
    monkeypatch.setattr(MODULE, '_STUDIO', tmp_path)
    for name, content_type in (('catalog.json', 'application/json'), ('twin-arms.glb', 'model/gltf-binary')):
        request = SimpleNamespace(match_info={'path': f'assets/local-models/{name}'})
        assert asyncio.run(MODULE.studio_file(request)).headers['Content-Type'] == content_type
    with pytest.raises(web.HTTPNotFound):
        asyncio.run(MODULE.studio_file(SimpleNamespace(match_info={'path': 'assets/local-models/source.txt'})))
