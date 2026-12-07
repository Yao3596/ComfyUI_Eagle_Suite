import { solveTwoBone } from './pose-ik.js';

// Curl is measured in degrees toward the palm, from the first joint to the fingertip.
// Positive splay moves a finger away from the middle finger, or toward the thumb for the middle finger.
const finger = (curl, splay = 0) => ({ curl, splay });
const folded = () => finger([72, 82, 53]);
const heartHand = () => ({
  thumb: finger([40, 6, 21], 17), index: finger([40, 10, 7], -3),
  middle: finger([39, 44, 22]), ring: finger([49, 49, 26]), pinky: finger([59, 52, 26]),
});

export const ACTION_PRESETS = {
  relaxed: { label: '放松站姿', group: 'pose' },
  'hands-on-hips': { label: '双手叉腰', group: 'pose' },
  seated: { label: '坐姿', group: 'pose' },
  lunge: { label: '弓步', group: 'pose' },
  'finger-heart': {
    label: '单手比心', group: 'gesture',
    handGesture: { right: {
      thumb: finger([0, 8, 0], -20), index: finger([53, 36, 27], 19),
      middle: folded(), ring: folded(), pinky: folded(),
    } },
    wrists: { right: { palm: [.633, -.117, .765], fingers: [.242, .969, -.052] } },
  },
  peace: {
    label: '剪刀手', group: 'gesture',
    handGesture: { right: {
      thumb: finger([36, 38, 12], -9), index: finger([4, 3, 2], 15),
      middle: finger([5, 4, 2], -11), ring: folded(), pinky: folded(),
    } },
    wrists: { right: { palm: [.14, .04, 1], fingers: [-.24, 1, -.02] } },
  },
  'two-hand-heart': {
    label: '双手比心', group: 'gesture',
    handGesture: { left: heartHand(), right: heartHand() },
    wrists: {
      left: { palm: [-.598, -.769, .224], fingers: [-.503, .578, .643] },
      right: { palm: [.598, -.769, .224], fingers: [.503, .578, .643] },
    },
  },
  'thumbs-up': {
    label: '点赞', group: 'gesture',
    handGesture: { right: {
      thumb: finger([0, 0, 20], 41), index: folded(), middle: folded(), ring: folded(), pinky: folded(),
    } },
    wrists: { right: { palm: [.704, .003, .710], fingers: [-.637, .446, .629] } },
  },
  wave: {
    label: '挥手', group: 'gesture', duration: 2.4,
    handGesture: { right: {
      thumb: finger([8, 11, 8], 17), index: finger([5, 4, 3], 9), middle: finger([3, 3, 2]),
      ring: finger([6, 5, 2], 6), pinky: finger([9, 8, 4], 12),
    } },
    wrists: { right: { palm: [.12, .02, 1], fingers: [-.14, 1, -.02] } },
  },
  'idle-breath': { label: '自然呼吸', group: 'idle', duration: 4.8 },
  'idle-look': { label: '左右环顾', group: 'idle', duration: 6.0 },
  'idle-shift': { label: '重心切换', group: 'idle', duration: 5.2 },
};

const sides = ['left', 'right'];
const torso = ['spine', 'chest', 'neck', 'head'];
const referenceSpan = 1.57;

function bodyScale(neutral) {
  const ankles = Math.min(neutral.leftAnkle[1], neutral.rightAnkle[1]);
  return Math.max(.1, (neutral.head[1] - ankles) / referenceSpan);
}

function phase(id, time) {
  const duration = ACTION_PRESETS[id]?.duration;
  return duration && Number.isFinite(time) ? (time % duration) * 2 * Math.PI / duration : 0;
}

function offset(point, displacement, scale = 1) {
  return point.map((value, index) => value + displacement[index] * scale);
}

export function actionRootOffset(id, neutral, time = 0) {
  let motion = [0, 0, 0];
  if (id === 'seated') motion = [0, -.44, 0];
  if (id === 'lunge') motion = [0, -.20, .025];
  if (id === 'idle-shift') {
    const shift = Math.sin(phase(id, time));
    motion = [.072 * shift, -.034 * shift ** 2, 0];
  }
  return motion.map(value => value * bodyScale(neutral));
}

