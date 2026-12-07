"""Local image inference shared by the ComfyUI node and its standalone editor."""

import importlib
import io
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock


MAX_IMAGE = 24 * 1024 * 1024
_MAX_PIXELS = 32 * 1024 * 1024
_MODELS = {
    'sam3d': ('pose_sam3d', 'sam3d_body', 'SAM 3D Body'),
    'wholebody': ('pose_wholebody', 'wholebody', 'WholeBody · DWPose'),
}
_inference_lock = Lock()


class ModelUnavailable(ValueError):
    pass


def _backend(model):
    name = _MODELS[model][0]
    return importlib.import_module(f'.{name}', __package__) if __package__ else importlib.import_module(name)


def _root(model, models_dir):
    return Path(models_dir) / 'eagle_pose' / _MODELS[model][1] if models_dir else None


def status(models_dir=None):
    statuses = {}
    for model, (_, _, label) in _MODELS.items():
        try:
            info = _backend(model).status(_root(model, models_dir))
        except (ImportError, OSError, RuntimeError) as exc:
            info = {'available': False, 'detail': f'{label} 无法初始化（{exc}）。'}
        statuses[model] = {'provider': label, **info, 'available': info.get('available') is True}
    return statuses


def detect(model, data, models_dir=None):
    if model not in _MODELS:
        raise ValueError('请选择 SAM 3D Body 或 WholeBody 模型。')
    if not 0 < len(data) <= MAX_IMAGE:
        raise ValueError('请选择一张不超过 24 MiB 的参考图。')
    from PIL import Image, ImageOps

    root = _root(model, models_dir)
    try:
        backend = _backend(model)
        readiness = backend.status(root)
    except (ImportError, OSError, RuntimeError) as exc:
        raise ModelUnavailable(f'本机模型未就绪（{exc}）。') from exc
    if not readiness.get('available'):
        raise ModelUnavailable(readiness.get('detail') or '本机模型未就绪。')

    with TemporaryDirectory(prefix='eagle-pose-') as directory:
        photo = Path(directory) / 'reference.png'
        try:
            with Image.open(io.BytesIO(data)) as opened:
                if opened.width * opened.height > _MAX_PIXELS or getattr(opened, 'is_animated', False):
                    raise ValueError('请选择不超过 3200 万像素的单帧参考图。')
                ImageOps.exif_transpose(opened).convert('RGB').save(photo)
        except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
            raise ValueError('无法读取这张参考图。') from exc
        if not _inference_lock.acquire(blocking=False):
            raise ModelUnavailable('正在估计另一张参考图，请稍后重试。')
        try:
            result = backend.infer(photo, root)
        finally:
            _inference_lock.release()
    return {'pose': result, 'provider': _MODELS[model][2]}
