# -*- coding: utf-8 -*-
"""A one-click review gate for any ComfyUI value.

The first execution blocks downstream nodes without occupying the prompt queue.
An approval run reads the retained value through a lazy input, so upstream
samplers are not requested again even if their seed widgets have changed.
"""

import asyncio
import filecmp
import io
import json
import logging
import math
import os
import re
import shutil
import tempfile
import threading
import uuid
from copy import deepcopy
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from aiohttp import web
from comfy_execution.graph_utils import ExecutionBlocker
from PIL import Image, ImageOps

from ..tools_utils import is_trusted_browser_request
from .review_color_match import (
    COLOR_MATCH_METHODS, DEFAULT_COLOR_MATCH_METHOD, _is_image_batch, match_reference_colors,
)
from .review_image_adjust import parse_review_adjustments, apply_review_adjustments
from .review_image_upscale import upscale_review_image
from .route_registry import route


class _AnyType(str):
    def __ne__(self, _other):
        return False


ANY_TYPE = _AnyType("*")
logger = logging.getLogger(__name__)
_STRENGTH_KEY = "颜色校准强度"
_METHOD_KEY = "颜色校准方式"
_EDITOR_KEY = "图像编辑设置"
_EDIT_REQUEST_KEY = "编辑请求"
_PREVIEW_DIR = "eagle_review"
_TRANSFER_LOCK = threading.Lock()

# Match the credential widgets omitted by Eagle's frontend workflow export.
# The submitted API prompt still contains their runtime values.
_PRIVATE_PROMPT_WIDGETS = {
    "EagleAPIKeyNode": "api_key",
    "EagleAPIUnifiedNode": "api_config_key",
    "EagleAPIImageNode": "api_config_key",
    "EagleLoraGalleryNode": "civitai_api_key",
}


@dataclass
class _Candidate:
    candidate_id: str
    token: str
    value: object
    prompt: dict | None
    extra_pnginfo: dict | None
    preview: dict
    original: object = None
    reference: object = None
    method: str = DEFAULT_COLOR_MATCH_METHOD
    strength: float = 0.0
    editor: dict = field(default_factory=dict)
    ready: bool = True
    revision: int = 0
    requested_revision: int = 0
    previous_live_revision: int = 0
    render_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    pipeline_lock: object = field(default_factory=threading.Lock)

    def accepts(self, token):
        return bool(token) and self.ready and self.token == token and self.revision == self.requested_revision


def _metadata_prompt(prompt):
    if not isinstance(prompt, dict):
        return None
    snapshot = deepcopy(dict(prompt))
    for entry in snapshot.values():
        if not isinstance(entry, dict):
            continue
        name = _PRIVATE_PROMPT_WIDGETS.get(entry.get("class_type"))
        inputs = entry.get("inputs")
        if name and isinstance(inputs, dict) and isinstance(inputs.get(name), str):
            inputs[name] = ""
    return snapshot


def _color_metadata(entry, node_id, strength, method, editor=None):
    """Record the pixels' actual settings in the candidate's saved metadata."""
    color = {_STRENGTH_KEY: strength, _METHOD_KEY: method}
    if editor is not None:
        color.update({_EDITOR_KEY: json.dumps(editor, ensure_ascii=False, separators=(",", ":")), _EDIT_REQUEST_KEY: ""})
    prompt = deepcopy(entry.prompt)
    extra = deepcopy(entry.extra_pnginfo)
    for snapshot in (prompt, extra.get("prompt") if extra else None):
        node = snapshot.get(node_id) if isinstance(snapshot, dict) else None
        if isinstance(node, dict) and isinstance(node.get("inputs"), dict):
            node["inputs"].update(color)

    workflow = extra.get("workflow") if extra else None
    nodes = workflow.get("nodes") if isinstance(workflow, dict) else None
    for node in nodes if isinstance(nodes, list) else ():
        if not isinstance(node, dict) or str(node.get("id")) != node_id or node.get("type") != "EagleReviewGate":
            continue
        named = node.get("widgets_values_named")
        node["widgets_values_named"] = {**(named if isinstance(named, dict) else {}), **color}
        values = node.get("widgets_values")
        # Only change the known legacy layout. Named values handle custom widgets
        # and workflows with a converted strength control.
        if (isinstance(values, list) and len(values) >= 4 and isinstance(values[0], bool)
                and isinstance(values[1], str) and isinstance(values[2], bool)
                and type(values[3]) in (int, float)):
            values[3] = strength
            if len(values) == 4:
                values.append(method)
            elif values[4] in COLOR_MATCH_METHODS:
                values[4] = method
            if editor is not None:
                if len(values) == 5:
                    values.append(color[_EDITOR_KEY])
                elif len(values) > 5 and isinstance(values[5], str):
                    values[5] = color[_EDITOR_KEY]
        break
    return prompt, extra


