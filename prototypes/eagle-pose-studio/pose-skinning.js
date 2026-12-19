import { Matrix4, Mesh, Vector3 } from './vendor/three.module.js';

const enabled = new WeakSet();
const cacheTag = 'eagle-volume-skinning-v1';
const blend = '0.8';

const functions = `
#ifdef USE_SKINNING
  // Rigid dual quaternion blending, Kavan et al. (ACM TOG 2008).
  struct EagleDualQuaternion {
    vec4 realPart;
    vec4 dualPart;
  };

  vec4 eagleDQMultiply(vec4 a, vec4 b) {
    return vec4(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz),
                a.w * b.w - dot(a.xyz, b.xyz));
  }

  vec4 eagleDQRotation(mat3 m) {
    float trace = m[0].x + m[1].y + m[2].z;
    vec4 q;
    if (trace > 0.0) {
      float s = 2.0 * sqrt(1.0 + trace);
      q = vec4((m[1].z - m[2].y) / s, (m[2].x - m[0].z) / s,
               (m[0].y - m[1].x) / s, s * 0.25);
    } else if (m[0].x > m[1].y && m[0].x > m[2].z) {
      float s = 2.0 * sqrt(1.0 + m[0].x - m[1].y - m[2].z);
      q = vec4(s * 0.25, (m[1].x + m[0].y) / s,
               (m[2].x + m[0].z) / s, (m[1].z - m[2].y) / s);
    } else if (m[1].y > m[2].z) {
      float s = 2.0 * sqrt(1.0 + m[1].y - m[0].x - m[2].z);
      q = vec4((m[1].x + m[0].y) / s, s * 0.25,
               (m[2].y + m[1].z) / s, (m[2].x - m[0].z) / s);
    } else {
      float s = 2.0 * sqrt(1.0 + m[2].z - m[0].x - m[1].y);
      q = vec4((m[2].x + m[0].z) / s, (m[2].y + m[1].z) / s,
               s * 0.25, (m[0].y - m[1].x) / s);
    }
    return normalize(q);
  }

  bool eagleDQRigid(mat3 m) {
    vec3 lengths = vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2]));
    vec3 crossTerms = vec3(dot(m[0], m[1]), dot(m[1], m[2]), dot(m[2], m[0]));
    return all(lessThan(abs(lengths - vec3(1.0)), vec3(0.005)))
      && all(lessThan(abs(crossTerms), vec3(0.005)))
      && dot(cross(m[0], m[1]), m[2]) > 0.99;
  }

  bool eagleDQBone(mat4 boneMatrix, float weight, out EagleDualQuaternion dq) {
    dq = EagleDualQuaternion(vec4(0.0, 0.0, 0.0, 1.0), vec4(0.0));
    if (weight <= 0.0) return true;

    // Convert the mesh-local transform after removing the attached root's scale.
    mat4 transform = bindMatrixInverse * boneMatrix * bindMatrix;
    mat3 rotation = mat3(transform);
    if (!eagleDQRigid(rotation)) return false;
    dq.realPart = eagleDQRotation(rotation);
    dq.dualPart = 0.5 * eagleDQMultiply(vec4(transform[3].xyz, 0.0), dq.realPart);
    return true;
  }

  float eagleDQWeight(vec4 q, vec4 anchor, float weight) {
    return dot(q, anchor) < 0.0 ? -weight : weight;
  }

  bool eagleDQBlend(mat4 bx, mat4 by, mat4 bz, mat4 bw, vec4 weights, out EagleDualQuaternion dq) {
    EagleDualQuaternion x;
    EagleDualQuaternion y;
    EagleDualQuaternion z;
    EagleDualQuaternion w;
    dq = EagleDualQuaternion(vec4(0.0, 0.0, 0.0, 1.0), vec4(0.0));
    if (!eagleDQBone(bx, weights.x, x) || !eagleDQBone(by, weights.y, y)
      || !eagleDQBone(bz, weights.z, z) || !eagleDQBone(bw, weights.w, w)) return false;

    vec4 anchor = x.realPart;
    float largest = weights.x;
    if (weights.y > largest) { anchor = y.realPart; largest = weights.y; }
    if (weights.z > largest) { anchor = z.realPart; largest = weights.z; }
    if (weights.w > largest) anchor = w.realPart;
    vec4 weight = vec4(eagleDQWeight(x.realPart, anchor, weights.x),
                       eagleDQWeight(y.realPart, anchor, weights.y),
                       eagleDQWeight(z.realPart, anchor, weights.z),
                       eagleDQWeight(w.realPart, anchor, weights.w));
    vec4 realSum = x.realPart * weight.x + y.realPart * weight.y
                 + z.realPart * weight.z + w.realPart * weight.w;
    vec4 dualSum = x.dualPart * weight.x + y.dualPart * weight.y
                 + z.dualPart * weight.z + w.dualPart * weight.w;
    float normSquared = dot(realSum, realSum);
    if (normSquared <= 1e-8) return false;
    float inverseNorm = inversesqrt(normSquared);
    dq.realPart = realSum * inverseNorm;
    dq.dualPart = dualSum * inverseNorm;
    dq.dualPart -= dq.realPart * dot(dq.realPart, dq.dualPart);
    return true;
  }

  vec3 eagleDQRotate(vec4 q, vec3 value) {
    return value + 2.0 * cross(q.xyz, cross(q.xyz, value) + q.w * value);
  }

  vec3 eagleDQApply(EagleDualQuaternion dq, vec3 value) {
    vec4 conjugate = vec4(-dq.realPart.xyz, dq.realPart.w);
    return eagleDQRotate(dq.realPart, value) + 2.0 * eagleDQMultiply(dq.dualPart, conjugate).xyz;
  }
#endif
`;

