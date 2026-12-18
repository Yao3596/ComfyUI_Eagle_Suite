"""Reference color transfer for normalized ComfyUI RGB/RGBA images.

Lab and RGB transfer channel means and standard deviations; histogram matching
maps empirical per-channel CDFs. The explicit legacy mode only removes a cast.
"""

import math

import torch


_LUMA = (0.2126, 0.7152, 0.0722)
_SAMPLE_SIDE = 128
_MAX_SHIFT = 0.12
_TILE_PIXELS = 256 * 1024
_TRANSFER_SAMPLE_SIDE = 256

COLOR_MATCH_METHODS = ("Lab 颜色匹配", "RGB 颜色匹配", "直方图匹配", "保亮度纠偏", "参考色彩匹配")
DEFAULT_COLOR_MATCH_METHOD = COLOR_MATCH_METHODS[0]


def _is_image_batch(value):
    return (isinstance(value, torch.Tensor) and value.layout == torch.strided and
            value.is_floating_point() and value.ndim == 4 and min(value.shape[:3]) > 0 and
            value.shape[-1] in (3, 4))


def _chroma_statistics(frame, include_spread=False):
    """Trim the outer 10% per tail on a bounded grid to reduce outlier influence."""
    height, width = frame.shape[:2]
    sy, sx = math.ceil(height / _SAMPLE_SIDE), math.ceil(width / _SAMPLE_SIDE)
    sample = frame[sy // 2::sy, sx // 2::sx].to(device="cpu", dtype=torch.float32)
    valid = torch.isfinite(sample).all(dim=-1)
    if include_spread:
        valid &= (sample[..., :3] >= 0).all(dim=-1) & (sample[..., :3] <= 1).all(dim=-1)
    if sample.shape[-1] == 4:
        valid &= sample[..., 3] > .01
    rgb = sample[..., :3][valid]
    if not len(rgb):
        return None
    luma = rgb @ rgb.new_tensor(_LUMA)
    chroma = torch.stack((rgb[:, 0] - luma, rgb[:, 2] - luma), dim=-1)
    # Black borders and white backgrounds provide little evidence of a cast.
    midtones = (luma > .04) & (luma < .96)
    if midtones.any():
        chroma = chroma[midtones]
    ordered = chroma.sort(dim=0).values
    trim = len(ordered) // 10
    trimmed = ordered[trim:len(ordered) - trim]
    center = trimmed.mean(dim=0).tolist()
    if include_spread:
        return center, (trimmed[-1] - trimmed[0]).tolist()
    return center


def _match_legacy_chroma(images, reference, strength):
    """Preserve the original opt-in cast-only mode and its brightness constraint."""
    broadcast = reference.shape[0] == 1
    shared_center = _chroma_statistics(reference[0]) if broadcast else None
    result = images
    for index, frame in enumerate(images):
        target = shared_center if broadcast else _chroma_statistics(reference[index])
        if target is None:
            continue
        current = _chroma_statistics(frame)
        if current is None:
            continue
        red, blue = target[0] - current[0], target[1] - current[1]
        green = -(_LUMA[0] * red + _LUMA[2] * blue) / _LUMA[1]
        peak = max(abs(red), abs(green), abs(blue))
        if peak < 1.e-6:
            continue
        limit = min(1., _MAX_SHIFT / peak)
        shift = tuple(delta * limit for delta in (red, green, blue))
        if result is images:
            result = images.clone()
        work_dtype = torch.float64 if frame.dtype == torch.float64 else torch.float32
        delta = torch.tensor(shift, device=frame.device, dtype=work_dtype)
        rows = max(1, _TILE_PIXELS // frame.shape[1])
        for top in range(0, len(frame), rows):
            tile = frame[top:top + rows]
            rgb = tile[..., :3].to(work_dtype)
            scale = torch.ones_like(rgb[..., 0])
            # Reduce the whole offset at gamut boundaries, so highlights and
            # saturated pixels retain their luma even when one channel is near 0/1.
            for channel, change in enumerate(shift):
                if abs(change) > 1.e-8:
                    headroom = (1. - rgb[..., channel]) if change > 0 else rgb[..., channel]
                    torch.minimum(scale, headroom / abs(change), out=scale)
            if tile.shape[-1] == 4:
                scale.masked_fill_(tile[..., 3] <= 0, 0.)
            corrected = torch.addcmul(rgb, scale.clamp_min_(0).unsqueeze(-1), delta, value=strength)
            result[index, top:top + rows, :, :3].copy_(corrected.clamp_(0, 1))
    return result


def _rgb_to_lab(rgb):
    """sRGB (D65) to CIE L*a*b*, using the standard piecewise transfer curve."""
    linear = torch.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055).clamp_min(0).pow(2.4))
    matrix = rgb.new_tensor([
        [.4124564, .3575761, .1804375],
        [.2126729, .7151522, .0721750],
        [.0193339, .1191920, .9503041],
    ])
    xyz = linear @ matrix.T / rgb.new_tensor([.95047, 1., 1.08883])
    delta = 6 / 29
    transformed = torch.where(xyz > delta ** 3, xyz.clamp_min(0).pow(1 / 3), xyz / (3 * delta ** 2) + 4 / 29)
    x, y, z = transformed.unbind(-1)
    return torch.stack((116 * y - 16, 500 * (x - y), 200 * (y - z)), -1)


