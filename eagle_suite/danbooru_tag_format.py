"""Non-destructive display and destination-specific Danbooru prompt rendering.

These functions never change the canonical keys used by SQLite or Danbooru.
"""
import re


_PROTECTED = re.compile(
    r"(<[^>\r\n]+>|embedding:[^\s,]+|__[\w./\\-]+__|\bscore_\d+\b|"
    r"(?<!\w)[oOtTuUvVxX0^><=;\-]+_[oOtTuUvVxX0^><=;\-]+(?!\w))"
)
_WEIGHT = re.compile(r"^\((.*):\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\)$", re.S)


def readable_tag(value, underscore_mode="space", *, lowercase=False):
    """Render word separators while retaining emoticons and prompt tokens."""
    parts = _PROTECTED.split(str(value or "").strip())
    for index in range(0, len(parts), 2):
        part = parts[index]
        if underscore_mode != "keep":
            part = part.replace("_", " ")
        parts[index] = part.lower() if lowercase else part
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def tag_identity(value):
    text = str(value or "").strip()
    weighted = _WEIGHT.fullmatch(text)
    if weighted:
        text = weighted.group(1)
    # Escaping literal qualifiers does not create another canonical tag.
    text = text.replace(r"\(", "(").replace(r"\)", ")")
    return readable_tag(text, lowercase=True)


def _outer_group(value):
    if not value.startswith("(") or not value.endswith(")"):
        return False
    depth = 0
    escaped = False
    for index, char in enumerate(value):
        if escaped:
            escaped = False
            continue
        if char == "\\":
            escaped = True
        elif char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0 and index != len(value) - 1:
                return False
    return depth == 0


def _attention(value):
    """Keep explicit attention wrappers, escape literal character qualifiers."""
    weight = _WEIGHT.fullmatch(value)
    if weight:
        return f"({_attention(weight.group(1))}:{weight.group(2)})"
    if _outer_group(value):
        return f"({_attention(value[1:-1])})"
    parts = _PROTECTED.split(value)
    for index in range(0, len(parts), 2):
        parts[index] = re.sub(r"(?<!\\)([()])", r"\\\1", parts[index])
    return "".join(parts)


def format_prompt(tags, variant="sdxl", content_level=0, *, phrases=(), categories=None):
    """Format the selected tags for one encoder without mutating generic text.

    Anima base follows its model card: score tokens retain underscores, artists
    use @, and natural-language phrases keep their original capitalization.
    """
    values = [str(value or "").strip() for value in tags if str(value or "").strip()]
    categories = categories or {}
    categories = {tag_identity(key): value for key, value in categories.items()}
    if variant == "anima":
        try:
            level = max(0, min(3, int(content_level or 0)))
        except (TypeError, ValueError):
            level = 0
        prefix = ["masterpiece", "best quality", "score_7", ("safe", "sensitive", "nsfw", "explicit")[level]]
    else:
        prefix = ["masterpiece", "best quality", "highres"]
    identities = {tag_identity(value) for value in values}
    if variant == "anima":
        # Explicit score/safety choices take precedence over defaults.
        if any(re.fullmatch(r"score_\d+", value) for value in identities):
            prefix.remove("score_7")
        if identities.intersection({"safe", "sensitive", "nsfw", "explicit"}):
            prefix = prefix[:-1]
    result = [value for value in prefix if tag_identity(value) not in identities]
    for value in values:
        rendered = readable_tag(value, lowercase=variant == "anima")
        if variant == "anima" and categories.get(tag_identity(value)) in ("artist", 1, "1"):
            weighted = _WEIGHT.fullmatch(rendered)
            if weighted:
                rendered = f"(@{weighted.group(1).lstrip('@')}:{weighted.group(2)})"
            else:
                rendered = "@" + rendered.lstrip("@")
        result.append(_attention(rendered))
    if variant == "anima":
        result.extend(str(phrase).strip() for phrase in phrases if str(phrase or "").strip())
    return ", ".join(result)
