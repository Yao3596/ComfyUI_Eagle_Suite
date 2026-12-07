import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { TransformControls } from './vendor/TransformControls.js';
import { GLTFLoader } from './vendor/loaders/GLTFLoader.js';
import { collectLandmarks, drawOpenPose, footPoints, openPoseDocument } from './pose-landmarks.js';
import { constrainRootDisplacement, limitBendTarget, solveTwoBone } from './pose-ik.js';
import { createHumanModel, heightRange, legLengthRange, torsoWidthRange } from './human-model.js';
import { enableVolumeSkinning } from './pose-skinning.js';
import { ACTION_PRESETS, actionHeadFacing, actionRootOffset, actionTargets } from './pose-actions.js';
import { DEFAULT_POSE_IMAGE_SIZE, POSE_IMAGE_SIZE_RANGE, normalizePoseImageSize } from './pose-format.js';
import { createModularBody, readModularBodySettings, createPowerBodyDeformer, splitPowerClothing,
  POWER_BODY_CONTROLS, POWER_MODEL_ID } from './modular-body.js';

export const DEFAULT_WHITE_BACKGROUND = '#4a5054';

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
const defaultNavigation = { orbit: 1, pan: 1, zoom: 1 };
export const LIGHT_SLOTS = Object.freeze(['key', 'fill', 'rim']);
const lightColors = { key: '#fff4df', fill: '#dbeaff', rim: '#97e8e0' };
const lightMarkerColors = { key: '#ffc969', fill: '#8dbdff', rim: '#8ff1de' };
const lightTargets = new Set(['world', 'actor', ...JOINTS.map(joint => joint.id)]);
const lightCoordinates = value => value.map(n => THREE.MathUtils.clamp(n, -60, 60));
const modularModels = {};
const retiredBuiltinModels = new Set(['modular-female', 'modular-male']);
const localModelCatalog = './assets/local-models/catalog.json';
const linkedMeshModel = 'linked-mesh';
const meshDigestPattern = /^[a-f0-9]{64}$/u;
const modularBoneNames = {
  pelvis: 'spine', spine: 'spine.001', chest: 'spine.003', neck: 'spine.004', head: 'spine.006',
  leftShoulder: 'upper_arm.L', leftElbow: 'forearm.L', leftWrist: 'hand.L',
  rightShoulder: 'upper_arm.R', rightElbow: 'forearm.R', rightWrist: 'hand.R',
  leftHip: 'thigh.L', leftKnee: 'shin.L', leftAnkle: 'foot.L', leftToe: 'toe.L',
  rightHip: 'thigh.R', rightKnee: 'shin.R', rightAnkle: 'foot.R', rightToe: 'toe.R',
};
const modularFingerNames = Object.fromEntries(FINGER_JOINTS.map(({ id, digit, segment, side }) => [
  id, `${digit === 'thumb' ? digit : `f_${digit}`}.0${segment}.${side[0].toUpperCase()}`,
]));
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
  `chest_soft_${side[0]}`, { side, parent: 'chest', label: side === 'left' ? '左胸形变点' : '右胸形变点' },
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
    const length = Math.hypot(...next);
    return [side, length > maxChestOffset ? next.map(value => value * maxChestOffset / length) : next];
  }));
}

const whiteMaterial = new THREE.MeshStandardMaterial({ color: '#e5e8e6', roughness: .67, metalness: .035 });
const humanMaterial = enableVolumeSkinning(whiteMaterial.clone());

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
  core: '#4edbc9', head: '#82d9f1', leftArm: '#529bed', rightArm: '#f68d79', leftLeg: '#af91f7', rightLeg: '#f1ba60',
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

