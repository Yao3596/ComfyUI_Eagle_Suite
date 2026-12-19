"""Offline SMPL-X / RGBMocap / ExMR NPZ to Eagle Motion v1. Requires only NumPy."""

import io
import math
import re
import struct
import zlib
from pathlib import Path
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile

import numpy as np


MAX_UPLOAD_BYTES = 32 * 1024 * 1024
MAX_EXPANDED_BYTES = 64 * 1024 * 1024
MAX_FRAMES = 3600
MAX_FPS = 60
MAX_DURATION = 60
_MODEL = Path("eagle_pose/body_models/smplx/SMPLX_NEUTRAL.npz")
_TRIM = ("请用 tools/convert_pose_motion.py 的 --start、--stop 截取片段，"
         "或用 --step 抽帧后导入 JSON。")
_RATES = ("fps", "mocap_frame_rate", "mocap_framerate")
_JOINT_KEYS = ("joints_global", "joints", "joints_3d", "joints_incam")
_COUNTS = (22, 24, 55, 76, 127, 144)


class _UploadError(ValueError):
    """A message that can be displayed in the workbench."""


def _read_array(stream, size):
    # Bound even the header read: a corrupt NPY v2 header can declare a 4 GiB length.
    version = np.lib.format.read_magic(stream)
    if version not in ((1, 0), (2, 0)):
        raise _UploadError("仅支持 NPY 1.0、2.0 数值数组。")
    length = stream.read(2 if version == (1, 0) else 4)
    n = int.from_bytes(length, "little")
    if not 0 < n <= 1024:
        raise _UploadError("NPY 数组头过大或不完整。")
    reader = np.lib.format.read_array_header_1_0 if version == (1, 0) else np.lib.format.read_array_header_2_0
    shape, fortran, dtype = reader(io.BytesIO(length + stream.read(n)))
    # ExMR includes plain string joint_names and AMASS gender/surface_model_type.
    if dtype.hasobject or dtype.kind not in "biufUS" or not 0 < dtype.itemsize <= (512 if dtype.kind in "US" else 8):
        raise _UploadError("NPZ 含不支持的数据类型，不能加载对象数组或 pickle。")
    if len(shape) > 4 or any(type(dim) is not int or dim <= 0 for dim in shape):
        raise _UploadError("NPY 数组维度无效。")
    if any(dim > MAX_FRAMES for dim in shape):
        raise _UploadError(f"动作最多支持 {MAX_FRAMES} 帧。{_TRIM}")
    nbytes = math.prod(shape) * dtype.itemsize
    if nbytes != size - stream.tell():
        raise _UploadError("NPY 数组形状与数据长度不符。")
    # No np.load or unpickling for uploads. Only the validated payload is exposed to NumPy.
    raw = stream.read(nbytes)
    if len(raw) != nbytes:
        raise _UploadError("NPY 数组数据不完整。")
    return np.frombuffer(raw, dtype=dtype).reshape(shape, order="F" if fortran else "C")


def _uploaded_arrays(data):
    if not isinstance(data, bytes) or not data:
        raise _UploadError("请上传有效的 NPZ 动作文件。")
    if len(data) > MAX_UPLOAD_BYTES:
        raise _UploadError(f"NPZ 上传上限为 32 MiB。{_TRIM}")
    arrays = {}
    with ZipFile(io.BytesIO(data)) as bundle:
        items = bundle.infolist()
        if not 1 <= len(items) <= 64:
            raise _UploadError("NPZ 必须包含 1 至 64 个数组。")
        if sum(item.file_size for item in items) > MAX_EXPANDED_BYTES:
            raise _UploadError(f"NPZ 解压后不能超过 64 MiB。{_TRIM}")
        for item in items:
            if (not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,95}\.npy", item.orig_filename)
                    or item.compress_type not in (ZIP_STORED, ZIP_DEFLATED) or item.flag_bits & 1):
                raise _UploadError("NPZ 仅支持顶层、未加密的普通 NPY 数组。")
            key = item.filename[:-4]
            if key in arrays:
                raise _UploadError("NPZ 中存在重复的数组名称。")
            with bundle.open(item) as stream:
                arrays[key] = _read_array(stream, item.file_size)
    return arrays


