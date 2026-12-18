"""Local crop mask preprocessing on synthetic BHW masks."""

import importlib.util
from pathlib import Path

import pytest
import torch


spec = importlib.util.spec_from_file_location(
    "eagle_region_masks", Path(__file__).resolve().parents[1] / "eagle_suite" / "region_masks.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
prepare_mask = module.prepare_mask


@pytest.mark.parametrize("dtype", [torch.float32, torch.float16, torch.bool])
def test_disabled_options_preserve_values(dtype):
    mask = torch.tensor([[[0, 0.25, 0.75, 1]]], dtype=dtype)
    result = prepare_mask(mask)
    assert result.dtype == torch.float32 and result.device == mask.device
    assert torch.equal(result, mask.float())


def test_threshold_before_dilation_and_inverse_keeps_input_and_soft_edges():
    mask = torch.zeros((2, 7, 7))
    mask[0, 0, 0] = 0.125
    mask[0, 3, 3] = 0.25
    original = mask.clone()
    result = prepare_mask(mask, hipass=0.25, expand_pixels=2, invert=True)
    expected = torch.ones_like(mask)
    expected[0, 1:6, 1:6] = 0.75
    assert torch.equal(result, expected)
    assert torch.equal(mask, original)


def test_fill_holes_distinguishes_enclosed_pixels_from_outside_in_each_frame():
    mask = torch.zeros((2, 9, 8))
    mask[:, :6, 2:7] = 0.7
    mask[:, 1:4, 3:6] = 0
    mask[1, 0, 4] = 0
    mask[0, 5, 6] = 0.3
    expected = mask.clone()
    expected[0, 1:4, 3:6] = 0.7
    assert torch.equal(prepare_mask(mask, fill_holes=True), expected)


@pytest.mark.parametrize("invert", [False, True])
def test_blend_respects_image_edges_and_does_not_cut_off_the_soft_border(invert):
    from scipy.ndimage import gaussian_filter, maximum_filter

    mask = torch.zeros((1, 80, 72), dtype=torch.bool)
    mask[0, :31, 33:53] = True
    result = prepare_mask(mask, invert=invert, blend_pixels=16)
    hard = (~mask if invert else mask).float()
    expected = gaussian_filter(maximum_filter(hard[0].numpy(), size=7), sigma=2)
    torch.testing.assert_close(result[0], torch.from_numpy(expected), rtol=0, atol=1e-6)
    assert torch.any((result > 0) & (result < 1))


def test_empty_and_full_masks_stay_uniform():
    mask = torch.stack([torch.zeros(8, 7), torch.ones(8, 7)])
    result = prepare_mask(mask, fill_holes=True, expand_pixels=4, invert=True, blend_pixels=16)
    assert torch.equal(result, 1 - mask)


@pytest.mark.skipif(not torch.cuda.is_available(), reason="requires CUDA")
def test_non_contiguous_cuda_masks_match_cpu_and_return_to_original_device():
    mask = torch.zeros((2, 81, 67), dtype=torch.float16).transpose(1, 2)
    mask[:, 11:58, 13:39] = 1
    mask[1, 20:25, 20:25] = 0
    options = dict(fill_holes=True, expand_pixels=2, invert=True, hipass=0.1, blend_pixels=8)
    gpu = mask.cuda()
    result = prepare_mask(gpu, **options)
    assert result.device == gpu.device and result.dtype == torch.float32
    assert torch.equal(result.cpu(), prepare_mask(mask, **options))
    assert torch.equal(gpu.cpu(), mask)
