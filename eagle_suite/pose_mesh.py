"""Serve the bundled adult figure as an inline model in both workbenches."""

import gzip


RESOURCE = 'assets/eagle-human-adult-v1.mesh'
PACK = 'assets/eagle-human-adult-v1.bin.gz'
MEDIA_TYPE = 'application/vnd.eagle.pose-mesh'


def mesh_response(studio, if_none_match):
    pack = studio / PACK
    stat = pack.stat()
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    headers = {'Content-Type': MEDIA_TYPE, 'Content-Disposition': 'inline', 'ETag': etag}
    validators = {item.strip().removeprefix('W/') for item in (if_none_match or '').split(',')}
    if etag in validators or '*' in validators:
        return 304, headers, b''
    return 200, headers, gzip.decompress(pack.read_bytes())
