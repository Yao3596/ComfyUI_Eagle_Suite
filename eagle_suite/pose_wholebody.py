"""Run Eagle's local 2D whole-body detector and install its published ONNX weights."""

from __future__ import annotations

from argparse import ArgumentParser
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from typing import NamedTuple
from urllib.request import urlopen
from zipfile import ZipFile
import json
import os


PROVIDER = 'Eagle WholeBody (DWPose-m)'
DEFAULT_MODEL_SUBDIR = Path('eagle_pose') / 'wholebody'
ENV_MODEL_ROOT = 'EAGLE_WHOLEBODY_ROOT'
_ARCHIVE_URL = 'https://download.openmmlab.com/mmpose/v1/projects/rtmposev1/onnx_sdk/'
_DETECTOR_SIZE = 416
_POSE_SIZE = (192, 256)
_MAX_PIXELS = 40_000_000
_MODEL_LOCK = Lock()
_OPENPOSE_BODY = (0, 133, 6, 8, 10, 5, 7, 9, 12, 14, 16, 11, 13, 15, 2, 1, 4, 3)


class Weight(NamedTuple):
    name: str
    size: int
    checksum: str
    archive: str
    archive_size: int
    archive_checksum: str


_WEIGHTS = (
    Weight(
        'yolox-tiny-humanart.onnx', 20_283_006,
        'ceb11c07298f95c50d7c5abeb906d03340c85f23aa79e3e66966e7fb6c307250',
        'yolox_tiny_8xb8-300e_humanart-6f3252f9.zip', 18_887_737,
        '36e09ca555916253fa1b5d51bec01e48e98e1f0af966c51ce3e844d8c8fc4cfc',
    ),
    Weight(
        'dwpose-m-coco-wholebody.onnx', 71_792_372,
        '94ca58fa2d6c4530b6957ac9548084ebc2fa27ed71e4e01f0b73844306ed01a6',
        'rtmpose-m_simcc-ucoco_dw-ucoco_270e-256x192-c8b76419_20230728.zip', 66_976_066,
        'a4e4d56e9dc043e2171c73f5918f334509a47fde60182c1961370c7160334ac0',
    ),
)


def _model_directory(model_root=None):
    configured = model_root or os.environ.get(ENV_MODEL_ROOT)
    if configured:
        return Path(configured).expanduser().resolve()
    try:
        import folder_paths
        return (Path(folder_paths.models_dir) / DEFAULT_MODEL_SUBDIR).resolve()
    except (ImportError, AttributeError) as error:
        raise ValueError(f'请通过 {ENV_MODEL_ROOT} 或 --model-root 指定 WholeBody 权重目录。') from error


def _hash_file(path):
    digest = sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


@lru_cache(maxsize=8)
def _verified_weight(path, size, modified, changed, expected):
    return _hash_file(path) == expected


def _installed_weight(root, weight):
    path = root / weight.name
    stat = path.stat()
    if (not path.is_file() or stat.st_size != weight.size or not _verified_weight(
        path, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns, weight.checksum,
    )):
        raise ValueError(f'WholeBody 权重校验失败：{weight.name}')
    return path, stat.st_mtime_ns, stat.st_ctime_ns


def _validated_weights(root):
    missing = [weight.name for weight in _WEIGHTS if not (root / weight.name).is_file()]
    if missing:
        raise ValueError(f'WholeBody 缺少权重：{"、".join(missing)}')
    return tuple(_installed_weight(root, weight) for weight in _WEIGHTS)


def _runtime():
    try:
        import cv2
        import numpy as np
        import onnxruntime as ort
        from PIL import Image
    except (ImportError, OSError) as error:
        raise ValueError('WholeBody 需要当前 Python 环境中的 onnxruntime、opencv-python、numpy 和 Pillow。') from error
    if 'CPUExecutionProvider' not in ort.get_available_providers():
        raise ValueError('当前 ONNX Runtime 缺少 CPU 执行后端。')
    return np, cv2, ort, Image


def status(model_root=None):
    """Check locally installed files and runtime dependencies without doing inference."""
    result = {'available': False, 'provider': PROVIDER}
    try:
        root = _model_directory(model_root)
        result['model_root'] = str(root)
        _validated_weights(root)
        _runtime()
    except (ValueError, OSError) as error:
        return {**result, 'detail': str(error)}
    return {**result, 'available': True, 'detail': '本机 WholeBody 就绪 · 133 个二维关键点 · CPU'}


