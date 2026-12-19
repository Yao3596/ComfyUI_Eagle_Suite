import assert from 'node:assert/strict';
import test from 'node:test';
import { motionClip, retargetMotion } from './pose-mocap.js';
import { samplePoseClip } from './rig.js';

function fakeScene() {
  const original = { position: [2, 0, -1], actorRotation: [0, 0, 0], footLocks: { right: { point: [1, 0, 0] } },
    groundSnap: true, poseSource: { source: 1 }, angles: { head: [0, 0, 9] }, jointOffsets: {}, fingerRotations: {} };
  let state = structuredClone(original);
  const calls = [];
  return {
    original, calls,
    getState: () => structuredClone(state),
    setState: patch => { state = structuredClone({ ...state, ...patch }); },
    getJointPosition: id => ({ leftHip: [0, 1, 0], leftKnee: [0, .5, 0] })[id],
    applyTargets(points, options) {
      assert.equal(state.groundSnap, false);
      assert.deepEqual(state.footLocks, {});
      assert.equal(state.poseSource, null);
      calls.push({ points, ...options });
      state.angles.head = [points.head[0], 0, 0];
    },
    soleHeight: side => state.position[1] + (side === 'left' ? -.1 : .2),
    toggleFootLock(side) {
      state.footLocks[side] = { point: state.position.slice(), rotation: [0, 0, 0, 1] };
    },
  };
}

function frame(i, x = i) {
  return { time: i / 30, space: '3d', points: { pelvis: [i, 2, 0], head: [x, 3, 0],
    leftHip: [i, 2, 0], leftKnee: [i, 1, 0], leftAnkle: [0, 0, 0], rightAnkle: [0, 1, 0] },
    detail: { hands: { left: [[x, 1, 2], null] } } };
}

test('retarget smooths targets and hands, scales root travel, pins only the planted foot, then restores state', async () => {
  const scene = fakeScene(), frames = [frame(0), frame(1, 3), frame(2), frame(3)];
  frames[3].points.leftAnkle[1] = .25;
  const original = structuredClone(frames), progress = [];
  const out = await retargetMotion(scene, frames, { smoothing: .5, onProgress: event => progress.push(event) });
  assert.deepEqual(scene.getState(), scene.original);
  assert.deepEqual(frames, original);
  assert.deepEqual(progress.at(-1), { completed: 4, total: 4 });
  assert.equal(scene.calls[1].fitAnatomy, true);
  assert.equal(scene.calls[1].constrain, true);
  assert.equal(scene.calls[1].space, '3d');
  assert.deepEqual(scene.calls[1].detail.hands.left, [[2, 1, 2], null]);
  assert.equal(out[1].angles.head[0], 2);
  assert.deepEqual(out[1].position, [2.5, .1, -1]);
  assert.deepEqual(out[1].footLocks.left.point, out[0].footLocks.left.point);
  assert.equal(out[1].footLocks.right, undefined);
  assert.equal(out[3].footLocks.left, undefined);
  assert.deepEqual(out[1].chestMotion, [.1, -1]);
  assert.equal(out[1].poseSource, null);
});

test('contact off preserves ungrounded jumps and smoothing off preserves exact observations', async () => {
  const scene = fakeScene(), frames = [frame(0), frame(1, 8), frame(2)];
  frames[1].points.pelvis[1] += 1;
  const out = await retargetMotion(scene, frames, { smoothing: 0, footContact: false });
  assert.equal(out[1].position[1], .5);
  assert.equal(out[1].angles.head[0], 8);
  assert.deepEqual(out[1].footLocks, {});
  assert.deepEqual(scene.getState(), scene.original);
});

test('cancellation and fitting errors restore the original pose and pins', async () => {
  const scene = fakeScene(), controller = new AbortController();
  await assert.rejects(retargetMotion(scene, [frame(0), frame(1)], {
    signal: controller.signal, onProgress: () => controller.abort(),
  }), { name: 'AbortError' });
  assert.deepEqual(scene.getState(), scene.original);
  scene.applyTargets = () => { throw new Error('invalid stance'); };
  await assert.rejects(retargetMotion(scene, [frame(0)]), /invalid stance/);
  assert.deepEqual(scene.getState(), scene.original);
});

const sample = (i, angle) => ({ time: i / 30, angles: { head: [0, angle, 0] }, position: [i * .1, 0, 0] });

test('K reduction honors wrapped angles, tolerance, camera, endpoint timing and existing clip interpolation', () => {
  const frames = [sample(0, 170), sample(1, 179.5), sample(2, -170)];
  const clip = motionClip('human', frames, 30, 1, { camera: { position: [0, 1, 8] } });
  assert.deepEqual(clip.keys.map(k => k.frame), [0, 2]);
  assert.equal(clip.duration, 2 / 30);
  assert.equal(clip.frame, 0);
  assert.equal(Math.abs(samplePoseClip(clip, 1).angles.head[1]), 180);
  assert.deepEqual(samplePoseClip(clip, 1).position, [.1, 0, 0]);
  assert.deepEqual(clip.keys[0].camera.position, [0, 1, 8]);
  assert.equal(motionClip('human', frames, 30, .25).keys.length, 3);
  assert.equal(motionClip('human', frames, 30, 0).keys.length, 3);
  clip.keys[0].angles.head[1] = -10;
  assert.equal(frames[0].angles.head[1], 170);
});

test('finger turns, root movement, and release boundaries survive reduction', () => {
  for (const patch of [{ fingerRotations: { index_01_l: [0, 0, 1, 0] } },
    { footLocks: { left: { point: [0, 0, 0] } } }, { position: [.1, .02, 0] }]) {
    const frames = [sample(0, 0), { ...sample(1, 0), ...patch }, sample(2, 0)];
    assert.equal(motionClip('human', frames, 30).keys.length, 3);
  }
});

test('long spans retain the requested angular error after recursively splitting', () => {
  const frames = Array.from({ length: 301 }, (_, i) => sample(i, 28 * Math.sin(i * .15)));
  const clip = motionClip('human', frames, 30, .8);
  assert.ok(clip.keys.length < frames.length / 2);
  for (const [i, f] of frames.entries()) {
    assert.ok(Math.abs(samplePoseClip(clip, i).angles.head[1] - f.angles.head[1]) <= .8 + 1e-8);
  }
});

test('a 60 second clip fits the 60 fps grid and keeps both endpoints after downsampling', () => {
  const frames = Array.from({ length: 3601 }, (_, i) => ({ ...sample(i, 12), time: i / 60 }));
  const clip = motionClip('human', frames, 60);
  assert.equal(clip.duration, 60);
  assert.deepEqual(clip.keys.map(k => k.frame), [0, 3600]);
  const small = motionClip('human', frames, 15, 0);
  assert.equal(small.keys.at(-1).frame, 900);
  assert.equal(small.keys.length, 901);
  assert.deepEqual(small.keys[0].position, frames[0].position);
  assert.deepEqual(small.keys.at(-1).position, frames.at(-1).position);
  assert.throws(() => motionClip('human', [...frames, { ...sample(0, 0), time: 61 }], 60), /60/);
});
