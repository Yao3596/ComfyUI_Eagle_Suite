import importlib.util
from pathlib import Path

import numpy as np
import pytest


SPEC = importlib.util.spec_from_file_location(
    'eagle_pose_wholebody_test', Path(__file__).resolve().parents[1] / 'eagle_suite' / 'pose_wholebody.py',
)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def test_wholebody_status_names_missing_or_changed_weight(tmp_path):
    result = MODULE.status(tmp_path)
    assert result['available'] is False
    assert 'yolox-tiny-humanart.onnx' in result['detail']
    assert 'dwpose-m-coco-wholebody.onnx' in result['detail']
    (tmp_path / 'yolox-tiny-humanart.onnx').write_bytes(b'bad')
    (tmp_path / 'dwpose-m-coco-wholebody.onnx').write_bytes(b'bad')
    assert MODULE.status(tmp_path)['available'] is False
    assert '校验' in MODULE.status(tmp_path)['detail']


def test_wholebody_maps_coco_133_into_openpose_body_face_hands_and_feet():
    points = np.column_stack((np.arange(133) + 20, np.arange(133) + 100))
    scores = np.full(133, .9)
    scores[17] = .05
    scores[91] = 1.1
    points[132] = [-15, 0]
    result = MODULE._openpose(points, scores, (300, 500), ([10, 20, 200, 450], .92))
    person = result['people'][0]
    assert result['canvas_width'] == 300 and result['canvas_height'] == 500
    body = np.array(person['pose_keypoints_2d']).reshape(18, 3)
    assert body[0].tolist() == [20, 100, .9]
    assert body[1].tolist() == [25.5, 105.5, .9]
    assert body[2].tolist() == [26, 106, .9]
    assert body[5].tolist() == [25, 105, .9]
    assert person['face_keypoints_2d'][:3] == [43, 123, .9]
    assert len(person['face_keypoints_2d']) == 68 * 3
    assert person['hand_left_keypoints_2d'][:3] == [111, 191, 1.]
    assert person['hand_right_keypoints_2d'][-3:] == [0., 0., 0.]
    assert len(person['hand_left_keypoints_2d']) == len(person['hand_right_keypoints_2d']) == 21 * 3
    assert person['foot_keypoints_2d'][:6] == [0., 0., 0., 38., 118., .9]
    assert len(person['foot_keypoints_2d']) == 6 * 3
    assert len(person['coco_wholebody_keypoints_2d']) == 133 * 3


def test_simcc_decode_uses_original_pixel_space_and_minimum_confidence():
    x = np.zeros((1, 133, 384), dtype=np.float32)
    y = np.zeros((1, 133, 512), dtype=np.float32)
    x[..., 192] = .9
    y[..., 256] = .6
    coords, scores = MODULE._decode_pose(x, y, np.array([160., 200.]), np.array([192., 256.]))
    assert coords.shape == (133, 2)
    np.testing.assert_allclose(coords, np.broadcast_to([160., 200.], (133, 2)))
    np.testing.assert_allclose(scores, [.6] * 133)
    with pytest.raises(ValueError, match='133'):
        MODULE._decode_pose(x[:, :17], y[:, :17], np.array([160, 200]), np.array([192, 256]))


def test_primary_person_filters_other_classes_and_ranks_visible_people():
    boxes = np.array([[0, 0, 264, 322, .99], [30, 30, 230, 300, .79], [50, 50, 210, 250, .4]])
    chosen, confidence = MODULE._primary_person(boxes, [1, 0, 0], .5, 400, 550)
    assert chosen == [60, 60, 400, 550]
    assert confidence == .79
    with pytest.raises(ValueError, match='人物'):
        MODULE._primary_person(boxes, [1, 2, 3], .5, 400, 550)
