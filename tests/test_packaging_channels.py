"""Packaging cable and channel compatibility, without a running ComfyUI host."""
import base64
import importlib
from io import BytesIO
import json
from pathlib import Path
import sys
from types import ModuleType

from PIL import Image
import pytest
import torch


pkg = ModuleType("_packaging_channels_test")
pkg.__path__ = [str(Path(__file__).resolve().parents[1] / "eagle_suite")]
sys.modules[pkg.__name__] = pkg
studio = importlib.import_module(pkg.__name__ + ".packaging_studio")
channels = importlib.import_module(pkg.__name__ + ".packaging_channels")
api = studio.api
workbench = channels.EaglePackagingWorkbench()
split = channels.EaglePackagingChannels()
SHOT = "4" * 32


def test_contract_and_inherited_cache_key(monkeypatch):
    old = studio.EaglePackagingStudio
    assert workbench.INPUT_TYPES() == old.INPUT_TYPES()
    assert not workbench.DEPRECATED
    assert workbench.RETURN_NAMES == ("包装数据",)
    assert workbench.RETURN_TYPES == ("EAGLE_PACKAGING",)
    assert split.FUNCTION == "execute"
    assert split.INPUT_TYPES()["required"]["package"][0] == workbench.RETURN_TYPES[0]
    assert split.RETURN_NAMES[:11] == old.RETURN_NAMES
    assert split.RETURN_TYPES[:11] == old.RETURN_TYPES
    assert len(split.RETURN_TYPES) == len(split.RETURN_NAMES) == len(split.OUTPUT_TOOLTIPS) == 31
    assert split.RETURN_NAMES[26:] == ("物体分区图", "颜色对照 JSON", "颜色提示词", "含分区图", "色幕图")
    assert split.RETURN_TYPES[26:] == ("IMAGE", "STRING", "STRING", "BOOLEAN", "IMAGE")
    monkeypatch.setattr(api, "Client", lambda: type("Local", (), {"health": lambda self: SHOT})())
    assert workbench.IS_CHANGED() == SHOT
    assert workbench.IS_CHANGED("9" * 32) == "9" * 32
    with pytest.raises(api.WorkbenchError):
        split.unpack(None)


def read_bundle(monkeypatch, **fields):
    scene = dict(schema="yqc.scene.v1", width=3, height=2, units="mm", **fields)
    info = {"width": 3, "height": 2, "id": SHOT, "files": api.FILES}
    calls = []

    def read_file(meta, role, client):
        assert role not in calls
        calls.append(role)
        if role == "scene":
            return json.dumps(scene).encode("utf8")
        buf = BytesIO()
        Image.new("RGBA", (3, 2), (127, 0, 63, 128)).save(buf, format="PNG")
        return buf.getvalue()

    monkeypatch.setattr(api, "batch", lambda target, consume: consume(info, None))
    monkeypatch.setattr(api, "read_file", read_file)
    result = workbench.read(background=torch.zeros(2, 3, 5, 3))
    assert len(result) == 1
    assert set(calls) == set(api.FILES)
    return result[0]


def test_single_read_multiple_consumers_and_unscaled_physical_dimensions(monkeypatch):
    camera = {"focalLength": 56.5, "position": [-9, 4, 7], "target": [-6, 1, 7], "zoom": 1.1}
    lights = {"preset": "自然光", "key": 80}
    products = [{"design": {"length": 90, "width": 50, "height": 140}, "scale": 2.1},
                {"design": {"length": 160}, "rotation": [0, 30, 0]}]
    bundle = read_bundle(monkeypatch, camera=camera, depthRange={"near": 570.2, "far": 690.8},
                         lights=lights, products=products)
    for _ in range(2):
        out = split.unpack(bundle)
        assert all(a is b for a, b in zip(out[:11], bundle))
        assert out[0].shape == (1, 2, 3, 3)
        assert out[2].equal(1 - out[1])
        assert out[7] is True and out[9] == SHOT
        assert out[10].shape == (2, 2, 3, 3)
        assert out[11:14] == (3, 2, 2)
        assert out[14:23] == pytest.approx((90, 50, 140, 56.5, -90, 45, 1.1, 570.2, 690.8))
        assert all(type(v) is float for v in out[14:23])
        assert [json.loads(v) for v in out[23:26]] == [camera, lights, products]


