const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (value) => Math.hypot(...value);
const add = (a, b) => a.map((value, index) => value + b[index]);
const subtract = (a, b) => a.map((value, index) => value - b[index]);
const scale = (vector, ratio) => vector.map(value => value * ratio);
const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const triple = (value) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

function direction(vector) {
  const magnitude = length(vector);
  return magnitude > 0 && Number.isFinite(magnitude) ? vector.map(value => value / magnitude) : null;
}

function projectedDirection(vector, axis, reach) {
  const projected = subtract(vector, scale(axis, dot(vector, axis)));
  const magnitude = length(projected);
  if (magnitude <= Math.max(reach, length(vector)) * 1e-9) return null;
  return direction(projected);
}

function bendDirection(pole, prior, axis, reach) {
  const fallback = Math.abs(axis[2]) < .9 ? [0, 0, 1] : [0, 1, 0];
  return projectedDirection(pole, axis, reach)
    || projectedDirection(prior, axis, reach)
    || projectedDirection(fallback, axis, 1);
}

function limbs(root, middle, end, target) {
  if (![root, middle, end, target].every(triple)) throw new Error('IK 关节和目标坐标必须是有限的三维坐标。');
  const upper = subtract(middle, root);
  const first = length(upper);
  const second = length(subtract(end, middle));
  const reach = first + second;
  if (!Number.isFinite(reach) || first === 0 || second === 0) throw new Error('IK 的两段骨骼长度必须大于零。');
  return { upper, first, second, reach };
}

/**
 * Fit two fixed-length segments to a world-space target and pole.
 * Only unreachable targets can move the root. The pole steers the bend about the reach axis.
 */
export function solveTwoBone({ root, middle, end, target, pole = middle, follow = 0, maxRootShift = .35 }) {
  if (!triple(pole)) throw new Error('IK 弯曲方向的参考坐标必须是有限的三维坐标。');
  if (!Number.isFinite(follow) || !Number.isFinite(maxRootShift)) throw new Error('IK 跟随参数必须是有限数字。');
  const { upper, first, second, reach } = limbs(root, middle, end, target);

  const offset = subtract(target, root);
  const requested = length(offset);
  if (!Number.isFinite(requested)) throw new Error('IK 目标坐标超出可计算范围。');
  const axis = direction(offset) || direction(subtract(end, root)) || direction(upper);
  const innerReach = Math.abs(first - second);
  const excess = requested - clamp(requested, innerReach, reach);
  const shiftLimit = Math.max(0, maxRootShift);
  const shift = clamp(excess * clamp(follow, 0, 1), -shiftLimit, shiftLimit);
  const solvedRoot = add(root, scale(axis, shift));
  const adjusted = requested - shift;
  const distance = clamp(adjusted, innerReach, reach);
  const solvedEnd = adjusted === distance ? [...target] : add(solvedRoot, scale(axis, distance));
  const poleOffset = subtract(pole, solvedRoot);

  // Equal lengths may fold exactly onto the root, so the reach axis has no unique bend plane.
  if (!distance) {
    const fold = direction(poleOffset) || direction(upper);
    return { root: solvedRoot, middle: add(solvedRoot, scale(fold, first)), end: solvedEnd };
  }

  // Circle intersection along the reach axis. Evaluate in reach units to avoid squaring lengths.
  const axial = clamp((distance / reach + (first - second) / distance) * (reach / 2), -first, first);
  const ratio = axial / first;
  const height = distance === reach || distance === innerReach
    ? 0 : first * Math.sqrt(Math.max(0, (1 - ratio) * (1 + ratio)));
  const axisMiddle = add(solvedRoot, scale(axis, axial));
  const solvedMiddle = height
    ? add(axisMiddle, scale(bendDirection(poleOffset, upper, axis, reach), height))
    : axisMiddle;
  return { root: solvedRoot, middle: solvedMiddle, end: solvedEnd };
}

function sphereHalfChord(radius, perpendicular) {
  const ratio = perpendicular / radius;
  return radius * Math.sqrt(Math.max(0, (1 - ratio) * (1 + ratio)));
}

function minimumBendReach(first, second, maxBend) {
  if (!Number.isFinite(maxBend)) throw new Error('IK 最大弯曲角度必须是有限数字。');
  const degrees = clamp(maxBend, 0, 180);
  const half = degrees * Math.PI / 360;
  const difference = Math.abs(first - second);
  return degrees === 180 ? difference : Math.hypot((first + second) * Math.cos(half), difference * Math.sin(half));
}

/**
 * Move all pinned chain roots along the same ray. The first unreachable point
 * along the ray limits the displacement, even if a farther point is reachable.
 */
export function constrainRootDisplacement(delta, pinnedChains = []) {
  if (!triple(delta) || !Array.isArray(pinnedChains)) throw new Error('IK 固定约束需要三维位移和关节列表。');
  const requested = length(delta);
  if (!Number.isFinite(requested)) throw new Error('IK 位移超出可计算范围。');
  if (requested === 0 || !pinnedChains.length) return [...delta];

  const axis = direction(delta);
  let allowed = requested;
  for (const { root, middle, end, target, maxBend = 180 } of pinnedChains) {
    const { first, second, reach } = limbs(root, middle, end, target);
    const offset = subtract(root, target);
    const distance = length(offset);
    const innerReach = Math.abs(first - second);
    const tolerance = reach * 1e-9;
    if (distance > reach + tolerance || distance < innerReach - tolerance) return [0, 0, 0];

    const parallel = dot(offset, axis);
    const perpendicular = length(subtract(offset, scale(axis, parallel)));
    // Tolerate initial roundoff without enlarging a normally reachable chain.
    const outer = Math.max(reach, distance);
    allowed = Math.min(allowed, sphereHalfChord(outer, perpendicular) - parallel);
    const inner = Math.min(minimumBendReach(first, second, maxBend), distance);
    if (parallel < 0 && perpendicular < inner - tolerance) {
      allowed = Math.min(allowed, -parallel - sphereHalfChord(inner, perpendicular));
    }
    if (allowed <= 0) return [0, 0, 0];
  }
  return allowed === requested ? [...delta] : scale(axis, allowed);
}

/** Limit flexion from straight (0°), keeping overreach available to root follow. */
export function limitBendTarget({ root, middle, end, target, maxBend = 180 }) {
  const { upper, first, second } = limbs(root, middle, end, target);
  const minimum = minimumBendReach(first, second, maxBend);
  const offset = subtract(target, root);
  if (length(offset) >= minimum) return [...target];
  const axis = direction(offset) || direction(subtract(end, root)) || direction(upper);
  return add(root, scale(axis, minimum));
}
