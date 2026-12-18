# -*- coding: utf-8 -*-
"""
H3 循环链路的运行期状态管理：manifest 的初始化、加载、推进、保存。
"""

import json
import hashlib
import os
import re
import secrets
import time
from datetime import datetime
from pathlib import Path

from ..utils import ensure_dir, is_safe_path, generate_unique_filename
from ..h3_director_node import H3_PLAN_TYPE
from ..logger import logger

from .constants import MANIFEST_VERSION, RESUME_POLICIES


_RUNTIME_STATE_KEYS = frozenset(("previous_frames", "previous_latent", "previous_audio"))
_APPROVED_DECISIONS = frozenset(("approved", "approve", "auto", "approve_stop"))


def _safe_run_name(name):
    """把任意字符串处理成适合目录名的 run_name。"""
    name = str(name or "").strip()
    if not name:
        return generate_unique_filename("eagle_h3_pipeline", "").rsplit(".", 1)[0]
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", name)
    name = name.strip(" .")
    return name or "eagle_h3_pipeline"


def _manifest_path(base_dir):
    return Path(base_dir) / "manifest.json"


def _validate_plan(plan):
    """校验传入的是合法的 H3_CHAIN_PLAN dict。"""
    if not isinstance(plan, dict):
        raise ValueError("plan 必须是 dict")
    if plan.get("version") not in (1, 2):
        raise ValueError(f"不支持的 plan 版本: {plan.get('version')}")
    shots = plan.get("shots")
    if not isinstance(shots, list) or not shots:
        raise ValueError("plan.shots 必须是非空列表")
    compatibility = plan.get("compatibility") or {}
    if not isinstance(compatibility, dict):
        raise ValueError("plan.compatibility 必须是 dict")
    return plan


_SHOT_RESUME_KEYS = (
    "id", "prompt_hash", "seed", "steps", "raw_frames", "delivered_frames",
    "context_length", "continuation_mode", "audio_context_length", "continuation_video",
)


def _resume_compatibility(plan):
    compatibility = plan.get("compatibility")
    if isinstance(compatibility, dict) and compatibility.get("mute_output") is False:
        return {key: value for key, value in compatibility.items() if key != "mute_output"}
    return compatibility


def _first_changed_shot(old_plan, new_plan):
    """Return the earliest checkpoint index invalidated by a plan change."""
    old_plan = old_plan if isinstance(old_plan, dict) else {}
    new_plan = new_plan if isinstance(new_plan, dict) else {}
    if _resume_compatibility(old_plan) != _resume_compatibility(new_plan):
        return 0
    if old_plan.get("reference_media") != new_plan.get("reference_media"):
        return 0
    old_shots = old_plan.get("shots") or []
    new_shots = new_plan.get("shots") or []
    shared = min(len(old_shots), len(new_shots))
    for index in range(shared):
        old = old_shots[index] if isinstance(old_shots[index], dict) else {}
        new = new_shots[index] if isinstance(new_shots[index], dict) else {}
        if any(old.get(key) != new.get(key) for key in _SHOT_RESUME_KEYS):
            return index
    if len(old_shots) != len(new_shots):
        return shared
    return None


def _default_state(plan, base_dir, mode="auto", max_shots=0, run_name=None):
    """从 plan 构建初始运行状态。"""
    total = len(plan["shots"])
    if max_shots and max_shots < total:
        total = max_shots
    return {
        "version": MANIFEST_VERSION,
        # Runtime identity must match the actual checkpoint directory.  The
        # authored plan name is still retained inside ``plan`` for provenance.
        "run_name": run_name or plan.get("run_name", "eagle_h3_pipeline"),
        "base_dir": str(base_dir),
        "mode": mode if mode in ("auto", "interactive") else "auto",
        "current_index": 0,
        "reroll_index": None,
        "stop": False,
        "total_shots": total,
        "plan": plan,
        "shots": [],
        "shot_overrides": {},
        "seed_overrides": {},
        "checkpoint_history": [],
        "created_at": datetime.now().isoformat(),
        "updated_at": datetime.now().isoformat(),
    }


