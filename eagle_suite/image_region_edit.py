"""Reversible local crop and blend for image editing workflows."""

from dataclasses import dataclass
import json
import math

import torch
import torch.nn.functional as F

from .region_masks import prepare_mask
from .region_resample import ALGORITHMS, resize


_REGION_TYPE = "EAGLE_IMAGE_REGION"
_CATEGORY = "🦅 Eagle Suite/图像"
_CHANGED_REGION = "原图或裁切设置在预览后已更改，请重新生成预览再回填。"
_PRERESIZE_MODES = ["最小尺寸", "最大尺寸", "最小和最大尺寸"]
_ALIGNMENTS = ["0", "8", "16", "32", "64", "128", "256", "512"]


@dataclass(frozen=True)
class _Box:
    x: int
    y: int
    width: int
    height: int

    @property
    def right(self):
        return self.x + self.width

    @property
    def bottom(self):
        return self.y + self.height

    @property
    def slices(self):
        return slice(self.y, self.bottom), slice(self.x, self.right)

    def as_dict(self):
        return {"x": self.x, "y": self.y, "width": self.width, "height": self.height}


@dataclass(frozen=True)
class _ImageRegion:
    source: torch.Tensor
    box: _Box
    working_size: tuple[int, int]
    content: _Box
    blend_mask: torch.Tensor
    feather: int
    downscale_algorithm: str
    upscale_algorithm: str
    device: torch.device
    output_device: torch.device
    outpainting: bool


def _read_image(image, label):
    if (not isinstance(image, torch.Tensor) or image.ndim != 4
            or image.shape[-1] not in (3, 4) or not image.is_floating_point()
            or min(image.shape[:3]) < 1):
        raise ValueError(f"{label}需要有效的 RGB 或 RGBA 图像（IMAGE）。")
    return image.shape[:3]


def _read_mask(mask, batch, label):
    if isinstance(mask, torch.Tensor) and mask.ndim == 2:
        mask = mask.unsqueeze(0)
    if (not isinstance(mask, torch.Tensor) or mask.ndim != 3
            or mask.shape[0] not in (1, batch) or min(mask.shape[1:]) < 1
            or not (mask.is_floating_point() or mask.dtype == torch.bool)):
        raise ValueError(f"{label}需要有效的遮罩（MASK），批次数须为 1 或与图像一致。")
    return mask


def _clip_box(left, top, right, bottom, width, height):
    left = max(0, left)
    top = max(0, top)
    right = min(width, right)
    bottom = min(height, bottom)
    if left >= right or top >= bottom:
        raise ValueError("裁切区域与原图没有重叠，请调整坐标和尺寸。")
    return _Box(left, top, right - left, bottom - top)


def _mask_box(mask, *, optional=False, threshold=0):
    # Reduce along each axis to avoid creating a full-size boolean mask or materializing nonzero pixels.
    def active(dims):
        values = mask.amax(dim=dims)
        return (values >= threshold if threshold > 0 else values > 0).nonzero().flatten()

    columns = active((0, 1))
    rows = active((0, 2))
    if not columns.numel() or not rows.numel():
        if optional:
            return None
        raise ValueError("遮罩为空，请先涂抹或连接有效遮罩，也可以选择矩形裁切。")
    left, right = columns[[0, -1]].tolist()
    top, bottom = rows[[0, -1]].tolist()
    return _Box(left, top, right - left + 1, bottom - top + 1)


def _device_for(mode, source_device):
    if mode == "auto":
        return source_device
    if mode == "cpu":
        return torch.device("cpu")
    if mode != "gpu":
        raise ValueError("处理设备应为 auto、cpu 或 gpu。")
    from comfy.model_management import get_torch_device

    device = torch.device(get_torch_device())
    if device.type == "cpu":
        raise ValueError("当前 ComfyUI 没有可用的 GPU，请将处理设备改为 auto 或 cpu。")
    return device


def _check_size(width, height, label):
    if min(width, height) < 1 or max(width, height) > 16384:
        raise ValueError(f"{label} {width} × {height} 超出范围，每边须在 1 至 16384 像素内。")


def _extension(width, height, left, right, up, down):
    factors = (left, right, up, down)
    if not all(0.01 <= value <= 100 for value in factors):
        raise ValueError("外补系数应在 0.01 至 100 之间。")
    pads = tuple(round((factor - 1) * size) for factor, size in zip(factors, (width, width, height, height)))
    left, right, top, bottom = pads
    if width + min(left, 0) + min(right, 0) <= 0 or height + min(top, 0) + min(bottom, 0) <= 0:
        raise ValueError("外补系数会裁掉整张原图，请减少内裁范围。")
    _check_size(width + left + right, height + top + bottom, "外补画布")
    return pads


