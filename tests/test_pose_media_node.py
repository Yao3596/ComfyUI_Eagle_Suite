"""Exercise the pose reference preview with synthetic media, without a running server."""

import importlib.util
import io
import sys
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace

import pytest
import torch
from PIL import Image


MODULE = Path(__file__).resolve().parents[1] / 'eagle_suite' / 'pose_media_node.py'
spec = importlib.util.spec_from_file_location('pose_media_node', MODULE)
media = importlib.util.module_from_spec(spec)
spec.loader.exec_module(media)


@pytest.fixture
def preview(tmp_path, monkeypatch):
    try:
        import folder_paths
    except ImportError:
        folder_paths = SimpleNamespace()
        monkeypatch.setitem(sys.modules, 'folder_paths', folder_paths)
    monkeypatch.setattr(folder_paths, 'get_temp_directory', lambda: str(tmp_path), raising=False)
    timers = []
    monkeypatch.setattr(media.threading.Timer, 'start', lambda timer: timers.append(timer))
    node = media.EaglePosePreviewMedia()
    assert node.INPUT_TYPES()['required']['media'][0] == 'IMAGE,VIDEO'
    assert node.OUTPUT_NODE and node.INPUT_IS_LIST and node.DEV_ONLY

    def render(*items):
        item, = node.preview(list(items))['ui']['pose_media']
        assert item['type'] == 'temp'
        return tmp_path / item['filename'], item

    yield render
    for timer in timers:
        timer.function(*timer.args, **timer.kwargs)
    assert not list(tmp_path.iterdir())


def test_preserves_single_image_and_encodes_ordered_frames_across_batches(preview):
    red, green, blue = torch.eye(3).view(3, 1, 1, 3).expand(3, 32, 64, 3)
    image_path, item = preview(red.unsqueeze(0))
    assert 'ends' not in item
    with Image.open(image_path) as image:
        assert image.size == (64, 32)
        assert image.getpixel((0, 0)) == (255, 0, 0)
    path, item = preview(torch.stack([red, green]), blue.unsqueeze(0))
    assert item['fps'] == 24 and len(item['ends']) == 3
    raw = path.read_bytes()
    start = 0
    for index, end in enumerate(item['ends']):
        with Image.open(io.BytesIO(raw[start:end])) as frame:
            assert frame.format == 'JPEG'
            assert frame.getpixel((0, 0))[index] > 250
        start = end
    assert start == len(raw)


def test_preview_rejects_invalid_input_and_cleans_up_failed_encodes(preview, monkeypatch, tmp_path):
    with pytest.raises(ValueError, match='480'):
        preview(torch.empty((481, 1, 1, 3)))
    with pytest.raises(ValueError, match='IMAGE'):
        preview(torch.empty((1, 1, 1, 2)))
    monkeypatch.setattr(media, '_MAX_MEDIA', 10)
    with pytest.raises(ValueError, match='256 MiB'):
        preview(torch.zeros((2, 2, 2, 3)))
    oversized = SimpleNamespace(get_dimensions=lambda: (16, 16), save_to=lambda stream, **_: stream.write(b'x' * 11))
    with pytest.raises(ValueError, match='256 MiB'):
        preview(oversized)
    assert not list(tmp_path.iterdir())


def test_preview_encodes_native_video_and_keeps_source_frame_rate(preview):
    av = pytest.importorskip('av')
    comfy = pytest.importorskip('comfy_api.latest')
    rate = Fraction(25, 1)
    source = comfy.InputImpl.VideoFromComponents(comfy.Types.VideoComponents(
        images=torch.eye(3).view(3, 1, 1, 3).expand(3, 32, 64, 3), frame_rate=rate,
    ))
    path, item = preview(source)
    assert path.suffix == '.mp4' and 'ends' not in item
    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        assert stream.average_rate == rate
        assert stream.codec_context.name == 'h264'
        frames = list(container.decode(stream))
        assert len(frames) == 3
        for index, frame in enumerate(frames):
            assert frame.to_ndarray(format='rgb24')[0, 0, index] > 225
    # File-backed videos can carry transformations that don't appear in the source bytes.
    cropped = comfy.InputImpl.VideoFromFile(str(path)).as_cropped(0, 0, 32, 16)
    second, _ = preview(cropped)
    with av.open(str(second)) as container:
        stream = container.streams.video[0]
        assert (stream.width, stream.height) == (32, 16)
        assert len(list(container.decode(stream))) == 3


def test_native_odd_sized_video_preserves_crop(preview):
    av = pytest.importorskip('av')
    comfy = pytest.importorskip('comfy_api.latest')
    video = comfy.InputImpl.VideoFromComponents(comfy.Types.VideoComponents(
        images=torch.zeros(2, 31, 63, 3), frame_rate=Fraction(24, 1),
    ))
    path, _ = preview(video)
    with av.open(str(path)) as container:
        frame = next(container.decode(video=0))
        assert (frame.width, frame.height) == (63, 31)
