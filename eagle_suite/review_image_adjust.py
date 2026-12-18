"""Validate non-destructive review recipes and apply their grading in Torch.

The enable switch only controls grading. Upscaling is independent and executed
by the gate after grading; this module never loads models or resizes pixels.
"""

import json
import math
from pathlib import PurePosixPath, PureWindowsPath

import torch


_LUMA = (.2126, .7152, .0722)
_TILE_PIXELS = 256 * 1024
_CHANNELS = ("master", "red", "green", "blue")
_METHODS = ("lanczos", "bicubic", "bilinear", "area", "nearest-exact")
_ROOT_KEYS = {"enabled", "exposure", "contrast", "saturation", "temperature", "tint", "levels", "curves", "upscale"}


def _object(value, keys, label):
    if not isinstance(value, dict) or any(not isinstance(key, str) for key in value):
        raise ValueError(f"{label}需要使用 JSON 对象。")
    if set(value) - keys:
        raise ValueError(f"{label}含有未知字段。")
    return value


def _number(value, minimum, maximum, label, *, integer=False):
    if type(value) not in ((int,) if integer else (int, float)):
        raise ValueError(f"{label}需要使用{'整数' if integer else '数值'}。")
    try:
        valid = math.isfinite(value) and minimum <= value <= maximum
    except (OverflowError, ValueError):
        valid = False
    if not valid:
        raise ValueError(f"{label}需要在 {minimum} 到 {maximum} 之间。")
    return value if integer else float(value)


def _boolean(value, label):
    if type(value) is not bool:
        raise ValueError(f"{label}需要使用布尔开关。")
    return value


