"""Comfy list inputs, persistent local sources and offline collage HTTP exports."""
import asyncio
import base64
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
from threading import Lock
from uuid import uuid4

from aiohttp import web
import folder_paths
import numpy as np
from PIL import Image, ImageOps
import torch

from . import collage_renderer as _renderer
from .collage_renderer import normalize_manifest, render_collage
from .route_registry import route


MAX_IMAGES = 64
MAX_PIXELS = 32_000_000
MAX_TOTAL_SOURCE_PIXELS = 128_000_000
MAX_DIMENSION = 16384
MAX_FILE_BYTES = 64 * 1024 * 1024
MAX_STATE_BYTES = 4 * 1024 * 1024
PREVIEW_MAX = 1280
SOURCE_FOLDER = "eagle_collage"
TEMP_FOLDER = "eagle_collage"
MAX_TEMP_PREVIEWS = 64
_temp_lock = Lock()
_temp_filename = re.compile(r"collage-[0-9a-f]{16}-[0-9a-f]{64}\.png\Z")


class CollageSourceLimitError(ValueError):
    """A source/request exceeds the advertised resource limits."""


def _scalar(value, default=None):
    if value is None:
        return default
    if isinstance(value, (list, tuple)):
        if len(value) != 1:
            raise ValueError("拼贴配置必须只有一个值。")
        return value[0]
    return value


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def _manifest(value):
    raw = _scalar(value, "")
    if isinstance(raw, str) and len(raw.encode("utf-8")) > MAX_STATE_BYTES:
        raise CollageSourceLimitError("拼贴配置超过 4 MiB。")
    return normalize_manifest(raw)


def _input_root():
    return Path(folder_paths.get_input_directory()).resolve()


def _inside(root, relative, *, create=False):
    """Keep reads and writes beneath the literal permitted directory, including symlinks."""
    candidate = root / relative
    resolved = candidate.resolve()
    if not resolved.is_relative_to(root) or not resolved.is_relative_to(root / SOURCE_FOLDER):
        raise ValueError("拼贴素材路径超出允许目录。")
    if create:
        candidate.mkdir(parents=True, exist_ok=True)
    return resolved


def _source_path(item):
    if not isinstance(item, dict) or item.get("type", "input") != "input":
        raise ValueError("拼贴素材只能来自 input/eagle_collage。")
    filename = item.get("filename", "")
    subfolder = item.get("subfolder", SOURCE_FOLDER)
    if not isinstance(filename, str) or not filename or any(char in filename for char in ("/", "\\", ":", "\0")):
        raise ValueError("拼贴素材文件名无效。")
    if not isinstance(subfolder, str) or "\\" in subfolder or ":" in subfolder or "\0" in subfolder:
        raise ValueError("拼贴素材目录无效。")
    relative = PurePosixPath(subfolder)
    if relative.is_absolute() or ".." in relative.parts or relative.parts[:1] != (SOURCE_FOLDER,):
        raise ValueError("拼贴素材只能来自 input/eagle_collage。")
    path = _inside(_input_root(), Path(*relative.parts) / filename)
    if not path.is_file():
        raise ValueError("拼贴素材文件不存在，请重新导入对应图片。")
    try:
        if path.stat().st_size > MAX_FILE_BYTES:
            raise CollageSourceLimitError("拼贴素材文件超过 64 MiB。")
    except OSError as error:
        raise ValueError("无法访问拼贴素材文件。") from error
    return path


def _read_source(item, pixel_budget=MAX_TOTAL_SOURCE_PIXELS):
    path = _source_path(item)
    try:
        # Bound the read before handing bytes to a decoder; a file may change
        # between stat() and open(), so stat alone is not a sufficient bound.
        with path.open("rb") as handle:
            data = handle.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise CollageSourceLimitError("拼贴素材文件超过 64 MiB。")
        with Image.open(io.BytesIO(data)) as opened:
            if opened.width * opened.height > MAX_PIXELS or max(opened.size) > MAX_DIMENSION:
                raise CollageSourceLimitError("拼贴源图超过 3200 万像素或单边 16384。")
            if opened.width * opened.height > pixel_budget:
                raise CollageSourceLimitError("拼贴源图合计不能超过 12800 万像素。")
            return ImageOps.exif_transpose(opened).convert("RGBA")
    except CollageSourceLimitError:
        raise
    except Image.DecompressionBombError as error:
        raise CollageSourceLimitError("拼贴源图超过允许的像素限制。") from error
    except (OSError, SyntaxError, ValueError) as error:
        raise ValueError("无法解码拼贴素材，请重新导入有效图片。") from error


