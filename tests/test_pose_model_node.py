import asyncio
import hashlib
import importlib
import json
import struct
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest
import torch
from aiohttp import web


PACKAGE = ModuleType('eagle_pose_model_test_package')
PACKAGE.__path__ = [str(Path(__file__).resolve().parents[1] / 'eagle_suite')]
sys.modules.setdefault(PACKAGE.__name__, PACKAGE)


@pytest.fixture
def pose_models():
    pytest.importorskip('comfy_execution.graph_utils')
    return importlib.import_module(f'{PACKAGE.__name__}.pose_model_node')


def test_hunyuan_expands_to_the_stock_image_to_native_mesh_pipeline(pose_models, monkeypatch):
    folder_paths = pytest.importorskip('folder_paths')
    checkpoints = ['other.safetensors', 'hunyuan_3d_v2.1.safetensors']
    monkeypatch.setattr(folder_paths, 'get_filename_list', lambda kind: checkpoints)
    node = pose_models.EagleHunyuan3DGenerate()
    assert node.RETURN_TYPES == ('MESH',)
    assert node.INPUT_TYPES()['required']['checkpoint'][0] == [checkpoints[1]]
    source_image = ['42', 0]
    result = node.generate(source_image, checkpoints[1], seed=123, steps=6)
    expanded = result['expand']
    ids = {entry['class_type']: name for name, entry in expanded.items()}

    def inputs(node_type):
        return expanded[ids[node_type]]['inputs']

    assert inputs('ImageFromBatch')['image'] == source_image
    assert inputs('ImageOnlyCheckpointLoader')['ckpt_name'] == checkpoints[1]
    assert inputs('ModelSamplingAuraFlow') == {'model': [ids['ImageOnlyCheckpointLoader'], 0], 'shift': 1.0}
    assert inputs('CLIPVisionEncode')['clip_vision'] == [ids['ImageOnlyCheckpointLoader'], 1]
    assert inputs('EmptyLatentHunyuan3Dv2') == {'resolution': 4096, 'batch_size': 1}
    sampler = inputs('KSampler')
    assert sampler['seed'] == 123 and sampler['steps'] == 6
    assert sampler['positive'] == [ids['Hunyuan3Dv2Conditioning'], 0]
    assert sampler['negative'] == [ids['Hunyuan3Dv2Conditioning'], 1]
    assert inputs('VAEDecodeHunyuan3D')['vae'] == [ids['ImageOnlyCheckpointLoader'], 2]
    assert inputs('VoxelToMesh')['voxel'] == [ids['VAEDecodeHunyuan3D'], 0]
    assert result['result'] == ([ids['VoxelToMesh'], 0],)


def test_hunyuan_reports_the_missing_checkpoint(pose_models, monkeypatch):
    folder_paths = pytest.importorskip('folder_paths')
    monkeypatch.setattr(folder_paths, 'get_filename_list', lambda kind: ['other.safetensors'])
    node = pose_models.EagleHunyuan3DGenerate()
    missing = node.INPUT_TYPES()['required']['checkpoint'][0][0]
    assert 'hunyuan_3d_v2.1.safetensors' in node.VALIDATE_INPUTS(missing)


def test_mesh_preview_writes_native_glb_with_vertex_color_and_serves_only_that_asset(pose_models, tmp_path, monkeypatch):
    geometry_types = pytest.importorskip('comfy_api.latest._util.geometry_types')
    monkeypatch.setattr(pose_models, '_model_asset_root', lambda: tmp_path)
    vertices = torch.tensor([[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [10.0, 10.0, 10.0]]])
    faces = torch.tensor([[[0, 1, 2], [3, 3, 3]]])
    mesh = geometry_types.MESH(vertices, faces, vertex_colors=torch.ones_like(vertices),
                               vertex_counts=torch.tensor([3]), face_counts=torch.tensor([1]))
    helper = pose_models.EaglePosePreviewMesh()
    first = helper.preview(mesh)['ui']['model_asset'][0]
    assert helper.preview(mesh)['ui']['model_asset'] == [first]
    storage = list(tmp_path.iterdir())
    assert len(storage) == 1
    encoded = storage[0].read_bytes()
    assert hashlib.sha256(encoded).hexdigest() == first
    magic, version, total, header_size = struct.unpack_from('<4sIII', encoded)
    assert (magic, version, total) == (b'glTF', 2, len(encoded))
    manifest = json.loads(encoded[20:20 + header_size])
    primitive = manifest['meshes'][0]['primitives'][0]
    assert 'COLOR_0' in primitive['attributes']
    assert manifest['accessors'][primitive['attributes']['POSITION']]['count'] == 3
    assert manifest['accessors'][primitive['indices']]['count'] == 3
    route = asyncio.run(pose_models.model_asset(SimpleNamespace(match_info={'digest': first})))
    assert isinstance(route, web.FileResponse)
    assert route.headers['Content-Type'] == 'model/gltf-binary'
    with pytest.raises(web.HTTPNotFound):
        asyncio.run(pose_models.model_asset(SimpleNamespace(match_info={'digest': '../outside'})))


