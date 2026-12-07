import * as THREE from './vendor/three.module.js';

const asset = new URL('./assets/eagle-human-adult-v1.mesh', import.meta.url);
const defaults = Object.freeze({
  sex: 'female', height: 1, legLength: 1, weight: .5, muscle: .5, shoulders: .5, waist: .5, hips: .5, chest: .5,
  chestLift: .5, chestRoundness: .5, chestInward: .5, absDefinition: 0, muscleDefinition: 0,
});
const chestFields = { lift: 'chestLift', roundness: 'chestRoundness', inward: 'chestInward' };
const advancedChestFields = ['chest', ...Object.values(chestFields)];
const muscleGroups = ['pectorals', 'back', 'arms', 'legs'];
const controls = ['weight', 'muscle', 'absDefinition', 'muscleDefinition'];
const widthControls = ['shoulders', 'waist', 'hips'];
const sourceInfo = Object.freeze({
  name: 'MakeHuman',
  license: 'CC0-1.0',
  version: 1,
  url: 'https://github.com/makehumancommunity/makehuman',
});
export const heightRange = Object.freeze([.70, 1.30]);
export const legLengthRange = Object.freeze([.75, 1.25]);
export const torsoWidthRange = Object.freeze([0, 1.15]);
const heightMorphSpan = .25;
const names = ['min', 'average', 'max'];
const forward = new THREE.Vector3(0, 0, 1);
const across = new THREE.Vector3(1, 0, 0);
const chestBoneNames = { left: 'chest_soft_l', right: 'chest_soft_r' };
const chestBoneParent = 'spine_03';
const maxChestOffset = .03;
let assetPromise;

function section(buffer, start, range, Type, expectedLength) {
  const [offset, length] = range;
  const bytes = Type.BYTES_PER_ELEMENT;
  if (!Number.isInteger(offset) || offset < 0 || offset % bytes ||
      !Number.isInteger(length) || length < 1 || (expectedLength && length !== expectedLength) ||
      start + offset + length * bytes > buffer.byteLength) {
    throw new Error('白模资源数组不完整。');
  }
  return new Type(buffer, start + offset, length);
}

async function readAssetBuffer() {
  const encoded = globalThis.document?.getElementById('eagle-human-mesh')?.textContent.trim();
  if (encoded && typeof DecompressionStream === 'function') {
    try {
      if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded).buffer;
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes.buffer;
    } catch (error) {
      if (!(error instanceof SyntaxError) && error.name !== 'InvalidCharacterError') throw error;
    }
  }
  const response = await fetch(asset);
  if (!response.ok) throw new Error(`无法加载成人白模资源（HTTP ${response.status}）。`);
  return response.arrayBuffer();
}

async function loadAsset() {
  let buffer = await readAssetBuffer();
  const compressed = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if (compressed[0] === 0x1f && compressed[1] === 0x8b) {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
    buffer = await new Response(stream).arrayBuffer();
  }
  const decoder = new TextDecoder();
  if (buffer.byteLength < 12 || decoder.decode(new Uint8Array(buffer, 0, 8)) !== 'EGLHUM01') {
    throw new Error('白模资源标识无效。');
  }
  const length = new DataView(buffer).getUint32(8, true);
  const start = Math.ceil((12 + length) / 4) * 4;
  if (!length || start > buffer.byteLength) throw new Error('白模资源头不完整。');
  const pack = JSON.parse(decoder.decode(new Uint8Array(buffer, 12, length)));
  if (pack.version !== 1 || !Number.isInteger(pack.vertices) || pack.vertices < 1) {
    throw new Error('白模资源版本无效。');
  }
  const read = (range, Type, size) => section(buffer, start, range, Type, size);
  const readMorph = range => {
    const scale = range[2];
    if (!Number.isFinite(scale) || scale <= 0) throw new Error('白模形态数据无效。');
    return { delta: read(range, Int16Array, pack.vertices * 3), scale };
  };
  const readMorphGroups = (groups, keys) => groups && Object.fromEntries(keys.map(key => [key, groups[key]?.map(readMorph)]));
  const faces = read(pack.faces, Uint16Array);
  const visible = Uint16Array.from(new Set(faces));
  if (faces.length % 3 || visible.some(index => index >= pack.vertices)) throw new Error('白模面索引无效。');
  const body = Object.fromEntries(Object.entries(pack.body).map(([sex, shape]) => {
    const neutral = read(shape.neutral, Float32Array, pack.vertices * 3);
    return [sex, {
      neutral,
      weightMuscle: Object.fromEntries(Object.entries(shape.weightMuscle).map(([key, range]) => [key, readMorph(range)])),
      height: shape.height.map(readMorph),
      chest: shape.chest?.map(readMorph),
      // Older packs already baked their original attenuation into the cup targets.
      chestLegacyScale: shape.chestLegacyScale ?? 1,
      chestDetail: readMorphGroups(shape.chestDetail, Object.keys(chestFields)),
      chestSurface: shape.chest ? chestNeighborhood(neutral, visible, faces) : [],
      muscleDetail: readMorphGroups(shape.muscleDetail, ['abs', ...muscleGroups]),
      adultHeight: bounds(neutral, visible).getSize(new THREE.Vector3()).y * .1,
    }];
  }));
  const skinIndices = read(pack.skinIndices, Uint16Array, pack.vertices * 4);
  const skinWeights = read(pack.skinWeights, Float32Array, pack.vertices * 4);
  const chestIndex = pack.bones.findIndex(([name]) => name === chestBoneParent);
  const headIndex = pack.bones.findIndex(([name]) => name === 'head');
  return {
    faces,
    visible,
    body,
    bones: pack.bones,
    landmarks: pack.landmarks,
    headSurface: visible.filter(index => skinIndices[index * 4] === headIndex),
    legAnchors: legAnchors(pack.bones, skinIndices, skinWeights),
    skinIndices,
    skinWeights,
    lowerRibs: lowerRibSurface(body.female, visible),
    chestPatch: body.female.chest ? buildChestPatch(body.female.neutral, faces, visible) : null,
    chestSkin: chestIndex >= 0 && buildChestSkin(body.female, skinIndices, skinWeights, chestIndex, pack.bones, visible),
  };
}

function bounds(values, visible) {
  const points = new THREE.Box3();
  const vertex = new THREE.Vector3();
  for (const index of visible) points.expandByPoint(vertex.fromArray(values, index * 3));
  return points;
}

function blendFactors(value) {
  return [Math.max(0, 1 - value * 2), 1 - Math.abs(2 * value - 1), Math.max(0, value * 2 - 1)];
}

function addMorph(values, morph, amount) {
  if (!morph || !amount) return;
  const { scale, delta } = morph;
  for (let index = 0; index < values.length; index++) values[index] += delta[index] * (scale * amount);
}

function addChestTargets(positions, shape, body) {
  const cup = (2 * THREE.MathUtils.clamp(body.chest, 0, 2) - 1) * shape.chestLegacyScale;
  if (shape.chest) addMorph(positions, shape.chest[Number(cup >= 0)], Math.abs(cup));
  for (const [key, field] of Object.entries(chestFields)) {
    const strength = 2 * THREE.MathUtils.clamp(body[field], 0, 1) - 1;
    addMorph(positions, shape.chestDetail?.[key]?.[Number(strength >= 0)], Math.abs(strength));
  }
}

function softTail(value, minimum, maximum, below, above) {
  if (value < minimum) return below * Math.expm1((value - minimum) / below);
  if (value > maximum) return -above * Math.expm1((maximum - value) / above);
  return 0;
}

