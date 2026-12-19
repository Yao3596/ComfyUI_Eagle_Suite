"""Exercise both NPZ paths without downloading models or booting ComfyUI."""

import importlib.util
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import warnings
from zipfile import ZipFile

import numpy as np


ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "tools" / "convert_pose_motion.py"
spec = importlib.util.spec_from_file_location("pose_motion", ROOT / "eagle_suite" / "pose_motion.py")
motion = importlib.util.module_from_spec(spec)
spec.loader.exec_module(motion)


def joints(frames, count):
    xyz = np.arange(frames * count * 3).reshape(frames, count, 3) / 1000
    xyz[:, 9, 1] += 0.5
    return xyz


def packed(**arrays):
    buf = io.BytesIO()
    np.savez_compressed(buf, **arrays)
    return buf.getvalue()


def zipped(*items):
    buf = io.BytesIO()
    with ZipFile(buf, "w") as bundle:
        for name, body in items:
            bundle.writestr(name, body)
    return buf.getvalue()


class UploadMotion(unittest.TestCase):
    def test_rgbmocap_and_exmr_directly_from_bytes(self):
        rgb = packed(joints=joints(4, 22), rotations=np.zeros((4, 22, 3, 3)), fps=59.94)
        points = np.asfortranarray(joints(4, 76))
        exmr = packed(joints_global=points, joints_incam=points * 2, joint_names=["pelvis"] * 76,
                      joints_2d=points[:, :, :2], foot_contact=np.ones((4, 2), dtype=bool),
                      smplx_global_body_pose=np.zeros((4, 63)), fps=25.)
        with mock.patch.object(motion, "_local_model", side_effect=AssertionError("unnecessary model lookup")):
            self.assertEqual(motion.decode_motion(rgb)["fps"], 59.94)
            out = motion.decode_motion(exmr)
        self.assertEqual(out["duration"], .12)
        self.assertEqual(out["frames"][3]["pose"]["detail"]["hands"]["left"][4], points[3, 66].tolist())

    def test_source_limits_before_model_evaluation(self):
        for n, fps in [(3601, 60), (1802, 30), (2, 61)]:
            with self.subTest(n=n, fps=fps), self.assertRaisesRegex(ValueError, "convert_pose_motion"):
                motion.decode_motion(packed(smplx_global_body_pose=np.zeros((n, 63)), fps=fps))
        out = motion.decode_motion(packed(joints=joints(61, 22), fps=1))
        self.assertEqual(out["duration"], 60)
        small = packed(joints=joints(2, 22))
        with mock.patch.object(motion, "MAX_UPLOAD_BYTES", len(small) - 1), self.assertRaisesRegex(ValueError, "32 MiB"):
            motion.decode_motion(small)
        with mock.patch.object(motion, "MAX_EXPANDED_BYTES", 128), self.assertRaisesRegex(ValueError, "解压"):
            motion.decode_motion(small)

    def test_rejects_untrusted_members_and_invalid_headers(self):
        stream = io.BytesIO()
        np.save(stream, joints(2, 22))
        arr = stream.getvalue()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            duplicate = zipped(("joints.npy", arr), ("joints.npy", arr))
        for blob in (
            b"", b"not a zip", duplicate,
            zipped(("../joints.npy", arr)), zipped(("joints.npy", arr[:-1])),
            zipped(("joints.npy", arr + b"extra")), zipped(("joints.npy", arr[:8] + b"\xff\xff")),
            packed(joints=joints(2, 22), extra=np.array([{}], dtype=object)),
            packed(joints=np.ones((5, 2, 22, 3))), packed(joints=joints(1, 22), fps=np.nan),
            packed(joints=joints(1, 22), fps=[30, 30]), packed(joints=joints(1, 22), fps=0),
        ):
            with self.assertRaisesRegex(ValueError, "[\u4e00-\u9fff]"):
                motion.decode_motion(blob)

    def test_parameter_only_upload_uses_fixed_local_model_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            model = root / "eagle_pose" / "body_models" / "smplx" / "SMPLX_NEUTRAL.npz"
            payload = packed(poses=np.zeros((3, 165)), betas=np.zeros(16), trans=np.zeros((3, 3)),
                             gender="neutral", surface_model_type="smplx", mocap_frame_rate=30.,
                             model_path="other.npz")
            synthetic_model(root / "other.npz")
            with self.assertRaisesRegex(ValueError, "SMPLX_NEUTRAL.npz"):
                motion.decode_motion(payload, models_dir=root)
            model.parent.mkdir(parents=True)
            (root / "other.npz").rename(model)
            out = motion.decode_motion(payload, models_dir=root)
            with mock.patch.dict(sys.modules, {"folder_paths": mock.Mock(models_dir=tmp)}):
                self.assertEqual(motion.decode_motion(payload), out)
            self.assertEqual(len(out["frames"]), 3)
            self.assertEqual(out["frames"][0]["pose"]["points"]["leftWrist"], [4, 0, -2])


