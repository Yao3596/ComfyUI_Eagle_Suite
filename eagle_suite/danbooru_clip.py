"""Use an already-connected, generation-capable Comfy CLIP without loading models.

Ordinary CLIP conditioning encoders are deliberately unsupported. Generation and
memory management remain native to Comfy; this module validates the actual
Qwen backend, prepares one bounded reference image and validates its text output.
Custom Qwen-derived backends can explicitly advertise ``eagle_clip_capabilities``
with ``text_generation=True`` and, for image requests, ``vision_generation=True``.
"""
from __future__ import annotations

import math


_NATIVE_MODELS = frozenset({
    'qwen3vl_2b', 'qwen3vl_4b', 'qwen3vl_8b',
    'qwen35_08b', 'qwen35_2b', 'qwen35_4b', 'qwen35_9b', 'qwen35_27b',
})
_MAX_OUTPUT_CHARS = 262144
_MAX_PROMPT_CHARS = 131072


def _config_value(config, key, default=None):
    return config.get(key, default) if isinstance(config, dict) else getattr(config, key, default)


def _generation_backend(clip, require_vision):
    if clip is None or not all(callable(getattr(clip, name, None))
                               for name in ('tokenize', 'generate', 'decode')):
        raise ValueError('需要连接支持原生文本生成的 Qwen CLIP；普通 CLIP 编码器不支持反推或注释。')

    stage = getattr(clip, 'cond_stage_model', None)
    inner = stage if getattr(stage, 'transformer', None) is not None else None
    if inner is None and stage is not None:
        for attr in ('clip', 'clip_name'):
            key = getattr(stage, attr, None)
            candidate = getattr(stage, key, None) if isinstance(key, str) else None
            if getattr(candidate, 'transformer', None) is not None:
                inner = candidate
                break
    backend = getattr(inner, 'transformer', None)
    if backend is None:
        raise ValueError('无法识别该 CLIP 的原生生成后端；请选择完整 Qwen3-VL 或 Qwen3.5 编码器。')

    model_type = str(getattr(backend, 'model_type', '') or '').lower()
    config = getattr(getattr(backend, 'model', None), 'config', None)
    if '32b' in model_type or _config_value(config, 'final_norm', True) is False:
        raise ValueError('该 Qwen CLIP 是裁剪后的 conditioning 编码器，不能用于可靠的文本生成。')

    explicit = {}
    for obj in (clip, stage, inner, backend):
        value = getattr(obj, 'eagle_clip_capabilities', None)
        if isinstance(value, dict):
            explicit.update(value)
    if model_type not in _NATIVE_MODELS and explicit.get('text_generation') is not True:
        raise ValueError('该 CLIP 尚未声明可靠的生成能力；支持完整 Qwen3-VL 2B/4B/8B 和 Qwen3.5，'
                         '普通 CLIP、旧 QwenImage TE 不在支持范围内。')
    if not all(callable(getattr(backend, name, None)) for name in ('generate', 'logits')):
        raise ValueError('CLIP 内层缺少真正的自回归生成接口，不能将 conditioning 输出作为注释。')
    if require_vision:
        if (getattr(backend, 'visual', None) is None
                or not callable(getattr(backend, 'preprocess_embed', None))
                or (model_type not in _NATIVE_MODELS and explicit.get('vision_generation') is not True)):
            raise ValueError('该 CLIP 没有可验证的视觉生成分支，无法读取参考图像。')
    return model_type or type(backend).__name__


def _first_image(images):
    if images is None or (isinstance(images, (list, tuple)) and not images):
        return None
    if isinstance(images, (list, tuple)):
        images = images[0]
    # Import torch only for an actual IMAGE input. No Comfy/model modules load here.
    import torch
    if (not torch.is_tensor(images) or images.ndim != 4 or images.shape[0] < 1
            or images.shape[1] < 1 or images.shape[2] < 1 or images.shape[3] not in (3, 4)
            or not images.is_floating_point()):
        raise ValueError('参考图像必须是非空的 Comfy IMAGE（浮点 BHWC RGB/RGBA）。')
    image = images[:1, ..., :3].detach()
    if not bool(torch.isfinite(image).all()) or bool((image < 0).any()) or bool((image > 1).any()):
        raise ValueError('参考图像包含无效像素，IMAGE 数值应在 0 到 1 之间。')
    height, width = image.shape[1:3]
    if max(height, width) > 1024:
        from torch.nn import functional as F
        scale = 1024 / max(height, width)
        size = (max(1, round(height * scale)), max(1, round(width * scale)))
        image = F.interpolate(image.permute(0, 3, 1, 2).float(), size=size,
                              mode='bilinear', align_corners=False, antialias=True).permute(0, 2, 3, 1)
    return image


