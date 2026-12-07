"""Generate native Comfy meshes and make them available to the pose editor."""

import hashlib
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np
import torch
from aiohttp import web

from .route_registry import route


_RECOMMENDED_CHECKPOINT = 'hunyuan_3d_v2.1.safetensors'
_MISSING_CHECKPOINT = '未安装 Hunyuan3D 检查点'
_CHECKPOINT_PATTERN = re.compile(r'hunyuan[\W_]*3d|hy[\W_]*3d', re.IGNORECASE)
_MAX_VERTICES = 2_000_000
_MAX_RAW_VERTICES = 12_000_000
_MAX_FACES = 4_000_000
_MAX_TEXTURE_SIDE = 4096
_MAX_GLB = 128 * 1024 * 1024


def _checkpoint_names():
    import folder_paths

    names = [name for name in folder_paths.get_filename_list('checkpoints') if _CHECKPOINT_PATTERN.search(name)]
    return sorted(names, key=lambda name: (not name.replace('\\', '/').lower().endswith(_RECOMMENDED_CHECKPOINT),
                                           name.casefold()))


class EagleHunyuan3DGenerate:
    CATEGORY = '🦅 Eagle Suite/图像'
    FUNCTION = 'generate'
    RETURN_TYPES = ('MESH',)
    RETURN_NAMES = ('角色网格',)
    DESCRIPTION = '使用本机 Hunyuan3D 图像检查点从单张图生成三角网格，可连接角色姿势工作台。'

    @classmethod
    def INPUT_TYPES(cls):
        return {'required': {
            'image': ('IMAGE', {'rawLink': True, 'display_name': '角色图像', 'tooltip': '图像批次取第一张。'}),
            'checkpoint': (_checkpoint_names() or [_MISSING_CHECKPOINT], {'display_name': '检查点'}),
            'seed': ('INT', {'default': 0, 'min': 0, 'max': 0xffffffffffffffff, 'control_after_generate': True}),
            'steps': ('INT', {'default': 30, 'min': 1, 'max': 100, 'display_name': '采样步数'}),
            'octree_resolution': ('INT', {'default': 256, 'min': 16, 'max': 512, 'display_name': '网格分辨率'}),
        }}

    @classmethod
    def VALIDATE_INPUTS(cls, checkpoint):
        if checkpoint not in _checkpoint_names():
            return f'找不到可用的 Hunyuan3D 检查点。请将 {_RECOMMENDED_CHECKPOINT} 放入 ComfyUI/models/checkpoints。'
        return True

    def generate(self, image, checkpoint, seed=0, steps=30, octree_resolution=256):
        from comfy_execution.graph_utils import GraphBuilder

        validation = self.VALIDATE_INPUTS(checkpoint)
        if validation is not True:
            raise ValueError(validation)

        graph = GraphBuilder()
        source = graph.node('ImageFromBatch', image=image, batch_index=0, length=1)
        loader = graph.node('ImageOnlyCheckpointLoader', ckpt_name=checkpoint)
        sampling = graph.node('ModelSamplingAuraFlow', model=loader.out(0), shift=1.0)
        vision = graph.node('CLIPVisionEncode', clip_vision=loader.out(1), image=source.out(0), crop='center')
        condition = graph.node('Hunyuan3Dv2Conditioning', clip_vision_output=vision.out(0))
        latent = graph.node('EmptyLatentHunyuan3Dv2', resolution=4096, batch_size=1)
        sampled = graph.node('KSampler', model=sampling.out(0), seed=seed, steps=steps, cfg=5.0,
                             sampler_name='euler', scheduler='normal', denoise=1.0,
                             positive=condition.out(0), negative=condition.out(1), latent_image=latent.out(0))
        decoded = graph.node('VAEDecodeHunyuan3D', samples=sampled.out(0), vae=loader.out(2),
                             num_chunks=8000, octree_resolution=octree_resolution)
        mesh = graph.node('VoxelToMesh', voxel=decoded.out(0), algorithm='surface net', threshold=0.6)
        return {'result': (mesh.out(0),), 'expand': graph.finalize()}


def _model_asset_root():
    import folder_paths

    return Path(folder_paths.get_user_directory()) / 'default' / 'eagle_pose_studio' / 'model_assets'


def _model_asset_path(digest):
    if not isinstance(digest, str) or not re.fullmatch(r'[0-9a-f]{64}', digest):
        raise ValueError('角色网格资源标识无效。')
    root = _model_asset_root().resolve()
    path = root / f'{digest}.glb'
    if path.is_symlink() or path.resolve().parent != root:
        raise ValueError('角色网格资源路径无效。')
    return path


def _persist_model_asset(data):
    digest = hashlib.sha256(data).hexdigest()
    target = _model_asset_path(digest)
    if target.is_file():
        return digest
    target.parent.mkdir(parents=True, exist_ok=True)
    scratch = None
    try:
        with NamedTemporaryFile(dir=target.parent, prefix='.model-', delete=False) as stream:
            scratch = Path(stream.name)
            stream.write(data)
        try:
            os.replace(scratch, target)
        except PermissionError:
            if not target.is_file():
                raise
    finally:
        if scratch is not None:
            scratch.unlink(missing_ok=True)
    return digest


def existing_model_asset(digest):
    try:
        path = _model_asset_path(digest)
        if path.is_file() and 0 < path.stat().st_size <= _MAX_GLB:
            return path
    except (ValueError, OSError):
        pass
    return None


