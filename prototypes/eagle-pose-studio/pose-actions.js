import { solveTwoBone } from './pose-ik.js';

// Curl is measured in degrees toward the palm, from the first joint to the fingertip.
// Positive splay moves a finger away from the middle finger, or toward the thumb for the middle finger.
const finger = (curl, splay = 0) => ({ curl, splay });
const folded = () => finger([72, 82, 53]);
const heartHand = () => ({
  thumb: finger([39, 0, 0], 11), index: finger([32, 22, 19], -1),
  middle: finger([30, 34, 18]), ring: finger([34, 41, 26]), pinky: finger([43, 47, 28]),
});

// Each cue includes the palm normal and the middle-finger direction, in world
// space, plus the individual phalanges. Resting hands have a gentle pinky lead.
const relaxedHand = {
  thumb: finger([6, 10, 7], 7), index: finger([7, 12, 6]), middle: finger([10, 16, 9]),
  ring: finger([13, 21, 10]), pinky: finger([16, 24, 12], 4),
};
const openHand = {
  thumb: finger([5, 7, 6], 19), index: finger([4, 4, 2], 7), middle: finger([2, 4, 3]),
  ring: finger([4, 6, 4], 5), pinky: finger([6, 9, 5], 12),
};
const runningHand = {
  thumb: finger([25, 23, 20], -2), index: finger([37, 50, 26]), middle: finger([43, 54, 29]),
  ring: finger([48, 58, 31]), pinky: finger([53, 57, 34]),
};

function handPair(left, right) {
  const [leftHand, leftPalm, leftFingers] = left;
  const [rightHand, rightPalm, rightFingers] = right;
  return {
    handGesture: { left: leftHand, right: rightHand },
    wrists: {
      left: { palm: leftPalm, fingers: leftFingers },
      right: { palm: rightPalm, fingers: rightFingers },
    } };
}

function cue(label, group, left, right, duration) {
  return { label, group, featured: true, ...(duration && { duration }), ...handPair(left, right) };
}

// Camera yaw/elevation and shoulder rotations are degrees. Offsets are in
// units of the character's leg length and do not depend on camera distance.
function portrait(label, camera, frameHeight, facing, shift, left, right, shoulderAngles) {
  return { label, group: 'portrait', adultOnly: true, camera, frameHeight, facing, shift,
    ...(shoulderAngles && { shoulderAngles }), ...handPair(left, right) };
}

