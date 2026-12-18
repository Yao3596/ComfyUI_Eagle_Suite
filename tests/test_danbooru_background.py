"""Offline, fake-queue and fake-model tests for durable background annotation."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import sys
import os
from unittest import mock
from copy import deepcopy
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parent))
from test_danbooru_library import mod as library_module, tag, draft

SPEC = importlib.util.spec_from_file_location("background_under_test", Path(__file__).resolve().parents[1] / "eagle_suite/danbooru_background.py")
background = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(background)


class BackgroundTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.library = library_module.Library(Path(self.temp.name) / "tags.sqlite3")
        self.library.save_page("tags", [tag("tag_" + str(index), index + 1, category=category, post_count=0)
                                      for index, category in enumerate((0, 1, 3, 4, 5))], {})
        self.jobs, self.cancelled, self.calls = [], [], []
        def enqueue(controller, context, after, delay):
            context.update(prompt_id="queue-" + str(len(self.jobs)), scheduling=False, queued_at=0)
            self.jobs.append({"job_id": context["job_id"], "ticket": context["ticket"], "after": after, "delay": delay})
        def infer(rows, **_ports):
            self.calls.append([row["name"] for row in rows])
            return [draft(row["name"]) for row in rows], "fixture"
        self.enqueue, self.infer = enqueue, infer
        self.controller = background.BackgroundController(lambda: self.library, infer, enqueue,
                                                          self.cancelled.append, lambda _id: "present")

    def start(self, action="start", **params):
        request = {"id": "start" if action == "start" else "resume", "action": action, "node_id": "5", "batch": 2, **params}
        return self.controller.start(request, "5", {"m": {"class_type": "Config", "inputs": {"api_key": "SECRET"}}}, "api_config", ["m", 0])

    def run_job(self, index):
        job = self.jobs[index]
        return self.controller.run_batch(job["job_id"], job["ticket"], api_config={"key": "SECRET"})

    def test_all_categories_continue_and_ignore_legacy_manual_approval_setting(self):
        self.start(auto_approve=False)
        for index in range(8):
            if self.run_job(index)["status"] == "completed":
                break
        self.assertEqual([2, 2, 1], list(map(len, self.calls)))
        state = self.controller.status()
        self.assertEqual((5, 5, 0), (state["processed"], state["applied"], state["remaining"]))
        self.assertEqual(3, state["completed_batches"])
        self.assertFalse(state["running"])
        with self.library.connect() as db:
            self.assertEqual({"approved"}, {row[0] for row in db.execute("SELECT status FROM annotations")})
        self.assertTrue(state["auto_approve"])
        encoded = json.dumps(self.library.checkpoint(background.RESOURCE)) + json.dumps(state)
        for forbidden in ("SECRET", "api_key", "graph", "api_config", "handle"):
            self.assertNotIn(forbidden, encoded)

    def test_pause_finishes_current_batch_and_explicit_resume_keeps_cursor(self):
        def infer(rows, **ports):
            self.controller.pause()
            return self.infer(rows, **ports)
        self.controller.infer = infer
        self.start()
        self.assertEqual("paused", self.run_job(0)["status"])
        self.assertEqual(1, len(self.jobs))
        self.assertEqual(2, self.library.checkpoint(background.RESOURCE)["processed"])
        self.assertEqual(1, self.library.checkpoint(background.RESOURCE)["completed_batches"])
        self.controller.infer = self.infer
        self.start("resume", job_id="start")
        self.run_job(1)
        self.assertEqual(["tag_2", "tag_3"], self.calls[-1])
        self.assertEqual(2, self.library.checkpoint(background.RESOURCE)["completed_batches"])

    def test_cancelled_duplicate_and_restarted_jobs_never_infer_implicitly(self):
        self.start()
        self.controller.pause("start")
        self.assertEqual(["queue-0"], self.cancelled)
        self.assertEqual("paused", self.run_job(0)["status"])
        self.assertFalse(self.calls)
        self.start("resume", job_id="start")
        recreated = background.BackgroundController(lambda: self.library, self.infer, self.enqueue)
        self.assertEqual("needs_resume", recreated.status()["status"])
        self.assertEqual(2, len(self.jobs), "restart must not create another native queue item")
        self.assertEqual("queued", self.run_job(0)["status"])
        self.assertFalse(self.calls, "an older ticket cannot consume another batch")

    def test_errors_keep_cursor_and_never_persist_exception_secrets(self):
        self.controller.infer = lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError("SECRET API_KEY"))
        self.start()
        state = self.run_job(0)
        self.assertEqual("paused", state["status"])
        self.assertEqual("", state["cursor"])
        self.assertNotIn("SECRET", json.dumps(state))
        self.assertEqual(1, len(self.jobs))

    def test_status_heartbeat_has_real_queue_phase_without_poll_checkpoint_writes(self):
        with mock.patch.object(background.time, "time", return_value=100):
            state = self.start()
        self.assertEqual(("queued", 100, 0, 0), (state["phase"], state["phase_started_at"],
                         state["batch_started_at"], state["current_batch_size"]))
        self.assertEqual((0, 0), (state["last_saved_at"], state["last_batch_seconds"]))
        with mock.patch.object(background.time, "time", return_value=150), \
             mock.patch.object(self.library, "save_checkpoint", side_effect=AssertionError("a heartbeat must not write progress")):
            first = self.controller.status()
            second = self.controller.status()
        self.assertEqual((150, 0, 100), (first["server_time"], first["batch_elapsed_seconds"], first["updated_at"]))
        self.assertEqual(first, second)
        self.assertNotIn("server_time", self.library.checkpoint(background.RESOURCE))
        self.assertNotIn("batch_elapsed_seconds", self.library.checkpoint(background.RESOURCE))

    def test_batch_timestamps_follow_candidates_generation_and_committed_save(self):
        clock = {"now": 100}
        snapshots = []
        original_candidates, original_save = self.library.background_candidates, self.library.save_drafts
        def candidates(*args, **kwargs):
            snapshots.append(self.controller.status())
            clock["now"] = 103
            return original_candidates(*args, **kwargs)
        def infer(rows, **ports):
            snapshots.append(self.controller.status())
            clock["now"] = 110
            waiting = self.controller.status()
            self.assertEqual((9, 0), (waiting["batch_elapsed_seconds"], waiting["processed"]))
            clock["now"] = 112
            return self.infer(rows, **ports)
        def save(*args, **kwargs):
            snapshots.append(self.controller.status())
            clock["now"] = 115
            return original_save(*args, **kwargs)
        self.controller.infer = infer
        with mock.patch.object(background.time, "time", side_effect=lambda: clock["now"]), \
             mock.patch.object(self.library, "background_candidates", side_effect=candidates), \
             mock.patch.object(self.library, "save_drafts", side_effect=save):
            self.start()
            clock["now"] = 101
            state = self.run_job(0)
        self.assertEqual(["candidates", "generate", "save"], [item["phase"] for item in snapshots])
        self.assertEqual([101, 103, 112], [item["phase_started_at"] for item in snapshots])
        self.assertEqual([101, 101, 101], [item["batch_started_at"] for item in snapshots])
        self.assertEqual([0, 2, 2], [item["current_batch_size"] for item in snapshots])
        self.assertEqual(("queued", 115, 14, 0, 0), (state["phase"], state["last_saved_at"],
                         state["last_batch_seconds"], state["batch_started_at"], state["current_batch_size"]))
        saved = self.library.checkpoint(background.RESOURCE)
        self.assertEqual((115, 14, 2), (saved["last_saved_at"], saved["last_batch_seconds"], saved["processed"]))

    def test_failed_attempt_duration_freezes_during_backoff_and_resume_starts_fresh(self):
        import requests
        clock = {"now": 100}
        def fail(*_args, **_kwargs):
            clock["now"] = 160
            raise requests.Timeout("SECRET")
        self.controller.infer = fail
        with mock.patch.object(background.time, "time", side_effect=lambda: clock["now"]):
            self.start()
            clock["now"] = 110
            state = self.run_job(0)
            self.assertEqual(("retrying", 50, 0, 0), (state["phase"], state["last_batch_seconds"],
                             state["batch_started_at"], state["current_batch_size"]))
            self.assertEqual(0, state["last_saved_at"])
            clock["now"] = 999
            later = self.controller.status()
            self.assertEqual((50, 0), (later["last_batch_seconds"], later["batch_elapsed_seconds"]))
            self.controller.pause()
            self.controller.infer = self.infer
            clock["now"] = 1000
            resumed = self.start("resume", job_id="start")
            self.assertEqual(("queued", 1000, 0), (resumed["phase"], resumed["phase_started_at"], resumed["batch_started_at"]))
            clock["now"] = 1005
            self.run_job(2)
        self.assertEqual((1005, 0), (self.controller.state["last_saved_at"], self.controller.state["last_batch_seconds"]))

    def test_read_timeout_reports_observed_wait_without_upstream_details(self):
        import requests
        clock = {"now": 100}
        def fail(*_args, **_kwargs):
            clock["now"] = 281
            raise requests.ReadTimeout("SECRET https://user:SECRET@example.invalid")
        self.controller.infer = fail
        with mock.patch.object(background.time, "time", side_effect=lambda: clock["now"]):
            self.start()
            self.controller.state["errors"] = 2
            state = self.run_job(0)
        self.assertEqual(("retrying", "ReadTimeout"), (state["phase"], state["error_code"]))
        self.assertIn("超时", state["message"])
        self.assertIn("181", state["message"])
        self.assertEqual((181, 0, 0), (state["last_batch_seconds"], state["current_batch_size"], state["last_saved_at"]))
        self.assertEqual(2, len(self.jobs))
        self.assertEqual((301, 20), (state["retry_at"], state["retry_delay_seconds"]))
        self.assertNotIn("SECRET", json.dumps(state) + json.dumps(self.library.checkpoint(background.RESOURCE)))

    def test_restart_does_not_count_downtime_as_an_active_batch(self):
        self.start()
        self.controller.state.update(status="running", phase="generate", phase_started_at=100,
            batch_started_at=90, current_batch_size=2, last_saved_at=80, last_batch_seconds=12)
        self.controller._persist()
        with mock.patch.object(background.time, "time", return_value=1000):
            restored = background.BackgroundController(lambda: self.library, self.infer, self.enqueue)
            state = restored.status()
        self.assertEqual(("needs_resume", "needs_resume", 1000), (state["status"], state["phase"], state["phase_started_at"]))
        self.assertEqual((0, 0, 0), (state["batch_started_at"], state["current_batch_size"], state["batch_elapsed_seconds"]))
        self.assertEqual((80, 12), (state["last_saved_at"], state["last_batch_seconds"]))

    def test_requested_pause_retains_real_generation_phase_until_current_batch_saves(self):
        clock = {"now": 40}
        def infer(rows, **ports):
            clock["now"] = 50
            state = self.controller.pause()
            self.assertEqual(("pausing", "generate", 2), (state["status"], state["phase"], state["current_batch_size"]))
            clock["now"] = 60
            return self.infer(rows, **ports)
        self.controller.infer = infer
        with mock.patch.object(background.time, "time", side_effect=lambda: clock["now"]):
            self.start()
            state = self.run_job(0)
        self.assertEqual(("paused", 60, 20, 0), (state["phase"], state["last_saved_at"],
                         state["last_batch_seconds"], state["current_batch_size"]))

    def test_safe_model_diagnostics_are_durable_and_retry_only_recoverable_outputs(self):
        for code, stage, reason in (
            ("model_output_empty", "parse", "空"),
            ("annotation_json_invalid", "parse", "JSON"),
            ("api_non_json", "generate", "JSON"),
            ("api_envelope_invalid", "generate", "choices"),
            ("model_output_truncated", "generate", "截断"),
        ):
            with self.subTest(code=code):
                owner = background.BackgroundController(lambda: self.library, self.infer, self.enqueue,
                                                       self.cancelled.append, lambda _id: "present")
                owner.infer = mock.Mock(side_effect=background.AnnotationError(code, details={
                    "expected": 2, "received": 0, "output_chars": 123, "field": "facets",
                    "fields": ["note", "rating", "SECRET"], "body": "SECRET",
                    "url": "https://user:SECRET@example.invalid/?api_key=SECRET"}))
                owner.start({"id": "diagnostic-" + code, "node_id": "5", "batch": 2}, "5", {}, "api_config", ["m", 0])
                job = self.jobs[-1]
                previous_jobs = len(self.jobs)
                state = owner.run_batch(job["job_id"], job["ticket"])
                retrying = code in background._RETRYABLE_ANNOTATIONS
                self.assertEqual(("retrying" if retrying else "paused", code, stage),
                                 (state["status"], state["error_code"], state["error_stage"]))
                self.assertIn(reason, state["message"])
                self.assertEqual({"expected": 2, "received": 0, "output_chars": 123,
                                  "field": "facets", "fields": ["note", "rating"]}, state["error_details"])
                self.assertEqual(("", 0, 0), (state["cursor"], state["processed"], state["completed_batches"]))
                self.assertEqual(previous_jobs + int(retrying), len(self.jobs))
                self.assertEqual({}, self.library.approved())
                saved = self.library.checkpoint(background.RESOURCE)
                self.assertEqual(state["error_details"], saved["error_details"])
                self.assertNotIn("SECRET", json.dumps(saved))
                restored = background.BackgroundController(lambda: self.library, self.infer, self.enqueue)
                self.assertEqual(stage, restored.status()["error_stage"])

    def test_untrusted_value_error_cannot_impersonate_safe_diagnostics(self):
        error = ValueError("SECRET body https://user:SECRET@example.invalid/?api_key=SECRET")
        error.code, error.stage, error.details = "annotation_json_invalid", "parse", {"body": "SECRET"}
        self.controller.infer = mock.Mock(side_effect=error)
        self.start()
        state = self.run_job(0)
        self.assertEqual("ValueError", state["error_code"])
        self.assertEqual("generate", state["error_stage"])
        self.assertEqual({}, state["error_details"])
        self.assertNotIn("SECRET", json.dumps(state) + json.dumps(self.library.checkpoint(background.RESOURCE)))

    def test_annotation_error_accepts_only_fixed_codes_stages_and_bounded_details(self):
        for options in ({"code": "SECRET"}, {"code": "annotation_json_invalid", "stage": "SECRET"}):
            with self.subTest(options=options), self.assertRaises(ValueError) as caught:
                background.AnnotationError(**options)
            self.assertNotIn("SECRET", str(caught.exception))
        error = background.AnnotationError("annotation_json_invalid", details={
            "expected": True, "received": -1, "row_index": 10**30, "output_chars": 2.5,
            "field": "SECRET", "fields": ["name", "name", "SECRET"], "body": "SECRET"})
        self.assertEqual({"fields": ["name"]}, error.details)

    def test_library_static_validation_errors_report_safe_save_reason_without_progress(self):
        variants = (
            (lambda rows: [], "annotation_count_mismatch"),
            (lambda rows: [draft("unknown"), draft(rows[1]["name"])], "annotation_tag_mismatch"),
            (lambda rows: [draft(row["name"], confidence="SECRET") for row in rows], "annotation_schema_invalid"),
            (lambda rows: [draft(row["name"], facets=["identity.person_sfw"], rating="adult") for row in rows], "annotation_rating_conflict"),
        )
        for create, code in variants:
            with self.subTest(code=code):
                owner = background.BackgroundController(lambda: self.library, lambda rows, **ports: (create(rows), "fixture"),
                                                       self.enqueue, self.cancelled.append, lambda _id: "present")
                owner.start({"id": code, "node_id": "5", "batch": 2}, "5", {}, "api_config", ["m", 0])
                job = self.jobs[-1]
                state = owner.run_batch(job["job_id"], job["ticket"])
                self.assertEqual((code, "save"), (state["error_code"], state["error_stage"]))
                self.assertEqual(("", 0, 0), (state["cursor"], state["processed"], state["completed_batches"]))
                self.assertEqual({}, self.library.approved())
                self.assertNotIn("SECRET", json.dumps(state))
                if code == "annotation_count_mismatch":
                    self.assertEqual({"expected": 2, "received": 0}, state["error_details"])

    def test_resume_and_success_clear_previous_safe_error_details(self):
        self.controller.infer = mock.Mock(side_effect=background.AnnotationError("annotation_json_invalid"))
        self.start()
        self.run_job(0)
        self.assertEqual("retrying", self.controller.status()["status"])
        self.controller.pause()
        self.controller.infer = self.infer
        state = self.start("resume", job_id="start")
        self.assertEqual(("", "", {}), (state["error_code"], state["error_stage"], state["error_details"]))
        self.controller.state.update(error_code="old", error_stage="parse", error_details={"expected": 2})
        state = self.run_job(2)
        self.assertEqual(("", "", {}), (state["error_code"], state["error_stage"], state["error_details"]))

    def test_exact_native_cancellation_cleans_running_state_and_propagates(self):
        class NativeInterrupt(BaseException):
            pass
        error = NativeInterrupt("SECRET")
        clock = {"now": 100}
        def interrupted(*_args, **_kwargs):
            clock["now"] = 130
            raise error
        self.controller.infer = interrupted
        with mock.patch.object(background.time, "time", side_effect=lambda: clock["now"]), \
             mock.patch.dict(sys.modules, {"comfy.model_management": SimpleNamespace(InterruptProcessingException=NativeInterrupt)}):
            self.start()
            context = self.controller.context
            with self.assertRaises(NativeInterrupt) as caught:
                self.run_job(0)
        self.assertIs(error, caught.exception)
        state = self.controller.status()
        self.assertEqual(("paused", "cancelled", "generate"), (state["status"], state["error_code"], state["error_stage"]))
        self.assertFalse(context["inflight"])
        self.assertIsNone(self.controller.context)
        self.assertEqual(("", 0, 0, 0), (state["cursor"], state["processed"], state["completed_batches"], state["errors"]))
        self.assertEqual((30, 0, 0), (state["last_batch_seconds"], state["batch_started_at"], state["current_batch_size"]))
        self.assertEqual(1, len(self.jobs))
        self.assertNotIn("SECRET", json.dumps(state) + json.dumps(self.library.checkpoint(background.RESOURCE)))

    def test_other_base_exceptions_are_never_swallowed_or_retried(self):
        for error in (KeyboardInterrupt(), SystemExit(), type("InterruptProcessingException", (BaseException,), {})()):
            with self.subTest(kind=type(error).__name__):
                self.controller.infer = mock.Mock(side_effect=error)
                self.controller.context = None
                self.controller.state = {}
                self.start()
                previous_jobs = len(self.jobs)
                with self.assertRaises(type(error)) as caught:
                    self.run_job(previous_jobs - 1)
                self.assertIs(error, caught.exception)
                self.assertEqual(previous_jobs, len(self.jobs))
                self.assertEqual("", self.library.checkpoint(background.RESOURCE)["cursor"])

    @unittest.skipUnless(os.environ.get("COMFYUI_ROOT"), "Native ComfyUI runtime required")
    def test_actual_comfy_cancellation_is_paused_without_retry_or_checkpoint_advance(self):
        from test_review_gate_and_numbering import PACKAGE
        from comfy.model_management import InterruptProcessingException
        error = InterruptProcessingException()
        self.controller.infer = mock.Mock(side_effect=error)
        self.start()
        with self.assertRaises(InterruptProcessingException) as caught:
            self.run_job(0)
        self.assertIs(error, caught.exception)
        self.assertEqual(("paused", "cancelled", "generate"), (
            self.controller.state["status"], self.controller.state["error_code"], self.controller.state["error_stage"]))
        self.assertIsNone(self.controller.context)
        self.assertEqual(1, len(self.jobs))
        self.assertEqual("", self.library.checkpoint(background.RESOURCE)["cursor"])

    @unittest.skipUnless(os.environ.get("COMFYUI_ROOT"), "Native ComfyUI runtime required")
    def test_api_markdown_summary_reaches_controller_as_safe_parse_error(self):
        from test_review_gate_and_numbering import PACKAGE
        from eagle_suite_review_test_package.eagle_suite import danbooru_search as search
        from eagle_suite_review_test_package.eagle_suite import danbooru_background as runtime
        response = mock.Mock(status_code=200)
        response.json.return_value = {"choices": [{"finish_reason": "stop", "message": {
            "content": "## Data summary\nHere is an explanation of these tags. SECRET body"}}]}
        owner = runtime.BackgroundController(lambda: self.library,
            lambda rows, **ports: search._library_model_from_ports(rows, **ports),
            self.enqueue, self.cancelled.append, lambda _id: "present")
        with mock.patch("requests.post", return_value=response) as post:
            owner.start({"id": "markdown", "node_id": "5", "batch": 2}, "5", {}, "api_config", ["m", 0])
            job = self.jobs[-1]
            state = owner.run_batch(job["job_id"], job["ticket"],
                api_config={"base_url": "https://example.invalid/v1", "model": "fixture"})
        self.assertEqual(("annotation_json_invalid", "parse"), (state["error_code"], state["error_stage"]))
        self.assertIn("JSON", state["message"])
        self.assertEqual(("", 0, 0), (state["cursor"], state["processed"], state["completed_batches"]))
        self.assertEqual(1, post.call_count)
        self.assertEqual(("retrying", 2), (state["status"], len(self.jobs)))
        self.assertNotIn("SECRET", json.dumps(state) + json.dumps(self.library.checkpoint(runtime.RESOURCE)))

    def test_retry_backoff_is_bounded_while_attempts_continue_without_cursor_advance(self):
        import requests
        self.controller.infer = lambda *_args, **_kwargs: (_ for _ in ()).throw(requests.Timeout("SECRET"))
        self.start()
        for index in range(8):
            self.run_job(index)
        self.assertEqual([0, 5, 10, 20, 40, 80, 160, 300, 300], [job["delay"] for job in self.jobs])
        self.assertEqual("retrying", self.controller.status()["status"])
        self.assertEqual("", self.controller.status()["cursor"])

    def test_http_retry_only_for_rate_limit_or_temporary_server_failures(self):
        import requests
        from types import SimpleNamespace
        for code in (429, 500, 502, 503, 504, 401, 403, 400):
            with self.subTest(code=code):
                calls = []
                def fail(*_args, **_kwargs):
                    calls.append(code)
                    raise requests.HTTPError("SECRET response must not persist",
                                             response=SimpleNamespace(status_code=code, headers={"Retry-After": "6"}))
                owner = background.BackgroundController(lambda: self.library, fail, self.enqueue, self.cancelled.append, lambda _id: "present")
                owner.start({"id": "http-" + str(code), "node_id": "5", "action": "start", "batch": 2}, "5", {}, "api_config", ["m", 0])
                for _ in range(3):
                    job = self.jobs[-1]
                    state = owner.run_batch(job["job_id"], job["ticket"])
                    if state["status"] == "paused":
                        break
                self.assertEqual(3 if code in {429, 500, 502, 503, 504} else 1, len(calls))
                self.assertEqual("retrying" if code in {429, 500, 502, 503, 504} else "paused", state["status"])
                self.assertNotIn("SECRET", json.dumps(state))

    def test_tail_completion_revisits_new_names_before_cursor(self):
        self.start()
        self.run_job(0)
        self.library.save_page("tags", [tag("aaa_new", 99, post_count=0)], {})
        for index in range(1, 10):
            if self.run_job(index)["status"] == "completed":
                break
        self.assertIn(["aaa_new"], self.calls)
        self.assertEqual(6, self.controller.status()["applied"])

    def test_existing_approved_manual_annotation_is_not_overwritten(self):
        self.library.save_page("tags", [tag("historical", 90)], {})
        self.library.edit_translation("historical", "人工修订保留")
        self.start()
        for index in range(8):
            if self.run_job(index)["status"] == "completed":
                break
        with self.library.connect() as db:
            states = dict(db.execute("SELECT name,status FROM annotations"))
        self.assertEqual("approved", states.pop("historical"))
        self.assertEqual({"approved"}, set(states.values()))
        self.assertEqual("人工修订保留", self.library.lookup(["historical"])["historical"]["cn_name"])

    def test_legacy_false_checkpoint_resume_is_always_automatic_approval(self):
        checkpoint = {"job_id": "old-job", "request_id": "old-request", "node_id": "5", "status": "paused",
            "scope": "all", "batch": 2, "cursor": "tag_1", "processed": 2, "applied": 2, "skipped": 0,
            "remaining": 3, "total": 5, "completed_batches": 1, "errors": 0, "auto_approve": False}
        self.library.save_checkpoint(background.RESOURCE, checkpoint)
        restored = background.BackgroundController(lambda: self.library, self.infer, self.enqueue,
                                                   self.cancelled.append, lambda _id: "present")
        self.assertTrue(restored.status()["auto_approve"], "old saved False must not reintroduce a review queue")
        state = restored.start({"id": "new-resume", "node_id": "5", "action": "resume", "job_id": "old-job",
                                "batch": 2, "auto_approve": False}, "5", {}, "api_config", ["m", 0])
        self.assertTrue(state["auto_approve"])
        job = self.jobs[-1]
        restored.run_batch(job["job_id"], job["ticket"])
        saved = self.library.checkpoint(background.RESOURCE)
        self.assertTrue(saved["auto_approve"])
        self.assertEqual("tag_3", saved["cursor"])
        with self.library.connect() as db:
            self.assertEqual({"approved"}, {row[0] for row in db.execute("SELECT status FROM annotations")})

    def test_running_worker_ignores_preupgrade_false_state(self):
        self.start()
        self.controller.state["auto_approve"] = False
        self.controller._persist()
        self.run_job(0)
        self.assertTrue(self.library.checkpoint(background.RESOURCE)["auto_approve"])
        with self.library.connect() as db:
            self.assertEqual({"approved"}, {row[0] for row in db.execute("SELECT status FROM annotations")})

    @unittest.skipUnless(os.environ.get("COMFYUI_ROOT"), "Native ComfyUI runtime required")
    def test_native_control_and_batch_scope_only_selected_model_no_images_or_gacha(self):
        from test_review_gate_and_numbering import PACKAGE
        import nodes as comfy_nodes
        import folder_paths
        from execution import PromptExecutor, validate_prompt
        from types import SimpleNamespace
        from eagle_suite_review_test_package.eagle_suite import danbooru_search as search
        from eagle_suite_review_test_package.eagle_suite import danbooru_background as runtime
        from eagle_suite_review_test_package.eagle_suite.execution_isolation import make_prompt_filter
        from eagle_suite_review_test_package.eagle_suite.nodes import NODE_CLASS_MAPPINGS
        model_calls = []
        clip_calls = []
        native_clip = object()
        class LocalSource:
            RETURN_TYPES = ("EAGLE_LOCAL_LLM_MODEL",)
            FUNCTION = "execute"
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"name": ("STRING", {})}}
            def execute(self, name):
                model_calls.append(name)
                return ({"path": name},)
        class UnusedSource(LocalSource):
            RETURN_TYPES = ("API_CONFIG",)
            def execute(self, name):
                raise AssertionError("The unused API branch must not execute")
        class UnusedImage(UnusedSource):
            RETURN_TYPES = ("IMAGE",)
        class UnusedClip(UnusedSource):
            RETURN_TYPES = ("CLIP",)
        class ClipSource(LocalSource):
            RETURN_TYPES = ("CLIP",)
            def execute(self, name):
                clip_calls.append(name)
                return (native_clip,)
        registry = {**comfy_nodes.NODE_CLASS_MAPPINGS, **NODE_CLASS_MAPPINGS,
                    "FixtureLocalSource": LocalSource, "FixtureUnusedAPI": UnusedSource, "FixtureUnusedImage": UnusedImage,
                    "FixtureUnusedClip": UnusedClip, "FixtureClipSource": ClipSource}
        controls = {"library_background_request": {"id": "native", "node_id": "42", "action": "start", "batch": 2},
                    "reverse_enabled": True, "auto_gacha": True,
                    "selections": [{"file_url": "https://never-fetch.test/image.png"}]}
        source_prompt = {"1": {"class_type": "FixtureLocalSource", "inputs": {"name": "fixture.gguf"}},
            "2": {"class_type": "FixtureUnusedAPI", "inputs": {"name": "SECRET"}},
            "42": {"class_type": "DanbooruVueSearchNode", "inputs": {"selection_data": json.dumps(controls),
                    "local_model": ["1", 0], "api_config": ["2", 0]}},
            "99": {"class_type": "SaveImage", "inputs": {"images": ["42", 0], "filename_prefix": "never-save"}}}
        filtered = make_prompt_filter(NODE_CLASS_MAPPINGS, registry)({"prompt": source_prompt})
        self.assertEqual({"1", "42"}, set(filtered["prompt"]))
        self.assertEqual(["42"], filtered["partial_execution_targets"])
        with mock.patch.dict(comfy_nodes.NODE_CLASS_MAPPINGS, registry), \
                mock.patch.object(runtime, "_controller_instance", self.controller), \
                mock.patch.object(search, "_download_image_as_tensor", side_effect=AssertionError("No image requests")), \
                mock.patch.object(search, "_run_reverse_inference", side_effect=AssertionError("No reverse")), \
                mock.patch.object(search, "_database_gacha", side_effect=AssertionError("No gacha")):
            valid, error, outputs, node_errors = __import__("asyncio").run(validate_prompt("control", filtered["prompt"], filtered["partial_execution_targets"]))
            self.assertTrue(valid, (error, node_errors))
            server = SimpleNamespace(client_id=None, last_node_id=None, sockets_metadata={}, send_sync=lambda *_args: None)
            executor = PromptExecutor(server, cache_type=False, cache_args={"ram": 0., "ram_inactive": 0.})

            def execute_checked(prompt, prompt_id, targets):
                # Newer ComfyUI returns a PromptRun. Older versions store the result on the executor.
                run = executor.execute(prompt, prompt_id, {}, execute_outputs=targets) or executor
                self.assertTrue(run.success, run.status_messages)
                return run

            execute_checked(filtered["prompt"], "control", outputs)
            self.assertEqual(["fixture.gguf"], model_calls)
            self.assertEqual(1, len(self.jobs))
            job = self.jobs[0]
            batch_prompt = {"1": source_prompt["1"], "batch": {"class_type": runtime.BATCH_CLASS,
                "inputs": {"job_id": job["job_id"], "ticket": job["ticket"], "local_model": ["1", 0]}}}
            valid, error, outputs, node_errors = __import__("asyncio").run(validate_prompt("batch", batch_prompt, ["batch"]))
            self.assertTrue(valid, (error, node_errors))
            execute_checked(batch_prompt, "batch", outputs)
            self.assertEqual(2, self.controller.status()["processed"])
            self.assertEqual(2, len(self.jobs), "the next batch is queued without another browser request")
            self.controller.pause()
            direct_prompt = deepcopy(source_prompt)
            direct_prompt["3"] = {"class_type": "FixtureUnusedImage", "inputs": {"name": "unused-image"}}
            direct_prompt["42"]["inputs"]["reference_image"] = ["3", 0]
            direct_prompt["4"] = {"class_type": "FixtureUnusedClip", "inputs": {"name": "unused-clip"}}
            direct_prompt["42"]["inputs"]["clip"] = ["4", 0]
            direct_controls = deepcopy(controls)
            direct_controls["library_background_request"]["id"] = "native-direct"
            direct_prompt["42"]["inputs"]["selection_data"] = json.dumps(direct_controls)
            valid, error, outputs, node_errors = __import__("asyncio").run(validate_prompt("direct", direct_prompt, ["42"]))
            self.assertTrue(valid, (error, node_errors))
            direct_run = execute_checked(direct_prompt, "direct", ["42"])
            self.assertEqual("queued", direct_run.history_result["outputs"]["42"]["danbooru_library_background"][0]["status"])
            no_op_prompt = {"4": direct_prompt["4"], "42": {"class_type": "DanbooruVueSearchNode",
                "inputs": {"selection_data": "{}", "clip": ["4", 0]}}}
            execute_checked(no_op_prompt, "unused-clip", ["42"])
            self.controller.pause()
            clip_prompt = deepcopy(direct_prompt)
            clip_prompt["4"] = {"class_type": "FixtureClipSource", "inputs": {"name": "native-clip"}}
            clip_prompt["42"]["inputs"].pop("local_model")
            clip_controls = deepcopy(controls)
            clip_controls["library_background_request"]["id"] = "native-clip"
            clip_prompt["42"]["inputs"]["selection_data"] = json.dumps(clip_controls)
            scoped = make_prompt_filter(NODE_CLASS_MAPPINGS, registry)({"prompt": clip_prompt})
            self.assertEqual({"4", "42"}, set(scoped["prompt"]), "CLIP wins over the wired paid API branch")
            execute_checked(clip_prompt, "clip-control", ["42"])
            self.assertEqual("clip", self.controller.context["port"])
            job = self.jobs[-1]
            clip_batch = {"4": clip_prompt["4"], "batch": {"class_type": runtime.BATCH_CLASS,
                "inputs": {"job_id": job["job_id"], "ticket": job["ticket"], "clip": ["4", 0]}}}
            with mock.patch.object(self.controller, "infer", wraps=self.infer) as infer:
                execute_checked(clip_batch, "clip-batch", ["batch"])
                self.assertIs(native_clip, infer.call_args.kwargs["clip"])
            self.assertEqual(["native-clip"], clip_calls)


if __name__ == "__main__":
    unittest.main()
