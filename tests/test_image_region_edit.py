"""Local crop and stitch regressions using synthetic images."""

import asyncio
import importlib.util
import json
import os
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace

import pytest
import torch


REPO = Path(__file__).resolve().parents[1]
COMFY_ROOT = os.environ.get("COMFYUI_ROOT")
if COMFY_ROOT:
    sys.path.insert(0, str(Path(COMFY_ROOT).expanduser()))


def load_module(name, path, **options):
    spec = importlib.util.spec_from_file_location(name, path, **options)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


unit = ModuleType("eagle_region_unit")
unit.__path__ = [str(REPO / "eagle_suite")]
sys.modules[unit.__name__] = unit
region_edit = load_module("eagle_region_unit.image_region_edit", REPO / "eagle_suite" / "image_region_edit.py")
crop = region_edit.EagleLocalInpaintCrop().crop
stitch = region_edit.EagleLocalInpaintStitch().stitch


def test_mask_crop_exports_source_coordinates_and_preserves_outside_pixels():
    source = torch.linspace(0, 0.8, 24 * 32 * 3).reshape(1, 24, 32, 3)
    mask = torch.zeros((1, 24, 32))
    mask[:, 4:9, 7:13] = 1
    original = source.clone()

    region, image, patch_mask, x, y, width, height, work_width, work_height, raw_coordinates = crop(
        source, mask=mask, context_pixels=2, feather=0, target_width=0, target_height=0,
    )

    assert (x, y, width, height) == (5, 2, 10, 9)
    assert (work_width, work_height) == (10, 9)
    assert torch.equal(image, source[:, 2:11, 5:15])
    assert torch.equal(patch_mask, mask[:, 2:11, 5:15])
    coordinates = json.loads(raw_coordinates)
    assert coordinates["version"] == 1
    assert coordinates["coordinate_space"] == "source_pixels"
    assert (coordinates["canvas_width"], coordinates["canvas_height"]) == (32, 24)
    assert coordinates["selection"] == {"x": 7, "y": 4, "width": 6, "height": 5}

    edited = torch.ones_like(image)
    result, = stitch(region, edited)
    assert torch.equal(result[mask == 0], original[mask == 0])
    assert torch.eq(result[mask > 0], 1).all()
    assert torch.equal(source, original)


def test_clipped_rectangle_removes_padding_and_restores_proportional_patch():
    source = torch.zeros((1, 10, 12, 3))
    region, image, patch_mask, *geometry, raw_coordinates = crop(
        source, mode="rectangle", x=-2, y=8, width=10, height=4,
        context_pixels=0, target_width=8, target_height=8, feather=0,
    )
    assert geometry == [0, 8, 8, 2, 8, 8]
    assert image.shape == (1, 8, 8, 3)
    assert json.loads(raw_coordinates)["working_content"] == {"x": 0, "y": 3, "width": 8, "height": 2}
    assert patch_mask[:, 3:5].sum().item() == 16
    assert patch_mask.sum().item() == 16

    # The preview may return a proportional upscale. The bright padded area must disappear.
    edited = torch.ones((1, 16, 16, 3))
    edited[:, 6:10] = 0.25
    result, = stitch(region, edited)
    assert torch.eq(result[:, 8:, :8], 0.25).all()
    assert torch.count_nonzero(result[:, :8]).item() == 0
    assert torch.count_nonzero(result[:, :, 8:]).item() == 0


def test_replacement_mask_uses_working_coordinates_and_feather_stays_local():
    source = torch.zeros((1, 24, 32, 3))
    mask = torch.zeros((1, 24, 32))
    mask[:, 8:16, 10:22] = 1
    region, image, patch_mask, x, y, *_ = crop(
        source, mask=mask, context_pixels=3, feather=1, target_width=18, target_height=18,
    )
    # The replacement chooses a single working-patch pixel, rather than the old mask.
    replacement = torch.zeros_like(patch_mask)
    replacement[:, 5, 6] = 1
    result, = stitch(region, torch.ones_like(image), replacement)
    expected = torch.zeros_like(source)
    # An 18×14 ROI fills working rows 2:16. Feather radius 1 affects a 3×3 region.
    expected[:, y + 2:y + 5, x + 5:x + 8] = 1 / 9
    torch.testing.assert_close(result, expected, atol=0, rtol=1e-6)


