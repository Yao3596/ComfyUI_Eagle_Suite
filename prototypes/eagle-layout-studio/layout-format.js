import { normalizeRotation, rotatedBounds } from './layout-state.js';

const MAX_SIDE = 16384;
const MAX_METADATA = 8 * 1024 * 1024;
const MAX_LAYOUT = 1024 * 1024;
const MAX_REGIONS = 1000;
const EAGLE_KEY = 'eagle_layout';
const encoder = new TextEncoder();
const utf8 = new TextDecoder();
const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const labels = new Map([
  ['object', 'object'], ['obj', 'object'], ['物体', 'object'], ['物体框', 'object'],
  ['text', 'text'], ['文字', 'text'], ['文字框', 'text'],
  ['character', 'character'], ['char', 'character'], ['角色', 'character'], ['角色框', 'character'],
]);

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const number = value => typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
const literal = value => typeof value === 'string' ? value : Array.isArray(value) && value.every(line => typeof line === 'string') ? value.join('\n') : '';
const labelFor = value => labels.get(literal(value).trim().toLowerCase());
const validSide = value => {
  const size = number(value);
  return size >= 1 && size <= MAX_SIDE ? Math.round(size) : 0;
};
const cleanText = value => literal(value).trim();
const wrapped = (state, body) => [cleanText(state.prefix), body, cleanText(state.suffix)].filter(Boolean).join('\n');
const stringsOf = values => Array.isArray(values) ? values.filter(value => typeof value === 'string' && value.trim()) : [];
const paletteOf = values => {
  const hex = stringsOf(values).map(value => value.trim().replace(/^#/, '').toUpperCase());
  const colors = hex.filter(value => /^(?:[\dA-F]{3}|[\dA-F]{6})$/.test(value)).map(value =>
    `#${value.length === 3 ? value.replace(/./g, digit => digit.repeat(2)) : value}`);
  return [...new Set(colors)].slice(0, 5);
};
const summaryFields = source => {
  const fields = {};
  if (['single', 'multi_panel', 'collage'].includes(source?.canvas)) fields.canvas = source.canvas;
  if (stringsOf(source?.meta).length) fields.meta = stringsOf(source.meta);
  if (stringsOf(source?.palette).length) fields.palette = stringsOf(source.palette);
  return fields;
};

function visibleRegions(state) {
  return state.regions.filter(region => !region.hidden).slice().reverse();
}

function itemOf(region, bbox) {
  const label = labelFor(region.type) ?? 'object';
  const item = { label, caption: literal(region.caption) };
  if (label === 'text') item.text = literal(region.text);
  const palette = stringsOf(region.palette);
  const tags = stringsOf(region.tags);
  if (palette.length) item.palette = palette;
  if (tags.length) item.tags = tags;
  return { ...item, bbox };
}

function pretty(value) {
  return JSON.stringify(value, null, 2).replace(/("bbox": )\[\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)\s*\]/g, '$1[$2, $3, $4, $5]');
}

export function mossJSON(state) {
  const regions = visibleRegions(state);
  const { width, height } = state;
  const originX = Math.floor(width / 2);
  const originY = Math.floor(height / 2);
  const edge = value => Number(value.toFixed(9));
  const items = regions.map(region => {
    const bounds = rotatedBounds(region, width, height);
    return itemOf(region, [
      Math.floor(edge(bounds.y)) - originY,
      Math.floor(edge(bounds.x)) - originX,
      Math.ceil(edge(bounds.y + bounds.height)) - originY,
      Math.ceil(edge(bounds.x + bounds.width)) - originX,
    ]);
  });
  return pretty({
    summary: { caption: cleanText(state.summary), ...summaryFields(state.summaryMeta) },
    items, bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx',
  });
}

export function compile(state) {
  const layout = state.regions.some(region => !region.hidden) ? mossJSON(state) : cleanText(state.summary);
  return wrapped(state, layout);
}

function pixelEdges({ x, y, width, height }) {
  return [x, y, x + width, y + height];
}

export function draft(state) {
  const regions = visibleRegions(state);
  return pretty({
    width: state.width, height: state.height, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: cleanText(state.summary), ...summaryFields(state.summaryMeta) },
    items: regions.map(region => itemOf(region, pixelEdges(rotatedBounds(region, state.width, state.height)))),
  });
}

export function genericJSON(state) {
  return pretty({
    schema: 'eagle-layout', version: 1, width: state.width, height: state.height,
    bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: cleanText(state.summary), ...summaryFields(state.summaryMeta) },
    prefix: cleanText(state.prefix), suffix: cleanText(state.suffix),
    items: visibleRegions(state).map(region => {
      const rotation = normalizeRotation(region.rotation);
      return { ...itemOf(region, pixelEdges(region)), ...(rotation ? { rotation } : {}) };
    }),
  });
}

export function wrappedDraft(state) {
  return wrapped(state, draft(state));
}

