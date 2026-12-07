"""Run Meta SAM 3D Body in a local, isolated CUDA process for Eagle Pose Studio."""

import importlib.util
import json
import logging
import math
import os
import subprocess
import sys
import tempfile
import threading
from importlib.machinery import PathFinder
from pathlib import Path


_PROVIDER = "Meta SAM 3D Body"
_WEIGHTS = ("model.ckpt", "model_config.yaml", "assets/mhr_model.pt")
_CODE = ("source/sam_3d_body/build_models.py", "source/sam_3d_body/sam_3d_body_estimator.py", "dinov3/hubconf.py")
_DEPENDENCIES = (
    "torch", "torchvision", "PIL", "numpy", "cv2", "timm", "yacs", "einops", "roma",
    "omegaconf", "pytorch_lightning", "trimesh", "braceexpand",
)
_MAX_PIXELS = 16 * 1024 * 1024
_TIMEOUT = 240
_WORKER_ERROR = "EAGLE_SAM3D_ERROR: "
_INFERENCE_LOCK = threading.Lock()
_LOGGER = logging.getLogger(__name__)


def model_directory(model_root=None):
    configured = model_root or os.environ.get("EAGLE_SAM3D_ROOT")
    if configured:
        return Path(configured).expanduser().resolve()
    import folder_paths

    return (Path(folder_paths.models_dir) / "eagle_pose" / "sam3d_body").resolve()


def _check_assets(root):
    missing = []
    for relative in (*_WEIGHTS, *_CODE):
        asset = root / relative
        try:
            available = asset.is_file() and asset.stat().st_size > 0
        except OSError:
            available = False
        if not available:
            missing.append(relative)
    return missing


def _dependency_available(name, root):
    try:
        return bool(PathFinder.find_spec(name, [str(root / "site-packages")]) or importlib.util.find_spec(name))
    except (ImportError, ValueError):
        return False


def status(model_root=None):
    def result(ready, detail, root=None):
        return {
            "available": ready, "ready": ready, "provider": _PROVIDER, "detail": detail,
            "model_root": str(root) if root is not None else "",
        }

    try:
        root = model_directory(model_root)
    except (ImportError, AttributeError, OSError, TypeError, ValueError) as exc:
        _LOGGER.debug("Cannot resolve Eagle SAM 3D Body runtime directory", exc_info=exc)
        return result(False, "请配置本机 SAM 3D Body 模型目录。")
    missing = _check_assets(root)
    if missing:
        return result(False, "缺少官方 Meta SAM 3D Body 文件：" + "、".join(missing) + "。", root)
    missing_dependencies = [name for name in _DEPENDENCIES if not _dependency_available(name, root)]
    if missing_dependencies:
        return result(False, "SAM 3D Body 缺少 Python 依赖：" + "、".join(missing_dependencies) + "。", root)
    try:
        import torch

        available = torch.cuda.is_available()
    except (ImportError, OSError, RuntimeError):
        available = False
    if not available:
        return result(False, "Meta SAM 3D Body 原版推理需要可用的 CUDA PyTorch。", root)
    return result(True, "本机 Meta SAM 3D Body 可用于单人姿态估计。", root)


def _normalized_result(outputs, image_size):
    if not isinstance(outputs, list) or not outputs or not isinstance(outputs[0], dict):
        raise ValueError("SAM 3D Body 没有返回可用的人体。")
    raw = outputs[0].get("pred_keypoints_3d")
    points = raw.tolist() if hasattr(raw, "tolist") else raw
    if not isinstance(points, list) or len(points) != 70:
        raise ValueError("SAM 3D Body 没有返回完整的 MHR70 三维关键点。")
    if not all(isinstance(point, list) and len(point) == 3 and all(
        type(value) in (int, float) and math.isfinite(value) and abs(value) < 1e8
        for value in point
    ) for point in points):
        raise ValueError("SAM 3D Body 的三维关键点包含非有限或无效坐标。")

    width, height = image_size
    return {
        "coordinate_system": "opencv", "pred_keypoints_3d": points,
        "image_size": {"width": width, "height": height},
    }