def test_rgba_stitch_retains_source_alpha_and_broadcasts_one_source():
    source = torch.zeros((1, 4, 7, 4))
    source[..., 3] = 0.6
    region, image, *_ = crop(
        source, mode="rectangle", x=2, y=1, width=2, height=2,
        context_pixels=0, target_width=0, target_height=0, feather=0,
    )
    assert image.shape[-1] == 4
    edits = torch.ones((2, 2, 2, 4))
    edits[0, ..., 3] = 0.25
    edits[1, ..., 3] = 0
    result, = stitch(region, edits)
    assert result.shape == (2, 4, 7, 4)
    assert torch.eq(result[0, 1:3, 2:4, :3], 0.25).all()
    assert torch.equal(result[1], source[0])
    assert torch.equal(result[..., 3], source[..., 3].expand(2, -1, -1))


def test_batched_masks_keep_distinct_pixels_in_common_region():
    source = torch.zeros((2, 6, 10, 3))
    mask = torch.zeros((2, 6, 10), dtype=torch.bool)
    mask[0, 1:3, 1:3] = True
    mask[1, 3:5, 6:9] = True
    region, image, patch_mask, *geometry, _ = crop(
        source, mask=mask, context_pixels=0, target_width=0, target_height=0, feather=0,
    )
    assert geometry == [1, 1, 8, 4, 8, 4]
    assert torch.equal(patch_mask.bool(), mask[:, 1:5, 1:9])
    result, = stitch(region, torch.ones_like(image))
    assert torch.eq(result[mask], 1).all()
    assert torch.eq(result[~mask], 0).all()
    with pytest.raises(ValueError, match="批次数"):
        stitch(region, image[:1])


def test_clear_errors_for_empty_mask_bad_source_size_and_distorted_edit():
    source = torch.zeros((1, 8, 9, 3))
    with pytest.raises(ValueError, match="遮罩为空"):
        crop(source, mask=torch.zeros((1, 8, 9)))
    with pytest.raises(ValueError, match="尺寸须与原图一致"):
        crop(source, mask=torch.ones((1, 4, 9)))
    with pytest.raises(ValueError, match="没有重叠"):
        crop(source, mode="rectangle", x=9, width=3)
    region, *_ = crop(source, mode="rectangle", target_width=8, target_height=8)
    with pytest.raises(ValueError, match="比例与裁切输出不一致"):
        stitch(region, torch.zeros((1, 8, 15, 3)))


def test_legacy_port_order_and_widget_defaults():
    node = region_edit.EagleLocalInpaintCrop
    assert node.RETURN_NAMES == ("region", "cropped_image", "cropped_mask", "x", "y",
                                 "width", "height", "working_width", "working_height", "coordinates_json")
    inputs = node.INPUT_TYPES()
    assert list(inputs["optional"])[:6] == ["mask", "x", "y", "width", "height", "optional_context_mask"]
    kwargs = {key: spec[1]["default"] for group in inputs.values() for key, spec in group.items()
              if spec[0] not in ("IMAGE", "MASK")}
    image = torch.rand(1, 58, 71, 3)
    mask = torch.zeros(1, 58, 71)
    mask[:, 27:35, 4:17] = 1
    old = crop(image, mask=mask)
    new = crop(image, mask=mask, **kwargs)
    assert old[3:] == new[3:] and new[7:9] == (512, 512)
    assert torch.equal(old[1], new[1]) and torch.equal(old[2], new[2])