def _color_summary(preview, value, reference, strength, method, corrected):
    """Show the effective algorithm and blend, rather than an opaque success flag."""
    if not preview.get("images"):
        return
    if strength <= 0:
        label = "原图" if corrected is value else "参考匹配关闭"
        preview["summary"] += f" · {label} · 强度 0.00"
        return
    if reference is None:
        preview["summary"] += " · 接入对比图像以校准颜色"
        return
    compatible = (_is_image_batch(value) and _is_image_batch(reference)
                  and reference.shape[0] in (1, value.shape[0]))
    if not compatible:
        preview["summary"] += " · 对比图像不兼容，未校准颜色"
        return
    display_method = "Lab 颜色匹配" if method == "参考色彩匹配" else method
    outcome = "已校准颜色" if corrected is not value else "颜色未变化"
    preview["summary"] += f" · {display_method} · 强度 {strength:.2f} · {outcome}"


def _upscale_provenance(prompt, node_id, recipe):
    """Keep the exact model branch without rewriting the retained generation."""
    record = deepcopy(recipe["upscale"])
    if record["source"] != "external" or not isinstance(prompt, dict):
        return record
    snapshot = _metadata_prompt(prompt)
    node = snapshot.get(node_id, {})
    link = node.get("inputs", {}).get("upscale_model") if isinstance(node, dict) else None
    if not (isinstance(link, list) and len(link) == 2 and type(link[1]) is int):
        return record
    record["model_input"] = deepcopy(link)
    pending, scope = [str(link[0])], set()
    while pending:
        key = pending.pop()
        if key == node_id or key in scope or not isinstance(snapshot.get(key), dict):
            continue
        scope.add(key)
        for value in snapshot[key].get("inputs", {}).values():
            if isinstance(value, list) and len(value) == 2 and type(value[1]) is int:
                pending.append(str(value[0]))
    record["model_prompt"] = {key: snapshot[key] for key in scope}
    return record


def _live_preview_prefix(candidate_id, revision):
    return f"{_PREVIEW_DIR}/LiveColor_{candidate_id}_{revision}"


def _discard_live_preview(candidate_id, revision):
    if not revision:
        return
    import folder_paths

    prefix = Path(_live_preview_prefix(candidate_id, revision))
    root = Path(folder_paths.get_temp_directory()).resolve()
    directory = (root / prefix.parent).resolve()
    if not directory.is_relative_to(root):
        return
    for path in directory.glob(f"{prefix.name}_temp_*.png"):
        try:
            path.unlink(missing_ok=True)
        except OSError:
            logger.debug("Could not remove superseded review preview %s", path.name, exc_info=True)


@lru_cache(maxsize=128)
def _thumbnail_png(path, _mtime_ns, _size):
    with Image.open(path) as image, io.BytesIO() as buffer:
        image.thumbnail((128, 128), Image.Resampling.LANCZOS)
        ImageOps.exif_transpose(image).convert("RGBA").save(buffer, format="PNG")
        return buffer.getvalue()


def _read_input_thumbnail(name):
    import folder_paths

    filename, directory = folder_paths.annotated_filepath(name)
    root = Path(directory or folder_paths.get_input_directory()).resolve()
    relative_path = Path(filename)
    path = (root / relative_path).resolve()
    if relative_path.is_absolute() or not path.is_relative_to(root) or not path.is_file():
        raise FileNotFoundError
    stat = path.stat()
    return _thumbnail_png(path, stat.st_mtime_ns, stat.st_size)


