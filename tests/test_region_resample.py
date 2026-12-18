"""Numerical and device regressions for the local image resize choices."""

import importlib.util
import os
from pathlib import Path
import sys

import numpy as np
from PIL import Image
import pytest
import torch
import torch.nn.functional as F


if os.environ.get("COMFYUI_ROOT"):
    sys.path.insert(0, str(Path(os.environ["COMFYUI_ROOT"]).expanduser()))

spec = importlib.util.spec_from_file_location(
    "eagle_region_resample", Path(__file__).resolve().parents[1] / "eagle_suite" / "region_resample.py"
)
resample = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resample)
resize = resample.resize


@pytest.mark.parametrize("height,width", [(5, 3), (19, 15), (5, 15)])
@pytest.mark.parametrize("dtype", [torch.float16, torch.bfloat16, torch.float32, torch.float64])
def test_default_matches_previous_bilinear_path_exactly(height, width, dtype):
    image = torch.rand(2, 4, 7, 9, dtype=dtype)
    working = image if dtype in (torch.float32, torch.float64) else image.float()
    expected = F.interpolate(working, size=(height, width), mode="bilinear",
                             align_corners=False, antialias=height < 7 or width < 9)
    assert torch.equal(resize(image, width, height), expected.to(dtype))
    assert resize(image, 9, 7) is image


@pytest.mark.parametrize("algorithm", ["box", "lanczos", "hamming", "nearest"])
@pytest.mark.parametrize("height,width", [(4, 5), (17, 13), (1, 1)])
def test_filters_match_float_reference_without_byte_quantization(algorithm, height, width):
    image = torch.rand(2, 7, 9, 3, generator=torch.Generator().manual_seed(1)).movedim(-1, 1)
    down, up = (algorithm, "bilinear") if height < 7 else ("bilinear", algorithm)
    output = resize(image, width, height, down, up)
    assert output.shape == (2, 3, height, width)
    for batch in range(2):
        for channel in range(3):
            reference = Image.fromarray(image[batch, channel].numpy()).resize(
                (width, height), Image.Resampling[algorithm.upper()]
            )
            np.testing.assert_allclose(output[batch, channel].numpy(), np.asarray(reference).clip(0, 1), atol=2e-6)


def test_mixed_axes_shrink_then_enlarge_with_independent_algorithms():
    image = torch.rand(1, 1, 20, 6)
    expected = F.interpolate(image, (5, 6), mode="bicubic", align_corners=False, antialias=True)
    expected = F.interpolate(expected, (5, 8), mode="nearest-exact").clamp(0, 1)
    assert torch.equal(resize(image, 8, 5, "bicubic", "nearest"), expected)


@pytest.mark.parametrize("algorithm", resample.ALGORITHMS)
@pytest.mark.parametrize("dtype", [torch.float16, torch.float64])
def test_singleton_preserves_range_and_precision(algorithm, dtype):
    image = torch.tensor([[[[0.123456789]]]], dtype=dtype)
    output = resize(image, 3, 4, algorithm, algorithm)
    torch.testing.assert_close(output, image.expand_as(output))
    ramp = torch.arange(8, dtype=dtype).remainder(2).view(1, 1, 2, 4)
    scaled = resize(ramp, 50, 60, algorithm, algorithm)
    assert scaled.min() >= 0 and scaled.max() <= 1


@pytest.mark.skipif(not torch.cuda.is_available(), reason="CUDA unavailable")
@pytest.mark.parametrize("algorithm", resample.ALGORITHMS)
def test_cuda_remains_on_device_and_matches_cpu(algorithm):
    image = torch.rand(2, 3, 33, 35, dtype=torch.float16)
    with torch.autocast("cuda"):
        output = resize(image.cuda(), 21, 29, algorithm, algorithm)
    assert output.is_cuda and output.dtype == image.dtype
    torch.testing.assert_close(output.cpu(), resize(image, 21, 29, algorithm, algorithm), atol=1e-3, rtol=0)


@pytest.mark.skipif(not torch.cuda.is_available(), reason="CUDA unavailable")
@pytest.mark.parametrize("algorithm,channels,width", [("bilinear", 1, 64), ("bicubic", 3, 128)])
def test_extreme_cuda_reduction_preserves_image_or_mask_filter(algorithm, channels, width):
    image = torch.rand(1, channels, 256, 8192)
    expected = resize(image, width, width // 32, algorithm)
    output = resize(image.cuda(), width, width // 32, algorithm)
    assert output.is_cuda
    torch.testing.assert_close(output.cpu(), expected, atol=1e-5, rtol=1e-5)


@pytest.mark.skipif(not torch.cuda.is_available(), reason="CUDA unavailable")
def test_cuda_fallback_is_specific_to_antialias_shared_memory(monkeypatch):
    image = torch.rand(1, 1, 4, 6, device="cuda", dtype=torch.float16)
    calls = []
    interpolate = F.interpolate
    message = "Too much shared memory required: 66820 vs 49152"

    def simulate_limit(value, **options):
        calls.append((value.device.type, options))
        if value.is_cuda:
            raise RuntimeError(message)
        return interpolate(value, **options)

    monkeypatch.setattr(F, "interpolate", simulate_limit)
    output = resize(image, 3, 2, "bicubic")
    assert output.device == image.device and output.dtype == image.dtype
    assert calls == [("cuda", calls[0][1]), ("cpu", calls[0][1])]
    assert calls[0][1]["mode"] == "bicubic" and calls[0][1]["antialias"]
    with pytest.raises(RuntimeError, match="shared memory"):
        resize(image, 12, 8)
    message = "CUDA out of memory"
    with pytest.raises(RuntimeError, match="CUDA out of memory"):
        resize(image, 3, 2)


def test_invalid_resize_settings_are_rejected():
    image = torch.zeros(1, 1, 1, 1)
    with pytest.raises(ValueError, match="unknown"):
        resize(image, 2, 2, "bilinear", "unknown")
    with pytest.raises(ValueError):
        resize(image, 0, 2)