def test_extra_context_and_alignment_do_not_expand_the_edited_area():
    image = torch.zeros(1, 30, 44, 3)
    mask = torch.zeros(1, 30, 44)
    mask[:, 10:16, 12:22] = 1
    context = torch.zeros_like(mask)
    context[:, 6, 32] = 1
    context[:, 2, 40] = 0.05
    region, patch, patch_mask, *geometry, coords = crop(
        image, mask=mask, context_pixels=0, feather=0, optional_context_mask=context,
        mask_hipass_filter=0.1, context_from_mask_extend_factor=2.0,
        output_resize_to_target_size=False, output_padding="8",
    )
    assert geometry == [7, 6, 26, 13, 32, 16]
    assert json.loads(coords)["working_content"] == {"x": 3, "y": 1, "width": 26, "height": 13}
    assert patch.shape == (1, 16, 32, 3) and patch_mask.sum() == 60
    result, = stitch(region, torch.ones_like(patch))
    assert torch.equal(result[..., 0], mask)
    with pytest.raises(ValueError, match="上下文遮罩"):
        crop(image, mask=mask, optional_context_mask=context[:, 1:])


def test_rectangular_selection_can_have_context_but_never_paints_it():
    source = torch.zeros(1, 8, 16, 3)
    ctx = torch.ones(8, 16)
    region, patch, patch_mask, *geometry, _ = crop(
        source, mode="rectangle", x=3, y=4, width=5, height=2, context_pixels=0, feather=0,
        optional_context_mask=ctx, output_resize_to_target_size=False,
    )
    assert geometry == [0, 0, 16, 8, 16, 8]
    assert patch_mask.sum() == 10
    result, = stitch(region, torch.ones_like(patch))
    assert torch.all(result[:, 4:6, 3:8] == 1) and result.sum() == 30


@pytest.mark.parametrize("mode,expected", [("最小尺寸", (16, 8)), ("最大尺寸", (4, 2)),
                                            ("最小和最大尺寸", (8, 4))])
def test_preresize_uses_full_frame_ratio_but_returns_original_coordinates(mode, expected):
    source = torch.zeros(1, 16, 32, 3)
    minimum = 8 if mode == "最小和最大尺寸" else 32
    maximum = 64 if mode == "最小和最大尺寸" else 16
    region, patch, _, *geometry, _ = crop(
        source, mode="rectangle", x=5, y=3, width=8, height=4, feather=0, context_pixels=0,
        preresize=True, preresize_mode=mode, preresize_min_width=minimum, preresize_min_height=minimum,
        preresize_max_width=maximum, preresize_max_height=maximum, output_resize_to_target_size=False,
    )
    assert geometry == [5, 3, 8, 4, *expected]
    result, = stitch(region, torch.ones_like(patch))
    assert result.shape == source.shape
    assert torch.allclose(result[:, 3:7, 5:13], torch.ones(1, 4, 8, 3))
    assert result.sum().item() == pytest.approx(8 * 4 * 3)


def test_extensions_mark_only_new_pixels_and_expose_canvas_offset():
    source = torch.zeros(1, 8, 10, 4)
    source[..., 3] = 0.25
    region, patch, patch_mask, *geometry, coords = crop(
        source, context_pixels=0, feather=0, extend_for_outpainting=True,
        extend_left_factor=1.2, extend_up_factor=1.25, extend_down_factor=0.75,
        output_resize_to_target_size=False,
    )
    assert geometry == [0, 0, 12, 8, 12, 8]
    metadata = json.loads(coords)
    assert metadata["coordinate_space"] == "canvas_pixels"
    assert metadata["source_on_canvas"] == {"x": 2, "y": 2, "width": 10, "height": 8}
    assert patch_mask[:, 2:, 2:].sum() == 0 and patch_mask.sum() == 36
    result, = stitch(region, torch.ones_like(patch))
    assert torch.equal(result[:, 2:, 2:], source[:, :6])
    assert torch.all(result[patch_mask > 0] == 1)


def test_prescale_rounding_does_not_distort_final_aspect():
    source = torch.rand(1, 300, 600, 3)
    result = crop(source, mode="rectangle", width=42, height=14, feather=0, context_pixels=0,
                  target_width=180, target_height=90, preresize=True, preresize_mode="最大尺寸",
                  preresize_max_width=60, preresize_max_height=30)
    assert json.loads(result[-1])["working_content"] == {"x": 0, "y": 15, "width": 180, "height": 60}


