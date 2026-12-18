"""Prepare local inpainting masks without resizing the source canvas."""

import math

import numpy as np
import torch


def _active_area(frame, margin):
    # Scan two short vectors, never a list of every selected pixel on the canvas.
    rows = frame.amax(dim=1).nonzero().flatten()
    if not rows.numel():
        return None
    cols = frame.amax(dim=0).nonzero().flatten()
    top, bottom = rows[[0, -1]].tolist()
    left, right = cols[[0, -1]].tolist()
    return frame[max(0, top - margin):bottom + margin + 1,
                 max(0, left - margin):right + margin + 1]


def _fill_holes(alpha):
    import cv2

    # A one-pixel outside border connects even disjoint runs of background
    # touching the image edges. Only the enclosed zero pixels remain unmarked.
    height, width = alpha.shape
    marked = np.zeros((height + 2, width + 2), dtype=np.uint8)
    interior = marked[1:-1, 1:-1]
    np.greater(alpha, 0, out=interior)
    cv2.floodFill(marked, None, (0, 0), 2, flags=4)
    np.copyto(alpha, alpha.max(), where=interior == 0)


def _grow(alpha, radius, inverted=False):
    from scipy.ndimage import maximum_filter1d, minimum_filter1d

    # Separable in-place filtering avoids allocating another full-size float
    # mask. For an inverted mask, max(1 - a) == 1 - min(a).
    operation = minimum_filter1d if inverted else maximum_filter1d
    for axis in (1, 0):
        operation(alpha, size=2 * radius + 1, axis=axis, output=alpha)


@torch.no_grad()
def prepare_mask(mask, fill_holes=False, expand_pixels=0, invert=False, hipass=0.0, blend_pixels=0):
    """Return a BHW float32 mask on its input device, leaving the input untouched.

    Only spatial filters use the CPU, transferring one bounded area per frame.
    Mask blending softens the model input independently of the stitch feather.
    """
    if not (fill_holes or expand_pixels or invert or hipass or blend_pixels):
        return mask.float()
    result = mask.to(dtype=torch.float32, copy=True, memory_format=torch.contiguous_format)
    result.clamp_(0, 1)
    if hipass > 0:
        result.masked_fill_(result < hipass, 0)
    if fill_holes or expand_pixels or blend_pixels:
        from scipy.ndimage import gaussian_filter

        # Match the original blend's modest growth before softening. Include
        # the full four-sigma blur halo so the bounded region has no seams.
        growth = math.ceil(3 * blend_pixels / 16)
        sigma = max(0.5, blend_pixels / 8) if blend_pixels else 0
        margin = expand_pixels + growth + math.ceil(4 * sigma)
        for frame in result:
            area = _active_area(frame, margin)
            if area is None:
                continue
            local = area.cpu()
            alpha = local.numpy()
            if fill_holes:
                _fill_holes(alpha)
            if invert:
                if expand_pixels:
                    _grow(alpha, expand_pixels)
                if growth:
                    _grow(alpha, growth, inverted=True)
            elif expand_pixels or growth:
                _grow(alpha, expand_pixels + growth)
            if blend_pixels:
                gaussian_filter(alpha, sigma=sigma, output=alpha)
            if area.device.type != "cpu":
                area.copy_(local)
    if invert:
        # Defer inversion so the unselected background never needs to be sent
        # to the CPU for blending.
        result.neg_().add_(1)
    return result