function addChestContour(positions, shape, body, extent) {
  // Keep authored morphs inside the previously supported range. Extra input deforms a tapered surface region.
  const baseDetail = (name, value) => shape.chestDetail?.[name] ? 0 : 2 * THREE.MathUtils.clamp(value, 0, 1) - 1;
  const liftTail = softTail(body.chestLift, 0, 1, .32, .48);
  const roundnessTail = softTail(body.chestRoundness, 0, 1, .32, .42);
  const inwardTail = softTail(body.chestInward, 0, 1, .32, .30);
  const pectoralScale = shape.chest ? 1 : .32;
  const authoredLift = THREE.MathUtils.clamp(2 * body.chestLift - 1, 0, 1);
  const creaseScale = 1 / (1 + .48 * authoredLift);
  const extraVolume = pectoralScale * creaseScale * softTail(body.chest, 0, 2, .30, 1.10);
  // Simultaneous extremes stress the lower crease more than any one shape parameter alone.
  const blend = 2 * pectoralScale / (1 + 2.4 * Math.abs(extraVolume)
    * (Math.abs(liftTail) + Math.abs(roundnessTail) + Math.abs(inwardTail)));
  const lift = baseDetail('lift', body.chestLift) + blend * liftTail;
  const roundness = baseDetail('roundness', body.chestRoundness) + blend * roundnessTail;
  const inward = baseDetail('inward', body.chestInward) + blend * inwardTail;
  const volume = (shape.chest ? 0 : .40 * THREE.MathUtils.clamp(body.chest - 1, 0, 1)) + .74 * extraVolume;
  if (!lift && !roundness && !inward && !volume) return;

  const height = extent.max.y - extent.min.y;
  const addedVolume = shape.chest ? Math.max(0, extraVolume) : 0;
  const centerY = .751 - .035 * addedVolume;
  const centerX = .92 + .22 * addedVolume;
  for (let offset = 0; offset < positions.length; offset += 3) {
    const x = positions[offset];
    const y = positions[offset + 1];
    const z = positions[offset + 2];
    const absoluteX = Math.abs(x);
    const relativeY = (y - extent.min.y) / height;
    const vertical = (relativeY - centerY) / .053;
    const horizontal = (absoluteX - centerX) / .70;
    const front = THREE.MathUtils.smoothstep(z, .32, .88);
    const boundary = (1 - THREE.MathUtils.smoothstep(absoluteX, 1.52, 2.27))
      * (1 - THREE.MathUtils.smoothstep(Math.abs(relativeY - centerY), .071, .10));
    const radius = horizontal * horizontal + vertical * vertical;
    const weight = front * boundary * Math.exp(-radius);
    const midline = THREE.MathUtils.smoothstep(absoluteX, .06, .40);

    // The rounded profile gains depth in the middle and flattens at the edge.
    positions[offset] += weight * midline * Math.sign(x) * (-.245 * inward + .105 * roundness * horizontal);
    positions[offset + 1] += weight * (.265 * lift + .08 * roundness * vertical);
    positions[offset + 2] += weight * (volume + .25 * roundness * (1 - radius));
  }
}

function chestNeighborhood(neutral, visible, faces) {
  const extent = bounds(neutral, visible);
  const height = extent.max.y - extent.min.y;
  const surface = new Map();
  const smooth = THREE.MathUtils.smoothstep;
  // Anchor the falloff to the rest mesh so it stays in place while the sliders move.
  // The asset's horizontal and depth coordinates are in decimeters here.
  for (const vertex of visible) {
    const offset = vertex * 3;
    const lateral = Math.abs(neutral[offset]);
    const heightFraction = (neutral[offset + 1] - extent.min.y) / height;
    const front = smooth(neutral[offset + 2], .35, 1.02);
    const side = smooth(lateral, .07, .33) * (1 - smooth(lateral, 1.62, 2.12));
    const lowerChest = smooth(heightFraction, .617, .678) * (1 - smooth(heightFraction, .770, .822));
    const weight = front * side * lowerChest;
    const apex = smooth(neutral[offset + 2], .9, 1.39) * smooth(lateral, .40, .76)
      * (1 - smooth(lateral, 1.30, 1.73)) * smooth(heightFraction, .691, .716)
      * (1 - smooth(heightFraction, .751, .789));
    if (weight > 0 || apex > 0) surface.set(vertex, { offset, weight, apex, neighbors: new Set() });
  }
  for (let face = 0; face < faces.length; face += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const neighborhood = surface.get(faces[face + corner]);
      if (!neighborhood) continue;
      neighborhood.neighbors.add(faces[face + (corner + 1) % 3] * 3);
      neighborhood.neighbors.add(faces[face + (corner + 2) % 3] * 3);
    }
  }
  return [...surface.values()].map(({ offset, weight, apex, neighbors }) => {
    const samples = [...neighbors].map(start => {
      const length = Math.hypot(
        neutral[start] - neutral[offset],
        neutral[start + 1] - neutral[offset + 1],
        neutral[start + 2] - neutral[offset + 2],
      );
      return { start, weight: 1 / Math.max(length, .025) };
    });
    const total = samples.reduce((sum, neighbor) => sum + neighbor.weight, 0);
    for (const neighbor of samples) neighbor.weight /= total;
    return { offset, weight, apex, samples };
  });
}

function smoothChest(positions, surface, body) {
  if (!surface.length) return;
  const smooth = THREE.MathUtils.smoothstep;
  const volume = smooth(body.chest, 1.03, 2.50);
  const lift = smooth(body.chestLift, 1.04, 1.95);
  // Ease the low-roundness crest in the middle range and fade it out as broad volume takes over.
  const middleVolume = smooth(body.chest, .86, 1.33) * (1 - smooth(body.chest, 1.78, 2.26));
  const narrowCap = middleVolume * (1 - smooth(body.chestRoundness, -.12, .48));
  const naturalCap = smooth(body.chest, .10, .42) * (1 - smooth(body.chest, 1.18, 1.73));
  if (volume) smoothLowerChest(positions, surface, volume);
  if (lift) softenChestPeak(positions, surface, lift);
  if (narrowCap) softenChestPeak(positions, surface, narrowCap, .38, .135);
  if (naturalCap) softenChestPeak(positions, surface, naturalCap, .32, .085);
}

function smoothLowerChest(positions, surface, volume, passes = 9) {
  const relaxed = new Float32Array(surface.length * 3);
  for (let pass = 0; pass < passes; pass++) {
    for (const [index, { offset, weight, samples }] of surface.entries()) {
      const amount = .58 * volume * weight;
      for (let axis = 0; axis < 3; axis++) {
        let sum = 0;
        for (const { start, weight } of samples) sum += positions[start + axis] * weight;
        const position = positions[offset + axis];
        relaxed[index * 3 + axis] = THREE.MathUtils.lerp(position, sum, amount);
      }
    }
    for (const [index, { offset }] of surface.entries()) {
      positions[offset] = relaxed[index * 3];
      positions[offset + 1] = relaxed[index * 3 + 1];
      positions[offset + 2] = relaxed[index * 3 + 2];
    }
  }
}

function softenChestPeak(positions, surface, strength, falloff = .26, compression = .09) {
  let peak = -Infinity;
  for (const { offset, apex } of surface) {
    if (apex > .5) peak = Math.max(peak, positions[offset + 2]);
  }
  if (!Number.isFinite(peak)) return;
  // A monotone depth compression softens the cap while keeping its footprint and upper outline.
  const start = peak - falloff;
  for (const { offset, apex } of surface) {
    const depth = THREE.MathUtils.clamp((positions[offset + 2] - start) / falloff, 0, 1);
    positions[offset + 2] -= depth * depth * compression * apex * strength;
  }
}

function chestFormWeight(body) {
  const smooth = THREE.MathUtils.smoothstep;
  return smooth(body.chest, -.30, 0) * (1 - smooth(body.chest, .83, 1.29))
    * (1 - smooth(body.chestLift, 1, 1.88)) * (.60 + .35 * smooth(body.chest, .48, 1.24));
}