def test_rectangle_stays_in_original_coordinates_during_outpaint():
    source = torch.zeros(1, 8, 10, 3)
    region, patch, patch_mask, *geometry, _ = crop(
        source, mode="rectangle", x=3, y=2, width=2, height=1, feather=0, context_pixels=0,
        extend_for_outpainting=True, extend_left_factor=1.2, output_resize_to_target_size=False,
    )
    assert geometry == [0, 0, 7, 8, 7, 8]
    assert patch_mask.sum() == 18
    result, = stitch(region, torch.ones_like(patch))
    assert torch.all(result[:, 2, 5:7] == 1) and torch.all(result[:, :, :2] == 1)


def test_advanced_mask_processing_controls_both_model_and_stitch():
    source = torch.zeros(1, 16, 16, 3)
    mask = torch.zeros(1, 16, 16)
    mask[:, 4:11, 4:11] = 1
    mask[:, 6:8, 6:8] = 0
    mask[:, 1, 1] = 0.01
    region, patch, patch_mask, *geometry, _ = crop(
        source, mask=mask, mask_fill_holes=True, mask_hipass_filter=0.1, mask_expand_pixels=1,
        context_pixels=0, feather=0, output_resize_to_target_size=False,
    )
    assert geometry == [3, 3, 9, 9, 9, 9]
    assert patch_mask[0, 3, 3] == 1
    result, = stitch(region, torch.ones_like(patch))
    assert torch.equal(result[:, 3:12, 3:12, 0], patch_mask)
    assert result[0, 1, 1, 0] == 0


def test_scaling_algorithms_used_in_both_directions_and_padding_removed():
    source = torch.rand(1, 6, 10, 3)
    region, patch, *_, coords = crop(
        source, mode="rectangle", target_width=5, target_height=3, feather=0,
        output_padding="8", downscale_algorithm="nearest", upscale_algorithm="nearest", device_mode="cpu",
    )
    assert json.loads(coords)["working_content"] == {"x": 1, "y": 2, "width": 5, "height": 3}
    assert torch.equal(patch[:, 2:5, 1:6], source[:, 1::2, 1::2])
    result, = stitch(region, patch)
    expected = source[:, 1::2, 1::2].repeat_interleave(2, 1).repeat_interleave(2, 2)
    assert torch.equal(result, expected)


def test_padding_and_extension_with_real_mask_and_feather():
    source = torch.zeros(1, 12, 10, 3)
    original_mask = torch.zeros(1, 12, 10, dtype=torch.bool)
    original_mask[:, 4:8, 2:5] = True
    region, patch, patch_mask, *geometry, _ = crop(
        source, mask=original_mask, context_pixels=0, feather=1,
        extend_for_outpainting=True, extend_right_factor=1.4, extend_down_factor=1.25,
        output_resize_to_target_size=False, output_padding="8",
    )
    # The right strip spans the full height, and the bottom strip spans the full width.
    assert geometry == [0, 0, 14, 15, 16, 16]
    assert patch_mask.sum() == 12 + 12 * 4 + 14 * 3
    result, = stitch(region, torch.ones_like(patch))
    assert torch.all(result[:, -1] == 1) and torch.all(result[:, :, -1] == 1)
    assert torch.all(result[:, 5:7, 3] == 1)
    assert not torch.any(result[:, :3, :8])


@pytest.mark.parametrize("algorithm", ["bicubic", "lanczos"])
def test_rgba_negative_filter_lobes_cannot_push_color_past_opacity(algorithm):
    source = torch.ones(1, 32, 32, 3)
    region, *_ = crop(source, mode="rectangle", target_width=2, target_height=2, feather=0,
                      upscale_algorithm=algorithm)
    patch = torch.ones(1, 2, 2, 4)
    patch[:, :, 0, 3] = 0.5
    patch[:, :, 1, :3] = 0
    result, = stitch(region, patch)
    assert result.min() >= 0 and result.max() <= 1


def test_in_place_patch_edits_do_not_change_the_source_or_stitch_mask():
    source = torch.zeros(1, 32, 32, 3)
    mask = torch.zeros(1, 32, 32)
    mask[:, 12:16, 12:16] = 1
    region, patch, patch_mask, *_ = crop(source, mask=mask, feather=0, output_resize_to_target_size=False)
    patch.fill_(1)
    patch_mask.zero_()
    assert source.sum() == 0
    result, = stitch(region, patch)
    assert torch.equal(result[..., 0], mask)


