import { Quaternion, Vector3, Matrix4 } from './vendor/three.module.js';

const BODY_TYPES = ['Regular', 'Thin', 'Muscular', 'Fat'];
const FIELDS = ['Body_Type', 'Hip_Wide', 'Breast_Size', 'Tall_Short', 'Shoulder_Type', 'Body_Size', 'Arm_Size', 'Leg_Size', 'Head_Size'];
const ZERO = [0, 0, 0];
const UNIT_SCALE = [1, 1, 1];
const IDENTITY = [0, 0, 0, 1];
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const lerp = (start, end, mix) => start + (end - start) * mix;

export function readModularBodySettings(value, model) {
  if (!record(value)) return {};
  if (value.figureVersion === 2 || Number.isFinite(value.Tall_Short)) return readFigureProfile(value, model === 'modular-female' || model === 'modular-petite');
  return Object.fromEntries(FIELDS.filter(name => {
    if (name === 'Body_Type') return BODY_TYPES.includes(value[name]);
    return Number.isFinite(value[name]) && (name !== 'Breast_Size' || model !== 'modular-male');
  }).map(name => [name, value[name]]));
}

function bracket(sorted, value) {
  const lower = sorted.findLastIndex(item => item <= value);
  if (lower < 0) return [0, 0, 0];
  if (lower === sorted.length - 1 || sorted[lower] === value) return [lower, lower, 0];
  return [lower, lower + 1, (value - sorted[lower]) / (sorted[lower + 1] - sorted[lower])];
}

function controlsFrom(source) {
  const controls = {};
  for (const [name, control] of Object.entries(record(source) ? source : {})) {
    if (!FIELDS.includes(name) || !record(control)) continue;
    const { min, max, default: initial } = control;
    if (![min, max, initial].every(Number.isFinite) || min > initial || initial > max || !Array.isArray(control.samples)) continue;
    const samples = control.samples.filter(sample => Number.isFinite(sample?.value)).sort((a, b) => a.value - b.value);
    if (samples.length < 2) continue;
    let presets;
    if (name === 'Body_Type') {
      presets = BODY_TYPES.filter(type => Number.isFinite(control.presets?.[type]));
      if (!presets.length) continue;
    }
    const defaultValue = presets ? presets.reduce((closest, type) =>
      Math.abs(control.presets[type] - initial) < Math.abs(control.presets[closest] - initial) ? type : closest) : initial;
    const descriptor = Object.freeze({ min, max, default: defaultValue, ...(presets && { presets: Object.freeze(presets) }) });
    controls[name] = { descriptor, samples, points: samples.map(sample => sample.value), presets: control.presets, initial };
  }
  return controls;
}

function matches(control, value) {
  return control.presets ? control.descriptor.presets.includes(value) : Number.isFinite(value);
}