def _local_model(models_dir):
    if models_dir is None:
        try:
            import folder_paths
            models_dir = folder_paths.models_dir
        except (ImportError, AttributeError):
            raise _UploadError("仅参数动作需要本地 SMPLX_NEUTRAL.npz 模型，也可直接导入带 3D 关节的 NPZ。") from None
    root = Path(models_dir).resolve()
    path = (root / _MODEL).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise _UploadError(f"仅参数动作需要本地模型 models/{_MODEL.as_posix()}，也可导入带 3D 关节的 NPZ。")
    return path


def decode_motion(data: bytes, models_dir=None):
    """Decode a workbench upload. No filename, model path or Python objects from the client."""
    try:
        arrays = _uploaded_arrays(data)
        with np.errstate(over="raise", invalid="raise", divide="raise"):
            return _convert(arrays, upload=True, models_dir=models_dir)
    except _UploadError:
        raise
    except (OSError, BadZipFile, EOFError, KeyError, IndexError, OverflowError, FloatingPointError,
            ValueError, TypeError, RuntimeError, struct.error, zlib.error) as exc:
        raise ValueError("无法读取 NPZ，请检查文件完整性、SMPL-X 关节顺序、参数形状和数值。") from exc


BODY = {
    "pelvis": 0, "leftHip": 1, "rightHip": 2, "spine": 3, "leftKnee": 4, "rightKnee": 5,
    "leftAnkle": 7, "rightAnkle": 8, "chest": 9, "leftToe": 10, "rightToe": 11,
    "neck": 12, "head": 15, "leftShoulder": 16, "rightShoulder": 17,
    "leftElbow": 18, "rightElbow": 19, "leftWrist": 20, "rightWrist": 21,
}
# SMPL-X topology, ordered as the extra landmarks in joints_global[:, 55:76].
# https://github.com/vchoutas/smplx/blob/main/smplx/vertex_ids.py
SURFACE = [9120, 9929, 9448, 616, 6, 5770, 5780, 8846, 8463, 8474, 8635,
           5361, 4933, 5058, 5169, 5286, 8079, 7669, 7794, 7905, 8022]


def archive(path):
    if Path(path).suffix.lower() != ".npz":
        raise ValueError("Expected an NPZ file. Pickle, PT and PKL files are unsupported.")
    data = np.load(path, allow_pickle=False)
    if not isinstance(data, np.lib.npyio.NpzFile):
        raise ValueError("Invalid NPZ archive")
    return data


def numeric(data, key):
    if key not in data.keys():
        raise ValueError(f"Missing {key} in NPZ")
    value = data[key]
    if not isinstance(value, np.ndarray) or value.dtype.kind not in "fiu" or not np.isfinite(value).all():
        raise ValueError(f"{key} must contain only finite real numbers")
    return value