@pytest.mark.skipif(not torch.cuda.is_available(), reason="requires CUDA")
@pytest.mark.parametrize("source_device,mode", [("cpu", "gpu"), ("cuda", "cpu"), ("cuda", "auto")])
def test_compute_device_is_independent_of_image_device(monkeypatch, source_device, mode):
    mm = pytest.importorskip("comfy.model_management")
    monkeypatch.setattr(mm, "get_torch_device", lambda: torch.device("cuda"))
    source = torch.zeros((1, 14, 21, 3), device=source_device)
    mask = torch.zeros((1, 14, 21))
    mask[:, 4:8, 5:10] = 1
    region, patch, patch_mask, *_ = crop(
        source, mask=mask, context_pixels=1, feather=0, target_width=25, target_height=25,
        mask_expand_pixels=1, device_mode=mode, upscale_algorithm="lanczos", downscale_algorithm="bicubic",
    )
    assert region.device.type == ("cpu" if mode == "cpu" else "cuda")
    if mode == "cpu":
        assert region.source.device.type == region.blend_mask.device.type == "cpu"
    result, = stitch(region, torch.ones_like(patch))
    assert result.device == patch.device == patch_mask.device == source.device
    expected = torch.zeros_like(source)
    expected[:, 3:9, 4:11] = 1
    torch.testing.assert_close(result, expected)


def test_gpu_selection_does_not_silently_run_on_cpu(monkeypatch):
    mm = pytest.importorskip("comfy.model_management")
    monkeypatch.setattr(mm, "get_torch_device", lambda: torch.device("cpu"))
    with pytest.raises(ValueError, match="GPU"):
        crop(torch.zeros(1, 8, 12, 3), mode="rectangle", device_mode="gpu")


@pytest.mark.skipif(not torch.cuda.is_available(), reason="requires CUDA")
def test_forced_cpu_outpaint_keeps_canvas_on_cpu_and_returns_to_original_device():
    source = torch.zeros((1, 24, 32, 3), device="cuda")
    region, patch, mask, *_ = crop(source, extend_for_outpainting=True, extend_right_factor=1.25,
                                  device_mode="cpu", target_width=16, target_height=16, feather=0)
    assert region.source.device.type == region.blend_mask.device.type == "cpu"
    result, = stitch(region, torch.ones_like(patch))
    assert result.device == patch.device == mask.device == source.device
    assert result.shape == (1, 24, 40, 3)
    torch.testing.assert_close(result[:, :, 32:], torch.ones_like(result[:, :, 32:]))
    assert not torch.any(result[:, :, :32])


def test_invalid_settings_fail_before_allocation():
    source = torch.zeros(1, 10, 100, 3)
    with pytest.raises(ValueError, match="预缩放"):
        crop(source, mode="rectangle", preresize=True, preresize_mode="最小和最大尺寸",
             preresize_min_height=128, preresize_max_width=256)
    with pytest.raises(ValueError, match="外补"):
        crop(source, mode="rectangle", extend_for_outpainting=True, extend_up_factor=0.3, extend_down_factor=0.3)
    with pytest.raises(ValueError, match="工作尺寸"):
        crop(source, mode="rectangle", target_width=0, target_height=16384)


@pytest.mark.parametrize("changed_input", [None, ("2", "context_pixels"), ("1", "revision")],
                         ids=["unchanged", "crop_changed", "source_changed"])
