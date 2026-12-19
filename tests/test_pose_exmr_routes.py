"""Exercise the ComfyUI ExMR HTTP adapter with synthetic uploads and no model processes."""

import asyncio
import json
from unittest.mock import AsyncMock

import pytest
from multidict import MultiDict

from test_pose_studio_node import MODULE as studio, request


QUERY = {'suffix': '.MP4', 'start': '1.25', 'duration': '5'}
MOTION = {'schema': 'eagle-motion', 'version': 1, 'frames': [], 'fps': 30}
STATUS = {'provider': 'ExMR', 'available': True, 'detail': 'ready'}


def upload(**params):
    req = request({'Origin': 'http://localhost:8760'}, payload=b'video')
    req.query = MultiDict({**QUERY, **params})
    req.transport.is_closing = lambda: False
    return req


def test_comfy_status_and_video_post(monkeypatch):
    monkeypatch.setattr(studio.pose_inference, 'status', lambda: {})
    monkeypatch.setattr(studio.pose_inference, 'mocap_inventory', lambda **_: [])
    monkeypatch.setattr(studio.pose_exmr, 'status', lambda: STATUS)
    status = asyncio.run(studio.model_status(request()))
    assert json.loads(status.body) == {'models': {}, 'inventory': [], 'exmr': STATUS}
    infer = AsyncMock(return_value=MOTION)
    monkeypatch.setattr(studio.pose_exmr, 'infer', infer)
    response = asyncio.run(studio.exmr_motion(upload()))
    assert response.status == 200 and json.loads(response.body) == MOTION
    assert response.headers['Cache-Control'] == 'no-store'
    infer.assert_awaited_once_with(b'video', '.mp4', 1.25, 5.0)


def test_comfy_checks_origin_query_and_size_before_inference(monkeypatch):
    infer = AsyncMock()
    monkeypatch.setattr(studio.pose_exmr, 'infer', infer)
    for key, value in [('Origin', 'https://other.invalid'), ('Sec-Fetch-Site', 'cross-site')]:
        req = upload()
        req.headers[key] = value
        assert asyncio.run(studio.exmr_motion(req)).status == 403
    ambiguous = upload()
    ambiguous.query.add('start', '0')
    for req in [upload(suffix='../video.mp4'), upload(start='nan'), upload(start='-0.1'),
                upload(duration='inf'), upload(duration='61'), upload(command='demo.py'), ambiguous]:
        assert asyncio.run(studio.exmr_motion(req)).status == 400
    empty = request()
    empty.query = QUERY
    assert asyncio.run(studio.exmr_motion(empty)).status == 400
    monkeypatch.setattr(studio.pose_exmr, 'MAX_VIDEO_BYTES', 4)
    for length in [None, 5]:
        req = upload()
        req.content_length = length
        assert asyncio.run(studio.exmr_motion(req)).status == 413
    infer.assert_not_called()


@pytest.mark.parametrize('error,status', [
    (studio.pose_exmr.Unavailable('busy'), 503), (ValueError('invalid'), 422),
    (RuntimeError('private-path'), 502),
])
def test_comfy_reports_model_errors_without_leaking_internal_exceptions(monkeypatch, error, status):
    monkeypatch.setattr(studio.pose_exmr, 'infer', AsyncMock(side_effect=error))
    result = asyncio.run(studio.exmr_motion(upload()))
    assert result.status == status and 'private-path' not in json.loads(result.body)['error']


@pytest.mark.parametrize('cancel_handler', [True, False])
def test_comfy_waits_for_inference_cleanup_on_cancellation(monkeypatch, cancel_handler):
    async def run():
        started = asyncio.Event()
        cleaned = asyncio.Event()

        async def infer(*args):
            started.set()
            try:
                await asyncio.Future()
            finally:
                await asyncio.sleep(0)
                cleaned.set()

        monkeypatch.setattr(studio.pose_exmr, 'infer', infer)
        req = upload()
        handler = asyncio.create_task(studio.exmr_motion(req))
        await asyncio.wait_for(started.wait(), 1)
        if cancel_handler:
            handler.cancel()
            with pytest.raises(asyncio.CancelledError):
                await handler
        else:
            req.transport = None
            assert (await asyncio.wait_for(handler, 2)).status == 499
        assert cleaned.is_set()

    asyncio.run(run())
