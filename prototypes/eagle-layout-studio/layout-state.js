export const REGION_TYPES = ['object', 'text', 'character'];
export const REGION_NAMES = { object: '物体', text: '文字', character: '角色' };
export const REGION_COLORS = { object: '#59BEF4', text: '#FFCF73', character: '#61E4A8' };
export const MAX_CANVAS_SIZE = 16384;

const FITS = ['stretch', 'contain', 'cover', 'lock'];
const MULTIPLES = [1, 8, 16, 32, 64, 128, 256];
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const number = (value, fallback) => {
  if (value === null || value === undefined || typeof value === 'boolean' || String(value).trim() === '') {
    return fallback;
  }
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
};
const integer = (value, fallback) => Math.round(number(value, fallback));
const has = (object, key) => Object.hasOwn(object, key);
const geometry = ({ x, y, width, height }) => ({ x, y, width, height });
const snapTo = (value, snap) => {
  const step = snap === true ? 16 : Math.max(1, integer(snap, 1));
  return Math.round(value / step) * step;
};

export function createState() {
  return {
    width: 1536,
    height: 1536,
    summary: '',
    prefix: '',
    suffix: '',
    textShadow: false,
    regions: [],
    backgrounds: [],
    original: null,
    size: {
      mode: 'manual', manualWidth: 1536, manualHeight: 1536, backgroundId: '', imageLongEdge: null,
      ratio: 'custom', ratioWidth: 1, ratioHeight: 1, basis: 'long', length: 1536,
      multiple: 16, fit: 'lock',
    },
    guides: {
      grid: false, snap: false, coordinates: 'off', thirds: false, diagonals: false,
      columns: 0, rows: 0, color: '#FF8E88',
      golden: false, perspective: false, vanishingX: 50, vanishingY: 45,
    },
    nextRegion: 1,
    nextBackground: 1,
  };
}

export function isFieldLocked(row, field) {
  return !!(row.locked || row.locks?.[field]);
}

export function keepsAspectRatio(row, defaultFit) {
  if (typeof row?.keepAspectRatio === 'boolean') return row.keepAspectRatio;
  return Boolean(row?.assetId && (row.fit || defaultFit) === 'lock');
}

export function normalizeRotation(degrees) {
  const wrapped = ((number(degrees, 0) % 360 + 540) % 360) - 180;
  const rounded = Math.round(wrapped * 10) / 10;
  return rounded === 180 ? -180 : rounded || 0;
}

function rotationParts(angle) {
  const radians = angle * Math.PI / 180;
  return { sin: Math.sin(radians), cos: Math.cos(radians) };
}

export function rotatedExtents(row, angle = normalizeRotation(row.rotation)) {
  if (!angle) return geometry(row);
  const { sin, cos } = rotationParts(angle);
  const halfW = row.width / 2;
  const halfH = row.height / 2;
  const centerX = row.x + halfW;
  const centerY = row.y + halfH;
  const reachX = Math.abs(cos) * halfW + Math.abs(sin) * halfH;
  const reachY = Math.abs(sin) * halfW + Math.abs(cos) * halfH;
  return { x: centerX - reachX, y: centerY - reachY, width: reachX * 2, height: reachY * 2 };
}

export function rotatedBounds(row, width, height) {
  const angle = normalizeRotation(row.rotation);
  if (!angle) return geometry(row);
  const extent = rotatedExtents(row, angle);
  const stable = value => Number(value.toFixed(9));
  const x = clamp(Math.floor(stable(extent.x)), 0, width - 1);
  const y = clamp(Math.floor(stable(extent.y)), 0, height - 1);
  const right = clamp(Math.ceil(stable(extent.x + extent.width)), x + 1, width);
  const bottom = clamp(Math.ceil(stable(extent.y + extent.height)), y + 1, height);
  return { x, y, width: right - x, height: bottom - y };
}

export function fitBox(box, width, height) {
  const x = clamp(integer(box.x, 0), 0, width - 1);
  const y = clamp(integer(box.y, 0), 0, height - 1);
  return {
    x, y,
    width: clamp(integer(box.width, 1), 1, width - x),
    height: clamp(integer(box.height, 1), 1, height - y),
  };
}

