import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { TransformControls } from './vendor/TransformControls.js';
import { GLTFLoader } from './vendor/loaders/GLTFLoader.js';
import { collectLandmarks, drawOpenPose, footPoints, openPoseDocument } from './pose-landmarks.js';
import { constrainRootDisplacement, limitBendTarget, solveTwoBone } from './pose-ik.js';
import { createHumanModel, heightRange, legLengthRange, torsoWidthRange } from './human-model.js';
import { addForearmRoll, enableVolumeSkinning, createHandContact, posedFloor } from './pose-skinning.js';
import { ACTION_PRESETS, canUseAction, actionHeadFacing, actionRootOffset, actionTargets } from './pose-actions.js';
import { DEFAULT_POSE_IMAGE_SIZE, POSE_IMAGE_SIZE_RANGE, normalizePoseImageSize, poseLayouts } from './pose-format.js';
import { createModularBody, readModularBodySettings, createPowerBodyDeformer, splitPowerClothing,
  POWER_BODY_CONTROLS, POWER_MODEL_ID } from './modular-body.js';

export const DEFAULT_WHITE_BACKGROUND = '#4a5054';
// An editor control, not an extra anatomical joint in detection or OpenPose.
export const GROUND_PIVOT = Object.freeze({ id: 'groundPivot', label: '脚底中心（整体）' });

const labels = {
  pelvis: '骨盆', spine: '腰椎', chest: '胸椎', shoulderCenter: '肩带中心', neck: '颈部', head: '头部',
  leftShoulder: '左肩', leftElbow: '左肘', leftWrist: '左腕',
  rightShoulder: '右肩', rightElbow: '右肘', rightWrist: '右腕',
  leftHip: '左髋', leftKnee: '左膝', leftAnkle: '左踝', leftToe: '左脚尖', leftToeBend: '左脚趾根',
  rightHip: '右髋', rightKnee: '右膝', rightAnkle: '右踝', rightToe: '右脚尖', rightToeBend: '右脚趾根',
};
const rigDefinition = [
  ['pelvis', null, 'pelvis', [0, .95, 0], 'spine'],
  ['spine', 'pelvis', 'spine_01', [0, .10, 0], 'chest'],
  ['chest', 'spine', 'spine_03', [0, .32, 0], 'neck'],
  ['neck', 'chest', 'neck_01', [0, .19, 0], 'head'],
  ['head', 'neck', 'Head', [0, .11, 0]],
  ['leftShoulder', 'chest', 'upperarm_l', [.205, .12, 0], 'leftElbow'],
  ['leftElbow', 'leftShoulder', 'lowerarm_l', [.305, 0, 0], 'leftWrist'],
  ['leftWrist', 'leftElbow', 'hand_l', [.275, 0, 0]],
  ['rightShoulder', 'chest', 'upperarm_r', [-.205, .12, 0], 'rightElbow'],
  ['rightElbow', 'rightShoulder', 'lowerarm_r', [-.305, 0, 0], 'rightWrist'],
  ['rightWrist', 'rightElbow', 'hand_r', [-.275, 0, 0]],
  ['leftHip', 'pelvis', 'thigh_l', [.106, -.03, 0], 'leftKnee'],
  ['leftKnee', 'leftHip', 'calf_l', [0, -.435, .012], 'leftAnkle'],
  ['leftAnkle', 'leftKnee', 'foot_l', [0, -.397, -.012], 'leftToe'],
  ['leftToe', 'leftAnkle', 'ball_l', [0, -.052, .145]],
  ['rightHip', 'pelvis', 'thigh_r', [-.106, -.03, 0], 'rightKnee'],
  ['rightKnee', 'rightHip', 'calf_r', [0, -.435, .012], 'rightAnkle'],
  ['rightAnkle', 'rightKnee', 'foot_r', [0, -.397, -.012], 'rightToe'],
  ['rightToe', 'rightAnkle', 'ball_r', [0, -.052, .145]],
];
const toeBends = { leftToeBend: 'left', rightToeBend: 'right' };
export const JOINTS = rigDefinition.flatMap(([id, parent]) => {
  const joint = { id, parent: id.endsWith('Shoulder') ? 'shoulderCenter' : parent, label: labels[id] };
  const child = id === 'chest' ? 'shoulderCenter' : id.endsWith('Toe') ? `${id}Bend` : null;
  return child ? [joint, { id: child, parent: id, label: labels[child] }] : [joint];
});
const torsoMoveLimits = { spine: .08, chest: .08, shoulderCenter: .075, neck: .04 };
export const TORSO_MOVE_JOINTS = Object.freeze(Object.keys(torsoMoveLimits));
const coordinateOrder = ['x', 'y', 'z'];
const handDigits = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const digitLabels = ['拇指', '食指', '中指', '无名指', '小指'];
export const FINGER_JOINTS = ['left', 'right'].flatMap(side => handDigits.flatMap((digit, index) =>
  [1, 2, 3].map(segment => ({ id: `${digit}_0${segment}_${side[0]}`, side, segment,
    parent: `${side}Wrist`, digit, digitLabel: digitLabels[index], label: `${digitLabels[index]}第 ${segment} 节` }))));
const fingerById = new Map(FINGER_JOINTS.map(joint => [joint.id, joint]));
export const defaultBody = Object.freeze({ sex: 'female', height: 1, legLength: 1, weight: .5, muscle: .5, shoulders: .5, chest: .5, waist: .5, hips: .5,
  chestLift: .5, chestRoundness: .5, chestInward: .5, absDefinition: 0, muscleDefinition: 0 });
const defaultNavigation = { orbit: 2, pan: 2, zoom: 2 };
export const LIGHT_SLOTS = Object.freeze(['key', 'fill', 'rim']);
const lightColors = { key: '#fff4df', fill: '#dbeaff', rim: '#97e8e0' };
const lightMarkerColors = { key: '#ffc969', fill: '#8dbdff', rim: '#8ff1de' };
const lightTargets = new Set(['world', 'actor', ...JOINTS.map(joint => joint.id)]);
const lightCoordinates = value => value.map(n => THREE.MathUtils.clamp(n, -60, 60));
// Old workflows may name local figures that are absent from the public package.
const modularModels = {};
const retiredBuiltinModels = new Set(['modular-female', 'modular-male', 'modular-petite', 'sprout']);
const localModelCatalog = './assets/local-models/catalog.json';
const linkedMeshModel = 'linked-mesh';
const meshDigestPattern = /^[a-f0-9]{64}$/u;
// The adult pair uses the studio joint and finger names, with a lower-case head.
const modularBoneNames = { head: 'head' };
const chains = ['left', 'right'].flatMap(side => [
  { type: 'leg', side, joints: ['Hip', 'Knee', 'Ankle'].map(part => side + part), toe: side + 'Toe' },
  { type: 'arm', side, joints: ['Shoulder', 'Elbow', 'Wrist'].map(part => side + part) },
]);
const limited = (value, min, max, fallback) => Number.isFinite(value) ? THREE.MathUtils.clamp(value, min, max) : fallback;
const rotations = () => Object.fromEntries(JOINTS.map(({ id }) => [id, [0, 0, 0]]));
const round = value => Math.round(value * 1000) / 1000;
const vector = values => new THREE.Vector3().fromArray(values);
const world = object => object.getWorldPosition(new THREE.Vector3());
const degrees = radians => round(THREE.MathUtils.radToDeg(radians));
const wrap = number => {
  const angle = ((number % 360 + 540) % 360) - 180;
  return angle === -180 && number > 0 ? 180 : angle;
};
const triple = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

// Editing limits are measured in each model's neutral frame. A GLB's local
// X/Y/Z axes can differ on opposite sides, even for the same type of joint.
const turnAround = (axis, angle) => new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(angle));
function twistDegrees(q, axis) {
  const d = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  return Math.abs(d) < 1e-8 ? 0 : wrap(THREE.MathUtils.radToDeg(2 * Math.atan2(d, q.w)));
}
// High-flexibility dance posing. These are artistic envelopes, not clinical
// measurements. Use the pelvis and spine for the remainder of a split or arch.
const maxBend = chain => chain.type === 'leg' ? 165 : 155;

export function bindJointLimits(rig) {
  const limits = new Map(), bones = rig.bones;
  if (rig.staticMeshBounds) return limits;
  rig.root.updateMatrixWorld(true);
  const usable = v => v.lengthSq() > 1e-12 && Number.isFinite(v.lengthSq());
  const along = (from, to, fallback) => {
    const v = world(to).sub(world(from));
    return usable(v) ? v.normalize() : fallback.clone();
  };
  // Some imported skeletons have coincident joints or a straight limb parallel
  // to its desired bend. Keep an orthogonal frame even in those bind poses.
  const transverse = (normal, ...candidates) => {
    for (const axis of candidates) {
      const v = axis.clone().projectOnPlane(normal);
      if (usable(v)) return v.normalize();
    }
    const other = Math.abs(normal.y) < .9 ? new THREE.Vector3(0,1,0) : new THREE.Vector3(1,0,0);
    return other.projectOnPlane(normal).normalize();
  };
  const shoulders = along(bones.rightShoulder, bones.leftShoulder, new THREE.Vector3(1,0,0));
  const across = along(bones.rightHip, bones.leftHip, shoulders);
  const up = transverse(across, world(bones.neck).sub(world(bones.pelvis)), new THREE.Vector3(0,1,0));
  const forward = across.clone().cross(up).normalize();
  const down = up.clone().negate();
  const local = (id, axis) => axis.clone().applyQuaternion(bones[id].getWorldQuaternion(new THREE.Quaternion()).normalize().invert());
  const cone = (id, line, toward, bend, side, roll) => {
    const axis = line.clone().cross(transverse(line, toward, up, across)).normalize();
    const direction = local(id, line);
    limits.set(id, { axis: local(id, axis), sideAxis: local(id, line.clone().cross(axis)),
      direction, bend, side, roll });
  };
  for (const chain of chains) {
    const [first, middle, end] = chain.joints;
    const upper = along(bones[first], bones[middle], down), lower = along(bones[middle], bones[end], upper);
    const leg = chain.type === 'leg';
    const preferred = upper.clone().cross(transverse(upper, forward, up)).multiplyScalar(leg ? -1 : 1).normalize();
    const bendPlane = upper.clone().cross(lower);
    // Use the actual bend plane if the author supplied a pre-bent limb.
    const alignment = bendPlane.clone().normalize().dot(preferred);
    const hinge = Math.abs(alignment) > .72 && bendPlane.length() > .035
      ? bendPlane.clone().normalize().multiplyScalar(Math.sign(alignment)) : preferred;
    const initial = THREE.MathUtils.radToDeg(Math.atan2(bendPlane.dot(hinge), upper.dot(lower)));
    if (hinge.lengthSq() > .5) limits.set(middle, { axis: local(middle, hinge), initial,
      bend: [Math.min(0, -initial), THREE.MathUtils.clamp(maxBend(chain) - initial, 0, 179)] });
    const left = chain.side === 'left';
    // A T-pose requires more inward travel than the lowered-arm bind pose.
    const outward = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(upper.dot(across) * (left ? 1 : -1), 0, 1)));
    const side = leg ? [Math.min(0, -45 - outward), Math.max(0, 115 - outward)]
      : [Math.min(0, -55 - outward), 178 - outward];
    cone(first, upper, forward, leg ? [-55, 165] : [-85, 178],
      left ? [ -side[1], -side[0] ] : side, leg ? 80 : 115);
    if (leg) {
      const toe = chain.side + 'Toe';
      const foot = along(bones[end], bones[toe], forward);
      const hinge = up.clone().cross(transverse(up, foot, forward)).normalize();
      cone(end, foot, up, [-78, 42], left ? [-25, 35] : [-35, 25], 38);
      for (const id of [toe, toe + 'Bend']) if (bones[id]) {
        limits.set(id, { axis: local(id, hinge), bend: [-85, 55] });
      }
    } else {
      const wrist = bones[end];
      const finger = digit => wrist.getObjectByName(digit + '_01_' + chain.side[0]);
      const middleFinger = finger('middle'), index = finger('index'), pinky = finger('pinky');
      const line = middleFinger ? along(wrist, middleFinger, lower) : lower;
      const thumb = finger('thumb');
      const radial = transverse(line, index && pinky ? world(index).sub(world(pinky)) : new THREE.Vector3(),
        thumb ? world(thumb).sub(world(wrist)) : forward, forward, across);
      const palm = line.clone().cross(radial).multiplyScalar(left ? 1 : -1);
      // Deviation toward the thumb stays smaller than toward the little finger.
      // Positive side swing points away from the thumb on the left hand.
      cone(end, line, palm, [-90, 90], left ? [-28, 45] : [-45, 28], 90);
    }
  }
  for (const [id, next, bend, side, roll] of [
    // Pelvis tilt is local. The ground pivot remains available for a full turn.
    ['pelvis', 'spine', [-55, 72], 52, 65],
    ['spine', 'chest', [-48, 55], 38, 35], ['chest', 'neck', [-40, 48], 36, 48],
    ['shoulderCenter', 'neck', [-22, 24], 28, 30], ['neck', 'head', [-46, 40], 35, 55],
    ['head', null, [-35, 32], 26, 45],
  ]) if (bones[id]) {
    const segment = next ? along(bones[id], bones[next], up) : up;
    cone(id, segment.dot(up) > .5 ? segment : up, forward, bend, [-side, side], roll);
  }
  return limits;
}

function normalizedDelta(delta) {
  // Canonicalize equivalent q / -q at 180°. Rescaling first also avoids
  // overflow and underflow when a non-unit rotation comes from an importer.
  const { x, y, z, w } = delta;
  const peak = Math.max(Math.abs(x), Math.abs(y), Math.abs(z), Math.abs(w));
  if (!Number.isFinite(peak) || !peak) return new THREE.Quaternion();
  const scale = (w || x || y || z) < 0 ? -peak : peak;
  return new THREE.Quaternion(x / scale, y / scale, z / scale, w / scale).normalize();
}

export function limitJointRotation(rule, delta) {
  if (!rule) return delta;
  const q = normalizedDelta(delta);
  if (!rule.direction) {
    return turnAround(rule.axis, THREE.MathUtils.clamp(twistDegrees(q, rule.axis), ...rule.bend));
  }
  // Swing and twist have independent limits. Project onto the two swing
  // axes before bounding the diagonal against the directional ellipse.
  const roll = twistDegrees(q, rule.direction);
  const swing = q.multiply(turnAround(rule.direction, -roll));
  const v = new THREE.Vector3(swing.x, swing.y, swing.z);
  const a = v.dot(rule.axis), b = v.dot(rule.sideAxis);
  const length = Math.hypot(a, b);
  const twist = turnAround(rule.direction, THREE.MathUtils.clamp(roll, -rule.roll, rule.roll));
  if (length < 1e-10) return twist;
  const angle = THREE.MathUtils.radToDeg(2 * Math.atan2(length, Math.abs(swing.w)));
  const extent = (component, limits) => {
    if (Math.abs(component) < 1e-12) return 0;
    const bound = limits[component > 0 ? 1 : 0];
    return bound ? component / bound : Infinity;
  };
  const radius = length / Math.hypot(extent(a, rule.bend), extent(b, rule.side));
  const axis = v.copy(rule.axis).multiplyScalar(a).addScaledVector(rule.sideAxis, b).normalize();
  return turnAround(axis, Math.min(angle, radius)).multiply(twist).normalize();
}

function fingerTail(bone, target = new THREE.Vector3()) {
  if (!bone?.isBone) return null;
  const { fingerTip, tailLength } = bone.userData;
  if (fingerTip) return bone.localToWorld(target.fromArray(fingerTip));
  return tailLength > 0 ? bone.localToWorld(target.set(0, tailLength, 0)) : null;
}

function handFrame(side, root) {
  const suffix = side[0];
  const find = name => root.getObjectByName(`${name}_${suffix}`);
  const middle = find('middle_01');
  const middleNext = find('middle_02');
  const index = find('index_01');
  const pinky = find('pinky_01');
  if (!(middle && middleNext && index && pinky)) return null;
  const fingers = world(middleNext).sub(world(middle)).normalize();
  const across = world(index).sub(world(pinky)).normalize();
  const palm = fingers.clone().cross(across).normalize().multiplyScalar(side === 'left' ? 1 : -1);
  return { fingers, palm, across, find };
}

// Resolve axes once in the unposed hand. Measuring again after rotating a
// knuckle would turn the next hinge backwards as the finger closes.
export function fingerAxes(rig) {
  const axes = new Map();
  rig.root.updateMatrixWorld(true);
  for (const side of ['left', 'right']) {
    const hand = handFrame(side, rig.root);
    if (!hand || hand.palm.lengthSq() < .5) continue;
    for (const { id, digit, segment } of FINGER_JOINTS.filter(j => j.side === side)) {
      const bone = rig.root.getObjectByName(id);
      if (!bone?.isBone) continue;
      const next = hand.find(digit + (segment < 3 ? '_0' + (segment + 1) : '_04_leaf'));
      const end = next ? world(next) : fingerTail(bone);
      const axis = end ? end.sub(world(bone)) : world(bone).sub(world(bone.parent));
      if (axis.lengthSq() < 1e-10) continue;
      axis.normalize();
      const inverse = bone.getWorldQuaternion(new THREE.Quaternion()).normalize().invert();
      const inward = digit === 'thumb'
        ? hand.across.clone().negate().addScaledVector(hand.palm, segment === 1 ? .8 : .18).normalize()
        : hand.palm;
      const bend = axis.clone().cross(inward).normalize();
      if (bend.lengthSq() < .5) continue;
      const splay = axis.clone().cross(bend).normalize();
      if (splay.clone().cross(axis).dot(hand.across) < 0) splay.negate();
      const frame = { bend: bend.clone().applyQuaternion(inverse), splay: splay.clone().applyQuaternion(inverse) };
      if (digit === 'thumb' && segment === 1) {
        // Measure rest spread from the entire ray, not the short first segment.
        // Already adducted hands need a shorter sweep than spread bind poses.
        const leaf = hand.find('thumb_04_leaf');
        const tip = leaf ? world(leaf) : fingerTail(hand.find('thumb_03'));
        const ray = tip?.sub(world(bone));
        const angle = ray?.lengthSq() > 1e-10 ? THREE.MathUtils.radToDeg(ray.angleTo(hand.fingers)) : 44;
        frame.closure = THREE.MathUtils.clamp(angle - 6, 10, 45);
        frame.restSpread = THREE.MathUtils.clamp((angle - 22) / 22, 0, 1);
      }
      axes.set(id, frame);
    }
  }
  return axes;
}

export function fingerCurlRange(id) {
  const joint = fingerById.get(id);
  if (!joint) return [-180, 180];
  // Keep knuckle extension available, with much less back-bend at the hinges.
  return joint.digit === 'thumb'
    ? [[-15,75],[-10,65],[-12,75]][joint.segment-1]
    : [[-15,95],[-4,110],[-8,85]][joint.segment-1];
}

export function fingerSplayRange(id, axes) {
  const joint = fingerById.get(id);
  if (!joint || joint.segment !== 1) return [0,0];
  if (joint.digit === 'thumb') return [-(axes?.closure ?? 40), 32];
  return { index: [-14,25], middle: [-14,14], ring: [-16,12], pinky: [-25,12] }[joint.digit];
}

export function limitFingerRotation(id, axes, delta) {
  if (!fingerById.has(id) || !axes) return delta;
  const q = normalizedDelta(delta);
  const spread = THREE.MathUtils.clamp(twistDegrees(q, axes.splay), ...fingerSplayRange(id, axes));
  const curl = THREE.MathUtils.clamp(twistDegrees(q, axes.bend), ...fingerCurlRange(id));
  return turnAround(axes.splay, spread).multiply(turnAround(axes.bend, curl)).normalize();
}

// Derive closure from the saved quaternion. This also handles mirrored hands,
// imported poses, undo and interpolated keys without a second source of truth.
export function thumbClosure(axes, rotation) {
  const angle = twistDegrees(rotation, axes.splay);
  return THREE.MathUtils.clamp(-100 * angle / (angle < 0 ? axes.closure : 32), -100, 100);
}

export function setClosure(axes, rotation, percent) {
  const angle = -THREE.MathUtils.clamp(percent, -100, 100) * (percent >= 0 ? axes.closure : 32) / 100;
  return turnAround(axes.splay, angle - twistDegrees(rotation, axes.splay)).multiply(rotation).normalize();
}

// Thumb to pinky, each row is [outward splay, proximal, middle, distal] in
// the hand's own frame. These poses do not touch wrist or body rotations.
const handForms = {
  flat:   [[-38,0,0,0], [-14,1,2,0], [-2,1,2,0], [-6,2,2,0], [-12,3,2,1]],
  point:  [[-7,27,20,12], [0,-4,2,2], [0,74,91,56], [0,78,93,59], [1,80,91,61]],
  peace:  [[-9,36,38,12], [15,4,3,2], [-11,5,4,2], [0,72,82,53], [0,72,82,53]],
  three:  [[-12,38,32,24], [11,3,4,1], [0,0,2,1], [10,5,5,2], [0,78,90,56]],
  like:   [[24,-8,-8,0], [7,81,68,53], [0,72,82,53], [0,75,88,58], [1,81,90,59]],
  call:   [[26,-6,0,1], [1,68,88,51], [0,74,88,54], [0,75,91,61], [22,5,8,3]],
  ok:     [[-9,6,15,20], [-1,29,45,29], [5,5,12,6], [6,8,17,9], [16,12,18,8]],
  pinch:  [[-11,12,11,11], [4,33,44,17], [0,32,58,33], [2,49,69,42], [5,60,74,44]],
  heart:  [[-21,29,6,5], [10,36,31,15], [0,72,86,50], [0,76,90,54], [2,79,88,58]],
  claw:   [[13,20,29,34], [17,12,65,37], [3,16,71,45], [8,18,76,48], [20,24,68,46]],
  orchid: [[-12,22,20,22], [16,-6,10,9], [3,44,49,24], [5,35,49,23], [17,2,19,8]],
  cup:    [[2,10,13,6], [5,31,18,11], [0,36,24,14], [3,40,28,17], [7,45,34,19]],
};

// Endpoint corrections for a narrower neutral thumb angle. Interpolate by
// bind geometry so custom hand rigs do not depend on a model name.
const narrowHands = {
  flat: { index: [-9,1,2,0], middle: [-3,1,2,0], ring: [-2,2,2,0], pinky: [-9,3,2,1] },
  ok: { thumb: [10,21,15,16], index: [0,30,65,40] },
  pinch: { thumb: [6,25,5,9], index: [6,36,53,22] },
  orchid: { thumb: [8,32,15,19], middle: [2,42,55,35] },
};

export function handPreset(mode, closing, thumb) {
  if (Object.hasOwn(handForms, mode)) {
    return Object.fromEntries(handDigits.map((digit, i) => {
      const open = handForms[mode][i], narrow = narrowHands[mode]?.[digit];
      const [splay, ...curl] = narrow
        ? narrow.map((v,k) => THREE.MathUtils.lerp(v, open[k], thumb?.restSpread ?? 1)) : open;
      return [digit, { splay: mode === 'flat' && digit === 'thumb' && thumb ? -thumb.closure : splay, curl }];
    }));
  }
  if (!closing || !['fist','relax','open'].includes(mode)) return null;
  const amount = mode === 'fist' ? 1 : mode === 'relax' ? .24 : 0;
  return Object.fromEntries(handDigits.map((digit, index) => [digit, {
    curl: closing[digit].map(v => v * amount),
    splay: (mode === 'open' ? [18,10,1,6,14] : mode === 'relax' ? [7,4,0,2,5] : [0,0,0,0,0])[index],
  }]));
}

// First aim the upper limb at the IK pole, then roll it about its length
// until the single-axis knee/elbow points at the solved endpoint.
export function alignHingePlane(rig, joints, result) {
  const [first, middle, end] = joints;
  const rule = rig.limits?.get(middle);
  if (!rule) return false;
  const bone = rig.bones[first], joint = rig.bones[middle];
  const axis = world(joint).sub(world(bone)).normalize();
  const goal = vector(result.end).sub(world(joint)).normalize();
  const bend = THREE.MathUtils.radToDeg(axis.angleTo(goal));
  joint.quaternion.copy(rig.rest[middle]).multiply(turnAround(rule.axis, bend - rule.initial));
  const from = world(rig.bones[end]).sub(world(joint)).normalize().projectOnPlane(axis);
  const to = goal.projectOnPlane(axis);
  if (from.lengthSq() > 1e-7 && to.lengthSq() > 1e-7) {
    const twist = Math.atan2(axis.dot(from.clone().cross(to)), from.dot(to));
    axis.applyQuaternion(bone.parent.getWorldQuaternion(new THREE.Quaternion()).normalize().invert());
    bone.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, twist)).normalize();
  }
  rig.root.updateMatrixWorld(true);
  return world(rig.bones[end]).distanceToSquared(vector(result.end)) < 1e-6;
}

// A direction fixes swing. A second independent direction also resolves roll.
// Image-plane detections can only determine the change of angle around camera Z.
export function landmarkRotation(from, to, planar, acrossFrom, acrossTo) {
  if (!from || !to || from.lengthSq() < 1e-12 || to.lengthSq() < 1e-12) return null;
  const a = from.clone().normalize();
  const b = to.clone().normalize();
  if (planar) {
    if (Math.hypot(a.x, a.y) < .08 || Math.hypot(b.x, b.y) < .08) return null;
    const angle = Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
    return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle);
  }
  const swing = new THREE.Quaternion().setFromUnitVectors(a, b);
  if (!acrossFrom || !acrossTo) return swing;
  const u = acrossFrom.clone().normalize().applyQuaternion(swing);
  const v = acrossTo.clone().normalize();
  u.addScaledVector(b, -u.dot(b));
  v.addScaledVector(b, -v.dot(b));
  if (u.lengthSq() < .02 || v.lengthSq() < .02) return swing;
  const angle = Math.atan2(u.clone().cross(v).dot(b), u.dot(v));
  return swing.premultiply(new THREE.Quaternion().setFromAxisAngle(b, angle));
}

function torsoFrame(points, sidePair, lower) {
  const left = points[`left${sidePair}`];
  const right = points[`right${sidePair}`];
  if (![left, right, points.spine].every(triple)) return null;
  const across = vector(left).sub(vector(right));
  const center = vector(left).lerp(vector(right), .5);
  const up = vector(points.spine).sub(center).multiplyScalar(lower ? 1 : -1);
  if (across.lengthSq() < 1e-8 || up.lengthSq() < 1e-8) return null;
  across.normalize();
  up.normalize().projectOnPlane(across);
  if (up.lengthSq() < .025) return null;
  up.normalize();
  const forward = across.clone().cross(up);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, up, forward));
}

function planarTorsoFrames(points) {
  const pair = part => {
    const left = points[`left${part}`];
    const right = points[`right${part}`];
    return triple(left) && triple(right) ? [vector(left).setZ(0), vector(right).setZ(0)] : null;
  };
  const hips = pair('Hip');
  const shoulders = pair('Shoulder');
  const center = (joints, fallback) => joints ? joints[0].clone().lerp(joints[1], .5)
    : triple(fallback) ? vector(fallback).setZ(0) : null;
  const pelvis = center(hips, points.pelvis);
  const chest = center(shoulders, points.chest);
  if (!pelvis || !chest) return [null, null];
  const longitudinal = chest.sub(pelvis);
  const length = longitudinal.length();
  if (length < .0001) return [null, null];
  const fallback = new THREE.Vector3(longitudinal.y, -longitudinal.x, 0).normalize();
  // Uneven foreshortening and crossed labels supply no signed depth or roll.
  return [hips, shoulders].map(joints => {
    const across = joints ? joints[0].sub(joints[1]) : fallback.clone();
    const lateralWidth = across.dot(fallback) / length;
    const agreement = across.normalize().dot(fallback);
    const trust = THREE.MathUtils.smoothstep(lateralWidth, .08, .26)
      * THREE.MathUtils.smoothstep(agreement, .48, .86);
    const lateral = fallback.clone().lerp(across, trust);
    return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.atan2(lateral.y, lateral.x));
  });
}

