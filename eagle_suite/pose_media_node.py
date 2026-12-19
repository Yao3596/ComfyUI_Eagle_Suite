"""Short-lived ComfyUI previews for an explicitly requested pose reference branch."""

import io
import tempfile
import threading
from pathlib import Path

import torch
from PIL import Image


_MAX_IMAGE = 24 * 1024 * 1024
_MAX_MEDIA = 256 * 1024 * 1024
_MAX_PIXELS = 32_000_000
_MAX_FRAMES = 480
_PREVIEW_TTL = 10 * 60


class _VideoOutput(io.BufferedWriter):
    """Stop a streaming encoder at the transfer limit, including on a long source file."""

    def write(self, data):
        if self.tell() + len(data) > _MAX_MEDIA:
            raise ValueError('视频超过 256 MiB，请先截取较短的片段。')
        return super().write(data)


def _check_size(width, height):
    if width < 1 or height < 1 or width * height > _MAX_PIXELS:
        raise ValueError('参考图像或视频帧尺寸无效或超过 3200 万像素，请先缩小尺寸。')


def _write_images(output, batches, count):
    # One download for the whole sequence. Offsets let the browser slice it into
    # independent JPEG blobs without decoding or copying the complete batch.
    ends = []
    for batch in batches:
        if not len(batch) or batch.shape[-1] not in (1, 3, 4):
            raise ValueError('上游没有提供有效的 IMAGE 图像批次。')
        _check_size(batch.shape[2], batch.shape[1])
        for frame in batch:
            data = frame.detach().mul(255).clamp_(0, 255).byte().cpu().numpy()
            image = Image.fromarray(data[:, :, 0] if data.shape[2] == 1 else data)
            if count == 1:
                image.save(output, 'PNG', compress_level=2)
                if output.tell() > _MAX_IMAGE:
                    raise ValueError('上游参考图超过 24 MiB。')
            else:
                image.thumbnail((960, 960), Image.Resampling.LANCZOS)
                image.convert('RGB').save(output, 'JPEG', quality=92)
                if output.tell() > _MAX_MEDIA:
                    raise ValueError('图像批次超过 256 MiB，请先减少帧数。')
                ends.append(output.tell())
    return ends


class EaglePosePreviewMedia:
    CATEGORY = '🦅 Eagle Suite/内部'
    FUNCTION = 'preview'
    RETURN_TYPES = ()
    OUTPUT_NODE = True
    INPUT_IS_LIST = True
    DEV_ONLY = True
    DESCRIPTION = '为 Eagle 角色姿势工作台临时生成参考图像、图像序列或视频预览。'

    @classmethod
    def INPUT_TYPES(cls):
        return {'required': {'media': ('IMAGE,VIDEO',)}}

    @classmethod
    def IS_CHANGED(cls, media):
        # An old history record can outlive its temporary file.
        return float('nan')

    def preview(self, media):
        import folder_paths

        if not media:
            raise ValueError('没有可供识别的参考图像或视频。')
        if all(isinstance(item, torch.Tensor) and item.ndim == 4 for item in media):
            count = sum(len(item) for item in media)
            if not 1 <= count <= _MAX_FRAMES:
                raise ValueError(f'请提供 1 至 {_MAX_FRAMES} 帧图像，或先合成为视频。')
            suffix = '.png' if count == 1 else '.bin'
        else:
            if len(media) != 1 or not callable(getattr(media[0], 'save_to', None)):
                raise ValueError('请连接 IMAGE 图像批次或单个原生 VIDEO。')
            video = media[0]
            width, height = video.get_dimensions()
            _check_size(width, height)
            suffix = '.mp4'

        output = tempfile.NamedTemporaryFile(dir=folder_paths.get_temp_directory(), prefix='eagle_pose_',
                                             suffix=suffix, delete=False, buffering=0)
        path = Path(output.name)
        try:
            item = {'filename': path.name, 'type': 'temp'}
            with output:
                if suffix == '.mp4':
                    # The native encoder honours trim/crop and the original frame rate.
                    with _VideoOutput(output) as stream:
                        # 4:2:0 cannot represent an odd crop with libx264.
                        chroma = '444' if (width | height) & 1 else '420'
                        video.save_to(stream, format='mp4', codec='h264', bit_depth=8, chroma_subsampling=chroma)
                else:
                    ends = _write_images(output, media, count)
                    if ends:
                        item.update(ends=ends, fps=24)
            if not 0 < path.stat().st_size <= _MAX_MEDIA:
                raise ValueError('上游参考素材为空或超过 256 MiB，请先截取较短的片段。')
            timer = threading.Timer(_PREVIEW_TTL, path.unlink, kwargs={'missing_ok': True})
            timer.daemon = True
            timer.start()
            return {'ui': {'pose_media': [item]}}
        except BaseException:
            path.unlink(missing_ok=True)
            raise
