import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { compile, draft, genericJSON, mossJSON, wrappedDraft, outputs, parseLayout, readOriginal, embedLayout } from './layout-format.js';

const state = {
  width: 1536, height: 1024, summary: '山野之间', prefix: '', suffix: '',
  summaryMeta: { meta: ['poster'], canvas: 'single' },
  regions: [
    { type: 'text', caption: '标题', text: '第一行\n第二行', x: 928, y: 272, width: 480, height: 176, palette: ['#ABD123'] },
    { type: 'character', caption: '登山者', x: 176, y: 224, width: 624, height: 640 },
    { type: 'object', caption: '隐藏框', x: 176, y: 224, width: 624, height: 640, hidden: true },
  ],
};

test('compiles canonical pixel drafts without 1000-grid quantization or editor properties', () => {
  const compiled = JSON.parse(compile(state));
  assert.equal(compiled.bbox_coord_space, 'abs_centralized');
  assert.equal(compiled.bbox_format, 'yxyx');
  assert.equal(compiled.width, undefined);
  assert.deepEqual(compiled.summary, { caption: '山野之间', meta: ['poster'], canvas: 'single' });
  assert.deepEqual(compiled.items.map(item => item.label), ['character', 'text']);
  assert.deepEqual(compiled.items[0].bbox, [-288, -592, 352, 32]);
  assert.equal(compiled.items[1].text, '第一行\n第二行');
  assert.deepEqual(compiled.items[1].palette, ['#ABD123']);
  const strictDraft = JSON.parse(draft(state));
  assert.equal(strictDraft.width, 1536);
  assert.deepEqual(strictDraft.items[0].bbox, [176, 224, 800, 864]);
  assert.deepEqual(parseLayout(compile(state), state).regions.map(({ type, x, y }) => ({ type, x, y })), [
    { type: 'text', x: 928, y: 272 }, { type: 'character', x: 176, y: 224 },
  ]);
});

test('wraps a pure draft and exports caption-only fallback', () => {
  const wrapped = wrappedDraft({ ...state, prefix: 'prefix {not JSON}', suffix: 'suffix' });
  assert.equal(parseLayout(wrapped).prefix, 'prefix {not JSON}');
  assert.equal(parseLayout(wrapped).suffix, 'suffix');
  assert.equal(compile({ ...state, regions: [], prefix: 'prefix', suffix: 'suffix' }), 'prefix\n山野之间\nsuffix');
  const emptyDraft = parseLayout(draft({ ...state, regions: [] }));
  assert.deepEqual([emptyDraft.width, emptyDraft.height, emptyDraft.summary, emptyDraft.regions], [state.width, state.height, '山野之间', []]);
});

test('generic JSON and Eagle PNG preserve rotation while MOSS receives its enclosing area', async () => {
  const scene = {
    width: 400, height: 400, summary: 'scene', prefix: 'style', suffix: 'finish',
    regions: [{ type: 'object', caption: 'item', x: 100, y: 100, width: 80, height: 40, rotation: 90 }],
  };
  const generic = JSON.parse(genericJSON(scene));
  assert.equal(generic.schema, 'eagle-layout');
  assert.equal(generic.prefix, 'style');
  assert.deepEqual(generic.items[0].bbox, [100, 100, 180, 140]);
  assert.equal(generic.items[0].rotation, 90);
  assert.equal(parseLayout(genericJSON(scene)).regions[0].rotation, 90);
  const moss = JSON.parse(mossJSON(scene));
  assert.deepEqual(moss.items[0].bbox, [-120, -80, -40, -40]);
  assert.equal(moss.items[0].rotation, undefined);
  assert.deepEqual(outputs(scene).boundingBoxes, [[{ x: 120, y: 80, width: 40, height: 80 }]]);
  const image = await embedLayout(new Blob([sampleImage], { type: 'image/png' }), scene);
  const restored = (await readOriginal(image)).candidates[0].layout.regions[0];
  assert.deepEqual([restored.x, restored.y, restored.width, restored.height, restored.rotation], [100, 100, 80, 40, 90]);
});

