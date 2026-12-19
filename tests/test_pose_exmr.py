"""Exercise the optional bridge without executing any external software or model."""

import asyncio
from contextlib import nullcontext
import importlib
import os
from pathlib import Path
import runpy
import socket
import sys
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock, Mock

import numpy as np
import pytest


PACKAGE = ModuleType('eagle_exmr_test_package')
PACKAGE.__path__ = [str(Path(__file__).resolve().parents[1] / 'eagle_suite')]
sys.modules[PACKAGE.__name__] = PACKAGE
bridge = importlib.import_module(f'{PACKAGE.__name__}.pose_exmr')
inference = importlib.import_module(f'{PACKAGE.__name__}.pose_inference')


@pytest.fixture
def runtime(tmp_path, monkeypatch):
    root = tmp_path / 'trusted ExMR'
    torch_home = tmp_path / 'torch'
    interpreter = tmp_path / 'env' / ('python.exe' if os.name == 'nt' else 'python')
    monkeypatch.setattr(bridge, '_ROOT', str(root))
    monkeypatch.setattr(bridge, '_PYTHON', str(interpreter))
    monkeypatch.setattr(bridge, '_CHECKPOINTS', None)
    monkeypatch.setitem(sys.modules, 'folder_paths', None)
    monkeypatch.setattr(bridge, '_TORCH_HOME', torch_home)
    monkeypatch.setattr(bridge.shutil, 'which', lambda name, path: name)
    for path in [interpreter, torch_home / bridge._DINO / 'hubconf.py',
                 *(root / name for name in bridge._SOURCE),
                 *(root / 'checkpoints' / name for name in bridge._WEIGHTS)]:
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(b'test')
    interpreter.chmod(0o755)
    process = SimpleNamespace(returncode=0, wait=AsyncMock(return_value=0))
    spawn = AsyncMock(return_value=process)
    monkeypatch.setattr(asyncio, 'create_subprocess_exec', spawn)
    return root, interpreter, spawn


def test_runtime_and_inventory_resolve_same_checkpoint_directory(runtime, tmp_path, monkeypatch):
    root, _, _ = runtime
    assert bridge._configuration()[2] == root / 'checkpoints'
    comfy = tmp_path / 'ComfyUI' / 'models'
    assert not bridge.status(models_dir=comfy)['available']
    monkeypatch.setitem(sys.modules, 'folder_paths', SimpleNamespace(models_dir=str(comfy)))
    assert not bridge.status()['available']  # never silently fall back to the repo
    for custom in (None, tmp_path / 'custom'):
        monkeypatch.setattr(bridge, '_CHECKPOINTS', str(custom) if custom else None)
        weights = custom or comfy / 'eagle_pose'
        for name in bridge._WEIGHTS:
            path = weights / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'test')
        assert bridge._configuration()[2] == weights
        items = {item['id']: item for item in inference.mocap_inventory(statuses={})}
        assert Path(items['sapiens2']['path']) == weights / 'sapiens2/sapiens2_1b_pose.safetensors'
        assert Path(items['hamer']['path']) == weights / 'hamer/hamer_ckpts/checkpoints/hamer.ckpt'
        assert Path(items['handflow_hamer']['path']) == comfy / 'eagle_pose/handflow/hamer.ckpt'
        assert all(item['available'] for item in items.values() if item['group'] == 'exmr')
        assert not any(item['available'] for item in items.values() if item['group'] == 'rgbmocap')


def test_standalone_server_models_directory_reaches_worker_and_status(runtime, tmp_path):
    _, _, spawn = runtime
    models_dir = tmp_path / 'models'
    weights = models_dir / 'eagle_pose'
    for name in bridge._WEIGHTS:
        path = weights / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'test')
    assert bridge.status(models_dir=models_dir)['available']
    with pytest.raises(ValueError, match='results.npz'):
        asyncio.run(bridge.infer(b'video', '.mov', 0, 1, models_dir=models_dir))
    args, options = spawn.call_args
    assert options['env']['EXMR_CHECKPOINT_DIR'] == args[args.index('--checkpoint_dir') + 1] == str(weights)


