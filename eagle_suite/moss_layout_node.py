"""Compile Eagle's pixel-space layout, preview, and MOSS control images."""

import json
import logging
import math
import os
import re
from functools import lru_cache
from hashlib import sha256
from itertools import count
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np
import torch
from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps


MAX_SIDE = 16384
MAX_PREVIEW_PIXELS = 32 * 1024 * 1024
MAX_CONTROL_PIXELS = 32 * 1024 * 1024
DEFAULT_SIDE = 1536
MAX_REGIONS = 1000
MAX_REFERENCES = 64
MAX_REFERENCE_PREVIEW_SIDE = 2048
REFERENCE_PREVIEW_SUBFOLDER = "eagle_moss_references"
MAX_EDIT_REFERENCES = 10
MOSS_EDIT_FORMAT = "Moss-Image-Edit"
MOSS_EDIT_FORMATS = (MOSS_EDIT_FORMAT, "ai-toolkit", "ai-toolkit (kv_cache off)")
MAX_LAYOUT_CHARS = 4 * 1024 * 1024
REGION_COLORS = {"object": "#59BEF4", "text": "#FFCF73", "character": "#61E4A8"}
CONTROL_BACKGROUND = "#404040"
REGION_NAMES = {"object": "物体", "text": "文字", "character": "角色"}
LABELS = {
    "obj": "object", "object": "object", "物体": "object", "物体框": "object",
    "text": "text", "文字": "text", "文字框": "text",
    "char": "character", "character": "character", "角色": "character", "角色框": "character",
}
CENTER_SPACES = {"abs_centralized", "absolute_centralized", "centralized", "center", "centre", "abs_center", "canvas_center"}
LOGGER = logging.getLogger(__name__)


def asset_root():
    import folder_paths

    return Path(folder_paths.get_user_directory()) / "default" / "eagle_moss_layout" / "assets"


def asset_path(digest):
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("参考图标识必须是小写 SHA-256 摘要。")
    root = asset_root().resolve()
    path = root / digest
    if path.is_symlink() or path.resolve().parent != root:
        raise ValueError("参考图路径超出资源目录。")
    return path


def _text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list) and all(isinstance(line, str) for line in value):
        return "\n".join(value)
    return ""


def _strings(value):
    return [item for item in value if isinstance(item, str) and item.strip()] if isinstance(value, list) else []


def _number(value, default=None):
    if isinstance(value, bool):
        return default
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return result if math.isfinite(result) else default


def _dimension(value):
    if value in (None, "", 0):
        return None
    size = _number(value)
    if size is None or not size.is_integer() or not 1 <= size <= MAX_SIDE:
        raise ValueError(f"画布宽高必须是 1 到 {MAX_SIDE} 之间的整数。")
    return int(size)


def _first(*values):
    return next((value for value in values if value is not None), None)


def _object(value):
    return value if isinstance(value, dict) else {}


def _item_rows(data):
    summary = _object(data.get("summary"))
    alternatives = (data.get("items"), summary.get("items"), summary.get("elements"),
                    _object(data.get("compositional_deconstruction")).get("elements"),
                    data.get("elements"), data.get("boxes"))
    return next((rows for rows in alternatives if isinstance(rows, list)), None)


def _dimensions(data, fallback):
    canvas = _object(data.get("canvas"))
    width = _dimension(_first(data.get("width"), data.get("canvas_width"), canvas.get("width")))
    height = _dimension(_first(data.get("height"), data.get("canvas_height"), canvas.get("height")))
    return width or fallback[0], height or fallback[1]


def _summary(data):
    summary = data.get("summary")
    caption = _first(_object(summary).get("caption"), summary if isinstance(summary, str) else None,
                     data.get("caption"), data.get("high_level_description"), data.get("description"))
    meta = _object(data.get("summaryMeta")) or _object(summary)
    fields = {"caption": _text(caption).strip()}
    if meta.get("canvas") in ("single", "multi_panel", "collage"):
        fields["canvas"] = meta["canvas"]
    for key in ("meta", "palette"):
        values = _strings(meta.get(key))
        if values:
            fields[key] = values
    return fields


def _rectangle(row):
    bbox = row.get("bbox")
    if isinstance(bbox, list) and len(bbox) == 4:
        edges = [_number(value) for value in bbox]
        return edges if None not in edges else None
    x, y, width, height = (_number(value) for value in (row.get("x"), row.get("y"),
                          _first(row.get("width"), row.get("w")), _first(row.get("height"), row.get("h"))))
    if None in (x, y, width, height) or not math.isfinite(x + width) or not math.isfinite(y + height):
        return None
    return x, y, x + width, y + height


