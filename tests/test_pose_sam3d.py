import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest


SPEC = importlib.util.spec_from_file_location(
    "eagle_pose_sam3d_test",
    Path(__file__).resolve().parents[1] / "eagle_suite" / "pose_sam3d.py",
)
SAM = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SAM)


def test_empty_model_root_reports_missing_official_assets(tmp_path):
    state = SAM.status(tmp_path)
    assert state["ready"] is False and state["available"] is False
    assert state["provider"] == "Meta SAM 3D Body"
    assert "model.ckpt" in state["detail"] and "mhr_model.pt" in state["detail"]
    assert str(tmp_path) == state["model_root"]


def test_configured_and_default_paths_do_not_use_external_node_directories(tmp_path, monkeypatch):
    monkeypatch.delenv("EAGLE_SAM3D_ROOT", raising=False)
    monkeypatch.setitem(sys.modules, "folder_paths", SimpleNamespace(models_dir=str(tmp_path)))
    assert SAM.model_directory() == tmp_path / "eagle_pose" / "sam3d_body"
    monkeypatch.setenv("EAGLE_SAM3D_ROOT", str(tmp_path / "isolated"))
    assert SAM.model_directory() == tmp_path / "isolated"
    assert SAM.model_directory(tmp_path) == tmp_path


def test_only_finite_mhr70_camera_points_leave_the_worker():
    points = [[float(index + 1), float(index), float(-index)] for index in range(70)]
    result = SAM._normalized_result([{"pred_keypoints_3d": points}], (100, 200))
    assert result["coordinate_system"] == "opencv"
    assert result["pred_keypoints_3d"] == points
    assert result["image_size"] == {"width": 100, "height": 200}
    with pytest.raises(ValueError, match="MHR70"):
        SAM._normalized_result([{"pred_keypoints_3d": points[:-1]}], (100, 200))
    with pytest.raises(ValueError, match="有限"):
        SAM._normalized_result([{"pred_keypoints_3d": [[0, 0, float("NaN")]] * 70}], (100, 200))
    with pytest.raises(ValueError, match="人体"):
        SAM._normalized_result([], (100, 200))


def test_native_infer_uses_isolated_worker_and_cleans_result_file(tmp_path, monkeypatch):
    reference = tmp_path / "image.png"
    reference.write_bytes(b"test")
    monkeypatch.setattr(SAM, "status", lambda _: {"ready": True})
    output_paths = []
    expected = {"coordinate_system": "opencv", "pred_keypoints_3d": [[0, 1, 2]] * 70}

    def run(command, **options):
        assert command[:3] == [sys.executable, "-I", "-B"]
        assert command[-3:-1] == [str(tmp_path), str(reference)]
        assert options["capture_output"] and options["timeout"] > 0
        output = Path(command[-1])
        output_paths.append(output)
        output.write_text(json.dumps(expected), encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(SAM.subprocess, "run", run)
    assert SAM.infer(reference, tmp_path) == expected
    assert not output_paths[0].exists()