export function createModularBody(root, bones) {
  const metadata = root.userData.modularBodyProfiles;
  if (metadata?.version !== 1) {
    let figure;
    root.traverse(node => {
      if (node.isSkinnedMesh && node.morphTargetDictionary?.GluteVolume !== undefined &&
        (node.name === 'Female' || node.name === 'Male')) figure = node;
    });
    return figure ? createFigureBody(root, figure) : null;
  }
  const byName = controlsFrom(metadata.controls);
  const definitions = Object.entries(byName);
  if (!definitions.length) return null;
  const controls = Object.freeze(Object.fromEntries(definitions.map(([name, control]) => [name, control.descriptor])));
  const restBones = Array.from(bones.values(), bone => ({ bone, position: bone.position.clone(),
    quaternion: bone.quaternion.clone(), scale: bone.scale.clone() }));
  const meshes = [];
  root.traverse(mesh => {
    if (mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
      meshes.push({ mesh, weights: mesh.morphTargetInfluences.slice() });
    }
  });
  const pairs = Array.isArray(metadata.positionCorrections) ? metadata.positionCorrections : [];
  const start = new Vector3(), end = new Vector3();
  const startRotation = new Quaternion(), endRotation = new Quaternion();

  function normalize(patch, previous) {
    return Object.fromEntries(definitions.map(([name, control]) => {
      const { min, max, default: initial } = control.descriptor;
      const value = matches(control, patch?.[name]) ? patch[name]
        : matches(control, previous?.[name]) ? previous[name] : initial;
      return [name, control.presets ? value : clamp(value, min, max)];
    }));
  }

  function applyControl(control, value) {
    const [lower, upper, mix] = bracket(control.points, value);
    const from = control.samples[lower], to = control.samples[upper];
    for (const name of new Set([...Object.keys(from.bones || {}), ...Object.keys(to.bones || {})])) {
      const bone = bones.get(name);
      if (!bone) continue;
      const a = from.bones?.[name], b = to.bones?.[name];
      bone.position.add(start.fromArray(a?.position || ZERO).lerp(end.fromArray(b?.position || ZERO), mix));
      bone.quaternion.multiply(startRotation.fromArray(a?.quaternion || IDENTITY)
        .slerp(endRotation.fromArray(b?.quaternion || IDENTITY), mix)).normalize();
      bone.scale.multiply(start.fromArray(a?.scale || UNIT_SCALE).lerp(end.fromArray(b?.scale || UNIT_SCALE), mix));
    }
    for (const name of new Set([...Object.keys(from.morphs || {}), ...Object.keys(to.morphs || {})])) {
      for (const { mesh } of meshes) {
        const index = mesh.morphTargetDictionary[name];
        if (Number.isInteger(index)) mesh.morphTargetInfluences[index] = lerp(from.morphs?.[name] ?? 0, to.morphs?.[name] ?? 0, mix);
      }
    }
  }

  function correctPair(pair, raw) {
    const [left, right] = pair.controls;
    if (raw[left] === undefined || raw[right] === undefined || raw[left] === byName[left].initial || raw[right] === byName[right].initial) return;
    const [leftSamples, rightSamples] = pair.samples;
    const [i0, i1, x] = bracket(leftSamples, raw[left]);
    const [j0, j1, y] = bracket(rightSamples, raw[right]);
    const offset = (i, j) => 3 * (i * rightSamples.length + j);
    const a = offset(i0, j0), b = offset(i1, j0), c = offset(i0, j1), d = offset(i1, j1);
    for (const [name, grid] of Object.entries(pair.bones)) {
      const bone = bones.get(name);
      if (!bone) continue;
      for (let axis = 0; axis < 3; axis++) {
        const correction = lerp(lerp(grid[a + axis], grid[b + axis], x), lerp(grid[c + axis], grid[d + axis], x), y);
        bone.position.setComponent(axis, bone.position.getComponent(axis) + correction);
      }
    }
  }

  function apply(patch) {
    const settings = normalize(patch);
    for (const { bone, position, quaternion, scale } of restBones) {
      bone.position.copy(position);
      bone.quaternion.copy(quaternion);
      bone.scale.copy(scale);
    }
    for (const { mesh, weights } of meshes) {
      weights.forEach((weight, index) => { mesh.morphTargetInfluences[index] = weight; });
    }
    const raw = Object.fromEntries(definitions.map(([name, control]) => [name, control.presets?.[settings[name]] ?? settings[name]]));
    for (const [name, control] of definitions) applyControl(control, raw[name]);
    for (const pair of pairs) correctPair(pair, raw);
    root.updateMatrixWorld(true);
  }

  return { controls, normalize, apply };
}

// Eagle adult study meshes, +Y up, metre units. Always use the ORIGINAL inverse binds.
// For d = legRatio - 1 add d*dy to bind Y, d*shift to bone-local translations,
// and right-multiply each original inverse bind by T(0,-d*bindDy[i],0).
const HEAD_SCALE_RANGE = .12;
function createLegProfile(mesh) {
  const {bones, boneInverses} = mesh.skeleton;
  const {position, skinIndex, skinWeight} = mesh.geometry.attributes;
  const index = new Map(bones.map((bone,i)=>[bone.name,i]));
  const restY = boneInverses.map(inv=>inv.clone().invert().elements[13]);
  const averageY = name=>(restY[index.get(name+'_l')]+restY[index.get(name+'_r')])*.5;
  const ankle = averageY('foot'), hip = averageY('thigh'), span = hip-ankle;
  if (!(span>0)) throw Error('缺少髋部或踝部的静止绑定');
  const bindDy = Float64Array.from(bones,(bone,i)=>{
    if (bone.name==='Root' || /^(foot|ball|toe_tip)_[lr]$/.test(bone.name)) return 0;
    if (/^calf_[lr]$/.test(bone.name)) return restY[i]-ankle;
    return span;
  });
  const shift = new Map();
  bones.forEach((bone,i)=>{
    const parent = index.get(bone.parent?.name);
    const delta = bindDy[i] - (bindDy[parent] ?? 0);
    // Only the parent inverse's linear part converts a translation vector.
    const m = boneInverses[parent]?.elements;
    shift.set(bone.name,m ? new Vector3(m[4]*delta,m[5]*delta,m[6]*delta) : new Vector3(0,delta,0));
  });
  const arm = bones.map(b=>/^(clavicle|upperarm|lowerarm|hand|index|middle|pinky|ring|thumb)_/.test(b.name));
  const dy = new Float32Array(position.count);
  let floor = Infinity, top = -Infinity;
  // Hermite easing at both ends eliminates a crease at the ankle and hip.
  const ease = (u,k)=>u<=0 ? 0 : u>=k ? u : u*(u/k)*(2-u/k);
  for (let i=0;i<position.count;i++) {
    const y=position.getY(i);
    floor=Math.min(floor,y);top=Math.max(top,y);
    let u=(y-ankle)/span;
    if (u<1) {
      for (let j=0;j<4;j++) {
        if (skinWeight.getComponent(i,j)>0 && arm[skinIndex.getComponent(i,j)]) { u=1; break; }
      }
    }
    dy[i]=span*(u<.5 ? ease(u,.10) : 1-ease(1-u,.16));
  }
  // Zero-based vertices nearest the deepest anterior midline depression relative
  // to the two flank rays at x=+/-14 mm. See measure_navel.py for the scan.
  const landmark = position.count===62823 ? 22189 : position.count===54078 ? 4116 : -1;
  if (landmark<0) throw Error('此白模拓扑没有已测量的脐点');
  const height=top-floor, navel=position.getY(landmark)-floor;
  const golden=1+(.618*height-navel)/(.382*span);
  const headDy = HEAD_SCALE_RANGE * (top - restY[index.get('head')]);
  return {dy, shift, golden, height, span, bindDy, navel, headDy};
}