def _rotation(value):
    angle = (_number(value, 0) % 360 + 180) % 360 - 180
    rounded = math.floor(angle * 10 + 0.5) / 10
    return -180 if rounded == 180 else rounded


def _regions(rows, width, height, centered=False, bottom_left=False, editor=False):
    if not isinstance(rows, list) or len(rows) > MAX_REGIONS:
        raise ValueError(f"区域必须是列表，最多支持 {MAX_REGIONS} 项。")
    regions = []
    for row in rows:
        if not isinstance(row, dict) or row.get("hidden") is True:
            continue
        edges = _rectangle(row)
        if edges is None:
            continue
        left, top, right, bottom = edges
        if centered and "bbox" in row:
            left, top, right, bottom = top + width // 2, left + height // 2, bottom + width // 2, right + height // 2
        elif bottom_left and "bbox" in row:
            top, bottom = height - bottom, height - top
        if left == right or top == bottom:
            continue
        meta = _object(row.get("metadata"))
        label = next((LABELS[key] for raw in (row.get("type"), row.get("label"), meta.get("type"))
                      if (key := _text(raw).strip().lower()) in LABELS), "object")
        left, right = sorted((left, right))
        top, bottom = sorted((top, bottom))
        regions.append({
            "label": label, "bbox": (left, top, right, bottom),
            "caption": _text(_first(row.get("caption"), row.get("desc"), meta.get("desc"))),
            "text": _text(_first(row.get("text"), meta.get("text"))),
            "palette": _strings(_first(row.get("palette"), row.get("color_palette"), meta.get("palette"))),
            "tags": _strings(row.get("tags")), "color": _text(row.get("color")),
            "number": _text(row.get("number")) or row.get("number"),
            "rotation": _rotation(row.get("rotation")) if editor else 0,
        })
    if rows and not regions and any(not isinstance(row, dict) or row.get("hidden") is not True for row in rows):
        raise ValueError("布局没有可读取的区域坐标。")
    return regions


def _unwrap_fence(text):
    text = re.sub(r"^\s*```(?:jsonc?|text)?[ \t]*\r?\n?", "", text, flags=re.IGNORECASE)
    return re.sub(r"(?:\r?\n)?[ \t]*```(?:jsonc?|text)?\s*$", "", text, flags=re.IGNORECASE).strip()


def _json_segments(text):
    # Find outer objects without treating braces in an escaped string as delimiters.
    depth = 0
    inside_string = False
    escaped = False
    start = 0
    for index, char in enumerate(text):
        if inside_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                inside_string = False
        elif char == "{":
            if not depth:
                start = index
            depth += 1
        elif char == "}" and depth:
            depth -= 1
            if not depth:
                yield start, index + 1
        elif char == '"' and depth:
            inside_string = True


def _read_connected(text):
    if len(text) > MAX_LAYOUT_CHARS:
        raise ValueError("布局提示词超过 4 Mi 字符。")
    for start, end in _json_segments(text):
        try:
            data = json.loads(text[start:end])
        except (ValueError, RecursionError):
            continue
        if isinstance(data, dict) and (_item_rows(data) is not None or "regions" in data or
                                      isinstance(data.get("caption"), str) or _summary(data)["caption"]):
            return data, _unwrap_fence(text[:start]), _unwrap_fence(text[end:])
    plain = _unwrap_fence(text)
    if re.match(r"^[{\[]", plain) or re.search(r"```\s*json\b", text, re.IGNORECASE):
        raise ValueError("无法解析连接的布局 JSON。")
    return {"caption": plain}, "", ""


def _read_state(value):
    try:
        if not isinstance(value, str) or len(value) > MAX_LAYOUT_CHARS:
            raise ValueError()
        data = json.loads(value or "{}")
        if not isinstance(data, dict):
            raise ValueError()
    except (ValueError, RecursionError) as exc:
        raise ValueError("布局状态必须是有效的 JSON 对象。") from exc
    return data


