import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleVideoPose, sampleImageBatch } from './pose-video.js';

function media(context, options = {}) {
  const video = new EventTarget();
  const draws = [];
  const revoked = [];
  let sourceTime = 0;
  let loads = 0;
  Object.assign(video, {
    readyState: 0, seeking: false, duration: options.duration ?? 20, videoWidth: 1920, videoHeight: 1080,
    removeAttribute(name) { if (name === 'src') delete video.source; },
    load() {
      loads++;
      sourceTime = 0;
      video.readyState = 0;
      video.seeking = false;
    },
  });
  Object.defineProperties(video, {
    src: {
      set(value) {
        video.source = value;
        queueMicrotask(() => {
          video.readyState = 2;
          video.dispatchEvent(new Event('loadedmetadata'));
          video.dispatchEvent(new Event('loadeddata'));
        });
      },
    },
    currentTime: {
      get: () => sourceTime,
      set(value) {
        sourceTime = value;
        video.seeking = true;
        queueMicrotask(() => {
          if (options.onSeek?.(value)) return;
          video.seeking = false;
          video.dispatchEvent(new Event('seeked'));
        });
      },
    },
  });
  const canvas = {
    getContext: () => ({
      drawImage(input, x, y, width, height) { draws.push({ input, time: input.currentTime, x, y, width, height }); },
    }),
    toBlob(callback, type) { queueMicrotask(() => callback(new Blob(['frame'], { type }))); },
  };
  const previousDocument = globalThis.document;
  globalThis.document = { createElement(tag) { return tag === 'video' ? video : canvas; } };
  context.after(() => { globalThis.document = previousDocument; });
  context.mock.method(URL, 'createObjectURL', () => 'blob:pose-video-test');
  context.mock.method(URL, 'revokeObjectURL', value => revoked.push(value));
  return { draws, revoked, video, get loads() { return loads; } };
}

const input = new Blob(['sample-video'], { type: 'video/mp4' });

test('samples clip-relative timestamps and retains per-frame errors and progress', async context => {
  const fixture = media(context);
  const detections = [];
  const progress = [];
  const controller = new AbortController();
  const output = await sampleVideoPose(input, {
    fps: 4, start: 1.25, duration: 1, signal: controller.signal,
    detect(blob, { signal, time, sourceTime }) {
      assert.equal(signal, controller.signal);
      assert.equal(blob.type, 'image/jpeg');
      detections.push(sourceTime);
      if (time === .5) throw new Error('未检测到人体');
      return { seq: detections.length };
    },
    onProgress(value) { progress.push(value); },
  });
  assert.deepEqual(detections, [1.25, 1.5, 1.75, 2]);
  assert.deepEqual(output, {
    duration: 1,
    frames: [{ time: 0, pose: { seq: 1 } }, { time: .25, pose: { seq: 2 } }, { time: .75, pose: { seq: 4 } }],
    failed: [{ time: .5, message: '未检测到人体' }],
  });
  assert.deepEqual(progress.map(p => [p.completed, p.total, p.time, p.failed]),
    [[1, 4, 0, 0], [2, 4, .25, 0], [3, 4, .5, 1], [4, 4, .75, 1]]);
  assert.ok(fixture.draws.every(frame => frame.width === 910 && frame.height === 512));
  assert.deepEqual(fixture.revoked, ['blob:pose-video-test']);
  assert.equal(fixture.video.source, undefined);
  assert.equal(fixture.loads, 1);
});

test('reports the actual span after applying the source and frame limits', async context => {
  const fixture = media(context);
  const detect = () => ({ people: [] });
  const capped = await sampleVideoPose(input, { fps: 8, start: 2, duration: 12, detect });
  assert.equal(capped.duration, 6);
  assert.equal(capped.frames.length, 48);
  assert.equal(capped.frames.at(-1).time, 47 / 8);
  const tail = await sampleVideoPose(input, { fps: 4, start: 19.60, duration: 2, detect });
  assert.ok(Math.abs(tail.duration - .4) < 1e-9);
  assert.deepEqual(tail.frames.map(frame => frame.time), [0, .25]);
  assert.equal(fixture.revoked.length, 2);
  await assert.rejects(sampleVideoPose(input, { fps: 1, detect }), /帧率/);
  await assert.rejects(sampleVideoPose(input, { start: 30, detect }), /起始/);
  await assert.rejects(sampleVideoPose(input, { duration: 0, detect }), /时长/);
});

test('cancels seeking or frame inference and releases the decoder and Blob URL', async context => {
  const signal = new AbortController();
  const fixture = media(context, {
    onSeek() { signal.abort(); return true; },
  });
  await assert.rejects(sampleVideoPose(input, {
    start: 2, signal: signal.signal, detect() { assert.fail('aborted seek cannot call detect'); },
  }), { name: 'AbortError' });
  const active = new AbortController();
  await assert.rejects(sampleVideoPose(input, {
    signal: active.signal,
    detect() { queueMicrotask(() => active.abort()); return new Promise(() => {}); },
  }), { name: 'AbortError' });
  assert.deepEqual(fixture.revoked, ['blob:pose-video-test', 'blob:pose-video-test']);
  assert.equal(fixture.video.source, undefined);
  assert.equal(fixture.loads, 2);
});

test('extended video sampling rejects oversized clips instead of silently truncating them', async context => {
  media(context, { duration: 30 });
  const options = { extended:true, fps:30, duration:30, detect:async () => ({}) };
  await assert.rejects(sampleVideoPose(input, options), /480/);
  const output = await sampleVideoPose(input, { ...options, duration:2 });
  assert.equal(output.frames.length, 60);
});

test('image sequence honours source rate, includes last sample, reports missed frames and honours abort', async () => {
  const frames = Array.from({length:9}, (_, i) => new Blob([String(i)], {type:'image/jpeg'}));
  const options = { sourceFps:8, fps:3, start:.125, duration:1, detect:async blob => {
    const value = await blob.text();
    if (value === '4') throw new Error('miss');
    return value;
  } };
  const result = await sampleImageBatch(frames, options);
  assert.deepEqual(result.frames.map(item => item.pose), ['1','6','8']);
  assert.deepEqual(result.frames.map(item => item.time), [0,.625,.875]);
  assert.equal(result.failed.length, 1);
  const controller = new AbortController();
  await assert.rejects(sampleImageBatch(frames, { ...options, signal:controller.signal,
    onProgress:() => controller.abort() }), {name:'AbortError'});
});