async function skinnedModel(asset = './assets/quaternius-mannequin.glb', {
  id, boneNames = {}, fingerNames = {}, appearance, headProfile,
} = {}) {
  const { scene: model } = await new GLTFLoader().loadAsync(asset);
  if (id === POWER_MODEL_ID) splitPowerClothing(model, THREE);
  const bones = {};
  const sourceBones = new Map();
  let skinned = false;
  model.traverse(node => {
    if (node.isBone) sourceBones.set(node.userData.name ?? node.name, node);
    if (node.isMesh) {
      node.material = whiteMaterial;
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
  const bounds = new THREE.Box3().setFromObject(model);
  const center = bounds.getCenter(new THREE.Vector3());
  model.position.sub(new THREE.Vector3(center.x, bounds.min.y, center.z));
  const rest = restOf(bones);
  const modularBody = createModularBody(model, sourceBones);
  const setModularBody = modularBody ? settings => {
    modularBody.apply(settings);
    for (const [id, bone] of Object.entries(bones)) rest[id].copy(bone.quaternion);
  } : undefined;
  const openPoseAnchors = Object.keys(boneNames).length ? nativeOpenPoseAnchors(bones, headProfile) : {};
  return { root, bones, rest, modularBody, setModularBody, openPoseAnchors,
    appearance: createLocalAppearance(model, appearance, id === POWER_MODEL_ID ? root : undefined) };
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

export async function createPoseScene(canvas, callbacks = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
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

  const camera = new THREE.PerspectiveCamera(34, 1, .03, 60);
  camera.position.set(2.15, 1.50, 4.25);
  const orbit = new OrbitControls(camera, canvas);
  orbit.target.set(0, .86, 0);
  orbit.enableDamping = true;
  orbit.minDistance = .18;
  orbit.maxDistance = 10;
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
  const dotMaterials = Object.fromEntries(Object.entries(guideColors).map(([part, color]) => [part, guideMaterial(color, .95)]));
  const dotOn = guideMaterial('#e7fff7', 1);
  const dotLocked = guideMaterial('#ffb74e', 1);
  const dots = new THREE.Group();
  scene.add(dots);
  const boneGuides = new THREE.Group();
  const boneGeometry = createBoneGuideGeometry();
  const boneMaterials = Object.fromEntries(Object.entries(guideColors).map(([part, color]) => [part, guideMaterial(color, .91, true)]));
  const boneOn = guideMaterial('#c1ffe1', .99, true);
  scene.add(boneGuides);
  for (const { id, parent } of JOINTS) {
    const part = boneGuidePart(id);
    const dot = new THREE.Mesh(dotGeometry, dotMaterials[part]);
    dot.userData = { joint: id, part };
    dot.renderOrder = 10;
    dots.add(dot);
    if (parent) {
      const mesh = new THREE.Mesh(boneGeometry, boneMaterials[part]);
      mesh.userData = { joint: id, parent: id === 'neck' ? 'shoulderCenter' : parent, part };
      mesh.renderOrder = 9;
      boneGuides.add(mesh);
    }
  }
  const fingerGuides = new THREE.Group();
  fingerGuides.visible = false;
  scene.add(fingerGuides);
  const fingerGuidePairs = FINGER_JOINTS.map(({ id, parent, side, segment }) => {
    const part = boneGuidePart(parent);
    const dot = new THREE.Mesh(dotGeometry, dotMaterials[part]);
    dot.userData = { joint: id, part, side };
    dot.renderOrder = 13;
    const link = new THREE.Mesh(boneGeometry, boneMaterials[part]);
    link.userData = { joint: id, part, side };
    link.renderOrder = 12;
    fingerGuides.add(link, dot);
    const next = segment < 3 ? id.replace(`_0${segment}_`, `_0${segment + 1}_`) : id.replace('_03_', '_04_leaf_');
    return { id, part, side, dot, link, next, end: new THREE.Vector3() };
  });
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
    models[id] = rig;
  }
  function ensureModel(id, meshAsset = lastLinkedDigest) {
    if (retiredBuiltinModels.has(id) && !Object.hasOwn(localModels, id)) {
      return retryHumanModel().then(() => true);
    }
    const linked = id === linkedMeshModel;
    if (linked && (typeof meshAsset !== 'string' || !meshDigestPattern.test(meshAsset))) {
      return Promise.reject(new Error('连线网格的保存标识无效。'));
    }
    if (linked ? linkedMeshes.has(meshAsset) : Object.hasOwn(models, id)) return Promise.resolve(true);
    const spec = linked ? {
      asset: new URL(`../model_assets/${meshAsset}`, location.href).href, name: '连线网格', rigless: true,
    } : (Object.hasOwn(modularModels, id) ? {
      ...modularModels[id], boneNames: modularBoneNames, fingerNames: modularFingerNames,
    } : Object.hasOwn(localModels, id) ? localModels[id] : null);
    if (!spec) return Promise.resolve(false);
    const key = linked ? meshAsset : id;
    if (modelLoads.has(key)) return modelLoads.get(key);
    const load = spec.rigless ? staticModel(spec.asset, linked ? meshAsset : undefined, spec.appearance) : skinnedModel(spec.asset, spec);
    const pending = load.then(value => {
      const rig = prepare(value);
      if (linked) {
        linkedMeshes.set(meshAsset, rig);
        if (!lastLinkedDigest) lastLinkedDigest = meshAsset;
        fingerBones[id] ||= new Map();
      } else registerModel(id, rig);
      return true;
    }).catch(error => {
      throw new Error(`无法加载${spec.name}。${error.message}`, { cause: error });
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
    readLocalCatalog().then(entries => { localModels = entries; })
      .catch(error => console.warn('Eagle local model catalog:', error.message)),
  ]);
  let model = models.human ? 'human' : models.quaternius ? 'quaternius' : 'segments';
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
  let jointLimits = false;
  let landmarks = { hands: true, feet: true, face: true };
  let viewGuides = { skeleton: true, light: false };
  let poseSource = null;
  let fingerRotations = {};
  const fingerRest = new Map();
  const fingerAngles = new Map();
  let shots = [];
  let activeShot = '';
  let moveEdit;
  let rotationStart;
  let exportRenderer;
  let suppressView = false;
  scene.add(active.root);

  function getFingerBone(id) { return fingerBones[model].get(id); }
  function getHandJoints(side) {
    return FINGER_JOINTS.filter(joint => joint.side === side && getFingerBone(joint.id)).map(({ id }) => id);
  }
  function getJoint(id) {
    if (Object.hasOwn(CHEST_HANDLES, id)) return null;
    if (getFingerBone(id)) return getFingerAngles(id);
    return angles[id]?.slice() || [0, 0, 0];
  }

  function updateFingerGuides(hand) {
    const up = new THREE.Vector3(0, 1, 0);
    const axis = new THREE.Vector3();
    for (const { id, part, side, dot, link, next, end } of fingerGuidePairs) {
      const bone = side === hand && getFingerBone(id);
      dot.visible = Boolean(bone);
      link.visible = false;
      if (!bone) continue;
      bone.getWorldPosition(dot.position);
      dot.scale.setScalar(id === selection ? .33 : .21);
      dot.material = id === selection ? dotOn : dotMaterials[part];
      const nextBone = getFingerBone(next) || active.root.getObjectByName(next);
      if (nextBone) nextBone.getWorldPosition(end);
      else if (bone.userData.tailLength > 0) bone.localToWorld(end.set(0, bone.userData.tailLength, 0));
      else continue;
      const length = axis.subVectors(end, dot.position).length();
      if (length < 1e-6) continue;
      const radius = THREE.MathUtils.clamp(.12 * length, .0016, .0037);
      link.position.copy(dot.position);
      link.quaternion.setFromUnitVectors(up, axis.divideScalar(length));
      link.scale.set(radius, length, radius);
      link.material = id === selection ? boneOn : boneMaterials[part];
      link.visible = true;
    }
  }

  function pickFinger(raycaster) {
    if (!fingerGuides.visible) return null;
    const cursor = raycaster.ray.at(1, new THREE.Vector3()).project(camera);
    const { width, height } = canvas.getBoundingClientRect();
    const projected = new THREE.Vector3();
    const tail = new THREE.Vector3();
    let closestJoint = null;
    let closestSegment = null;
    let jointRadius = 5.5 ** 2;
    let segmentRadius = 4.5 ** 2;
    for (const { id, dot, link, end } of fingerGuidePairs) {
      if (!dot.visible) continue;
      projected.copy(dot.position).project(camera);
      if (Math.abs(projected.z) > 1) continue;
      const x = (projected.x - cursor.x) * width / 2;
      const y = (projected.y - cursor.y) * height / 2;
      const distance = x * x + y * y;
      if (distance < jointRadius) { closestJoint = id; jointRadius = distance; }
      if (!link.visible) continue;
      tail.copy(end).project(camera);
      const dx = (tail.x - projected.x) * width / 2;
      const dy = (tail.y - projected.y) * height / 2;
      const fraction = THREE.MathUtils.clamp(-(x * dx + y * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const toSegment = (x + dx * fraction) ** 2 + (y + dy * fraction) ** 2;
      if (toSegment < segmentRadius) { closestSegment = id; segmentRadius = toSegment; }
    }
    return closestJoint ?? closestSegment;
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
    if (active.staticMeshBounds) id = null;
    const finger = getFingerBone(id);
    const chest = getChestHandle(id);
    selection = chest || finger || Object.hasOwn(active.bones, id) ? id : fingerById.get(id)?.parent ?? null;
    gizmo.setSize(chest || finger || Object.hasOwn(toeBends, selection) ? .29 : .72);
    if (tool === 'light') {
      lightMoveTarget.position.fromArray(lighting.slots[lightSelection].position);
      gizmo.attach(lightMoveTarget);
      syncLights();
      return;
    }
    if (tool === 'rotate' && selection && !chest) {
      if (active.guideAnchors?.[selection]) {
        syncGuideRotationTarget(selection);
        gizmo.attach(guideRotationTarget);
      } else gizmo.attach(finger || active.bones[selection]);
      return;
    }
    if (tool === 'move' && selection && canMove(selection)) {
      if (chest) chest.getWorldPosition(moveTarget.position);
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
  function frame() {
    const direction = camera.position.clone().sub(orbit.target).normalize();
    orbit.target.copy(cameraModelTarget());
    camera.position.copy(orbit.target).addScaledVector(direction, 4 * (model === 'human' ? body.height : 1));
    orbit.update();
  }
  function cameraModelTarget() {
    const offset = active.staticMeshBounds?.getCenter(new THREE.Vector3())
      ?? new THREE.Vector3(0, .86 * (model === 'human' ? body.height : 1), 0);
    return offset.add(vector(position));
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
    camera.position.copy(orbit.target).addScaledVector(vector(directions[view] || directions.orbit).normalize(), 4);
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
    rotationStart = tool === 'rotate' && jointLimits && !finger ? positions() : null;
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
    else if (tool === 'rotate' && getFingerBone(selection)) recordFinger(selection);
    else if (tool === 'rotate') {
      if (gizmo.object === guideRotationTarget) {
        const bone = active.bones[selection];
        const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
        bone.quaternion.copy(parent.multiply(guideRotationTarget.quaternion));
        active.root.updateMatrixWorld(true);
      }
      recordJoint(selection);
      if (rotationStart) constrainHinge(selection, rotationStart);
      maintainFootLocks();
      if (gizmo.object === guideRotationTarget) jointGuideWorld(active, selection, guideRotationTarget.position);
    }
    callbacks.updateEdit?.();
  });
  gizmo.addEventListener('mouseUp', () => {
    // TransformControls clears its active drag after dispatching mouseUp.
    moveEdit = null;
    rotationStart = null;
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
    if (Object.hasOwn(CHEST_HANDLES, id)) return Boolean(getChestHandle(id));
    if (id === 'pelvis' || Object.hasOwn(active.torsoBind, id)) return true;
    const chain = chainFor(id);
    return Boolean(chain && !(chain.type === 'leg' && footLocks[chain.side] && id !== chain.joints[1]));
  }
  function toeEnd(id, point) {
    const bone = active.toeSurfaces[id];
    const side = toeBends[id];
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
    if (Object.hasOwn(toeBends, id)) return toeEnd(id, new THREE.Vector3()).toArray();
    const bone = active.bones[id] || getFingerBone(id) || getChestHandle(id);
    return bone ? world(bone).toArray() : null;
  }
  function anatomicalBone(id) {
    return active.toeSurfaces[`${id}Bend`] || active.bones[id] || active.root.getObjectByName(id);
  }
  function bonePoint(id, offset) {
    const bone = anatomicalBone(id);
    if (!bone?.isBone) return null;
    return (offset ? bone.localToWorld(vector(offset)) : world(bone)).toArray();
  }
  function startMove(joint) {
    if (getChestHandle(joint)) return { joint };
    const chain = chainFor(joint);
    return {
      joint, chain, points: positions(), position: [...position], angles: structuredClone(angles),
      endOrientation: chain ? active.bones[chain.joints[2]].getWorldQuaternion(new THREE.Quaternion()) : null,
    };
  }
  function setPosition(value) {
    if (!triple(value)) return;
    position = value.map(n => limited(n, -20, 20, 0));
    active.root.position.fromArray(position);
    active.root.updateMatrixWorld(true);
  }
  function applyTorsoOffsets(offsets = jointOffsets) {
    for (const [id, bind] of Object.entries(active.torsoBind)) {
      const offset = limitTorsoOffset(id, offsets?.[id], bind.length());
      active.bones[id].position.copy(bind).add(vector(offset));
    }
    active.root.updateMatrixWorld(true);
  }
  function moveTorsoJoint(id, target) {
    const bind = active.torsoBind[id];
    const local = active.bones[id].parent.worldToLocal(vector(target)).sub(bind);
    jointOffsets[id] = limitTorsoOffset(id, local.toArray(), bind.length());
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
  function applyChain(chain, result, endOrientation, hold = 1) {
    const [start, middle, end] = chain.joints;
    aimBone(start, middle, result.middle);
    aimBone(middle, end, result.end);
    if (!endOrientation) return;
    const bone = active.bones[end];
    const target = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(endOrientation);
    bone.quaternion.slerp(target, hold);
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
  function skinnedSoleHeight(side) {
    const ankle = active.bones[`${side}Ankle`];
    const toe = active.toeSurfaces[`${side}ToeBend`];
    const point = new THREE.Vector3();
    let height = Infinity;
    active.root.traverseVisible(mesh => {
      if (!mesh.isSkinnedMesh) return;
      const ankleIndex = mesh.skeleton.bones.indexOf(ankle);
      const toeIndex = mesh.skeleton.bones.indexOf(toe);
      if (ankleIndex < 0 && toeIndex < 0) return;
      const indices = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      for (let vertex = 0; vertex < indices.count; vertex++) {
        let influence = 0;
        for (let slot = 0; slot < indices.itemSize; slot++) {
          const index = indices.getComponent(vertex, slot);
          if (index === ankleIndex || index === toeIndex) influence += weights.getComponent(vertex, slot);
        }
        // Exclude neighboring shin vertices and use the posed surface below each foot.
        if (influence <= .5) continue;
        mesh.getVertexPosition(vertex, point).applyMatrix4(mesh.matrixWorld);
        height = Math.min(height, point.y);
      }
    });
    return height;
  }
  function soleHeight(side) {
    if (Object.hasOwn(modularModels, model)) {
      const height = skinnedSoleHeight(side);
      if (Number.isFinite(height)) return height;
    }
    const points = footPoints(model, side, bonePoint, active.root.userData.footLandmarks?.[side]).filter(Boolean);
    return points.length ? Math.min(...points.map(point => point[1])) : world(active.bones[`${side}Toe`]).y;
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
  function maxBend(chain) { return chain.type === 'leg' ? 155 : 150; }
  function residual(direction, axis) { return direction.clone().addScaledVector(axis, -direction.dot(axis)); }
  function constrainHinge(id, before) {
    const chain = chainFor(id);
    if (!chain || chain.joints[1] !== id) return;
    const [root, middle, end] = chain.joints;
    const center = world(active.bones[middle]);
    const axis = center.clone().sub(world(active.bones[root])).normalize();
    const distal = world(active.bones[end]).sub(center);
    const bend = axis.angleTo(distal);
    const previous = vector(before[end]).sub(vector(before[middle]));
    const guide = residual(previous, axis);
    if (guide.length() < previous.length() * .15) guide.copy(residual(new THREE.Vector3(0, 0, chain.type === 'leg' ? -1 : 1), axis));
    const bendDirection = residual(distal, axis);
    const opposite = guide.lengthSq() > 1e-8 && bendDirection.dot(guide) < -1e-8;
    const limit = THREE.MathUtils.degToRad(maxBend(chain));
    if (!opposite && bend <= limit) return;
    const angle = opposite ? 0 : limit;
    const target = axis.multiplyScalar(Math.cos(angle)).add(bendDirection.normalize().multiplyScalar(Math.sin(angle)));
    aimBone(middle, end, center.addScaledVector(target, distal.length()).toArray());
  }
  function setEditableJoint(id, value) {
    requestViewportRender();
    if (getFingerBone(id)) return setFingerAngles(id, value);
    const before = jointLimits ? positions() : null;
    setJoint(id, value);
    if (before) constrainHinge(id, before);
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
    applyChain(chain, result, pin ? new THREE.Quaternion().fromArray(pin.rotation) : edit.endOrientation, hold);
    maintainFootLocks();
  }
  function moveJoint(joint, target) {
    if (!canMove(joint) || !triple(target)) return;
    moveBy(target.map(n => limited(n, -20, 20, 0)), startMove(joint));
    selectJoint(selection);
  }

  function getCamera() {
    const composition = lightComposition?.camera || camera;
    const target = lightComposition?.target || orbit.target;
    return { position: composition.position.toArray().map(round), target: target.toArray().map(round), fov: composition.fov };
  }

  function applyCameraState(next) {
    if (!next) return;
    const composition = lightComposition?.camera || camera;
    const target = lightComposition?.target || orbit.target;
    if (Number.isFinite(next.fov)) {
      composition.fov = limited(next.fov, 20, 85, 34);
      composition.updateProjectionMatrix();
    }
    if (!triple(next.position) || !triple(next.target)) return;
    if (lightComposition && next.position.every((value, axis) => value === round(composition.position.getComponent(axis)))
        && next.target.every((value, axis) => value === round(target.getComponent(axis)))) return;
    composition.position.fromArray(next.position);
    target.fromArray(next.target);
    if (lightComposition) composition.lookAt(target);
    else orbit.update();
  }

  function restoreLightComposition() {
    // Consume any pending viewport damping before restoring the saved composition.
    const damping = orbit.enableDamping;
    orbit.enableDamping = false;
    orbit.update();
    camera.position.copy(lightComposition.camera.position);
    camera.fov = lightComposition.camera.fov;
    camera.updateProjectionMatrix();
    orbit.target.copy(lightComposition.target);
    orbit.update();
    orbit.enableDamping = damping;
    lightComposition = undefined;
  }
  function getActor() {
    return { profile, model, angles: structuredClone(angles), body: { ...body }, bodyProfiles: structuredClone(bodyProfiles),
      ...(active.staticMeshBounds && { modelRigless: true }),
      ...(active.meshAsset && { meshAsset: active.meshAsset }),
      ...(Object.keys(modelAppearance).length && { modelAppearance: structuredClone(modelAppearance) }),
      modularBodyProfiles: structuredClone(modularBodyProfiles),
      ...(active.modularBody && { modularBody: { ...modularBodyProfiles[model] } }),
      position: position.slice(), lighting: structuredClone(lighting),
      footLocks: structuredClone(footLocks), jointLimits, poseSource: structuredClone(poseSource),
      fingerRotations: structuredClone(fingerRotations), chestControls: structuredClone(chestControls),
      jointOffsets: structuredClone(jointOffsets) };
  }
  function getState() {
    return {
      ...getActor(), camera: getCamera(), navigation: { ...navigation }, pelvisFollow, landmarks: { ...landmarks },
      image_size: imageSize.slice(), image_aspect_lock: imageAspectLock, whiteBackground,
      shots: structuredClone(shots), activeShot, viewGuides: { ...viewGuides },
    };
  }

  function canArticulateChest() {
    return model === 'human' && body.sex === 'female' && Boolean(active.setChestArticulation);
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
    chestMotion = value && {
      vertical: limited(value.vertical, -maxChestOffset, maxChestOffset, 0),
      forward: limited(value.forward, -maxChestOffset, maxChestOffset, 0),
    };
    syncChestArticulation();
    requestViewportRender();
  }

  function lightTarget(target, targetPosition) {
    if (target === 'actor') return [position[0], position[1] + 1.1 * body.height, position[2]];
    return target === 'world' ? targetPosition : world(active.bones[target]).toArray();
  }

  function getLight(id) {
    if (!Object.hasOwn(lighting.slots, id)) return null;
    const slot = lighting.slots[id];
    const targetPoint = lightTarget(slot.target, slot.targetPosition);
    return { ...structuredClone(slot), ...lightAngles(slot.position, targetPoint, slot.poleAzimuth), targetPoint: targetPoint.slice() };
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
    const bodyCenter = vector(position).add(new THREE.Vector3(0, .86 * (model === 'human' ? body.height : 1), 0));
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
      poseSource = ['sam3d', 'wholebody'].includes(source?.model) && source?.keypoints &&
        JSON.stringify(source).length <= 64 * 1024 ? structuredClone(source) : null;
    }
    if (next.navigation) {
      for (const id of Object.keys(navigation)) navigation[id] = limited(next.navigation[id], .2, 3, navigation[id]);
      orbit.rotateSpeed = navigation.orbit;
      orbit.panSpeed = navigation.pan / camera.zoom;
      orbit.zoomSpeed = navigation.zoom;
    }
    pelvisFollow = limited(next.pelvisFollow, 0, 1, pelvisFollow);
    if (typeof next.jointLimits === 'boolean') jointLimits = next.jointLimits;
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
    dots.visible = boneGuides.visible = viewGuides.skeleton && !active.staticMeshBounds;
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
    const settings = native.normalize(next.modularBody, modularBodyProfiles[model]);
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
      next = { ...next, model: models.human ? 'human' : models.quaternius ? 'quaternius' : 'segments' };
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
    const replaceFingers = next.schema === 'eagle-pose' || Object.hasOwn(next, 'fingerRotations');
    const transfersPose = modelChanged && !next.angles && next.schema !== 'eagle-pose' && !nextRig.staticMeshBounds
      && !active.staticMeshBounds && (nextSpec || modularModels[model] || localModels[model]);
    const priorPoints = transfersPose ? positions() : null;
    const priorFingers = transfersPose ? fingerRotations : null;
    const rebindFingers = modelChanged || next.body || next.bodyProfiles || next.modularBody || next.modularBodyProfiles || replaceFingers;
    const legEdit = next.body && !modelChanged && model === 'human' && next.schema !== 'eagle-pose'
      && !next.angles && !next.position && !next.footLocks && !next.bodyProfiles
      && (['male', 'female'].includes(next.body.sex) && next.body.sex !== body.sex ||
        limited(next.body.legLength, ...legLengthRange, body.legLength) !== body.legLength);
    const modularLegEdit = active.modularBody && next.modularBody && !modelChanged && next.schema !== 'eagle-pose'
      && !next.angles && !next.position && !next.footLocks && !next.modularBodyProfiles
      && ['Tall_Short', 'Body_Size', 'Leg_Size'].some(id => Number.isFinite(next.modularBody[id])
        && next.modularBody[id] !== modularBodyProfiles[model]?.[id]);
    const footHeight = legEdit || modularLegEdit ? Math.min(soleHeight('left'), soleHeight('right')) : null;
    if (rebindFingers) clearFingers();
    if (modelChanged) {
      scene.remove(active.root);
      model = next.model;
      active = nextRig;
      if (linked) lastLinkedDigest = nextDigest;
      scene.add(active.root);
    }
    if (next.profile === 'athletic' || next.profile === 'studio') profile = next.profile;
    if (model === 'quaternius' || model === 'segments') {
      active.root.scale.set(profile === 'athletic' ? 1.13 : 1, 1, profile === 'athletic' ? 1.10 : 1);
    }
    const bodyChanged = setBody(next.body, next.bodyProfiles, next.schema === 'eagle-pose');
    const modularChanged = setModularBody(next);
    setModelAppearance(next);
    const replacesTorso = next.schema === 'eagle-pose' || Object.hasOwn(next, 'jointOffsets');
    if (replacesTorso) jointOffsets = normalizeTorsoOffsets(next.jointOffsets);
    if (replacesTorso || modelChanged || bodyChanged || modularChanged) applyTorsoOffsets();
    if (next.schema === 'eagle-pose') {
      chestMotion = undefined;
      chestControls = normalizeChestControls(next.chestControls);
    } else if (Object.hasOwn(next, 'chestControls')) {
      chestControls = normalizeChestControls(next.chestControls, chestControls);
    }
    if (modelChanged || bodyChanged) appliedChest = undefined;
    if ((bodyChanged || modelChanged) && !next.footLocks && footHeight === null) footLocks = { left: null, right: null };
    if (modelChanged || next.position) setPosition(next.position || position);
    updateSceneSettings(next);
    if (priorPoints) {
      applyTargets(priorPoints, { offsets: jointOffsets, fitAnatomy: true, space: '3d' });
      fingerRotations = priorFingers;
    } else if (modelChanged || bodyChanged || modularChanged || next.angles) {
      const values = next.angles || angles;
      for (const { id } of JOINTS) setJoint(id, values[id] || [0, 0, 0], false);
    }
    active.root.updateMatrixWorld(true);
    if ((bodyChanged || modularChanged) && footHeight !== null) {
      const shift = footHeight - Math.min(soleHeight('left'), soleHeight('right'));
      if (Math.abs(shift) > .0001) setPosition([position[0], position[1] + shift, position[2]]);
    }
    maintainFootLocks();
    applyCameraState(next.camera);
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
    fingerRotation(bone, delta);
    if (fingerRotations[id]) fingerAngles.set(id, { rotation: fingerRotations[id], angles });
    else fingerAngles.delete(id);
    bone.quaternion.copy(fingerRest.get(bone)).multiply(delta);
    active.root.updateMatrixWorld(true);
  }

  function recordFinger(id) {
    const bone = getFingerBone(id);
    const rest = fingerRest.get(bone);
    if (rest) fingerRotation(bone, rest.clone().invert().multiply(bone.quaternion).normalize());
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

  function handFrame(side) {
    const suffix = side[0];
    const find = name => active.root.getObjectByName(`${name}_${suffix}`);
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
        const tail = next ? world(next) : bone.userData.tailLength > 0
          ? bone.localToWorld(new THREE.Vector3(0, bone.userData.tailLength, 0)) : null;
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

  function orientHand(side, desired) {
    const hand = handFrame(side);
    if (!hand) return;
    const basis = (finger, palm) => {
      const x = palm.clone().cross(finger).normalize();
      const y = finger.clone().cross(x).normalize();
      return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, finger));
    };
    changeWorldOrientation(`${side}Wrist`, basis(vector(desired.fingers).normalize(), vector(desired.palm))
      .multiply(basis(hand.fingers, hand.palm).invert()));
  }

  function poseHands(gestures) {
    for (const [side, fingers] of Object.entries(gestures || {})) {
      const hand = handFrame(side);
      if (!hand) continue;
      for (const [index, digit] of handDigits.entries()) {
        const settings = fingers[digit];
        if (!settings) continue;
        for (let joint = 0; joint < 3; joint++) {
          const name = `${digit}_0${joint + 1}`;
          const bone = hand.find(name);
          const next = hand.find(`${digit}_0${joint + 2}`) || hand.find(`${digit}_04_leaf`);
          if (!bone?.isBone) continue;
          const basis = bone.getWorldQuaternion(new THREE.Quaternion());
          const direction = next ? world(next).sub(world(bone)).normalize()
            : new THREE.Vector3(0, 1, 0).applyQuaternion(basis);
          const inverse = basis.invert();
          const bend = direction.clone().cross(hand.palm).normalize().applyQuaternion(inverse);
          const sideward = direction.clone().cross(hand.across).normalize().applyQuaternion(inverse);
          const curl = THREE.MathUtils.degToRad(settings.curl[joint]);
          const spread = joint === 0 ? THREE.MathUtils.degToRad(settings.splay * (index < 3 ? 1 : -1)) : 0;
          const rotation = new THREE.Quaternion().setFromAxisAngle(sideward, spread)
            .multiply(new THREE.Quaternion().setFromAxisAngle(bend, curl)).normalize();
          fingerRotations[bone.name] = rotation.toArray();
          fingerRest.set(bone, bone.quaternion.clone());
          bone.quaternion.multiply(rotation);
          active.root.updateMatrixWorld(true);
        }
      }
    }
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
    { shoulderAngles = [0, 0, 0], offsets, reanchorFeet = false, fitAnatomy = false, detail, space = detail?.space } = {}) {
    const usable = rigDefinition.filter(([id, , , , end]) => end && triple(points[id]) && triple(points[end])
      && vector(points[id]).distanceToSquared(vector(points[end])) > 1e-8);
    if (usable.length < 1) throw new Error('姿态缺少可用的骨骼方向。');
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
    poseSource = null;
    if (name === 'neutral' && model === 'human') {
      clearFingers();
      fingerRotations = {};
      fingerAngles.clear();
      return standHuman();
    }
    if (name === 'neutral' && model !== 'segments' && !active.staticMeshBounds) return standSkinned();
    return applyTargets(presetTargets(name));
  }

  function applyAction(name, time = 0, reference) {
    const action = ACTION_PRESETS[name];
    if (!action) return;
    if (!reference) {
      setState({ footLocks: {} });
      preset('neutral');
      reference = { points: positions(), position: position.slice() };
    }
    const offset = actionRootOffset(name, reference.points, time);
    const points = actionTargets(name, reference.points, time);
    setPosition(vector(reference.position).add(vector(offset)).toArray());
    applyTargets(points);
    for (const chain of chains) {
      if (chain.type !== 'leg') continue;
      const [, middle, end] = chain.joints;
      const target = vector(points[end]).add(vector(offset)).toArray();
      const pole = vector(points[middle]).add(vector(offset)).toArray();
      applyChain(chain, solveMove(chain, chainState(chain, positions(), target, pole)));
    }
    const facing = actionHeadFacing(name, time);
    if (facing) {
      const aim = vector(facing);
      const yaw = Math.atan2(aim.x, aim.z);
      const pitch = -Math.atan2(aim.y, Math.hypot(aim.x, aim.z));
      changeWorldOrientation('head', new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ')));
    }
    for (const [side, wrist] of Object.entries(action.wrists || {})) orientHand(side, wrist);
    poseHands(action.handGesture);
    selectJoint(selection);
    return reference;
  }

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
      const front = vector(guide.front).sub(vector(guide.center)).transformDirection(head.matrixWorld);
      const left = vector(guide.leftEar).sub(vector(guide.rightEar)).transformDirection(head.matrixWorld);
      headView = { front: front.dot(towardCamera), left: left.dot(towardCamera) };
    }
    return collectLandmarks({
      model, coords, settings, headFrame, faceLandmarks, footLandmarks, ...active.openPoseAnchors,
      faceVisible: facing.dot(towardCamera) > .18, headView,
      bonePoint, hasFingerBones: fingerBones[model].size > 0,
      boneTail(id) {
        const bone = anatomicalBone(id);
        const length = bone?.userData.tailLength;
        return bone?.isBone && length > 0 ? bone.localToWorld(new THREE.Vector3(0, length, 0)).toArray() : null;
      },
      project(point) {
        const ndc = vector(point).project(value);
        if (![ndc.x, ndc.y, ndc.z].every(Number.isFinite) || Math.abs(ndc.z) > 1 ||
            (!drawClippedEdges && (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1))) return [0, 0, 0];
        return [round((ndc.x + 1) * outputWidth / 2), round((1 - ndc.y) * outputHeight / 2), 1];
      },
    });
  }
  function exportState() {
    const state = getState();
    const canvas = { canvas_width: imageSize[0], canvas_height: imageSize[1] };
    const schema = { schema: 'eagle-pose', version: 1, ...state,
      rotation_order: 'XYZ', rotation_units: 'degrees', axes: 'x-right-y-up-z-forward' };
    if (active.staticMeshBounds) {
      return { ...schema, angles: {}, joints_3d: {}, landmark_details: {},
        openpose: { ...canvas, people: [] }, openpose_body25: { ...canvas, people: [] } };
    }
    const coords = positions();
    const points = projectedPoints(outputCamera(), coords, state.landmarks);
    return {
      ...schema,
      joints_3d: coords, landmark_details: points.details,
      openpose: { ...openPoseDocument(points), ...canvas }, openpose_body25: { ...openPoseDocument(points, 'BODY_25'), ...canvas },
    };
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
      // Measure the actual posed surface, including head, fingers and shoes that extend beyond tracked joints.
      const bounds = new THREE.Box3();
      const vertex = new THREE.Vector3();
      const matrix = new THREE.Matrix4();
      syncChestArticulation(false);
      active.root.updateMatrixWorld(true);
      active.root.traverseVisible(object => {
        if (!object.isMesh || !object.geometry.attributes.position) return;
        matrix.multiplyMatrices(view.matrixWorldInverse, object.matrixWorld);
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
      if (bounds.isEmpty()) bounds.setFromPoints(joints.map(point => point.applyMatrix4(view.matrixWorldInverse))).expandByScalar(.15);
      const midpoint = bounds.getCenter(new THREE.Vector3());
      const span = bounds.getSize(vertex);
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
    const helpers = [grid, dots, boneGuides, fingerGuides, chestGuides, lightGuides, gizmo.getHelper()];
    const helperVisibility = helpers.map(helper => helper.visible);
    helpers.forEach(helper => { helper.visible = false; });
    scene.background = new THREE.Color(mode === 'depth' ? '#000' : whiteBackground);
    if (mode === 'depth') {
      const material = model === 'human' ? humanDepthMaterial : depthMaterial;
      const bounds = active.staticMeshBounds;
      const points = bounds ? [bounds.min.x, bounds.max.x].flatMap(x => [bounds.min.y, bounds.max.y]
        .flatMap(y => [bounds.min.z, bounds.max.z].map(z => [x + position[0], y + position[1], z + position[2]])))
        : Object.values(positions());
      const values = points.map(point => -vector(point).applyMatrix4(chosenCamera.matrixWorldInverse).z);
      material.uniforms.nearSurface.value = Math.min(...values) - .16;
      material.uniforms.farSurface.value = Math.max(...values) + .18;
      scene.overrideMaterial = material;
    }
    try {
      syncChestArticulation(false);
      exportRenderer.render(scene, chosenCamera);
      context.drawImage(exportRenderer.domElement, 0, 0);
    } finally {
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
  function positionGuide(mesh, start, end, maxRadius = .029) {
    if (start.isVector3) mesh.position.copy(start);
    else start.getWorldPosition(mesh.position);
    const endpoint = end.isVector3 ? boneAxis.copy(end) : end.getWorldPosition(boneAxis);
    const length = endpoint.sub(mesh.position).length();
    mesh.visible = length > 1e-6;
    if (!mesh.visible) return;
    const radius = THREE.MathUtils.clamp(length * .115, .006, maxRadius);
    mesh.quaternion.setFromUnitVectors(boneUp, boneAxis.divideScalar(length));
    mesh.scale.set(radius, length, radius);
  }
  function aimPointer(event) {
    const bounds = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2((event.clientX - bounds.left) / bounds.width * 2 - 1,
      1 - (event.clientY - bounds.top) / bounds.height * 2), camera);
  }
  const toeGuideEnd = new THREE.Vector3();
  const guideStart = new THREE.Vector3();
  const guideEnd = new THREE.Vector3();
  function pickBodyJoint() {
    if (!dots.visible) return null;
    const dot = ray.intersectObjects(dots.children, false)[0]?.object;
    const link = ray.intersectObjects(boneGuides.children.filter(mesh => mesh.visible), false)[0]?.object;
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
    const id = finger || chest || ((guideDot || Object.hasOwn(toeBends, underGizmo)) && underGizmo);
    if (!id || (!chest && id === selection && tool === 'rotate')) return;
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
    dots.visible = boneGuides.visible = viewGuides.skeleton && !closeHand && !active.staticMeshBounds;
    if (boneGuides.visible) {
      for (const dot of dots.children) {
        const { joint, part } = dot.userData;
        const toe = Object.hasOwn(toeBends, joint);
        if (toe) toeEnd(joint, dot.position);
        else jointGuideWorld(active, joint, dot.position);
        const locked = (footLocks.left && joint === 'leftAnkle') || (footLocks.right && joint === 'rightAnkle');
        dot.material = locked ? dotLocked : joint === selection ? dotOn : dotMaterials[part];
        dot.scale.setScalar(toe ? (joint === selection ? .85 : .68) : joint === selection ? 1.4 : joint === 'shoulderCenter' ? 1.18 : 1);
      }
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
        positionGuide(link, active.bones.chest, bone, .009);
      }
    }
    renderer.render(scene, camera);
  }

  setState({});
  preset('neutral');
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
    getState, setState, selectJoint, setTool, setView, frame, getJoint, setJoint: setEditableJoint, renderOutput, renderThumbnail, exportState, applyTargets, preset, mirror,
    saveShot, loadShot, removeShot, canMove, getJointPosition, moveJoint, toggleFootLock, groundFeet, applyAction,
    resetJointOffset, setChestMotion, getChestMotionOffsets, getLight, selectLight, moveLight, frameLight, getHandJoints, frameHand,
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
      modularBodyControls: active.modularBody?.controls || {},
      appearance: active.appearance && { garments: active.appearance.garments, shapes: active.appearance.shapes },
      humanModel: { error: humanModelError, loading: Boolean(humanModelLoad) },
    }),
  };
}