const skinBase = `
#include <skinbase_vertex>
#ifdef USE_SKINNING
  EagleDualQuaternion eagleDQ;
  bool eagleDQValid = eagleDQBlend(boneMatX, boneMatY, boneMatZ, boneMatW, skinWeight, eagleDQ);
#endif
`;

const skinNormal = `
#ifdef USE_SKINNING
  vec3 eagleRestNormal = objectNormal;
  #ifdef USE_TANGENT
    vec3 eagleRestTangent = objectTangent;
  #endif
#endif
#include <skinnormal_vertex>
#ifdef USE_SKINNING
  if (eagleDQValid) {
    objectNormal = mix(objectNormal, eagleDQRotate(eagleDQ.realPart, eagleRestNormal), ${blend});
    #ifdef USE_TANGENT
      objectTangent = mix(objectTangent, eagleDQRotate(eagleDQ.realPart, eagleRestTangent), ${blend});
    #endif
  }
#endif
`;

const skinPosition = `
#ifdef USE_SKINNING
  vec3 eagleRestPosition = transformed;
#endif
#include <skinning_vertex>
#ifdef USE_SKINNING
  if (eagleDQValid) transformed = mix(transformed, eagleDQApply(eagleDQ, eagleRestPosition), ${blend});
#endif
`;

const parametersChunk = '#include <skinning_pars_vertex>';
const baseChunk = '#include <skinbase_vertex>';
const positionChunk = '#include <skinning_vertex>';

/** Blend rigid joint transforms without changing the material's existing shading. */
export function enableVolumeSkinning(material) {
  if (enabled.has(material)) return material;
  const previousCompile = material.onBeforeCompile;
  const originalCompileKey = previousCompile?.toString() || '';
  const previousCacheKey = material.customProgramCacheKey;

  material.onBeforeCompile = function (shader, renderer) {
    previousCompile?.call(this, shader, renderer);
    const vertex = shader.vertexShader;
    if (![parametersChunk, baseChunk, positionChunk].every(chunk => vertex.includes(chunk))) return;

    shader.vertexShader = vertex
      .replace(parametersChunk, `${parametersChunk}\n${functions}`)
      .replace(baseChunk, skinBase)
      .replace('#include <skinnormal_vertex>', skinNormal)
      .replace(positionChunk, skinPosition);
  };
  material.customProgramCacheKey = function () {
    return `${previousCacheKey?.call(this) || ''}|${originalCompileKey}|${cacheTag}`;
  };
  enabled.add(material);
  material.needsUpdate = true;
  return material;
}

// Manual wrist IK keeps the hand's world orientation. Sample the posed torso
// once per drag and constrain that rigid hand, without modifying the mesh.
const torsoTopology = new WeakMap();