function imageSize(row) {
  const width = number(row?.naturalWidth, 0);
  const height = number(row?.naturalHeight, 0);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function makeRegion(state, type, box, overrides = {}) {
  if (!REGION_TYPES.includes(type)) throw new Error('无法识别区域类型。');
  const number = state.nextRegion++;
  return {
    id: `r${number}`, number, type, name: `${REGION_NAMES[type]} ${number}`,
    caption: '', text: '', palette: [], color: REGION_COLORS[type],
    hidden: false, locked: false, ...overrides,
    rotation: normalizeRotation(overrides.rotation),
    locks: { ...overrides.locks },
    ...fitBox({ ...box, ...overrides }, state.width, state.height),
  };
}

export function placeImage(row, width, height, fit = 'contain') {
  const natural = imageSize(row);
  if (!natural) throw new Error('图片缺少有效的原始尺寸。');
  if (!FITS.includes(fit)) throw new Error('无法识别图片填充方式。');
  if (fit === 'stretch') return { x: 0, y: 0, width, height };

  const proportional = fit === 'cover' ? Math.max : Math.min;
  const scale = proportional(width / natural.width, height / natural.height);
  const imageWidth = Math.max(1, Math.round(natural.width * scale));
  const imageHeight = Math.max(1, Math.round(natural.height * scale));
  return {
    x: Math.round((width - imageWidth) / 2), y: Math.round((height - imageHeight) / 2),
    width: imageWidth, height: imageHeight,
  };
}

export function makeBackground(state, asset, overrides = {}) {
  const position = placeImage(asset, state.width, state.height, overrides.fit || state.size.fit);
  const number = state.nextBackground++;
  return {
    ...asset, ...position,
    id: `b${number}`, number, dim: 45, hidden: false, locked: false, ...overrides,
    allowOverflow: (overrides.allowOverflow ?? asset.allowOverflow) === true,
    rotation: normalizeRotation(overrides.rotation ?? asset.rotation),
    locks: { ...overrides.locks },
  };
}

function positive(value, label) {
  const parsed = number(value, 0);
  if (parsed <= 0) throw new Error(`${label}必须大于 0。`);
  return parsed;
}

function dimensions(width, height, multiple) {
  const result = {
    width: Math.max(multiple, snapTo(positive(width, '宽度'), multiple)),
    height: Math.max(multiple, snapTo(positive(height, '高度'), multiple)),
  };
  if (result.width > MAX_CANVAS_SIZE || result.height > MAX_CANVAS_SIZE) {
    throw new Error(`画布的宽和高应在 ${MAX_CANVAS_SIZE} px 以内。`);
  }
  return result;
}

function imageCanvasDimensions(image, target, multiple, nativeMultiple = multiple) {
  const natural = imageSize(image);
  if (!natural) return null;
  const longest = Math.max(natural.width, natural.height);
  const useNative = target == null || target === '';
  if (useNative && longest <= MAX_CANVAS_SIZE) return dimensions(natural.width, natural.height, nativeMultiple);

  const length = useNative ? MAX_CANVAS_SIZE : Number(target);
  if (!Number.isInteger(length) || length < 1 || length > MAX_CANVAS_SIZE) {
    throw new Error(`长边目标须为 1–${MAX_CANVAS_SIZE} px 的整数。`);
  }
  const edge = Math.max(multiple, snapTo(length, multiple));
  const scale = edge / longest;
  return dimensions(natural.width * scale, natural.height * scale, multiple);
}

function readRatio(state, firstImage) {
  const { ratio, ratioWidth, ratioHeight } = state.size;
  if (ratio === 'custom') return positive(ratioWidth, '比例宽') / positive(ratioHeight, '比例高');

  if (ratio === 'first' || ratio === 'original' || ratio?.startsWith('background:')) {
    let image = firstImage;
    if (ratio === 'original') image = state.original;
    if (ratio.startsWith('background:')) {
      image = state.backgrounds.find((row) => row.id === ratio.slice('background:'.length));
    }
    const natural = imageSize(image);
    return natural ? natural.width / natural.height : state.width / state.height;
  }

  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(ratio);
  if (!match) throw new Error('无法识别画布比例。');
  return positive(match[1], '比例宽') / positive(match[2], '比例高');
}

function computeSize(state) {
  const { size, backgrounds, original } = state;
  const multiple = size.multiple === 'none' || size.multiple === 0 ? 1 : integer(size.multiple, 16);
  if (!MULTIPLES.includes(multiple)) throw new Error('无法识别画布取整倍数。');

  switch (size.mode) {
    case 'manual':
      return dimensions(size.manualWidth, size.manualHeight, multiple);
    case 'original':
      return imageCanvasDimensions(original, size.imageLongEdge, multiple, 1);
    case 'background':
      return imageCanvasDimensions(backgrounds.find(row => row.id === size.backgroundId), size.imageLongEdge, multiple);
    case 'rules':
      break;
    default:
      throw new Error('无法识别画布尺寸来源。');
  }

  const firstImage = backgrounds.filter(imageSize).reduce((first, row) =>
    !first || row.number < first.number ? row : first, null) || original;
  if (size.basis === 'none') {
    const natural = imageSize(firstImage);
    return natural && dimensions(natural.width, natural.height, multiple);
  }

  const ratio = readRatio(state, firstImage);
  const length = positive(size.length, size.basis === 'pixels' ? '目标总像素' : '缩放长度');
  if (size.basis === 'pixels') {
    return dimensions(Math.sqrt(length * 1000 * ratio), Math.sqrt(length * 1000 / ratio), multiple);
  }
  const useWidth = {
    long: ratio >= 1, short: ratio <= 1, width: true, height: false,
  };
  if (!has(useWidth, size.basis)) throw new Error('无法识别缩放基准。');
  const edge = Math.max(multiple, snapTo(length, multiple));
  return useWidth[size.basis]
    ? dimensions(edge, edge / ratio, multiple)
    : dimensions(edge * ratio, edge, multiple);
}

function resolveAxis(row, patch, positionKey, lengthKey, limit) {
  const positionLocked = isFieldLocked(row, positionKey);
  const lengthLocked = isFieldLocked(row, lengthKey);
  let position = positionLocked ? row[positionKey] : integer(patch[positionKey], row[positionKey]);
  let length = lengthLocked ? row[lengthKey] : Math.max(1, integer(patch[lengthKey], row[lengthKey]));
  if (limit === Infinity) return [position, length];

  if ((positionLocked && (position < 0 || position >= limit))
    || (lengthLocked && (length > limit || (positionLocked && position + length > limit)))) {
    throw new Error(`区域「${row.name || row.id || '未命名'}」的锁定位置或尺寸超出画布，请先解锁。`);
  }

  if (!positionLocked) {
    // A position-only edit should move the box without shrinking it.
    const preserveLength = lengthLocked || !has(patch, lengthKey);
    position = clamp(position, 0, limit - (preserveLength ? Math.min(length, limit) : 1));
  }
  if (!lengthLocked) length = clamp(length, 1, limit - position);
  return [position, length];
}

function applyBox(row, patch, width, height) {
  const isImage = !!imageSize(row);
  const [x, w] = resolveAxis(row, patch, 'x', 'width', isImage ? Infinity : width);
  const [y, h] = resolveAxis(row, patch, 'y', 'height', isImage ? Infinity : height);
  return { x, y, width: w, height: h };
}

function boxRatio(row, keepRatio) {
  if (keepRatio === false || (keepRatio === undefined && row.keepAspectRatio === false)) return null;
  if (row.keepAspectRatio === true) return row.width / row.height;
  const natural = imageSize(row);
  if (natural && (keepRatio || row.fit === 'lock')) return natural.width / natural.height;
  return keepRatio ? row.width / row.height : null;
}

function limitRatioSize(width, height, maxWidth, maxHeight) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, width * scale), height: Math.max(1, height * scale) };
}

