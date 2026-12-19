const MHR70 = {
  head: 0, neck: 69,
  leftShoulder: 5, leftElbow: 7, leftWrist: 62,
  rightShoulder: 6, rightElbow: 8, rightWrist: 41,
  leftHip: 9, leftKnee: 11, leftAnkle: 13,
  rightHip: 10, rightKnee: 12, rightAnkle: 14,
};
const COCO18 = [
  'head', 'neck', 'rightShoulder', 'rightElbow', 'rightWrist',
  'leftShoulder', 'leftElbow', 'leftWrist', 'rightHip', 'rightKnee', 'rightAnkle',
  'leftHip', 'leftKnee', 'leftAnkle',
];
const MAX_JSON_CHARS = 16 * 1024 * 1024;
const MAX_COORDINATE = 1e8;
export const DEFAULT_POSE_IMAGE_SIZE = Object.freeze([768, 1024]);
export const POSE_IMAGE_SIZE_RANGE = Object.freeze([64, 4096]);
const worldAxes = [1, 1, 1];
const cameraAxes = [1, -1, -1];
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const triple = (value) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const coordinate = (value) => Number.isFinite(value) && Math.abs(value) < MAX_COORDINATE;
const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const aliases = new Map();

function addNames(key, names) {
  for (const name of [key, ...names]) aliases.set(normalize(name), key);
}

addNames('pelvis', ['hips', 'hipCenter', 'midHip']);
addNames('spine', ['spine01', 'spine1', 'lowerSpine']);
addNames('chest', ['thorax', 'upperSpine', 'spine02', 'spine2', 'spine03', 'spine3']);
addNames('neck', ['neck01', 'neck1', 'neckBase', 'upperNeck']);
addNames('head', ['nose', 'headCenter']);
for (const side of ['left', 'right']) {
  for (const joint of ['Shoulder', 'Elbow', 'Wrist', 'Hip', 'Knee', 'Ankle', 'Toe']) {
    addNames(side + joint, [side[0] + joint, joint + side[0], joint + side]);
  }
  addNames(side + 'Toe', [side + 'BigToe', side + 'BigToeTip', side + 'Toes', side[0] + 'BigToe']);
}

function pointOf(value, axes = worldAxes) {
  const vector = Array.isArray(value) ? value : record(value) ? [value.x, value.y, value.z] : null;
  if (!vector || vector.length < 3) return null;
  const confidence = Array.isArray(value) ? value[3] : value.confidence ?? value.score;
  if (Number.isFinite(confidence) && confidence <= 0) return null;
  const point = vector.slice(0, 3);
  if (!point.every(coordinate)) return null;
  return point.map((coordinate, index) => coordinate * axes[index] || 0);
}

function axisConvention(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (record(value)) {
    if (value.x === 'right' && value.y === 'up' && value.z === 'front') return worldAxes;
    if (value.x === 'right' && value.y === 'down' && ['away', 'forward'].includes(value.z)) return cameraAxes;
  } else if (typeof value === 'string') {
    const basis = normalize(value);
    if (['world', 'eagle', 'mhr', 'yupzfront', 'xrightyupzfront'].includes(basis)) return worldAxes;
    if (['opencv', 'camera', 'cameraspace', 'ydownzaway', 'xrightydownzaway'].includes(basis)) return cameraAxes;
  }
  throw new Error('无法识别 3D 坐标系。请注明 world（+Y 向上，+Z 朝前）或 opencv 相机坐标。');
}

const coordinateSpace = (data) => data.coordinate_system ?? data.coordinateSystem ?? data.axes;
const mid = (a, b) => a && b ? a.map((value, index) => (value + b[index]) / 2) : undefined;
const apart = (a, b) => a && b && Math.hypot(...a.map((value, index) => value - b[index])) > 1e-8;
const present = values => Object.fromEntries(Object.entries(values).filter(([, value]) => value));

function headDetail(points) {
  const { nose, leftEye, rightEye, leftEar, rightEar } = points;
  if (!nose || !(apart(leftEye, rightEye) || apart(leftEar, rightEar))) return undefined;
  return present(points);
}

