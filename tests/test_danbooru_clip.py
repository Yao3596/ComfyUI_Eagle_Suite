"""Native CLIP adapter contracts without loading or downloading model weights."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import unittest

import torch


MODULE = Path(__file__).resolve().parents[1] / 'eagle_suite/danbooru_clip.py'


def adapter():
    spec = importlib.util.spec_from_file_location('danbooru_clip_fixture', MODULE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeClip:
    def __init__(self, model_type='qwen3vl_4b', consume_image=True, output='{"tags": []}'):
        self.transformer = SimpleNamespace(
            model_type=model_type, generate=lambda *args, **kw: None,
            logits=lambda *args: None, preprocess_embed=lambda *args: None,
            visual=object(), model=SimpleNamespace(config=SimpleNamespace(final_norm=True)),
        )
        self.inner = SimpleNamespace(transformer=self.transformer, generate=lambda **kw: None)
        self.cond_stage_model = SimpleNamespace(clip='qwen3vl_4b', clip_name='qwen3vl_4b',
                                               qwen3vl_4b=self.inner)
        self.consume_image = consume_image
        self.output = output
        self.tokenize_calls = []
        self.generate_calls = []

    def tokenize(self, prompt, **kwargs):
        self.tokenize_calls.append((prompt, kwargs))
        tokens = [(101, 1.0)]
        if self.consume_image and kwargs.get('images'):
            tokens.append(({'type': 'image', 'data': kwargs['images'][0]}, 1.0))
        return {'qwen3vl_4b': [tokens]}

    def generate(self, tokens, **kwargs):
        self.generate_calls.append((tokens, kwargs))
        return [100, 101]

    def decode(self, tokens):
        return self.output


class NativeClipAdapterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not MODULE.exists():
            return
        cls.a = adapter()

    def setUp(self):
        self.assertTrue(MODULE.exists(), 'native CLIP adapter is not implemented yet')

    def test_text_annotations_delegate_to_native_and_preserve_system(self):
        clip = FakeClip()
        text, label = self.a.generate_with_clip(clip, '中文注释规则', 'blue_eyes',
                                               max_tokens=256, temperature=0)
        self.assertEqual(text, '{"tags": []}')
        self.assertIn('qwen3vl_4b', label)
        self.assertEqual(clip.tokenize_calls[0][0], 'blue_eyes')
        self.assertEqual(clip.tokenize_calls[0][1]['system_prompt'], '中文注释规则')
        self.assertFalse(clip.tokenize_calls[0][1]['thinking'])
        sampling = clip.generate_calls[0][1]
        self.assertEqual(sampling['max_length'], 256)
        self.assertFalse(sampling['do_sample'])
        self.assertEqual(sampling['seed'], 0)

    def test_first_image_is_kept_bhwc_and_downscaled_with_aspect(self):
        clip = FakeClip()
        image = torch.zeros((2, 1200, 2400, 4))
        image[0, ..., 0] = .4
        image[1, ..., 0] = .9
        self.a.generate_with_clip(clip, 'rules', 'describe', images=image, require_vision=True)
        used = clip.tokenize_calls[0][1]['images'][0]
        self.assertEqual(tuple(used.shape), (1, 512, 1024, 3))
        self.assertTrue(torch.allclose(used[..., 0], torch.full_like(used[..., 0], .4)))
        self.assertIs(used, clip.tokenize_calls[0][1]['image'])
        self.assertEqual(image[1, 0, 0, 0].item(), float(torch.tensor(.9)))

    def test_reference_list_and_qwen35_keep_native_multimodal_path(self):
        clip = FakeClip('qwen35_9b')
        reference = torch.rand((3, 12, 8, 3))
        self.a.generate_with_clip(clip, '', 'describe', images=[reference], require_vision=True)
        self.assertEqual(tuple(clip.tokenize_calls[0][1]['images'][0].shape), (1, 12, 8, 3))
        self.assertEqual(len(clip.generate_calls), 1)

    def test_tied_embeddings_do_not_require_a_separate_lm_head(self):
        clip = FakeClip()
        self.assertFalse(hasattr(clip.transformer.model, 'lm_head'))
        self.assertEqual(self.a.generate_with_clip(clip, '', 'tags')[0], '{"tags": []}')

    def test_plain_clip_or_unsupported_encoder_never_reaches_generation(self):
        for name in ('clip_l', 'qwen25_7b', 'qwen3vl_32b', 'qwen3_06b'):
            with self.subTest(name=name):
                clip = FakeClip(name)
                with self.assertRaisesRegex(ValueError, 'CLIP|Qwen|生成|裁剪'):
                    self.a.generate_with_clip(clip, '', 'tags')
                self.assertEqual(clip.generate_calls, [])
                self.assertEqual(clip.tokenize_calls, [])

    def test_missing_vision_and_silently_ignored_image_are_rejected(self):
        for missing_vision in (False, True):
            with self.subTest(missing_vision=missing_vision):
                clip = FakeClip(consume_image=False)
                if missing_vision:
                    clip.transformer.visual = None
                with self.assertRaisesRegex(ValueError, '图像|视觉|image'):
                    self.a.generate_with_clip(clip, '', 'describe', images=torch.zeros(1, 8, 8, 3),
                                              require_vision=True)
                self.assertEqual(clip.generate_calls, [])

    def test_final_norm_false_or_no_real_generator_rejects_partial_models(self):
        for break_model in ('final_norm', 'generate', 'logits'):
            with self.subTest(break_model=break_model):
                clip = FakeClip()
                if break_model == 'final_norm':
                    clip.transformer.model.config.final_norm = False
                else:
                    setattr(clip.transformer, break_model, None)
                with self.assertRaises(ValueError):
                    self.a.generate_with_clip(clip, '', 'tags')
                self.assertEqual(clip.generate_calls, [])

    def test_custom_model_requires_explicit_capabilities_and_real_backend(self):
        clip = FakeClip('custom_captioner')
        clip.eagle_clip_capabilities = {'text_generation': True, 'vision_generation': True}
        self.assertEqual(self.a.generate_with_clip(clip, '', 'tags')[0], '{"tags": []}')
        clip.transformer.generate = None
        with self.assertRaises(ValueError):
            self.a.generate_with_clip(clip, '', 'tags')

    def test_invalid_parameters_and_images_fail_before_native_calls(self):
        cases = [dict(max_tokens=0), dict(max_tokens=9000), dict(max_tokens=True),
                 dict(temperature=float('nan')), dict(temperature=-1), dict(temperature=3),
                 dict(require_vision=True), dict(images=torch.zeros(1, 0, 2, 3)),
                 dict(images=torch.full((1, 2, 2, 3), float('nan'))),
                 dict(images=torch.full((1, 2, 2, 3), 2.)), dict(images='file.png')]
        for kwargs in cases:
            with self.subTest(kwargs=list(kwargs)):
                clip = FakeClip()
                with self.assertRaises(ValueError):
                    self.a.generate_with_clip(clip, '', 'tags', **kwargs)
                self.assertEqual(clip.generate_calls, [])

    def test_thinking_is_removed_and_unfinished_reasoning_is_not_an_annotation(self):
        clip = FakeClip(output='<think>private chain</think>\n {"tags": []} ')
        self.assertEqual(self.a.generate_with_clip(clip, '', 'tags')[0], '{"tags": []}')
        for output in ('', '  ', '<think>unfinished', 'x' * 262145):
            with self.subTest(kind=output[:20]):
                with self.assertRaises(ValueError):
                    self.a.generate_with_clip(FakeClip(output=output), '', 'tags')

    def test_literal_think_marker_in_json_note_is_preserved(self):
        output = '{"note": "The literal token </think> ends a reasoning block."}'
        self.assertEqual(self.a.generate_with_clip(FakeClip(output=output), '', 'tags')[0], output)

    def test_fake_image_metadata_cannot_satisfy_image_consumption_check(self):
        clip = FakeClip()
        clip.tokenize = lambda *a, **kw: {'tokens': [[({'type': 'image', 'data': 'ignored'}, 1)]]}
        with self.assertRaisesRegex(ValueError, '图像|image'):
            self.a.generate_with_clip(clip, '', 'describe', images=torch.zeros(1, 8, 8, 3))
        self.assertEqual(clip.generate_calls, [])

    @unittest.skipUnless(os.environ.get('COMFYUI_ROOT'), 'optional installed native tokenizer smoke test')
    def test_native_qwen_tokenizer_cpu_without_loading_model_weights(self):
        script = '''
import os,sys
sys.argv=[sys.argv[0],'--cpu']
sys.path.insert(0,os.environ['COMFYUI_ROOT'])
from comfy.text_encoders.qwen3vl import Qwen3VLTokenizer
from test_danbooru_clip import FakeClip,adapter,torch
a=adapter(); c=FakeClip(); tokenizer=Qwen3VLTokenizer(model_type='qwen3vl_4b')
def tokenize(text,**kw):
    tokens=tokenizer.tokenize_with_weights(text,**kw)
    assert a._contains_image_data(tokens)
    ids=[entry[0] for row in next(iter(tokens.values())) for entry in row if isinstance(entry[0],int)]
    assert 'Output JSON only' in tokenizer.decode(ids)
    return tokens
c.tokenize=tokenize
assert a.generate_with_clip(c,'Output JSON only','describe',images=torch.zeros(1,16,12,3),require_vision=True,max_tokens=32,temperature=0)[0]=='{"tags": []}'
print('Native tokenizer image and system path passed; no weights constructed.')
'''
        env = dict(os.environ, HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1')
        result = subprocess.run([sys.executable, '-B', '-c', script], cwd=Path(__file__).parent,
                                env=env, capture_output=True, text=True, timeout=45)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_native_errors_and_cancellation_propagate_without_retry(self):
        class Interrupt(Exception):
            pass
        clip = FakeClip()
        clip.generate = lambda *a, **kw: (_ for _ in ()).throw(Interrupt('cancelled'))
        with self.assertRaisesRegex(Interrupt, 'cancelled'):
            self.a.generate_with_clip(clip, '', 'tags')
        self.assertEqual(len(clip.tokenize_calls), 1)


if __name__ == '__main__':
    unittest.main()