export const ACTION_PRESETS = {
  'open-arms': cue('张臂迎接', 'pose',
    [openHand, [-.36, .53, .82], [.90, .04, .42]],
    [openHand, [.25, .45, .86], [-.89, -.18, .39]]),
  'reach-sky': cue('向上伸展', 'pose',
    [openHand, [-.6, .20, .78], [.28, .96, .04]],
    [openHand, [.60, .20, .78], [-.32, .94, .06]]),
  skater: { freeAnkle: 'left', ...cue('滑步平衡', 'pose',
    [relaxedHand, [-.04, -1, .1], [.92, -.22, -.40]],
    [openHand, [.07, -.92, .38], [-.70, -.17, .71]]) },
  'high-knee': cue('高抬腿', 'pose',
    [runningHand, [-1, .05, .02], [.02, -.90, -.43]],
    [runningHand, [.98, .03, .18], [-.1, .77, .63]]),
  'sprint-start': { freeAnkle: 'left', ...cue('起跑预备', 'pose',
    [runningHand, [-.97, .18, .22], [-.07, .52, .85]],
    [runningHand, [.98, 0, 0], [-.1, -.86, -.5]]) },
  squat: cue('屈膝深蹲', 'pose',
    [relaxedHand, [-.16, -.98, .01], [-.08, .05, 1]],
    [relaxedHand, [.16, -.98, .01], [.08, .05, 1]]),
  'point-way': cue('指向远方', 'gesture',
    [{ ...runningHand, index: finger([0, 0, 0], 2) }, [-.13, -.83, .58], [.91, .24, .33]],
    [relaxedHand, [1, -.06, .13], [-.04, -.98, .18]]),
  present: cue('掌心介绍', 'gesture',
    [relaxedHand, [-.98, .13, .13], [.13, -.99, .03]],
    [openHand, [.12, .98, -.08], [-.74, .18, .65]]),
  'idle-bow': cue('鞠躬致意', 'idle',
    [relaxedHand, [-.96, -.06, -.25], [.01, -.99, .08]],
    [relaxedHand, [.96, -.06, -.25], [-.01, -.99, .08]], 3.2),
  'idle-groove': cue('节奏律动', 'idle',
    [runningHand, [-.92, .11, .33], [.09, .80, .58]],
    [runningHand, [.92, .11, .33], [-.09, .80, .58]], 3.6),
  relaxed: { label: '放松站姿', group: 'pose' },
  'hands-on-hips': {
    label: '双手叉腰', group: 'pose',
    handGesture: { left: relaxedHand, right: relaxedHand },
    wrists: {
      left: { palm: [-.88, -.09, -.47], fingers: [-.36, -.80, .51] },
      right: { palm: [.88, -.09, -.47], fingers: [.36, -.80, .51] },
    },
  },
  seated: {
    label: '坐姿', group: 'pose',
    handGesture: { left: relaxedHand, right: relaxedHand },
    wrists: {
      left: { palm: [-.4, -.91, -.08], fingers: [-.21, -.08, .98] },
      right: { palm: [.4, -.91, -.08], fingers: [.21, -.08, .98] },
    },
  },
  lunge: {
    label: '弓步', group: 'pose',
    handGesture: { left: runningHand, right: runningHand },
    wrists: {
      left: { palm: [-.98, .02, .09], fingers: [.08, .52, .86] },
      right: { palm: [.96, .11, .24], fingers: [.04, -.99, .08] },
    },
  },
  'finger-heart': {
    label: '单手比心', group: 'gesture',
    handGesture: { right: {
      thumb: finger([-1, -1, -5], -28), index: finger([69, -7, -5], 26),
      middle: folded(), ring: folded(), pinky: folded(),
    } },
    wrists: { right: { palm: [.707, .139, .692], fingers: [-.347, .86, .262] } },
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
      left: { palm: [-.614, -.76, .209], fingers: [-.467, .569, .676] },
      right: { palm: [.614, -.76, .209], fingers: [.467, .569, .676] },
    },
  },
  'thumbs-up': {
    label: '点赞', group: 'gesture',
    handGesture: { right: {
      thumb: finger([-8, -8, 0], 24), index: finger([81,68,53], 7), middle: folded(), ring: folded(), pinky: folded(),
    } },
    wrists: { right: { palm: [.736, .058, .672], fingers: [-.598, .435, .672] } },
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

  'portrait-tuck': portrait('轻撩鬓发', [-25, 5], 1.12, [-.28, .04, 1], [.089, -.028, -.02],
    [relaxedHand, [-.94, -.06, -.32], [-.10, -.96, .18]],
    [{ ...openHand, thumb: finger([12, 18, 7], 12), index: finger([8, 7, 5], 4),
      ring: finger([13, 17, 8], 6), pinky: finger([21, 19, 13], 12) }, [.8, -.57, -.22], [.56, .83, -.14]]),
  'portrait-glance': portrait('侧身回眸', [110, 6], 1.16, [2.05, -.23, 1], [-.09, -.04, .02],
    [relaxedHand, [-.96, -.08, .12], [-.04, -.98, -.15]],
    [relaxedHand, [.85, -.16, -.52], [.43, -.79, .46]], [0, 13, -3]),
  'portrait-beckon': portrait('指尖轻招', [-19, 3], 1.08, [-.32, -.19, 1], [.079, -.032, -.01],
    [relaxedHand, [-.91, -.09, -.42], [-.37, -.78, .43]],
    [{ thumb: finger([32, 24, 17], 2), index: finger([15, 54, 33], 9), middle: finger([53, 72, 47]),
      ring: finger([63, 78, 54]), pinky: finger([70, 79, 48], 4) }, [.86, .208, -.40], [.085, .88, .48]]),
  'portrait-hush': portrait('掩唇浅笑', [8, 5], .83, [.20, -.08, 1], [-.084, -.023, -.012],
    [{ thumb: finger([17, 23, 15], 5), index: finger([11, 7, 5], 4), middle: finger([12, 9, 6]),
      ring: finger([16, 13, 9], 5), pinky: finger([20, 19, 11], 11) }, [-.21, .05, -.97], [-.87, .445, .116]],
    [relaxedHand, [.94, .11, .28], [.04, -.98, -.14]]),
  'portrait-lean': portrait('倾身近镜', [-12, 12], 1.26, [-.22, .62, 1], [.035, -.076, -.152],
    [relaxedHand, [-.42, -.02, -.91], [-.19, -.95, .13]],
    [{ ...relaxedHand, index: finger([2, 8, 4], 6) }, [.50, -.13, -.86], [.26, -.94, .08]]),
  'portrait-sway': portrait('侧倚凝望', [32, 3], 1.4, [.58, .04, 1], [.14, -.038, .008],
    [relaxedHand, [-.87, -.14, -.5], [-.36, -.81, .43]],
    [openHand, [.68, -.62, .35], [-.49, -.84, -.16]], [0, -7, 2]),
};

