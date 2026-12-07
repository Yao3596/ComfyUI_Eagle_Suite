"""Serve the Eagle MOSS editor and its content-addressed reference images."""

from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile
import asyncio
import os

from aiohttp import web
from PIL import Image

from .moss_layout_node import asset_path
from .route_registry import route


_PREFIX = "/eagle_moss_layout"
_STUDIO = Path(__file__).resolve().parents[1] / "prototypes" / "eagle-layout-studio"
_STATIC = {
    "index.html", "studio.css", "studio.js", "canvas.js", "canvas-preview.js",
    "layout-state.js", "layout-format.js", "storage.js", "library.js",
    "library.css", "mountain.webp",
}
_IMAGE_TYPES = {
    "PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp",
    "GIF": "image/gif", "BMP": "image/bmp", "AVIF": "image/avif",
}
_MAX_UPLOAD = 64 * 1024 * 1024
_MAX_PIXELS = 32 * 1024 * 1024


@route("GET", _PREFIX + "/studio/{file}")
async def studio_file(request):
    name = request.match_info["file"]
    if name not in _STATIC or not (_STUDIO / name).is_file():
        raise web.HTTPNotFound()
    media = {".css": "text/css", ".js": "text/javascript", ".html": "text/html", ".webp": "image/webp"}
    return web.FileResponse(_STUDIO / name, headers={
        "Cache-Control": "no-cache", "Content-Type": media[Path(name).suffix],
        "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN",
    })


def _inspect_image(path, verify=False):
    with Image.open(path) as image:
        content_type = _IMAGE_TYPES.get(image.format)
        if not content_type or image.width * image.height > _MAX_PIXELS:
            raise ValueError("参考图格式不受支持或超过 32 Mi 像素。")
        if verify:
            image.verify()
        return content_type


@route("POST", _PREFIX + "/assets")
async def upload_asset(request):
    if request.content_length is not None and request.content_length > _MAX_UPLOAD:
        raise web.HTTPRequestEntityTooLarge(max_size=_MAX_UPLOAD, actual_size=request.content_length)
    root = asset_path("0" * 64).parent
    root.mkdir(parents=True, exist_ok=True)
    digest = sha256()
    size = 0
    scratch = None
    try:
        with NamedTemporaryFile(dir=root, prefix=".upload-", delete=False) as stream:
            scratch = Path(stream.name)
            async for chunk in request.content.iter_chunked(1024 * 1024):
                size += len(chunk)
                if size > _MAX_UPLOAD:
                    raise web.HTTPRequestEntityTooLarge(max_size=_MAX_UPLOAD, actual_size=size)
                digest.update(chunk)
                stream.write(chunk)
        await asyncio.to_thread(_inspect_image, scratch, True)
        key = digest.hexdigest()
        target = asset_path(key)
        if not target.is_file():
            try:
                os.replace(scratch, target)
            except PermissionError:
                if not target.is_file():
                    raise
        return web.json_response({"asset": key})
    except (ValueError, OSError, Image.DecompressionBombError):
        raise web.HTTPBadRequest(text="无法保存参考图，请选择有效的 PNG、JPEG、WebP 或 GIF。")
    finally:
        if scratch:
            scratch.unlink(missing_ok=True)


@route("GET", _PREFIX + "/assets/{asset}")
async def get_asset(request):
    try:
        path = asset_path(request.match_info["asset"])
        if not path.is_file():
            raise ValueError()
        mime = await asyncio.to_thread(_inspect_image, path)
    except (ValueError, OSError, Image.DecompressionBombError):
        raise web.HTTPNotFound()
    return web.FileResponse(path, headers={
        "Content-Type": mime,
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
    })