def test_preview_confirmation_stitches_only_its_original_crop(monkeypatch, tmp_path, changed_input):
    pytest.importorskip("folder_paths")
    import folder_paths
    import nodes as comfy_nodes
    from execution import PromptExecutor, validate_prompt

    package_name = "eagle_region_integration"
    package = load_module(package_name, REPO / "__init__.py", submodule_search_locations=[str(REPO)])
    isolation = importlib.import_module(f"{package_name}.eagle_suite.execution_isolation")
    registry = package.NODE_CLASS_MAPPINGS
    assert registry["EagleLocalInpaintCrop"].RETURN_TYPES[0] == "EAGLE_IMAGE_REGION"
    assert registry["EagleLocalInpaintStitch"].RETURN_TYPES == ("IMAGE",)
    source = torch.zeros((1, 16, 20, 3))
    mask = torch.zeros((1, 16, 20))
    mask[:, 3:10, 4:9] = 1
    generations = []
    outputs = []

    class Source:
        RETURN_TYPES = ("IMAGE", "MASK")
        FUNCTION = "run"

        @classmethod
        def INPUT_TYPES(cls):
            return {"required": {"revision": ("INT",)}}

        def run(self, revision):
            return source + revision * 0.25, mask

    class Generate:
        RETURN_TYPES = ("IMAGE",)
        FUNCTION = "run"

        @classmethod
        def INPUT_TYPES(cls):
            return {"required": {"image": ("IMAGE",)}}

        def run(self, image):
            generations.append(image.shape)
            return (torch.ones_like(image),)

    class Capture(Generate):
        RETURN_TYPES = ()
        OUTPUT_NODE = True

        def run(self, image):
            outputs.append(image)
            return ()

    monkeypatch.setattr(folder_paths, "get_temp_directory", lambda: str(tmp_path))
    classes = {**registry, "RegionTestSource": Source, "RegionTestGenerate": Generate, "RegionTestCapture": Capture}
    for key, node_class in classes.items():
        monkeypatch.setitem(comfy_nodes.NODE_CLASS_MAPPINGS, key, node_class)
    run_filter = isolation.make_prompt_filter(registry, comfy_nodes.NODE_CLASS_MAPPINGS)
    executor = PromptExecutor(SimpleNamespace(client_id=None, last_node_id=None, sockets_metadata={},
                                               send_sync=lambda *_args: None),
                              cache_type=False, cache_args={"ram": 0.0, "ram_inactive": 0.0})
    prompt = {
        "1": {"class_type": "RegionTestSource", "inputs": {"revision": 0}},
        "2": {"class_type": "EagleLocalInpaintCrop", "inputs": {
            "image": ["1", 0], "mask": ["1", 1], "mode": "mask", "context_pixels": 2,
            "target_width": 16, "target_height": 16, "feather": 0,
        }},
        "3": {"class_type": "RegionTestGenerate", "inputs": {"image": ["2", 1]}},
        "4": {"class_type": "EagleReviewGate", "inputs": {
            "value": ["3", 0], "需要确认": True, "确认令牌": "", "对比图像": ["2", 1],
        }},
        "5": {"class_type": "EagleLocalInpaintStitch", "inputs": {"region": ["2", 0], "edited_image": ["4", 0]}},
        "6": {"class_type": "RegionTestCapture", "inputs": {"image": ["5", 0]}},
    }

    def execute(prompt_id):
        submission = run_filter({"prompt": prompt})
        valid, error, targets, node_errors = asyncio.run(validate_prompt(
            prompt_id, submission["prompt"], submission.get("partial_execution_targets"),
        ))
        assert valid and not node_errors, (error, node_errors)
        return executor.execute(submission["prompt"], prompt_id, submission.get("extra_data", {}),
                                execute_outputs=targets) or executor

    run = execute("region-pending")
    assert run.success, run.status_messages
    pending = run.history_result["outputs"]["4"]["eagle_review"][0]
    assert pending["state"] == "pending"
    assert pending["images"] and pending["reference_images"]
    assert not outputs

    prompt["4"]["inputs"]["确认令牌"] = pending["token"]
    if changed_input:
        node_id, input_name = changed_input
        prompt[node_id]["inputs"][input_name] += 1
    run = execute("region-approved")
    assert generations == [(1, 16, 16, 3)]
    if changed_input:
        assert not run.success
        assert not outputs
        error, = (data for event, data in run.status_messages if event == "execution_error")
        assert error["node_id"] == "5"
        assert "重新" in error["exception_message"] and "预览" in error["exception_message"]
        return

    assert run.success, run.status_messages
    assert run.history_result["outputs"]["4"]["eagle_review"][0]["state"] == "approved"
    result, = outputs
    assert result.shape == source.shape
    torch.testing.assert_close(result[mask == 1], torch.ones_like(result[mask == 1]))
    assert torch.eq(result[mask == 0], 0).all()
