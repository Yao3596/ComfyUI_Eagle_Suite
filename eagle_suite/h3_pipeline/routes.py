# -*- coding: utf-8 -*-
"""
H3 循环链路 REST / WebSocket 路由。

提供运行列表、manifest 读取、审阅决策回写、预览文件流和续写尾帧。
"""

import asyncio
import hashlib
import hmac
import json
import math
import re
import secrets
from pathlib import Path
from pickle import UnpicklingError
from uuid import uuid4

from aiohttp import web

import folder_paths

from ..route_registry import route
from ..logger import logger
from .media_utils import extract_frames
from .review_runtime import (
    lookup_pending_review,
    pending_review_directory,
    resolve_review,
    review_decision_filename,
    review_preview_file,
)
from .state import is_approved_shot, load_state


CHAIN_SUBDIR = "h3_eagle_chains"
CONTINUATION_SUBDIR = "eagle_h3_continuations"
CONTINUATION_VIDEO_SUBDIR = "h3_director"
_CONTINUATION_KEY = secrets.token_bytes(32)


def _chain_root():
    return Path(folder_paths.get_output_directory()) / CHAIN_SUBDIR


def _valid_run_name(run_name):
    return bool(
        run_name and run_name.strip(" .") == run_name
        and not re.search(r'[<>:"/\\|?*\x00-\x1f]', run_name)
    )


def _safe_run_path(run_name):
    """校验 run_name 不会越界。"""
    if not _valid_run_name(run_name):
        return None
    base = _chain_root()
    candidate = base / run_name
    try:
        real_base = base.resolve()
        real_candidate = candidate.resolve()
        if real_base not in [real_candidate, *real_candidate.parents]:
            return None
    except Exception:
        return None
    return candidate


@route("GET", "/eagle_h3_pipeline/runs")
@route("GET", "/eagle_h3_chain/runs")
async def list_runs(request):
    """列出所有 h3_eagle_chains 下的运行。"""
    root = _chain_root()
    runs = []
    try:
        for item in sorted(root.iterdir()):
            if item.is_dir():
                manifest = item / "manifest.json"
                if manifest.exists():
                    try:
                        data = json.loads(manifest.read_text(encoding="utf-8"))
                        runs.append({
                            "run_name": data.get("run_name", item.name),
                            "current_index": data.get("current_index", 0),
                            "total_shots": data.get("total_shots", 0),
                            "mode": data.get("mode", "auto"),
                            "updated_at": data.get("updated_at", ""),
                            "summary": data.get("summary", "")[:200],
                        })
                    except Exception:
                        runs.append({
                            "run_name": item.name,
                            "current_index": 0,
                            "total_shots": 0,
                            "mode": "unknown",
                            "updated_at": "",
                            "summary": "manifest 读取失败",
                        })
    except Exception as e:
        logger.warning(f"[H3Chain] 读取 runs 失败: {e}")
    return web.json_response({"runs": runs})


@route("GET", "/eagle_h3_pipeline/manifest")
@route("GET", "/eagle_h3_chain/manifest")
async def get_manifest(request):
    """读取指定运行的 manifest。"""
    run_name = request.query.get("run", "").strip()
    run_path = _safe_run_path(run_name)
    if not run_path:
        return web.json_response({"error": "非法 run_name"}, status=400)
    manifest = run_path / "manifest.json"
    if not manifest.exists():
        return web.json_response({"error": "manifest 不存在"}, status=404)
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        return web.json_response(data)
    except Exception as e:
        return web.json_response({"error": f"读取 manifest 失败: {e}"}, status=500)


