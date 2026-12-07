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