def _contains_image_data(tokens):
    """Inspect the small token containers without recursing through tensor data."""
    stack = [tokens]
    visited = set()
    budget = _MAX_PROMPT_CHARS * 4
    while stack and budget:
        value = stack.pop()
        budget -= 1
        if isinstance(value, dict):
            if value.get('type') == 'image':
                import torch
                data = value.get('data')
                if (torch.is_tensor(data) and data.ndim == 4 and data.shape[0] > 0
                        and data.shape[1] > 0 and data.shape[2] > 0 and data.shape[3] in (3, 4)):
                    return True
            if id(value) not in visited:
                visited.add(id(value))
                stack.extend(value.values())
        elif isinstance(value, (tuple, list)) and id(value) not in visited:
            visited.add(id(value))
            stack.extend(value)
    return False


def generate_with_clip(clip, system, prompt, *, max_tokens=4096, temperature=0.1,
                       images=None, require_vision=False):
    """Return ``(generated_text, model_label)`` using one native Comfy generation.

    Bad inputs or unsupported encoders raise ValueError. Native model errors and
    cancellation propagate unchanged: a connected but invalid CLIP never falls
    back to a different model or an API request.
    """
    if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or not 1 <= max_tokens <= 8192:
        raise ValueError('CLIP 生成长度 max_tokens 必须是 1 到 8192 的整数。')
    if (isinstance(temperature, bool) or not isinstance(temperature, (int, float))
            or not math.isfinite(temperature) or not 0 <= temperature <= 2):
        raise ValueError('CLIP temperature 必须是 0 到 2 的有限数值。')
    if not isinstance(system, str) or not isinstance(prompt, str):
        raise ValueError('CLIP system 和 prompt 必须是文本。')
    if len(system) + len(prompt) > _MAX_PROMPT_CHARS:
        raise ValueError('CLIP 输入文本过长，请减少本批标签数量或描述长度。')
    if not isinstance(require_vision, bool):
        raise ValueError('require_vision 必须是布尔值。')

    image = _first_image(images)
    if require_vision and image is None:
        raise ValueError('图像反推需要至少一张有效参考图像。')
    model_type = _generation_backend(clip, require_vision or image is not None)
    kwargs = {'system_prompt': system, 'thinking': False, 'min_length': 1}
    if image is not None:
        # Native Qwen uses images=; some explicitly adapted variants use image=.
        # Both refer to the same first image, and native Qwen does not duplicate it.
        kwargs.update(images=[image], image=image)
    tokens = clip.tokenize(prompt, **kwargs)
    if image is not None and not _contains_image_data(tokens):
        raise ValueError('该 CLIP 的 tokenizer 没有接收图像，已停止反推以避免输出纯文字猜测。')

    ids = clip.generate(tokens, do_sample=temperature > 0, max_length=max_tokens,
                        temperature=float(temperature) if temperature > 0 else 1.0,
                        top_k=50, top_p=0.95, min_p=0.0, repetition_penalty=1.0,
                        seed=0)
    text = clip.decode(ids)
    if not isinstance(text, str) or len(text) > _MAX_OUTPUT_CHARS:
        raise ValueError('CLIP 返回的文本格式无效或超过长度限制。')
    if text.lstrip().startswith('<think>'):
        if '</think>' not in text:
            raise ValueError('CLIP 只返回未完成的思考内容；请提高生成长度或关闭模型思考模式。')
        text = text.partition('</think>')[2]
    text = text.strip()
    if not text:
        raise ValueError('CLIP 没有返回可用文本，未保存任何标签注释。')
    return text, 'CLIP · ' + model_type