@route("POST", "/eagle_h3_pipeline/review")
@route("POST", "/eagle_h3_chain/review")
async def post_review(request):
    """Record and deliver the decision to its live review execution."""
    run_name = request.query.get("run", "").strip()
    if not _valid_run_name(run_name):
        return web.json_response({"error": "非法 run_name"}, status=400)
    try:
        raw = await request.text()
        if not raw:
            return web.json_response({"error": "请求体为空"}, status=400)
        body = json.loads(raw)
    except Exception as e:
        return web.json_response({"error": f"JSON 解析失败: {e}"}, status=400)
    if not isinstance(body, dict):
        return web.json_response({"error": "审阅决策必须为 JSON 对象"}, status=400)

    decision = str(body.get("decision") or "").strip().lower()
    if decision not in ("approve", "retry", "reroll", "stop", "approve_stop", "resume"):
        return web.json_response({"error": f"无效 decision: {decision}"}, status=400)

    token = body.get("token", "")
    try:
        decision_filename = review_decision_filename(token)
    except ValueError:
        return web.json_response({"error": "缺少有效 token"}, status=400)
    # The token binds the run directory chosen by the workflow, including
    # output_dir overrides and runs that share the same display name.
    run_path = pending_review_directory(token, run_name, default=_safe_run_path(run_name))
    if run_path is None:
        return web.json_response({"error": "待审任务已结束或运行不匹配", "resolved": False}, status=409)
    body["run_name"] = run_name
    review_file = run_path / decision_filename
    try:
        with open(review_file, "w", encoding="utf-8") as f:
            json.dump(body, f, ensure_ascii=False, indent=2)
    except Exception as e:
        return web.json_response({"error": f"写入决策失败: {e}"}, status=500)

    resolved = resolve_review(token, body)
    return web.json_response({"status": "ok", "decision": decision, "resolved": resolved})


@route("GET", "/eagle_h3_pipeline/review/pending")
@route("GET", "/eagle_h3_chain/review/pending")
async def get_pending_review(request):
    """Recover one active review after the ComfyUI browser is refreshed."""
    run_name = request.query.get("run", "").strip()
    node_id = request.query.get("node", "").strip()
    if not _valid_run_name(run_name):
        return web.json_response({"error": "非法 run_name"}, status=400)
    if not node_id:
        return web.json_response({"error": "缺少 node"}, status=400)

    status, payload = lookup_pending_review(run_name, node_id)
    if status == "not_found":
        return web.json_response({"error": "没有匹配的待审任务"}, status=404)
    if status == "not_ready":
        return web.json_response({"error": "待审任务尚未发布"}, status=409)
    if status == "ambiguous":
        return web.json_response({"error": "同一运行和节点存在多个待审任务"}, status=409)
    return web.json_response({"status": "ok", "review": payload})


@route("GET", "/eagle_h3_pipeline/preview")
@route("GET", "/eagle_h3_chain/preview")
async def get_preview(request):
    """返回运行目录下的预览文件流（clip / seam 图等）。"""
    token = request.query.get("clip")
    if token is not None:
        target = review_preview_file(token)
        if target is None:
            return web.json_response({"error": "预览链接失效"}, status=404)
    else:
        run_name = request.query.get("run", "").strip()
        rel_path = request.query.get("path", "").strip()
        if not run_name or not rel_path:
            return web.json_response({"error": "缺少 run 或 path"}, status=400)

        run_path = _safe_run_path(run_name)
        if not run_path:
            return web.json_response({"error": "非法 run_name"}, status=400)

        try:
            real_run = run_path.resolve()
            target = (run_path / rel_path).resolve()
            if real_run not in target.parents:
                return web.json_response({"error": "非法路径"}, status=400)
        except (OSError, RuntimeError, ValueError):
            return web.json_response({"error": "路径解析失败"}, status=400)

    if not target.is_file():
        return web.json_response({"error": "文件不存在"}, status=404)

    # FileResponse 采用流式发送，避免审阅长视频时把整个文件读进内存。
    import mimetypes
    content_type, _ = mimetypes.guess_type(str(target))
    if not content_type:
        content_type = "application/octet-stream"
    try:
        response = web.FileResponse(path=target)
        response.content_type = content_type
        return response
    except Exception as e:
        return web.json_response({"error": f"读取文件失败: {e}"}, status=500)


def _run_asset(run_path, filename):
    if not isinstance(filename, str) or not filename:
        return None
    try:
        path = Path(filename)
        target = path.resolve()
        if not path.is_absolute() and run_path not in target.parents:
            target = (run_path / path).resolve()
        return target if run_path in target.parents else None
    except (OSError, RuntimeError, ValueError):
        return None


