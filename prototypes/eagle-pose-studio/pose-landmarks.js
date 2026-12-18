// OpenPose body models and their JSON landmark order are documented at
// https://cmu-perceptual-computing-lab.github.io/openpose/web/html/doc/md_doc_02_output.html
const coco18 = [
  'nose', 'neck', 'rightShoulder', 'rightElbow', 'rightWrist', 'leftShoulder', 'leftElbow', 'leftWrist',
  'rightHip', 'rightKnee', 'rightAnkle', 'leftHip', 'leftKnee', 'leftAnkle', 'rightEye', 'leftEye', 'rightEar', 'leftEar',
];
const body25 = [
  ...coco18.slice(0, 8), 'midHip', ...coco18.slice(8),
  'leftBigToe', 'leftSmallToe', 'leftHeel', 'rightBigToe', 'rightSmallToe', 'rightHeel',
];
const bodyEdges = [
  [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7], [1, 8], [8, 9], [9, 10],
  [1, 11], [11, 12], [12, 13], [1, 0], [0, 14], [14, 16], [0, 15], [15, 17],
];
const bodyColors = [
  '#ff0000', '#ff5500', '#ffaa00', '#ffff00', '#aaff00', '#55ff00', '#00ff00', '#00ff55', '#00ffaa',
  '#00ffff', '#00aaff', '#0055ff', '#0000ff', '#5500ff', '#aa00ff', '#ff00ff', '#ff00aa', '#ff0055',
];
const digits = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const handColors = ['#f73b31', '#f2ce19', '#14dc74', '#3c9dff', '#eb43f4'];
const noPoint = [0, 0, 0];

// Meter-space calibrations in the two featureless models' head-local frames.
const headFrames = {
  quaternius: { center: [.125, -.006], half: [.082, .105, .113], nose: [0, .11, .108] },
  segments: { center: [.08, .012], half: [.082, .087, .091], nose: [0, .065, .129] },
};
const jaw = Array.from({ length: 17 }, (_, index) => {
  const angle = Math.PI * index / 16;
  return [-.96 * Math.cos(angle), .22 - 1.06 * Math.sin(angle)];
});
const neutralFace = [
  ...jaw,
  [-.74, .49], [-.62, .55], [-.49, .57], [-.35, .54], [-.22, .49],
  [.22, .49], [.35, .54], [.49, .57], [.62, .55], [.74, .49],
  [0, .45], [0, .29], [0, .13], [0, -.03],
  [-.24, -.12], [-.13, -.17], [0, -.19], [.13, -.17], [.24, -.12],
  [-.72, .31], [-.60, .37], [-.44, .37], [-.28, .30], [-.43, .24], [-.59, .25],
  [.28, .30], [.44, .37], [.60, .37], [.72, .31], [.59, .25], [.43, .24],
  [-.40, -.42], [-.29, -.36], [-.15, -.34], [0, -.36], [.15, -.34], [.29, -.36], [.40, -.42],
  [.29, -.48], [.15, -.52], [0, -.53], [-.15, -.52], [-.29, -.48],
  [-.29, -.42], [-.16, -.40], [0, -.41], [.16, -.40], [.29, -.42], [.16, -.44], [0, -.45], [-.16, -.44],
  [-.50, .31], [.50, .31],
];

function fingerPoints(model, side, bonePoint, boneTail) {
  const suffix = side === 'left' ? 'l' : 'r';
  return digits.flatMap(name => {
    const distal = `${name}_03_${suffix}`;
    return [bonePoint(`${name}_01_${suffix}`), bonePoint(`${name}_02_${suffix}`), bonePoint(distal),
      model === 'quaternius' ? bonePoint(`${name}_04_leaf_${suffix}`) : boneTail(distal)];
  });
}