export function torsoRetargetDeltas(bind, targets, space) {
  const frames = points => space === '2d' ? planarTorsoFrames(points)
    : [torsoFrame(points, 'Hip', true), torsoFrame(points, 'Shoulder', false)];
  const [lower, upper] = frames(targets);
  const [bindLower, bindUpper] = frames(bind);
  const pelvis = lower && bindLower ? lower.multiply(bindLower.invert()) : null;
  const shoulderCenter = upper && bindUpper ? upper.multiply(bindUpper.invert()) : null;
  if (!pelvis) return shoulderCenter ? { shoulderCenter } : {};
  if (!shoulderCenter) return { pelvis };
  // Keep the two measured frames and spread their relative rotation across the waist and rib cage.
  return { pelvis, spine: pelvis.clone().slerp(shoulderCenter, .45),
    chest: pelvis.clone().slerp(shoulderCenter, .85), shoulderCenter };
}

export function detectedBendTwist(axis, reference, lowerDirection) {
  const bend = lowerDirection.clone().normalize().projectOnPlane(axis);
  const strength = THREE.MathUtils.smoothstep(bend.length(), .14, .55);
  const pole = reference.clone().normalize().projectOnPlane(axis);
  if (!strength || pole.lengthSq() < .015) return null;
  bend.normalize();
  pole.normalize();
  const cosine = pole.dot(bend);
  // Opposing projected poles do not provide a reliable roll direction.
  const confidence = THREE.MathUtils.smoothstep(cosine, -.94, -.65);
  if (!confidence) return null;
  const angle = Math.atan2(axis.dot(pole.cross(bend)), cosine);
  const limit = THREE.MathUtils.degToRad(65);
  return new THREE.Quaternion().setFromAxisAngle(axis,
    THREE.MathUtils.clamp(angle, -limit, limit) * strength * confidence);
}

function detectedEarCenter(neck, { leftEar, rightEar } = {}) {
  if (![neck, leftEar, rightEar].every(triple)) return null;
  const left = vector(leftEar);
  const right = vector(rightEar);
  const span = left.distanceTo(right);
  const center = left.lerp(right, .5);
  const rise = center.distanceTo(vector(neck));
  return span > .0001 && rise > .24 * span && rise < 12 * span ? center : null;
}

function bodyProfile(sex, value, previous = defaultBody) {
  const profile = { ...previous, sex };
  profile.height = limited(value?.height, ...heightRange, profile.height);
  profile.legLength = limited(value?.legLength, ...legLengthRange, profile.legLength);
  for (const key of ['weight', 'muscle']) {
    profile[key] = limited(value?.[key], 0, 1, profile[key]);
  }
  for (const key of ['shoulders', 'waist', 'hips']) {
    profile[key] = limited(value?.[key], ...torsoWidthRange, profile[key]);
  }
  if (sex === 'female') {
    for (const key of ['chest', 'chestLift', 'chestRoundness', 'chestInward']) {
      if (Number.isFinite(value?.[key])) profile[key] = value[key];
    }
  } else {
    for (const key of ['absDefinition', 'muscleDefinition']) {
      profile[key] = limited(value?.[key], 0, 1, profile[key]);
    }
  }
  return profile;
}

export function lightAngles(source, target, poleAzimuth = 0) {
  const [x, y, z] = source.map((value, index) => value - target[index]);
  const lateral = Math.hypot(x, z);
  return {
    azimuth: lateral > 1e-8 ? THREE.MathUtils.radToDeg(Math.atan2(x, z)) : poleAzimuth,
    elevation: THREE.MathUtils.radToDeg(Math.atan2(y, lateral)),
    distance: Math.hypot(lateral, y),
  };
}

function lightPosition(target, { azimuth, elevation, distance }) {
  const bearing = THREE.MathUtils.degToRad(azimuth);
  const height = THREE.MathUtils.degToRad(elevation);
  const horizontal = Math.cos(height) * distance;
  return [target[0] + Math.sin(bearing) * horizontal, target[1] + Math.sin(height) * distance,
    target[2] + Math.cos(bearing) * horizontal];
}

export function normalizePoseLighting(patch, previous, targetOf = (id, point) => id === 'actor' ? [0, 1.1, 0] : point) {
  const makeSlot = (id, enabled, intensity, position, target, poleAzimuth = 0) =>
    ({ enabled, intensity, position, target, targetPosition: [0, 0, 0], color: lightColors[id], poleAzimuth });
  const base = previous && patch !== null ? previous : { ambient: 1.55, slots: {
    key: makeSlot('key', true, 2.05, lightPosition(targetOf('actor'), { azimuth: -37, elevation: 45, distance: 4 }), 'actor', -37),
    fill: makeSlot('fill', false, 1, [2.6, 2.2, 2.7], 'actor'),
    rim: makeSlot('rim', true, 1.1, [2, 2.6, -3], 'world'),
  } };
  const slots = Object.fromEntries(LIGHT_SLOTS.map(id => {
    const old = base.slots[id];
    const legacy = id === 'key' && !patch?.slots ? { intensity: patch?.key, azimuth: patch?.azimuth, elevation: patch?.elevation } : {};
    const change = patch?.slots?.[id] || legacy;
    const target = lightTargets.has(change.target) ? change.target : old.target;
    const targetPosition = triple(change.targetPosition) ? lightCoordinates(change.targetPosition)
      : target === 'world' && old.target !== target ? targetOf(old.target, old.targetPosition).slice() : old.targetPosition.slice();
    let position = triple(change.position) ? lightCoordinates(change.position) : old.position.slice();
    let poleAzimuth = limited(change.poleAzimuth, -180, 180, old.poleAzimuth);
    if ([change.azimuth, change.elevation, change.distance].some(Number.isFinite)) {
      const aim = targetOf(target, targetPosition);
      const current = lightAngles(position, aim, poleAzimuth);
      poleAzimuth = limited(change.azimuth, -180, 180, current.azimuth);
      position = lightCoordinates(lightPosition(aim, {
        azimuth: poleAzimuth, elevation: limited(change.elevation, -90, 90, current.elevation),
        distance: limited(change.distance, .02, 40, Math.max(current.distance, .02)),
      }));
    }
    return [id, {
      enabled: typeof change.enabled === 'boolean' ? change.enabled : old.enabled,
      intensity: limited(change.intensity, 0, 4, old.intensity),
      position, target, targetPosition, poleAzimuth,
      color: typeof change.color === 'string' && /^#[a-f\d]{6}$/i.test(change.color) ? change.color : old.color,
    }];
  }));
  return { ambient: limited(patch?.ambient, 0, 3, base.ambient), slots };
}

export function limitTorsoOffset(id, value, bindLength = Infinity) {
  if (!Object.hasOwn(torsoMoveLimits, id) || !triple(value)) return [0, 0, 0];
  const limit = Math.min(torsoMoveLimits[id], Math.max(0, bindLength * .45));
  const length = Math.hypot(...value);
  return length > limit ? value.map(axis => axis * (limit / length)) : value.slice();
}

export function normalizeTorsoOffsets(value) {
  return Object.fromEntries(TORSO_MOVE_JOINTS.map(id => [id, limitTorsoOffset(id, value?.[id])]));
}

const chestSides = ['left', 'right'];
export const CHEST_HANDLES = Object.fromEntries(chestSides.map(side => [
  `chest_soft_${side[0]}`, { side, parent: 'shoulderCenter', label: side === 'left' ? '左胸形变点' : '右胸形变点' },
]));
const maxChestOffset = .03;
const defaultChestControls = { guides: false, follow: false, strength: .45,
  offsets: { left: [0, 0, 0], right: [0, 0, 0] } };

export function normalizeChestControls(patch, previous = defaultChestControls) {
  if (patch === null) previous = defaultChestControls;
  const offsets = Object.fromEntries(chestSides.map(side => {
    const next = patch?.offsets?.[side];
    const vector = triple(next) ? next : previous.offsets[side];
    return [side, vector.map(value => limited(value, -maxChestOffset, maxChestOffset, 0))];
  }));
  return {
    guides: typeof patch?.guides === 'boolean' ? patch.guides : previous.guides,
    follow: typeof patch?.follow === 'boolean' ? patch.follow : previous.follow,
    strength: limited(patch?.strength, 0, 1, previous.strength),
    offsets,
  };
}

export function chestArticulationOffsets(controls, motion) {
  const movement = key => controls.follow ? controls.strength * limited(motion?.[key], -maxChestOffset, maxChestOffset, 0) : 0;
  const vertical = movement('vertical');
  const forward = movement('forward');
  return Object.fromEntries(chestSides.map(side => {
    const [x, y, z] = controls.offsets[side];
    const next = [x, y + vertical, z + forward];
    if (controls.follow && triple(motion?.[side])) {
      next.forEach((v, i) => { next[i] = v + controls.strength * motion[side][i]; });
    }
    const length = Math.hypot(...next);
    return [side, length > maxChestOffset ? next.map(value => value * maxChestOffset / length) : next];
  }));
}

const whiteMaterial = new THREE.MeshStandardMaterial({ color: '#e5e8e6', roughness: .67, metalness: .035 });
const humanMaterial = enableVolumeSkinning(whiteMaterial.clone());
const volumeModels = new Set(['human', 'modular-female', 'modular-male', 'modular-petite']);

function addOval(bone, center, scale) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), whiteMaterial);
  mesh.position.fromArray(center);
  mesh.scale.fromArray(scale);
  bone.add(mesh);
  return mesh;
}

function segmentModel(withSurface = true) {
  const root = new THREE.Group();
  const bones = {};
  for (const [id, parent, , offset] of rigDefinition) {
    const group = new THREE.Bone();
    bones[id] = group;
    group.position.fromArray(offset);
    (bones[parent] || root).add(group);
  }
  if (!withSurface) return { root, bones, rest: restOf(bones) };
  addOval(bones.pelvis, [0, .02, 0], [.197, .132, .112]);
  addOval(bones.spine, [0, .15, 0], [.168, .22, .103]);
  addOval(bones.chest, [0, .021, 0], [.231, .159, .128]);
  addOval(bones.neck, [0, .035, 0], [.062, .085, .062]);
  addOval(bones.head, [0, .067, .012], [.093, .129, .097]);
  addOval(bones.head, [0, .065, .101], [.026, .034, .028]);
  for (const side of ['left', 'right']) {
    for (const [first, second, radius] of [['Shoulder', 'Elbow', .069], ['Elbow', 'Wrist', .052],
      ['Hip', 'Knee', .083], ['Knee', 'Ankle', .062]]) {
      const bone = bones[side + first];
      const direction = bones[side + second].position;
      const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, Math.max(.045, direction.length() - radius * 1.4), 7, 18), whiteMaterial);
      mesh.position.copy(direction).multiplyScalar(.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize());
      bone.add(mesh);
    }
    addOval(bones[side + 'Wrist'], [side === 'left' ? .055 : -.055, 0, 0], [.083, .043, .028]);
    addOval(bones[side + 'Ankle'], [0, -.038, .053], [.054, .045, .105]);
    addOval(bones[side + 'Toe'], [0, .011, .019], [.048, .031, .046]);
  }
  return { root, bones, rest: restOf(bones) };
}

function restOf(bones) {
  return Object.fromEntries(Object.entries(bones).map(([id, bone]) => [id, bone.quaternion.clone()]));
}

function withToeBends(model) {
  // The upgraded GLBs have a real distal hinge. Retain the virtual one on older assets.
  const tips = ['l', 'r'].map(s => model.root.getObjectByName('toe_tip_' + s));
  if (tips.every(bone => bone?.isBone)) {
    const bones = { ...model.bones }, rest = { ...model.rest }, toeSurfaces = {};
    for (const [id, side] of Object.entries(toeBends)) {
      bones[id] = tips[side === 'left' ? 0 : 1];
      rest[id] = bones[id].quaternion.clone();
      toeSurfaces[id] = model.bones[side + 'Toe'];
    }
    return { ...model, bones, rest, toeSurfaces };
  }
  const rig = { ...model, bones: { ...model.bones }, rest: { ...model.rest }, toeSurfaces: {} };
  const across = new THREE.Vector3(1, 0, 0);
  const toes = Object.keys(toeBends).map(bendId => {
    const id = bendId.slice(0, -4);
    const source = model.bones[id];
    const parent = source.parent;
    const legacy = new THREE.Bone();
    const bend = new THREE.Bone();
    legacy.name = `Eagle${id}`;
    bend.name = `Eagle${bendId}`;
    // The source ball axes vary by asset. Express the across-foot hinge in its bind frame.
    const hinge = across.clone().applyQuaternion(source.getWorldQuaternion(new THREE.Quaternion()).invert());
    bend.quaternion.setFromUnitVectors(across, hinge);
    parent.add(legacy);
    legacy.add(bend);
    rig.bones[id] = legacy;
    rig.bones[bendId] = bend;
    rig.rest[id] = model.rest[id].clone();
    rig.rest[bendId] = bend.quaternion.clone();
    rig.toeSurfaces[bendId] = source;
    return { id, source, parent, legacy, bend, bindCorrection: bend.quaternion.clone().invert() };
  });

  function attach({ id, source, legacy, bend, bindCorrection }) {
    legacy.position.copy(source.position);
    legacy.quaternion.copy(source.quaternion);
    bend.add(source);
    source.position.set(0, 0, 0);
    source.quaternion.copy(bindCorrection);
    rig.rest[id].copy(model.rest[id]);
  }

  toes.forEach(attach);
  for (const method of ['setBody', 'setModularBody']) {
    if (!model[method]) continue;
    rig[method] = body => {
      // The source controls use the original ball-bone parents.
      for (const { source, parent, legacy } of toes) {
        parent.add(source);
        source.position.copy(legacy.position);
        source.quaternion.copy(legacy.quaternion);
      }
      try {
        return model[method](body);
      } finally {
        if (method === 'setModularBody') {
          for (const { id, source, bend, bindCorrection } of toes) {
            const hinge = across.clone().applyQuaternion(source.getWorldQuaternion(new THREE.Quaternion()).invert());
            bend.quaternion.setFromUnitVectors(across, hinge);
            bindCorrection.copy(bend.quaternion).invert();
            rig.rest[`${id}Bend`].copy(bend.quaternion);
          }
        }
        toes.forEach(attach);
      }
    };
  }
  model.root.updateMatrixWorld(true);
  return rig;
}

function torsoBindPositions(bones) {
  return Object.fromEntries(TORSO_MOVE_JOINTS.filter(id => bones[id]).map(id => [id, bones[id].position.clone()]));
}

export function withShoulderCenter(model) {
  const chest = model.bones.chest;
  const native = chest.children.find(o => o.isBone && o.name === 'shoulder_center');
  if (native) {
    const bones = { ...model.bones, shoulderCenter: native };
    return { ...model, bones, torsoBind: torsoBindPositions(bones),
      rest: { ...model.rest, shoulderCenter: native.quaternion.clone() } };
  }
  const arms = ['left', 'right'].map(side => {
    let arm = model.bones[`${side}Shoulder`];
    while (arm && arm.parent !== chest) arm = arm.parent;
    if (!arm) throw new Error('模型肩部缺少胸椎父级。');
    return arm;
  });
  if (arms[0] === arms[1]) throw new Error('模型缺少独立的左右肩分支。');
  const pivot = new THREE.Bone();
  pivot.name = 'EagleShoulderCenter';
  chest.add(pivot);

  function groupArms() {
    pivot.position.copy(arms[0].position).lerp(arms[1].position, .5);
    for (const arm of arms) {
      arm.position.sub(pivot.position);
      pivot.add(arm);
    }
    model.root.updateMatrixWorld(true);
  }

  groupArms();
  const rig = { ...model,
    bones: { ...model.bones, shoulderCenter: pivot },
    rest: { ...model.rest, shoulderCenter: pivot.quaternion.clone() },
  };
  rig.torsoBind = torsoBindPositions(rig.bones);
  for (const method of ['setBody', 'setModularBody']) {
    if (!model[method]) continue;
    rig[method] = body => {
      // Apply source-local changes before regrouping the shoulder guides.
      for (const arm of arms) {
        arm.position.add(pivot.position);
        chest.add(arm);
      }
      try {
        return model[method](body);
      } finally {
        if (method === 'setModularBody') pivot.quaternion.copy(rig.rest.shoulderCenter);
        groupArms();
        rig.torsoBind = torsoBindPositions(rig.bones);
      }
    };
  }
  return rig;
}

export function withQuaterniusGuideAnchors(rig) {
  const { root, bones } = rig;
  root.updateMatrixWorld(true);
  const pelvis = world(bones.pelvis);
  const shoulders = world(bones.leftShoulder).lerp(world(bones.rightShoulder), .5);
  const neck = world(bones.neck);
  const head = world(bones.head);
  const skull = new THREE.Box3();
  const vertex = new THREE.Vector3();
  for (const mesh of root.getObjectsByProperty('isSkinnedMesh', true)) {
    const headIndex = mesh.skeleton.bones.indexOf(bones.head);
    if (headIndex < 0) continue;
    const { skinIndex, skinWeight } = mesh.geometry.attributes;
    for (let i = 0; i < skinIndex.count; i++) {
      for (let axis = 0; axis < 4; axis++) {
        if (skinIndex.getComponent(i, axis) === headIndex && skinWeight.getComponent(i, axis) > .55) {
          skull.expandByPoint(mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld));
          break;
        }
      }
    }
  }
  // Bind-pose heights from the adjustable adult rig, in pelvis-to-shoulder units.
  // Preserve the mannequin's own spine depth, shoulder plane and head volume.
  const trunkHeight = shoulders.y - pelvis.y;
  const atHeight = (point, fraction) => point.setY(pelvis.y + fraction * trunkHeight);
  const guides = {
    spine: atHeight(world(bones.spine), .17),
    chest: atHeight(world(bones.chest), .52),
    shoulderCenter: atHeight(shoulders.clone(), 1.035),
    neck: atHeight(neck.lerp(head, .5), 1.19),
    ...(!skull.isEmpty() && { head: atHeight(skull.getCenter(vertex), 1.43) }),
  };
  const guideAnchors = {};
  for (const [id, point] of Object.entries(guides)) {
    const bone = bones[id];
    // These two landmarks lie on the incoming spine segment, below the native pivot.
    if (id === 'spine' || id === 'chest') {
      guideAnchors[id] = { parentOffset: bone.parent.worldToLocal(point).sub(bone.position) };
    } else {
      guideAnchors[id] = { local: bone.worldToLocal(point) };
    }
  }
  return { ...rig, guideAnchors };
}

export function jointGuideWorld(rig, id, target = new THREE.Vector3()) {
  const bone = rig.bones[id];
  const anchor = rig.guideAnchors?.[id];
  if (!anchor) return bone.getWorldPosition(target);
  if (anchor.parentOffset) return bone.parent.localToWorld(target.copy(anchor.parentOffset).add(bone.position));
  return bone.localToWorld(target.copy(anchor.local));
}

const guideColors = {
  core: '#7caefa', head: '#a5d6ff', leftArm: '#529bed', rightArm: '#f68d79', leftLeg: '#af91f7', rightLeg: '#f1ba60',
};

export function boneGuidePart(id) {
  const side = id.startsWith('left') ? 'left' : id.startsWith('right') ? 'right' : '';
  if (side) return side + (/(Hip|Knee|Ankle|Toe|ToeBend)$/.test(id) ? 'Leg' : 'Arm');
  return id === 'neck' || id === 'head' ? 'head' : 'core';
}

export function createBoneGuideGeometry() {
  const ring = [[1, .32, 0], [0, .32, 1], [-1, .32, 0], [0, .32, -1]];
  const shades = [1, .57, .72, .87];
  const positions = [];
  const colors = [];
  for (const [index, near] of ring.entries()) {
    const far = ring[(index + 1) % ring.length];
    positions.push(0, 0, 0, ...near, ...far, 0, 1, 0, ...far, ...near);
    colors.push(...Array(9).fill(shades[index]), ...Array(9).fill(shades[index] * .8));
  }
  return new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    .setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
}

// An outlined, hollow marker stays readable on both the white hand and dark grid.
// Use one shared mesh geometry so the rim adds no extra draws.
export function createFingerMarkerGeometry() {
  const geometry = new THREE.RingGeometry(.29, 1, 16, 4);
  const position = geometry.getAttribute('position');
  const color = [];
  for (let i = 0; i < position.count; i++) {
    if (Math.hypot(position.getX(i), position.getY(i)) > .77) color.push(.025, .05, .11);
    else color.push(1, 1, 1);
  }
  return geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
}

// Size in CSS pixels, including the output frame zoom. Shorten the footprint
// when a folded segment points into the camera instead of across the screen.
export function fingerGuideRadii(camera, height, start, end, selected, muted) {
  const a = start.clone().applyMatrix4(camera.matrixWorldInverse);
  const units = 2 * Math.max(camera.near, -a.z) / (height * camera.projectionMatrix.elements[5]);
  let span = .019 / units;
  if (end) {
    a.applyMatrix4(camera.projectionMatrix);
    const b = end.clone().project(camera);
    span = Math.hypot((b.x - a.x) * camera.aspect, b.y - a.y) * height / 2;
  }
  const dot = THREE.MathUtils.clamp(.95 + .09 * span, 1.3, 3);
  const link = THREE.MathUtils.clamp(.56 + .025 * span, .68, 1.35);
  return {
    dot: units * (selected ? dot + 1.5 : muted ? dot * .8 : dot),
    link: units * (selected ? link + .45 : muted ? link * .75 : link),
  };
}

export function pickFingerGuide(pairs, camera, cursor, width, height) {
  // Keep generous hit areas independent of the narrower drawing. At subpixel
  // ties, prefer the front knuckle rather than whichever digit was listed first.
  const projected = new THREE.Vector3(), tail = new THREE.Vector3();
  const joint = { radius: 5.5 }, shaft = { radius: 4.5 };
  function consider(hit, id, distance, depth) {
    if (distance > hit.radius) return;
    if (!hit.id || distance < hit.distance - .3 ||
        (Math.abs(distance - hit.distance) <= .3 && depth < hit.depth)) {
      Object.assign(hit, { id, distance, depth });
    }
  }
  for (const { id, dot, link, end } of pairs) {
    if (!dot.visible) continue;
    projected.copy(dot.position).project(camera);
    if (Math.abs(projected.z) > 1) continue;
    const x = (projected.x - cursor.x) * width / 2;
    const y = (projected.y - cursor.y) * height / 2;
    consider(joint, id, Math.hypot(x, y), projected.z);
    if (!link.visible) continue;
    tail.copy(end).project(camera);
    const dx = (tail.x - projected.x) * width / 2;
    const dy = (tail.y - projected.y) * height / 2;
    const t = THREE.MathUtils.clamp(-(x * dx + y * dy) / (dx * dx + dy * dy || 1), 0, 1);
    consider(shaft, id, Math.hypot(x + dx * t, y + dy * t), projected.z + (tail.z - projected.z) * t);
  }
  return joint.id ?? shaft.id ?? null;
}

export function createLocalAppearance(surface, spec, powerRoot) {
  if (!spec && !powerRoot) return;
  const nodes = new Map();
  surface.traverse(node => {
    const name = node.userData.name ?? node.name;
    if (name && !nodes.has(name)) nodes.set(name, node);
  });
  const garments = {};
  const shapes = {};
  const bindings = new Map();
  if (spec?.previewColors) {
    const originals = new Map();
    surface.traverse(node => { if (node.isMesh) originals.set(node, node.material); });
    garments.previewColors = { label: '彩色预览', default: true };
    bindings.set('previewColors', enabled => {
      for (const [mesh, original] of originals) mesh.material = enabled ? original : whiteMaterial;
    });
  }
  for (const [id, { label, nodes: names, default: visible }] of Object.entries(spec?.garments || {})) {
    const parts = names.map(name => nodes.get(name));
    if (!parts.length || parts.some(part => !part)) continue;
    garments[id] = { label, default: visible === true };
    bindings.set(id, value => parts.forEach(part => { part.visible = value; }));
  }
  for (const [id, { label, min, max, default: initial, targets }] of Object.entries(spec?.shapes || {})) {
    const meshes = targets.map(({ node, key, side }) => {
      const matches = [];
      nodes.get(node)?.traverse(part => {
        const index = part.morphTargetDictionary?.[key];
        if (Number.isInteger(index) && index < part.morphTargetInfluences?.length) matches.push({ part, index, side });
      });
      return matches;
    });
    if (!meshes.length || meshes.some(parts => !parts.length)) continue;
    shapes[id] = { label, min, max, default: initial };
    const channels = meshes.flat();
    bindings.set(id, value => channels.forEach(({ part, index, side }) => {
      const weight = side === 'negative' ? Math.max(0, -value) : side === 'positive' ? Math.max(0, value) : value;
      part.morphTargetInfluences[index] = weight;
    }));
  }
  const deformPower = powerRoot && createPowerBodyDeformer(powerRoot, THREE);
  const powerIds = deformPower ? POWER_BODY_CONTROLS.map(({ id, ...control }) => {
    shapes[id] = control;
    return id;
  }) : [];
  const controlIds = [...bindings.keys(), ...powerIds];
  if (!controlIds.length) return;
  let appliedPower;
  return {
    garments, shapes,
    setPreviewColors: spec?.previewColors ? bindings.get('previewColors') : undefined,
    normalize(patch, base) {
      return Object.fromEntries(controlIds.map(id => {
        const legacyHips = deformPower && id === 'bt';
        const fallback = base?.[id] ?? (legacyHips ? base?.hips : undefined);
        const next = patch?.[id] ?? (legacyHips ? patch?.hips : undefined);
        if (Object.hasOwn(garments, id)) return [id, typeof next === 'boolean' ? next
          : typeof fallback === 'boolean' ? fallback : garments[id].default];
        const { min, max, default: initial } = shapes[id];
        return [id, limited(next, min, max, limited(fallback, min, max, initial))];
      }));
    },
    apply(settings) {
      for (const [id, apply] of bindings) apply(settings[id]);
      if (deformPower && powerIds.some(id => settings[id] !== appliedPower?.[id])) {
        deformPower(settings);
        appliedPower = settings;
      }
    },
  };
}

function nativeOpenPoseAnchors(bones, headProfile) {
  const headPosition = world(bones.head);
  const soleHeight = Math.min(world(bones.leftAnkle).y, world(bones.rightAnkle).y);
  const span = Math.max(.1, headPosition.y - soleHeight);
  const headGuide = Object.fromEntries(Object.entries({
    center: [0, .049, .008], front: [0, .037, .072],
    leftEye: [.021, .054, .055], rightEye: [-.021, .054, .055],
    leftEar: [.043, .034, -.006], rightEar: [-.043, .034, -.006],
    ...headProfile,
  }).map(([id, offset]) => [id, bones.head.worldToLocal(headPosition.clone().addScaledVector(vector(offset), span)).toArray()]));
  headGuide.facing = new THREE.Vector3(0, 0, 1)
    .applyQuaternion(bones.head.getWorldQuaternion(new THREE.Quaternion()).invert()).toArray();
  const footLandmarks = Object.fromEntries(['left', 'right'].map(side => {
    const ankle = bones[`${side}Ankle`];
    const toe = bones[`${side}Toe`];
    const anklePosition = world(ankle);
    const ballPosition = world(toe);
    const forward = ballPosition.clone().sub(anklePosition).setY(0);
    const length = THREE.MathUtils.clamp(forward.length(), span * .039, span * .115);
    if (forward.lengthSq() < 1e-8) forward.set(0, 0, 1);
    forward.normalize();
    const across = new THREE.Vector3(forward.z, 0, -forward.x);
    const medial = side === 'left' ? -1 : 1;
    const tip = ballPosition.clone().addScaledVector(forward, .54 * length);
    tip.y -= span * .009;
    const nativeTail = toe.userData.tailLength;
    if (nativeTail > 0) {
      const end = toe.localToWorld(new THREE.Vector3(0, nativeTail, 0));
      const extension = end.clone().sub(ballPosition).dot(forward);
      if (extension > .20 * length && extension < 1.15 * length) {
        tip.copy(end);
        tip.y -= span * .009;
      }
    }
    const heel = anklePosition.addScaledVector(forward, -.36 * length);
    heel.y = tip.y;
    return [side, {
      bigToe: toe.worldToLocal(tip.clone().addScaledVector(across, medial * .23 * length)).toArray(),
      smallToe: toe.worldToLocal(tip.clone().addScaledVector(across, -medial * .38 * length)
        .addScaledVector(forward, -.16 * length)).toArray(),
      heel: ankle.worldToLocal(heel).toArray(),
    }];
  }));
  return { headGuide, footLandmarks };
}