def synthetic_model(path):
    # Tiny numerical values with the *shape* of a standard model. No actual model data.
    vertices = 10475
    template = np.zeros((vertices, 3))
    template[0] = (1, 0, 0)
    template[9] = (1, 2, 0)
    template[16] = (2, 2, 0)
    template[18] = (3, 2, 0)
    template[20] = (4, 2, 0)
    template[motion.SURFACE[0]] = (1, 3, 1)
    parents = np.zeros(55, dtype=int)
    parents[[16, 18, 20]] = (9, 16, 18)
    shape = np.zeros((vertices, 3, 16), dtype=np.int8)
    shape[9, 1, 0] = 1
    weights = np.zeros((vertices, 55), dtype=np.int8)
    weights[:, 0] = 1
    pose = np.zeros((vertices, 3, 486), dtype=np.int8)
    pose[motion.SURFACE[0], 1, (16 - 1) * 9] = 1
    np.savez_compressed(path, v_template=template, kintree_table=np.stack([parents, np.arange(55)]),
                        J_regressor=np.eye(55, vertices, dtype=np.int8), shapedirs=shape,
                        posedirs=pose, weights=weights)


class ConvertMotion(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name) / "results.npz"
        self.model = Path(temp.name) / "SMPLX_NEUTRAL.npz"

    def test_rgbmocap_22_joints_slicing_time_and_body(self):
        data = joints(10, 22)
        np.savez_compressed(self.src, joints=data, rotations=np.zeros((10, 22, 3, 3)), fps=24)
        output = motion.convert(self.src, start=1, stop=9, step=3)
        self.assertEqual((output["schema"], output["version"], output["fps"]), ("eagle-motion", 1, 8))
        self.assertEqual([f["time"] for f in output["frames"]], [0, .125, .25])
        self.assertEqual(output["duration"], .25)
        pose = output["frames"][2]["pose"]
        self.assertEqual(pose["coordinate_system"], "world")
        self.assertEqual(pose["points"]["leftWrist"], data[7, 20].tolist())
        self.assertEqual(pose["points"]["rightToe"], data[7, 11].tolist())
        self.assertNotIn("detail", pose)

    def test_exmr_global_camera_and_finger_order(self):
        data = joints(2, 76)
        np.savez(self.src, fps=29.97, joints_global=data, joints_incam=data * 2,
                 joints_2d=data[:, :, :2], smplx_global_body_pose=np.zeros((2, 63)))
        out = motion.convert(self.src)
        self.assertEqual(out["fps"], 29.97)
        detail = out["frames"][0]["pose"]["detail"]
        left = detail["hands"]["left"]
        self.assertEqual(len(left), 21)
        self.assertEqual([left[i] for i in (0, 1, 4, 5, 9, 13, 17, 20)],
                         data[0, [20, 37, 66, 25, 28, 34, 31, 70]].tolist())
        self.assertEqual(detail["hands"]["right"][20], data[0, 75].tolist())
        self.assertEqual(detail["head"]["leftEye"], data[0, 57].tolist())
        self.assertEqual(detail["feet"]["right"]["heel"], data[0, 65].tolist())
        cam = motion.convert(self.src, camera=True, fps=50)
        self.assertEqual(cam["duration"], .02)
        np.testing.assert_allclose(cam["frames"][0]["pose"]["points"]["head"], data[0, 15] * [2, -2, -2])

    def test_fk_parent_rotation_shape_translation_and_skinning(self):
        synthetic_model(self.model)
        body = np.zeros((2, 21, 3))
        body[1, 15, 2] = np.pi / 2
        np.savez(self.src, smplx_global_body_pose=body, smplx_global_betas=[[0.], [.5]],
                 smplx_global_global_orient=np.zeros((2, 3)), smplx_global_transl=[[0, 0, 0], [5, 1, 0]])
        with self.assertRaisesRegex(ValueError, "--model"):
            motion.convert(self.src)
        out = motion.convert(self.src, model=self.model)
        before, after = [f["pose"] for f in out["frames"]]
        self.assertEqual(before["points"]["leftWrist"], [4, 2, 0])
        self.assertEqual(after["points"]["leftWrist"], [7, 5, 0])
        self.assertEqual(after["points"]["chest"], [6, 3.5, 0])
        self.assertEqual(before["detail"]["head"]["nose"], [1, 3, 1])
        self.assertEqual(after["detail"]["head"]["nose"], [6, 3, 1])

    def test_amass_z_up_rotation_about_rest_pelvis(self):
        synthetic_model(self.model)
        poses = np.zeros((2, 165))
        poses[:, 0] = np.pi / 2
        np.savez(self.src, poses=poses, trans=[[0, 0, 0], [1, -3, 2]],
                 mocap_frame_rate=60., betas=np.zeros(16))
        out = motion.convert(self.src, model=self.model)
        self.assertEqual(out["fps"], 60.)
        pose = out["frames"][1]["pose"]
        self.assertEqual(pose["points"]["pelvis"], [2, 2, 3])
        self.assertEqual(pose["points"]["leftWrist"], [5, 4, 3])
        self.assertEqual(pose["detail"]["head"]["nose"], [2, 5, 4])

    def test_skeleton_only_and_hand_mean(self):
        parents = np.zeros(55, dtype=int)
        parents[26] = 25
        template = np.zeros((55, 3))
        template[9, 1] = 1
        template[26, 0] = 1
        left_mean = np.zeros(45)
        left_mean[2] = np.pi / 2
        np.savez(self.model, v_template=template, J_regressor=np.eye(55),
                 kintree_table=np.stack([parents, np.arange(55)]), shapedirs=np.zeros((55, 3, 10)),
                 hands_meanl=left_mean, hands_meanr=np.zeros(45))
        np.savez(self.src, body_pose=np.zeros((1, 63)), left_hand_pose=np.zeros((1, 45)))
        flat = motion.convert(self.src, model=self.model)["frames"][0]["pose"]["detail"]
        mean = motion.convert(self.src, model=self.model, hand_mean="model")["frames"][0]["pose"]["detail"]
        self.assertEqual(flat["hands"]["left"][6], [1, 0, 0])
        self.assertEqual(mean["hands"]["left"][6], [0, 1, 0])
        self.assertIsNone(mean["hands"]["left"][8])
        self.assertNotIn("feet", mean)
        self.assertNotIn("head", mean)

    def test_invalid_files_and_empty_or_corrupt_frames_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "NPZ"):
            motion.convert(self.src.with_suffix(".pt"))
        for sample in (np.array([{}], dtype=object), np.zeros((1, 22, 3)),
                       np.ones((1, 70, 3)), np.full((1, 55, 3), np.nan), np.ones((1, 22, 2))):
            np.savez(self.src, joints=sample)
            with self.assertRaises(ValueError):
                motion.convert(self.src)
        np.savez(self.src, joints=joints(2, 22))
        for options in (dict(step=0), dict(fps=-1), dict(start=2), dict(camera=True)):
            with self.assertRaises(ValueError):
                motion.convert(self.src, **options)
        np.savez(self.src, body_pose=np.zeros((2, 63)), transl=np.zeros((3, 3)))
        with self.assertRaisesRegex(ValueError, "transl"):
            motion.convert(self.src, model=self.model)
        np.savez(self.src, body_pose=np.zeros((2, 63)))
        np.savez(self.model, v_template=np.array([{}], dtype=object))
        with self.assertRaises(ValueError):
            motion.convert(self.src, model=self.model)

    @unittest.skipUnless(shutil.which("node"), "Node.js required for parsePose integration")
    def test_cli_to_frontend(self):
        dest = self.src.with_suffix(".json")
        np.savez(self.src, joints_global=joints(3, 76), fps=30)
        subprocess.run([sys.executable, str(CLI), str(self.src), str(dest)], check=True, capture_output=True)
        self.assertEqual(len(json.loads(dest.read_text())["frames"]), 3)
        js = """
          import { parsePose } from './prototypes/eagle-pose-studio/pose-format.js';
          import { readFileSync } from 'node:fs';
          import assert from 'node:assert/strict';
          for (const {pose} of JSON.parse(readFileSync(process.argv[1], 'utf8')).frames) {
            const result = parsePose(pose);
            assert.equal(result.kind, 'targets');
            assert.equal(result.space, '3d');
            assert.deepEqual(result.points, pose.points);
            assert.deepEqual(result.detail.hands, pose.detail.hands);
            assert.deepEqual(result.detail.head, pose.detail.head);
            assert.equal(result.detail.feet.left.toe.length, 3);
            const cam = parsePose({...pose, coordinate_system:'opencv'});
            assert.equal(cam.detail.head.nose[2], -result.detail.head.nose[2]);
            assert.equal(cam.detail.hands.right[4][1], -result.detail.hands.right[4][1]);
            const bad = parsePose({...pose, detail:{hands:{left:[null]}, head:{nose:[1,2,3]}}});
            assert.equal(bad.detail, undefined);
          }
        """
        subprocess.run(["node", "--input-type=module", "-e", js, str(dest)], cwd=ROOT, check=True)


if __name__ == "__main__":
    unittest.main()
