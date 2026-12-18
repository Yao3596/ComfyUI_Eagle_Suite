"""Offline database contracts for bounded full-library annotation batches."""

from contextlib import contextmanager
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "eagle_suite" / "danbooru_library.py"
spec = importlib.util.spec_from_file_location("background_library_under_test", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def tag(name, category=0, post_count=0, deprecated=False):
    return {"name": name, "id": 1, "category": category, "post_count": post_count,
            "is_deprecated": deprecated}


def draft(name, cn_name="待审核注释"):
    return {"name": name, "cn_name": cn_name, "facets": [], "kind": "general",
            "confidence": 0.0, "rating": "unknown", "note": "需要人工确认"}


class BackgroundLibraryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.library = module.Library(Path(self.temporary.name) / "tags.sqlite3")

    def seed(self, rows):
        self.library.save_page("tags", rows, {})

    def test_all_scope_includes_all_official_categories_and_zero_usage(self):
        rows = [tag("a_general", 0), tag("b_artist", 1), tag("c_copyright", 3),
                tag("d_character", 4), tag("e_meta", 5), tag("z_deprecated", 0, deprecated=True)]
        self.seed(rows)
        with self.library.connect() as db:
            db.execute("UPDATE tags SET cn_name='已有词表译名' WHERE name='a_general'")
            db.execute("INSERT INTO tags(name,category,post_count,source) VALUES('invalid_category',2,1,'legacy')")
        selected = self.library.background_candidates(20)
        self.assertEqual([item["name"] for item in selected], [row["name"] for row in rows[:5]])
        self.assertEqual([item["category"] for item in selected], [0, 1, 3, 4, 5])
        self.assertEqual(self.library.background_candidate_count(), 5)
        self.assertEqual(self.library.candidates(20), [], "legacy popularity-limited one-shot pool is unchanged")

    def test_any_existing_annotation_is_excluded_including_manual_and_rejected(self):
        rows = [tag(name) for name in ("a_pending", "b_approved", "c_rejected", "d_manual", "e_remaining")]
        self.seed(rows)
        self.library.save_drafts([draft(row["name"]) for row in rows[:3]], rows[:3], "model")
        self.library.review("b_approved", True)
        self.library.review("c_rejected", False)
        self.library.edit_translation("d_manual", "人工注释")
        self.assertEqual([row["name"] for row in self.library.background_candidates(20)], ["e_remaining"])
        self.assertEqual(self.library.background_candidate_count(), 1)

    def test_keyset_cursor_reopens_without_losing_or_repeating_names(self):
        rows = [tag(name, category=category) for name, category in
                (("a", 0), ("aa", 1), ("b", 3), ("c", 4), ("e", 5), ("z", 0))]
        self.seed(rows)
        cursor, seen = "", []
        while batch := self.library.background_candidates(2, after=cursor):
            names = [row["name"] for row in batch]
            self.assertTrue(all(name > cursor for name in names))
            state = {"cursor": names[-1], "processed": len(seen) + len(batch)}
            self.library.save_drafts([draft(name) for name in names], batch, "connected-model",
                                     action_checkpoint=("background_annotations", state))
            seen.extend(names)
            self.library = module.Library(self.library.path)
            cursor = self.library.checkpoint("background_annotations")["cursor"]
        self.assertEqual(seen, [row["name"] for row in rows])
        self.assertEqual(self.library.background_candidate_count(), 0)
        self.assertEqual(self.library.background_candidates(2, after="zz"), [])

    def test_batch_evidence_is_local_and_uses_bounded_number_of_reads(self):
        self.seed([tag(f"tag_{index:03d}") for index in range(80)])
        self.library.cache_wiki("tag_000", {"id": 10, "title": "tag_000", "body": "Official evidence"})
        self.library.save_page("groups", [{"title": "tag_group:shared", "body": "[[tag_000]] [[tag_001]] [[unrelated]]"}], {})
        original = self.library.connect
        statements = []
        @contextmanager
        def traced():
            with original() as db:
                db.set_trace_callback(statements.append)
                yield db
        with patch.object(self.library, "connect", traced):
            batch = self.library.background_candidates(50)
        self.assertEqual(len(batch), 50)
        self.assertEqual(batch[0]["official_wiki"]["id"], 10)
        self.assertEqual(batch[0]["groups"], ["tag_group:shared"])
        self.assertEqual(batch[1]["groups"], ["tag_group:shared"])
        self.assertIsNone(batch[-1]["official_wiki"])
        self.assertEqual(batch[-1]["groups"], [])
        selects = [sql for sql in statements if sql.lstrip().upper().startswith(("SELECT", "WITH"))]
        self.assertLessEqual(len(selects), 3, "evidence reads must not grow one SELECT per tag")
        self.assertFalse(any(" OFFSET " in sql.upper() for sql in statements))

    def test_evidence_group_bounds_corrupt_wiki_and_primary_key_seek(self):
        self.seed([tag("a"), tag("b"), tag("c")])
        with self.library.connect() as db:
            db.execute("UPDATE tags SET deprecated=NULL WHERE name='b'")
            db.execute("INSERT INTO tag_wikis VALUES('b','[1,2]','fixture')")
            db.executemany("INSERT INTO group_links VALUES(?,?)", [("b", f"tag_group:context_{index:02d}") for index in range(50)])
            plan = db.execute("EXPLAIN QUERY PLAN SELECT t.* FROM tags t WHERE " +
                              self.library._background_filter("all", "a") +
                              " ORDER BY t.name ASC LIMIT ?", ("a", 2)).fetchall()
        batch = self.library.background_candidates(2, after="a")
        self.assertEqual([row["name"] for row in batch], ["b", "c"])
        self.assertIsNone(batch[0]["official_wiki"])
        self.assertEqual(len(batch[0]["groups"]), 32)
        self.assertEqual(batch[0]["groups"][0], "tag_group:context_00")
        self.assertEqual(self.library.background_candidate_count(after="a"), 2)
        self.assertTrue(any("SEARCH t" in row[3] and "name>?" in row[3] for row in plan),
                        [row[3] for row in plan])

    def test_failed_draft_validation_or_transaction_never_advances_background_cursor(self):
        rows = [tag("a"), tag("b")]
        self.seed(rows)
        checkpoint = {"cursor": "", "processed": 0}
        self.library.save_checkpoint("background_annotations", checkpoint)
        with self.assertRaises(ValueError):
            self.library.save_drafts([draft("a"), draft("unknown")], rows, "model",
                                     action_checkpoint=("background_annotations", {"cursor": "b"}))
        self.assertEqual(self.library.checkpoint("background_annotations"), checkpoint)
        with self.library.connect() as db:
            db.execute("CREATE TRIGGER fail_second BEFORE INSERT ON annotations WHEN NEW.name='b' BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        with self.assertRaises(sqlite3.DatabaseError):
            self.library.save_drafts([draft("a"), draft("b")], rows, "model",
                                     action_checkpoint=("background_annotations", {"cursor": "b"}))
        self.assertEqual(self.library.checkpoint("background_annotations"), checkpoint)
        self.assertEqual(self.library.background_candidate_count(), 2)
        self.assertEqual(self.library.pending(), [])

    def test_uncertain_empty_chinese_is_retained_only_as_pending_draft(self):
        self.seed([tag("uncertain_artist", 1)])
        batch = self.library.background_candidates(1)
        self.library.save_drafts([draft("uncertain_artist", cn_name="")], batch, "model",
                                 action_checkpoint=("background_annotations", {"cursor": "uncertain_artist", "processed": 1}))
        self.assertEqual(self.library.pending()[0]["cn_name"], "")
        self.assertEqual(self.library.pending()[0]["status"], "pending")
        self.assertEqual(self.library.background_candidate_count(), 0)
        self.assertEqual(self.library.translation_map(), {})

    def test_concurrent_manual_annotation_is_not_overwritten_by_saved_background_batch(self):
        self.seed([tag("a"), tag("b")])
        batch = self.library.background_candidates(2)
        self.library.edit_translation("a", "人工优先")
        result = self.library.save_drafts([draft("a"), draft("b")], batch, "background-model",
                                          action_checkpoint=("background_annotations", {"cursor": "b"}))
        self.assertEqual(result["applied_names"], ["b"])
        self.assertEqual(self.library.lookup(["a"])["a"]["cn_name"], "人工优先")
        self.assertEqual(self.library.checkpoint("background_annotations")["cursor"], "b")

    def test_background_applied_and_skipped_counts_commit_with_actual_inserts(self):
        self.seed([tag("a"), tag("b")])
        batch = self.library.background_candidates(2)
        self.library.edit_translation("a", "人工优先")
        state = {"cursor": "b", "processed": 9, "applied": 5, "skipped": 2}
        result = self.library.save_drafts([draft("a"), draft("b")], batch, "model",
                                          action_checkpoint=("background_annotations", state))
        persisted = self.library.checkpoint("background_annotations")
        self.assertEqual(persisted, {**state, "applied": 6, "skipped": 3})
        self.assertEqual(result["checkpoint"], persisted)
        self.assertEqual(state["applied"], 5, "the controller's supplied snapshot is not mutated")
        self.assertEqual(self.library.background_candidate_count(), 0)

    def test_ordinary_action_checkpoint_semantics_do_not_change(self):
        self.seed([tag("a")])
        state = {"cursor": "a", "applied": 7, "skipped": 9}
        result = self.library.save_drafts([draft("a")], [tag("a")], "model",
                                          action_checkpoint=("canvas_action", state))
        self.assertEqual(self.library.checkpoint("canvas_action"), state)
        self.assertNotIn("checkpoint", result)

    def test_invalid_background_progress_counts_roll_back_drafts_and_cursor(self):
        self.seed([tag("a")])
        self.library.save_checkpoint("background_annotations", {"cursor": "", "applied": 0, "skipped": 0})
        for count in (-1, True, "2", 1.5):
            with self.subTest(count=count), self.assertRaises(ValueError):
                self.library.save_drafts([draft("a")], [tag("a")], "model",
                    action_checkpoint=("background_annotations", {"cursor": "a", "applied": count, "skipped": 0}))
            self.assertEqual(self.library.checkpoint("background_annotations")["cursor"], "")
            self.assertEqual(self.library.background_candidate_count(), 1)

    def test_invalid_limits_cursor_and_scope_are_rejected(self):
        for args in ((0,), (-1,), (201,), (True,), (1.5,)):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.library.background_candidates(*args)
        for kwargs in ({"after": 1}, {"scope": "all; DROP TABLE tags"}):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                self.library.background_candidates(20, **kwargs)
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                self.library.background_candidate_count(**kwargs)

    def test_auto_approved_batch_is_queryable_and_applies_labels_atomically(self):
        self.seed([tag("a"), tag("b")])
        payload = [draft("a", "自动中文"), draft("b", "")]
        payload[0].update(facets=["pose.posture"], rating="general", kind="action")
        state = {"cursor": "b", "processed": 2, "applied": 0, "skipped": 0}
        result = self.library.save_drafts(payload, self.library.background_candidates(2), "model",
            action_checkpoint=("background_annotations", state), auto_approve=True)
        self.assertEqual(result["status"], "approved")
        self.assertEqual(self.library.pending(), [])
        self.assertEqual(self.library.lookup(["a"])["a"]["facets"], ["pose.posture"])
        self.assertEqual(self.library.translation_map(), {"a": "自动中文"})
        with self.library.connect() as db:
            self.assertEqual(db.execute("SELECT cn_name FROM tags WHERE name='a'").fetchone()[0], "自动中文")
        self.assertEqual(self.library.checkpoint("background_annotations")["applied"], 2)

    def test_auto_approval_never_overwrites_existing_manual_annotation(self):
        self.seed([tag("a"), tag("b")])
        batch = self.library.background_candidates(2)
        self.library.edit_translation("a", "人工中文")
        result = self.library.save_drafts([draft("a", "模型覆盖"), draft("b", "新增中文")], batch,
                                           "model", auto_approve=True)
        self.assertEqual(result["applied_names"], ["b"])
        self.assertEqual(self.library.lookup(["a"])["a"]["cn_name"], "人工中文")

    def test_auto_approval_label_failure_rolls_back_labels_annotations_and_progress(self):
        self.seed([tag("a"), tag("b")])
        previous = {"cursor": "", "processed": 0, "applied": 0, "skipped": 0}
        self.library.save_checkpoint("background_annotations", previous)
        with self.library.connect() as db:
            db.execute("CREATE TRIGGER fail_label BEFORE UPDATE OF cn_name ON tags WHEN NEW.name='b' BEGIN SELECT RAISE(ABORT,'label fixture'); END")
        with self.assertRaises(sqlite3.DatabaseError):
            self.library.save_drafts([draft("a", "中文甲"), draft("b", "中文乙")], [tag("a"), tag("b")],
                "model", action_checkpoint=("background_annotations", {**previous, "cursor": "b", "processed": 2}),
                auto_approve=True)
        self.assertEqual(self.library.checkpoint("background_annotations"), previous)
        self.assertEqual(self.library.approved(), {})
        with self.library.connect() as db:
            self.assertEqual([row[0] for row in db.execute("SELECT cn_name FROM tags ORDER BY name")], ["", ""])

    def test_manual_full_edit_approves_pending_and_preserves_taxonomy(self):
        self.seed([tag("a")])
        payload = draft("a", "模型译名")
        payload.update(facets=["pose.posture"], rating="general", kind="action")
        self.library.save_drafts([payload], [tag("a")], "model")
        edited = self.library.edit_annotation("a", {"cn_name": "人工译名", "note": "人工修正说明"})
        self.assertEqual(edited["name"], "a")
        row = self.library.lookup(["a"])["a"]
        self.assertEqual(row["cn_name"], "人工译名")
        self.assertEqual(row["annotation"]["note"], "人工修正说明")
        self.assertEqual(row["facets"], ["pose.posture"])
        self.assertEqual(row["annotation_status"], "approved")
        self.assertEqual(row["annotation_model"], "manual:ui")
        self.assertEqual(self.library.pending(), [])

    def test_tag_correction_moves_annotation_without_renaming_official_primary_key(self):
        self.seed([tag("wrong"), tag("correct", category=4)])
        with self.library.connect() as db:
            db.execute("UPDATE tags SET cn_name='原始词表译名' WHERE name='wrong'")
        source = self.library.background_candidates(2)
        source = [row for row in source if row["name"] == "wrong"]
        self.library.save_drafts([draft("wrong", "模型错译")], source, "model", auto_approve=True)
        result = self.library.edit_annotation("wrong", {"tag": "correct", "cn_name": "正确中文", "note": "改正对应标签"})
        self.assertEqual(result["previous_name"], "wrong")
        self.assertEqual(result["name"], "correct")
        rows = self.library.lookup(["wrong", "correct"])
        self.assertEqual(rows["correct"]["category"], "character")
        self.assertEqual(rows["correct"]["cn_name"], "正确中文")
        self.assertEqual(rows["wrong"]["cn_name"], "原始词表译名")
        with self.library.connect() as db:
            self.assertEqual(db.execute("SELECT status FROM annotations WHERE name='wrong'").fetchone()[0], "rejected")
            self.assertEqual(db.execute("SELECT count(*) FROM tags").fetchone()[0], 2)

    def test_existing_canonical_collision_preserves_target_taxonomy_and_manual_protection(self):
        self.seed([tag("source"), tag("target"), tag("manual")])
        self.library.save_drafts([draft("source")], [tag("source")], "model")
        target = draft("target", "目标原译名")
        target.update(facets=["clothing.top"], kind="outfit", rating="general")
        self.library.save_drafts([target], [tag("target")], "model", auto_approve=True)
        self.library.edit_annotation("source", {"tag": "target", "cn_name": "更正中文", "note": "更正说明"})
        row = self.library.lookup(["target"])["target"]
        self.assertEqual(row["facets"], ["clothing.top"])
        self.assertEqual(row["kind"], "outfit")
        self.library.edit_translation("manual", "已有人工作")
        with self.assertRaises(ValueError):
            self.library.edit_annotation("target", {"tag": "manual", "cn_name": "不能覆盖"})
        self.assertEqual(self.library.lookup(["manual"])["manual"]["cn_name"], "已有人工作")
        self.library.edit_annotation("target", {"tag": "custom_later", "cn_name": "再次更正"})
        self.assertEqual(self.library.lookup(["target"])["target"]["cn_name"], "",
                         "a second correction must restore the target's actual catalog label, not its prior model label")

    def test_annotation_listing_handles_all_statuses_with_raw_canonical_ids(self):
        self.seed([tag("a"), tag("b"), tag("c")])
        self.library.save_drafts([draft("a"), draft("b"), draft("c")], [tag("a"), tag("b"), tag("c")], "model")
        self.library.review("b", True)
        self.library.review("c", False)
        all_rows = self.library.annotations(status="all", limit=2)
        self.assertEqual([row["name"] for row in all_rows], ["a", "b"])
        self.assertEqual([row["status"] for row in all_rows], ["pending", "approved"])
        self.assertEqual(self.library.annotations(status="all", after="b")[0]["status"], "rejected")
        self.assertEqual(self.library.annotations(status="approved")[0]["tag"], "b")
        self.assertEqual(self.library.annotations(status="pending")[0]["note"], "需要人工确认")

    def test_manual_editor_rejects_unknown_tag_and_invalid_schema_without_partial_writes(self):
        self.seed([tag("a")])
        self.library.save_drafts([draft("a")], [tag("a")], "model")
        for updates in ({"tag": "bad\nname"}, {"tag": "bad\u200bname"}, {"tag": "x" * 256}, {"cn_name": 1}, {"note": None}, {"facets": ["invalid"]},
                        {"kind": "invented"}, {"rating": "invalid"}, {"other": "bad"}, {}):
            with self.subTest(updates=updates), self.assertRaises(ValueError):
                self.library.edit_annotation("a", updates)
        self.assertEqual(self.library.pending()[0]["cn_name"], "待审核注释")

    def test_explicit_custom_tag_creation_is_local_searchable_and_keeps_official_row(self):
        self.seed([tag("source", category=4, post_count=10)])
        payload = draft("source", "原注释")
        payload.update(rating="general", kind="identity")
        self.library.save_drafts([payload], [tag("source", category=4)], "model", auto_approve=True)
        result = self.library.edit_annotation("source", {"tag": "My  Custom Character", "cn_name": "自定义角色", "note": "用户命名"})
        self.assertEqual(result["name"], "my_custom_character")
        self.assertTrue(result["custom_tag"])
        lookup = self.library.lookup(["source", "my_custom_character"])
        self.assertEqual(lookup["my_custom_character"]["category"], "character")
        self.assertEqual(lookup["my_custom_character"]["source"], "manual")
        self.assertEqual(lookup["source"]["name"], "source")
        self.assertEqual(self.library.search("自定义角色")[0]["name"], "my_custom_character")

    def test_invalid_custom_edit_never_leaves_an_orphan_custom_tag(self):
        self.seed([tag("source")])
        self.library.save_drafts([draft("source")], [tag("source")], "model")
        with self.assertRaises(ValueError):
            self.library.edit_annotation("source", {"tag": "custom_target", "rating": "invalid"})
        self.assertNotIn("custom_target", self.library.lookup(["custom_target"]))
        self.assertEqual(self.library.pending()[0]["name"], "source")


if __name__ == "__main__":
    unittest.main()