def _continuation_take(state, index, revision):
    shot = next((
        item for item in state.get("shots") or []
        if isinstance(item, dict) and str(item.get("index")) == str(index)
    ), {})
    is_active = str(shot.get("active_revision", 1)) == str(revision)
    revisions = shot.get("revisions") or []
    take = next((
        item for item in revisions
        if isinstance(item, dict) and str(item.get("revision")) == str(revision)
    ), None)
    if is_active and not revisions:
        take = shot
    if is_active and take and not take.get("decision"):
        take = {**take, "decision": shot.get("decision")}
    return shot, take


def _continuation_signature(filename, image, snapshot):
    width, height = image.size
    prefix = f"{filename}\0{width}x{height}\0{snapshot}\0".encode("utf-8")
    digest = hmac.new(_CONTINUATION_KEY, prefix, "sha256")
    digest.update(image.tobytes())
    return digest.hexdigest()


def _continuation_video_directory():
    directory = Path(folder_paths.get_input_directory()).resolve() / CONTINUATION_VIDEO_SUBDIR
    if directory.resolve() != directory:
        raise ValueError("续写视频目录在预期输入路径之外。")
    return directory


def continuation_video_path(descriptor):
    """Resolve only the durable namespace used for approved video exports."""
    filename = descriptor.get("filename") if isinstance(descriptor, dict) else None
    if (not isinstance(filename, str) or not re.fullmatch(r"media_continuation_[0-9a-f]{32}\.mp4", filename)
            or descriptor.get("subfolder") != CONTINUATION_VIDEO_SUBDIR or descriptor.get("type") != "input"):
        raise ValueError("续写视频路径无效，请从审片工作台重新导出。")
    path = _continuation_video_directory() / filename
    if path.resolve() != path:
        raise ValueError("续写视频路径在预期输入目录之外。")
    return path


def load_continuation_frame(continuation):
    """Open only an approved frame previously exported by this ComfyUI process."""
    from PIL import Image

    frame = continuation.get("frame") if isinstance(continuation, dict) else None
    filename = frame.get("filename") if isinstance(frame, dict) else None
    if (not isinstance(filename, str) or not re.fullmatch(r"[0-9a-f]{32}\.png", filename)
            or frame.get("subfolder") != CONTINUATION_SUBDIR or frame.get("type") != "temp"):
        raise ValueError("尾帧引用无效，请从审片工作台重新发起续写。")

    root = Path(folder_paths.get_temp_directory()).resolve()
    path = root / CONTINUATION_SUBDIR / filename
    try:
        if path.resolve() != path:
            raise ValueError("尾帧引用越界。")
        with Image.open(path, formats=["PNG"]) as image:
            snapshot = image.info.get("eagle_h3_source")
            signature = image.info.get("eagle_h3_signature")
            if (image.mode != "RGB" or not isinstance(snapshot, str) or not isinstance(signature, str)
                    or not hmac.compare_digest(signature, _continuation_signature(filename, image, snapshot))):
                raise ValueError("尾帧授权无效。")
            source = json.loads(snapshot)
            for key in ("run_id", "index", "revision"):
                if type(continuation.get(key)) is not type(source[key]) or continuation[key] != source[key]:
                    raise ValueError("尾帧与本次续写指定的片段版本不匹配。")
            if continuation.get("run_key") is not None and continuation["run_key"] != source.get("run_key"):
                raise ValueError("尾帧与本次续写指定的运行不匹配。")
            if continuation.get("scene_id") is not None and str(continuation["scene_id"]) != source.get("scene_id"):
                raise ValueError("尾帧与本次续写指定的场景不匹配。")
            requested_video = continuation.get("video")
            if requested_video is not None:
                exported_video = source.get("video")
                if (not isinstance(requested_video, dict) or not isinstance(exported_video, dict)
                        or any(requested_video.get(key) != exported_video.get(key)
                               for key in ("filename", "subfolder", "type"))):
                    raise ValueError("续写视频与已批准片段不匹配。")
                if not continuation_video_path(exported_video).is_file():
                    raise ValueError("找不到续写视频，请从审片工作台重新导出。")
            return image.copy(), source
    except (OSError, RuntimeError) as error:
        raise ValueError("尾帧已失效或无法读取，请从审片工作台重新发起续写。") from error