function refineChestForm(positions, base, body, extent, strength) {
  const smooth = THREE.MathUtils.smoothstep;
  const detail = value => THREE.MathUtils.clamp(2 * value - 1, -1, 1);
  const volume = THREE.MathUtils.clamp((body.chest - .50) / 1.12, -.40, 1.24);
  const size = THREE.MathUtils.clamp(volume, 0, 1);
  const lift = detail(body.chestLift);
  const roundness = detail(body.chestRoundness);
  const inward = detail(body.chestInward);
  const centerX = .93 - .16 * inward;
  const centerY = .713 + .008 * lift;
  const width = 1.02 + .18 * size + .06 * roundness;
  const upper = .073 + .013 * size + .007 * roundness;
  const lower = .068 + .015 * size + .007 * roundness;
  const projection = .265 + .63 * volume - .050 * roundness;
  const height = extent.max.y - extent.min.y;

  for (let offset = 0; offset < positions.length; offset += 3) {
    const x = base[offset];
    const y = base[offset + 1];
    const z = base[offset + 2];
    const side = Math.abs(x);
    const relativeY = (y - extent.min.y) / height;
    const wall = smooth(z, .20, .73) * (1 - smooth(side, 1.68, 2.06))
      * smooth(relativeY, .642, .682) * (1 - smooth(relativeY, .806, .853));
    if (!wall) continue;
    const vertical = relativeY - centerY;
    const verticalOffset = vertical / (vertical < 0 ? lower : upper);
    const horizontalOffset = (side * smooth(side, 0, .32) - centerX) / width;
    const radiusSquared = horizontalOffset ** 2 + verticalOffset ** 2;
    const middle = smooth(side, .04, .50);
    const support = Math.exp(-radiusSquared * (.66 + .36 * radiusSquared))
      * (1 - smooth(radiusSquared, .54, 1.62)) * (.47 + .53 * middle);
    // Temper the narrow authored crest and give its surrounding support a broader arc.
    const crest = .80 * Math.max(0, z - 1.14) * smooth(z, 1.14, 1.49);
    const mix = strength * wall;
    const across = x + Math.sign(x) * (-.12 * inward + .045 * size * horizontalOffset) * support * middle;
    const raised = y + (.155 * lift + .052 * size * verticalOffset) * support;
    const rounded = z + (projection - crest) * support;
    positions[offset] += mix * (across - positions[offset]);
    positions[offset + 1] += mix * (raised - positions[offset + 1]);
    positions[offset + 2] += mix * (rounded - positions[offset + 2]);
  }
}

function broadChestVolume(positions, base, body, extent, blend) {
  const smooth = THREE.MathUtils.smoothstep;
  const contour = value => THREE.MathUtils.clamp(2 * value - 1, -1, 1) + softTail(value, 0, 1, .46, .56);
  const size = -Math.expm1(-Math.max(0, body.chest - 1.10) / 1.36);
  const roundCap = smooth(body.chest, 2.20, 2.64) * smooth(body.chestRoundness, 1, 1.78)
    * (1 - smooth(body.chestLift, .68, 1.24));
  const authoredLift = contour(body.chestLift);
  // A strongly rounded cap can sit lower without dropping its crest as far as the loose profile.
  const lift = authoredLift - .66 * roundCap * Math.min(0, authoredLift);
  const roundness = contour(body.chestRoundness);
  const inward = contour(body.chestInward);
  const centerX = .96 - .22 * inward;
  const centerY = .737 + .013 * lift;
  const radiusX = 1.12 + .14 * size + .08 * roundness - .09 * roundCap;
  const radiusUp = .079 + .006 * size + .007 * roundness + .004 * roundCap;
  const radiusDown = .077 + .025 * size + .005 * roundness;
  const height = extent.max.y - extent.min.y;
  const projection = .42 + .44 * size + .05 * roundCap;
  const cap = .20 + .06 * Math.max(0, roundness);
  const formBlend = THREE.MathUtils.lerp(blend, 1, .74 * roundCap);
  for (let offset = 0; offset < positions.length; offset += 3) {
    const x = base[offset];
    const y = base[offset + 1];
    const z = base[offset + 2];
    const lateral = Math.abs(x);
    const relativeHeight = (y - extent.min.y) / height;
    const mix = formBlend * smooth(z, .05, .65) * (1 - smooth(lateral, 1.63, 2.10))
      * smooth(relativeHeight, .618, .655) * (1 - smooth(relativeHeight, .849, .882));
    if (!mix) continue;
    const vertical = relativeHeight - centerY;
    const signedHeight = vertical / (vertical < 0 ? radiusDown : radiusUp);
    const radialX = lateral * smooth(lateral, 0, .28);
    const sideDistance = (radialX - centerX) / radiusX;
    const radius = Math.hypot(sideDistance, signedHeight);
    // Blend into the rib cage across the upper, outer and lower edges.
    const sternum = .31 + .69 * smooth(lateral, .05, .58);
    const naturalLobe = 1 - smooth(radius, cap, 1);
    const lobe = roundCap ? THREE.MathUtils.lerp(naturalLobe,
      Math.sqrt(Math.max(0, 1 - radius * radius)) * (1 - smooth(radius, .65, 1)), roundCap) : naturalLobe;
    const support = lobe * smooth(z, .42, .92) * sternum * (1 - smooth(lateral, 1.64, 2.19));
    const towardSide = (.07 * size * sideDistance - .10 * inward) * smooth(lateral, 0, .27);
    const towardTop = .09 * lift + .075 * size * signedHeight;
    // Compress the original narrow crest without flattening adjacent shallow contours.
    const peak = Math.max(0, z - 1.12) * (.34 + .25 * roundCap) * smooth(z, 1.12, 1.50);
    positions[offset] += mix * (x + Math.sign(x) * towardSide * support - positions[offset]);
    positions[offset + 1] += mix * (y + towardTop * support - positions[offset + 1]);
    positions[offset + 2] += mix * (z + (projection - peak) * support - positions[offset + 2]);
  }
}

function expandChestLobes(positions, base, extent, amount) {
  const smooth = THREE.MathUtils.smoothstep;
  const height = extent.max.y - extent.min.y;
  for (let offset = 0; offset < positions.length; offset += 3) {
    const x = positions[offset];
    const lateral = Math.abs(x);
    const relativeHeight = (positions[offset + 1] - extent.min.y) / height;
    const relief = positions[offset + 2] - base[offset + 2];
    // Grow the existing lobe from its relief and feather the extension out before the rib cage and sternum.
    const local = smooth(relief, .10, .59) * smooth(lateral, .18, .53)
      * smooth(relativeHeight, .674, .711) * (1 - smooth(relativeHeight, .775, .824));
    const weight = amount * local;
    if (!weight) continue;
    const towardEdge = THREE.MathUtils.clamp((lateral - .93) / .95, -.45, .85);
    const lower = 1 - smooth(relativeHeight, .716, .754);
    const upper = smooth(relativeHeight, .727, .768);
    const projection = .60 * (.62 + .38 * smooth(relief, .29, 1.04));
    positions[offset] += Math.sign(x) * (.13 + .36 * towardEdge) * weight;
    positions[offset + 1] += (-.26 * lower + .11 * upper) * weight;
    positions[offset + 2] += projection * weight;
  }
}

