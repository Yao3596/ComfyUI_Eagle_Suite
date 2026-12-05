"""Automatic annotation storage and an overview-first library API."""
import asyncio
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).parent))
from test_danbooru_library import mod as library_module, tag, draft


def search_module():
    from test_regressions import PACKAGE
    from eagle_suite_test_package.eagle_suite import danbooru_search
    return danbooru_search


class AutomaticAnnotationWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.search = search_module()
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.library = library_module.Library(Path(self.temp.name) / 'tags.sqlite3')
        self.library.save_page('tags', [tag('black_hair')], {})
        change = patch.object(self.search, 'LIBRARY_PATH', str(self.library.path))
        change.start()
        self.addCleanup(change.stop)

    def test_legacy_one_shot_false_is_still_stored_and_usable(self):
        with patch.object(self.search, '_library_model_from_ports', return_value=([draft('black_hair')], 'fixture')), \
                patch.dict(self.search._library_job, {'running': False}), \
                patch.object(self.search, '_semantic_catalog_dirty', False):
            result = self.search._run_library_port_fill({'id': 'old-request', 'auto_approve': False}, 'node')
            self.assertEqual('approved', result['status'])
            self.assertTrue(self.search._semantic_catalog_dirty)
        self.assertEqual(1, self.library.status()['annotations'].get('approved', 0))
        self.assertEqual('坐姿', self.library.lookup(['black_hair'])['black_hair']['cn_name'])

    def test_settings_translation_route_also_stores_ready_annotations(self):
        with patch.object(self.search, '_library_model', return_value=([draft('black_hair')], 'fixture')), \
                patch.dict(self.search._library_job, {'running': False}), \
                patch.object(self.search, '_semantic_catalog_dirty', False):
            self.search._run_library_job('translate', 0, 20, {})
            self.assertTrue(self.search._semantic_catalog_dirty)
        self.assertEqual(1, self.library.status()['annotations'].get('approved', 0))

    def test_default_status_never_fetches_annotation_records(self):
        from eagle_suite_test_package.eagle_suite import danbooru_background
        fake = Mock()
        fake.status.return_value = {'checkpoints': {}, 'annotations': {'approved': 20}}
        fake.pending.side_effect = AssertionError('overview must not list pending cards')
        fake.annotations.side_effect = AssertionError('overview must not fetch record details')
        with patch.object(self.search, 'Library', return_value=fake), \
                patch.object(danbooru_background, 'controller', return_value=SimpleNamespace(status=lambda: {'status': 'idle'})), \
                patch.object(self.search, 'load_settings', return_value={}):
            response = asyncio.run(self.search.route_library_status(SimpleNamespace(query={})))
        body = json.loads(response.text)
        self.assertEqual([], body['annotations'])
        self.assertEqual([], body['pending'])
        self.assertTrue(body['capabilities']['automatic_annotations'])
        self.assertTrue(body['capabilities']['annotation_search'])

    def test_annotation_details_require_an_explicit_nonempty_search(self):
        from eagle_suite_test_package.eagle_suite import danbooru_background
        fake = Mock()
        fake.status.return_value = {'checkpoints': {}}
        fake.annotations.return_value = [{'name': 'black_hair', 'cn_name': '黑发'}]
        with patch.object(self.search, 'Library', return_value=fake), \
                patch.object(danbooru_background, 'controller', return_value=SimpleNamespace(status=lambda: {'status': 'idle'})), \
                patch.object(self.search, 'load_settings', return_value={}):
            empty = asyncio.run(self.search.route_library_status(SimpleNamespace(query={'include_annotations': '1'})))
            self.assertEqual([], json.loads(empty.text)['annotations'])
            fake.annotations.assert_not_called()
            response = asyncio.run(self.search.route_library_status(SimpleNamespace(query={
                'include_annotations': '1', 'annotation_query': '黑发', 'annotation_limit': '20'})))
        self.assertEqual('black_hair', json.loads(response.text)['annotations'][0]['name'])
        fake.annotations.assert_called_once_with('all', 20, '', query='黑发')

    def test_apply_endpoint_activates_saved_translation_without_a_model(self):
        self.library.save_drafts([draft('black_hair')], self.library.candidates(1), 'historical-model')
        async def body():
            return {'action': 'apply_pending_annotations'}
        with patch.object(self.search, '_library_model_from_ports', side_effect=AssertionError('no model call')), \
                patch.object(self.search, '_background_annotations_saved') as invalidate:
            first = asyncio.run(self.search.route_library_action(SimpleNamespace(json=body)))
            second = asyncio.run(self.search.route_library_action(SimpleNamespace(json=body)))
        self.assertEqual(1, json.loads(first.text)['result']['applied'])
        self.assertEqual(0, json.loads(second.text)['result']['applied'])
        self.assertEqual(1, invalidate.call_count)
        self.assertEqual('坐姿', self.library.lookup(['black_hair'])['black_hair']['cn_name'])
        self.assertEqual(0, self.library.status()['annotations'].get('pending', 0))

    def test_adoption_walk_is_bounded_and_does_not_collect_all_names(self):
        fake = Mock()
        fake.apply_pending_annotations.side_effect = [
            {'applied': 500, 'skipped': 0, 'invalid': 0, 'applied_names': ['many'], 'next_after': 'last_page_1', 'has_more': True},
            {'applied': 37, 'skipped': 2, 'invalid': 1, 'applied_names': ['tail'], 'next_after': 'tail', 'has_more': False},
        ]
        with patch.object(self.search, 'Library', return_value=fake), \
                patch.object(self.search, '_background_annotations_saved') as invalidate:
            result = self.search._apply_pending_library_annotations()
        self.assertEqual({'applied': 537, 'skipped': 2, 'invalid': 1, 'batches': 2}, result)
        self.assertEqual([{'limit': 500, 'after': ''}, {'limit': 500, 'after': 'last_page_1'}],
                         [call.kwargs for call in fake.apply_pending_annotations.call_args_list])
        invalidate.assert_called_once()


if __name__ == '__main__':
    unittest.main()
