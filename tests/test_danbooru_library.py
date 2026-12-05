"""Offline tests: no ComfyUI startup, API calls or model loading."""
import importlib.util
import ast
import asyncio
import json
import pathlib
import os
import re
import tempfile
import unittest
from unittest.mock import Mock, patch

SPEC = importlib.util.spec_from_file_location("library_under_test", pathlib.Path(__file__).resolve().parents[1] / "eagle_suite/danbooru_library.py")
mod = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mod)


def tag(name="sitting", id=10, **extra):
    return {"id": id, "name": name, "category": 0, "post_count": 10000, "is_deprecated": False, **extra}


def draft(name="sitting", **extra):
    return {"name": name, "cn_name": "坐姿", "facets": ["pose.posture"], "confidence": .9,
            "rating": "safe", "note": "依据官方定义", **extra}


class LibraryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.lib = mod.Library(pathlib.Path(self.tmp.name) / "tags.sqlite3")
        self.lib.save_page("tags", [tag()], {"cursor": 10})

    def test_data_and_cursor_are_atomic(self):
        with self.assertRaises(ValueError):
            self.lib.save_page("tags", [tag("running", 9), tag("broken", 8, category=2)], {"cursor": 8})
        self.assertEqual(self.lib.checkpoint("tags"), {"cursor": 10})
        self.assertNotIn("running", self.lib.lookup(["running"]))

    def test_empty_legacy_checkpoint_is_recoverable(self):
        with self.lib.connect() as db:
            db.execute("INSERT OR REPLACE INTO checkpoints VALUES(?,?)", ("groups", ""))
        self.assertEqual({}, self.lib.checkpoint("groups"))
        self.assertEqual({}, self.lib.status()["checkpoints"]["groups"])

    def test_sync_resume_and_complete(self):
        client = Mock()
        client.get.side_effect = [[tag("walking", 9)], []]
        state = mod.sync(self.lib, client, pages=2)
        self.assertTrue(state["complete"])
        self.assertEqual(client.get.call_args_list[0].args[1]["page"], "b10")
        self.assertEqual(client.get.call_args_list[0].args[1]["search[hide_empty]"], "true")
        self.assertEqual(client.get.call_args_list[1].args[1]["page"], "b9")
        self.assertEqual(self.lib.status()["total"], 2)

    def test_bootstrap_resumes_stages_and_is_idempotent_after_completion(self):
        library = mod.Library(pathlib.Path(self.tmp.name) / "bootstrap.sqlite3")
        client = Mock()
        client.get.side_effect = [
            [{"id": 20, "title": "tag_group:posture", "body": "[[sitting]]"}], [],
            [tag("walking", 9)], [],
        ]
        states = mod.bootstrap(library, client)
        self.assertTrue(states["groups"]["complete"])
        self.assertTrue(states["tags"]["complete"])
        self.assertEqual(client.get.call_count, 4)

        complete_client = Mock()
        repeated = mod.bootstrap(library, complete_client)
        self.assertTrue(repeated["groups"]["skipped"])
        self.assertTrue(repeated["tags"]["skipped"])
        complete_client.get.assert_not_called()

    def test_repeated_cursor_stops(self):
        with self.assertRaises(ValueError):
            mod.sync(self.lib, Mock(get=Mock(return_value=[tag()])), pages=1)
        self.assertEqual(self.lib.checkpoint("tags"), {"cursor": 10})

    def test_group_filter_and_first_page_force_id_order(self):
        client = Mock(get=Mock(return_value=[{"id": 20, "title": "tag_group:posture", "body": "[[sitting]]"}]))
        mod.sync(self.lib, client, "groups", pages=1)
        params = client.get.call_args.args[1]
        self.assertEqual(params["search[title_like]"], "tag_group:*")
        self.assertEqual(params["page"], "b2147483647")
        self.assertEqual(self.lib.checkpoint("groups")["cursor"], 20)

    def test_ignored_group_filter_or_wrong_order_never_commits(self):
        for rows in [[{"id": 20, "title": "unrelated"}],
                     [{"id": 19, "title": "tag_group:a"}, {"id": 20, "title": "tag_group:b"}]]:
            with self.assertRaises(ValueError):
                mod.sync(self.lib, Mock(get=Mock(return_value=rows)), "groups", pages=1)
            self.assertFalse(self.lib.checkpoint("groups"))

    def test_pending_never_changes_search_or_sampling(self):
        self.lib.save_drafts([draft()], [tag()], "test-model")
        self.assertEqual(self.lib.search("sitting"), [])  # unknown safety
        self.assertEqual(self.lib.sample_pool(["pose.posture"]), [])
        self.lib.review("sitting", True)
        self.assertEqual(self.lib.search("坐姿")[0]["name"], "sitting")
        self.assertEqual(len(self.lib.sample_pool(["pose.posture"])), 1)

    def test_annotation_provenance_survives_review_and_reopen(self):
        self.lib.save_drafts([draft()], [tag()], "connected-model")
        pending = self.lib.pending()[0]
        self.assertEqual(pending["status"], "pending")
        self.assertEqual(pending["model"], "connected-model")
        self.assertRegex(pending["updated_at"], r"^\d{4}-\d{2}-\d{2}T")
        self.assertEqual(self.lib.status()["last_annotation_update"], pending["updated_at"])
        self.assertFalse(self.lib.lookup(["sitting"])["sitting"]["annotation"])
        self.lib.review("sitting", True)
        item = mod.Library(self.lib.path).lookup(["sitting"])["sitting"]
        self.assertEqual(item["annotation_source"], "model")
        self.assertEqual(item["annotation_model"], "connected-model")
        self.assertEqual(item["annotation_status"], "approved")
        self.assertEqual(item["annotation_confidence"], .9)
        self.assertEqual(item["annotation_updated_at"], pending["updated_at"])

    def test_manual_label_replaces_pending_without_adopting_draft_taxonomy(self):
        self.lib.save_drafts([draft(kind="outfit", facets=["clothing.top"])], [tag()], "model-draft")
        self.lib.edit_translation("sitting", "人工坐姿")
        self.lib.save_translations([{"name":"sitting", "cn_name":"后来的模型译名"}], [tag()], "new-model")
        item = mod.Library(self.lib.path).lookup(["sitting"])["sitting"]
        self.assertEqual(item["cn_name"], "人工坐姿")
        self.assertEqual(item["annotation_source"], "manual")
        self.assertEqual(item["annotation_model"], "manual:ui")
        self.assertIsNone(item["annotation_confidence"])
        self.assertEqual(item["facets"], [])
        self.assertEqual(self.lib.pending(), [])
        with self.lib.connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM audit").fetchone()[0], 1)

    def test_translation_only_does_not_claim_synthetic_confidence(self):
        self.lib.save_translations([{"name":"sitting", "cn_name":"坐姿"}], [tag()], "label-model")
        item = self.lib.lookup(["sitting"])["sitting"]
        self.assertEqual(item["annotation_source"], "model")
        self.assertIsNone(item["annotation_confidence"])

    def test_translation_route_returns_manual_provenance_from_sqlite(self):
        self.lib.edit_translation("sitting", "人工坐姿")
        path = pathlib.Path(__file__).resolve().parents[1] / "eagle_suite/danbooru_search.py"
        function = next(n for n in ast.parse(path.read_text("utf-8-sig")).body
                        if isinstance(n, ast.AsyncFunctionDef) and n.name == "route_translate_batch")
        function.decorator_list = []
        env = {"os":os, "re":re, "asyncio":asyncio, "LIBRARY_PATH":str(self.lib.path),
               "_load_tag_translations":lambda:{}, "_library_lookup":self.lib.lookup, "FACETS":mod.FACETS,
               "web":Mock(json_response=lambda value:value)}
        exec(compile(ast.Module(body=[function], type_ignores=[]), str(path), "exec"), env)
        async def request_json():return {"tags":["sitting"]}
        result = asyncio.run(env["route_translate_batch"](Mock(json=request_json)))
        self.assertEqual(result["translations"]["sitting"], "人工坐姿")
        self.assertEqual(result["metadata"]["sitting"]["annotation_source"], "manual")
        self.assertTrue(result["metadata"]["sitting"]["translation_manual"])

    def test_targeted_candidates_include_explicit_official_types_without_expanding_automatic_pool(self):
        rows = [tag("artist_alias", 9, category=1),
                tag("copyright_title", 8, category=3),
                tag("character_name", 7, category=4),
                tag("meta_marker", 6, category=5)]
        self.lib.save_page("tags", rows, {})
        automatic = {row["name"] for row in self.lib.candidates(20)}
        self.assertNotIn("artist_alias", automatic)
        self.assertNotIn("copyright_title", automatic)
        self.assertNotIn("meta_marker", automatic)
        targeted = self.lib.candidates(20, names=[row["name"] for row in rows])
        self.assertEqual([row["name"] for row in targeted], [row["name"] for row in rows])
        self.assertEqual([row["category"] for row in targeted], [1, 3, 4, 5])

    def test_reviewed_translation_purpose_rating_and_body_facets_survive_reopen(self):
        item = draft(kind="body", facets=["body.anatomy", "body.proportions"], cn_name="身体比例")
        self.lib.save_drafts([item], [tag()], "connected-api-model")
        self.assertEqual(self.lib.lookup(["sitting"])["sitting"]["kind"], "general")
        self.assertEqual(self.lib.pending()[0]["kind"], "body")
        self.lib.review("sitting", True)
        reopened = mod.Library(self.lib.path)
        result = reopened.search("身体比例")[0]
        self.assertEqual(result["kind"], "body")
        self.assertEqual(result["facets"], ["body.anatomy", "body.proportions"])
        self.assertEqual(result["rating"], "safe")
        self.assertEqual(result["nsfw"], 0)
        self.assertEqual(reopened.translation_map()["sitting"], "身体比例")

    def test_legacy_reviewed_annotation_without_kind_gets_facet_purpose(self):
        self.lib.save_drafts([draft(facets=["face.eyes"])], [tag()], "legacy")
        with self.lib.connect() as db:
            row = db.execute("SELECT payload FROM annotations WHERE name='sitting'").fetchone()
            payload = json.loads(row["payload"])
            payload.pop("kind")
            db.execute("UPDATE annotations SET payload=? WHERE name='sitting'", (json.dumps(payload),))
        self.lib.review("sitting", True)
        self.assertEqual(self.lib.lookup(["sitting"])["sitting"]["kind"], "face")

    def test_person_safety_facets_require_consistent_rating_without_partial_write(self):
        invalid = [
            draft(kind="identity", facets=["identity.person_sfw"], rating="unknown"),
            draft(kind="identity", facets=["identity.person_nsfw"], rating="safe"),
            draft(kind="identity", facets=["identity.person_sfw", "identity.person_nsfw"], rating="safe"),
            draft(kind="made_up"),
        ]
        for item in invalid:
            with self.assertRaises(ValueError):
                self.lib.save_drafts([item], [tag()], "connected-api-model")
        self.assertEqual(self.lib.pending(), [])
        self.lib.save_drafts([draft(kind="identity", facets=["identity.person_nsfw"], rating="explicit")], [tag()], "connected-api-model")
        self.lib.review("sitting", True)
        self.assertEqual(self.lib.lookup(["sitting"])["sitting"]["nsfw"], 1)
        self.assertEqual(self.lib.search("sitting"), [])

    def test_official_refresh_preserves_reviewed_annotation(self):
        self.lib.save_drafts([draft()], [tag()], "test-model")
        self.lib.review("sitting", True)
        self.lib.save_page("tags", [tag(post_count=20000)], {})
        item = self.lib.lookup(["sitting"])["sitting"]
        self.assertEqual(item["cn_name"], "坐姿")
        self.assertEqual(item["post_count"], 20000)

    def test_malformed_batch_is_not_partially_saved(self):
        for item in [draft(name="made_up"), draft(facets=["not_a_facet"]), draft(confidence=float("nan")), draft(rating="maybe")]:
            with self.assertRaises(ValueError):
                self.lib.save_drafts([item], [tag()], "test")
        self.assertEqual(self.lib.pending(), [])

    def test_multiple_facets_and_rejection(self):
        self.lib.save_drafts([draft(facets=["pose.posture", "action.object"])], [tag()], "test")
        self.lib.review("sitting", False)
        self.assertEqual(self.lib.pending(), [])
        self.assertEqual(self.lib.approved(), {})
        self.assertEqual(self.lib.candidates(), [])  # rejection isn't immediately retried

    def test_deprecated_never_sampled(self):
        self.lib.save_drafts([draft()], [tag()], "test")
        self.lib.review("sitting", True)
        self.lib.save_page("tags", [tag(is_deprecated=True)], {})
        self.assertEqual(self.lib.search("坐姿", show_nsfw=True), [])
        self.assertEqual(self.lib.sample_pool(["pose.posture"]), [])

    def test_empty_tags_never_appear_in_search(self):
        self.lib.save_page("tags", [tag("empty_tag", 9, post_count=0)], {})
        self.assertEqual(self.lib.search("empty_tag", show_nsfw=True), [])

    def test_wiki_groups_are_candidates_and_refresh_replaces_links(self):
        page = {"title": "tag_group:posture", "body": "[[sitting|坐]] [[tag_group:body]] [[sitting]]"}
        self.lib.save_page("groups", [page], {})
        self.assertEqual(self.lib.candidates()[0]["groups"], ["tag_group:posture"])
        self.assertEqual(self.lib.approved(), {})
        self.lib.save_page("groups", [{**page, "body": "[[standing]]"}], {})
        self.assertEqual(self.lib.candidates()[0]["groups"], [])

    def test_wiki_missing_is_cached_and_long_text_not_truncated(self):
        client = Mock(get=Mock(return_value=[{"id": 1, "title": "sitting", "body": "释义" * 6000}]))
        self.lib.fetch_candidate_wikis(client, 1)
        self.lib.fetch_candidate_wikis(client, 1)
        self.assertEqual(client.get.call_count, 1)
        _, prompt = mod.translation_prompt(self.lib.candidates(1))
        self.assertIn("释义" * 6000, prompt)

    def test_wiki_repeated_batches_advance_and_distinguish_absent_pages(self):
        self.lib.save_page("tags", [tag("standing", 9, post_count=9000), tag("walking", 8, post_count=8000)], {})
        self.lib.cache_wiki("sitting", {"title": "sitting", "body": "Sitting"})
        client = Mock(get=Mock(side_effect=[[], [{"title": "walking", "body": "Walking"}]]))

        self.assertEqual(self.lib.fetch_candidate_wikis(client, 1), {"stage": "wiki", "wiki_checked": 1, "wiki_found": 0, "wiki_missing": 1})
        self.assertEqual(self.lib.fetch_candidate_wikis(client, 1), {"stage": "wiki", "wiki_checked": 1, "wiki_found": 1, "wiki_missing": 0})
        self.assertEqual(self.lib.fetch_candidate_wikis(client, 1)["wiki_checked"], 0)
        self.assertEqual([call.args[1]["search[title]"] for call in client.get.call_args_list], ["standing", "walking"])
        rows = self.lib.candidates(3)
        self.assertEqual([r["official_wiki"] for r in rows], [
            {"title": "sitting", "body": "Sitting"}, {}, {"title": "walking", "body": "Walking"},
        ])

    def test_export_includes_pending_and_escapes_markdown(self):
        self.lib.save_drafts([draft(note="<script>|hello\nworld")], [tag()], "test")
        path = pathlib.Path(self.tmp.name) / "export.jsonl"
        self.lib.export(path)
        self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["status"], "pending")
        self.lib.review("sitting", True)
        self.lib.export(path)
        text = path.with_suffix(".md").read_text(encoding="utf-8")
        self.assertIn("&lt;script&gt;&#124;hello<br>world", text)

    def test_literal_search_wildcards(self):
        self.lib.save_page("tags", [tag("test_tag", 9), tag("testXtag", 8)], {})
        self.assertEqual([r["name"] for r in self.lib.search("test_tag", show_nsfw=True)], ["test_tag"])

    def test_semantic_catalog_is_bounded_and_prioritizes_enriched_rows(self):
        self.lib.save_page("tags", [
            tag("approved_cold", 9, post_count=5),
            tag("hot_english", 8, post_count=9000),
            tag("cold_english", 7, post_count=4),
        ], {})
        row = tag("approved_cold", 9, post_count=5)
        self.lib.save_drafts([draft(name="approved_cold", cn_name="已审核冷门词")], [row], "test")
        self.lib.review("approved_cold", True)

        names = [item["name"] for item in self.lib.semantic_catalog(limit=1000, min_count=5000)]
        self.assertIn("approved_cold", names)
        self.assertIn("hot_english", names)
        self.assertNotIn("cold_english", names)
        self.assertEqual(self.lib.translation_map()["approved_cold"], "已审核冷门词")
        self.assertGreaterEqual(self.lib.semantic_revision()["approved"], 1)