function torsoSkin(mesh) {
  if (torsoTopology.has(mesh)) return torsoTopology.get(mesh);
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const core = mesh.skeleton.bones.map(b => /^(pelvis$|spine_|chest_soft_|shoulder_center$)/.test(b.name));
  const weights = new Float32Array(skinWeight.count);
  const vertices = [], triangles = [];
  for (let i = 0; i < weights.length; ++i) {
    let weight = 0;
    for (let j = 0; j < skinWeight.itemSize; ++j) {
      if (core[skinIndex.getComponent(i, j)]) weight += skinWeight.getComponent(i, j);
    }
    // Fade out toward the arms and thighs. They should never repel their own hands.
    if (weight > .55) {
      vertices.push(i);
      weights[i] = Math.min(1, (weight - .55) / .35);
    }
  }
  const index = mesh.geometry.index.array;
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2];
    if (weights[a] && weights[b] && weights[c]) triangles.push(a, b, c);
  }
  const skin = { weights, vertices, triangles };
  torsoTopology.set(mesh, skin);
  return skin;
}

function sampleTorso(mesh, cell) {
  const { weights, vertices, triangles } = torsoSkin(mesh);
  const samples = new Array(weights.length), grid = new Map();
  const key = (x, y, z) => (x * 1024 + y) * 1024 + z;
  const bin = x => Math.floor(x / cell);
  for (const i of vertices) {
    const p = mesh.getVertexPosition(i, new Vector3()).applyMatrix4(mesh.matrixWorld);
    const id = key(bin(p.x), bin(p.y), bin(p.z));
    if (!grid.has(id)) grid.set(id, []);
    samples[i] = { p, n: new Vector3(), weight: weights[i] };
    grid.get(id).push(samples[i]);
  }
  // Area-weighted normals of the current morph and bind transforms, including
  // independent chest controls and any non-uniform body scaling.
  const ab = new Vector3(), ac = new Vector3();
  for (let i = 0; i < triangles.length; i += 3) {
    const a = samples[triangles[i]], b = samples[triangles[i + 1]], c = samples[triangles[i + 2]];
    const n = ab.subVectors(b.p, a.p).cross(ac.subVectors(c.p, a.p));
    a.n.add(n); b.n.add(n); c.n.add(n);
  }
  for (const i of vertices) samples[i].n.normalize();

  return point => {
    let best = cell * cell, nearest;
    const x = bin(point.x), y = bin(point.y), z = bin(point.z);
    for (let i = x - 1; i <= x + 1; ++i)
      for (let j = y - 1; j <= y + 1; ++j)
        for (let k = z - 1; k <= z + 1; ++k) {
          const bucket = grid.get(key(i, j, k));
          if (!bucket) continue;
          for (const sample of bucket) {
            const distance = point.distanceToSquared(sample.p);
            if (distance < best) { best = distance; nearest = sample; }
          }
        }
    return nearest;
  };
}

/** Optional near-surface wrist target correction for the modular adult rigs. */
export function createHandContact(root, wrist) {
  if (!wrist?.isBone || !/^hand_[lr]$/.test(wrist.name)) return null;
  let mesh;
  root.traverseVisible(part => {
    if (part.isSkinnedMesh && part.geometry.index && part.skeleton.bones.includes(wrist)
        && Object.hasOwn(part.morphTargetDictionary || {}, 'WaistWidth')) mesh = part;
  });
  const knuckle = wrist.getObjectByName('middle_01_' + wrist.name.slice(-1));
  if (!mesh || !knuckle) return null;
  root.updateMatrixWorld(true);
  const origin = wrist.getWorldPosition(new Vector3());
  const palm = knuckle.getWorldPosition(new Vector3()).sub(origin);
  const span = palm.length();
  if (!(span > 1e-5)) return null;
  const limit = span * .60;
  const nearest = sampleTorso(mesh, limit);
  const probes = [{ offset: new Vector3(), radius: span * .24 },
                  { offset: palm.multiplyScalar(.5), radius: span * .20 }];
  wrist.traverse(bone => {
    if (!bone.isBone || bone === wrist) return;
    const offset = bone.getWorldPosition(new Vector3()).sub(origin);
    probes.push({ offset, radius: span * (bone.name.includes('_01_') ? .13 : .09) });
    if (bone.userData.fingerTip) {
      const tip = bone.localToWorld(new Vector3().fromArray(bone.userData.fingerTip));
      probes.push({ offset: tip.sub(origin), radius: span * .025 });
    }
  });

  // Bound both the search radius and the displacement. Dragging a hand near
  // a cut edge of the torso mask must not project onto an infinite tangent plane.
  const point = new Vector3(), delta = new Vector3(), push = new Vector3();
  return target => {
    const requested = new Vector3().fromArray(target);
    const corrected = requested.clone();
    for (let pass = 0; pass < 3; ++pass) {
      let depth = 0;
      for (const { offset, radius } of probes) {
        point.copy(corrected).add(offset);
        const hit = nearest(point);
        if (!hit || !hit.n.lengthSq()) continue;
        delta.subVectors(point, hit.p);
        const gap = delta.dot(hit.n);
        if (delta.lengthSq() - gap * gap > (span * .23) ** 2) continue;
        const amount = (radius - gap) * hit.weight;
        if (amount > depth) { depth = amount; push.copy(hit.n); }
      }
      if (depth < span * .002) break;
      corrected.addScaledVector(push, depth);
      delta.subVectors(corrected, requested);
      if (delta.lengthSq() >= limit * limit) {
        corrected.copy(requested).add(delta.setLength(limit));
        break;
      }
    }
    return corrected.toArray();
  };
}

