# -*- coding: utf-8 -*-
"""
EaglePromptPresets - 提示词预设模板（增强版）
支持 Obsidian 集成、Markdown 格式、自定义路径、动态变量
"""

import asyncio
import base64
import binascii
import asyncio
import hashlib
import json
import uuid
import os
import re
import copy
import io
import shutil
import mimetypes
import tempfile
import threading
import time
from pathlib import Path, PureWindowsPath
from datetime import datetime
from typing import List, Dict, Optional
from urllib.parse import parse_qs, quote, unquote, urlparse, urlunparse

import aiohttp
from aiohttp import web
from PIL import Image, ImageOps

from ..eagle_suite.logger import logger
from ..eagle_suite.route_registry import route

# ─────────────────────────────────────────────────────────
# 配置与路径
# ─────────────────────────────────────────────────────────

BASE_DIR = Path(__file__).parent / "prompts"
BASE_DIR.mkdir(parents=True, exist_ok=True)

PLUGIN_ROOT = Path(__file__).resolve().parents[1]
SKILL_DIR = PLUGIN_ROOT / "eagle_suite" / "skills"
LEGACY_SINGULAR_SKILL_DIR = PLUGIN_ROOT / "eagle_suite" / "Skill"
SKILL_DIR.mkdir(parents=True, exist_ok=True)

CONFIG_FILE = BASE_DIR / "config.json"
USER_TEMPLATES_FILE = BASE_DIR / "user_templates.json"
USER_TEMPLATES_DIR = SKILL_DIR / "user_templates"
USER_TEMPLATES_DIR.mkdir(parents=True, exist_ok=True)
LEGACY_COVERS_DIR = BASE_DIR / "covers"
LEGACY_COVERS_DIR.mkdir(exist_ok=True)


def _default_persistent_data_dir() -> Path:
    """Return update-safe storage for user-authored Prompt Presets data.

    ComfyUI reserves ``user/__*`` directories for internal application data.
    Keeping covers there makes them independent of both custom-node updates and
    the browser-facing user-data endpoint; files are exposed only by the
    validated Prompt Presets cover route below.
    """
    override = str(os.environ.get("EAGLE_SUITE_USER_DATA_DIR") or "").strip()
    if override:
        return Path(override).expanduser().resolve() / "prompt_presets"
    try:
        import folder_paths

        get_system_root = getattr(folder_paths, "get_system_user_directory", None)
        if callable(get_system_root):
            root = get_system_root("eagle_suite")
        else:
            root = Path(folder_paths.get_user_directory()) / "__eagle_suite"
        return Path(root).expanduser().resolve() / "prompt_presets"
    except Exception:
        return Path.home().resolve() / ".comfyui" / "eagle_suite" / "prompt_presets"


PERSISTENT_DATA_DIR = _default_persistent_data_dir()
COVERS_DIR = PERSISTENT_DATA_DIR / "covers"
_WRITE_LOCK = threading.RLock()

_OBSIDIAN_SYNC_LOCK = threading.RLock()
_OBSIDIAN_TEMPLATE_CACHE = {}
_OBSIDIAN_RETRY_AFTER = {}
_OBSIDIAN_INFLIGHT = {}
_OBSIDIAN_SYNC_GENERATION = 0
_OBSIDIAN_SUCCESS_TTL_SECONDS = 15.0
_OBSIDIAN_FAILURE_COOLDOWN_SECONDS = 30.0

_COVER_REFERENCE_PREFIX = "eagle-user://prompt-presets/covers/"
_LEGACY_COVER_REFERENCE_PREFIX = "covers/"
_COVER_MAX_UPLOAD_BYTES = 8 * 1024 * 1024
_COVER_MAX_PIXELS = 24_000_000
_PREVIEW_IMAGE_LIMIT = 12
_COVER_FILENAME_RE = re.compile(r"^cover_[0-9a-f]{32}\.(?:png|jpe?g|webp|gif)$", re.IGNORECASE)


def _atomic_write_text(path: Path, content: str) -> None:
    path = Path(path)
    temp_name = ""
    with _WRITE_LOCK:
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            fd, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_name, path)
        finally:
            if temp_name and os.path.exists(temp_name):
                os.remove(temp_name)


def _atomic_write_json(path: Path, data) -> None:
    _atomic_write_text(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def _atomic_write_bytes(path: Path, content: bytes) -> None:
    path = Path(path)
    temp_name = ""
    with _WRITE_LOCK:
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            fd, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
            with os.fdopen(fd, "wb") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_name, path)
        finally:
            if temp_name and os.path.exists(temp_name):
                os.remove(temp_name)


def _cover_url(reference: str) -> str:
    return "/eaglePromptPresets/cover?path=" + quote(str(reference or ""), safe="")


def _cover_response(reference: str) -> dict:
    return {
        "success": True,
        # ``path`` is retained for older frontends. New code should use cover.
        "path": reference,
        "cover": reference,
        "url": _cover_url(reference),
    }


def _managed_cover_filename(reference: str) -> Optional[str]:
    raw = unquote(str(reference or "").strip()).replace("\\", "/")
    if raw.startswith(_COVER_REFERENCE_PREFIX):
        name = raw[len(_COVER_REFERENCE_PREFIX):]
    elif raw.startswith(_LEGACY_COVER_REFERENCE_PREFIX):
        name = raw[len(_LEGACY_COVER_REFERENCE_PREFIX):]
    else:
        return None
    if "/" in name or not _COVER_FILENAME_RE.fullmatch(name):
        return None
    return name


def _managed_cover_reference(filename: str) -> str:
    if not _COVER_FILENAME_RE.fullmatch(str(filename or "")):
        raise ValueError("封面文件名无效")
    return _COVER_REFERENCE_PREFIX + filename


def _normalized_cover_bytes(content: bytes) -> tuple[bytes, str]:
    if not content:
        raise ValueError("封面文件为空")
    if len(content) > _COVER_MAX_UPLOAD_BYTES:
        raise ValueError("封面不能超过 8 MB")
    try:
        with Image.open(io.BytesIO(content)) as opened:
            opened.load()
            if int(opened.width) * int(opened.height) > _COVER_MAX_PIXELS:
                raise ValueError("封面像素不能超过 2400 万")
            image_format = str(opened.format or "").upper()
            if image_format not in {"PNG", "JPEG", "WEBP", "GIF"}:
                raise ValueError(f"不支持的封面格式: {image_format or 'unknown'}")
            image = ImageOps.exif_transpose(opened).copy()
    except (ValueError, Image.DecompressionBombError):
        raise
    except Exception as error:
        raise ValueError(f"封面不是有效图片: {error}") from error

    output = io.BytesIO()
    # Covers are static thumbnails. Flatten animations and re-encode every
    # upload so trailing data/metadata cannot be served as active content.
    if image_format == "JPEG":
        if image.mode not in {"RGB", "L"}:
            image = image.convert("RGB")
        image.save(output, format="JPEG", quality=92, optimize=True)
        extension = ".jpg"
    elif image_format == "WEBP":
        image.save(output, format="WEBP", quality=92, method=4)
        extension = ".webp"
    elif image_format == "GIF":
        if image.mode not in {"P", "L"}:
            image = image.convert("P", palette=Image.Palette.ADAPTIVE)
        image.save(output, format="GIF", optimize=True)
        extension = ".gif"
    else:
        if image.mode not in {"RGB", "RGBA", "L", "LA", "P"}:
            image = image.convert("RGBA")
        image.save(output, format="PNG", optimize=True)
        extension = ".png"
    return output.getvalue(), extension


def _store_cover_bytes(content: bytes, preferred_filename: str = "") -> str:
    normalized, extension = _normalized_cover_bytes(content)
    preferred = Path(str(preferred_filename or "")).name
    if preferred and _COVER_FILENAME_RE.fullmatch(preferred):
        filename = str(Path(preferred).with_suffix(extension))
    else:
        digest = hashlib.sha256(normalized).hexdigest()[:32]
        filename = f"cover_{digest}{extension}"
    destination = (COVERS_DIR / filename).resolve()
    root = COVERS_DIR.resolve()
    if destination.parent != root:
        raise ValueError("封面保存路径无效")
    if not destination.is_file():
        _atomic_write_bytes(destination, normalized)
    return _managed_cover_reference(filename)


async def _read_json_request(request, label: str):
    """Read a JSON object without depending on the browser's Content-Type header.

    Some ComfyUI frontends/proxies strip the request Content-Type header, while a
    stale cached frontend can issue a POST with no body at all.  aiohttp's
    request.json() turns both cases into an opaque JSONDecodeError/ContentTypeError.
    Return a user-facing validation error instead of escalating them to HTTP 500.
    """
    try:
        raw = await request.text()
    except Exception as error:
        return None, f"{label}请求体读取失败: {error}"
    if not str(raw or "").strip():
        return None, f"{label}请求体为空，请刷新浏览器页面后重试"
    try:
        body = json.loads(raw)
    except (TypeError, ValueError) as error:
        return None, f"{label}请求不是有效 JSON: {error}"
    if not isinstance(body, dict):
        return None, f"{label}请求必须是 JSON 对象"
    return body, None

# 默认配置
DEFAULT_CONFIG = {
    "obsidian": {
        "enabled": False,
        "api_url": "https://127.0.0.1:27124",
        "api_key": "",
        "vault_path": "",
        "prompts_folder": "ComfyUI/Prompts",
        "director_skills_folder": "ComfyUI/DirectorSkills",
        "director_skills_file": "Eagle Director Skills.md"
    },
    "director_skills": {
        "source": "eagle",
        "custom_path": "",
        "filmstrip_megapixels": 1.0
    },
    "local_paths": [str(USER_TEMPLATES_DIR)],
    "auto_sync": True,
    "default_category": "自定义"
}

# 内置模板
PROMPT_TEMPLATES = {
    "图片编辑 (kontext)": [
        {"Label": "移除物体", "Instruction": "remove the {{target}}", "example": "remove the grapes on the left"},
        {"Label": "主体微调", "Instruction": "make the object {{adjustment}}", "example": "make the object head gigantic"},
        {"Label": "替换主体", "Instruction": "turn the object into a {{replacement}}", "example": "turn the object into a mech"},
        {"Label": "添加物件", "Instruction": "give the object a {{item}}", "example": "give the object a hat"},
        {"Label": "更换背景", "Instruction": "Replace the background with a {{scene}}", "example": "Replace the background with a desert"},
        {"Label": "添加文字", "Instruction": 'write the words "{{text}}"', "example": 'write the words "Hello World" in the bottom left'},
        {"Label": "移除水印", "Instruction": "remove the watermark", "example": "remove the watermark"},
        {"Label": "高清修复", "Instruction": "unblur the photo, make it more clear", "example": "unblur the photo"},
    ],
    "风格转换": [
        {"Label": "转动漫风格", "Instruction": "Make this into anime", "example": "Make this into anime"},
        {"Label": "转写实风格", "Instruction": "Make this a real photo", "example": "Make this a real photo"},
        {"Label": "水彩画", "Instruction": "Turn this into a watercolor painting", "example": "Turn this into a watercolor painting"},
        {"Label": "钢笔画", "Instruction": "turn this into a detailed pen and ink sketch", "example": "turn this into a detailed pen and ink sketch"},
        {"Label": "木炭素描", "Instruction": "convert this picture to a charcoal sketch", "example": "convert this picture to a charcoal sketch"},
        {"Label": "黑白漫画", "Instruction": "turn this into a manga panel", "example": "turn this into a manga panel"},
        {"Label": "像素化", "Instruction": "Turn this into pixel art", "example": "Turn this into pixel art"},
        {"Label": "3D化", "Instruction": "turn this into a low poly isometric render", "example": "turn this into a low poly 3d render"},
        {"Label": "吉卜力风格", "Instruction": "This image in the style of Studio Ghibli", "example": "This image in the style of Studio Ghibli"},
        {"Label": "贴纸化", "Instruction": "A sticker of this image", "example": "A sticker of this image"},
    ],
    "镜头/视角": [
        {"Label": "推进镜头", "Instruction": "Zoom in on the object closest to the camera", "example": "Zoom in on the object"},
        {"Label": "拉远镜头", "Instruction": "Zoom out to show the whole scene", "example": "Zoom out to show the whole scene"},
        {"Label": "俯瞰镜头", "Instruction": "show me an aerial view from above", "example": "show me an aerial view from above"},
        {"Label": "无人机视角", "Instruction": "An aerial drone shot of this scene", "example": "An aerial drone shot"},
        {"Label": "侧视图", "Instruction": "Generate a side view of this subject", "example": "Generate a side view"},
        {"Label": "正视图", "Instruction": "Generate a front view of this subject", "example": "Generate a front view"},
    ],
}

# ─────────────────────────────────────────────────────────
# 新增：动态变量提取
# ─────────────────────────────────────────────────────────

