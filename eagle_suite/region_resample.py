"""Float image resampling for local crop and stitch, in BCHW layout."""

import math

import torch
import torch.nn.functional as F


ALGORITHMS = ["nearest", "bilinear", "bicubic", "lanczos", "box", "hamming"]


def _filter_axis(value, axis, size, algorithm):
    length = value.shape[axis]
    if length == size:
        return value

    # Pixel centers are expressed in units of 1/(2*size) source pixels.
    # Integer bounds keep box-filter ties consistent even at fractional scales.
    scale = max(length, size)
    span = {"lanczos": 6, "box": 1, "hamming": 2}[algorithm] * scale
    taps = min(length, math.ceil(span / size))
    centers = (2 * torch.arange(size, device=value.device) + 1) * length
    first = ((centers + size - span) // (2 * size)).clamp(0, length - taps)
    indices = first[:, None] + torch.arange(taps, device=value.device)
    distance = ((2 * indices + 1) * size - centers[:, None]).to(value.dtype) / (2 * scale)
    if algorithm == "box":
        weights = ((distance > -0.5) & (distance <= 0.5)).to(value.dtype)
    elif algorithm == "hamming":
        window = 0.54 + 0.46 * torch.cos(math.pi * distance)
        weights = torch.sinc(distance) * window * (distance.abs() < 1)
    else:
        weights = torch.sinc(distance) * torch.sinc(distance / 3) * (distance.abs() < 3)
    weights = weights / weights.sum(dim=1, keepdim=True)

    # Sum weighted rows without expanding an entire image per filter tap.
    rows = value.movedim(axis, 0)
    output = F.embedding_bag(indices, rows.flatten(1).contiguous(), mode="sum", per_sample_weights=weights)
    return output.reshape(size, *rows.shape[1:]).movedim(0, axis)


def _scale(value, width, height, algorithm):
    if algorithm == "nearest":
        return F.interpolate(value, size=(height, width), mode="nearest-exact")
    if algorithm in ("bilinear", "bicubic"):
        shrinking = height < value.shape[-2] or width < value.shape[-1]
        options = dict(size=(height, width), mode=algorithm, align_corners=False, antialias=shrinking)
        try:
            return F.interpolate(value, **options)
        except RuntimeError as error:
            # Very wide antialias kernels can exceed CUDA's per-block shared memory.
            if not (value.is_cuda and shrinking and "Too much shared memory required" in str(error)):
                raise
            return F.interpolate(value.cpu(), **options).to(value.device)
    # Choose the smaller intermediate image, especially for long, narrow crops.
    if width * value.shape[-2] > height * value.shape[-1]:
        value = _filter_axis(value, -2, height, algorithm)
        return _filter_axis(value, -1, width, algorithm)
    value = _filter_axis(value, -1, width, algorithm)
    return _filter_axis(value, -2, height, algorithm)


def resize(value, width, height, downscale_algorithm="bilinear", upscale_algorithm="bilinear"):
    """Resize a [0, 1] image, retaining dtype, device and the legacy bilinear path."""
    for algorithm in (downscale_algorithm, upscale_algorithm):
        if algorithm not in ALGORITHMS:
            raise ValueError(f"不支持的缩放算法 {algorithm!r}")
    if width <= 0 or height <= 0:
        raise ValueError("缩放宽度和高度必须大于零")
    h, w = value.shape[-2:]
    if (h, w) == (height, width):
        return value
    working = value if value.dtype in (torch.float32, torch.float64) else value.float()
    shrink = height < h or width < w
    enlarge = height > h or width > w
    if shrink and enlarge and downscale_algorithm != upscale_algorithm:
        working = _scale(working, min(width, w), min(height, h), downscale_algorithm)
        working = _scale(working, width, height, upscale_algorithm)
    else:
        working = _scale(working, width, height, downscale_algorithm if shrink else upscale_algorithm)
    if ((shrink and downscale_algorithm not in ("bilinear", "nearest"))
            or (enlarge and upscale_algorithm not in ("bilinear", "nearest"))):
        working.clamp_(0, 1)
    return working.to(dtype=value.dtype)
