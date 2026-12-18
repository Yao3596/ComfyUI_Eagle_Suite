"""Durable annotation progress; inference runs only as native ComfyUI jobs.

Only scalar progress is checkpointed. Selected model graphs remain in memory and
must be explicitly reattached after a restart; no daemon thread invokes an LLM.
"""
import asyncio
import json
import math
import sqlite3
import sys
import threading
import time
import uuid
from copy import deepcopy


RESOURCE = "background_annotations"
BATCH_CLASS = "EagleDanbooruAnnotationBatch"
ACTIVE = frozenset({"queued", "running", "pausing", "retrying"})
_FIELDS = frozenset({"job_id", "request_id", "node_id", "status", "scope", "batch", "cursor",
    "processed", "applied", "skipped", "remaining", "total", "errors", "message", "error_code", "error_stage", "error_details",
    "updated_at", "auto_approve", "completed_batches", "phase", "phase_started_at", "batch_started_at",
    "last_saved_at", "last_batch_seconds", "current_batch_size", "effective_batch",
    "retry_at", "retry_delay_seconds", "success_streak"})
_TIMING_DEFAULTS = {"phase_started_at": 0, "batch_started_at": 0, "last_saved_at": 0,
                    "last_batch_seconds": 0, "current_batch_size": 0}
_RETRY_DEFAULTS = {"retry_at": 0, "retry_delay_seconds": 0, "success_streak": 0}
_RETRYABLE_ANNOTATIONS = frozenset({"model_output_empty", "annotation_json_invalid", "model_output_truncated",
    "annotation_count_mismatch", "annotation_tag_mismatch", "annotation_schema_invalid", "annotation_rating_conflict"})

_ANNOTATION_ERRORS = {
    "model_output_empty": ("模型返回了空内容；请检查聊天模板或思考输出设置，本批未写入。", "parse"),
    "annotation_json_invalid": ("模型未返回可用的 JSON 标签数组；请检查是否只输出了说明文字，或缩小单批数量，本批未写入。", "parse"),
    "api_non_json": ("模型服务返回空内容或非 JSON 响应；请检查 Base URL 和模型名，本批未写入。", "generate"),
    "api_envelope_invalid": ("模型服务响应缺少有效 choices；请检查 OpenAI 兼容接口，本批未写入。", "generate"),
    "model_output_truncated": ("模型输出被截断；请缩小单批数量，本批未写入。", "generate"),
    "annotation_count_mismatch": ("模型返回的标签数量与本批数量不符；请缩小单批数量，本批未写入。", "save"),
    "annotation_tag_mismatch": ("模型增加、遗漏或重复了标签；标签名称必须与输入完全一致，本批未写入。", "save"),
    "annotation_schema_invalid": ("模型返回的分类、置信度或翻译字段结构无效；请检查模型是否按注释格式输出，本批未写入。", "save"),
    "annotation_rating_conflict": ("模型返回的人物分类与评级冲突，本批未写入。", "save"),
}
_ERROR_STAGES = frozenset({"candidates", "generate", "parse", "save", "queue"})
_ANNOTATION_FIELDS = frozenset({"name", "cn_name", "facets", "confidence", "kind", "rating", "note"})
_LIBRARY_ERRORS = {
    "模型返回数量不符，整批未写入；请缩小批次重试": "annotation_count_mismatch",
    "模型增加/重复了未知标签，整批未写入": "annotation_tag_mismatch",
    "模型分类/置信度/翻译结构无效，整批未写入": "annotation_schema_invalid",
    "人物全年龄/成人向 facet 与评级冲突，整批未写入": "annotation_rating_conflict",
}


def _safe_error_details(details):
    """Allow diagnostic counts/field names, never upstream text or credentials."""
    if not isinstance(details, dict):
        return {}
    result = {key: value for key, value in details.items()
              if key in {"expected", "received", "row_index", "output_chars"}
              and type(value) is int and 0 <= value <= 1_000_000_000}
    if type(details.get("field")) is str and details["field"] in _ANNOTATION_FIELDS:
        result["field"] = details["field"]
    if isinstance(details.get("fields"), (list, tuple)):
        result["fields"] = list(dict.fromkeys(value for value in details["fields"]
                                             if type(value) is str and value in _ANNOTATION_FIELDS))
    return result