def _lab_to_rgb(lab):
    lightness, a, b = lab.unbind(-1)
    y = (lightness + 16) / 116
    transformed = torch.stack((y + a / 500, y, y - b / 200), -1)
    delta = 6 / 29
    xyz = torch.where(transformed > delta, transformed.pow(3), 3 * delta ** 2 * (transformed - 4 / 29))
    xyz = xyz * lab.new_tensor([.95047, 1., 1.08883])
    matrix = lab.new_tensor([
        [3.2404542, -1.5371385, -.4985314],
        [-.9692660, 1.8760108, .0415560],
        [.0556434, -.2040259, 1.0572252],
    ])
    linear = xyz @ matrix.T
    return torch.where(linear <= .0031308, 12.92 * linear, 1.055 * linear.clamp_min(0).pow(1 / 2.4) - .055)


def _valid_rgb(frame):
    rgb = frame[..., :3]
    valid = torch.isfinite(rgb).all(dim=-1) & ((rgb >= 0) & (rgb <= 1)).all(dim=-1)
    if frame.shape[-1] == 4:
        valid &= torch.isfinite(frame[..., 3]) & (frame[..., 3] > 0)
    return valid


def _sample_rgb(frame):
    height, width = frame.shape[:2]
    ny, nx = min(height, _TRANSFER_SAMPLE_SIDE), min(width, _TRANSFER_SAMPLE_SIDE)
    if height <= ny and width <= nx:
        sample = frame
    else:
        # One deterministic, jittered sample per cell avoids the single-color
        # alias that a fixed stride produces on checkerboards and fine fabrics.
        row = torch.arange(ny, device=frame.device).unsqueeze(1)
        column = torch.arange(nx, device=frame.device).unsqueeze(0)
        top, left = row * height // ny, column * width // nx
        cell_h = (row + 1) * height // ny - top
        cell_w = (column + 1) * width // nx - left

        def hash_grid(seed):
            value = (row * 374761393 + column * 668265263 + seed) & 0xffffffff
            value = ((value ^ (value >> 13)) * 1274126177) & 0xffffffff
            return value ^ (value >> 16)

        y = top + hash_grid(0) % cell_h
        x = left + hash_grid(1442695041) % cell_w
        sample = frame[y, x]
    sample = sample.to(device="cpu", dtype=torch.float64)
    return sample[..., :3][_valid_rgb(sample)]


def _neutral_extreme(rgb, white):
    return (rgb.amin(dim=-1) >= .98) if white else (rgb.amax(dim=-1) <= .02)


def _joint_backgrounds(source, target):
    """Ignore shared neutral borders, rather than matching their area fraction.

    Only protect an extreme when it occupies a substantial portion of *both*
    images; a brightened subject against a darker reference remains adjustable.
    """
    return tuple(bool((_neutral_extreme(source, white).double().mean() >= .1) and
                      (_neutral_extreme(target, white).double().mean() >= .1)) for white in (True, False))


def _foreground(rgb, backgrounds):
    keep = torch.ones(rgb.shape[:-1], dtype=torch.bool, device=rgb.device)
    for white, protect in zip((True, False), backgrounds):
        if protect:
            keep &= ~_neutral_extreme(rgb, white)
    return keep


def _transfer_weight(rgb, backgrounds):
    """Feather protected extremes so bright/black gradients have no hard seam."""
    weight = torch.ones(rgb.shape[:-1], device=rgb.device, dtype=rgb.dtype)
    if backgrounds[0]:
        t = ((.98 - rgb.amin(dim=-1)) / .04).clamp(0, 1)
        weight *= t.square() * (3 - 2 * t)
    if backgrounds[1]:
        t = ((rgb.amax(dim=-1) - .02) / .04).clamp(0, 1)
        weight *= t.square() * (3 - 2 * t)
    return weight


def _interp(values, knots, mapped):
    if len(knots) == 1:
        return torch.full_like(values, mapped[0])
    flat = values.contiguous()
    indices = torch.searchsorted(knots, flat).clamp(1, len(knots) - 1)
    lower, upper = knots[indices - 1], knots[indices]
    weight = ((flat - lower) / (upper - lower).clamp_min(torch.finfo(values.dtype).eps)).clamp(0, 1)
    return torch.lerp(mapped[indices - 1], mapped[indices], weight)


