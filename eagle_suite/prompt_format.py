# -*- coding: utf-8 -*-
"""
Eagle Suite - 提示词输出格式统一模块
供 API 调用节点、本地大模型反推节点共用。

定义共享描述风格和 API 专用的 MOSS-Image 布局格式。

每种风格包含：
- system_prompt：  模型身份 + 格式约束
- user_suffix：    追加到 user prompt 末尾的格式示例
- post_processor： 后处理函数
"""

import json
import math
import re
from typing import Callable, Dict

from .h3_prompt_style import H3_PROMPT_STYLE, h3_prompt_parts, load_official_document


# ═══════════════════════════════════════════════════════════════
#  风格定义
# ═══════════════════════════════════════════════════════════════

PROMPT_PRESETS: Dict[str, Dict[str, object]] = {
    "自然语言": {
        "system_prompt": (
            "Follow the user's request and preserve its meaning and facts. "
            "Write in the requested language, or match the user's language when none is specified. "
            "When an image is provided, ground visual descriptions in relevant visible details."
        ),
        "user_suffix": (
            "\n\n[输出要求]\n"
            "用流畅的自然语言按用户请求作答。使用指定语言，未指定时沿用用户语言。"
            "涉及图像时，以画面中与请求相关的可见内容为准。"
        ),
        "post_processor": lambda text: _clean_natural_language(text),
    },

    "SDXL": {
        "system_prompt": (
            "You are an expert image tagger for Stable Diffusion XL (SDXL/SD1.5/Pony). "
            "Analyze the image and output a high-quality prompt. "
            "Use English comma-separated tags. You may include Danbooru-style tags. "
            "Do not write full sentences or explanations."
        ),
        "user_suffix": (
            "\n\n[REQUIRED OUTPUT FORMAT]\n"
            "Output ONLY English comma-separated tags for SDXL. "
            "No sentences, no explanations. "
            "Example: masterpiece, best quality, 1girl, solo, blue hair, long hair, "
            "looking at viewer, sunlight, upper body, outdoors,"
        ),
        "post_processor": lambda text: _format_sdxl(text),
    },

    "SD3": {
        "system_prompt": (
            "You are an expert prompt engineer for Stable Diffusion 3. "
            "Analyze the image and output a concise prompt. "
            "Use English comma-separated descriptive tags and short natural phrases. "
            "Avoid long paragraphs."
        ),
        "user_suffix": (
            "\n\n[REQUIRED OUTPUT FORMAT]\n"
            "Output comma-separated English tags mixed with short natural phrases for Stable Diffusion 3. "
            "No long paragraphs, no explanations. "
            "Example: masterpiece, best quality, 1girl, solo, standing in a sunlit forest, "
            "soft lighting, detailed background,"
        ),
        "post_processor": lambda text: _format_sd3(text),
    },

    "FLUX": {
        "system_prompt": (
            "Write a FLUX image prompt from the user's description or reference image, preserving their intent. "
            "Put the main subject first, followed by the action or pose and spatial relationships. "
            "Describe composition, lighting, colors and medium when supported by the supplied material. "
            "Keep the setting, mood and artist attribution grounded in the input. "
            "Put the exact text to render in quotation marks, preserving its language, case and punctuation."
        ),
        "user_suffix": (
            "\n\n[REQUIRED OUTPUT FORMAT]\n"
            "Return one paragraph of descriptive prose for FLUX in the requested language. "
            "Describe what should appear, and keep visible or requested text verbatim in quotes."
        ),
        "post_processor": lambda text: _clean_natural_language(text),
    },

    "anima": {
        "system_prompt": (
            "You write prompts for CircleStone Labs Anima with a compact tag line and a natural English caption. "
            "Use English Danbooru-style tags for subject count, appearance, clothing and style. "
            "Put requested quality or known artist tags at the beginning. Preserve proper names and do not invent artist tags. "
            "Use short English phrases or sentences in the caption to connect actions, spatial relationships and lighting. "
            "For multiple characters, associate each person's appearance and action with the correct character."
        ),
        "user_suffix": (
            "\n\n[REQUIRED OUTPUT FORMAT]\n"
            "Write one line of English comma-separated tags with spaces in place of tag underscores. "
            "After a blank line, add a short English caption with one or two sentences that clarify what the tags do not. "
            "Keep the prompt grounded in the supplied image or description. Return the prompt only, without headings."
        ),
        "post_processor": lambda text: _format_anima(text),
    },

    "标签提取": {
        "system_prompt": (
            "You are an expert image tagger. Analyze the image and output concise, "
            "accurate English tags that describe its subject, attributes, style, and scene. "
            "Do not write sentences or explanations."
        ),
        "user_suffix": (
            "\n\n[REQUIRED OUTPUT FORMAT]\n"
            "Output ONLY English comma-separated tags. No sentences, no explanations. "
            "Example: 1girl, solo, blue hair, school uniform, classroom, soft lighting,"
        ),
        "post_processor": lambda text: _format_sdxl(text),
    },

    "密集描述": {
        "system_prompt": (
            "You are a meticulous image analyst. Produce a dense caption that lists "
            "every notable element: subjects, clothing, pose, facial expression, "
            "background objects, lighting, color palette, and overall atmosphere."
        ),
        "user_suffix": (
            "\n\n[REQUIRED OUTPUT FORMAT]\n"
            "Write a detailed dense caption covering subjects, attributes, actions, "
            "background, lighting, colors, and mood. Be exhaustive but coherent."
        ),
        "post_processor": lambda text: _clean_natural_language(text),
    },

    "场景分析": {
        "system_prompt": (
            "You are a professional photography and art critic. Analyze the image's "
            "composition, lighting, color grading, mood, and stylistic intent."
        ),
        "user_suffix": (
            "\n\n[REQUIRED OUTPUT FORMAT]\n"
            "Analyze composition, lighting, color, mood, and style. Use clear paragraphs."
        ),
        "post_processor": lambda text: _clean_natural_language(text),
    },
}