export function footPoints(model, side, bonePoint, surface) {
  if (surface || model === 'human') {
    const toe = `${side}Toe`;
    return [surface?.bigToe && bonePoint(toe, surface.bigToe), surface?.smallToe && bonePoint(toe, surface.smallToe),
      surface?.heel && bonePoint(`${side}Ankle`, surface.heel)];
  }
  const sign = side === 'left' ? 1 : -1;
  if (model === 'quaternius') {
    const tip = `ball_leaf_${side === 'left' ? 'l' : 'r'}`;
    return [bonePoint(tip, [sign * .023, .012, .006]), bonePoint(tip, [-sign * .034, -.019, .006]),
      bonePoint(`${side}Ankle`, [0, .009, .096])];
  }
  if (model === 'segments') {
    return [bonePoint(`${side}Toe`, [-sign * .018, 0, .013]), bonePoint(`${side}Toe`, [sign * .03, .008, -.015]),
      bonePoint(`${side}Ankle`, [0, -.063, -.04])];
  }
  return [];
}

function faceGuide(frame, surface) {
  const points = neutralFace.map(([x, y]) => {
    const front = Math.sqrt(Math.max(.11, 1 - .95 * x * x - .63 * y * y));
    return [x * frame.half[0], frame.center[0] + y * frame.half[1], frame.center[1] + front * frame.half[2]];
  });
  // Keep the template neutral while following verified anchors on the current head mesh.
  for (const [point, anchor, first, last] of [
    [surface?.rightEye, 68, 36, 41], [surface?.leftEye, 69, 42, 47],
    [surface?.mouth, 62, 48, 67], [surface?.nose, 30, 27, 35],
  ]) {
    if (!point) continue;
    const distance = point.map((coordinate, axis) => coordinate - points[anchor][axis]);
    for (let index = first; index <= last; index++) points[index] = points[index].map((coordinate, axis) => coordinate + distance[axis]);
    points[anchor] = point;
  }
  return points;
}

export function collectLandmarks({ model, coords, bonePoint, boneTail = () => null, project, faceVisible,
  settings, headFrame, headGuide, headView, faceLandmarks, footLandmarks,
  hasFingerBones = model === 'quaternius' || model === 'human' }) {
  const { hands = true, face = true, feet = true } = settings ?? {};
  const projectPoint = point => point ? project(point) : noPoint.slice();
  const mapped = { ...coords };
  if (coords.leftHip && coords.rightHip) {
    mapped.midHip = coords.leftHip.map((value, index) => (value + coords.rightHip[index]) / 2);
  } else mapped.midHip = coords.pelvis;

  const head = headFrame ?? headFrames[model];
  const guide = headGuide && [bonePoint('head', headGuide.center), bonePoint('head', headGuide.front)];
  mapped.nose = head ? bonePoint('head', head.nose) : guide?.[1] ?? coords.head;
  let facePoints = [];
  if (face && head) {
    facePoints = faceVisible ? faceGuide(head, faceLandmarks).map(point => bonePoint('head', point)) : neutralFace.map(() => null);
    mapped.rightEye = facePoints[68];
    mapped.leftEye = facePoints[69];
    if (faceVisible && model !== 'human') {
      mapped.rightEar = bonePoint('head', [-head.half[0], head.center[0], head.center[1]]);
      mapped.leftEar = bonePoint('head', [head.half[0], head.center[0], head.center[1]]);
    }
  } else if (face && headGuide && headView) {
    // Calibrated body anchors show the readable side of the head. They leave the detailed face channel empty.
    for (const [side, sign] of [['left', 1], ['right', -1]]) {
      const near = sign * headView.left;
      if (headView.front > -.18 && near > -.32) {
        mapped[`${side}Eye`] = bonePoint('head', headGuide[`${side}Eye`]);
      }
      if ((headView.front > -.07 && near > -.36) || near > .40) {
        mapped[`${side}Ear`] = bonePoint('head', headGuide[`${side}Ear`]);
      }
    }
  }

  const handsBySide = {};
  let hasHands = false;
  let hasFeet = false;
  for (const side of ['left', 'right']) {
    const fingers = hands && hasFingerBones ? fingerPoints(model, side, bonePoint, boneTail) : [];
    const hasFinger = fingers.some(Boolean);
    hasHands ||= hasFinger;
    handsBySide[side] = hasFinger
      ? [coords[`${side}Wrist`], ...fingers].map(projectPoint)
      : Array.from({ length: 21 }, () => noPoint.slice());
    if (feet) {
      const [big, small, heel] = footPoints(model, side, bonePoint, footLandmarks?.[side]);
      hasFeet ||= Boolean(big || small || heel);
      mapped[`${side}BigToe`] = big;
      mapped[`${side}SmallToe`] = small;
      mapped[`${side}Heel`] = heel;
    }
  }
  return {
    coco18: coco18.map(id => projectPoint(mapped[id])),
    body25: body25.map(id => projectPoint(mapped[id])),
    ...(guide && { headDirection: guide.map(projectPoint) }),
    face: facePoints.map(projectPoint),
    hands: handsBySide,
    details: { body: 'COCO_18', feet: !feet ? 'disabled' : hasFeet ? 'rig-guide' : 'unavailable',
      hands: !hands ? 'disabled' : hasHands ? 'rig-bones' : 'unavailable',
      face: !face ? 'disabled' : head ? 'neutral-guide' : headGuide ? 'head-guide' : 'unavailable' },
  };
}