const figureCommon = ['Tall_Short', 'LegLength', 'Shoulder_Type', 'WaistWidth', 'Hip_Wide',
  'GluteVolume', 'Leg_Size', 'Athletic', 'Arm_Size', 'Head_Size', 'Body_Size'];
const figureFemale = ['Breast_Size', 'ChestLift', 'ChestRound', 'ChestGather'];
const figureMale = ['ChestMuscle', 'AbsDefinition'];
const figureTypes = {
  Regular: {},
  Thin: { WaistWidth: -.62, Hip_Wide: -.32, Leg_Size: -.38, Arm_Size: -.4, Athletic: -.18 },
  Muscular: { Athletic: .86, Shoulder_Type: .53, Arm_Size: .45, ChestMuscle: .56, AbsDefinition: .62 },
  Fat: { WaistWidth: .7, Hip_Wide: .55, GluteVolume: .6, Leg_Size: .55, Arm_Size: .35, Athletic: -.36 },
};

function readFigureProfile(value, female) {
  const profile = { figureVersion: 2 };
  if (BODY_TYPES.includes(value.Body_Type)) profile.Body_Type = value.Body_Type;
  for (const name of [...figureCommon, ...(female ? figureFemale : figureMale)]) {
    if (Number.isFinite(value[name])) profile[name] = value[name];
  }
  // Original modular models used small absolute Blender driver values.
  if (!value.figureVersion && Math.abs(value.Tall_Short) <= .201) {
    profile.Tall_Short = 1 + (value.Tall_Short + (female ? .09224546 : 0)) * .55;
    for (const name of ['Hip_Wide','Leg_Size','Arm_Size','Body_Size','Head_Size']) {
      if (Number.isFinite(value[name])) profile[name] = (value[name] - (female && name === 'Head_Size' ? .08550238 : 0)) / .4;
    }
    if (Number.isFinite(value.Shoulder_Type)) profile.Shoulder_Type = (value.Shoulder_Type - (female ? .00846984 : 0)) / .2;
    if (female && Number.isFinite(value.Breast_Size)) profile.Breast_Size = (value.Breast_Size + .2) / .4;
  }
  return profile;
}

// Radial thickness around the upper and lower arm axes, feathered by the source skin.
function armDeltas(mesh) {
  const { bones, boneInverses } = mesh.skeleton;
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  const points = new Map(bones.map((bone, i) => [bone.name, new Vector3().setFromMatrixPosition(boneInverses[i].clone().invert())]));
  const axes = bones.map(({ name }) => {
    if (!/^(upperarm|lowerarm)_[lr]$/.test(name)) return null;
    const origin = points.get(name);
    const end = points.get(name.replace('lowerarm', 'hand').replace('upperarm', 'lowerarm'));
    return { origin, axis: end.clone().sub(origin).normalize() };
  });
  const delta = new Float32Array(position.count * 3);
  const radial = new Vector3();
  for (let i = 0; i < position.count; i++) {
    for (let j = 0; j < 4; j++) {
      const segment = axes[skinIndex.getComponent(i,j)];
      if (!segment) continue;
      radial.fromBufferAttribute(position, i).sub(segment.origin);
      radial.addScaledVector(segment.axis, -radial.dot(segment.axis)).multiplyScalar(.14 * skinWeight.getComponent(i,j));
      delta[i*3] += radial.x;
      delta[i*3+1] += radial.y;
      delta[i*3+2] += radial.z;
    }
  }
  return delta;
}