MOSS_LAYOUT_STYLE = "MOSS 布局 JSON"
KREA2_PROMPT_STYLE = "Krea2"
API_PROMPT_STYLES = tuple(style for style in PROMPT_PRESETS if style != "SD3") + (
    MOSS_LAYOUT_STYLE, H3_PROMPT_STYLE, KREA2_PROMPT_STYLE,
)

# Original Eagle Suite adaptation of Krea's natural-language prompting and
# faithful expansion guidance. Artist/character textualization is our feature,
# not a claim that Krea requires tag removal or that artist names do not work.
# https://github.com/krea-ai/krea-2/blob/db3984fbc6e13b34c0064990fc2d95ac64d00058/docs/prompting.md
# https://github.com/krea-ai/krea-2/blob/db3984fbc6e13b34c0064990fc2d95ac64d00058/docs/expansion.txt
_KREA2_PRESET = {
    "system_prompt": (
        "Write an image-generation prompt for Krea 2, Krea's foundation image-model family. "
        "Use natural English visual prose that preserves all user-specified subjects, actions, colors, "
        "spatial relationships, explicit medium, exclusions and other constraints. Group each character "
        "with that character's own appearance, identity traits, clothing and action. "
        "Translate artist handles and character-style shorthand into concrete rendering descriptions "
        "when supported by the supplied reference or reliable knowledge: linework, palette, shading, "
        "brushwork or surface texture, material treatment, lighting and composition. Preserve recognizable "
        "character identity through supported hair, eyes, face, silhouette, costume and emblem details; "
        "a proper name may remain as an identity label but must not replace the visual description. "
        "For unknown or ambiguous artists/characters, do not invent signature styles, biographies, "
        "costumes or other facts; use only supplied visual details and leave unsupported traits unspecified. "
        "Do not add new props, characters, clothing, colors or highly specific materials that the input does not support. "
        "Lightly polish an already detailed prompt instead of replacing its intent. "
        "Do not output raw Danbooru/SDXL tag piles, repeated quality tags, artist: handles, numerical weights "
        "or invented Krea control syntax. Krea style-reference strengths, moodboards and LoRA controls "
        "are separate application settings, not text syntax to fabricate. "
        "Keep text that should appear in the image verbatim in quotation marks, including its original "
        "language, case and punctuation. Return one cohesive English prompt paragraph without explanations, "
        "JSON, Markdown or planning wrappers."
    ),
    "user_suffix": (
        "\n\n[Krea2 OUTPUT CONTRACT]\n"
        "Return only a cohesive natural English image prompt. Preserve the user's subjects, identity traits, "
        "actions, spatial relations, medium and exclusions. Express supported artist/character style cues "
        "as visible linework, colors, shading, texture/material, lighting and composition rather than tag syntax. "
        "Do not invent unknown artist/character facts or unsupported scene details. Quote exact visible text."
    ),
    "post_processor": lambda text: text.strip() if text else text,
}