class AnnotationError(ValueError):
    """An explicitly safe annotation error; arbitrary exception text is private."""
    def __init__(self, code, *, stage=None, details=None):
        if type(code) is not str or code not in _ANNOTATION_ERRORS:
            raise ValueError("未知的注释诊断代码。")
        message, default_stage = _ANNOTATION_ERRORS[code]
        if stage is not None and (type(stage) is not str or stage not in _ERROR_STAGES):
            raise ValueError("未知的注释诊断阶段。")
        self.code, self.stage = code, stage or default_stage
        self.details = _safe_error_details(details)
        super().__init__(message)


def _annotation_diagnostic(error, phase, rows=None, payload=None):
    if type(error) is AnnotationError and error.code in _ANNOTATION_ERRORS:
        return (error.code, error.stage if error.stage in _ERROR_STAGES else phase,
                _safe_error_details(error.details), _ANNOTATION_ERRORS[error.code][0])
    # These exact library-owned strings are static schema errors. Do not expose
    # arbitrary ValueError text from model runtimes or compatible API servers.
    if phase == "save" and type(error) is ValueError and len(error.args) == 1 and type(error.args[0]) is str:
        code = _LIBRARY_ERRORS.get(error.args[0])
        if code:
            details = _safe_error_details(getattr(error, "annotation_details", {}))
            if code == "annotation_count_mismatch" and isinstance(rows, list) and isinstance(payload, list):
                details.update(expected=len(rows), received=len(payload))
            return code, phase, details, _ANNOTATION_ERRORS[code][0]
    return type(error).__name__, phase, {}, "本批未完成；请检查模型设置。"


def background_request(selection_data):
    try:
        value = json.loads(selection_data) if isinstance(selection_data, str) else selection_data
    except (TypeError, ValueError, RecursionError):
        return None
    request = value.get("library_background_request") if isinstance(value, dict) else None
    return request if isinstance(request, dict) else None


def capture_model_graph(prompt, node_id, preferred):
    """Capture only the explicitly selected transport's upstream graph."""
    if not isinstance(prompt, dict):
        raise ValueError("请从画布节点显式启动后台补全，以保存已连接的模型分支。")
    node = prompt.get(str(node_id), {})
    link = node.get("inputs", {}).get(preferred) if isinstance(node, dict) else None
    if not (isinstance(link, list) and len(link) == 2 and type(link[1]) is int):
        raise ValueError("请连接本地模型或 API 配置端口后再启动后台补全。")
    pending, scope = [str(link[0])], set()
    while pending:
        key = pending.pop()
        if key in scope or key == str(node_id) or not isinstance(prompt.get(key), dict):
            continue
        scope.add(key)
        for value in prompt[key].get("inputs", {}).values():
            if isinstance(value, list) and len(value) == 2 and type(value[1]) is int:
                pending.append(str(value[0]))
    if str(link[0]) not in scope:
        raise ValueError("所选模型的上游分支无效。")
    return {key: deepcopy(prompt[key]) for key in scope}, preferred, deepcopy(link)