// These GLBs end at the distal phalanges. Find the end of each finger on the
// weighted surface once, then follow that point in the distal bone's local frame.
function measureFingerTips(mesh) {
  const { bones, boneInverses } = mesh.skeleton;
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  const joints = bones.map((_, i) => new Vector3().setFromMatrixPosition(boneInverses[i].clone().invert()));
  const digits = bones.map((bone, i) => {
    if (!/^(thumb|index|middle|ring|pinky)_03_[lr]$/.test(bone.name)) return null;
    const direction = joints[i].clone().sub(joints[bones.indexOf(bone.parent)]).normalize();
    return { direction, distance: 0 };
  });
  const vertex = new Vector3();
  for (let i = 0; i < position.count; i++) {
    for (let j = 0; j < 4; j++) {
      const k = skinIndex.getComponent(i, j), digit = digits[k];
      if (!digit || skinWeight.getComponent(i, j) < .5) continue;
      vertex.fromBufferAttribute(position, i);
      const distance = vertex.dot(digit.direction) - joints[k].dot(digit.direction);
      if (distance <= digit.distance) continue;
      digit.distance = distance;
      bones[k].userData.fingerTip = vertex.applyMatrix4(boneInverses[k]).toArray();
    }
  }
}

function createFigureBody(root, mesh) {
  const { geometry, skeleton, morphTargetDictionary: names, morphTargetInfluences: weights } = mesh;
  const female = Object.hasOwn(names, 'Flat');
  const legs = createLegProfile(mesh);
  measureFingerTips(mesh);
  const centered = Object.freeze({ min: -1, max: 1, default: 0, signed: true });
  const controls = Object.fromEntries([...figureCommon, ...(female ? figureFemale : figureMale)].map(k => [k, centered]));
  controls.Body_Type = { presets: BODY_TYPES, default: 'Regular' };
  controls.Tall_Short = { min: .7, max: 1.3, default: 1, height: legs.height, headDy: legs.headDy };
  controls.LegLength = { min: .75, max: 1.25, default: 1, golden: legs.golden, span: legs.span, navel: legs.navel };
  if (female) controls.Breast_Size = { min: 0, max: 1, default: .30 };
  function normalize(patch, previous) {
    const result = { figureVersion: 2 };
    for (const [key, control] of Object.entries(controls)) {
      const valid = control.presets ? v => control.presets.includes(v) : Number.isFinite;
      const current = valid(patch?.[key]) ? patch[key] : valid(previous?.[key]) ? previous[key] : control.default;
      result[key] = control.presets ? current : clamp(current, control.min, control.max);
    }
    return result;
  }

  const { position, normal } = geometry.attributes;
  const base = position.array.slice(), normals = normal.array.slice();
  const arm = armDeltas(mesh);
  const offset = root.position.clone();
  const bind = skeleton.bones.map((bone,i) => ({
    bone, position: bone.position.clone(), rotation: bone.quaternion.clone(), scale: bone.scale.clone(),
    inverse: skeleton.boneInverses[i].clone(), shift: legs.shift.get(bone.name),
  }));
  const translation = new Matrix4();
  let lastArm = 0, lastLeg = 0;
  function apply(patch) {
    const settings = normalize(patch);
    const preset = figureTypes[settings.Body_Type];
    const value = key => clamp(settings[key] + (preset[key] ?? 0), -1, 1);
    const armSize = value('Arm_Size'), d = settings.LegLength - 1;
    // Begin each edit in bind space. The pose editor reapplies joint, toe and finger deltas.
    for (const [i, b] of bind.entries()) {
      b.bone.position.copy(b.position).addScaledVector(b.shift, d);
      b.bone.quaternion.copy(b.rotation);
      b.bone.scale.copy(b.scale);
      if (b.bone.name === 'head') b.bone.scale.multiplyScalar(1 + HEAD_SCALE_RANGE * value('Head_Size'));
      skeleton.boneInverses[i].copy(b.inverse).multiply(translation.makeTranslation(0, -d * legs.bindDy[i], 0));
    }
    if (d !== lastLeg || lastArm !== armSize) {
      for (let i = 0; i < base.length; i++) position.array[i] = base[i] + armSize * arm[i];
      for (let i = 0; i < legs.dy.length; i++) position.array[i*3 + 1] += d * legs.dy[i];
      position.needsUpdate = true;
      if (d || armSize) geometry.computeVertexNormals();
      else { normal.array.set(normals); normal.needsUpdate = true; }
      geometry.boundingBox = geometry.boundingSphere = null;
      lastLeg = d;
      lastArm = armSize;
    }
    const size = 1 + .10 * value('Body_Size');
    root.scale.set(size, 1, size).multiplyScalar(settings.Tall_Short);
    root.position.copy(offset).multiply(root.scale);
    weights.fill(0);
    for (const [key, name] of Object.entries({ Shoulder_Type: 'ShoulderWidth', Hip_Wide: 'HipWidth',
      Leg_Size: 'ThighWidth', WaistWidth: 'WaistWidth', Athletic: 'Athletic', GluteVolume: 'GluteVolume' })) {
      weights[names[name]] = value(key);
    }
    if (female) {
      const v = settings.Breast_Size;
      const stops = [[0, 'Flat'], [.30, null], [.55, 'Full'], [.80, 'XL'], [1, 'Max']];
      const i = stops.findIndex(([point], j) => j > 0 && point >= v);
      const [a, from] = stops[i-1], [b, to] = stops[i];
      const t = (v-a)/(b-a);
      if (from) weights[names[from]] = 1-t;
      if (to) weights[names[to]] = t;
      for (const name of ['ChestLift','ChestRound','ChestGather']) {
        weights[names[name]] = value(name) * (.3 + .7 * Math.min(1, v/.3));
      }
    } else {
      for (const name of figureMale) weights[names[name]] = value(name);
    }
    root.updateMatrixWorld(true);
  }
  return { controls, normalize, apply };
}