// Optional GLB accessors reuse all positions, skin weights and morphs of the authored mesh.
async function readPreviewLod(model, parser, id) {
  if (!['modular-female', 'modular-male', 'modular-petite'].includes(id)) return;
  const mesh = model.getObjectByProperty('isSkinnedMesh', true);
  const lod = mesh?.userData.eagleLod;
  if (!Number.isInteger(lod?.standard) || !Number.isInteger(lod?.light)) return;
  const { geometry } = mesh;
  const high = geometry.index;
  try {
    const [standard, light] = await Promise.all([lod.standard, lod.light].map(i => parser.getDependency('accessor', i)));
    const valid = index => index?.itemSize === 1 && !index.normalized && index.count > 0 && index.count % 3 === 0
      && (index.array instanceof Uint16Array || index.array instanceof Uint32Array)
      && !index.array.some(i => i >= geometry.attributes.position.count);
    if (valid(standard) && valid(light) && high.count > standard.count && standard.count > light.count) {
      return { geometry, high, standard, light };
    }
  } catch (error) {
    console.warn('Eagle preview mesh unavailable, using full detail:', error.message);
  }
}

const fbxId = /^fbx-[a-f0-9]{64}$/;
const boneKey = name => name.split(/[:|]/).at(-1).toLowerCase().replace(/[^a-z0-9]/g, '')
  .replace(/^(?:mixamorig\d*|armature|bip0*1|jbipc|jbip)/, '');

function fbxHumanoid(model) {
  const nodes = new Map();
  const driven = new Set();
  const parts = [];
  model.traverse(node => {
    if (node.isSkinnedMesh && node.skeleton?.bones.length && node.geometry.attributes.skinWeight && node.geometry.attributes.skinIndex) {
      parts.push(node);
      const { skinWeight, skinIndex } = node.geometry.attributes;
      const weighted = new Set();
      for (let i = 0; i < skinWeight.count; i++) {
        for (let n = 0; n < 4; n++) if (skinWeight.getComponent(i, n) > 0) weighted.add(skinIndex.getComponent(i, n));
      }
      for (const index of weighted) {
        let bone = node.skeleton.bones[index];
        if (!bone) throw new Error('FBX 蒙皮权重指向缺失的骨骼。');
        while (bone && !driven.has(bone)) {
          driven.add(bone);
          bone = bone.parent;
        }
      }
    }
    if (!node.isBone) return;
    const key = boneKey(node.name);
    // FBXLoader can nest one identically named bone per mesh deformer.
    // Drive the outermost one so every original skeleton follows it.
    if (node.parent?.isBone && key === boneKey(node.parent.name)) return;
    if (!nodes.has(key)) nodes.set(key, []);
    nodes.get(key).push(node);
  });
  if (!parts.length) throw new Error('FBX 需要带蒙皮权重的人形骨架，未发现可驱动的网格。');
  const find = (...names) => {
    for (const name of names) {
      const matches = nodes.get(name)?.filter(bone => driven.has(bone));
      if (matches?.length > 1) throw new Error('FBX 包含多套同名骨架，请单独导出一个角色。');
      if (matches?.length) return matches[0];
    }
  };
  const bones = { pelvis: find('hips','pelvis','hip'), spine: find('spine','spine01','spine1'),
    chest: find('upperchest','spine03','spine2','spine02','chest','spine1'),
    neck: find('neck','neck01','neck1'), head: find('head','head01') };
  const fingers = {};
  const eyes = {};
  for (const side of ['left','right']) {
    const suffix = side[0];
    const sided = (...names) => find(...names.flatMap(name => [side+name, name+suffix, suffix+name, name+side]));
    bones[side+'Shoulder'] = sided('upperarm','arm');
    bones[side+'Elbow'] = sided('lowerarm','forearm');
    bones[side+'Wrist'] = sided('hand','wrist');
    bones[side+'Hip'] = sided('upperleg','upleg','thigh');
    bones[side+'Knee'] = sided('lowerleg','leg','calf','shin');
    bones[side+'Ankle'] = sided('foot','ankle');
    bones[side+'Toe'] = sided('toes','toebase','ball','toe','toe0');
    eyes[side] = sided('eye');
    for (const { id, digit, segment } of FINGER_JOINTS.filter(j => j.side === side)) {
      const part = ['proximal','intermediate','distal'][segment-1];
      const names = digit === 'pinky' ? ['pinky','little'] : [digit];
      const finger = sided(...names.flatMap(name => [name+part, 'hand'+name+segment, name+'0'+segment, name+segment]));
      if (finger) fingers[id] = finger;
    }
  }
  const missing = Object.keys(bones).filter(id => !bones[id]);
  if (missing.length) throw new Error('未匹配到可驱动的 FBX 关节（' + missing.map(id => labels[id]).join('、') +
    '）。请检查 Hips、Spine、Chest、四肢和脚趾的命名与蒙皮权重。');
  for (const [id, parent] of rigDefinition) {
    if (!parent) continue;
    const bone = bones[id];
    if (bone === bones[parent] || !bones[parent].getObjectById(bone.id)) {
      throw new Error('FBX 骨架层级不匹配，请检查' + labels[parent] + '和' + labels[id] + '的父子关系。');
    }
  }
  return { bones, fingers, eyes, parts };
}

function flattenFbxMorphs(mesh) {
  // The editor drives this import with bones. Hundreds of unused facial morphs
  // would otherwise exceed GPU texture-layer limits even at zero influence.
  if (!mesh.morphTargetInfluences?.length) return;
  const g = mesh.geometry;
  if (mesh.morphTargetInfluences.some(value => value !== 0)) {
    const vertex = new THREE.Vector3();
    const positions = g.attributes.position.clone();
    for (let i = 0; i < positions.count; i++) {
      THREE.Mesh.prototype.getVertexPosition.call(mesh, i, vertex);
      positions.setXYZ(i, vertex.x, vertex.y, vertex.z);
    }
    g.setAttribute('position', positions);
    g.computeVertexNormals();
    g.boundingBox = g.boundingSphere = null;
  }
  g.morphAttributes = {};
  mesh.morphTargetDictionary = {};
  mesh.morphTargetInfluences = [];
}

export function bindFbxRig(model) {
  const { bones, fingers, eyes, parts } = fbxHumanoid(model);
  model.traverse(node => {
    if (node.isLight) node.visible = false;
    if (!node.isMesh) return;
    flattenFbxMorphs(node);
    if (!node.geometry.attributes.normal) node.geometry.computeVertexNormals();
    node.material = whiteMaterial;
    node.frustumCulled = false;
  });
  const root = new THREE.Group(), space = new THREE.Group();
  root.add(space);
  space.add(model);
  root.updateMatrixWorld(true);
  // Read units from the skeleton, not props or hair extending past the body.
  const ankles = world(bones.leftAnkle).lerp(world(bones.rightAnkle), .5);
  const bodyUp = world(bones.neck).sub(ankles);
  const span = bodyUp.length();
  if (!(span > 1e-6) || !Number.isFinite(span)) throw new Error('FBX 身高或绑定姿态无效。');
  const metres = 10 ** Math.round(Math.log10(1.45 / span));
  const scale = span * metres >= .6 && span * metres <= 2.5 ? metres : 1.45 / span;
  bodyUp.normalize();
  if (bodyUp.y > .95) bodyUp.set(0,1,0);
  const across = world(bones.leftHip).sub(world(bones.rightHip)).projectOnPlane(bodyUp).normalize();
  if (across.lengthSq() < .5) throw new Error('FBX 左右髋关节重合，无法判断模型朝向。');
  const forward = across.clone().cross(bodyUp);
  space.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, bodyUp, forward)).invert();
  space.scale.setScalar(scale);
  space.position.copy(ankles).applyQuaternion(space.quaternion).multiplyScalar(-scale);
  root.updateMatrixWorld(true);
  for (const [id, bone] of Object.entries(fingers)) {
    const { side, segment } = fingerById.get(id);
    if (!bones[side+'Wrist'].getObjectById(bone.id)) continue;
    bone.userData.fbxName = bone.name;
    bone.name = id;
    if (segment === 3) {
      const end = bone.children.find(child => child.isBone && child.position.lengthSq() > 1e-9);
      const tip = end ? world(end) : world(bone).lerp(world(bone.parent), -.8);
      bone.userData.fingerTip = bone.worldToLocal(tip).toArray();
    }
  }
  // Lower a horizontal T-pose in world axes, preserving every twist bone,
  // skin binding, current component transform and the original file.
  for (const [side, sign] of [['left',1], ['right',-1]]) {
    const upper = bones[side+'Shoulder'];
    const line = world(bones[side+'Wrist']).sub(world(upper)).normalize();
    if (sign * line.x < .94 || Math.abs(line.y) > .23) continue;
    const change = new THREE.Quaternion().setFromUnitVectors(line, new THREE.Vector3(sign*.28,-1,.08).normalize());
    const parent = upper.parent.getWorldQuaternion(new THREE.Quaternion()).normalize();
    upper.quaternion.premultiply(parent.clone().invert().multiply(change).multiply(parent)).normalize();
  }
  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(space, true);
  const bindHeight = bounds.max.y - bounds.min.y;
  if (!Number.isFinite(bindHeight) || bindHeight < .3 || bindHeight > 8) throw new Error('FBX 的蒙皮范围异常，请检查绑定姿态和单位。');
  space.position.y -= bounds.min.y;
  root.updateMatrixWorld(true);
  const openPoseAnchors = nativeOpenPoseAnchors(bones);
  for (const side of ['left','right']) {
    if (eyes[side]) openPoseAnchors.headGuide[side+'Eye'] = bones.head.worldToLocal(world(eyes[side])).toArray();
  }
  root.userData.footLandmarks = openPoseAnchors.footLandmarks;
  return { root, bones, rest: restOf(bones), openPoseAnchors, bindHeight, fbxParts: parts.length };
}

async function importFbxRig(id) {
  const source = await import('./local-fbx.js').catch(() => {
    throw new Error('请重启 ComfyUI 后再导入本机 FBX。');
  });
  const { scene, name } = await source.loadLocalFbx(id);
  return { ...bindFbxRig(scene), fbxName: name };
}

async function skinnedModel(asset = './assets/quaternius-mannequin.glb', {
  id, boneNames = {}, fingerNames = {}, appearance, headProfile, groundOrigin,
} = {}) {
  const { scene: model, parser } = await new GLTFLoader().loadAsync(asset);
  const previewLod = await readPreviewLod(model, parser, id);
  if (id === POWER_MODEL_ID) splitPowerClothing(model, THREE);
  const bones = {};
  const sourceBones = new Map();
  let skinned = false;
  model.traverse(node => {
    if (node.isBone) sourceBones.set(node.userData.name ?? node.name, node);
    if (node.isMesh) {
      if (!appearance?.previewColors) node.material = volumeModels.has(id) ? humanMaterial : whiteMaterial;
      node.frustumCulled = false;
      skinned ||= Boolean(node.isSkinnedMesh);
    }
  });
  if (!skinned) throw new Error('绑定模型缺少蒙皮网格。');
  const requireBone = name => {
    const bone = sourceBones.get(name);
    if (!bone) throw new Error(`绑定模型缺少骨骼 ${name}`);
    return bone;
  };
  for (const [id, , name] of rigDefinition) {
    bones[id] = requireBone(boneNames[id] ?? name);
  }
  for (const [id, name] of Object.entries(fingerNames)) {
    // Finger edits and saved deltas use the same joint IDs on every base model.
    requireBone(name).name = id;
  }
  const root = new THREE.Group();
  root.add(model);
  model.updateMatrixWorld(true);
  // Keep a rig authored at floor centre aligned even when an optional prop extends to one side.
  if (!groundOrigin) {
    const bounds = new THREE.Box3().setFromObject(model);
    const center = bounds.getCenter(new THREE.Vector3());
    model.position.sub(new THREE.Vector3(center.x, bounds.min.y, center.z));
  }
  const rest = restOf(bones);
  const modularBody = createModularBody(model, sourceBones);
  if (modularBody && volumeModels.has(id)) addForearmRoll(model.getObjectByProperty('isSkinnedMesh', true), THREE);
  const setModularBody = modularBody ? settings => {
    modularBody.apply(settings);
    for (const [id, bone] of Object.entries(bones)) rest[id].copy(bone.quaternion);
  } : undefined;
  const openPoseAnchors = Object.keys(boneNames).length ? nativeOpenPoseAnchors(bones, headProfile) : {};
  // The ball and distal joints have different local frames. Calibrate toe marks
  // in distal space so the OpenPose tips follow the new hinge.
  for (const side of chestSides) {
    const tip = sourceBones.get('toe_tip_' + side[0]);
    const anchor = openPoseAnchors.footLandmarks?.[side];
    if (!tip || !anchor) continue;
    const sign = side === 'left' ? 1 : -1;
    const scale = id === 'modular-petite' ? 1.5 / 1.588 : 1;
    anchor.bigToe = [-sign*.018, -.005, .026].map(n => n * scale);
    anchor.smallToe = [sign*.025, -.005, .011].map(n => n * scale);
  }
  const soft = modularBody?.controls.ChestLift ? createChestDriver(sourceBones) : {};
  return { root, bones, rest, modularBody, setModularBody, openPoseAnchors, previewLod, ...soft,
    appearance: createLocalAppearance(model, appearance, id === POWER_MODEL_ID ? root : undefined) };
}

function createChestDriver(bones) {
  const joints = Object.fromEntries(chestSides.map(side => {
    const bone = bones.get('chest_soft_' + side[0]);
    const axes = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
    return [side, { bone, axes, rest: bone.position.clone() }];
  }));
  return {
    // Sample the attachment, not the displaced mesh, so there is no feedback.
    chestTracks() {
      return chestSides.flatMap(side => {
        const { bone, rest } = joints[side];
        const arm = bones.get('lowerarm_' + side[0]);
        return bone.parent.localToWorld(rest.clone()).lerp(world(arm), .06).toArray();
      });
    },
    localChestMotion(value) {
      return Object.fromEntries(chestSides.map(side => {
        const { bone, axes } = joints[side];
        const inverse = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
        const local = vector(value[side]).applyQuaternion(inverse).applyQuaternion(axes.clone().invert());
        return [side, local.toArray()];
      }));
    },
    setChestArticulation(offsets) {
      for (const [side, { bone, axes, rest }] of Object.entries(joints)) {
        bone.position.copy(rest).add(vector(offsets[side]).applyQuaternion(axes));
        bone.updateWorldMatrix(true, false);
      }
    },
    chestOffsetAtWorld(side, point) {
      const { bone, axes, rest } = joints[side];
      return bone.parent.worldToLocal(point.clone()).sub(rest).applyQuaternion(axes.clone().invert())
        .clampLength(0, maxChestOffset).toArray();
    },
  };
}

async function staticModel(asset, meshAsset, appearance) {
  const { scene: surface } = await new GLTFLoader().loadAsync(asset);
  surface.traverse(node => {
    if (!node.isMesh) return;
    if (!node.geometry.getAttribute('normal')) node.geometry.computeVertexNormals();
    node.material = whiteMaterial;
  });
  const bounds = new THREE.Box3().setFromObject(surface);
  const size = bounds.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(span) || span < 1e-6) throw new Error('角色网格为空或尺寸无效。');
  const scale = 1.78 / span;
  const groundCenter = bounds.getCenter(new THREE.Vector3());
  groundCenter.y = bounds.min.y;
  const container = new THREE.Group();
  container.add(surface);
  container.scale.setScalar(scale);
  container.position.copy(groundCenter).multiplyScalar(-scale);
  const rig = segmentModel(false);
  rig.root.add(container);
  return { ...rig, meshAsset, staticMeshBounds: new THREE.Box3().setFromObject(container),
    appearance: createLocalAppearance(surface, appearance) };
}

async function readLocalCatalog() {
  const response = await fetch(localModelCatalog);
  if (response.status === 404) return {};
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const entries = await response.json();
  if (!Array.isArray(entries)) throw new Error('本机模型目录格式无效。');
  return Object.fromEntries(entries.filter(entry =>
    typeof entry?.id === 'string' && /^[a-z][a-z0-9-]{1,70}$/u.test(entry.id) && typeof entry.name === 'string'
  ).map(entry => [entry.id, { ...entry, asset: `./assets/local-models/${entry.id}.glb` }]));
}

export function standingTorsoTargets(points) {
  const targets = { pelvis: points.pelvis.slice() };
  const hipDepth = (points.leftHip[2] + points.rightHip[2]) / 2;
  const rise = points.head[1] - points.pelvis[1];
  const depths = [
    ['pelvis', 'spine', points.pelvis[2] + .6 * (points.spine[2] - points.pelvis[2])],
    ['spine', 'chest', hipDepth + .007 * rise],
    ['chest', 'neck', hipDepth - .02 * rise],
    ['neck', 'head', hipDepth + .015 * rise],
  ];
  for (const [from, to, depth] of depths) {
    const [x, y, z] = points[to].map((value, index) => value - points[from][index]);
    const sagittalLength = Math.hypot(y, z);
    const start = targets[from];
    const forward = limited(depth - start[2], -.95 * sagittalLength, .95 * sagittalLength, z);
    const up = Math.sqrt(sagittalLength ** 2 - forward ** 2);
    targets[to] = [start[0] + x, start[1] + up, start[2] + forward];
  }
  return targets;
}

function presetTargets(name) {
  const neutral = {
    pelvis: [0, 1, 0], spine: [0, 1.12, 0], chest: [0, 1.43, 0], neck: [0, 1.61, 0], head: [0, 1.72, 0],
    leftShoulder: [.21, 1.55, 0], leftElbow: [.31, 1.28, .018], leftWrist: [.31, 1.04, .052],
    rightShoulder: [-.21, 1.55, 0], rightElbow: [-.31, 1.28, .018], rightWrist: [-.31, 1.04, .052],
    leftHip: [.106, .98, 0], leftKnee: [.11, .55, .01], leftAnkle: [.115, .15, 0], leftToe: [.115, .10, .145],
    rightHip: [-.106, .98, 0], rightKnee: [-.11, .55, .01], rightAnkle: [-.115, .15, 0], rightToe: [-.115, .10, .145],
  };
  if (name === 'guard') return {
    ...neutral, leftElbow: [.44, 1.31, .15], leftWrist: [.24, 1.56, .36],
    rightElbow: [-.40, 1.29, .12], rightWrist: [-.14, 1.60, .31],
    leftKnee: [.24, .57, .185], leftAnkle: [.29, .21, .21], leftToe: [.33, .16, .36],
    rightKnee: [-.25, .58, -.08], rightAnkle: [-.29, .21, -.27], rightToe: [-.36, .16, -.12],
  };
  if (name === 'stride') return {
    ...neutral, leftElbow: [.29, 1.28, -.16], leftWrist: [.30, 1.04, -.22],
    rightElbow: [-.29, 1.32, .18], rightWrist: [-.28, 1.22, .40],
    leftKnee: [.13, .59, .24], leftAnkle: [.14, .22, .31], leftToe: [.15, .17, .45],
    rightKnee: [-.15, .62, -.24], rightAnkle: [-.14, .25, -.36], rightToe: [-.14, .17, -.27],
  };
  return neutral;
}

const depthMaterial = new THREE.ShaderMaterial({
  uniforms: { nearSurface: { value: 0 }, farSurface: { value: 1 } },
  vertexShader: `
    #include <common>
    #include <morphtarget_pars_vertex>
    #include <skinning_pars_vertex>
    varying float surfaceDistance;
    void main() {
      #include <skinbase_vertex>
      #include <morphinstance_vertex>
      #include <begin_vertex>
      #include <morphtarget_vertex>
      #include <skinning_vertex>
      vec4 cameraPoint = modelViewMatrix * vec4(transformed, 1.);
      surfaceDistance = -cameraPoint.z;
      gl_Position = projectionMatrix * cameraPoint;
    }`,
  fragmentShader: `
    uniform float nearSurface;
    uniform float farSurface;
    varying float surfaceDistance;
    void main() {
      float level = mix(0.18, 1.0, 1.0 - clamp((surfaceDistance - nearSurface) / (farSurface - nearSurface), 0., 1.));
      gl_FragColor = vec4(vec3(level), 1.);
    }`,
});
const humanDepthMaterial = enableVolumeSkinning(depthMaterial.clone());

// Vertical film gate stays fixed as the output aspect ratio changes.
const SENSOR_HEIGHT_MM = 24;
export const focalFromFov = fov => SENSOR_HEIGHT_MM / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
export const fovFromFocal = mm => limited(2 * THREE.MathUtils.radToDeg(Math.atan(SENSOR_HEIGHT_MM / (2 * mm))), 10, 115, 34);

const neutralLens = Object.freeze({ roll: 0, fisheye: 0, depthOfField: false, aperture: 4, focusDistance: 4 });
const lensPresets = {
  standard: { mm: 50 }, wide: { mm: 24 }, dutch: { mm: 35, roll: 20, frame: 2.45 },
  portrait: { mm: 85, aperture: 1.8, frame: 1.16, headroom: .08 },
  telephoto: { mm: 135, aperture: 2.8, frame: 1.5, headroom: .075 },
  low: { mm: 28, pitch: -22, frame: 2.48 }, high: { mm: 35, pitch: 35, frame: 2.5 },
  overhead: { mm: 28, pitch: 85, frame: 1.74 }, fisheye: { mm: 12, fisheye: 1, frame: 2.95 },
};

// OrbitControls rebuilds lookAt on every update. Roll in the local frame after
// each lookAt so controls, raycasting, rendering and exported matrices agree.
class StudioCamera extends THREE.PerspectiveCamera {
  roll = 0;
  lookAt(...args) {
    super.lookAt(...args);
    if (this.roll) this.rotateZ(THREE.MathUtils.degToRad(this.roll));
  }
  copy(source, recursive) {
    super.copy(source, recursive);
    this.roll = source.roll;
    return this;
  }
}

function lensSettings(patch, previous) {
  return {
    roll: limited(patch.roll, -180, 180, previous.roll),
    fisheye: limited(patch.fisheye, 0, 1, previous.fisheye),
    depthOfField: typeof patch.depthOfField === 'boolean' ? patch.depthOfField : previous.depthOfField,
    aperture: limited(patch.aperture, 1, 22, previous.aperture),
    focusDistance: limited(patch.focusDistance, .1, 30, previous.focusDistance),
  };
}

// Fraction of half the composition diagonal, independent of viewport letterboxing.
// k controls an arctangent barrel projection with a fixed diagonal field of view.
const fishK = amount => 1.6 * amount;
export function distortLensPoint(point, amount, aspect, diagonal, inverse = false) {
  const k = fishK(amount);
  if (k <= 1e-5) return point;
  const radius = Math.hypot(point.x * aspect, point.y) / diagonal;
  if (radius > 1e-8 && radius < 1) {
    const projected = inverse ? Math.tan(radius * Math.atan(k)) / k : Math.atan(radius * k) / Math.atan(k);
    point.x *= projected / radius;
    point.y *= projected / radius;
  }
  return point;
}

export function depthSilhouette(canvas) {
  const { width, height } = canvas;
  const context = canvas.getContext('2d');
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  // Bound temporary memory on large exports. Depth background is black, the
  // nearest and farthest visible surfaces both have non-zero values.
  for (let row = 0; row < height; row += 1024) {
    const rows = Math.min(1024, height - row);
    const { data } = context.getImageData(0, row, width, rows);
    for (let y = 0; y < rows; y++) {
      const offset = y * width * 4;
      let first = 0, last = width - 1;
      while (first < width && data[offset + first * 4] <= 8) first++;
      if (first === width) continue;
      while (last > first && data[offset + last * 4] <= 8) last--;
      x0 = Math.min(x0, first);
      x1 = Math.max(x1, last);
      y0 = Math.min(y0, row + y);
      y1 = row + y;
    }
  }
  return x1 < x0 ? null : [x0, y0, x1 + 1, y1 + 1];
}