def test_route_parameter_parsing_and_strict_backend_types():
    assert bridge.parse_clip('.MP4', '1.25', '10') == ('.mp4', 1.25, 10.)
    for suffix, start, duration in [
        ('.mp4', None, 1), ('.mov', 'nan', '3'), ('.mp4', '0', 'inf'), ('.mp4', '1e32', '1'),
        ('.webm', '0', '61'), ('.avi', 'xx', 2), ('.mp4', True, 2), ('x.mp4', 0, 2),
    ]:
        with pytest.raises(ValueError):
            bridge.parse_clip(suffix, start, duration)
    with pytest.raises(ValueError, match='数值'):
        asyncio.run(bridge.infer(b'data', '.mp4', '0', '1'))


def test_only_startup_configuration_is_used_and_missing_weights_are_reported(runtime, monkeypatch):
    root, _, spawn = runtime
    monkeypatch.setenv('EAGLE_EXMR_PYTHON', 'changed-after-import.exe')
    assert bridge.status()['available']
    (root / 'checkpoints/yolo/yolo11x.pt').unlink()
    (root / 'checkpoints/hamer/data/mano_mean_params.npz').write_bytes(b'')
    report = bridge.status()
    assert not report['available']
    assert 'yolo11x.pt' in report['detail'] and 'mano_mean_params.npz' in report['detail']
    with pytest.raises(bridge.Unavailable, match='yolo11x.pt'):
        asyncio.run(bridge.infer(b'video', '.mp4', 0, 3))
    monkeypatch.setattr(bridge, '_ROOT', None)
    assert 'EAGLE_EXMR_ROOT' in bridge.status()['detail']
    spawn.assert_not_called()


@pytest.mark.parametrize('args', [
    (b'', '.mp4', 0, 10), (b'video', '/../python.exe', 0, 10),
    (b'video', '.mp4', -1, 10), (b'video', '.mp4', float('nan'), 1),
    (b'video', '.mp4', 0, 61), (b'video', '.mp4', 0, 0),
    (b'video', '.mp4', 0, float('inf')), (b'video', '.mp4', 0, '--output_dir'),
])
def test_invalid_requests_never_start_a_worker(runtime, args):
    with pytest.raises(ValueError):
        asyncio.run(bridge.infer(*args))
    runtime[2].assert_not_called()


def test_demo_arguments_isolation_npz_decoding_and_cleanup(runtime, monkeypatch):
    root, python, spawn = runtime
    monkeypatch.setenv('PYTHONPATH', 'untrusted')
    monkeypatch.setenv('HF_TOKEN', 'ignored')
    sources = []

    async def demo(*cmd, **kwargs):
        assert cmd[:5] == (str(python), '-I', '-B', '-X', 'utf8')
        assert cmd[6:8] == ('--worker', str(root / 'tools/demo.py'))
        assert kwargs['cwd'] == root and not kwargs.get('shell')
        env = kwargs['env']
        assert env['EXMR_CHECKPOINT_DIR'] == str(root / 'checkpoints')
        assert 'PYTHONPATH' not in env and 'HF_TOKEN' not in env
        assert env['YOLO_AUTOINSTALL'] == 'false' and env['HF_HUB_OFFLINE'] == '1'
        source = Path(cmd[cmd.index('--video') + 1])
        assert source.name == 'clip.mov' and source.read_bytes() == b'video'
        sources.append(source)
        dest = Path(cmd[cmd.index('--output_dir') + 1])
        assert dest.parent == source.parent
        assert cmd[cmd.index('--checkpoint_dir') + 1] == str(root / 'checkpoints')
        assert cmd[-10:] == ('--mode', 'accurate', '--vo', 'simplevo', '--fps30', '--no_render',
                             '--start', '1.25', '--end', '3.75')
        dest.mkdir()
        joints = np.zeros((2, 76, 3), dtype=np.float32)
        joints[:, 9, 1] = .6
        joints[1, 66, 2] = .375
        np.savez(dest / 'results.npz', fps=30., joints_global=joints)
        (dest / 'results.pt').write_bytes(b'ignored')
        return SimpleNamespace(wait=AsyncMock(return_value=0), returncode=0)

    spawn.side_effect = demo
    motion = asyncio.run(bridge.infer(b'video', '.MOV', 1.25, 2.5))
    assert motion['schema'] == 'eagle-motion' and motion['fps'] == 30
    assert motion['frames'][1]['pose']['detail']['hands']['left'][4][2] == .375
    assert not sources[0].parent.exists()