function buildChestSkin(shape, indices, weights, parentIndex, bones, visible) {
  if (!shape.chestSurface.length) return null;
  const eligible = [];
  const influence = new Float32Array(weights.length / 4);
  for (const { offset, apex, weight, samples } of shape.chestSurface) {
    const vertex = offset / 3;
    const first = vertex * 4;
    let parent = -1;
    let unused = -1;
    for (let slot = first; slot < first + 4; slot++) {
      if (weights[slot] === 0) unused = slot;
      else if (indices[slot] === parentIndex) parent = slot;
    }
    const side = shape.neutral[offset] > 0 ? 'left' : 'right';
    if (parent < 0 || unused < 0 || !apex) continue;
    influence[vertex] = .83 * apex * weight * weights[parent];
    eligible.push({ vertex, parent, unused, side, samples });
  }
  if (!eligible.length) return null;

  // Leave four-influence vertices intact. Ease their neighbors toward zero across the boundary.
  const blend = new Float32Array(eligible.length);
  for (let pass = 0; pass < 3; pass++) {
    for (const [index, { vertex, samples }] of eligible.entries()) {
      let average = 0;
      for (const { start, weight } of samples) average += influence[start / 3] * weight;
      blend[index] = Math.min(influence[vertex], THREE.MathUtils.lerp(influence[vertex], average, .48));
    }
    for (const [index, { vertex }] of eligible.entries()) influence[vertex] = blend[index];
  }

  const skinIndices = indices.slice();
  const skinWeights = weights.slice();
  const anchors = { left: [], right: [] };
  for (const { vertex, parent, unused, side } of eligible) {
    const weight = Math.min(influence[vertex], weights[parent]);
    if (weight < 1e-7) continue;
    skinIndices[unused] = bones.length + Number(side === 'right');
    skinWeights[unused] = weight;
    skinWeights[parent] -= weight;
    anchors[side].push([vertex, weight]);
  }
  keepChestWithTorso(shape, skinIndices, skinWeights, parentIndex, bones, visible);
  return { skinIndices, skinWeights, anchors };
}

function keepChestWithTorso(shape, indices, weights, chestIndex, bones, visible) {
  const shoulderBones = new Set(bones.flatMap(([name], index) => /^(clavicle|upperarm)_[lr]$/u.test(name) ? [index] : []));
  const { min, max } = bounds(shape.neutral, visible);
  const height = max.y - min.y;
  const smooth = THREE.MathUtils.smoothstep;
  for (const { offset } of shape.chestSurface) {
    const lateral = Math.abs(shape.neutral[offset]);
    const y = (shape.neutral[offset + 1] - min.y) / height;
    const front = shape.neutral[offset + 2];
    // The breast lobe is carried by the thorax; feather back into normal shoulder skinning at the axilla.
    const amount = .87 * smooth(front, .51, .98) * smooth(lateral, .25, .54) * (1 - smooth(lateral, 1.40, 1.94))
      * smooth(y, .687, .719) * (1 - smooth(y, .785, .821));
    if (!amount) continue;
    const start = offset / 3 * 4;
    let chestSlot = -1;
    for (let slot = start; slot < start + 4; slot++) {
      if (indices[slot] === chestIndex && weights[slot] > 0) chestSlot = slot;
    }
    if (chestSlot < 0) continue;
    for (let slot = start; slot < start + 4; slot++) {
      if (!shoulderBones.has(indices[slot])) continue;
      const moved = weights[slot] * amount;
      weights[slot] -= moved;
      weights[chestSlot] += moved;
    }
  }
}

function addSoftBones(allBones, data) {
  if (!data.chestSkin) return [];
  return Object.entries(chestBoneNames).map(([side, name]) => {
    const bone = new THREE.Bone();
    bone.name = name;
    allBones.get(chestBoneParent).add(bone);
    allBones.set(name, bone);
    return { side, bone, rest: new THREE.Vector3(), shift: new THREE.Vector3() };
  });
}

function skinAttributes({ skinIndices, skinWeights }) {
  return { skinIndex: new THREE.BufferAttribute(skinIndices, 4), skinWeight: new THREE.BufferAttribute(skinWeights, 4) };
}

function chestPatchMask(x, height, z) {
  const smooth = THREE.MathUtils.smoothstep;
  return smooth(z, .40, .94) * (1 - smooth(Math.abs(x), 1.68, 2.18))
    * smooth(height, .644, .673) * (1 - smooth(height, .808, .831));
}

export function buildChestPatch(neutral, sourceFaces, sourceVisible) {
  const extent = bounds(neutral, sourceVisible);
  const heightMin = extent.min.y;
  const heightSpan = extent.max.y - heightMin;
  const sourceVertexCount = neutral.length / 3;
  const edgeKey = (a, b) => Math.min(a, b) * sourceVertexCount + Math.max(a, b);
  const edgeMap = new Map();
  const vertices = [];
  const selectedFaces = new Set();
  const selectedVertices = new Set();
  const mask = (x, y, z) => chestPatchMask(x, (y - heightMin) / heightSpan, z);
  const point = (id, axis) => neutral[id * 3 + axis];

  function mark(a, b) {
    const key = edgeKey(a, b);
    const edge = edgeMap.get(key);
    if (edge) {
      edge.boundary = false;
      return;
    }
    const next = { index: sourceVertexCount + vertices.length, a, b, boundary: true };
    vertices.push(next);
    edgeMap.set(key, next);
  }

  for (let face = 0; face < sourceFaces.length; face += 3) {
    const a = sourceFaces[face], b = sourceFaces[face + 1], c = sourceFaces[face + 2];
    // Preserve the lower rib cage, including every edge crossing into it.
    if (Math.min(point(a, 1), point(b, 1), point(c, 1)) < heightMin + .668 * heightSpan) continue;
    const center = [0, 1, 2].map(axis => (point(a, axis) + point(b, axis) + point(c, axis)) / 3);
    if (mask(...center) <= .14) continue;
    selectedFaces.add(face / 3);
    selectedVertices.add(a).add(b).add(c);
    mark(a, b);
    mark(b, c);
    mark(c, a);
  }

  const vertexCount = sourceVertexCount + vertices.length;
  const Index = vertexCount > 0x10000 ? Uint32Array : Uint16Array;
  const triangles = [];
  const faceOffsets = new Uint32Array(sourceFaces.length / 3 + 1);
  const edgeIndex = (a, b) => edgeMap.get(edgeKey(a, b))?.index ?? -1;
  for (let face = 0; face < sourceFaces.length; face += 3) {
    const a = sourceFaces[face], b = sourceFaces[face + 1], c = sourceFaces[face + 2];
    const ab = edgeIndex(a, b), bc = edgeIndex(b, c), ca = edgeIndex(c, a);
    const splitEdges = Number(ab >= 0) + 2 * Number(bc >= 0) + 4 * Number(ca >= 0);
    faceOffsets[face / 3] = triangles.length;
    // The neighboring original triangles share the same midpoint index at each split edge.
    switch (splitEdges) {
      case 0: triangles.push(a, b, c); break;
      case 1: triangles.push(a, ab, c, ab, b, c); break;
      case 2: triangles.push(b, bc, a, bc, c, a); break;
      case 3: triangles.push(a, ab, bc, ab, b, bc, a, bc, c); break;
      case 4: triangles.push(c, ca, b, ca, a, b); break;
      case 5: triangles.push(c, ca, ab, ca, a, ab, c, ab, b); break;
      case 6: triangles.push(b, bc, ca, bc, c, ca, b, ca, a); break;
      case 7: triangles.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca); break;
    }
  }
  faceOffsets[faceOffsets.length - 1] = triangles.length;

  const visible = new Index(sourceVisible.length + vertices.length);
  visible.set(sourceVisible);
  for (const [offset, { index }] of vertices.entries()) visible[sourceVisible.length + offset] = index;
  const featureVertices = Index.from([...selectedVertices, ...vertices.map(({ index }) => index)]);
  const restPositions = new Float32Array(vertexCount * 3);
  const patch = { faces: Index.from(triangles), faceOffsets, visible, featureVertices, vertices, restPositions, vertexCount,
    sourceVertexCount, selectedFaces, heightMin, heightSpan };
  writeChestPatchPositions(patch, neutral, restPositions);
  return patch;
}

