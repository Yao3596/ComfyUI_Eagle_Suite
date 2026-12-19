"""Eagle packaging studio: P9 camera passes, local snapshots and node UI routes."""
import asyncio
from functools import wraps
from io import BytesIO
import re

from aiohttp import web
import numpy as np
from PIL import Image
import torch
import torch.nn.functional as F

from . import packaging_api as api
from .route_registry import route


def decode(info, role, data):
    if role == "scene":
        scene = api.parse(data)
        if (scene.get("schema") != "yqc.scene.v1" or scene.get("units") != "mm"
                or not isinstance(scene.get("camera"), dict) or not scene["camera"]
                or (scene.get("width"), scene.get("height")) != (info["width"], info["height"])):
            raise api.WorkbenchError("场景数据与机位不一致，请重新发布。")
        return data.decode("utf-8")
    try:
        with Image.open(BytesIO(data), formats=["PNG"]) as image:
            if (image.size != (info["width"], info["height"]) or data[24] != 8 or data[28] != 0
                    or image.mode not in ("L", "LA", "RGB", "RGBA")
                    or (role == "product" and image.mode != "RGBA")):
                raise api.WorkbenchError(f"{role}.png 尺寸或格式不符合机位清单。")
            image.load()
            if role in ("mask", "depth"):
                return image.getchannel(0)
            return image.copy() if role == "product" else image.convert("RGB")
    except (OSError, Image.DecompressionBombError, SyntaxError, IndexError):
        raise api.WorkbenchError(f"{role}.png 解码失败，请重新发布机位。") from None


def tensor(image):
    return torch.from_numpy(np.array(image, dtype=np.float32)).unsqueeze(0).div_(255)


def composite(product, alpha, background):
    mask = alpha.unsqueeze(-1)
    if background is None:
        return torch.lerp(torch.ones_like(product), product, mask)
    if background.ndim != 4 or background.shape[-1] < 3:
        raise api.WorkbenchError("请连接 RGB 背景图。")
    bg = background[..., :3].to(product)
    h, w = product.shape[1:3]
    if bg.shape[1:3] != (h, w):
        # Cover the canvas without distorting the product or stretching the background.
        bh, bw = bg.shape[1:3]
        scale = max(w / bw, h / bh)
        ch, cw = max(1, round(h / scale)), max(1, round(w / scale))
        y, x = (bh - ch) // 2, (bw - cw) // 2
        bg = F.interpolate(bg[:, y:y+ch, x:x+cw].movedim(-1, 1), size=(h, w),
                           mode="bilinear", align_corners=False).movedim(1, -1)
    return torch.lerp(bg, product, mask)


class EaglePackagingStudio:
    CATEGORY = "🦅 Eagle Suite/图像"
    DESCRIPTION = "从印前尺读取同机位包装素材。背景遮罩用于重绘，产品 Alpha 用于原图回贴。"
    FUNCTION = "read"
    RETURN_TYPES = ("IMAGE", "MASK", "MASK", "MASK", "IMAGE", "IMAGE", "IMAGE",
                    "BOOLEAN", "STRING", "STRING", "IMAGE")
    RETURN_NAMES = ("产品图", "前景遮罩", "背景遮罩", "产品 Alpha", "深度图", "白模图", "展台图",
                    "含展台", "场景 JSON", "机位 ID", "合成图")
    OUTPUT_TOOLTIPS = (
        "未合成的产品 RGB。", "产品为白。", "背景为白，接局部重绘。", "原始透明度，接遮罩合成。",
        "近白远黑，背景为零。", "同机位白模。", "未发布展台时返回白底产品。", "是否有真实展台图。",
        "印前尺场景原文，单位为毫米。", "当前使用的快照编号。", "按产品 Alpha 合成，默认白底。",
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"shot_id": ("STRING", {"default": "", "multiline": False})},
                "optional": {"background": ("IMAGE", {"display_name": "背景图"})}}

    @classmethod
    def IS_CHANGED(cls, shot_id="", **kwargs):
        if shot_id:
            return api.shot_id(shot_id)
        return api.Client().health() or float("nan")

    def read(self, shot_id="", background=None):
        def load(info, client):
            def get(role):
                return decode(info, role, api.read_file(info, role, client))

            scene = get("scene")
            rgba = tensor(get("product"))
            product, alpha = rgba[..., :3].contiguous(), rgba[..., 3].contiguous()
            del rgba
            mask = tensor(get("mask"))
            depth = tensor(get("depth")).unsqueeze(-1).expand(-1, -1, -1, 3).contiguous()
            clay = tensor(get("clay"))
            has_stage = "stage" in info["files"]
            result = composite(product, alpha, background)
            stage = tensor(get("stage")) if has_stage else (
                result if background is None else composite(product, alpha, None))
            return (product, mask, 1 - mask, alpha, depth, clay, stage, has_stage,
                    scene, info["id"], result)

        return api.batch(shot_id, load)


