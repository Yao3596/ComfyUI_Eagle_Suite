import importlib
import io
import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace
from zipfile import ZipFile

import numpy as np
from PIL import Image
import pytest


PACKAGE = ModuleType('eagle_pose_mediapipe_test_package')
PACKAGE.__path__ = [str(Path(__file__).resolve().parents[1] / 'eagle_suite')]
sys.modules[PACKAGE.__name__] = PACKAGE
backend = importlib.import_module(f'{PACKAGE.__name__}.pose_mediapipe')
exmr = importlib.import_module(f'{PACKAGE.__name__}.pose_exmr')
inference = importlib.import_module(f'{PACKAGE.__name__}.pose_inference')


def point(x, y, z=0.):
    return SimpleNamespace(x=x, y=y, z=z, visibility=.95, presence=.98)


def pose():
    image = [point(.5, .5) for _ in range(33)]
    world = [point(i / 100, i / 80, -i / 200) for i in range(33)]
    image[11], image[12] = point(.6, .4), point(.4, .4)
    image[23], image[24] = point(.6, .6), point(.4, .6)
    for i in (15, 17, 19, 21):
        image[i] = point(.25, .5)
        image[i + 1] = point(.75, .5)
    return SimpleNamespace(pose_landmarks=[image], pose_world_landmarks=[world])


def tasks(root):
    root.mkdir(parents=True, exist_ok=True)
    for name in backend._TASKS:
        kind = name.split('_', 1)[0]
        with ZipFile(root / name, 'w') as bundle:
            bundle.writestr(f'{kind}_detector.tflite', b'model')
            bundle.writestr(f'{kind}_landmarks_detector.tflite', b'model')


def test_missing_or_broken_tasks_and_runtime_are_isolated(tmp_path, monkeypatch):
    root = tmp_path / 'eagle_pose' / 'mediapipe'
    missing = backend.status(root)
    assert not missing['available']
    assert all(name in missing['detail'] for name in backend._TASKS)
    tasks(root)
    (root / backend._TASKS[1]).write_bytes(b'broken')
    with pytest.raises(inference.ModelUnavailable, match='hand_landmarker.task'):
        inference.detect('mediapipe', b'image', tmp_path)
    (root / backend._TASKS[1]).write_bytes((root / backend._TASKS[0]).read_bytes())
    assert 'hand_landmarker.task' in backend.status(root)['detail']
    tasks(root)
    monkeypatch.setitem(sys.modules, 'mediapipe', None)
    assert 'mediapipe Tasks' in backend.status(root)['detail']
    assert set(inference.status(tmp_path)) == {'mediapipe', 'sam3d', 'wholebody'}


def test_body_omits_hidden_and_nonfinite_points_and_rejects_bad_torsos():
    result = pose()
    result.pose_landmarks[0][27].visibility = .01
    result.pose_world_landmarks[0][28].z = float('nan')
    rows, _ = backend._body(result)
    assert rows[13:15] == [None, None]
    assert rows[15] == [.31, .3875, -.155] and rows[16] is None
    assert rows[17] == [.29, .3625, -.145]
    assert rows[69] == pytest.approx([.115, .14375, -.0575])
    assert rows[21:41] == rows[42:62] == [None] * 20
    result.pose_landmarks[0][11].presence = 0
    with pytest.raises(ValueError, match='肩部'):
        backend._body(result)
    with pytest.raises(ValueError, match='人物'):
        backend._body(SimpleNamespace(pose_landmarks=[]))


def test_detect_returns_camera_mhr70_with_wrist_relative_3d_fingers(tmp_path, monkeypatch):
    tasks(tmp_path / 'eagle_pose' / 'mediapipe')
    runtime = SimpleNamespace(ImageFormat=SimpleNamespace(SRGB=1), Image=lambda **kwargs: kwargs['data'])
    monkeypatch.setattr(backend, '_runtime', lambda: (runtime, np, Image))
    image = io.BytesIO()
    Image.new('RGB', (400, 500)).save(image, format='JPEG')
    direction = iter((1, -1))

    def hands(crop):
        assert crop.shape == (110, 110, 3)
        sign = next(direction)
        points = [point(.5 + sign * i / 1000, .25, .2 - i / 200) for i in range(21)]
        return SimpleNamespace(hand_landmarks=[[point(.5, .5)] * 21], hand_world_landmarks=[points])

    monkeypatch.setattr(backend, '_sessions', lambda *_: (
        SimpleNamespace(detect=lambda pixels: pose()), SimpleNamespace(detect=hands),
    ))
    output = inference.detect('mediapipe', image.getvalue(), tmp_path)
    assert output['provider'] == backend.PROVIDER
    result = json.loads(json.dumps(output['pose'], allow_nan=False))
    assert result['coordinate_system'] == 'opencv'
    assert result['image_size'] == {'width': 400, 'height': 500}
    rows = result['keypoints_3d']
    assert len(rows) == 70
    for wrist, sign, index in ((62, 1, 15), (41, -1, 16)):
        assert rows[wrist] == [index / 100, index / 80, -index / 200]
        for digit in range(5):
            for joint in range(4):
                i = 4 * digit + 4 - joint
                xyz = rows[wrist - 20 + 4 * digit + joint]
                assert np.subtract(xyz, rows[wrist]) == pytest.approx([sign * i / 1000, 0, -i / 200])


def test_overlapping_crops_do_not_attach_one_hand_to_both_wrists():
    rows, image = backend._body(pose())
    for i in (15, 17, 19, 21):
        image[i] = point(.45, .5)
        image[i + 1] = point(.55, .5)
    # A single left hand lies near both wrists, at pixel (180, 250).
    offsets = iter((55, 15))

    def detect(crop):
        wrist = point(next(offsets) / crop.shape[1], .5)
        return SimpleNamespace(hand_landmarks=[[wrist] * 21],
                               hand_world_landmarks=[[point(i / 1000, 0) for i in range(21)]])

    backend._hands(rows, image, np.zeros((500, 400, 3), dtype=np.uint8), detect)
    assert all(rows[42:62])
    assert rows[21:41] == [None] * 20


def test_model_inventory_uses_shared_yolo_and_handles_optional_files(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, 'folder_paths', SimpleNamespace(models_dir=str(tmp_path)))
    monkeypatch.setattr(exmr, '_CHECKPOINTS', None)
    shared = tmp_path / 'ultralytics' / 'bbox' / 'yolov8x.pt'
    shared.parent.mkdir(parents=True)
    shared.write_bytes(b'shared')
    statuses = {'sam3d': {'available': True}, 'wholebody': {'available': False}}
    items = {item['id']: item for item in inference.mocap_inventory(statuses=statuses)}
    assert len(items) == 18 and all(item['path'] and item['label'] for item in items.values())
    assert {name for name, item in items.items() if item['available']} == {'sam3d_body', 'yolov8x'}
    assert items['yolov8x']['path'] == str(shared)
    assert items['yolo11x']['group'] == 'exmr' and items['yolov8x']['group'] == 'rgbmocap'
    assert items['hamer']['group'] == 'exmr' and items['handflow_hamer']['group'] == 'rgbmocap'
    for _, _, relative in (*inference._RGBMOCAP_FILES, *exmr.CHECKPOINT_FILES):
        path = tmp_path / 'eagle_pose' / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'file')
    Path(items['smplx']['path']).write_bytes(b'')
    items = {item['id']: item for item in inference.mocap_inventory(tmp_path, statuses=statuses)}
    assert {name for name, item in items.items() if not item['available']} == {'smplx', 'wholebody', 'mediapipe'}
    assert Path(items['yolov8x']['path']).parent.name == 'yolo'
