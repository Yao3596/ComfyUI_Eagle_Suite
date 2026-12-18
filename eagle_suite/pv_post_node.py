# -*- coding: utf-8 -*-
"""Optional, deterministic PV finishing pass; never alters the source VIDEO.

The director exports intent rather than finished pixels. This node implements a
small, explicit subset of that intent: exact Unicode text and white flash cues.
Other edit/effect names remain reported metadata, not simulated H3 effects.
"""

import json
import math
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from .utils import get_cached_ffmpeg


SCHEMA = "eagle-character-pv-post@1.0"
VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".webm", ".m4v"}
MAX_VIDEO_BYTES = 4 * 1024 ** 3
MAX_DURATION_SECONDS = 10 * 60
MAX_JSON_CHARS = 65536
MAX_OVERLAYS = 32
MAX_TEXT_OVERLAYS = 8
MAX_TEXT_LAYER_PIXELS = 64_000_000
MAX_TEXT_CHARS = 240


def _within(path, root):
    try:
        return os.path.commonpath((str(path), str(root))) == str(root)
    except ValueError:
        return False


def _media_roots():
    """Only ComfyUI-owned media directories and its current workspace are read."""
    roots = [Path.cwd().resolve()]
    try:
        import folder_paths
        for getter in ("get_input_directory", "get_output_directory", "get_temp_directory"):
            if hasattr(folder_paths, getter):
                roots.append(Path(getattr(folder_paths, getter)()).resolve())
    except ImportError:
        pass
    return roots


def _output_directory():
    try:
        import folder_paths
        directory = Path(folder_paths.get_output_directory()).resolve()
    except ImportError:
        directory = (Path.cwd() / "output").resolve()
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def _validated_source(video, video_path=""):
    from .h3_pipeline.media_utils import _resolve_video_path

    source = _resolve_video_path(video) if video is not None else None
    if not source and str(video_path or "").strip():
        source = str(video_path).strip()
    if not source:
        raise ValueError("首版仅支持文件型原生 VIDEO，或 ComfyUI 媒体目录中的视频路径")
    path = Path(source).resolve(strict=True)
    if not path.is_file() or path.suffix.lower() not in VIDEO_EXTENSIONS:
        raise ValueError("输入必须是可读取的视频文件")
    if not any(_within(path, root) for root in _media_roots()):
        raise ValueError("视频路径必须位于 ComfyUI 工作、input、output 或 temp 目录")
    if not 0 < path.stat().st_size <= MAX_VIDEO_BYTES:
        raise ValueError("视频为空或超出 4 GiB 安全上限")
    return path


def _parse_payload(source, plan=None):
    if isinstance(source, str):
        if len(source) > MAX_JSON_CHARS:
            raise ValueError("后期 JSON 超出 64 KiB 上限")
        source = json.loads(source or "{}")
    if not isinstance(source, dict):
        raise ValueError("后期输入必须是 JSON 对象")
    if "post_production" in source:
        source = source["post_production"]
    if (not source or source == {}) and isinstance(plan, dict):
        source = plan.get("post_production") or {}
    if not isinstance(source, dict) or not source:
        raise ValueError("未找到 Director post_production；请连接原始 plan 或提供后期 JSON")
    if source.get("schema") != SCHEMA:
        raise ValueError(f"后期 JSON schema 必须是 {SCHEMA}")
    if source.get("render_stage") != "post_production":
        raise ValueError("后期 JSON render_stage 必须是 post_production")
    return source


