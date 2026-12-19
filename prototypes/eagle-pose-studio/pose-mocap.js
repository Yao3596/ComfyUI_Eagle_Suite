import { normalizePoseLighting, poseKey } from './rig.js';
import { Quaternion } from './vendor/three.module.js';

const sides = ['left', 'right'];
const zero = [0, 0, 0];
const identity = [0, 0, 0, 1];
const triple = a => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const clamp = (v, low, high) => Math.min(high, Math.max(low, v));

function checkFrames(frames) {
  if (!Array.isArray(frames) || !frames.length || frames.some((f, i) =>
    !Number.isFinite(f?.time) || f.time < 0 || i && f.time <= frames[i - 1].time)) {
    throw new Error('动作需要按时间递增排列的有效帧。');
  }
}

// Centered smoothing has no playback lag. Interpolate with the actual time
// intervals, so a constant-velocity track survives irregular video sampling.
function smoothValue(a, value, b, t, strength) {
  if (value == null || a == null || b == null || typeof value !== 'object') return value;
  if (triple(value)) {
    if (!triple(a) || !triple(b)) return value;
    return value.map((n, i) => n + strength * (a[i] + (b[i] - a[i]) * t - n));
  }
  if (Array.isArray(value)) return value.map((p, i) => smoothValue(a[i], p, b[i], t, strength));
  return Object.fromEntries(Object.entries(value).map(([k, p]) => [k, smoothValue(a[k], p, b[k], t, strength)]));
}

function smoothed(frames, strength) {
  if (!strength) return frames;
  return frames.map((frame, i) => {
    const a = frames[i - 1], b = frames[i + 1];
    if (!a || !b || a.space !== frame.space || b.space !== frame.space || b.time - a.time > .5) return frame;
    const t = (frame.time - a.time) / (b.time - a.time);
    return { ...frame, points: smoothValue(a.points, frame.points, b.points, t, strength),
      detail: smoothValue(a.detail, frame.detail, b.detail, t, strength) };
  });
}

function scaleOf(scene, frames) {
  const ratios = [];
  for (const side of sides) {
    for (const [from, to] of [['Hip', 'Knee'], ['Knee', 'Ankle'], ['Shoulder', 'Elbow'], ['Elbow', 'Wrist']]) {
      const a = side + from, b = side + to;
      const start = scene.getJointPosition?.(a), end = scene.getJointPosition?.(b);
      if (!triple(start) || !triple(end)) continue;
      const length = distance(start, end);
      if (length < .01) continue;
      for (let i = 0; i < frames.length; i += Math.ceil(frames.length / 15)) {
        const p = frames[i].points;
        if (!triple(p[a]) || !triple(p[b])) continue;
        const source = distance(p[a], p[b]);
        if (source > 1e-5) ratios.push(length / source);
      }
    }
  }
  ratios.sort((a, b) => a - b);
  return ratios[Math.floor(ratios.length / 2)] ?? 1;
}

function contactTracks(frames, scale) {
  const tracks = {}, samplesBySide = {};
  for (const side of sides) {
    samplesBySide[side] = frames.map(({ points, detail }) => {
      const foot = detail?.feet?.[side];
      const samples = [foot?.heel, foot?.toe, points[side + 'Toe'], points[side + 'Ankle']].filter(triple);
      if (!samples.length) return null;
      const ref = points[side + 'Ankle'] ?? samples[0];
      return [ref[0], Math.min(...samples.map(p => p[1])), ref[2]];
    });
  }
  // A continuously raised foot must never define its own ground plane.
  const heights = Object.values(samplesBySide).flat().filter(Boolean).map(p => p[1]).sort((a, b) => a - b);
  const floor = heights[Math.floor(heights.length * .02)];
  for (const side of sides) {
    const soles = samplesBySide[side];
    tracks[side] = soles.map((p, i) => {
      if (!p || (p[1] - floor) * scale > .04) return false;
      return [i - 1, i + 1].some(j => soles[j] &&
        distance(p, soles[j]) * scale <= .18 * Math.abs(frames[i].time - frames[j].time) + .002);
    });
  }
  return tracks;
}