export function writeChestPatchPositions(patch, source, destination) {
  if (source !== destination) destination.set(source);
  for (const { index, a, b } of patch.vertices) {
    for (let axis = 0; axis < 3; axis++) {
      destination[index * 3 + axis] = .5 * (source[a * 3 + axis] + source[b * 3 + axis]);
    }
  }
}

export function writeChestPatchSkin(patch, { skinIndices, skinWeights }) {
  const jointIndices = new Uint16Array(patch.vertexCount * 4);
  const jointWeights = new Float32Array(patch.vertexCount * 4);
  jointIndices.set(skinIndices);
  jointWeights.set(skinWeights);
  const influences = new Map();
  function add(vertex) {
    for (let slot = vertex * 4; slot < vertex * 4 + 4; slot++) {
      if (skinWeights[slot] <= 0) continue;
      const id = skinIndices[slot];
      influences.set(id, (influences.get(id) ?? 0) + .5 * skinWeights[slot]);
    }
  }
  for (const { index, a, b } of patch.vertices) {
    influences.clear();
    add(a);
    add(b);
    const strongest = [...influences].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4);
    const total = strongest.reduce((sum, [, value]) => sum + value, 0);
    for (const [slot, [id, value]] of strongest.entries()) {
      jointIndices[index * 4 + slot] = id;
      jointWeights[index * 4 + slot] = value / total;
    }
  }
  return { skinIndices: jointIndices, skinWeights: jointWeights };
}

function addMaleMuscleTargets(positions, shape, body, weight) {
  if (body.sex !== 'male') return;
  addMorph(positions, shape.muscleDetail?.abs?.[1], body.absDefinition * .55);
  if (!body.muscleDefinition) return;
  const authored = muscleGroups.filter(key => shape.muscleDetail?.[key]?.[1]);
  if (authored.length) {
    for (const key of authored) addMorph(positions, shape.muscleDetail[key][1], body.muscleDefinition * .85);
  } else {
    // Earlier assets have the combined MakeHuman weight–muscle targets only.
    for (const [index, name] of names.entries()) {
      const amount = .66 * body.muscleDefinition * weight[index];
      addMorph(positions, shape.weightMuscle[`max/${name}`], amount);
      addMorph(positions, shape.weightMuscle[`average/${name}`], -amount);
    }
  }
}

function abdominalDefinition(absoluteX, relativeY, z, strength) {
  if (!strength || absoluteX >= 1.26 || relativeY <= .51 || relativeY >= .706 || z <= .24) return 0;
  const front = THREE.MathUtils.smoothstep(z, .24, .73);
  const boundary = (1 - THREE.MathUtils.smoothstep(absoluteX, .83, 1.26))
    * (1 - THREE.MathUtils.smoothstep(Math.abs(relativeY - .608), .082, .098));
  const lateral = band(absoluteX, .43, .31);
  const pads = band(relativeY, .554, .015) + band(relativeY, .606, .017) + band(relativeY, .658, .016);
  const creases = band(relativeY, .579, .007) + band(relativeY, .632, .007);
  const centerLine = band(absoluteX, 0, .17);
  return strength * front * boundary * (lateral * (.15 * pads - .047 * creases) - .045 * centerLine);
}

function legAnchors(bones, skinIndices, skinWeights) {
  const groups = new Map(bones.map(([name, , head]) => [name, head]));
  const hips = [...groups.get('thigh_l'), ...groups.get('thigh_r')];
  const ankles = [...groups.get('foot_l'), ...groups.get('foot_r')];
  const isArm = bones.map(([name]) => /^(clavicle|upperarm|lowerarm|hand|thumb|index|middle|ring|pinky)_/.test(name));
  const arms = new Float32Array(skinWeights.length / 4);
  for (let slot = 0; slot < skinWeights.length; slot++) {
    if (isArm[skinIndices[slot]]) arms[Math.floor(slot / 4)] += skinWeights[slot];
  }
  for (const [index, [, , head, tail]] of bones.entries()) {
    if (isArm[index]) for (const vertex of [...head, ...tail]) arms[vertex] = 1;
  }
  return { hips, ankles, arms };
}

function changeLegLength(positions, { hips, ankles, arms }, ratio) {
  const averageY = indices => indices.reduce((sum, index) => sum + positions[index * 3 + 1], 0) / indices.length;
  const lower = averageY(ankles);
  const span = averageY(hips) - lower;
  const displacement = (ratio - 1) * span;
  const feather = .08;
  // Keep the soles fixed and taper the change in length at the ankle and the hip.
  for (let vertex = 0; vertex < arms.length; vertex++) {
    const offset = vertex * 3 + 1;
    const phase = THREE.MathUtils.clamp((positions[offset] - lower) / span, 0, 1);
    let amount = (phase - feather / 2) / (1 - feather);
    if (phase < feather) amount = phase ** 2 / (2 * feather * (1 - feather));
    if (phase > 1 - feather) amount = 1 - (1 - phase) ** 2 / (2 * feather * (1 - feather));
    positions[offset] += displacement * THREE.MathUtils.lerp(amount, 1, arms[vertex]);
  }
}

function fitChest(positions, chestBase, shape, body, visible) {
  const smooth = THREE.MathUtils.smoothstep;
  const broad = smooth(body.chest, 2, 2.92);
  const refined = chestFormWeight(body);
  addChestTargets(positions, shape, body);
  const extent = bounds(positions, visible);
  addChestContour(positions, shape, body, extent);
  smoothChest(positions, shape.chestSurface, body);
  if (refined) {
    refineChestForm(positions, chestBase, body, extent, refined);
    smoothLowerChest(positions, shape.chestSurface, .42 * refined, 3);
  }
  if (broad) {
    broadChestVolume(positions, chestBase, body, extent, broad);
    smoothLowerChest(positions, shape.chestSurface, .48 * broad, 4);
    // The expanding volume passes through a lifted ridge before the broad profile takes over.
    const roundedRidge = smooth(body.chest, 2, 2.10) * (1 - smooth(body.chest, 2.34, 2.65))
      * smooth(body.chestRoundness, .33, 1.10);
    if (roundedRidge) softenChestPeak(positions, shape.chestSurface, roundedRidge, .44, .045);
  }
  const roundedAuthor = smooth(body.chest, .89, 1.36) * (1 - smooth(body.chest, 2.37, 2.70))
    * (1 - smooth(body.chestLift, 1.24, 1.90));
  if (roundedAuthor) {
    // Work along existing edges here so the lobe footprint and the underbust recess survive.
    smoothLowerChest(positions, shape.chestSurface, .62 * roundedAuthor, 7);
    softenChestPeak(positions, shape.chestSurface, roundedAuthor, .40, .055);
  }
  if (body.chest > 4) {
    const extra = body.chest - 4;
    expandChestLobes(positions, chestBase, extent, -Math.expm1(-.68 * extra * extra));
  }
  return extent;
}

function lowerRibSurface(shape, visible) {
  const standard = shape.neutral.slice();
  addMorph(standard, shape.weightMuscle['average/average'], 1);
  const naturalContour = standard.slice();
  fitChest(naturalContour, standard, shape, defaults, visible);
  const { min, max } = bounds(shape.neutral, visible);
  const height = max.y - min.y;
  const ribEdge = .664;
  const lobeEdge = .720;
  const underbustEdge = .732;
  const smooth = THREE.MathUtils.smoothstep;
  const surface = [];
  for (const vertex of visible) {
    const offset = vertex * 3;
    const relativeHeight = (shape.neutral[offset + 1] - min.y) / height;
    if (relativeHeight >= underbustEdge) continue;
    const heightPhase = THREE.MathUtils.clamp(THREE.MathUtils.inverseLerp(ribEdge, lobeEdge, relativeHeight), 0, 1);
    const weight = 1 - (1 - heightPhase) ** 2.5;
    const lateral = Math.abs(shape.neutral[offset]);
    const front = smooth(shape.neutral[offset + 2], .52, .95);
    const lobe = smooth(lateral, .23, .57) * (1 - smooth(lateral, 1.35, 1.91));
    const underbust = (weight - smooth(relativeHeight, .675, underbustEdge)) * front * lobe;
    const contour = [0, 1, 2].map(axis => naturalContour[offset + axis] - standard[offset + axis]);
    surface.push({ offset, weight, underbust, contour });
  }
  return surface;
}