function footDetail(heel, bigToe, smallToe, ankle) {
  const toe = mid(bigToe, smallToe) || bigToe || smallToe;
  return apart(heel, toe) ? present({ heel, toe, bigToe, smallToe, ankle }) : undefined;
}

function handDetail(points) {
  // A wrist alone does not give a usable finger direction.
  const hasDirection = [1, 5, 9, 13, 17].some(start =>
    [0, 1, 2].some(segment => apart(points[start + segment], points[start + segment + 1])));
  return hasDirection ? points.map(point => point || null) : undefined;
}

function localDetail(head, feet, hands) {
  const result = present({ head,
    feet: feet.left || feet.right ? present(feet) : undefined,
    hands: hands.left || hands.right ? present(hands) : undefined,
  });
  return Object.keys(result).length ? result : undefined;
}

function targets(points, label, space, detail) {
  points.pelvis ??= mid(points.leftHip, points.rightHip);
  points.chest ??= mid(points.leftShoulder, points.rightShoulder) || points.neck;
  points.spine ??= mid(points.pelvis, points.chest);
  points.neck ??= points.chest;
  if (!apart(points.pelvis, points.chest)) {
    throw new Error('姿态缺少可用的躯干。需要相互分离的骨盆与胸部，或左右髋和肩关节。');
  }
  return { kind: 'targets', points: present(points), label, space, ...(detail ? { detail: { space, ...detail } } : {}) };
}

function mhrHand(at, wrist, first) {
  // Meta orders each quartet from the fingertip to its proximal point.
  const fingers = Array.from({ length: 5 }, (_, digit) => {
    const tip = first + digit * 4;
    return [at(tip + 3), at(tip + 2), at(tip + 1), at(tip)];
  });
  return handDetail([at(wrist), ...fingers.flat()]);
}

function mhrPoints(value, axes, label) {
  let rows = value;
  if (rows.length === 1 && Array.isArray(rows[0])) rows = rows[0];
  if (rows.length === 70 * 3 && typeof rows[0] === 'number') {
    rows = Array.from({ length: 70 }, (_, index) => rows.slice(index * 3, index * 3 + 3));
  }
  if (rows.length !== 70) throw new Error('SAM 3D Body 姿态需要 70 个 MHR70 三维关节。');
  const at = (index) => pointOf(rows[index], axes);
  const points = Object.fromEntries(Object.entries(MHR70).map(([name, index]) => [name, at(index)]));
  const toe = (a, b) => mid(at(a), at(b)) || at(a) || at(b);
  points.leftToe = toe(15, 16);
  points.rightToe = toe(18, 19);

  const localAt = index => {
    const sample = rows[index];
    const score = Array.isArray(sample) ? sample[3] : sample?.confidence ?? sample?.score;
    // Official 3D predictions have XYZ only. Honor confidence when an import provides it.
    if (score !== undefined && (!Number.isFinite(score) || score <= 0)) return undefined;
    return at(index);
  };
  const head = headDetail({ nose: localAt(0), leftEye: localAt(1), rightEye: localAt(2), leftEar: localAt(3), rightEar: localAt(4) });
  const feet = {
    left: footDetail(localAt(17), localAt(15), localAt(16), localAt(13)),
    right: footDetail(localAt(20), localAt(18), localAt(19), localAt(14)),
  };
  const hands = { left: mhrHand(localAt, 62, 42), right: mhrHand(localAt, 41, 21) };
  return targets(points, label, '3d', localDetail(head, feet, hands));
}

function namedDetail(detail, axes) {
  if (!record(detail)) return undefined;
  const at = value => pointOf(value, axes);
  const face = ['nose', 'leftEye', 'rightEye', 'leftEar', 'rightEar', 'chin'];
  const head = headDetail(Object.fromEntries(face.map(key => [key, at(detail.head?.[key])])));
  const feet = {}, hands = {};
  for (const side of ['left', 'right']) {
    const foot = detail.feet?.[side];
    if (record(foot)) feet[side] = footDetail(at(foot.heel), at(foot.bigToe), at(foot.smallToe), at(foot.ankle));
    const hand = detail.hands?.[side];
    if (Array.isArray(hand) && hand.length === 21) hands[side] = handDetail(hand.map(at));
  }
  return localDetail(head, feet, hands);
}