def infer(image_path, model_root=None):
    """Return single-person MHR70 camera-space points through the official local model."""
    root = model_directory(model_root)
    ready = status(root)
    if not ready["ready"]:
        raise ValueError(ready["detail"])
    image = Path(image_path).resolve(strict=True)
    if not image.is_file():
        raise ValueError("找不到要估计姿势的参考图。")
    if not _INFERENCE_LOCK.acquire(blocking=False):
        raise ValueError("SAM 3D Body 正在处理一张图片，请稍后重试。")
    try:
        with tempfile.TemporaryDirectory(prefix="eagle-sam3d-") as directory:
            output = Path(directory) / "pose.json"
            command = [sys.executable, "-I", "-B", "-X", "utf8", str(Path(__file__).resolve()), "--worker",
                       str(root), str(image), str(output)]
            try:
                completed = subprocess.run(
                    command, cwd=root, timeout=_TIMEOUT, capture_output=True, encoding="utf-8", errors="replace",
                    stdin=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=False,
                )
            except subprocess.TimeoutExpired as exc:
                raise ValueError("SAM 3D Body 推理超时，请稍后重试。") from exc
            except OSError as exc:
                raise ValueError("无法启动本机 SAM 3D Body 推理进程。") from exc
            if completed.returncode:
                _LOGGER.debug("SAM 3D Body worker failed\n%s\n%s", completed.stdout, completed.stderr)
                reason = next((line.removeprefix(_WORKER_ERROR) for line in reversed(completed.stderr.splitlines())
                               if line.startswith(_WORKER_ERROR)), "")
                detail = " ".join(reason.split())[:300]
                raise ValueError("本机 SAM 3D Body 推理失败" + (f"：{detail}" if detail else "。"))
            try:
                return json.loads(output.read_text(encoding="utf-8"))
            except (OSError, ValueError, RecursionError) as exc:
                raise ValueError("SAM 3D Body 没有生成有效的姿态 JSON。") from exc
    finally:
        _INFERENCE_LOCK.release()


def _worker(root, image_path, output_path):
    # The child's module search path and torch.hub override never affect ComfyUI.
    sys.path.insert(0, str(root / "source"))
    sys.path.insert(1, str(root / "site-packages"))
    import numpy as np
    import torch
    from PIL import Image, ImageOps

    if not torch.cuda.is_available():
        raise RuntimeError("当前 PyTorch 无法使用 CUDA。")
    hub_load = torch.hub.load

    def local_hub(repo_or_dir, model, *args, **kwargs):
        if repo_or_dir != "facebookresearch/dinov3" or kwargs.get("pretrained") is not False:
            raise RuntimeError("SAM 3D Body 请求了未配置的外部骨干网络。")
        kwargs["source"] = "local"
        return hub_load(str(root / "dinov3"), model, *args, **kwargs)

    torch.hub.load = local_hub
    from sam_3d_body.build_models import load_sam_3d_body
    from sam_3d_body.sam_3d_body_estimator import SAM3DBodyEstimator

    with Image.open(image_path) as input_image:
        if input_image.width * input_image.height > _MAX_PIXELS:
            raise ValueError("参考图超过 16 Mi 像素。")
        image = ImageOps.exif_transpose(input_image).convert("RGB")
        image_size = image.size
        pixels = np.array(image)
    # TorchScript's Windows reader rejects some absolute non-ASCII paths.
    # The subprocess starts in the model root, so use relative names.
    model, config = load_sam_3d_body(checkpoint_path="model.ckpt", device="cuda", mhr_path="assets/mhr_model.pt")
    estimator = SAM3DBodyEstimator(model, config)
    with torch.inference_mode():
        outputs = estimator.process_one_image(pixels, inference_type="body")
    result = _normalized_result(outputs, image_size)
    output_path.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf-8")


if __name__ == "__main__":
    if len(sys.argv) != 5 or sys.argv[1] != "--worker":
        raise SystemExit("This entry point is only for the Eagle SAM 3D Body worker.")
    try:
        _worker(*map(Path, sys.argv[2:]))
    except Exception as exc:
        print(_WORKER_ERROR + str(exc).replace("\n", " "), file=sys.stderr)
        raise