def test_large_position_mesh_keeps_all_triangles_after_exact_welding(pose_models, monkeypatch):
    geometry_types = pytest.importorskip('comfy_api.latest._util.geometry_types')
    monkeypatch.setattr(pose_models, '_MAX_VERTICES', 4)
    vertices = torch.tensor([[[-0.0, 0., 0.], [1., 0., 0.], [1., 1., 0.],
                              [0., 0., 0.], [1., 1., 0.], [0., 1., 0.],
                              [999., 999., 999.]]])
    faces = torch.tensor([[[0, 1, 2], [3, 4, 5], [6, 6, 6]]])
    item = geometry_types.MESH(vertices, faces, vertex_counts=torch.tensor([6]), face_counts=torch.tensor([2]))
    encoded = pose_models._preview_glb(item)
    header_size = struct.unpack_from('<I', encoded, 12)[0]
    manifest = json.loads(encoded[20:20 + header_size])
    primitive = manifest['meshes'][0]['primitives'][0]
    data_start = 28 + header_size

    def rows(index, dtype, components):
        accessor = manifest['accessors'][index]
        view = manifest['bufferViews'][accessor['bufferView']]
        offset = data_start + view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
        return list(struct.iter_unpack('<' + dtype * components,
                                     encoded[offset:offset + accessor['count'] * components * 4]))

    positions = rows(primitive['attributes']['POSITION'], 'f', 3)
    indices = rows(primitive['indices'], 'I', 1)
    assert len(positions) == 4
    assert [positions[index] for index, in indices] == [tuple(position) for position in vertices[0, :6].tolist()]
    assert vertices.shape[1] == item.vertices.shape[1] == 7 and torch.signbit(item.vertices[0, 0, 0])


def test_large_colored_mesh_does_not_discard_authored_vertex_attributes(pose_models, monkeypatch):
    geometry_types = pytest.importorskip('comfy_api.latest._util.geometry_types')
    monkeypatch.setattr(pose_models, '_MAX_VERTICES', 3)
    vertices = torch.tensor([[[0., 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 0., 0.]]])
    faces = torch.tensor([[[0, 1, 2], [3, 1, 2]]])
    colors = torch.tensor([[[1., 0., 0.], [0., 1., 0.], [0., 0., 1.], [0., 0., 0.]]])
    with pytest.raises(ValueError, match='顶点属性'):
        pose_models._preview_glb(geometry_types.MESH(vertices, faces, vertex_colors=colors))


@pytest.mark.parametrize(('vertices', 'faces'), [
    ([[[float('nan'), 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]], [[[0, 1, 2]]]),
    ([[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]], [[[0, 1, 3]]]),
])
def test_mesh_preview_rejects_invalid_geometry_before_persisting(pose_models, tmp_path, monkeypatch, vertices, faces):
    geometry_types = pytest.importorskip('comfy_api.latest._util.geometry_types')
    monkeypatch.setattr(pose_models, '_model_asset_root', lambda: tmp_path)
    helper = pose_models.EaglePosePreviewMesh()
    with pytest.raises(ValueError, match='网格'):
        helper.preview(geometry_types.MESH(torch.tensor(vertices), torch.tensor(faces)))
    assert list(tmp_path.iterdir()) == []
