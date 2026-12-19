"""Keep unused Eagle nodes out of a submitted execution, before validation.

The saved workflow is untouched. Missing data inputs deactivate just their
branch; disconnected Eagle providers do not load files or models on global Run.
Explicit node tasks remain executable, including non-output director nodes.
"""

import json
import logging
import re
from collections import deque
from copy import deepcopy
from functools import lru_cache
from uuid import UUID


ANCHOR_CLASS_TYPE = "EagleExecutionAnchor"
_HANDLER_ATTR = "_eagle_execution_isolation_handler"
_WIDGET_TYPES = {"STRING", "INT", "FLOAT", "BOOLEAN", "COMBO"}
_CARD_RENDER_META = "eagle_h3_card_render"
_H3_DIRECTOR = "EagleH3DirectorNode"
_H3_NATIVE_START = "EagleH3NativeLoopStartNode"
_H3_NATIVE_END = "EagleH3NativeLoopEndNode"
_CARD_RUN_NAME_BYTES = 120


class _CardRenderError(ValueError):
    """A marked render could not be queued safely."""


class _ReviewPrompt(dict):
    """Keep review metadata off the serialized runnable prompt."""

    def __init__(self, prompt, *, source=None, approval=None, conflicting_approvals=False):
        super().__init__(prompt)
        self.review_source_prompt = source
        self.review_approval_metadata = approval
        self.conflicting_review_approvals = conflicting_approvals


class _AnyType(str):
    def __ne__(self, _other):
        return False


class EagleExecutionAnchor:
    """Internal terminal for an empty run or a node-local task."""

    DEPRECATED = True
    CATEGORY = "_EagleInternal"
    RETURN_TYPES = ()
    FUNCTION = "finish"
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {"optional": {
            "value": (_AnyType("*"), {"forceInput": True}),
            "error": ("STRING",),
        }}

    @classmethod
    def VALIDATE_INPUTS(cls, error=""):
        return error or True

    def finish(self, value=None, error=""):
        if error:
            raise ValueError(error)
        if value is None:
            return {"ui": {"eagle_inactive_execution": [True]}, "result": ()}
        return ()


def _link(value):
    return (isinstance(value, list) and len(value) == 2
            and isinstance(value[0], (str, int)) and isinstance(value[1], int))


def _upstream_scope(prompt, roots, stop_at=()):
    scope = set()
    pending = list(roots)
    while pending:
        key = pending.pop()
        if key in scope or key not in prompt:
            continue
        scope.add(key)
        if key not in stop_at:
            pending.extend(value[0] for value in prompt[key].get("inputs", {}).values() if _link(value))
    return scope


def _downstream_scope(prompt, roots):
    followers = {key: set() for key in prompt}
    for key, entry in prompt.items():
        for value in entry.get("inputs", {}).values():
            if _link(value) and value[0] in followers:
                followers[value[0]].add(key)
    scope = set()
    pending = list(roots)
    while pending:
        key = pending.pop()
        if key in scope:
            continue
        scope.add(key)
        pending.extend(followers[key])
    return scope


def _card_render_markers(prompt):
    return [
        (key, meta[_CARD_RENDER_META]) for key, entry in prompt.items()
        if isinstance(entry, dict)
        and isinstance(meta := entry.get("_meta"), dict)
        and _CARD_RENDER_META in meta
    ]


def _card_render_id(payload, prompt, markers):
    if len(markers) != 1:
        raise _CardRenderError("抽卡渲染每次只能指定一个 H3 导演台。")
    director, marker = markers[0]
    if prompt[director].get("class_type") != _H3_DIRECTOR:
        raise _CardRenderError("抽卡渲染标记必须放在 H3 导演台。")
    if not isinstance(marker, dict) or marker.keys() != {"id", "round"}:
        raise _CardRenderError("抽卡渲染标记无效。")
    prompt_id = marker["id"]
    round_number = marker["round"]
    if not isinstance(prompt_id, str) or type(round_number) is not int or round_number < 1:
        raise _CardRenderError("抽卡渲染的队列 ID 或轮次无效。")
    try:
        canonical_id = str(UUID(prompt_id))
    except ValueError:
        canonical_id = None
    if prompt_id != canonical_id:
        raise _CardRenderError("抽卡渲染的队列 ID 无效。")
    if payload.get("prompt_id") not in (None, prompt_id):
        raise _CardRenderError("抽卡渲染的队列 ID 冲突。")
    return director, prompt_id