def _save_continuation_frame(clip, checkpoint, source):
    from PIL import Image
    from PIL.PngImagePlugin import PngInfo
    import torch

    pixels = None
    if checkpoint is not None and checkpoint.is_file():
        try:
            payload = torch.load(checkpoint, map_location="cpu", weights_only=True)
        except (EOFError, OSError, RuntimeError, TypeError, ValueError, UnpicklingError):
            payload = None
        frames = payload.get("context_frames") if isinstance(payload, dict) else None
        if torch.is_tensor(frames) and frames.ndim == 4 and frames.numel() and frames.shape[-1] == 3:
            last_frame = frames[-1].detach()
            if last_frame.dtype == torch.uint8:
                pixels = last_frame.numpy()
            elif torch.is_floating_point(last_frame) and torch.isfinite(last_frame).all():
                pixels = (last_frame.float().clamp(0, 1) * 255).to(torch.uint8).numpy()

    if pixels is None:
        frames = extract_frames(str(clip), last=1)
        if not len(frames):
            raise ValueError("视频中没有可解码的最后一帧")
        pixels = frames[-1]

    root = Path(folder_paths.get_temp_directory()).resolve()
    directory = root / CONTINUATION_SUBDIR
    if directory.resolve() != directory:
        raise ValueError("续写尾帧目录不在预期位置")
    directory.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid4().hex}.png"
    path = directory / filename
    image = Image.fromarray(pixels)
    snapshot = json.dumps(source, ensure_ascii=False)
    png_info = PngInfo()
    png_info.add_itxt("eagle_h3_source", snapshot)
    png_info.add_text("eagle_h3_signature", _continuation_signature(filename, image, snapshot))
    output = path.open("xb")
    try:
        with output:
            image.save(output, format="PNG", pnginfo=png_info)
    except (OSError, TypeError, ValueError):
        path.unlink(missing_ok=True)
        raise
    return {"filename": filename, "subfolder": CONTINUATION_SUBDIR, "type": "temp"}


def _save_continuation_video(clip):
    from ..h3_director_node import _probe_media_duration

    if clip.suffix.lower() != ".mp4" or not clip.is_file():
        raise ValueError("未找到已批准的 MP4 片段。")
    duration = _probe_media_duration(str(clip), "video")
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("无法读取已批准片段的时长。")

    directory = _continuation_video_directory()
    directory.mkdir(parents=True, exist_ok=True)
    staging = directory / f".continuation_{uuid4().hex}.tmp"
    digest = hashlib.blake2s(digest_size=16)
    try:
        with clip.open("rb") as source, staging.open("xb") as copied:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
                copied.write(chunk)
        descriptor = {
            "filename": f"media_continuation_{digest.hexdigest()}.mp4",
            "subfolder": CONTINUATION_VIDEO_SUBDIR,
            "type": "input",
            "duration": round(duration, 6),
        }
        destination = continuation_video_path(descriptor)
        if not destination.is_file():
            staging.replace(destination)
        return descriptor
    finally:
        staging.unlink(missing_ok=True)


def _approved_plan_excerpt(run_path, clip, take):
    path = _run_asset(run_path, take.get("prompt_path"))
    if path != clip.with_suffix(".prompt.txt"):
        return ""
    try:
        with path.open(encoding="utf-8") as snapshot:
            return snapshot.read(1200).strip()
    except (OSError, UnicodeError):
        return ""