function enforceRatio(row, patch, ratio, primary) {
  if (!ratio || (!has(patch, 'width') && !has(patch, 'height'))) return patch;
  if (isFieldLocked(row, 'width')) {
    return { ...patch, height: row.width / ratio };
  }
  if (isFieldLocked(row, 'height')) {
    return { ...patch, width: row.height * ratio };
  }
  if (primary === 'width') {
    const width = Math.max(1, number(patch.width, row.width));
    return { ...patch, width, height: width / ratio };
  }
  const height = Math.max(1, number(patch.height, row.height));
  return { ...patch, width: height * ratio, height };
}

export function editBox(row, patch, width, height, keepRatio) {
  const numericPatch = {};
  for (const field of ['x', 'y', 'width', 'height']) {
    if (has(patch, field)) {
      const value = number(patch[field], NaN);
      if (!Number.isFinite(value)) throw new Error('请输入有效的坐标或尺寸。');
      numericPatch[field] = value;
    }
  }
  const ratio = boxRatio(row, keepRatio);
  const primary = has(numericPatch, 'width') ? 'width' : 'height';
  const target = enforceRatio(row, numericPatch, ratio, primary);
  if (row.keepAspectRatio === true && ratio && has(target, 'width') && has(target, 'height')
      && !imageSize(row) && !isFieldLocked(row, 'width') && !isFieldLocked(row, 'height')) {
    const x = isFieldLocked(row, 'x') ? row.x : clamp(integer(target.x, row.x), 0, width - 1);
    const y = isFieldLocked(row, 'y') ? row.y : clamp(integer(target.y, row.y), 0, height - 1);
    Object.assign(target, limitRatioSize(target.width, target.height, width - x, height - y));
  }
  return applyBox(row, target, width, height);
}