def extract_template_variables(template: str) -> List[str]:
    """从模板字符串中提取所有 {{变量名}} 格式的变量（去重保持顺序）"""
    if not template:
        return []
    matches = re.findall(r'\{\{\s*(\w+)\s*\}\}', template)
    seen = set()
    result = []
    for m in matches:
        if m not in seen:
            seen.add(m)
            result.append(m)
    return result

# ─────────────────────────────────────────────────────────
# 工具函数
# ─────────────────────────────────────────────────────────

def load_config() -> dict:
    """加载配置"""
    if CONFIG_FILE.exists():
        try:
            with open(CONFIG_FILE, 'r', encoding='utf-8') as f:
                stored = json.load(f) or {}
                merged = copy.deepcopy(DEFAULT_CONFIG)
                merged.update({key: value for key, value in stored.items() if key not in {"obsidian", "director_skills"}})
                if isinstance(stored.get("obsidian"), dict):
                    merged["obsidian"].update(stored["obsidian"])
                if isinstance(stored.get("director_skills"), dict):
                    merged["director_skills"].update(stored["director_skills"])
                try:
                    merged["director_skills"]["filmstrip_megapixels"] = min(
                        10.0,
                        max(1.0, float(merged["director_skills"].get("filmstrip_megapixels") or 1.0)),
                    )
                except (TypeError, ValueError):
                    merged["director_skills"]["filmstrip_megapixels"] = 1.0
                legacy_template_dirs = {
                    (BASE_DIR / "user_templates").resolve(),
                    (LEGACY_SINGULAR_SKILL_DIR / "user_templates").resolve(),
                }
                normalized_paths = []
                for raw_path in merged.get("local_paths") or []:
                    try:
                        path = Path(str(raw_path)).expanduser().resolve()
                        normalized_paths.append(
                            str(USER_TEMPLATES_DIR) if path in legacy_template_dirs else str(raw_path)
                        )
                    except Exception:
                        normalized_paths.append(str(raw_path))
                merged["local_paths"] = list(dict.fromkeys(normalized_paths))
                return merged
        except Exception as e:
            logger.error(f"加载配置失败: {e}")
    return copy.deepcopy(DEFAULT_CONFIG)


def save_config(config: dict):
    """保存配置"""
    try:
        config = copy.deepcopy(config or {})
        director_settings = config.setdefault("director_skills", {})
        try:
            director_settings["filmstrip_megapixels"] = min(
                10.0, max(1.0, float(director_settings.get("filmstrip_megapixels") or 1.0))
            )
        except (TypeError, ValueError):
            director_settings["filmstrip_megapixels"] = 1.0
        _atomic_write_json(CONFIG_FILE, config)
        _clear_obsidian_sync_state()
    except Exception as e:
        logger.error(f"保存配置失败: {e}")
        raise


def _markdown_front_matter(content: str):
    """读取文件级 YAML 风格元数据；仅支持本节点需要的简单键值和数组。"""
    metadata = {}
    body = str(content or "")
    match = re.match(r'^\ufeff?\s*---\s*\r?\n(.*?)\r?\n---\s*(?:\r?\n|$)', body, re.DOTALL)
    if not match:
        return metadata, body

    for line in match.group(1).splitlines():
        if ':' not in line or line.lstrip().startswith('#'):
            continue
        key, value = line.split(':', 1)
        key = key.strip().lower()
        value = value.strip()
        if value.startswith('[') and value.endswith(']'):
            try:
                parsed_value = json.loads(value)
                value = parsed_value if isinstance(parsed_value, list) else value
            except (TypeError, ValueError):
                value = [item.strip().strip('"\'') for item in value[1:-1].split(',') if item.strip()]
        metadata[key] = value
    return metadata, body[match.end():]


def _markdown_template_id(filename: str, label: str, instruction: str, section: str = "") -> str:
    stable_key = f"{filename}:{section}:{label}:{instruction}"
    return 'markdown-' + uuid.uuid5(uuid.NAMESPACE_URL, stable_key).hex


def _markdown_field(section_body: str, heading: str) -> str:
    pattern = rf'(?ms)^###\s*{re.escape(heading)}\s*$\r?\n(.*?)(?=^###\s+|\Z)'
    match = re.search(pattern, section_body)
    return match.group(1).strip() if match else ""


def _normalize_loaded_cover(reference: str, source_file: str = "") -> str:
    """Make file-relative Markdown/JSON cover references browser-resolvable."""
    raw = str(reference or "").strip()
    if not raw:
        return ""
    if raw.startswith((_COVER_REFERENCE_PREFIX, _LEGACY_COVER_REFERENCE_PREFIX)):
        return raw
    parsed = urlparse(raw)
    if parsed.scheme.lower() in {"http", "https", "data", "blob"}:
        return raw
    try:
        resolved = _allowed_cover_path(raw, source_file=source_file)
    except NameError:
        # This helper is invoked after module initialization in normal use. The
        # fallback keeps direct parser calls safe during unusual import hooks.
        resolved = None
    return str(resolved) if resolved else raw


def _preview_image_sources(template: Dict, strict: bool = False) -> List[str]:
    """Return canonical ordered previews, falling back to legacy ``cover``."""
    template = template if isinstance(template, dict) else {}
    has_preview_images = "preview_images" in template
    raw_images = template.get("preview_images", []) if has_preview_images else [template.get("cover", "")]
    if isinstance(raw_images, str):
        candidate = raw_images.strip()
        if candidate.startswith("[") and candidate.endswith("]"):
            try:
                decoded = json.loads(candidate)
                raw_images = decoded if isinstance(decoded, list) else [candidate]
            except (TypeError, ValueError):
                raw_images = [candidate]
        else:
            raw_images = [candidate] if candidate else []
    elif not isinstance(raw_images, (list, tuple)):
        if strict and raw_images not in (None, ""):
            raise ValueError("预览效果素材必须是路径或 URL 列表")
        raw_images = []

    result = []
    seen = set()
    for value in raw_images:
        if strict and not isinstance(value, str):
            raise ValueError("预览效果素材必须是路径或 URL 字符串")
        reference = str(value or "").strip()
        if not reference or reference in seen:
            continue
        seen.add(reference)
        if len(result) >= _PREVIEW_IMAGE_LIMIT:
            if strict:
                raise ValueError(f"预览效果素材最多 {_PREVIEW_IMAGE_LIMIT} 张")
            break
        result.append(reference)
    return result


def _normalize_loaded_preview_images(template: Dict, source_file: str = "") -> Dict:
    """Normalize all preview references while preserving old single-cover data."""
    normalized = []
    seen = set()
    for reference in _preview_image_sources(template):
        value = _normalize_loaded_cover(reference, source_file)
        if not value or value in seen:
            continue
        seen.add(value)
        normalized.append(value)
    template["preview_images"] = normalized
    template["cover"] = normalized[0] if normalized else ""
    return template


def _persist_template_preview_images(
    template: Dict,
    source_file: str = "",
    allow_external: bool = False,
) -> Dict:
    """Persist every preview image and keep ``cover`` as the first-image alias."""
    persisted = []
    seen = set()
    for reference in _preview_image_sources(template, strict=True):
        value = _persist_cover_source(
            reference,
            source_file=source_file,
            allow_external=allow_external,
        )
        if not value or value in seen:
            continue
        seen.add(value)
        persisted.append(value)
    template["preview_images"] = persisted
    template["cover"] = persisted[0] if persisted else ""
    return template


def parse_markdown_templates(content: str, filename: str, source: str = "local") -> List[Dict]:
    """解析单模板或多模板 Markdown。

    多模板格式使用二级标题作为模板名，并在其下使用三级“指令/示例”标题。
    普通知识库 Markdown 没有“指令”段时不会被误判为模板。
    """
    try:
        metadata, body = _markdown_front_matter(content)
        default_category = str(metadata.get('category') or '自定义')
        default_tags = metadata.get('tags', [])
        if isinstance(default_tags, str):
            default_tags = [item.strip() for item in default_tags.split(',') if item.strip()]
        default_media = {"cover": metadata.get('cover') or ''}
        if 'preview_images' in metadata:
            default_media["preview_images"] = metadata.get('preview_images') or []
        _normalize_loaded_preview_images(default_media, filename)
        default_cover = default_media["cover"]
        default_preview_images = default_media["preview_images"]
        results = []

        sections = list(re.finditer(r'(?ms)^##\s+([^\r\n]+?)\s*$\r?\n(.*?)(?=^##\s+|\Z)', body))
        document_id = str(metadata.get('id') or '').strip()
        for index, section_match in enumerate(sections):
            label = section_match.group(1).strip()
            section_body = section_match.group(2)
            instruction = _markdown_field(section_body, '指令')
            if not instruction:
                continue
            example = _markdown_field(section_body, '示例')
            section_id = (
                f"{document_id}:{index}"
                if document_id
                else _markdown_template_id(filename, label, instruction, str(index))
            )
            results.append({
                "id": section_id,
                "Label": label,
                "Instruction": instruction,
                "example": example,
                "category": default_category,
                "tags": list(default_tags),
                "cover": default_cover,
                "preview_images": list(default_preview_images),
                "source": source,
                "file_path": filename,
                "section_index": index,
            })

        if results:
            return results

        instruction_match = re.search(r'(?ms)^##\s*指令\s*$\r?\n(.*?)(?=^##\s+|\Z)', body)
        if not instruction_match:
            # 有明确 label/type 的文档可把正文作为单模板；普通 Obsidian 文档则忽略。
            doc_type = str(metadata.get('type') or '').lower()
            if not metadata.get('label') and doc_type not in {'prompt', 'template', 'prompt-template'}:
                return []
            instruction = body.strip()
        else:
            instruction = instruction_match.group(1).strip()

        if not instruction:
            return []
        example_match = re.search(r'(?ms)^##\s*示例\s*$\r?\n(.*?)(?=^##\s+|\Z)', body)
        example = example_match.group(1).strip() if example_match else ""
        label = str(metadata.get('label') or Path(filename).stem)
        return [{
            "id": str(metadata.get('id') or _markdown_template_id(filename, label, instruction)),
            "Label": label,
            "Instruction": instruction,
            "example": example,
            "category": default_category,
            "tags": list(default_tags),
            "cover": default_cover,
            "preview_images": list(default_preview_images),
            "source": source,
            "file_path": filename,
        }]
    except Exception as e:
        logger.error(f"解析 Markdown 失败 ({filename}): {e}")
        return []


def parse_markdown_template(content: str, filename: str) -> Optional[Dict]:
    """兼容旧调用：返回文档中的第一个模板。"""
    templates = parse_markdown_templates(content, filename)
    return templates[0] if templates else None


def template_to_markdown(template: Dict) -> str:
    """将模板转换为 Markdown 格式"""
    tags_str = json.dumps(template.get('tags', []))
    preview_images = _preview_image_sources(template)
    preview_images_str = json.dumps(preview_images, ensure_ascii=False)
    primary_cover = preview_images[0] if preview_images else ""

    return f"""---
id: {template.get('id', '')}
label: {template.get('Label', '')}
category: {template.get('category', '自定义')}
tags: {tags_str}
cover: {primary_cover}
preview_images: {preview_images_str}
---

## 指令
{template.get('Instruction', '')}

## 示例
{template.get('example', '')}
"""


def load_local_templates(paths: List[str]) -> List[Dict]:
    """从本地路径加载模板"""
    templates = []

    if USER_TEMPLATES_FILE.exists():
        try:
            with open(USER_TEMPLATES_FILE, 'r', encoding='utf-8') as f:
                stored = json.load(f)
            if isinstance(stored, list):
                for item in stored:
                    if isinstance(item, dict):
                        normalized = dict(item)
                        normalized['source'] = 'user'
                        _normalize_loaded_preview_images(
                            normalized, normalized.get('file_path', '')
                        )
                        templates.append(normalized)
        except Exception as e:
            logger.error(f"加载用户模板文件失败 ({USER_TEMPLATES_FILE}): {e}")

    scanned_paths = set()
    for path_str in list(paths or []) + [str(USER_TEMPLATES_DIR)]:
        path = Path(path_str)
        if not _is_allowed_prompt_path(path):
            logger.warning(f"已拒绝未登记的提示词目录: {path}")
            continue
        if not path.exists():
            logger.warning(f"路径不存在: {path}")
            continue
        try:
            path_key = str(path.resolve()).lower()
        except Exception:
            path_key = str(path).lower()
        if path_key in scanned_paths:
            continue
        scanned_paths.add(path_key)

        # Scanned files are source documents and therefore read-only. Templates
        # saved/imported through the UI live in USER_TEMPLATES_FILE and are the
        # only individually deletable entries. This prevents deleting one H2
        # template from accidentally deleting a multi-template Markdown file.
        source = 'local'

        for file_path in path.glob('**/*'):
            if file_path.is_file():
                try:
                    if file_path.resolve() == USER_TEMPLATES_FILE.resolve():
                        continue
                    if file_path.suffix.lower() == '.json':
                        with open(file_path, 'r', encoding='utf-8') as f:
                            data = json.load(f)
                            entries = data if isinstance(data, list) else [data]
                            for entry in entries:
                                if isinstance(entry, dict):
                                    item = dict(entry)
                                    item['source'] = source
                                    item['file_path'] = str(file_path)
                                    _normalize_loaded_preview_images(item, str(file_path))
                                    templates.append(item)

                    elif file_path.suffix.lower() in ['.md', '.markdown']:
                        with open(file_path, 'r', encoding='utf-8') as f:
                            content = f.read()
                            parsed = parse_markdown_templates(content, str(file_path), source=source)
                            for template in parsed:
                                template['file_path'] = str(file_path)
                                templates.append(template)

                except Exception as e:
                    logger.error(f"加载文件失败 ({file_path}): {e}")

    return templates


