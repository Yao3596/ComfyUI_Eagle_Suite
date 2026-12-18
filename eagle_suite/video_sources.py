"""Shared native VIDEO and VHS filename boundary; never accepts H3 control data.

File paths retain the temporary artifact they refer to.  The small weak-source
cache reuses encodes without deleting files still held by a downstream output.
Only directories created by this module are cleaned up.
"""
from __future__ import annotations

from collections import OrderedDict
from contextlib import contextmanager
import os
from pathlib import Path
import tempfile
import threading
import weakref

import folder_paths
from comfy_api.latest import VideoFromFile, VideoInput


VIDEO_EXTENSIONS = frozenset((
    ".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".mpeg", ".mpg",
    ".wmv", ".flv", ".gif", ".webp", ".apng", ".ts", ".mts", ".m2ts",
))
_CACHE_LIMIT = 32
_cache = OrderedDict()
_lock = threading.RLock()


class _Artifact:
    def __init__(self):
        os.makedirs(folder_paths.get_temp_directory(), exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(
            prefix="eagle_video_source_", dir=folder_paths.get_temp_directory())
        self.path = os.path.join(self.directory.name, "source.mp4")


class _RetainedPath(str):
    def __new__(cls, value, artifact):
        result = super().__new__(cls, value)
        result._video_artifact = artifact
        return result


def retain_video_path(path, source):
    """Keep ownership when a consumer normalizes a temporary path string."""
    artifact = getattr(source, "_video_artifact", None)
    return _RetainedPath(path, artifact) if artifact is not None else path


def is_native_video(value):
    return isinstance(value, VideoInput) or (
        callable(getattr(value, "save_to", None)) and
        callable(getattr(value, "get_components", None)))


def _is_vhs(value):
    return (isinstance(value, (tuple, list)) and len(value) == 2 and
            isinstance(value[0], bool) and isinstance(value[1], (tuple, list)))


def _existing_path(value):
    if not isinstance(value, (str, os.PathLike)):
        return None
    raw = os.fsdecode(value).strip()
    if Path(raw).suffix.lower() not in VIDEO_EXTENSIONS or not os.path.isfile(raw):
        return None
    return retain_video_path(os.path.abspath(raw), value)


def _transformed(value):
    try:
        trim = getattr(value, "get_active_trim_window", None)
        if callable(trim) and any(float(n) != 0 for n in trim()):
            return True
        crop = getattr(value, "get_active_crop_rect", None)
        return callable(crop) and crop() is not None
    except Exception:
        # A failing metadata query must not silently discard a requested edit.
        return True


def _primary_source(value, depth=0):
    if depth > 8 or value is None or isinstance(value, bool):
        return None
    if is_native_video(value) or _is_vhs(value) or _existing_path(value):
        return value
    if isinstance(value, dict):
        candidates = (value.get(key) for key in ("video", "path", "file", "filename", "video_path", "source"))
    elif isinstance(value, (list, tuple)):
        candidates = iter(value)
    else:
        return value if callable(getattr(value, "get_stream_source", None)) else None
    return next((source for item in candidates
                 if (source := _primary_source(item, depth + 1)) is not None), None)


def direct_video_path(value):
    """Return an existing, unmodified file source without encoding anything."""
    value = _primary_source(value)
    if value is None:
        return None
    if _is_vhs(value):
        return next((path for item in reversed(value[1])
                     if (path := _existing_path(item)) is not None), None)
    path = _existing_path(value)
    if path:
        return path
    if is_native_video(value):
        if _transformed(value):
            return None
        # VideoInput's default implementation encodes to BytesIO.  Only the
        # native file wrapper is known to retrieve a source without encoding.
        if not isinstance(value, VideoFromFile):
            return None
        return _existing_path(value.get_stream_source())
    stream = getattr(value, "get_stream_source", None)
    if callable(stream):
        return _existing_path(stream())
    return None


def _native_source(value):
    source = _primary_source(value)
    return source if is_native_video(source) else None


def _forget(key, reference):
    with _lock:
        if key in _cache and _cache[key][0] is reference:
            _cache.pop(key)


def clear_video_source_cache():
    """Drop reusable mappings; leased outputs keep their files until released."""
    with _lock:
        _cache.clear()


def resolve_video_source(value, *, cache=True):
    """Resolve VIDEO / VHS / path; materialize non-file and edited native VIDEO."""
    path = direct_video_path(value)
    if path:
        return path
    native = _native_source(value)
    if native is None:
        return None
    key = id(native)
    with _lock:
        entry = _cache.get(key) if cache else None
        if entry and entry[0]() is native and os.path.isfile(entry[1].path):
            _cache.move_to_end(key)
            return _RetainedPath(entry[1].path, entry[1])
        artifact = _Artifact()
        try:
            native.save_to(artifact.path)
            if not os.path.isfile(artifact.path) or not os.path.getsize(artifact.path):
                raise ValueError("原生 VIDEO 未生成有效的视频文件")
        except BaseException:
            artifact.directory.cleanup()
            raise
        try:
            reference = weakref.ref(native, lambda ref: _forget(key, ref))
        except TypeError:
            reference = None
        if reference is not None and cache:
            _cache[key] = (reference, artifact)
            _cache.move_to_end(key)
            while len(_cache) > _CACHE_LIMIT:
                _cache.popitem(last=False)
        return _RetainedPath(artifact.path, artifact)


@contextmanager
def materialized_video_path(value, *, cache=True):
    direct = direct_video_path(value)
    path = direct or resolve_video_source(value, cache=cache)
    try:
        yield path
    finally:
        artifact = getattr(path, "_video_artifact", None)
        if not cache and direct is None and artifact is not None:
            artifact.directory.cleanup()


def native_video(value):
    """Keep genuine native objects; wrap legacy VHS/path values in VideoFromFile."""
    native = _native_source(value)
    if native is not None:
        return native
    path = resolve_video_source(value)
    return VideoFromFile(path) if path else None


def video_filenames(value):
    """Return VHS's (saved_output, [absolute_paths]) contract, never a PNG cover."""
    path = resolve_video_source(value)
    if not path:
        return (False, [])
    temp = os.path.normcase(os.path.abspath(folder_paths.get_temp_directory()))
    try:
        temporary = os.path.commonpath((temp, os.path.normcase(path))) == temp
    except ValueError:
        temporary = False
    source = _primary_source(value)
    saved = source[0] if _is_vhs(source) else True
    return (bool(saved and not temporary), [path])