function evenRound(value) {
  const floor = Math.floor(value);
  return value - floor === 0.5 ? floor + (floor % 2) : Math.round(value);
}

export function outputs(state) {
  const regions = visibleRegions(state).map(region => ({ ...region, ...rotatedBounds(region, state.width, state.height) }));
  const frame = regions.map(({ x, y, width, height }) => ({ x: evenRound(x), y: evenRound(y), width: evenRound(width), height: evenRound(height) }));
  const grid = (coordinate, size) => clamp(evenRound(coordinate / size * 1000), 0, 1000);
  const characterBoxes = [];
  const elements = regions.map((region, index) => {
    const { x, y, width, height } = region;
    if (region.type === 'character') characterBoxes.push(index + 1);
    const type = region.type === 'text' ? 'text' : 'obj';
    const element = {
      type, bbox: [grid(y, state.height), grid(x, state.width), grid(y + height, state.height), grid(x + width, state.width)],
      desc: literal(region.caption),
    };
    if (type === 'text') element.text = literal(region.text);
    const palette = paletteOf(region.palette);
    if (palette.length) element.color_palette = palette;
    return element;
  });
  return { boundingBoxes: frame.length ? [frame] : [], elements, characterBoxes: characterBoxes.join(', ') };
}

function closingQuote(char) {
  if (char === '“') return '”';
  if (char === '‘') return '’';
  return ['"', '＂', '”'].includes(char) ? char : '';
}

function endsQuote(text, index, quote) {
  return text[index] === quote || (quote !== '"' && text[index] === '"' && /^\s*[:,}\]]/.test(text.slice(index + 1, index + 40)));
}

// Walk string state before modifying JSON punctuation so literal text keeps its commas and quotes.
function repairJson(text) {
  let quote = '';
  let escaped = false;
  let fixed = '';
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (!quote) {
      quote = closingQuote(char);
      if (quote) fixed += '"';
      else if (char !== ',' || !/^\s*[}\]]/.test(text.slice(index + 1, index + 40))) fixed += char;
      continue;
    }
    if (escaped) {
      if (char === '\n' || char === '\r') fixed += 'n';
      else fixed += char;
      escaped = false;
    } else if (char === '\\') {
      fixed += char;
      escaped = true;
    } else if (endsQuote(text, index, quote)) {
      fixed += '"';
      quote = '';
    } else if (char === '"') {
      fixed += '\\"';
    } else if (char.charCodeAt(0) < 32) {
      fixed += JSON.stringify(char).slice(1, -1);
    } else {
      fixed += char;
    }
  }
  return fixed;
}

function jsonObjects(text) {
  const stack = [];
  const spans = [];
  let quote = '';
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (endsQuote(text, index, quote)) quote = '';
    } else if (char === '{') {
      stack.push(index);
    } else if (char === '}' && stack.length) {
      spans.push({ start: stack.pop(), end: index + 1, complete: true });
    } else if (stack.length) {
      quote = closingQuote(char);
    }
  }
  for (const start of stack) spans.push({ start, end: text.length, complete: false });
  return spans.sort((left, right) => left.start - right.start);
}

function readJson(text) {
  try { return JSON.parse(text); }
  catch { return undefined; }
}

function segmentText(text) {
  return text.replace(/^\s*```(?:jsonc?|text)?[ \t]*\r?\n?/i, '').replace(/(?:\r?\n)?[ \t]*```(?:jsonc?|text)?\s*$/i, '').trim();
}

function itemsOf(data) {
  return [data.items, data.summary?.items, data.summary?.elements, data.compositional_deconstruction?.elements, data.elements, data.boxes].find(Array.isArray);
}