@route("GET", "/eagle_review/input_thumbnail")
async def review_input_thumbnail(request):
    name = request.query.get("filename")
    if not name:
        return web.Response(status=400)
    try:
        data = await asyncio.to_thread(_read_input_thumbnail, name)
    except (OSError, RuntimeError, ValueError, Image.DecompressionBombError):
        return web.Response(status=404)
    return web.Response(body=data, content_type="image/png", headers={"Cache-Control": "private, no-cache"})


def _transfer_preview_to_input(filename):
    import folder_paths

    preview_origin = Path(folder_paths.get_temp_directory()).resolve() / _PREVIEW_DIR
    source = preview_origin / filename
    if source.resolve() != source:
        raise ValueError("预览文件路径无效。")
    if not source.is_file():
        raise FileNotFoundError

    input_dir = Path(folder_paths.get_input_directory()).resolve()
    destination = input_dir / filename
    with _TRANSFER_LOCK:
        if destination.exists() or destination.is_symlink():
            if (destination.resolve() == destination and destination.is_file()
                    and filecmp.cmp(source, destination, shallow=False)):
                return destination.name
            destination = input_dir / f"{source.stem}_{uuid.uuid4().hex}.png"
        with tempfile.NamedTemporaryFile(dir=input_dir, prefix=".eagle-review-", delete=False) as staged_file:
            staged = Path(staged_file.name)
        try:
            shutil.copyfile(source, staged)
            os.replace(staged, destination)
        finally:
            staged.unlink(missing_ok=True)
    return destination.name


@route("POST", "/eagle_review/transfer_image")
async def review_transfer_image(request):
    if not is_trusted_browser_request(request):
        return web.json_response({"error": "请求来源与 ComfyUI 不一致。"}, status=403)
    if (request.content_length or 0) > 4096:
        return web.json_response({"error": "图像引用请求太大。"}, status=413)
    try:
        item = await request.json()
    except (TypeError, ValueError):
        item = None
    filename = item.get("filename") if isinstance(item, dict) else None
    if (not isinstance(filename, str) or not re.fullmatch(r"(?:Preview|LiveColor)_[A-Za-z0-9_-]{1,192}\.png", filename)
            or item.get("subfolder") != _PREVIEW_DIR or item.get("type") != "temp"):
        return web.json_response({"error": "预览文件引用无效。"}, status=400)
    try:
        name = await asyncio.to_thread(_transfer_preview_to_input, filename)
    except FileNotFoundError:
        return web.json_response({"error": "原图已过期，请重新运行预览。"}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)
    except OSError:
        logger.exception("复制预览图到 ComfyUI 输入目录失败")
        return web.json_response({"error": "保存到 ComfyUI 输入目录失败。"}, status=500)
    return web.json_response({"name": name, "subfolder": "", "type": "input"})


@route("POST", "/eagle_review/color_preview")
async def review_color_preview(request):
    if not is_trusted_browser_request(request):
        return web.json_response({"error": "请求来源与 ComfyUI 不一致。"}, status=403)
    if (request.content_length or 0) > 65536:
        return web.json_response({"error": "颜色预览请求太大。"}, status=413)
    try:
        params = await request.json()
    except (TypeError, ValueError):
        params = None
    if not isinstance(params, dict):
        return web.json_response({"error": "颜色预览请求无效。"}, status=400)
    node_id = params.get("node_id")
    candidate_id = params.get("candidate_id")
    revision = params.get("revision")
    strength = params.get("strength")
    method = params.get("method")
    if (not isinstance(node_id, str) or not 0 < len(node_id) <= 128
            or not isinstance(candidate_id, str) or len(candidate_id) != 32
            or type(revision) is not int or not 0 < revision <= 2**53 - 1
            or type(strength) not in (int, float) or not 0 <= strength <= 1
            or (method is not None and method not in COLOR_MATCH_METHODS)):
        return web.json_response({"error": "颜色预览参数无效。"}, status=400)

    try:
        editor = parse_review_adjustments(params["editor"]) if "editor" in params else None
    except (TypeError, ValueError) as error:
        return web.json_response({"error": str(error)}, status=400)
    payload, status = await EagleReviewGate.adjust_color(node_id, candidate_id, revision, float(strength), method, editor)
    return web.json_response(payload, status=status, headers={"Cache-Control": "no-store"})