test('emits official geometry and quantized ComfyUI elements alongside roles', () => {
  const { boundingBoxes, elements, characterBoxes } = outputs(state);
  assert.deepEqual(boundingBoxes, [[{ x: 176, y: 224, width: 624, height: 640 }, { x: 928, y: 272, width: 480, height: 176 }]]);
  assert.deepEqual(elements[0], { type: 'obj', bbox: [219, 115, 844, 521], desc: '登山者' });
  assert.equal(elements[1].type, 'text');
  assert.equal(elements[1].text, '第一行\n第二行');
  assert.equal(characterBoxes, '1');
  assert.deepEqual(outputs({ ...state, regions: [] }).boundingBoxes, []);
});

test('handles size-less compiled imports with caller size or marked minimum geometry', () => {
  const text = '{"summary":{"caption":"test"},"items":[{"label":"object","caption":"cup","bbox":[-111,-385,150,320]}],"bbox_format":"yxyx","bbox_coord_space":"abs_centralized"}';
  assert.equal(parseLayout(text, { width: 1536, height: 1024 }).regions[0].x, 383);
  const inferred = parseLayout(text);
  assert.equal(inferred.inferred, true);
  assert.deepEqual([inferred.width, inferred.height, inferred.regions[0].x], [784, 304, 7]);
});

test('imports fenced and legacy shapes while respecting text token boundaries', () => {
  const malformed = '前置 {说明}\n```json\n{“width”: 512, “height”: 768, “summary”: {“caption”: “说明”}, “items”: [{“label”: “text”, “caption”: "literal ,} and \\"bbox\\"", “text”: "第一行\n第二行", “bbox": [16, 32, 128, 256],},],}\n```\n后置';
  const parsed = parseLayout(malformed);
  assert.equal(parsed.prefix, '前置 {说明}');
  assert.equal(parsed.suffix, '后置');
  assert.equal(parsed.regions[0].caption, 'literal ,} and "bbox"');
  assert.equal(parsed.regions[0].text, '第一行\n第二行');
  assert.equal(parseLayout('普通中文描述 {风格}').summary, '普通中文描述 {风格}');
  const legacy = parseLayout('{"canvas":{"width":512,"height":768},"bbox_origin":"bottom-left","boxes":[{"type":"角色框","label":"09","x":16,"y":32,"w":128,"h":256,"desc":"主角"}]}');
  assert.equal(legacy.regions[0].type, 'character');
  assert.equal(legacy.regions[0].y, 32);
});

test('extracts recoverable rows from truncated JSON without borrowing adjacent text', () => {
  const truncated = '{"summary":{"caption":"整体"},"items":[{"label":"text","text":"first","bbox":[8,16,64,128]},{"label":"object","caption":"second","bbox":[100,200,450,650]';
  const parsed = parseLayout(truncated);
  assert.equal(parsed.recovered, true);
  assert.equal(parsed.summary, '整体');
  assert.equal(parsed.regions[0].caption, 'second');
  assert.equal(parsed.regions[0].text, '');
  assert.equal(parsed.regions[1].text, 'first');
});

const sampleImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64');

function pngChunk(type, data) {
  const payload = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of payload) {
    crc ^= byte;
    for (let index = 0; index < 8; index++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, payload, check]);
}