def _reject_card_render(payload, error):
    # ComfyUI catches exceptions in on-prompt handlers and otherwise keeps the
    # original graph. A validation error follows its ordinary HTTP 400 path.
    target = "__eagle_card_render_invalid"
    return {
        **payload,
        "prompt_id": None,
        "prompt": {target: {
            "class_type": ANCHOR_CLASS_TYPE,
            "inputs": {"error": error},
            "_meta": {"title": "H3 抽卡渲染"},
        }},
        "partial_execution_targets": [target],
    }


def _card_run_name(prefix, prompt_id, loop):
    prefix = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", prefix).strip(" .") or "eagle_h3_director"
    suffix = (f"-loop-{loop}" if loop else "") + f"-card-{prompt_id}"
    available = _CARD_RUN_NAME_BYTES - len(suffix)
    prefix = prefix.encode("utf-8")[:available].decode("utf-8", errors="ignore").rstrip(" .")
    return prefix + suffix


def _scope_card_render(prompt, director, prompt_id, requested, node_class):
    if requested is not None and (
        not isinstance(requested, list) or any(not isinstance(key, str) for key in requested)
    ):
        raise _CardRenderError("抽卡渲染的执行目标无效。")
    if any(
        not isinstance(entry, dict) or not isinstance(entry.get("class_type"), str)
        or not isinstance(entry.get("inputs", {}), dict)
        for entry in prompt.values()
    ):
        raise _CardRenderError("抽卡渲染的工作流节点格式无效。")
    explicit = set(requested or [])
    directors = {key for key, entry in prompt.items() if entry.get("class_type") == _H3_DIRECTOR}
    starts = {key for key, entry in prompt.items() if entry.get("class_type") == _H3_NATIVE_START}
    owned_starts = set()
    for key in starts:
        plan = prompt[key].get("inputs", {}).get("plan")
        if not _link(plan):
            continue
        plan_directors = _upstream_scope(prompt, [plan[0]], directors) & directors
        if plan_directors == {director}:
            owned_starts.add(key)

    ends = {}
    for key, entry in prompt.items():
        if entry.get("class_type") != _H3_NATIVE_END or (explicit and key not in explicit):
            continue
        flow = entry.get("inputs", {}).get("flow")
        if _link(flow) and flow[0] in owned_starts:
            ends[key] = flow[0]
    if not ends:
        raise _CardRenderError("抽卡渲染需要连接此导演台的原生循环开始和结束节点。")

    selected_starts = set(ends.values())
    downstream = _downstream_scope(prompt, selected_starts)
    other_starts = starts - selected_starts
    targets = []
    scope = set()
    for key, entry in prompt.items():
        if (key not in downstream or (explicit and key not in explicit)
                or not getattr(node_class(entry), "OUTPUT_NODE", False)):
            continue
        upstream = _upstream_scope(prompt, [key])
        if upstream & other_starts:
            continue
        targets.append(key)
        scope.update(upstream)
    if not ends.keys() <= set(targets):
        raise _CardRenderError("抽卡渲染关联了其他原生循环，无法隔离本轮。")

    scoped_prompt = {key: entry for key, entry in prompt.items() if key in scope}
    director_entry = scoped_prompt[director]
    meta = {key: value for key, value in director_entry["_meta"].items() if key != _CARD_RENDER_META}
    scoped_prompt[director] = {**director_entry, "_meta": meta}
    default_prefix = director_entry.get("inputs", {}).get("LLM_HINT")
    for index, key in enumerate(sorted(selected_starts), start=1):
        entry = scoped_prompt[key]
        inputs = entry.get("inputs", {})
        prefix = inputs.get("run_name_override")
        if not isinstance(prefix, str) or not prefix.strip():
            prefix = default_prefix if isinstance(default_prefix, str) else ""
        scoped_prompt[key] = {**entry, "inputs": {
            **inputs,
            "run_name_override": _card_run_name(prefix, prompt_id, index if len(selected_starts) > 1 else 0),
            "resume_policy": "fail",
        }}
    return scoped_prompt, targets, set(ends)