function namedPoints(value, axes, detail) {
  const points = {};
  for (const [name, valuePoint] of Object.entries(value)) {
    const key = aliases.get(normalize(name));
    if (!key) continue;
    const point = pointOf(valuePoint, axes);
    if (point && (!points[key] || normalize(name) === normalize(key))) points[key] = point;
  }
  return targets(points, '命名 3D 关节', '3d', namedDetail(detail, axes));
}

function pixelReader(rows, length) {
  if (!Array.isArray(rows) || rows.length !== length * 3) return undefined;
  return index => {
    const [x, y, score] = rows.slice(index * 3, index * 3 + 3);
    return coordinate(x) && coordinate(y) && Number.isFinite(score) && score > 0 ? [x, -y, 0] : undefined;
  };
}

function openPoseDetail(person, body, splitFeet) {
  const whole = pixelReader(person.coco_wholebody_keypoints_2d, 133);
  const splitFace = pixelReader(person.face_keypoints_2d, 68) || pixelReader(person.face_keypoints_2d, 70);
  const face = splitFace || (index => whole?.(23 + index));
  const foot = splitFeet || (index => whole?.(17 + index));
  const hand = (rows, first) => {
    const at = pixelReader(rows, 21) || (index => whole?.(first + index));
    return handDetail(Array.from({ length: 21 }, (_, index) => at(index)));
  };

  const head = headDetail({ nose: body(0) || whole?.(0) || face(30),
    leftEye: body(15) || whole?.(1) || mid(face(42), face(45)),
    rightEye: body(14) || whole?.(2) || mid(face(36), face(39)),
    leftEar: body(17) || whole?.(3), rightEar: body(16) || whole?.(4), chin: face(8),
  });
  const feet = {
    left: footDetail(foot(2), foot(0), foot(1), body(13) || whole?.(15)),
    right: footDetail(foot(5), foot(3), foot(4), body(10) || whole?.(16)),
  };
  const hands = { left: hand(person.hand_left_keypoints_2d, 91), right: hand(person.hand_right_keypoints_2d, 112) };
  return localDetail(head, feet, hands);
}

function openPose(person) {
  const value = person.pose_keypoints_2d;
  if (value.length !== 18 * 3) {
    throw new Error('OpenPose 需要 COCO18 格式：18 个关节，每个关节包含 x、y 和置信度。');
  }
  const body = pixelReader(value, 18);
  const points = {};
  for (const [index, name] of COCO18.entries()) {
    const point = body(index);
    if (point) points[name] = point.map(value => value || 0);
  }
  const feet = pixelReader(person.foot_keypoints_2d, 6);
  if (feet) {
    points.leftToe = mid(feet(0), feet(1)) || feet(0) || feet(1);
    points.rightToe = mid(feet(3), feet(4)) || feet(3) || feet(4);
  }
  return targets(points, 'OpenPose COCO18 · 平面关节', '2d', openPoseDetail(person, body, feet));
}

function nativeState(data) {
  if (data.version !== undefined && data.version !== 1) throw new Error('此 Eagle 姿态 JSON 版本暂不支持。');
  if (!record(data.angles)) throw new Error('Eagle 姿态缺少可用的关节角度。');
  if (!Object.values(data.angles).every(triple)) throw new Error('Eagle 关节角度必须是三个有限数字。');
  if (data.actorRotation !== undefined && !triple(data.actorRotation)) {
    throw new Error('Eagle 整体旋转角度必须是三个有限数字。');
  }
  if (data.camera !== undefined && (!record(data.camera) ||
    ['position', 'target'].some(key => data.camera[key] !== undefined && !triple(data.camera[key])))) {
    throw new Error('Eagle 相机位置和目标必须是三个有限数字。');
  }
  const state = structuredClone(data);
  if (Object.hasOwn(state, 'image_size')) {
    state.image_size = normalizePoseImageSize(state.image_size);
    if (!Object.hasOwn(state, 'image_aspect_lock')) state.image_aspect_lock = null;
  }
  if (record(state.body)) {
    for (const key of ['chestLift', 'chestRoundness', 'chestInward']) {
      if (!Number.isFinite(state.body[key])) state.body[key] = .5;
    }
    for (const key of ['absDefinition', 'muscleDefinition']) {
      if (!Number.isFinite(state.body[key])) state.body[key] = 0;
    }
  }
  return { kind: 'eagle', state };
}

