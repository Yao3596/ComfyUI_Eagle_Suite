"""Native ComfyUI model upscaling for retained review candidates."""
import math

import torch
from comfy.utils import common_upscale

from .image_editor_geometry import _MAX_FRAME_SIDE, _check_allocation
from .image_editor_upscale import (
    _MODEL_LOCK, _checkpoint, _load_model, _target_size, parse_upscale,
)


def upscale_review_image(images, recipe, external_model=None):
    options = recipe.get("upscale", {})
    settings = parse_upscale(options)
    if not settings.enabled:
        return images
    if (not isinstance(images, torch.Tensor) or images.ndim != 4 or images.shape[-1] not in (3, 4)
            or min(images.shape[:3]) < 1):
        raise ValueError("超分需要非空的 RGB 或 RGBA 图像。")
    source = options.get("source", "local")
    if source not in ("local", "external"):
        raise ValueError("超分模型来源无效。")
    width, height = images.shape[2], images.shape[1]
    desired_width, desired_height = _target_size(width, height, settings)
    _check_allocation((desired_width, desired_height))
    from comfy_extras.nodes_upscale_model import ImageUpscaleWithModel

    with torch.inference_mode(), _MODEL_LOCK:
        if source == "local":
            name, fingerprint = _checkpoint(settings.model)
            model = _load_model(name, fingerprint)
        else:
            model = external_model
            if model is None:
                raise ValueError("请连接外部超分模型。")
        native_scale = getattr(model, "scale", None)
        if (type(native_scale) not in (int, float) or not math.isfinite(native_scale)
                or not 1 <= native_scale <= _MAX_FRAME_SIDE):
            raise ValueError("超分模型的原生倍率无效。")
        _check_allocation((round(width * native_scale), round(height * native_scale)))
        # Use the native OOM-aware tiler, with alpha resized once to final size.
        upscaled = ImageUpscaleWithModel.execute(model, images[..., :3]).result[0]
        if (not isinstance(upscaled, torch.Tensor) or upscaled.ndim != 4
                or upscaled.shape[0] != images.shape[0] or upscaled.shape[-1] != 3
                or min(upscaled.shape[1:3]) < 1):
            raise ValueError("超分模型返回的图像无效。")
        _check_allocation((upscaled.shape[2], upscaled.shape[1]))
        if upscaled.shape[1:3] != (desired_height, desired_width):
            channels = upscaled.movedim(-1, 1)
            if settings.method == "lanczos" and channels.dtype == torch.bfloat16:
                channels = channels.float()
            upscaled = common_upscale(channels, desired_width, desired_height,
                                      settings.method, "disabled").movedim(1, -1).to(upscaled.dtype)
        if images.shape[-1] == 4:
            alpha = common_upscale(images[..., 3:4].movedim(-1, 1).to(upscaled), desired_width,
                                   desired_height, "bilinear", "disabled").movedim(1, -1)
            upscaled = torch.cat((upscaled, alpha), dim=-1)
    return upscaled.clamp(0, 1)