def _prompt_roots() -> List[Path]:
    values = [str(USER_TEMPLATES_DIR)]
    values.extend(filter(None, os.environ.get("EAGLE_PROMPT_ROOTS", "").split(os.pathsep)))
    roots = []
    for value in values:
        try:
            root = Path(value).expanduser().resolve()
            if root.is_dir():
                roots.append(root)
        except OSError:
            pass
    return roots


def _is_allowed_prompt_path(path: Path) -> bool:
    try:
        resolved = path.expanduser().resolve()
        return any(resolved == root or root in resolved.parents for root in _prompt_roots())
    except OSError:
        return False


def _resolve_obsidian_local_dir(obsidian: dict) -> Optional[Path]:
    """兼容"Vault 根目录 + 相对目录"以及直接填写 Windows 提示词目录。"""
    folder_raw = str(obsidian.get("prompts_folder") or "").strip()
    vault_raw = str(obsidian.get("vault_path") or "").strip()
    if folder_raw:
        folder_path = Path(folder_raw).expanduser()
        if folder_path.is_absolute() or folder_path.drive:
            if folder_path.is_absolute() and folder_path.is_dir() and _is_allowed_prompt_path(folder_path):
                return folder_path.resolve()
            return None
    if vault_raw:
        vault_path = Path(vault_raw).expanduser()
        if vault_path.is_dir() and _is_allowed_prompt_path(vault_path):
            resolved_vault = vault_path.resolve()
            if folder_raw:
                relative = Path(folder_raw.replace("/", os.sep))
                if relative.drive or relative.is_absolute() or ".." in relative.parts:
                    return None
                candidate = (resolved_vault / relative).resolve()
                if (
                    candidate.is_dir()
                    and (candidate == resolved_vault or resolved_vault in candidate.parents)
                    and _is_allowed_prompt_path(candidate)
                ):
                    return candidate
                # An explicitly configured subdirectory is authoritative. Do
                # not silently scan the entire Vault when it is missing.
                return None
            return resolved_vault
    return None


def _load_obsidian_local_templates(obsidian: dict, directory: Optional[Path] = None) -> List[Dict]:
    directory = directory or _resolve_obsidian_local_dir(obsidian)
    if not directory:
        return []
    directory = directory.resolve()
    templates = []
    for file_path in directory.glob("**/*"):
        if not file_path.is_file() or file_path.suffix.lower() not in {".md", ".markdown", ".json"}:
            continue
        try:
            resolved_file = file_path.resolve()
            if directory not in resolved_file.parents:
                logger.warning(f"跳过 Obsidian 目录外的链接文件: {file_path}")
                continue
            file_path = resolved_file
            if file_path.suffix.lower() == ".json":
                data = json.loads(file_path.read_text(encoding="utf-8"))
                entries = data if isinstance(data, list) else [data]
                for entry in entries:
                    if isinstance(entry, dict):
                        item = dict(entry)
                        item["source"] = "obsidian"
                        item["file_path"] = str(file_path)
                        _normalize_loaded_preview_images(item, str(file_path))
                        templates.append(item)
            else:
                items = parse_markdown_templates(
                    file_path.read_text(encoding="utf-8"), str(file_path), source="obsidian"
                )
                for item in items:
                    item["source"] = "obsidian"
                    item["file_path"] = str(file_path)
                    templates.append(item)
        except Exception as error:
            logger.warning(f"读取 Obsidian 本地模板失败 ({file_path}): {error}")
    return templates


def _clear_obsidian_sync_state() -> None:
    """Forget short-lived Obsidian results after settings change/manual recovery."""
    global _OBSIDIAN_SYNC_GENERATION
    with _OBSIDIAN_SYNC_LOCK:
        _OBSIDIAN_SYNC_GENERATION += 1
        _OBSIDIAN_TEMPLATE_CACHE.clear()
        _OBSIDIAN_RETRY_AFTER.clear()
        # Do not cancel requests that already have callers waiting on them, but
        # detach them so a manual refresh can start immediately. Their captured
        # generation prevents stale results from repopulating this state.
        _OBSIDIAN_INFLIGHT.clear()


def _obsidian_now() -> float:
    return time.monotonic()


def _obsidian_api_candidates(api_url: str, include_alternate: bool = False) -> List[str]:
    raw = str(api_url or "").strip().rstrip("/")
    if not raw:
        return []
    try:
        parsed = urlparse(raw if "://" in raw else "https://" + raw)
        hostname = (parsed.hostname or "").lower()
        port = parsed.port
    except ValueError:
        return []
    allowed_hosts = {"127.0.0.1", "localhost", "::1"}
    allowed_hosts.update(filter(None, os.environ.get("EAGLE_OBSIDIAN_HOSTS", "").lower().split(",")))
    if (
        parsed.scheme not in {"http", "https"}
        or hostname not in allowed_hosts
        or parsed.username
        or parsed.password
    ):
        return []
    normalized = parsed._replace(query="", fragment="")
    candidates = [urlunparse(normalized).rstrip("/")]

    # Local REST API defaults to HTTPS/27124 and HTTP/27123. Automatic sync
    # respects the configured URL; only the explicit connection test probes
    # the paired endpoint. Changing only the scheme while keeping 27124 was
    # the source of misleading HTTP 502 warnings.
    if include_alternate and hostname in {"127.0.0.1", "localhost", "::1"}:
        alternate_scheme = None
        alternate_port = None
        if parsed.scheme == "https" and port == 27124:
            alternate_scheme, alternate_port = "http", 27123
        elif parsed.scheme == "http" and port == 27123:
            alternate_scheme, alternate_port = "https", 27124
        if alternate_scheme:
            host_part = f"[{hostname}]" if ":" in hostname else hostname
            alternate = normalized._replace(
                scheme=alternate_scheme,
                netloc=f"{host_part}:{alternate_port}",
            )
            alternate_url = urlunparse(alternate).rstrip("/")
            if alternate_url not in candidates:
                candidates.append(alternate_url)
    return candidates


def _obsidian_credential_scope(api_url: str):
    scopes = set()
    for candidate in _obsidian_api_candidates(api_url, include_alternate=True):
        try:
            parsed = urlparse(candidate)
            hostname = (parsed.hostname or "").lower()
            host_scope = "loopback" if hostname in {"127.0.0.1", "localhost", "::1"} else hostname
            scopes.add((host_scope, parsed.scheme, parsed.port, parsed.path.rstrip("/")))
        except ValueError:
            continue
    return scopes


def _obsidian_request_options(api_url: str) -> dict:
    """Accept Local REST API's self-signed cert only on the loopback interface."""
    parsed = urlparse(str(api_url or ""))
    if parsed.scheme == "https" and (parsed.hostname or "").lower() in {
        "127.0.0.1", "localhost", "::1"
    }:
        return {"ssl": False}
    return {}


def _obsidian_sync_key(obsidian: dict) -> str:
    api_key_digest = hashlib.sha256(str(obsidian.get("api_key") or "").encode("utf-8")).hexdigest()
    raw = "\0".join([
        str(obsidian.get("api_url") or "").strip().rstrip("/"),
        str(obsidian.get("prompts_folder") or "").strip().strip("/\\"),
        api_key_digest,
    ])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _normalize_obsidian_relative_path(value: str) -> str:
    source = str(value or "").strip().replace("\\", "/")
    windows_path = PureWindowsPath(source)
    if source.startswith("/") or windows_path.drive or windows_path.root:
        return ""
    raw = source.rstrip("/")
    parts = [part for part in raw.split("/") if part and part != "."]
    if not raw or ".." in parts:
        return ""
    return "/".join(parts)


async def _fetch_obsidian_api_templates(obsidian: dict):
    templates = []
    api_key = obsidian.get("api_key", "")
    folder = _normalize_obsidian_relative_path(obsidian.get("prompts_folder"))
    if not folder:
        return False, [], "API 模式需要填写安全的 Vault 内相对目录"

    candidates = _obsidian_api_candidates(obsidian.get("api_url", ""))
    if not candidates:
        return False, [], "API 地址为空、不安全或格式无效"

    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    failures = []
    timeout = aiohttp.ClientTimeout(total=6)
    try:
        async with aiohttp.ClientSession() as session:
            for api_url in candidates:
                try:
                    request_options = _obsidian_request_options(api_url)
                    async with session.get(
                        f"{api_url}/vault/{quote(folder, safe='/')}/",
                        headers=headers,
                        timeout=timeout,
                        **request_options,
                    ) as resp:
                        if resp.status != 200:
                            failures.append(f"{api_url} 返回 HTTP {resp.status}")
                            continue
                        files = await resp.json()

                    file_failures = []
                    for file_name in files.get("files", []):
                        relative_file = _normalize_obsidian_relative_path(file_name)
                        if not relative_file.lower().endswith((".md", ".markdown")):
                            continue
                        file_path = f"{folder}/{relative_file}".strip("/")
                        async with session.get(
                            f"{api_url}/vault/{quote(file_path, safe='/')}",
                            headers=headers,
                            timeout=timeout,
                            **request_options,
                        ) as file_resp:
                            if file_resp.status != 200:
                                file_failures.append(f"{file_path} 返回 HTTP {file_resp.status}")
                                continue
                            parsed = parse_markdown_templates(
                                await file_resp.text(), file_path, source="obsidian"
                            )
                            for template in parsed:
                                template["source"] = "obsidian"
                                template["file_path"] = file_path
                                templates.append(template)
                    if file_failures:
                        return False, [], "；".join(file_failures)
                    return True, templates, ""
                except (aiohttp.ClientError, asyncio.TimeoutError) as error:
                    failures.append(f"连接 {api_url} 失败: {error}")
                except Exception as error:
                    failures.append(f"读取 {api_url} 失败: {error}")
    except Exception as error:
        failures.append(f"创建 Obsidian API 会话失败: {error}")
    return False, [], "；".join(failures) or "Obsidian API 未响应"


async def _sync_obsidian_api_templates(
    obsidian: dict, cache_key: str, generation: int
) -> List[Dict]:
    success, templates, failure = await _fetch_obsidian_api_templates(obsidian)
    now = _obsidian_now()
    with _OBSIDIAN_SYNC_LOCK:
        state_is_current = generation == _OBSIDIAN_SYNC_GENERATION
        if state_is_current:
            if success:
                _OBSIDIAN_TEMPLATE_CACHE[cache_key] = (
                    now + _OBSIDIAN_SUCCESS_TTL_SECONDS,
                    copy.deepcopy(templates),
                )
                _OBSIDIAN_RETRY_AFTER.pop(cache_key, None)
            else:
                _OBSIDIAN_RETRY_AFTER[cache_key] = now + _OBSIDIAN_FAILURE_COOLDOWN_SECONDS
        stale_templates = copy.deepcopy(
            (_OBSIDIAN_TEMPLATE_CACHE.get(cache_key) or (0, []))[1]
        )
    if not success and state_is_current:
        logger.warning(
            f"Obsidian 自动同步暂不可用（{failure}）；"
            f"{int(_OBSIDIAN_FAILURE_COOLDOWN_SECONDS)} 秒内不再自动重试"
        )
    return templates if success else stale_templates


def _release_obsidian_inflight(cache_key: str, completed_task) -> None:
    with _OBSIDIAN_SYNC_LOCK:
        if _OBSIDIAN_INFLIGHT.get(cache_key) is completed_task:
            _OBSIDIAN_INFLIGHT.pop(cache_key, None)