def _probe_video(path, ffmpeg):
    sibling = Path(ffmpeg).with_name("ffprobe" + Path(ffmpeg).suffix)
    probe = str(sibling) if sibling.is_file() else shutil.which("ffprobe")
    width = height = 0
    duration = 0.0
    if probe:
        result = subprocess.run([
            probe, "-v", "error", "-select_streams", "v:0",
            "-show_entries", "format=duration:stream=width,height",
            "-of", "json", str(path),
        ], capture_output=True, text=True, timeout=30)
        if result.returncode == 0:
            data = json.loads(result.stdout)
            stream = (data.get("streams") or [{}])[0]
            width, height = int(stream.get("width") or 0), int(stream.get("height") or 0)
            duration = float((data.get("format") or {}).get("duration") or 0)
    if not (width and height and duration):
        # imageio-ffmpeg ships ffmpeg but not ffprobe in several ComfyUI builds.
        # The ordinary input banner still carries container duration and size.
        banner = subprocess.run([ffmpeg, "-hide_banner", "-i", str(path)],
                                capture_output=True, text=True, timeout=30).stderr
        clock = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", banner)
        video_line = next((line for line in banner.splitlines() if "Video:" in line), "")
        size = re.search(r"\b(\d{2,5})x(\d{2,5})\b", video_line)
        if not clock or not size:
            raise RuntimeError("ffmpeg 无法读取输入视频的时长或分辨率")
        duration = int(clock[1]) * 3600 + int(clock[2]) * 60 + float(clock[3])
        width, height = int(size[1]), int(size[2])
    if not (0 < width <= 4096 and 0 < height <= 4096 and
            0 < duration <= MAX_DURATION_SECONDS and math.isfinite(duration)):
        raise ValueError("视频分辨率或时长超出安全范围（最大 4096、10 分钟）")
    return width, height, duration


def _time(value, label):
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise ValueError(f"{label} 必须为秒数") from error
    if not math.isfinite(number):
        raise ValueError(f"{label} 必须是有限秒数")
    return number


def _text_cues(payload, duration):
    rows = payload.get("text_overlays") or []
    if not isinstance(rows, list) or len(rows) > MAX_TEXT_OVERLAYS:
        raise ValueError("text_overlays 必须是最多 8 项的数组")
    if payload.get("text_treatment") == "no_text":
        return []
    cues = []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("text_overlays 每项必须是对象")
        role = str(row.get("role") or "title")
        if role not in {"title", "subtitle"}:
            raise ValueError("仅支持 title/subtitle 精确文字")
        text = str(row.get("text") or "")
        if not text.strip():
            continue
        if len(text) > MAX_TEXT_CHARS or "\x00" in text:
            raise ValueError("单项标题/字幕超出 240 字或包含空字符")
        default_start = duration * (0.65 if role == "title" else 0.75)
        start = _time(row.get("start_seconds", default_start), "start_seconds")
        end = _time(row.get("end_seconds", duration), "end_seconds")
        if not 0 <= start < end <= duration + 0.001:
            raise ValueError("文字时间码必须落在视频有效时长内，且 end > start")
        start_ms, end_ms = round(start, 3), round(min(end, duration), 3)
        if start_ms >= end_ms:
            raise ValueError("文字时间码精度为 0.001 秒，结束必须晚于开始")
        cues.append({"role": role, "text": text, "start_seconds": start_ms,
                     "end_seconds": end_ms})
    return cues


def _flash_cues(payload, duration):
    rows = payload.get("transition_cues") or []
    if not isinstance(rows, list) or len(rows) > MAX_OVERLAYS:
        raise ValueError("transition_cues 必须是最多 32 项的数组")
    flashes = []
    metadata = []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("transition_cues 每项必须是对象")
        kind = str(row.get("type") or "")
        at = _time(row.get("time_seconds"), "time_seconds")
        if not 0 <= at < duration:
            raise ValueError("转场时间码必须在视频有效时长内")
        if kind == "flash_cut":
            length = _time(row.get("duration_seconds", 0.08), "duration_seconds")
            if not 0 < length <= 0.25:
                raise ValueError("闪白长度必须在 0 到 0.25 秒之间")
            start_ms, end_ms = round(at, 3), round(min(at + length, duration), 3)
            if start_ms >= end_ms:
                raise ValueError("闪白时间码精度为 0.001 秒，结束必须晚于开始")
            flashes.append({"time_seconds": start_ms,
                            "end_seconds": end_ms})
        else:
            metadata.append({"type": kind, "time_seconds": round(at, 3),
                             "reason": "单源视频不包含可实际拼接的第二片段"})
    # Director's transition list contains no timestamps. Choose exactly one
    # reproducible beat near the middle, and expose that inference in the report.
    if not rows and "flash_cut" in (payload.get("transitions") or []):
        bpm = _time(payload.get("bpm", 120), "bpm")
        if not 40 <= bpm <= 240:
            raise ValueError("bpm 必须在 40–240 之间")
        offset = _time(payload.get("beat_offset_ms", 0), "beat_offset_ms") / 1000
        interval = 60 / bpm
        first = offset % interval
        target = duration / 2
        beat = first + max(0, math.ceil((target - first) / interval)) * interval
        if beat < duration - 0.02:
            flashes.append({"time_seconds": round(beat, 3),
                            "end_seconds": round(min(beat + 0.08, duration), 3),
                            "inferred_from": "bpm_midpoint_beat"})
    return flashes, metadata