export function actionHeadFacing(id, time = 0) {
  if (id !== 'idle-look' && id !== 'wave') return null;
  const turn = phase(id, time);
  const yaw = (id === 'idle-look' ? .43 : .12) * Math.sin(turn);
  const pitch = (id === 'idle-look' ? .065 : .035) * Math.sin(turn * 2);
  return [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
}

function aimArm(points, side, anchor, wrist, elbow, scale) {
  const root = points[`${side}Shoulder`];
  const solved = solveTwoBone({
    root, middle: points[`${side}Elbow`], end: points[`${side}Wrist`],
    target: offset(anchor, wrist, scale), pole: offset(root, elbow, scale),
  });
  points[`${side}Elbow`] = solved.middle;
  points[`${side}Wrist`] = solved.end;
}

function aimLeg(points, side, stance, rootOffset, scale) {
  const root = points[`${side}Hip`];
  const knee = points[`${side}Knee`];
  const ankle = points[`${side}Ankle`];
  const toe = points[`${side}Toe`];
  const target = offset(offset(ankle, stance, scale), rootOffset, -1);
  const solved = solveTwoBone({ root, middle: knee, end: ankle, target, pole: offset(knee, [0, 0, .55], scale) });
  points[`${side}Knee`] = solved.middle;
  points[`${side}Ankle`] = solved.end;
  if (toe) points[`${side}Toe`] = offset(solved.end, toe.map((value, index) => value - ankle[index]));
}

function shiftArm(points, side, displacement) {
  for (const joint of ['Shoulder', 'Elbow', 'Wrist']) {
    const key = side + joint;
    points[key] = offset(points[key], displacement);
  }
}

function leanTorso(points, sideways, forward) {
  for (const key of torso) {
    const rise = points[key][1] - points.pelvis[1];
    points[key] = offset(points[key], [sideways * rise, 0, forward * rise]);
  }
  for (const side of sides) {
    const rise = points[`${side}Shoulder`][1] - points.pelvis[1];
    shiftArm(points, side, [sideways * rise, 0, forward * rise]);
  }
}

export function actionTargets(id, neutral, time = 0) {
  const points = Object.fromEntries(Object.entries(neutral).map(([key, point]) => [key, point.slice()]));
  if (!Object.hasOwn(ACTION_PRESETS, id)) return points;
  const scale = bodyScale(neutral);
  const turn = phase(id, time);
  const hips = points.pelvis;
  const chest = points.chest;
  const shoulder = points.rightShoulder;
  const rootOffset = actionRootOffset(id, neutral, time);
  switch (id) {
    case 'relaxed':
      leanTorso(points, .04, -.012);
      aimArm(points, 'left', points.leftShoulder, [.073, -.49, .062], [.14, -.26, -.033], scale);
      aimArm(points, 'right', shoulder, [-.082, -.51, .03], [-.15, -.25, -.024], scale);
      break;
    case 'hands-on-hips':
      for (const [side, sign] of [['left', 1], ['right', -1]]) {
        aimArm(points, side, points[`${side}Hip`], [.078 * sign, .127, .043], [.32 * sign, -.17, -.063], scale);
      }
      break;
    case 'seated':
      leanTorso(points, 0, .12);
      for (const [side, sign] of [['left', 1], ['right', -1]]) {
        aimLeg(points, side, [.036 * sign, 0, .425], rootOffset, scale);
        aimArm(points, side, hips, [.18 * sign, .115, .327], [.06 * sign, -.27, .03], scale);
      }
      break;
    case 'lunge':
      leanTorso(points, .045, .095);
      aimLeg(points, 'left', [.085, 0, .505], rootOffset, scale);
      aimLeg(points, 'right', [-.057, 0, -.451], rootOffset, scale);
      aimArm(points, 'left', chest, [.30, .017, .283], [.135, -.29, -.07], scale);
      aimArm(points, 'right', shoulder, [-.172, -.46, -.153], [-.192, -.269, -.074], scale);
      break;
    case 'finger-heart':
      aimArm(points, 'right', chest, [-.215, .085, .24], [-.29, -.20, -.027], scale);
      break;
    case 'peace':
      aimArm(points, 'right', shoulder, [-.199, .137, .145], [-.34, -.14, -.028], scale);
      break;
    case 'two-hand-heart':
      for (const [side, sign] of [['left', 1], ['right', -1]]) {
        aimArm(points, side, chest, [.123 * sign, .070, .308], [.274 * sign, -.201, .022], scale);
      }
      break;
    case 'thumbs-up':
      aimArm(points, 'right', shoulder, [-.057, -.08, .328], [-.26, -.23, .065], scale);
      break;
    case 'wave':
      aimArm(points, 'right', shoulder, [-.238 - .089 * Math.sin(turn), .152 + .023 * Math.cos(turn), .109], [-.34, -.14, -.022], scale);
      break;
    case 'idle-breath': {
      const breath = (1 - Math.cos(turn)) / 2;
      leanTorso(points, 0, .028 * breath);
      points.chest = offset(points.chest, [0, .007 * breath, .005 * breath], scale);
      for (const [side, sign] of [['left', 1], ['right', -1]]) {
        shiftArm(points, side, [.005 * breath * sign * scale, .008 * breath * scale, 0]);
      }
      break;
    }
    case 'idle-look':
      leanTorso(points, .019 * Math.sin(turn), 0);
      points.head = offset(points.head, [.012 * Math.sin(turn), 0, 0], scale);
      break;
    case 'idle-shift':
      leanTorso(points, -.11 * Math.sin(turn), 0);
      for (const side of sides) aimLeg(points, side, [0, 0, 0], rootOffset, scale);
      break;
  }
  return points;
}

const chestResponseStep = 1 / 120;
const chestLimit = .025;
const chestImpulse = Array.from({ length: 96 }, (_, index) => {
  // The positive lobe follows motion with a delay. The decaying tail allows a small rebound.
  const delay = (index + .5) * chestResponseStep;
  const naturalFrequency = 14;
  const dampingRatio = .55;
  const dampedFrequency = naturalFrequency * Math.sqrt(1 - dampingRatio ** 2);
  return Math.exp(-naturalFrequency * dampingRatio * delay) * Math.sin(dampedFrequency * delay);
});
const chestImpulseSum = chestImpulse.reduce((sum, weight) => sum + weight, 0);

function chestSignalAt(frames, time) {
  let left = 0;
  let right = frames.length - 1;
  if (time <= frames[left].time) return frames[left].chestMotion;
  if (time >= frames[right].time) return frames[right].chestMotion;
  while (right - left > 1) {
    const mid = (left + right) >>> 1;
    if (frames[mid].time <= time) left = mid;
    else right = mid;
  }
  const previous = frames[left];
  const next = frames[right];
  const fraction = (time - previous.time) / (next.time - previous.time);
  const [y, z] = previous.chestMotion;
  return [y + (next.chestMotion[0] - y) * fraction, z + (next.chestMotion[1] - z) * fraction];
}

/**
 * Evaluate local mesh follow from chronological frame samples in meters.
 * The result depends only on the clip and time, so playback and scrubbing agree.
 */
export function chestMotionAt(frames, time) {
  if (frames.length < 2 || !Number.isFinite(time) || time <= frames[0].time
    || time >= frames.at(-1).time + chestImpulse.length * chestResponseStep) {
    return { vertical: 0, forward: 0 };
  }
  const [y, z] = chestSignalAt(frames, time);
  let responseY = 0;
  let responseZ = 0;
  for (const [index, weight] of chestImpulse.entries()) {
    const [pastY, pastZ] = chestSignalAt(frames, time - (index + .5) * chestResponseStep);
    responseY += (pastY - y) * weight;
    responseZ += (pastZ - z) * weight;
  }
  const scale = chestImpulseSum * chestLimit;
  return { vertical: chestLimit * Math.tanh(responseY / scale), forward: chestLimit * Math.tanh(responseZ / scale) };
}