async def load_obsidian_templates(config: dict, force: bool = False) -> List[Dict]:
    """从 Obsidian Vault 加载模板。"""
    obsidian = config.get("obsidian") or {}
    if not obsidian.get("enabled"):
        return []
    if not force and not config.get("auto_sync", True):
        return []

    local_dir = _resolve_obsidian_local_dir(obsidian)
    if local_dir is not None:
        # A valid empty directory is still an authoritative local source and
        # must not unexpectedly fall through to the REST API.
        return _load_obsidian_local_templates(obsidian, local_dir)

    cache_key = _obsidian_sync_key(obsidian)
    now = _obsidian_now()
    with _OBSIDIAN_SYNC_LOCK:
        cached = _OBSIDIAN_TEMPLATE_CACHE.get(cache_key)
        if not force and cached and cached[0] > now:
            return copy.deepcopy(cached[1])
        if not force and _OBSIDIAN_RETRY_AFTER.get(cache_key, 0) > now:
            return copy.deepcopy(cached[1]) if cached else []

        task = _OBSIDIAN_INFLIGHT.get(cache_key)
        created_task = task is None or task.done()
        if created_task:
            generation = _OBSIDIAN_SYNC_GENERATION
            task = asyncio.get_running_loop().create_task(
                _sync_obsidian_api_templates(obsidian, cache_key, generation)
            )
            _OBSIDIAN_INFLIGHT[cache_key] = task
            task.add_done_callback(
                lambda completed, key=cache_key: _release_obsidian_inflight(key, completed)
            )

    return copy.deepcopy(await asyncio.shield(task))


def merge_templates(built_in: dict, local: List[Dict], obsidian: List[Dict]) -> dict:
    """合并所有来源的模板"""
    result = {}

    for category, items in built_in.items():
        result[category] = []
        for index, item in enumerate(items):
            stable_key = f"{category}:{item.get('Label', '')}:{index}"
            result[category].append({
                **item,
                'source': 'built-in',
                'category': category,
                'id': 'builtin-' + uuid.uuid5(uuid.NAMESPACE_URL, stable_key).hex,
            })

    seen_ids = set()
    for template in local + obsidian:
        category = template.get('category', '自定义')
        if category not in result:
            result[category] = []
        normalized = dict(template)
        normalized['category'] = category
        normalized['source'] = normalized.get('source') or 'user'
        if not normalized.get('id'):
            raw_key = f"{normalized.get('file_path', '')}:{normalized.get('Label', '')}:{normalized.get('Instruction', '')}"
            normalized['id'] = 'local-' + uuid.uuid5(uuid.NAMESPACE_URL, raw_key).hex
        if normalized['id'] in seen_ids:
            continue
        seen_ids.add(normalized['id'])
        result[category].append(normalized)

    return result


# ─────────────────────────────────────────────────────────
# 路由
# ─────────────────────────────────────────────────────────