// Post-process the actual 3D depth buffer. The editor and still renderer own
// separate GL contexts. Neither allocates a target until an optical effect is used.
function createLensPass(renderer) {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const uniforms = Object.fromEntries(['frameColor', 'frameDepth', 'overlay', 'hasOverlay', 'depthMap',
    'curve', 'aspect', 'diagonal', 'nearZ', 'farZ', 'focus', 'coc', 'blurLimit'].map(key => [key, { value: null }]));
  const material = new THREE.ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false,
    vertexShader: `
      varying vec2 screenUV;
      void main() {
        screenUV = uv;
        gl_Position = vec4(position.xy, 0., 1.);
      }`,
    fragmentShader: `
      varying vec2 screenUV;
      uniform sampler2D frameColor, frameDepth, overlay;
      uniform bool hasOverlay, depthMap;
      uniform float curve, aspect, diagonal, nearZ, farZ, focus, coc, blurLimit;
      float eyeDepth(vec2 coord) {
        float d = texture2D(frameDepth, coord).r;
        return nearZ * farZ / (farZ - d * (farZ - nearZ));
      }
      void main() {
        vec2 xy = screenUV * 2.0 - 1.0;
        float r = length(xy * vec2(aspect, 1.0)) / diagonal;
        if (curve > .00001 && r > .00000001 && r < 1.) {
          xy *= tan(r * atan(curve)) / (r * curve);
        }
        vec2 uv0 = xy * .5 + .5;
        vec3 color = texture2D(frameColor, uv0).rgb;
        // Depth output stays linear and sharp even for a wide-open aperture.
        if (depthMap) { gl_FragColor = vec4(color, 1.); return; }
        float z = eyeDepth(uv0);
        float radius = min(blurLimit, coc * abs(1. - focus / z));
        float surface = z < farZ * .999 ? 1. : 0.;
        // The solid clear color has no geometry. Do not spread partially
        // covered edge samples across this plane with a far-field blur.
        if (radius > .0002 && surface > .5) {
          float total = 1.;
          vec2 dir = vec2(1.,0.);
          // Golden-angle disk. Reject unrelated foreground from a blurred
          // background sample, keeping the in-focus silhouette clean.
          for (int i = 0; i < 32; ++i) {
            dir = mat2(-.737369, .67549, -.67549, -.737369) * dir;
            vec2 p = uv0 + dir * vec2(1. / aspect, 1.) * radius * sqrt((float(i) + .5) / 32.);
            float other = eyeDepth(p);
            float w = smoothstep(-.09, -.01, (other - z) / z);
            color += texture2D(frameColor, p).rgb * w;
            surface += other < farZ * .999 ? w : 0.;
            total += w;
          }
          color /= total;
          surface /= total;
        }
        gl_FragColor = vec4(color, 1.);
        #include <tonemapping_fragment>
        gl_FragColor.rgb = mix(color, gl_FragColor.rgb, surface);
        if (hasOverlay) {
          vec4 guides = texture2D(overlay, uv0);
          gl_FragColor.rgb = gl_FragColor.rgb * (1. - guides.a) + guides.rgb;
        }
        #include <colorspace_fragment>
      }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const size = new THREE.Vector2();
  let target, guides;
  function release() {
    target?.dispose();
    guides?.dispose();
    target = guides = null;
  }
  function draw(scene, view, lens, diagonal, depthMap, helpers, body, grid) {
    const { x: width, y: height } = renderer.getDrawingBufferSize(size);
    const samples = width * height <= 2500000 ? 2 : 0;
    if (!target || target.width !== width || target.height !== height) {
      release();
      target = new THREE.WebGLRenderTarget(width, height, {
        type: renderer.extensions.has('EXT_color_buffer_float') ? THREE.HalfFloatType : THREE.UnsignedByteType,
        depthTexture: new THREE.DepthTexture(width, height), samples,
      });
    }
    const old = renderer.getRenderTarget();
    const visible = helpers?.filter(obj => obj.visible) || [];
    const { background } = scene;
    const [showBody, showGrid] = [body.visible, grid.visible];
    try {
      visible.forEach(obj => { obj.visible = false; });
      renderer.setRenderTarget(target);
      renderer.render(scene, view);
      if (visible.length) {
        guides ||= new THREE.WebGLRenderTarget(width, height, { samples });
        visible.forEach(obj => { obj.visible = true; });
        body.visible = grid.visible = false;
        scene.background = null;
        renderer.setRenderTarget(guides);
        renderer.render(scene, view);
      }
    } finally {
      scene.background = background;
      body.visible = showBody;
      grid.visible = showGrid;
      visible.forEach(obj => { obj.visible = true; });
      renderer.setRenderTarget(old);
    }
    // Thin-lens circle-of-confusion radius as a fraction of the full viewport height.
    const f = focalFromFov(view.fov) / 1000;
    const focus = Math.max(lens.focusDistance, f + .001);
    const coc = lens.depthOfField ? view.zoom * f * f / (2 * lens.aperture * (focus - f) * SENSOR_HEIGHT_MM / 1000) : 0;
    const values = { frameColor: target.texture, frameDepth: target.depthTexture, overlay: guides?.texture || null,
      hasOverlay: Boolean(visible.length), depthMap, curve: fishK(lens.fisheye), aspect: view.aspect,
      diagonal, nearZ: view.near, farZ: view.far, focus, coc, blurLimit: view.zoom * .023 };
    for (const [key, value] of Object.entries(values)) uniforms[key].value = value;
    renderer.render(quad, camera);
  }
  return { draw, release };
}

// Manual animation stores only editable pose, optics and lighting channels.
// No nested editor snapshots, derived projection matrices or body profiles.
export function poseKey(state, frame) {
  const { model, angles, position, actorRotation, jointOffsets, fingerRotations, lighting } = state;
  const { position: eye, target, fov, roll, depthOfField, fisheye, focusDistance, aperture } = state.camera;
  return structuredClone({ model, frame, angles, position, actorRotation, jointOffsets, fingerRotations, lighting,
    camera: { position: eye, target, fov, roll, depthOfField, fisheye, focusDistance, aperture } });
}

function readClips(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  if (JSON.stringify(data).length > 2500000) throw new Error('关键帧数据过大，请减少关键帧数量。');
  const clips = {};
  for (const [id, clip] of Object.entries(data)) {
    if (!/^[a-z][a-z0-9-]{1,70}$/.test(id) || id !== clip?.model || !Array.isArray(clip.keys)) continue;
    const fps = Math.round(limited(clip.fps, 1, 60, 30));
    const duration = Math.round(limited(clip.duration, 1 / fps, 60, 5) * fps) / fps;
    const frame = Math.round(limited(clip.frame, 0, duration * fps, 0));
    const keys = new Map();
    for (const key of clip.keys) {
      if (key?.model !== id || !Number.isInteger(key.frame) || key.frame < 0 || key.frame > Math.round(duration * fps)
          || !key.angles || !Object.values(key.angles).every(triple) || !triple(key.actorRotation) || !triple(key.position)
          || !triple(key.camera?.position) || !triple(key.camera?.target)) continue;
      const safe = poseKey(key, key.frame);
      safe.angles = Object.fromEntries(JOINTS.map(({ id }) => [id, safe.angles[id] || [0,0,0]]));
      safe.jointOffsets = normalizeTorsoOffsets(key.jointOffsets);
      safe.fingerRotations = Object.fromEntries(Object.entries(key.fingerRotations || {}).filter(([id, q]) =>
        fingerById.has(id) && Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && Math.hypot(...q) > .1));
      safe.lighting = normalizePoseLighting(key.lighting);
      safe.camera = { ...safe.camera, ...lensSettings(key.camera, neutralLens), fov: limited(key.camera.fov, 10, 115, 34) };
      keys.set(key.frame, safe);
    }
    clips[id] = { model: id, fps, duration, frame, keys: [...keys.values()].sort((a,b) => a.frame - b.frame) };
  }
  return clips;
}

export function samplePoseClip(clip, frame) {
  if (!clip?.keys.length) return;
  const { keys } = clip;
  const i = keys.findIndex(key => key.frame >= frame);
  const b = i < 0 ? keys.at(-1) : keys[i];
  const a = i <= 0 ? b : keys[i-1];
  if (a.model !== clip.model || b.model !== clip.model) return;
  const t = a === b ? 0 : (frame - a.frame) / (b.frame - a.frame);
  const mix = (x, y) => x + t * (y - x);
  const turn = (x, y) => wrap(x + t * wrap(y - x));
  const vec = (x, y, fn = mix) => x.map((v, j) => fn(v, y[j]));
  const map = (x, y, fn) => Object.fromEntries(Object.keys(x).map(id => [id, fn(x[id], y[id])]));
  const near = t < .5 ? a : b;
  const fingers = {};
  for (const id of new Set([...Object.keys(a.fingerRotations), ...Object.keys(b.fingerRotations)])) {
    const quaternion = q => new THREE.Quaternion(...(q || [0,0,0,1])).normalize();
    fingers[id] = quaternion(a.fingerRotations[id]).slerp(quaternion(b.fingerRotations[id]), t).toArray();
  }
  const x = a.camera, y = b.camera;
  // Spherical camera orbit avoids passing through the actor on opposing shots.
  const orbitOf = c => new THREE.Spherical().setFromVector3(vector(c.position).sub(vector(c.target)));
  const u = orbitOf(x), v = orbitOf(y);
  const target = vec(x.target, y.target);
  const theta = u.theta + t * Math.atan2(Math.sin(v.theta-u.theta), Math.cos(v.theta-u.theta));
  const eye = new THREE.Vector3().setFromSphericalCoords(mix(u.radius,v.radius), mix(u.phi,v.phi), theta);
  const camera = { position: eye.add(vector(target)).toArray(), target, roll: turn(x.roll, y.roll),
    depthOfField: near.camera.depthOfField };
  for (const prop of ['fov', 'aperture', 'fisheye', 'focusDistance']) camera[prop] = mix(x[prop], y[prop]);
  const slots = map(a.lighting.slots, b.lighting.slots, (first, last) => ({
    ...(t < .5 ? first : last), intensity: mix(first.intensity, last.intensity),
    color: '#' + new THREE.Color(first.color).lerp(new THREE.Color(last.color), t).getHexString(),
    position: vec(first.position, last.position), targetPosition: vec(first.targetPosition, last.targetPosition),
    poleAzimuth: turn(first.poleAzimuth, last.poleAzimuth),
  }));
  return { position: vec(a.position,b.position), actorRotation: vec(a.actorRotation,b.actorRotation,turn),
    jointOffsets: map(a.jointOffsets,b.jointOffsets,vec), angles: map(a.angles,b.angles,(p,q) => vec(p,q,turn)),
    fingerRotations: fingers, poseSource: null, portraitId: null, footLocks: {}, camera,
    lighting: { ambient: mix(a.lighting.ambient,b.lighting.ambient), slots } };
}

export function configureOutputFrameProjection(camera, viewportWidth, viewportHeight, imageSize) {
  camera.aspect = viewportWidth / viewportHeight;
  if (!imageSize) {
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    return null;
  }
  const aspect = imageSize[0] / imageSize[1];
  const height = .94 * Math.min(viewportHeight, viewportWidth / aspect);
  const width = height * aspect;
  // A centered crop of the viewport must have the output camera's unit zoom and field of view.
  camera.zoom = height / viewportHeight;
  camera.updateProjectionMatrix();
  return { x: (viewportWidth - width) / 2, y: (viewportHeight - height) / 2, width, height };
}

export async function createPoseScene(canvas, callbacks = {},
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })) {
  let viewportFrame = null;
  let viewportInView = typeof IntersectionObserver !== 'function';

  function requestViewportRender() {
    if (viewportFrame === null && viewportInView && !document.hidden) {
      viewportFrame = requestAnimationFrame(renderViewport);
    }
  }

  function updateViewportVisibility() {
    if (viewportInView && !document.hidden) requestViewportRender();
    else if (viewportFrame !== null) {
      cancelAnimationFrame(viewportFrame);
      viewportFrame = null;
    }
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.28;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#151e27');
  renderer.setClearAlpha(0);
  const ambient = new THREE.HemisphereLight('#cfeeff', '#555044', 1.55);
  scene.add(ambient);
  const lightGuides = new THREE.Group();
  lightGuides.visible = false;
  const bulbGeometry = new THREE.SphereGeometry(.07, 14, 10);
  const lights = Object.fromEntries(LIGHT_SLOTS.map(id => {
    const light = new THREE.DirectionalLight(lightColors[id]);
    scene.add(light, light.target);
    const color = lightMarkerColors[id];
    const marker = new THREE.ArrowHelper(new THREE.Vector3(0, -1, 0), new THREE.Vector3(), .52, color, .14, .10);
    const bulb = new THREE.Mesh(bulbGeometry, new THREE.MeshBasicMaterial({ color, transparent: true, toneMapped: false }));
    bulb.userData.light = id;
    for (const object of [marker.line, marker.cone, bulb]) {
      object.material.transparent = true;
      object.material.depthTest = object.material.depthWrite = false;
      object.renderOrder = 14;
    }
    marker.add(bulb);
    lightGuides.add(marker);
    return [id, { light, marker, bulb }];
  }));
  scene.add(lightGuides);
  const grid = new THREE.GridHelper(10, 40, '#536975', '#263845');
  grid.position.y = -.009;
  scene.add(grid);

  const camera = new StudioCamera(34, 1, .03, 60);
  camera.position.set(2.15, 1.50, 4.25);
  const orbit = new OrbitControls(camera, canvas);
  orbit.target.set(0, .86, 0);
  orbit.enableDamping = true;
  orbit.minDistance = .18;
  orbit.maxDistance = 30;
  orbit.update();

  const gizmo = new TransformControls(camera, canvas);
  gizmo.setMode('rotate');
  gizmo.setSpace('local');
  gizmo.setSize(.72);
  gizmo.getHelper().renderOrder = 20;
  scene.add(gizmo.getHelper());
  const moveTarget = new THREE.Object3D();
  const guideRotationTarget = new THREE.Object3D();
  const lightMoveTarget = new THREE.Object3D();
  scene.add(moveTarget, guideRotationTarget, lightMoveTarget);
  const dotGeometry = new THREE.SphereGeometry(.018, 14, 10);
  const guideMaterial = (color, opacity, vertexColors = false) => new THREE.MeshBasicMaterial({
    color, opacity, vertexColors, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
  });
  const dotMaterials = Object.fromEntries(Object.entries(guideColors).map(([part, color]) => [part, guideMaterial(color, .98, true)]));
  const bodyDot = new THREE.RingGeometry(0, 1, 24, 4);
  const rim = [];
  for (let index = 0; index < bodyDot.attributes.position.count; index++) {
    const point = new THREE.Vector3().fromBufferAttribute(bodyDot.attributes.position, index);
    rim.push(...(point.length() > .9 ? [.015, .035, .09] : [1, 1, 1]));
  }
  bodyDot.setAttribute('color', new THREE.Float32BufferAttribute(rim, 3));
  const bodyDotOn = guideMaterial('#ffe497', 1, true);
  const dotOn = guideMaterial('#fff0b5', 1);
  const dotLocked = guideMaterial('#ffb74e', 1, true);
  const groundMarker = new THREE.Mesh(dotGeometry, dotOn);
  const groundRing = new THREE.Mesh(new THREE.TorusGeometry(.026, .0028, 8, 40), guideMaterial('#8edbff', 1));
  groundMarker.renderOrder = 10;
  groundRing.renderOrder = 11;
  groundMarker.add(groundRing);
  scene.add(groundMarker);
  const dots = new THREE.Group();
  scene.add(dots);
  const boneGuides = new THREE.Group();
  const boneGeometry = createBoneGuideGeometry();
  const lineGeometry = new THREE.CylinderGeometry(1, 1, 1, 8).translate(0, .5, 0);
  lineGeometry.setAttribute('color', new THREE.BufferAttribute(
    new Float32Array(lineGeometry.attributes.position.count * 3).fill(1), 3));
  // Picking uses the original shapes, independent of display style and thickness.
  // One shared proxy is enough because raycasts are synchronous.
  const hitProxy = new THREE.Mesh(dotGeometry, dotOn);
  function guideRaycast(raycaster, hits) {
    const link = Boolean(this.userData.parent);
    hitProxy.geometry = link ? boneGeometry : dotGeometry;
    hitProxy.quaternion.copy(this.quaternion);
    hitProxy.position.copy(this.position);
    // Diamond geometry has unit radius, the shared sphere is already scaled.
    const size = this.userData.hitSize / (link ? 1 : dotGeometry.parameters.radius);
    hitProxy.scale.set(size, link ? this.scale.y : size, size);
    hitProxy.updateMatrixWorld();
    const start = hits.length;
    hitProxy.raycast(raycaster, hits);
    for (let i = start; i < hits.length; ++i) hits[i].object = this;
  }
  const boneMaterials = Object.fromEntries(Object.entries(guideColors).map(([part, color]) => [part, guideMaterial(color, .91, true)]));
  const boneOn = guideMaterial('#badaff', .99, true);
  scene.add(boneGuides);
  for (const { id, parent } of JOINTS) {
    const part = boneGuidePart(id);
    const dot = new THREE.Mesh(bodyDot, dotMaterials[part]);
    dot.raycast = guideRaycast;
    dot.userData = { joint: id, part };
    dot.renderOrder = 10;
    dots.add(dot);
    if (parent) {
      const mesh = new THREE.Mesh(boneGeometry, boneMaterials[part]);
      mesh.userData = { joint: id, parent: id === 'neck' ? 'shoulderCenter' : parent, part };
      mesh.raycast = guideRaycast;
      mesh.renderOrder = 9;
      boneGuides.add(mesh);
    }
  }
  const fingerGuides = new THREE.Group();
  fingerGuides.visible = false;
  scene.add(fingerGuides);
  const fingerMarker = createFingerMarkerGeometry();
  const fingerStyle = (color, dot, link) => ({
    dot: guideMaterial(color, dot, true), link: guideMaterial(color, link, true),
  });
  const fingerStyles = Object.fromEntries(['leftArm', 'rightArm'].map(part => [part, {
    normal: fingerStyle(guideColors[part], .89, .63),
    muted: fingerStyle(guideColors[part], .47, .3),
  }]));
  const fingerOn = fingerStyle('#ffdc70', 1, .95);
  const fingerGuidePairs = FINGER_JOINTS.map(({ id, parent, side, digit, segment }) => {
    const part = boneGuidePart(parent);
    const dot = new THREE.Mesh(fingerMarker, fingerStyles[part].normal.dot);
    dot.userData = { joint: id, part, side };
    const link = new THREE.Mesh(boneGeometry, fingerStyles[part].normal.link);
    link.userData = { joint: id, part, side };
    fingerGuides.add(link, dot);
    const next = segment < 3 ? id.replace(`_0${segment}_`, `_0${segment + 1}_`) : id.replace('_03_', '_04_leaf_');
    return { id, part, side, digit, dot, link, next, end: new THREE.Vector3() };
  });
  const faceGuide = new THREE.Group();
  faceGuide.visible = false;
  scene.add(faceGuide);
  const facePointMaterial = guideMaterial('#d4eaff', 1);
  const noseMaterial = guideMaterial('#ffd079', 1);
  const faceLinkMaterial = guideMaterial('#5daaff', 1, true);
  const facePoints = ['rightEar','rightEye','front','leftEye','leftEar'].map((label, i) => {
    const dot = new THREE.Mesh(dotGeometry, i === 2 ? noseMaterial : facePointMaterial);
    dot.name = 'face-' + label;
    dot.renderOrder = 15;
    faceGuide.add(dot);
    return dot;
  });
  const faceLinks = facePoints.slice(1).map(() => {
    const link = new THREE.Mesh(boneGeometry, faceLinkMaterial);
    link.renderOrder = 14;
    faceGuide.add(link);
    return link;
  });
  function updateFaceGuide() {
    const head = active.bones.head;
    const guide = active.openPoseAnchors?.headGuide;
    const { faceLandmarks: face, headFrame } = active.root.userData;
    const half = headFrame?.half ?? [.082,.105,.10];
    const [y, z] = headFrame?.center ?? (model === 'segments' ? [.08,.012] : [.125,-.006]);
    const markers = guide || {
      front: face?.nose ?? [0,y-.014,z+half[2]],
      leftEye: face?.leftEye ?? [half[0]*.48,y+.028,z+half[2]*.84],
      rightEye: face?.rightEye ?? [-half[0]*.48,y+.028,z+half[2]*.84],
      leftEar: [half[0],y,z], rightEar: [-half[0],y,z],
    };
    const toward = camera.getWorldPosition(new THREE.Vector3()).sub(world(head)).normalize();
    const front = guide?.facing ? vector(guide.facing) : new THREE.Vector3(0,0,1);
    faceGuide.visible = front.transformDirection(head.matrixWorld).dot(toward) > -.08;
    if (!faceGuide.visible) return;
    const left = vector(markers.leftEar).sub(vector(markers.rightEar)).transformDirection(head.matrixWorld).dot(toward);
    ['rightEar','rightEye','front','leftEye','leftEar'].forEach((name,i) => {
      const dot = facePoints[i];
      dot.visible = i < 2 ? left < .48 : i > 2 ? left > -.48 : true;
      head.localToWorld(dot.position.fromArray(markers[name]));
      const units = pixelSize(dot.position);
      dot.scale.setScalar(THREE.MathUtils.clamp(.38, 1.7 * units / .018, 3.5 * units / .018)
        * (i === 2 ? 1.35 : 1) * detailScale());
    });
    faceLinks.forEach((link,i) => {
      const a = facePoints[i], b = facePoints[i+1];
      if (a.visible && b.visible) positionGuide(link,a.position,b.position,.005);
      else link.visible = false;
    });
  }
  const chestGuides = new THREE.Group();
  chestGuides.visible = false;
  scene.add(chestGuides);
  const chestDotMaterial = guideMaterial('#e2a1ff', 1);
  const chestBoneMaterial = guideMaterial('#be8af4', .86, true);
  const chestGuidePairs = chestSides.map(side => {
    const dot = new THREE.Mesh(dotGeometry, chestDotMaterial);
    dot.userData.joint = `chest_soft_${side[0]}`;
    dot.scale.setScalar(.67);
    dot.renderOrder = 12;
    const link = new THREE.Mesh(boneGeometry, chestBoneMaterial);
    link.renderOrder = 11;
    chestGuides.add(link, dot);
    return { name: `chest_soft_${side[0]}`, dot, link };
  });

  const prepare = value => withShoulderCenter(withToeBends(value));
  const models = {};
  const fingerBones = {};
  const modelLoads = new Map();
  const linkedMeshes = new Map();
  let lastLinkedDigest;
  let localModels = {};
  function registerModel(id, rig) {
    fingerBones[id] = new Map(FINGER_JOINTS.map(({ id: joint }) => [joint, rig.root.getObjectByName(joint)])
      .filter(([, bone]) => bone?.isBone));
    rig.fingerAxes = fingerAxes(rig);
    rig.limits = bindJointLimits(rig);
    models[id] = rig;
  }
  function ensureModel(id, meshAsset = lastLinkedDigest) {
    if (retiredBuiltinModels.has(id) && !Object.hasOwn(localModels, id)) {
      return retryHumanModel().then(() => true);
    }
    if (id === 'human') return retryHumanModel();
    const linked = id === linkedMeshModel;
    if (linked && (typeof meshAsset !== 'string' || !meshDigestPattern.test(meshAsset))) {
      return Promise.reject(new Error('连线网格的保存标识无效。'));
    }
    if (linked ? linkedMeshes.has(meshAsset) : Object.hasOwn(models, id)) return Promise.resolve(true);
    const spec = linked ? {
      asset: new URL(`../model_assets/${meshAsset}`, location.href).href, name: '连线网格', rigless: true,
    } : (Object.hasOwn(modularModels, id) ? {
      ...modularModels[id], id, boneNames: modularBoneNames,
    } : Object.hasOwn(localModels, id) ? localModels[id] : null);
    const fbx = fbxId.test(id);
    if (!spec && !fbx) return Promise.resolve(false);
    const key = linked ? meshAsset : id;
    if (modelLoads.has(key)) return modelLoads.get(key);
    const load = fbx ? importFbxRig(id) : spec.rigless ? staticModel(spec.asset, linked ? meshAsset : undefined, spec.appearance) : skinnedModel(spec.asset, spec);
    const pending = load.then(value => {
      const rig = prepare(value);
      if (linked) {
        linkedMeshes.set(meshAsset, rig);
        if (!lastLinkedDigest) lastLinkedDigest = meshAsset;
        fingerBones[id] ||= new Map();
      } else {
        registerModel(id, rig);
        if (fbx) localModels[id] = { id, name: rig.fbxName, bindHeight: rig.bindHeight };
      }
      return true;
    }).catch(error => {
      throw new Error(`无法加载${spec?.name || "本机 FBX"}。${error.message}`, { cause: error });
    }).finally(() => { modelLoads.delete(key); });
    modelLoads.set(key, pending);
    return pending;
  }
  let humanModelError = '';
  let humanModelLoad = null;
  function retryHumanModel() {
    if (models.human) return Promise.resolve(true);
    if (humanModelLoad) return humanModelLoad;
    humanModelLoad = createHumanModel(rigDefinition, humanMaterial).then(value => {
      registerModel('human', prepare(value));
      humanModelError = '';
      return true;
    }).catch(error => {
      const message = error?.message || '';
      humanModelError = /^(?:无法加载成人白模资源|白模(?:资源|形态|面索引)|成人白模)/u.test(message) ? message
        : error?.name === 'TypeError' ? '无法读取成人白模资源。' : '成人白模初始化失败。';
      console.warn('Eagle human rig:', message);
      return false;
    }).finally(() => { humanModelLoad = null; });
    return humanModelLoad;
  }
  registerModel('segments', prepare(segmentModel()));
  await Promise.all([
    skinnedModel().then(value => { registerModel('quaternius', withQuaterniusGuideAnchors(prepare(value))); })
      .catch(error => console.warn('Eagle rig fallback:', error.message)),
    retryHumanModel(),
    readLocalCatalog().then(entries => { Object.assign(localModels, entries); })
      .catch(error => console.warn('Eagle local model catalog:', error.message)),
  ]);
  try {
    // Even accessing the IndexedDB getter can throw in a storage-restricted frame.
    if (typeof indexedDB !== 'undefined') {
      const { listLocalFbx } = await import('./local-fbx.js');
      for (const { id, name } of await listLocalFbx()) if (fbxId.test(id)) localModels[id] = { id, name };
    }
  } catch { /* An older server or disabled IndexedDB must not block the built-in models. */ }
  const defaultModel = () => models.human ? 'human' : models.quaternius ? 'quaternius' : 'segments';
  let model = defaultModel();
  let active = models[model];
  let profile = 'studio';
  let tool = 'rotate';
  let selection = null;
  let angles = rotations();
  const bodyProfiles = { female: bodyProfile('female'), male: bodyProfile('male') };
  let body = bodyProfiles.female;
  let modularBodyProfiles = {};
  let modelAppearance = {};
  let position = [0, 0, 0];
  let actorRotation = [0, 0, 0];
  let jointOffsets = normalizeTorsoOffsets();
  let chestControls = normalizeChestControls();
  let chestMotion;
  let appliedChest;
  let navigation = { ...defaultNavigation };
  let imageSize = DEFAULT_POSE_IMAGE_SIZE.slice();
  let imageAspectLock = null;
  let whiteBackground = DEFAULT_WHITE_BACKGROUND;
  let viewportWidth = 0;
  let viewportHeight = 0;
  let lighting = normalizePoseLighting();
  let lightSelection = 'key';
  let lightComposition;
  let pelvisFollow = .65;
  let footLocks = { left: null, right: null };
  let jointLimits = true;
  let handContact = true;
  let groundSnap = false;
  let gizmoScale = 1;
  let skeletonScale = .65;
  let skeletonStyle = 'diamond';
  let previewQuality = 'auto';
  let keyframes = {};
  const currentClip = () => keyframes[model] || { model, fps: 30, duration: 5, frame: 0, keys: [] };
  function replaceClip(clip) {
    if (clip.model === model) keyframes = readClips({ ...keyframes, [model]: clip });
  }
  function seekClip(frame) {
    const clip = currentClip();
    clip.frame = Math.round(limited(frame, 0, clip.duration * clip.fps, 0));
    keyframes[model] = clip;
    const sample = samplePoseClip(clip, clip.frame);
    if (sample) setState(sample);
  }
  let landmarks = { hands: true, feet: true, face: true };
  let viewGuides = { skeleton: true, light: false };
  let poseSource = null;
  let portraitId = null;
  let fingerRotations = {};
  const fingerRest = new Map();
  const fingerAngles = new Map();
  let shots = [];
  let activeShot = '';
  let moveEdit;
  let exportRenderer;
  let suppressView = false;
  // Preserve authored bind transforms. Only this wrapper turns around the soles.
  const actorPivot = new THREE.Group();
  actorPivot.add(active.root);
  scene.add(actorPivot);

  function getFingerBone(id) { return fingerBones[model].get(id); }
  function getHandJoints(side) {
    return FINGER_JOINTS.filter(joint => joint.side === side && getFingerBone(joint.id)).map(({ id }) => id);
  }
  function getJoint(id) {
    if (id === GROUND_PIVOT.id) return actorRotation.slice();
    if (Object.hasOwn(CHEST_HANDLES, id)) return null;
    if (getFingerBone(id)) return getFingerAngles(id);
    return angles[id]?.slice() || [0, 0, 0];
  }


  function detailScale() {
    return Math.sqrt(skeletonScale / .65);
  }
  function updateFingerGuides(hand) {
    const up = new THREE.Vector3(0, 1, 0);
    const axis = new THREE.Vector3();
    const focus = fingerById.get(selection)?.digit;
    camera.updateMatrixWorld();
    for (const { id, part, side, digit, dot, link, next, end } of fingerGuidePairs) {
      const bone = side === hand && getFingerBone(id);
      dot.visible = Boolean(bone) && viewportHeight > 0;
      link.visible = false;
      if (!dot.visible) continue;
      bone.getWorldPosition(dot.position);
      const nextBone = getFingerBone(next) || active.root.getObjectByName(next);
      const tip = nextBone ? nextBone.getWorldPosition(end) : fingerTail(bone, end);
      const selected = id === selection;
      const muted = focus && focus !== digit;
      const style = selected ? fingerOn : muted ? fingerStyles[part].muted : fingerStyles[part].normal;
      const radii = fingerGuideRadii(camera, viewportHeight, dot.position, tip, selected, muted);
      dot.quaternion.copy(camera.quaternion);
      dot.scale.setScalar(radii.dot * detailScale());
      dot.material = style.dot;
      dot.renderOrder = selected ? 15 : muted ? 13 : 14;
      if (!tip || skeletonStyle === 'points') continue;
      const length = axis.subVectors(end, dot.position).length();
      if (length < 1e-6) continue;
      link.position.copy(dot.position);
      link.quaternion.setFromUnitVectors(up, axis.divideScalar(length));
      link.geometry = skeletonStyle === 'line' ? lineGeometry : boneGeometry;
      const width = radii.link * detailScale() * (skeletonStyle === 'line' ? .8 : 1);
      link.scale.set(width, length, width);
      link.material = style.link;
      link.renderOrder = selected ? 12 : 11;
      link.visible = true;
    }
  }

  function pickFinger(raycaster) {
    if (!fingerGuides.visible) return null;
    const cursor = raycaster.ray.at(1, new THREE.Vector3()).project(camera);
    const { width, height } = canvas.getBoundingClientRect();
    return pickFingerGuide(fingerGuidePairs, camera, cursor, width, height);
  }
  function setJoint(id, value, update = true) {
    const bone = active.bones[id];
    if (!bone || !triple(value)) return;
    angles[id] = value.map(number => round(wrap(number)));
    const euler = new THREE.Euler(...angles[id].map(THREE.MathUtils.degToRad), 'XYZ');
    bone.quaternion.copy(active.rest[id]).multiply(new THREE.Quaternion().setFromEuler(euler));
    if (update) active.root.updateMatrixWorld(true);
  }
  function recordJoint(id) {
    const delta = active.rest[id].clone().invert().multiply(active.bones[id].quaternion);
    const euler = new THREE.Euler().setFromQuaternion(delta, 'XYZ');
    angles[id] = coordinateOrder.map(axis => degrees(euler[axis]));
  }
  function syncGuideRotationTarget(id) {
    jointGuideWorld(active, id, guideRotationTarget.position);
    active.bones[id].getWorldQuaternion(guideRotationTarget.quaternion);
  }
  function selectJoint(id) {
    requestViewportRender();
    if (active.staticMeshBounds && id) id = GROUND_PIVOT.id;
    const finger = getFingerBone(id);
    const chest = getChestHandle(id);
    selection = id === GROUND_PIVOT.id || chest || finger || Object.hasOwn(active.bones, id) ? id : fingerById.get(id)?.parent ?? null;
    gizmo.setSize(gizmoScale * (chest || finger || Object.hasOwn(toeBends, selection) ? .34 : .82));
    if (tool === 'light') {
      lightMoveTarget.position.fromArray(lighting.slots[lightSelection].position);
      gizmo.attach(lightMoveTarget);
      syncLights();
      return;
    }
    if (tool === 'rotate' && selection && !chest) {
      if (selection === GROUND_PIVOT.id) gizmo.attach(actorPivot);
      else if (active.guideAnchors?.[selection]) {
        syncGuideRotationTarget(selection);
        gizmo.attach(guideRotationTarget);
      } else gizmo.attach(finger || active.bones[selection]);
      return;
    }
    if (tool === 'move' && selection && canMove(selection)) {
      if (selection === GROUND_PIVOT.id) moveTarget.position.copy(actorPivot.position);
      else if (chest) chest.getWorldPosition(moveTarget.position);
      else jointGuideWorld(active, selection, moveTarget.position);
      gizmo.attach(moveTarget);
      return;
    }
    gizmo.detach();
  }
  function setTool(nextTool) {
    const next = ['orbit', 'pan', 'move', 'light'].includes(nextTool) ? nextTool : 'rotate';
    const wasEditingLight = Boolean(lightComposition);
    if (next === 'light' && !lightComposition) lightComposition = { camera: camera.clone(), target: orbit.target.clone() };
    if (next !== 'light' && lightComposition) restoreLightComposition();
    if (Boolean(lightComposition) !== wasEditingLight) updateViewportProjection();
    tool = next;
    orbit.mouseButtons.LEFT = tool === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    const moving = tool === 'move' || tool === 'light';
    gizmo.setMode(moving ? 'translate' : 'rotate');
    gizmo.setSpace(moving ? 'world' : 'local');
    selectJoint(selection);
    syncLights();
  }
  function actorScale() {
    if (model === 'human') return body.height;
    if (model === 'sprout') return 1.338 / 1.72;
    if (localModels[model]?.bindHeight) return localModels[model].bindHeight / 1.72;
    const controls = active.modularBody?.controls;
    if (!controls?.LegLength) return 1;
    const values = modularBodyProfiles[model];
    const height = controls.Tall_Short.height + controls.Tall_Short.headDy * values.Head_Size;
    return values.Tall_Short * (height + (values.LegLength - 1) * controls.LegLength.span) / 1.72;
  }
  function visibleActorBounds(worldToView) {
    // Measure the actual posed surface, including head, fingers and shoes that extend beyond tracked joints.
    const bounds = new THREE.Box3();
    const vertex = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    active.root.updateMatrixWorld(true);
    active.root.traverseVisible(object => {
      if (!object.isMesh || !object.geometry.attributes.position) return;
      matrix.multiplyMatrices(worldToView, object.matrixWorld);
      const { position: points } = object.geometry.attributes;
      const used = object.geometry.index && new Set(object.geometry.index.array);
      if (used) {
        for (const index of used) bounds.expandByPoint(object.getVertexPosition(index, vertex).applyMatrix4(matrix));
      } else {
        for (let index = 0; index < points.count; index++) {
          bounds.expandByPoint(object.getVertexPosition(index, vertex).applyMatrix4(matrix));
        }
      }
    });
    if (bounds.isEmpty()) bounds.setFromPoints(Object.values(positions()).map(vector).map(point => point.applyMatrix4(worldToView))).expandByScalar(.15);
    return bounds;
  }
  function frame() {
    camera.updateMatrixWorld(true);
    const bounds = visibleActorBounds(camera.matrixWorldInverse);
    const span = bounds.getSize(new THREE.Vector3());
    const aspect = imageSize[0] / imageSize[1];
    const diagonal = Math.hypot(1, aspect);
    // Invert the barrel curve at the two closest edges of the safe frame.
    const x = distortLensPoint({ x: .9, y: 0 }, lens.fisheye, aspect, diagonal, true).x;
    const y = distortLensPoint({ x: 0, y: .9 }, lens.fisheye, aspect, diagonal, true).y;
    const extent = Math.max(span.x / (aspect * x), span.y / y);
    const fit = span.z / 2 + extent * focalFromFov(camera.fov) / SENSOR_HEIGHT_MM;
    const distance = limited(fit, orbit.minDistance, orbit.maxDistance, 4);
    const direction = camera.position.clone().sub(orbit.target).normalize();
    orbit.target.copy(bounds.getCenter(new THREE.Vector3()).applyMatrix4(camera.matrixWorld));
    camera.position.copy(orbit.target).addScaledVector(direction, distance);
    if (lens.depthOfField) lens.focusDistance = round(distance);
    orbit.update();
  }
  function cameraModelTarget() {
    const offset = active.staticMeshBounds?.getCenter(new THREE.Vector3())
      ?? new THREE.Vector3(0, .86 * actorScale(), 0);
    return actorPoint(offset);
  }
  function frameHand(side) {
    const joints = getHandJoints(side);
    if (!joints.length) return false;
    const bounds = new THREE.Box3().setFromPoints([world(active.bones[`${side}Wrist`]), ...joints.map(id => world(getFingerBone(id)))]);
    const direction = camera.position.clone().sub(orbit.target).normalize();
    const span = bounds.getSize(new THREE.Vector3()).length() + .075;
    const aspect = lightComposition ? camera.aspect : imageSize[0] / imageSize[1];
    const fov = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.min(1, aspect);
    bounds.getCenter(orbit.target);
    camera.position.copy(orbit.target).addScaledVector(direction, Math.min(orbit.maxDistance, Math.max(.33, .65 * span / fov)));
    orbit.update();
    callbacks.viewSettled?.();
    return true;
  }
  function setView(view) {
    const directions = { front: [0, 0, 1], side: [1, 0, 0], back: [0, 0, -1], orbit: [.48, .14, 1] };
    orbit.target.copy(cameraModelTarget());
    const distance = Math.min(orbit.maxDistance, 4 * focalFromFov(camera.fov) / focalFromFov(34));
    camera.position.copy(orbit.target).addScaledVector(vector(directions[view] || directions.orbit).normalize(), distance);
    if (lens.depthOfField) lens.focusDistance = round(distance);
    suppressView = true;
    orbit.update();
    suppressView = false;
    const names = { front: '正视图', side: '侧视图', back: '背视图', orbit: '自由视角' };
    callbacks.viewChange?.(names[view] || names.orbit);
  }
  // OrbitControls emits change again while damping advances the camera.
  orbit.addEventListener('change', () => {
    requestViewportRender();
    if (!suppressView && !lightComposition) callbacks.viewChange?.('自由视角');
  });
  orbit.addEventListener('end', () => { if (!lightComposition) callbacks.viewSettled?.(); });
  gizmo.addEventListener('change', requestViewportRender);
  gizmo.addEventListener('dragging-changed', event => { orbit.enabled = !event.value; });
  gizmo.addEventListener('mouseDown', () => {
    if (tool === 'move' && selection) {
      moveEdit = startMove(selection);
      if (active.guideAnchors?.[selection]) {
        moveEdit.guideOffset = moveTarget.position.clone().sub(world(active.bones[selection]));
      }
    }
    const finger = tool === 'rotate' && getFingerBone(selection);
    if (finger && !fingerRest.has(finger)) fingerRest.set(finger, finger.quaternion.clone());
    callbacks.startEdit?.();
  });
  gizmo.addEventListener('objectChange', () => {
    if (tool === 'light') {
      moveLight(lightSelection, lightMoveTarget.position.toArray());
      callbacks.updateEdit?.();
      return;
    }
    if (!selection) return;
    if (tool === 'move' && moveEdit) {
      const goal = moveEdit.guideOffset ? moveTarget.position.clone().sub(moveEdit.guideOffset) : moveTarget.position;
      moveBy(goal.toArray(), moveEdit);
      if (moveEdit.guideOffset) jointGuideWorld(active, selection, moveTarget.position);
    }
    else if (tool === 'rotate' && selection === GROUND_PIVOT.id) {
      setActorRotation(coordinateOrder.map(axis => degrees(actorPivot.rotation[axis])));
      carryFootLocks();
    }
    else if (tool === 'rotate' && getFingerBone(selection)) recordFinger(selection);
    else if (tool === 'rotate') {
      if (gizmo.object === guideRotationTarget) {
        const bone = active.bones[selection];
        const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
        bone.quaternion.copy(parent.multiply(guideRotationTarget.quaternion));
        active.root.updateMatrixWorld(true);
      }
      constrainManualJoint(selection);
      recordJoint(selection);
      maintainFootLocks();
      if (gizmo.object === guideRotationTarget) syncGuideRotationTarget(selection);
    }
    snapToGround();
    callbacks.updateEdit?.();
  });
  gizmo.addEventListener('mouseUp', () => {
    // TransformControls clears its active drag after dispatching mouseUp.
    moveEdit = null;
    callbacks.endEdit?.();
    queueMicrotask(() => { if (tool === 'move') selectJoint(selection); });
  });
  function snap(enabled) {
    gizmo.setRotationSnap(enabled ? Math.PI / 12 : null);
    const shift = getChestHandle(selection) ? .001 : tool === 'move' && Object.hasOwn(active.torsoBind, selection) ? .01 : .05;
    gizmo.setTranslationSnap(enabled ? shift : null);
  }
  window.addEventListener('keydown', event => { if (event.key === 'Shift') snap(true); });
  window.addEventListener('keyup', event => { if (event.key === 'Shift') snap(false); });
  window.addEventListener('blur', () => snap(false));

  function chainFor(id) {
    return chains.find(({ joints, toe }) => joints[1] === id || joints[2] === id || (toe && toe === id));
  }
  function canMove(id) {
    if (id === GROUND_PIVOT.id) return true;
    if (Object.hasOwn(CHEST_HANDLES, id)) return Boolean(getChestHandle(id));
    if (id === 'pelvis' || Object.hasOwn(active.torsoBind, id)) return true;
    const chain = chainFor(id);
    return Boolean(chain && !(chain.type === 'leg' && footLocks[chain.side] && id !== chain.joints[1]));
  }
  function toeEnd(id, point) {
    const bone = active.toeSurfaces[id];
    const side = toeBends[id];
    if (active.bones[id]?.parent === bone) return active.bones[id].getWorldPosition(point);
    if (model === 'quaternius') {
      const tip = active.root.getObjectByName(`ball_leaf_${side[0]}`);
      if (tip) return tip.getWorldPosition(point);
    }
    const toes = active.root.userData.footLandmarks?.[side];
    if (toes?.bigToe && toes.smallToe) {
      point.fromArray(toes.bigToe);
      return bone.localToWorld(point.addScaledVector(vector(toes.smallToe).sub(point), .5));
    }
    if (bone.userData.tailLength > 0) return bone.localToWorld(point.set(0, bone.userData.tailLength, 0));
    if (model === 'human') return bone.localToWorld(point.set(0, .05, 0));
    return bone.localToWorld(point.set(0, .011, .059));
  }
  function getJointPosition(id) {
    if (id === GROUND_PIVOT.id) return actorPivot.position.toArray();
    if (Object.hasOwn(toeBends, id)) return toeEnd(id, new THREE.Vector3()).toArray();
    const bone = active.bones[id] || getFingerBone(id) || getChestHandle(id);
    return bone ? world(bone).toArray() : null;
  }
  function anatomicalBone(id) {
    return active.toeSurfaces[`${id}Bend`] || active.bones[id] || active.root.getObjectByName(id);
  }
  function bonePoint(id, offset) {
    const tip = active.bones[id + 'Bend'];
    const bone = offset && tip?.name.startsWith('toe_tip_') ? tip : anatomicalBone(id);
    if (!bone?.isBone) return null;
    return (offset ? bone.localToWorld(vector(offset)) : world(bone)).toArray();
  }
  function startMove(joint) {
    if (joint === GROUND_PIVOT.id || getChestHandle(joint)) return { joint };
    const chain = chainFor(joint);
    return {
      contact: handContact && ['modular-female', 'modular-male', 'modular-petite'].includes(model)
        && chain?.type === 'arm' && joint === chain.joints[2] ? createHandContact(active.root, active.bones[joint]) : null,
      joint, chain, points: positions(), position: [...position], angles: structuredClone(angles),
      endOrientation: chain ? active.bones[chain.joints[2]].getWorldQuaternion(new THREE.Quaternion()) : null,
    };
  }
  function setPosition(value) {
    if (!triple(value)) return;
    position = value.map(n => limited(n, -20, 20, 0));
    // position stays the translation of the original, unrotated model for v1 workflows.
    actorPivot.position.fromArray(position).sub(active.root.position);
    actorPivot.updateMatrixWorld(true);
  }
  function actorPoint(point) {
    return point.add(active.root.position).applyMatrix4(actorPivot.matrixWorld);
  }
  function setActorRotation(value) {
    if (!triple(value)) return;
    actorRotation = value.map(number => round(wrap(number)));
    actorPivot.rotation.set(...actorRotation.map(THREE.MathUtils.degToRad), 'XYZ');
    actorPivot.updateMatrixWorld(true);
  }
  function carryFootLocks() {
    // A whole-character transform carries the pins. Pelvis edits still solve against them.
    for (const side of ['left', 'right']) if (footLocks[side]) footLocks[side] = captureFootAnchor(side);
  }
  function torsoUnits(id) {
    // FBX bones may use centimetres even when the scene and stored deltas are in metres.
    return active.fbxParts ? active.bones[id].parent.getWorldScale(new THREE.Vector3()) : new THREE.Vector3(1,1,1);
  }
  function applyTorsoOffsets(offsets = jointOffsets) {
    for (const [id, bind] of Object.entries(active.torsoBind)) {
      const units = torsoUnits(id);
      const offset = limitTorsoOffset(id, offsets?.[id], bind.clone().multiply(units).length());
      active.bones[id].position.copy(bind).add(vector(offset).divide(units));
    }
    active.root.updateMatrixWorld(true);
  }
  function moveTorsoJoint(id, target) {
    const bind = active.torsoBind[id];
    const units = torsoUnits(id);
    const local = active.bones[id].parent.worldToLocal(vector(target)).sub(bind).multiply(units);
    jointOffsets[id] = limitTorsoOffset(id, local.toArray(), bind.clone().multiply(units).length());
    applyTorsoOffsets();
  }
  function resetJointOffset(id) {
    if (getChestHandle(id)) {
      chestControls.offsets[CHEST_HANDLES[id].side] = [0, 0, 0];
      syncChestArticulation();
      selectJoint(selection);
      return true;
    }
    if (!Object.hasOwn(active.torsoBind, id)) return false;
    jointOffsets[id] = [0, 0, 0];
    applyTorsoOffsets();
    selectJoint(selection);
    return true;
  }
  function aimBone(id, next, target) {
    const bone = active.bones[id];
    const parent = bone.parent;
    const child = active.bones[next];
    const current = parent.worldToLocal(world(child)).sub(bone.position);
    const desired = parent.worldToLocal(vector(target)).sub(bone.position);
    if (current.lengthSq() < 1e-10 || desired.lengthSq() < 1e-10) return;
    const change = new THREE.Quaternion().setFromUnitVectors(current.normalize(), desired.normalize());
    bone.quaternion.premultiply(change).normalize();
    active.root.updateMatrixWorld(true);
    recordJoint(id);
  }
  function applyChain(chain, result, endOrientation, hold = 1, manual = false) {
    const [start, middle, end] = chain.joints;
    aimBone(start, middle, result.middle);
    const limitedMove = manual && jointLimits && !(chain.type === 'leg' && footLocks[chain.side]);
    const aligned = limitedMove && alignHingePlane(active, chain.joints, result);
    if (!aligned) aimBone(middle, end, result.end);
    if (limitedMove) {
      // Project even a reachable IK target into the joint ranges. A two-bone
      // solver alone does not limit shoulder/hip roll or the hand/foot pose.
      constrainManualJoint(start);
      constrainManualJoint(middle);
      recordJoint(start);
      recordJoint(middle);
    }
    if (!endOrientation) return;
    const bone = active.bones[end];
    const target = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(endOrientation);
    bone.quaternion.slerp(target, hold);
    if (limitedMove) constrainManualJoint(end);
    active.root.updateMatrixWorld(true);
    recordJoint(end);
  }
  function chainState(chain, points, target, pole) {
    const [root, middle, end] = chain.joints.map(id => points[id]);
    return { root, middle, end, target, pole: pole || middle };
  }
  function pinnedChains(points) {
    return chains.filter(chain => chain.type === 'leg' && footLocks[chain.side])
      .map(chain => ({
        ...chainState(chain, points, footLocks[chain.side].point),
        maxBend: jointLimits ? maxBend(chain) : 180,
      }));
  }
  function maintainFootLocks() {
    for (const chain of chains) {
      const lock = chain.type === 'leg' && footLocks[chain.side];
      if (!lock) continue;
      const end = active.bones[chain.joints[2]];
      const rotation = new THREE.Quaternion().fromArray(lock.rotation);
      if (world(end).distanceToSquared(vector(lock.point)) < 4e-8 &&
          Math.abs(end.getWorldQuaternion(new THREE.Quaternion()).dot(rotation)) > .999999) continue;
      applyChain(chain, solveTwoBone(chainState(chain, positions(), lock.point)), rotation);
    }
  }
  function captureFootAnchor(side) {
    const ankle = active.bones[`${side}Ankle`];
    return { point: world(ankle).toArray(), rotation: ankle.getWorldQuaternion(new THREE.Quaternion()).toArray() };
  }
  function toggleFootLock(side) {
    const chain = chains.find(item => item.type === 'leg' && item.side === side);
    if (!chain) return;
    footLocks[side] = footLocks[side] ? null : captureFootAnchor(side);
    selectJoint(selection);
  }
  function skinnedSoleHeight(side, visibleVerticesOnly = false, bounds) {
    const ankle = active.bones[`${side}Ankle`];
    const toe = active.toeSurfaces[`${side}ToeBend`];
    const point = new THREE.Vector3();
    let height = Infinity;
    active.root.traverseVisible(mesh => {
      if (!mesh.isSkinnedMesh) return;
      const findBone = joint => {
        const index = mesh.skeleton.bones.indexOf(joint);
        if (index >= 0 || !active.fbxParts) return index;
        // The skin for another FBX part may refer to a nested copy of this joint.
        return mesh.skeleton.bones.findIndex(bone => bone.name === joint.name && joint.getObjectById(bone.id));
      };
      const ankleIndex = findBone(ankle);
      const toeIndex = findBone(toe);
      const tipIndex = mesh.skeleton.bones.indexOf(active.bones[side + 'ToeBend']);
      if (ankleIndex < 0 && toeIndex < 0) return;
      const indices = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      const faces = visibleVerticesOnly && mesh.geometry.getIndex();
      const used = faces && new Uint8Array(indices.count);
      if (used) for (const vertex of faces.array) used[vertex] = 1;
      for (let vertex = 0; vertex < indices.count; vertex++) {
        if (used && !used[vertex]) continue;
        let influence = 0;
        for (let slot = 0; slot < indices.itemSize; slot++) {
          const index = indices.getComponent(vertex, slot);
          if (index === ankleIndex || index === toeIndex || index === tipIndex) influence += weights.getComponent(vertex, slot);
        }
        // Exclude neighboring shin vertices and use the posed surface below each foot.
        if (influence <= .5) continue;
        mesh.getVertexPosition(vertex, point).applyMatrix4(mesh.matrixWorld);
        bounds?.expandByPoint(point);
        height = Math.min(height, point.y);
      }
    });
    return height;
  }
  function calibrateGroundPivot() {
    // Measure the *bind* footprint only. Recomputing it while posing makes the
    // pivot chase a lifted foot, and using the full body includes hair or props.
    const shape = modularBodyProfiles[model];
    const signature = JSON.stringify([active.root.scale.toArray(), body.sex, body.height, body.legLength,
      shape?.Tall_Short, shape?.LegLength, shape?.Body_Size, shape?.Leg_Size,
      ...Object.keys(active.appearance?.garments || {}).map(id => modelAppearance[model]?.[id])]);
    if (signature === active.groundSignature) return;
    const saved = Object.entries(active.bones).map(([id, bone]) => [bone, bone.quaternion.clone(), active.rest[id]]);
    const previous = active.root.position.clone();
    actorPivot.position.set(0, 0, 0);
    actorPivot.quaternion.identity();
    active.root.position.set(0, 0, 0);
    try {
      for (const [bone, , rest] of saved) bone.quaternion.copy(rest);
      actorPivot.updateMatrixWorld(true);
      const bounds = new THREE.Box3();
      if (active.staticMeshBounds) bounds.copy(active.staticMeshBounds);
      else for (const side of ['left', 'right']) {
        if (model === 'segments') bounds.expandByObject(active.bones[side + 'Ankle'], true);
        else skinnedSoleHeight(side, true, bounds);
      }
      if (bounds.isEmpty()) {
        for (const side of ['left', 'right']) {
          bounds.expandByPoint(world(active.bones[side + 'Ankle']));
          bounds.expandByPoint(world(active.bones[side + 'Toe']));
        }
        bounds.min.y = 0;
      }
      bounds.getCenter(previous).setY(bounds.min.y).negate();
      active.groundSignature = signature;
    } finally {
      for (const [bone, rotation] of saved) bone.quaternion.copy(rotation);
      active.root.position.copy(previous);
      setActorRotation(actorRotation);
      setPosition(position);
    }
  }
  function soleHeight(side) {
    if (active.fbxParts || Object.hasOwn(modularModels, model)) {
      const height = skinnedSoleHeight(side);
      if (Number.isFinite(height)) return height;
    }
    const points = footPoints(model, side, bonePoint, active.root.userData.footLandmarks?.[side]).filter(Boolean);
    return points.length ? Math.min(...points.map(point => point[1])) : world(active.bones[`${side}Toe`]).y;
  }
  function groundMarkers() {
    const markers = [];
    const place = (name, id, end) => {
      const point = world(active.bones[id]);
      if (end) point.lerp(world(active.bones[end]), .5);
      markers.push({ name, point });
    };
    place('头部', 'head');
    place('颈部', 'neck');
    place('躯干', 'chest');
    place('躯干', 'spine');
    place('躯干', 'shoulderCenter');
    place('骨盆', 'pelvis');
    for (const [side, label] of [['left', '左'], ['right', '右']]) {
      place(label + '肩', side + 'Shoulder');
      place(label + '上臂', side + 'Shoulder', side + 'Elbow');
      place(label + '肘', side + 'Elbow');
      place(label + '前臂', side + 'Elbow', side + 'Wrist');
      place(label + '手', side + 'Wrist');
      place(label + '髋', side + 'Hip');
      place(label + '大腿', side + 'Hip', side + 'Knee');
      place(label + '膝', side + 'Knee');
      place(label + '小腿', side + 'Knee', side + 'Ankle');
      place(label + '脚', side + 'Ankle');
      place(label + '脚', side + 'Toe');
    }
    return markers;
  }

  function snapToGround() {
    if (!groundSnap || active.staticMeshBounds) return;
    actorPivot.updateMatrixWorld(true);
    const floor = posedFloor(active.root, groundMarkers());
    if (!floor) return;
    if (Math.abs(floor.height) > .000001) {
      // Use a rigid translation after IK. The same Y correction carries any
      // pinned feet without changing their orientations, X/Z or joint angles.
      const oldY = position[1];
      setPosition([position[0], oldY - floor.height, position[2]]);
      for (const lock of Object.values(footLocks)) if (lock) lock.point[1] += position[1] - oldY;
      if (!gizmo.dragging) selectJoint(selection);
      else requestViewportRender();
      syncLights();
    }
    callbacks.groundContact?.(floor);
    return floor;
  }

  // Apply once after a complete public edit, never mid-way through IK,
  // temporary pose calculations, or thumbnail renders.
  function grounded(method) {
    return (...args) => {
      const result = method(...args);
      snapToGround();
      return result;
    };
  }

  function groundFeet() {
    const shift = -Math.min(soleHeight('left'), soleHeight('right'));
    setPosition([position[0], position[1] + shift, position[2]]);
    for (const chain of chains.filter(item => item.type === 'leg')) {
      const end = active.bones[chain.joints[2]];
      const height = soleHeight(chain.side);
      if (Math.abs(height) > .0002) {
        const target = world(end);
        target.y -= height;
        applyChain(chain, solveMove(chain, chainState(chain, positions(), target.toArray())), end.getWorldQuaternion(new THREE.Quaternion()));
      }
      const lock = footLocks[chain.side];
      if (lock) lock.point = world(end).toArray();
    }
    selectJoint(selection);
  }
  function residual(direction, axis) { return direction.clone().addScaledVector(axis, -direction.dot(axis)); }
  function constrainManualJoint(id) {
    const rule = active.limits?.get(id);
    if (!jointLimits || !rule) return false;
    const bone = active.bones[id];
    const delta = active.rest[id].clone().invert().multiply(bone.quaternion).normalize();
    bone.quaternion.copy(active.rest[id]).multiply(limitJointRotation(rule, delta));
    active.root.updateMatrixWorld(true);
    return true;
  }
  function setEditableJoint(id, value) {
    requestViewportRender();
    if (id === GROUND_PIVOT.id) {
      setActorRotation(value);
      carryFootLocks();
      return;
    }
    if (getFingerBone(id)) return setFingerAngles(id, value);
    setJoint(id, value);
    if (constrainManualJoint(id)) recordJoint(id);
    maintainFootLocks();
  }
  function solveMove(chain, input) {
    if (jointLimits && !(chain.type === 'leg' && footLocks[chain.side])) {
      input.target = limitBendTarget({ ...input, maxBend: maxBend(chain) });
    }
    return solveTwoBone(input);
  }
  function kneePole(points, chain) {
    const [start, middle, end] = chain.joints.map(id => vector(points[id]));
    const right = vector(points.leftHip).sub(vector(points.rightHip)).normalize();
    const up = vector(points.chest).sub(vector(points.pelvis)).normalize();
    const forward = right.clone().cross(up).normalize();
    const direction = forward.addScaledVector(right, chain.side === 'left' ? .10 : -.10).normalize();
    const upper = middle.clone().sub(start);
    const bend = residual(upper, end.clone().sub(start).normalize());
    if (bend.length() > upper.length() * .23) direction.lerp(bend.normalize(), .65).normalize();
    return start.addScaledVector(direction, upper.length()).toArray();
  }
  function moveBy(target, edit) {
    requestViewportRender();
    if (edit.joint === GROUND_PIVOT.id) {
      setPosition(vector(target).add(active.root.position).toArray());
      carryFootLocks();
      return;
    }
    const handle = getChestHandle(edit.joint);
    if (handle) {
      const { side } = CHEST_HANDLES[edit.joint];
      chestControls.offsets[side] = active.chestOffsetAtWorld(side, vector(target));
      syncChestArticulation();
      handle.getWorldPosition(moveTarget.position);
      return;
    }
    if (Object.hasOwn(active.torsoBind, edit.joint)) {
      moveTorsoJoint(edit.joint, target);
      if (gizmo.dragging) active.bones[edit.joint].getWorldPosition(moveTarget.position);
      return;
    }
    setPosition(edit.position);
    if (edit.contact) target = edit.contact(target);
    const delta = vector(target).sub(vector(edit.points[edit.joint]));
    if (!edit.chain) {
      const allowed = constrainRootDisplacement(delta.toArray(), pinnedChains(edit.points));
      setPosition(vector(edit.position).add(vector(allowed)).toArray());
      maintainFootLocks();
      return;
    }
    const chain = edit.chain;
    const [start, middle, end] = chain.joints;
    const { points } = edit;
    const other = chain.type === 'leg' ? chains.find(row => row.type === 'leg' && row.side !== chain.side) : null;
    for (const id of [...chain.joints, ...(other?.joints || [])]) setJoint(id, edit.angles[id], false);
    active.root.updateMatrixWorld(true);
    const isPole = edit.joint === middle;
    const pin = chain.type === 'leg' ? footLocks[chain.side] : null;
    const input = {
      root: points[start], middle: points[middle], end: points[end],
      target: pin?.point || (isPole ? points[end] : vector(points[end]).add(delta).toArray()),
      pole: isPole ? target : chain.type === 'leg' && !pin ? kneePole(points, chain) : points[middle],
      follow: !isPole && chain.type === 'leg' ? pelvisFollow : 0,
    };
    if (jointLimits && isPole) {
      const axis = vector(input.target).sub(vector(input.root)).normalize();
      const startPole = residual(vector(input.middle).sub(vector(input.root)), axis);
      const nextPole = residual(vector(input.pole).sub(vector(input.root)), axis);
      if (startPole.dot(nextPole) < 0) input.pole = input.middle;
    }
    let result = solveMove(chain, input);
    const preferred = vector(result.root).sub(vector(points[start]));
    const shift = vector(constrainRootDisplacement(preferred.toArray(), pinnedChains(points)));
    if (shift.distanceToSquared(preferred) > 1e-12) {
      const displaced = key => vector(input[key]).add(shift).toArray();
      result = solveMove(chain, {
        ...input, root: displaced('root'), middle: displaced('middle'), end: displaced('end'), follow: 0,
      });
    }
    if (shift.lengthSq() > 1e-9) {
      const [, , fixedFoot] = other.joints;
      const fixedOrientation = active.bones[fixedFoot].getWorldQuaternion(new THREE.Quaternion());
      setPosition(vector(edit.position).add(shift).toArray());
      const [fixedStart, fixedMiddle, fixedEnd] = other.joints.map(id => vector(points[id]).add(shift).toArray());
      if (!footLocks[other.side]) applyChain(other, solveTwoBone({
        root: fixedStart, middle: fixedMiddle, end: fixedEnd, target: points[fixedFoot], pole: fixedMiddle,
      }), fixedOrientation);
    }
    const lift = Math.max(0, result.end[1] - points[end][1]);
    const hold = chain.type === 'leg' && !pin && !isPole ? 1 - .68 * THREE.MathUtils.smoothstep(lift, .015, .18) : 1;
    applyChain(chain, result, pin ? new THREE.Quaternion().fromArray(pin.rotation) : edit.endOrientation, hold, true);
    maintainFootLocks();
    if ((edit.contact || jointLimits) && gizmo.dragging) jointGuideWorld(active, edit.joint, moveTarget.position);
  }
  function moveJoint(joint, target) {
    if (!canMove(joint) || !triple(target)) return;
    moveBy(target.map(n => limited(n, -20, 20, 0)), startMove(joint));
    selectJoint(selection);
  }

  let lens = { ...neutralLens };
  function getCamera() {
    const composition = lightComposition?.camera || camera;
    const precise = n => +n.toFixed(7);
    const position = composition.position.toArray().map(precise);
    const target = (lightComposition?.target || orbit.target).toArray().map(precise);
    const { azimuth, elevation, distance } = lightAngles(position, target);
    // Reconstruct from the serialized transform, keeping matrix metadata stable
    // across saved shots, undo, JSON round trips, and different editor sizes.
    const view = new StudioCamera(composition.fov, imageSize[0] / imageSize[1], composition.near, composition.far);
    view.position.fromArray(position);
    view.roll = lens.roll;
    view.lookAt(vector(target));
    view.updateMatrixWorld(true);
    const matrix = value => value.toArray().map(precise);
    return { position, target, fov: view.fov, focalLength: round(focalFromFov(view.fov)), sensorHeight: SENSOR_HEIGHT_MM,
      ...lens, azimuth: round(azimuth), elevation: round(elevation), distance: round(distance),
      projection: lens.fisheye ? 'fisheye' : 'perspective', near: view.near, far: view.far,
      matrixConvention: 'column-major, world to camera, OpenGL NDC before radial distortion',
      viewMatrix: matrix(view.matrixWorldInverse), projectionMatrix: matrix(view.projectionMatrix),
      ...(lens.fisheye && { distortion: { model: 'atan(k*r)/atan(k)', k: fishK(lens.fisheye), radius: 'half image diagonal' } }),
    };
  }

  function applyCameraState(next, replace = false) {
    if (!next) return;
    const composition = lightComposition?.camera || camera;
    const target = lightComposition?.target || orbit.target;
    lens = lensSettings(next, replace ? neutralLens : lens);
    composition.roll = lens.roll;
    if (Number.isFinite(next.fov) || next.focalLength > 0) {
      composition.fov = Number.isFinite(next.fov) ? limited(next.fov, 10, 115, 34) : fovFromFocal(next.focalLength);
      composition.updateProjectionMatrix();
    }
    if (triple(next.position) && triple(next.target) && vector(next.position).distanceToSquared(vector(next.target)) > 1e-8) {
      composition.position.fromArray(next.position);
      target.fromArray(next.target);
      if (!lightComposition) orbit.update();
    }
    composition.lookAt(target);
    composition.updateMatrixWorld(true);
  }
  function focusCameraTarget() {
    const { distance } = getCamera();
    setState({ camera: { focusDistance: distance } });
  }
  function setLensPreset(id) {
    if (!Object.hasOwn(lensPresets, id)) return;
    const preset = lensPresets[id];
    const { azimuth } = getCamera();
    const scale = actorScale();
    const target = cameraModelTarget();
    const span = active.staticMeshBounds?.getSize(new THREE.Vector3());
    const frame = span ? Math.max(span.y, span.x * imageSize[1] / imageSize[0], span.z) * 1.32 : (preset.frame || 2.22) * scale;
    if (!span && preset.headroom) {
      // Frame the posed head even if the actor is leaning or seated. Limit
      // the upper bound so a raised hand cannot pull a portrait off the face.
      const head = world(active.bones.head);
      const top = visibleActorBounds(new THREE.Matrix4()).max.y;
      target.copy(head).lerp(world(active.bones.chest), .25);
      target.y = Math.min(top, head.y + .26 * scale) - (.5 - preset.headroom) * frame;
    }
    const distance = limited(frame * preset.mm / SENSOR_HEIGHT_MM, orbit.minDistance, orbit.maxDistance, 4);
    const position = lightPosition(target.toArray(), { distance, azimuth, elevation: preset.pitch || 0 });
    setState({ activeShot: '', camera: {
      ...neutralLens, position, target: target.toArray(), fov: fovFromFocal(preset.mm),
      roll: preset.roll || 0, fisheye: preset.fisheye || 0, depthOfField: Boolean(preset.aperture),
      aperture: preset.aperture || 4, focusDistance: round(distance),
    } });
  }

  function restoreLightComposition() {
    // Consume any pending viewport damping before restoring the saved composition.
    const damping = orbit.enableDamping;
    orbit.enableDamping = false;
    orbit.update();
    camera.position.copy(lightComposition.camera.position);
    camera.roll = lightComposition.camera.roll;
    camera.fov = lightComposition.camera.fov;
    camera.updateProjectionMatrix();
    orbit.target.copy(lightComposition.target);
    orbit.update();
    orbit.enableDamping = damping;
    lightComposition = undefined;
  }
  function getActor() {
    return { profile, model, ...(portraitId && { portraitId }), angles: structuredClone(angles), body: { ...body }, bodyProfiles: structuredClone(bodyProfiles),
      ...(active.staticMeshBounds && { modelRigless: true }),
      ...(active.meshAsset && { meshAsset: active.meshAsset }),
      ...(Object.keys(modelAppearance).length && { modelAppearance: structuredClone(modelAppearance) }),
      modularBodyProfiles: structuredClone(modularBodyProfiles),
      ...(active.modularBody && { modularBody: { ...modularBodyProfiles[model] } }),
      position: position.slice(), actorRotation: actorRotation.slice(), lighting: structuredClone(lighting),
      footLocks: structuredClone(footLocks), groundSnap, jointLimits, jointLimitVersion: 2, poseSource: structuredClone(poseSource),
      fingerRotations: structuredClone(fingerRotations), chestControls: structuredClone(chestControls),
      jointOffsets: structuredClone(jointOffsets) };
  }
  function getState(includeTimeline = true) {
    return {
      ...getActor(), camera: getCamera(), navigation: { ...navigation }, pelvisFollow, gizmoScale, handContact, landmarks: { ...landmarks },
      image_size: imageSize.slice(), image_aspect_lock: imageAspectLock, whiteBackground,
      ...(includeTimeline ? { shots: structuredClone(shots), activeShot, keyframes: structuredClone(keyframes) } : {}),
      viewGuides: { ...viewGuides }, skeletonStyle, skeletonScale, previewQuality,
    };
  }

  function canArticulateChest() {
    return (model === 'modular-female' || model === 'modular-petite' || model === 'human' && body.sex === 'female') && Boolean(active.setChestArticulation);
  }

  function getChestHandle(id) {
    return Object.hasOwn(CHEST_HANDLES, id) && chestControls.guides && canArticulateChest()
      ? active.root.getObjectByName(id) : null;
  }

  function getChestMotionOffsets() {
    return chestArticulationOffsets(chestControls, canArticulateChest() ? chestMotion : undefined);
  }

  function syncChestArticulation(preview = true) {
    const enabled = canArticulateChest();
    if (preview) chestGuides.visible = enabled && chestControls.guides;
    if (!active.setChestArticulation) return;
    const offsets = enabled ? chestArticulationOffsets(chestControls, preview ? chestMotion : undefined) : defaultChestControls.offsets;
    const signature = [...offsets.left, ...offsets.right].join(',');
    if (signature === appliedChest) return;
    active.setChestArticulation(offsets);
    appliedChest = signature;
  }

  function setChestMotion(value) {
    chestMotion = active.localChestMotion && triple(value?.left) && triple(value?.right)
      ? active.localChestMotion(value) : value && {
      vertical: limited(value.vertical, -maxChestOffset, maxChestOffset, 0),
      forward: limited(value.forward, -maxChestOffset, maxChestOffset, 0),
    };
    syncChestArticulation();
    requestViewportRender();
  }

  function lightTarget(target, targetPosition) {
    if (target === 'actor') return actorPoint(new THREE.Vector3(0, 1.1 * body.height, 0)).toArray();
    return target === 'world' ? targetPosition : world(active.bones[target]).toArray();
  }

  function getLight(id) {
    if (!Object.hasOwn(lighting.slots, id)) return null;
    const slot = lighting.slots[id];
    const targetPoint = lightTarget(slot.target, slot.targetPosition);
    return { ...structuredClone(slot), ...lightAngles(slot.position, targetPoint, slot.poleAzimuth), targetPoint: targetPoint.slice() };
  }

  function lightReport() {
    const estimate = poseSource?.lightEstimate;
    const valid = triple(estimate?.direction) && [estimate.azimuth, estimate.elevation, estimate.confidence].every(Number.isFinite);
    return {
      schema: 'eagle-lighting', version: 1, source: 'studio', ambient: lighting.ambient,
      axes: 'x-right-y-up-z-forward', units: { distance: 'm', angles: 'degrees' },
      convention: 'azimuth from +Z toward +X, elevation above XZ, both target to light; direction light to target',
      lights: LIGHT_SLOTS.map(id => {
        const { enabled, intensity, color, position, target, targetPosition, targetPoint, azimuth, elevation, distance } = getLight(id);
        const ray = vector(targetPoint).sub(vector(position));
        if (ray.lengthSq() < 1e-12) ray.set(0, 0, -1); // same fallback as syncLights
        return { id, type: 'directional', enabled, intensity, color, position, target, targetPosition,
          targetPoint: targetPoint.map(round), azimuth: round(azimuth), elevation: round(elevation),
          distance: round(distance), direction: ray.normalize().toArray().map(n => +n.toFixed(6)) };
      }),
      ...(valid && { reference_estimate: {
        method: 'image-brightness-gradient', assumed_off_camera_axis_deg: 45,
        toward_light_camera_space: estimate.direction.map(round), confidence: round(estimate.confidence),
        azimuth: round(estimate.azimuth), elevation: round(estimate.elevation),
      } }),
    };
  }

  function selectLight(id) {
    if (!Object.hasOwn(lighting.slots, id)) return false;
    lightSelection = id;
    if (tool === 'light') selectJoint(selection);
    return true;
  }

  function moveLight(id, source) {
    if (!Object.hasOwn(lighting.slots, id) || !triple(source)) return false;
    const slot = lighting.slots[id];
    const target = lightTarget(slot.target, slot.targetPosition);
    const prior = lightAngles(slot.position, target, slot.poleAzimuth);
    slot.position = lightCoordinates(source);
    slot.poleAzimuth = lightAngles(slot.position, target, prior.azimuth).azimuth;
    if (id === lightSelection && tool === 'light') lightMoveTarget.position.fromArray(slot.position);
    syncLights();
    requestViewportRender();
    return true;
  }

  function frameLight(id = lightSelection, onlyIfOutside = false) {
    if (!lightComposition || !Object.hasOwn(lighting.slots, id)) return false;
    const source = vector(lighting.slots[id].position);
    if (onlyIfOutside) {
      camera.updateMatrixWorld();
      const ndc = source.clone().project(camera);
      if (Math.abs(ndc.x) < .84 && Math.abs(ndc.y) < .84 && Math.abs(ndc.z) < 1) return false;
    }
    const bodyCenter = cameraModelTarget();
    const away = camera.position.clone().sub(orbit.target).normalize();
    const inverse = camera.quaternion.clone().invert();
    const spread = source.clone().sub(bodyCenter).multiplyScalar(.5).applyQuaternion(inverse);
    const halfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const fit = Math.max((Math.abs(spread.x) + .35) / Math.max(halfFov * camera.aspect, .01), (Math.abs(spread.y) + .85) / halfFov) + Math.abs(spread.z) + .2;
    orbit.target.copy(fit <= orbit.maxDistance ? source.lerp(bodyCenter, .5) : source);
    camera.position.copy(orbit.target).addScaledVector(away, fit <= orbit.maxDistance ? Math.max(fit, orbit.minDistance) : 3);
    orbit.update();
    return true;
  }

  const lightDirection = new THREE.Vector3();
  function syncLights() {
    ambient.intensity = lighting.ambient;
    lightGuides.visible = viewGuides.light || tool === 'light';
    for (const id of LIGHT_SLOTS) {
      const slot = lighting.slots[id];
      const { light, marker, bulb } = lights[id];
      light.visible = slot.enabled;
      light.intensity = slot.intensity;
      light.color.set(slot.color);
      light.position.fromArray(slot.position);
      light.target.position.fromArray(lightTarget(slot.target, slot.targetPosition));
      lightDirection.subVectors(light.target.position, light.position);
      if (lightDirection.lengthSq() < 1e-12) light.target.position.z -= .01;
      if (!lightGuides.visible) continue;
      marker.position.copy(light.position);
      marker.setDirection(lightDirection.subVectors(light.target.position, light.position).normalize());
      const emphasized = id === lightSelection && tool === 'light';
      bulb.scale.setScalar(emphasized ? 1.35 : 1);
      for (const object of [marker.line, marker.cone, bulb]) object.material.opacity = slot.enabled || emphasized ? 1 : .35;
    }
  }

  function updateSceneSettings(next) {
    if (Object.hasOwn(next, 'whiteBackground')) {
      const color = next.whiteBackground;
      whiteBackground = typeof color === 'string' && /^#[0-9a-f]{6}$/iu.test(color)
        ? color.toLowerCase() : DEFAULT_WHITE_BACKGROUND;
    }
    if (Object.hasOwn(next, 'image_aspect_lock')) {
      const [min, max] = POSE_IMAGE_SIZE_RANGE;
      const ratio = next.image_aspect_lock;
      imageAspectLock = Number.isFinite(ratio) && ratio >= min / max && ratio <= max / min ? ratio : null;
    }
    if (Object.hasOwn(next, 'image_size')) {
      const [width, height] = normalizePoseImageSize(next.image_size);
      if (width !== imageSize[0] || height !== imageSize[1]) {
        imageSize = [width, height];
        updateViewportProjection();
      }
    }
    if (Object.hasOwn(next, 'poseSource')) {
      const source = next.poseSource;
      poseSource = ['sam3d', 'wholebody', 'mediapipe'].includes(source?.model) && source?.keypoints &&
        JSON.stringify(source).length <= 64 * 1024 ? structuredClone(source) : null;
    }
    if (next.navigation) {
      for (const id of Object.keys(navigation)) navigation[id] = limited(next.navigation[id], .2, 3, navigation[id]);
      orbit.rotateSpeed = navigation.orbit;
      orbit.panSpeed = navigation.pan / camera.zoom;
      orbit.zoomSpeed = navigation.zoom;
    }
    gizmoScale = limited(next.gizmoScale, .5, 2.5, gizmoScale);
    skeletonScale = limited(next.skeletonScale, .35, 1.25, skeletonScale);
    if (['diamond', 'line', 'points'].includes(next.skeletonStyle)) skeletonStyle = next.skeletonStyle;
    if (['auto', 'high', 'standard', 'light'].includes(next.previewQuality)) previewQuality = next.previewQuality;
    if (typeof next.handContact === 'boolean') handContact = next.handContact;
    if (typeof next.groundSnap === 'boolean') groundSnap = next.groundSnap;
    pelvisFollow = limited(next.pelvisFollow, 0, 1, pelvisFollow);
    // Prior to v2 even an untouched workflow serialized the old opt-out default.
    if (next.schema === 'eagle-pose' && next.jointLimitVersion == null) jointLimits = true;
    else if (typeof next.jointLimits === 'boolean') jointLimits = next.jointLimits;
    if (next.footLocks) {
      footLocks = Object.fromEntries(['left', 'right'].map(side => {
        const lock = next.footLocks[side];
        const q = lock?.rotation;
        if (!triple(lock?.point) || !Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite) || Math.hypot(...q) < 1e-4) return [side, null];
        return [side, { point: lock.point.slice(), rotation: new THREE.Quaternion().fromArray(q).normalize().toArray() }];
      }));
    }
    if (next.landmarks) {
      for (const id of Object.keys(landmarks)) if (typeof next.landmarks[id] === 'boolean') landmarks[id] = next.landmarks[id];
    }
    if (next.viewGuides) {
      for (const id of Object.keys(viewGuides)) if (typeof next.viewGuides[id] === 'boolean') viewGuides[id] = next.viewGuides[id];
    }
    dots.visible = viewGuides.skeleton && !active.staticMeshBounds;
    boneGuides.visible = dots.visible && skeletonStyle !== 'points';
    if (Array.isArray(next.shots)) {
      const valid = next.shots.filter(shot => typeof shot?.id === 'string' && typeof shot.name === 'string' &&
        triple(shot.camera?.position) && triple(shot.camera?.target) && shot.actor && typeof shot.actor === 'object');
      shots = structuredClone(valid).slice(0, 24);
    }
    if (typeof next.activeShot === 'string') activeShot = shots.some(shot => shot.id === next.activeShot) ? next.activeShot : '';
  }

  let appliedBody;
  function setBody(value, remembered, saved) {
    const hasProfiles = remembered && typeof remembered === 'object' && !Array.isArray(remembered);
    if (hasProfiles) {
      for (const sex of Object.keys(bodyProfiles)) bodyProfiles[sex] = bodyProfile(sex, remembered[sex]);
    }
    if (value || hasProfiles) {
      const sex = value?.sex === 'male' || value?.sex === 'female' ? value.sex : body.sex;
      const previous = saved && !hasProfiles ? defaultBody : bodyProfiles[sex];
      body = bodyProfiles[sex] = bodyProfile(sex, value, previous);
    }
    const signature = JSON.stringify(body);
    if (active.setBody && signature !== appliedBody) {
      applyTorsoOffsets(null);
      active.setBody(body);
      appliedBody = signature;
      return true;
    }
    return false;
  }

  function setModularBody(next) {
    if (Object.hasOwn(next, 'modularBodyProfiles')) {
      modularBodyProfiles = Object.fromEntries(Object.keys(modularModels)
        .filter(id => next.modularBodyProfiles?.[id])
        .map(id => [id, readModularBodySettings(next.modularBodyProfiles[id], id)]));
    } else if (next.schema === 'eagle-pose') {
      modularBodyProfiles = {};
    }
    const native = active.modularBody;
    if (!native) return false;
    const patch = next.schema === 'eagle-pose' && next.modularBody
      ? readModularBodySettings(next.modularBody, model) : next.modularBody;
    const settings = native.normalize(patch, modularBodyProfiles[model]);
    modularBodyProfiles[model] = settings;
    const signature = JSON.stringify(settings);
    if (signature === active.appliedModularBody) return false;
    applyTorsoOffsets(null);
    active.setModularBody(settings);
    active.appliedModularBody = signature;
    return true;
  }

  function setModelAppearance(next) {
    if (Object.hasOwn(next, 'modelAppearance')) {
      modelAppearance = Object.fromEntries(Object.keys(localModels).filter(id => localModels[id].appearance &&
        next.modelAppearance?.[id] && typeof next.modelAppearance[id] === 'object')
        .map(id => [id, next.modelAppearance[id]]));
    } else if (next.schema === 'eagle-pose') {
      modelAppearance = {};
    }
    const appearance = active.appearance;
    if (!appearance) return;
    const settings = appearance.normalize(next.appearance, modelAppearance[model]);
    modelAppearance[model] = settings;
    const signature = JSON.stringify(settings);
    if (signature !== active.appliedAppearance) {
      appearance.apply(settings);
      active.appliedAppearance = signature;
    }
  }

  function setState(next) {
    if (retiredBuiltinModels.has(next.model) && !Object.hasOwn(localModels, next.model)) {
      next = { ...next, model: defaultModel() };
    }
    const linked = next.model === linkedMeshModel;
    const nextDigest = next.meshAsset ?? active.meshAsset ?? lastLinkedDigest;
    const nextRig = linked ? linkedMeshes.get(nextDigest) : Object.hasOwn(models, next.model) ? models[next.model] : null;
    const nextSpec = Object.hasOwn(localModels, next.model) ? localModels[next.model]
      : Object.hasOwn(modularModels, next.model) ? modularModels[next.model] : null;
    if ((linked || nextSpec) && !nextRig) {
      throw new Error(`${nextSpec?.name || '连线网格'}尚未载入。`);
    }
    const modelChanged = Boolean(nextRig && active !== nextRig);
    const destination = modelChanged ? next.model : model;
    if (Object.hasOwn(next, 'keyframes')) keyframes = readClips(next.keyframes);
    if (modelChanged && !next.angles && !next.schema && (currentClip().keys.length || keyframes[destination]?.keys.length)) {
      // Never carry a keyed frame through the ordinary cross-model pose retargeter.
      const clip = keyframes[destination];
      next = { ...next, angles: {}, position: [0,0,0], actorRotation: [0,0,0], fingerRotations: {},
        jointOffsets: {}, footLocks: {}, chestControls: null, portraitId: null, poseSource: null,
        ...(clip && samplePoseClip(clip, clip.frame)) };
    }
    const requested = Object.hasOwn(next, 'portraitId') ? next.portraitId
      : next.schema === 'eagle-pose' || next.angles && next.model ? null : portraitId;
    if (requested && (!ACTION_PRESETS[requested]?.adultOnly || !canUseAction(requested, destination))) {
      // Never retarget a portrait or its finger rotations onto a different model family.
      next = { ...next, angles: {}, fingerRotations: {}, footLocks: {}, jointOffsets: {}, chestControls: null,
        position: [0,0,0], actorRotation: [0,0,0], poseSource: null, portraitId: null,
        camera: { position: [0,.86,4], target: [0,.86,0], fov: 34 } };
      portraitId = null;
    } else portraitId = requested;
    const replaceFingers = next.schema === 'eagle-pose' || Object.hasOwn(next, 'fingerRotations');
    const transfersPose = modelChanged && !next.angles && next.schema !== 'eagle-pose' && !nextRig.staticMeshBounds
      && !active.staticMeshBounds && (nextSpec || modularModels[model] || localModels[model]);
    const useBind = transfersPose && (nextRig.modularBody?.controls.LegLength || next.model === 'sprout' || nextSpec?.bindHeight) &&
      !footLocks.left && !footLocks.right && !poseSource &&
      ((model === 'human' && JSON.stringify(angles) === initialStance) ||
        Object.values(angles).every(rotation => rotation.every(n => n === 0)));
    const priorPoints = transfersPose && !useBind ? positions() : null;
    const priorFingers = transfersPose ? fingerRotations : null;
    const rebindFingers = modelChanged || next.body || next.bodyProfiles || next.modularBody || next.modularBodyProfiles || replaceFingers;
    const legEdit = next.body && !modelChanged && model === 'human' && next.schema !== 'eagle-pose'
      && !next.angles && !next.position && !next.footLocks && !next.bodyProfiles
      && (['male', 'female'].includes(next.body.sex) && next.body.sex !== body.sex ||
        limited(next.body.legLength, ...legLengthRange, body.legLength) !== body.legLength);
    const modularLegEdit = active.modularBody && next.modularBody && !modelChanged && next.schema !== 'eagle-pose'
      && !next.angles && !next.position && !next.footLocks && !next.modularBodyProfiles
      && ['Tall_Short', 'LegLength', 'Body_Size', 'Leg_Size'].some(id => Number.isFinite(next.modularBody[id])
        && next.modularBody[id] !== modularBodyProfiles[model]?.[id]);
    const footHeight = legEdit || modularLegEdit ? Math.min(soleHeight('left'), soleHeight('right')) : null;
    if (rebindFingers) clearFingers();
    if (modelChanged) {
      actorPivot.remove(active.root);
      model = next.model;
      active = nextRig;
      if (linked) lastLinkedDigest = nextDigest;
      actorPivot.add(active.root);
    }
    if (next.profile === 'athletic' || next.profile === 'studio') profile = next.profile;
    if (model === 'quaternius' || model === 'segments') {
      active.root.scale.set(profile === 'athletic' ? 1.13 : 1, 1, profile === 'athletic' ? 1.10 : 1);
    }
    const bodyChanged = setBody(next.body, next.bodyProfiles, next.schema === 'eagle-pose');
    const modularChanged = setModularBody(next);
    setModelAppearance(next);
    calibrateGroundPivot();
    const replacesTorso = next.schema === 'eagle-pose' || Object.hasOwn(next, 'jointOffsets');
    if (replacesTorso) jointOffsets = normalizeTorsoOffsets(next.jointOffsets);
    if (replacesTorso || modelChanged || bodyChanged || modularChanged) applyTorsoOffsets();
    if (next.schema === 'eagle-pose') {
      chestMotion = undefined;
      chestControls = normalizeChestControls(next.chestControls);
    } else if (Object.hasOwn(next, 'chestControls')) {
      chestControls = normalizeChestControls(next.chestControls, chestControls);
    }
    if (modelChanged || bodyChanged || modularChanged) appliedChest = undefined;
    if ((bodyChanged || modelChanged) && !next.footLocks && footHeight === null) footLocks = { left: null, right: null };
    if (modelChanged || next.position) setPosition(next.position || position);
    if (triple(next.actorRotation)) setActorRotation(next.actorRotation);
    else if (next.schema === 'eagle-pose') setActorRotation([0, 0, 0]);
    updateSceneSettings(next);
    if (priorPoints) {
      applyTargets(priorPoints, { offsets: jointOffsets, fitAnatomy: true, space: '3d' });
      fingerRotations = priorFingers;
    } else if (modelChanged || bodyChanged || modularChanged || next.angles) {
      const values = useBind ? {} : next.angles || angles;
      for (const { id } of JOINTS) setJoint(id, values[id] || [0, 0, 0], false);
    }
    active.root.updateMatrixWorld(true);
    if ((bodyChanged || modularChanged) && footHeight !== null) {
      const shift = footHeight - Math.min(soleHeight('left'), soleHeight('right'));
      if (Math.abs(shift) > .0001) setPosition([position[0], position[1] + shift, position[2]]);
    }
    maintainFootLocks();
    applyCameraState(next.camera, next.schema === 'eagle-pose');
    if (replaceFingers) {
      const rotations = next.fingerRotations;
      fingerRotations = Object.fromEntries(Object.entries(rotations && typeof rotations === 'object' ? rotations : {}).filter(([name, q]) =>
        fingerById.has(name) && Array.isArray(q) && q.length === 4 &&
        q.every(value => Number.isFinite(value) && Math.abs(value) <= 1) && Math.hypot(...q) > .1));
    }
    if (rebindFingers) applyFingers();
    syncChestArticulation();
    const replacesLighting = next.schema === 'eagle-pose';
    if (replacesLighting || Object.hasOwn(next, 'lighting')) {
      lighting = normalizePoseLighting(next.lighting, replacesLighting ? undefined : lighting, lightTarget);
    }
    syncLights();
    selectJoint(selection);
  }
  function saveShot(name, replaceId) {
    const oldIndex = shots.findIndex(shot => shot.id === replaceId);
    if (oldIndex < 0 && shots.length >= 24) throw new Error('最多保留 24 个镜头。');
    const id = shots[oldIndex]?.id || globalThis.crypto.randomUUID?.() || `shot-${Date.now()}-${shots.length}`;
    const label = String(name || '').trim().slice(0, 36) || shots[oldIndex]?.name || `镜头 ${shots.length + 1}`;
    const next = { id, name: label, camera: getCamera(), image_size: imageSize.slice(),
      image_aspect_lock: imageAspectLock, actor: getActor() };
    if (oldIndex >= 0) shots.splice(oldIndex, 1, next);
    else shots.push(next);
    activeShot = id;
  }
  function loadShot(id) {
    const shot = shots.find(row => row.id === id);
    if (!shot) { activeShot = ''; return; }
    setState({ schema: 'eagle-pose', footLocks: {}, poseSource: null, fingerRotations: {}, ...shot.actor,
      body: { ...defaultBody, ...shot.actor.body }, camera: shot.camera, image_size: shot.image_size ?? imageSize,
      image_aspect_lock: shot.image_aspect_lock ?? null, activeShot: id });
  }
  function removeShot(id) {
    shots = shots.filter(shot => shot.id !== id);
    if (activeShot === id) activeShot = '';
  }
  function positions() {
    active.root.updateMatrixWorld(true);
    return Object.fromEntries(JOINTS.map(({ id }) => [id, getJointPosition(id)]));
  }

  function clearFingers() {
    for (const [bone, rest] of fingerRest) bone.quaternion.copy(rest);
    fingerRest.clear();
  }

  function fingerRotation(bone, delta) {
    if (Math.hypot(delta.x, delta.y, delta.z) > 1e-8) fingerRotations[bone.name] = delta.toArray();
    else delete fingerRotations[bone.name];
  }

  function getFingerAngles(id) {
    const rotation = fingerRotations[id];
    if (!rotation) return [0, 0, 0];
    const previous = fingerAngles.get(id);
    if (previous && previous.rotation.every((value, axis) => value === rotation[axis])) return previous.angles.slice();
    const euler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(rotation).normalize(), 'XYZ');
    let angles = coordinateOrder.map(axis => degrees(euler[axis]));
    if (previous) {
      const other = [wrap(angles[0] + 180), wrap(180 - angles[1]), wrap(angles[2] + 180)];
      const distance = values => values.reduce((total, value, axis) => total + wrap(value - previous.angles[axis]) ** 2, 0);
      if (distance(other) < distance(angles)) angles = other;
    }
    fingerAngles.set(id, { rotation, angles });
    return angles.slice();
  }

  function setFingerAngles(id, value) {
    if (!triple(value)) return;
    const bone = getFingerBone(id);
    if (!fingerRest.has(bone)) fingerRest.set(bone, bone.quaternion.clone());
    const angles = value.map(number => round(wrap(number)));
    const euler = new THREE.Euler(...angles.map(THREE.MathUtils.degToRad), 'XYZ');
    const delta = new THREE.Quaternion().setFromEuler(euler);
    if (jointLimits) {
      writeFinger(id, limitFingerRotation(id, active.fingerAxes?.get(id), delta));
      active.root.updateMatrixWorld(true);
      return;
    }
    fingerRotation(bone, delta);
    if (fingerRotations[id]) fingerAngles.set(id, { rotation: fingerRotations[id], angles });
    else fingerAngles.delete(id);
    bone.quaternion.copy(fingerRest.get(bone)).multiply(delta);
    active.root.updateMatrixWorld(true);
  }

  function recordFinger(id) {
    const bone = getFingerBone(id);
    const rest = fingerRest.get(bone);
    if (rest) {
      const delta = rest.clone().invert().multiply(bone.quaternion).normalize();
      if (jointLimits) writeFinger(id, limitFingerRotation(id, active.fingerAxes?.get(id), delta));
      else fingerRotation(bone, delta);
    }
    active.root.updateMatrixWorld(true);
  }

  function applyFingers() {
    for (const [name, value] of Object.entries(fingerRotations)) {
      const bone = getFingerBone(name);
      if (!bone) continue;
      fingerRest.set(bone, bone.quaternion.clone());
      bone.quaternion.multiply(new THREE.Quaternion().fromArray(value).normalize());
    }
    active.root.updateMatrixWorld(true);
  }


  function changeWorldOrientation(id, change) {
    const bone = active.bones[id];
    const rotation = bone.getWorldQuaternion(new THREE.Quaternion());
    const inverseParent = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
    bone.quaternion.copy(inverseParent.multiply(change).multiply(rotation)).normalize();
    active.root.updateMatrixWorld(true);
    recordJoint(id);
  }

  function fitDetectedHead(face, planar, matched) {
    const bone = active.bones.head;
    const frame = active.root.userData.headFrame;
    const landmarks = active.root.userData.faceLandmarks;
    const guide = active.openPoseAnchors?.headGuide;
    const turn = bone.getWorldQuaternion(new THREE.Quaternion());
    const across = (guide ? vector(guide.leftEar).sub(vector(guide.rightEar)) : new THREE.Vector3(1, 0, 0)).applyQuaternion(turn);
    const bothEyes = face.leftEye && face.rightEye;
    const bothEars = face.leftEar && face.rightEar;
    const eyeCenter = bothEyes && vector(face.leftEye).lerp(vector(face.rightEye), .5);
    const eyeAxis = bothEyes && vector(face.leftEye).sub(vector(face.rightEye));
    let change;
    if (planar) {
      if (face.chin && (eyeCenter || face.nose)) {
        const up = guide ? vector(guide.center) : new THREE.Vector3(0, 1, 0);
        change = landmarkRotation(up.applyQuaternion(turn),
          (eyeCenter || vector(face.nose)).clone().sub(vector(face.chin)), true);
      } else if (eyeAxis && (!face.nose || eyeAxis.length() > .25 * eyeCenter.distanceTo(vector(face.nose)))) {
        // A profile or back view can reverse the projected eye order without rolling the head.
        if (across.x * eyeAxis.x + across.y * eyeAxis.y < 0) eyeAxis.negate();
        change = landmarkRotation(across, eyeAxis, true);
      }
    } else if (bothEars && face.nose) {
      const earCenter = vector(face.leftEar).lerp(vector(face.rightEar), .5);
      const forward = frame ? vector(frame.nose).sub(new THREE.Vector3(0, frame.center[0], frame.center[1]))
        : guide ? vector(guide.front).sub(vector(guide.leftEar).lerp(vector(guide.rightEar), .5))
          : new THREE.Vector3(0, -.12, 1);
      change = landmarkRotation(forward.applyQuaternion(turn), vector(face.nose).sub(earCenter), false,
        across, vector(face.leftEar).sub(vector(face.rightEar)));
    } else if (eyeCenter && face.nose) {
      const eyeToNose = landmarks ? vector(landmarks.nose).sub(vector(landmarks.leftEye).lerp(vector(landmarks.rightEye), .5))
        : guide ? vector(guide.front).sub(vector(guide.leftEye).lerp(vector(guide.rightEye), .5))
          : new THREE.Vector3(0, -1, .3);
      change = landmarkRotation(across, eyeAxis, false, eyeToNose.applyQuaternion(turn), vector(face.nose).sub(eyeCenter));
    }
    if (change) {
      changeWorldOrientation('head', new THREE.Quaternion().rotateTowards(change, Math.PI * .56));
      matched.add('head');
    }
  }

  function fitDetectedFoot(side, foot, planar, matched) {
    const surfaces = active.openPoseAnchors?.footLandmarks ?? active.root.userData.footLandmarks;
    const [big, small, heel] = footPoints(model, side, bonePoint, surfaces?.[side]);
    if (!heel || !big || !small || !foot.heel || !foot.toe) return;
    const forward = vector(big).lerp(vector(small), .5).sub(vector(heel));
    const across = foot.bigToe && foot.smallToe && vector(foot.bigToe).sub(vector(foot.smallToe));
    const change = landmarkRotation(forward, vector(foot.toe).sub(vector(foot.heel)), planar,
      vector(big).sub(vector(small)), across);
    if (change) {
      changeWorldOrientation(side + 'Ankle', new THREE.Quaternion().rotateTowards(change, Math.PI / 2));
      matched.add(side + 'Ankle');
    }
  }

  function fitDetectedHand(side, points, planar, matched) {
    const wrist = active.bones[side + 'Wrist'];
    const suffix = '_' + side[0];
    const index = getFingerBone('index_01' + suffix);
    const pinky = getFingerBone('pinky_01' + suffix);
    if (!index || !pinky) return;
    if (points[0] && points[5] && points[17]) {
      const palm = world(index).lerp(world(pinky), .5).sub(world(wrist));
      const aim = vector(points[5]).lerp(vector(points[17]), .5).sub(vector(points[0]));
      const change = landmarkRotation(palm, aim, planar, world(index).sub(world(pinky)), vector(points[5]).sub(vector(points[17])));
      if (change) {
        changeWorldOrientation(side + 'Wrist', new THREE.Quaternion().rotateTowards(change, Math.PI * .6));
        matched.add(side + 'Wrist');
      }
    }
    for (const [i, digit] of handDigits.entries()) {
      for (let segment = 1; segment <= 3; segment++) {
        const start = points[4 * i + segment];
        const end = points[4 * i + segment + 1];
        if (!start || !end) continue;
        const bone = getFingerBone(digit + '_0' + segment + suffix);
        if (!bone) continue;
        const next = segment < 3 ? getFingerBone(digit + '_0' + (segment + 1) + suffix)
          : active.root.getObjectByName(digit + '_04_leaf' + suffix);
        const tail = next ? world(next) : fingerTail(bone);
        if (!tail) continue;
        const change = landmarkRotation(tail.sub(world(bone)), vector(end).sub(vector(start)), planar);
        if (!change) continue;
        const bounded = new THREE.Quaternion().rotateTowards(change, THREE.MathUtils.degToRad(planar ? 75 : 105));
        const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion());
        fingerRest.set(bone, bone.quaternion.clone());
        bone.quaternion.premultiply(parent.clone().invert().multiply(bounded).multiply(parent)).normalize();
        fingerRotation(bone, fingerRest.get(bone).clone().invert().multiply(bone.quaternion));
        bone.updateWorldMatrix(false, true);
        matched.add(bone.name);
      }
    }
  }

  function applyDetectedExtremities(detail, planar, matched) {
    if (detail.head) fitDetectedHead(detail.head, planar, matched);
    for (const side of ['left', 'right']) {
      if (detail.feet?.[side]) fitDetectedFoot(side, detail.feet[side], planar, matched);
      if (detail.hands?.[side]) fitDetectedHand(side, detail.hands[side], planar, matched);
    }
  }

  // A preset gives the wrist a world orientation. Direction-only retargeting
  // can put the elbow off its hinge and leave the hand carrying all arm roll.
  // Try an equivalent hinge solution, preserving the world target and palm.
  function redistributeArmRoll(side) {
    const ids = [side+'Shoulder', side+'Elbow', side+'Wrist'];
    const [upper, lower, hand] = ids.map(id => active.bones[id]);
    const rules = ids.map(id => active.limits?.get(id));
    if (!rules[2]?.direction || !rules[1]?.axis || !rules[0]?.direction) return;
    const delta = i => active.rest[ids[i]].clone().invert().multiply(active.bones[ids[i]].quaternion).normalize();
    const roll = () => Math.abs(twistDegrees(delta(2), rules[2].direction));
    const initial = roll();
    if (initial <= rules[2].roll) return;
    const error = () => Math.max(...rules.map((rule,i) => {
      const q = delta(i);
      return q.angleTo(limitJointRotation(rule,q));
    }));
    const before = error(), target = world(hand);
    const orientation = hand.getWorldQuaternion(new THREE.Quaternion());
    const saved = [upper, lower, hand].map(b => b.quaternion.clone());
    if (alignHingePlane(active, ids, { end:target.toArray() })) {
      hand.quaternion.copy(hand.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(orientation)).normalize();
      if (roll() < initial && error() < before && world(hand).distanceToSquared(target) < 1e-8) {
        active.root.updateMatrixWorld(true);
        ids.forEach(id => recordJoint(id));
        return;
      }
    }
    [upper, lower, hand].forEach((b,i) => b.quaternion.copy(saved[i]));
    active.root.updateMatrixWorld(true);
  }
  function orientHand(side, desired) {
    const hand = handFrame(side, active.root);
    if (!hand) return;
    const basis = (finger, palm) => {
      const x = palm.clone().cross(finger).normalize();
      const y = finger.clone().cross(x).normalize();
      return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, finger));
    };
    changeWorldOrientation(`${side}Wrist`, basis(vector(desired.fingers).normalize(), vector(desired.palm))
      .multiply(basis(hand.fingers, hand.palm).invert()));
    redistributeArmRoll(side);
  }


  function getFingerCurl(id) {
    const axis = active.fingerAxes?.get(id)?.bend;
    const q = fingerRotations[id];
    if (!axis || !q) return 0;
    return wrap(degrees(2 * Math.atan2(axis.x*q[0] + axis.y*q[1] + axis.z*q[2], q[3])));
  }

  function writeFinger(id, q, keepZero = false) {
    const bone = getFingerBone(id);
    if (!fingerRest.has(bone)) fingerRest.set(bone, bone.quaternion.clone());
    if (keepZero) fingerRotations[id] = q.toArray();
    else fingerRotation(bone, q);
    fingerAngles.delete(id);
    bone.quaternion.copy(fingerRest.get(bone)).multiply(q);
  }

  function setFingerCurls(values) {
    for (const [id, angle] of Object.entries(values)) {
      const axis = active.fingerAxes?.get(id)?.bend;
      if (!axis || !Number.isFinite(angle)) continue;
      // Replace only twist around the flexion axis. Keep manual spread and roll.
      const q = new THREE.Quaternion();
      if (fingerRotations[id]) q.fromArray(fingerRotations[id]).normalize();
      const turn = THREE.MathUtils.degToRad(angle - getFingerCurl(id));
      q.multiply(new THREE.Quaternion().setFromAxisAngle(axis, turn)).normalize();
      writeFinger(id, jointLimits ? limitFingerRotation(id, active.fingerAxes.get(id), q) : q);
    }
    active.root.updateMatrixWorld(true);
    requestViewportRender();
  }

  function getThumbClosure(side) {
    const id = 'thumb_01_' + side[0];
    const axes = active.fingerAxes?.get(id);
    if (!axes || !getFingerBone(id)) return null;
    return fingerRotations[id] ? thumbClosure(axes, new THREE.Quaternion().fromArray(fingerRotations[id])) : 0;
  }

  function setThumbClosure(side, percent) {
    const id = 'thumb_01_' + side[0];
    const axes = active.fingerAxes?.get(id);
    if (!axes || !getFingerBone(id) || !Number.isFinite(percent)) return;
    const q = new THREE.Quaternion();
    if (fingerRotations[id]) q.fromArray(fingerRotations[id]).normalize();
    const next = setClosure(axes, q, percent);
    writeFinger(id, jointLimits ? limitFingerRotation(id, axes, next) : next);
    active.root.updateMatrixWorld(true);
    requestViewportRender();
  }

  function setHandPose(side, mode, closing) {
    const hand = handPreset(mode, closing, active.fingerAxes?.get('thumb_01_' + side[0]));
    if (!hand) return;
    poseHands({ [side]: hand }, true);
    requestViewportRender();
  }

  function poseHands(gestures, editing = false) {
    for (const [side, fingers] of Object.entries(gestures || {})) {
      for (const { id, digit, segment } of FINGER_JOINTS) {
        const axes = active.fingerAxes?.get(id);
        const settings = fingers[digit];
        if (!axes || !settings || !id.endsWith('_' + side[0])) continue;
        const curl = THREE.MathUtils.degToRad(settings.curl[segment - 1]);
        const sign = handDigits.indexOf(digit) < 3 ? 1 : -1;
        const spread = segment === 1 ? THREE.MathUtils.degToRad(settings.splay * sign) : 0;
        const rotation = new THREE.Quaternion().setFromAxisAngle(axes.splay, spread)
          .multiply(new THREE.Quaternion().setFromAxisAngle(axes.bend, curl)).normalize();
        writeFinger(id, editing && jointLimits ? limitFingerRotation(id, axes, rotation) : rotation, true);
      }
    }
    active.root.updateMatrixWorld(true);
  }

  function retargetLimbTwist(chain, points, current, desired, swing, torso) {
    const [, middle, lower] = chain.joints;
    if (!triple(points[lower])) return null;
    const bend = world(active.bones[lower]).sub(world(active.bones[middle])).normalize().projectOnPlane(current);
    if (bend.lengthSq() < .015) {
      bend.set(0, 0, chain.type === 'arm' ? 1 : -1);
      if (torso) bend.applyQuaternion(torso);
    }
    return detectedBendTwist(desired, bend.applyQuaternion(swing), vector(points[lower]).sub(vector(points[middle])));
  }

  function applyTargets(points,
    { shoulderAngles = [0, 0, 0], offsets, reanchorFeet = false, fitAnatomy = false, constrain = false, detail, space = detail?.space } = {}) {
    const usable = rigDefinition.filter(([id, , , , end]) => end && triple(points[id]) && triple(points[end])
      && vector(points[id]).distanceToSquared(vector(points[end])) > 1e-8);
    if (usable.length < 1) throw new Error('姿态缺少可用的骨骼方向。');
    if (reanchorFeet) portraitId = null;
    clearFingers();
    fingerRotations = {};
    fingerAngles.clear();
    jointOffsets = normalizeTorsoOffsets(offsets);
    applyTorsoOffsets();
    for (const { id } of JOINTS) setJoint(id, id === 'shoulderCenter' ? shoulderAngles : [0, 0, 0], false);
    const oriented = fitAnatomy ? torsoRetargetDeltas(positions(), points, space) : {};
    const desiredTorso = Object.fromEntries(Object.entries(oriented).map(([id, delta]) =>
      [id, delta.clone().multiply(active.bones[id].getWorldQuaternion(new THREE.Quaternion()))]));
    const earCenter = fitAnatomy ? detectedEarCenter(points.neck, detail?.head) : null;
    const fitBend = fitAnatomy && space === '3d';
    const endByJoint = new Map(usable.map(([id, , , , end]) => [id, end]));
    const matched = new Set();
    for (const { id } of JOINTS) {
      const end = endByJoint.get(id);
      let rotation = desiredTorso[id];
      if (!rotation && !end) continue;
      const bone = active.bones[id];
      if (!rotation) {
        const tip = world(active.bones[end]);
        const destination = id === 'neck' && earCenter ? earCenter.clone() : vector(points[end]);
        const frame = active.root.userData.headFrame;
        if (id === 'neck' && earCenter && frame) {
          tip.copy(active.bones.head.localToWorld(new THREE.Vector3(0, ...frame.center)));
        }
        const current = tip.sub(world(bone)).normalize();
        const desired = destination.sub(vector(points[id])).normalize();
        const swing = new THREE.Quaternion().setFromUnitVectors(current, desired);
        rotation = swing.clone().multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
        const chain = fitBend && chains.find(item => item.joints[0] === id);
        if (chain) {
          const torso = chain.type === 'arm' ? oriented.shoulderCenter : oriented.pelvis;
          const twist = retargetLimbTwist(chain, points, current, desired, swing, torso);
          if (twist) rotation.premultiply(twist);
        }
      }
      const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
      // Nonuniform authored bone scale can make decomposed world quaternions slightly nonunit.
      bone.quaternion.copy(parent.multiply(rotation)).normalize();
      active.root.updateMatrixWorld(true);
      recordJoint(id);
      matched.add(id);
    }
    if (fitAnatomy && detail) applyDetectedExtremities(detail, space === '2d', matched);
    if (constrain && jointLimits) {
      for (const id of matched) if (active.bones[id] && constrainManualJoint(id)) recordJoint(id);
    }
    if (reanchorFeet) {
      for (const side of ['left', 'right']) {
        // Only replace an existing pin when both leg segments were detected.
        if (footLocks[side] && ['Hip', 'Knee'].every(part => usable.some(([id]) => id === side + part))) {
          footLocks[side] = captureFootAnchor(side);
        }
      }
    }
    maintainFootLocks();
    requestViewportRender();
    return matched.size;
  }
  function mirror() {
    const points = positions();
    const [x, y, z] = getJoint('shoulderCenter');
    const mirroredOffsets = Object.fromEntries(Object.entries(jointOffsets).map(([id, [side, rise, depth]]) =>
      [id, [-side, rise, depth]]));
    const opposite = id => id.startsWith('left') ? 'right' + id.slice(4) : id.startsWith('right') ? 'left' + id.slice(5) : id;
    const toes = Object.keys(toeBends).flatMap(id => [id.slice(0, -4), id]);
    const mirroredToes = toes.map(id => {
      const [x, y, z] = angles[opposite(id)];
      return [id, [x, -y, -z]];
    });
    const fitted = applyTargets(Object.fromEntries(Object.entries(points).map(([id, position]) => {
      return [opposite(id), [-position[0], position[1], position[2]]];
    })), { shoulderAngles: [x, -y, -z], offsets: mirroredOffsets });
    for (const [id, value] of mirroredToes) setJoint(id, value, false);
    active.root.updateMatrixWorld(true);
    return fitted;
  }
  let initialStance;
  function standHuman() {
    // The adult mesh's bind soles are already normalized to floor height.
    if (!footLocks.left && !footLocks.right) setPosition([position[0], 0, position[2]]);
    jointOffsets = normalizeTorsoOffsets();
    applyTorsoOffsets();
    for (const { id } of JOINTS) setJoint(id, [0, 0, 0], false);
    const points = positions();
    const standing = standingTorsoTargets(points);
    const look = active.bones.head.getWorldQuaternion(new THREE.Quaternion());
    const stance = chains.filter(chain => chain.type === 'leg').map(chain => {
      const ankle = active.bones[chain.joints[2]];
      return { chain, rotation: ankle.getWorldQuaternion(new THREE.Quaternion()) };
    });
    const scale = body.height;
    for (const [side, sign] of [['left', 1], ['right', -1]]) {
      const shoulder = points[side + 'Shoulder'];
      standing[side + 'Shoulder'] = shoulder;
      standing[side + 'Elbow'] = vector(shoulder).add(vector([.075 * sign, -.26, -.018]).multiplyScalar(scale)).toArray();
      standing[side + 'Wrist'] = vector(standing[side + 'Elbow']).add(vector([.008 * sign, -.24, .058]).multiplyScalar(scale)).toArray();
    }
    const fitted = applyTargets(standing);
    const head = active.bones.head;
    head.quaternion.copy(head.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(look));
    active.root.updateMatrixWorld(true);
    recordJoint('head');

    // Pelvis pitch also moves the thighs. Restore stance and ankle orientation from the bind pose.
    for (const { chain, rotation } of stance) {
      if (!footLocks[chain.side]) {
        const input = chainState(chain, positions(), points[chain.joints[2]], points[chain.joints[1]]);
        applyChain(chain, solveTwoBone(input), rotation);
      }
    }
    return fitted;
  }
  function standSkinned() {
    // Keep the model's authored stance. Straightening to generic joints tilts shoes with different bind axes.
    const targets = presetTargets('neutral');
    const armTargets = Object.fromEntries(chains.filter(chain => chain.type === 'arm')
      .flatMap(({ joints }) => joints.map(id => [id, targets[id]])));
    const fitted = applyTargets(armTargets);
    if (!footLocks.left && !footLocks.right) {
      const height = Math.min(skinnedSoleHeight('left'), skinnedSoleHeight('right'));
      if (Number.isFinite(height) && Math.abs(height) > .0002) {
        setPosition([position[0], position[1] - height, position[2]]);
      }
    }
    return fitted;
  }
  function preset(name) {
    portraitId = null;
    poseSource = null;
    if (name === 'neutral' && (active.modularBody?.controls.LegLength || model === 'sprout' || localModels[model]?.bindHeight) && !footLocks.left && !footLocks.right) {
      resetPose();
      return true;
    }
    if (name === 'neutral' && model === 'human') {
      clearFingers();
      fingerRotations = {};
      fingerAngles.clear();
      return standHuman();
    }
    if (name === 'neutral' && model !== 'segments' && !active.staticMeshBounds) return standSkinned();
    return applyTargets(presetTargets(name));
  }

  function resetPose() {
    if (active.staticMeshBounds) {
      setState({ actorRotation: [0, 0, 0], position: [0, 0, 0] });
      return;
    }
    portraitId = null;
    setChestMotion();
    setState({
      angles: {}, actorRotation: [0, 0, 0], jointOffsets: {}, fingerRotations: {}, footLocks: {}, poseSource: null,
      chestControls: { offsets: defaultChestControls.offsets }, position: [position[0], 0, position[2]],
    });
    const sole = model === 'segments' ? new THREE.Box3().setFromObject(active.root, true).min.y
      : Math.min(skinnedSoleHeight('left', true), skinnedSoleHeight('right', true));
    const floor = Number.isFinite(sole) ? sole : Math.min(soleHeight('left'), soleHeight('right'));
    // Ground via the actor's height so IK cannot rotate the freshly reset joints.
    if (Math.abs(floor) > .0002) setPosition([position[0], -floor, position[2]]);
    selectJoint(selection);
  }

  let lastActionRoot;
  function applyAction(name, time = 0, reference) {
    const action = ACTION_PRESETS[name];
    if (!action || !canUseAction(name, model)) return;
    // Action targets are authored in the unrotated actor frame. Restore the
    // whole-character transform after solving, including for subsequent frames.
    const rotation = actorRotation;
    if (rotation.every(value => !value)) return solveAction(action, name, time, reference);
    setActorRotation([0, 0, 0]);
    try {
      return solveAction(action, name, time, reference);
    } finally {
      setActorRotation(rotation);
      selectJoint(selection);
    }
  }
  function solveAction(action, name, time, reference) {
    if (!reference) {
      // Replacing a preset must not accumulate the previous stance's root offset.
      const prior = lastActionRoot;
      const keepOrigin = prior && [0,2].every(i => Math.abs(position[i]-prior.output[i]) < 1e-6);
      setState({ footLocks: {}, ...(keepOrigin ? { position: prior.origin } : {}) });
      preset('neutral');
      const ankles = Object.fromEntries(['left', 'right'].map(side =>
        [side, active.bones[side + 'Ankle'].getWorldQuaternion(new THREE.Quaternion())]));
      reference = { points: positions(), position: position.slice(), ankles };
    }
    const offset = actionRootOffset(name, reference.points, time, model);
    const points = actionTargets(name, reference.points, time, model);
    setPosition(vector(reference.position).add(vector(offset)).toArray());
    applyTargets(points, { shoulderAngles: action.shoulderAngles });
    portraitId = action.adultOnly ? name : null;
    for (const chain of chains) {
      if (chain.type !== 'leg') continue;
      const [, middle, end] = chain.joints;
      const target = vector(points[end]).add(vector(offset)).toArray();
      const pole = vector(points[middle]).add(vector(offset)).toArray();
      const orientation = action.freeAnkle === chain.side ? undefined : reference.ankles?.[chain.side];
      applyChain(chain, solveMove(chain, chainState(chain, positions(), target, pole)), orientation?.clone());
    }
    const facing = actionHeadFacing(name, time, model);
    if (facing) {
      const aim = vector(facing);
      const yaw = Math.atan2(aim.x, aim.z);
      const pitch = -Math.atan2(aim.y, Math.hypot(aim.x, aim.z));
      changeWorldOrientation('head', new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ')));
    }
    for (const [side, wrist] of Object.entries(action.wrists || {})) orientHand(side, wrist);
    poseHands(action.handGesture);
    lastActionRoot = { origin: reference.position.slice(), output: position.slice() };
    selectJoint(selection);
    return reference;
  }

  function portraitView() {
    const action = ACTION_PRESETS[portraitId];
    if (!action?.camera || !canUseAction(portraitId, model)) return;
    const [azimuth, elevation] = action.camera.map(THREE.MathUtils.degToRad);
    const direction = new THREE.Vector3().setFromSphericalCoords(1, Math.PI/2 - elevation, azimuth);
    // Compose against the posed head. Keep headroom even when the subject leans toward the camera.
    const scale = actorScale();
    const height = action.frameHeight * scale;
    const head = world(active.bones.head);
    const focus = head.clone().lerp(world(active.bones.pelvis), height / scale * .34);
    const up = new THREE.Vector3(0,1,0).addScaledVector(direction, -direction.y).normalize();
    const fov = 30;
    const distance = height / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
    const delta = head.sub(focus);
    const room = .43 * height * (1 - delta.dot(direction)/distance) - .14 * scale;
    focus.addScaledVector(up, delta.dot(up) - room);
    applyCameraState({ ...neutralLens, position: focus.clone().addScaledVector(direction, distance).toArray(), target: focus.toArray(), fov });
    activeShot = '';
    requestViewportRender();
  }
  let viewportLens, exportLens;
  const viewportDiagonal = () => camera.zoom * Math.hypot(1, imageSize[0] / imageSize[1]);
  function drawScene(context, view, mode) {
    const preview = mode === 'viewport';
    const depth = mode === 'depth';
    const enabled = view.isPerspectiveCamera && !(preview && lightComposition) &&
      (lens.fisheye > 0 || (lens.depthOfField && !depth));
    if (!enabled) {
      if (preview) viewportLens?.release();
      else if (!lens.depthOfField && !lens.fisheye) exportLens?.release();
      context.render(scene, view);
      return;
    }
    const pass = preview ? viewportLens ||= createLensPass(context) : exportLens ||= createLensPass(context);
    const guides = preview && lens.depthOfField
      ? [dots, groundMarker, boneGuides, fingerGuides, chestGuides, faceGuide, lightGuides, gizmo.getHelper()] : null;
    pass.draw(scene, view, lens, preview ? viewportDiagonal() : Math.hypot(1, view.aspect), depth, guides, actorPivot, grid);
  }
  // Convert canvas picks to the original perspective image, including the
  // TransformControls raycaster used by rotation rings and translation axes.
  function undistortPointer(point) {
    return point && !lightComposition && lens.fisheye
      ? distortLensPoint(point, lens.fisheye, camera.aspect, viewportDiagonal(), true) : point;
  }
  const pointerForGizmo = gizmo._getPointer;
  gizmo._getPointer = event => undistortPointer(pointerForGizmo(event));

  function outputCamera() {
    const value = (lightComposition?.camera || camera).clone();
    value.aspect = imageSize[0] / imageSize[1];
    value.zoom = 1;
    value.updateProjectionMatrix();
    value.updateMatrixWorld();
    return value;
  }
  function projectedPoints(value, coords = positions(), settings = landmarks, drawClippedEdges = false) {
    const [outputWidth, outputHeight] = imageSize;
    const head = active.bones.head;
    const facing = new THREE.Vector3(0, 0, 1).transformDirection(head.matrixWorld);
    const towardCamera = value.getWorldPosition(new THREE.Vector3()).sub(world(head)).normalize();
    const { headFrame, faceLandmarks, footLandmarks } = active.root.userData;
    const guide = active.openPoseAnchors?.headGuide;
    let headView;
    if (guide) {
      const front = vector(guide.facing).transformDirection(head.matrixWorld);
      const left = vector(guide.leftEar).sub(vector(guide.rightEar)).transformDirection(head.matrixWorld);
      headView = { front: front.dot(towardCamera), left: left.dot(towardCamera) };
    }
    return collectLandmarks({
      model, coords, settings, headFrame, faceLandmarks, footLandmarks, ...active.openPoseAnchors,
      faceVisible: facing.dot(towardCamera) > .18, headView,
      bonePoint, hasFingerBones: fingerBones[model].size > 0,
      boneTail(id) {
        return fingerTail(anatomicalBone(id))?.toArray() ?? null;
      },
      project(point) {
        const ndc = vector(point).project(value);
        distortLensPoint(ndc, lens.fisheye, value.aspect, Math.hypot(1, value.aspect));
        if (![ndc.x, ndc.y, ndc.z].every(Number.isFinite) || Math.abs(ndc.z) > 1 ||
            (!drawClippedEdges && (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1))) return [0, 0, 0];
        return [round((ndc.x + 1) * outputWidth / 2), round((1 - ndc.y) * outputHeight / 2), 1];
      },
    });
  }
  function exportState(depthCanvas, { includeTimeline = true } = {}) {
    // Use the real silhouette, including skinned extremities and clothing,
    // clipped to the output crop. Reuse the captured depth when applying.
    if (!depthCanvas && renderer.isWebGLRenderer) {
      depthCanvas = document.createElement('canvas');
      renderOutput('depth', depthCanvas);
    }
    const actor_bbox = depthCanvas ? depthSilhouette(depthCanvas) : null;
    const withLayouts = pose => {
      const { moss, universal } = poseLayouts(pose);
      return { ...pose, moss_layout: moss, universal_layout: universal };
    };
    const state = getState(includeTimeline);
    const canvas = { canvas_width: imageSize[0], canvas_height: imageSize[1] };
    const schema = { schema: 'eagle-pose', version: 1, ...state, actor_bbox, light_rig: lightReport(),
      rotation_order: 'XYZ', rotation_units: 'degrees', axes: 'x-right-y-up-z-forward' };
    if (active.staticMeshBounds) {
      return withLayouts({ ...schema, angles: {}, joints_3d: {}, landmark_details: {},
        openpose: { ...canvas, people: [] }, openpose_body25: { ...canvas, people: [] } });
    }
    const coords = positions();
    const points = projectedPoints(outputCamera(), coords, state.landmarks);
    return withLayouts({
      ...schema,
      joints_3d: coords, landmark_details: points.details,
      openpose: { ...openPoseDocument(points), ...canvas }, openpose_body25: { ...openPoseDocument(points, 'BODY_25'), ...canvas },
    });
  }
  function renderOutput(mode, canvas2D) {
    const [outputWidth, outputHeight] = imageSize;
    canvas2D.width = outputWidth;
    canvas2D.height = outputHeight;
    const chosenCamera = outputCamera();
    if (mode === 'pose') {
      const context = canvas2D.getContext('2d');
      if (active.staticMeshBounds) {
        context.fillStyle = '#000';
        context.fillRect(0, 0, outputWidth, outputHeight);
      } else drawOpenPose(context, projectedPoints(chosenCamera, undefined, landmarks, true), outputWidth, outputHeight);
      return;
    }
    renderStill(mode, canvas2D, chosenCamera);
  }

  function renderThumbnail(canvas2D, pose, width = 216) {
    const original = pose && getState();
    const lastChestMotion = chestMotion;
    const wasSuppressed = suppressView;
    suppressView = true;
    try {
      if (pose) setState({ schema: 'eagle-pose', fingerRotations: {}, footLocks: {}, ...pose, image_size: imageSize });
      canvas2D.width = width;
      canvas2D.height = Math.round(width * 4 / 3);
      const joints = Object.values(positions()).map(vector);
      const center = new THREE.Box3().setFromPoints(joints).getCenter(new THREE.Vector3());
      const view = new THREE.OrthographicCamera(-1, 1, 1, -1, .03, 20);
      view.position.copy(center).add(new THREE.Vector3(.46, .17, 4));
      view.lookAt(center);
      view.updateMatrixWorld(true);
      syncChestArticulation(false);
      const bounds = visibleActorBounds(view.matrixWorldInverse);
      const midpoint = bounds.getCenter(new THREE.Vector3());
      const span = bounds.getSize(new THREE.Vector3());
      const aspect = canvas2D.width / canvas2D.height;
      const halfHeight = Math.max(span.y / .88, span.x / (.86 * aspect), .12) / 2;
      const halfWidth = halfHeight * aspect;
      view.top = midpoint.y + halfHeight;
      view.bottom = midpoint.y - halfHeight;
      view.right = midpoint.x + halfWidth;
      view.left = midpoint.x - halfWidth;
      view.updateProjectionMatrix();
      renderStill('white', canvas2D, view);
    } finally {
      try {
        if (original) {
          chestMotion = lastChestMotion;
          setState(original);
        } else syncChestArticulation();
      }
      finally { suppressView = wasSuppressed; }
    }
  }

  function renderStill(mode, canvas2D, chosenCamera) {
    const context = canvas2D.getContext('2d');
    exportRenderer ||= new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    const { width, height } = canvas2D;
    if (exportRenderer.domElement.width !== width || exportRenderer.domElement.height !== height) {
      exportRenderer.setSize(width, height, false);
    }
    exportRenderer.toneMapping = mode === 'depth' ? THREE.NoToneMapping : renderer.toneMapping;
    exportRenderer.toneMappingExposure = renderer.toneMappingExposure;
    const { background, overrideMaterial } = scene;
    syncLights();
    const helpers = [grid, dots, groundMarker, boneGuides, fingerGuides, chestGuides, faceGuide, lightGuides, gizmo.getHelper()];
    const helperVisibility = helpers.map(helper => helper.visible);
    helpers.forEach(helper => { helper.visible = false; });
    scene.background = new THREE.Color(mode === 'depth' ? '#000' : whiteBackground);
    // Use the same clay material and draw order in every capture, regardless of viewport colours.
    const previewColors = modelAppearance[model]?.previewColors && active.appearance?.setPreviewColors;
    if (mode === 'depth') {
      const material = volumeModels.has(model) ? humanDepthMaterial : depthMaterial;
      const bounds = active.staticMeshBounds;
      const points = bounds ? [bounds.min.x, bounds.max.x].flatMap(x => [bounds.min.y, bounds.max.y]
        .flatMap(y => [bounds.min.z, bounds.max.z].map(z => actorPoint(new THREE.Vector3(x, y, z)).toArray())))
        : Object.values(positions());
      const values = points.map(point => -vector(point).applyMatrix4(chosenCamera.matrixWorldInverse).z);
      material.uniforms.nearSurface.value = Math.min(...values) - .16;
      material.uniforms.farSurface.value = Math.max(...values) + .18;
      scene.overrideMaterial = material;
    }
    try {
      if (previewColors) previewColors(false);
      syncChestArticulation(false);
      drawScene(exportRenderer, chosenCamera, mode);
      context.drawImage(exportRenderer.domElement, 0, 0);
    } finally {
      if (previewColors) previewColors(true);
      scene.background = background;
      scene.overrideMaterial = overrideMaterial;
      helpers.forEach((helper, index) => { helper.visible = helperVisibility[index]; });
      syncChestArticulation();
    }
  }

  function updateViewportProjection() {
    if (!(viewportWidth > 0 && viewportHeight > 0)) return;
    const rect = configureOutputFrameProjection(camera, viewportWidth, viewportHeight, lightComposition ? null : imageSize);
    orbit.panSpeed = navigation.pan / camera.zoom;
    callbacks.onOutputFrame?.(rect);
    requestViewportRender();
  }

  new ResizeObserver(() => {
    const bounds = canvas.getBoundingClientRect();
    if (!(bounds.width > 0 && bounds.height > 0)) return;
    viewportWidth = bounds.width;
    viewportHeight = bounds.height;
    renderer.setSize(viewportWidth, viewportHeight, false);
    updateViewportProjection();
  }).observe(canvas);

  // Driven by actual user input, never by exports, programmatic camera updates
  // or idle RAFs. Damping gets an intermediate pass before the final redraw.
  let autoQuality = 'high', previewPointer, previewTimer;
  function settlePreview() {
    clearTimeout(previewTimer);
    autoQuality = 'standard';
    requestViewportRender();
    previewTimer = setTimeout(() => {
      autoQuality = 'high';
      requestViewportRender();
    }, 350);
  }
  function interactivePreview(pointer) {
    if (!active.previewLod || previewQuality !== 'auto') return;
    if (pointer != null) previewPointer = pointer;
    clearTimeout(previewTimer);
    if (autoQuality !== 'light') {
      autoQuality = 'light';
      requestViewportRender();
    }
    if (previewPointer == null) previewTimer = setTimeout(settlePreview, 140);
  }
  function releasePreview(event) {
    if (previewPointer == null || (event.pointerId != null && event.pointerId !== previewPointer)) return;
    previewPointer = undefined;
    settlePreview();
  }
  const workspace = canvas.closest?.('.pose-workspace') || canvas;
  workspace.addEventListener('pointermove', event => {
    if (event.buttons && (event.target === canvas || event.target.type === 'range')) interactivePreview(event.pointerId);
  }, true);
  workspace.addEventListener('input', event => {
    if (event.target.type === 'range') interactivePreview();
  }, true);
  canvas.addEventListener('wheel', () => interactivePreview(), { passive: true });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
    window.addEventListener(event, releasePreview, true);
  }

  let cameraDrag;
  canvas.addEventListener('pointerdown', event => {
    if (!event.altKey || gizmo.dragging || cameraDrag || ![0, 1, 2].includes(event.button)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cameraDrag = {
      pointer: event.pointerId, button: event.button, x: event.clientX, y: event.clientY,
      position: camera.position.clone(), target: orbit.target.clone(), orientation: camera.quaternion.clone(),
      height: canvas.clientHeight || 1,
    };
    canvas.setPointerCapture(event.pointerId);
    orbit.enabled = false;
    canvas.classList.add('is-camera-drag');
  }, true);
  canvas.addEventListener('pointermove', event => {
    if (!cameraDrag || cameraDrag.pointer !== event.pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const { x, y, height, button, position, target, orientation } = cameraDrag;
    const dx = event.clientX - x;
    const dy = event.clientY - y;
    const offset = position.clone().sub(target);
    orbit.target.copy(target);
    if (button === 0) {
      const spherical = new THREE.Spherical().setFromVector3(offset);
      spherical.theta -= dx / height * Math.PI * 2 * navigation.orbit;
      spherical.phi -= dy / height * Math.PI * 2 * navigation.orbit;
      spherical.makeSafe();
      offset.setFromSpherical(spherical);
    } else if (button === 1) {
      const units = 2 * offset.length() * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / (height * camera.zoom) * navigation.pan;
      const shift = new THREE.Vector3(-dx * units, dy * units, 0).applyQuaternion(orientation);
      orbit.target.add(shift);
    } else {
      const distance = THREE.MathUtils.clamp(offset.length() * Math.exp((dx + dy) / height * 2.5 * navigation.zoom), orbit.minDistance, orbit.maxDistance);
      offset.setLength(distance);
    }
    camera.position.copy(orbit.target).add(offset);
    orbit.update();
  }, true);
  function finishCameraDrag(event) {
    if (!cameraDrag || cameraDrag.pointer !== event.pointerId) return;
    event.stopImmediatePropagation();
    cameraDrag = null;
    orbit.enabled = true;
    canvas.classList.remove('is-camera-drag');
    if (!lightComposition) callbacks.viewSettled?.();
  }
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(event, finishCameraDrag, true);
  }

  const ray = new THREE.Raycaster();
  const boneAxis = new THREE.Vector3();
  const boneUp = new THREE.Vector3(0, 1, 0);
  const eyePoint = new THREE.Vector3();
  function pixelSize(position) {
    const depth = -eyePoint.copy(position).applyMatrix4(camera.matrixWorldInverse).z;
    return 2 * Math.max(depth, camera.near) / (Math.max(1, viewportHeight) * camera.projectionMatrix.elements[5]);
  }
  function positionGuide(mesh, start, end, maxRadius = .029) {
    if (skeletonStyle === 'points') { mesh.visible = false; return; }
    if (start.isVector3) mesh.position.copy(start);
    else start.getWorldPosition(mesh.position);
    const endpoint = end.isVector3 ? boneAxis.copy(end) : end.getWorldPosition(boneAxis);
    const length = endpoint.sub(mesh.position).length();
    mesh.visible = length > 1e-6;
    if (!mesh.visible) return;
    const units = pixelSize(mesh.position);
    const base = Math.min(maxRadius, Math.max(.006, length * .115));
    const line = skeletonStyle === 'line';
    mesh.geometry = line ? lineGeometry : boneGeometry;
    // The M-shaped face guide and local handles are already small. Protect
    // their legibility, and cap large bones when zooming in on a single limb.
    const detail = !mesh.userData.parent;
    const radius = detail
      ? Math.max(.7 * units, Math.min(base, (line ? 1 : 2.4) * units) * detailScale())
      : Math.max((line ? .65 : 1.1) * units, Math.min(base, (line ? 1.6 : 12) * units) * skeletonScale);
    if (!detail) mesh.userData.hitSize = Math.max(base, radius, 5 * units);
    mesh.quaternion.setFromUnitVectors(boneUp, boneAxis.divideScalar(length));
    mesh.scale.set(radius, length, radius);
  }
  function aimPointer(event) {
    const bounds = canvas.getBoundingClientRect();
    ray.setFromCamera(undistortPointer(new THREE.Vector2((event.clientX - bounds.left) / bounds.width * 2 - 1,
      1 - (event.clientY - bounds.top) / bounds.height * 2)), camera);
  }
  const toeGuideEnd = new THREE.Vector3();
  const guideStart = new THREE.Vector3();
  const guideEnd = new THREE.Vector3();
  function pickBodyJoint() {
    if (groundMarker.visible && ray.intersectObject(groundMarker, true).length) return GROUND_PIVOT.id;
    if (!dots.visible) return null;
    if (faceGuide.visible && ray.intersectObjects(faceGuide.children.filter(m => m.visible), false).length) return 'head';
    const dot = ray.intersectObjects(dots.children, false)[0]?.object;
    const link = boneGuides.visible ? ray.intersectObjects(boneGuides.children.filter(mesh => mesh.visible), false)[0]?.object : null;
    if (dot && Object.hasOwn(toeBends, link?.userData.joint) && dot.userData.joint === link.userData.parent) {
      const end = toeEnd(link.userData.joint, toeGuideEnd);
      if (ray.ray.distanceSqToSegment(dot.position, end) + 1e-8 < ray.ray.distanceSqToPoint(dot.position)) return link.userData.joint;
    }
    return (dot || link)?.userData.joint ?? null;
  }
  // Small detail handles can sit entirely inside a wrist or torso gizmo.
  // Claim a hit before OrbitControls / TransformControls start their own drag.
  let detailDrag;
  let pointerStart;
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.altKey || cameraDrag || detailDrag || gizmo.dragging ||
        !['rotate', 'move'].includes(tool)) return;
    aimPointer(event);
    const finger = pickFinger(ray);
    const chest = chestGuides.visible
      ? ray.intersectObjects(chestGuidePairs.map(pair => pair.dot), false)[0]?.object.userData.joint : null;
    const underGizmo = !finger && !chest && gizmo.axis ? pickBodyJoint() : null;
    const guideDot = underGizmo && active.guideAnchors?.[underGizmo] && underGizmo !== selection
      && ray.intersectObjects(dots.children, false)[0]?.object.userData.joint === underGizmo;
    const id = finger || chest || ((guideDot || underGizmo === GROUND_PIVOT.id || Object.hasOwn(toeBends, underGizmo)) && underGizmo);
    if (!id || (id === selection && (!chest && tool === 'rotate' || id === GROUND_PIVOT.id))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    pointerStart = null;
    canvas.focus({ preventScroll: true });
    callbacks.select?.(id);
    detailDrag = { pointer: event.pointerId };
    if (chest && !finger) {
      callbacks.startEdit?.();
      const origin = world(getChestHandle(id));
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), origin);
      const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
      Object.assign(detailDrag, { id, plane, grabOffset: origin.sub(hit) });
    }
    canvas.setPointerCapture(event.pointerId);
  }, true);
  canvas.addEventListener('pointermove', event => {
    if (detailDrag?.pointer !== event.pointerId) return;
    event.stopImmediatePropagation();
    if (!detailDrag.id || !getChestHandle(detailDrag.id)) return;
    aimPointer(event);
    const point = ray.ray.intersectPlane(detailDrag.plane, new THREE.Vector3());
    if (point) {
      moveBy(point.add(detailDrag.grabOffset).toArray(), { joint: detailDrag.id });
      snapToGround();
      callbacks.updateEdit?.();
    }
  }, true);
  function endDetailDrag(event) {
    if (detailDrag?.pointer !== event.pointerId) return;
    event.stopImmediatePropagation();
    const { id } = detailDrag;
    detailDrag = null;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (id) callbacks.endEdit?.();
  }
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(event, endDetailDrag, true);
  }
  canvas.addEventListener('pointerdown', event => {
    if (event.button === 0) canvas.focus({ preventScroll: true });
    pointerStart = event.button === 0 && !gizmo.axis ? [event.clientX, event.clientY] : null;
  });
  canvas.addEventListener('pointerup', event => {
    const start = pointerStart;
    pointerStart = null;
    if (!start || event.button !== 0 || Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 5 || gizmo.axis) return;
    aimPointer(event);
    const hitLight = lightGuides.visible && ray.intersectObjects(LIGHT_SLOTS.map(id => lights[id].bulb), false)[0];
    if (hitLight) {
      const id = hitLight.object.userData.light;
      selectLight(id);
      callbacks.selectLight?.(id);
      return;
    }
    if (tool === 'light') return;
    const detail = pickFinger(ray) || (chestGuides.visible && ray.intersectObjects(chestGuidePairs.map(pair => pair.dot), false)[0]?.object.userData.joint);
    if (detail) { callbacks.select?.(detail); return; }
    callbacks.select?.(pickBodyJoint());
  });
  function renderViewport() {
    viewportFrame = null;
    if (!viewportInView || document.hidden) return;
    orbit.update();
    syncLights();
    if (gizmo.object === guideRotationTarget && !gizmo.dragging) syncGuideRotationTarget(selection);
    const activeHand = fingerById.get(selection)?.side ?? /^(left|right)Wrist$/.exec(selection || '')?.[1];
    const closeHand = activeHand && camera.position.distanceToSquared(orbit.target) < 1.25 ** 2;
    dots.visible = viewGuides.skeleton && !closeHand && !active.staticMeshBounds;
    boneGuides.visible = dots.visible && skeletonStyle !== 'points';
    groundMarker.visible = (dots.visible || Boolean(active.staticMeshBounds)) && tool !== 'light';
    if (groundMarker.visible) {
      groundMarker.position.copy(actorPivot.position);
      groundMarker.quaternion.copy(camera.quaternion);
      groundMarker.material = selection === GROUND_PIVOT.id ? dotOn : groundRing.material;
    }
    if (dots.visible) {
      camera.updateMatrixWorld();
      updateFaceGuide();
      for (const dot of dots.children) {
        const { joint, part } = dot.userData;
        const toe = Object.hasOwn(toeBends, joint);
        if (toe) toeEnd(joint, dot.position);
        else jointGuideWorld(active, joint, dot.position);
        const locked = (footLocks.left && joint === 'leftAnkle') || (footLocks.right && joint === 'rightAnkle');
        const selected = joint === selection;
        const units = pixelSize(dot.position);
        const factor = toe ? .68 : joint === 'shoulderCenter' ? 1.18 : 1;
        const radius = THREE.MathUtils.clamp(.018 / units, 5, 9.5) * factor * skeletonScale;
        dot.material = selected ? bodyDotOn : locked ? dotLocked : dotMaterials[part];
        dot.quaternion.copy(camera.quaternion);
        dot.scale.setScalar(units * Math.max(selected ? 4.5 : 2.2, radius * (selected ? 1.4 : 1)));
        dot.renderOrder = selected ? 13 : 10;
        dot.userData.hitSize = Math.max(5.5 * units, .018 * factor * (selected ? 1.4 : 1), dot.scale.x);
      }
    } else faceGuide.visible = false;
    if (boneGuides.visible) {
      for (const bone of boneGuides.children) {
        const { joint, parent, part } = bone.userData;
        const toe = Object.hasOwn(toeBends, joint);
        positionGuide(bone, jointGuideWorld(active, parent, guideStart),
          toe ? toeEnd(joint, toeGuideEnd) : jointGuideWorld(active, joint, guideEnd), toe ? .012 : undefined);
        bone.material = joint === selection ? boneOn : boneMaterials[part];
      }
    }
    fingerGuides.visible = viewGuides.skeleton && Boolean(activeHand) && tool !== 'light' && !active.staticMeshBounds;
    if (fingerGuides.visible) updateFingerGuides(activeHand);
    if (chestGuides.visible) {
      for (const { name, dot, link } of chestGuidePairs) {
        const bone = active.root.getObjectByName(name);
        dot.visible = link.visible = Boolean(bone);
        if (!bone) continue;
        bone.getWorldPosition(dot.position);
        dot.material = name === selection ? dotOn : chestDotMaterial;
        positionGuide(link, active.bones.shoulderCenter, bone, .009);
      }
    }
    const lod = active.previewLod;
    const quality = previewQuality === 'auto' ? autoQuality : previewQuality;
    if (!lod || quality === 'high') return drawScene(renderer, camera, 'viewport');
    // Only this synchronous viewport draw borrows a reduced index. Every export,
    // normal calculation, raycast and skinning query sees the full topology.
    try {
      lod.geometry.setIndex(lod[quality]);
      drawScene(renderer, camera, 'viewport');
    } finally {
      lod.geometry.setIndex(lod.high);
    }
  }

  setState({ navigation: defaultNavigation });
  preset('neutral');
  if (model === 'human') initialStance = JSON.stringify(angles);
  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver(entries => {
      const entry = entries.at(-1);
      viewportInView = entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0;
      updateViewportVisibility();
    }).observe(canvas);
  }
  document.addEventListener('visibilitychange', updateViewportVisibility);
  canvas.addEventListener('webglcontextrestored', requestViewportRender);
  requestViewportRender();
  return {
    getState, setState: grounded(setState), selectJoint, setTool, setView, setLensPreset, focusCameraTarget, frame,
    getJoint, setJoint: grounded(setEditableJoint), renderOutput, renderThumbnail, exportState,
    applyTargets: grounded(applyTargets), preset: grounded(preset), mirror: grounded(mirror),
    saveShot, loadShot: grounded(loadShot), removeShot, canMove, getJointPosition, moveJoint: grounded(moveJoint),
    resetPose: grounded(resetPose), toggleFootLock, groundFeet: grounded(groundFeet), applyAction: grounded(applyAction), portraitView,
    getClip: () => structuredClone(currentClip()), replaceClip, seekClip: grounded(seekClip),
    snapToGround, soleHeight, previewInteraction: () => interactivePreview(), chestTracks: () => active.chestTracks?.(),
    resetJointOffset: grounded(resetJointOffset), setChestMotion: grounded(setChestMotion), getChestMotionOffsets,
    getLight, selectLight, moveLight, frameLight, getHandJoints, frameHand, getFingerCurl,
    getThumbClosure, setThumbClosure: grounded(setThumbClosure),
    setFingerCurls: grounded(setFingerCurls), setHandPose: grounded(setHandPose),
    retryHumanModel, ensureModel,
    getModelInfo: () => ({
      ...(model === 'human' ? active.sourceInfo || { name: 'MakeHuman · 可调成人白模', source: 'https://static.makehumancommunity.org/makehuman.html', license: 'CC0 1.0' } :
        model === 'quaternius' ? { name: 'Quaternius · UAL Mannequin', source: 'https://quaternius.com/packs/universalanimationlibrary.html', license: 'CC0 1.0' } :
          { name: (model === linkedMeshModel ? '连线角色网格' : localModels[model]?.name ?? modularModels[model]?.name)
              || 'Eagle · 分段白模', source: '', license: '' }),
      models: [...new Set([...Object.keys(models), ...Object.keys(modularModels), ...Object.keys(localModels)])],
      loadedModels: Object.keys(models),
      localModels: Object.values(localModels).map(({ id, name }) => ({ id, name })),
      linkedMeshLoaded: Boolean(lastLinkedDigest),
      rigless: Boolean(active.staticMeshBounds),
      hasPreviewLod: Boolean(active.previewLod),
      fbxParts: active.fbxParts,
      modularBodyControls: active.modularBody?.controls || {},
      appearance: active.appearance && { garments: active.appearance.garments, shapes: active.appearance.shapes },
      humanModel: { error: humanModelError, loading: Boolean(humanModelLoad) },
    }),
  };
}