function scaleGeometry(row, scaleX, scaleY) {
  const x = Math.round(row.x * scaleX);
  const y = Math.round(row.y * scaleY);
  return {
    x, y,
    width: Math.max(1, Math.round((row.x + row.width) * scaleX) - x),
    height: Math.max(1, Math.round((row.y + row.height) * scaleY) - y),
  };
}

export function applySize(state, { preserveImagePlacement = false } = {}) {
  const next = computeSize(state);
  if (!next) {
    state.size = {
      ...state.size, mode: 'manual', manualWidth: state.width, manualHeight: state.height, backgroundId: '',
    };
    return false;
  }
  const { width, height } = next;
  if (width === state.width && height === state.height) return false;

  const scaleX = width / state.width;
  const scaleY = height / state.height;
  const sameRatio = Math.abs(scaleX - scaleY) < 1e-9;
  const resizeRegion = (row) => ({
    ...row, ...applyBox(row, scaleGeometry(row, scaleX, scaleY), width, height),
  });
  const resizeImage = (row) => {
    const fit = row.fit || state.size.fit;
    let patch = preserveImagePlacement || sameRatio ? scaleGeometry(row, scaleX, scaleY) : placeImage(row, width, height, fit);
    if (fit === 'lock') {
      const natural = imageSize(row);
      const ratio = natural ? natural.width / natural.height : row.width / row.height;
      patch = enforceRatio(row, patch, ratio, 'width');
    }
    return { ...row, ...applyBox(row, patch, width, height) };
  };
  const regions = state.regions.map(resizeRegion);
  const backgrounds = state.backgrounds.map(resizeImage);
  const original = state.original && resizeImage(state.original);
  Object.assign(state, { width, height, regions, backgrounds, original });
  return true;
}

export function drawBox(start, end, width, height, snap = false) {
  const first = { x: snapTo(start.x, snap), y: snapTo(start.y, snap) };
  const last = { x: snapTo(end.x, snap), y: snapTo(end.y, snap) };
  const x = clamp(Math.min(first.x, last.x), 0, width);
  const y = clamp(Math.min(first.y, last.y), 0, height);
  return fitBox({
    x, y,
    width: Math.min(width, Math.max(first.x, last.x)) - x,
    height: Math.min(height, Math.max(first.y, last.y)) - y,
  }, width, height);
}

function dragAxis(row, positionKey, lengthKey, side, delta, limit, snap) {
  const position = row[positionKey];
  const length = row[lengthKey];
  if (!side || !delta) return {};
  const initialEdge = side < 0 ? position : position + length;
  const edgeDelta = snapTo(initialEdge + delta, snap) - initialEdge;
  if (isFieldLocked(row, lengthKey)) return { [positionKey]: position + edgeDelta };

  if (side > 0) return { [lengthKey]: clamp(length + edgeDelta, 1, limit - position) };
  const newPosition = clamp(position + edgeDelta, limit === Infinity ? -Infinity : 0, position + length - 1);
  return { [positionKey]: newPosition, [lengthKey]: position + length - newPosition };
}

function ratioPatch(row, patch, ratio, horizontal, vertical, width, height) {
  const primary = horizontal && (!vertical || Math.abs((patch.width ?? row.width) / row.width - 1)
    >= Math.abs((patch.height ?? row.height) / row.height - 1)) ? 'width' : 'height';
  let next = enforceRatio(row, patch, ratio, primary);
  const anchoredLimit = (position, extent, limit, side, key) => {
    if (isFieldLocked(row, key) || side > 0) return limit - position;
    if (side < 0) return position + extent;
    const center = position + extent / 2;
    return 2 * Math.min(center, limit - center);
  };
  const w = next.width ?? row.width;
  const h = next.height ?? row.height;
  if (Number.isFinite(width) && !imageSize(row) && !isFieldLocked(row, 'width') && !isFieldLocked(row, 'height')) {
    const maxW = anchoredLimit(row.x, row.width, width, horizontal, 'x');
    const maxH = anchoredLimit(row.y, row.height, height, vertical, 'y');
    next = { ...next, ...limitRatioSize(w, h, maxW, maxH) };
  }
  return {
    ...next,
    x: isFieldLocked(row, 'width') ? patch.x ?? row.x
      : row.x + (row.width - (next.width ?? row.width)) * (horizontal > 0 ? 0 : horizontal < 0 ? 1 : 0.5),
    y: isFieldLocked(row, 'height') ? patch.y ?? row.y
      : row.y + (row.height - (next.height ?? row.height)) * (vertical > 0 ? 0 : vertical < 0 ? 1 : 0.5),
  };
}