class EagleReviewGate:
    DESCRIPTION = (
        "支持任意类型输入，可预览原尺寸图像并接入参考图做对比和颜色校准。"
        "启用确认时先预览并暂停下游，点击继续后放行本次预览结果。关闭确认时直接输出。"
    )
    SEARCH_ALIASES = ["原图预览", "preview image", "preview confirmation"]
    _pending = {}
    _lock = threading.Lock()

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "value": (ANY_TYPE, {"lazy": True, "tooltip": "可接任意类型。确认后输出同类型结果，图像可在预览中编辑。"}),
                "需要确认": ("BOOLEAN", {"default": True}),
                "确认令牌": ("STRING", {"default": "", "multiline": False}),
            },
            "optional": {
                "保存后重新开始": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "关闭：本轮下游执行完成后结束。开启：下游执行成功后重新开始；需要确认时，下一轮仍会等待确认。",
                }),
                "对比图像": ("IMAGE", {"tooltip": "用于滑动对比和颜色校准。单张参考应用于整个批次，同批量参考逐张匹配。"}),
                "颜色校准强度": ("FLOAT", {
                    "default": 0.0, "min": 0.0, "max": 1.0, "step": 0.05, "display": "slider",
                    "tooltip": "0 为原图，1 为完整匹配结果，中间值混合两者。接入原图到「对比图像」后，等待确认期间可直接调整。",
                }),
                "颜色校准方式": (list(COLOR_MATCH_METHODS), {
                    "default": DEFAULT_COLOR_MATCH_METHOD,
                    "tooltip": "Lab 匹配亮度、色调与色彩变化；RGB 匹配各通道均值与对比度；直方图匹配完整颜色分布。保亮度纠偏只修正色偏。旧选项「参考色彩匹配」兼容为 Lab。",
                }),
                "图像编辑设置": ("STRING", {"default": "", "multiline": False, "hidden": True, "vueNode": "never", "hideInPanel": True}),
                "编辑请求": ("STRING", {"default": "", "multiline": False, "hidden": True, "vueNode": "never", "hideInPanel": True}),
                "upscale_model": ("UPSCALE_MODEL", {"lazy": True, "tooltip": "仅在启用外部模型超分并执行时读取。"}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID", "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO", "dynprompt": "DYNPROMPT",
            },
        }

    RETURN_TYPES = (ANY_TYPE,)
    RETURN_NAMES = ("结果",)
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = "🦅 Eagle Suite/工具"

    @classmethod
    def IS_CHANGED(cls, **_kwargs):
        # A pending blocker must be reevaluated on each explicit workflow run.
        return float("nan")

    @classmethod
    def clear_pending_for_tests(cls):
        with cls._lock:
            cls._pending.clear()

    @classmethod
    def pending_metadata(cls, node_id, token):
        with cls._lock:
            entry = cls._pending.get(str(node_id or ""))
            if entry and entry.accepts(token):
                return entry.prompt, entry.extra_pnginfo

    def check_lazy_status(self, 需要确认=True, 确认令牌="", unique_id=None, value=None,
                          保存后重新开始=False, 对比图像=None, 图像编辑设置="", 编辑请求="", upscale_model=None, **_metadata):
        if 确认令牌:
            # Missing/expired tokens must block, never generate a fresh image
            # and accidentally save it as though it were approved.
            return []
        if value is None:
            return ["value"]
        if not _is_image_batch(value):
            return []
        recipe = parse_review_adjustments(图像编辑设置)
        if (recipe["upscale"]["enabled"] and recipe["upscale"]["source"] == "external"
                and upscale_model is None):
            return ["upscale_model"]
        return []

    @staticmethod
    def _describe(value):
        if hasattr(value, "shape"):
            shape = " × ".join(str(part) for part in value.shape)
            return f"{type(value).__name__} · {shape}"
        if isinstance(value, str):
            return "文本 · " + value[:240]
        if isinstance(value, (list, tuple, dict)):
            return f"{type(value).__name__} · {len(value)} 项"
        return type(value).__name__

    @staticmethod
    def _save_preview_images(value, filename_prefix, limit=None, *, prompt=None, extra_pnginfo=None):
        if not hasattr(value, "shape"):
            return [], None

        try:
            import torch
            from nodes import PreviewImage

            if not isinstance(value, torch.Tensor) or value.ndim != 4:
                return [], None
            count, height, width, channels = value.shape
            if not count or not height or not width or channels not in (1, 3, 4):
                return [], None

            images = value[:limit].detach()
            if channels == 1:
                images = images.squeeze(-1)
            if images.dtype not in (torch.float16, torch.float32, torch.float64):
                images = images.to(device="cpu", dtype=torch.float32)
            preview = PreviewImage().save_images(
                images, filename_prefix=filename_prefix, prompt=prompt, extra_pnginfo=extra_pnginfo,
            )
            return preview["ui"]["images"], f"{width} × {height} 像素"
        except Exception as error:
            logger.warning("生成预览确认原图失败: %s", error)
            return [], None

    @classmethod
    def _preview_payload(cls, value, reference, prompt, extra_pnginfo, *, filename_prefix=f"{_PREVIEW_DIR}/Preview"):
        images, dimensions = cls._save_preview_images(
            value, filename_prefix, prompt=prompt, extra_pnginfo=extra_pnginfo,
        )
        payload = {"summary": dimensions or cls._describe(value), "images": images}
        workflow = extra_pnginfo.get("workflow") if extra_pnginfo else None
        if images and isinstance(workflow, dict) and workflow:
            payload["workflow"] = deepcopy(workflow)
        if images and reference is not None:
            payload["reference_images"], _ = cls._save_preview_images(reference, "eagle_review/Reference", len(images))
        return payload

    @classmethod
    def _render_color_revision(cls, entry, node_id, revision, strength, method, editor=None,
                               apply_upscale=False, upscale_model=None, provenance_prompt=None):
        editor = parse_review_adjustments(entry.editor if editor is None else editor)
        corrected = match_reference_colors(entry.original, entry.reference, strength, method)
        corrected = apply_review_adjustments(corrected, editor)
        if apply_upscale:
            corrected = upscale_review_image(corrected, editor, upscale_model)
        if _is_image_batch(corrected):
            # Identity/reset and model views may alias retained source pixels.
            # A downstream in-place operation must never change that baseline.
            storage = corrected.untyped_storage().data_ptr()
            if any(_is_image_batch(source) and source.device == corrected.device
                   and source.untyped_storage().data_ptr() == storage
                   for source in (entry.original, entry.reference)):
                corrected = corrected.clone()
        defaults = parse_review_adjustments(None)
        prompt, extra = _color_metadata(entry, node_id, strength, method,
                                        editor if editor != defaults or entry.editor != defaults else None)
        if apply_upscale and editor["upscale"]["enabled"]:
            extra = {**(extra or {}), "eagle_review_upscale": _upscale_provenance(provenance_prompt, node_id, editor)}
        prefix = _live_preview_prefix(entry.candidate_id, revision)
        preview = cls._preview_payload(corrected, None, prompt, extra, filename_prefix=prefix)
        if not preview["images"]:
            raise RuntimeError("颜色预览图保存失败。")
        _color_summary(preview, entry.original, entry.reference, strength, method, corrected)
        if editor["enabled"]:
            preview["summary"] += " · 已应用图像调整"
        ready = not editor["upscale"]["enabled"] or apply_upscale
        if editor["upscale"]["enabled"]:
            preview["summary"] += " · 已应用模型超分" if ready else " · 待应用模型超分"
        preview.update(editor=editor, ready=ready, upscale_pending=not ready)
        return corrected, prompt, extra, preview

    @classmethod
    async def adjust_color(cls, node_id, candidate_id, revision, strength, method, editor=None):
        stale = {"error": "候选图或颜色预览请求已过期。"}, 409
        with cls._lock:
            entry = cls._pending.get(node_id)
            if not entry or entry.candidate_id != candidate_id or revision <= entry.requested_revision:
                return stale
            selected_editor = parse_review_adjustments(entry.editor if editor is None else editor)
            if entry.original is None or (entry.reference is None and editor is None
                    and not selected_editor["enabled"] and not selected_editor["upscale"]["enabled"]):
                return {"error": "接入可匹配的对比图像后再调整颜色。"}, 409
            entry.requested_revision = revision

        def is_current():
            return cls._pending.get(node_id) is entry and entry.requested_revision == revision

        async def render():
            async with entry.render_lock:
                with cls._lock:
                    if not is_current():
                        return stale
                    selected_method = method or entry.method
                try:
                    def render_pipeline():
                        with entry.pipeline_lock:
                            with cls._lock:
                                if not is_current():
                                    return None
                            return cls._render_color_revision(entry, node_id, revision, strength, selected_method, selected_editor)
                    rendered = await asyncio.to_thread(
                        render_pipeline,
                    )
                    if rendered is None:
                        return stale
                    corrected, prompt, extra, preview = rendered
                except Exception:
                    _discard_live_preview(candidate_id, revision)
                    logger.exception("颜色预览更新失败")
                    return {"error": "颜色预览更新失败，请重试。"}, 500

                with cls._lock:
                    if is_current():
                        discard = entry.previous_live_revision
                        entry.previous_live_revision = entry.revision
                        entry.revision = revision
                        entry.ready = preview["ready"]
                        entry.token = token = uuid.uuid4().hex if entry.ready else ""
                        entry.value = corrected
                        entry.prompt = prompt
                        entry.extra_pnginfo = extra
                        entry.preview = {**entry.preview, **preview}
                        published_preview = entry.preview
                        entry.method = selected_method
                        entry.strength = strength
                        entry.editor = selected_editor
                    else:
                        discard = revision
                        token = None
                _discard_live_preview(candidate_id, discard)
                if token is None:
                    return stale
                return {
                    **published_preview, "state": "pending", "node_id": node_id,
                    "editor_adjustable": True, "color_adjustable": entry.reference is not None,
                    "candidate_id": candidate_id, "token": token,
                    "revision": revision, "strength": strength, "method": selected_method,
                }, 200

        # The browser can give up reading an earlier response while the worker
        # still owns its output file. Finish or discard that revision in order.
        task = asyncio.create_task(render())
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            await task
            raise

    def run(self, value=None, 需要确认=True, 确认令牌="", unique_id=None, 保存后重新开始=False,
            对比图像=None, prompt=None, extra_pnginfo=None, dynprompt=None, 颜色校准强度=0.0,
            颜色校准方式=DEFAULT_COLOR_MATCH_METHOD, 图像编辑设置="", 编辑请求="", upscale_model=None):
        node_id = str(unique_id or "")
        if 确认令牌:
            if getattr(prompt, "conflicting_review_approvals", False):
                return {
                    "ui": {"eagle_review": [{"state": "error", "summary": "候选来自不同轮次，请分别确认。"}]},
                    "result": (ExecutionBlocker(None),),
                }
            with self._lock:
                entry = self._pending.get(node_id)
                if entry and entry.accepts(确认令牌):
                    # Approval is still one-shot. Retain generated image pixels
                    # for explicit subsequent editing, never the spent token.
                    entry.token = ""
                    if entry.original is None:
                        self._pending.pop(node_id, None)
                else:
                    entry = None
            if entry:
                if (dynprompt is not None and entry.prompt is not None
                        and getattr(prompt, "review_approval_metadata", None) == (entry.prompt, entry.extra_pnginfo)):
                    # Only the hidden PROMPT getter changes for this executor.
                    # Its runnable graph still has no upstream generation edge.
                    approved_prompt = deepcopy(entry.prompt)
                    dynprompt.get_original_prompt = lambda: approved_prompt
                retained = ({"candidate_id": entry.candidate_id, "node_id": node_id, "revision": entry.revision,
                             "strength": entry.strength, "method": entry.method, "editor_adjustable": True,
                             "color_adjustable": entry.reference is not None} if entry.original is not None else {})
                return {"ui": {"eagle_review": [{"state": "approved", **entry.preview, **retained}]}, "result": (entry.value,)}
            return {
                "ui": {"eagle_review": [{"state": "expired"}]},
                "result": (ExecutionBlocker(None),),
            }

        with self._lock:
            self._pending.pop(node_id, None)
        if value is None and 需要确认:
            return {
                "ui": {"eagle_review": [{"state": "empty", "images": [], "summary": ""}]},
                "result": (ExecutionBlocker(None),),
            }

        method = 颜色校准方式 if 颜色校准方式 in COLOR_MATCH_METHODS else DEFAULT_COLOR_MATCH_METHOD
        try:
            strength = float(颜色校准强度)
        except (TypeError, ValueError, OverflowError):
            strength = 0.0
        strength = max(0.0, min(1.0, strength)) if math.isfinite(strength) else 0.0
        # A rewired wildcard socket can retain the previous image's upscale settings.
        image_editable = _is_image_batch(value)
        editor = parse_review_adjustments(图像编辑设置 if image_editable else "")
        corrected = value
        if image_editable:
            corrected = match_reference_colors(value, 对比图像, strength, method)
            corrected = apply_review_adjustments(corrected, editor)
            corrected = upscale_review_image(corrected, editor, upscale_model)
        candidate_prompt = _metadata_prompt(getattr(prompt, "review_source_prompt", None) or prompt)
        candidate_extra = deepcopy(extra_pnginfo) if isinstance(extra_pnginfo, dict) else None
        if candidate_extra and isinstance(candidate_extra.get("prompt"), dict):
            candidate_extra["prompt"] = _metadata_prompt(candidate_extra["prompt"])
        if editor["upscale"]["enabled"]:
            candidate_extra = {**(candidate_extra or {}), "eagle_review_upscale": _upscale_provenance(candidate_prompt, node_id, editor)}
        preview = self._preview_payload(corrected, 对比图像, candidate_prompt, candidate_extra)
        _color_summary(preview, value, 对比图像, strength, method, corrected)
        if editor["enabled"] and preview["images"]:
            preview["summary"] += " · 已应用图像调整"
        if editor["upscale"]["enabled"] and preview["images"]:
            preview["summary"] += " · 已应用模型超分"
        preview.update(editor=editor, ready=True, upscale_pending=False)
        if image_editable and preview["images"]:
            preview["original_images"] = (preview["images"] if corrected is value else
                self._save_preview_images(value, "eagle_review/Original")[0])
        if not 需要确认 and not image_editable:
            return {"ui": {"eagle_review": [{"state": "bypass", **preview}]}, "result": (corrected,)}
        adjustable = bool(preview["images"] and preview.get("reference_images")) and (
            _is_image_batch(value) and _is_image_batch(对比图像) and 对比图像.shape[0] in (1, value.shape[0])
        )
        candidate_id, token = uuid.uuid4().hex, uuid.uuid4().hex if 需要确认 else ""
        # Downstream extensions may edit their input in place after approval.
        # A retained candidate needs a stable source for every later revision.
        original = value.detach().clone() if image_editable else None
        reference = (original if 对比图像 is value else 对比图像.detach().clone()) if adjustable else None
        with self._lock:
            self._pending[node_id] = _Candidate(
                candidate_id, token, corrected, candidate_prompt, candidate_extra, preview,
                original=original, reference=reference,
                method=method, strength=strength, editor=editor,
            )
        payload = {
            "state": "pending" if 需要确认 else "bypass",
            "token": token,
            "node_id": node_id,
            "candidate_id": candidate_id,
            "revision": 0,
            "strength": strength,
            "method": method,
            "color_adjustable": adjustable,
            "editor_adjustable": image_editable,
            **preview,
        }
        return {"ui": {"eagle_review": [payload]}, "result": (ExecutionBlocker(None) if 需要确认 else corrected,)}


