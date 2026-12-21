"""Offline P9 snapshot imports, editable projects and read-only project discovery."""
import hashlib
import os
from pathlib import Path
import secrets
import stat
import struct
from tempfile import TemporaryDirectory
import zipfile
import zlib

from . import packaging_api as api


MAX_PROJECT = 48 * api.MIB
MAX_ZIP = 322 * api.MIB


def import_shot(stream, validate):
    """Read only named P9 members. ZIP paths and IDs never select filesystem paths."""
    length = stream.seek(0, os.SEEK_END)
    if not 22 <= length <= MAX_ZIP:
        raise api.WorkbenchError("机位素材包为空或超过 322 MiB。")
    # Bound the ZIP index before zipfile allocates a list for each member.
    stream.seek(-22, os.SEEK_END)
    sig, disk, start, count, total, size, offset, comment = struct.unpack("<4s4H2IH", stream.read(22))
    if (sig != b"PK\x05\x06" or disk or start or count != total or total not in (5, 6)
            or size > 65536 or offset + size + 22 != length or comment):
        raise api.WorkbenchError("请使用包装工作台导出的完整机位 ZIP。")
    try:
        with zipfile.ZipFile(stream) as archive:
            names = archive.namelist()
            files = {role: name for role, name in api.FILES.items() if name in names}
            if (len(names) != total or len(files) != total
                    or set(files) not in (set(api.FILES), set(api.FILES) - {"stage"})):
                raise api.WorkbenchError("机位文件缺失、重复或包含不支持的文件。")
            for member in archive.infolist():
                limit = api.MIB if member.filename == "scene.json" else 80 * api.MIB
                if (member.orig_filename != member.filename or not 0 < member.file_size <= limit
                        or member.flag_bits & 1 or member.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                    raise api.WorkbenchError("机位文件格式或长度异常。")
            if sum(archive.getinfo(name).file_size for role, name in files.items()
                   if role not in ("scene", "stage")) > 240 * api.MIB:
                raise api.WorkbenchError("四张产品素材合计超过 240 MiB。")
            def read(role):
                item = archive.getinfo(files[role])
                with archive.open(item) as member:
                    # A finite read also caps DEFLATE output before zipfile
                    # checks the declared size and CRC of a malformed stream.
                    data = member.read(item.file_size + 1)
                if len(data) != item.file_size:
                    raise api.WorkbenchError("机位文件长度与清单不一致。")
                return data

            scene = api.parse(read("scene"))
            info = api.validated_manifest({
                "schema": "yqc.shot.v1", "id": secrets.token_hex(16), "files": files,
                "width": scene.get("width"), "height": scene.get("height")
            })
            return api.store(info, read, validate)
    except api.WorkbenchError:
        raise
    except (zipfile.BadZipFile, EOFError, RuntimeError, ValueError, zlib.error, struct.error):
        raise api.WorkbenchError("机位素材包损坏或不完整，请重新导出。") from None


def _project_path(target):
    if not api.cached(target):
        raise api.MissingShot("请先将机位保存到本机。")
    return api.home() / "shots" / target / "project.json"


def save_project(target, data):
    path = _project_path(target)
    if not 0 < len(data) <= MAX_PROJECT:
        raise api.WorkbenchError("工程必须小于等于 48 MiB。")
    api.parse(data)
    with TemporaryDirectory(dir=path.parent) as temp:
        entry = Path(temp) / path.name
        entry.write_bytes(data)
        entry.replace(path)


def read_project(target):
    path = _project_path(target)
    try:
        return _read_regular(path, path.lstat())
    except FileNotFoundError:
        raise api.MissingShot("当前机位没有关联的可编辑工程。") from None


def _ordinary(info, directory=False):
    if getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return False
    if directory:
        return stat.S_ISDIR(info.st_mode)
    return stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= MAX_PROJECT


def _read_regular(path, info):
    if not _ordinary(info):
        raise api.WorkbenchError("请选择不超过 48 MiB 的普通工程文件。")
    with path.open("rb") as file:
        # Reject a link or replacement that appeared between listing and opening.
        if not os.path.samestat(info, os.fstat(file.fileno())) or not _ordinary(path.lstat()):
            raise api.WorkbenchError("工程文件已更改，请刷新列表。")
        data = file.read(info.st_size + 1)
    if len(data) != info.st_size:
        raise api.WorkbenchError("读取工程时文件大小发生变化，请重试。")
    return data


def designer_source():
    """Read only the installed, standalone Print Ruler page. No request paths."""
    base = api._load_options().get("root") or os.environ.get("YQC_ROOT") or "D:/print-ruler"
    if not isinstance(base, str) or not Path(base).is_absolute():
        raise api.MissingShot("请选择印前尺 P9 离线页面。")
    root = Path(base)
    try:
        folder = root / "releases"
        page = folder / "P9.html"
        if _ordinary(root.lstat(), True) and _ordinary(folder.lstat(), True):
            data = _read_regular(page, page.lstat())
            if b'id="packApp"' in data and b"PackProject" in data:
                return data
    except FileNotFoundError:
        pass
    raise api.MissingShot("未发现印前尺 P9，请选择离线 HTML。")


def _entries():
    root = Path(os.environ.get("YQC_PROJECT_DIR") or "D:/print-ruler/我的资料")
    if not root.is_absolute() or not root.is_dir() or not _ordinary(root.lstat(), True):
        return
    root = root.resolve()
    for base, folders, names in os.walk(root, followlinks=False):
        base = Path(base)
        if not _ordinary(base.lstat(), True) or not base.resolve().is_relative_to(root):
            folders.clear()
            continue
        folders[:] = [name for name in folders if _ordinary((base / name).lstat(), True)]
        for name in names:
            path = base / name
            if path.suffix.lower() not in {".yqc", ".yqcs"}:
                continue
            try:
                info = path.lstat()
            except OSError:
                continue
            if not _ordinary(info):
                continue
            relative = path.relative_to(root).as_posix()
            identity = f"{relative}\0{info.st_mtime_ns}\0{info.st_size}".encode("utf-8")
            item = {"id": hashlib.sha256(identity).hexdigest()[:32], "name": relative, "size": info.st_size}
            yield item, path, info


def library():
    return sorted((item for item, _, _ in _entries()), key=lambda item: item["name"].casefold())


def read_library(target):
    # Re-enumerate each time. A request contains an opaque ID, never a path.
    for item, path, info in _entries():
        if target == item["id"]:
            return _read_regular(path, info)
    raise api.MissingShot("未找到该本地工程，请刷新列表。")
