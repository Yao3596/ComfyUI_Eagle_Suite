"""The published editor runs offline without user models or inference packages."""
import ast
import importlib.util
import json
from pathlib import Path
import re
import sys
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
STUDIO = ROOT / 'prototypes' / 'eagle-pose-studio'


def test_every_declared_static_route_has_its_bundled_runtime_file():
    tree = ast.parse((ROOT / 'eagle_suite/pose_studio_node.py').read_text('utf-8-sig'))
    resources = next(ast.literal_eval(node.value) for node in tree.body if isinstance(node, ast.Assign)
                     and any(isinstance(target, ast.Name) and target.id == '_STATIC' for target in node.targets))
    assert not [name for name in sorted(resources) if not (STUDIO / name).is_file()]


def test_release_catalog_contains_no_user_imported_model_records_or_weights():
    directory = STUDIO / 'assets/local-models'
    assert json.loads((directory / 'catalog.json').read_text('utf-8')) == []
    assert sorted(path.name for path in directory.iterdir()) == ['catalog.json']
    assert not list(STUDIO.rglob('*.ckpt'))
    assert not list(STUDIO.rglob('*.safetensors'))
    assert not list(STUDIO.rglob('*.onnx'))
    assert not (STUDIO / 'assets/modular-female.glb').exists()
    assert not (STUDIO / 'assets/modular-male.glb').exists()


def test_every_builtin_action_has_its_bundled_preview():
    source = (STUDIO / 'pose-actions.js').read_text('utf-8-sig')
    presets = source.split('export const ACTION_PRESETS = {', 1)[1].split('\n};', 1)[0]
    names = [quoted or plain for quoted, plain in re.findall(r"^  (?:'([^']+)'|([a-z][a-z0-9-]*)):\s*(?:\{|cue\(|portrait\()", presets, re.M)]
    assert len(names) == 28
    assert not [name for name in names if not (STUDIO / 'assets/action-previews' / f'{name}.webp').is_file()]


def test_fbx_importmap_resolves_to_the_bundled_loader_and_shared_three_module():
    html = (STUDIO / 'index.html').read_text('utf-8')
    imports = json.loads(re.search(r'<script type="importmap">(.*?)</script>', html, re.S)[1])['imports']
    loader = imports['./local-fbx.js'].split('?')[0]
    assert loader == '/extensions/ComfyUI_Eagle_Suite/lib/eagle-pose-fbx.mjs'
    assert (ROOT / 'web/lib/eagle-pose-fbx.mjs').is_file()
    assert imports['eagle-pose-three'] == './vendor/three.module.js'
    assert (STUDIO / imports['eagle-pose-three']).is_file()


def test_optional_inference_backends_do_not_import_runtime_packages_at_startup():
    blocked = {name: None for name in ('onnxruntime', 'cv2', 'sam_3d_body', 'hydra', 'timm', 'torchvision')}
    with mock.patch.dict(sys.modules, blocked):
        for name in ('pose_inference', 'pose_wholebody', 'pose_sam3d'):
            path = ROOT / 'eagle_suite' / f'{name}.py'
            spec = importlib.util.spec_from_file_location(f'pose_release_lazy_{name}', path)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