def test_failed_process_or_missing_output_removes_temporary_files(runtime):
    _, _, spawn = runtime
    for code, message in ((1, '推理失败'), (0, 'results.npz')):
        spawn.return_value = SimpleNamespace(returncode=code, wait=AsyncMock(return_value=code))
        with pytest.raises(ValueError, match=message):
            asyncio.run(bridge.infer(b'video', '.webm', 0, 10))
        args = spawn.call_args.args
        assert not Path(args[args.index('--video') + 1]).parent.exists()


@pytest.mark.parametrize('cancel', [False, True])
def test_timeout_and_cancellation_stop_group_and_release_lock(runtime, monkeypatch, cancel):
    _, _, spawn = runtime
    stop = Mock()
    monkeypatch.setattr(os, 'killpg', stop, raising=False)
    monkeypatch.setattr(bridge, '_TIMEOUT', 10 if cancel else .05)

    async def scenario():
        started = asyncio.Event()

        async def wait():
            if not started.is_set():
                started.set()
                await asyncio.Event().wait()
            return -1

        process = SimpleNamespace(pid=123, returncode=None, wait=wait, kill=Mock())
        spawn.side_effect = [process, SimpleNamespace(wait=AsyncMock(return_value=0))]
        task = asyncio.create_task(bridge.infer(b'video', '.avi', 0, 1))
        await asyncio.wait_for(started.wait(), 2)
        with pytest.raises(bridge.Unavailable, match='正在处理'):
            await bridge.infer(b'video', '.avi', 0, 1)
        if cancel:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            with pytest.raises(bridge.Unavailable, match='超时'):
                await task
        if os.name == 'nt':
            assert spawn.call_args.args[1:] == ('/PID', '123', '/T', '/F')
        else:
            stop.assert_called_once_with(process.pid, bridge.signal.SIGKILL)
        assert not bridge._BUSY.locked()
        args = spawn.call_args_list[0].args
        assert not Path(args[args.index('--video') + 1]).parent.exists()

    asyncio.run(scenario())


def test_worker_uses_only_local_dinov3_and_official_script(runtime, monkeypatch):
    root, _, _ = runtime
    script = root / 'tools/demo.py'
    load = Mock(return_value='local model')
    torch = SimpleNamespace(hub=SimpleNamespace(load=load), cuda=SimpleNamespace(is_available=lambda: True))
    media = SimpleNamespace(streams=SimpleNamespace(video=[SimpleNamespace(width=1920, height=1080)]))
    av = SimpleNamespace(open=Mock(return_value=nullcontext(media)))
    audit = Mock()
    monkeypatch.setitem(sys.modules, 'av', av)
    monkeypatch.setitem(sys.modules, 'torch', torch)
    monkeypatch.setattr(sys, 'addaudithook', audit)
    monkeypatch.setattr(sys, 'path', sys.path.copy())
    monkeypatch.setattr(sys, 'argv', ['bridge', '--worker', str(script), '--video', 'clip.mp4'])
    monkeypatch.chdir(root)
    demo = Mock()
    monkeypatch.setattr(runpy, 'run_path', demo)
    bridge._worker()
    demo.assert_called_once_with(str(script), run_name='__main__')
    assert sys.argv == [str(script), '--video', 'clip.mp4']
    assert av.open.call_args.kwargs['options']['protocol_whitelist'] == 'file'
    assert torch.hub.load('facebookresearch/dinov3', 'backbone', pretrained=False, source='github') == 'local model'
    assert load.call_args.kwargs['source'] == 'local'
    with pytest.raises(RuntimeError, match='offline'):
        torch.hub.load('unexpected', 'other')
    with pytest.raises(OSError, match='offline'):
        audit.call_args.args[0]('socket.connect', (SimpleNamespace(family=socket.AF_INET), ('192.0.2.1', 443)))