@lru_cache(maxsize=1)
def _sessions(detector_file, pose_file):
    _, _, ort, _ = _runtime()
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    try:
        return tuple(
            ort.InferenceSession(str(file[0]), sess_options=options, providers=['CPUExecutionProvider'])
            for file in (detector_file, pose_file)
        )
    except Exception as error:
        raise ValueError(f'无法加载 WholeBody ONNX 权重：{error}') from error


def _reference_image(path, np, image_api):
    from PIL import ImageOps
    try:
        with image_api.open(path) as image:
            if image.width * image.height > _MAX_PIXELS:
                raise ValueError('参考图不能超过 4000 万像素。')
            oriented = ImageOps.exif_transpose(image)
            if 'A' in oriented.getbands() or 'transparency' in oriented.info:
                background = image_api.new('RGBA', oriented.size, (255, 255, 255, 255))
                oriented = image_api.alpha_composite(background, oriented.convert('RGBA'))
            return np.asarray(oriented.convert('RGB'), dtype=np.uint8)
    except (OSError, image_api.DecompressionBombError) as error:
        raise ValueError('无法读取参考图，请选择可用的 PNG、JPEG 或 WebP 图片。') from error


def _primary_person(detections, labels, ratio, width, height):
    candidates = []
    for det, label in zip(detections, labels, strict=True):
        x1, y1, x2, y2, score = det
        if label != 0 or score < .30 or not all(float('-inf') < value < float('inf') for value in det):
            continue
        box = [
            max(0., x1 / ratio), max(0., y1 / ratio),
            min(float(width), x2 / ratio), min(float(height), y2 / ratio),
        ]
        area = (box[2] - box[0]) * (box[3] - box[1]) if box[2] > box[0] and box[3] > box[1] else 0.
        if area >= 256:
            candidates.append((float(score) * (area / (width * height)) ** .5, box, float(score)))
    if not candidates:
        raise ValueError('WholeBody 没有检测到足够清晰的人物。请使用躯干清楚可见的参考图。')
    _, box, score = max(candidates, key=lambda candidate: candidate[0])
    return box, score


def _detect_person(detector, image, np, cv2):
    height, width = image.shape[:2]
    ratio = _DETECTOR_SIZE / max(height, width)
    size = tuple(max(1, int(value * ratio + .5)) for value in (width, height))
    resized = cv2.resize(image[:, :, ::-1], size, interpolation=cv2.INTER_LINEAR)
    padded = np.full((_DETECTOR_SIZE, _DETECTOR_SIZE, 3), 114, dtype=np.float32)
    padded[:size[1], :size[0]] = resized
    tensor = np.ascontiguousarray(padded.transpose(2, 0, 1)[None])
    dets, labels = detector.run(['dets', 'labels'], {'input': tensor})
    return _primary_person(dets[0], labels[0], ratio, width, height)


def _pose_crop(image, box, np, cv2):
    left, top, right, bottom = box
    center = np.array([(left + right) / 2, (top + bottom) / 2])
    width, height = _POSE_SIZE
    aspect = width / height
    padded_height = max(bottom - top, (right - left) / aspect) * 1.25
    scale = np.array([padded_height * aspect, padded_height])
    target_scale = np.array(_POSE_SIZE) / scale
    translation = (scale / 2 - center) * target_scale
    matrix = np.array([[target_scale[0], 0., translation[0]], [0., target_scale[1], translation[1]]])
    crop = cv2.warpAffine(image, matrix, _POSE_SIZE).astype(np.float32)
    crop -= np.array([123.675, 116.28, 103.53], dtype=np.float32)
    crop /= np.array([58.395, 57.12, 57.375], dtype=np.float32)
    return np.ascontiguousarray(crop.transpose(2, 0, 1)[None]), center, scale


def _decode_pose(simcc_x, simcc_y, center, scale):
    import numpy as np

    width, height = _POSE_SIZE
    if simcc_x.shape != (1, 133, width * 2) or simcc_y.shape != (1, 133, height * 2):
        raise ValueError('WholeBody 模型没有返回预期的 133 个 SimCC 关键点。')
    x, y = simcc_x[0], simcc_y[0]
    coords = np.column_stack((x.argmax(axis=1), y.argmax(axis=1))) / (np.array(_POSE_SIZE) * 2)
    return coords * scale + center - scale / 2, np.minimum(x.max(axis=1), y.max(axis=1))


