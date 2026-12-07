import hashlib
import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
import torch
from PIL import Image


SPEC = importlib.util.spec_from_file_location(
    "eagle_moss_layout_node_test",
    Path(__file__).resolve().parents[1] / "eagle_suite" / "moss_layout_node.py",
)
NODE_MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(NODE_MODULE)
NODE = NODE_MODULE.EagleMossLayoutDirector()


def region(kind, x, y, width, height, **properties):
    return {"type": kind, "x": x, "y": y, "width": width, "height": height, **properties}


def test_control_maps_are_appended_as_canvas_sized_images():
    state = {
        "width": 16, "height": 16,
        "regions": [
            region("object", 4, 4, 8, 8, color="#1880d0", caption="No overlay text"),
            region("object", 0, 0, 8, 8, color="#1880d0"),
            region("text", 12, 12, 4, 4, hidden=True),
        ],
    }
    source = torch.tensor([[[[0.0], [1.0]], [[0.0], [1.0]]]])
    assert NODE.RETURN_TYPES[7:] == ("CONDITIONING", "IMAGE", "IMAGE")
    assert NODE.RETURN_NAMES[8:] == ("颜色图", "深度图")
    assert NODE.INPUT_TYPES()["optional"]["depth_map"][0] == "IMAGE"
    color, depth = NODE.run(json.dumps(state), depth_map=source, width_override=32)[8:]
    assert color.shape == depth.shape == (1, 16, 32, 3)
    assert color.dtype == depth.dtype == torch.float32
    background, bottom, top = color[0, 15, 31], color[0, 1, 1], color[0, 6, 10]
    assert torch.equal(color[0, 6, 18], top)
    assert torch.equal(color[0, 13, 26], background)
    assert len(torch.unique(color.reshape(-1, 3), dim=0)) == 3
    assert len(torch.unique(torch.stack((background, bottom, top)), dim=0)) == 3
    assert torch.equal(depth[0, :, 0], torch.zeros(16, 3))
    assert torch.equal(depth[0, :, -1], torch.ones(16, 3))
    assert NODE.run(json.dumps(state))[9] is None
    assert NODE.run('{"width": 16, "height": 16}')[8:] == (None, None)


def test_region_color_map_follows_the_rotated_outline():
    state = {"width": 32, "height": 32,
             "regions": [region("object", 8, 14, 16, 4, rotation=45, color="#ff0000")]}
    color = NODE.run(json.dumps(state))[8][0]
    red = torch.tensor([1.0, 0.0, 0.0])
    assert torch.equal(color[16, 16], red)
    assert torch.equal(color[20, 20], red)
    assert not torch.equal(color[12, 20], red)
    assert len(torch.unique(color.reshape(-1, 3), dim=0)) == 2


def test_edit_conditioning_passes_layout_format_and_ordered_images_to_comfy(monkeypatch):
    from comfy_extras.nodes_moss_image import TextEncodeMOSSImageEdit

    observed = {}
    conditioning = [[torch.zeros(1), {"reference_latents_method": "test"}]]

    def encode(**inputs):
        observed.update(inputs)
        return SimpleNamespace(result=(conditioning,))

    monkeypatch.setattr(TextEncodeMOSSImageEdit, "execute", staticmethod(encode))
    state = {"width": 32, "height": 32, "summary": "An edit", "prefix": "First", "suffix": "Last",
             "regions": [region("object", 4, 4, 8, 8, caption="Edit this")], "backgrounds": []}
    pictures = torch.stack([torch.full((16, 16, 3), .2), torch.full((16, 16, 3), .8)])
    clip, vae = object(), object()
    result = NODE.run(json.dumps(state), reference_images=pictures, clip=clip, vae=vae, edit_format="ai-toolkit")

    assert NODE.RETURN_TYPES[7] == "CONDITIONING"
    assert result[7] is conditioning
    assert observed["clip"] is clip and observed["vae"] is vae
    assert observed["edit_format"] == "ai-toolkit"
    assert observed["prompt"] == "First\n" + result[6] + "\nLast"
    assert list(observed["images"]) == ["image_00", "image_01"]
    assert all(torch.equal(image, pictures[index:index + 1]) for index, image in enumerate(observed["images"].values()))


