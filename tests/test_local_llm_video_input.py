"""Offline real-video payloads delivered to fake model/processor boundaries."""
import base64
import io
from fractions import Fraction

import av
import numpy as np
from PIL import Image
import pytest
import torch

import test_regressions  # Register the isolated plugin and installed Comfy APIs.
from comfy_api.input_impl import VideoFromComponents, VideoFromFile
from comfy_api.latest import Types
from eagle_suite_test_package.eagle_suite import local_llm_node as local


def video_file(path, frames=24, rate=24, width=48, height=96):
    with av.open(str(path), 'w') as container:
        stream = container.add_stream('libx264', rate=rate)
        stream.width, stream.height, stream.pix_fmt = width, height, 'yuv420p'
        for index in range(frames):
            image = np.zeros((height, width, 3), dtype=np.uint8)
            image[:, :, 0 if index < frames // 2 else 1] = 255
            image[:, width // 2:, :] = (0, 0, 255)
            for packet in stream.encode(av.VideoFrame.from_ndarray(image, format='rgb24')):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return path


class FakeModel:
    device = torch.device('cpu')
    def __init__(self): self.calls = []
    def generate(self, **payload):
        self.calls.append(payload)
        return torch.tensor([[1, 2, 3]])


class FakeProcessor:
    def __init__(self): self.messages = []; self.inputs = []
    def apply_chat_template(self, messages, **options):
        self.messages.append(messages)
        return 'fixture prompt'
    def __call__(self, **inputs):
        self.inputs.append(inputs)
        return {'input_ids': torch.tensor([[1, 2]])}
    def batch_decode(self, *_, **__): return ['observed video frames']


def run(video=None, batch_mode='all', image_1=None, model=None):
    processor = FakeProcessor()
    generator = FakeModel()
    handle = model or {'model': generator, 'processor': processor, 'path': 'fixture'}
    output = local.EagleLocalLLMNode().process(
        model_path='', device='cpu', dtype='fp32', prompt_model_type='自然语言',
        system_template='custom', system_prompt='Observe media.', user_prompt='Describe this video.',
        filter_intro=False, max_new_tokens=16, temperature=0, top_p=1,
        do_sample=False, repetition_penalty=1, batch_mode=batch_mode,
        max_image_size=64, seed=0, output_think=False, model=handle,
        video=video, image_1=image_1)
    return output, processor, generator


@pytest.mark.parametrize('kind', ['native_file', 'path', 'native_bytes', 'native_components'])
def test_native_and_path_video_reaches_real_multimodal_processor(tmp_path, monkeypatch, kind):
    path = video_file(tmp_path / 'portrait.mp4', frames=48, rate=48)
    if kind == 'path':
        source = str(path)
    elif kind == 'native_bytes':
        source = VideoFromFile(io.BytesIO(path.read_bytes()))
    elif kind == 'native_components':
        frames = torch.zeros((12, 96, 48, 3)); frames[:, :, :, 1] = 1
        source = VideoFromComponents(Types.VideoComponents(images=frames, frame_rate=Fraction(12)))
    else:
        source = VideoFromFile(str(path))
    if not isinstance(source, str):
        def forbid_components(): raise AssertionError('must not decode the entire video to components')
        monkeypatch.setattr(source, 'get_components', forbid_components)
    output, processor, generator = run(source)
    images = processor.inputs[0].get('images')
    assert images, f'{kind} was silently changed into a text-only request: {output[1]}'
    assert 1 <= len(images) <= 8
    assert all(isinstance(image, Image.Image) and max(image.size) <= 64 for image in images)
    assert len(generator.calls) == 1


def test_trim_and_crop_video_content_not_underlying_file_is_sent(tmp_path, monkeypatch):
    path = video_file(tmp_path / 'trim-crop.mp4', frames=16, rate=8)
    source = VideoFromFile(str(path), start_time=1, duration=.5, crop=(0, 0, 24, 96))
    def forbid_components(): raise AssertionError('trim/crop must use native save, not full components')
    monkeypatch.setattr(source, 'get_components', forbid_components)
    output, processor, _ = run(source)
    images = processor.inputs[0].get('images')
    assert images, output[1]
    for image in images:
        assert image.height == image.width * 4 and image.height <= 64
        red, green, blue = np.asarray(image).mean(axis=(0, 1))
        assert green > red + 100 and green > blue + 100


def test_first_video_frame_is_bounded_to_one_even_for_high_frame_rate(tmp_path):
    source = VideoFromFile(str(video_file(tmp_path / 'high-fps.mp4', frames=36, rate=72)))
    output, processor, _ = run(source, batch_mode='first')
    assert len(processor.inputs[0].get('images') or []) == 1, output[1]


def test_llamacpp_video_becomes_image_url_content_not_an_object_string(tmp_path):
    class FakeLlama:
        def __init__(self): self.payloads = []
        def create_chat_completion(self, **payload):
            self.payloads.append(payload)
            return {'choices': [{'message': {'content': 'observed video'}}]}
    llm = FakeLlama()
    source = VideoFromFile(str(video_file(tmp_path / 'llama.mp4')))
    output, _, _ = run(source, model={'backend': 'llama.cpp', 'llm': llm, 'path': 'fixture.gguf'})
    content = llm.payloads[0]['messages'][-1]['content']
    images = [item['image_url']['url'] for item in content if item['type'] == 'image_url']
    assert images, output[1]
    for value in images:
        image = Image.open(io.BytesIO(base64.b64decode(value.split(',', 1)[1])))
        assert max(image.size) <= 64


@pytest.mark.parametrize('bad_video', [object(), 'does-not-exist.mp4'])
def test_invalid_video_stops_before_model_inference_instead_of_text_only_success(bad_video):
    output, processor, generator = run(bad_video)
    assert not generator.calls and not processor.inputs
    assert not output[0] and ('视频' in output[1] or 'video' in output[1].lower())


@pytest.mark.parametrize('batch_mode,count', [('first', 1), ('all', 10)])
def test_legacy_tensor_video_keeps_existing_image_batch_behavior(batch_mode, count):
    frames = torch.zeros((10, 48, 96, 3)); frames[:, :, :, 0] = 1
    output, processor, _ = run(frames, batch_mode=batch_mode)
    images = processor.inputs[0]['images']
    assert len(images) == count and all(image.size == (64, 32) for image in images), output[1]


@pytest.mark.parametrize('limit', [1, 8])
def test_sampler_bounds_count_and_portrait_dimensions_before_model_payload(tmp_path, limit):
    path = video_file(tmp_path / 'bounded.mp4', frames=36, rate=72)
    encoded, error = local._extract_video_frames(str(path), max_frames=limit, max_size=64)
    assert encoded and not error, error
    assert len(encoded) <= limit
    assert all(max(Image.open(io.BytesIO(base64.b64decode(value))).size) <= 64 for value in encoded)