// R2 Power body fitting and garment mesh preparation.
export const POWER_MODEL_ID = 'r2-bar-power';

export const POWER_BODY_CONTROLS = Object.freeze([
  { id: 'h', label: '身高', min: 150, max: 185, step: 1, default: 172, unit: 'cm' },
  { id: 'chest', label: '胸廓宽度', min: 85, max: 120, step: 1, default: 100, unit: '%' },
  { id: 'waist', label: '腰部宽度', min: 80, max: 125, step: 1, default: 100, unit: '%' },
  { id: 'hip', label: '臀部宽度', min: 85, max: 125, step: 1, default: 100, unit: '%' },
  { id: 'bs', label: '胸部大小', min: -.5, max: 1.5, step: .05, default: 0 },
  { id: 'bp', label: '胸部挺拔', min: -.5, max: 1.5, step: .05, default: 0 },
  { id: 'bt', label: '臀部大小', min: -.5, max: 1.5, step: .05, default: 1 },
].map(Object.freeze));

export const POWER_BODY_PRESETS = Object.freeze({
  default: Object.freeze({ h: 172, chest: 100, waist: 100, hip: 100, bs: 0, bp: 0, bt: 1 }),
  slim: Object.freeze({ h: 172, chest: 94, waist: 88, hip: 94, bs: -.4, bp: 0, bt: -.3 }),
  hourglass: Object.freeze({ h: 172, chest: 100, waist: 86, hip: 108, bs: .6, bp: .5, bt: .6 }),
  full: Object.freeze({ h: 172, chest: 106, waist: 104, hip: 114, bs: 1.2, bp: .8, bt: 1.2 }),
});

export function normalizePowerBody(raw, base) {
  return Object.fromEntries(POWER_BODY_CONTROLS.map(({ id, min, max, default: fallback }) => {
    const value = Number.isFinite(raw?.[id]) ? raw[id] : Number.isFinite(base?.[id]) ? base[id] : fallback;
    return [id, Math.min(max, Math.max(min, value))];
  }));
}

const powerMeshNames = {
  body: 'Power_Body_Naked.001',
  bikini: 'Power_Bikini_Power_Low',
  bikiniTop: 'Power_Bikini_Top',
  bikiniBottom: 'Power_Bikini_Bottom',
  jacket: 'Power_Casaca_Low',
  shorts: 'Power_Short_Low',
};
const morphNames = { bs: 'Breast_Size', bp: 'Breast_Push', bt: 'Butt_Size' };
const widthHeights = [.80, .97, 1.04, 1.20, 1.32, 1.38, 1.48];
const armJoint = /^(?:c_)?(?:arm|forearm|hand|index|middle|ring|pinky|thumb)(?:[_.0-9]|$)/iu;

function widthAtHeight(y, ratios, smoothstep) {
  if (y <= widthHeights[0] || y >= widthHeights.at(-1)) return 1;
  for (let index = 1; index < widthHeights.length; index++) {
    if (y <= widthHeights[index]) {
      const blend = smoothstep(y, widthHeights[index - 1], widthHeights[index]);
      return ratios[index - 1] + (ratios[index] - ratios[index - 1]) * blend;
    }
  }
  return 1;
}