def _layout(data, dimensions, prefix="", suffix=""):
    width, height = dimensions
    if "regions" in data:
        regions = _regions(data["regions"], width, height, editor=True)
        regions.reverse()
    else:
        rows = _item_rows(data) or []
        centered = _text(data.get("bbox_coord_space")).lower() in CENTER_SPACES or _text(data.get("bbox_format")).lower() == "yxyx"
        bottom_left = not isinstance(data.get("canvas"), dict) and bool(re.search(r"bottom|下", _text(data.get("bbox_origin")), re.IGNORECASE))
        eagle_layout = data.get("schema") == "eagle-layout" and data.get("version") == 1
        regions = _regions(rows, width, height, centered, bottom_left, editor=eagle_layout)
        if rows is data.get("boxes") and not data.get("bbox_format"):
            regions.reverse()
    return _summary(data), regions, prefix or _text(data.get("prefix")).strip(), suffix or _text(data.get("suffix")).strip()


def _pixel(value):
    return int(value) if value == int(value) else value


def _rotated_bbox(edges, rotation, width, height):
    left, top, right, bottom = edges
    center_x, center_y = (left + right) / 2, (top + bottom) / 2
    radians = math.radians(rotation)
    cosine, sine = abs(math.cos(radians)), abs(math.sin(radians))
    extent_x = ((right - left) * cosine + (bottom - top) * sine) / 2
    extent_y = ((right - left) * sine + (bottom - top) * cosine) / 2
    return (
        max(0, math.floor(round(center_x - extent_x, 9))),
        max(0, math.floor(round(center_y - extent_y, 9))),
        min(width, math.ceil(round(center_x + extent_x, 9))),
        min(height, math.ceil(round(center_y + extent_y, 9))),
    )


def _scaled_regions(regions, old_size, new_size):
    old_width, old_height = old_size
    width, height = new_size
    scaled = []
    for region in regions:
        left, top, right, bottom = region["bbox"]
        # Snap the result to nine decimal places before either enclosing or encoding the edges.
        edges = [round(min(bound, max(0, coordinate * bound / source)), 9) for coordinate, bound, source in
                 ((left, width, old_width), (top, height, old_height), (right, width, old_width), (bottom, height, old_height))]
        if edges[0] < edges[2] and edges[1] < edges[3]:
            editable = tuple(map(_pixel, edges))
            bbox = _rotated_bbox(editable, region["rotation"], width, height) if region["rotation"] else editable
            scaled.append({**region, "bbox": bbox, "editable_bbox": editable})
    return scaled


def _pretty(data):
    text = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False)
    return re.sub(r'("bbox": )\[\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)\s*\]',
                  r'\1[\2, \3, \4, \5]', text)


def _item(region, bbox):
    item = {"label": region["label"], "caption": region["caption"]}
    if region["label"] == "text":
        item["text"] = region["text"]
    for key in ("palette", "tags"):
        if region[key]:
            item[key] = region[key]
    item["bbox"] = bbox
    return item


