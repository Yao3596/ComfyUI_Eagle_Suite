"""Offline regressions for unattended annotation recovery.

These exercise the real controller and SQLite library with a fake native queue
and deterministic model responses. No running service or provider is contacted.
"""
import json
from pathlib import Path
import sys
import unittest
from unittest import mock
from types import SimpleNamespace
import asyncio

sys.path.insert(0, str(Path(__file__).parent))
import test_danbooru_background as fixtures


class UnattendedRecoveryTests(unittest.TestCase):
    setUp = fixtures.BackgroundTests.setUp
    start = fixtures.BackgroundTests.start
    run_job = fixtures.BackgroundTests.run_job

    def test_success_has_no_total_limit_and_covers_more_than_one_hundred_rows(self):
        # Includes the five initial fixtures, covers all categories and count=0.
        self.library.save_page("tags", [
            fixtures.tag(f"extra_{index:03d}", index + 20, post_count=0)
            for index in range(132)
        ], {})
        self.start(batch=50)
        for index in range(8):
            if self.run_job(index)["status"] == "completed":
                break
        state = self.controller.status()
        self.assertEqual((137, 137, 0), (state["processed"], state["applied"], state["remaining"]))
        self.assertEqual([50, 50, 37], list(map(len, self.calls)))

    def test_schema_failure_retries_smaller_native_batch_without_advancing(self):
        def malformed(rows, **_ports):
            result = [fixtures.draft(row["name"]) for row in rows]
            result[-1]["confidence"] = "0.9"
            return result, "fixture"

        self.controller.infer = malformed
        self.start(batch=4)
        state = self.run_job(0)
        # Invalid data must remain rejected even though the job recovers itself.
        self.assertEqual(("", 0, 0), (state["cursor"], state["processed"], state["applied"]))
        self.assertEqual({}, self.library.approved())
        self.assertEqual("annotation_schema_invalid", state["error_code"])
        self.assertEqual("retrying", state["status"], "A model schema error must not require a person to click Resume")
        self.assertEqual(2, len(self.jobs), "Recovery must use one more native job, not a UI loop")
        next_job = self.jobs[1]
        self.assertGreater(next_job["delay"], 0)
        self.controller.infer = self.infer
        self.run_job(1)
        self.assertLess(len(self.calls[-1]), 4, "Retry must adapt the effective batch size")

    def test_transport_retry_survives_three_failures_then_saves_same_rows(self):
        import requests

        attempts = []
        def transient(rows, **ports):
            attempts.append([row["name"] for row in rows])
            if len(attempts) <= 3:
                raise requests.ReadTimeout("SECRET upstream detail must stay private")
            return self.infer(rows, **ports)

        self.controller.infer = transient
        self.start(batch=2)
        for index in range(3):
            state = self.run_job(index)
            self.assertEqual(("", 0, 0), (state["cursor"], state["processed"], state["applied"]))
            self.assertNotIn("SECRET", json.dumps(state))
        self.assertEqual("retrying", state["status"], "A brief outage must not stop an unattended job after two retries")
        self.assertEqual(4, len(self.jobs))
        state = self.run_job(3)
        self.assertEqual(2, state["applied"])
        self.assertEqual([attempts[0]] * 4, attempts)

    def test_schema_error_identifies_safe_field_and_row_without_raw_model_text(self):
        def malformed(rows, **_ports):
            result = [fixtures.draft(row["name"]) for row in rows]
            result[1]["confidence"] = "SECRET invalid confidence"
            return result, "fixture"

        self.controller.infer = malformed
        self.start()
        state = self.run_job(0)
        self.assertEqual("annotation_schema_invalid", state["error_code"])
        self.assertNotIn("SECRET", json.dumps(state) + json.dumps(self.library.checkpoint(fixtures.background.RESOURCE)))
        self.assertEqual(1, state["error_details"].get("row_index"))
        self.assertIn("confidence", state["error_details"].get("fields", []))

    def test_schema_halving_reaches_one_and_keeps_retrying_without_losing_rows(self):
        self.library.save_page("tags", [fixtures.tag(f"extra_{i:03d}", i + 20) for i in range(60)], {})
        self.controller.infer = lambda rows, **ports: ([fixtures.draft(row["name"], confidence=True) for row in rows], "fixture")
        self.start(batch=50)
        sizes = []
        for index in range(8):
            state = self.run_job(index)
            self.assertEqual("retrying", state["status"])
            self.assertEqual((50, "", 0, 0), (state["batch"], state["cursor"], state["processed"], state["applied"]))
            sizes.append(state["effective_batch"])
        self.assertEqual([25, 13, 7, 4, 2, 1, 1, 1], sizes)
        self.assertEqual({}, self.library.approved())
        self.assertEqual([0, 5, 10, 20, 40, 80, 160, 300, 300], [job["delay"] for job in self.jobs])

    def test_retry_deadline_is_durable_and_cleared_when_manually_paused(self):
        import requests
        self.controller.infer = mock.Mock(side_effect=requests.ReadTimeout("SECRET"))
        with mock.patch.object(fixtures.background.time, "time", return_value=100):
            self.start(batch=4)
            state = self.run_job(0)
            self.assertEqual((105, 5, 4), (state.get("retry_at"), state.get("retry_delay_seconds"), state.get("effective_batch")))
            self.assertEqual(105, self.library.checkpoint(fixtures.background.RESOURCE)["retry_at"])
            paused = self.controller.pause()
            self.assertEqual(("paused", 0, 0), (paused["status"], paused["retry_at"], paused["retry_delay_seconds"]))
            self.assertEqual(2, len(self.jobs))

    def test_slow_recovery_does_not_reset_effective_batch_after_one_success(self):
        self.library.save_page("tags", [fixtures.tag(f"extra_{i:03d}", i + 20) for i in range(60)], {})
        self.controller.infer = mock.Mock(side_effect=fixtures.background.AnnotationError("model_output_truncated"))
        self.start(batch=50)
        state = self.run_job(0)
        self.assertEqual(25, state.get("effective_batch"))
        self.controller.infer = self.infer
        state = self.run_job(1)
        self.assertEqual((50, 25, 0, 0), (state["batch"], state["effective_batch"], state["retry_at"], state["retry_delay_seconds"]))
        self.controller.pause()
        restored = fixtures.background.BackgroundController(lambda: self.library, self.infer, self.enqueue, self.cancelled.append, lambda _: "present")
        restored.start({"id": "restored", "action": "resume", "node_id": "5", "batch": 50}, "5", {}, "api_config", ["m", 0])
        self.assertEqual(25, restored.status()["effective_batch"])

    def test_boolean_confidence_is_rejected_without_storing_an_annotation(self):
        with self.assertRaises(ValueError):
            self.library.save_drafts([fixtures.draft("tag_0", confidence=True)], [fixtures.tag("tag_0", 1)], "fixture", auto_approve=True)
        self.assertEqual({}, self.library.approved())

    def test_auth_configuration_and_storage_errors_pause_without_retry(self):
        import requests
        for number, error in enumerate([requests.HTTPError("SECRET", response=SimpleNamespace(status_code=401)),
                      requests.HTTPError("SECRET", response=SimpleNamespace(status_code=403)),
                      requests.exceptions.SSLError("SECRET certificate verification failed"),
                      ValueError("SECRET missing model"), OSError("SECRET disk full")]):
            with self.subTest(error=type(error).__name__):
                jobs = []
                def enqueue(owner, context, after, delay):
                    context.update(prompt_id="fixture", scheduling=False)
                    jobs.append(dict(context))
                owner = fixtures.background.BackgroundController(lambda: self.library, mock.Mock(side_effect=error), enqueue, lambda _: None, lambda _: "present")
                owner.start({"id": type(error).__name__ + str(number), "node_id": "5", "batch": 2}, "5", {}, "api_config", ["m", 0])
                state = owner.run_batch(jobs[0]["job_id"], jobs[0]["ticket"])
                self.assertEqual("paused", state["status"])
                self.assertEqual(1, len(jobs))
                self.assertNotIn("SECRET", json.dumps(state))

    def test_checkpoint_failure_pauses_before_model_call_and_never_requeues(self):
        self.start()
        with mock.patch.object(self.library, "save_checkpoint", side_effect=OSError("SECRET disk failure")):
            state = self.run_job(0)
        self.assertEqual(("paused", "storage_error"), (state["status"], state["error_code"]))
        self.assertEqual(([], 1, None), (self.calls, len(self.jobs), self.controller.context))
        self.assertNotIn("SECRET", json.dumps(state))

    def test_very_large_failure_count_has_bounded_backoff_and_no_exponent_blowup(self):
        import requests
        self.controller.infer = mock.Mock(side_effect=requests.ConnectionError("SECRET"))
        self.start()
        self.controller.state["errors"] = 10 ** 12
        state = self.run_job(0)
        self.assertEqual(("retrying", 300), (state["status"], state["retry_delay_seconds"]))
        self.assertEqual(300, self.jobs[1]["delay"])

    def test_three_successes_restore_only_one_step_and_restart_does_not_autorun(self):
        self.library.save_page("tags", [fixtures.tag(f"extra_{i:03d}", i + 20) for i in range(30)], {})
        self.controller.infer = mock.Mock(side_effect=fixtures.background.AnnotationError("annotation_json_invalid"))
        self.start(batch=4)
        self.run_job(0)
        self.controller.infer = self.infer
        sizes = []
        for index in range(1, 7):
            state = self.run_job(index)
            sizes.append(state["effective_batch"])
        self.assertEqual([2, 2, 3, 3, 3, 4], sizes)
        count = len(self.jobs)
        restored = fixtures.background.BackgroundController(lambda: self.library, self.infer, self.enqueue)
        state = restored.status()
        self.assertEqual(("needs_resume", 0, 0), (state["status"], state["retry_at"], state["retry_delay_seconds"]))
        self.assertEqual(count, len(self.jobs))

    def test_invalid_name_type_is_retried_without_weakening_canonical_identity(self):
        self.controller.infer = lambda rows, **ports: ([dict(fixtures.draft(row["name"]), name=[row["name"]]) for row in rows], "fixture")
        self.start()
        state = self.run_job(0)
        self.assertEqual(("retrying", "annotation_tag_mismatch"), (state["status"], state["error_code"]))
        self.assertEqual(["name"], state["error_details"]["fields"])
        self.assertEqual({}, self.library.approved())

    def test_native_backoff_is_delayed_and_pause_prevents_future_enqueue(self):
        import requests
        async def exercise(pause):
            self.jobs.clear()
            owner = fixtures.background.BackgroundController(lambda: self.library, mock.Mock(side_effect=requests.ReadTimeout("SECRET")), self.enqueue, self.cancelled.append, lambda _: "present")
            owner.start({"id": "native-" + str(pause), "node_id": "5", "batch": 2}, "5", {"m": {"class_type": "Config", "inputs": {}}}, "api_config", ["m", 0])
            queued, sleeps, futures = [], [], []
            entered, release = asyncio.Event(), asyncio.Event()
            async def sleeping(delay):
                sleeps.append(delay)
                entered.set()
                await release.wait()
            async def validate(prompt_id, prompt, targets):
                self.assertEqual({"m", "__eagle_danbooru_annotation_batch"}, set(prompt))
                return True, None, targets, None
            server = SimpleNamespace(loop=asyncio.get_running_loop(), prompt_queue=SimpleNamespace(put=queued.append))
            schedule = asyncio.run_coroutine_threadsafe
            def track(coro, loop):
                future = schedule(coro, loop)
                futures.append(future)
                return future
            with mock.patch.dict(sys.modules, {"server": SimpleNamespace(PromptServer=SimpleNamespace(instance=server)), "execution": SimpleNamespace(validate_prompt=validate)}), \
                 mock.patch.object(fixtures.background.BackgroundController, "_native_probe", return_value="done"), \
                 mock.patch.object(fixtures.background.asyncio, "sleep", side_effect=sleeping), \
                 mock.patch.object(fixtures.background.asyncio, "run_coroutine_threadsafe", side_effect=track):
                owner.enqueue = owner._native_enqueue
                ticket = self.jobs[0]
                state = owner.run_batch(ticket["job_id"], ticket["ticket"])
                self.assertEqual("retrying", state["status"])
                await entered.wait()
                self.assertEqual([], queued)
                self.assertGreater(sleeps[0], 0)
                if pause:
                    owner.pause()
                release.set()
                if not pause:
                    # The native monitor's next one-second wait must not block this probe.
                    def put(item):
                        queued.append(item)
                        owner.context["inflight"] = True
                    server.prompt_queue.put = put
                await asyncio.wrap_future(futures[0])
                self.assertEqual(0 if pause else 1, len(queued))
                if not pause:
                    owner.pause()
        asyncio.run(exercise(True))
        asyncio.run(exercise(False))

    def test_retry_guidance_is_fixed_schema_text_without_upstream_output(self):
        from test_danbooru_auto_workflow import search_module
        search = search_module()
        rows = [fixtures.tag("black_hair", 1)]
        response = mock.Mock(status_code=200)
        response.json.return_value = {"choices": [{"finish_reason": "stop", "message": {
            "content": json.dumps([fixtures.draft("black_hair")])}}]}
        baseline = search.translation_prompt(rows)[1]
        with mock.patch("requests.post", return_value=response) as post:
            search._library_model_from_ports(rows, api_config={"base_url": "https://example.invalid/v1", "model": "fixture"})
            self.assertEqual(baseline, post.call_args.kwargs["json"]["messages"][1]["content"])
            search._library_model_from_ports(rows, api_config={"base_url": "https://example.invalid/v1", "model": "fixture"},
                retry_hint={"code": "annotation_schema_invalid", "fields": ["confidence", "SECRET"], "body": "SECRET"})
            prompt = post.call_args.kwargs["json"]["messages"][1]["content"]
        self.assertTrue(prompt.startswith(baseline))
        self.assertIn("confidence", prompt[len(baseline):])
        self.assertNotIn("SECRET", prompt)
        with mock.patch.object(search, "_library_model_from_ports", return_value=([], "fixture")) as infer:
            search._background_infer(rows, api_config={"model": "fixture"}, retry_hint={"code": "annotation_json_invalid"})
        self.assertEqual({"code": "annotation_json_invalid"}, infer.call_args.kwargs["retry_hint"])


if __name__ == "__main__":
    unittest.main()
