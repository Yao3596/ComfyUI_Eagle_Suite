"""MediaPipe Tasks single-image inference for Eagle's MHR70 pose reader."""

import atexit
import math
import os
from functools import lru_cache
from pathlib import Path
from zipfile import BadZipFile, ZipFile


PROVIDER = 'MediaPipe · 姿态与手指'
_TASKS = ('pose_landmarker_heavy.task', 'hand_landmarker.task')
# MHR70 indices 0–14: nose, eyes, ears, shoulders, elbows, hips, knees, ankles.
_BODY = (0, 2, 5, 7, 8, 11, 12, 13, 14, 23, 24, 25, 26, 27, 28)
_WRISTS = {15: 62, 16: 41}  # MediaPipe -> MHR70, anatomical left then right.


def _directory(model_root):
    root = model_root or os.environ.get('EAGLE_MEDIAPIPE_ROOT')
    if root:
        return Path(root).expanduser().resolve()
    try:
        import folder_paths
        return Path(folder_paths.models_dir) / 'eagle_pose' / 'mediapipe'
    except (ImportError, AttributeError) as error:
        raise ValueError('请指定 MediaPipe 模型目录或设置 EAGLE_MEDIAPIPE_ROOT。') from error


def _files(root):
    missing = [name for name in _TASKS if not (root / name).is_file()]
    if missing:
        raise ValueError('MediaPipe 缺少模型：' + '、'.join(missing))
    files = []
    for name in _TASKS:
        path = root / name
        stat = path.stat()
        kind = name.split('_', 1)[0]
        required = {f'{kind}_detector.tflite', f'{kind}_landmarks_detector.tflite'}
        try:
            with ZipFile(path) as bundle:
                if not required.issubset({entry.filename for entry in bundle.infolist() if entry.file_size}):
                    raise BadZipFile
        except BadZipFile as error:
            raise ValueError(f'MediaPipe 模型包无效：{name}') from error
        files.append((path, stat.st_size, stat.st_mtime_ns))
    return tuple(files)


def _runtime():
    try:
        import mediapipe as mp
        import numpy as np
        from PIL import Image
        if not all(hasattr(mp.tasks.vision, name) for name in ('HandLandmarker', 'PoseLandmarker')):
            raise ImportError('缺少 HandLandmarker 或 PoseLandmarker')
    except (ImportError, AttributeError, RuntimeError, OSError, ValueError) as error:
        raise ValueError(f'MediaPipe 需要当前 Python 环境支持 mediapipe Tasks、numpy 和 Pillow（{error}）。') from error
    return mp, np, Image


def status(model_root=None):
    result = {'available': False, 'provider': PROVIDER}
    try:
        root = _directory(model_root)
        result['model_root'] = str(root)
        _files(root)
        _runtime()
    except (ValueError, OSError) as error:
        return {**result, 'detail': str(error)}
    return {**result, 'available': True, 'detail': '本机 MediaPipe 就绪 · 三维身体与双手 · CPU'}


@lru_cache(maxsize=1)
def _sessions(pose_file, hand_file):
    # pose_inference serializes requests. Reuse both tasks until either file changes.
    mp, _, _ = _runtime()
    vision = mp.tasks.vision

    def options(file):
        # The native Windows loader can fail on non-ASCII paths.
        return mp.tasks.BaseOptions(model_asset_buffer=file[0].read_bytes())

    pose = vision.PoseLandmarker.create_from_options(
        vision.PoseLandmarkerOptions(base_options=options(pose_file), num_poses=1))
    hand = vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
        base_options=options(hand_file), num_hands=2, min_hand_detection_confidence=.35,
    ))
    return pose, hand


# Drop native tasks before Python clears MediaPipe's module-level dispatch helpers.
atexit.register(_sessions.cache_clear)


def _xyz(point):
    values = [point.x, point.y, point.z]
    return values if all(v is not None and math.isfinite(v) and abs(v) < 1e6 for v in values) else None


