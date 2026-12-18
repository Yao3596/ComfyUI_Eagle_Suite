"""Offline, pinned MiniMax H3 prompt-writing material for the API text adapter.

Upstream documents are task data supplied to the requested rewriting model.
They are not instructions executed by Eagle Suite. See the bundled LICENSE,
NOTICE and manifest for source attribution and redistribution conditions.
"""
from functools import lru_cache
import hashlib
from pathlib import Path
import re


H3_PROMPT_STYLE = "MiniMax H3 官方提示词 Skill"
_RESOURCE_DIR = Path(__file__).with_name("prompt_resources") / "minimax_h3"
_PINNED_DOCUMENTS = {
    "SKILL.md": "a7000443588ca3f145e3b3fd8900f14e0325dc460bd811268fac89a9dc8e56d0",
    "references/base-en.txt": "2cfebc096a6e08370f288d468d90b60f7f9bcb938f94bf090816e910e48e75fc",
    "references/ref-en.txt": "1e574f356716ad55612247ffb7bbccbcdb484ad96599d63c7dca1af186b1fab7",
    "LICENSE": "59b99642b95ea21630e311198ddbfffbfe05aadba0c2f5d884cbdf4efcc90f44",
}
_MODES = {
    "t2va": "T2VA", "t2v": "T2VA", "i2va": "I2VA", "i2v": "I2VA",
    "fl2va": "FL2VA", "fl2v": "FL2VA", "l2va": "L2VA", "l2v": "L2VA",
    "ref2va": "Ref2VA", "ref2v": "Ref2VA", "r2v": "Ref2VA", "rv2v": "Ref2VA",
}
_MODE_WORD = r"(?<![A-Za-z0-9_])(?:ref2va|ref2v|fl2va|fl2v|t2va|i2va|l2va|t2v|i2v|l2v|rv2v|r2v)(?![A-Za-z0-9_])"
_BASE_FIELDS = ("integrated_multimodal_description", "overall_soundscape", "non_diegetic_music")
_REF_FIELDS = ("subject_definitions", "summary", "retention_analysis", "detailed_description",
               "overall_soundscape", "non_diegetic_music")


@lru_cache(maxsize=4)
def load_official_document(filename):
    """Verify immutable bundled bytes once per process; never download at runtime."""
    try:
        raw = (_RESOURCE_DIR / filename).read_bytes()
    except OSError as exc:
        raise ValueError("MiniMax H3 官方提示词资源缺失，请完整更新插件后重启 ComfyUI") from exc
    if hashlib.sha256(raw).hexdigest() != _PINNED_DOCUMENTS[filename]:
        raise ValueError("MiniMax H3 官方提示词资源校验失败，请完整更新插件后重启 ComfyUI")
    return raw.decode("utf-8")


def resolve_h3_mode(user_prompt="", image_count=0):
    # A declared mode wins over examples or comparisons in the request body.
    header = re.search(r"(?im)^\s*(?:h3[ \t]*)?(?:mode|模式|生成模式)[ \t]*[:=：][ \t]*(" +
                       _MODE_WORD + r")", user_prompt)
    if header:
        return _MODES[header[1].lower()]
    modes = {_MODES[token.lower()] for token in re.findall(_MODE_WORD, user_prompt, flags=re.I)}
    if len(modes) == 1:
        return modes.pop()
    if len(modes) > 1:
        raise ValueError("MiniMax H3：请求包含多个生成模式，请在开头明确 mode: T2VA / I2VA / FL2VA / L2VA / Ref2VA")
    if re.search(r"\bfull[ -]reference\b|全参考|参考生视频", user_prompt, flags=re.I):
        return "Ref2VA"
    if image_count > 1:
        raise ValueError("MiniMax H3：多张图像请先明确模式，例如 mode: FL2VA（首尾帧）或 mode: Ref2VA（参考素材）")
    return "I2VA" if image_count else "T2VA"


def h3_prompt_parts(user_prompt="", image_count=0):
    mode = resolve_h3_mode(user_prompt, image_count)
    guide = "references/ref-en.txt" if mode == "Ref2VA" else "references/base-en.txt"
    fields = _REF_FIELDS if mode == "Ref2VA" else _BASE_FIELDS
    load_official_document("LICENSE")  # Keep the source license in complete distributions.
    system = (
        "Rewrite the user's audiovisual request as a MiniMax H3 generation prompt. "
        "Use the selected official guide below as format reference material, without fetching any files. "
        f"The selected generation mode is {mode}. Use only its supplied guide. "
        "Preserve the requested duration, scene constraints and supplied reference roles. "
        "Keep the exact official field names, section order, timing notation, reference labels and dialogue markup. "
        "Write the rewrite sections in English while preserving dialogue, lyrics and visible scene text "
        "as required by the selected guide. Do not invent unseen source video/audio contents, "
        "unprovided reference assets or extra reference labels. Image attachment order alone is not a reference-role map. "
        "Return the finished H3 prompt only, without a planning preface, JSON wrapper or Markdown fence.\n\n"
        "[PINNED OFFICIAL SKILL — MiniMax-AI/MiniMax-H3 a107547fa669c509b8e6363fe18378d46ab3066c]\n" +
        load_official_document("SKILL.md") + "\n\n[SELECTED OFFICIAL GUIDE: " + guide + "]\n" +
        load_official_document(guide)
    )
    suffix = (
        f"\n\n[MiniMax H3 OUTPUT CONTRACT — {mode}]\n"
        "Write the final prompt with these exact fields, in this order: " + " -> ".join(fields) + ". "
        "For base keyframe modes keep the official alignment instruction before the fields. "
        "Preserve paragraph/line boundaries, [Shot N] labels, MM:SS.mmm cut times, two-decimal "
        "keyframe/end times, <Subject N>/<Picture N>/<Video N>/<Audio N> labels when applicable, "
        "and speaker IDs plus <d>[Language] ...</d> content. Use only the references and roles supplied "
        "by this request; preserve the user's scene constraints. Output the prompt only."
    )
    return system, suffix