def rows(data, key, width, count=None):
    values = numeric(data, key)
    if values.ndim == 3 and values.shape[1:] == (width // 3, 3):
        values = values.reshape(len(values), width)
    if values.ndim == 1:
        values = values[None]
    if values.ndim != 2 or values.shape[1] != width or not len(values):
        raise ValueError(f"{key} must have shape (frames, {width}), got {values.shape}")
    if count is not None and len(values) != count:
        raise ValueError(f"{key} has {len(values)} frames, expected {count}")
    return values.astype(np.float64)


def parameters(data, prefix):
    # ExMR results.npz uses flat, prefixed names. Its AMASS export uses
    # root/body/jaw/eyes/hands in that order and rotates the world to Z-up.
    amass = not prefix and ("pose_body" in data.keys() or "mocap_frame_rate" in data.keys()
                            or "mocap_framerate" in data.keys())
    if not prefix and "poses" in data.keys():
        angles = rows(data, "poses", 165)
    else:
        body = "pose_body" if amass and "pose_body" in data.keys() else prefix + "body_pose"
        poses = rows(data, body, 63)
        angles = np.zeros((len(poses), 165))
        angles[:, 3:66] = poses
        parts = {"global_orient": (0, 3), "jaw_pose": (66, 69), "leye_pose": (69, 72),
                 "reye_pose": (72, 75), "left_hand_pose": (75, 120), "right_hand_pose": (120, 165)}
        if body == "pose_body":
            parts = {"root_orient": (0, 3), "pose_jaw": (66, 69), "pose_eye": (69, 75), "pose_hand": (75, 165)}
        for name, (start, end) in parts.items():
            if prefix + name in data.keys():
                angles[:, start:end] = rows(data, prefix + name, end - start, len(poses))

    n = len(angles)
    key = prefix + "transl"
    if not prefix and key not in data.keys():
        key = "trans"
    trans = rows(data, key, 3, n) if key in data.keys() else np.zeros((n, 3))
    key = prefix + "betas"
    betas = np.atleast_2d(numeric(data, key)) if key in data.keys() else np.zeros((1, 10))
    if betas.ndim != 2 or len(betas) not in (1, n) or not 1 <= betas.shape[1] <= 300:
        raise ValueError(f"{key} must have one row or one row per frame, with 1–300 coefficients")
    return angles.reshape(n, 55, 3), trans, betas, amass


def rotations(rotvec):
    """Rodrigues formula, including zero axis-angle vectors."""
    x, y, z = np.moveaxis(rotvec, -1, 0)
    zero = np.zeros_like(x)
    skew = np.stack([zero, -z, y, z, zero, -x, -y, x, zero], axis=-1).reshape(*x.shape, 3, 3)
    theta = np.linalg.norm(rotvec, axis=-1)[..., None, None]
    return (np.eye(3) + np.sinc(theta / np.pi) * skew
            + 0.5 * np.sinc(theta / (2 * np.pi)) ** 2 * (skew @ skew))


def evaluate(model, angles, trans, betas, hand_mean):
    """Regress shape-dependent rest joints, then pose only the skeleton and 21 landmarks."""
    template = numeric(model, "v_template")
    regressor = numeric(model, "J_regressor")
    tree = numeric(model, "kintree_table")
    if (template.ndim != 2 or template.shape[1] != 3 or regressor.shape != (55, len(template))
            or tree.shape != (2, 55) or tree.dtype.kind not in "iu"):
        raise ValueError("Expected a dense SMPL-X model with 55 joints")
    if hand_mean == "model":
        for first, side in ((25, "l"), (40, "r")):
            angles[:, first:first + 15] += numeric(model, "hands_mean" + side).reshape(15, 3)
    num = betas.shape[1]
    shape = numeric(model, "shapedirs")
    if shape.ndim != 3 or shape.shape[:2] != template.shape or shape.shape[2] < num:
        raise ValueError(f"Model must provide at least {num} shape coefficients")
    shape = np.ascontiguousarray(shape[:, :, :num])
    # Linearity lets us project the shape basis once instead of building a full mesh per frame.
    basis = (regressor @ shape.reshape(len(template), 3 * num)).reshape(55, 3, num)
    rest = regressor @ template + np.einsum("tb,jcb->tjc", betas, basis)
    local = rotations(angles)
    world = np.empty_like(local)
    joints = np.empty_like(angles)
    world[:, 0] = local[:, 0]
    joints[:, 0] = rest[:, 0] + trans
    for joint in range(1, 55):
        parent = int(tree[0, joint])
        if not 0 <= parent < joint:
            raise ValueError(f"Invalid parent for joint {joint}")
        world[:, joint] = world[:, parent] @ local[:, joint]
        offset = rest[:, joint] - rest[:, parent]
        joints[:, joint] = joints[:, parent] + (world[:, parent] @ offset[..., None])[..., 0]

    if len(template) != 10475 or not {"posedirs", "weights"}.issubset(model.files):
        return joints
    # Surface points, unlike joint centers, require pose correctives and linear blend skinning.
    weights = numeric(model, "weights")
    posedirs = numeric(model, "posedirs")
    if weights.shape != (10475, 55) or posedirs.shape != (10475, 3, 486):
        raise ValueError("Invalid SMPL-X weights or pose basis")
    weights = weights[SURFACE]
    posedirs = posedirs[SURFACE]
    vertices = template[SURFACE] + np.einsum("tb,vcb->tvc", betas, shape[SURFACE])
    pose_features = (local[:, 1:] - np.eye(3)).reshape(len(angles), 486)
    vertices = vertices + (pose_features @ posedirs.reshape(63, 486).T).reshape(-1, 21, 3)
    offsets = joints - (world @ rest[..., None])[..., 0]
    blend = (weights @ world.reshape(-1, 55, 9)).reshape(-1, 21, 3, 3)
    surface = (blend @ vertices[..., None])[..., 0] + weights @ offsets
    return np.concatenate((joints, surface), axis=1)


def pose(points):
    p = points.tolist()
    result = {"coordinate_system": "world", "points": {key: p[index] for key, index in BODY.items()}}
    if len(p) < 55:
        return result
    detail = result["detail"] = {"hands": {}}
    if len(p) >= 76:
        detail["head"] = dict(zip(("nose", "rightEye", "leftEye", "rightEar", "leftEar"), p[55:60]))
        detail["feet"] = {}
    for i, side in enumerate(("left", "right")):
        hand = [p[20 + i]]
        # Eagle uses thumb, index, middle, ring, pinky, each ordered base to tip.
        for digit, start in enumerate((37, 25, 28, 34, 31)):
            index = start + 15 * i
            hand.extend(p[index:index + 3])
            hand.append(p[66 + i * 5 + digit] if len(p) >= 76 else None)
        detail["hands"][side] = hand
        if len(p) >= 76:
            toe = 60 + 3 * i
            detail["feet"][side] = {"bigToe": p[toe], "smallToe": p[toe + 1],
                                    "heel": p[toe + 2], "ankle": p[7 + i]}
    return result


def convert(path, **options):
    with archive(path) as data:
        return _convert(data, **options)


def _convert(data, *, model=None, fps=None, axes="auto", camera=False, hand_mean="flat",
            start=0, stop=None, step=1, upload=False, models_dir=None):
    if fps is None:
        fps_key = next((k for k in _RATES if k in data.keys()), None)
        fps = float(numeric(data, fps_key).item()) if fps_key else 30.0
    if not np.isfinite(fps) or fps <= 0 or start < 0 or step < 1 or (stop is not None and stop <= start):
        raise ValueError("Expected positive FPS and step, and 0 <= start < stop")
    selection = slice(start, stop, step)
    keys = ("joints_incam",) if camera else _JOINT_KEYS
    key = next((k for k in keys if k in data.keys()), None)
    if key:
        joints = numeric(data, key)
        if joints.ndim == 2:
            joints = joints[None]
        if joints.ndim != 3 or joints.shape[2] != 3 or joints.shape[1] not in _COUNTS:
            raise ValueError(f"Expected (frames, SMPL-X joints, 3), got {joints.shape}")
        if upload:
            _check_timing(len(joints), fps)
        joints = joints[selection, :76].astype(np.float64)
        inferred = "opencv" if key == "joints_incam" else "world"
    else:
        prefixes = ("smplx_incam_",) if camera else ("smplx_global_", "", "smplx_incam_")
        prefix = next((p for p in prefixes if p + "body_pose" in data.keys()), None)
        if prefix is None:
            if camera or not {"poses", "pose_body"}.intersection(data.keys()):
                raise ValueError("No supported 3D joints or SMPL-X parameters in the requested space")
            prefix = ""
        angles, trans, betas, amass = parameters(data, prefix)
        if upload:
            _check_timing(len(angles), fps)
            model = _local_model(models_dir)
        if not model:
            raise ValueError("Parameter-only input requires --model path/to/SMPLX_NEUTRAL.npz")
        inferred = "opencv" if prefix == "smplx_incam_" else "zup" if amass else "world"
        if not len(angles[selection]):
            raise ValueError("Empty frame selection")
        with archive(model) as weights:
            joints = evaluate(weights, angles[selection], trans[selection],
                              betas if len(betas) == 1 else betas[selection], hand_mean)

    if not len(joints):
        raise ValueError("Empty frame selection")
    if axes == "auto":
        axes = inferred
    if axes == "opencv":
        joints *= [1, -1, -1]
    elif axes == "zup":
        joints = joints[:, :, [0, 2, 1]] * [1, 1, -1]
    joints = np.round(joints, 6)
    if not np.isfinite(joints).all() or np.max(np.abs(joints)) >= 1e8:
        raise ValueError("Invalid joint coordinates")
    if np.any(np.linalg.norm(joints[:, 0] - joints[:, 9], axis=1) <= 1e-8):
        raise ValueError("Invalid torso: pelvis and chest must be distinct in every frame")
    fps /= step
    if fps <= 0 or not np.isfinite((len(joints) - 1) / fps):
        raise ValueError("Invalid output frame rate or duration")
    frames = [{"time": i / fps, "pose": pose(points)} for i, points in enumerate(joints)]
    return {"schema": "eagle-motion", "version": 1, "fps": fps,
            "duration": frames[-1]["time"], "frames": frames}


def _check_timing(count, fps):
    if count > MAX_FRAMES or fps > MAX_FPS or count - 1 > MAX_DURATION * fps:
        raise _UploadError(f"导入上限为 {MAX_FRAMES} 帧、{MAX_FPS} fps、{MAX_DURATION} 秒。{_TRIM}")