def _histogram_curves(source, target):
    curves = []
    for index in range(3):
        source_values, source_count = torch.unique(source[:, index], sorted=True, return_counts=True)
        target_values, target_count = torch.unique(target[:, index], sorted=True, return_counts=True)
        if len(source_values) == 1:
            mapped = target[:, index].median().reshape(1)
        else:
            source_cdf = source_count.cumsum(0).double() / len(source)
            target_cdf = target_count.cumsum(0).double() / len(target)
            mapped = _interp(source_cdf, target_cdf, target_values)
        curves.append((source_values, mapped))
    return curves


def _transfer_plan(source, target, method):
    if method == "直方图匹配":
        curves = _histogram_curves(source, target)
        if all(torch.allclose(knots, mapped, rtol=0, atol=1.e-10) for knots, mapped in curves):
            return None
        return curves
    lab = method in ("Lab 颜色匹配", "参考色彩匹配")
    source = _rgb_to_lab(source) if lab else source
    target = _rgb_to_lab(target) if lab else target
    source_mean, target_mean = source.mean(0), target.mean(0)
    source_std, target_std = source.std(0, correction=0), target.std(0, correction=0)
    epsilon = 1.e-3 if lab else 1.e-5
    gain = torch.where(source_std > epsilon, target_std / source_std.clamp_min(epsilon), 1.)
    if torch.allclose(source_mean, target_mean, rtol=0, atol=1.e-10) and torch.allclose(gain, torch.ones_like(gain), rtol=0, atol=1.e-10):
        return None
    return source_mean, target_mean, gain


def _match_full_color(images, reference, strength, method):
    shared = _sample_rgb(reference[0]) if reference.shape[0] == 1 else None
    result = images
    for index, frame in enumerate(images):
        source = _sample_rgb(frame)
        target = shared if shared is not None else _sample_rgb(reference[index])
        if not len(source) or not len(target):
            continue
        backgrounds = _joint_backgrounds(source, target)
        source, target = source[_foreground(source, backgrounds)], target[_foreground(target, backgrounds)]
        if not len(source) or not len(target):
            continue
        plan = _transfer_plan(source, target, method)
        if plan is None:
            continue
        work_dtype = torch.float64 if frame.dtype == torch.float64 else torch.float32
        if method == "直方图匹配":
            plan = [(knots.to(frame.device, work_dtype), mapped.to(frame.device, work_dtype)) for knots, mapped in plan]
        else:
            plan = tuple(value.to(frame.device, work_dtype) for value in plan)
        if result is images:
            result = images.clone()
        rows = max(1, _TILE_PIXELS // frame.shape[1])
        for top in range(0, len(frame), rows):
            tile = frame[top:top + rows]
            rgb = tile[..., :3].to(work_dtype)
            valid = _valid_rgb(tile)
            safe_rgb = torch.where(valid.unsqueeze(-1), rgb, 0.)
            if method == "直方图匹配":
                matched = torch.stack([_interp(safe_rgb[..., channel], *plan[channel]) for channel in range(3)], -1)
            else:
                lab = method in ("Lab 颜色匹配", "参考色彩匹配")
                value = _rgb_to_lab(safe_rgb) if lab else safe_rgb
                center, desired, gain = plan
                matched = (value - center) * gain + desired
                if lab:
                    matched = _lab_to_rgb(matched)
            weight = (_transfer_weight(safe_rgb, backgrounds) * strength).unsqueeze(-1)
            corrected = torch.lerp(rgb, matched.clamp(0, 1), weight)
            result[index, top:top + rows, :, :3].copy_(torch.where(valid.unsqueeze(-1), corrected, rgb))
    return result


@torch.no_grad()
def match_reference_colors(images, reference, strength, method=DEFAULT_COLOR_MATCH_METHOD):
    """Return a full-resolution reference match without modifying either input.

    Strength is a true 0..1 RGB blend. Lab is the default; the former reference
    label aliases Lab. Only the explicit legacy mode preserves source luminance.
    Single references broadcast, equal reference batches pair by frame.
    """
    if not _is_image_batch(images) or not _is_image_batch(reference):
        return images
    if reference.shape[0] not in (1, images.shape[0]) or reference is images:
        return images
    try:
        strength = float(strength)
    except (TypeError, ValueError, OverflowError):
        return images
    if not math.isfinite(strength) or strength <= 0:
        return images
    strength = min(strength, 1.)
    if method == "保亮度纠偏":
        return _match_legacy_chroma(images, reference, strength)
    if method not in COLOR_MATCH_METHODS:
        method = DEFAULT_COLOR_MATCH_METHOD
    return _match_full_color(images, reference, strength, method)
