"""Read-only exclusion suggestions: no ComfyUI, models, API or user DB."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest
from unittest import mock
from contextlib import closing

MODULE_PATH = Path(__file__).resolve().parents[1] / "eagle_suite/danbooru_suggestions.py"
if MODULE_PATH.is_file():
    SPEC = importlib.util.spec_from_file_location("exclusion_suggestions_test", MODULE_PATH)
    MODULE = importlib.util.module_from_spec(SPEC)
    SPEC.loader.exec_module(MODULE)
else:
    MODULE = None


class SuggestionTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(MODULE, "The standalone local DB suggestion module is missing")
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "tags.sqlite3"
        with closing(sqlite3.connect(self.path)) as db, db:
            db.executescript("""
                CREATE TABLE tags(name TEXT PRIMARY KEY,cn_name TEXT DEFAULT '',post_count INTEGER,deprecated INTEGER DEFAULT 0);
                CREATE INDEX tag_popularity ON tags(post_count DESC);
                CREATE TABLE annotations(name TEXT PRIMARY KEY,payload TEXT,status TEXT);
                CREATE TABLE group_links(name TEXT,title TEXT,PRIMARY KEY(name,title));
            """)
            db.executemany("INSERT INTO tags VALUES(?,?,?,?)", [
                ("black_hair", "黑发", 1000, 0), ("black_eyes", "黑色眼睛", 500, 0),
                ("long_hair", "长发", 950, 0), ("weapon", "武器", 800, 0),
                ("blue_hair", "蓝发", 200, 0), ("hair_ornament", "发饰", 300, 0),
                ("rare_gear", "罕见武器", 0, 0), ("old_weapon", "武器旧称", 5000, 1),
                ("literal_%_tag", "百分号%", 10, 0), ("???", "疑问", 12, 0),
            ])
            db.executemany("INSERT INTO annotations VALUES(?,?,?)", [
                ("hair_ornament", json.dumps({"cn_name": "发饰", "note": "固定发簪与头饰"}), "approved"),
                ("blue_hair", "invalid old JSON", "approved"),
                ("weapon", json.dumps({"cn_name": "武器", "note": "未经采用的其他资料"}), "pending"),
            ])
            db.executemany("INSERT INTO group_links VALUES(?,?)", [("black_hair", "hair_colors"), ("blue_hair", "hair_colors")])

    def suggest(self, query, limit=12):
        result = MODULE.suggest_exclusion_tags(self.path, query, limit)
        self.assertEqual("local_db", result["source"])
        self.assertIs(type(result["partial"]), bool)
        self.assertLessEqual(len(result["items"]), min(30, limit))
        return result

    def test_chinese_exact_translation_and_rare_zero_count_are_searchable(self):
        for query, expected in [("黑发", "black_hair"), ("武器", "weapon"), ("长发", "long_hair")]:
            with self.subTest(query=query):
                items = self.suggest(query)["items"]
                self.assertEqual(expected, items[0]["tag"])
                self.assertEqual("translation", items[0]["matched_by"])
        self.assertIn("rare_gear", [item["tag"] for item in self.suggest("武器")["items"]])

    def test_prefix_and_infix_are_bounded_and_exact_canonical_ranks_first(self):
        self.assertEqual("black_hair", self.suggest("black hair")["items"][0]["tag"])
        tags = [item["tag"] for item in self.suggest("black")["items"]]
        self.assertIn("black_hair", tags)
        self.assertIn("black_eyes", tags)
        self.assertIn("long_hair", [item["tag"] for item in self.suggest("hair")["items"]])

    def test_approved_notes_and_relations_are_labeled_without_alias_claims(self):
        note = self.suggest("发簪")["items"][0]
        self.assertEqual(("hair_ornament", "note"), (note["tag"], note["matched_by"]))
        related = next(item for item in self.suggest("black_hair")["items"] if item["tag"] == "blue_hair")
        self.assertEqual("related_group", related["matched_by"])
        self.assertNotIn("alias", json.dumps(self.suggest("black_hair")))
        self.assertFalse(self.suggest("未经采用")["items"])

    def test_sql_wildcards_and_injection_are_literal_queries(self):
        self.assertEqual(["literal_%_tag"], [item["tag"] for item in self.suggest("%")["items"]])
        self.assertFalse(self.suggest("' OR 1=1 --")["items"])
        self.assertNotIn("old_weapon", [item["tag"] for item in self.suggest("武器")["items"]])

    def test_database_bytes_and_schema_are_unchanged(self):
        before = hashlib.sha256(self.path.read_bytes()).hexdigest()
        self.suggest("黑发")
        self.suggest("发簪")
        self.assertEqual(before, hashlib.sha256(self.path.read_bytes()).hexdigest())
        self.assertEqual(["tags.sqlite3"], [file.name for file in self.path.parent.iterdir()])

    def test_missing_database_and_schema_do_not_create_or_modify_files(self):
        missing = self.path.parent / "missing.sqlite3"
        result = MODULE.suggest_exclusion_tags(missing, "黑发")
        self.assertEqual(([], "database_unavailable", True), (result["items"], result["error"], result["partial"]))
        self.assertFalse(missing.exists())
        other = self.path.parent / "other.sqlite3"
        with closing(sqlite3.connect(other)) as db, db:
            db.execute("CREATE TABLE unrelated(value TEXT)")
        before = other.read_bytes()
        self.assertEqual("database_unavailable", MODULE.suggest_exclusion_tags(other, "a")["error"])
        self.assertEqual(before, other.read_bytes())

    def test_empty_query_limits_and_budget_have_explicit_boundaries(self):
        self.assertEqual([], self.suggest("")["items"])
        for query in ["x" * 101, "bad\x00query", None]:
            with self.subTest(query=repr(query)), self.assertRaises(ValueError):
                MODULE.suggest_exclusion_tags(self.path, query)
        with self.assertRaises(ValueError):
            MODULE.suggest_exclusion_tags(self.path, "black", True)
        self.assertLessEqual(len(MODULE.suggest_exclusion_tags(self.path, "a", 999)["items"]), 30)
        start = time.monotonic()
        with mock.patch.object(MODULE, "_QUERY_BUDGET_SECONDS", 0):
            result = self.suggest("unknown")
        self.assertTrue(result["partial"])
        self.assertLess(time.monotonic() - start, .1)


if __name__ == "__main__":
    unittest.main()