def test_native_edit_conditioning_contains_vae_reference_latents():
    class Clip:
        def tokenize(self, prompt, images):
            assert prompt == "Recolor the object" and images == []
            return prompt

        def encode_from_tokens_scheduled(self, tokens):
            return [[torch.zeros(1), {}]]

    latent = torch.ones((1, 4, 2, 2))
    vae = SimpleNamespace(encode=lambda image: latent)
    picture = torch.zeros((1, 16, 16, 3))
    conditioning = NODE.run('{"width": 32, "height": 32}', "Recolor the object", picture, clip=Clip(), vae=vae)[7]
    assert conditioning[0][1]["reference_latents"][0] is latent
    assert conditioning[0][1]["reference_latents_method"] == "index_timestep_zero_text_start"


def test_native_outputs_share_one_layout_geometry():
    state = {
        "width": 1536, "height": 1024, "summary": "山野之间",
        "summaryMeta": {"canvas": "single", "meta": ["poster"]},
        "regions": [
            region("text", 928, 272, 480, 176, caption="标题", text="第一行\n第二行", palette=["#ABD123"]),
            region("character", 176, 224, 624, 640, caption="登山者"),
            region("object", 16, 32, 256, 128, caption="隐藏", hidden=True),
        ],
    }
    image, boxes, elements, width, height, generic, moss, *_ = NODE.run(json.dumps(state, ensure_ascii=False))
    decoded = json.loads(moss)
    assert decoded["summary"] == {"caption": "山野之间", "canvas": "single", "meta": ["poster"]}
    assert [item["label"] for item in decoded["items"]] == ["character", "text"]
    assert decoded["items"][0]["bbox"] == [-288, -592, 352, 32]
    assert decoded["items"][1]["text"] == "第一行\n第二行"
    assert "width" not in decoded
    assert len(boxes) == 1
    assert boxes[0][0] == {"x": 176, "y": 224, "width": 624, "height": 640}
    assert elements[0] == {"type": "obj", "bbox": [219, 115, 844, 521], "desc": "登山者"}
    assert elements[1]["color_palette"] == ["#ABD123"]
    assert (width, height) == (1536, 1024)
    assert image.shape == (1, height, width, 3)
    assert image.dtype == torch.float32
    assert json.loads(generic)["items"][0]["bbox"] == [176, 224, 800, 864]


def test_connected_prompt_overrides_editor_and_applies_overrides_to_compiled_geometry():
    state = {"width": 512, "height": 768, "summary": "older text", "regions": [region("object", 50, 50, 50, 50)]}
    incoming = '前置\n```json\n{"summary":{"caption":"A fresh scene"},"items":[{"label":"text","caption":"Bold","text":"青山","bbox":[-300,-200,-100,100]}],"bbox_coord_space":"abs_centralized","bbox_format":"yxyx"}\n```\n后置'
    _, boxes, elements, width, height, generic, moss, *_ = NODE.run(json.dumps(state), incoming, width_override=1024)
    document = json.loads(generic)
    assert (width, height) == (1024, 768)
    assert (document["prefix"], document["suffix"]) == ('前置', '后置')
    assert json.loads(moss)["items"][0]["bbox"] == [-300, -400, -100, 200]
    assert boxes[0][0] == {"x": 112, "y": 84, "width": 600, "height": 200}
    assert elements[0]["text"] == "青山"
    assert document["summary"]["caption"] == "A fresh scene"