def _tensor_frames(value, *, mask=False):
    frames = []
    total_pixels = 0

    def visit(current):
        nonlocal total_pixels
        if current is None:
            return
        if isinstance(current, (list, tuple)):
            for nested in current:
                visit(nested)
            return
        if not isinstance(current, torch.Tensor):
            raise ValueError("拼贴遮罩必须为 MASK 张量。" if mask else "拼贴图像必须为 IMAGE 张量。")
        if mask:
            if current.ndim == 2:
                batch = current.unsqueeze(0)
            elif current.ndim == 3:
                batch = current
            elif current.ndim == 4 and current.shape[-1] == 1:
                batch = current[..., 0]
            else:
                raise ValueError("拼贴遮罩需要 [B,H,W] 格式。")
        else:
            batch = current.unsqueeze(0) if current.ndim == 3 else current
            if batch.ndim != 4 or batch.shape[-1] not in (1, 3, 4):
                raise ValueError("拼贴图像需要 [B,H,W,C] 灰度、RGB 或 RGBA 格式。")
        if len(frames) + batch.shape[0] > MAX_IMAGES:
            raise CollageSourceLimitError("拼贴最多支持 64 张图像或遮罩。")
        height, width = batch.shape[1:3]
        if min(height, width) < 1:
            raise ValueError("拼贴图像或遮罩尺寸不能为空。")
        if height * width > MAX_PIXELS or max(height, width) > MAX_DIMENSION:
            raise CollageSourceLimitError("拼贴源图超过 3200 万像素或单边 16384。")
        total_pixels += height * width * batch.shape[0]
        if total_pixels > MAX_TOTAL_SOURCE_PIXELS:
            raise CollageSourceLimitError("拼贴源图合计不能超过 12800 万像素。")
        frames.extend(frame for frame in batch)

    visit(value)
    return frames


def _linked_images(images, masks):
    frames = _tensor_frames(images)
    mask_frames = _tensor_frames(masks, mask=True)
    if mask_frames and len(mask_frames) not in (1, len(frames)):
        raise ValueError("拼贴遮罩必须为一张广播遮罩，或与连线图像数量逐一匹配。")
    result = []
    for index, frame in enumerate(frames):
        # Work on one frame at a time and quantize before constructing a Pillow
        # RGBA image. Avoid a second full-batch float/RGBA tensor allocation.
        values = frame.detach().to(device="cpu", dtype=torch.float32, copy=True).nan_to_num_().clamp_(0, 1)
        alpha = None
        if mask_frames:
            current = mask_frames[0 if len(mask_frames) == 1 else index]
            if tuple(current.shape) != tuple(frame.shape[:2]):
                raise ValueError("拼贴遮罩尺寸必须与对应图像一致。")
            alpha = current.detach().to(device="cpu", dtype=torch.float32, copy=True).nan_to_num_().clamp_(0, 1).neg_().add_(1)
            if values.shape[-1] == 4:
                values[..., 3].mul_(alpha)
                alpha = None
        pixels = values.mul_(255).round_().to(dtype=torch.uint8).numpy()
        image = Image.fromarray(pixels[..., 0] if pixels.shape[-1] == 1 else pixels).convert("RGBA")
        if alpha is not None:
            image.putalpha(Image.fromarray(alpha.mul_(255).round_().to(dtype=torch.uint8).numpy()))
        result.append(image)
    return result


def _image_digest(image):
    digest = hashlib.sha256(f"{image.width}x{image.height}:RGBA:".encode("ascii"))
    digest.update(image.tobytes())
    return digest.hexdigest()


def _write_png(image, directory, filename):
    path = directory / filename
    if not path.resolve().is_relative_to(directory):
        raise ValueError("拼贴图片缓存路径无效。")
    if path.is_file():
        return
    staged = directory / f".{uuid4().hex}.tmp"
    try:
        image.save(staged, format="PNG", compress_level=1)
        staged.replace(path)
    finally:
        staged.unlink(missing_ok=True)


def _snapshot_sources(images):
    if not images:
        return []
    directory = _inside(_input_root(), Path(SOURCE_FOLDER) / "linked", create=True)
    sources = []
    for index, image in enumerate(images):
        filename = _image_digest(image) + ".png"
        _write_png(image, directory, filename)
        preview = {"filename": filename, "subfolder": SOURCE_FOLDER + "/linked", "type": "input"}
        sources.append({"id": f"linked-{index}", "source": "linked", "index": index,
                        "name": f"连线图像 {index + 1}", **preview, "preview": dict(preview)})
    return sources