def _unique_pairs(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError("调色设置含有重复字段。")
        result[key] = value
    return result


def _reject_constant(_value):
    raise ValueError("调色设置不能包含非有限数值。")


def _curve(value, label):
    if not isinstance(value, (list, tuple)) or not 2 <= len(value) <= 16:
        raise ValueError(f"{label}需要 2 到 16 个曲线点。")
    result = []
    for point in value:
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            raise ValueError(f"{label}的曲线点需要 [x, y]。")
        x, y = (_number(coordinate, 0, 1, label) for coordinate in point)
        if result and x <= result[-1][0]:
            raise ValueError(f"{label}的 x 坐标需要严格递增。")
        result.append([x, y])
    if result[0][0] != 0 or result[-1][0] != 1:
        raise ValueError(f"{label}需要从 x=0 开始，在 x=1 结束。")
    return result


def parse_review_adjustments(value):
    """Return a fresh JSON-serializable canonical recipe; reject invalid data.

    Accept None/empty string as the disabled default. JSON null, booleans,
    duplicate/unknown fields, nonfinite values and malformed curves are errors.
    Stored settings remain valid when grading is disabled; upscale has its own
    independent enable switch and does not require grading to be enabled.
    """
    if value is None or isinstance(value, str) and not value.strip():
        value = {}
    elif isinstance(value, str):
        if len(value) > 65536:
            raise ValueError("调色设置太大。")
        try:
            value = json.loads(value, object_pairs_hook=_unique_pairs, parse_constant=_reject_constant)
        except (TypeError, ValueError, RecursionError) as error:
            raise ValueError("调色设置不是有效的 JSON 对象。") from error
    value = _object(value, _ROOT_KEYS, "调色设置")
    result = {"enabled": _boolean(value.get("enabled", False), "调色启用")}
    for key, default, minimum, maximum in (
        ("exposure", 0, -5, 5), ("contrast", 1, .25, 4), ("saturation", 1, 0, 3),
        ("temperature", 0, -1, 1), ("tint", 0, -1, 1),
    ):
        result[key] = _number(value.get(key, default), minimum, maximum, key)
    levels = _object(value.get("levels", {}), {"black", "white", "gamma", "output_black", "output_white"}, "色阶")
    result["levels"] = {
        key: _number(levels.get(key, default), minimum, maximum, key)
        for key, default, minimum, maximum in (
            ("black", 0, 0, 1), ("white", 1, 0, 1), ("gamma", 1, .2, 3),
            ("output_black", 0, 0, 1), ("output_white", 1, 0, 1),
        )
    }
    settings = result["levels"]
    if settings["white"] - settings["black"] < 1.e-5:
        raise ValueError("色阶白场需要大于黑场，间距至少为 0.00001。")
    if settings["output_black"] > settings["output_white"]:
        raise ValueError("输出黑场不能大于输出白场。")
    curves = _object(value.get("curves", {}), set(_CHANNELS), "曲线")
    result["curves"] = {name: _curve(curves.get(name, [[0, 0], [1, 1]]), name) for name in _CHANNELS}
    upscale = _object(value.get("upscale", {}), {"enabled", "source", "model", "mode", "factor", "width", "method", "multiple"}, "超分设置")
    source = upscale.get("source", "local")
    mode = upscale.get("mode", "scale")
    method = upscale.get("method", "lanczos")
    model = upscale.get("model", "")
    if source not in ("local", "external") or mode not in ("scale", "width") or method not in _METHODS:
        raise ValueError("超分来源、尺寸模式或重采样方式无效。")
    if not isinstance(model, str) or len(model) > 1024 or "\x00" in model:
        raise ValueError("超分模型文件名无效。")
    normalized = model.replace("\\", "/")
    relative = PurePosixPath(normalized)
    if relative.is_absolute() or PureWindowsPath(model).anchor or ".." in relative.parts:
        raise ValueError("超分模型需要使用注册目录中的相对文件名。")
    result["upscale"] = {
        "enabled": _boolean(upscale.get("enabled", False), "超分启用"),
        "source": source, "model": normalized, "mode": mode,
        "factor": _number(upscale.get("factor", 2), 1, 8, "超分倍率"),
        "width": _number(upscale.get("width", 1024), 1, 16384, "目标宽度", integer=True),
        "method": method,
        "multiple": _number(upscale.get("multiple", 1), 1, 256, "对齐倍数", integer=True),
    }
    return result


def _identity_curve(points):
    return all(x == y for x, y in points)


def _is_identity(recipe):
    return (recipe["exposure"] == recipe["temperature"] == recipe["tint"] == 0
            and recipe["contrast"] == recipe["saturation"] == 1
            and recipe["levels"] == {"black": 0, "white": 1, "gamma": 1, "output_black": 0, "output_white": 1}
            and all(_identity_curve(curve) for curve in recipe["curves"].values()))


def _apply_curve(values, points):
    if _identity_curve(points):
        return values
    knots = values.new_tensor(points)
    x, y = knots[:, 0].contiguous(), knots[:, 1]
    indices = torch.searchsorted(x, values.contiguous()).clamp(1, len(points) - 1)
    # Valid JSON points can be closer than float32 can represent. Protect the
    # denominator after conversion so a collapsed interval never creates NaN.
    gap = (x[indices] - x[indices - 1]).clamp_min(torch.finfo(values.dtype).tiny)
    fraction = (values - x[indices - 1]) / gap
    return torch.lerp(y[indices - 1], y[indices], fraction.clamp(0, 1))


@torch.no_grad()
def apply_review_adjustments(images, recipe):
    """Grade BHWC images without mutating input, alpha, hidden or invalid pixels.

    Exposure first decodes sRGB to linear light, multiplies by 2**EV and encodes
    back. Remaining operations use encoded RGB: white balance -> input levels/
    gamma/output levels -> contrast around .5 -> Rec.709 saturation -> clamp ->
    master curve -> individual RGB curves -> clamp. The gate supplies original
    candidate pixels for every edit, so operations never accumulate across edits.
    """
    recipe = parse_review_adjustments(recipe)
    if not recipe["enabled"] or _is_identity(recipe):
        return images
    if (not isinstance(images, torch.Tensor) or images.layout != torch.strided or not images.is_floating_point()
            or images.ndim != 4 or min(images.shape[:3]) < 1 or images.shape[-1] not in (3, 4)):
        return images
    result = images.clone()
    dtype = torch.float64 if images.dtype == torch.float64 else torch.float32
    levels = recipe["levels"]
    temperature, tint = recipe["temperature"], recipe["tint"]
    factors = images.new_tensor([2 ** (.25 * temperature + .125 * tint), 2 ** (-.125 * tint),
                                2 ** (-.25 * temperature + .125 * tint)], dtype=dtype)
    curves = recipe["curves"]
    rows = max(1, _TILE_PIXELS // images.shape[2])
    for index, frame in enumerate(images):
        for top in range(0, len(frame), rows):
            tile = frame[top:top + rows]
            rgb = tile[..., :3].to(dtype)
            valid = torch.isfinite(rgb).all(-1) & ((rgb >= 0) & (rgb <= 1)).all(-1)
            if tile.shape[-1] == 4:
                valid &= torch.isfinite(tile[..., 3]) & (tile[..., 3] > 0)
            corrected = torch.where(valid.unsqueeze(-1), rgb, 0.)
            if recipe["exposure"] != 0:
                linear = torch.where(corrected <= .04045, corrected / 12.92,
                                     ((corrected + .055) / 1.055).pow(2.4))
                linear = linear * (2 ** recipe["exposure"])
                corrected = torch.where(linear <= .0031308, 12.92 * linear,
                                        1.055 * linear.clamp_min(0).pow(1 / 2.4) - .055)
            corrected = corrected * factors
            corrected = ((corrected - levels["black"]) / (levels["white"] - levels["black"])).clamp(0, 1)
            corrected = corrected.pow(1 / levels["gamma"]) * (levels["output_white"] - levels["output_black"]) + levels["output_black"]
            corrected = (corrected - .5) * recipe["contrast"] + .5
            luma = (corrected * corrected.new_tensor(_LUMA)).sum(-1, keepdim=True)
            corrected = (luma + (corrected - luma) * recipe["saturation"]).clamp(0, 1)
            corrected = _apply_curve(corrected, curves["master"])
            corrected = torch.stack([_apply_curve(corrected[..., channel], curves[name])
                                     for channel, name in enumerate(_CHANNELS[1:])], -1).clamp(0, 1)
            result[index, top:top + rows, :, :3].copy_(torch.where(valid.unsqueeze(-1), corrected, rgb))
    return result