def _body(result):
    if not result.pose_landmarks or not result.pose_world_landmarks:
        raise ValueError('MediaPipe 没有检测到人物，请选择躯干清晰可见的参考图。')
    image, world = result.pose_landmarks[0], result.pose_world_landmarks[0]
    if len(image) != 33 or len(world) != 33:
        raise ValueError('MediaPipe 未返回完整的 33 个身体关键点。')

    def at(index):
        point = image[index]
        if not _xyz(point) or any(v is not None and (not math.isfinite(v) or v < .15)
                                  for v in (point.visibility, point.presence)):
            return None
        return _xyz(world[index])

    rows = [None] * 70
    rows[:15] = [at(i) for i in _BODY]
    if not all(rows[i] for i in (5, 6, 9, 10)):
        raise ValueError('MediaPipe 缺少清晰的肩部或髋部关键点。')
    rows[69] = [(a + b) / 2 for a, b in zip(rows[5], rows[6])]
    hips = [(a + b) / 2 for a, b in zip(rows[9], rows[10])]
    if math.dist(rows[69], hips) < 1e-6:
        raise ValueError('MediaPipe 没有检测到可用于摆姿的躯干。')
    # BlazePose has one toe point per foot. Leave the second toe slot empty.
    rows[15], rows[17], rows[18], rows[20] = at(31), at(29), at(32), at(30)
    for index, wrist in _WRISTS.items():
        rows[wrist] = at(index)
    return rows, image


def _attach_hand(rows, wrist, hand):
    # Hand coordinates have a separate origin in metres. Translate to the
    # body wrist, then reverse each finger to match MHR's tip-first order.
    points = [_xyz(point) for point in hand]
    if len(points) != 21 or not all(points):
        return
    offset = [a - b for a, b in zip(rows[wrist], points[0])]
    for finger in range(5):
        start = wrist - 20 + 4 * finger
        for joint in range(4):
            point = points[4 * finger + 4 - joint]
            rows[start + joint] = [a + b for a, b in zip(point, offset)]


def _hands(rows, landmarks, pixels, detect):
    """Crop around wrists so small hands remain detectable in full-body shots."""
    height, width = pixels.shape[:2]

    def xy(i):
        return landmarks[i].x * width, landmarks[i].y * height

    wrists = {i: xy(i) for i, wrist in _WRISTS.items() if rows[wrist]}
    torso = max(math.dist(xy(11), xy(23)), math.dist(xy(12), xy(24)))
    for index, (x, y) in wrists.items():
        if not (0 <= x < width and 0 <= y < height):
            continue
        tips = (index + step for step in (2, 4, 6))
        extent = max((math.dist((x, y), xy(i)) for i in tips if _xyz(landmarks[i])), default=0)
        radius = max(32, round(.55 * torso), round(2.2 * extent))
        left, top = max(0, round(x) - radius), max(0, round(y) - radius)
        crop = pixels[top:round(y) + radius, left:round(x) + radius]
        result = detect(crop)
        best_distance = radius * .6
        best_hand = None
        for local, world in zip(result.hand_landmarks, result.hand_world_landmarks):
            if len(local) != 21:
                continue
            point = (left + local[0].x * crop.shape[1], top + local[0].y * crop.shape[0])
            # Match to the pose wrist, even for crossed arms or mirrored photos.
            distance = math.dist(point, (x, y))
            if distance < best_distance and min(wrists, key=lambda i: math.dist(wrists[i], point)) == index:
                best_distance, best_hand = distance, world
        if best_hand:
            _attach_hand(rows, _WRISTS[index], best_hand)


def infer(image_path, model_root=None):
    _, _, Image = _runtime()
    with Image.open(image_path) as image:
        return infer_rgb(image.convert('RGB'), model_root)


def infer_rgb(image, model_root=None):
    """Use the normalized image directly, avoiding a PNG round trip for each frame."""
    mp, np, _ = _runtime()
    files = _files(_directory(model_root))
    try:
        width, height = image.size
        pixels = np.asarray(image)
        pose, hand = _sessions(*files)

        def frame(data):
            return mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(data))

        rows, landmarks = _body(pose.detect(frame(pixels)))
        _hands(rows, landmarks, pixels, lambda crop: hand.detect(frame(crop)))
    except (OSError, RuntimeError) as error:
        raise ValueError(f'MediaPipe 推理失败：{error}') from error
    return {
        'provider': PROVIDER, 'coordinate_system': 'opencv', 'keypoints_3d': rows,
        'image_size': {'width': width, 'height': height},
    }