def _resolve_images(manifest, linked=None, sources=None):
    output = []
    pixel_budget = MAX_TOTAL_SOURCE_PIXELS - sum(image.width * image.height for image in (linked or []))
    for item in manifest["items"]:
        if item.get("source") == "linked" and linked is not None:
            index = item.get("index", -1)
            if type(index) is not int or not 0 <= index < len(linked):
                raise ValueError("拼贴连线图像索引已过期，请更新或删除对应素材。")
            output.append(linked[index])
            snapshot = sources[index]
            item.update({key: snapshot[key] for key in ("filename", "subfolder", "type", "preview")})
        else:
            # Linked snapshots are used only when there is no current tensor.
            # They never silently stand in for a missing index in a live batch.
            source = _read_source(item, pixel_budget)
            pixel_budget -= source.width * source.height
            output.append(source)
    if not output:
        raise ValueError("请导入图片，或连接 IMAGE 后正常执行一次节点。")
    return output


def _temp_preview(image, unique_id=None):
    root = Path(folder_paths.get_temp_directory()).resolve()
    directory = (root / TEMP_FOLDER).resolve()
    if not directory.is_relative_to(root / TEMP_FOLDER):
        raise ValueError("拼贴预览缓存目录无效。")
    directory.mkdir(parents=True, exist_ok=True)
    node_key = hashlib.sha256(str(unique_id or "standalone").encode("utf-8")).hexdigest()[:16]
    prefix = f"collage-{node_key}-"
    filename = prefix + _image_digest(image) + ".png"
    with _temp_lock:
        _write_png(image, directory, filename)
        (directory / filename).touch()
        owned = [path for path in directory.iterdir() if _temp_filename.fullmatch(path.name) and path.is_file()]
        owned.sort(key=lambda path: path.stat().st_mtime_ns, reverse=True)
        same_node = [path for path in owned if path.name.startswith(prefix) and path.name != filename]
        for stale in same_node[1:]:
            stale.unlink(missing_ok=True)
        retained = [path for path in owned if path.is_file() and path.name != filename]
        for stale in retained[max(0, MAX_TEMP_PREVIEWS - 1):]:
            stale.unlink(missing_ok=True)
    return {"filename": filename, "subfolder": TEMP_FOLDER, "type": "temp"}


def _effective_config(manifest, layout):
    return {**manifest["settings"], "width": layout["width"], "height": layout["height"]}


class EagleImageCollage:
    CATEGORY = "🦅 Eagle Suite/图像"
    FUNCTION = "compose"
    INPUT_IS_LIST = True
    OUTPUT_NODE = True
    RETURN_TYPES = ("IMAGE", "MASK", "STRING")
    RETURN_NAMES = ("image", "mask", "layout_json")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"collage_data": ("STRING", {"default": "", "multiline": True,
                                                               "hidden": True, "vueNode": "never", "hideInPanel": True})},
                "optional": {"images": ("IMAGE",), "masks": ("MASK",)},
                "hidden": {"unique_id": "UNIQUE_ID"}}

    @classmethod
    def IS_CHANGED(cls, collage_data, **_):
        try:
            manifest = _manifest(collage_data)
            digest = hashlib.sha256(_json(manifest).encode("utf-8"))
            for item in manifest["items"]:
                if not item.get("filename"):
                    continue
                with _source_path(item).open("rb") as handle:
                    remaining = MAX_FILE_BYTES + 1
                    while remaining:
                        chunk = handle.read(min(1024 * 1024, remaining))
                        if not chunk:
                            break
                        remaining -= len(chunk)
                        digest.update(chunk)
                    if not remaining:
                        raise CollageSourceLimitError("拼贴素材文件过大。")
            return digest.hexdigest()
        except (ValueError, OSError):
            return float("nan")

    def compose(self, collage_data, images=None, masks=None, unique_id=None):
        manifest = _manifest(collage_data)
        unique_id = _scalar(unique_id)  # INPUT_IS_LIST wraps hidden scalars too.
        linked = _linked_images(images, masks) if images is not None else None
        if images is None and masks is not None and _tensor_frames(masks, mask=True):
            raise ValueError("请将遮罩与对应的 IMAGE 连线图像一起输入。")
        sources = _snapshot_sources(linked or [])
        if linked and not manifest.get("linked_initialized", False):
            if not any(item.get("source") == "linked" for item in manifest["items"]):
                identifiers = {item["id"] for item in manifest["items"]}
                for source in sources:
                    item = dict(source)
                    suffix = 1
                    while item["id"] in identifiers:
                        item["id"] = f'{source["id"]}-{suffix}'
                        suffix += 1
                    identifiers.add(item["id"])
                    manifest["items"].append(item)
            manifest["linked_initialized"] = True
        if len(manifest["items"]) > MAX_IMAGES:
            raise CollageSourceLimitError("拼贴最多支持 64 张图片。")
        # Re-normalize generated items so transformations and saved defaults are
        # identical to file imports and the preview/export routes.
        manifest = normalize_manifest(manifest)
        resolved = _resolve_images(manifest, linked, sources)
        rendered, layout = render_collage(resolved, manifest)
        pixels = np.asarray(rendered.convert("RGBA"), dtype=np.float32) / 255.0
        image = torch.from_numpy(pixels[..., :3].copy()).unsqueeze(0)
        mask = torch.from_numpy((1 - pixels[..., 3]).copy()).unsqueeze(0)
        result_layout = {**layout, "manifest": manifest, "effective_config": _effective_config(manifest, layout)}
        return {"ui": {"collage_state": [_json(manifest)], "collage_sources": [_json(sources)],
                       "collage_preview": [_temp_preview(rendered, unique_id)]},
                "result": (image, mask, _json(result_layout))}