const hasItemList = text => /["“”＂](?:items|boxes|elements)["“”＂]\s*:\s*\[/.test(text);

function recognized(data) {
  return isRecord(data) && (itemsOf(data) !== undefined || typeof data.caption === 'string' || typeof data.summary?.caption === 'string' || typeof data.high_level_description === 'string' || typeof data.description === 'string');
}

function rectangle(item) {
  if (!isRecord(item)) return null;
  if (Array.isArray(item.bbox) && item.bbox.length === 4) {
    const bbox = item.bbox.map(number);
    return bbox.every(Number.isFinite) ? bbox : null;
  }
  const [x, y, width, height] = [item.x, item.y, item.width ?? item.w, item.height ?? item.h].map(number);
  return [x, y, width, height].every(Number.isFinite) ? [x, y, x + width, y + height] : null;
}

function centerCoordinates(data) {
  return /^(abs_centralized|absolute_centralized|centralized|center|centre|abs_center|canvas_center)$/i.test(data.bbox_coord_space ?? '') ||
    /^yxyx$/i.test(data.bbox_format ?? '');
}

function parseData(data, context, prefix, suffix, recovered = false) {
  const list = itemsOf(data) ?? [];
  if (list.length > MAX_REGIONS) throw new Error(`布局区域最多支持 ${MAX_REGIONS} 个。`);
  const summary = literal(data.summary?.caption ?? data.caption ?? data.high_level_description ?? data.description ?? context.summary);
  const summaryMeta = summaryFields(data.summary);
  const centered = centerCoordinates(data);
  const oldYXBox = isRecord(data.canvas) && /bottom|下/i.test(data.bbox_origin ?? '');
  const bottomLeft = !oldYXBox && !centered && /bottom|下/i.test(data.bbox_origin ?? '');
  const boxRows = list.map(item => ({ item, bbox: rectangle(item) })).filter(row => row.bbox);
  const explicitW = validSide(data.width) || validSide(data.canvas_width) || validSide(data.canvas?.width);
  const explicitH = validSide(data.height) || validSide(data.canvas_height) || validSide(data.canvas?.height);
  const fallbackW = context.inferOnly ? 0 : validSide(context.width);
  const fallbackH = context.inferOnly ? 0 : validSide(context.height);
  let width = explicitW || fallbackW;
  let height = explicitH || fallbackH;
  const inferred = Boolean(boxRows.length && (!width || !height));
  const warnings = [];
  if (inferred) {
    let minWidth = 16;
    let minHeight = 16;
    for (const { item, bbox: [a, b, c, d] } of boxRows) {
      if (centered && Array.isArray(item.bbox)) {
        minWidth = Math.max(minWidth, 2 * Math.abs(b), 2 * Math.abs(d));
        minHeight = Math.max(minHeight, 2 * Math.abs(a), 2 * Math.abs(c));
      } else {
        minWidth = Math.max(minWidth, a, c);
        minHeight = Math.max(minHeight, b, d);
      }
    }
    width ||= Math.ceil(minWidth / 16) * 16;
    height ||= Math.ceil(minHeight / 16) * 16;
    warnings.push(`原文缺少画布尺寸，已按边界推算为 ${width} × ${height}。`);
  }
  if (width > MAX_SIDE || height > MAX_SIDE) throw new Error(`布局宽高不能超过 ${MAX_SIDE} 像素。`);
  const regions = [];
  for (const { item, bbox } of boxRows) {
    let [left, top, right, bottom] = bbox;
    if (centered && Array.isArray(item.bbox)) {
      const midX = Math.floor(width / 2);
      const midY = Math.floor(height / 2);
      [left, top, right, bottom] = [top + midX, left + midY, bottom + midX, right + midY];
    } else if (bottomLeft && Array.isArray(item.bbox)) {
      [top, bottom] = [height - bottom, height - top];
    }
    const regionWidth = Math.abs(right - left);
    const regionHeight = Math.abs(bottom - top);
    if (!regionWidth || !regionHeight) continue;
    const metadata = item.metadata ?? {};
    const type = labelFor(item.type) ?? labelFor(item.label) ?? labelFor(metadata.type) ?? 'object';
    const region = {
      type, x: Math.min(left, right), y: Math.min(top, bottom), width: regionWidth, height: regionHeight,
      caption: literal(item.caption ?? item.desc ?? metadata.desc), text: literal(item.text ?? metadata.text),
      palette: stringsOf(item.palette ?? item.color_palette ?? metadata.palette),
    };
    if (item.hidden === true) region.hidden = true;
    const rotation = normalizeRotation(item.rotation);
    if (rotation) region.rotation = rotation;
    if (typeof item.name === 'string') region.name = item.name;
    if (typeof item.color === 'string') region.color = item.color;
    if (Number.isInteger(number(item.number ?? item.label))) region.number = number(item.number ?? item.label);
    if (stringsOf(item.tags).length) region.tags = stringsOf(item.tags);
    regions.push(region);
  }
  if (list.length && !regions.length) throw new Error('布局里没有包含有效坐标和正面积的区域。');
  if (regions.length < list.length) warnings.push(`跳过了 ${list.length - regions.length} 个无效区域。`);
  if (regions.some(region => region.x < 0 || region.y < 0 || region.x + region.width > width || region.y + region.height > height)) warnings.push('部分区域超出画布边界。');
  if (recovered) warnings.push('JSON 不完整，已恢复能够独立读取的区域。');
  // Model/draft order is background to foreground. Saved YXBOX editor state is already front to back.
  if (!Array.isArray(data.boxes) || itemsOf(data) !== data.boxes || data.bbox_format) regions.reverse();
  return {
    ...(width ? { width } : {}), ...(height ? { height } : {}), summary,
    prefix: prefix || cleanText(data.prefix), suffix: suffix || cleanText(data.suffix),
    regions, summaryMeta, warnings, inferred, recovered,
  };
}

function salvage(text) {
  const fixed = repairJson(text);
  if (!hasItemList(fixed)) return undefined;
  const rows = [];
  let summary;
  for (const span of jsonObjects(fixed).slice(0, MAX_REGIONS + 30)) {
    const fragment = fixed.slice(span.start, span.end);
    let data = span.complete ? readJson(fragment) : undefined;
    if (!span.complete && !/"(?:items|summary|boxes|elements)"\s*:/.test(fragment)) {
      const endOfBox = /"bbox"\s*:\s*\[\s*-?[\d.eE+]+\s*,\s*-?[\d.eE+]+\s*,\s*-?[\d.eE+]+\s*,\s*-?[\d.eE+]+\s*\]/.exec(fragment);
      if (endOfBox) data = readJson(`${fragment.slice(0, endOfBox.index + endOfBox[0].length)}}`);
    }
    if (rectangle(data)) rows.push(data);
    if (isRecord(data) && typeof data.caption === 'string' && /"summary"\s*:\s*$/.test(fixed.slice(Math.max(0, span.start - 60), span.start))) summary = data;
  }
  if (!rows.length) return undefined;
  const hasCentered = /"bbox_coord_space"\s*:\s*"abs_centralized"|"bbox_format"\s*:\s*"yxyx"/.test(fixed) || rows.some(row => row.bbox?.some(value => Number(value) < 0));
  return {
    summary, items: rows,
    width: Number(/"width"\s*:\s*(\d+)/.exec(fixed)?.[1]),
    height: Number(/"height"\s*:\s*(\d+)/.exec(fixed)?.[1]),
    bbox_coord_space: hasCentered ? 'abs_centralized' : 'abs',
  };
}

export function parseLayout(text, context = {}) {
  const source = String(text ?? '').trim();
  if (!source) throw new Error('请输入布局 JSON 或画面描述。');
  if (source.length > MAX_LAYOUT) throw new Error('布局文本超过 1 MB。');
  const spans = jsonObjects(source);
  let firstMalformed = null;
  for (const span of spans) {
    if (!span.complete) continue;
    const token = source.slice(span.start, span.end);
    const data = readJson(token) ?? readJson(repairJson(token));
    if (!recognized(data)) continue;
    if (firstMalformed && span.start > firstMalformed.start) break;
    // A caption inside an incomplete structured layout belongs to that layout.
    if (!itemsOf(data) && spans.some(outer => outer.start < span.start && outer.end > span.end && hasItemList(source.slice(outer.start, outer.end)))) continue;
    try {
      return parseData(data, context, segmentText(source.slice(0, span.start)), segmentText(source.slice(span.end)));
    } catch (error) {
      firstMalformed = { start: span.start, error };
    }
  }
  const recovered = !firstMalformed && salvage(source);
  if (recovered) return parseData(recovered, context, '', '', true);
  if (firstMalformed) throw firstMalformed.error;
  const plain = segmentText(source);
  if (/^[{\[]/.test(plain) || /```\s*json\b/i.test(source)) throw new Error('没有找到可读取的布局 JSON。');
  return parseData({ caption: plain }, context, '', '');
}

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  for (let bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
  return byte;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

function* pngChunks(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let start = 8; start + 12 <= bytes.length;) {
    const size = view.getUint32(start);
    const dataStart = start + 8;
    const dataEnd = dataStart + size;
    if (dataEnd + 4 > bytes.length) throw new Error('PNG 数据块长度不完整。');
    const type = utf8.decode(bytes.subarray(start + 4, dataStart));
    yield { start, end: dataEnd + 4, type, size, data: bytes.subarray(dataStart, dataEnd),
      check: () => crc32(bytes.subarray(start + 4, dataEnd)) === view.getUint32(dataEnd) };
    start = dataEnd + 4;
    if (type === 'IEND') return;
  }
  throw new Error('PNG 缺少结束数据块。');
}

const isPng = bytes => signature.every((byte, index) => bytes[index] === byte);
const isTextChunk = type => ['tEXt', 'zTXt', 'iTXt'].includes(type);
const latin = bytes => {
  let text = '';
  for (let index = 0; index < bytes.length; index += 8192) text += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return text;
};

async function inflateText(bytes) {
  if (typeof DecompressionStream !== 'function') throw new Error('当前浏览器不支持读取压缩 PNG 文字。');
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return new Uint8Array(await new Blob(parts).arrayBuffer());
      size += value.length;
      if (size > MAX_METADATA) {
        await reader.cancel();
        throw new Error('PNG 文字解压后过大。');
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

async function pngText(type, data) {
  const separator = data.indexOf(0);
  if (separator < 1 || separator > 79) throw new Error('PNG 文字没有有效关键词。');
  const key = latin(data.subarray(0, separator));
  if (type === 'tEXt') return { key, text: latin(data.subarray(separator + 1)) };
  if (type === 'zTXt') {
    if (data[separator + 1] !== 0) throw new Error('PNG 文字使用未知压缩方式。');
    return { key, text: latin(await inflateText(data.subarray(separator + 2))) };
  }
  const compressed = data[separator + 1];
  if (compressed > 1 || data[separator + 2] !== 0) throw new Error('PNG 国际文字使用未知压缩方式。');
  const language = data.indexOf(0, separator + 3);
  const translated = language < 0 ? -1 : data.indexOf(0, language + 1);
  if (translated < 0) throw new Error('PNG 国际文字结构不完整。');
  const payload = data.subarray(translated + 1);
  return { key, text: utf8.decode(compressed ? await inflateText(payload) : payload) };
}

function metadataChunk(key, content) {
  const data = encoder.encode(`${key}\0\0\0\0\0${content}`);
  if (data.length > MAX_METADATA) throw new Error('排版数据太大，无法嵌入 PNG。');
  const chunk = new Uint8Array(data.length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(encoder.encode('iTXt'), 4);
  chunk.set(data, 8);
  view.setUint32(data.length + 8, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

export async function embedLayout(blob, state) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!isPng(bytes)) throw new Error('预览必须是 PNG 格式。');
  const editable = state.regions.some(region => !region.hidden && normalizeRotation(region.rotation));
  const body = JSON.stringify({
    version: 1, width: state.width, height: state.height, layout: wrappedDraft(state),
    ...(editable ? { editor: genericJSON(state) } : {}),
  });
  const parts = [signature];
  for (const chunk of pngChunks(bytes)) {
    if (isTextChunk(chunk.type) && chunk.data.indexOf(0) === EAGLE_KEY.length && latin(chunk.data.subarray(0, EAGLE_KEY.length)) === EAGLE_KEY) continue;
    if (chunk.type === 'IEND') parts.push(metadataChunk(EAGLE_KEY, body));
    parts.push(bytes.subarray(chunk.start, chunk.end));
  }
  return new Blob(parts, { type: 'image/png' });
}

const isNativePrompt = type => type === 'MOSSImageLayoutPrompt';
const isNativeBoxes = type => type === 'CreateBoundingBoxes';
const isEagleLayout = type => type === 'EagleMossLayoutDirector';
const isLiteralNode = type => /^(?:PrimitiveNode|Primitive(?:String|Int|Float).*)$/i.test(type);
const isYXBox = type => /moss[_ -]?yxbox/i.test(type);
const isMuted = node => Number(node.raw.mode) === 2;
const isBypassed = node => Number(node.raw.mode) === 4;
const isOutput = node => /^(?:SaveImage|PreviewImage|EagleSaver|SaveImageWebsocket)$/i.test(node.type) ||
  /(?:save|export|preview|write).*(?:image|png)|(?:image|png).*(?:save|export|preview|write)/i.test(node.type);
const isCaptionInput = name => /^(positive(?:_prompt)?|prompt|text|caption|value|整体描述)$/i.test(name);
const isPositiveInput = name => /^(positive(?:_prompt)?|正向提示词)$/i.test(name);
const isTextNode = type => /text|clip|prompt|string|moss/i.test(type);

function nativeWidgets(node) {
  if (isRecord(node.widgets_values_named)) return node.widgets_values_named;
  const values = node.widgets_values;
  if (isRecord(values)) return values;
  if (!Array.isArray(values)) return {};
  if (isEagleLayout(node.type)) return { layout_state: values[0] };
  if (isNativeBoxes(node.type)) {
    const [width, height, editor_state, last_incoming] = values;
    return { width, height, editor_state, last_incoming };
  }
  if (isNativePrompt(node.type)) {
    const [prompt, width, height, character_boxes] = values;
    return { prompt, width, height, character_boxes };
  }
  if (isYXBox(node.type)) {
    const [整体描述, , 画布宽, 画布高] = values;
    return { 整体描述, 画布宽, 画布高 };
  }
  return {};
}

function graphOf(value, isApi) {
  if (!isRecord(value)) return null;
  const nodes = new Map();
  if (isApi) {
    for (const [id, raw] of Object.entries(value)) {
      if (typeof raw?.class_type === 'string') nodes.set(id, { id, raw, type: raw.class_type, fields: raw.inputs ?? {}, edges: new Map() });
    }
    for (const node of nodes.values()) {
      for (const [name, input] of Object.entries(node.fields)) {
        if (!Array.isArray(input) || input.length !== 2 || typeof input[0] !== 'string' || !nodes.has(input[0]) || !Number.isInteger(input[1]) || input[1] < 0) continue;
        node.edges.set(name, { node: nodes.get(input[0]), slot: input[1] });
      }
    }
  } else {
    if (!Array.isArray(value.nodes)) return null;
    for (const raw of value.nodes) {
      if (raw?.id == null || typeof raw.type !== 'string') continue;
      const id = String(raw.id);
      nodes.set(id, { id, raw, type: raw.type, fields: nativeWidgets(raw), edges: new Map() });
    }
    for (const link of Array.isArray(value.links) ? value.links : []) {
      const origin = Array.isArray(link) ? link[1] : link?.origin_id;
      const target = Array.isArray(link) ? link[3] : link?.target_id;
      const fromSlot = Array.isArray(link) ? link[2] : link?.origin_slot;
      const toSlot = Array.isArray(link) ? link[4] : link?.target_slot;
      const from = nodes.get(String(origin));
      const to = nodes.get(String(target));
      if (!from || !to) continue;
      const name = to.raw.inputs?.[toSlot]?.name ?? String(toSlot);
      to.edges.set(name, { node: from, slot: Number(fromSlot) });
    }
  }
  if (!nodes.size) return null;
  const roots = [...nodes.values()].filter(node => !isMuted(node) && !isBypassed(node) && isOutput(node));
  const active = new Set();
  const uncertain = new Set();
  const positive = new Set();
  const visited = new Set();
  const pending = roots.map(node => ({ node, onPositivePath: false, throughBypass: false }));
  while (pending.length) {
    const { node, onPositivePath, throughBypass } = pending.pop();
    const visitKey = `${node.id}\0${onPositivePath}\0${throughBypass}`;
    if (visited.has(visitKey) || isMuted(node)) continue;
    visited.add(visitKey);
    if (throughBypass) uncertain.add(node.id);
    else if (!isBypassed(node)) {
      active.add(node.id);
      if (onPositivePath) positive.add(node.id);
    }
    for (const [name, edge] of node.edges) pending.push({
      node: edge.node, onPositivePath: onPositivePath || isPositiveInput(name), throughBypass: throughBypass || isBypassed(node),
    });
  }
  return { nodes, active, uncertain, positive, hasRoots: roots.length > 0 };
}

const graphConfidence = (graph, node) => {
  if (isMuted(node) || isBypassed(node)) return 'inactive';
  if (graph.active.has(node.id)) return 'active';
  return !graph.hasRoots || graph.uncertain.has(node.id) ? 'unknown' : 'inactive';
};

function localValue(value) {
  if (isRecord(value) && Object.hasOwn(value, '__value__')) return value.__value__;
  return value;
}

function fieldOf(node, name, depth = 0) {
  if (!node || depth > 8) return undefined;
  const edge = node.edges.get(name);
  if (edge && !isMuted(edge.node)) {
    if (/^(?:Primitive|Basic|Simple).*(?:String|Int|Float)|^(?:Int|Float|String)(?:Primitive)?$/i.test(edge.node.type)) {
      return fieldOf(edge.node, 'value', depth + 1) ?? edge.node.raw.widgets_values?.[0];
    }
  }
  return edge && !Array.isArray(node.raw.widgets_values) && !node.raw.widgets_values_named ? undefined : localValue(node.fields[name]);
}

function nativeLayout(node, fallback) {
  const boxNode = node.edges.get('element')?.node;
  const knownBoxes = boxNode && !isMuted(boxNode) && !isBypassed(boxNode) && isNativeBoxes(boxNode.type);
  const width = validSide(fieldOf(node, 'width')) || validSide(fieldOf(boxNode, 'width')) || validSide(fallback.width);
  const height = validSide(fieldOf(node, 'height')) || validSide(fieldOf(boxNode, 'height')) || validSide(fallback.height);
  if (!width || !height) return null;
  const characterIndexes = new Set((literal(fieldOf(node, 'character_boxes')).match(/\d+/g) ?? []).map(Number));
  let boxes = fieldOf(node, 'element');
  let normalized = true;
  if (knownBoxes) {
    let editor = fieldOf(boxNode, 'editor_state');
    if (typeof editor === 'string') editor = readJson(editor);
    if (Array.isArray(editor?.[0])) editor = editor[0];
    boxes = editor;
    normalized = false;
  }
  if (!Array.isArray(boxes) || !boxes.length) return null;
  const sourceWidth = validSide(fieldOf(boxNode, 'width')) || width;
  const sourceHeight = validSide(fieldOf(boxNode, 'height')) || height;
  const items = boxes.map((box, index) => {
    if (!isRecord(box)) return undefined;
    const meta = box.metadata ?? box;
    const label = meta.type === 'text' ? 'text' : characterIndexes.has(index + 1) ? 'character' : 'object';
    let bbox = rectangle(box);
    if (!bbox) return undefined;
    if (normalized) bbox = [bbox[1] * width / 1000, bbox[0] * height / 1000, bbox[3] * width / 1000, bbox[2] * height / 1000];
    else bbox = bbox.map((coordinate, index) => coordinate * (index % 2 ? height / sourceHeight : width / sourceWidth));
    return { label, bbox, caption: meta.desc, text: meta.text, palette: meta.palette ?? meta.color_palette };
  }).filter(Boolean);
  if (!items.length) return null;
  return parseData({ width, height, items, caption: fieldOf(node, 'prompt') }, {}, '', '');
}

function* valuesIn(value, depth = 0) {
  if (depth > 7 || value == null) return;
  if (typeof value === 'string' || (isRecord(value) && itemsOf(value))) {
    yield value;
  } else if (Array.isArray(value) || isRecord(value)) {
    for (const entry of Object.values(value)) yield* valuesIn(entry, depth + 1);
  }
}

function candidateLayout(value, context) {
  try {
    if (isRecord(value) && itemsOf(value)) return parseData(value, context, '', '');
    if (typeof value === 'string' && /["“”＂](?:items|boxes|elements|bbox)["“”＂]\s*:/.test(value)) {
      const parsed = parseLayout(value, context);
      if (parsed.regions.length) return parsed;
    }
  } catch { /* The rest of the metadata can still contain a usable layout. */ }
  return null;
}

function collectCandidates(texts, dimensions) {
  const candidates = [];
  const descriptions = [];
  const byLayout = new Map();
  const ranks = { active: 2, unknown: 1, inactive: 0 };
  const push = (layout, label, confidence, embedded = false, positive = false) => {
    if (!layout) return;
    const { width, height, summary, regions, prefix, suffix } = layout;
    const key = JSON.stringify([width, height, summary, layout.summaryMeta, prefix, suffix, regions.map(({ type, x, y, width, height, caption, text, palette, hidden, tags, rotation }) => [type, x, y, width, height, caption, text, palette, hidden === true, tags, rotation])]);
    const candidate = { label, layout, confidence, embedded, positive };
    const previous = byLayout.get(key);
    if (!previous) byLayout.set(key, candidate);
    else if (embedded || (!previous.embedded && ranks[confidence] > ranks[previous.confidence])) byLayout.set(key, candidate);
  };
  const apiText = texts.find(entry => entry.key === 'prompt')?.text;
  const apiGraph = graphOf(readJson(apiText), true);
  for (const { key, text } of texts) {
    if (key !== EAGLE_KEY) continue;
    const data = readJson(text);
    if (data?.version !== 1 || typeof data.layout !== 'string') continue;
    try {
      const source = typeof data.editor === 'string' ? data.editor : data.layout;
      push(parseLayout(source, data), 'Eagle · 嵌入排版', 'active', true);
    }
    catch { /* Continue checking the other blocks. */ }
  }
  for (const { key, text } of texts) {
    if (key === EAGLE_KEY) continue;
    if (key !== 'prompt' && key !== 'workflow') {
      push(candidateLayout(text, dimensions), `图片信息 · ${key}`, 'unknown');
      continue;
    }
    const graph = key === 'prompt' && text === apiText ? apiGraph : graphOf(readJson(text), key === 'prompt');
    if (!graph) {
      push(candidateLayout(text, dimensions), `图片信息 · ${key}`, 'unknown');
      continue;
    }
    let scanned = 0;
    for (const node of graph.nodes.values()) {
      const apiNode = key === 'workflow' ? apiGraph?.nodes.get(node.id) : null;
      const authority = apiNode?.type === node.type && apiGraph.hasRoots ? apiGraph : graph;
      const confidence = graphConfidence(authority, authority.nodes.get(node.id));
      const positive = authority.positive.has(node.id);
      const label = `${key === 'prompt' ? '执行图' : '工作流'} · ${node.type} #${node.id}`;
      const context = {
        width: validSide(fieldOf(node, 'width')) || validSide(fieldOf(node, '画布宽')) || dimensions.width,
        height: validSide(fieldOf(node, 'height')) || validSide(fieldOf(node, '画布高')) || dimensions.height,
        summary: isYXBox(node.type) ? fieldOf(node, '整体描述') : undefined,
      };
      if (isEagleLayout(node.type)) {
        const executionNode = authority.nodes.get(node.id);
        const unresolved = new Set();
        const input = name => {
          const edge = executionNode.edges.get(name);
          if (!edge) return localValue(executionNode.fields[name]);
          const upstream = edge.node;
          if (edge.slot === 0 && !isMuted(upstream) && !isBypassed(upstream) && isLiteralNode(upstream.type) && !upstream.edges.has('value')) {
            const value = localValue(upstream.fields.value) ?? upstream.raw.widgets_values?.[0];
            if (['string', 'number'].includes(typeof value)) return value;
          }
          unresolved.add(name);
          return undefined;
        };
        try {
          const stateInput = input('layout_state');
          const savedValue = stateInput ?? localValue(node.fields.layout_state);
          const saved = typeof savedValue === 'string' ? readJson(savedValue) : savedValue;
          const upstream = cleanText(input('layout_prompt'));
          const overrideWidth = validSide(input('width_override'));
          const overrideHeight = validSide(input('height_override'));
          const sourceWidth = validSide(saved?.width) || validSide(saved?.canvas_width) || validSide(saved?.canvas?.width) || 1536;
          const sourceHeight = validSide(saved?.height) || validSide(saved?.canvas_height) || validSide(saved?.canvas?.height) || 1536;
          const sourceContext = { width: sourceWidth, height: sourceHeight };
          const savedDraft = Array.isArray(saved?.regions) ? {
            boxes: saved.regions, summary: { ...saved.summaryMeta, caption: saved.summary },
            prefix: saved.prefix, suffix: saved.suffix,
          } : saved;
          const layout = upstream
            ? parseLayout(upstream, {
              width: !saved?.width && overrideWidth ? overrideWidth : sourceWidth,
              height: !saved?.height && overrideHeight ? overrideHeight : sourceHeight,
            })
            : recognized(savedDraft) ? parseData(savedDraft, sourceContext, '', '') : null;
          if (layout) {
            const width = overrideWidth || layout.width;
            const height = overrideHeight || layout.height;
            const sx = width / layout.width;
            const sy = height / layout.height;
            if (sx !== 1 || sy !== 1) layout.regions = layout.regions.map(row => ({
              ...row, x: row.x * sx, y: row.y * sy, width: row.width * sx, height: row.height * sy,
            }));
            Object.assign(layout, { width, height });
            if (unresolved.size) layout.warnings.push('接入的布局或尺寸由上游运行时生成，当前只能恢复图片中存档的数据。');
            const candidateConfidence = unresolved.size && confidence === 'active' ? 'unknown' : confidence;
            push(layout, unresolved.size ? `${label} · 存档布局` : label, candidateConfidence, false, positive);
          }
        } catch { /* Continue with candidates from other nodes. */ }
        continue;
      }
      if (isNativePrompt(node.type)) {
        try { push(nativeLayout(node, context), label, confidence, false, positive); }
        catch { /* One malformed native editor does not stop other candidates. */ }
      }
      for (const value of valuesIn([node.fields, key === 'workflow' ? node.raw.widgets_values : null, key === 'workflow' ? node.raw.inputs : null])) {
        if (++scanned > 3000) break;
        push(candidateLayout(value, context), label, confidence, false, positive);
      }
      if (confidence !== 'active') continue;
      for (const name of Object.keys(node.fields)) {
        if (node.edges.has(name)) continue;
        const value = cleanText(fieldOf(node, name));
        if (!value || value.length > MAX_LAYOUT || /^[\[{]/.test(value) || /["“”]bbox["“”]\s*:/.test(value)) continue;
        const score = isPositiveInput(name) ? 3 : positive && isCaptionInput(name) && isTextNode(node.type) ? 2 : 0;
        if (score) descriptions.push({ value, score, label });
      }
    }
  }
  candidates.push(...byLayout.values());
  if (!candidates.length && descriptions.length) {
    const { value, label } = descriptions.sort((a, b) => b.score - a.score)[0];
    candidates.push({ label: `${label} · 画面描述`, layout: parseData({ caption: value }, dimensions, '', ''), confidence: 'active' });
  }
  const ratioDistance = ({ layout }) => layout.width && layout.height && dimensions.width && dimensions.height ?
    Math.abs(Math.log(layout.width / layout.height / (dimensions.width / dimensions.height))) : Infinity;
  return candidates.sort((a, b) => Number(b.embedded ?? false) - Number(a.embedded ?? false) ||
    ranks[b.confidence] - ranks[a.confidence] || Number(b.positive ?? false) - Number(a.positive ?? false) || ratioDistance(a) - ratioDistance(b) ||
    Number(Boolean(b.layout.summary)) - Number(Boolean(a.layout.summary)) || b.layout.regions.length - a.layout.regions.length).slice(0, 60);
}

export async function readOriginal(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const dimensions = {};
  const warnings = [];
  const texts = [];
  let totalText = 0;
  if (!isPng(bytes)) return { ...dimensions, candidates: [], warnings };
  try {
    for (const chunk of pngChunks(bytes)) {
      if (chunk.start === 8 && chunk.type === 'IHDR' && chunk.size === 13 && chunk.check()) {
        const header = new DataView(chunk.data.buffer, chunk.data.byteOffset, chunk.data.length);
        dimensions.width = header.getUint32(0);
        dimensions.height = header.getUint32(4);
      }
      if (!isTextChunk(chunk.type)) continue;
      if (chunk.size > MAX_METADATA || totalText >= MAX_METADATA * 4 || texts.length >= 100) {
        warnings.push('已跳过超出读取限制的 PNG 文字块。');
        continue;
      }
      if (!chunk.check()) {
        warnings.push(`已跳过校验失败的 PNG ${chunk.type} 文字块（CRC）。`);
        continue;
      }
      try {
        const entry = await pngText(chunk.type, chunk.data);
        totalText += entry.text.length;
        texts.push(entry);
      }
      catch (error) { warnings.push(error.message); }
    }
  } catch (error) {
    warnings.push(error.message);
  }
  return { ...dimensions, candidates: collectCandidates(texts, dimensions), warnings: [...new Set(warnings)] };
}