export function normalizePoseImageSize(value) {
  const [minimum, maximum] = POSE_IMAGE_SIZE_RANGE;
  if (!Array.isArray(value) || value.length !== 2 || !Number.isInteger(value[0]) || !Number.isInteger(value[1])) {
    return DEFAULT_POSE_IMAGE_SIZE.slice();
  }
  return value.map(size => Math.max(minimum, Math.min(maximum, size)));
}

export function parsePose(input) {
  let data = input;
  if (typeof input === 'string') {
    if (input.length > MAX_JSON_CHARS) throw new Error('姿态 JSON 过大，请保留单人姿态关键点后重试。');
    try {
      data = JSON.parse(input.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('姿态文件不是有效的 JSON。');
    }
  }
  if (Array.isArray(data)) data = data[0];
  if (!record(data)) throw new Error('姿态 JSON 没有找到可读的人体数据。');
  if (data.schema === 'eagle-pose') return nativeState(data);
  if (data.schema === 'eagle-lighting') {
    if (data.version !== 1 || !Array.isArray(data.lights)) throw new Error('光照数据格式无效。');
    const slots = {};
    for (const light of data.lights) {
      if (!['key', 'fill', 'rim'].includes(light?.id) || !triple(light.position)) continue;
      const { position, target, targetPosition, enabled, color, intensity } = light;
      slots[light.id] = { position, target, targetPosition, enabled, color, intensity, poleAzimuth: light.poleAzimuth ?? light.azimuth };
    }
    if (!Object.keys(slots).length) throw new Error('光照文件中没有可用的灯位。');
    return { kind: 'lighting', lighting: { ambient: data.ambient, slots } };
  }

  const person = record(data.people?.[0]) ? data.people[0] : data;
  const axes = coordinateSpace(person) ?? coordinateSpace(data);
  if (Array.isArray(person.canonical_keypoints_3d)) {
    // MHR forward kinematics precede Meta's Y/Z camera conversion.
    return mhrPoints(person.canonical_keypoints_3d, axisConvention(axes, worldAxes), 'MHR70 · 世界坐标');
  }
  if (Array.isArray(person.pred_keypoints_3d)) {
    return mhrPoints(person.pred_keypoints_3d, axisConvention(axes, cameraAxes), 'SAM 3D Body · MHR70');
  }
  if (Array.isArray(person.keypoints_3d)) {
    return mhrPoints(person.keypoints_3d, axisConvention(axes, cameraAxes), 'MHR70 · 相机坐标');
  }
  if (record(person.points)) return namedPoints(person.points, axisConvention(axes, worldAxes), person.detail);
  if (record(person.keypoints_3d)) return namedPoints(person.keypoints_3d, axisConvention(axes, cameraAxes), person.detail);
  if (Array.isArray(person.pose_keypoints_2d)) return openPose(person);
  throw new Error('未识别出姿态。请提供 Eagle、SAM 3D Body 或 OpenPose COCO18 JSON。');
}

function shotCaption(camera, rig) {
  const parts = [];
  const { focalLength, fov, roll, elevation, azimuth, fisheye, depthOfField, aperture, focusDistance } = camera;
  const decimal = value => Number(value.toFixed(1));
  if (Number.isFinite(azimuth)) parts.push(`相机方位角 ${decimal(azimuth)}°`);
  if (Number.isFinite(elevation)) {
    const view = elevation > 5 ? '俯拍' : elevation < -5 ? '仰拍' : '平视';
    parts.push(`${view}（高度角 ${decimal(elevation)}°）`);
  }
  const lens = fisheye > 0 ? '鱼眼镜头' : '镜头';
  if (Number.isFinite(focalLength)) parts.push(`${decimal(focalLength)} mm ${lens}`);
  else if (Number.isFinite(fov)) parts.push(`垂直视角 ${decimal(fov)}°`);
  if (Number.isFinite(roll) && Math.abs(roll) >= .05) parts.push(`荷兰角 ${decimal(roll)}°`);
  if (depthOfField && Number.isFinite(aperture)) {
    parts.push(`光圈 f/${decimal(aperture)}`);
    if (Number.isFinite(focusDistance)) parts.push(`对焦距离 ${Number(focusDistance.toFixed(2))} m`);
  }
  const lights = rig?.lights?.filter(light => light.enabled && light.intensity > 0) || [];
  const light = lights.find(item => item.id === 'key') || lights[0];
  if (light && Number.isFinite(light.azimuth) && Number.isFinite(light.elevation)) {
    const name = { key: '主光', fill: '补光', rim: '轮廓光' }[light.id] || '光源';
    parts.push(`${name}方位角 ${decimal(light.azimuth)}°、高度角 ${decimal(light.elevation)}°`);
  }
  return parts.join('，');
}

// MOSS consumes the Director's centered, enclosing YXYX pixels. The editable
// eagle-layout retains fractional XYXY pixels relative to the output's top left.
export function poseLayouts(state) {
  const [width, height] = state.image_size;
  const { camera = {}, light_rig: rig, actor_bbox: box } = state;
  const items = [], centered = [];
  if (Array.isArray(box) && box.length === 4 && box.every(Number.isFinite)) {
    const bbox = box.map((n, i) => Number(Math.max(0, Math.min(i % 2 ? height : width, n)).toFixed(9)));
    const [left, top, right, bottom] = bbox;
    if (right > left && bottom > top) {
      const x = Math.floor(width / 2), y = Math.floor(height / 2);
      const item = state.modelRigless ? { label: 'object', caption: '模型主体' } : { label: 'character', caption: '人物' };
      items.push({ ...item, bbox });
      centered.push({ ...item, bbox: [Math.floor(top) - y, Math.floor(left) - x,
        Math.ceil(bottom) - y, Math.ceil(right) - x] });
    }
  }
  const caption = [items[0]?.caption || '空镜头', shotCaption(camera, rig)].filter(Boolean).join('，');
  const summary = { caption, canvas: 'single' };
  const { azimuth, elevation, roll, distance, projection } = camera;
  return {
    moss: { summary, items: centered, bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' },
    universal: {
      schema: 'eagle-layout', version: 1, width, height, bbox_coord_space: 'abs', bbox_format: 'xyxy',
      summary, prefix: '', suffix: '', items,
      camera, light_rig: rig,
      view: { azimuth, elevation, roll, distance, projection, axes: state.axes,
        units: { angles: 'degrees', distance: 'm', focalLength: 'mm', sensorHeight: 'mm', focusDistance: 'm' } },
      actor: { model: state.model, position: state.position, rotation: state.actorRotation,
        rotation_order: state.rotation_order, joints_3d: state.joints_3d || {},
        pose_keypoints_2d: state.openpose?.people?.[0]?.pose_keypoints_2d || [] },
    },
  };
}

const zipText = new TextEncoder();
const zipSizeLimit = 0xfffffffe;
const zipEntryLimit = 0xfffe;
const zipEndSize = 22;
const zipLocalHeaderSize = 30;
const zipCentralHeaderSize = 46;
const invalidZipComponent = /[<>:"\\|?*\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u;
const windowsDeviceName = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?: *\.|$)/iu;
const zipCrcTable = new Uint32Array(256);
for (let index = 0; index < zipCrcTable.length; index++) {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  zipCrcTable[index] = crc;
}

export function shotFileStem(name, index) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError('镜头序号无效。');
  }
  const clean = (typeof name === 'string' ? name.normalize('NFC') : '')
    .replace(/[\/<>:"\\|?*\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]+/gu, '-')
    .replace(/^[.\s-]+|[.\s-]+$/gu, '');
  let label = '';
  let length = 0;
  for (const char of clean) {
    length += zipText.encode(char).length;
    if (length > 180) break;
    label += char;
  }
  return `${String(index + 1).padStart(2, '0')}-${label.replace(/[.\s-]+$/u, '') || 'shot'}`;
}

function zipPath(name, files, folders) {
  if (typeof name !== 'string' || !name.length || name.length > 0xffff) throw new Error('ZIP 文件名无效。');
  const components = name.split('/');
  const encoded = zipText.encode(name);
  if (encoded.length > 0xffff || components.some(part => !part.trim() || /[. ]$/u.test(part) ||
    invalidZipComponent.test(part) || windowsDeviceName.test(part) || zipText.encode(part).length > 255)) {
    throw new Error('ZIP 路径包含无效的文件名。');
  }
  const key = name.normalize('NFC').toLowerCase();
  if (files.has(key)) throw new Error(`ZIP 文件名重复：${name}`);
  if (folders.has(key)) throw new Error(`ZIP 文件和目录路径冲突：${name}`);
  let folder = '';
  for (const component of components.slice(0, -1)) {
    folder += (folder ? '/' : '') + component.normalize('NFC').toLowerCase();
    if (files.has(folder)) throw new Error(`ZIP 文件和目录路径冲突：${name}`);
    folders.add(folder);
  }
  files.add(key);
  return encoded;
}

function zipContent(data) {
  if (data instanceof Blob) return data;
  if (typeof data === 'string' || data instanceof Uint8Array) return new Blob([data]);
  throw new TypeError('ZIP 文件内容必须是 Blob、文本或 Uint8Array。');
}

async function zipChecksum(data) {
  let crc = 0xffffffff;
  for await (const bytes of data.stream()) {
    for (const byte of bytes) crc = zipCrcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipHeader(view, offset, { size, encoded }, checksum) {
  view.setUint16(offset, 20, true);
  view.setUint16(offset + 2, 0x800, true); // UTF-8 names
  view.setUint16(offset + 8, 33, true); // DOS date 1980-01-01
  view.setUint32(offset + 10, checksum, true);
  view.setUint32(offset + 14, size, true);
  view.setUint32(offset + 18, size, true);
  view.setUint16(offset + 22, encoded.length, true);
}

export async function makePoseZip(files) {
  const entries = [];
  const paths = new Set();
  const folders = new Set();
  let centralOffset = 0;
  let centralSize = 0;
  for (const { name, data } of files) {
    if (entries.length >= zipEntryLimit) throw new RangeError('ZIP 文件数量超出容量。');
    const encoded = zipPath(name, paths, folders);
    const content = zipContent(data);
    const size = content.size;
    const offset = centralOffset;
    centralOffset += zipLocalHeaderSize + encoded.length + size;
    centralSize += zipCentralHeaderSize + encoded.length;
    if (centralOffset + centralSize + zipEndSize > zipSizeLimit) {
      throw new RangeError('ZIP 内容超出容量。');
    }
    entries.push({ encoded, content, size, offset });
  }

  const localParts = [];
  const centralParts = [];
  for (const entry of entries) {
    const { encoded, content, offset } = entry;
    const checksum = await zipChecksum(content);
    const local = new Uint8Array(zipLocalHeaderSize + encoded.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    zipHeader(localView, 4, entry, checksum);
    local.set(encoded, zipLocalHeaderSize);
    localParts.push(local, content);

    const central = new Uint8Array(zipCentralHeaderSize + encoded.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    zipHeader(centralView, 6, entry, checksum);
    centralView.setUint32(42, offset, true);
    central.set(encoded, zipCentralHeaderSize);
    centralParts.push(central);
  }

  const end = new Uint8Array(zipEndSize);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, centralOffset, true);
  return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
}