# OpenMOSS documents a top-left pixel draft compiled into centered model pixels.
# https://github.com/OpenMOSS/MOSS-Image/blob/main/skills/moss-image-prompt-enhancer/references/layout.md
_MOSS_LAYOUT_PRESET = {
    "system_prompt": (
        "You design spatial layouts for MOSS-Image from the user's description or reference image. "
        "Describe the full scene and style in summary.caption. Place meaningful objects, characters and exact visible text "
        "in a flat list of boxes with global canvas coordinates. Describe typography in text-item captions, "
        "and keep each item's visible text verbatim in its text field, including language, case and line breaks."
    ),
    "user_suffix": (
        "\n\n[REQUIRED OUTPUT FORMAT]\n"
        "Return one JSON object for a MOSS-Image layout draft, with no prose or Markdown. "
        "Use width and height equal to the requested final image size, as positive multiples of 16. "
        "If no size is supplied, use 1024 by 1024. Set bbox_coord_space to abs and bbox_format to xyxy. "
        "Use summary with a nonempty caption and items with at least one element. "
        "Each item needs label (object, character, or text), caption, and bbox [left, top, right, bottom] within the canvas. "
        "Text items also need text containing exactly the words to render. Use one box per independently placed element."
    ),
    "post_processor": lambda text: _format_moss_layout(text),
}


# ═══════════════════════════════════════════════════════════════
#  公共工具函数
# ═══════════════════════════════════════════════════════════════

def _split_tags(text: str) -> list:
    """按逗号/换行分割 tags，过滤空值。"""
    if not text:
        return []
    parts = re.split(r"[,，\n]", text)
    return [p.strip() for p in parts if p.strip()]


def _dedup_preserve_order(items: list) -> list:
    """去重并保持顺序。"""
    seen = set()
    result = []
    for it in items:
        key = it.lower()
        if key not in seen:
            seen.add(key)
            result.append(it)
    return result


def _ensure_trailing_comma(text: str) -> str:
    """确保末尾有逗号+空格。"""
    text = text.strip()
    if not text:
        return ""
    if text.endswith(","):
        return text + " "
    return text + ", "


def _clean_natural_language(text: str) -> str:
    """自然语言清理：去除多余空行和首尾空白。"""
    if not text:
        return text
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return "\n\n".join(lines)


# ═══════════════════════════════════════════════════════════════
#  各风格后处理
# ═══════════════════════════════════════════════════════════════

def _format_sdxl(text: str) -> str:
    """SDXL：小写、去重、末尾补逗号。保留 artist 括号原样。"""
    tags = _split_tags(text)
    # 转小写
    tags = [t.lower() for t in tags]
    # 去重
    tags = _dedup_preserve_order(tags)
    # 拼接并补末尾逗号
    return _ensure_trailing_comma(", ".join(tags))


def _format_sd3(text: str) -> str:
    """SD3：去重、末尾补逗号，保持大小写。"""
    tags = _split_tags(text)
    tags = _dedup_preserve_order(tags)
    return _ensure_trailing_comma(", ".join(tags))