export function openPoseDocument(landmarks, body = 'COCO_18') {
  return { version: 1.3, people: [{
    pose_keypoints_2d: (body === 'BODY_25' ? landmarks.body25 : landmarks.coco18).flat(),
    face_keypoints_2d: landmarks.face.flat(),
    hand_left_keypoints_2d: landmarks.hands.left.flat(),
    hand_right_keypoints_2d: landmarks.hands.right.flat(),
  }] };
}

export function drawOpenPose(context, landmarks, width, height) {
  const unit = Math.min(width, height) / 768;
  context.fillStyle = '#000';
  context.fillRect(0, 0, width, height);
  context.lineCap = 'round';
  function line(a, b, color, weight) {
    if (!a?.[2] || !b?.[2]) return;
    context.strokeStyle = color;
    context.lineWidth = weight * unit;
    context.beginPath();
    context.moveTo(a[0], a[1]);
    context.lineTo(b[0], b[1]);
    context.stroke();
  }
  function dots(points, radius, color) {
    points.forEach(([x, y, visible], index) => {
      if (!visible) return;
      context.fillStyle = color(index);
      context.beginPath();
      context.arc(x, y, radius * unit, 0, 2 * Math.PI);
      context.fill();
    });
  }
  const body = landmarks.coco18;
  const [headCenter, headFront] = landmarks.headDirection || [];
  bodyEdges.forEach(([from, to], index) => {
    line(body[from], to === 0 && headCenter?.[2] ? headCenter : body[to], bodyColors[index], index < 13 ? 10 : 3);
  });
  line(headCenter, headFront, bodyColors[12], 5);
  dots(body.slice(0, 14), 6.8, index => bodyColors[index]);
  dots(body.slice(14), 2.8, index => bodyColors[index + 14]);
  if (headCenter) {
    for (const [eye, ear] of [[14, 16], [15, 17]]) {
      if (!body[eye][2]) line(headCenter, body[ear], bodyColors[ear], 3);
    }
    dots([headCenter], 3.8, () => bodyColors[12]);
  }

  const feet = landmarks.body25;
  for (const [ankle, toe, tint] of [[14, 19, '#7460fa'], [11, 22, '#27dfb4']]) {
    for (const [from, to] of [[ankle, toe], [toe, toe + 1], [ankle, toe + 2]]) line(feet[from], feet[to], tint, 5);
    dots(feet.slice(toe, toe + 3), 4, () => tint);
  }
  for (const hand of [landmarks.hands.left, landmarks.hands.right]) {
    handColors.forEach((color, finger) => {
      const first = finger * 4 + 1;
      line(hand[0], hand[first], color, 2.5);
      for (let joint = first; joint < first + 3; joint++) line(hand[joint], hand[joint + 1], color, 2.5);
    });
    dots(hand.slice(1), 1.7, index => handColors[Math.floor(index / 4)]);
  }
  dots(landmarks.face, 1.45, () => '#f5f5f5');
}