class BackgroundController:
    def __init__(self, library_factory, infer, enqueue=None, cancel=None, probe=None, on_saved=None):
        self.library_factory, self.infer = library_factory, infer
        self.enqueue = enqueue or self._native_enqueue
        self.cancel = cancel or self._native_cancel
        self.probe = probe or self._native_probe
        self.on_saved = on_saved
        self.lock = threading.RLock()
        self.context = None
        self.state = {key: value for key, value in library_factory().checkpoint(RESOURCE).items() if key in _FIELDS}
        approval_changed = bool(self.state) and self.state.get("auto_approve") is not True
        if self.state:
            self.state["auto_approve"] = True
            for key, value in _TIMING_DEFAULTS.items():
                self.state.setdefault(key, value)
            for key, value in _RETRY_DEFAULTS.items():
                self.state.setdefault(key, value)
            target = self.state.get("batch", 20)
            target = target if type(target) is int and 1 <= target <= 50 else 20
            effective = self.state.get("effective_batch", target)
            self.state["effective_batch"] = effective if type(effective) is int and 1 <= effective <= target else target
            self.state.setdefault("phase", self.state.get("status", "paused"))
        if self.state.get("status") in ACTIVE:
            self.state.update(status="needs_resume", message="服务已重启；请连接模型并点击继续以恢复断点。")
            # The interrupted batch has no known finish time. Never include
            # server downtime in an alleged current-batch duration.
            self._set_phase("needs_resume", batch_started_at=0, current_batch_size=0)
            self._persist()
        elif approval_changed:
            self._persist()

    def _persist(self):
        self.state["updated_at"] = time.time()
        self.library_factory().save_checkpoint(RESOURCE, {key: self.state[key] for key in _FIELDS if key in self.state})

    def _persist_or_pause(self):
        """A failed checkpoint must never leave an apparently active worker."""
        try:
            self._persist()
            return True
        except Exception:
            self.state.update(status="paused", error_code="storage_error", error_stage="save", error_details={},
                              message="本地词库断点无法保存，后台已暂停；请检查磁盘或数据库后继续。")
            self._finish_batch_timing("paused")
            self.context = None
            return False

    def _set_phase(self, phase, **values):
        self.state.update(phase=phase, phase_started_at=time.time(), **values)

    def _finish_batch_timing(self, phase, *, record=True):
        now = time.time()
        started = self.state.get("batch_started_at", 0)
        if record and started:
            self.state["last_batch_seconds"] = max(0, now - started)
        self.state.update(phase=phase, phase_started_at=now, batch_started_at=0, current_batch_size=0)
        if phase != "retrying":
            self.state.update(retry_at=0, retry_delay_seconds=0)
        return now

    def status(self):
        with self.lock:
            context = self.context
            if (context and self.state.get("status") == "queued" and context.get("prompt_id")
                    and not context.get("scheduling") and time.time() - context.get("queued_at", time.time()) > 2):
                location = self.probe(context["prompt_id"])
                if location in {"missing", "error"}:
                    self.state.update(status="paused", error_code="queue_removed" if location == "missing" else "native_error",
                                      error_stage="queue", error_details={},
                                      message="排队任务已移除或模型执行失败；断点已保留，请点击继续。")
                    self._finish_batch_timing("paused")
                    self.context = None
                    self._persist()
            result = deepcopy(self.state) or {"status": "idle", "message": "尚未启动后台补全"}
            for key, value in _TIMING_DEFAULTS.items():
                result.setdefault(key, value)
            result.setdefault("phase", result["status"])
            now = time.time()
            result.update(server_time=now, batch_elapsed_seconds=max(0, now - result["batch_started_at"])
                          if result["batch_started_at"] else 0)
            result.update(running=result["status"] in ACTIVE,
                          needs_reattach=self.context is None and result["status"] not in {"idle", "completed"},
                          can_resume=result["status"] in {"paused", "error", "needs_resume"})
            return result

    def start(self, request, node_id, graph, port, link):
        request_id = request.get("id")
        action = request.get("action", "start")
        if (not isinstance(request_id, str) or not 0 < len(request_id) <= 128
                or action not in {"start", "resume"} or request.get("scope", "all") != "all"
                or str(request.get("node_id") or node_id) != str(node_id)):
            raise ValueError("后台补全请求无效，或请求属于另一个节点。")
        batch = request.get("batch", 20)
        if type(batch) is not int or not 1 <= batch <= 50:
            raise ValueError("后台补全单批数量需要在 1 到 50 之间。")
        # Old workflow widgets/checkpoints may still contain false. All new
        # translations are now stored as usable annotations immediately.
        auto_approve = True
        with self.lock:
            if self.state.get("request_id") == request_id or (action == "start" and self.state.get("job_id") == request_id):
                return self.status()
            if self.context is not None or self.state.get("status") in ACTIVE:
                raise ValueError("已有后台补全任务，请先暂停后再启动或继续。")
            if action == "resume":
                if not self.state.get("job_id") or (request.get("job_id") and request["job_id"] != self.state["job_id"]):
                    raise ValueError("后台补全断点已失效，请重新启动。")
                if self.state.get("status") == "completed":
                    return self.status()
                state = {**self.state, "request_id": request_id, "node_id": str(node_id), "batch": batch}
            else:
                state = {"job_id": request_id, "request_id": request_id, "node_id": str(node_id), "scope": "all", "batch": batch,
                         "cursor": "", "processed": 0, "applied": 0, "skipped": 0, "errors": 0, "completed_batches": 0,
                         **_TIMING_DEFAULTS}
            state.setdefault("completed_batches", 0)
            effective = state.get("effective_batch", batch)
            state["effective_batch"] = min(batch, effective) if type(effective) is int and effective >= 1 else batch
            state.setdefault("success_streak", 0)
            remaining = self.library_factory().background_candidate_count(scope="all", after=state.get("cursor", ""))
            state.update(remaining=remaining, total=state["processed"] + remaining, status="queued",
                         message="后台补全已排队；每批完成后自动继续。", error_code="", error_stage="", error_details={},
                         auto_approve=auto_approve, retry_at=0, retry_delay_seconds=0)
            self.state = state
            self._set_phase("queued", batch_started_at=0, current_batch_size=0)
            self.context = {"job_id": state["job_id"], "graph": deepcopy(graph), "port": port, "link": deepcopy(link),
                            "ticket": "", "prompt_id": None, "inflight": False, "scheduling": False, "pause": False}
            if not self._persist_or_pause():
                return self.status()
            self._schedule()
            return self.status()

    def pause(self, job_id=None):
        with self.lock:
            if job_id and self.state.get("job_id") != job_id:
                raise ValueError("后台补全任务已更换，请刷新状态。")
            context = self.context
            if not context:
                return self.status()
            context["pause"] = True
            self.state.update(status="pausing" if context["inflight"] else "paused",
                              message="当前批次完成后暂停。" if context["inflight"] else "已暂停，断点已保留。")
            if not context["inflight"]:
                self._finish_batch_timing("paused")
                self.context = None
                if context.get("prompt_id"):
                    self.cancel(context["prompt_id"])
            self._persist_or_pause()
            return self.status()

    def _schedule(self, after_prompt_id=None, delay=0):
        context = self.context
        if not context or context["pause"]:
            return
        context.update(ticket=uuid.uuid4().hex, scheduling=True, prompt_id=None)
        try:
            self.enqueue(self, context, after_prompt_id, delay)
        except Exception as error:
            self._queue_failed(context, type(error).__name__)

    def _queue_failed(self, context, code):
        with self.lock:
            if self.context is context:
                self.state.update(status="paused", error_code=str(code), error_stage="queue", error_details={},
                                  message="后台任务未能排队；断点已保留，请点击继续。")
                self._finish_batch_timing("paused")
                self.context = None
                self._persist_or_pause()

    def run_batch(self, job_id, ticket, api_config=None, local_model=None, clip=None):
        with self.lock:
            context = self.context
            if (not context or context["job_id"] != job_id or context["ticket"] != ticket
                    or context["pause"] or context["inflight"]):
                return self.status()
            context["inflight"] = True
            self.state.update(status="running", message="正在标注当前批次；完成后自动继续。", retry_at=0, retry_delay_seconds=0)
            self._set_phase("candidates", batch_started_at=time.time(), current_batch_size=0)
            if not self._persist_or_pause():
                context["inflight"] = False
                return self.status()
            cursor, batch = self.state.get("cursor", ""), self.state["effective_batch"]
        phase, rows, payload = "candidates", None, None
        try:
            library = self.library_factory()
            rows = library.background_candidates(batch, after=cursor, scope="all")
            if not rows:
                remaining = library.background_candidate_count(scope="all")
                with self.lock:
                    context["inflight"] = False
                    if remaining:
                        self.state.update(cursor="", remaining=remaining, total=self.state["processed"] + remaining,
                                          status="paused" if context["pause"] else "queued", message="正在检查新增或尚未覆盖的标签。")
                        self._finish_batch_timing(self.state["status"], record=False)
                        if context["pause"]:
                            self.context = None
                    else:
                        self.state.update(remaining=0, status="completed", error_code="", error_stage="", error_details={},
                                          message="所有可处理标签已完成。")
                        self._finish_batch_timing("completed", record=False)
                        self.context = None
                    self._persist()
                    if self.context:
                        self._schedule(context.get("prompt_id"))
                    return self.status()
            phase = "generate"
            with self.lock:
                self._set_phase("generate", current_batch_size=len(rows))
                self._persist()
            retry_hint = ({"code": self.state["error_code"],
                           **_safe_error_details(self.state.get("error_details"))}
                          if self.state.get("error_code") in _RETRYABLE_ANNOTATIONS else None)
            payload, model = self.infer(rows, api_config=api_config, local_model=local_model,
                                      **({"clip": clip} if clip is not None else {}),
                                      **({"retry_hint": retry_hint} if retry_hint else {}))
            phase = "save"
            with self.lock:
                self._set_phase("save")
                self._persist()
                saved_at = time.time()
                started_at = self.state["batch_started_at"]
                streak = self.state.get("success_streak", 0) + 1 if len(rows) == batch else 0
                effective = min(self.state["batch"], batch + 1) if streak >= 3 else batch
                if streak >= 3:
                    streak = 0
                state = {**self.state, "cursor": rows[-1]["name"], "processed": self.state["processed"] + len(rows),
                         "auto_approve": True,
                         "completed_batches": self.state.get("completed_batches", 0) + 1,
                         "remaining": max(0, self.state["remaining"] - len(rows)), "errors": 0,
                         "error_code": "", "error_stage": "", "error_details": {},
                         "status": "paused" if context["pause"] else "queued",
                         "phase": "paused" if context["pause"] else "queued", "phase_started_at": saved_at,
                         "last_saved_at": saved_at, "last_batch_seconds": max(0, saved_at - started_at),
                         "batch_started_at": 0, "current_batch_size": 0,
                         "effective_batch": effective, "success_streak": streak, "retry_at": 0, "retry_delay_seconds": 0,
                         "message": "已暂停，当前批次结果已保存。" if context["pause"] else "本批结果已保存，继续下一批。",
                         "updated_at": time.time()}
                # The library validates the entire model payload before writing
                # and advances this cursor in the same SQLite transaction.
                result = library.save_drafts(payload, rows, model, action_checkpoint=(RESOURCE, state),
                                             auto_approve=state["auto_approve"])
                if isinstance(result.get("checkpoint"), dict):
                    state = result["checkpoint"]
                else:
                    state.update(applied=self.state["applied"] + result["applied"], skipped=self.state["skipped"] + result["skipped"])
                # Include the completed storage operation in the final observed
                # duration; cursor/progress already committed atomically above.
                finished_at = time.time()
                state.update(last_saved_at=finished_at, last_batch_seconds=max(0, finished_at - started_at),
                             phase_started_at=finished_at)
                self.state = state
                context["inflight"] = False
                if self.on_saved and state["auto_approve"] and result["applied"]:
                    self.on_saved()
                if context["pause"]:
                    self.context = None
                if not self._persist_or_pause():
                    return self.status()
                if self.context:
                    self._schedule(context.get("prompt_id"))
                return self.status()
        except BaseException as error:
            # Comfy cancellation deliberately inherits BaseException. Match the
            # exact loaded native type, not its name, and propagate it unchanged.
            native_interrupt = getattr(sys.modules.get("comfy.model_management"), "InterruptProcessingException", None)
            if isinstance(native_interrupt, type) and type(error) is native_interrupt:
                with self.lock:
                    context["inflight"] = False
                    if self.context is context:
                        self.state.update(status="paused", error_code="cancelled", error_stage=phase, error_details={},
                                          message="当前批次已取消；断点已保留，点击继续可重新处理本批。")
                        self._finish_batch_timing("paused")
                        self.context = None
                        try:
                            self._persist()
                        except Exception:
                            # A storage failure must not replace native cancellation.
                            pass
                raise
            if not isinstance(error, Exception):
                raise
            # Retry recoverable generation failures through the native queue.
            # Invalid annotations remain wholly rejected; shrinking only changes
            # the next candidate batch, never the cursor or the stored schema.
            try:
                import requests
                response = getattr(error, "response", None)
                code = getattr(response, "status_code", None)
                ssl_configuration = isinstance(error, requests.exceptions.SSLError)
                retryable = phase == "generate" and not ssl_configuration and (isinstance(error, (requests.Timeout, requests.ConnectionError))
                             or isinstance(error, requests.HTTPError) and code in {429, 500, 502, 503, 504})
                timed_out = isinstance(error, requests.Timeout)
            except ImportError:
                retryable, response, code, timed_out, ssl_configuration = False, None, None, False, False
            with self.lock:
                context["inflight"] = False
                self.state["errors"] = int(self.state.get("errors", 0)) + 1
                error_code, error_stage, details, message = _annotation_diagnostic(error, phase, rows, payload)
                malformed = error_code in _RETRYABLE_ANNOTATIONS
                retry = (retryable or malformed) and not context["pause"]
                if timed_out:
                    waited = max(0, time.time() - self.state.get("phase_started_at", time.time()))
                    message = f"模型请求等待 {waited:.0f} 秒后超时，本批未写入。"
                if type(code) is int and 100 <= code <= 599:
                    error_code, message = f"HTTP_{code}", f"模型服务返回 HTTP {code}，本批未写入。"
                if ssl_configuration:
                    error_code, message = "SSLError", "模型服务的 TLS/证书连接失败，后台已暂停；请检查连接设置。"
                if phase in {"candidates", "save"} and isinstance(error, (OSError, sqlite3.Error)):
                    error_code, message = "storage_error", "本地词库读写失败，后台已暂停；请检查磁盘或数据库。"
                    retry = False
                delay = 0
                if retry:
                    if malformed:
                        self.state["effective_batch"] = max(1, (self.state["effective_batch"] + 1) // 2)
                    delay = min(300, 5 * 2 ** min(6, self.state["errors"] - 1))
                    try:
                        advised = float(getattr(response, "headers", {}).get("Retry-After", "0"))
                        if math.isfinite(advised):
                            delay = max(delay, min(300, max(0, math.ceil(advised))))
                    except (TypeError, ValueError, OverflowError):
                        pass
                self.state.update(status="retrying" if retry else "paused", error_code=error_code,
                    error_stage=error_stage, error_details=details,
                    success_streak=0, retry_at=time.time() + delay if retry else 0, retry_delay_seconds=delay,
                    message=(message + (f"已将有效批次调整为 {self.state['effective_batch']} 条；" if malformed else "")
                             + f"将在 {delay} 秒后自动重试，可随时暂停。")
                            if retry else message + "断点已保留，请调整后点击继续。")
                self._finish_batch_timing("retrying" if retry else "paused")
                if not retry:
                    self.context = None
                if not self._persist_or_pause():
                    return self.status()
                if retry:
                    self._schedule(context.get("prompt_id"), delay=delay)
                return self.status()

    @staticmethod
    def _native_probe(prompt_id):
        from server import PromptServer
        queue = PromptServer.instance.prompt_queue
        running, pending = queue.get_current_queue_volatile()
        if any(item[1] == prompt_id for item in (*running, *pending)):
            return "present"
        record = queue.get_history(prompt_id=prompt_id).get(prompt_id)
        if record:
            return "error" if record.get("status", {}).get("status_str") != "success" else "done"
        return "missing"

    @staticmethod
    def _native_cancel(prompt_id):
        from server import PromptServer
        PromptServer.instance.prompt_queue.delete_queue_item(lambda item: item[1] == prompt_id)

    @staticmethod
    def _native_enqueue(controller, context, after_prompt_id, delay):
        from server import PromptServer
        server = PromptServer.instance
        ticket = context["ticket"]
        ready_at = time.time() + delay
        async def enqueue():
            try:
                if after_prompt_id:
                    for _ in range(300):
                        location = controller._native_probe(after_prompt_id)
                        if location != "present":
                            if location != "done":
                                controller._queue_failed(context, "native_interrupted")
                                return
                            break
                        await asyncio.sleep(.1)
                    else:
                        controller._queue_failed(context, "completion_timeout")
                        return
                if delay:
                    await asyncio.sleep(max(0, ready_at - time.time()))
                with controller.lock:
                    if controller.context is not context or context["pause"] or context["ticket"] != ticket:
                        return
                    prompt = deepcopy(context["graph"])
                    node = "__eagle_danbooru_annotation_batch"
                    while node in prompt:
                        node += "_"
                    prompt[node] = {"class_type": BATCH_CLASS, "inputs": {
                        "job_id": context["job_id"], "ticket": ticket, context["port"]: deepcopy(context["link"])}}
                    prompt_id = str(uuid.uuid4())
                import execution
                valid, _error, outputs, _node_errors = await execution.validate_prompt(prompt_id, prompt, [node])
                if not valid:
                    controller._queue_failed(context, "validation_error")
                    return
                with controller.lock:
                    if controller.context is not context or context["pause"] or context["ticket"] != ticket:
                        return
                    context.update(prompt_id=prompt_id, scheduling=False, queued_at=time.time())
                    server.prompt_queue.put((1.e12 + time.time() / 1.e6, prompt_id, prompt,
                        {"create_time": int(time.time() * 1000)}, outputs, {}))
                # Model-loader failures and queue deletion happen before the
                # terminal runs. Reconcile them without a browser status poll.
                while True:
                    await asyncio.sleep(1)
                    with controller.lock:
                        if (controller.context is not context or context["ticket"] != ticket
                                or context["inflight"] or context["pause"]):
                            return
                        location = controller._native_probe(prompt_id)
                    if location != "present":
                        controller._queue_failed(context, "native_dependency_error" if location == "error" else "queue_removed")
                        return
            except Exception as error:
                controller._queue_failed(context, type(error).__name__)
        asyncio.run_coroutine_threadsafe(enqueue(), server.loop)


_controller_instance = None
_controller_lock = threading.Lock()


def controller():
    global _controller_instance
    with _controller_lock:
        if _controller_instance is None:
            from . import danbooru_search as search
            _controller_instance = BackgroundController(lambda: search.Library(search.LIBRARY_PATH), search._background_infer,
                                                        on_saved=search._background_annotations_saved)
        return _controller_instance


class EagleDanbooruAnnotationBatch:
    DEPRECATED = True
    CATEGORY = "_EagleInternal"
    RETURN_TYPES = ()
    FUNCTION = "execute"
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"job_id": ("STRING", {}), "ticket": ("STRING", {})},
                "optional": {"api_config": ("API_CONFIG", {"lazy": True}), "local_model": ("EAGLE_LOCAL_LLM_MODEL", {"lazy": True}),
                             "clip": ("CLIP", {"lazy": True})}}

    def check_lazy_status(self, job_id, ticket, api_config=None, local_model=None, clip=None):
        owner = controller()
        with owner.lock:
            context = owner.context
            if (not context or context["job_id"] != job_id or context["ticket"] != ticket
                    or context["pause"] or context["inflight"]):
                return []
            port = context["port"]
        return [port] if {"local_model": local_model, "api_config": api_config, "clip": clip}.get(port) is None else []

    @classmethod
    def IS_CHANGED(cls, **_kwargs):
        return float("nan")

    def execute(self, job_id, ticket, api_config=None, local_model=None, clip=None):
        status = controller().run_batch(job_id, ticket, api_config, local_model, clip)
        return {"ui": {"danbooru_library_background": [status]}, "result": ()}
