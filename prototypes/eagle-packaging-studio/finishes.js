import {texture} from './textures.js';
import {Color, Vector4} from '../eagle-pose-studio/vendor/three.module.js';

const modes = ['none', 'gold', 'silver', 'uv', 'raise', 'deboss', 'holo'];
const areas = ['brand', 'ink', 'full', 'mask'];

// Artwork.js centers a fixed plate on any label aspect ratio. The two
// intervals on each plate select titles, excluding graphics and fine print.
function titleBands(map, face, uploaded) {
  if (uploaded || !map.image) return new Vector4(0, .33, 0, 0);
  const bands = {
    front: [0, 304, 801, 890], back: [0, 246, 416, 481],
    side: [0, 205, 518, 704], top: [186, 360, 0, 0]
  };
  const w = face === 'side' ? 360 : 600, h = face === 'top' ? 360 : 986;
  const scale = Math.min(1 / h, map.image.width / map.image.height / w);
  return new Vector4(...bands[face].map(y => .5 + (y - h / 2) * scale));
}

const uniforms = `
uniform int printMode;
uniform int printArea;
uniform float printPower;
uniform vec4 printBands;
uniform vec3 paperColor;
uniform sampler2D printMask;

float printCoverage(vec2 uv) {
  if (printArea == 3) {
    vec4 sampleMask = texture2D(printMask, uv);
    return sampleMask.r * sampleMask.a;
  }
  if (printArea == 2) {
    // Pressing a full sheet still has a narrow bevel at its perimeter.
    vec2 b = min(uv, 1.0 - uv);
    return printMode == 4 || printMode == 5 ? smoothstep(0.0, .007, min(b.x,b.y)) : 1.0;
  }
  vec3 delta = abs(texture2D(map, uv).rgb - paperColor);
  float ink = smoothstep(.125, .40, max3(delta));
  if (printArea == 1) return ink;
  float y = 1.0 - uv.y;
  bool title = (y >= printBands.x && y <= printBands.y) || (y >= printBands.z && y <= printBands.w);
  return title ? ink : 0.0;
}
`;

// Central differences follow the actual projected label even on curved bottles.
// Use a minimum texel footprint so the relief stays rounded at high zoom.
const bevel = `
  float coverage = printCoverage(vMapUv);
  float strength = coverage * printPower;
  bool pressed = printMode == 4 || printMode == 5;
  vec3 flatN = normal;
  vec2 plateSize = vec2(textureSize(map, 0));
  vec2 stepX = dFdx(vMapUv), stepY = dFdy(vMapUv);
  stepX *= max(.93, 2.2 / max(.001,length(stepX * plateSize)));
  stepY *= max(.93, 2.2 / max(.001,length(stepY * plateSize)));
  float slopeX = printCoverage(vMapUv + stepX) - printCoverage(vMapUv - stepX);
  float slopeY = printCoverage(vMapUv + stepY) - printCoverage(vMapUv - stepY);
  float height = pressed ? (printMode == 5 ? -1.35 : 1.35) : .25;
  vec3 tangent = normalize(dFdx(-vViewPosition));
  vec3 bitangent = normalize(dFdy(-vViewPosition));
  normal = normalize(normal - height * strength * (slopeX * tangent + slopeY * bitangent));
  if (!pressed) roughnessFactor = mix(roughnessFactor, .21, strength);
`;

// A studio strip and a broad softbox reflected in the foil. The scene has
// no environment map. Both reflections follow the eye and the actual key.
const reflections = `
  vec3 key = normalize(vec3(.42, .65, .65));
  vec3 source = vec3(1.0);
  #if NUM_DIR_LIGHTS > 0
    key = directionalLights[0].direction;
    source = directionalLights[0].color * .45;
  #endif
  if (pressed) {
    float edge = dot(normal, key - flatN * dot(flatN, key));
    outgoingLight += max(edge, 0.0) * source * .54;
    outgoingLight *= 1.0 - .56 * max(-edge, 0.0);
  } else {
    vec3 ray = inverseTransformDirection(reflect(-geometryViewDir, normal), viewMatrix);
    vec3 lamp = inverseTransformDirection(key, viewMatrix);
    float t = dot(ray - lamp * .55, vec3(.72, .84, .36))
            + dot(vMapUv - .5, vec2(.25, .45));
    float strip = 1.0 - smoothstep(.025, .14, abs(sin(5.4*t)));
    float box = pow(.5 + .5*cos(10.8*t - 1.4), 3.0);
    float facing = max(0.0, dot(normal, key));
    float fresnel = pow(1.0 - saturate(dot(normal, geometryViewDir)), 3.0);
    vec3 sheen = source * ((.16 + .84*facing) * (.84*strip + .95*box) + .28*fresnel);
    vec3 result;
    if (printMode == 3) {
      result = outgoingLight * .74 + .32 * sheen + .027 * source;
    } else {
      vec3 foil = printMode == 1 ? vec3(1., .55, .095) : vec3(.78, .88, 1.);
      if (printMode == 6) foil = .63 + .37 * cos(19.0*t + vec3(0., 2.094, 4.189));
      result = foil * (.12 + .20 * facing + sheen) + .11 * source * strip;
    }
    outgoingLight = mix(outgoingLight, result, strength);
  }
`;

export function printFinish(material, o, face, invalidate) {
  const mode = modes.indexOf(o.craft), area = Math.max(0, areas.indexOf(o.cover));
  const power = Math.max(0, Math.min(1, (o.power ?? 80) / 100));
  if (mode <= 0 || !power || !material.map) return material;
  let mask = null;
  if (area === 3) {
    if (face !== 'front' || !/^data:image\/png;base64,/i.test(o.craftMask)) return material;
    mask = texture(o.craftMask, () => { if (mask) invalidate?.(); });
    mask.anisotropy = material.map.anisotropy;
    material.addEventListener('dispose', () => { mask?.dispose(); mask = null; });
  }
  const bands = titleBands(material.map, face, face === 'front' ? o.image : o.faces?.[face]);
  material.customProgramCacheKey = () => 'eagle-print-v1';
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {
      printMode: {value:mode}, printArea: {value:area}, printPower: {value:power},
      printBands: {value:bands}, paperColor: {value:new Color(o.paper ?? '#f6edd9')},
      printMask: {value:mask}
    });
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', uniforms + '\nvoid main() {')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + bevel)
      .replace('#include <opaque_fragment>', reflections + '\n#include <opaque_fragment>');
  };
  material.needsUpdate = true;
  return material;
}
