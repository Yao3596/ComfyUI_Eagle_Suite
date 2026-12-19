"""Optional offline video bridge to an operator-configured official ExMR installation."""

import asyncio
import logging
import math
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
from threading import Lock


MAX_VIDEO_BYTES = 256 * 1024 * 1024
MAX_DURATION = 60
SUFFIXES = frozenset({'.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi'})
_TIMEOUT = 30 * 60
_BUSY = Lock()
_PROVIDER = 'ExMR · 高精度视频'
# Freeze deployment settings at import, before serving requests. Keep the path to
# the venv's interpreter (resolving a python symlink would bypass the venv).
_ROOT = os.environ.get('EAGLE_EXMR_ROOT')
_PYTHON = os.environ.get('EAGLE_EXMR_PYTHON')
_CHECKPOINTS = os.environ.get('EXMR_CHECKPOINT_DIR')
_TORCH_HOME = Path(os.environ.get('TORCH_HOME') or
                   Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'torch').expanduser()
_DINO = 'hub/facebookresearch_dinov3_main'
_SOURCE = ('tools/demo.py', 'exmr/pipeline.py', 'exmr/assets.py',
           'third_party/sam-3d-body/sam_3d_body/build_models.py')
# Shared with the workbench inventory. Only files needed by accurate + SimpleVO.
CHECKPOINT_FILES = (
    ('exmr', 'ExMR', 'exmr/exmr.safetensors'),
    ('smplx', 'SMPL-X Neutral', 'body_models/smplx/SMPLX_NEUTRAL.npz'),
    ('yolo11x', 'YOLO11x', 'yolo/yolo11x.pt'),
    ('sapiens2', 'Sapiens2 1B Pose', 'sapiens2/sapiens2_1b_pose.safetensors'),
    ('sam3d_checkpoint', 'SAM 3D Body 权重', 'sam-3d-body-dinov3/model.ckpt'),
    ('sam3d_config', 'SAM 3D Body 配置', 'sam-3d-body-dinov3/model_config.yaml'),
    ('sam3d_mhr', 'SAM 3D Body · MHR', 'sam-3d-body-dinov3/assets/mhr_model.pt'),
    ('hamer', 'HaMeR', 'hamer/hamer_ckpts/checkpoints/hamer.ckpt'),
    ('hamer_config', 'HaMeR 配置', 'hamer/hamer_ckpts/model_config.yaml'),
    ('mano_mean_params', 'MANO 平均参数', 'hamer/data/mano_mean_params.npz'),
)
_WEIGHTS = tuple(relative for _, _, relative in CHECKPOINT_FILES)


class Unavailable(ValueError):
    """The optional runtime cannot currently accept a job."""


def _search_path(python):
    folder = python.parent
    paths = [folder, folder / 'Library' / 'bin'] if os.name == 'nt' else [folder]
    return os.pathsep.join([*map(str, paths), os.environ.get('PATH', '')])


def checkpoint_directory(models_dir=None):
    """Resolve the same official checkpoint tree for inventory and inference."""
    if _CHECKPOINTS:
        return Path(_CHECKPOINTS)
    if models_dir is None:
        try:
            import folder_paths
            models_dir = folder_paths.models_dir
        except (ImportError, AttributeError):
            return Path(_ROOT or '.') / 'checkpoints'
    return Path(models_dir) / 'eagle_pose'


def _configuration(models_dir=None):
    if not _ROOT or not _PYTHON:
        raise Unavailable('未配置 ExMR。请在启动前设置 EAGLE_EXMR_ROOT 和 EAGLE_EXMR_PYTHON，详见 docs/exmr-setup.md。')
    root, python = Path(_ROOT), Path(_PYTHON)
    weights = checkpoint_directory(models_dir)
    if not all(p.is_absolute() for p in (root, python, weights, _TORCH_HOME)):
        raise Unavailable('ExMR 安装目录、解释器、模型目录和 Torch 缓存须使用绝对路径。')
    if (not python.is_file() or not os.access(python, os.X_OK) or
            (os.name == 'nt' and python.suffix.lower() != '.exe')):
        raise Unavailable('EAGLE_EXMR_PYTHON 未指向可执行的独立 Python 解释器。')
    missing = []
    for base, names in ((root, _SOURCE), (weights, _WEIGHTS), (_TORCH_HOME, (_DINO + '/hubconf.py',))):
        for name in names:
            path = base / name
            if not path.is_file() or not path.stat().st_size:
                missing.append(name)
    if missing:
        raise Unavailable('ExMR 缺少本地文件：' + '、'.join(missing))
    if not shutil.which('ffmpeg', path=_search_path(python)):
        raise Unavailable('ExMR 独立环境或系统 PATH 中缺少 FFmpeg。')
    return root.resolve(), python, weights