class EagleReviewGateEager(EagleReviewGate):
    """Internal initial-run variant: do not mark the gate active before input."""

    DEPRECATED = True
    CATEGORY = "_EagleInternal"

    @classmethod
    def INPUT_TYPES(cls):
        definition = super().INPUT_TYPES()
        definition["required"]["value"][1]["lazy"] = False
        return definition


class EagleReviewGateResume(EagleReviewGate):
    """Internal resume endpoint with no dependency on the generation branch."""

    DEPRECATED = True
    CATEGORY = "_EagleInternal"

    @classmethod
    def INPUT_TYPES(cls):
        definition = super().INPUT_TYPES()
        value = definition["required"].pop("value")
        definition["optional"] = {"value": value, **definition.get("optional", {})}
        return definition


class EagleReviewGateEdit(EagleReviewGateResume):
    """Explicit native-queue editor action, reading retained pixels only."""

    @classmethod
    def INPUT_TYPES(cls):
        definition = super().INPUT_TYPES()
        return {
            "required": {"编辑请求": definition["optional"]["编辑请求"]},
            "optional": {"upscale_model": definition["optional"]["upscale_model"]},
            "hidden": definition["hidden"],
        }

    def check_lazy_status(self, 编辑请求="", upscale_model=None, unique_id=None, **_kwargs):
        request = self._request(编辑请求)
        with self._lock:
            entry = self._pending.get(str(unique_id or ""))
            if (not entry or entry.candidate_id != request["candidate_id"] or entry.original is None
                    or request["revision"] <= entry.requested_revision):
                return []
        recipe = parse_review_adjustments(request.get("editor"))
        return (["upscale_model"] if recipe["upscale"]["enabled"]
                and recipe["upscale"]["source"] == "external" and upscale_model is None else [])

    @staticmethod
    def _request(value):
        if not isinstance(value, str) or len(value) > 65536:
            raise ValueError("图像编辑请求无效。")
        try:
            request = json.loads(value)
        except (TypeError, ValueError, RecursionError) as error:
            raise ValueError("图像编辑请求无效。") from error
        if (not isinstance(request, dict) or not isinstance(request.get("candidate_id"), str)
                or len(request["candidate_id"]) != 32 or type(request.get("revision")) is not int
                or not 0 < request["revision"] <= 2 ** 53 - 1):
            raise ValueError("图像编辑请求无效。")
        return request

    def run(self, unique_id=None, 编辑请求="", upscale_model=None, prompt=None, **_kwargs):
        request = self._request(编辑请求)
        node_id = str(unique_id or "")
        recipe = parse_review_adjustments(request.get("editor"))
        revision, candidate_id = request["revision"], request["candidate_id"]
        with self._lock:
            entry = self._pending.get(node_id)
            if (not entry or entry.candidate_id != candidate_id or entry.original is None
                    or revision <= entry.requested_revision):
                return {"ui": {"eagle_review": [{"state": "expired"}]}, "result": (ExecutionBlocker(None),)}
            entry.requested_revision = revision
            strength, method = entry.strength, entry.method
        with entry.pipeline_lock:
            with self._lock:
                current = self._pending.get(node_id) is entry and entry.requested_revision == revision
            if not current:
                return {"ui": {"eagle_review": [{"state": "expired"}]}, "result": (ExecutionBlocker(None),)}
            try:
                corrected, prompt, extra, preview = self._render_color_revision(
                    entry, node_id, revision, strength, method, recipe, True, upscale_model, prompt,
                )
            except Exception:
                _discard_live_preview(candidate_id, revision)
                raise
            with self._lock:
                if self._pending.get(node_id) is not entry or entry.requested_revision != revision:
                    current = False
                    discard = revision
                else:
                    discard = entry.previous_live_revision
                    entry.previous_live_revision = entry.revision
                    entry.revision = revision
                    entry.ready = True
                    entry.token = uuid.uuid4().hex
                    entry.value, entry.prompt, entry.extra_pnginfo = corrected, prompt, extra
                    entry.editor = recipe
                    entry.preview = {**entry.preview, **preview}
                    published_preview = entry.preview
                    token = entry.token
                    current = True
            _discard_live_preview(candidate_id, discard)
            if not current:
                return {"ui": {"eagle_review": [{"state": "expired"}]}, "result": (ExecutionBlocker(None),)}
        return {"ui": {"eagle_review": [{
            **published_preview, "state": "pending", "edit_applied": True, "token": token,
            "candidate_id": candidate_id, "node_id": node_id, "revision": revision,
            "strength": strength, "method": method, "editor_adjustable": True,
            "color_adjustable": entry.reference is not None,
        }]}, "result": (ExecutionBlocker(None),)}