def _document_outputs(summary, regions, width, height, prefix, suffix):
    compiled = []
    generic = []
    for region in regions:
        left, top, right, bottom = region["bbox"]
        centered = [math.floor(top) - height // 2, math.floor(left) - width // 2,
                    math.ceil(bottom) - height // 2, math.ceil(right) - width // 2]
        compiled.append(_item(region, centered))
        editable = _item(region, region["editable_bbox"])
        if region["rotation"]:
            editable["rotation"] = _pixel(region["rotation"])
        generic.append(editable)
    moss_json = _pretty({"summary": summary, "items": compiled, "bbox_coord_space": "abs_centralized", "bbox_format": "yxyx"})
    generic_json = _pretty({"schema": "eagle-layout", "version": 1,
                            "width": width, "height": height, "bbox_coord_space": "abs", "bbox_format": "xyxy",
                            "summary": summary, "prefix": prefix, "suffix": suffix, "items": generic})
    return generic_json, moss_json


def _palette(colors):
    selected = []
    for color in colors:
        hex_color = color.strip().removeprefix("#").upper()
        if not re.fullmatch(r"(?:[\dA-F]{3}|[\dA-F]{6})", hex_color):
            continue
        if len(hex_color) == 3:
            hex_color = "".join(digit * 2 for digit in hex_color)
        label = f"#{hex_color}"
        if label not in selected:
            selected.append(label)
        if len(selected) == 5:
            break
    return selected


def _comfy_outputs(regions, width, height):
    boxes, elements = [], []
    for region in regions:
        left, top, right, bottom = region["bbox"]
        boxes.append({"x": round(left), "y": round(top), "width": round(right - left), "height": round(bottom - top)})
        is_text = region["label"] == "text"
        bbox = [round(top / height * 1000), round(left / width * 1000), round(bottom / height * 1000), round(right / width * 1000)]
        element = {"type": "text" if is_text else "obj", "bbox": bbox, "desc": region["caption"]}
        if is_text:
            element["text"] = region["text"]
        palette = _palette(region["palette"])
        if palette:
            element["color_palette"] = palette
        elements.append(element)
    return [boxes] if boxes else [], elements


def _rgba_from_tensor(tensor):
    pixels = tensor.detach().to(device="cpu", dtype=torch.float32).numpy()
    if pixels.ndim != 3 or pixels.shape[2] not in (1, 3, 4) or not pixels.size:
        raise ValueError("参考图必须是 ComfyUI 的 IMAGE 批次。")
    pixels = np.rint(np.clip(np.nan_to_num(pixels, nan=0.0), 0.0, 1.0) * 255).astype(np.uint8)
    if pixels.shape[2] == 1:
        pixels = pixels[:, :, 0]
    return Image.fromarray(pixels).convert("RGBA")


def _reference_preview_directory():
    import folder_paths

    root = Path(folder_paths.get_temp_directory()).resolve()
    directory = root / REFERENCE_PREVIEW_SUBFOLDER
    if directory.resolve().parent != root:
        raise OSError("Eagle MOSS reference preview directory is outside ComfyUI temp.")
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def _capture_reference_preview(image, directory, max_side):
    width, height = image.size
    image.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    digest = sha256(f"{image.width}x{image.height}:RGBA\n".encode())
    digest.update(image.tobytes())
    filename = digest.hexdigest() + ".png"
    target = directory / filename
    if target.is_symlink():
        raise OSError("Eagle MOSS reference preview path is a symlink.")
    if not target.is_file():
        scratch = None
        try:
            with NamedTemporaryFile(dir=directory, prefix=".reference-", delete=False) as stream:
                scratch = Path(stream.name)
                image.save(stream, format="PNG", compress_level=1)
            try:
                os.replace(scratch, target)
            except PermissionError:
                if not target.is_file() or target.is_symlink():
                    raise
        finally:
            if scratch is not None:
                scratch.unlink(missing_ok=True)
    return {"filename": filename, "subfolder": REFERENCE_PREVIEW_SUBFOLDER, "type": "temp",
            "width": width, "height": height,
            "metadata": {"kind": "image", "width": image.width, "height": image.height}}


def _contain(image, width, height):
    scale = min(width / image.width, height / image.height)
    image_width, image_height = max(1, round(image.width * scale)), max(1, round(image.height * scale))
    return (width - image_width) / 2, (height - image_height) / 2, image_width, image_height


def _rotate_layer(image, rectangle, rotation, canvas_size):
    left, top, right, bottom = rectangle
    clipped_left, clipped_top, clipped_right, clipped_bottom = _rotated_bbox(rectangle, rotation, *canvas_size)
    if clipped_left >= clipped_right or clipped_top >= clipped_bottom:
        return None
    radians = math.radians(rotation)
    cosine, sine = math.cos(radians), math.sin(radians)
    offset_x = clipped_left - (left + right) / 2
    offset_y = clipped_top - (top + bottom) / 2
    scale_x, scale_y = image.width / (right - left), image.height / (bottom - top)
    # Sample only the visible destination from the original pixels, even for an oversized layer.
    inverse = (
        cosine * scale_x, sine * scale_x, (cosine * offset_x + sine * offset_y) * scale_x + image.width / 2,
        -sine * scale_y, cosine * scale_y, (-sine * offset_x + cosine * offset_y) * scale_y + image.height / 2,
    )
    visible = image.transform(
        (clipped_right - clipped_left, clipped_bottom - clipped_top),
        Image.Transform.AFFINE, inverse, resample=Image.Resampling.BICUBIC,
    )
    return visible, (clipped_left, clipped_top)


def _paste(canvas, image, rect, dim, rotation=0):
    x, y, width, height = rect
    if width <= 0 or height <= 0:
        return
    if not all(map(math.isfinite, (x, y, x + width, y + height))):
        return
    if rotation:
        rectangle = x, y, x + width, y + height
        if rectangle[2] <= x or rectangle[3] <= y:
            return
        rotated = _rotate_layer(image, rectangle, rotation, canvas.size)
        if rotated is None:
            return
        visible, position = rotated
    else:
        left, top, right, bottom = round(x), round(y), round(x + width), round(y + height)
        clipped_left, clipped_top = max(0, left), max(0, top)
        clipped_right, clipped_bottom = min(canvas.width, right), min(canvas.height, bottom)
        if clipped_left >= clipped_right or clipped_top >= clipped_bottom:
            return
        scale_x, scale_y = image.width / (right - left), image.height / (bottom - top)
        crop = ((clipped_left - left) * scale_x, (clipped_top - top) * scale_y,
                min(image.width, (clipped_right - left) * scale_x), min(image.height, (clipped_bottom - top) * scale_y))
        visible = image.resize((clipped_right - clipped_left, clipped_bottom - clipped_top), Image.Resampling.LANCZOS, box=crop)
        position = clipped_left, clipped_top
    dim = min(100.0, max(0.0, dim))
    canvas.paste(ImageEnhance.Brightness(visible.convert("RGB")).enhance(1 - dim / 100), position, visible.getchannel("A"))


def _local_rows(data):
    backgrounds = data.get("backgrounds", [])
    if not isinstance(backgrounds, list) or len(backgrounds) > MAX_REFERENCES:
        raise ValueError(f"背景图必须是列表，最多支持 {MAX_REFERENCES} 张。")
    rows = [data.get("original"), *reversed(backgrounds)]
    return [row for row in rows if isinstance(row, dict) and row.get("serverAsset") and not row.get("hidden")]


def _read_local_image(row, mode):
    with Image.open(asset_path(row["serverAsset"])) as source:
        return ImageOps.exif_transpose(source).convert(mode)


def _paste_local(canvas, row, source_size):
    try:
        image = _read_local_image(row, "RGBA")
    except (OSError, RuntimeError, ValueError, Image.DecompressionBombError):
        LOGGER.warning("Eagle MOSS 布局预览无法读取一个参考图资源。")
        return
    edges = _rectangle(row)
    if edges is None:
        rect = _contain(image, canvas.width, canvas.height)
    else:
        left, top, right, bottom = edges
        scale_x, scale_y = canvas.width / source_size[0], canvas.height / source_size[1]
        rect = left * scale_x, top * scale_y, (right - left) * scale_x, (bottom - top) * scale_y
    _paste(canvas, image, rect, _number(row.get("dim"), 45), _rotation(row.get("rotation")))


@lru_cache(maxsize=32)
def _font(size):
    win_fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    for filename in (str(win_fonts / "msyh.ttc"), "NotoSansCJK-Regular.ttc", "DejaVuSans.ttf", "Arial.ttf"):
        try:
            return ImageFont.truetype(filename, size)
        except OSError:
            continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _paint_region(canvas, region, rectangle, index, canvas_minimum):
    left, top, right, bottom = rectangle
    width, height = right - left, bottom - top
    if width < 1 or height < 1:
        return
    label = region["label"]
    color = region["color"]
    if not re.fullmatch(r"#[\dA-Fa-f]{6}", color):
        color = REGION_COLORS[label]
    rgb = tuple(int(color[index:index + 2], 16) for index in (1, 3, 5))
    draw = ImageDraw.Draw(canvas, "RGBA")
    draw.rectangle((left, top, right - 1, bottom - 1), fill=(*rgb, 22))
    draw.rectangle((left, top, right - 1, bottom - 1), outline=(*rgb, 255), width=max(1, round(canvas_minimum / 768)))
    if width < 14 or height < 12:
        return
    font_size = min(32, max(10, round(canvas_minimum / 68)))
    font = _font(font_size)
    title = f"{str(region['number'] or index).zfill(2)}  {REGION_NAMES[label]}"
    title_width = min(width, math.ceil(draw.textlength(title, font=font)) + 8)
    title_height = min(height, font_size + 5)
    badge = Image.new("RGB", (title_width, title_height), color)
    ImageDraw.Draw(badge).text((3, 0), title, font=font, fill="#162128")
    canvas.paste(badge, (left, top))
    body = region["text"] or region["caption"] if label == "text" else region["caption"]
    if not body or height < title_height + font_size + 5:
        return
    position_y = top + title_height + 2
    line_height = font_size + 4
    for paragraph in body[:4096].splitlines():
        line = ""
        for character in paragraph:
            if line and draw.textlength(line + character, font=font) > width - 8:
                draw.text((left + 4, position_y), line, font=font, fill="#f2f7ff", stroke_width=1, stroke_fill="#24303b")
                line = ""
                position_y += line_height
                if position_y + line_height > bottom:
                    return
            if draw.textlength(character, font=font) <= width - 8:
                line += character
        if line:
            draw.text((left + 4, position_y), line, font=font, fill="#f2f7ff", stroke_width=1, stroke_fill="#24303b")
        position_y += line_height
        if position_y + line_height > bottom:
            return


def _draw_region(canvas, region, scale_x, scale_y, index):
    left, top, right, bottom = region["editable_bbox"]
    left, right = round(left * scale_x), round(right * scale_x)
    top, bottom = round(top * scale_y), round(bottom * scale_y)
    rectangle = left, top, right, bottom
    canvas_minimum = min(canvas.size)
    rotation = region["rotation"]
    if not rotation:
        _paint_region(canvas, region, rectangle, index, canvas_minimum)
        return

    width, height = right - left, bottom - top
    if width < 1 or height < 1:
        return
    outline = Image.new("RGBA", (width, height))
    _paint_region(outline, region, (0, 0, width, height), index, canvas_minimum)
    rotated = _rotate_layer(outline, rectangle, rotation, canvas.size)
    if rotated is not None:
        visible, position = rotated
        canvas.paste(visible, position, visible.getchannel("A"))


def _preview(data, reference_images, regions, state_size, width, height, reference_ui=None):
    scale = min(1.0, math.sqrt(MAX_PREVIEW_PIXELS / (width * height)))
    preview_width, preview_height = max(1, math.floor(width * scale)), max(1, math.floor(height * scale))
    canvas = Image.new("RGB", (preview_width, preview_height), "#1c2732")
    if reference_images is not None:
        references = reference_images.unsqueeze(0) if reference_images.ndim == 3 else reference_images
        if references.ndim != 4 or len(references) > MAX_REFERENCES:
            raise ValueError(f"参考图批次最多支持 {MAX_REFERENCES} 张 ComfyUI IMAGE。")
        directory = None
        if reference_ui is not None and len(references):
            try:
                directory = _reference_preview_directory()
            except (OSError, RuntimeError):
                LOGGER.warning("Eagle MOSS 无法创建参考图临时预览目录。", exc_info=True)
        if directory is not None:
            count, image_height, image_width, _ = references.shape
            # Keep the full 2048px limit for ordinary batches without multiplying disk use for large ones.
            scale = min(1.0, math.sqrt(MAX_PREVIEW_PIXELS / max(1, count * image_height * image_width)))
            max_side = max(1, min(MAX_REFERENCE_PREVIEW_SIDE, math.floor(max(image_width, image_height) * scale)))
        for tensor in references:
            image = _rgba_from_tensor(tensor)
            _paste(canvas, image, _contain(image, preview_width, preview_height), 25)
            if directory is not None:
                try:
                    reference_ui.append(_capture_reference_preview(image, directory, max_side))
                except OSError:
                    reference_ui.clear()
                    directory = None
                    LOGGER.warning("Eagle MOSS 无法缓存关联参考图预览。", exc_info=True)
    for row in _local_rows(data):
        _paste_local(canvas, row, state_size)
    for index, region in enumerate(regions, 1):
        _draw_region(canvas, region, preview_width / width, preview_height / height, index)
    return torch.from_numpy(np.asarray(canvas, dtype=np.float32) / 255.0).unsqueeze(0)


def _paint_control_region(draw, region, color):
    left, top, right, bottom = region["editable_bbox"]
    if not region["rotation"]:
        draw.rectangle((math.floor(left), math.floor(top), math.ceil(right) - 1, math.ceil(bottom) - 1), fill=color)
        return

    center_x, center_y = (left + right) / 2, (top + bottom) / 2
    angle = math.radians(region["rotation"])
    cosine, sine = math.cos(angle), math.sin(angle)
    corners = ((left, top), (right, top), (right, bottom), (left, bottom))
    draw.polygon([
        (math.floor(center_x + (x - center_x) * cosine - (y - center_y) * sine),
         math.floor(center_y + (x - center_x) * sine + (y - center_y) * cosine))
        for x, y in corners
    ], fill=color)


def _control_colors(regions, width, height):
    canvas = Image.new("RGB", (width, height), CONTROL_BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    used = {CONTROL_BACKGROUND}
    # An odd multiplier spreads sequential region IDs across the 24-bit RGB space.
    alternatives = (f"#{(index * 0x9E3779) & 0xFFFFFF:06X}" for index in count(1))
    for region in regions:
        color, = _palette([region["color"]]) or [REGION_COLORS[region["label"]]]
        if color in used:
            color = next(candidate for candidate in alternatives if candidate not in used)
        used.add(color)
        _paint_control_region(draw, region, color)
    pixels = torch.from_numpy(np.array(canvas)).to(dtype=torch.float32).div_(255)
    return pixels.unsqueeze(0)


def _control_depth(image, width, height):
    batch = image.unsqueeze(0) if image.ndim == 3 else image
    if batch.ndim != 4 or not batch.numel() or batch.shape[-1] not in (1, 3, 4):
        raise ValueError("深度图输入必须是灰度或 RGB ComfyUI IMAGE。")
    batch = batch.to(dtype=torch.float32)
    if batch.shape[-1] == 1:
        gray = batch
    else:
        gray = (batch[..., :3] @ batch.new_tensor([0.299, 0.587, 0.114])).unsqueeze(-1)
    if gray.shape[1:3] != (height, width):
        gray = torch.nn.functional.interpolate(gray.movedim(-1, 1), size=(height, width),
                                               mode="bilinear", align_corners=False).movedim(1, -1)
    return gray.expand(-1, -1, -1, 3)


def _control_images(regions, depth_map, width, height):
    if (regions or depth_map is not None) and width * height > MAX_CONTROL_PIXELS:
        from comfy_execution.graph_utils import ExecutionBlocker

        too_large = ExecutionBlocker("MOSS 控制图最多支持约 3355 万像素，请缩小画布或使用尺寸覆盖输入。")
        return too_large if regions else None, too_large if depth_map is not None else None
    color = _control_colors(regions, width, height) if regions else None
    depth = _control_depth(depth_map, width, height) if depth_map is not None else None
    return color, depth


def _edit_references(state, reference_images):
    if reference_images is not None:
        batch = reference_images.unsqueeze(0) if reference_images.ndim == 3 else reference_images
        if batch.ndim != 4 or len(batch) > MAX_EDIT_REFERENCES:
            raise ValueError(f"MOSS-Image 编辑最多支持 {MAX_EDIT_REFERENCES} 张参考图。")
        return batch.split(1)

    rows = _local_rows(state)
    if len(rows) > MAX_EDIT_REFERENCES:
        raise ValueError(f"MOSS-Image 编辑最多支持 {MAX_EDIT_REFERENCES} 张参考图。")
    pictures = []
    for row in rows:
        try:
            image = _read_local_image(row, "RGB")
        except (OSError, RuntimeError, ValueError, Image.DecompressionBombError) as exc:
            raise ValueError("无法读取 MOSS-Image 编辑参考图，请重新添加该图或连接参考图输入。") from exc
        pictures.append(torch.from_numpy(np.asarray(image, dtype=np.float32) / 255.0).unsqueeze(0))
    return pictures


def _edit_conditioning(clip, vae, edit_format, prompt, state, reference_images):
    if clip is None:
        from comfy_execution.graph_utils import ExecutionBlocker

        return ExecutionBlocker("请连接 MOSS-Image CLIP 以生成正面条件。")

    from comfy_extras.nodes_moss_image import TextEncodeMOSSImageEdit

    pictures = _edit_references(state, reference_images)
    # The native encoder sorts keys lexicographically before encoding the references.
    images = {f"image_{index:02d}": image for index, image in enumerate(pictures)}
    result = TextEncodeMOSSImageEdit.execute(clip=clip, vae=vae, prompt=prompt, edit_format=edit_format, images=images)
    return result.result[0]


def _reference_source(prompt, unique_id):
    node = _object(_object(prompt).get(str(unique_id)))
    link = _object(node.get("inputs")).get("reference_images")
    if not isinstance(link, list) or len(link) != 2:
        return []
    origin_id, origin_slot = link
    if not isinstance(origin_id, (int, str)) or type(origin_slot) is not int:
        return []
    return [[str(origin_id), origin_slot]]


class EagleMossLayoutDirector:
    CATEGORY = "🦅 Eagle Suite/图像"
    FUNCTION = "execute"
    HAS_INTERMEDIATE_OUTPUT = True
    RETURN_TYPES = ("IMAGE", "BOUNDING_BOX", "ARRAY", "INT", "INT", "STRING", "STRING", "CONDITIONING", "IMAGE", "IMAGE")
    RETURN_NAMES = ("预览图", "边界框", "元素列表", "宽", "高", "通用 JSON", "MOSS JSON", "正面条件", "颜色图", "深度图")
    DESCRIPTION = "在 Eagle 画布编排文字、物体和角色，输出布局、MOSS 条件和区域颜色图。连接上游深度图可输出画布尺寸的深度图。"

    @classmethod
    def INPUT_TYPES(cls):
        override = {"default": 0, "min": 0, "max": MAX_SIDE, "forceInput": True}
        return {
            "required": {"layout_state": ("STRING", {"default": "{}", "multiline": True, "dynamicPrompts": False})},
            "optional": {
                "layout_prompt": ("STRING", {"forceInput": True, "multiline": True, "dynamicPrompts": False}),
                "reference_images": ("IMAGE",),
                "width_override": ("INT", dict(override)),
                "height_override": ("INT", dict(override)),
                "clip": ("CLIP", {"tooltip": "MOSS-Image 文本编码器，用于正面条件输出。"}),
                "vae": ("VAE", {"tooltip": "将参考图编码为编辑 LoRA 所需的参考 latent。"}),
                "edit_format": (list(MOSS_EDIT_FORMATS), {"default": MOSS_EDIT_FORMAT, "tooltip": "选择与编辑 LoRA 训练方式匹配的格式。"}),
                "depth_map": ("IMAGE", {"tooltip": "可选。连接与画布构图对应的灰度深度图（白近黑远）；输出按画布尺寸调整。"}),
                "api_config": ("API_CONFIG", {"forceInput": True, "lazy": True,
                                               "tooltip": "连接 Eagle API 配置加载器。仅在工作台点击 AI 补全时使用。"}),
            },
            "hidden": {"prompt": "PROMPT", "unique_id": "UNIQUE_ID"},
        }

    @classmethod
    def IS_CHANGED(cls, layout_state, **_):
        # Digest files are immutable. Their availability can change when a portable workflow restores assets.
        keys = []
        for row in _local_rows(_read_state(layout_state)):
            digest = row["serverAsset"]
            try:
                present = asset_path(digest).is_file()
            except (OSError, RuntimeError, ValueError):
                present = False
            keys.append((str(digest), present))
        return tuple(keys)

    def check_lazy_status(self, **_):
        return []

    def execute(self, prompt=None, unique_id=None, api_config=None, **inputs):
        references = []
        source = _reference_source(prompt, unique_id)
        origin = _object(_object(prompt).get(source[0][0])) if source else {}
        direct_load = origin.get("class_type") == "LoadImage" and source[0][1] == 0
        result = self.run(**inputs, _reference_ui=None if direct_load else references)
        return {"result": result, "ui": {
            "eagle_moss_references": references,
            "eagle_moss_reference_source": source,
        }}

    def run(self, layout_state="{}", layout_prompt="", reference_images=None, width_override=None, height_override=None,
            clip=None, vae=None, edit_format=MOSS_EDIT_FORMAT, depth_map=None, *, _reference_ui=None):
        state = _read_state(layout_state)
        state_size = _dimensions(state, (DEFAULT_SIDE, DEFAULT_SIDE))
        width_override = _dimension(width_override)
        height_override = _dimension(height_override)
        incoming = _text(layout_prompt).strip()
        if incoming:
            data, prefix, suffix = _read_connected(incoming)
            # With no editor dimensions, explicit canvas ports define the center for a compiled prompt.
            fallback = (state_size[0] if state.get("width") else width_override or state_size[0],
                        state_size[1] if state.get("height") else height_override or state_size[1])
            source_size = _dimensions(data, fallback)
            summary, regions, prefix, suffix = _layout(data, source_size, prefix, suffix)
        else:
            source_size = state_size
            summary, regions, prefix, suffix = _layout(state, source_size)
        width, height = width_override or source_size[0], height_override or source_size[1]
        regions = _scaled_regions(regions, source_size, (width, height))
        generic_json, moss_json = _document_outputs(summary, regions, width, height, prefix, suffix)
        boxes, elements = _comfy_outputs(regions, width, height)
        prompt = "\n".join(part for part in (prefix, moss_json if regions else summary["caption"], suffix) if part)
        conditioning = _edit_conditioning(clip, vae, edit_format, prompt, state, reference_images)
        preview = _preview(state, reference_images, regions, state_size, width, height, _reference_ui)
        color, depth = _control_images(regions, depth_map, width, height)
        return preview, boxes, elements, width, height, generic_json, moss_json, conditioning, color, depth