def _editor_request_action(entry):
    if entry.get("class_type") != "EagleImageMaskEditor":
        return None
    value = entry.get("inputs", {}).get("editor_request")
    if not isinstance(value, str) or not value:
        return None
    try:
        request = json.loads(value)
    except (ValueError, RecursionError):
        return None
    if (isinstance(request, dict) and isinstance(request.get("id"), str)
            and request["id"].strip() and request.get("action") in ("preview", "segment", "layers")):
        return request["action"]
    return None


def _has_review_edit_request(entry):
    return (entry.get("class_type") in {"EagleReviewGate", "EagleReviewGateEager", "EagleReviewGateEdit"}
            and not entry.get("inputs", {}).get("确认令牌")
            and isinstance(entry.get("inputs", {}).get("编辑请求"), str)
            and bool(entry["inputs"]["编辑请求"].strip()))


def _review_external_upscale(inputs):
    try:
        request = json.loads(inputs.get("编辑请求", ""))
        recipe = request.get("editor", {}) if isinstance(request, dict) else {}
        upscale = recipe.get("upscale", {}) if isinstance(recipe, dict) else {}
        return isinstance(upscale, dict) and upscale.get("enabled") is True and upscale.get("source") == "external"
    except (TypeError, ValueError, RecursionError):
        return False


def _danbooru_background_control(entry):
    if entry.get("class_type") != "DanbooruVueSearchNode":
        return None
    try:
        controls = json.loads(entry.get("inputs", {}).get("selection_data", ""))
    except (TypeError, ValueError, RecursionError):
        return None
    if not isinstance(controls, dict) or "library_background_request" not in controls:
        return None
    request = controls["library_background_request"]
    return request if isinstance(request, dict) else {}


