"""Route shared IMAGE/VIDEO sockets without decoding or copying their payloads."""
import os


def _is_frames(value):
    return getattr(value, "ndim", None) in (3, 4) and hasattr(value, "shape")


def _is_video(value):
    if isinstance(value, (str, os.PathLike)):
        return True
    if isinstance(value, dict):
        return any(key in value for key in ("video", "path", "file", "filename", "video_path", "source"))
    if isinstance(value, (list, tuple)):
        return bool(value) and _is_video(value[0])
    return any(callable(getattr(value, name, None)) for name in ("get_components", "get_stream_source", "save_to"))


def split_media_inputs(images=None, video=None):
    """Accept either type on the primary socket; keep legacy VIDEO precedence."""
    if _is_video(images):
        if video is None or _is_frames(video):
            images, video = (video if _is_frames(video) else None), images
        else:
            images = None
    elif _is_frames(video):
        if images is None:
            images = video
        video = None
    return images, video