function meshShape(mesh, THREE) {
  const { smoothstep } = THREE.MathUtils;
  const geometry = mesh.geometry;
  const neutral = geometry.getAttribute('position').array.slice();
  const skinIndex = geometry.getAttribute('skinIndex');
  const skinWeight = geometry.getAttribute('skinWeight');
  const limbs = mesh.skeleton.bones.map(bone => armJoint.test(bone.userData.name ?? bone.name));
  const widthMask = new Float32Array(neutral.length / 3);
  for (let vertex = 0; vertex < widthMask.length; vertex++) {
    let armWeight = 0;
    for (let influence = 0; skinIndex && skinWeight && influence < skinWeight.itemSize; influence++) {
      if (limbs[skinIndex.getComponent(vertex, influence)]) armWeight += skinWeight.getComponent(vertex, influence);
    }
    // A continuous width field and the authored arm weights preserve the upper arm and sleeve edges.
    widthMask[vertex] = (1 - smoothstep(Math.abs(neutral[3 * vertex]), .17, .285)) * (1 - smoothstep(armWeight, .08, .92));
  }
  const morphs = Object.entries(morphNames).flatMap(([id, name]) => {
    const index = mesh.morphTargetDictionary?.[name];
    const target = geometry.morphAttributes.position?.[index]?.array;
    if (!target) return [];
    const delta = geometry.morphTargetsRelative ? target : target.map((value, element) => value - neutral[element]);
    return [{ id, index, delta }];
  });
  const normals = geometry.getAttribute('normal')?.array.slice();
  let topologyNormals;
  if (normals) {
    const topology = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(neutral, 3));
    topology.setIndex(geometry.index);
    topology.computeVertexNormals();
    topologyNormals = topology.getAttribute('normal').array;
  }
  return { mesh, neutral, widthMask, morphs, normals, topologyNormals, reshaped: false };
}

function transferBreastTarget(body, garment, control, smoothstep) {
  const authored = body.morphs.find(morph => morph.id === control)?.delta;
  const indices = body.mesh.geometry.index?.array;
  if (!authored || !indices) return undefined;
  const positions = body.neutral;
  const cell = .025;
  const cells = new Map();
  const key = (x, y) => x * 100 + y;
  for (let face = 0; face < indices.length; face += 3) {
    const a = 3 * indices[face], b = 3 * indices[face + 1], c = 3 * indices[face + 2];
    const minY = Math.min(positions[a + 1], positions[b + 1], positions[c + 1]);
    const maxY = Math.max(positions[a + 1], positions[b + 1], positions[c + 1]);
    const minX = Math.min(positions[a], positions[b], positions[c]);
    const maxX = Math.max(positions[a], positions[b], positions[c]);
    if (maxY < 1.19 || minY > 1.48 || minX > .23 || maxX < -.23
      || Math.max(positions[a + 2], positions[b + 2], positions[c + 2]) < .02) continue;
    const denominator = (positions[b + 1] - positions[c + 1]) * (positions[a] - positions[c])
      + (positions[c] - positions[b]) * (positions[a + 1] - positions[c + 1]);
    if (Math.abs(denominator) < 1e-10) continue;
    const item = { a, b, c, denominator };
    for (let x = Math.floor(minX / cell); x <= Math.floor(maxX / cell); x++) {
      for (let y = Math.floor(minY / cell); y <= Math.floor(maxY / cell); y++) {
        const cellId = key(x, y);
        if (!cells.has(cellId)) cells.set(cellId, []);
        cells.get(cellId).push(item);
      }
    }
  }

  const deltas = new Float32Array(garment.neutral.length);
  for (let offset = 0; offset < garment.neutral.length; offset += 3) {
    const x = garment.neutral[offset], y = garment.neutral[offset + 1], z = garment.neutral[offset + 2];
    if (Math.abs(x) > .23 || y < 1.19 || y > 1.48 || z < .02) continue;
    const candidates = cells.get(key(Math.floor(x / cell), Math.floor(y / cell))) || [];
    let front = .02, surface;
    for (const { a, b, c, denominator } of candidates) {
      const u = ((positions[b + 1] - positions[c + 1]) * (x - positions[c])
        + (positions[c] - positions[b]) * (y - positions[c + 1])) / denominator;
      const v = ((positions[c + 1] - positions[a + 1]) * (x - positions[c])
        + (positions[a] - positions[c]) * (y - positions[c + 1])) / denominator;
      const w = 1 - u - v;
      if (Math.min(u, v, w) < 0) continue;
      const depth = u * positions[a + 2] + v * positions[b + 2] + w * positions[c + 2];
      if (depth <= front) continue;
      surface = { a, b, c, u, v, w };
      front = depth;
    }
    if (!surface) continue;
    // Transfer the authored breast shape onto nearby front garment panels.
    const support = (1 - smoothstep(Math.abs(z - front), .035, .080))
      * smoothstep(y, 1.19, 1.24) * (1 - smoothstep(y, 1.44, 1.48));
    const { a, b, c, u, v, w } = surface;
    for (let axis = 0; axis < 3; axis++) {
      deltas[offset + axis] = support * (u * authored[a + axis] + v * authored[b + axis] + w * authored[c + axis]);
    }
  }
  return deltas;
}