def test_missing_optional_parameters_and_vertical_eagle_camera(monkeypatch):
    bundle = read_bundle(monkeypatch, camera={"position": [0, 1, 0], "target": [0, 0, 0]},
                         eagle={"cam": {"pitch": 90, "yaw": 48, "zoom": 135, "focal": 42}})
    out = split.unpack(bundle)
    assert out[13:23] == pytest.approx((0, 0, 0, 0, 42, 48, 90, 1.35, 0, 0))
    assert out[24:26] == ("{}", "[]")
    sparse = split.unpack(read_bundle(monkeypatch, camera={"type": "perspective"}))
    assert sparse[13:23] == (0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0)


@pytest.mark.parametrize("fields, color", [
    ({}, (0, 255, 0)),
    ({"chroma": "#0000FF"}, (0, 0, 255)),
    ({"eagle": {"chroma": "#fa395E"}}, (250, 57, 94)),
    ({"chroma": "#000000", "eagle": {"chroma": "#ffffff"}}, (0, 0, 0)),
    ({"chroma": ["invalid"], "eagle": {"chroma": "#123abc"}}, (18, 58, 188)),
    ({"chroma": "#ff00ff80", "eagle": "invalid"}, (0, 255, 0)),
    ({"chroma": "#ff", "eagle": {"chroma": 0}}, (0, 255, 0)),
])
def test_chroma_preserves_straight_alpha_and_ignores_mask_and_external_background(monkeypatch, fields, color):
    bundle = read_bundle(monkeypatch, camera={"type": "perspective"}, **fields)
    product, mask, _, alpha = bundle[:4]
    mask.fill_(1)
    alpha[0, 0] = torch.tensor([0.0, 0.5, 1.0])
    original = product.clone()
    chroma = split.unpack(bundle)[30]
    assert chroma.shape == product.shape == (1, 2, 3, 3)
    assert chroma.dtype == product.dtype
    assert chroma.device == product.device
    rgb = torch.tensor(color) / 255
    torch.testing.assert_close(chroma[0, 0, 0], rgb)
    torch.testing.assert_close(chroma[0, 0, 1], (rgb + original[0, 0, 1]) / 2)
    torch.testing.assert_close(chroma[0, 0, 2], original[0, 0, 2])
    assert torch.equal(product, original)
    assert mask.eq(1).all()


def map_url(mode="RGB", size=(3, 2)):
    image = Image.new(mode, size, "black")
    image.putpixel((0, 0), Image.new(mode, (1, 1), "#c0503a").getpixel((0, 0)))
    image.putpixel((1, 0), Image.new(mode, (1, 1), "#5b99db").getpixel((0, 0)))
    buf = BytesIO()
    image.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


@pytest.mark.parametrize("mode", ["RGB", "RGBA"])
def test_object_map_uses_same_shot_and_visible_objects(monkeypatch, mode):
    box = dict(id="o1", name="柚子茶", shape="box", idColor="#c0503a", product=True)
    prop = dict(id="o2", name="拱门", shape="arch", idColor="#5b99db", product=False)
    objects = [dict(box, visible=True, idColor="#C0503A", image="omitted"), prop,
               dict(box, visible=False, idColor="#eeeeee"), {"idColor": None}]
    bundle = read_bundle(monkeypatch, camera={"focalLength": 56}, eagle={"objects": objects})
    calls = []

    def read_project(target):
        calls.append(target)
        return json.dumps({"idMap": map_url(mode)}).encode()

    monkeypatch.setattr(channels.storage, "read_project", read_project)
    image, legend, prompt, present = split.unpack(bundle)[26:30]
    assert calls == [SHOT] and present is True
    assert image.shape == (1, 2, 3, 3) and image.dtype == torch.float32
    assert torch.equal((image[0, 0] * 255).round().int(),
                       torch.tensor([[192, 80, 58], [91, 153, 219], [0, 0, 0]], dtype=torch.int32))
    assert json.loads(legend) == [box, prop]
    assert all(value in prompt for value in ("柚子茶", "拱门", "#c0503a", "#5b99db", "#000000"))
    assert "#eeeeee" not in prompt


def check_fallback(bundle):
    image, legend, prompt, present = split.unpack(bundle)[26:30]
    assert present is False
    assert image.shape == (1, 2, 3, 3)
    assert all(torch.equal(image[..., i], bundle[1]) for i in range(3))
    assert json.loads(legend) == [dict(id="foreground", name="产品前景", shape="mask",
                                       idColor="#ffffff", product=True)]
    assert "#ffffff" in prompt and "#000000" in prompt and "前景遮罩" in prompt