def _reframe(image, mask, context, pads):
    # Trim first so replicated pixels come from the retained part of the source.
    left, right, top, bottom = pads
    height, width = image.shape[1:3]
    rows = slice(max(0, -top), height + min(0, bottom))
    cols = slice(max(0, -left), width + min(0, right))
    padding = tuple(max(p, 0) for p in pads)
    image = image[:, rows, cols]
    if any(padding):
        image = F.pad(image.movedim(-1, 1), padding, mode="replicate").movedim(1, -1)
        if image.shape[-1] == 4:
            left, right, top, bottom = padding
            image[:, :top, :, 3] = image[:, image.shape[1] - bottom:, :, 3] = 1
            image[:, :, :left, 3] = image[:, :, image.shape[2] - right:, 3] = 1
    mask = F.pad(mask[:, rows, cols], padding, value=1)
    if context is not None:
        context = F.pad(context[:, rows, cols], padding)
    return image, mask, context


def _context_box(selection, width, height, margin, factor, extra):
    if not 1 <= factor <= 100:
        raise ValueError("上下文系数应在 1 至 100 之间。")
    dx = max(margin, math.ceil(selection.width * (factor - 1) / 2 - 1e-9))
    dy = max(margin, math.ceil(selection.height * (factor - 1) / 2 - 1e-9))
    extra = extra or selection
    return _clip_box(min(selection.x - dx, extra.x), min(selection.y - dy, extra.y),
                     max(selection.right + dx, extra.right), max(selection.bottom + dy, extra.bottom),
                     width, height)


def _prescale(width, height, mode, min_width, min_height, max_width, max_height):
    if mode not in _PRERESIZE_MODES:
        raise ValueError("预缩放模式无效。")
    lower = max(min_width / width, min_height / height) if mode != "最大尺寸" else 0
    upper = min(max_width / width, max_height / height) if mode != "最小尺寸" else math.inf
    if lower > upper or upper <= 0:
        raise ValueError("等比预缩放无法同时满足最小和最大尺寸，请修改宽高范围。")
    return min(upper, max(1, lower))


def _working_box(box, width, height, alignment):
    if width < 0 or height < 0:
        raise ValueError("工作宽高需要大于或等于 0。")
    if width == height == 0:
        width, height = box.width, box.height
    width = width or max(1, round(height * box.width / box.height))
    height = height or max(1, round(width * box.height / box.width))
    scale = min(width / box.width, height / box.height)
    content_width = max(1, round(box.width * scale))
    content_height = max(1, round(box.height * scale))
    if str(alignment) not in _ALIGNMENTS:
        raise ValueError("输出对齐倍数无效。")
    if int(alignment):
        multiple = int(alignment)
        width = math.ceil(width / multiple) * multiple
        height = math.ceil(height / multiple) * multiple
    _check_size(width, height, "工作尺寸")
    return (width, height), _Box((width - content_width) // 2, (height - content_height) // 2,
                                 content_width, content_height)


def _padding(content, width, height):
    return content.x, width - content.right, content.y, height - content.bottom


def _patch_output(value, retained, device):
    # A native-size crop may still be a contiguous view. Do not expose stitch data to in-place edits.
    if value.device == retained.device == device and (
            value.untyped_storage().data_ptr() == retained.untyped_storage().data_ptr()):
        return value.clone(memory_format=torch.contiguous_format)
    return value.to(device).contiguous()


def _unpad_box(content, size, width, height, label):
    target_width, target_height = size
    # An upscale can round one axis. Accept that rounding while rejecting a changed aspect ratio.
    if abs(width * target_height - height * target_width) > (target_width + target_height) / 2:
        raise ValueError(f"{label}比例与裁切输出不一致（{width} × {height}，预期 {target_width} × {target_height}）。")
    left = min(width - 1, round(content.x * width / target_width))
    top = min(height - 1, round(content.y * height / target_height))
    right = max(left + 1, round(content.right * width / target_width))
    bottom = max(top + 1, round(content.bottom * height / target_height))
    return slice(top, bottom), slice(left, right)