def make_prompt_filter(eagle_nodes, all_nodes=None, *, reserve_card_id=None):
    registry = all_nodes if all_nodes is not None else eagle_nodes

    def node_class(entry):
        kind = entry.get("class_type")
        return eagle_nodes.get(kind) or registry.get(kind)

    @lru_cache(maxsize=None)
    def required_ports(kind):
        # INPUT_TYPES can scan model directories. Read it once per class and
        # never read it for an entirely isolated node that is already skipped.
        definition = eagle_nodes[kind].INPUT_TYPES()
        ports = []
        for name, spec in definition.get("required", {}).items():
            value_type = spec[0]
            options = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
            if options.get("forceInput") or (
                isinstance(value_type, str) and value_type not in _WIDGET_TYPES
            ):
                ports.append(name)
        return tuple(ports)

    def apply_filter(payload, prompt, markers):
        requested = payload.get("partial_execution_targets")
        card_id = None
        card_ends = set()
        if markers:
            director, card_id = _card_render_id(payload, prompt, markers)
            prompt, requested, card_ends = _scope_card_render(
                prompt, director, card_id, requested, node_class,
            )
        background_ids = [key for key, entry in prompt.items() if _danbooru_background_control(entry) is not None] \
            if "DanbooruVueSearchNode" in eagle_nodes else []
        if background_ids:
            prompt = dict(prompt)
            for key in background_ids:
                entry = prompt[key]
                inputs = entry.get("inputs", {})
                request = _danbooru_background_control(entry)
                valid = (isinstance(request.get("id"), str) and bool(request["id"])
                         and request.get("action", "start") in {"start", "resume"}
                         and str(request.get("node_id") or key) == str(key))
                port = ("local_model" if _link(inputs.get("local_model")) else
                        "clip" if _link(inputs.get("clip")) else
                        "api_config" if _link(inputs.get("api_config")) else None) if valid else None
                kept = {"selection_data": json.dumps({"library_background_request": request}, ensure_ascii=False)}
                if port:
                    kept[port] = inputs[port]
                prompt[key] = {**entry, "inputs": kept}
        review_edit_ids = [key for key, entry in prompt.items() if _has_review_edit_request(entry)] \
            if "EagleReviewGateEdit" in eagle_nodes else []
        if review_edit_ids:
            prompt = dict(prompt)
            for key in review_edit_ids:
                entry = prompt[key]
                original_inputs = entry.get("inputs", {})
                keep_model = _review_external_upscale(original_inputs)
                inputs = {name: value for name, value in original_inputs.items()
                          if name == "编辑请求" or (name == "upscale_model" and keep_model)}
                prompt[key] = {**entry, "class_type": "EagleReviewGateEdit", "inputs": inputs}
        editor_ids = []
        pruned_editor_inputs = False
        if "EagleImageMaskEditor" in eagle_nodes:
            for key, entry in prompt.items():
                if entry.get("class_type") != "EagleImageMaskEditor":
                    continue
                action = _editor_request_action(entry)
                if action:
                    editor_ids.append(key)
                inputs = entry.get("inputs", {})
                # Imported layers persist as files. Only the explicit batch picker
                # needs that wire, and the picker itself needs no base or SAM run.
                if action == "layers":
                    drop = {"image_input", "image_transparency", "sam_model", "clip", "sam_text"}
                else:
                    drop = {"layer_images"}
                    if not _link(inputs.get("image_input")):
                        drop.add("image_transparency")
                if drop.intersection(inputs):
                    if not pruned_editor_inputs:
                        prompt = dict(prompt)
                        pruned_editor_inputs = True
                    kept = {name: value for name, value in inputs.items() if name not in drop}
                    prompt[key] = {**entry, "inputs": kept}
        director_ids = [
            key for key, entry in prompt.items()
            if entry.get("class_type") == "EagleH3DirectorNode"
            and "EagleH3DirectorNode" in eagle_nodes
            and isinstance(request := entry.get("inputs", {}).get("skill_request"), str)
            and request.strip()
        ]
        tool_ids = background_ids or review_edit_ids or editor_ids or director_ids
        if card_id and tool_ids:
            return _reject_card_render(payload, "抽卡渲染与当前导演台或编辑器生成请求冲突。")
        if tool_ids:
            # Keep node tools isolated even when a frontend drops partial targets.
            requested = [key for key in tool_ids if key in (requested or [])] or tool_ids
            scope = _upstream_scope(prompt, requested)
            prompt = {key: entry for key, entry in prompt.items() if key in scope}
        resume_ids = set()
        if not tool_ids and "EagleReviewGateResume" in eagle_nodes:
            gate_types = {"EagleReviewGate", "EagleReviewGateEager", "EagleReviewGateResume"}
            resume_ids = {key for key, entry in prompt.items()
                          if entry.get("class_type") in gate_types
                          and entry.get("inputs", {}).get("确认令牌")}
        if resume_ids:
            if card_id:
                return _reject_card_render(payload, "抽卡渲染与当前预览确认请求冲突。")
            # Some frontend queue wrappers discard partial-execution options.
            # Derive approval scope on the server, so an upstream PreviewImage
            # cannot become a second output root and rerun the sampler.
            downstream = _downstream_scope(prompt, resume_ids)
            allowed = [key for key, entry in prompt.items()
                       if key in downstream and getattr(node_class(entry), "OUTPUT_NODE", False)]
            if requested is not None:
                allowed = [key for key in allowed if key in requested]
            requested = allowed or list(resume_ids)
            prompt = dict(prompt)
            for key in resume_ids:
                entry = prompt[key]
                inputs = {name: value for name, value in entry.get("inputs", {}).items()
                          if name not in {"value", "对比图像", "颜色校准强度", "颜色校准方式",
                                          "图像编辑设置", "编辑请求", "upscale_model"}}
                prompt[key] = {**entry, "class_type": "EagleReviewGateResume", "inputs": inputs}
        pruned_review_inputs = False
        if "EagleReviewGate" in eagle_nodes:
            for key, entry in tuple(prompt.items()):
                if entry.get("class_type") not in {"EagleReviewGate", "EagleReviewGateEager"}:
                    continue
                inputs = entry.get("inputs", {})
                try:
                    recipe = json.loads(inputs.get("图像编辑设置") or "{}")
                    upscale = recipe.get("upscale", {}) if isinstance(recipe, dict) else {}
                    keep_model = (isinstance(upscale, dict) and upscale.get("enabled") is True
                                  and upscale.get("source") == "external")
                except (TypeError, ValueError, RecursionError):
                    keep_model = False
                if not keep_model and "upscale_model" in inputs:
                    if not pruned_review_inputs:
                        prompt = dict(prompt)
                        pruned_review_inputs = True
                    inputs = {name: value for name, value in inputs.items() if name != "upscale_model"}
                    entry = {**entry, "inputs": inputs}
                    prompt[key] = entry
                reference = inputs.get("对比图像")
                no_reference = reference is None
                if _link(reference) and "EagleImageMaskEditor" in registry:
                    source = prompt.get(reference[0], {})
                    source_inputs = source.get("inputs", {})
                    no_reference = (source.get("class_type") == "EagleImageMaskEditor"
                                    and not (source_inputs.get("image") or _link(source_inputs.get("image_input"))))
                if no_reference and any(name in inputs for name in {"对比图像", "颜色校准强度", "颜色校准方式"}):
                    # Without a loaded reference, neither input participates in
                    # execution or pre-validation of the remaining preview.
                    if not pruned_review_inputs:
                        prompt = dict(prompt)
                        pruned_review_inputs = True
                    trimmed = {name: value for name, value in inputs.items()
                               if name not in {"对比图像", "颜色校准强度", "颜色校准方式"}}
                    prompt[key] = {**entry, "inputs": trimmed}
        eagle_ids = {key for key, entry in prompt.items()
                     if entry.get("class_type") in eagle_nodes
                     and entry.get("class_type") != ANCHOR_CLASS_TYPE}
        if not eagle_ids:
            if card_id:
                return _reject_card_render(payload, "抽卡渲染的 H3 节点未注册。")
            return payload
        explicit = set(requested or [])
        parents = {key: set() for key in prompt}
        children = {key: set() for key in prompt}
        for key, entry in prompt.items():
            for value in entry.get("inputs", {}).values():
                if _link(value) and value[0] in prompt:
                    parents[key].add(value[0])
                    children[value[0]].add(key)

        pending = deque()
        for key in eagle_ids:
            if not parents[key] and not children[key] and key not in explicit:
                pending.append(key)
                continue
            entry = prompt[key]
            inputs = entry.get("inputs", {})
            for name in required_ports(entry["class_type"]):
                value = inputs.get(name)
                if value is None or (_link(value) and value[0] not in prompt):
                    pending.append(key)
                    break

        skipped = set()
        while pending:
            key = pending.popleft()
            if key in skipped:
                continue
            skipped.add(key)
            # A consumer must never run using a missing or placeholder result.
            pending.extend(children[key])
            for parent in parents[key]:
                children[parent].discard(key)
                parent_is_output = getattr(node_class(prompt[parent]), "OUTPUT_NODE", False)
                if (not children[parent] and parent not in explicit
                        and (parent in eagle_ids or not parent_is_output)):
                    pending.append(parent)

        remaining = {key: entry for key, entry in prompt.items() if key not in skipped}
        if review_edit_ids and not set(review_edit_ids).issubset(remaining):
            target = "__eagle_review_edit_invalid"
            return {**payload, "prompt": {target: {"class_type": ANCHOR_CLASS_TYPE,
                "inputs": {"error": "图像编辑所需的超分模型依赖不完整，请检查连线。"},
                "_meta": {"title": "预览图像编辑"}}}, "partial_execution_targets": [target]}
        eager_gate_count = 0
        if "EagleReviewGateEager" in eagle_nodes:
            for key, entry in tuple(remaining.items()):
                if (entry.get("class_type") == "EagleReviewGate"
                        and not entry.get("inputs", {}).get("确认令牌")):
                    # A lazy gate gets an early "executing" event while its
                    # upstream sampler is still running. Only approval needs
                    # lazy input; an initial run must wait for actual input.
                    remaining[key] = {**entry, "class_type": "EagleReviewGateEager"}
                    eager_gate_count += 1
        targets = [key for key in (requested or []) if key in remaining]
        if card_id:
            if not card_ends <= set(targets):
                return _reject_card_render(payload, "抽卡渲染的原生循环缺少必要连线。")
            if reserve_card_id is not None and not reserve_card_id(card_id):
                return _reject_card_render(payload, "抽卡渲染的队列 ID 已存在或冲突。")
        anchor_count = 0

        def add_anchor(value=None):
            nonlocal anchor_count
            while True:
                anchor = f"__eagle_execution_{anchor_count}"
                anchor_count += 1
                if anchor not in prompt and anchor not in remaining:
                    break
            remaining[anchor] = {"class_type": ANCHOR_CLASS_TYPE,
                                 "inputs": {} if value is None else {"value": value}}
            return anchor

        # ComfyUI accepts partial targets only when they are OUTPUT_NODEs.
        # Attach an internal terminal to a director/processor rather than
        # queueing the user's whole workflow to run a node-local tool.
        for index, key in enumerate(targets):
            entry = remaining[key]
            cls = node_class(entry)
            if key in eagle_ids and not getattr(cls, "OUTPUT_NODE", False):
                targets[index] = add_anchor([key, 0])

        if requested is not None:
            if not targets and skipped:
                targets = [add_anchor()]
        elif skipped and not any(getattr(node_class(entry), "OUTPUT_NODE", False)
                                 for entry in remaining.values()):
            add_anchor()

        if resume_ids:
            # Keep downstream dependencies such as an upscaler's own model
            # loaders, and exclude every unrelated/upstream execution root.
            scope = _upstream_scope(remaining, targets)
            remaining = {key: entry for key, entry in remaining.items() if key in scope}

        # Only TE's skill input needs a dict. Inline the library's selected
        # Markdown on this edge, leaving the workflow and text fan-out intact.
        # Index 2 was the dedicated output in older API-format prompts.
        adapted_skill = False
        library = eagle_nodes.get("EagleDirectorSkillNode")
        if library is not None:
            inline_skills = {}
            for key, entry in remaining.items():
                if entry.get("class_type") not in ("QwenTE_ImageInfer", "QwenTE_MultiTurnChat"):
                    continue
                inputs = entry.get("inputs", {})
                link = inputs.get("skill加载器")
                if not _link(link) or link[1] not in (1, 2):
                    continue
                source = remaining.get(link[0], {})
                if source.get("class_type") != "EagleDirectorSkillNode":
                    continue
                text = source.get("inputs", {}).get("director_skill", "")
                if not isinstance(text, str):
                    continue  # Never interpret an unresolved input link as Markdown.
                if link[0] not in inline_skills:
                    inline_skills[link[0]] = library.inline_skill(text)
                adapted = dict(inputs)
                if inline_skills[link[0]] is None:
                    adapted.pop("skill加载器")
                else:
                    adapted["skill加载器"] = inline_skills[link[0]]
                remaining[key] = {**entry, "inputs": adapted}
                adapted_skill = True

        if not (card_id or skipped or anchor_count or eager_gate_count or resume_ids or tool_ids
                or pruned_review_inputs or pruned_editor_inputs or adapted_skill):
            return payload
        result = {**payload, "prompt": remaining}
        if card_id:
            result["prompt_id"] = card_id
        if not editor_ids and len(director_ids) == 1 and not payload.get("prompt_id"):
            try:
                request = json.loads(prompt[director_ids[0]]["inputs"]["skill_request"])
                execution_id = request.get("executionId", "") if isinstance(request, dict) else ""
                if isinstance(execution_id, str) and str(UUID(execution_id)) == execution_id:
                    result["prompt_id"] = execution_id
            except (ValueError, RecursionError):
                pass
        if resume_ids:
            lookup = getattr(eagle_nodes["EagleReviewGateResume"], "pending_metadata", None)
            if lookup is not None:
                approvals = [metadata for key in resume_ids
                             if (metadata := lookup(key, prompt[key]["inputs"]["确认令牌"])) is not None]
                if approvals:
                    metadata = approvals[0]
                    if any(candidate != metadata for candidate in approvals[1:]):
                        # ComfyUI uses one hidden metadata context for the job.
                        result["prompt"] = _ReviewPrompt(remaining, conflicting_approvals=True)
                    else:
                        result["prompt"] = _ReviewPrompt(remaining, approval=metadata)
                        result["extra_data"] = {**(payload.get("extra_data") or {}),
                                                "extra_pnginfo": deepcopy(metadata[1])}
        elif eager_gate_count or isinstance(payload["prompt"], _ReviewPrompt):
            # The execution filter can remove nodes and replace the gate type;
            # retain the submitted graph separately for the candidate's export.
            original = payload["prompt"]
            source = getattr(original, "review_source_prompt", None) or original
            result["prompt"] = _ReviewPrompt(remaining, source=deepcopy(dict(source)))
        if requested is not None:
            result["partial_execution_targets"] = targets
        return result

    def filter_prompt(payload):
        prompt = payload.get("prompt")
        if not isinstance(prompt, dict) or not prompt:
            return payload
        markers = _card_render_markers(prompt)
        if not markers:
            return apply_filter(payload, prompt, markers)
        try:
            return apply_filter(payload, prompt, markers)
        except _CardRenderError as error:
            return _reject_card_render(payload, str(error))
        except Exception as error:
            logging.getLogger(__name__).error("H3 card render preparation failed (%s)", type(error).__name__)
            return _reject_card_render(payload, "无法准备 H3 抽卡渲染。")

    return filter_prompt


