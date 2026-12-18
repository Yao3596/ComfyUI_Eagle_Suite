import importlib.util
from pathlib import Path

import pytest
from PIL import Image

SOURCE = Path(__file__).resolve().parents[1] / 'eagle_suite/collage_renderer.py'


def renderer():
    spec = importlib.util.spec_from_file_location('collage_renderer_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def picture(color, size=(40, 20)):
    return Image.new('RGBA', size, color)


def test_horizontal_and_vertical_keep_aspect_order_and_gutters():
    mod = renderer()
    images = [picture('red'), picture('blue', (20, 40))]
    horizontal, layout = mod.render_collage(images, {'settings': {'mode': 'h', 'size': 40, 'gap': 4, 'padding': 3}})
    assert horizontal.size == (110, 46)
    assert horizontal.getpixel((20, 20)) == (255, 0, 0, 255)
    assert horizontal.getpixel((100, 20)) == (0, 0, 255, 255)
    assert horizontal.getpixel((84, 20)) == (255, 255, 255, 255)
    vertical, _ = mod.render_collage(images, {'settings': {'mode': 'v', 'size': 40}})
    assert vertical.size == (40, 100)
    assert [cell['bbox'] for cell in layout['cells']] == [[3, 3, 83, 43], [87, 3, 107, 43]]


def test_grid_contain_and_cover_have_different_visible_content():
    mod = renderer()
    image = picture('red', (80, 40))
    base = {'settings': {'mode': 'grid', 'rows': 1, 'cols': 1, 'cell_width': 40, 'cell_height': 40}}
    contained, _ = mod.render_collage([image], base)
    covered, _ = mod.render_collage([image], {**base, 'items': [{'id': 'one', 'fit': 'cover'}]})
    assert contained.getpixel((20, 1)) == (255, 255, 255, 255)
    assert contained.getpixel((20, 20)) == (255, 0, 0, 255)
    assert covered.getpixel((20, 1)) == (255, 0, 0, 255)


def test_alpha_transparency_and_empty_grid_cells_are_preserved():
    mod = renderer()
    image = picture((255, 0, 0, 128), (40, 40))
    result, _ = mod.render_collage([image], {'settings': {'mode': 'grid', 'rows': 1, 'cols': 2,
        'cell_width': 40, 'cell_height': 40, 'transparent': True}})
    assert result.getpixel((10, 10))[3] == 128
    assert result.getpixel((60, 10))[3] == 0


def test_rotation_flip_zoom_and_pan_sample_actual_source_pixels():
    mod = renderer()
    image = picture('red', (80, 40))
    image.paste('blue', (40, 0, 80, 40))
    base = {'settings': {'mode': 'grid', 'rows': 1, 'cols': 1, 'cell_width': 40, 'cell_height': 40}}
    left, _ = mod.render_collage([image], {**base, 'items': [{'id': 'a', 'fit': 'cover', 'pan_x': 1}]})
    right, _ = mod.render_collage([image], {**base, 'items': [{'id': 'a', 'fit': 'cover', 'pan_x': -1}]})
    assert left.getpixel((20, 20))[:3] == (255, 0, 0)
    assert right.getpixel((20, 20))[:3] == (0, 0, 255)
    flipped, _ = mod.render_collage([image], {'settings': {'size': 40}, 'items': [{'id': 'a', 'flip_x': True}]})
    assert flipped.getpixel((5, 20))[:3] == (0, 0, 255)
    rotated, _ = mod.render_collage([image], {'settings': {'size': 80}, 'items': [{'id': 'a', 'rotate': 90}]})
    assert rotated.size == (40, 80)


def test_comic_mesh_clips_to_quads_and_leaves_gaps():
    mod = renderer()
    points = [[0, 0], [.5, 0], [1, 0], [0, .5], [.35, .6], [1, .5], [0, 1], [.5, 1], [1, 1]]
    state = {'settings': {'mode': 'comic', 'rows': 2, 'cols': 2, 'cell_width': 80, 'cell_height': 80,
        'gap': 8, 'vertices': points, 'transparent': True}}
    result, layout = mod.render_collage([picture(color) for color in ['red', 'green', 'blue', 'yellow']], state)
    assert result.size == (168, 168)
    assert result.getpixel((10, 10))[:3] == (255, 0, 0)
    assert result.getpixel((155, 155))[:3] == (255, 255, 0)
    assert result.getpixel((59, 101))[3] == 0
    assert layout['cells'][0]['polygon'][2] == pytest.approx([58.8, 100.8])


@pytest.mark.parametrize('change', [
    {'size': float('nan')}, {'mode': 'unknown'}, {'rows': 0}, {'cell_width': 17000},
    {'vertices': [[0, 0], [1, 0], [.9, .9], [1, 1]]},
])
def test_invalid_or_degenerate_settings_are_not_silently_rendered(change):
    mod = renderer()
    with pytest.raises(ValueError):
        mod.render_collage([picture('red')], {'settings': {'mode': 'comic', 'rows': 1, 'cols': 1, **change}})


def test_pixel_budget_and_capacity_fail_before_canvas_allocation(monkeypatch):
    mod = renderer()
    image = picture('red')
    original_new = mod.Image.new
    def refuse_big(mode, size, *args, **kwargs):
        assert size[0] * size[1] <= 32_000_000, 'oversize allocation happened before validation'
        return original_new(mode, size, *args, **kwargs)
    monkeypatch.setattr(mod.Image, 'new', refuse_big)
    with pytest.raises(mod.CollageLimitError):
        mod.render_collage([image], {'settings': {'mode': 'grid', 'rows': 8, 'cols': 8, 'cell_width': 4096, 'cell_height': 4096}})
    with pytest.raises(mod.CollageLimitError):
        mod.render_collage([image, image], {'settings': {'mode': 'grid', 'rows': 1, 'cols': 1}})


def test_preview_keeps_final_geometry_and_same_scaled_composition():
    mod = renderer()
    state = {'settings': {'size': 200}}
    image, layout = mod.render_collage([picture('red'), picture('blue')], state, preview_max=100)
    assert image.size == (100, 25)
    assert (layout['width'], layout['height']) == (800, 200)
    assert (layout['preview_width'], layout['preview_height']) == image.size
    assert image.getpixel((10, 10))[:3] == (255, 0, 0)
    assert image.getpixel((90, 10))[:3] == (0, 0, 255)


def test_jpg_alias_normalizes_without_changing_export_quality():
    mod = renderer()
    state = mod.normalize_manifest({'settings': {'format': 'jpg', 'quality': 71}})
    assert state['settings']['format'] == 'jpeg'
    assert state['settings']['quality'] == 71


@pytest.mark.parametrize('state', [{'settings': []}, {'items': {}}, {'version': True}])
def test_malformed_container_fields_are_rejected(state):
    with pytest.raises(ValueError):
        renderer().normalize_manifest(state)


@pytest.mark.parametrize('alpha', [255, 128])
def test_zero_gap_comic_has_no_background_seams_or_double_alpha(alpha):
    mod = renderer()
    points = [[0,0],[.5,0],[1,0],[0,.5],[.35,.6],[1,.5],[0,1],[.5,1],[1,1]]
    result, _ = mod.render_collage([picture((255,0,0,alpha),(20,20)) for _ in range(4)],
        {'settings': {'mode':'comic','rows':2,'cols':2,'cell_width':100,'cell_height':100,
                      'vertices':points,'transparent':True}})
    assert result.getextrema() == ((255,255),(0,0),(0,0),(alpha,alpha))