async def _request_manifest(request):
    if request.content_length is not None and request.content_length > MAX_STATE_BYTES:
        raise CollageSourceLimitError("拼贴请求超过 4 MiB。")
    chunks, length = [], 0
    async for chunk in request.content.iter_chunked(64 * 1024):
        length += len(chunk)
        if length > MAX_STATE_BYTES:
            raise CollageSourceLimitError("拼贴请求超过 4 MiB。")
        chunks.append(chunk)
    try:
        raw = json.loads(b"".join(chunks).decode("utf-8"))
    except (UnicodeError, ValueError, RecursionError) as error:
        raise ValueError("拼贴请求不是有效的 JSON。") from error
    return _manifest(raw)


def _http_error(error):
    renderer_limit = getattr(_renderer, "CollageLimitError", CollageSourceLimitError)
    if isinstance(error, (CollageSourceLimitError, renderer_limit)):
        status, message = 413, str(error)
    elif isinstance(error, ValueError):
        status, message = 400, str(error)
    else:
        status, message = 500, "拼贴处理失败，请检查图片和配置后重试。"
    return web.json_response({"success": False, "error": message}, status=status)


@route("GET", "/eagle_collage/capabilities")
async def collage_capabilities(_request):
    return web.json_response({"success": True, "version": 1, "max_images": MAX_IMAGES,
                              "max_dimension": MAX_DIMENSION, "max_pixels": MAX_PIXELS,
                              "max_source_pixels": MAX_TOTAL_SOURCE_PIXELS,
                              "preview_max": PREVIEW_MAX, "formats": ["png", "jpg"],
                              "modes": ["h", "v", "grid", "comic"]})


def _preview_payload(manifest):
    images = _resolve_images(manifest)
    rendered, layout = render_collage(images, manifest, preview_max=PREVIEW_MAX)
    output = io.BytesIO()
    rendered.save(output, format="PNG", compress_level=3)
    return {"success": True, "preview": "data:image/png;base64," + base64.b64encode(output.getvalue()).decode("ascii"),
            "layout": layout, "manifest": manifest, "effective_config": _effective_config(manifest, layout)}


@route("POST", "/eagle_collage/preview")
async def collage_preview(request):
    try:
        manifest = await _request_manifest(request)
        payload = await asyncio.to_thread(_preview_payload, manifest)
        return web.json_response(payload)
    except Exception as error:
        return _http_error(error)


def _export_bytes(manifest):
    images = _resolve_images(manifest)
    rendered, _layout = render_collage(images, manifest)
    settings = manifest["settings"]
    extension = settings["format"]
    output = io.BytesIO()
    if extension in ("jpg", "jpeg"):
        background = Image.new("RGBA", rendered.size, settings.get("background") or "#ffffff")
        background.alpha_composite(rendered)
        background.convert("RGB").save(output, format="JPEG", quality=settings["quality"], subsampling=0)
        return output.getvalue(), "image/jpeg", "jpg"
    if extension != "png":
        raise ValueError("拼贴导出只支持 PNG 或 JPG。")
    # PNG uses lossless compression. Map the exposed quality to compression
    # effort without changing pixels; JPEG quality controls its quantization.
    compression = max(0, min(9, round((100 - settings["quality"]) * 9 / 100)))
    rendered.save(output, format="PNG", compress_level=compression)
    return output.getvalue(), "image/png", "png"


@route("POST", "/eagle_collage/export")
async def collage_export(request):
    try:
        manifest = await _request_manifest(request)
        body, content_type, extension = await asyncio.to_thread(_export_bytes, manifest)
        return web.Response(body=body, content_type=content_type,
                            headers={"Content-Disposition": f'attachment; filename="eagle-collage.{extension}"',
                                     "Cache-Control": "no-store"})
    except Exception as error:
        return _http_error(error)