function keepLowerRibContour(positions, chestBase, surface, body) {
  // Preserve the standard underbust contour on the current body. The feather
  // begins on the rest mesh so posing, volume and height cannot move its boundary.
  const smooth = THREE.MathUtils.smoothstep;
  const support = .92 * smooth(body.chest, 2.20, 2.61) * (1 - .40 * smooth(body.chestLift, 1.04, 1.82));
  for (const { offset, weight, underbust, contour } of surface) {
    // Extend the anchor only in depth so lift and the lobe footprint still come from the chest form.
    const depthBlend = weight - support * underbust;
    for (let axis = 0; axis < 3; axis++) {
      const blend = axis === 2 ? depthBlend : weight;
      if (blend === 1) continue;
      const index = offset + axis;
      const anchored = chestBase[index] + contour[axis];
      positions[index] = THREE.MathUtils.lerp(anchored, positions[index], blend);
    }
  }
}

function chestWall(patch, reference, section) {
  const rest = patch.restPositions;
  let total = 0, sumX = 0, sumXX = 0, sumZ = 0, sumXZ = 0;
  let rawHeight = 0, modelHeight = 0, rawWidth = 0, modelWidth = 0;
  for (const vertex of patch.visible) {
    const offset = vertex * 3;
    const y = (rest[offset + 1] - patch.heightMin) / patch.heightSpan;
    const x = Math.abs(rest[offset]);
    const z = rest[offset + 2];
    if (Math.abs(y - section) > .017 || x < .24 || x > 1.62 || z < .52) continue;
    const weight = band(y, section, .009) * THREE.MathUtils.smoothstep(z, .52, .92);
    const radial = x * x;
    const depth = reference[offset + 2];
    total += weight;
    sumX += weight * radial;
    sumXX += weight * radial * radial;
    sumZ += weight * depth;
    sumXZ += weight * radial * depth;
    rawHeight += weight * y;
    modelHeight += weight * reference[offset + 1];
    rawWidth += weight * x;
    modelWidth += weight * Math.abs(reference[offset]);
  }
  const curvature = (total * sumXZ - sumX * sumZ) / (total * sumXX - sumX * sumX);
  return { center: (sumZ - curvature * sumX) / total, curvature, rawY: rawHeight / total,
    modelY: modelHeight / total, horizontalScale: modelWidth / rawWidth };
}

function chestProjectionLimits(patch, positions) {
  const limits = new Float32Array(patch.vertices.length).fill(Infinity);
  const facing = new Float32Array(patch.vertexCount).fill(1);
  for (const face of patch.selectedFaces) {
    for (let start = patch.faceOffsets[face]; start < patch.faceOffsets[face + 1]; start += 3) {
      const a = patch.faces[start] * 3, b = patch.faces[start + 1] * 3, c = patch.faces[start + 2] * 3;
      const abX = positions[b] - positions[a], abY = positions[b + 1] - positions[a + 1];
      const acX = positions[c] - positions[a], acY = positions[c + 1] - positions[a + 1];
      const abZ = positions[b + 2] - positions[a + 2], acZ = positions[c + 2] - positions[a + 2];
      const front = abX * acY - abY * acX;
      const area = Math.hypot(front, abY * acZ - abZ * acY, abZ * acX - abX * acZ);
      const projection = area > 0 ? THREE.MathUtils.smoothstep(front / area, .11, .58) : 0;
      const longest = Math.max(Math.hypot(abX, abY), Math.hypot(acX, acY), Math.hypot(acX - abX, acY - abY));
      // A narrow projected triangle cannot represent as much curvature as a wide one.
      const deviation = longest > 0 ? .24 * Math.abs(front) / longest : 0;
      for (let corner = start; corner < start + 3; corner++) {
        const vertex = patch.faces[corner];
        const midpoint = vertex - patch.sourceVertexCount;
        facing[vertex] = Math.min(facing[vertex], projection);
        if (midpoint >= 0) limits[midpoint] = Math.min(limits[midpoint], deviation);
      }
    }
  }
  return { facing, limits };
}

function limitChestMidpointCurvature(patch, positions, limits) {
  for (const { index, a, b, boundary } of patch.vertices) {
    const offset = index * 3 + 2;
    const linearDepth = (positions[a * 3 + 2] + positions[b * 3 + 2]) * .5;
    const limit = boundary ? 0 : limits[index - patch.sourceVertexCount];
    positions[offset] = linearDepth + THREE.MathUtils.clamp(positions[offset] - linearDepth, -limit, limit);
  }
}

function shapeDenseChestPatch(patch, positions, reference, body) {
  const smooth = THREE.MathUtils.smoothstep;
  const strength = smooth(body.chest, 2.18, 2.60) * (1 - smooth(body.chestLift, 1.10, 1.95));
  if (!strength) return;
  const lowerWall = chestWall(patch, reference, .655);
  const upperWall = chestWall(patch, reference, .805);
  if (![lowerWall.center, lowerWall.curvature, upperWall.center, upperWall.curvature].every(Number.isFinite)) return;
  const verticalScale = (upperWall.modelY - lowerWall.modelY) / (upperWall.rawY - lowerWall.rawY);
  const horizontalScale = (lowerWall.horizontalScale + upperWall.horizontalScale) * .5;
  if (!(verticalScale > 0 && horizontalScale > 0)) return;
  const detail = value => 2 * THREE.MathUtils.clamp(value, 0, 1) - 1 + softTail(value, 0, 1, .42, .47);
  const size = -Math.expm1(-Math.max(0, body.chest - 2.18) / 1.45);
  const expanded = -Math.expm1(-Math.max(0, body.chest - 4) / 1.10);
  const roundness = detail(body.chestRoundness);
  const inward = detail(body.chestInward);
  const lift = detail(body.chestLift);
  const centerX = .94 - .17 * inward;
  const centerY = .737 + .007 * lift;
  const radiusX = .68 + .15 * size + .16 * expanded + .060 * roundness;
  const radiusUp = .047 + .010 * size + .012 * expanded + .023 * roundness;
  const radiusDown = .048 + .005 * size + .012 * expanded + .004 * roundness;
  const rest = patch.restPositions;
  const projectionLimits = chestProjectionLimits(patch, positions);
  let projection = -Infinity;
  for (const vertex of patch.featureVertices) {
    if (vertex >= patch.sourceVertexCount) continue;
    const offset = vertex * 3;
    const x = Math.abs(rest[offset]);
    const y = (rest[offset + 1] - patch.heightMin) / patch.heightSpan;
    if (x > .46 && x < 1.63 && y > .697 && y < .782 && rest[offset + 2] > .86) {
      projection = Math.max(projection, positions[offset + 2]);
    }
  }
  if (!Number.isFinite(projection)) return;
  // Retain the selected volume's projection while placing its crest independently of rib-wall slope.
  projection += .008 * body.height * smooth(body.chestRoundness, 1.05, 1.76);
  for (const vertex of patch.featureVertices) {
    const offset = vertex * 3;
    const restX = Math.abs(rest[offset]);
    const restY = (rest[offset + 1] - patch.heightMin) / patch.heightSpan;
    const edge = smooth(restX, .21, .49) * (1 - smooth(restX, 1.60, 1.93))
      * smooth(restY, .664, .695) * (1 - smooth(restY, .756, .816)) * smooth(rest[offset + 2], .52, .92);
    if (!edge) continue;

    const x = Math.abs(positions[offset]) / horizontalScale;
    const y = lowerWall.rawY + (positions[offset + 1] - lowerWall.modelY) / verticalScale;
    const along = (x - centerX) / (x < centerX ? Math.min(radiusX, centerX - .24) : radiusX);
    const across = (y - centerY) / (y < centerY ? radiusDown : radiusUp);
    const radius = Math.hypot(along, across) / 1.23;
    // The crown is convex around the crest. A zero-slope skirt meets the measured torso wall.
    const lowerSkirt = .55 + .45 * smooth(across, -1.01, -.61);
    const dome = Math.max(0, 1 - radius * radius) ** 1.38 * lowerSkirt;
    const phase = THREE.MathUtils.clamp((y - .655) / .150, 0, 1);
    const estimatedWall = THREE.MathUtils.lerp(lowerWall.center + lowerWall.curvature * x * x,
      upperWall.center + upperWall.curvature * x * x, phase);
    const rim = smooth(radius, .52, 1.12);
    const wall = THREE.MathUtils.lerp(estimatedWall, reference[offset + 2], rim);
    // The flank turns out of the front projection. Keep its native depth where this graph would fold it.
    const crown = smooth(rest[offset + 2], 1.11, 1.27) * (1 - smooth(radius, .67, .95));
    const blend = strength * edge * Math.max(projectionLimits.facing[vertex], crown);
    // Sample a single smooth depth at each physical body coordinate without redirecting the skin grid in-plane.
    positions[offset + 2] = THREE.MathUtils.lerp(positions[offset + 2], THREE.MathUtils.lerp(wall, projection, dome), blend);
  }
  limitChestMidpointCurvature(patch, positions, projectionLimits.limits);
}