def register_prompt_filter(server, eagle_nodes, all_nodes=None):
    if not callable(getattr(server, "add_on_prompt_handler", None)):
        return False
    previous = getattr(server, _HANDLER_ATTR, None)
    handlers = getattr(server, "on_prompt_handlers", [])
    if previous in handlers:
        handlers.remove(previous)
    recent_card_ids = deque(maxlen=1024)

    def reserve_card_id(prompt_id):
        if prompt_id in recent_card_ids:
            return False
        queue = getattr(server, "prompt_queue", None)
        current = getattr(queue, "get_current_queue_volatile", None)
        if not callable(current):
            current = getattr(queue, "get_current_queue", None)
        if callable(current) and any(
            item[1] == prompt_id for group in current() for item in group
        ):
            return False
        history = getattr(queue, "get_history", None)
        if callable(history) and prompt_id in history(prompt_id=prompt_id):
            return False
        recent_card_ids.append(prompt_id)
        return True

    run_filter = make_prompt_filter(eagle_nodes, all_nodes, reserve_card_id=reserve_card_id)

    def handler(payload):
        result = run_filter(payload)
        prompt = result.get("prompt", {})
        gates = {key for key, entry in prompt.items() if entry.get("class_type") == "EagleReviewGateEager"}
        if gates and callable(getattr(server, "send_sync", None)):
            registry = all_nodes if all_nodes is not None else eagle_nodes
            roots = result.get("partial_execution_targets")
            if roots is None:
                roots = [key for key, entry in prompt.items()
                         if getattr(eagle_nodes.get(entry.get("class_type")) or registry.get(entry.get("class_type")),
                                    "OUTPUT_NODE", False)]
            scope = _upstream_scope(prompt, roots)
            waiting = gates.intersection(scope)
            client_id = payload.get("client_id") or payload.get("extra_data", {}).get("client_id")
            if waiting and client_id:
                server.send_sync("eagle_preview_waiting", {"node_ids": sorted(waiting)}, client_id)
        return result

    server.add_on_prompt_handler(handler)
    setattr(server, _HANDLER_ATTR, handler)
    return True