def _normalize_shot_bounds(state, plan=None, max_shots=0,
                           use_plan_count=False):
    """Keep persisted loop bounds consistent with the effective plan."""
    plan = plan if isinstance(plan, dict) else (state.get("plan") or {})
    shots = plan.get("shots") or []
    plan_total = len(shots)
    if plan_total < 1:
        raise ValueError("plan.shots 必须是非空列表")

    configured_limit = int(max_shots or 0)
    stored_total = int(state.get("total_shots", 0) or 0)
    if configured_limit > 0:
        total = min(plan_total, configured_limit)
    elif use_plan_count or stored_total < 1 or stored_total > plan_total:
        total = plan_total
    else:
        total = stored_total

    current = int(state.get("current_index", 0) or 0)
    state["total_shots"] = total
    state["current_index"] = max(0, min(current, total))
    return state


def is_approved_shot(shot):
    return str(shot.get("decision") or "").strip().lower() in _APPROVED_DECISIONS


def _resume_stopped_state(state):
    approved = {
        int(shot.get("index", -1)) for shot in state["shots"]
        if isinstance(shot, dict) and is_approved_shot(shot)
    }
    cursor = state["current_index"]
    total = state["total_shots"]
    # Older manifests intentionally left their cursor on the last reviewed
    # scene so the partial assembler knew whether to include that take.
    while cursor < total and cursor in approved:
        cursor += 1
    state["current_index"] = cursor
    state["reroll_index"] = None
    state["stop"] = False
    state["awaiting_review"] = False
    state.pop("pending_decision", None)
    state.pop("assemble_partial_on_stop", None)
    if cursor < total:
        state["manifest_status"] = "running"


def init_state(plan, output_root, run_name_override="", resume_policy="resume", mode="auto", max_shots=0):
    """
    根据 plan 初始化或恢复一个运行状态。
    - output_root: 默认 ComfyUI output 目录。
    - resume_policy: fail / overwrite / resume。
    - run_name: 优先用 run_name_override，否则 plan.run_name，否则自动生成。
    """
    plan = _validate_plan(plan)

    run_name = _safe_run_name(run_name_override or plan.get("run_name"))
    base_dir = Path(output_root) / "h3_eagle_chains" / run_name
    base_dir.mkdir(parents=True, exist_ok=True)

    # 路径安全：确保 base_dir 仍在 output_root 下
    if not is_safe_path(str(base_dir)):
        # is_safe_path 默认以当前工作目录为基准，对 output 目录可能过严；
        # 这里额外做 realpath 兜底。
        real_root = Path(output_root).resolve()
        real_base = base_dir.resolve()
        if real_root not in [real_base, *real_base.parents]:
            raise ValueError(f"非法输出路径: {base_dir}")

    manifest_file = _manifest_path(base_dir)

    if manifest_file.exists():
        if resume_policy == "fail":
            raise FileExistsError(f"manifest 已存在: {manifest_file}，请调整 run_name")
        if resume_policy == "overwrite":
            logger.info(f"[H3Chain] 覆盖已有运行: {run_name}")
            state = _default_state(
                plan, base_dir, mode=mode, max_shots=max_shots, run_name=run_name
            )
            save_state(state)
            return state
        # resume：加载已有状态，但 plan 可能被更新，这里合并 plan
        old = load_state(base_dir)
        was_stopped = old.get("stop") or old.get("pending_decision") == "stop"
        # 如果 plan 的生成合同有变化，从最早受影响镜头起失效旧检查点。
        # 不能只依赖 plan_hash：旧版 manifest 可能没有 hash，或者曾错误
        # 复用了 hash。
        old_plan = old.get("plan") or {}
        new_hash = plan.get("plan_hash")
        old_hash = old_plan.get("plan_hash")
        invalid_from = _first_changed_shot(old_plan, plan)
        hash_changed = bool(new_hash and old_hash and new_hash != old_hash)
        if hash_changed or invalid_from is not None:
            invalidation_note = (
                f"从场景 {invalid_from + 1} 起失效旧检查点"
                if invalid_from is not None
                else "镜头合同未变，保留旧检查点"
            )
            logger.info(
                f"[H3Chain] plan 已变更 "
                f"({str(old_hash or '-')[:8]} -> {str(new_hash or '-')[:8]})，"
                f"{invalidation_note}"
            )
            if invalid_from is not None:
                old["shots"] = [
                    item for item in old.get("shots", [])
                    if int(item.get("index", -1)) < invalid_from
                ]
                old["current_index"] = min(int(old.get("current_index", 0)), invalid_from)
                old["reroll_index"] = None
                old["stop"] = False
                old.pop("pending_decision", None)
                for key in ("shot_overrides", "seed_overrides"):
                    old[key] = {
                        str(index): value
                        for index, value in (old.get(key) or {}).items()
                        if int(index) < invalid_from
                    }
                old["invalidated_from"] = invalid_from
        old["plan"] = plan
        # Keep review events, final filenames and resume lookup in the same
        # namespace as the directory selected by run_name_override.
        old["run_name"] = run_name
        # 每次从导演台恢复时，以本次 plan.shots 为镜头数权威来源。
        # 这也修复旧版 manifest 中 total_shots=0 造成的 1/0 假完成。
        _normalize_shot_bounds(
            old, plan=plan, max_shots=max_shots, use_plan_count=True
        )
        if was_stopped:
            _resume_stopped_state(old)
        old["mode"] = mode if mode in ("auto", "interactive") else old.get("mode", "auto")
        old["updated_at"] = datetime.now().isoformat()
        save_state(old)
        return old

    state = _default_state(
        plan, base_dir, mode=mode, max_shots=max_shots, run_name=run_name
    )
    save_state(state)
    return state