def test_legacy_fields_and_caption_only_exports():
    incoming = {
        "canvas": {"width": 512, "height": 768}, "bbox_origin": "bottom-left",
        "high_level_description": "山路", "prefix": "风格", "suffix": "收尾",
        "boxes": [{"type": "char", "x": 16, "y": 32, "w": 128, "h": 256, "desc": "主角"}],
    }
    _, boxes, _, width, height, generic, *_ = NODE.run('{}', json.dumps(incoming, ensure_ascii=False))
    assert (width, height) == (512, 768)
    document = json.loads(generic)
    assert (document["prefix"], document["suffix"]) == ("风格", "收尾")
    assert boxes[0][0]["y"] == 32
    assert document["items"][0]["label"] == "character"
    _, boxes, elements, _, _, generic, moss, *_ = NODE.run('{"width": 32, "height": 32}', '自然语言描述')
    assert json.loads(moss)["summary"]["caption"] == '自然语言描述'
    empty_draft = json.loads(generic)
    assert (empty_draft["width"], empty_draft["height"], empty_draft["items"]) == (32, 32, [])
    assert empty_draft["summary"] == {"caption": "自然语言描述"}
    assert (boxes, elements) == ([], [])
    assert json.loads(NODE.run('{"width":32,"height":32}', '{"caption":""}')[6])["summary"]["caption"] == ''


def test_asset_paths_are_digest_only_and_preview_layers_are_composited(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, 'folder_paths', SimpleNamespace(get_user_directory=lambda: str(tmp_path)))
    root = NODE_MODULE.asset_root()
    assert root == tmp_path / 'default' / 'eagle_moss_layout' / 'assets'
    root.mkdir(parents=True)
    red = root / 'source.tmp'
    Image.new('RGBA', (8, 8), (255, 0, 0, 128)).save(red, format='PNG')
    digest = hashlib.sha256(red.read_bytes()).hexdigest()
    path = NODE_MODULE.asset_path(digest)
    with pytest.raises(ValueError):
        NODE_MODULE.asset_path('../outside.png')

    green = torch.zeros((1, 8, 8, 3), dtype=torch.float32)
    green[..., 1] = 1
    state = {"width": 32, "height": 32, "backgrounds": [
        {"serverAsset": digest, "x": -4, "y": 0, "width": 12, "height": 8, "dim": 0},
    ]}
    encoded = json.dumps(state)
    assert NODE.IS_CHANGED(encoded) == ((digest, False),)
    red.rename(path)
    assert NODE.IS_CHANGED(encoded) == ((digest, True),)
    preview, *_ = NODE.run(encoded, reference_images=green)
    npixel = preview[0, 2, 2].tolist()
    assert npixel[0] == pytest.approx(128 / 255, abs=0.005)
    assert npixel[1] == pytest.approx(0.75 * (127 / 255), abs=0.01)
    assert preview[0, 16, 16, 1].item() == pytest.approx(0.75, abs=0.01)
    assert preview[0, 16, 16, 0].item() == 0


