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
    'mediapipe': ('pose_mediapipe', 'mediapipe', 'MediaPipe · 姿态与手指'),
}
_RGBMOCAP_FILES = (
    ('handflow_hamer', 'RGBMocap · HandFlow · HaMeR', 'handflow/hamer.ckpt'),
    ('handflow_mean_params', 'RGBMocap · MANO 平均参数', 'handflow/mano_mean_params.npz'),
    ('handflow_config', 'RGBMocap · HandFlow 配置', 'handflow/model_config.yaml'),
    ('mano_right', 'RGBMocap · MANO Right', 'body_models/mano/MANO_RIGHT.pkl'),
    ('yolov8x', 'RGBMocap · YOLOv8x', 'yolo/yolov8x.pt'),
)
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


def _has_file(path):
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def mocap_inventory(models_dir=None, *, statuses=None):
    """Report runnable backends separately from optional files, without loading optional weights."""
    if __package__:
        from . import pose_exmr
    else:
        import pose_exmr

    if statuses is None:
        statuses = status(models_dir)
    if models_dir is None:
        try:
            import folder_paths
            models_dir = folder_paths.models_dir
        except (ImportError, AttributeError):
            pass
    root = Path(models_dir or 'models')
    items = []
    for model, (_, subdir, label) in _MODELS.items():
        info = statuses.get(model, {})
        items.append({
            'id': subdir, 'label': label, 'path': info.get('model_root') or str(root / 'eagle_pose' / subdir),
            'available': info.get('available') is True, 'detail': info.get('detail', ''), 'group': 'image',
        })
    checkpoints = pose_exmr.checkpoint_directory(models_dir)
    for name, label, relative in pose_exmr.CHECKPOINT_FILES:
        path = checkpoints / relative
        items.append({'id': name, 'group': 'exmr', 'label': label, 'path': str(path), 'available': _has_file(path)})
    for name, label, relative in _RGBMOCAP_FILES:
        path = root / 'eagle_pose' / relative
        if name == 'yolov8x' and not _has_file(path):
            shared = root / 'ultralytics' / 'bbox' / 'yolov8x.pt'
            if _has_file(shared):
                path = shared
        items.append({'id': name, 'group': 'rgbmocap', 'label': label, 'path': str(path), 'available': _has_file(path)})
    return items


def detect(model, data, models_dir=None):
    if model not in _MODELS:
        raise ValueError('请选择 SAM 3D Body、WholeBody 或 MediaPipe 模型。')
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

    try:
        with Image.open(io.BytesIO(data)) as opened:
            if opened.width * opened.height > _MAX_PIXELS or getattr(opened, 'is_animated', False):
                raise ValueError('请选择不超过 3200 万像素的单帧参考图。')
            rgb = ImageOps.exif_transpose(opened).convert('RGB')
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError('无法读取这张参考图。') from exc
    if not _inference_lock.acquire(blocking=False):
        raise ModelUnavailable('正在估计另一张参考图，请稍后重试。')
    try:
        if hasattr(backend, 'infer_rgb'):
            result = backend.infer_rgb(rgb, root)
        else:
            with TemporaryDirectory(prefix='eagle-pose-') as directory:
                photo = Path(directory) / 'reference.png'
                try:
                    rgb.save(photo)
                except OSError as exc:
                    raise ValueError('无法写入临时参考图。') from exc
                rgb.close()
                result = backend.infer(photo, root)
    finally:
        _inference_lock.release()
    return {'pose': result, 'provider': _MODELS[model][2]}