def load_state(base_dir):
    """从 manifest.json 加载状态。"""
    path = _manifest_path(base_dir)
    if not path.exists():
        raise FileNotFoundError(f"manifest 不存在: {path}")
    with open(path, "r", encoding="utf-8") as f:
        state = json.load(f)
    if not isinstance(state, dict):
        raise ValueError("manifest 不是有效的 JSON 对象")
    # 兼容：补齐缺失字段
    state.setdefault("base_dir", str(base_dir))
    state.setdefault("version", MANIFEST_VERSION)
    state.setdefault("current_index", 0)
    state.setdefault("reroll_index", None)
    state.setdefault("stop", False)
    state.setdefault("shots", [])
    state.setdefault("shot_overrides", {})
    state.setdefault("seed_overrides", {})
    state.setdefault("checkpoint_history", [])
    state.setdefault("mode", "auto")
    _normalize_shot_bounds(state)
    return state


def save_state(state):
    """原子写 manifest.json，不把动态循环张量塞进 JSON 清单。"""
    path = _manifest_path(state["base_dir"])
    tmp = path.with_suffix(f".tmp.{os.getpid()}.{secrets.token_hex(8)}")
    state["updated_at"] = datetime.now().isoformat()
    persisted = {
        key: value for key, value in state.items()
        if key not in _RUNTIME_STATE_KEYS
    }
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(persisted, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        # On Windows a reader can hold the manifest open during replacement.
        for attempt in range(5):
            try:
                os.replace(tmp, path)
                return path
            except PermissionError as error:
                if getattr(error, "winerror", None) not in (5, 32, 33) or attempt == 4:
                    raise
                time.sleep(0.02 * (attempt + 1))
    finally:
        tmp.unlink(missing_ok=True)


def shot_params(state):
    """获取当前镜头的 plan 参数。"""
    plan = state.get("plan") or {}
    shots = plan.get("shots") or []
    idx = state.get("current_index", 0)
    if not (0 <= idx < len(shots)):
        return None
    shot = dict(shots[idx])
    overrides = state.get("shot_overrides") or {}
    shot_override = overrides.get(str(idx), overrides.get(idx, {}))
    if isinstance(shot_override, dict):
        shot.update(shot_override)
    seed_overrides = state.get("seed_overrides") or {}
    effective_seed = seed_overrides.get(str(idx), seed_overrides.get(idx, shot.get("seed", 0)))
    compat = plan.get("compatibility") or {}
    anchor = compat.get("anchor_mode", "head")
    global_blend = int(compat.get("video_blend_frames", 0) or 0) if anchor == "head" else 0
    context_length = shot.get("context_length")
    if context_length in (None, ""):
        context_length = compat.get("context_length", 0)
    return {
        "index": idx,
        "total": state.get("total_shots", len(shots)),
        "shot": shot,
        "effective_seed": int(effective_seed or 0),
        "compatibility": compat,
        "blend_frames": shot.get("blend_frames", global_blend),
        "context_length": context_length,
        "continuation_mode": shot.get("continuation_mode") or compat.get("continuation_mode", "guide"),
        "fps": int(compat.get("fps", 24) or 24),
        "width": int(compat.get("width", 1080) or 1080),
        "height": int(compat.get("height", 1920) or 1920),
    }


def _valid_h3_length(value):
    return 5 <= value <= 3592 and value % 17 == 5


def apply_shot_overrides(state, prompt="", seed=None, length=0):
    """Apply review-time overrides without mutating the Director plan snapshot."""
    idx = int(state.get("current_index", 0) or 0)
    params = shot_params(state)
    if params is None:
        raise ValueError("无当前镜头，无法应用重试参数")

    overrides = state.setdefault("shot_overrides", {})
    current = dict(overrides.get(str(idx), overrides.get(idx, {})) or {})
    authored_shot = state["plan"]["shots"][idx]
    effective_shot = params["shot"]
    prompt = str(prompt or "").strip()
    if prompt:
        if prompt == str(authored_shot.get("prompt") or "").strip():
            current.pop("prompt", None)
            current.pop("prompt_hash", None)
        else:
            current["prompt"] = prompt
            current["prompt_hash"] = hashlib.sha256(prompt.encode("utf-8")).hexdigest()

    requested = int(length or 0)
    if (isinstance(length, float) and length != requested) or (requested and not _valid_h3_length(requested)):
        raise ValueError(
            f"H3 length={length} 无效；必须为 0 或位于 5..3592 且满足 17k+5（length % 17 == 5）"
        )
    current_raw = int(effective_shot.get("raw_frames", effective_shot.get("length", 0)) or 0)
    if requested and requested != current_raw:
        context = 0
        if (idx > 0 or state.get("external_context")) and params["compatibility"].get("anchor_mode", "head") == "head":
            context = int(effective_shot.get("context_trim_frames", params["context_length"]) or 0)
        if requested <= context:
            raise ValueError(f"H3 length={requested} 必须大于片头上下文 {context} 帧")
        generated_seconds = requested / params["fps"]
        current.update({
            "raw_frames": requested,
            "length": requested,
            "delivered_frames": requested - context,
            "context_trim_frames": context,
            "tail_trim_frames": 0,
            "generated_duration_seconds": generated_seconds,
            "audio_duration_seconds": generated_seconds,
        })
        current.pop("duration_seconds", None)  # Drop the legacy generation-time alias.

    overrides.pop(idx, None)
    if current:
        overrides[str(idx)] = current
    else:
        overrides.pop(str(idx), None)

    if seed is not None and int(seed) >= 0:
        state.setdefault("seed_overrides", {})[str(idx)] = int(seed)
    return state


def restore_from_scene(state, scene_number):
    """Resume by regenerating the requested one-based scene, preserving older approvals."""
    total = int(state.get("total_shots", 0) or 0)
    scene_number = int(scene_number or 0)
    if not 1 <= scene_number <= total:
        raise ValueError(f"恢复场景必须介于 1..{total}")
    index = scene_number - 1
    state["shots"] = [
        item for item in state.get("shots", [])
        if int(item.get("index", -1)) < index
    ]
    state["current_index"] = index
    state["reroll_index"] = index
    state["stop"] = False
    state.pop("pending_decision", None)
    # Runtime tails belong to the most recently accepted scene, not necessarily
    # the predecessor of the requested resume position. Reload its checkpoint.
    state.pop("previous_frames", None)
    state.pop("previous_latent", None)
    state["restored_from_scene"] = scene_number
    return state


def advance(state, decision=None):
    """
    推进运行状态。
    decision: None / "approve" / "retry" / "reroll" / "stop"。
    返回 (state, loop_again, done)。
    """
    if decision not in (None, "approve", "retry", "reroll", "stop"):
        raise ValueError(f"无效审片决策 {decision!r}，循环不推进")
    state["reroll_index"] = None

    if decision == "stop":
        state["stop"] = True
        return state, False, True

    if decision in ("retry", "reroll"):
        # 保持 current_index 不变，重跑当前镜头
        state["reroll_index"] = state["current_index"]
        if decision == "reroll":
            overrides = state.setdefault("seed_overrides", {})
            overrides[str(state["current_index"])] = secrets.randbits(63)
        return state, True, False

    # 正常前进
    state["current_index"] += 1
    if state["current_index"] >= state["total_shots"]:
        return state, False, True
    return state, True, False


def record_shot_result(state, clip_path, delivered_frames=0, decision="approved", meta=None):
    """在 SegmentCheckpoint 后记录单镜结果。"""
    idx = state.get("current_index", 0)
    previous = next(
        (item for item in state.get("shots", []) if int(item.get("index", -1)) == idx),
        None,
    )
    revisions = list((previous or {}).get("revisions") or [])
    if previous and not revisions and previous.get("clip"):
        revisions.append({
            "revision": int(previous.get("active_revision", 1) or 1),
            "clip": str(previous.get("clip")),
            "delivered_frames": int(previous.get("delivered_frames", 0) or 0),
            "decision": str(previous.get("decision") or "approved"),
            "timestamp": str(previous.get("timestamp") or datetime.now().isoformat()),
            "seed": int(previous.get("seed", 0) or 0),
        })
    next_revision = max([int(item.get("revision", 0) or 0) for item in revisions] + [0]) + 1
    revision_number = int((meta or {}).get("revision", next_revision) or next_revision)
    revision = {
        "revision": revision_number,
        "clip": str(clip_path),
        "delivered_frames": int(delivered_frames),
        "decision": decision,
        "timestamp": datetime.now().isoformat(),
    }
    entry = {
        "index": idx,
        "clip": str(clip_path),
        "delivered_frames": int(delivered_frames),
        "decision": decision,
        "timestamp": datetime.now().isoformat(),
        "active_revision": revision_number,
    }
    params = shot_params(state)
    if params and isinstance(params.get("shot"), dict):
        shot = params["shot"]
        entry["shot_id"] = shot.get("id", "")
        entry["prompt_hash"] = shot.get("prompt_hash", "")
        entry["generation_fingerprint"] = (
            params.get("compatibility", {}).get("generation_fingerprint", "")
        )
        entry["seed"] = int(params.get("effective_seed", shot.get("seed", 0)) or 0)
    if isinstance(meta, dict):
        entry.update(meta)
        revision.update(meta)
    revisions.append(revision)
    entry["revisions"] = revisions
    state.setdefault("checkpoint_history", []).append({
        "index": idx,
        "revision": revision_number,
        "clip": str(clip_path),
        "timestamp": revision["timestamp"],
    })
    # 去重：按 index 替换
    state["shots"] = [s for s in state["shots"] if s.get("index") != idx]
    state["shots"].append(entry)
    state["shots"].sort(key=lambda s: s["index"])
    return entry


def build_summary(state):
    """生成人类可读的 summary。"""
    total = state.get("total_shots", 0)
    idx = state.get("current_index", 0)
    done = state.get("stop") or idx >= total
    shots = state.get("shots", [])
    current_scene = min(idx + 1, total) if total else 0
    return (
        f"run={state.get('run_name')} | "
        f"mode={state.get('mode')} | "
        f"index={current_scene}/{total} | "
        f"completed={len(shots)} | "
        f"done={'是' if done else '否'}"
    )


__all__ = [
    "init_state",
    "load_state",
    "save_state",
    "shot_params",
    "is_approved_shot",
    "advance",
    "record_shot_result",
    "apply_shot_overrides",
    "restore_from_scene",
    "build_summary",
]