@route('GET', '/eagle_pose_studio/model_assets/{digest}')
async def model_asset(request):
    path = existing_model_asset(request.match_info['digest'])
    if path is None:
        raise web.HTTPNotFound()
    return web.FileResponse(path, headers={
        'Content-Type': 'model/gltf-binary', 'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
    })


def _weld_preview_positions(vertices, faces):
    # Marching cubes may emit the same XYZ for each adjacent quad. Keep the original
    # float32 positions and triangle order while addressing identical vertices only once.
    positions = np.array(vertices.detach().to(device='cpu', dtype=torch.float32).numpy(), copy=True, order='C')
    positions[positions == 0] = 0
    packed = positions.view(np.dtype((np.void, positions.dtype.itemsize * 3))).reshape(-1)
    unique, remap = np.unique(packed, return_inverse=True)
    if len(unique) > _MAX_VERTICES:
        raise ValueError(f'角色网格仍有 {len(unique):,} 个不同顶点，请降低网格分辨率。')
    compact = unique.view(positions.dtype).reshape(-1, 3)
    remapped_faces = remap[faces.cpu().numpy()].astype(np.int32, copy=False)
    return torch.from_numpy(compact).unsqueeze(0), torch.from_numpy(remapped_faces).unsqueeze(0)


def _preview_glb(mesh):
    from comfy_api.latest import Types
    from comfy_extras.nodes_save_3d import get_mesh_batch_item, mesh_item_to_glb_bytes

    if (not isinstance(mesh, Types.MESH) or mesh.vertices.ndim != 3 or mesh.faces.ndim != 3
            or mesh.vertices.shape[-1] != 3 or mesh.faces.shape[-1] != 3
            or not mesh.vertices.shape[0] or mesh.vertices.shape[0] != mesh.faces.shape[0]):
        raise ValueError('角色网格必须是有效的 ComfyUI MESH。')
    if mesh.vertex_counts is not None:
        vertex_count = int(mesh.vertex_counts[0].item())
        face_count = int(mesh.face_counts[0].item())
        if not 0 < vertex_count <= mesh.vertices.shape[1] or not 0 < face_count <= mesh.faces.shape[1]:
            raise ValueError('角色网格的顶点或三角面数量无效。')
    vertices, faces, colors, uvs, normals = get_mesh_batch_item(mesh, 0)
    if not len(vertices) or not len(faces):
        raise ValueError('角色网格为空。')
    if len(vertices) > _MAX_RAW_VERTICES or len(faces) > _MAX_FACES:
        raise ValueError(f'角色网格含 {len(vertices):,} 个顶点和 {len(faces):,} 个三角面，超过预览限制。')
    if (faces.is_floating_point() or faces.is_complex() or faces.dtype == torch.bool
            or not torch.isfinite(vertices.float()).all().item()):
        raise ValueError('角色网格包含无效的顶点坐标或三角面。')
    checked_faces = faces.to(torch.int64)
    if checked_faces.min().item() < 0 or checked_faces.max().item() >= len(vertices):
        raise ValueError('角色网格的三角面索引超出顶点范围。')
    tangents = mesh.tangents[0, :len(vertices)] if mesh.tangents is not None else None
    attributes = (colors, uvs, normals, tangents)
    textures = (mesh.texture, mesh.metallic_roughness, mesh.normal_map, mesh.emissive)
    for attribute in attributes:
        if attribute is not None and (len(attribute) != len(vertices) or not torch.isfinite(attribute.float()).all().item()):
            raise ValueError('角色网格包含无效的纹理坐标、顶点颜色或法线。')
    for texture in textures:
        if texture is None:
            continue
        if (texture.ndim != 4 or not texture.shape[0] or texture.shape[-1] != 3
                or any(not 0 < side <= _MAX_TEXTURE_SIDE for side in texture.shape[1:3])
                or not torch.isfinite(texture[0]).all().item()):
            raise ValueError('角色网格纹理无效或超过 4096 × 4096，请降低纹理分辨率。')
    if len(vertices) > _MAX_VERTICES:
        if any(attribute is not None for attribute in (*attributes, *textures)):
            raise ValueError(f'角色网格有 {len(vertices):,} 个顶点并含顶点属性，请先降低网格分辨率以保留贴图和法线。')
        preview_vertices, preview_faces = _weld_preview_positions(vertices, checked_faces)
        mesh = Types.MESH(preview_vertices, preview_faces, unlit=mesh.unlit,
                          occlusion_in_mr=mesh.occlusion_in_mr, material=mesh.material)
    data = mesh_item_to_glb_bytes(mesh, 0)
    if data is None or len(data) > _MAX_GLB:
        raise ValueError('角色网格预览超过 128 MiB，请降低网格或纹理分辨率。')
    return data


class EaglePosePreviewMesh:
    CATEGORY = '🦅 Eagle Suite/内部'
    FUNCTION = 'preview'
    RETURN_TYPES = ()
    OUTPUT_NODE = True
    DEV_ONLY = True
    DESCRIPTION = '为 Eagle 角色姿势工作台暂存已连接网格的第一项预览。'

    @classmethod
    def INPUT_TYPES(cls):
        return {'required': {'mesh': ('MESH',)}}

    def preview(self, mesh):
        with torch.no_grad():
            digest = _persist_model_asset(_preview_glb(mesh))
        return {'ui': {'model_asset': [digest]}}