function updateFittedNormals(geometry, authored, topology) {
  geometry.computeVertexNormals();
  if (!authored) return;
  const normal = geometry.getAttribute('normal');
  for (let offset = 0; offset < authored.length; offset += 3) {
    const dx = normal.array[offset] - topology[offset];
    const dy = normal.array[offset + 1] - topology[offset + 1];
    const dz = normal.array[offset + 2] - topology[offset + 2];
    const x = authored[offset] + dx, y = authored[offset + 1] + dy, z = authored[offset + 2] + dz;
    // Apply only the geometric normal change, preserving the artist's normals in unaffected regions.
    const length = dx || dy || dz ? Math.hypot(x, y, z) : 1;
    normal.array[offset] = length > 1e-8 ? x / length : authored[offset];
    normal.array[offset + 1] = length > 1e-8 ? y / length : authored[offset + 1];
    normal.array[offset + 2] = length > 1e-8 ? z / length : authored[offset + 2];
  }
  normal.needsUpdate = true;
}

function applyMeshShape(part, settings, ratios, smoothstep) {
  const { mesh, neutral, widthMask, morphs } = part;
  for (const { id, index } of morphs) mesh.morphTargetInfluences[index] = settings[id];
  const geometry = mesh.geometry;
  const width = settings.chest !== 100 || settings.waist !== 100 || settings.hip !== 100;
  const corrections = [
    { delta: part.lift, weight: settings.bp },
    { delta: part.reduceSize, weight: Math.min(0, settings.bs) },
  ].filter(({ delta, weight }) => delta && weight);
  const reshaped = width || corrections.length > 0;
  if (reshaped || part.reshaped) {
    const position = geometry.getAttribute('position');
    if (reshaped) {
      for (let offset = 0; offset < neutral.length; offset += 3) {
        let dx = 0, dy = 0, dz = 0;
        for (const { id, delta } of morphs) {
          const weight = settings[id];
          dx += weight * delta[offset];
          dy += weight * delta[offset + 1];
          dz += weight * delta[offset + 2];
        }
        let x = neutral[offset], y = neutral[offset + 1], z = neutral[offset + 2];
        for (const { delta, weight } of corrections) {
          x += weight * delta[offset];
          y += weight * delta[offset + 1];
          z += weight * delta[offset + 2];
        }
        const scale = (widthAtHeight(y + dy, ratios, smoothstep) - 1) * widthMask[offset / 3];
        // Apply widths in the morphed frame. Rendering still adds the original glTF target deltas.
        position.array[offset] = x + scale * (x + dx);
        position.array[offset + 1] = y;
        position.array[offset + 2] = z + .8 * scale * (z + dz);
      }
      updateFittedNormals(geometry, part.normals, part.topologyNormals);
    } else {
      position.array.set(neutral);
      if (part.normals) {
        const normal = geometry.getAttribute('normal');
        normal.array.set(part.normals);
        normal.needsUpdate = true;
      }
    }
    position.needsUpdate = true;
    geometry.boundingBox = null;
    geometry.boundingSphere = null;
  }
  part.reshaped = reshaped;
  // The skinned bounds cache includes the old silhouette when pose fitting asks for the current dimensions.
  mesh.boundingBox = null;
  mesh.boundingSphere = null;
}