// Only the two known adult mannequins opt into the studio portrait set.
export function canUseAction(id, modelId) {
  if (typeof id !== 'string' || !Object.hasOwn(ACTION_PRESETS, id)) return false;
  return !ACTION_PRESETS[id].adultOnly || ['modular-female', 'modular-petite', 'modular-male'].includes(modelId);
}

const sides = ['left', 'right'];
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

// Stance changes are fractions of measured leg length. Upper-body poses are
// independent of leg-length edits, including stretches and the two loops.
function legLength(p) {
  return ((p.leftHip[1] - p.leftAnkle[1]) + (p.rightHip[1] - p.rightAnkle[1])) / 2;
}

function featuredOffset(id, p, turn) {
  const span = legLength(p);
  const support = p.rightAnkle[0] - p.pelvis[0];
  switch (id) {
    case 'skater': return [.73 * support, -.14 * span, .06 * span];
    case 'high-knee': return [.83 * support, -.05 * span, .025 * span];
    case 'sprint-start': return [0, -.28 * span, .075 * span];
    case 'squat': return [0, -.35 * span, -.275 * span];
    case 'open-arms': return [.03 * span, -.032 * span, .012 * span];
    case 'idle-groove': return [.095 * span * Math.sin(turn), -span * (.069 + .041 * Math.cos(turn*2)), 0];
    default: return [0, 0, 0];
  }
}

export function actionRootOffset(id, neutral, time = 0, modelId) {
  if (!canUseAction(id, modelId)) return [0, 0, 0];
  const preset = ACTION_PRESETS[id];
  if (preset.shift) return preset.shift.map(value => value * legLength(neutral));
  if (preset.featured) return featuredOffset(id, neutral, phase(id, time));
  let motion = [0, 0, 0];
  if (id === 'seated') return [0, -.48 * legLength(neutral), 0];
  if (id === 'lunge') return [0, -.255 * legLength(neutral), .035 * legLength(neutral)];
  if (id === 'idle-shift') {
    const shift = Math.sin(phase(id, time));
    motion = [.072 * shift, -.034 * shift ** 2, 0];
  }
  return motion.map(value => value * bodyScale(neutral));
}