def _choose_font(size):
    from PIL import ImageFont
    candidates = [
        Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "msyh.ttc",
        Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "simhei.ttf",
        Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    ]
    for path in candidates:
        if path.is_file():
            return ImageFont.truetype(str(path), size=size)
    return ImageFont.load_default(size=size)


def _text_image(width, height, cue, path):
    from PIL import Image, ImageDraw
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    role = cue["role"]
    size = max(16, round(height * (0.075 if role == "title" else 0.043)))
    text = cue["text"]
    while size > 16:
        font = _choose_font(size)
        bounds = draw.multiline_textbbox((0, 0), text, font=font, spacing=size // 4)
        if bounds[2] - bounds[0] <= width * 0.88 and bounds[3] - bounds[1] <= height * 0.26:
            break
        size -= 2
    font = _choose_font(size)
    bounds = draw.multiline_textbbox((0, 0), text, font=font, spacing=size // 4)
    if bounds[2] - bounds[0] > width * 0.88 or bounds[3] - bounds[1] > height * 0.26:
        raise ValueError("标题/字幕无法在画面安全区域完整排版；请减少文字或手动分行")
    center_y = height * (0.74 if role == "title" else 0.85)
    x = round((width - (bounds[2] - bounds[0])) / 2 - bounds[0])
    y = round(center_y - (bounds[3] - bounds[1]) / 2 - bounds[1])
    draw.multiline_text((x, y), text, font=font, spacing=size // 4,
                        fill=(255, 255, 255, 255), stroke_width=max(1, size // 18),
                        stroke_fill=(0, 0, 0, 230), align="center")
    image.save(path)


def _filtergraph(text_cues, flash_cues):
    parts = ["[0:v]setpts=PTS-STARTPTS,format=yuv420p[v0]"]
    previous = "v0"
    for index, flash in enumerate(flash_cues):
        name = f"f{index}"
        parts.append(f"[{previous}]drawbox=x=0:y=0:w=iw:h=ih:color=white@0.92:t=fill:"
                     f"enable='between(t,{flash['time_seconds']:.3f},{flash['end_seconds']:.3f})'[{name}]")
        previous = name
    for index, cue in enumerate(text_cues):
        name = f"t{index}"
        parts.append(f"[{previous}][{index + 1}:v]overlay=0:0:"
                     f"enable='between(t,{cue['start_seconds']:.3f},{cue['end_seconds']:.3f})':"
                     f"eof_action=pass:format=auto[{name}]")
        previous = name
    parts.append(f"[{previous}]format=yuv420p[vout]")
    return ";".join(parts)


def _safe_prefix(source):
    prefix = re.sub(r'[^A-Za-z0-9_\u4e00-\u9fff-]+', "_", source.stem)
    return (prefix.strip("_ .") or "pv")[:80] + "_post"


class EaglePVPostProductionNode:
    """Optional finishing node for Director PV clean plates."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "post_production_json": ("STRING", {"default": "{}", "multiline": True,
                                                  "dynamicPrompts": False,
                                                  "tooltip": "Director plan.post_production JSON；也可连接原始 plan 并保持此项为 {}。"}),
            },
            "optional": {
                "video": ("VIDEO", {"tooltip": "文件型 ComfyUI 原生 VIDEO；优先于 video_path。内存 VIDEO 暂不支持。"}),
                "video_path": ("STRING", {"default": "", "tooltip": "仅允许 ComfyUI 工作/input/output/temp 中的视频文件。"}),
                "plan": ("H3_CHAIN_PLAN", {"tooltip": "直接连接 H3 导演台原始 plan，读取 plan.post_production。"}),
            },
        }

    RETURN_TYPES = ("VIDEO", "STRING", "STRING")
    RETURN_NAMES = ("finished_video", "finished_path", "render_report_json")
    FUNCTION = "execute"
    CATEGORY = "🦅 Eagle Suite/H3 导演台"
    DESCRIPTION = ("可选独立 PV 后期第一版：保留干净原片，编号输出新 MP4。支持精确标题/字幕时间码"
                   "和 flash_cut 闪白；其他转场/AE 效果仅报告为未渲染元数据。")

    def execute(self, post_production_json="{}", video=None, video_path="", plan=None):
        from .h3_pipeline.media_utils import native_video
        from .h3_pipeline.nodes import _reserve_numbered_video_path

        source = _validated_source(video, video_path)
        payload = _parse_payload(post_production_json, plan)
        ffmpeg = get_cached_ffmpeg()
        if not ffmpeg or not Path(ffmpeg).is_file():
            raise RuntimeError("未找到 ffmpeg；请安装或设置 EAGLE_FORCE_FFMPEG_PATH")
        width, height, duration = _probe_video(source, ffmpeg)
        text_cues = _text_cues(payload, duration)
        if width * height * len(text_cues) > MAX_TEXT_LAYER_PIXELS:
            raise ValueError("文字层总像素量超出 6400 万；请减少字幕项或分辨率")
        flash_cues, metadata = _flash_cues(payload, duration)
        output_dir = _output_directory() / "Eagle_PV_Post"
        output_dir.mkdir(parents=True, exist_ok=True)
        output = None
        try:
            # Encode on the destination filesystem before reserving a public
            # sequence number. Interrupted ffmpeg must not expose a zero-byte
            # numbered VIDEO as a completed export.
            with tempfile.TemporaryDirectory(prefix="eagle_pv_post_", dir=output_dir) as temp:
                rendered = Path(temp) / "rendered.mp4"
                cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(source)]
                for index, cue in enumerate(text_cues):
                    overlay = Path(temp) / f"text_{index}.png"
                    _text_image(width, height, cue, overlay)
                    cmd += ["-loop", "1", "-i", str(overlay)]
                cmd += ["-filter_complex", _filtergraph(text_cues, flash_cues),
                        "-map", "[vout]", "-map", "0:a?", "-t", f"{duration:.6f}",
                        "-c:v", "libx264", "-preset", "medium", "-crf", "18",
                        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
                        "-movflags", "+faststart", str(rendered)]
                result = subprocess.run(cmd, capture_output=True, text=True,
                                        timeout=min(3600, max(120, round(duration * 8))))
                if result.returncode:
                    raise RuntimeError("ffmpeg 后期编码失败: " + result.stderr[-1200:])
                if not rendered.is_file() or rendered.stat().st_size == 0:
                    raise RuntimeError("后期编码输出为空")
                _probe_video(rendered, ffmpeg)
                output = Path(_reserve_numbered_video_path(
                    output_dir, _safe_prefix(source), "mp4"))
                os.replace(rendered, output)
            wrapped = native_video(output)
            if wrapped is None:
                raise RuntimeError("后期输出无法包装为 ComfyUI 原生 VIDEO")
        except Exception:
            if output is not None:
                output.unlink(missing_ok=True)
            raise
        report = {
            "schema": "eagle-character-pv-render-report@1.0",
            "source_path": str(source), "output_path": str(output),
            "source_preserved": True, "duration_seconds": round(duration, 3),
            "rendered_text_overlays": text_cues, "rendered_flash_cues": flash_cues,
            "unrendered_transition_cues": metadata,
            "unrendered_effects": list(payload.get("effects") or []),
            "unrendered_transitions_without_timecode": [
                value for value in (payload.get("transitions") or [])
                if value != "flash_cut"
            ],
            "note": "hard_cut/crossfade 需要多源编辑；AE 级效果与动态排版尚未实现。",
        }
        return wrapped, str(output), json.dumps(report, ensure_ascii=False, indent=2)


NODE_CLASS_MAPPINGS_PV_POST = {"EaglePVPostProductionNode": EaglePVPostProductionNode}
NODE_DISPLAY_NAME_MAPPINGS_PV_POST = {"EaglePVPostProductionNode": "🦅 H3 · PV 独立后期（首版）"}