export function createPowerBodyDeformer(root, THREE) {
  const { smoothstep } = THREE.MathUtils;
  const names = Object.values(powerMeshNames);
  const parts = new Map();
  root.traverse(mesh => {
    const name = mesh.userData.name ?? mesh.name;
    if (mesh.isSkinnedMesh && names.includes(name)) parts.set(name, meshShape(mesh, THREE));
  });
  const body = parts.get(powerMeshNames.body);
  if (!body) return undefined;
  const restScale = root.scale.clone();
  for (const name of [powerMeshNames.bikini, powerMeshNames.bikiniTop, powerMeshNames.jacket]) {
    const garment = parts.get(name);
    if (garment && !garment.morphs.some(morph => morph.id === 'bp')) garment.lift = transferBreastTarget(body, garment, 'bp', smoothstep);
  }
  for (const name of [powerMeshNames.bikini, powerMeshNames.bikiniTop, powerMeshNames.bikiniBottom]) {
    const garment = parts.get(name);
    const native = garment?.morphs.find(morph => morph.id === 'bs')?.delta;
    if (!native) continue;
    // The authored bikini target over-shrinks against the body at negative values.
    const fitted = name === powerMeshNames.bikiniBottom ? null : transferBreastTarget(body, garment, 'bs', smoothstep);
    garment.reduceSize = native.map((value, offset) => (fitted?.[offset] ?? 0) - value);
  }
  const meshControls = POWER_BODY_CONTROLS.filter(({ id }) => id !== 'h');
  let previous;
  return input => {
    const settings = normalizePowerBody(input);
    if (meshControls.some(({ id }) => settings[id] !== previous?.[id])) {
      const ratios = [1, settings.hip / 100, settings.hip / 100, settings.waist / 100,
        settings.chest / 100, settings.chest / 100, 1];
      for (const part of parts.values()) applyMeshShape(part, settings, ratios, smoothstep);
    }
    previous = settings;
    root.scale.copy(restScale).multiplyScalar(settings.h / POWER_BODY_PRESETS.default.h);
    root.updateMatrixWorld(true);
  };
}

// The authored bottoms end at Y 1.147 and the first top tie starts at Y 1.224.
const bikiniGap = 1.185;

function garmentIndices(geometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!position || !index || index.count % 3 || geometry.groups.length) return;

  const top = [], bottom = [];
  for (let face = 0; face < index.count; face += 3) {
    const a = index.getX(face), b = index.getX(face + 1), c = index.getX(face + 2);
    const ya = position.getY(a), yb = position.getY(b), yc = position.getY(c);
    if (Math.min(ya, yb, yc) > bikiniGap) top.push(a, b, c);
    else if (Math.max(ya, yb, yc) < bikiniGap) bottom.push(a, b, c);
    else return;
  }
  if (top.length && bottom.length) return { top, bottom };
}

function compactAttribute(attribute, vertices, THREE) {
  const { array, itemSize, normalized } = attribute;
  const compact = new array.constructor(vertices.length * itemSize);
  for (const [index, vertex] of vertices.entries()) {
    for (let component = 0; component < itemSize; component++) {
      compact[index * itemSize + component] = array[vertex * itemSize + component];
    }
  }
  const result = new THREE.BufferAttribute(compact, itemSize, normalized);
  result.name = attribute.name;
  result.gpuType = attribute.gpuType;
  return result.setUsage(attribute.usage);
}

function createGarment(source, name, indices, THREE) {
  const original = source.geometry;
  const vertices = [];
  const remap = new Int32Array(original.getAttribute('position').count).fill(-1);
  const IndexArray = original.getIndex().array.constructor;
  const compactIndices = IndexArray.from(indices, vertex => {
    if (remap[vertex] === -1) {
      remap[vertex] = vertices.length;
      vertices.push(vertex);
    }
    return remap[vertex];
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(compactIndices, 1));
  for (const [key, attribute] of Object.entries(original.attributes)) {
    geometry.setAttribute(key, compactAttribute(attribute, vertices, THREE));
  }
  for (const [key, attributes] of Object.entries(original.morphAttributes)) {
    geometry.morphAttributes[key] = attributes.map(attribute => compactAttribute(attribute, vertices, THREE));
  }
  geometry.morphTargetsRelative = original.morphTargetsRelative;

  // The skinned mesh clone already carries the original skeleton, bind
  // matrices, material, and independent morph dictionary and influences.
  const mesh = source.clone(false);
  mesh.geometry = geometry;
  mesh.name = name;
  mesh.userData.name = name;
  mesh.boundingBox = null;
  mesh.boundingSphere = null;
  return mesh;
}

export function splitPowerClothing(model, THREE) {
  const source = model.getObjectByName(powerMeshNames.bikini);
  if (!source?.isSkinnedMesh || !source.parent || source.children.length) return;
  const { geometry, parent } = source;
  const attributes = [...Object.values(geometry.attributes), ...Object.values(geometry.morphAttributes).flat()];
  if (attributes.some(attribute => !attribute.isBufferAttribute)) return;
  const groups = garmentIndices(geometry);
  if (!groups) return;
  parent.add(createGarment(source, powerMeshNames.bikiniTop, groups.top, THREE),
    createGarment(source, powerMeshNames.bikiniBottom, groups.bottom, THREE));
  parent.remove(source);
}
