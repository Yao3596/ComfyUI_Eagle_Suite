"""Adopt historical drafts and find editable annotations using bounded reads."""
from contextlib import contextmanager
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / 'eagle_suite/danbooru_library.py'
spec = importlib.util.spec_from_file_location('pending_library_fixture', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def tag(name, cn_name=''):
    return {'name': name, 'id': 1, 'category': 0, 'post_count': 10, 'cn_name': cn_name}


def annotation(name, cn_name='蓝色眼睛'):
    return {'name': name, 'cn_name': cn_name, 'note': '中文解释', 'facets': ['face.eyes'],
            'kind': 'appearance', 'rating': 'general', 'confidence': .8}


class PendingAnnotationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.lib = module.Library(Path(self.tmp.name) / 'tags.sqlite3')
        self.assertTrue(callable(getattr(self.lib, 'apply_pending_annotations', None)),
                        'historical pending adoption is not implemented')

    def seed(self, names):
        self.lib.save_page('tags', [tag(name) for name in names], {})

    def drafts(self, names):
        self.lib.save_drafts([annotation(name) for name in names], [tag(name) for name in names], 'old-model')

    def test_adopts_pending_atomically_into_live_lookup_and_audit(self):
        self.seed(['a', 'b', 'c', 'd', 'e'])
        self.drafts(['a', 'b', 'c', 'd'])
        self.lib.review('c', True)
        self.lib.review('d', False)
        self.lib.edit_translation('e', '人工修订')
        with self.lib.connect() as db:
            db.execute("UPDATE tags SET cn_name='原始词表' WHERE name='a'")
            before = dict(db.execute("SELECT name,status FROM annotations WHERE name IN ('c','d','e')"))
            audit_before = db.execute('SELECT count(*) FROM audit').fetchone()[0]
        result = self.lib.apply_pending_annotations()
        self.assertEqual(result['applied'], 2)
        self.assertEqual(result['invalid'], 0)
        self.assertEqual(result['applied_names'], ['a', 'b'])
        self.assertFalse(result['has_more'])
        self.assertEqual(self.lib.lookup(['a'])['a']['cn_name'], '蓝色眼睛')
        self.assertEqual(self.lib.lookup(['e'])['e']['cn_name'], '人工修订')
        with self.lib.connect() as db:
            self.assertEqual(dict(db.execute("SELECT name,status FROM annotations WHERE name IN ('c','d','e')")), before)
            self.assertEqual(db.execute('SELECT cn_name FROM tags WHERE name="a"').fetchone()[0], '蓝色眼睛')
            payload = json.loads(db.execute('SELECT payload FROM annotations WHERE name="a"').fetchone()[0])
            self.assertEqual(payload['catalog_cn_name'], '原始词表')
            self.assertEqual(db.execute('SELECT count(*) FROM audit').fetchone()[0], audit_before + 2)
        self.assertEqual(self.lib.apply_pending_annotations()['applied'], 0)
        self.lib.edit_annotation('a', {'tag': 'new_correct_tag', 'cn_name': '修正后的意思'})
        self.assertEqual(self.lib.lookup(['a'])['a']['cn_name'], '原始词表')

    def test_keyset_walk_skips_corruption_and_manual_rows_without_blocking_tail(self):
        names = ['a_bad', 'b_bad', 'c_manual', 'd_manual', 'e_good', 'f_good']
        self.seed(names)
        self.drafts(names)
        with self.lib.connect() as db:
            db.execute("UPDATE annotations SET payload='not json' WHERE name='a_bad'")
            wrong = annotation('wrong_name')
            db.execute("UPDATE annotations SET payload=? WHERE name='b_bad'", (json.dumps(wrong),))
            manual = annotation('c_manual', '人工保留')
            manual['translation_manual'] = True
            db.execute("UPDATE annotations SET payload=? WHERE name='c_manual'", (json.dumps(manual),))
            db.execute("UPDATE annotations SET model='manual:legacy' WHERE name='d_manual'")
        totals = {'applied': 0, 'invalid': 0, 'skipped': 0}
        cursor = ''
        for _ in range(4):
            result = self.lib.apply_pending_annotations(limit=2, after=cursor)
            for key in totals:
                totals[key] += result[key]
            cursor = result['next_after']
            if not result['has_more']:
                break
        else:
            self.fail('bounded walk never reaches the valid tail')
        self.assertEqual(totals, {'applied': 2, 'invalid': 2, 'skipped': 2})
        self.assertEqual(self.lib.lookup(['e_good'])['e_good']['annotation_status'], 'approved')
        with self.lib.connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM annotations WHERE status='pending'").fetchone()[0], 4)
            self.assertEqual(db.execute('SELECT count(*) FROM audit').fetchone()[0], 2)

    def test_invalid_schema_is_never_applied(self):
        mutations = [dict(facets=['invented']), dict(confidence=float('nan')), dict(cn_name=[]),
                     dict(rating='broken'), dict(note=1), dict(facets=['identity.person_sfw'], rating='explicit')]
        names = [f'tag_{index}' for index in range(len(mutations))]
        self.seed(names)
        self.drafts(names)
        with self.lib.connect() as db:
            for name, change in zip(names, mutations):
                payload = {**annotation(name), **change}
                db.execute('UPDATE annotations SET payload=? WHERE name=?', (json.dumps(payload), name))
        result = self.lib.apply_pending_annotations()
        self.assertEqual(result['invalid'], len(names))
        self.assertEqual(result['applied'], 0)
        self.assertEqual(self.lib.annotations(status='approved'), [])

    def test_adoption_normalizes_label_whitespace_and_keeps_existing_catalog_history(self):
        self.seed(['a', 'b'])
        self.lib.save_drafts([annotation('a', '  蓝色眼睛  '), annotation('b')],
                             [tag('a'), tag('b')], 'old-model')
        with self.lib.connect() as db:
            db.execute("UPDATE tags SET cn_name='原词表标签' WHERE name='a'")
            payload = annotation('b')
            payload['catalog_cn_name'] = '更早的原词表标签'
            db.execute('UPDATE annotations SET payload=? WHERE name=?', (json.dumps(payload), 'b'))
        self.lib.apply_pending_annotations()
        self.lib.edit_annotation('a', {'tag': 'corrected_a', 'cn_name': '正确意思'})
        self.lib.edit_annotation('b', {'tag': 'corrected_b', 'cn_name': '正确意思'})
        self.assertEqual(self.lib.lookup(['a'])['a']['cn_name'], '原词表标签')
        self.assertEqual(self.lib.lookup(['b'])['b']['cn_name'], '更早的原词表标签')

    def test_write_failure_rolls_back_every_status_label_and_audit(self):
        self.seed(['a', 'b'])
        self.drafts(['a', 'b'])
        with self.lib.connect() as db:
            db.execute("CREATE TRIGGER fail_second BEFORE UPDATE OF cn_name ON tags WHEN NEW.name='b' "
                       "BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        with self.assertRaisesRegex(sqlite3.IntegrityError, 'fixture failure'):
            self.lib.apply_pending_annotations()
        with self.lib.connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM annotations WHERE status='pending'").fetchone()[0], 2)
            self.assertEqual(db.execute('SELECT count(*) FROM tags WHERE cn_name!=""').fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT count(*) FROM audit').fetchone()[0], 0)

    def test_corrupt_legacy_cards_remain_searchable_and_manually_correctable(self):
        names = ['bad_array', 'bad_string', 'bad_rating']
        self.seed(names)
        self.drafts(names)
        with self.lib.connect() as db:
            db.execute("UPDATE annotations SET payload='[]' WHERE name='bad_array'")
            db.execute('UPDATE annotations SET payload=? WHERE name=?', (json.dumps('legacy string'), 'bad_string'))
            payload = annotation('bad_rating')
            payload['rating'] = 'invented'
            db.execute('UPDATE annotations SET payload=? WHERE name=?', (json.dumps(payload), 'bad_rating'))
        result = self.lib.apply_pending_annotations()
        self.assertEqual(result['invalid'], 3)
        for name in names:
            with self.subTest(name=name):
                found = self.lib.annotations(query=name)
                self.assertEqual([item['tag'] for item in found], [name])
                self.assertEqual(found[0]['nsfw'], None)
                self.lib.edit_annotation(name, {'cn_name': '已人工修正', 'note': '修正历史错误',
                                                'rating': 'general'})
                self.assertEqual(self.lib.lookup([name])[name]['cn_name'], '已人工修正')

    def test_search_canonical_spaces_chinese_and_literal_wildcards(self):
        names = ['blue_eyes', 'bluexeyes', 'rate%mark', 'ratexmark', r'path\name']
        self.seed(names)
        self.drafts(names)
        with self.lib.connect() as db:
            payload = annotation('bluexeyes', '红色头发')
            payload['note'] = '只存在于备注中的特定说明'
            db.execute('UPDATE annotations SET payload=? WHERE name=?', (json.dumps(payload), 'bluexeyes'))
        self.assertEqual([r['name'] for r in self.lib.annotations(query='BLUE EYES')], ['blue_eyes'])
        self.assertEqual([r['name'] for r in self.lib.annotations(query='红色头发')], ['bluexeyes'])
        self.assertEqual([r['name'] for r in self.lib.annotations(query='特定说明')], ['bluexeyes'])
        self.assertEqual([r['name'] for r in self.lib.annotations(query='rate%')], ['rate%mark'])
        self.assertEqual([r['name'] for r in self.lib.annotations(query='path\\')], [r'path\name'])
        self.assertEqual(len(self.lib.annotations('pending', 2, '', '')), 2)
        with self.lib.connect() as db:
            payload = annotation('bluexeyes', '红色 头发')
            db.execute('UPDATE annotations SET payload=? WHERE name=?', (json.dumps(payload), 'bluexeyes'))
        self.assertEqual([r['name'] for r in self.lib.annotations(query='红色 头发')], ['bluexeyes'])

    def test_query_cursor_filters_on_disk_and_escapes_sql_injection(self):
        self.seed([f'blue_{index:03d}' for index in range(50)])
        self.drafts([f'blue_{index:03d}' for index in range(50)])
        statements = []
        original = self.lib.connect
        @contextmanager
        def traced():
            with original() as db:
                db.set_trace_callback(statements.append)
                yield db
        with patch.object(self.lib, 'connect', traced):
            page = self.lib.annotations('pending', limit=3, after='blue_010', query='blue')
        self.assertEqual([r['name'] for r in page], ['blue_011', 'blue_012', 'blue_013'])
        self.assertTrue(any('LIMIT 3' in sql for sql in statements))
        self.assertFalse(any(' OFFSET ' in sql.upper() or 'COUNT(' in sql.upper() for sql in statements))
        with self.lib.connect() as db:
            plan = db.execute("EXPLAIN QUERY PLAN SELECT a.* FROM annotations a LEFT JOIN tags t ON t.name=a.name "
                              "WHERE a.status='pending' AND a.name>? ORDER BY a.name ASC LIMIT ?", ('a', 1)).fetchall()
        self.assertTrue(any('SEARCH a' in row[3] and 'name>?' in row[3] for row in plan), [row[3] for row in plan])
        self.assertEqual(self.lib.annotations(query="' OR 1=1 --"), [])
        for kwargs in (dict(query=None), dict(query='x' * 501), dict(query='bad\x00query')):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                self.lib.annotations(**kwargs)

    def test_migration_batch_validation_and_primary_key_seek(self):
        self.seed(['a', 'b'])
        self.drafts(['a', 'b'])
        for kwargs in (dict(limit=0), dict(limit=True), dict(limit=1001), dict(after=None)):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                self.lib.apply_pending_annotations(**kwargs)
        statements = []
        original = self.lib.connect
        @contextmanager
        def traced():
            with original() as db:
                db.set_trace_callback(statements.append)
                yield db
        with patch.object(self.lib, 'connect', traced):
            self.lib.apply_pending_annotations(limit=1, after='a')
        self.assertTrue(any('LIMIT 1' in sql for sql in statements))
        self.assertFalse(any(' OFFSET ' in sql.upper() or 'COUNT(' in sql.upper() for sql in statements))


if __name__ == '__main__':
    unittest.main()