def _openpose(points, scores, image_size, detection):
    width, height = image_size
    rows = []
    for (x, y), score in zip(points, scores, strict=True):
        if 0 <= x < width and 0 <= y < height and .15 <= score < float('inf'):
            rows.append([round(float(x), 4), round(float(y), 4), round(min(1., float(score)), 4)])
        else:
            rows.append([0., 0., 0.])
    left, right = rows[5:7]
    hips = rows[11:13]
    if not all(point[2] for point in (left, right, *hips)):
        raise ValueError('WholeBody 缺少清晰的肩部或髋部关键点，请换一张躯干可见的参考图。')
    neck = [round((left[0] + right[0]) / 2, 4), round((left[1] + right[1]) / 2, 4), min(left[2], right[2])]
    mid_hip = [(hips[0][axis] + hips[1][axis]) / 2 for axis in range(2)]
    if sum((neck[axis] - mid_hip[axis]) ** 2 for axis in range(2)) < 1.:
        raise ValueError('WholeBody 没有检测到可用于摆姿的躯干。')

    def flatten(landmarks):
        return [value for row in landmarks for value in row]

    body = [*rows, neck]
    box, confidence = detection
    return {
        'version': 1.3,
        'provider': PROVIDER,
        'canvas_width': width,
        'canvas_height': height,
        'people': [{
            'pose_keypoints_2d': flatten(body[index] for index in _OPENPOSE_BODY),
            'foot_keypoints_2d': flatten(rows[17:23]),
            'face_keypoints_2d': flatten(rows[23:91]),
            'hand_left_keypoints_2d': flatten(rows[91:112]),
            'hand_right_keypoints_2d': flatten(rows[112:133]),
            'coco_wholebody_keypoints_2d': flatten(rows),
            'bbox': [round(float(value), 4) for value in box],
            'bbox_score': round(confidence, 4),
        }],
    }


def infer(image_path, model_root=None):
    """Return image-space OpenPose COCO18 and all 133 COCO-WholeBody landmarks."""
    files = _validated_weights(_model_directory(model_root))
    np, cv2, _, image_api = _runtime()
    image = _reference_image(image_path, np, image_api)
    with _MODEL_LOCK:
        detector, pose = _sessions(*files)
    detection = _detect_person(detector, image, np, cv2)
    tensor, center, scale = _pose_crop(image, detection[0], np, cv2)
    simcc_x, simcc_y = pose.run(['simcc_x', 'simcc_y'], {'input': tensor})
    points, scores = _decode_pose(simcc_x, simcc_y, center, scale)
    return _openpose(points, scores, (image.shape[1], image.shape[0]), detection)


def _copy_verified(source, destination, size, checksum):
    digest = sha256()
    copied = 0
    with destination.open('wb') as target:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            copied += len(chunk)
            if copied > size:
                raise ValueError(f'文件尺寸超过发布值：{destination.name}')
            digest.update(chunk)
            target.write(chunk)
    if copied != size or digest.hexdigest() != checksum:
        raise ValueError(f'文件 SHA-256 或尺寸校验失败：{destination.name}')


def install_models(model_root=None):
    """Explicitly fetch and verify the two public OpenMMLab SDK archives."""
    root = _model_directory(model_root)
    root.mkdir(parents=True, exist_ok=True)
    for weight in _WEIGHTS:
        destination = root / weight.name
        if destination.exists():
            _installed_weight(root, weight)
            continue
        with TemporaryDirectory(prefix='.eagle-wholebody-', dir=root) as workdir:
            archive = Path(workdir) / weight.archive
            with urlopen(_ARCHIVE_URL + weight.archive, timeout=30) as download:
                _copy_verified(download, archive, weight.archive_size, weight.archive_checksum)
            with ZipFile(archive) as package:
                entry, = (name for name in package.namelist() if name.split('/')[-1] == 'end2end.onnx')
                staged = Path(workdir) / weight.name
                with package.open(entry) as source:
                    _copy_verified(source, staged, weight.size, weight.checksum)
                staged.replace(destination)
    return root


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--model-root', type=Path, help='Directory for the two Eagle WholeBody ONNX files')
    parser.add_argument('--install', action='store_true', help='Download and verify the public OpenMMLab weights')
    parser.add_argument('--image', type=Path, help='Run inference on one reference image and print JSON')
    arguments = parser.parse_args()
    if arguments.install:
        install_models(arguments.model_root)
    result = infer(arguments.image, arguments.model_root) if arguments.image else status(arguments.model_root)
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    return 0 if arguments.image or result['available'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