const floorMeshes = new WeakMap();

// Ignore orphaned vertices (including hidden garments). Cache the morphed,
// pre-skinning points, which need not be rebuilt for joint or root edits.
function floorSurface(mesh) {
  const { index, attributes: { position }, drawRange: { start, count } } = mesh.geometry;
  const signature = [position.version, index?.version, start, count, ...(mesh.morphTargetInfluences || [])].join(',');
  let surface = floorMeshes.get(mesh);
  if (surface?.signature === signature && surface.index === index && surface.position === position) return surface;
  const used = new Uint8Array(position.count);
  const end = Math.min(start + count, index?.count ?? position.count);
  for (let i = start; i < end; i++) used[index ? index.getX(i) : i] = 1;
  const xyz = new Float64Array(3 * position.count);
  const vertex = new Vector3();
  for (let i = 0; i < used.length; i++) {
    if (used[i]) Mesh.prototype.getVertexPosition.call(mesh, i, vertex).toArray(xyz, i * 3);
  }
  surface = { index, position, signature, used, xyz, heights: new Float64Array(position.count).fill(Infinity) };
  floorMeshes.set(mesh, surface);
  return surface;
}

// Compute only the world-space Y row of linear skinning per bone. This is the
// same posed surface as getVertexPosition, without multiplying matrices per vertex.
function surfaceHeights(mesh, { xyz, heights, used }) {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const world = mesh.matrixWorld.elements;
  const rows = mesh.isSkinnedMesh && mesh.skeleton.bones.map((bone, i) => {
    const matrix = new Matrix4().multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse)
      .multiply(bone.matrixWorld).multiply(mesh.skeleton.boneInverses[i]).multiply(mesh.bindMatrix);
    return matrix.elements;
  });
  let low = Infinity;
  for (let i = 0; i < used.length; i++) {
    if (!used[i]) continue;
    const x = xyz[i*3], y = xyz[i*3+1], z = xyz[i*3+2];
    let height = 0;
    if (rows) {
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i, k);
        if (!w) continue;
        const m = rows[skinIndex.getComponent(i, k)];
        height += w * (x * m[1] + y * m[5] + z * m[9] + m[13]);
      }
    } else height = x * world[1] + y * world[5] + z * world[9] + world[13];
    heights[i] = height;
    if (height < low) low = height;
  }
  return low;
}

/** Full-resolution floor height and nearby contact labels in world metres. */
export function posedFloor(root, markers) {
  const parts = [];
  let height = Infinity;
  root.traverseVisible(mesh => {
    if (!mesh.isMesh || !mesh.geometry.attributes.position || mesh.material?.visible === false) return;
    const surface = floorSurface(mesh);
    const low = surfaceHeights(mesh, surface);
    height = Math.min(height, low);
    parts.push({ mesh, low, heights: surface.heights });
  });
  if (!Number.isFinite(height)) return;
  const point = new Vector3();
  const gaps = new Map();
  for (const { mesh, low, heights } of parts) {
    if (low > height + .02) continue;
    for (let i = 0; i < heights.length; i++) {
      const gap = heights[i] - height;
      if (gap > .02) continue;
      mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
      let closest = Infinity, name;
      for (const marker of markers) {
        const distance = marker.point.distanceToSquared(point);
        if (distance < closest) { closest = distance; name = marker.name; }
      }
      if (name && gap < (gaps.get(name) ?? Infinity)) gaps.set(name, gap);
    }
  }
  const sorted = [...gaps].sort((a, b) => a[1] - b[1]);
  return { height, contacts: sorted.filter(([, gap]) => gap <= .005).map(([name]) => name),
    nearby: sorted.filter(([, gap]) => gap > .005).map(([name]) => name) };
}