test('reads compressed API graph metadata and restores active native MOSS layouts', async () => {
  const prompt = {
    '1': { class_type: 'CreateBoundingBoxes', inputs: { width: 1024, height: 1536, editor_state: { __value__: [
      { x: 24, y: 32, width: 256, height: 384, metadata: { type: 'obj', desc: 'Native person' } },
    ] } } },
    '2': { class_type: 'MOSSImageLayoutPrompt', inputs: { width: 1024, height: 1536, element: ['1', 2], character_boxes: '1', prompt: 'Native scene' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: ['2', 0] } },
    '4': { class_type: 'KSampler', inputs: { positive: ['3', 0] } },
    '5': { class_type: 'SaveImage', inputs: { images: ['4', 0] } },
    '6': { class_type: 'PrimitiveStringMultiline', inputs: { value: draft(state) } },
  };
  const compressed = pngChunk('zTXt', Buffer.concat([Buffer.from('prompt\0\0'), deflateSync(JSON.stringify(prompt))]));
  const result = await readOriginal(new Blob([sampleImage.subarray(0, -12), compressed, sampleImage.subarray(-12)]));
  assert.equal(result.width, 1);
  assert.equal(result.height, 1);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.candidates[0].confidence, 'active');
  assert.equal(result.candidates[0].layout.width, 1024);
  assert.equal(result.candidates[0].layout.regions[0].type, 'character');
  assert.equal(result.candidates[1].confidence, 'inactive');
});

test('writes CRC-protected Eagle iTXt and restores Unicode layout metadata', async () => {
  const preview = await embedLayout(new Blob([sampleImage], { type: 'image/png' }), state);
  const result = await readOriginal(preview);
  assert.equal(result.candidates[0].layout.summary, '山野之间');
  assert.equal(result.candidates[0].layout.width, 1536);
  assert.equal(result.candidates[0].layout.regions[0].text, '第一行\n第二行');
  const original = new Uint8Array(await preview.arrayBuffer());
  const position = Buffer.from(original).indexOf(Buffer.from('鹰'));
  const captionPosition = position >= 0 ? position : Buffer.from(original).indexOf(Buffer.from('山野之间'));
  assert.ok(captionPosition >= 0);
  original[captionPosition] ^= 1;
  const damaged = await readOriginal(new Blob([original]));
  assert.equal(damaged.candidates.length, 0);
  assert.match(damaged.warnings.join(' '), /CRC/);
});

test('restores YXBOX editor state from both ComfyUI UI link formats', async () => {
  const canvas = { canvas_width: 512, canvas_height: 768, prefix: '风格', suffix: '收尾', boxes: [
    { type: 'char', x: 32, y: 64, w: 120, h: 192, desc: '首要角色' },
  ] };
  const nodes = [
    { id: 1, type: 'MOSS_YXBOX', mode: 0, widgets_values_named: { 画布数据: JSON.stringify(canvas), 整体描述: '整体描述回填' } },
    { id: 2, type: 'SaveImage', mode: 0, inputs: [{ name: 'images' }] },
    { id: 3, type: 'MOSS_YXBOX', mode: 2, widgets_values_named: { 画布数据: draft(state) } },
  ];
  for (const links of [
    [[1, 1, 0, 2, 0, 'IMAGE'], [2, 3, 0, 2, 1, 'IMAGE']],
    [{ id: 1, origin_id: 1, origin_slot: 0, target_id: 2, target_slot: 0, type: 'IMAGE' },
      { id: 2, origin_id: 3, origin_slot: 0, target_id: 2, target_slot: 1, type: 'IMAGE' }],
  ]) {
    const text = deflateSync(Buffer.from(JSON.stringify({ nodes, links }), 'utf8'));
    const chunk = pngChunk('iTXt', Buffer.concat([Buffer.from('workflow\0\u0001\0\0\0'), text]));
    const png = new Blob([sampleImage.subarray(0, -12), chunk, sampleImage.subarray(-12)]);
    const result = await readOriginal(png);
    const { layout, confidence } = result.candidates[0];
    assert.equal(confidence, 'active');
    assert.deepEqual([layout.width, layout.height], [512, 768]);
    assert.deepEqual([layout.prefix, layout.summary, layout.suffix], ['风格', '整体描述回填', '收尾']);
    assert.equal(layout.regions[0].type, 'character');
    assert.equal(result.candidates[1].confidence, 'inactive');
  }
});