export function transformBox(row, handle, dx, dy, width, height, snap = false, keepRatio) {
  if (row.locked) return geometry(row);
  if (handle === 'move') return geometry(moveGroup([row], dx, dy, width, height, snap)[0]);

  const horizontal = handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0;
  const vertical = handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0;
  const angle = normalizeRotation(row.rotation);
  if (angle) {
    const { sin, cos } = rotationParts(angle);
    const localX = dx * cos + dy * sin;
    const localY = -dx * sin + dy * cos;
    let patch = {
      ...dragAxis(row, 'x', 'width', horizontal, localX, Infinity, snap),
      ...dragAxis(row, 'y', 'height', vertical, localY, Infinity, snap),
    };
    const ratio = (imageSize(row) || row.keepAspectRatio === true) ? boxRatio(row, keepRatio) : null;
    if (ratio && (has(patch, 'width') || has(patch, 'height'))) {
      patch = ratioPatch(row, patch, ratio, horizontal, vertical, Infinity, Infinity);
    }
    const w = patch.width ?? row.width;
    const h = patch.height ?? row.height;
    const shiftX = (patch.x ?? row.x) + w / 2 - (row.x + row.width / 2);
    const shiftY = (patch.y ?? row.y) + h / 2 - (row.y + row.height / 2);
    const resized = {
      x: row.x + (row.width - w) / 2 + shiftX * cos - shiftY * sin,
      y: row.y + (row.height - h) / 2 + shiftX * sin + shiftY * cos,
      width: w, height: h,
    };
    return ratio ? editBox(row, resized, width, height, true) : applyBox(row, resized, width, height);
  }
  const isImage = !!imageSize(row);
  const patch = {
    ...dragAxis(row, 'x', 'width', horizontal, dx, isImage ? Infinity : width, snap),
    ...dragAxis(row, 'y', 'height', vertical, dy, isImage ? Infinity : height, snap),
  };
  const ratio = boxRatio(row, keepRatio);
  const target = ratio && (has(patch, 'width') || has(patch, 'height'))
    ? ratioPatch(row, patch, ratio, horizontal, vertical, width, height)
    : patch;
  return applyBox(row, target, width, height);
}

export function moveGroup(rows, dx, dy, width, height, snap = false) {
  function displacement(positionKey, lengthKey, delta, limit) {
    if (!delta) return 0;
    const movable = rows.filter((row) => !isFieldLocked(row, positionKey));
    if (!movable.length) return 0;
    const anchor = Math.min(...movable.map((row) => row[positionKey]));
    const requested = snapTo(anchor + delta, snap) - anchor;
    const bounded = movable.filter((row) => !imageSize(row));
    let minimum = -Infinity;
    let maximum = Infinity;
    for (const row of bounded) {
      minimum = Math.max(minimum, -row[positionKey]);
      maximum = Math.min(maximum, limit - row[positionKey] - row[lengthKey]);
    }
    return clamp(requested, minimum, maximum);
  }

  const xChange = displacement('x', 'width', dx, width);
  const yChange = displacement('y', 'height', dy, height);
  return rows.map((row) => ({
    ...row,
    x: row.x + (isFieldLocked(row, 'x') ? 0 : xChange),
    y: row.y + (isFieldLocked(row, 'y') ? 0 : yChange),
  }));
}

export function createHistory(limit = 60) {
  const capacity = Math.max(1, integer(limit, 60));
  const before = [];
  const after = [];
  return {
    get canUndo() { return before.length > 0; },
    get canRedo() { return after.length > 0; },
    push(snapshot) {
      before.push(structuredClone(snapshot));
      if (before.length > capacity) before.shift();
      after.length = 0;
    },
    undo(current) {
      if (!before.length) return null;
      after.push(structuredClone(current));
      return before.pop();
    },
    redo(current) {
      if (!after.length) return null;
      before.push(structuredClone(current));
      return after.pop();
    },
  };
}