// The modular meshes have a single lower-arm joint. Split its weight between
// successive twists, leaving the wrist pivot, fingers and editable rig intact.
// Run once in bind pose, after measuring arm morphs and before first render.
export function addForearmRoll(mesh, THREE) {
  const base = mesh?.skeleton;
  if (!base || base.bones.some(b => b.name.startsWith('eagle_roll_'))) return;
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  const steps = 5;
  if (!position || skinWeight?.itemSize !== 4 || skinIndex?.itemSize !== 4 ||
      skinWeight.normalized || skinIndex.normalized || base.bones.length + 2 * steps > 255) return;
  const bones = base.bones.slice(), inverses = base.boneInverses.slice();
  const drivers = new Map();
  for (const side of ['l','r']) {
    const index = base.bones.findIndex(b => b.name === 'lowerarm_' + side);
    const arm = bones[index], hand = arm?.children.find(b => b.name === 'hand_' + side);
    if (!hand || hand.position.lengthSq() < 1e-8) continue;
    const axis = hand.position.clone().normalize(), length = hand.position.length();
    const unbind = hand.quaternion.clone().invert(), delta = new THREE.Quaternion();
    const local = inverses[index].clone().multiply(mesh.bindMatrix);
    const ids = [index];
    for (let step = 1; step <= steps; step++) {
      const helper = new THREE.Bone();
      helper.name = 'eagle_roll_' + side + '_' + step;
      // Derive roll from the current wrist quaternion on every world update,
      // including IK, timeline playback, undo and loading an existing pose.
      helper.updateMatrix = function () {
        delta.copy(hand.quaternion).multiply(unbind).normalize();
        const dot = delta.x * axis.x + delta.y * axis.y + delta.z * axis.z;
        const angle = 2 * Math.atan2(dot * (delta.w < 0 ? -1 : 1), Math.abs(delta.w));
        this.quaternion.setFromAxisAngle(axis, angle * step / steps);
        THREE.Bone.prototype.updateMatrix.call(this);
      };
      arm.add(helper);
      ids.push(bones.length);
      bones.push(helper);
      // Same origin and bind as the forearm, even after changing leg length.
      inverses.push(inverses[index]);
    }
    drivers.set(index,{ axis, length, local, ids });
  }
  if (!drivers.size) return;
  const indices = skinIndex.clone(), weights = skinWeight.clone();
  const p = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    for (let k = 0; k < 4; k++) {
      const driver = drivers.get(skinIndex.getComponent(i,k));
      const w = skinWeight.getComponent(i,k);
      if (!driver || !w) continue;
      p.fromBufferAttribute(position,i).applyMatrix4(driver.local);
      const t = p.dot(driver.axis) / driver.length;
      const u = THREE.MathUtils.smoothstep(t, .1, .97) * steps;
      if (u <= 0) continue;
      const lo = Math.floor(u), mix = u - lo;
      let free = -1;
      for (let j = 0; j < 4 && mix; j++) if (skinWeight.getComponent(i,j) === 0) { free=j; break; }
      if (free < 0) {
        // Preserve all other influences on a fully weighted vertex.
        indices.setComponent(i,k,driver.ids[Math.round(u)]);
      } else {
        indices.setComponent(i,k,driver.ids[lo]);
        indices.setComponent(i,free,driver.ids[lo+1]);
        weights.setComponent(i,k,w*(1-mix));
        weights.setComponent(i,free,w*mix);
      }
      break;
    }
  }
  mesh.geometry.setAttribute('skinIndex',indices);
  mesh.geometry.setAttribute('skinWeight',weights);
  mesh.skeleton = new THREE.Skeleton(bones,inverses);
  mesh.skeleton.bones.slice(base.bones.length).forEach(b=>b.updateWorldMatrix(true,false));
}
