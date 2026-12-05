"""Prompt destinations must not share destructive tag cleanup."""
import importlib.util
from pathlib import Path
import unittest


def formatter():
    path = Path(__file__).resolve().parents[1] / 'eagle_suite/danbooru_tag_format.py'
    spec = importlib.util.spec_from_file_location('danbooru_tag_format_fixture', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TagFormatTests(unittest.TestCase):
    def setUp(self):
        self.f = formatter()

    def test_readable_words_preserve_names_emoticons_and_prompt_directives(self):
        cases = {
            ' black_hair  ': 'black hair',
            'Aqua_(KonoSuba)': 'Aqua (KonoSuba)',
            '(blue_eyes:1.25)': '(blue eyes:1.25)',
            '^_^, o_o, T_T, >_<': '^_^, o_o, T_T, >_<',
            "artist's_name / blue-green": "artist's name / blue-green",
            'score_7': 'score_7',
            '<lora:my_model:0.7>': '<lora:my_model:0.7>',
            'embedding:my_model': 'embedding:my_model',
            '__my_wildcard__': '__my_wildcard__',
        }
        for raw, expected in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(self.f.readable_tag(raw), expected)
        self.assertEqual(self.f.readable_tag('black_hair', underscore_mode='keep'), 'black_hair')

    def test_sdxl_escapes_character_qualifiers_but_preserves_explicit_weights(self):
        result = self.f.format_prompt(
            ['aqua_(konosuba)', '(blue_eyes:1.25)', '(smile)', r'aqua \(konosuba\)', '^_^'], 'sdxl')
        self.assertIn(r'aqua \(konosuba\)', result)
        self.assertNotIn(r'\\(', result)
        self.assertIn('(blue eyes:1.25)', result)
        self.assertIn('(smile)', result)
        self.assertIn('^_^', result)

    def test_anima_keeps_score_tokens_and_phrase_case_and_artist_prefix(self):
        result = self.f.format_prompt(
            ['Blue_Hair', 'score_7', 'artist_name', '(standing:1.2)'], 'anima', 2,
            phrases=['Aqua looks toward the City of Axel.'], categories={'artist_name': 'artist'})
        self.assertEqual(result.count('score_7'), 1)
        self.assertIn('nsfw', result)
        self.assertNotIn('questionable', result)
        self.assertIn('blue hair', result)
        self.assertIn('@artist name', result)
        self.assertIn('(standing:1.2)', result)
        self.assertIn('Aqua looks toward the City of Axel.', result)

    def test_destination_formatting_does_not_mutate_tags_or_duplicate_quality(self):
        tags = ['best_quality', 'black_hair', 'o_o']
        self.f.format_prompt(tags, 'sdxl')
        result = self.f.format_prompt(tags, 'anima')
        self.assertEqual(tags, ['best_quality', 'black_hair', 'o_o'])
        self.assertEqual(result.count('best quality'), 1)
        self.assertIn('o_o', result)

    def test_explicit_anima_score_and_rating_override_defaults(self):
        result = self.f.format_prompt(['score_9', 'nsfw'], 'anima', 0)
        self.assertNotIn('score_7', result)
        self.assertNotIn(', safe', result)
        self.assertEqual(result.count('score_9'), 1)


if __name__ == '__main__':
    unittest.main()