function fitBody(data, body, positions, chestReference) {
  const shape = data.body[body.sex];
  positions.set(shape.neutral);
  const muscle = blendFactors(body.muscle);
  const weight = blendFactors(body.weight);
  for (const [m, muscleName] of names.entries()) {
    for (const [w, weightName] of names.entries()) {
      addMorph(positions, shape.weightMuscle[`${muscleName}/${weightName}`], muscle[m] * weight[w]);
    }
  }
  const taller = body.height >= 1;
  addMorph(positions, shape.height[Number(taller)], .30 * Math.abs(body.height - 1) / heightMorphSpan);
  addMaleMuscleTargets(positions, shape, body, weight);

  const chestBase = body.sex === 'female' ? positions.slice() : null;
  const extent = chestBase ? fitChest(positions, chestBase, shape, body, data.visible) : bounds(positions, data.visible);
  if (chestBase) {
    keepLowerRibContour(positions, chestBase, data.lowerRibs, body);
  }
  fitBodyFrame(positions, data.legAnchors, shape, body, extent);
  if (chestReference && chestBase) {
    const nativeReference = chestReference.subarray(0, chestBase.length);
    nativeReference.set(chestBase);
    fitBodyFrame(nativeReference, data.legAnchors, shape, body, extent);
  }
}

function fitBodyFrame(positions, legAnchors, shape, body, extent) {
  const height = extent.max.y - extent.min.y;
  const scale = shape.adultHeight * body.height / height;
  const shoulders = body.shoulders - .5;
  const waist = body.waist - .5;
  const hips = body.hips - .5;
  const absStrength = body.sex === 'male' ? body.absDefinition : 0;
  for (let offset = 0; offset < positions.length; offset += 3) {
    const x = positions[offset];
    const z = positions[offset + 2];
    const relativeY = (positions[offset + 1] - extent.min.y) / height;
    const absoluteX = Math.abs(x);
    const nearTorso = 1 - THREE.MathUtils.smoothstep(absoluteX, 1.6, 3.5);
    const shoulderBand = band(relativeY, .83, .072) * (1 - THREE.MathUtils.smoothstep(Math.abs(x), 2.1, 4.5));
    const waistBand = band(relativeY, .62, .068) * nearTorso;
    const hipBand = band(relativeY, .52, .082) * nearTorso;
    // A small rest-shape inset stays on the central front abdomen, below the rib cage.
    const abdomen = .06 * (1 - THREE.MathUtils.smoothstep(Math.abs(relativeY - .604), .018, .052))
      * (1 - THREE.MathUtils.smoothstep(absoluteX, .40, 1.38)) * THREE.MathUtils.smoothstep(z, .18, .68);
    positions[offset] = x * scale * (1 + .31 * shoulders * shoulderBand
      + .29 * waist * waistBand + .33 * hips * hipBand);
    positions[offset + 1] = (positions[offset + 1] - extent.min.y) * scale;
    const abs = abdominalDefinition(absoluteX, relativeY, z, absStrength);
    positions[offset + 2] = (z - abdomen + abs) * scale * (1 + .25 * waist * waistBand + .20 * hips * hipBand);
  }
  if (body.legLength !== 1) changeLegLength(positions, legAnchors, body.legLength);
}

function band(y, center, width) {
  const relative = (y - center) / width;
  return Math.exp(-relative * relative);
}

function average(values, ids, point, sample) {
  point.set(0, 0, 0);
  for (const index of ids) point.add(sample.fromArray(values, index * 3));
  return point.multiplyScalar(1 / ids.length);
}

function calculateBindPose(definitions, allBones, positions) {
  const frames = new Map();
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const side = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const sample = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  for (const [name, parent, head, tail] of definitions) {
    average(positions, head, origin, sample);
    average(positions, tail, direction, sample).sub(origin);
    const tailLength = direction.length();
    if (tailLength < 1e-8) direction.set(0, 1, 0);
    else direction.divideScalar(tailLength);
    side.crossVectors(direction, Math.abs(direction.dot(forward)) < .98 ? forward : across).normalize();
    normal.crossVectors(side, direction);
    basis.makeBasis(side, direction, normal);
    const rotation = new THREE.Quaternion().setFromRotationMatrix(basis);
    frames.set(name, { origin: origin.clone(), rotation });
    const parentFrame = frames.get(parent);
    const joint = allBones.get(name);
    joint.userData.tailLength = tailLength;
    joint.position.copy(origin);
    joint.quaternion.copy(rotation);
    if (parentFrame) {
      const parentInverse = parentFrame.rotation.clone().invert();
      joint.position.sub(parentFrame.origin).applyQuaternion(parentInverse);
      joint.quaternion.premultiply(parentInverse);
    }
  }
  return frames;
}

function surfaceLandmarks(data, frames, positions, info) {
  const point = new THREE.Vector3();
  const sample = new THREE.Vector3();
  const toLocal = name => {
    const { origin, rotation } = frames.get(name);
    const inverse = rotation.clone().invert();
    return vertex => vertex.sub(origin).applyQuaternion(inverse);
  };
  const headLocal = toLocal('head');
  const headBounds = new THREE.Box3();
  for (const vertex of data.headSurface) {
    headBounds.expandByPoint(headLocal(point.fromArray(positions, vertex * 3)));
  }
  const localLandmarks = (mapping, convert) => Object.fromEntries(
    Object.entries(mapping).map(([key, ids]) => [key, convert(key, average(positions, ids, point, sample)).toArray()]),
  );
  const face = localLandmarks(data.landmarks.face, (_key, vertex) => headLocal(vertex));
  const center = headBounds.getCenter(point);
  info.headFrame = {
    center: [center.y, center.z],
    half: headBounds.getSize(sample).multiplyScalar(.5).toArray(),
    nose: face.nose,
  };
  info.faceLandmarks = face;
  info.footLandmarks = Object.fromEntries(['left', 'right'].map(side => {
    const foot = toLocal('foot_' + side[0]);
    const toes = toLocal('ball_' + side[0]);
    return [side, localLandmarks(data.landmarks[side], (key, vertex) => (key === 'heel' ? foot : toes)(vertex))];
  }));
}