function chestTrack(scene, position) {
  const track = scene.chestTracks?.();
  if (track) return track;
  const upper = scene.getJointPosition?.('shoulderCenter') ?? position;
  const lower = scene.getJointPosition?.('chest') ?? upper;
  return [1, 2].map(i => .75 * upper[i] + .25 * lower[i]);
}

export async function retargetMotion(scene, frames, { signal, onProgress, smoothing = .4, footContact = true } = {}) {
  signal?.throwIfAborted();
  checkFrames(frames);
  if (frames.some(f => !triple(f.points?.pelvis))) throw new Error('动作帧缺少有效骨盆坐标。');
  const original = scene.getState(false);
  const input = smoothed(frames, clamp(smoothing, 0, 1));
  const scale = scaleOf(scene, input);
  const contacts = footContact && contactTracks(input, scale);
  const origin = input[0].points.pelvis;
  const result = [];
  let previous = {}, floorOffset = 0, calibrated = false, lastYield = performance.now();
  try {
    scene.setState({ footLocks: {}, poseSource: null, groundSnap: false });
    for (const [index, { time, points, detail, space }] of input.entries()) {
      signal?.throwIfAborted();
      // Always solve the unconstrained stance before applying pins. Otherwise a
      // previous lock would distort the first frame of the following swing.
      const position = original.position.map((n, i) => n + scale * (points.pelvis[i] - origin[i]));
      position[1] += floorOffset;
      scene.setState({ position, footLocks: {} });
      scene.applyTargets(points, { space, detail, fitAnatomy: true, constrain: true });
      if (contacts) {
        const planted = sides.filter(side => contacts[side][index]);
        const heights = sides.map(side => scene.soleHeight(side)).filter(Number.isFinite);
        const low = Math.min(...heights);
        if (Number.isFinite(low) && (planted.length || low < 0)) {
          position[1] -= low;
          if (planted.length && !calibrated) {
            floorOffset = -low;
            calibrated = true;
          }
        }
        const locks = Object.fromEntries(planted.filter(side => previous[side]).map(side => [side, previous[side]]));
        scene.setState({ position, footLocks: locks });
        for (const side of planted) if (!locks[side]) scene.toggleFootLock?.(side);
      }
      const state = scene.getState(false);
      const { angles, actorRotation, jointOffsets, fingerRotations, footLocks } = state;
      previous = footLocks ?? {};
      result.push({ time, angles, position: state.position, actorRotation, jointOffsets, fingerRotations,
        footLocks: previous, chestMotion: chestTrack(scene, state.position), poseSource: null,
        lighting: original.lighting, camera: original.camera });
      onProgress?.({ completed: index + 1, total: input.length });
      if (performance.now() - lastYield > 16) {
        await new Promise(resolve => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
    signal?.throwIfAborted();
    return result;
  } finally {
    scene.setState(original);
  }
}

const wrap = angle => angle - 360 * Math.floor((angle + 180) / 360);
// Match samplePoseClip: shortest Euler arcs, shortest quaternion SLERP, linear
// translation. One degree of tolerance admits at most 5 mm of positional error.
function errorAt(a, b, f) {
  const t = (f.frame - a.frame) / (b.frame - a.frame);
  let error = 0;
  const compare = (x, y, z, angle) => {
    let sum = 0;
    for (let i = 0; i < 3; i++) {
      const delta = y[i] - x[i];
      const residual = z[i] - x[i] - (angle ? wrap(delta) : delta) * t;
      if (angle) error = Math.max(error, Math.abs(wrap(residual)));
      else sum += residual * residual;
    }
    if (!angle) error = Math.max(error, 200 * Math.sqrt(sum));
  };
  compare(a.position, b.position, f.position, false);
  compare(a.actorRotation, b.actorRotation, f.actorRotation, true);
  for (const id in f.angles) compare(a.angles[id] ?? zero, b.angles[id] ?? zero, f.angles[id], true);
  for (const id in f.jointOffsets) compare(a.jointOffsets[id] ?? zero, b.jointOffsets[id] ?? zero, f.jointOffsets[id], false);
  if (a.fingerRotations === f.fingerRotations && f.fingerRotations === b.fingerRotations) return error;
  const fingers = new Set([...Object.keys(a.fingerRotations), ...Object.keys(b.fingerRotations), ...Object.keys(f.fingerRotations)]);
  const expected = new Quaternion(), other = new Quaternion();
  for (const id of fingers) {
    expected.fromArray(a.fingerRotations[id] ?? identity).normalize();
    expected.slerp(other.fromArray(b.fingerRotations[id] ?? identity).normalize(), t);
    other.fromArray(f.fingerRotations[id] ?? identity).normalize();
    error = Math.max(error, expected.angleTo(other) * 180 / Math.PI);
  }
  return error;
}

function simplify(samples, tolerance) {
  if (tolerance <= 0 || samples.length < 3) return samples;
  const keep = new Set([0, samples.length - 1]);
  for (let i = 1; i < samples.length; i++) {
    if (sides.some(side => Boolean(samples[i - 1].footLocks?.[side]) !== Boolean(samples[i].footLocks?.[side]))) {
      keep.add(i - 1);
      keep.add(i);
    }
  }
  const anchors = [...keep].sort((a, b) => a - b);
  const stack = anchors.slice(1).map((end, i) => [anchors[i], end]);
  while (stack.length) {
    const [start, end] = stack.pop();
    let worst = tolerance, split;
    for (let i = start + 1; i < end; i++) {
      const error = errorAt(samples[start], samples[end], samples[i]);
      if (error > worst) { worst = error; split = i; }
    }
    if (split !== undefined) {
      // Repeated alternating errors can put the maximum next to an endpoint on
      // every pass. Balance those long spans, then recheck both halves.
      if (end - start > 32 && Math.min(split - start, end - split) < (end - start) / 8) {
        split = Math.floor((start + end) / 2);
      }
      keep.add(split);
      stack.push([start, split], [split, end]);
    }
  }
  return samples.filter((_, i) => keep.has(i));
}

export function motionClip(model, frames, fps, tolerance = 1, defaults = {}) {
  checkFrames(frames);
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(tolerance)) throw new Error('关键帧参数无效。');
  fps = clamp(Math.round(fps), 1, 60);
  const start = frames[0].time, span = frames.at(-1).time - start;
  if (span > 60 + 1e-8) throw new Error('关键帧动作最长 60 秒，请先截取片段。');
  const end = Math.max(1, Math.round(span * fps));
  const grid = new Map();
  for (const [index, state] of frames.entries()) {
    const frame = index === 0 ? 0 : index === frames.length - 1 ? end : Math.round((state.time - start) * fps);
    const old = grid.get(frame);
    if (old && index !== frames.length - 1 && Math.abs(old.time - start - frame / fps) <= Math.abs(state.time - start - frame / fps)) continue;
    grid.set(frame, { ...state, frame, actorRotation: state.actorRotation ?? zero, jointOffsets: state.jointOffsets ?? {},
      fingerRotations: state.fingerRotations ?? {}, position: state.position ?? zero });
  }
  const camera = { position: [0, 1, 4], target: [0, 1, 0], fov: 34, roll: 0, fisheye: 0,
    depthOfField: false, aperture: 4, focusDistance: 4, ...defaults.camera };
  const lighting = defaults.lighting ?? normalizePoseLighting();
  const keys = simplify([...grid.values()], tolerance).map(state => poseKey({
    ...state, model, camera: { ...camera, ...state.camera }, lighting: state.lighting ?? lighting,
  }, state.frame));
  return { model, fps, duration: end / fps, frame: 0, keys };
}