def _soften(mask, radius, outpainting):
    if not radius:
        return mask
    size = 2 * radius + 1
    horizontal = F.avg_pool2d(mask, kernel_size=(1, size), stride=1, padding=(0, radius),
                              count_include_pad=not outpainting)
    return F.avg_pool2d(horizontal, kernel_size=(size, 1), stride=1, padding=(radius, 0),
                        count_include_pad=not outpainting)


def _validate_approved_region(dynprompt, unique_id):
    current = getattr(dynprompt, "original_prompt", None)
    approval = getattr(current, "review_approval_metadata", None)
    if not approval or not isinstance(approval[0], dict):
        return
    approved = approval[0]
    current_link = current.get(unique_id, {}).get("inputs", {}).get("region")
    approved_link = approved.get(unique_id, {}).get("inputs", {}).get("region")
    if approved_link is None or current_link is None:
        return
    if current_link != approved_link:
        raise ValueError(_CHANGED_REGION)

    from .review_gate import _metadata_prompt

    pending = [str(current_link[0])]
    checked = set()
    while pending:
        node_id = pending.pop()
        if node_id in checked:
            continue
        checked.add(node_id)
        before = approved.get(node_id, {})
        now = current.get(node_id, {})
        inputs = before.get("inputs", {})
        if before.get("class_type") != now.get("class_type"):
            raise ValueError(_CHANGED_REGION)
        if inputs != now.get("inputs", {}):
            comparable = _metadata_prompt({node_id: now})[node_id]
            if inputs != comparable.get("inputs", {}):
                raise ValueError(_CHANGED_REGION)
        pending.extend(str(value[0]) for value in inputs.values()
                       if isinstance(value, list) and len(value) == 2
                       and isinstance(value[1], int) and str(value[0]) in approved)