function normalizedBody(previous, patch) {
  const body = { ...previous, ...patch };
  const finite = key => Number.isFinite(body[key]) ? body[key] : previous[key];
  const unit = (key, low, high) => THREE.MathUtils.clamp(finite(key), low, high);
  return {
    sex: body.sex === 'male' || body.sex === 'female' ? body.sex : previous.sex,
    height: unit('height', ...heightRange),
    legLength: unit('legLength', ...legLengthRange),
    ...Object.fromEntries(controls.map(key => [key, unit(key, 0, 1)])),
    ...Object.fromEntries(widthControls.map(key => [key, unit(key, ...torsoWidthRange)])),
    ...Object.fromEntries(advancedChestFields.map(key => [key, finite(key)])),
  };
}

export async function createHumanModel(rigDefinition, whiteMaterial) {
  assetPromise ??= loadAsset().catch(error => {
    assetPromise = undefined;
    throw error;
  });
  const data = await assetPromise;
  const root = new THREE.Group();
  root.name = 'Eagle parametric adult';
  const allBones = new Map();
  for (const [name, parent] of data.bones) {
    const bone = new THREE.Bone();
    bone.name = name;
    allBones.set(name, bone);
    (allBones.get(parent) || root).add(bone);
  }
  const softBones = addSoftBones(allBones, data);
  const boneNames = new Map([...allBones].map(([name, bone]) => [name.toLowerCase(), bone]));
  const bones = Object.fromEntries(rigDefinition.map(([id, , name]) => [id, boneNames.get(name.toLowerCase())]));
  if (Object.values(bones).some(bone => !bone)) throw new Error('成人白模缺少所需骨骼。');

  const rest = Object.fromEntries(Object.keys(bones).map(id => [id, new THREE.Quaternion()]));
  const poses = Object.fromEntries(Object.keys(bones).map(id => [id, new THREE.Quaternion()]));
  const geometry = new THREE.BufferGeometry();
  const dynamicAttribute = length => new THREE.BufferAttribute(new Float32Array(length), 3).setUsage(THREE.DynamicDrawUsage);
  const positions = dynamicAttribute(data.body.female.neutral.length);
  const { chestPatch } = data;
  const femaleSkin = data.chestSkin || data;
  const femalePositions = chestPatch ? dynamicAttribute(chestPatch.vertexCount * 3) : positions;
  const chestReference = chestPatch && new Float32Array(femalePositions.array.length);
  const ordinaryIndex = new THREE.BufferAttribute(data.faces, 1);
  const geometryProfiles = {
    male: { position: positions, normal: dynamicAttribute(positions.array.length), ...skinAttributes(data),
      index: ordinaryIndex, visible: data.visible },
    female: { position: femalePositions, normal: dynamicAttribute(femalePositions.array.length),
      ...skinAttributes(chestPatch ? writeChestPatchSkin(chestPatch, femaleSkin) : femaleSkin),
      index: chestPatch ? new THREE.BufferAttribute(chestPatch.faces, 1) : ordinaryIndex,
      visible: chestPatch?.visible ?? data.visible },
  };
  const mesh = new THREE.SkinnedMesh(geometry, whiteMaterial);
  mesh.name = 'MakeHuman adult mesh';
  mesh.frustumCulled = false;
  root.add(mesh);
  const skeleton = new THREE.Skeleton([...allBones.values()]);
  const chestAxes = new THREE.Quaternion();
  const delta = new THREE.Vector3();
  let currentBody;

  function bindSoftBones(frames, surface) {
    if (!softBones.length) return;
    const { origin, rotation } = frames.get(chestBoneParent);
    chestAxes.copy(rotation).invert();
    for (const { side, bone, rest } of softBones) {
      rest.set(0, 0, 0);
      let total = 0;
      for (const [vertex, weight] of data.chestSkin.anchors[side]) {
        rest.addScaledVector(delta.fromBufferAttribute(surface, vertex), weight);
        total += weight;
      }
      if (total) {
        rest.multiplyScalar(1 / total);
        rest.z -= .018;
        rest.sub(origin).applyQuaternion(chestAxes);
      }
      bone.position.copy(rest);
    }
  }

  function placeSoftBone({ bone, rest, shift }) {
    bone.position.copy(rest).add(delta.copy(shift).applyQuaternion(chestAxes));
  }

  function chestOffsetAtWorld(side, point) {
    const { bone, rest } = softBones.find(joint => joint.side === side);
    // Offsets use the unposed body's axes; both scale and the posed chest frame matter.
    return bone.parent.worldToLocal(point.clone()).sub(rest)
      .applyQuaternion(chestAxes.clone().invert()).clampLength(0, maxChestOffset).toArray();
  }

  function setChestArticulation(offsets = {}) {
    if (currentBody?.sex !== 'female') return;
    for (const joint of softBones) {
      const value = offsets?.[joint.side];
      const { shift, bone } = joint;
      shift.set(0, 0, 0);
      if (Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)) {
        shift.fromArray(value);
        const largest = Math.max(...value.map(Math.abs));
        if (largest > 1) shift.divideScalar(largest);
        shift.clampLength(0, maxChestOffset);
      }
      placeSoftBone(joint);
      bone.updateWorldMatrix(true, false);
    }
  }

  function setBody(patch) {
    const body = normalizedBody(currentBody || defaults, patch);
    const inactiveFields = body.sex === 'male' ? advancedChestFields : ['absDefinition', 'muscleDefinition'];
    if (currentBody && Object.keys(body).every(key => currentBody[key] === body[key] || inactiveFields.includes(key))) {
      currentBody = body;
      return { ...body };
    }

    const { index, visible, ...attributes } = geometryProfiles[body.sex];
    if (currentBody?.sex !== body.sex) {
      geometry.setIndex(index);
      for (const [name, attribute] of Object.entries(attributes)) geometry.setAttribute(name, attribute);
      for (const { shift } of softBones) shift.set(0, 0, 0);
    }

    for (const [id, bone] of Object.entries(bones)) poses[id].copy(rest[id]).invert().multiply(bone.quaternion);
    const rebuildChest = body.sex === 'female' && chestPatch;
    fitBody(data, body, positions.array, rebuildChest ? chestReference : undefined);
    if (rebuildChest) {
      writeChestPatchPositions(chestPatch, positions.array, attributes.position.array);
      writeChestPatchPositions(chestPatch, chestReference, chestReference);
      shapeDenseChestPatch(chestPatch, attributes.position.array, chestReference, body);
    }
    attributes.position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.boundingBox = bounds(attributes.position.array, visible);
    geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());

    const frames = calculateBindPose(data.bones, allBones, positions.array);
    bindSoftBones(frames, attributes.position);
    surfaceLandmarks(data, frames, positions.array, root.userData);
    // The inverse bind matrices must be calculated from the new shape at rest.
    root.updateWorldMatrix(true, true);
    skeleton.calculateInverses();
    mesh.bind(skeleton, mesh.matrixWorld);
    for (const [id, bone] of Object.entries(bones)) {
      rest[id].copy(bone.quaternion);
      bone.quaternion.multiply(poses[id]).normalize();
    }
    for (const joint of softBones) placeSoftBone(joint);
    root.updateMatrixWorld(true);
    currentBody = body;
    return { ...currentBody };
  }

  setBody(defaults);
  return { root, bones, rest, setBody, setChestArticulation, chestOffsetAtWorld, sourceInfo };
}