@pytest.mark.parametrize("objects", [None, [], [None, {"idColor": 1}, {"idColor": "#ff00"},
                                                 {"idColor": "#000000"}, {"idColor": "#ffeeaa", "visible": False}]])
def test_old_shots_skip_project_read(monkeypatch, objects):
    monkeypatch.setattr(channels.storage, "read_project", lambda _: pytest.fail("unexpected project read"))
    check_fallback(read_bundle(monkeypatch, camera={"focalLength": 56}, eagle={"objects": objects}))


@pytest.mark.parametrize("attachment", [
    None, {}, "file:///invalid", "data:image/png;base64,!!!",
    map_url("RGB", (4, 3)), map_url("L"), map_url()[:86],
])
def test_bad_optional_map_falls_back_without_losing_shot(monkeypatch, attachment):
    monkeypatch.setattr(channels.storage, "read_project", lambda _: json.dumps({"idMap": attachment}).encode())
    check_fallback(read_bundle(monkeypatch, camera={"type": "perspective"},
                               eagle={"objects": [{"idColor": "#c0503a"}]}))


def test_missing_or_oversized_project_is_optional(monkeypatch):
    bundle = read_bundle(monkeypatch, camera={"type": "perspective"},
                         eagle={"objects": [{"idColor": "#c0503a"}]})

    def missing(_):
        raise api.MissingShot("no project")

    monkeypatch.setattr(channels.storage, "read_project", missing)
    check_fallback(bundle)
    monkeypatch.setattr(channels.storage, "MAX_PROJECT", 40)
    monkeypatch.setattr(channels.storage, "read_project", lambda _: json.dumps({"idMap": map_url()}).encode())
    check_fallback(bundle)


@pytest.mark.parametrize("target, has_map", [("", False), (SHOT, True)])
def test_display_values_match_execution_without_reading_images(monkeypatch, target, has_map):
    objects = [{"id": "o1", "name": "测试产品", "product": True, "idColor": "#c0503a"}] if has_map else []
    bundle = read_bundle(
        monkeypatch, camera={"focalLength": 51, "zoom": 1.75},
        eagle={"cam": {"yaw": -35, "pitch": 16}, "objects": objects},
        depthRange={"near": 231, "far": 356},
        products=[{"design": {"length": 90, "width": 54, "height": 140}}],
    )
    monkeypatch.setattr(channels.storage, "read_project", lambda _: json.dumps({"idMap": map_url()}).encode())
    result = split.execute(bundle)
    outputs = result["result"]
    assert isinstance(outputs, tuple) and len(outputs) == 31
    assert all(a is b for a, b in zip(outputs, bundle))
    assert outputs[29] is has_map
    values = {i: outputs[i] for i in (7, 9, *range(11, 23), 29)}
    assert result["ui"].keys() == {"pack_values"}
    payload, = result["ui"]["pack_values"]
    assert json.loads(payload) == {str(i): value for i, value in values.items()}

    # The UI can request metadata before the first queue run. It must not
    # resolve the optional image, even when the scene already has color IDs.
    info = {"width": 3, "height": 2, "id": SHOT, "files": api.FILES}
    calls = []

    def load(requested, consume):
        assert requested == target
        return consume(info, None)

    def metadata(meta, role, client):
        assert meta is info and role == "scene"
        calls.append(role)
        return bundle[8].encode("utf-8")

    monkeypatch.setattr(api, "batch", load)
    monkeypatch.setattr(api, "read_file", metadata)
    monkeypatch.setattr(channels.storage, "read_project", lambda _: pytest.fail("unexpected project read"))
    if has_map:
        del values[29]
    assert channels.brief_values(target) == values
    assert calls == ["scene"]


def test_brief_values_validate_scene_and_missing_stage(monkeypatch):
    info = {"width": 3, "height": 2, "id": SHOT, "files": {"scene": "scene.json"}}
    scene = dict(schema="yqc.scene.v1", width=3, height=2, units="mm", camera={"type": "perspective"})
    monkeypatch.setattr(api, "batch", lambda requested, consume: consume(info, None))
    monkeypatch.setattr(api, "read_file", lambda *_: json.dumps(scene).encode())
    assert channels.brief_values()[7] is False
    scene["width"] = 1
    with pytest.raises(api.WorkbenchError):
        channels.brief_values()