def _format_anima(text: str) -> str:
    """Normalize the tag prefix while leaving the English caption intact."""
    parts = re.split(r"\r?\n[ \t]*\r?\n", text.strip(), maxsplit=1)
    tags = _dedup_preserve_order(_split_tags(parts[0].replace("_", " ")))
    if len(parts) == 2:
        return ", ".join(tags) + "\n\n" + parts[1].strip()
    return _ensure_trailing_comma(", ".join(tags))


def _moss_string_lists(data, keys, context):
    result = {key: data[key] for key in keys if key in data}
    for key, value in result.items():
        if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
            raise ValueError(f"{context}的 {key} 需要为字符串数组")
    return result


def _format_moss_layout(text: str) -> str:
    """Validate MOSS layout JSON and compile an editable draft to model pixels."""
    raw = text.strip()
    fence = re.fullmatch(r"```(?:json)?\s*([\s\S]+?)\s*```", raw, flags=re.IGNORECASE)
    try:
        data = json.loads(fence[1] if fence else raw)
    except ValueError as error:
        raise ValueError("MOSS 布局需要一个有效的 JSON 对象") from error
    if not isinstance(data, dict):
        raise ValueError("MOSS 布局需要一个 JSON 对象")

    summary, items = data.get("summary"), data.get("items")
    if not isinstance(summary, dict) or not isinstance(summary.get("caption"), str) or not summary["caption"].strip():
        raise ValueError("MOSS 布局缺少整体描述 summary.caption")
    compiled_summary = {"caption": summary["caption"], **_moss_string_lists(summary, ("meta", "palette"), "MOSS 布局概述")}
    if "canvas" in summary:
        if summary["canvas"] not in ("single", "multi_panel", "collage"):
            raise ValueError("MOSS 布局的 summary.canvas 类型无效")
        compiled_summary["canvas"] = summary["canvas"]
    if not isinstance(items, list) or not items:
        raise ValueError("MOSS 布局需要至少一个 items 元素")
    coord_format = data.get("bbox_coord_space"), data.get("bbox_format")
    draft = coord_format == ("abs", "xyxy")
    if not draft and coord_format != ("abs_centralized", "yxyx"):
        raise ValueError("MOSS 布局需要 abs/xyxy 草稿坐标或 abs_centralized/yxyx 成品坐标")
    if draft:
        width, height = data.get("width"), data.get("height")
        if not all(type(value) is int and value > 0 and value % 16 == 0 for value in (width, height)):
            raise ValueError("MOSS 布局的宽和高应为 16 的正整数倍")

    compiled = []
    for index, item in enumerate(items, 1):
        error_prefix = f"MOSS 布局第 {index} 个元素"
        if not isinstance(item, dict) or item.get("label") not in ("object", "character", "text"):
            raise ValueError(f"{error_prefix}需要有效的 label")
        if not isinstance(item.get("caption"), str) or not item["caption"].strip():
            raise ValueError(f"{error_prefix}缺少描述 caption")
        if item["label"] == "text" and (not isinstance(item.get("text"), str) or not item["text"].strip()):
            raise ValueError(f"{error_prefix}缺少要渲染的原文 text")

        box = item.get("bbox")
        if not isinstance(box, list) or len(box) != 4:
            raise ValueError(f"{error_prefix}的 bbox 需要四个坐标")
        if draft:
            if not all(type(v) is int or (type(v) is float and math.isfinite(v)) for v in box):
                raise ValueError(f"{error_prefix}的 bbox 坐标无效")
            left, top, right, bottom = box
            if not (0 <= left < right <= width and 0 <= top < bottom <= height):
                raise ValueError(f"{error_prefix}的 bbox 超出画布或面积无效")
            box = [math.floor(top) - height // 2, math.floor(left) - width // 2,
                   math.ceil(bottom) - height // 2, math.ceil(right) - width // 2]
        elif not all(type(v) is int for v in box) or not (box[0] < box[2] and box[1] < box[3]):
            raise ValueError(f"{error_prefix}的 bbox 需要有效的整数像素边界")

        result = {"label": item["label"], "caption": item["caption"],
                  **_moss_string_lists(item, ("tags", "palette"), error_prefix)}
        if item["label"] == "text":
            result["text"] = item["text"]
        result["bbox"] = box
        compiled.append(result)

    return json.dumps({
        "summary": compiled_summary,
        "items": compiled,
        "bbox_coord_space": "abs_centralized",
        "bbox_format": "yxyx",
    }, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


# ═══════════════════════════════════════════════════════════════
#  主入口
# ═══════════════════════════════════════════════════════════════

def get_preset(style: str, *, user_prompt: str = "", image_count: int = 0) -> Dict[str, object]:
    """获取指定风格的完整配置。"""
    if style == MOSS_LAYOUT_STYLE:
        return _MOSS_LAYOUT_PRESET
    if style == KREA2_PROMPT_STYLE:
        return _KREA2_PRESET
    if style == H3_PROMPT_STYLE:
        system, suffix = h3_prompt_parts(user_prompt, image_count)
        return {"system_prompt": system, "user_suffix": suffix,
                "post_processor": lambda text: text.strip() if text else text}
    return PROMPT_PRESETS.get(style, PROMPT_PRESETS["自然语言"])


_OFFICIAL_REF = "<!-- eagle-director-skill-ref:official-minimax-h3-prompt-writing -->"


def portable_director_skill(text: str) -> str:
    """External consumers have no Eagle reference resolver or mode selector."""
    if _OFFICIAL_REF not in text:
        return text
    load_official_document("LICENSE")
    bundle = "\n\n".join(load_official_document(path) for path in (
        "SKILL.md", "references/base-en.txt", "references/ref-en.txt",
    ))
    return text.replace(_OFFICIAL_REF, bundle.strip())


def get_system_prompt(style: str, *, director_skill: str = "", **context) -> str:
    """保留模板的输出格式，将外接技能仅用于本轮系统消息。"""
    base = str(get_preset(style, **context).get("system_prompt", ""))
    if director_skill is None:
        return base
    if not isinstance(director_skill, str):
        raise ValueError("director_skill 需要 Markdown 文本，请连接「🦅 skill工作台」的 director_skill 或 any 端口")
    skill = director_skill.strip()
    if "# H3 Prompt Writing" in skill and "Full-Reference Mode Rewrite Output Format Guide" in skill:
        # A portable output looped back into Eagle should also use just one guide.
        skill = skill.replace(portable_director_skill(_OFFICIAL_REF), _OFFICIAL_REF)
    if _OFFICIAL_REF in skill:
        if style == H3_PROMPT_STYLE:
            # Remove only the composer's separator adjacent to the built-in
            # reference. Other Markdown (including YAML front matter) is data.
            separator = "\n\n---\n\n"
            skill = skill.replace(_OFFICIAL_REF + separator, "").replace(separator + _OFFICIAL_REF, "")
            skill = skill.replace(_OFFICIAL_REF, "").strip()
        else:
            skill = skill.replace(_OFFICIAL_REF, h3_prompt_parts(**context)[0])
    return f"[Director Skill]\n{skill}\n\n{base}" if skill else base


def get_user_suffix(style: str, **context) -> str:
    """获取需要追加到 user prompt 的格式要求。"""
    return str(get_preset(style, **context).get("user_suffix", ""))


def format_output(text: str, style: str) -> str:
    """对模型输出进行后处理。"""
    if style == H3_PROMPT_STYLE:
        # H3 is a structured prompt language, not a caption/tag stream. Keep
        # internal line breaks, indentation, labels and timing byte-for-byte.
        return text.strip() if text else text
    preset = get_preset(style)
    processor = preset.get("post_processor")
    if isinstance(processor, Callable):
        return processor(text)
    return text


__all__ = [
    "PROMPT_PRESETS",
    "API_PROMPT_STYLES",
    "MOSS_LAYOUT_STYLE",
    "H3_PROMPT_STYLE",
    "KREA2_PROMPT_STYLE",
    "get_preset",
    "get_system_prompt",
    "get_user_suffix",
    "format_output",
]