_PREFIX = "/eagle_packaging"
_LOOPBACK = re.compile(r"(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?")


def local(method, path):
    def register(fn):
        @route(method, _PREFIX + path)
        @wraps(fn)
        async def handler(request):
            origin = request.headers.get("Origin")
            if (request.remote not in ("127.0.0.1", "::1") or not _LOOPBACK.fullmatch(request.host)
                    or (origin and origin != f"{request.scheme}://{request.host}")
                    or (method == "POST" and request.headers.get("X-Eagle-Packaging") != "1")):
                raise web.HTTPForbidden(text="包装工作台仅允许本机同源操作。")
            try:
                value = await fn(request)
                response = value if isinstance(value, web.Response) else web.json_response(value)
            except api.WorkbenchError as exc:
                response = web.json_response({"error": str(exc)}, status=404 if isinstance(exc, api.MissingShot) else 400)
            except OSError:
                response = web.json_response({"error": "无法读写本地机位，请检查缓存目录和磁盘空间。"}, status=500)
            response.headers.update({"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})
            return response
        return handler
    return register


def status(target="", connect=False):
    if target:
        return {"shot": api.cached(target) or api.Client().fetch_manifest(target)}
    client = api.Client()
    latest = client.connect() if connect else client.health()
    return {"port": client.port, "shot": client.fetch_manifest() if latest else None}


@local("GET", "/status")
async def get_status(request):
    return await asyncio.to_thread(status, request.query.get("id", ""))


@local("POST", "/connect")
async def connect(request):
    return await asyncio.to_thread(status, connect=True)


@local("GET", "/editor")
async def editor(request):
    # Never serve the upstream HTML as executable code in ComfyUI's origin.
    data = await asyncio.to_thread(api.Client().request, "/workbench", 64 * api.MIB)
    return web.Response(body=data, content_type="text/plain", charset="utf-8",
                        headers={"Content-Security-Policy": "sandbox; default-src 'none'"})


@local("POST", "/pin/{id}")
async def pin(request):
    return {"shot": await asyncio.to_thread(api.pin, request.match_info["id"], decode)}


@local("POST", "/publish")
async def publish(request):
    if request.content_type != "application/zip" or not request.content_length or request.content_length > 322 * api.MIB:
        raise api.WorkbenchError("请使用不超过 322 MiB 的印前尺机位素材包。")
    data = bytearray()
    async for chunk in request.content.iter_chunked(api.MIB):
        data.extend(chunk)
        if len(data) > request.content_length:
            raise api.WorkbenchError("素材包长度异常。")
    if len(data) != request.content_length:
        raise api.WorkbenchError("素材包传输不完整。")
    info = await asyncio.to_thread(api.Client().publish, data)
    return {"shot": await asyncio.to_thread(api.pin, info["id"], decode)}


@local("GET", "/preview/{id}/{role}")
async def preview(request):
    role = request.match_info["role"]

    def render(info, client):
        if role not in info["files"] or role == "scene":
            raise api.WorkbenchError("该机位没有这张预览图。")
        image = decode(info, role, api.read_file(info, role, client))
        image.thumbnail((960, 960), Image.Resampling.LANCZOS)
        buf = BytesIO()
        image.save(buf, format="PNG")
        return buf.getvalue()

    data = await asyncio.to_thread(api.batch, api.shot_id(request.match_info["id"]), render)
    return web.Response(body=data, content_type="image/png")