@route("POST", "/eagle_h3_pipeline/continuation_frame")
@route("POST", "/eagle_h3_chain/continuation_frame")
async def post_continuation_frame(request):
    """Export the last delivered image and optional video of one approved H3 revision."""
    try:
        body = json.loads(await request.text())
    except (ValueError, TypeError):
        body = None
    if not isinstance(body, dict):
        return web.json_response({"error": "续写请求必须为 JSON 对象"}, status=400)

    run_id, index, revision = (body.get(key) for key in ("run_id", "index", "revision"))
    token = body.get("preview_token")
    include_video = body.get("include_video", False)
    if (not isinstance(run_id, str) or not _valid_run_name(run_id)
            or type(index) is not int or index < 0 or type(revision) is not int or revision < 1
            or type(include_video) is not bool
            or (token is not None and not isinstance(token, str))):
        return web.json_response({"error": "续写请求的运行、场景或版本无效"}, status=400)

    authorized_clip = review_preview_file(token) if token else None
    if token:
        run_path = next((
            parent for parent in authorized_clip.parents
            if parent.name == run_id and parent.parent.name == CHAIN_SUBDIR
        ), None) if authorized_clip else None
        if run_path is None:
            return web.json_response({"error": "预览授权与运行不匹配"}, status=403)
    else:
        run_path = _safe_run_path(run_id)
        if run_path is None:
            return web.json_response({"error": "运行目录无效"}, status=403)

    try:
        run_path = run_path.resolve()
        if (run_path / "manifest.json").resolve().parent != run_path:
            return web.json_response({"error": "运行清单路径无效"}, status=403)
        state = load_state(run_path)
    except FileNotFoundError:
        return web.json_response({"error": "找不到运行清单"}, status=404)
    except (AttributeError, OSError, RuntimeError, ValueError, TypeError):
        return web.json_response({"error": "无法读取运行清单"}, status=422)

    if state.get("run_name", run_path.name) != run_id:
        return web.json_response({"error": "运行清单与请求不匹配"}, status=403)
    shot, take = _continuation_take(state, index, revision)
    if not take:
        return web.json_response({"error": "找不到该场景版本"}, status=404)
    clip = _run_asset(run_path, take.get("clip"))
    if clip is None or (authorized_clip is not None and authorized_clip != clip):
        return web.json_response({"error": "预览授权与片段不匹配"}, status=403)
    if not is_approved_shot(take):
        return web.json_response({"error": "请先批准这个片段版本"}, status=409)

    latent = take.get("latent")
    checkpoint = _run_asset(run_path, latent) if latent else None
    if latent and checkpoint != clip.with_suffix(".pt"):
        return web.json_response({"error": "片段检查点路径无效"}, status=403)

    run_key = hashlib.blake2s(str(run_path).encode("utf-8"), digest_size=16).hexdigest()
    source = {"run_id": run_id, "run_key": run_key, "index": index, "revision": revision}
    planned_shots = state["plan"]["shots"]
    planned_shot = planned_shots[index] if index < len(planned_shots) else None
    scene_id = planned_shot.get("source_scene_id") if isinstance(planned_shot, dict) else None
    for key, value in (("shot_id", shot.get("shot_id")), ("scene_id", scene_id)):
        if type(value) in (str, int) and re.fullmatch(r"[\w.-]{1,128}", str(value)):
            source[key] = str(value)
    plan_excerpt = _approved_plan_excerpt(run_path, clip, take)
    if plan_excerpt:
        source["plan_excerpt"] = plan_excerpt

    if include_video:
        try:
            source["video"] = await asyncio.to_thread(_save_continuation_video, clip)
        except (OSError, RuntimeError, TypeError, ValueError) as error:
            logger.warning(f"[H3Chain] 导出已批准续写视频失败: {error}")
            return web.json_response({"error": "无法导出该片段的续写视频"}, status=422)

    try:
        frame = await asyncio.to_thread(_save_continuation_frame, clip, checkpoint, source)
    except (OSError, RuntimeError, TypeError, ValueError) as error:
        logger.warning(f"[H3Chain] 导出续写尾帧失败: {error}")
        return web.json_response({"error": "无法导出该片段的最后一帧"}, status=422)

    return web.json_response({"status": "ok", "frame": frame, **source})


__all__ = []