test('recovers only the positive caption from a plain prompt PNG', async () => {
  const prompt = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: '一片开阔的草原' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: '不得导入的反向提示词' } },
    '3': { class_type: 'KSampler', inputs: { positive: ['1', 0], negative: ['2', 0] } },
    '4': { class_type: 'SaveImage', inputs: { images: ['3', 0] } },
  };
  const ascii = JSON.stringify(prompt).replace(/[^\x00-\x7f]/g, character => `\\u${character.charCodeAt(0).toString(16)}`);
  const chunk = pngChunk('tEXt', Buffer.from(`prompt\0${ascii}`));
  const result = await readOriginal(new Blob([sampleImage.subarray(0, -12), chunk, sampleImage.subarray(-12)]));
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].layout.summary, '一片开阔的草原');
  assert.deepEqual(result.candidates[0].layout.regions, []);
});

function eagleSaveImage(graph, key = 'prompt') {
  const chunk = pngChunk('iTXt', Buffer.from(`${key}\0\0\0\0\0${JSON.stringify(graph)}`));
  return new Blob([sampleImage.subarray(0, -12), chunk, sampleImage.subarray(-12)]);
}

test('restores Eagle regions in front-to-back order from native ComfyUI saved images', async () => {
  const saved = {
    ...state,
    prefix: '前置',
    regions: state.regions.map((row, index) => ({ ...row, rotation: index === 0 ? -32 : 18 })),
  };
  const layout_state = JSON.stringify(saved);
  const api = {
    '1': { class_type: 'EagleMossLayoutDirector', inputs: { layout_state } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: ['1', 0] } },
    '3': { class_type: 'KSampler', inputs: { positive: ['2', 0] } },
    '4': { class_type: 'SaveImage', inputs: { images: ['3', 0] } },
  };
  const workflow = {
    nodes: [
      { id: 1, type: 'EagleMossLayoutDirector', widgets_values: [layout_state] },
      { id: 2, type: 'SaveImage', inputs: [{ name: 'images' }] },
    ],
    links: [[1, 1, 1, 2, 0, 'IMAGE']],
  };
  for (const [graph, type] of [[api, 'prompt'], [workflow, 'workflow']]) {
    const { candidates } = await readOriginal(eagleSaveImage(graph, type));
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].confidence, 'active');
    assert.equal(candidates[0].layout.summary, '山野之间');
    assert.equal(candidates[0].layout.prefix, '前置');
    assert.deepEqual(candidates[0].layout.regions.map(row => [row.type, row.rotation, !!row.hidden]), [
      ['text', -32, false], ['character', 18, false], ['object', 18, true],
    ]);
  }
});

test('native Eagle SaveImage honors static overrides and labels unresolved saved state', async () => {
  const inputs = { layout_state: JSON.stringify(state), layout_prompt: ['3', 0], width_override: ['4', 0] };
  const api = {
    '1': { class_type: 'EagleMossLayoutDirector', inputs },
    '2': { class_type: 'SaveImage', inputs: { images: ['1', 1] } },
    '3': { class_type: 'PrimitiveStringMultiline', inputs: { value: '实际出图描述' } },
    '4': { class_type: 'PrimitiveInt', inputs: { value: 2048 } },
  };
  const resolved = await readOriginal(eagleSaveImage(api));
  assert.equal(resolved.candidates.length, 1);
  assert.equal(resolved.candidates[0].confidence, 'active');
  assert.equal(resolved.candidates[0].layout.summary, '实际出图描述');
  assert.equal(resolved.candidates[0].layout.width, 2048);
  assert.deepEqual(resolved.candidates[0].layout.regions, []);

  api['3'] = { class_type: 'DynamicPromptGenerator', inputs: { seed: 33 } };
  const unresolved = await readOriginal(eagleSaveImage(api));
  assert.equal(unresolved.candidates[0].confidence, 'unknown');
  assert.equal(unresolved.candidates[0].layout.summary, '山野之间');
  assert.match(unresolved.candidates[0].label, /存档/);
});