def test_execution_exposes_raw_linked_images_with_bounded_stable_temp_files(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, 'folder_paths', SimpleNamespace(get_temp_directory=lambda: str(tmp_path)))
    monkeypatch.setattr(NODE_MODULE, 'MAX_REFERENCE_PREVIEW_SIDE', 32, raising=False)
    red = torch.zeros((40, 80, 3))
    red[..., 0] = 1
    green = torch.zeros((40, 80, 3))
    green[..., 1] = 1
    batch = torch.stack((red, green, red))
    state = json.dumps({'width': 32, 'height': 24, 'regions': [region('object', 0, 0, 32, 24)]})
    preview, *direct_outputs = NODE.run(state, reference_images=batch)
    assert list(tmp_path.iterdir()) == []

    execute = getattr(NODE, NODE.FUNCTION)
    prompt = {'9:2': {'inputs': {'reference_images': ['9:1', 3]}}}
    execution = execute(layout_state=state, reference_images=batch, prompt=prompt, unique_id='9:2')
    assert NODE.HAS_INTERMEDIATE_OUTPUT
    assert NODE.INPUT_TYPES()['hidden'] == {'prompt': 'PROMPT', 'unique_id': 'UNIQUE_ID'}
    assert torch.equal(execution['result'][0], preview)
    assert execution['result'][1:7] == tuple(direct_outputs[:6])
    assert len(execution['result']) == len(NODE.RETURN_TYPES)
    assert torch.equal(execution['result'][8], direct_outputs[7])
    ui = execution['ui']
    assert ui['eagle_moss_reference_source'] == [['9:1', 3]]
    entries = ui['eagle_moss_references']
    assert len(entries) == 3
    assert entries[0]['filename'] == entries[2]['filename'] != entries[1]['filename']
    paths = [tmp_path / entry['subfolder'] / entry['filename'] for entry in entries]
    for entry, path, rgb in zip(entries, paths, ((255, 0, 0), (0, 255, 0), (255, 0, 0))):
        assert entry['type'] == 'temp'
        assert (entry['width'], entry['height']) == (80, 40)
        with Image.open(path) as image:
            assert image.size == (32, 16)
            assert image.getpixel((1, 1)) == (*rgb, 255)
    timestamps = [path.stat().st_mtime_ns for path in paths]
    assert execute(layout_state=state, reference_images=batch, prompt=prompt, unique_id='9:2')['ui'] == ui
    assert [path.stat().st_mtime_ns for path in paths] == timestamps
    assert len(list(paths[0].parent.iterdir())) == 2
    assert execute(layout_state=state)['ui'] == {'eagle_moss_references': [], 'eagle_moss_reference_source': []}
    direct_load = {'9:2': {'inputs': {'reference_images': ['3', 0]}}, '3': {'class_type': 'LoadImage'}}
    assert execute(layout_state=state, reference_images=batch, prompt=direct_load, unique_id='9:2')['ui'] == {
        'eagle_moss_references': [], 'eagle_moss_reference_source': [['3', 0]],
    }


@pytest.mark.parametrize("slot", ["original", "backgrounds"])
def test_reference_rotation_composites_clockwise_with_canvas_clipping(tmp_path, monkeypatch, slot):
    monkeypatch.setitem(sys.modules, 'folder_paths', SimpleNamespace(get_user_directory=lambda: str(tmp_path)))
    root = NODE_MODULE.asset_root()
    root.mkdir(parents=True)
    source = root / 'source.png'
    image = Image.new('RGBA', (24, 12), (0, 255, 0, 255))
    image.paste((255, 0, 0, 128), (0, 0, 12, 12))
    image.save(source)
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    source.rename(NODE_MODULE.asset_path(digest))

    row = {"serverAsset": digest, "x": 4, "y": -1, "width": 24, "height": 12,
           "dim": 20, "allowOverflow": True}
    state = {"width": 32, "height": 24, slot: [row] if slot == "backgrounds" else row}
    legacy, *legacy_outputs = NODE.run(json.dumps(state))[:7]
    row["rotation"] = 360
    assert torch.equal(legacy, NODE.run(json.dumps(state))[0])
    row["rotation"] = 90
    preview, *outputs = NODE.run(json.dumps(state))[:7]
    assert preview.shape == (1, 24, 32, 3)
    assert preview[0, 2, 16].tolist() == pytest.approx([116/255, 19/255, 25/255])
    assert preview[0, 10, 16].tolist() == pytest.approx([0, 204/255, 0])
    assert preview[0, 8, 8].tolist() == pytest.approx([28/255, 39/255, 50/255])
    assert outputs == legacy_outputs


def test_rotation_encloses_and_clips_every_model_output_but_renders_oriented():
    state = {"width": 64, "height": 64, "summary": "rotated title", "regions": [
        region("text", 0, 20, 40, 20, rotation=45, caption="large letters", text="Eagle"),
    ]}
    preview, boxes, elements, _, _, generic, moss, *_ = NODE.run(json.dumps(state))
    assert json.loads(moss)["items"][0]["bbox"] == [-24, -32, 20, 10]
    item = json.loads(generic)["items"][0]
    assert item["bbox"] == [0, 20, 40, 40] and item["rotation"] == 45
    assert boxes == [[{"x": 0, "y": 8, "width": 42, "height": 44}]]
    assert elements[0]["bbox"] == [125, 0, 812, 656]
    assert preview[0, 9, 1].tolist() == pytest.approx([28/255, 39/255, 50/255])
    assert preview[0, 30, 20].tolist() != pytest.approx([28/255, 39/255, 50/255])