export function actionHeadFacing(id, time = 0, modelId) {
  if (!canUseAction(id, modelId)) return null;
  if (ACTION_PRESETS[id].facing) return ACTION_PRESETS[id].facing.slice();
  const turn = phase(id, time);
  switch (id) {
    case 'open-arms': return [.12, .08, 1];
    case 'reach-sky': return [-.11, .27, 1];
    case 'skater': return [-.52, .16, 1];
    case 'sprint-start': return [-.10, .24, 1];
    case 'squat': return [0, .37, 1];
    case 'point-way': return [.99, .17, 1];
    case 'present': return [-.51, .06, 1];
    case 'idle-groove': return [-.33 * Math.sin(turn + .38), .08 * Math.cos(2*turn), 1];
  }
  if (id !== 'idle-look' && id !== 'wave') return null;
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

function aimLeg(points, side, stance, rootOffset, scale, outward = 0, pitch = 0) {
  const root = points[`${side}Hip`];
  const knee = points[`${side}Knee`];
  const ankle = points[`${side}Ankle`];
  const toe = points[`${side}Toe`];
  const target = offset(offset(ankle, stance, scale), rootOffset, -1);
  // Keep the target plane independent of the knee's bend in the rest pose.
  // A knee-relative pole can become collinear with the ankle in a seated pose.
  const solved = solveTwoBone({ root, middle: knee, end: ankle, target, pole: offset(root, [outward, 0, .55], scale) });
  points[`${side}Knee`] = solved.middle;
  points[`${side}Ankle`] = solved.end;
  if (toe) {
    const [x,y,z] = offset(toe, ankle, -1);
    const c = Math.cos(pitch), s = Math.sin(pitch);
    points[`${side}Toe`] = offset(solved.end, [x, y*c - z*s, y*s + z*c]);
  }
}

function shiftArm(points, side, displacement) {
  for (const joint of ['Shoulder', 'Elbow', 'Wrist']) {
    const key = side + joint;
    points[key] = offset(points[key], displacement);
  }
}

// Rotate the upper body about the lumbar joint, keeping the pelvis and leg
// roots independent. No component-wise scaling or bone stretching.
function tilt(p, side, pitch) {
  const pivot = p.spine;
  const cx = Math.cos(pitch), sx = Math.sin(pitch);
  const cz = Math.cos(side), sz = Math.sin(side);
  for (const key of ['chest', 'neck', 'head', 'shoulderCenter', 'leftShoulder', 'rightShoulder',
    'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist']) {
    if (!p[key]) continue;
    const [x, y, z] = offset(p[key], pivot, -1);
    const up = y * cx - z * sx;
    p[key] = offset(pivot, [x * cz + up * sz, up * cz - x * sz, z * cx + y * sx]);
  }
}

export function actionTargets(id, neutral, time = 0, modelId) {
  const p = Object.fromEntries(Object.entries(neutral).map(([key, point]) => [key, point.slice()]));
  if (!canUseAction(id, modelId)) return p;
  const turn = phase(id, time);
  const rootOffset = actionRootOffset(id, neutral, time, modelId);
  const scale = bodyScale(neutral);
  const span = legLength(p);
  // Shoulder-relative wrist reaches use the actual length of each arm. The
  // second vector is an elbow pole, not another absolute joint position.
  function reach(side) {
    const shoulder = p[side+'Shoulder'];
    const elbow = p[side+'Elbow'];
    const distance = point => Math.hypot(...offset(point, elbow, -1));
    return distance(shoulder) + distance(p[side+'Wrist']);
  }
  const left = (wrist, pole) => aimArm(p, 'left', p.leftShoulder, wrist, pole, reach('left'));
  const right = (wrist, pole) => aimArm(p, 'right', p.rightShoulder, wrist, pole, reach('right'));
  const leg = (side, stance, outward = 0, pitch = 0) => aimLeg(p, side, stance, rootOffset, span, outward, pitch);
  switch (id) {
    case 'open-arms':
      tilt(p, -.045, -.038);
      left([.84, .10, .43], [.62, -.17, -.13]);
      right([-.84, -.18, .39], [-.60, -.32, -.18]);
      leg('left', [.024, 0, .18], .04);
      leg('right', [0, 0, -.09], -.05);
      break;
    case 'reach-sky':
      tilt(p, .074, -.065);
      left([.37, .89, .14], [.45, .48, -.2]);
      right([-.44, .87, .12], [-.46, .47, -.21]);
      break;
    case 'skater':
      tilt(p, -.22, .36);
      left([.82, -.24, -.44], [.54, -.11, -.18]);
      right([-.69, -.13, .62], [-.58, -.26, -.11]);
      leg('left', [.17, .30, -.53], .16, .88);
      leg('right', [0, 0, 0], -.09);
      break;
    case 'high-knee':
      tilt(p, -.087, .06);
      left([.21, -.76, -.39], [.25, -.09, -.58]);
      right([-.055, -.10, .615], [-.34, -.54, .08]);
      // Lift the ankle with the hip, so the shin remains upright even on a wide stance.
      leg('left', [(p.leftHip[0] - p.leftAnkle[0] + rootOffset[0])/span + .06, .438, .45], .064);
      leg('right', [0, 0, 0]);
      break;
    case 'sprint-start': {
      tilt(p, -.06, .49);
      left([.036, -.19, .67], [.24, -.56, .058]);
      right([-.26, -.29, -.77], [-.27, .25, -.55]);
      const pitch = .66;
      const toe = p.leftToe ? offset(p.leftToe, p.leftAnkle, -1) : [0, -.065*span, .15*span];
      // Roll onto the forefoot, allowing for the toes past the ball joint.
      const rise = 1.48 * toe[2] * Math.sin(pitch) + toe[1] * (1 - Math.cos(pitch));
      leg('left', [.01, rise/span, -.66], .035, pitch);
      leg('right', [-.025, 0, .47], -.034);
      break;
    }
    case 'squat':
      tilt(p, 0, .48);
      left([.05, -.054, .973], [.36, -.25, .43]);
      right([-.05, -.054, .973], [-.36, -.25, .43]);
      leg('left', [.069, 0, 0], .186);
      leg('right', [-.069, 0, 0], -.186);
      break;
    case 'point-way':
      tilt(p, .072, .018);
      left([.886, .22, .388], [.56, -.07, .055]);
      right([-.245, -.93, .13], [-.36, -.45, -.28]);
      break;
    case 'present':
      tilt(p, .048, -.02);
      left([.245, -.94, .14], [.23, -.47, -.22]);
      right([-.585, -.30, .47], [-.13, -.52, -.08]);
      break;
    case 'idle-bow': {
      const bow = (1 - Math.cos(turn)) / 2;
      tilt(p, 0, .47 * bow);
      const forward = .12 - .10 * bow;
      left([.205, -.949, forward], [.29, -.5, -.2]);
      right([-.205, -.949, forward], [-.29, -.5, -.2]);
      break;
    }
    case 'idle-groove': {
      const sway = Math.sin(turn);
      const lift = .17 * Math.sin(turn - .5);
      tilt(p, -.128 * sway, .052 + .042 * Math.cos(2*turn));
      left([.315, -.13 + lift, .52], [.40, -.5, .03]);
      right([-.315, -.13 - lift, .52], [-.40, -.5, .03]);
      leg('left', [0, 0, 0], .044);
      leg('right', [0, 0, 0], -.044);
      break;
    }
    case 'portrait-tuck':
      tilt(p, -.123, -.037);
      aimArm(p, 'right', p.head, [-.354, -.057, .08], [-.52, -.15, .12], reach('right'));
      left([.26, -.927, .15], [.29, -.50, -.15]);
      leg('left', [-.04, 0, -.052], .04);
      leg('right', [.15, 0, .148], -.026);
      break;
    case 'portrait-glance':
      tilt(p, .112, .054);
      left([.15, -.91, -.29], [.33, -.49, -.25]);
      aimArm(p, 'right', p.rightHip, [-.237, .28, .025], [-.57, -.37, -.19], reach('right'));
      leg('left', [-.12, 0, .235], .046);
      leg('right', [.05, 0, -.111], -.028);
      break;
    case 'portrait-beckon':
      tilt(p, -.084, .05);
      aimArm(p, 'left', p.leftHip, [.17, .34, .108], [.63, -.29, -.19], reach('left'));
      right([-.265, .005, .68], [-.31, -.54, .03]);
      leg('left', [-.05, 0, -.112], .05);
      leg('right', [.17, 0, .211], -.015);
      break;
    case 'portrait-hush':
      tilt(p, .12, .068);
      aimArm(p, 'left', p.head, [.268, -.21, .328], [.344, -.53, .23], reach('left'));
      right([-.25, -.935, -.095], [-.32, -.49, -.14]);
      leg('left', [-.18, 0, .173], .024);
      leg('right', [.045, 0, -.058], -.04);
      break;
    case 'portrait-lean':
      tilt(p, -.094, .39);
      aimArm(p, 'left', p.leftHip, [.159, .012, .37], [.41, -.55, -.11], reach('left'));
      aimArm(p, 'right', p.rightHip, [-.184, .058, .547], [-.39, -.58, -.14], reach('right'));
      leg('left', [-.035, 0, -.088], .075);
      leg('right', [.071, 0, .115], -.019);
      break;
    case 'portrait-sway':
      tilt(p, -.197, -.05);
      aimArm(p, 'left', p.leftHip, [.227, .32, .062], [.63, -.29, -.21], reach('left'));
      right([-.62, -.73, .194], [-.48, -.47, -.13]);
      leg('left', [-.023, 0, .064], .038);
      leg('right', [.098, 0, -.136], -.089);
      break;
    case 'relaxed':
      tilt(p, .04, -.012);
      left([.24, -.936, .14], [.27, -.53, -.16]);
      right([-.25, -.951, .075], [-.23, -.52, -.17]);
      break;
    case 'hands-on-hips':
      for (const [side, sign] of [['left', 1], ['right', -1]]) {
        aimArm(p, side, p[side+'Hip'], [.221*sign, .26, .057], [.59*sign, -.38, -.13], reach(side));
      }
      break;
    case 'seated':
      tilt(p, 0, .13);
      for (const [side, sign] of [['left', 1], ['right', -1]]) {
        const hip = p[side+'Hip'];
        const align = (hip[0] - p[side+'Ankle'][0]) / span;
        leg(side, [align + .053*sign, 0, .485], .063*sign);
        // Hands rest just above the thighs, even when only leg length is edited.
        const armSpan = reach(side);
        aimArm(p, side, hip, [.13*sign, .235, .50], [.19*sign, -.43, -.07], armSpan);
      }
      break;
    case 'lunge':
      tilt(p, .045, .095);
      leg('left', [.038, 0, .53], .096);
      leg('right', [-.014, 0, -.606], -.035);
      left([.18, -.21, .63], [.30, -.49, -.02]);
      right([-.31, -.86, -.23], [-.31, -.37, -.33]);
      break;
    case 'finger-heart':
      right([-.185, .055, .49], [-.27, -.55, .023]);
      break;
    case 'peace':
      right([-.388, .235, .345], [-.56, -.32, -.04]);
      break;
    case 'two-hand-heart': {
      // Use the shoulder midpoint to avoid assuming the rig origin lies on
      // the body's centreline. Hand separation follows arm size, not leg length.
      const center = p.leftShoulder.map((n,i) => (n + p.rightShoulder[i])/2);
      for (const [side, sign] of [['left', 1], ['right', -1]]) {
        aimArm(p, side, center, [.233*sign, -.17, .618], [.52*sign, -.45, .025], reach(side));
      }
      break;
    }
    case 'thumbs-up':
      right([-.126, -.175, .666], [-.51, -.48, .12]);
      break;
    case 'wave':
      right([-.47 - .156 * Math.sin(turn), .291 + .043 * Math.cos(turn), .231], [-.64, -.25, -.053]);
      break;
    case 'idle-breath': {
      const breath = (1 - Math.cos(turn)) / 2;
      tilt(p, 0, .028 * breath);
      p.chest = offset(p.chest, [0, .007 * breath, .005 * breath], scale);
      for (const [side, sign] of [['left', 1], ['right', -1]]) {
        shiftArm(p, side, [.005 * breath * sign * scale, .008 * breath * scale, 0]);
      }
      break;
    }
    case 'idle-look':
      tilt(p, .019 * Math.sin(turn), 0);
      p.head = offset(p.head, [.012 * Math.sin(turn), 0, 0], scale);
      break;
    case 'idle-shift':
      tilt(p, -.11 * Math.sin(turn), 0);
      for (const side of sides) leg(side, [0, 0, 0]);
      break;
  }
  return p;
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
  return previous.chestMotion.map((value, axis) =>
    value + (next.chestMotion[axis] - value) * fraction);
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
  // Two legacy torso tracks or one three-dimensional attachment track per side.
  const current = chestSignalAt(frames, time);
  const response = current.map(() => 0);
  for (const [index, weight] of chestImpulse.entries()) {
    const past = chestSignalAt(frames, time - (index + .5) * chestResponseStep);
    for (let i = 0; i < current.length; i++) response[i] += (past[i] - current[i]) * weight;
  }
  const scale = chestImpulseSum * chestLimit;
  const shift = response.map(n => chestLimit * Math.tanh(n / scale));
  if (shift.length === 6) return { left: shift.slice(0,3), right: shift.slice(3) };
  return { vertical: shift[0], forward: shift[1] };
}