@route("GET", "/eaglePromptPresets/search_template")
async def search_template(request):
    """返回合并后的模板集合；筛选与搜索由前端本地完成。"""
    try:
        keyword = request.query.get("keyword", "").strip()
        category = request.query.get("category", "")

        config = load_config()
        local_templates = load_local_templates(config['local_paths'])
        force_refresh = request.query.get("refresh", "") == "1"
        obsidian_templates = await load_obsidian_templates(config, force=force_refresh)
        all_templates = merge_templates(PROMPT_TEMPLATES, local_templates, obsidian_templates)
        categories = list(all_templates.keys())

        if category and category in all_templates:
            items = all_templates[category]
        else:
            items = []
            for cat_items in all_templates.values():
                items.extend(cat_items)

        if keyword:
            kw = keyword.lower()
            items = [
                d for d in items
                if kw in d.get('Label', '').lower()
                or kw in d.get('Instruction', '').lower()
                or kw in d.get('example', '').lower()
            ]

        total = len(items)

        return web.json_response({
            "success": True,
            "data": {
                "list_data": items,
                "total_count": total,
                "categories": categories,
            }
        })

    except Exception as e:
        logger.error(f"search_template 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("POST", "/eaglePromptPresets/save_template")
async def save_template(request):
    """保存模板"""
    try:
        body = await request.json()
        template = body.get("template")
        save_format = body.get("format", "json")

        if not template:
            return web.json_response({"success": False, "error": "缺少模板数据"}, status=400)

        if not template.get("id"):
            template["id"] = str(uuid.uuid4())

        if template.get("source") in {"built-in", "obsidian"}:
            template["id"] = str(uuid.uuid4())
        template["source"] = "user"

        try:
            _persist_template_preview_images(
                template,
                source_file=template.get("file_path", ""),
                # Remote previews remain explicit external references. The
                # backend never fetches them, avoiding an SSRF surface.
                allow_external=True,
            )
        except ValueError as error:
            return web.json_response({"success": False, "error": str(error)}, status=400)

        template["created_at"] = template.get("created_at", datetime.now().isoformat())
        template["updated_at"] = datetime.now().isoformat()

        if save_format == "markdown":
            label = str(template.get("Label") or "template").strip()
            safe_label = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', '_', label)
            safe_label = safe_label.strip(" ._")[:80] or "template"
            filename = f"{safe_label.replace(' ', '_')}_{template['id'][:8]}.md"
            file_path = (USER_TEMPLATES_DIR / filename).resolve()
            if USER_TEMPLATES_DIR.resolve() not in file_path.parents:
                return web.json_response(
                    {"success": False, "error": "模板文件名无效"}, status=400
                )

            _atomic_write_text(file_path, template_to_markdown(template))

            template['file_path'] = str(file_path)

        else:
            templates = []
            if USER_TEMPLATES_FILE.exists():
                with open(USER_TEMPLATES_FILE, 'r', encoding='utf-8') as f:
                    templates = json.load(f)

            found = False
            for i, t in enumerate(templates):
                if t.get("id") == template["id"]:
                    templates[i] = template
                    found = True
                    break

            if not found:
                templates.append(template)

            _atomic_write_json(USER_TEMPLATES_FILE, templates)

        return web.json_response({"success": True, "data": template})

    except Exception as e:
        logger.error(f"save_template 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("DELETE", "/eaglePromptPresets/delete_template")
async def delete_template(request):
    """删除模板"""
    try:
        template_id = request.query.get("id")

        deleted = False
        if USER_TEMPLATES_FILE.exists():
            with open(USER_TEMPLATES_FILE, 'r', encoding='utf-8') as f:
                templates = json.load(f)

            original_count = len(templates)
            templates = [t for t in templates if t.get("id") != template_id]

            if len(templates) < original_count:
                _atomic_write_json(USER_TEMPLATES_FILE, templates)
                deleted = True

        if deleted:
            return web.json_response({"success": True})
        else:
            return web.json_response({"success": False, "error": "模板未找到"}, status=404)

    except Exception as e:
        logger.error(f"delete_template 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("POST", "/eaglePromptPresets/import_file")
async def import_file(request):
    """导入模板文件"""
    try:
        reader = await request.multipart()
        field = await reader.next()

        if not field:
            return web.json_response({"success": False, "error": "没有文件"}, status=400)

        content = await field.read(decode=False)
        if len(content) > 4 * 1024 * 1024:
            return web.json_response({"success": False, "error": "导入文件不能超过 4 MiB"}, status=413)
        file_ext = field.filename.split('.')[-1].lower()

        templates = []

        if file_ext == 'json':
            data = json.loads(content.decode('utf-8'))
            if isinstance(data, list):
                templates = data
            elif isinstance(data, dict):
                templates = [data]

        elif file_ext in ['md', 'markdown']:
            content_str = content.decode('utf-8')
            templates = parse_markdown_templates(content_str, field.filename, source='user')

        elif file_ext == 'txt':
            lines = content.decode('utf-8').strip().split('\n')
            for line in lines:
                if line.strip():
                    templates.append({
                        "Label": line.strip()[:50],
                        "Instruction": line.strip(),
                        "example": "",
                        "source": "imported"
                    })

        existing = []
        if USER_TEMPLATES_FILE.exists():
            with open(USER_TEMPLATES_FILE, 'r', encoding='utf-8') as f:
                existing = json.load(f)

        for t in templates:
            if not t.get("id"):
                t["id"] = str(uuid.uuid4())
            try:
                _persist_template_preview_images(
                    t,
                    source_file=t.get("file_path", ""),
                    allow_external=True,
                )
            except ValueError as error:
                return web.json_response({"success": False, "error": str(error)}, status=400)
            t["created_at"] = datetime.now().isoformat()
            # 导入内容保存为用户模板副本，因此可独立编辑和删除，不反向改写源文档。
            t["source"] = "user"
            t.pop("file_path", None)
            t.pop("section_index", None)

        existing.extend(templates)

        _atomic_write_json(USER_TEMPLATES_FILE, existing)

        return web.json_response({"success": True, "imported_count": len(templates)})

    except Exception as e:
        logger.error(f"import_file 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("GET", "/eaglePromptPresets/config/read")
async def get_config(request):
    """获取配置"""
    try:
        config = load_config()
        safe_config = copy.deepcopy(config)
        if safe_config['obsidian']['api_key']:
            safe_config['obsidian']['api_key'] = '***'

        return web.json_response({"success": True, "data": safe_config}, headers={"Cache-Control": "no-store"})
    except Exception as e:
        logger.error(f"get_config 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


async def update_config(request):
    """更新配置"""
    try:
        body, request_error = await _read_json_request(request, "保存设置")
        if request_error:
            logger.warning(request_error)
            return web.json_response({"success": False, "error": request_error}, status=400)

        # 兼容当前 {config: {...}} 与旧版直接发送配置对象两种格式。
        new_config = body.get("config") if "config" in body else body

        current_config = load_config()
        if not isinstance(new_config, dict):
            return web.json_response({"success": False, "error": "配置结构无效"}, status=400)

        # 旧版面板可能只提交部分字段；与当前配置深度合并，避免清空新增设置。
        merged_config = copy.deepcopy(current_config)
        merged_config.update({
            key: value for key, value in new_config.items()
            if key not in {"obsidian", "director_skills"}
        })
        for section in ("obsidian", "director_skills"):
            incoming = new_config.get(section)
            if incoming is not None and not isinstance(incoming, dict):
                return web.json_response({"success": False, "error": f"配置项 {section} 结构无效"}, status=400)
            if isinstance(incoming, dict):
                merged_config.setdefault(section, {}).update(incoming)
        if merged_config['obsidian'].get('api_key') == '***':
            merged_config['obsidian']['api_key'] = current_config['obsidian']['api_key']

        save_config(merged_config)

        safe_config = copy.deepcopy(merged_config)
        if safe_config.get("obsidian", {}).get("api_key"):
            safe_config["obsidian"]["api_key"] = "***"
        return web.json_response({"success": True, "data": safe_config})
    except Exception as e:
        logger.error(f"update_config 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("GET", "/eaglePromptPresets/config")
@route("POST", "/eaglePromptPresets/config")
async def prompt_presets_config(request):
    # Keep one handler on the legacy URL, including on hosts dispatching by path.
    if request.method == "POST":
        return await update_config(request)
    return await get_config(request)


@route("POST", "/eaglePromptPresets/test_obsidian")
async def test_obsidian(request):
    """测试 Obsidian 连接"""
    try:
        body, request_error = await _read_json_request(request, "测试 Obsidian")
        if request_error:
            return web.json_response({"success": False, "error": request_error}, status=400)
        obsidian = {
            "api_url": body.get("api_url", ""),
            "api_key": body.get("api_key", ""),
            "vault_path": body.get("vault_path", ""),
            "prompts_folder": body.get("prompts_folder", ""),
        }
        local_dir = _resolve_obsidian_local_dir(obsidian)
        if local_dir:
            count = sum(1 for item in local_dir.glob("**/*") if item.is_file() and item.suffix.lower() in {'.md', '.markdown', '.json'})
            return web.json_response({
                "success": True,
                "mode": "local",
                "message": f"本地目录可读：{local_dir}（{count} 个模板文件）",
            })

        api_key = obsidian["api_key"]
        if api_key == "***":
            saved_obsidian = load_config().get("obsidian") or {}
            submitted_scope = _obsidian_credential_scope(obsidian["api_url"])
            saved_scope = _obsidian_credential_scope(saved_obsidian.get("api_url", ""))
            if not submitted_scope or not submitted_scope.intersection(saved_scope):
                return web.json_response({
                    "success": False,
                    "error": "API 地址已改变，请重新输入 API Key 后再测试",
                }, status=400)
            api_key = str(saved_obsidian.get("api_key") or "")

        headers = {}
        if api_key:
            headers['Authorization'] = f'Bearer {api_key}'

        attempts = []
        timeout = aiohttp.ClientTimeout(total=4)
        async with aiohttp.ClientSession() as session:
            for api_url in _obsidian_api_candidates(obsidian["api_url"], include_alternate=True):
                try:
                    async with session.get(
                        f"{api_url}/",
                        headers=headers,
                        timeout=timeout,
                        **_obsidian_request_options(api_url),
                    ) as resp:
                        response_text = await resp.text()
                        body_preview = response_text[:120].replace("\n", " ")
                        attempts.append(f"{api_url} → HTTP {resp.status}")
                        if 200 <= resp.status < 300:
                            try:
                                response_data = json.loads(response_text)
                            except (TypeError, ValueError):
                                response_data = None
                            if isinstance(response_data, dict) and response_data.get("authenticated") is False:
                                return web.json_response({
                                    "success": False,
                                    "error": "API 已响应但鉴权失败，请检查 API Key",
                                    "attempts": attempts,
                                })
                            if not isinstance(response_data, dict) or response_data.get("authenticated") is not True:
                                return web.json_response({
                                    "success": False,
                                    "error": "地址已响应，但不是可识别的 Obsidian Local REST API",
                                    "attempts": attempts,
                                })
                            _clear_obsidian_sync_state()
                            return web.json_response({
                                "success": True,
                                "mode": "api",
                                "api_url": api_url,
                                "message": f"Local REST API 连接成功：{api_url}",
                            })
                        if resp.status in {401, 403}:
                            return web.json_response({
                                "success": False,
                                "error": f"API 已响应但鉴权失败（HTTP {resp.status}），请检查 API Key",
                                "attempts": attempts,
                            })
                        if body_preview:
                            attempts[-1] += f" · {body_preview}"
                except Exception as error:
                    attempts.append(f"{api_url} → {type(error).__name__}: {error}")
        return web.json_response({
            "success": False,
            "error": "；".join(attempts) or "没有可测试的 API 地址",
            "hint": "27124 常用于 HTTPS。也可填写本地 Vault/提示词目录，绕过 REST API。",
        })

    except aiohttp.ClientError as e:
        return web.json_response({"success": False, "error": f"连接失败: {str(e)}"})
    except Exception as e:
        logger.error(f"test_obsidian 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


def _cover_roots() -> List[Path]:
    roots = [COVERS_DIR, LEGACY_COVERS_DIR, BASE_DIR, SKILL_DIR]
    config = load_config()
    for raw_root in config.get("local_paths", []):
        try:
            root = Path(str(raw_root)).expanduser()
            if root.is_dir():
                roots.append(root.resolve())
        except (OSError, ValueError):
            continue
    obsidian_root = _resolve_obsidian_local_dir(config.get("obsidian", {}))
    if obsidian_root:
        roots.append(obsidian_root)
    result = []
    for root in roots:
        try:
            resolved = Path(root).expanduser().resolve()
            if resolved not in result:
                result.append(resolved)
        except (OSError, ValueError):
            continue
    return result


def _path_is_within(path: Path, roots: List[Path]) -> bool:
    return any(path == root or root in path.parents for root in roots)


def _file_uri_path(raw: str) -> Optional[Path]:
    parsed = urlparse(raw)
    if parsed.scheme.lower() != "file" or parsed.username or parsed.password:
        return None
    value = unquote(parsed.path or "")
    if parsed.netloc and parsed.netloc.lower() not in {"", "localhost"}:
        # UNC is allowed only when that exact share is also an approved root.
        value = f"//{parsed.netloc}{value}"
    if os.name == "nt" and re.match(r"^/[A-Za-z]:/", value):
        value = value[1:]
    return Path(value)


def _migrate_legacy_cover(filename: str) -> Optional[Path]:
    legacy = (LEGACY_COVERS_DIR / filename).resolve()
    legacy_root = LEGACY_COVERS_DIR.resolve()
    if legacy.parent != legacy_root or not legacy.is_file():
        return None
    try:
        reference = _store_cover_bytes(legacy.read_bytes(), preferred_filename=filename)
        migrated_name = _managed_cover_filename(reference)
        migrated = (COVERS_DIR / str(migrated_name or "")).resolve()
        if migrated.parent == COVERS_DIR.resolve() and migrated.is_file():
            return migrated
    except Exception as error:
        # Read compatibility remains available even if the persistent location
        # is temporarily unwritable.
        logger.warning(f"迁移旧封面失败 ({legacy}): {error}")
    return legacy


def _allowed_cover_path(raw_path: str, source_file: str = "") -> Optional[Path]:
    """Resolve a cover only inside approved roots; migrate legacy covers lazily."""
    try:
        raw = unquote(str(raw_path or "").strip())
        if not raw or "\x00" in raw or len(raw) > 4096:
            return None
        normalized_raw = raw.replace("\\", "/")
        if any(part == ".." for part in normalized_raw.split("/")):
            return None

        if raw.startswith("/eaglePromptPresets/cover"):
            nested = parse_qs(urlparse(raw).query).get("path", [""])[0]
            return _allowed_cover_path(nested, source_file=source_file)

        filename = _managed_cover_filename(raw)
        if filename:
            persistent = (COVERS_DIR / filename).resolve()
            if persistent.parent == COVERS_DIR.resolve() and persistent.is_file():
                return persistent
            return _migrate_legacy_cover(filename)
        if normalized_raw.startswith((_COVER_REFERENCE_PREFIX, _LEGACY_COVER_REFERENCE_PREFIX)):
            # A malformed managed reference must not fall back to generic local
            # path resolution (for example ``covers/../secret.png``).
            return None

        parsed = urlparse(raw)
        if parsed.scheme.lower() in {"http", "https", "data", "blob"}:
            return None
        file_uri = _file_uri_path(raw) if parsed.scheme.lower() == "file" else None
        raw_candidate = file_uri or Path(raw).expanduser()
        if raw_candidate.is_absolute():
            candidates = [raw_candidate.resolve()]
        else:
            candidates = []
            if source_file:
                source = Path(str(source_file)).expanduser().resolve()
                candidates.append((source.parent / raw_candidate).resolve())
            candidates.extend([
                (BASE_DIR / raw_candidate).resolve(),
                (SKILL_DIR / raw_candidate).resolve(),
            ])

        roots = _cover_roots()
        for candidate in candidates:
            # Path.resolve() above follows symlinks before containment testing.
            if candidate.is_file() and _path_is_within(candidate, roots):
                return candidate
    except (OSError, RuntimeError, ValueError):
        pass
    return None


def _decode_cover_data_url(source: str) -> Optional[bytes]:
    match = re.fullmatch(
        r"data:image/(?:png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)",
        str(source or ""),
        flags=re.IGNORECASE,
    )
    if not match:
        return None
    payload = re.sub(r"\s+", "", match.group(1))
    if len(payload) > ((_COVER_MAX_UPLOAD_BYTES + 2) // 3) * 4 + 8:
        raise ValueError("封面不能超过 8 MB")
    try:
        return base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError("封面 data URL 无效") from error


def _persist_cover_source(source: str, source_file: str = "", allow_external: bool = False) -> str:
    raw = str(source or "").strip()
    if not raw:
        return ""
    if len(raw) > 12 * 1024 * 1024:
        raise ValueError("封面引用过长")

    parsed = urlparse(raw)
    if parsed.scheme.lower() in {"http", "https"}:
        if parsed.username or parsed.password or not parsed.hostname:
            raise ValueError("封面 URL 无效")
        if allow_external:
            return raw
        raise ValueError("为避免服务器端请求风险，请先下载网络图片后使用“选择封面”上传")
    if parsed.scheme.lower() == "blob":
        raise ValueError("blob 封面只在当前页面有效，请使用“选择封面”上传")
    if parsed.scheme.lower() == "data":
        content = _decode_cover_data_url(raw)
        if content is None:
            raise ValueError("仅支持 base64 编码的 PNG/JPG/WebP/GIF data URL")
        return _store_cover_bytes(content)

    path = _allowed_cover_path(raw, source_file=source_file)
    if path is None:
        raise ValueError("封面路径不存在或不在已登记的提示词目录中")
    filename = _managed_cover_filename(raw)
    if filename and path.parent == COVERS_DIR.resolve():
        return _managed_cover_reference(path.name)
    return _store_cover_bytes(path.read_bytes(), preferred_filename=filename or "")


@route("POST", "/eaglePromptPresets/upload_cover")
async def upload_template_cover(request):
    """上传模板封面"""
    try:
        reader = await request.multipart()
        field = await reader.next()
        if field is None or field.name != "file":
            return web.json_response({"success": False, "error": "缺少封面文件"}, status=400)
        content = await field.read(decode=False)
        if not content:
            return web.json_response({"success": False, "error": "封面文件为空"}, status=400)
        if len(content) > _COVER_MAX_UPLOAD_BYTES:
            return web.json_response({"success": False, "error": "封面不能超过 8 MB"}, status=413)

        reference = _store_cover_bytes(content)
        return web.json_response(_cover_response(reference))
    except ValueError as error:
        logger.warning(f"upload_template_cover 已拒绝: {error}")
        return web.json_response({"success": False, "error": str(error)}, status=415)
    except Exception as error:
        logger.error(f"upload_template_cover 错误: {error}")
        return web.json_response({"success": False, "error": str(error)}, status=400)


@route("POST", "/eaglePromptPresets/import_cover")
async def import_template_cover(request):
    """Copy a registered local cover or data URL into update-safe storage."""
    body, request_error = await _read_json_request(request, "导入封面")
    if request_error:
        return web.json_response({"success": False, "error": request_error}, status=400)
    try:
        reference = _persist_cover_source(
            body.get("source", ""),
            source_file=body.get("source_file", ""),
            allow_external=False,
        )
        if not reference:
            raise ValueError("封面来源为空")
        return web.json_response(_cover_response(reference))
    except ValueError as error:
        return web.json_response({"success": False, "error": str(error)}, status=400)
    except Exception as error:
        logger.error(f"import_template_cover 错误: {error}")
        return web.json_response({"success": False, "error": str(error)}, status=500)


@route("GET", "/eaglePromptPresets/cover")
async def get_template_cover(request):
    """获取模板封面"""
    path = _allowed_cover_path(request.query.get("path", ""))
    if not path:
        return web.Response(
            status=404,
            text="cover not found or outside configured template paths",
            headers={"Cache-Control": "no-store"},
        )
    content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    if not content_type.startswith("image/"):
        return web.Response(
            status=415,
            text="cover must be an image",
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )
    return web.FileResponse(path, headers={
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
    })


@route("POST", "/eaglePromptPresets/export")
async def export_templates(request):
    """导出模板"""
    try:
        body = await request.json()
        template_ids = body.get("template_ids", [])
        export_format = body.get("format", "json")

        config = load_config()
        local_templates = load_local_templates(config['local_paths'])

        if template_ids:
            templates = [t for t in local_templates if t.get('id') in template_ids]
        else:
            templates = local_templates

        if export_format == "markdown":
            content = "\n\n---\n\n".join([template_to_markdown(t) for t in templates])
            return web.Response(
                text=content,
                content_type="text/markdown",
                headers={"Content-Disposition": f'attachment; filename="prompts_export.md"'}
            )

        elif export_format == "txt":
            lines = [t.get('Instruction', '') for t in templates]
            content = "\n".join(lines)
            return web.Response(
                text=content,
                content_type="text/plain",
                headers={"Content-Disposition": f'attachment; filename="prompts_export.txt"'}
            )

        else:
            content = json.dumps(templates, ensure_ascii=False, indent=2)
            return web.Response(
                text=content,
                content_type="application/json",
                headers={"Content-Disposition": f'attachment; filename="prompts_export.json"'}
            )

    except Exception as e:
        logger.error(f"export_templates 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


# ─────────────────────────────────────────────────────────
# 导演技能管理
# ─────────────────────────────────────────────────────────

# 导演技能、素材胶片与 Markdown 用户模板统一归档在 eagle_suite/skills 下。
DIRECTOR_SKILLS_DEFAULT_DIR = SKILL_DIR
DIRECTOR_SKILLS_DEFAULT_DIR.mkdir(parents=True, exist_ok=True)
DIRECTOR_SKILLS_FILE = DIRECTOR_SKILLS_DEFAULT_DIR / "director_skills.json"
FILMSTRIP_DIR = DIRECTOR_SKILLS_DEFAULT_DIR / "filmstrip"
FILMSTRIP_DIR.mkdir(exist_ok=True)

# MiniMax publishes the portable skill and both guides in the same upstream directory.
_OFFICIAL_H3_SKILL_ID = "official-minimax-h3-prompt-writing"
_OFFICIAL_H3_COMMIT = "a107547fa669c509b8e6363fe18378d46ab3066c"
_OFFICIAL_H3_CONTENTS_API = "https://api.github.com/repos/MiniMax-AI/MiniMax-H3/contents/skills/h3-prompt-writing/"
_OFFICIAL_H3_FILES = {
    "SKILL.md": (2623, "a7000443588ca3f145e3b3fd8900f14e0325dc460bd811268fac89a9dc8e56d0"),
    "references/base-en.txt": (15773, "2cfebc096a6e08370f288d468d90b60f7f9bcb938f94bf090816e910e48e75fc"),
    "references/ref-en.txt": (23553, "1e574f356716ad55612247ffb7bbccbcdb484ad96599d63c7dca1af186b1fab7"),
}

# 旧 prompts 路径仅作为一次性兼容迁移来源，不再作为运行时存储。
LEGACY_PROMPTS_SKILLS_DIR = BASE_DIR / "director_skills"
LEGACY_PROMPTS_SKILLS_FILE = LEGACY_PROMPTS_SKILLS_DIR / "skills.json"
LEGACY_PROMPTS_USER_TEMPLATES_DIR = BASE_DIR / "user_templates"
LEGACY_DIRECTOR_SKILLS_FILE = BASE_DIR / "director_skills.json"
LEGACY_FILMSTRIP_DIRS = [
    LEGACY_SINGULAR_SKILL_DIR / "filmstrip",
    LEGACY_PROMPTS_SKILLS_DIR / "filmstrip",
    BASE_DIR / "filmstrip",
]


def _director_skill_source(config: Optional[dict] = None) -> str:
    value = str(((config or load_config()).get("director_skills") or {}).get("source") or "eagle").lower()
    return value if value in {"eagle", "obsidian", "custom"} else "eagle"


def resolve_director_skills_file(config: Optional[dict] = None):
    """解析用户选择的 JSON 技能源；未设置时始终使用 Eagle 节点技能库。"""
    cfg = config or load_config()
    if _director_skill_source(cfg) == "custom":
        raw = str((cfg.get("director_skills") or {}).get("custom_path") or "").strip()
        if raw:
            target = Path(raw).expanduser()
            if target.suffix.lower() != ".json":
                target = target / "director_skills.json"
            return target.resolve()
    return DIRECTOR_SKILLS_FILE


def director_skill_storage_status(config: Optional[dict] = None) -> Dict:
    """返回技能库真实读写位置；配置无效时明确说明为何回退到 Eagle。"""
    return _read_director_skill_library(config)[1]


def _load_skill_json(path: Path) -> Dict:
    if not path:
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if isinstance(data, list):
            return {str(item.get("id") or uuid.uuid4()): item for item in data if isinstance(item, dict)}
        return data if isinstance(data, dict) else {}
    except FileNotFoundError:
        return {}
    except Exception as error:
        logger.warning(f"读取导演技能文件失败 ({path}): {error}")
        return {}


def _legacy_director_skill_files(config: Optional[dict] = None) -> List[Path]:
    cfg = config or load_config()
    candidates = [
        LEGACY_SINGULAR_SKILL_DIR / "director_skills.json",
        LEGACY_PROMPTS_SKILLS_FILE,
        LEGACY_PROMPTS_USER_TEMPLATES_DIR / "EagleSuite" / "director_skills.json",
        LEGACY_DIRECTOR_SKILLS_FILE,
    ]
    for raw in (cfg.get("local_paths") or []):
        value = str(raw or "").strip()
        if value:
            candidates.append(Path(value).expanduser() / "EagleSuite" / "director_skills.json")
    unique = []
    seen = set()
    for item in candidates:
        key = str(item.resolve())
        if key not in seen:
            seen.add(key)
            unique.append(item)
    return unique


def _director_skill_updated_at(skill: Dict) -> float:
    raw = str((skill or {}).get("updated_at") or (skill or {}).get("created_at") or "").strip()
    if not raw:
        return 0.0
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        pass
    for fmt in ("%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(raw, fmt).timestamp()
        except (TypeError, ValueError):
            continue
    return 0.0


def _merge_director_skill_sources(sources: List[Dict]) -> Dict:
    """按技能名称去重并保留最新版，同时合并同名条目的素材引用。"""
    selected = {}
    order = []
    for source in sources:
        for skill_id, raw_skill in (source or {}).items():
            if not isinstance(raw_skill, dict):
                continue
            skill = copy.deepcopy(raw_skill)
            skill_id = str(skill.get("id") or skill_id or uuid.uuid4())
            skill["id"] = skill_id
            name = str(skill.get("name") or "").strip().casefold()
            key = f"name:{name}" if name else f"id:{skill_id}"
            current = selected.get(key)
            if current is None:
                order.append(key)
                selected[key] = (skill_id, skill)
                continue

            current_id, current_skill = current
            merged_filmstrip = list(dict.fromkeys(
                list(current_skill.get("filmstrip") or []) + list(skill.get("filmstrip") or [])
            ))
            if _director_skill_updated_at(skill) > _director_skill_updated_at(current_skill):
                skill["filmstrip"] = merged_filmstrip
                selected[key] = (skill_id, skill)
            else:
                current_skill["filmstrip"] = merged_filmstrip
                selected[key] = (current_id, current_skill)
    return {selected[key][0]: selected[key][1] for key in order}


def _read_director_skill_library(config: Optional[dict] = None) -> tuple[Dict, Dict]:
    """Read local skill data and report the same location for edits."""
    config = config or load_config()
    configured = _director_skill_source(config)
    effective = configured
    target = DIRECTOR_SKILLS_FILE.resolve()
    fallback_reason = ""
    skills = None

    if configured == "obsidian":
        try:
            markdown_file = _director_obsidian_file(config)
            if markdown_file is None:
                fallback_reason = "Obsidian Vault 路径为空、无效或技能目录越界"
            else:
                markdown = markdown_file.read_text(encoding="utf-8-sig")
                incoming = _director_skills_from_markdown(markdown)
                # Deleting the last skill from a valid library is intentional.
                explicit_empty = re.search(r"(?m)^eagle_schema: eagle-director-skills/v2\s*$", markdown) and not re.search(
                    r"<!--\s*eagle-skill:(?:start|end)\b", markdown, re.IGNORECASE
                )
                if incoming or explicit_empty:
                    eagle = _load_skill_json(DIRECTOR_SKILLS_FILE) if incoming else {}
                    for skill_id, skill in incoming.items():
                        original = eagle.get(skill_id)
                        filmstrip = original.get("filmstrip") if isinstance(original, dict) else None
                        skill.setdefault("filmstrip", list(filmstrip) if isinstance(filmstrip, list) else [])
                    target, skills = markdown_file, incoming
                else:
                    fallback_reason = "Obsidian 文件中没有有效的导演技能"
        except FileNotFoundError:
            fallback_reason = "Obsidian 导演技能文件不存在"
        except (OSError, ValueError, TypeError, RuntimeError) as error:
            logger.warning(f"读取 Obsidian 导演技能失败: {error}")
            fallback_reason = "Obsidian 导演技能文件无法读取"
        if fallback_reason:
            effective = "eagle"
    elif configured == "custom":
        if str((config.get("director_skills") or {}).get("custom_path") or "").strip():
            target = resolve_director_skills_file(config)
        else:
            effective = "eagle"
            fallback_reason = "自定义技能库路径为空"

    if skills is None:
        skills = _load_skill_json(target)
    return skills, {
        "source": configured,
        "configured_source": configured,
        "effective_source": effective,
        "storage_path": str(target),
        "storage_exists": target.is_file(),
        "storage_writable": os.access(str(target.parent), os.W_OK),
        "fallback_reason": fallback_reason,
    }


def load_director_skills() -> Dict:
    """加载所有导演技能"""
    return _read_director_skill_library()[0]


def save_director_skills(skills: Dict, storage: Optional[dict] = None):
    """保存导演技能"""
    try:
        storage = storage if storage is not None else director_skill_storage_status()
        path = Path(storage["storage_path"])
        if storage["effective_source"] == "obsidian":
            _atomic_write_text(path, _director_skills_to_markdown(skills))
        else:
            _atomic_write_json(path, skills)
    except Exception as e:
        logger.error(f"保存导演技能失败: {e}")
        raise


def _director_obsidian_file(config: dict) -> Optional[Path]:
    """Resolve the local Obsidian Markdown library used by Director Skills."""
    obsidian = (config or {}).get("obsidian") or {}
    vault_raw = str(obsidian.get("vault_path") or "").strip()
    if not vault_raw:
        return None
    vault = Path(vault_raw).expanduser().resolve()
    if not vault.is_dir():
        return None
    folder = str(obsidian.get("director_skills_folder") or "ComfyUI/DirectorSkills").strip().strip("/\\")
    filename = Path(str(obsidian.get("director_skills_file") or "Eagle Director Skills.md")).name
    target_dir = (vault / folder).resolve() if folder else vault
    if target_dir != vault and vault not in target_dir.parents:
        return None
    return target_dir / filename


def _director_skills_to_markdown(skills: Dict) -> str:
    """Store many skills in one Obsidian-friendly Markdown document."""
    today = datetime.now().date().isoformat()
    created_candidates = []
    for skill in skills.values():
        raw_created = str((skill or {}).get("created_at") or "").strip()
        match = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})", raw_created)
        if match:
            created_candidates.append(
                f"{int(match.group(1)):04d}-{int(match.group(2)):02d}-{int(match.group(3)):02d}"
            )
    created_date = min(created_candidates) if created_candidates else today
    blocks = [
        "---",
        "title: Eagle Director Skills",
        "type: director-skill-library",
        "aliases:",
        "  - Eagle 导演技能库",
        "tags:",
        "  - ComfyUI/DirectorSkills",
        "  - AI视频/MiniMax-H3",
        f"created: {created_date}",
        f"updated: {today}",
        "eagle_schema: eagle-director-skills/v2",
        "eagle_version: 2",
        "---",
        "",
        "# Eagle Director Skills",
        "",
        "> [!abstract] 用途",
        "> 此文件由 ComfyUI Eagle Suite 管理。每个技能区块均可在 Obsidian 中编辑，并可由节点无损回读。",
        "",
        "## 技能库",
        "",
    ]
    for skill in skills.values():
        heading = re.sub(r"[\r\n#]+", " ", str(skill.get("name") or "未命名技能")).strip()
        content = str(skill.get("content") or "").strip()
        # The vault standard permits one H1 per note. Skill fragments are nested
        # below an H3 entry, so H1-H3 supplied by users are demoted to H4-H6.
        content = re.sub(
            r"(?m)^(#{1,3})(\s+)",
            lambda match: "#" * min(6, len(match.group(1)) + 3) + match.group(2),
            content,
        )
        metadata = {key: value for key, value in skill.items() if key != "content"}
        metadata.update({
            "id": str(skill.get("id") or uuid.uuid4()),
            "name": str(skill.get("name") or "未命名技能"),
            "category": str(skill.get("category") or "custom"),
            "tasks": list(skill.get("tasks") or []),
            "tags": list(skill.get("tags") or []),
            "filmstrip": list(skill.get("filmstrip") or []),
        })
        blocks.extend([
            f"### {heading or '未命名技能'}",
            "",
            "<!-- eagle-skill:start -->",
            "```eagle-skill-meta",
            json.dumps(metadata, ensure_ascii=False),
            "```",
            "",
            content,
            "",
            "<!-- eagle-skill:end -->",
            "",
        ])
    return "\n".join(blocks).rstrip() + "\n"


def _director_skills_from_markdown(text: str) -> Dict:
    """Read skill blocks written by _director_skills_to_markdown."""
    result = {}
    pattern = re.compile(
        r"<!--\s*eagle-skill:start\s*-->\s*"
        r"```eagle-skill-meta\s*\r?\n(.*?)\r?\n```\s*"
        r"(.*?)\s*<!--\s*eagle-skill:end\s*-->",
        re.DOTALL | re.IGNORECASE,
    )
    for meta_raw, content in pattern.findall(str(text or "")):
        try:
            metadata = json.loads(meta_raw.strip())
        except Exception:
            continue
        if not isinstance(metadata, dict):
            continue
        skill_id = str(metadata.get("id") or uuid.uuid4())
        result[skill_id] = {
            **metadata,
            "id": skill_id,
            "name": str(metadata.get("name") or "未命名技能"),
            "category": str(metadata.get("category") or "custom"),
            "tasks": list(metadata.get("tasks") or []),
            "tags": list(metadata.get("tags") or []),
            "content": content.strip(),
            "updated_at": metadata.get("updated_at") or datetime.now().isoformat(),
        }
    return result


def _ensure_default_skill():
    """首次使用时创建一个默认导演技能，避免空库报错。"""
    default_skill = {
        "id": str(uuid.uuid4()),
        "name": "默认导演技能 / Default Director Skill",
        "content": (
            "# 导演技能模板\n\n"
            "## 世界观与风格\n\n"
            "- 视觉基调：cinematic, high detail\n"
            "- 运镜偏好：stable camera, medium shot\n"
            "- 声音氛围：immersive ambient\n\n"
            "## 使用方式\n\n"
            "在此编辑可复用的导演上下文，连接到 H3 导演台的 `director_skill` 端口即可注入生成。"
        ),
        "filmstrip": [],
        "updated_at": datetime.now().isoformat(),
        "created_at": datetime.now().isoformat(),
    }
    save_director_skills({default_skill["id"]: default_skill})


def _ensure_professional_director_pack():
    """Seed a composable director pack once, without overwriting user skills."""
    skills = load_director_skills()
    if any(str(skill_id).startswith("pro-v1-") for skill_id in skills):
        return

    now = datetime.now().isoformat()
    pack = [
        {
            "id": "pro-v1-story-architecture",
            "name": "故事节拍与场面调度",
            "category": "narrative",
            "tasks": ["script", "shots", "dialogue"],
            "tags": ["beat", "blocking", "continuity", "setup-payoff"],
            "content": """# 故事节拍与场面调度

## 目标
- 每场必须有明确的欲望、阻力、转折和新的局面，避免镜头只做画面罗列。
- 用动作和空间关系表达人物权力变化；台词只承担画面无法表达的信息。
- 建立 setup → development → payoff，结尾保留动作、视线或声音钩子供下一场承接。

## 输出纪律
- 先确定场景的 dramatic question，再设计主镜头、覆盖镜头和反应镜头。
- 每次切镜必须回答：信息改变、情绪改变、视点改变或节奏改变。
- 保持人物轴线、屏幕方向、道具位置、服装和光线连续性。""",
        },
        {
            "id": "pro-v1-shot-language",
            "name": "景别、构图与视点语言",
            "category": "shot_language",
            "tasks": ["shots"],
            "tags": ["framing", "composition", "pov", "coverage"],
            "content": """# 景别、构图与视点语言

- Extreme wide / wide：建立地理、规模、孤独或压迫；主体必须有清晰的空间关系。
- Full / medium：呈现行为、调度和人物关系；优先保证动作可读。
- Close-up / extreme close-up：只在信息或情绪达到临界点时使用，明确眼神、呼吸或关键物件。
- OTS、POV、two-shot、profile、insert、reaction shot 应服务视点和关系，不把景别当随机装饰。
- 写明主体位置、前中后景、焦点转移、镜头高度、俯仰角和画面方向；避免连续镜头无动机跳轴。""",
        },
        {
            "id": "pro-v1-camera-motion",
            "name": "专业运镜与镜头动机",
            "category": "camera_motion",
            "tasks": ["shots"],
            "tags": ["push", "pull", "pan", "tilt", "tracking", "orbit"],
            "content": """# 专业运镜与镜头动机

## 运动词典
- slow push-in：压缩注意力、逼近领悟或威胁；以人物反应为落点。
- pull-out / dolly-out：揭示处境、疏离或失去控制；结束时必须出现新空间信息。
- pan / tilt：跟随视线、揭示信息或连接两个主体；注明起点、触发点、终点。
- tracking / leading / trailing：伴随行动建立速度与空间；保持主体运动方向连续。
- orbit / arc：关系逆转、眩晕或英雄化；限制角度并给出前景参照，避免无意义环绕。
- crane / boom / drone：规模揭示或段落收束；说明升降速度和最终构图。
- handheld：只用于主观不稳、纪录感或冲突升级；注明震动幅度。
- rack focus / parallax：在同镜头内转移叙事权重。

## 约束
每个运动都写成：镜头装置 + 方向/路径 + 速度曲线 + 触发动作 + 结束构图 + 叙事目的。静止镜头也是主动选择。""",
        },
        {
            "id": "pro-v1-transitions",
            "name": "转场、连续性与叙事桥接",
            "category": "transition",
            "tasks": ["script", "shots"],
            "tags": ["match-cut", "j-cut", "l-cut", "whip-pan", "motif"],
            "content": """# 转场、连续性与叙事桥接

- cut on action：在动作峰值切换景别，前后动作姿态与方向匹配。
- eyeline / POV cut：先给视线，再给所见；反打保持轴线和视线高度。
- match cut：用形状、色彩、动作、构图或语义呼应连接时空。
- J-cut：下一场声音先入，制造期待或反讽；L-cut：上一场声音延续，保留情绪余波。
- whip-pan / foreground wipe：只在速度、方向和遮挡物可匹配时使用。
- dissolve / time-lapse / montage：表达时间、省略过程或记忆，不替代缺失的戏剧转折。
- hard cut / smash cut：用强烈反差制造笑点、惊吓或观点碰撞。

为每场结尾给出 `transition_out`，下一场给出 `transition_in`，二者须共享声音、动作、视线、色彩或图形中的至少一个桥接元素。""",
        },
        {
            "id": "pro-v1-rhythm",
            "name": "节奏、时长与蒙太奇",
            "category": "rhythm",
            "tasks": ["script", "shots"],
            "tags": ["pacing", "montage", "duration", "contrast"],
            "content": """# 节奏、时长与蒙太奇

- 镜头时长由信息读取时间和情绪停留时间决定；建立镜头较长，动作节点可缩短，关键反应需留余量。
- 用长短、动静、远近、明暗、响静形成节奏对比，避免所有镜头同速同长。
- 蒙太奇必须有清楚的组织原则：时间推进、空间并行、动作升级、视觉押韵或因果链。
- 高潮前减少解释并加速动作切分；高潮落点后保留一个反应或环境镜头让信息沉淀。
- H3 分镜必须给出可执行的 `estSeconds`，总时长与场景预算一致。""",
        },
        {
            "id": "pro-v1-sound-dialogue",
            "name": "台词、表演与声音叙事",
            "category": "performance_sound",
            "tasks": ["script", "dialogue", "shots"],
            "tags": ["dialogue", "performance", "soundscape", "j-cut", "l-cut"],
            "content": """# 台词、表演与声音叙事

- 台词要可表演、可呼吸、带潜台词；控制句长，避免角色说出已经看见的画面。
- 每句台词附带动作或反应语境，但不把情绪写成空泛形容词。
- 设计环境底噪、同步动作声、关键音效、画外声和非叙事音乐的层级。
- 用声音先行、声音延续、突然静默和声画对位承担转场及悬念。
- 对白场优先建立 master、双人、OTS、单人和反应镜头的覆盖关系，确保剪辑连续。""",
        },
    ]
    for item in pack:
        item["filmstrip"] = []
        item["created_at"] = now
        item["updated_at"] = now
        skills[item["id"]] = item
    save_director_skills(skills)


def _migrate_director_skills_storage():
    """把旧 Skill/prompts 技能与素材非覆盖迁移到 eagle_suite/skills。"""
    try:
        migrated = False
        current_skills = _load_skill_json(DIRECTOR_SKILLS_FILE)
        sources = [current_skills] + [
            _load_skill_json(path) for path in _legacy_director_skill_files() if path.is_file()
        ]
        merged_skills = _merge_director_skill_sources(sources)
        if merged_skills != current_skills or (merged_skills and not DIRECTOR_SKILLS_FILE.exists()):
            DIRECTOR_SKILLS_FILE.parent.mkdir(parents=True, exist_ok=True)
            DIRECTOR_SKILLS_FILE.write_text(
                json.dumps(merged_skills, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            logger.info(
                f"导演技能已统一迁移到 {DIRECTOR_SKILLS_FILE}，"
                f"合并前 {sum(len(source) for source in sources)} 项，去重后 {len(merged_skills)} 项"
            )
            migrated = True

        # 迁移素材胶片图片
        for legacy_filmstrip_dir in LEGACY_FILMSTRIP_DIRS:
            if not legacy_filmstrip_dir.exists() or not legacy_filmstrip_dir.is_dir():
                continue
            moved_images = 0
            for img in legacy_filmstrip_dir.iterdir():
                if img.is_file():
                    target = FILMSTRIP_DIR / img.name
                    if not target.exists():
                        shutil.copy2(str(img), str(target))
                        moved_images += 1
            if moved_images:
                logger.info(
                    f"已迁移 {moved_images} 张素材胶片: {legacy_filmstrip_dir} -> {FILMSTRIP_DIR}"
                )
                migrated = True

        # 新库为空时自动创建默认技能，保证首次加载有内容。
        if not resolve_director_skills_file().exists():
            _ensure_default_skill()
            migrated = True

        _ensure_professional_director_pack()

        if migrated:
            logger.info("导演技能库初始化/迁移完成")
    except Exception as e:
        logger.error(f"导演技能库迁移失败: {e}")


# 模块加载时执行一次性迁移与初始化
_migrate_director_skills_storage()


def _official_h3_cache_directory() -> Path:
    return PERSISTENT_DATA_DIR / "official_skills" / "h3-prompt-writing" / _OFFICIAL_H3_COMMIT


def _decode_official_h3_document(filename: str, raw: bytes) -> str:
    size, sha256 = _OFFICIAL_H3_FILES[filename]
    if len(raw) != size or hashlib.sha256(raw).hexdigest() != sha256:
        raise ValueError(f"{filename} 未通过完整性校验")
    return raw.decode("utf-8")


def _load_official_h3_documents() -> Dict[str, str]:
    directory = _official_h3_cache_directory()
    try:
        documents = {}
        for filename, (size, _) in _OFFICIAL_H3_FILES.items():
            with (directory / filename).open("rb") as handle:
                documents[filename] = _decode_official_h3_document(filename, handle.read(size + 1))
        return documents
    except (OSError, ValueError):
        return {}


def _official_h3_skill(documents: Dict[str, str]) -> Dict:
    content = ""
    runtime_content = ""
    if documents:
        skill = documents["SKILL.md"]
        references = "\n\n".join(
            f"## `{filename}`\n\n{document}"
            for filename, document in documents.items()
            if filename != "SKILL.md"
        )
        content = f"{skill}\n\n{references}"
        # The director uses standalone `---` to delimit task-scoped skills.
        skill_body = re.sub(r"\A---\r?\n.*?\r?\n---\r?\n", "", skill, count=1, flags=re.DOTALL)
        runtime_content = re.sub(r"(?m)^[ \t]*---[ \t]*\r?$", "***", f"{skill_body}\n\n{references}").strip()

    return {
        "id": _OFFICIAL_H3_SKILL_ID,
        "name": "MiniMax H3 官方提示词 Skill",
        "category": "h3_prompt_writing",
        "tasks": ["shots"],
        "tags": ["MiniMax", "H3", "T2VA", "I2VA", "FL2VA", "L2VA", "Ref2VA"],
        "filmstrip": [],
        "read_only": True,
        "available": bool(documents),
        "source_commit": _OFFICIAL_H3_COMMIT,
        "source_url": f"https://github.com/MiniMax-AI/MiniMax-H3/tree/{_OFFICIAL_H3_COMMIT}/skills/h3-prompt-writing",
        "license_url": "https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE",
        "content": content,
        "runtime_content": runtime_content,
    }


async def _download_official_h3_document(session: aiohttp.ClientSession, filename: str) -> str:
    size, _ = _OFFICIAL_H3_FILES[filename]
    async with session.get(
        _OFFICIAL_H3_CONTENTS_API + filename,
        params={"ref": _OFFICIAL_H3_COMMIT},
        allow_redirects=False,
    ) as response:
        response.raise_for_status()
        raw = bytearray()
        async for chunk in response.content.iter_chunked(8192):
            raw.extend(chunk)
            if len(raw) > size:
                break
    return _decode_official_h3_document(filename, raw)


@route("GET", "/eaglePromptPresets/director_skills/list")
async def get_director_skills(request):
    """获取所有导演技能"""
    try:
        skills, storage = _read_director_skill_library()
        skills[_OFFICIAL_H3_SKILL_ID] = _official_h3_skill(_load_official_h3_documents())
        return web.json_response({
            "success": True,
            "data": list(skills.values()),
            **storage,
        }, headers={"Cache-Control": "no-store"})
    except Exception as e:
        logger.error(f"get_director_skills 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("POST", "/eaglePromptPresets/director_skills/install_official_h3")
async def install_official_h3_skill(request):
    """将固定版本的 MiniMax 官方技能下载到 ComfyUI 本地用户数据目录。"""
    documents = _load_official_h3_documents()
    if not documents:
        try:
            timeout = aiohttp.ClientTimeout(total=20, sock_connect=8)
            async with aiohttp.ClientSession(
                timeout=timeout,
                headers={"Accept": "application/vnd.github.raw+json"},
            ) as session:
                contents = await asyncio.gather(*(
                    _download_official_h3_document(session, filename) for filename in _OFFICIAL_H3_FILES
                ))
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as error:
            detail = str(error) or "连接超时"
            return web.json_response({"success": False, "error": f"下载 MiniMax 官方技能失败：{detail}"}, status=502)

        documents = dict(zip(_OFFICIAL_H3_FILES, contents))
        directory = _official_h3_cache_directory()
        try:
            for filename, content in documents.items():
                _atomic_write_text(directory / filename, content)
        except OSError as error:
            logger.warning(f"保存 MiniMax H3 官方技能失败：{error}")
            return web.json_response({"success": False, "error": "无法将 MiniMax 官方技能写入本地用户数据目录"}, status=500)

    return web.json_response({"success": True, "data": _official_h3_skill(documents)})


async def save_director_skill(request):
    """保存单个导演技能"""
    try:
        body, request_error = await _read_json_request(request, "保存导演技能")
        if request_error:
            logger.warning(request_error)
            return web.json_response({"success": False, "error": request_error}, status=400)

        # 兼容当前 {skill: {...}} 与旧版直接发送技能对象两种格式。
        skill = body.get("skill") if "skill" in body else body
        
        if not isinstance(skill, dict) or not str(skill.get("name") or "").strip():
            return web.json_response({"success": False, "error": "缺少技能名称"}, status=400)
        if skill.get("id") == _OFFICIAL_H3_SKILL_ID:
            return web.json_response({"success": False, "error": "MiniMax H3 官方技能为只读"}, status=403)
        skill = copy.deepcopy(skill)
        skill["name"] = str(skill["name"]).strip()
        
        if not skill.get("id"):
            skill["id"] = str(uuid.uuid4())

        skill.setdefault("category", "custom")
        skill.setdefault("tasks", ["script", "shots", "dialogue"])
        skill.setdefault("tags", [])
        skill.setdefault("filmstrip", [])
        
        skill["updated_at"] = datetime.now().isoformat()
        
        skills, storage = _read_director_skill_library()
        skills[skill["id"]] = skill
        save_director_skills(skills, storage)
        storage.update(storage_exists=True, storage_writable=True)
        
        return web.json_response({
            "success": True,
            "data": skill,
            **storage,
        })
    except Exception as e:
        logger.error(f"save_director_skill 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("GET", "/eaglePromptPresets/director_skills")
@route("POST", "/eaglePromptPresets/director_skills")
async def director_skills(request):
    if request.method == "POST":
        return await save_director_skill(request)
    return await get_director_skills(request)


@route("POST", "/eaglePromptPresets/director_skills/rename")
async def rename_director_skill(request):
    """Update the name on the current record without replacing it."""
    try:
        body, request_error = await _read_json_request(request, "重命名导演技能")
        if request_error:
            return web.json_response({"success": False, "error": request_error}, status=400)
        skill_id = body.get("id")
        name = body.get("name")
        if not isinstance(skill_id, str) or not skill_id.strip():
            return web.json_response({"success": False, "error": "缺少技能 ID"}, status=400)
        if not isinstance(name, str) or not name.strip() or len(name.strip().splitlines()) > 1:
            return web.json_response({"success": False, "error": "请输入单行技能名称"}, status=400)
        name = name.strip()
        skills, storage = _read_director_skill_library()
        skill = skills.get(skill_id)
        if skill is None:
            return web.json_response({"success": False, "error": "技能未找到，请刷新技能库"}, status=404)
        if skill.get("name") != name:
            skill = {**skill, "name": name, "updated_at": datetime.now().isoformat()}
            skills[skill_id] = skill
            save_director_skills(skills, storage)
        return web.json_response({"success": True, "data": skill})
    except Exception as e:
        logger.error(f"rename_director_skill 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("POST", "/eaglePromptPresets/director_skills/sync_obsidian")
async def sync_director_skills_obsidian(request):
    """Bidirectionally synchronize the director library with one Markdown file."""
    try:
        config = load_config()
        obsidian = config.get("obsidian") or {}
        if not obsidian.get("enabled"):
            return web.json_response({"success": False, "error": "请先在设置中启用 Obsidian 集成"}, status=400)
        markdown_file = _director_obsidian_file(config)
        if markdown_file is None:
            return web.json_response({"success": False, "error": "Vault 路径无效或不可访问"}, status=400)

        skills, storage = _read_director_skill_library(config)
        imported = 0
        if markdown_file.is_file():
            incoming = _director_skills_from_markdown(markdown_file.read_text(encoding="utf-8"))
            for skill_id, skill in incoming.items():
                current = skills.get(skill_id) or {}
                skill.setdefault("filmstrip", list(current.get("filmstrip") or []))
                skill.setdefault("created_at", current.get("created_at") or datetime.now().isoformat())
                skills[skill_id] = skill
                imported += 1

        save_director_skills(skills, storage)
        if storage["effective_source"] != "obsidian":
            _atomic_write_text(markdown_file, _director_skills_to_markdown(skills))
        return web.json_response({
            "success": True,
            "count": len(skills),
            "imported": imported,
            "path": str(markdown_file),
            "message": f"已同步 {len(skills)} 个导演技能",
        })
    except Exception as e:
        logger.error(f"sync_director_skills_obsidian error: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("POST", "/eaglePromptPresets/director_skills/delete")
async def delete_director_skill(request):
    """删除导演技能"""
    try:
        body, request_error = await _read_json_request(request, "删除导演技能")
        if request_error:
            return web.json_response({"success": False, "error": request_error}, status=400)
        skill_id = str(body.get("id") or "")
        if skill_id == _OFFICIAL_H3_SKILL_ID:
            return web.json_response({"success": False, "error": "MiniMax H3 官方技能为只读"}, status=403)
        skills, storage = _read_director_skill_library()
        
        if skill_id in skills:
            del skills[skill_id]
            save_director_skills(skills, storage)
            return web.json_response({"success": True})
        else:
            return web.json_response({"success": False, "error": "技能未找到"}, status=404)
    except Exception as e:
        logger.error(f"delete_director_skill 错误: {e}")
        return web.json_response({"success": False, "error": str(e)}, status=500)


@route("POST", "/eaglePromptPresets/upload_filmstrip")
async def upload_filmstrip_image(request):
    """上传素材胶片，并按设置的最大百万像素等比缩小。"""
    try:
        reader = await request.multipart()
        content = b""
        try:
            requested_megapixels = float((load_config().get("director_skills") or {}).get("filmstrip_megapixels") or 1.0)
        except (TypeError, ValueError):
            requested_megapixels = 1.0
        while True:
            field = await reader.next()
            if field is None:
                break
            if field.name == "file":
                content = await field.read(decode=False)
            elif field.name == "megapixels":
                try:
                    requested_megapixels = float((await field.text()).strip())
                except (TypeError, ValueError):
                    requested_megapixels = 1.0

        if not content:
            return web.json_response({"success": False, "error": "缺少图片文件"}, status=400)

        if len(content) > 10 * 1024 * 1024:
            return web.json_response({"success": False, "error": "图片不能超过 10 MB"}, status=413)

        requested_megapixels = min(10.0, max(1.0, requested_megapixels))
        image = Image.open(io.BytesIO(content))
        image_format = str(image.format or "").upper()
        image.load()
        animated = bool(getattr(image, "is_animated", False))
        if animated:
            image.seek(0)
            image_format = "PNG"
            image = image.convert("RGBA")
        image = ImageOps.exif_transpose(image)
        extensions = {"PNG": ".png", "JPEG": ".jpg", "WEBP": ".webp", "GIF": ".gif"}
        extension = extensions.get(image_format)

        if not extension:
            return web.json_response({"success": False, "error": f"不支持的图片格式: {image_format}"}, status=415)

        original_width, original_height = image.size
        target_pixels = requested_megapixels * 1_000_000.0
        current_pixels = float(original_width * original_height)
        resized = current_pixels > target_pixels
        if resized:
            scale = (target_pixels / current_pixels) ** 0.5
            width = max(1, int(round(original_width * scale)))
            height = max(1, int(round(original_height * scale)))
            image = image.resize((width, height), Image.Resampling.LANCZOS)

        filename = f"film_{uuid.uuid4().hex}{extension}"
        destination = FILMSTRIP_DIR / filename
        save_options = {}
        if image_format == "JPEG":
            if image.mode not in {"RGB", "L"}:
                image = image.convert("RGB")
            save_options = {"quality": 92, "optimize": True}
        elif image_format == "WEBP":
            if image.mode not in {"RGB", "RGBA"}:
                image = image.convert("RGBA" if "transparency" in image.info else "RGB")
            save_options = {"quality": 92, "method": 6}
        elif image_format == "PNG":
            save_options = {"optimize": True}
        image.save(destination, format=image_format, **save_options)

        width, height = image.size
        relative_path = destination.relative_to(SKILL_DIR).as_posix()
        return web.json_response({
            "success": True,
            "path": relative_path,
            "width": width,
            "height": height,
            "megapixels": round((width * height) / 1_000_000.0, 4),
            "requested_megapixels": requested_megapixels,
            "resized": resized,
            "original_width": original_width,
            "original_height": original_height,
        })
    except Exception as error:
        logger.error(f"upload_filmstrip_image 错误: {error}")
        return web.json_response({"success": False, "error": str(error)}, status=400)


@route("GET", "/eaglePromptPresets/filmstrip")
async def get_filmstrip_image(request):
    """获取素材胶片图片"""
    path = _allowed_cover_path(request.query.get("path", ""))
    if not path:
        return web.Response(status=404, text="filmstrip image not found")
    
    content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    if not content_type.startswith("image/"):
        return web.Response(status=415, text="filmstrip must be an image")
    
    return web.FileResponse(path, headers={"Cache-Control": "public, max-age=3600"})


# ─────────────────────────────────────────────────────────
# 节点类
# ─────────────────────────────────────────────────────────

class EaglePromptPresets:
    """提示词预设模板（增强版）- 支持动态变量"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "prompt": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "placeholder": "输入提示词或通过前端选择模板\n支持 {{变量名}} 占位符"
                }),
            },
            "optional": {
                "variables": ("STRING", {
                    "forceInput": True,
                    "tooltip": "外部变量输入：JSON 对象或 key=value 格式"
                }),
                "director_skills_input": ("STRING", {
                    "forceInput": True,
                    "tooltip": "可选：Markdown 导演 Skills（连线输入）"
                }),
                "api_config": ("API_CONFIG", {
                    "forceInput": True,
                    "tooltip": "可选：来自 API 配置加载器的 api_config（用于 LLM 扩写）"
                }),
                "llm_config_secondary": ("API_CONFIG", {
                    "forceInput": True,
                    "tooltip": "可选：第二个 LLM 配置（备用 / 审核模型）"
                }),
                "template": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "tooltip": "模板字符串（前端自动填充）"
                }),
                "local_variables": ("STRING", {
                    "default": "{}",
                    "multiline": True,
                    "tooltip": "前端变量快照（JSON 格式）"
                }),
                "ui_state": ("STRING", {
                    "default": "{\"version\": 1}",
                    "multiline": True,
                    "tooltip": "前端界面状态（自动保存，请勿手动修改）"
                }),
            },
        }

    RETURN_TYPES = ("STRING", "STRING", "STRING", "STRING", "STRING")
    RETURN_NAMES = ("prompt", "missing_vars", "director_skills", "api_config_out", "llm_config_secondary_out")
    FUNCTION = "process"
    CATEGORY = "🦅 Eagle/工具"

    @staticmethod
    def _normalize_variable_name(value) -> str:
        name = str(value or "").strip()
        wrapped = re.fullmatch(r"\{\{\s*(.*?)\s*\}\}", name)
        return (wrapped.group(1) if wrapped else name).strip()

    @staticmethod
    def _parse_variables(value) -> Dict[str, str]:
        text = str(value or "").strip()
        if not text:
            return {}

        try:
            parsed = json.loads(text)
            if isinstance(parsed, dict):
                result = {}
                for key, item_value in parsed.items():
                    name = EaglePromptPresets._normalize_variable_name(key)
                    if name:
                        result[name] = str(item_value)
                return result
        except:
            pass

        result = {}
        for raw_line in text.splitlines():
            line = raw_line.strip().rstrip(",")
            if not line or line.startswith("#"):
                continue
            match = re.match(r"^\s*([^:=：]+?)\s*(?:=|:|：)\s*(.*?)\s*$", line)
            if match:
                name = EaglePromptPresets._normalize_variable_name(match.group(1))
                if name:
                    result[name] = match.group(2).strip()
        return result

    def process(self, prompt="", variables="", director_skills_input="",
                api_config="", llm_config_secondary="",
                template="", local_variables="", ui_state="", **kwargs):
        final_template = (template or prompt or "").strip()

        template_vars = extract_template_variables(final_template)
        local_vars = self._parse_variables(local_variables)
        external_vars = self._parse_variables(variables)

        dynamic_vars = {}
        for var_name in template_vars:
            widget_name = f"var_{var_name}"
            if widget_name in kwargs:
                dynamic_vars[var_name] = str(kwargs[widget_name] or "")

        merged_vars = {**local_vars, **external_vars, **dynamic_vars}

        rendered = final_template
        for var_name in template_vars:
            pattern = r'\{\{\s*' + re.escape(var_name) + r'\s*\}\}'
            value = merged_vars.get(var_name, f"{{{{{var_name}}}}}")
            rendered = re.sub(pattern, value, rendered)

        missing = sorted(set(extract_template_variables(rendered)))
        final_director_skills = director_skills_input or ""

        return (rendered, ", ".join(missing), final_director_skills, api_config or "", llm_config_secondary or "")


# 注意：本文件仅作为 EaglePromptPresets 的实现模块，节点注册统一由
# eagle_suite/nodes.py 负责。此处不再导出 NODE_CLASS_MAPPINGS，
# 避免 ComfyUI 自动扫描 nodes/ 目录时造成重复注册。
# NODE_CLASS_MAPPINGS = {"EaglePromptPresets": EaglePromptPresets}
# NODE_DISPLAY_NAME_MAPPINGS = {"EaglePromptPresets": "🦅 提示词预设"}
