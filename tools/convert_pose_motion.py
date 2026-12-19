"""Offline SMPL-X / RGBMocap / ExMR NPZ to Eagle Motion v1. Requires only NumPy."""

import argparse
import importlib.util
import json
from pathlib import Path
from zipfile import BadZipFile

# The package initializer registers ComfyUI nodes, so load the standalone converter directly.
_CORE = Path(__file__).resolve().parents[1] / "eagle_suite" / "pose_motion.py"
_SPEC = importlib.util.spec_from_file_location("eagle_pose_motion", _CORE)
_motion = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_motion)
convert = _motion.convert
SURFACE = _motion.SURFACE


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--model", type=Path, help="Local SMPLX_NEUTRAL.npz for parameter-only inputs")
    parser.add_argument("--fps", type=float, help="Source FPS override (otherwise NPZ rate, then 30)")
    parser.add_argument("--camera", action="store_true", help="Select ExMR incam instead of global")
    parser.add_argument("--axes", choices=("auto", "world", "opencv", "zup"), default="auto")
    parser.add_argument("--hand-mean", choices=("flat", "model"), default="flat",
                        help="Use model for hand axis-angles relative to the SMPL-X mean")
    parser.add_argument("--start", type=int, default=0, help="First source frame, zero-based")
    parser.add_argument("--stop", type=int, help="Exclusive end frame")
    parser.add_argument("--step", type=int, default=1, help="Keep every Nth frame at original speed")
    opts = vars(parser.parse_args())
    source, output = opts.pop("input"), opts.pop("output")
    if output.suffix.lower() != ".json":
        parser.error("Expected a .json output path")
    try:
        motion = convert(source, **opts)
        with output.open("x", encoding="utf-8") as dest:
            json.dump(motion, dest, allow_nan=False, separators=(",", ":"))
    except (OSError, ValueError, BadZipFile, EOFError, OverflowError) as exc:
        parser.error(str(exc))
    print(f"{len(motion['frames'])} frames, {motion['fps']:g} fps -> {output}")


if __name__ == "__main__":
    main()
