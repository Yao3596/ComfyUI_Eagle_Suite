"""Specific safe failures for model-output contract errors."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).parent))
from test_danbooru_auto_workflow import search_module


class AnnotationModelContractTests(unittest.TestCase):
    def test_parser_distinguishes_empty_and_non_annotation_prose(self):
        search = search_module()
        for content, code in [('', 'model_output_empty'), ('这是一份标签列表。请问需要怎样处理？', 'annotation_json_invalid')]:
            with self.subTest(code=code):
                with self.assertRaises(ValueError) as caught:
                    search._parse_library_model_payload(content)
                self.assertEqual(code, getattr(caught.exception, 'code', None))
                self.assertEqual('parse', caught.exception.stage)

    def test_api_envelope_errors_have_public_codes_without_response_body(self):
        search = search_module()
        for body, finish, code in [(None, None, 'api_non_json'), ({'choices': []}, None, 'api_envelope_invalid'),
                                  ({'choices': [{'finish_reason': 'length', 'message': {'content': 'SECRET truncated'}}]}, 'length', 'model_output_truncated')]:
            with self.subTest(code=code):
                response = Mock(status_code=200)
                response.json.side_effect = ValueError('SECRET invalid body') if body is None else None
                response.json.return_value = body
                with patch('requests.post', return_value=response), self.assertRaises(ValueError) as caught:
                    search._library_model_from_ports([{'name': 'black_hair'}], api_config={
                        'base_url': 'https://example.invalid/v1', 'model': 'fixture', 'api_key': 'dummy'})
                self.assertEqual(code, getattr(caught.exception, 'code', None))
                self.assertNotIn('SECRET', str(caught.exception))


if __name__ == '__main__':
    unittest.main()