def status(*, models_dir=None):
    """Inspect deployment files only. Never start the interpreter for a status request."""
    info = {'provider': _PROVIDER, 'available': False}
    try:
        _configuration(models_dir)
    except (Unavailable, OSError) as error:
        return {**info, 'detail': str(error)}
    return {**info, 'available': True, 'detail': 'ExMR 本地文件齐全，运行时检查 CUDA 和独立环境依赖。'}


def _environment(python, directory):
    keep = ('HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'WINDIR',
            'LANG', 'LC_ALL', 'LD_LIBRARY_PATH', 'CUDA_VISIBLE_DEVICES', 'CUDA_HOME', 'CUDA_PATH')
    env = {name: os.environ[name] for name in keep if name in os.environ}
    env.update(
        PATH=_search_path(python), TORCH_HOME=str(_TORCH_HOME),
        TMPDIR=str(directory), TEMP=str(directory), TMP=str(directory),
        HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
        YOLO_OFFLINE='true', YOLO_AUTOINSTALL='false', YOLO_CONFIG_DIR=str(directory / 'yolo'),
        NO_ALBUMENTATIONS_UPDATE='1', PIP_NO_INDEX='1',
    )
    return env


async def _stop(process):
    if process.returncode is None:
        # ExMR can have FFmpeg, visual odometry and DataLoader children.
        try:
            if os.name == 'nt':
                taskkill = Path(os.environ['SystemRoot']) / 'System32' / 'taskkill.exe'
                killer = await asyncio.create_subprocess_exec(
                    str(taskkill), '/PID', str(process.pid), '/T', '/F',
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
                await killer.wait()
            else:
                os.killpg(process.pid, signal.SIGKILL)
        except (OSError, KeyError):
            pass
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
    await process.wait()


async def _run(source, dest, start, end, config):
    root, python, weights = config
    command = [
        str(python), '-I', '-B', '-X', 'utf8', str(Path(__file__).resolve()), '--worker',
        str(root / 'tools' / 'demo.py'), '--video', str(source), '--output_dir', str(dest),
        '--checkpoint_dir', str(weights), '--mode', 'accurate', '--vo', 'simplevo',
        '--fps30', '--no_render', '--start', str(start), '--end', str(end),
    ]
    with tempfile.TemporaryFile(dir=source.parent) as log:
        try:
            env = _environment(python, source.parent)
            env['EXMR_CHECKPOINT_DIR'] = str(weights)
            process = await asyncio.create_subprocess_exec(
                *command, cwd=root, env=env, stdin=subprocess.DEVNULL,
                stdout=log, stderr=subprocess.STDOUT, start_new_session=os.name != 'nt',
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
            )
        except (OSError, NotImplementedError) as error:
            raise Unavailable('无法启动 ExMR 独立环境，请检查解释器和服务运行环境。') from error
        try:
            code = await asyncio.wait_for(process.wait(), _TIMEOUT)
        except asyncio.TimeoutError as error:
            await _stop(process)
            raise Unavailable('ExMR 推理超时，请缩短视频片段。') from error
        except asyncio.CancelledError:
            await _stop(process)
            raise
        if code:
            log.seek(max(0, log.seek(0, os.SEEK_END) - 4096))
            tail = log.read(4096).decode('utf8', 'replace')
            logging.getLogger(__name__).warning('ExMR exit %s\n%s', code, tail)
            if 'No person detected' in tail:
                raise ValueError('ExMR 未检测到人物，请更换视频片段。')
            if 'CUDA out of memory' in tail:
                raise Unavailable('ExMR 显存不足，请释放显存后重试。')
            if 'available CUDA device' in tail or 'ModuleNotFoundError' in tail:
                raise Unavailable('ExMR 独立环境缺少可用的 CUDA 或 Python 依赖，请检查服务端日志。')
            if '4096 x 2160' in tail:
                raise ValueError('请选择含视频轨道且总像素不超过 4096 × 2160 的视频。')
            raise ValueError('ExMR 推理失败，请检查视频片段、独立环境依赖及服务端日志。')


def _decode(dest):
    if __package__:
        from . import pose_motion
    else:
        import pose_motion
    result = dest / 'results.npz'
    if (not result.is_file() or result.is_symlink() or dest.is_symlink()
            or result.resolve().parent != dest.parent.resolve() / dest.name):
        raise ValueError('ExMR 未生成 results.npz，请检查官方版本和服务端日志。')
    with result.open('rb') as stream:
        data = stream.read(pose_motion.MAX_UPLOAD_BYTES + 1)
    return pose_motion.decode_motion(data)


async def _io(function, *args):
    # A cancelled thread-pool operation may still have the file open on Windows.
    task = asyncio.create_task(asyncio.to_thread(function, *args))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await asyncio.gather(task, return_exceptions=True)
        raise


def parse_clip(suffix, start, duration):
    """Validate HTTP parameters before either server buffers the upload."""
    if not isinstance(suffix, str) or suffix.lower() not in SUFFIXES:
        raise ValueError('请选择 MP4、MOV、M4V、MKV、WebM 或 AVI 视频。')
    try:
        if not all(type(t) in (int, float, str) for t in (start, duration)):
            raise ValueError
        start, duration = float(start), float(duration)
    except (ValueError, OverflowError) as error:
        raise ValueError('ExMR 开始时间和时长须为秒数。') from error
    if (not math.isfinite(start) or start < 0 or not 0 < duration <= MAX_DURATION
            or start + duration <= start):
        raise ValueError('ExMR 开始时间须非负，片段时长须在 0 至 60 秒之间。')
    return suffix.lower(), start, duration


async def infer(video: bytes, suffix: str, start: float, duration: float, *, models_dir=None):
    """Run one clip. Only the standalone server's startup setting may supply models_dir."""
    if not isinstance(video, bytes) or not 0 < len(video) <= MAX_VIDEO_BYTES:
        raise ValueError('请选择不超过 256 MiB 的非空视频。')
    if not all(type(t) in (int, float) for t in (start, duration)):
        raise ValueError('ExMR 开始时间和时长须为数值。')
    suffix, start, duration = parse_clip(suffix, start, duration)
    if not _BUSY.acquire(blocking=False):
        raise Unavailable('已有 ExMR 任务正在处理，请稍后再试。')
    try:
        config = _configuration(models_dir)
        work = tempfile.TemporaryDirectory(prefix='eagle-exmr-')
        try:
            folder = Path(work.name).absolute()
            source, dest = folder / ('clip' + suffix), folder / 'output'
            await _io(source.write_bytes, video)
            await _run(source, dest, start, start + duration, config)
            return await _io(_decode, dest)
        finally:
            await _io(work.cleanup)
    except OSError as error:
        raise Unavailable('ExMR 无法读写本地文件，请检查权限与临时磁盘空间。') from error
    finally:
        _BUSY.release()


def _worker():
    """Execute tools/demo.py inside its own environment with local-only model loading."""
    import runpy
    import socket

    def offline(event, args):
        if event == 'socket.connect' and args[0].family in (socket.AF_INET, socket.AF_INET6):
            if args[1][0] not in ('127.0.0.1', '::1', 'localhost'):
                raise OSError('ExMR offline mode')

    sys.addaudithook(offline)
    import av
    import torch

    demo = Path.cwd() / 'tools' / 'demo.py'
    if Path(sys.argv[2]) != demo or not torch.cuda.is_available():
        raise RuntimeError('ExMR requires its official demo and an available CUDA device.')
    # Reject playlists and network inputs before passing the local file to FFmpeg.
    with av.open(sys.argv[4], options={'protocol_whitelist': 'file', 'format_whitelist': 'mov,matroska,avi'}) as media:
        if not media.streams.video or media.streams.video[0].width * media.streams.video[0].height > 4096 * 2160:
            raise ValueError('Expected a local video of at most 4096 x 2160 pixels.')
    load = torch.hub.load

    def local_dino(repo, model, *args, **kwargs):
        if repo != 'facebookresearch/dinov3' or kwargs.get('pretrained') is not False:
            raise RuntimeError('Unexpected torch.hub request in offline ExMR mode')
        kwargs['source'] = 'local'
        return load(str(_TORCH_HOME / _DINO), model, *args, **kwargs)

    torch.hub.load = local_dino
    sys.path.insert(0, str(demo.parents[1]))
    sys.argv = sys.argv[2:]
    runpy.run_path(str(demo), run_name='__main__')


if __name__ == '__main__' and sys.argv[1:2] == ['--worker']:
    _worker()