class NetworkPolicyTests(unittest.TestCase):
    def client(self, responses):
        session = Mock()
        session.get.side_effect = responses
        event = Mock(wait=Mock(return_value=False))
        return mod.PoliteClient(session, event), session, event

    def response(self, code=200, headers=None, data=None):
        return Mock(status_code=code, headers=headers or {"Content-Type": "application/json"}, json=Mock(return_value=[] if data is None else data))

    def test_429_obeys_retry_after(self):
        client, session, event = self.client([self.response(429, {"Retry-After": "17"}), self.response()])
        self.assertEqual(client.get("/tags.json", {}), [])
        self.assertIn(unittest.mock.call(17.0), event.wait.call_args_list)
        self.assertEqual(session.get.call_count, 2)

    def test_denial_and_html_stop_without_bypass(self):
        for response in [self.response(403), self.response(302), self.response(200, {"Content-Type": "text/html"})]:
            client, session, _ = self.client([response])
            with self.assertRaises(RuntimeError):
                client.get("/tags.json", {})
            self.assertEqual(session.get.call_count, 1)

    def test_stop_interrupts_before_request(self):
        client, session, event = self.client([])
        event.wait.return_value = True
        with self.assertRaises(InterruptedError):
            client.get("/tags.json", {})
        session.get.assert_not_called()

    def test_configured_base_url_and_periodic_long_pause(self):
        session = Mock()
        session.get.side_effect = [self.response(), self.response()]
        event = Mock(wait=Mock(return_value=False))
        client = mod.PoliteClient(
            session, event, interval=2, jitter=0,
            pause_every=1, pause_seconds=7,
            base_url="https://metadata.example.test/",
        )
        with patch.object(mod.random, "uniform", return_value=0):
            client.get("/tags.json", {})
            client.get("/tags.json", {})
        self.assertEqual(session.get.call_args_list[0].args[0], "https://metadata.example.test/tags.json")
        self.assertIn(unittest.mock.call(7.0), event.wait.call_args_list)


if __name__ == "__main__":
    unittest.main()