class EagleLocalInpaintCrop:
    CATEGORY = _CATEGORY
    FUNCTION = "crop"
    RETURN_TYPES = (_REGION_TYPE, "IMAGE", "MASK", "INT", "INT", "INT", "INT", "INT", "INT", "STRING")
    RETURN_NAMES = ("region", "cropped_image", "cropped_mask", "x", "y", "width", "height",
                    "working_width", "working_height", "coordinates_json")
    OUTPUT_TOOLTIPS = (
        "接到局部重绘回填，包含原图、位置、补边与融合遮罩。", "送给重绘模型的图像。", "与重绘图同尺寸的遮罩。",
        "裁切框左边在回填画布上的 X 坐标。", "裁切框上边在回填画布上的 Y 坐标。",
        "在原图或外补画布上回填的宽度，含上下文。", "在原图或外补画布上回填的高度，含上下文。",
        "重绘图实际宽度，含缩放和补边。", "重绘图实际高度，含缩放和补边。",
        "裁切框、选区、画布和重绘图内有效内容坐标。外补时还含原图偏移量。",
    )
    DESCRIPTION = "按遮罩或矩形提取局部编辑区域，输出裁切图、遮罩、原图坐标和回填数据。"

    @classmethod
    def INPUT_TYPES(cls):
        extension = {"default": 1.0, "min": 0.01, "max": 100.0, "step": 0.01,
                     "tooltip": "1 保持不变，1.2 向该侧扩展原图对应边长的 20%，0.8 向内裁掉 20%。"}
        minimum = {"default": 1024, "min": 1, "max": 16384}
        maximum = {"default": 4096, "min": 1, "max": 16384}
        return {
            "required": {
                "image": ("IMAGE",),
                "mode": (["mask", "rectangle"], {"default": "mask"}),
                "context_pixels": ("INT", {"default": 32, "min": 0, "max": 4096,
                                           "tooltip": "沿选区向外保留的参考像素，按原图尺寸计，并为羽化预留空间。"}),
                "target_width": ("INT", {"default": 512, "min": 0, "max": 16384,
                                         "tooltip": "工作尺寸等比缩放并补边。两边为 0 时使用裁切原尺寸，一边为 0 时按比例计算。"}),
                "target_height": ("INT", {"default": 512, "min": 0, "max": 16384}),
                "feather": ("INT", {"default": 8, "min": 0, "max": 512,
                                    "tooltip": "回填融合边缘宽度，按原图像素计。"}),
            },
            "optional": {
                "mask": ("MASK",),
                "x": ("INT", {"default": 0, "min": -16384, "max": 16384, "tooltip": "矩形模式的左边坐标。"}),
                "y": ("INT", {"default": 0, "min": -16384, "max": 16384, "tooltip": "矩形模式的上边坐标。"}),
                "width": ("INT", {"default": 0, "min": 0, "max": 16384, "tooltip": "矩形宽度，0 延伸到右边。"}),
                "height": ("INT", {"default": 0, "min": 0, "max": 16384, "tooltip": "矩形高度，0 延伸到底边。"}),
                "optional_context_mask": ("MASK", {"tooltip": "将指定区域纳入参考范围，不增加涂抹或回填范围。"}),
                "context_from_mask_extend_factor": ("FLOAT", {"default": 1.0, "min": 1.0, "max": 100.0, "step": 0.01,
                    "tooltip": "按选区宽高等比增加上下文，和固定边距、羽化半径取较大值。"}),
                "output_resize_to_target_size": ("BOOLEAN", {"default": True,
                    "tooltip": "关闭后忽略目标宽高，使用裁切或预缩放尺寸。"}),
                "output_padding": (_ALIGNMENTS, {"default": "0",
                    "tooltip": "将重绘图宽高补齐到指定倍数。0 不对齐。回填时自动去掉补边。"}),
                "downscale_algorithm": (ALGORITHMS, {"default": "bilinear", "tooltip": "裁切和回填时缩小图像的算法。"}),
                "upscale_algorithm": (ALGORITHMS, {"default": "bilinear", "tooltip": "裁切和回填时放大图像的算法。"}),
                "mask_fill_holes": ("BOOLEAN", {"default": False}),
                "mask_expand_pixels": ("INT", {"default": 0, "min": 0, "max": 4096}),
                "mask_invert": ("BOOLEAN", {"default": False}),
                "mask_hipass_filter": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.01,
                    "tooltip": "忽略低于此强度的遮罩和上下文遮罩像素。"}),
                "mask_blend_pixels": ("INT", {"default": 0, "min": 0, "max": 512,
                    "tooltip": "在原图上扩展并柔化重绘遮罩，回填羽化可另外调节。"}),
                "preresize": ("BOOLEAN", {"default": False,
                    "tooltip": "按整张原图的尺寸计算等比缩放，仅重采样所需区域。坐标和回填底图保持原图精度。"}),
                "preresize_mode": (_PRERESIZE_MODES, {"default": "最小尺寸"}),
                "preresize_min_width": ("INT", minimum.copy()),
                "preresize_min_height": ("INT", minimum.copy()),
                "preresize_max_width": ("INT", maximum.copy()),
                "preresize_max_height": ("INT", maximum.copy()),
                "extend_for_outpainting": ("BOOLEAN", {"default": False,
                    "tooltip": "新增画布自动加入重绘遮罩。矩形输入使用原图坐标，输出使用调整后的画布坐标。"}),
                "extend_up_factor": ("FLOAT", extension.copy()),
                "extend_down_factor": ("FLOAT", extension.copy()),
                "extend_left_factor": ("FLOAT", extension.copy()),
                "extend_right_factor": ("FLOAT", extension.copy()),
                "device_mode": (["auto", "cpu", "gpu"], {"default": "auto",
                    "tooltip": "auto 跟随输入图像。GPU 使用 ComfyUI 设备进行缩放和融合。填孔、扩展和柔化在 CPU 处理。"}),
            },
        }

    @torch.no_grad()
    def crop(self, image, mode="mask", context_pixels=32, target_width=512, target_height=512,
             feather=8, mask=None, x=0, y=0, width=0, height=0,
             optional_context_mask=None, context_from_mask_extend_factor=1.0,
             output_resize_to_target_size=True, output_padding="0",
             downscale_algorithm="bilinear", upscale_algorithm="bilinear",
             mask_fill_holes=False, mask_expand_pixels=0, mask_invert=False,
             mask_hipass_filter=0.0, mask_blend_pixels=0, preresize=False,
             preresize_mode="最小尺寸", preresize_min_width=1024, preresize_min_height=1024,
             preresize_max_width=4096, preresize_max_height=4096, extend_for_outpainting=False,
             extend_up_factor=1.0, extend_down_factor=1.0, extend_left_factor=1.0,
             extend_right_factor=1.0, device_mode="auto"):
        batch, source_height, source_width = _read_image(image, "原图")
        output_device = image.device
        device = _device_for(device_mode, output_device)
        if device_mode == "cpu":
            image = image.cpu()
        context = optional_context_mask
        if context is not None:
            context = _read_mask(context, batch, "上下文遮罩")
            if context.shape[1:] != (source_height, source_width):
                raise ValueError("上下文遮罩尺寸须与原图一致。")
            if device_mode == "cpu":
                context = context.cpu()
        if mask is not None:
            mask = _read_mask(mask, batch, "裁切遮罩")
            if mask.shape[1:] != (source_height, source_width):
                raise ValueError("裁切遮罩尺寸须与原图一致，请连接同一尺寸的图像与遮罩。")
            if device_mode == "cpu":
                mask = mask.cpu()
            if mask_fill_holes or mask_expand_pixels or mask_invert or mask_hipass_filter or mask_blend_pixels:
                mask = prepare_mask(mask.to(device), mask_fill_holes, mask_expand_pixels, mask_invert,
                                    mask_hipass_filter, mask_blend_pixels)
        if not 0 <= context_pixels <= 4096 or not 0 <= feather <= 512:
            raise ValueError("上下文边距或羽化半径超出支持范围。")

        pads = (0, 0, 0, 0)
        if extend_for_outpainting:
            pads = _extension(source_width, source_height, extend_left_factor, extend_right_factor,
                              extend_up_factor, extend_down_factor)
        if mode == "rectangle":
            if width < 0 or height < 0:
                raise ValueError("矩形宽高需要大于或等于 0。")
            selection = _clip_box(x, y, x + width if width else source_width,
                                  y + height if height else source_height, source_width, source_height)
            if any(pads):
                # The rectangle is specified before extending. Restrict its mask before adding new strips.
                rows, columns = selection.slices
                if mask is None:
                    mask = torch.zeros((1, source_height, source_width), device=image.device)
                    mask[:, rows, columns] = 1
                else:
                    mask = F.pad(mask[:, rows, columns], _padding(selection, source_width, source_height))
        elif mode != "mask":
            raise ValueError("裁切模式必须为遮罩或矩形。")

        if any(pads):
            if mask is None:
                mask = torch.zeros((1, source_height, source_width), device=image.device)
            image, mask, context = _reframe(image, mask, context, pads)
        if mode == "mask" or any(pads):
            if mask is None:
                raise ValueError("遮罩裁切需要连接遮罩，也可以选择矩形裁切。")
            selection = _mask_box(mask)

        canvas_height, canvas_width = image.shape[1:3]
        extra = _mask_box(context, optional=True, threshold=mask_hipass_filter) if context is not None else None
        box = _context_box(selection, canvas_width, canvas_height, max(context_pixels, feather),
                           context_from_mask_extend_factor, extra)
        # Compute the full-frame scale, then resample just the needed patch. Never resize the stitch base.
        sample = box
        if preresize:
            scale = _prescale(source_width, source_height, preresize_mode, preresize_min_width,
                              preresize_min_height, preresize_max_width, preresize_max_height)
            sample = _Box(0, 0, max(1, round(box.width * scale)), max(1, round(box.height * scale)))
            _check_size(sample.width, sample.height, "预缩放区域")
        if not output_resize_to_target_size:
            target_width = target_height = 0
        # A narrow ROI may round to one pixel during pre-resize. Fit the target using its original aspect.
        aspect = box if target_width or target_height else sample
        working_size, content = _working_box(aspect, target_width, target_height, output_padding)
        working_width, working_height = working_size
        rows, columns = box.slices
        selected_rows, selected_columns = selection.slices
        if mask is None:
            selected_mask = torch.ones((1, selection.height, selection.width), device=image.device)
        else:
            selected_mask = mask[:, selected_rows, selected_columns].to(device=image.device, dtype=torch.float32)
            selected_mask = selected_mask.clamp(0, 1)
        mask_pad = (selection.x - box.x, box.right - selection.right,
                    selection.y - box.y, box.bottom - selection.bottom)
        blend_mask = F.pad(selected_mask, mask_pad) if any(mask_pad) else selected_mask

        patch = image[:, rows, columns, :].permute(0, 3, 1, 2).to(device)
        patch_mask = blend_mask[:, None].to(device)
        if preresize:
            patch = resize(patch, sample.width, sample.height, downscale_algorithm, upscale_algorithm)
            patch_mask = resize(patch_mask, sample.width, sample.height)
        patch = resize(patch, content.width, content.height, downscale_algorithm, upscale_algorithm)
        patch_mask = resize(patch_mask, content.width, content.height)
        pad = _padding(content, *working_size)
        if any(pad):
            patch = F.pad(patch, pad, mode="replicate")
            patch_mask = F.pad(patch_mask, pad)
        region = _ImageRegion(image, box, working_size, content, blend_mask, feather,
                              downscale_algorithm, upscale_algorithm, device, output_device, any(pads))
        coordinates = {"version": 1, "coordinate_space": "source_pixels", **box.as_dict(),
                       "canvas_width": canvas_width, "canvas_height": canvas_height,
                       "selection": selection.as_dict(), "working_width": working_width,
                       "working_height": working_height, "working_content": content.as_dict()}
        if any(pads):
            coordinates["coordinate_space"] = "canvas_pixels"
            coordinates["source_on_canvas"] = _Box(pads[0], pads[2], source_width, source_height).as_dict()
        return (region, _patch_output(patch.permute(0, 2, 3, 1), image, output_device),
                _patch_output(patch_mask[:, 0].expand(batch, -1, -1), blend_mask, output_device),
                box.x, box.y, box.width, box.height, working_width, working_height, json.dumps(coordinates))