def test_rotation_zero_preserves_legacy_and_override_scales_editor_geometry_first():
    row = region("object", 20, 14, 40, 20, caption="")
    state = {"width": 96, "height": 72, "regions": [row]}
    legacy = NODE.run(json.dumps(state))
    row["rotation"] = 360
    zero = NODE.run(json.dumps(state))
    assert legacy[1:7] == zero[1:7]
    assert torch.equal(legacy[0], zero[0])

    row["rotation"] = 90
    preview, boxes, _, _, _, _, moss, *_ = NODE.run(json.dumps(state), width_override=192)
    assert boxes == [[{"x": 70, "y": 0, "width": 20, "height": 64}]]
    assert json.loads(moss)["items"][0]["bbox"] == [-36, -26, 28, -6]
    assert preview[0, 32, 40].tolist() == pytest.approx([28/255, 39/255, 50/255])
    assert preview[0, 32, 80].tolist() != pytest.approx([28/255, 39/255, 50/255])


def test_generic_and_moss_json_ports_preserve_distinct_layout_contracts():
    state = {
        "width": 64, "height": 64, "summary": "Rotated title",
        "summaryMeta": {"canvas": "single", "meta": ["poster"]},
        "prefix": "Intro", "suffix": "Finish",
        "regions": [region("text", 0, 20, 40, 20, rotation=45, caption="Heading", text="Eagle")],
    }
    result = NODE.run(json.dumps(state))
    assert len(result) == len(NODE.RETURN_TYPES) == 10
    assert NODE.RETURN_NAMES[:8] == ("预览图", "边界框", "元素列表", "宽", "高", "通用 JSON", "MOSS JSON", "正面条件")
    assert NODE.RETURN_TYPES[:8] == ("IMAGE", "BOUNDING_BOX", "ARRAY", "INT", "INT", "STRING", "STRING", "CONDITIONING")
    generic, moss = result[5:7]
    assert "CLIP" in result[7].message
    assert json.loads(generic) == {
        "schema": "eagle-layout", "version": 1,
        "width": 64, "height": 64, "bbox_coord_space": "abs", "bbox_format": "xyxy",
        "summary": {"caption": "Rotated title", "canvas": "single", "meta": ["poster"]},
        "prefix": "Intro", "suffix": "Finish",
        "items": [{"label": "text", "caption": "Heading", "text": "Eagle", "bbox": [0, 20, 40, 40], "rotation": 45}],
    }
    compiled = json.loads(moss)
    assert compiled["items"][0]["bbox"] == [-24, -32, 20, 10]
    assert not any(name in compiled for name in ("prefix", "suffix", "width", "height"))
    assert "rotation" not in compiled["items"][0]
    connected = NODE.run("{}", generic)
    assert connected[1:7] == result[1:7]
    assert torch.equal(connected[0], result[0])

    blank = NODE.run('{"width":32,"height":32,"summary":"Caption only"}')
    assert json.loads(blank[6]) == {
        "summary": {"caption": "Caption only"}, "items": [],
        "bbox_coord_space": "abs_centralized", "bbox_format": "yxyx",
    }


def test_rejects_invalid_layout_or_dimensions():
    with pytest.raises(ValueError, match='JSON'):
        NODE.run('{"width":')
    with pytest.raises(ValueError, match='16384'):
        NODE.run('{}', width_override=100000)
    with pytest.raises(ValueError, match='区域'):
        NODE.run('{}', '{"items":[{"bbox":[1,2,3]}]}')