// Use soft, consistent shading near the subject. Isolated hard edges, flat
// backgrounds, transparency and opposing gradients provide little evidence.
function gradientLight({ width, height, data }, camera) {
  const span = Math.min(width, height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || span < 16 || data.length !== width * height * 4) return null;
  const luma = new Float32Array(width * height);
  for (let i = 0, p = 0; i < luma.length; ++i, p += 4) {
    luma[i] = data[p + 3] < 220 ? NaN : (.2126 * data[p] + .7152 * data[p + 1] + .0722 * data[p + 2]) / 255;
  }
  const d = Math.max(1, Math.round(span / 28));
  const slope = (a, b) => a * b > 0 ? Math.sign(a) * Math.min(Math.abs(a), Math.abs(b), .06) : 0;
  let x = 0, y = 0, support = 0, mass = 0, contrast = 0;
  for (let row = d; row < height - d; ++row) {
    for (let col = d; col < width - d; ++col) {
      const i = row * width + col;
      const value = luma[i];
      const dx = slope(value - luma[i - d], luma[i + d] - value);
      const dy = slope(value - luma[i + d * width], luma[i - d * width] - value);
      const weight = Math.exp(-12 * (((col + .5) / width - .5) ** 2 + ((row + .5) / height - .5) ** 2));
      mass += weight;
      if (!dx && !dy) continue;
      support += weight;
      contrast += weight * Math.hypot(dx, dy);
      x += weight * dx;
      y += weight * dy;
    }
  }
  if (support < mass * .08) return null;
  const norm = Math.hypot(x, y);
  const confidence = Math.min(1, norm / contrast) * Math.min(1, norm * span / (mass * d * .32));
  if (confidence < .28) return null;

  // A single image cannot resolve light depth. Assume 45° from the lens,
  // and rotate from image space (+right, +up, +toward lens) into the scene.
  const direction = [x / norm * Math.SQRT1_2, y / norm * Math.SQRT1_2, Math.SQRT1_2];
  const [right, up, toward] = direction;
  const [cx, cy, cz] = (camera?.position ?? [0, 0, 1]).map((v, i) => v - (camera?.target?.[i] ?? 0));
  const yaw = Math.atan2(cx, cz), pitch = Math.atan2(cy, Math.hypot(cx, cz));
  const depth = toward * Math.cos(pitch) - up * Math.sin(pitch);
  const wx = right * Math.cos(yaw) + depth * Math.sin(yaw);
  const wz = depth * Math.cos(yaw) - right * Math.sin(yaw);
  const wy = up * Math.cos(pitch) + toward * Math.sin(pitch);
  const azimuth = Math.atan2(wx, wz) * 180 / Math.PI;
  const elevation = Math.atan2(wy, Math.hypot(wx, wz)) * 180 / Math.PI;
  return { direction, azimuth, elevation, confidence };
}

export async function estimateReferenceLight(image, camera) {
  let bitmap;
  try {
    if (image?.data) return gradientLight(image, camera);
    const input = image instanceof Blob ? (bitmap = await createImageBitmap(image)) : image;
    const width = input.naturalWidth || input.width, height = input.naturalHeight || input.height;
    const scale = Math.min(1, 128 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(input, 0, 0, canvas.width, canvas.height);
    return gradientLight(context.getImageData(0, 0, canvas.width, canvas.height), camera);
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}