class EagleLocalInpaintStitch:
    CATEGORY = _CATEGORY
    FUNCTION = "stitch"
    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("image",)
    DESCRIPTION = "读取局部裁切的回填数据，把确认后的局部图像融合回原图。"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {"region": (_REGION_TYPE,), "edited_image": ("IMAGE",)},
            "optional": {
                "replacement_mask": ("MASK", {"tooltip": "以裁切图坐标替换原遮罩，用于按生成后的文字或其它区域回填。"}),
            },
            "hidden": {"dynprompt": "DYNPROMPT", "unique_id": "UNIQUE_ID"},
        }

    @torch.no_grad()
    def stitch(self, region, edited_image, replacement_mask=None, dynprompt=None, unique_id=None):
        if not isinstance(region, _ImageRegion):
            raise ValueError("回填区域无效，请连接 Eagle 局部裁切节点的回填数据。")
        _validate_approved_region(dynprompt, unique_id)
        batch, height, width = _read_image(edited_image, "回填图像")
        source = region.source
        if source.shape[0] not in (1, batch):
            raise ValueError("回填图像批次数须与原图一致，单张原图可以接收多个编辑结果。")

        box = region.box
        content, size = region.content, region.working_size
        rows, columns = _unpad_box(content, size, width, height, "回填图像")
        device = region.device
        patch = edited_image[:, rows, columns, :].permute(0, 3, 1, 2).to(device=device, dtype=source.dtype)
        has_alpha = patch.shape[1] == 4
        if has_alpha:
            # Resample premultiplied colors so transparent patch pixels cannot bleed into the result.
            opacity = patch[:, 3:4].clamp(0, 1)
            patch = torch.cat((patch[:, :3] * opacity, opacity), dim=1)
        patch = resize(patch, box.width, box.height, region.downscale_algorithm,
                       region.upscale_algorithm).permute(0, 2, 3, 1)
        if replacement_mask is not None:
            replacement_mask = _read_mask(replacement_mask, batch, "替换遮罩")
            mask_height, mask_width = replacement_mask.shape[-2:]
            mask_rows, mask_columns = _unpad_box(content, size, mask_width, mask_height, "替换遮罩")
            mask = replacement_mask[:, None, mask_rows, mask_columns].to(device=device, dtype=torch.float32)
            mask = resize(mask, box.width, box.height).clamp(0, 1)
        else:
            mask = region.blend_mask[:, None].to(device)
        alpha = _soften(mask, region.feather, region.outpainting).permute(0, 2, 3, 1).to(dtype=source.dtype)

        result = source.expand(batch, -1, -1, -1).clone()
        rows, columns = box.slices
        destination = result[:, rows, columns, :3]
        base = destination.to(device)
        if has_alpha:
            # Negative lobes of sharp resampling kernels can otherwise brighten transparent edges.
            if {region.downscale_algorithm, region.upscale_algorithm} & {"bicubic", "lanczos"}:
                patch[..., :3].clamp_max_(patch[..., 3:4])
            effective_alpha = alpha * patch[..., 3:4]
            blended = base * (1 - effective_alpha) + patch[..., :3] * alpha
        else:
            effective_alpha = alpha
            blended = torch.lerp(base, patch, alpha)
        destination.copy_(torch.where(effective_alpha > 0, blended, base))
        return (result.to(region.output_device),)
