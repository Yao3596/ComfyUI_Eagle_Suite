import { applySize, createHistory, createState, editBox, isFieldLocked, keepsAspectRatio, makeBackground, makeRegion, MAX_CANVAS_SIZE, moveGroup, normalizeRotation, placeImage, REGION_COLORS, REGION_NAMES, REGION_TYPES } from './layout-state.js';
import { compile, draft, embedLayout, genericJSON, mossJSON, outputs, parseLayout, readOriginal, wrappedDraft } from './layout-format.js';
import { setupCanvas } from './canvas.js';
import { renderPreview } from './canvas-preview.js';
import { newLocalId, openStorage } from './storage.js';
import { setupLibrary } from './library.js';

const byId = id => document.getElementById(id);
const query = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const copy = value => structuredClone(value);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const hex = value => /^#[0-9a-f]{6}$/i.test(value);
const textValue = value => typeof value === 'string' ? value : '';
const boxKeys = ['x', 'y', 'width', 'height'];
const dimensions = ['width', 'height'];
const ratios = ['1:1', '5:4', '4:3', '3:2', '16:9', '2:1', '21:9', '4:5', '3:4', '2:3', '9:16', '1:2'];
const pageOptions = new URLSearchParams(location.search);
const embed = pageOptions.get('embed') === '1' && window.parent !== window;
const nodeEmbed = embed && pageOptions.get('host') === 'node';
if (nodeEmbed) document.documentElement.dataset.mossNode = '';
const nodeExportFormats = new Set(['moss', 'generic', 'preview']);
const glyph = { eagle: '◈', upload: '↑', code: '⌘', folder: '▤', type: 'T', plus: '+', info: 'ⓘ', undo: '↶', redo: '↷', cursor: '↖', square: '▢', person: '♙', grid: '▦', magnet: '⊓', eye: '◉', minus: '−', trash: '×', close: '×', download: '↓' };
for (const element of all('[data-icon]')) {
  element.textContent = glyph[element.dataset.icon] || '';
  element.classList.add('icon', 'glyph');
  element.setAttribute('aria-hidden', 'true');
}

let state = createState();
let history = createHistory();
let selected = [];
let soloId = null;
let pendingTextDraft;
let textDraftTimer;
let previewState = null;
let selectedTool = 'select';
let lastTool = 'object';
let multi = false;
let only = false;
let inspector = 'region';
let clipboard = [];
let currentDrag;
let dialogMode;
let exportFormat = nodeEmbed ? 'moss' : 'compiled';
let importReview;
let previewBlob;
let imagePreviewURL;
let outputRevision = 0;
let confirmation;
let highestRegion = 1;
let highestBackground = 1;
let toastTimer;

const assetURLs = new Map();
const referenceUploads = new Map();
const storage = await openStorage();

function notify(message) {
  const toast = byId('toast');
  toast.textContent = String(message?.message || message);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

async function assetURL(id) {
  if (!id) return null;
  if (assetURLs.has(id)) return assetURLs.get(id);
  const blob = await imageBlob(id);
  if (!blob) return null;
  if (assetURLs.has(id)) return assetURLs.get(id);
  const url = URL.createObjectURL(blob);
  assetURLs.set(id, url);
  return url;
}

async function imageBlob(id) {
  const local = await storage.getAsset(id);
  if (local) return local;
  const row = embed && allRows().find(item => item.assetId === id && digestId(item.serverAsset));
  return row ? readNodeAsset(row) : null;
}

function digestId(value) { return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value); }

async function readNodeAsset(row) {
  const response = await fetch(`../assets/${row.serverAsset}`);
  if (!response.ok) return null;
  const blob = await response.blob();
  await storage.putAsset(row.assetId, blob).catch(() => {});
  return blob;
}

function button(label, action, className = 'button compact', title = '') {
  const node = document.createElement('button');
  node.className = className;
  node.textContent = label;
  node.type = 'button';
  if (action) node.dataset.action = action;
  if (title) node.title = title;
  return node;
}

function rowGroup(row) {
  return row.id === 'original' ? 'original' : row.assetId ? 'backgrounds' : 'regions';
}

function findRow(id, project = state) {
  return [project.original, ...project.regions, ...project.backgrounds].find(row => row?.id === id);
}

function allRows(project = state) {
  return [...project.regions, ...project.backgrounds, ...(project.original ? [project.original] : [])];
}

function setRow(project, row) {
  const group = rowGroup(row);
  if (group === 'original') project.original = row;
  else project[group] = project[group].map(item => item.id === row.id ? row : item);
}

function renumberFloor(project) {
  highestRegion = Math.max(highestRegion, project.nextRegion || 1, ...project.regions.map(row => row.number + 1));
  highestBackground = Math.max(highestBackground, project.nextBackground || 1, ...project.backgrounds.map(row => row.number + 1));
  project.nextRegion = highestRegion;
  project.nextBackground = highestBackground;
}

function sizeControls(row) {
  const { width, height, ...locks } = row.locks || {};
  let keepAspectRatio = row.keepAspectRatio;
  if (typeof keepAspectRatio !== 'boolean') keepAspectRatio = width === true || height === true ? true : undefined;
  return { locks, keepAspectRatio };
}

function normalizeProject(input) {
  if (!input || !Array.isArray(input.regions) || !Array.isArray(input.backgrounds) || input.backgrounds.length > 64) {
    throw new Error('Eagle 项目结构不完整。');
  }
  const base = createState();
  const width = Number(input.width);
  const height = Number(input.height);
  if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= MAX_CANVAS_SIZE)) {
    throw new Error('Eagle 项目的画布尺寸无效。');
  }
  const project = {
    ...base, width, height, summary: textValue(input.summary), prefix: textValue(input.prefix), suffix: textValue(input.suffix),
    textShadow: input.textShadow === true,
    summaryMeta: input.summaryMeta, size: { ...base.size, ...input.size }, guides: { ...base.guides, ...input.guides },
  };
  const ids = new Set(['original']);
  const numbers = new Set();
  for (const row of input.regions) {
    if (!row || !REGION_TYPES.includes(row.type)) throw new Error('Eagle 项目包含未知的区域类型。');
    const value = makeRegion(project, row.type, row, {
      name: textValue(row.name), caption: textValue(row.caption), text: textValue(row.text), hidden: row.hidden === true,
      locked: row.locked === true, ...sizeControls(row), color: hex(row.color) ? row.color : REGION_COLORS[row.type],
      palette: Array.isArray(row.palette) ? row.palette.filter(hex).slice(0, 5) : [], tags: row.tags, rotation: row.rotation,
    });
    if (typeof row.id === 'string' && !ids.has(row.id)) value.id = row.id;
    while (ids.has(value.id)) value.id = newLocalId();
    if (Number.isInteger(row.number) && row.number > 0 && !numbers.has(row.number)) value.number = row.number;
    while (numbers.has(value.number)) value.number = project.nextRegion++;
    ids.add(value.id);
    numbers.add(value.number);
    project.regions.push(value);
  }
  numbers.clear();
  function restoreImage(row, original = false) {
    if (!row || typeof row.assetId !== 'string' || ![row.naturalWidth, row.naturalHeight].every(Number.isFinite)) {
      throw new Error('Eagle 项目中的参考图尺寸无效。');
    }
    const value = makeBackground(project, {
      assetId: row.assetId, name: textValue(row.name), naturalWidth: row.naturalWidth, naturalHeight: row.naturalHeight,
    }, { fit: ['stretch', 'contain', 'cover', 'lock'].includes(row.fit) ? row.fit : undefined, rotation: row.rotation });
    for (const key of boxKeys) if (Number.isFinite(row[key])) value[key] = Math.round(row[key]);
    if (value.width <= 0 || value.height <= 0) throw new Error('Eagle 项目的参考图大小必须大于 0。');
    value.dim = clamp(Number(row.dim) || 0, 0, 100);
    value.allowOverflow = row.allowOverflow === true;
    value.hidden = row.hidden === true;
    value.locked = row.locked === true;
    Object.assign(value, sizeControls(row));
    if (digestId(row.serverAsset)) value.serverAsset = row.serverAsset;
    if (original) return { ...value, id: 'original', number: 0, candidates: Array.isArray(row.candidates) ? row.candidates : [], activeCandidate: row.activeCandidate, sourceNote: textValue(row.sourceNote) };
    if (typeof row.id === 'string' && !ids.has(row.id)) value.id = row.id;
    while (ids.has(value.id)) value.id = newLocalId();
    if (Number.isInteger(row.number) && row.number > 0 && !numbers.has(row.number)) value.number = row.number;
    while (numbers.has(value.number)) value.number = project.nextBackground++;
    numbers.add(value.number);
    ids.add(value.id);
    return value;
  }
  project.backgrounds = input.backgrounds.map(row => restoreImage(row));
  project.original = input.original ? restoreImage(input.original, true) : null;
  project.nextRegion = Math.max(project.nextRegion, Number(input.nextRegion) || 1);
  project.nextBackground = Math.max(project.nextBackground, Number(input.nextBackground) || 1);
  return project;
}

function save() {
  if (nodeEmbed) {
    // Deliver the draft before ComfyUI can detach or move this same-origin iframe.
    clearTextDraft();
    sendDraft(state);
  }
  if (embed) return Promise.resolve(true);
  return storage.saveProject(copy(state)).then(
    () => true,
    error => {
      byId('storage-status').textContent = '自动保存失败 · 请下载项目';
      notify(error);
      return false;
    },
  );
}

function sendDraft(project) {
  window.frameElement?.dispatchEvent(new CustomEvent('eagle-layout:draft', { detail: copy(project) }));
}

function clearTextDraft() {
  clearTimeout(textDraftTimer);
  pendingTextDraft = null;
}

function snapshotDraft() {
  const next = copy(state);
  if (!pendingTextDraft) return next;
  const { key, value, rowId } = pendingTextDraft;
  if (rowId) {
    const row = findRow(rowId, next);
    if (row && !isFieldLocked(row, key)) setRow(next, { ...row, [key]: value });
  } else next[key] = value;
  return next;
}

function flushTextDraft() {
  if (pendingTextDraft) sendDraft(snapshotDraft());
}

function stageTextDraft(key, value, rowId = null) {
  if (!nodeEmbed) return;
  window.frameElement?.dispatchEvent(new CustomEvent('eagle-layout:dirty'));
  pendingTextDraft = { key, value, rowId };
  clearTimeout(textDraftTimer);
  textDraftTimer = setTimeout(flushTextDraft, 160);
}

function commit(next, selection) {
  const value = copy(next);
  let persisted = Promise.resolve(true);
  if (selection) selected = Array.isArray(selection) ? selection : [];
  renumberFloor(value);
  if (JSON.stringify(value) !== JSON.stringify(state)) {
    history.push(state);
    state = value;
    persisted = save();
  }
  previewState = null;
  selected = selected.filter(id => findRow(id));
  confirmation = null;
  render();
  return persisted;
}

function change(edit, selection) {
  const next = copy(state);
  try {
    edit(next);
    commit(next, selection);
  } catch (error) {
    notify(error);
    render();
  }
}

function select(id, additive) {
  if (!id) selected = [];
  else {
    selected = additive ? (selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id]) : [id];
    inspector = 'region';
  }
  confirmation = null;
  render();
}

function selectRows(rows, invert) {
  const ids = new Set(rows.map(row => row.id));
  selected = invert
    ? [...selected.filter(id => !ids.has(id)), ...rows.filter(row => !selected.includes(row.id)).map(row => row.id)]
    : [...ids];
  selectedTool = 'select';
  inspector = 'region';
  render();
}

const canvasStatus = byId('canvas-status');
const canvas = setupCanvas({
  getState: () => state,
  getSelected: () => previewState ? [] : selected,
  getSoloId: () => previewState ? null : soloId,
  getTool: () => ({ tool: selectedTool, last: lastTool, multi, only }),
  select, commit, context: openContext, inline: inlineText, assetURL,
  status: message => { if (canvasStatus.textContent !== message) canvasStatus.textContent = message; },
});

const library = setupLibrary({
  storage: { ...storage, getAsset: imageBlob },
  getState: () => state, getSelected: () => selected, commit, notify, normalizeProject,
  preview(next) { previewState = next; canvas.render(next || state); },
});

function typeName(row) {
  return row.id === 'original' ? '原图' : row.assetId ? '参考图' : REGION_NAMES[row.type];
}

function rowNumber(row) {
  return row.id === 'original' ? '原图' : row.assetId ? `B${row.number}` : String(row.number).padStart(2, '0');
}

const lockGlyph = locked => locked ? '🔒︎' : '🔓︎';

function layerNode(row) {
  const element = document.createElement('div');
  element.className = 'layer';
  element.dataset.layer = row.id;
  element.draggable = row.id !== 'original' && !row.locked;
  element.tabIndex = 0;
  element.dataset.type = row.type || 'image';
  element.classList.toggle('is-selected', selected.includes(row.id));
  element.classList.toggle('is-hidden', row.hidden);
  const icon = document.createElement('span');
  icon.className = 'layer-icon';
  icon.textContent = row.type ? ({ object: '▢', text: 'T', character: '♙' })[row.type] : '▧';
  if (row.type) icon.style.setProperty('--region-color', row.color || REGION_COLORS[row.type]);
  const labels = document.createElement('span');
  labels.className = 'layer-copy';
  const name = document.createElement('strong');
  name.textContent = row.name || typeName(row);
  name.title = name.textContent;
  const detail = document.createElement('small');
  detail.textContent = `${rowNumber(row)} · ${row.width}×${row.height}`;
  labels.append(name, detail);
  const hide = button(row.hidden ? '○' : '◉', 'layer-visible', 'layer-eye', row.hidden ? '显示' : '隐藏');
  hide.setAttribute('aria-label', `${hide.title}${row.name}`);
  hide.disabled = isFieldLocked(row, 'hidden');
  const lock = button(lockGlyph(row.locked), 'layer-lock', 'layer-eye layer-lock', row.locked ? '解锁' : '锁定');
  lock.setAttribute('aria-label', `${lock.title} ${name.textContent}`);
  lock.setAttribute('aria-pressed', String(row.locked));
  const isolated = soloId === row.id;
  const solo = button('独', 'layer-solo', 'layer-eye layer-solo', isolated ? '退出独显' : '独显');
  solo.setAttribute('aria-label', `${solo.title} ${name.textContent}`);
  solo.setAttribute('aria-pressed', String(isolated));
  solo.disabled = row.hidden;
  element.append(icon, labels, solo, lock, hide);
  return element;
}

function layerList(rootId, rows, emptyText) {
  const root = byId(rootId);
  root.replaceChildren(...rows.map(layerNode));
  if (rows.length) return;
  const text = document.createElement('div');
  text.className = 'layer-empty';
  text.textContent = emptyText;
  root.append(text);
}

function syncInput(input, value) {
  if (document.activeElement === input) return;
  if (input.type === 'checkbox') input.checked = Boolean(value);
  else input.value = value ?? '';
}

function setOptions(select, options) {
  const key = JSON.stringify(options);
  if (select.dataset.options === key) return;
  select.dataset.options = key;
  select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
}

function attachLock(input, key) {
  if (dimensions.includes(key)) return;
  const label = input.closest('.field');
  const title = query('span', label);
  const lock = button(lockGlyph(false), 'field-lock', 'field-lock', '锁定字段');
  lock.dataset.key = key;
  lock.dataset.label = title.textContent;
  title.append(lock);
}

for (const input of all('[data-region]')) attachLock(input, input.dataset.region);

const regionColorPicker = query('[data-region="color"]');
const regionColorCode = byId('region-color-code');

function syncLock(input, row, key) {
  input.disabled = isFieldLocked(row, key);
  const lock = query('.field-lock', input.closest('.field'));
  if (!lock) return;
  lock.textContent = lockGlyph(input.disabled);
  lock.title = row.locked ? '图层已锁定' : input.disabled ? '解锁字段' : '锁定字段';
  lock.setAttribute('aria-label', `${lock.title} ${lock.dataset.label}`);
  lock.setAttribute('aria-pressed', String(input.disabled));
  lock.disabled = row.locked;
}

const imageFields = byId('image-fields');
imageFields.innerHTML = `<div class="inspector-section"><div class="region-heading"><span class="type-chip" id="image-chip"></span>
  <button class="button compact" data-action="delete">删除</button></div>
  <label class="field"><span>名称</span><input data-image="name"></label>
  <label class="field" id="image-number-field"><span>编号</span><input type="number" min="1" max="999" data-image="number"></label>
  <div class="form-grid">
    <label class="field"><span>X</span><input type="number" data-image="x"></label>
    <label class="field"><span>Y</span><input type="number" data-image="y"></label>
  </div>
  <div class="dimensions-fields">
    <label class="field"><span>宽</span><input type="number" min="1" data-image="width"></label>
    <button type="button" class="aspect-ratio-toggle" data-action="aspect-ratio" aria-label="等比例缩放" aria-pressed="false">🔗︎</button>
    <label class="field"><span>高</span><input type="number" min="1" data-image="height"></label>
  </div>
  <label class="field"><span>旋转角度 (°)</span><input type="number" step="0.1" data-image="rotation" title="按顺时针输入角度"></label>
  <label class="field"><span>压暗 <output id="image-dim-value"></output></span><input type="range" min="0" max="100" data-image="dim"></label>
  <label class="field"><span>放置</span><select data-image="fit"><option value="">跟随画布</option><option value="lock">锁比例</option><option value="stretch">填充</option><option value="contain">留白</option><option value="cover">裁切</option></select></label>
  <label class="field image-overflow-option"><span>允许超出画布</span><input type="checkbox" data-image="allowOverflow"></label>
  <div class="stack-actions"><button data-action="image-reset">重置</button><button data-action="image-sizing">作画布</button></div>
  <label class="field" id="candidate-field"><span>切换排版</span><select id="original-candidates"></select></label>
  <p class="field-note" id="image-source-note"></p></div>`;
for (const input of all('[data-image]')) attachLock(input, input.dataset.image);

function createSizeRuler(input, kind, key) {
  const field = input.closest('.field');
  const wrapper = document.createElement('div');
  wrapper.className = 'dimension-field';
  const ruler = document.createElement('input');
  ruler.type = 'range';
  ruler.className = 'dimension-ruler';
  ruler.min = '1';
  ruler.step = '1';
  ruler.setAttribute('aria-label', key === 'width' ? '宽度标尺' : '高度标尺');
  field.replaceWith(wrapper);
  wrapper.append(field, ruler);
  ruler.addEventListener('input', () => {
    const row = findRow(selected[0]);
    if (!row || isFieldLocked(row, key)) return;
    const next = { ...state };
    const size = editBox(row, { [key]: Number(ruler.value) }, next.width, next.height, keepsAspectRatio(row, next.size.fit));
    setRow(next, { ...row, ...size });
    for (const dimension of dimensions) query(`[data-${kind}="${dimension}"]`).value = size[dimension];
    ruler.setAttribute('aria-valuetext', `${size[key]} 像素`);
    canvas.render(next);
  });
  ruler.addEventListener('change', () => patchField(key, ruler.value));
  ruler.addEventListener('pointercancel', render);
  return { ruler, kind, key };
}

const sizeRulers = ['region', 'image'].flatMap(kind => dimensions.map(key =>
  createSizeRuler(query(`[data-${kind}="${key}"]`), kind, key)));

function updateSizeRulers(row, kind) {
  const linked = keepsAspectRatio(row, state.size.fit);
  const chain = query('[data-action="aspect-ratio"]', kind === 'image' ? imageFields : byId('region-fields'));
  chain.setAttribute('aria-pressed', String(linked));
  chain.title = linked ? '关闭等比例缩放' : '开启等比例缩放';
  chain.disabled = row.locked;
  for (const { ruler, kind: rulerKind, key } of sizeRulers) {
    if (rulerKind !== kind) continue;
    const start = key === 'width' ? row.x : row.y;
    ruler.max = String(Math.max(row[key], row.assetId ? state[key] * 2 : state[key] - start));
    ruler.value = String(row[key]);
    ruler.disabled = isFieldLocked(row, key) || Number(ruler.max) <= Number(ruler.min);
    ruler.setAttribute('aria-valuetext', `${row[key]} 像素`);
  }
}

const batch = byId('batch-fields');
batch.innerHTML = `<div class="inspector-section"><h3 id="batch-heading"></h3><div class="stack-actions">
  <button data-action="copy">复制</button><button data-action="duplicate">复制并粘贴</button><button data-action="hide">隐藏</button>
  <button data-action="show">显示</button><button data-action="delete">删除</button>
  </div><button class="button compact" id="batch-library">批量编辑提示词</button></div>`;
byId('batch-library').onclick = () => library.openPrompt();

function renderInspector() {
  for (const tab of all('[data-panel]')) tab.setAttribute('aria-pressed', String(tab.dataset.panel === inspector));
  for (const key of ['region', 'size', 'global']) byId(`${key}-panel`).hidden = key !== inspector;
  const row = selected.length === 1 ? findRow(selected[0]) : null;
  byId('no-selection').hidden = selected.length > 0;
  byId('region-fields').hidden = !row || Boolean(row.assetId);
  imageFields.hidden = !row?.assetId;
  batch.hidden = selected.length < 2;
  byId('batch-heading').textContent = `已选 ${selected.length} 项`;
  if (row?.assetId) {
    const original = row.id === 'original';
    byId('image-chip').textContent = `${rowNumber(row)} · ${row.naturalWidth}×${row.naturalHeight}`;
    byId('image-number-field').hidden = original;
    byId('image-dim-value').textContent = `${row.dim}%`;
    byId('candidate-field').hidden = !original || !row.candidates?.length;
    byId('image-source-note').textContent = original ? (row.sourceNote || 'PNG 元数据只用于恢复可识别的布局。') : '该图用于构图参考和预览。';
    if (original && row.candidates?.length) {
      setOptions(byId('original-candidates'), [['', '选择恢复的排版'], ...row.candidates.map((item, index) => [String(index), `${item.label}${item.confidence === 'inactive' ? '（未接入输出）' : item.confidence === 'unknown' ? '（出图链未知）' : ''}`])]);
      syncInput(byId('original-candidates'), row.activeCandidate ?? '');
    }
    for (const input of all('[data-image]')) {
      const key = input.dataset.image;
      syncInput(input, row[key]);
      syncLock(input, row, key);
    }
    updateSizeRulers(row, 'image');
  } else if (row) {
    byId('region-chip').textContent = `${rowNumber(row)} · ${typeName(row)}`;
    byId('region-chip').style.setProperty('--region-color', row.color || REGION_COLORS[row.type]);
    byId('region-literal-field').hidden = row.type !== 'text';
    byId('delete-region').disabled = row.locked;
    for (const input of all('[data-region]')) {
      const key = input.dataset.region;
      syncInput(input, key === 'palette' ? row.palette?.join(', ') : key === 'rotation' ? normalizeRotation(row.rotation) : row[key]);
      syncLock(input, row, key);
    }
    syncInput(regionColorCode, regionColorPicker.value.toUpperCase());
    regionColorCode.disabled = regionColorPicker.disabled;
    updateSizeRulers(row, 'region');
  }
  for (const input of all('[data-global]')) syncInput(input, state[input.dataset.global]);
  const settings = state.size;
  byId('size-manual').hidden = settings.mode !== 'manual';
  byId('size-rules').hidden = settings.mode !== 'rules';
  byId('size-bg').hidden = settings.mode !== 'background';
  byId('size-image-long-edge').hidden = !['original', 'background'].includes(settings.mode);
  for (const field of all('.custom-ratio')) field.hidden = settings.ratio !== 'custom';
  query('#size-mode option[value="original"]').disabled = !state.original;
  query('#size-mode option[value="background"]').disabled = !state.backgrounds.length;
  setOptions(query('[data-size="backgroundId"]'), state.backgrounds.map(row => [row.id, `${rowNumber(row)} · ${row.name}`]));
  setOptions(query('[data-size="ratio"]'), [
    ['custom', '自定义'], ['first', '按参考图'], ...(state.original ? [['original', '按原图']] : []),
    ...state.backgrounds.map(row => [`background:${row.id}`, `${rowNumber(row)} · ${row.name}`]), ...ratios.map(ratio => [ratio, ratio]),
  ]);
  for (const input of all('[data-size]')) syncInput(input, settings[input.dataset.size]);
  for (const input of all('[data-guide]')) syncInput(input, state.guides[input.dataset.guide]);
  byId('guide-vanishing').hidden = !state.guides.perspective;
  byId('size-readout').textContent = `${state.width} × ${state.height} px${state.width % 16 || state.height % 16 ? ' · MOSS 需要宽高为 16 的倍数' : ''}`;
}

function render() {
  const count = state.regions.filter(row => !row.hidden).length;
  if (soloId && (selected.length !== 1 || selected[0] !== soloId || findRow(soloId)?.hidden !== false)) soloId = null;
  byId('canvas-text-shadow').checked = state.textShadow;
  byId('artboard').classList.toggle('has-text-shadow', state.textShadow);
  byId('toggle-only').disabled = Boolean(soloId);
  byId('layer-count').textContent = `${state.regions.length + state.backgrounds.length + Number(Boolean(state.original))} 项`;
  byId('editor-size').textContent = `${state.width} × ${state.height} px · ${count} 个可见区域`;
  byId('export-count').textContent = `· ${count} 个区域`;
  byId('undo').disabled = !history.canUndo;
  byId('redo').disabled = !history.canRedo;
  byId('upload-reference').disabled = state.backgrounds.length >= 64;
  byId('origins').hidden = !state.original;
  layerList('layer-list', state.regions, '拖拽画布添加框');
  layerList('image-list', state.backgrounds, '将图片拖到这里，或点击 + 添加');
  if (state.original) layerList('original-list', [state.original], '');
  for (const tool of all('[data-tool]', byId('drawing-tools'))) tool.setAttribute('aria-pressed', String(tool.dataset.tool === selectedTool));
  for (const [id, active] of [['toggle-only', only], ['toggle-multi', multi], ['toggle-grid', state.guides.grid], ['toggle-snap', state.guides.snap]]) {
    byId(id).setAttribute('aria-pressed', String(active));
  }
  renderInspector();
  canvas.render(previewState || state);
}

function setTool(tool) {
  selectedTool = tool;
  if (tool !== 'select') {
    lastTool = tool;
    selected = selected.filter(id => findRow(id)?.type === tool);
  }
  if (only && tool === 'select') only = false;
  render();
}

function setCanvasPreview(active) {
  byId('toggle-preview').setAttribute('aria-pressed', String(active));
  canvas.setPreview(active);
  if (active && soloId) {
    soloId = null;
    render();
  }
}

function restore(direction) {
  const snapshot = history[direction](state);
  if (!snapshot) return;
  state = snapshot;
  renumberFloor(state);
  selected = selected.filter(id => findRow(id));
  render();
  save();
}

function toggleGuide(key) {
  change(next => { next.guides[key] = !next.guides[key]; });
}

function confirmAction(action) {
  const key = `${action}:${selected.join(',')}`;
  if (confirmation?.key === key && Date.now() < confirmation.expires) {
    confirmation = null;
    return true;
  }
  confirmation = { key, expires: Date.now() + 4500 };
  notify(action === 'delete' ? '再按一次删除以确认' : action === 'hide' ? '再按一次隐藏以确认' : '再选一次重排编号以确认');
  return false;
}

function changeRows(edit) {
  change(next => {
    for (const id of selected) {
      const row = findRow(id, next);
      if (row) setRow(next, edit(row, next));
    }
  });
}

function deleteSelection() {
  const removals = selected.filter(id => !findRow(id)?.locked);
  if (!removals.length || !confirmAction('delete')) return;
  change(next => {
    next.regions = next.regions.filter(row => !removals.includes(row.id));
    next.backgrounds = next.backgrounds.filter(row => !removals.includes(row.id));
    if (removals.includes('original')) next.original = null;
    if ((next.size.mode === 'background' && !findRow(next.size.backgroundId, next)) || (next.size.mode === 'original' && !next.original)) applySize(next);
  }, selected.filter(id => !removals.includes(id)));
}

function setVisibility(hidden) {
  if (hidden && !confirmAction('hide')) return;
  changeRows(row => isFieldLocked(row, 'hidden') ? row : { ...row, hidden });
}

function copyLayers() {
  clipboard = allRows().filter(row => selected.includes(row.id)).map(copy);
  if (clipboard.length) notify(`已复制 ${clipboard.length} 项`);
}

function pasteLayers() {
  if (!clipboard.length) return;
  const picked = [];
  change(next => {
    if (next.backgrounds.length + clipboard.filter(row => row.assetId).length > 64) throw new Error('背景图最多 64 张。');
    const free = clipboard.map(row => ({ ...row, locked: false, locks: {} }));
    const moved = moveGroup(free, 16, 16, next.width, next.height, false);
    for (const row of moved.slice().reverse()) {
      const { id, number, candidates, activeCandidate, ...fields } = row;
      const newRow = row.assetId ? makeBackground(next, row, fields) : makeRegion(next, row.type, row, fields);
      next[row.assetId ? 'backgrounds' : 'regions'].unshift(newRow);
      picked.unshift(newRow.id);
    }
  }, picked);
}

function reorderNumbers(group) {
  if (!confirmAction('renumber')) return;
  change(next => {
    const rows = next[group];
    const used = new Set(rows.filter(row => isFieldLocked(row, 'number')).map(row => row.number));
    let number = 1;
    for (const row of rows.slice().reverse()) {
      if (isFieldLocked(row, 'number')) continue;
      while (used.has(number)) number++;
      row.number = number++;
    }
  });
}

function setImageSizing() {
  const row = findRow(selected[0]);
  if (!row?.assetId) return;
  change(next => {
    next.size.mode = row.id === 'original' ? 'original' : 'background';
    next.size.backgroundId = row.id;
    applySize(next);
  });
  inspector = 'size';
  render();
}

function placeSelectedImages(fitOverride) {
  changeRows((row, next) => {
    if (!row.assetId || row.locked) return row;
    const fit = fitOverride || row.fit || next.size.fit;
    return { ...row, ...editBox(row, placeImage(row, next.width, next.height, fit), next.width, next.height, false), ...(fitOverride ? { fit } : {}) };
  });
}

function openContext(x, y) {
  const menu = byId('context-menu');
  menu.replaceChildren();
  const chosen = allRows().filter(row => selected.includes(row.id));
  const commands = [];
  if (chosen.length) commands.push(['copy', '复制'], ['duplicate', '复制并粘贴'], ['hide', '隐藏'], ['show', '显示'], ['delete', '删除']);
  if (clipboard.length) commands.push(['paste', '粘贴']);
  if (chosen.some(row => !row.assetId)) {
    commands.push(['type-object', '改为物体'], ['type-text', '改为文字'], ['type-character', '改为角色'], ['color', '自定义颜色'], ['prompt-library', '编辑提示词']);
  }
  if (chosen.some(row => row.assetId)) commands.push(['image-cover', '填满画布（裁切）'], ['image-reset', '恢复放置'], ['image-sizing', '作画布']);
  commands.push(['renumber-regions', '重排框编号'], ['renumber-images', '重排背景编号']);
  for (const [action, label] of commands) {
    const item = button(confirmation?.key === `${action}:${selected.join(',')}` ? `确认${label}` : label, action, 'menu-item');
    item.setAttribute('role', 'menuitem');
    menu.append(item);
  }
  menu.hidden = false;
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4))}px`;
}

function patchField(key, raw) {
  const row = findRow(selected[0]);
  if (!row || isFieldLocked(row, key)) return;
  change(next => {
    let result;
    if (boxKeys.includes(key)) {
      if (raw === '' || !Number.isFinite(Number(raw))) throw new Error('位置和尺寸需要有效数字。');
      const keepRatio = keepsAspectRatio(row, next.size.fit);
      result = { ...row, ...editBox(row, { [key]: Number(raw) }, next.width, next.height, keepRatio) };
    } else if (key === 'number') {
      const number = Number(raw);
      if (!Number.isInteger(number) || number < 1 || number > 999 || next[rowGroup(row)].some(item => item.id !== row.id && item.number === number)) {
        throw new Error('请选择当前组中尚未使用的 1–999 编号。');
      }
      result = { ...row, number };
    } else if (key === 'palette') {
      const values = raw.split(/[,\s，]+/).filter(Boolean);
      if (values.length > 5 || values.some(value => !hex(value))) throw new Error('配色请使用最多 5 个 #RRGGBB。');
      result = { ...row, palette: values.map(value => value.toUpperCase()) };
    } else if (key === 'fit') {
      result = { ...row, fit: raw || undefined };
      const geometry = placeImage(result, next.width, next.height, raw || next.size.fit);
      Object.assign(result, editBox(result, geometry, next.width, next.height, false));
    } else if (key === 'rotation') {
      if (raw === '' || !Number.isFinite(Number(raw))) throw new Error('请输入有效的旋转角度。');
      result = { ...row, rotation: normalizeRotation(raw) };
    } else if (key === 'type') {
      result = { ...row, type: raw, color: row.color === REGION_COLORS[row.type] ? REGION_COLORS[raw] : row.color };
    } else result = { ...row, [key]: key === 'dim' ? Number(raw) : raw };
    setRow(next, result);
  });
}

function commitRegionColorCode() {
  const current = regionColorPicker.value.toUpperCase();
  const color = `#${regionColorCode.value.trim().replace(/^#/, '')}`.toUpperCase();
  if (!hex(color)) {
    regionColorCode.value = current;
    notify('请输入六位 HEX 色号，例如 #59BEF4。');
    return;
  }
  regionColorCode.value = color;
  if (color !== current) patchField('color', color);
}

regionColorCode.addEventListener('change', commitRegionColorCode);
regionColorCode.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  commitRegionColorCode();
});

function inlineText(row) {
  const field = row.type === 'text' ? 'text' : 'caption';
  if (isFieldLocked(row, field)) return;
  select(row.id, false);
  const box = all('[data-row-id]', byId('region-overlay')).find(node => node.dataset.rowId === row.id);
  if (!box) return;
  const input = document.createElement('textarea');
  input.className = 'inline-region-editor';
  input.value = row[field];
  input.setAttribute('aria-label', '编辑框中文字');
  input.addEventListener('pointerdown', event => event.stopPropagation());
  input.addEventListener('input', () => stageTextDraft(field, input.value, row.id));
  let cancel = false;
  input.onkeydown = event => {
    if (event.key === 'Escape') { cancel = true; input.blur(); }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) input.blur();
  };
  input.onblur = () => {
    if (!cancel && input.value !== row[field]) patchField(field, input.value);
    else if (nodeEmbed && pendingTextDraft?.rowId === row.id) save();
    input.remove();
  };
  box.append(input);
  input.focus();
  input.select();
}

function addBox() {
  const w = Math.max(1, Math.round(state.width / 2));
  const h = Math.max(1, Math.round(state.height / 3));
  const selection = [];
  change(next => {
    const row = makeRegion(next, lastTool, { x: Math.round(w / 2), y: h, width: w, height: h });
    next.regions.unshift(row);
    selection.push(row.id);
  }, selection);
  inspector = 'region';
  render();
}

function changeSize(key, raw) {
  change(next => {
    const numeric = ['manualWidth', 'manualHeight', 'ratioWidth', 'ratioHeight', 'length', 'multiple'].includes(key);
    if (numeric && (!raw || !Number.isFinite(Number(raw)))) {
      throw new Error('尺寸参数需要有效数字。');
    }
    let value = numeric ? Number(raw) : raw;
    if (key === 'imageLongEdge') value = raw === '' ? null : Number(raw);
    next.size[key] = value;
    if (key === 'mode' && value === 'background' && !findRow(next.size.backgroundId, next)) next.size.backgroundId = next.backgrounds[0]?.id || '';
    const oldSize = [next.width, next.height];
    const imageSizing = ['original', 'background'].includes(next.size.mode);
    const preserveImagePlacement = imageSizing && (key === 'imageLongEdge' || (key === 'multiple' && next.size.imageLongEdge != null));
    applySize(next, { preserveImagePlacement });
    if (key === 'fit' && oldSize[0] === next.width && oldSize[1] === next.height) {
      for (const row of allRows(next).filter(item => item.assetId && !item.fit && !item.locked)) {
        const geometry = editBox(row, placeImage(row, next.width, next.height, value), next.width, next.height, false);
        setRow(next, { ...row, ...geometry });
      }
    }
  });
}

async function imageInfo(file) {
  if (file.size > 64 * 1024 * 1024) throw new Error(`${file.name} 超过 64 MiB。`);
  const bitmap = await createImageBitmap(file);
  const asset = { assetId: newLocalId(), name: file.name, naturalWidth: bitmap.width, naturalHeight: bitmap.height };
  bitmap.close();
  await storage.putAsset(asset.assetId, file);
  return asset;
}

async function uploadImages(files, signal) {
  const submitted = [...files];
  if (submitted.length + state.backgrounds.length > 64) throw new Error('背景图最多 64 张。');
  const imported = [];
  for (const file of submitted) {
    signal?.throwIfAborted();
    imported.push(await imageInfo(file));
  }
  signal?.throwIfAborted();
  const selection = [];
  change(next => {
    if (next.backgrounds.length + imported.length > 64) throw new Error('背景图最多 64 张。');
    for (const asset of imported) {
      const row = makeBackground(next, asset);
      next.backgrounds.unshift(row);
      selection.push(row.id);
    }
    if (next.size.mode === 'rules' && next.size.ratio === 'first') applySize(next);
  }, selection);
}

function parsedInto(next, parsed, keepDimensions = false) {
  if (!keepDimensions && parsed.width && parsed.height && (parsed.width !== next.width || parsed.height !== next.height)) {
    const multiple = next.size.multiple;
    Object.assign(next.size, { mode: 'manual', manualWidth: parsed.width, manualHeight: parsed.height, multiple: 1 });
    applySize(next);
    next.size.multiple = multiple;
  }
  next.summary = parsed.summary || '';
  next.prefix = parsed.prefix || '';
  next.suffix = parsed.suffix || '';
  next.summaryMeta = parsed.summaryMeta;
  if (parsed.regions) {
    const sx = keepDimensions && parsed.width ? next.width / parsed.width : 1;
    const sy = keepDimensions && parsed.height ? next.height / parsed.height : 1;
    next.regions = parsed.regions.map(row => {
      const { x, y, width, height, type, caption, text, palette, tags, name, color, number, hidden, rotation } = row;
      return makeRegion(next, type, { x: x * sx, y: y * sy, width: width * sx, height: height * sy }, {
        caption, text, palette: palette || [], tags, hidden: Boolean(hidden), rotation, ...(name ? { name } : {}),
        ...(hex(color) ? { color } : {}), ...(Number.isInteger(number) && number > 0 ? { number } : {}),
      });
    });
  }
}

async function uploadOriginal(file) {
  const result = await readOriginal(file);
  const asset = await imageInfo(file);
  const next = copy(state);
  const row = makeBackground(next, asset, { id: 'original', number: 0, dim: 28, candidates: result.candidates, activeCandidate: '' });
  next.nextBackground--;
  row.sourceNote = result.warnings?.join(' · ') || (result.candidates.length ? '按 PNG 中的工作流推断候选。' : '这张 PNG 没有可恢复的布局。');
  next.original = row;
  next.size.mode = 'original';
  applySize(next);
  const active = result.candidates.filter(candidate => candidate.confidence === 'active');
  if (active.length === 1) {
    parsedInto(next, active[0].layout, true);
    row.activeCandidate = String(result.candidates.indexOf(active[0]));
    next.original.activeCandidate = row.activeCandidate;
  }
  inspector = 'region';
  commit(next, ['original']);
  notify(result.candidates.length ? `原图已载入 · ${result.candidates.length} 份排版` : '已载入原图作参考');
}

function applyCandidate(index) {
  const choice = state.original?.candidates?.[index];
  if (!choice) return;
  change(next => {
    parsedInto(next, choice.layout, true);
    next.original.activeCandidate = index;
  }, ['original']);
}

async function demo() {
  const next = createState();
  Object.assign(next, { width: 1024, height: 1536, summary: 'A vertical outdoor editorial poster about an alpine expedition, warm ivory sky above a dark teal mountain range, subtle film grain, restrained cream typography.' });
  Object.assign(next.size, { manualWidth: 1024, manualHeight: 1536 });
  if (!(await storage.getAsset('eagle-demo-mountain'))) {
    const response = await fetch('./mountain.webp');
    if (response.ok) await storage.putAsset('eagle-demo-mountain', await response.blob());
  }
  const bitmap = await createImageBitmap(await storage.getAsset('eagle-demo-mountain'));
  next.backgrounds.push(makeBackground(next, { assetId: 'eagle-demo-mountain', name: '山野之间 · 底图', naturalWidth: bitmap.width, naturalHeight: bitmap.height }, { dim: 14, fit: 'cover' }));
  bitmap.close();
  const geometry = [
    ['object', 48, 430, 928, 920, '高山与雾谷', 'Layered slate mountains and a warm mist-filled valley.'],
    ['character', 420, 1120, 176, 245, '徒步者', 'A lone hiker in a burnt-orange jacket facing the peaks.'],
    ['text', 80, 112, 864, 230, '主标题', 'Large dark graphite Chinese headline, left aligned.', '山野之间'],
    ['text', 86, 1335, 630, 130, '底部署名', 'Small warm ivory editorial footer, left aligned.', '在风起之前'],
  ];
  for (const [type, x, y, width, height, name, caption, text = ''] of geometry) next.regions.unshift(makeRegion(next, type, { x, y, width, height }, { name, caption, text }));
  inspector = 'region';
  return next;
}

function download(data, name, mime = 'text/plain;charset=utf-8') {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

const dialog = byId('layout-dialog');
const dialogInput = byId('dialog-content');
function dialogError(message = '') {
  const output = byId('dialog-error');
  output.textContent = message;
  output.hidden = !message;
}

function openDialog(mode) {
  dialogMode = mode;
  dialogError();
  const importing = mode === 'import';
  byId('dialog-title').textContent = importing ? '导入布局' : '导出布局';
  byId('export-tabs').hidden = importing;
  byId('import-file-button').hidden = !importing;
  byId('download-layout').hidden = importing;
  byId('download-draft-json').hidden = true;
  byId('dialog-hint').textContent = '可以粘贴 MOSS 提示词、布局草稿、JSON 代码块或整图描述。';
  byId('apply-dialog').textContent = importing ? '检查并导入' : '复制';
  byId('apply-dialog').disabled = false;
  byId('apply-dialog').hidden = false;
  dialogInput.hidden = false;
  dialogInput.readOnly = !importing;
  dialogInput.value = '';
  importReview = null;
  byId('import-review').hidden = true;
  byId('preview-result').hidden = true;
  if (!dialog.open) dialog.showModal();
  if (!importing) refreshOutput();
  else dialogInput.focus();
}

async function refreshOutput() {
  const revision = ++outputRevision;
  dialogError();
  previewBlob = null;
  const tabs = all('[data-format]', byId('export-tabs'));
  if (nodeEmbed) {
    const hasWrapper = Boolean(state.prefix.trim() || state.suffix.trim());
    const hasVisibleRegion = state.regions.some(region => !region.hidden);
    const hasDistinctPrompt = hasWrapper || (!hasVisibleRegion && Boolean(state.summary.trim()));
    for (const tab of tabs) {
      const format = tab.dataset.format;
      tab.hidden = format === 'compiled' ? !hasDistinctPrompt : !nodeExportFormats.has(format);
      if (format === 'compiled') tab.textContent = hasWrapper ? '带前后缀的提示词' : '纯文本提示词';
      if (tab.hidden && format === exportFormat) exportFormat = 'moss';
    }
  }
  const isPreview = exportFormat === 'preview';
  const copyButton = byId('apply-dialog');
  const downloadButton = byId('download-layout');
  const preview = byId('preview-result');
  copyButton.hidden = isPreview;
  copyButton.disabled = false;
  downloadButton.disabled = false;
  byId('download-draft-json').hidden = exportFormat !== 'draft';
  dialogInput.hidden = isPreview;
  preview.hidden = true;
  for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.format === exportFormat));
  const hints = {
    compiled: '中心原点 · yxyx · 宽高需与模型生成设置一致',
    generic: '左上原点 · xyxy · 保留宽高和绕中心顺时针旋转的角度',
    moss: 'MOSS 模型格式 · 中心原点 yxyx · 旋转区域按外接矩形输出',
    preview: `画布原尺寸 ${state.width}×${state.height} · 含可见参考图和区域标注`,
    bounds: 'ComfyUI BOUNDING_BOX · 左上原点的像素框',
    items: 'ComfyUI ARRAY · yxyx 归一化坐标 (0–1000)',
    width: '最终画布宽度 (px)', height: '最终画布高度 (px)',
    draft: '左上原点 · xyxy · 含宽高，可回导继续编辑',
  };
  byId('dialog-hint').textContent = hints[exportFormat];
  try {
    if (isPreview) {
      downloadButton.disabled = true;
      byId('dialog-hint').textContent += ' · 正在渲染…';
      const blob = await renderPreview(state, assetURL);
      if (revision !== outputRevision || dialogMode !== 'export') return;
      previewBlob = await embedLayout(blob, state);
      if (revision !== outputRevision || dialogMode !== 'export') return;
      if (imagePreviewURL) URL.revokeObjectURL(imagePreviewURL);
      imagePreviewURL = URL.createObjectURL(previewBlob);
      preview.src = imagePreviewURL;
      preview.hidden = false;
      downloadButton.disabled = false;
      byId('dialog-hint').textContent = hints.preview;
      return;
    }
    if (exportFormat === 'compiled' || exportFormat === 'moss') {
      if (state.width % 16 || state.height % 16) throw new Error('MOSS 生成需要宽和高都是 16 的倍数。请到「画布」调整后再导出。');
      dialogInput.value = exportFormat === 'moss' ? mossJSON(state) : compile(state);
      const regions = state.regions.filter(row => !row.hidden);
      const needsCaption = regions.filter(row => !row.caption?.trim()).length;
      const needsText = regions.filter(row => row.type === 'text' && !row.text?.trim()).length;
      const hints = [
        regions.length && !state.summary.trim() ? '整体描述为空' : '',
        needsCaption ? `${needsCaption} 个区域缺描述` : '',
        needsText ? `${needsText} 个文字框未填画面文字` : '',
      ].filter(Boolean);
      if (hints.length) byId('dialog-hint').textContent += ` · ${hints.join('、')}`;
    } else if (exportFormat === 'generic') dialogInput.value = genericJSON(state);
    else if (exportFormat === 'draft') dialogInput.value = wrappedDraft(state);
    else if (exportFormat === 'bounds' || exportFormat === 'items') {
      const values = outputs(state);
      dialogInput.value = JSON.stringify(exportFormat === 'bounds' ? values.boundingBoxes : values.elements, null, 2);
      if (exportFormat === 'items' && values.characterBoxes) byId('dialog-hint').textContent += ` · 角色序号 ${values.characterBoxes}`;
    } else dialogInput.value = String(state[exportFormat]);
  } catch (error) {
    dialogInput.value = '';
    copyButton.disabled = true;
    downloadButton.disabled = true;
    dialogError(error.message);
  }
}

function applyParsedLayout(parsed) {
  const next = copy(state);
  parsedInto(next, parsed);
  commit(next, []);
  notify(`已导入 ${parsed.regions?.length || 0} 个区域`);
}

function reviewImport(parsed, adjustable, resetSize) {
  const width = parsed.width || state.width;
  const height = parsed.height || state.height;
  const size = `${width} × ${height}`;
  const warnings = [
    parsed.inferred ? `推算画布尺寸 ${size}` : `画布 ${size}`,
    parsed.recovered ? `从不完整文本恢复 ${parsed.regions.length} 个框` : `${parsed.regions?.length || 0} 个区域`,
    ...(parsed.warnings || []),
  ];
  const svg = byId('import-review-canvas');
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const frame = document.createElementNS(svg.namespaceURI, 'rect');
  frame.setAttribute('width', width);
  frame.setAttribute('height', height);
  frame.setAttribute('fill', '#1c2732');
  svg.append(frame);
  for (const row of (parsed.regions || []).slice().reverse().filter(row => !row.hidden)) {
    const box = document.createElementNS(svg.namespaceURI, 'rect');
    for (const key of boxKeys) box.setAttribute(key, row[key]);
    box.setAttribute('fill', REGION_COLORS[row.type]);
    box.setAttribute('fill-opacity', '.14');
    box.setAttribute('stroke', REGION_COLORS[row.type]);
    box.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(box);
  }
  byId('import-review-detail').textContent = warnings.join(' · ');
  byId('import-review').hidden = false;
  byId('import-review-size').hidden = !adjustable;
  if (resetSize) {
    byId('import-review-width').value = width;
    byId('import-review-height').value = height;
  }
  byId('apply-dialog').textContent = '应用预览排版';
  importReview = parsed;
}

function clearImportReview() {
  if (dialogMode !== 'import') return;
  importReview = null;
  byId('import-review').hidden = true;
  byId('apply-dialog').textContent = '检查并导入';
  byId('apply-dialog').disabled = false;
  dialogError();
}

const actions = {
  'new-project': () => { if (window.confirm('新建布局？当前布局可撤销。')) commit(createState(), []); },
  demo: async () => commit(await demo(), []),
  'import-project': () => byId('project-file').click(),
  'save-project': () => library.downloadProject(),
  'all-regions': () => selectRows(state.regions, false),
  'invert-regions': () => selectRows(state.regions, true),
  'all-images': () => selectRows(state.backgrounds, false),
  'invert-images': () => selectRows(state.backgrounds, true),
  'layer-visible': (_, row) => change(next => setRow(next, { ...row, hidden: !row.hidden })),
  'layer-lock': (_, row) => change(next => setRow(next, { ...row, locked: !row.locked })),
  'aspect-ratio': () => {
    const row = selected.length === 1 ? findRow(selected[0]) : null;
    if (row && !row.locked) change(next => setRow(next, { ...row, keepAspectRatio: !keepsAspectRatio(row, next.size.fit) }));
  },
  'layer-solo': (control, row) => {
    if (!row || row.hidden) return;
    const restoreFocus = document.activeElement === control;
    soloId = soloId === row.id ? null : row.id;
    if (soloId) {
      only = false;
      if (selectedTool !== 'select' && selectedTool !== row.type) selectedTool = 'select';
      setCanvasPreview(false);
      select(row.id, false);
    } else render();
    if (restoreFocus) query(`[data-layer="${CSS.escape(row.id)}"] [data-action="layer-solo"]`)?.focus({ preventScroll: true });
  },
  'field-lock': node => {
    const row = findRow(selected[0]);
    if (!row) return;
    const key = node.dataset.key;
    change(next => setRow(next, { ...row, locks: { ...row.locks, [key]: !row.locks?.[key] } }));
  },
  delete: deleteSelection,
  hide: () => setVisibility(true),
  show: () => setVisibility(false),
  copy: copyLayers,
  duplicate: () => { copyLayers(); pasteLayers(); },
  paste: pasteLayers,
  'image-sizing': setImageSizing,
  'image-reset': () => placeSelectedImages(),
  'image-cover': () => placeSelectedImages('cover'),
  'prompt-library': () => library.openPrompt(),
  'renumber-regions': () => reorderNumbers('regions'),
  'renumber-images': () => reorderNumbers('backgrounds'),
  color: () => {
    const input = document.createElement('input');
    input.type = 'color';
    input.value = findRow(selected[0])?.color || REGION_COLORS.object;
    input.className = 'color-picker-anchor';
    document.body.append(input);
    input.onchange = () => { changeRows(row => row.assetId || isFieldLocked(row, 'color') ? row : { ...row, color: input.value }); input.remove(); };
    input.onblur = () => setTimeout(() => input.remove(), 300);
    input.click();
  },
};
for (const type of REGION_TYPES) {
  actions[`type-${type}`] = () => changeRows(row => row.assetId || isFieldLocked(row, 'type') ? row : { ...row, type });
}

document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]');
  const layer = event.target.closest('[data-layer]');
  const menu = byId('context-menu');
  if (target && actions[target.dataset.action]) {
    event.preventDefault();
    const fromMenu = menu.contains(target);
    const keepMenu = fromMenu && ['hide', 'delete'].includes(target.dataset.action);
    const coords = menu.getBoundingClientRect();
    actions[target.dataset.action](target, layer && findRow(layer.dataset.layer))?.catch?.(notify);
    if (keepMenu && confirmation) openContext(coords.x, coords.y);
    else menu.hidden = true;
    const projectMenu = target.closest('#project-menu');
    if (projectMenu) projectMenu.open = false;
    return;
  }
  if (!menu.contains(event.target)) menu.hidden = true;
  if (layer) selectLayer(layer, multi || event.ctrlKey || event.metaKey || event.shiftKey);
  for (const details of all('details.menu[open]')) if (!details.contains(event.target)) details.open = false;
});
document.addEventListener('input', event => {
  const input = event.target;
  if (input.dataset.global) stageTextDraft(input.dataset.global, input.value);
  const field = input.dataset.region || input.dataset.image;
  if (selected[0] && ['name', 'caption', 'text'].includes(field)) stageTextDraft(field, input.value, selected[0]);
});
window.addEventListener('pagehide', flushTextDraft);

document.addEventListener('change', event => {
  const input = event.target;
  if (input.dataset.region || input.dataset.image) {
    patchField(input.dataset.region || input.dataset.image, input.type === 'checkbox' ? input.checked : input.value);
  }
  if (input.dataset.global) change(next => { next[input.dataset.global] = input.value; });
  if (input.dataset.size === 'imageLongEdge') {
    if (input.validity.badInput) notify('请输入有效的长边目标。');
    else changeSize('imageLongEdge', input.value);
    input.value = state.size.imageLongEdge ?? '';
  } else if (input.dataset.size) changeSize(input.dataset.size, input.value);
  if (input.dataset.guide) {
    const key = input.dataset.guide;
    if (key === 'vanishingX' || key === 'vanishingY') {
      const value = Number.isFinite(input.valueAsNumber) ? clamp(Math.round(input.valueAsNumber), 0, 100) : state.guides[key];
      input.value = value;
      change(next => { next.guides[key] = value; });
      return;
    }
    const value = input.type === 'checkbox' ? input.checked : input.type === 'number' ? (Number(input.value) > 1 ? clamp(Number(input.value), 2, 20) : 0) : input.value;
    change(next => { next.guides[key] = value; });
  }
});
query('[data-image="dim"]').addEventListener('input', event => {
  const row = findRow(selected[0]);
  if (!row || isFieldLocked(row, 'dim')) return;
  const next = copy(state);
  setRow(next, { ...row, dim: Number(event.target.value) });
  byId('image-dim-value').textContent = `${event.target.value}%`;
  canvas.render(next);
});

const referenceStack = byId('reference-stack');
const assetDropType = 'application/x-comfy-asset-info';
const uriDropTypes = ['text/uri-list', 'text/x-moz-url'];
function isReferenceDrag(transfer) {
  return !currentDrag && Array.from(transfer?.types || []).some(type =>
    ['Files', assetDropType, ...uriDropTypes, 'text/html', 'text/plain'].includes(type));
}

function droppedReferenceAsset(transfer) {
  let info;
  try { info = JSON.parse(transfer.getData(assetDropType)); } catch { /* URL-only preview */ }
  if (info?.media_kind && info.media_kind !== 'image') return null;
  const prefix = location.pathname.match(/^(.*?)(?:\/api)?\/eagle_moss_layout\/studio\/index\.html$/)?.[1] || '';
  const viewPaths = [prefix + '/api/view', prefix + '/view'];
  const contentRoot = prefix + '/api/assets/';
  const uris = uriDropTypes.flatMap(type => transfer.getData(type).split(/\r?\n/));
  const template = document.createElement('template');
  template.innerHTML = transfer.getData('text/html');
  uris.unshift(info?.media_url);
  uris.push(template.content.querySelector('img')?.getAttribute('src'), transfer.getData('text/plain'));
  let viewInfo;
  for (const value of uris) {
    if (typeof value !== 'string' || !value.trim() || value.startsWith('#')) continue;
    let url;
    try { url = new URL(value, location.href); } catch { continue; }
    if (url.origin !== location.origin || url.username || url.password) continue;
    if (url.pathname.startsWith(contentRoot) && /^[\w-]+\/content$/.test(url.pathname.slice(contentRoot.length))) {
      return { url: url.pathname, name: info?.filename || info?.display_name };
    }
    if (viewPaths.includes(url.pathname)) viewInfo = Object.fromEntries(url.searchParams);
  }
  const source = viewInfo || info;
  if (typeof source?.filename !== 'string' || !source.filename.trim() ||
      !['input', 'output', 'temp'].includes(source.type || 'output')) return null;
  const query = new URLSearchParams({ filename: source.filename, subfolder: source.subfolder || '', type: source.type || 'output' });
  return { url: viewPaths[0] + '?' + query, name: source.filename };
}

async function importReferenceDrop(transfer) {
  const files = Array.from(transfer.files);
  if (files.length) {
    const images = files.filter(file => !file.type || file.type.startsWith('image/'));
    if (!images.length) throw new Error('请选择图像文件。');
    return uploadImages(images);
  }
  const asset = droppedReferenceAsset(transfer);
  if (!asset) throw new Error('请拖入本地图像文件或 ComfyUI 预览图。');
  const response = await fetch(asset.url, { redirect: 'error' });
  if (!response.ok) throw new Error(`读取参考图失败（HTTP ${response.status}）。`);
  const blob = await response.blob();
  let name = typeof asset.name === 'string' && asset.name.split(/[\\/]/).pop() || 'reference';
  if (!/\.[a-z\d]+$/i.test(name)) {
    const ext = { 'image/png':'png', 'image/jpeg':'jpg', 'image/webp':'webp', 'image/gif':'gif', 'image/bmp':'bmp', 'image/avif':'avif' }[blob.type];
    if (ext) name += '.' + ext;
  }
  return uploadImages([new File([blob], name, { type: blob.type })]);
}

for (const type of ['dragenter', 'dragover']) {
  referenceStack.addEventListener(type, event => {
    if (!isReferenceDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const allowed = event.dataTransfer.effectAllowed;
    if (allowed === 'link' || allowed === 'linkMove') event.dataTransfer.dropEffect = 'link';
    else if (allowed === 'move') event.dataTransfer.dropEffect = 'move';
    else if (allowed !== 'none') event.dataTransfer.dropEffect = 'copy';
    referenceStack.classList.add('is-dragover');
  });
}
referenceStack.addEventListener('dragleave', event => {
  if (!referenceStack.contains(event.relatedTarget)) referenceStack.classList.remove('is-dragover');
});
referenceStack.addEventListener('drop', event => {
  referenceStack.classList.remove('is-dragover');
  if (!isReferenceDrag(event.dataTransfer)) return;
  event.preventDefault();
  event.stopPropagation();
  importReferenceDrop(event.dataTransfer).catch(notify);
});

for (const id of ['layer-list', 'image-list', 'original-list']) {
  const list = byId(id);
  list.addEventListener('dragstart', event => {
    const layer = event.target.closest('[data-layer]');
    if (!layer || !layer.draggable) return;
    currentDrag = layer.dataset.layer;
    event.dataTransfer.setData('text/plain', currentDrag);
    event.dataTransfer.effectAllowed = 'move';
  });
  list.addEventListener('dragover', event => {
    const source = findRow(currentDrag);
    const target = findRow(event.target.closest('[data-layer]')?.dataset.layer);
    if (source && target && rowGroup(source) === rowGroup(target)) event.preventDefault();
  });
  list.addEventListener('drop', event => {
    event.preventDefault();
    const source = findRow(currentDrag);
    const element = event.target.closest('[data-layer]');
    const target = findRow(element?.dataset.layer);
    if (!source || !target || source.id === target.id || rowGroup(source) !== rowGroup(target)) return;
    const group = rowGroup(source);
    const rect = element.getBoundingClientRect();
    change(next => {
      const rows = next[group].filter(row => row.id !== source.id);
      const index = rows.findIndex(row => row.id === target.id) + Number(event.clientY > rect.y + rect.height / 2);
      rows.splice(index, 0, source);
      next[group] = rows;
    });
    currentDrag = null;
  });
  list.addEventListener('dragend', () => { currentDrag = null; });
  list.addEventListener('dblclick', event => {
    const row = findRow(event.target.closest('[data-layer]')?.dataset.layer);
    if (!row || row.id === 'original' || isFieldLocked(row, 'number')) return;
    select(row.id, false);
    query(`[data-${row.assetId ? 'image' : 'region'}="number"]`)?.select();
  });
}

const keyTools = { v: 'select', 1: 'object', 2: 'text', 3: 'character' };
function selectLayer(layer, additive) {
  const row = findRow(layer.dataset.layer);
  if (!row) return;
  if (selectedTool !== 'select' && selectedTool !== row.type) selectedTool = 'select';
  select(row.id, additive);
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.target.matches('input,textarea,select,[contenteditable]') || dialog.open || query('dialog[open]') || query('.eagle-prompt-window:not([hidden])')) return;
  const key = event.key.toLowerCase();
  const mod = event.ctrlKey || event.metaKey;
  if (mod && ['z', 'y', 'c', 'v', 'a'].includes(key)) {
    if (key === 'c' && !selected.length) return;
    if (key === 'v' && !clipboard.length) return;
    event.preventDefault();
    if (key === 'z') restore(event.shiftKey ? 'redo' : 'undo');
    if (key === 'y') restore('redo');
    if (key === 'c') copyLayers();
    if (key === 'v') pasteLayers();
    if (key === 'a') selectRows(state.regions, false);
  } else if (!mod && keyTools[key]) setTool(keyTools[key]);
  if (key === 'delete' || key === 'backspace') { event.preventDefault(); deleteSelection(); }
  if (key === 'escape') {
    byId('context-menu').hidden = true;
    if (soloId) { soloId = null; render(); }
    else select(null, false);
    return;
  }
  const row = event.target.closest('[data-layer]');
  if (row && !event.target.closest('button') && (key === 'enter' || key === ' ')) {
    event.preventDefault();
    selectLayer(row, multi || mod);
  }
});

for (const tab of all('[data-panel]')) tab.onclick = () => { inspector = tab.dataset.panel; renderInspector(); };
query('[data-size="imageLongEdge"]').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  event.currentTarget.blur();
});
byId('canvas-text-shadow').onchange = event => {
  const enabled = event.currentTarget.checked;
  change(next => { next.textShadow = enabled; });
};
for (const tool of all('[data-tool]', byId('drawing-tools'))) tool.onclick = () => setTool(tool.dataset.tool);
byId('undo').onclick = () => restore('undo');
byId('redo').onclick = () => restore('redo');
byId('toggle-grid').onclick = () => toggleGuide('grid');
byId('toggle-snap').onclick = () => toggleGuide('snap');
byId('toggle-only').onclick = () => {
  only = !only;
  if (only && selectedTool === 'select') setTool(lastTool);
  else render();
};
byId('toggle-multi').onclick = () => { multi = !multi; render(); };
byId('toggle-preview').onclick = event => {
  setCanvasPreview(event.currentTarget.getAttribute('aria-pressed') !== 'true');
};
byId('add-region').onclick = addBox;
byId('delete-region').onclick = deleteSelection;
byId('presets').onclick = () => library.openPresets()?.catch?.(notify);
byId('prompt-library').onclick = () => library.openPrompt()?.catch?.(notify);
byId('upload-reference').onclick = () => byId('reference-file').click();
byId('upload-original').onclick = () => { byId('project-menu').open = false; byId('original-file').click(); };
byId('reference-file').onchange = event => { uploadImages(event.target.files).catch(notify); event.target.value = ''; };
byId('original-file').onchange = event => { if (event.target.files[0]) uploadOriginal(event.target.files[0]).catch(notify); event.target.value = ''; };
byId('original-candidates').onchange = event => { if (event.target.value !== '') applyCandidate(event.target.value); };
byId('project-file').onchange = event => { if (event.target.files[0]) library.importProject(event.target.files[0]).catch(notify); event.target.value = ''; };
byId('import-layout').onclick = () => { byId('project-menu').open = false; openDialog('import'); };
byId('export-layout').onclick = () => openDialog('export');
byId('close-dialog').onclick = () => dialog.close();
dialog.addEventListener('close', () => {
  ++outputRevision;
  if (imagePreviewURL) URL.revokeObjectURL(imagePreviewURL);
  imagePreviewURL = null;
});
byId('import-file-button').onclick = () => byId('layout-file').click();
byId('layout-file').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > 16 * 1024 * 1024) { dialogError('布局文件超过 16 MiB。'); return; }
  dialogInput.value = await file.text();
  clearImportReview();
};
dialogInput.addEventListener('input', clearImportReview);
for (const axis of ['width', 'height']) byId(`import-review-${axis}`).oninput = () => {
  const width = Number(byId('import-review-width').value);
  const height = Number(byId('import-review-height').value);
  try {
    if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= MAX_CANVAS_SIZE)) {
      throw new Error('请输入大于 0 的原画布宽高。');
    }
    reviewImport(parseLayout(dialogInput.value, { width, height }), true, false);
    dialogError();
    byId('apply-dialog').disabled = false;
  } catch (error) {
    dialogError(error.message);
    byId('apply-dialog').disabled = true;
  }
};
for (const tab of all('[data-format]')) tab.onclick = () => { exportFormat = tab.dataset.format; refreshOutput(); };
byId('apply-dialog').onclick = async () => {
  if (dialogMode === 'import') {
    try {
      if (importReview) {
        applyParsedLayout(importReview);
        dialog.close();
        return;
      }
      const parsed = parseLayout(dialogInput.value);
      if (parsed.inferred || parsed.recovered || parsed.warnings?.length) {
        reviewImport(parsed, parsed.inferred, true);
        return;
      }
      applyParsedLayout(parsed);
      dialog.close();
    }
    catch (error) { dialogError(error.message); }
    return;
  }
  try { await navigator.clipboard.writeText(dialogInput.value); notify('已复制'); }
  catch { dialogInput.focus(); dialogInput.select(); notify('请按 Ctrl+C 复制选中文本'); }
};
byId('download-layout').onclick = () => {
  if (exportFormat === 'preview') {
    if (previewBlob) download(previewBlob, 'eagle-layout-preview.png');
  } else {
    const json = ['bounds', 'items', 'moss', 'generic'].includes(exportFormat);
    download(dialogInput.value, `eagle-layout-${exportFormat}.${json ? 'json' : 'txt'}`, json ? 'application/json' : undefined);
  }
};
byId('download-draft-json').onclick = () => download(draft(state), 'eagle-layout-draft.json', 'application/json');

const upstreamTimers = new Map();
const upstreamStatus = byId('upstream-status');
for (const key of ['size', 'prompt']) byId(`upstream-${key}`).addEventListener('input', event => {
  clearTimeout(upstreamTimers.get(key));
  const value = event.target.value.trim();
  upstreamTimers.set(key, setTimeout(() => {
    try {
      if (key === 'prompt') {
        if (value) applyParsedLayout(parseLayout(value, { width: state.width, height: state.height }));
        else change(next => parsedInto(next, { regions: [] }), []);
      } else if (value) {
        const dimensions = value.match(/^(\d+)\s*[x×*]\s*(\d+)$/i);
        const payload = dimensions ? { width: dimensions[1], height: dimensions[2] } : JSON.parse(value);
        const next = copy(state);
        const width = payload.width ?? payload['宽度'] ?? payload['宽'];
        const height = payload.height ?? payload['高度'] ?? payload['高'];
        const length = payload.length ?? payload['缩放长度'];
        if (width && height) Object.assign(next.size, { mode: 'manual', manualWidth: Number(width), manualHeight: Number(height) });
        else if (length) Object.assign(next.size, { mode: 'rules', length: Number(length) });
        else throw new Error('请输入宽×高或含 width / height / length 的 JSON。');
        applySize(next);
        commit(next);
      }
      upstreamStatus.textContent = '上游变更已应用';
    } catch (error) { upstreamStatus.textContent = error.message; }
  }, 120));
});

async function referenceUploadBody(blob, row) {
  const maxPixels = 32 * 1024 * 1024;
  const maxBytes = 64 * 1024 * 1024;
  if (row.naturalWidth * row.naturalHeight <= maxPixels && blob.size <= maxBytes) return blob;
  // Keep the original in browser storage and transfer a preview-sized copy.
  const scale = Math.min(1, 4096 / Math.max(row.naturalWidth, row.naturalHeight));
  const image = await createImageBitmap(blob, {
    resizeWidth: Math.max(1, Math.floor(row.naturalWidth * scale)),
    resizeHeight: Math.max(1, Math.floor(row.naturalHeight * scale)),
    resizeQuality: 'high',
  });
  const thumbnail = document.createElement('canvas');
  try {
    thumbnail.width = image.width;
    thumbnail.height = image.height;
    thumbnail.getContext('2d').drawImage(image, 0, 0);
    const preview = await new Promise(resolve => thumbnail.toBlob(resolve, 'image/webp', .92));
    if (!preview || preview.size > maxBytes) throw new Error('无法生成可上传的参考图预览。');
    return preview;
  } finally {
    image.close();
    thumbnail.width = thumbnail.height = 0;
  }
}

async function uploadReference(row) {
  if (!referenceUploads.has(row.assetId)) {
    const upload = (async () => {
      const asset = await storage.getAsset(row.assetId);
      if (!asset) throw new Error('本地参考图已丢失，请重新添加。');
      const response = await fetch('../assets', { method: 'POST', body: await referenceUploadBody(asset, row) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const { asset: digest } = await response.json();
      if (!digestId(digest)) throw new Error('服务器返回的参考图编号无效。');
      for (const current of allRows()) {
        if (current.assetId === row.assetId) current.serverAsset = digest;
      }
      return digest;
    })().catch(error => {
      throw new Error(`保存参考图「${row.name}」失败：${error.message}`);
    }).finally(() => referenceUploads.delete(row.assetId));
    referenceUploads.set(row.assetId, upload);
  }
  return referenceUploads.get(row.assetId);
}

async function prepareLayout(includeHidden = false) {
  const snapshot = snapshotDraft();
  const saved = new Map();
  for (const row of allRows(snapshot)) {
    if (!row.assetId || digestId(row.serverAsset) || (row.hidden && !includeHidden)) continue;
    if (!saved.has(row.assetId)) saved.set(row.assetId, await uploadReference(row));
    row.serverAsset = saved.get(row.assetId);
  }
  return { state: snapshot, draft: snapshotDraft() };
}

function setupPromptAssist() {
  const trigger = byId('prompt-assist');
  const dialog = byId('prompt-assist-dialog');
  const form = byId('prompt-assist-form');
  const fields = byId('prompt-assist-fields');
  const brief = byId('prompt-assist-request');
  const generate = byId('prompt-assist-generate');
  const apply = byId('prompt-assist-apply');
  const status = byId('prompt-assist-status');
  const preview = byId('prompt-assist-preview');
  let nextId = 0;
  let active;
  let proposal;

  function projectVersion(project) {
    // Uploading a local preview can add a server digest without changing the layout.
    return JSON.stringify(project, (key, value) => key === 'serverAsset' ? undefined : value);
  }

  function showStatus(message, error = false) {
    status.textContent = message;
    status.hidden = !message;
    status.toggleAttribute('data-error', error);
  }

  function finishRequest() {
    clearTimeout(active?.timer);
    active = null;
    fields.disabled = false;
    generate.disabled = false;
    generate.textContent = '生成草案';
  }

  function clearProposal() {
    proposal = null;
    preview.replaceChildren();
    preview.hidden = true;
    apply.hidden = true;
  }

  function reset(message = '') {
    const interrupted = Boolean(active || proposal);
    finishRequest();
    clearProposal();
    showStatus(interrupted ? message : '', interrupted && Boolean(message));
  }

  function buildProposal(suggestion, request) {
    const next = snapshotDraft();
    const entries = [];
    if (typeof suggestion?.summary === 'string' && suggestion.summary.trim() &&
        suggestion.summary !== next.summary && (!request.onlyMissing || !next.summary.trim())) {
      next.summary = suggestion.summary;
      entries.push(['整体描述', suggestion.summary]);
    }
    if (!next.regions.length && Array.isArray(suggestion?.new_regions)) {
      const newIds = new Set();
      for (const row of suggestion.new_regions) {
        if (!row || typeof row.id !== 'string' || !row.id || newIds.has(row.id) || !REGION_TYPES.includes(row.type)) continue;
        const region = makeRegion(next, row.type, row, {
          id: row.id, name: textValue(row.name), caption: textValue(row.caption),
        });
        newIds.add(region.id);
        next.regions.push(region);
        entries.push([region.name, region.caption]);
      }
    }
    const captions = new Map((Array.isArray(suggestion?.regions) ? suggestion.regions : [])
      .filter(row => typeof row?.id === 'string' && typeof row.caption === 'string' && row.caption.trim())
      .map(row => [row.id, row.caption]));
    for (const row of next.regions) {
      const caption = captions.get(row.id);
      if (!caption || caption === row.caption || row.hidden || isFieldLocked(row, 'caption') ||
          (request.onlyMissing && row.caption.trim())) continue;
      row.caption = caption;
      entries.push([row.name, caption]);
    }
    return { next, entries };
  }

  function receive(message) {
    if (!active || message.requestId !== active.id) return;
    const request = active;
    finishRequest();
    if (projectVersion(snapshotDraft()) !== request.version) {
      showStatus('布局已更改，请重新生成草案。', true);
      return;
    }
    if (message.error) {
      showStatus(textValue(message.error) || '无法生成模型草案。', true);
      return;
    }
    const { next, entries } = buildProposal(message.suggestion, request);
    if (!entries.length) {
      showStatus('模型没有返回可应用的文案。');
      return;
    }
    proposal = { version: request.version, next };
    for (const [label, content] of entries) {
      const row = document.createElement('div');
      const heading = document.createElement('strong');
      const paragraph = document.createElement('p');
      heading.textContent = label;
      paragraph.textContent = content;
      row.append(heading, paragraph);
      preview.append(row);
    }
    showStatus('请预览后应用。');
    preview.hidden = false;
    apply.hidden = false;
  }

  trigger.hidden = false;
  trigger.onclick = () => dialog.showModal();
  byId('prompt-assist-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => reset());
  form.addEventListener('input', () => {
    if (proposal) {
      clearProposal();
      showStatus('需求已更改，请重新生成草案。');
    }
  });
  form.onsubmit = async event => {
    event.preventDefault();
    if (active) return;
    const description = brief.value.trim();
    const useReference = byId('prompt-assist-reference').checked;
    clearProposal();
    if (!description && !useReference) {
      showStatus('请填写需求，或选择发送参考图。', true);
      brief.focus();
      return;
    }

    const source = snapshotDraft();
    const request = { id: ++nextId, version: projectVersion(source), onlyMissing: byId('prompt-assist-missing').checked };
    const message = {
      type: 'eagle-layout:assist', requestId: request.id, request: description,
      scene_mode: byId('prompt-assist-scene').value, language: byId('prompt-assist-language').value,
      fill_policy: request.onlyMissing ? 'missing' : 'rewrite', use_reference: useReference,
      state: { ...source, original: null, backgrounds: [] },
    };
    active = request;
    fields.disabled = true;
    generate.disabled = true;
    generate.textContent = '生成中…';
    showStatus('正在等待模型生成…');
    request.timer = setTimeout(() => {
      finishRequest();
      showStatus('等待模型响应超时，请重试。', true);
    }, 5 * 60 * 1000);
    try {
      if (useReference) {
        const reference = [source.original, ...source.backgrounds.toReversed()]
          .find(row => row && !row.hidden && (row.assetId || digestId(row.serverAsset)));
        if (reference) {
          if (!digestId(reference.serverAsset)) reference.serverAsset = await uploadReference(reference);
          if (reference === source.original) message.state.original = reference;
          else message.state.backgrounds = [reference];
        }
      }
      if (active !== request) return;
      if (projectVersion(snapshotDraft()) !== request.version) throw new Error('布局已更改，请重新生成草案。');
      window.parent.postMessage(message, location.origin);
    } catch (error) {
      if (active !== request) return;
      finishRequest();
      showStatus(error.message, true);
    }
  };
  apply.onclick = () => {
    if (!proposal) return;
    if (projectVersion(snapshotDraft()) !== proposal.version) {
      reset('布局已更改，请重新生成草案。');
      return;
    }
    commit(proposal.next);
    dialog.close();
    notify('文案已应用到草稿。');
  };
  return { receive, reset };
}

const promptAssist = nodeEmbed ? setupPromptAssist() : null;
const readUpstream = byId('read-upstream-references');
let nextReferenceRequest = 0;
let referenceRead;

function finishReferenceRead(request) {
  if (!request || referenceRead !== request) return;
  clearTimeout(request.timer);
  request.controller.abort();
  referenceRead = null;
  readUpstream.disabled = false;
  readUpstream.textContent = '读取上游';
}

async function importUpstreamReferences(message) {
  const request = referenceRead;
  if (!request || message.requestId !== request.id) return;
  const { signal } = request.controller;
  try {
    if (message.error) throw new Error(message.error);
    if (!Array.isArray(message.images) || !message.images.length) throw new Error('上游没有可读取的图像。');
    if (message.images.length + state.backgrounds.length > 64) throw new Error('背景图最多 64 张。');
    const files = [];
    for (const image of message.images) {
      const url = new URL(image.url, location.href);
      if (url.origin !== location.origin) throw new Error('无法读取当前 ComfyUI 之外的图像。');
      const response = await fetch(url, { signal, redirect: 'error', cache: 'no-store' });
      if (!response.ok) throw new Error(`无法读取参考图「${image.name}」`);
      const blob = await response.blob();
      files.push(new File([blob], image.name, { type: blob.type }));
    }
    await uploadImages(files, signal);
    notify(`已复制 ${files.length} 张图到参考图层。`);
  } catch (error) {
    if (!signal.aborted) notify(error);
  } finally {
    finishReferenceRead(request);
  }
}

if (nodeEmbed) {
  readUpstream.hidden = false;
  readUpstream.onclick = () => {
    if (referenceRead) return;
    const request = { id: ++nextReferenceRequest, controller: new AbortController() };
    referenceRead = request;
    readUpstream.disabled = true;
    readUpstream.textContent = '读取中…';
    request.timer = setTimeout(() => {
      finishReferenceRead(request);
      notify('读取上游图像超时，请重试。');
    }, 45000);
    window.parent.postMessage({ type: 'eagle-layout:read-references', requestId: request.id }, location.origin);
  };
}

if (embed) {
  byId('apply-node').hidden = false;
  window.addEventListener('message', async event => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    const message = event.data;
    if (message?.type === 'eagle-layout:assisted') {
      promptAssist?.receive(message);
      return;
    }
    if (nodeEmbed && message?.type === 'eagle-layout:references') {
      await importUpstreamReferences(message);
      return;
    }
    if (nodeEmbed && message?.type === 'eagle-layout:prepare') {
      const response = { type: 'eagle-layout:prepared', requestId: message.requestId };
      try { Object.assign(response, await prepareLayout()); }
      catch (error) { response.error = error.message; notify(error); }
      window.parent.postMessage(response, location.origin);
      return;
    }
    if (message?.type !== 'eagle-layout:init') return;
    finishReferenceRead(referenceRead);
    promptAssist?.reset('布局已切换，请重新生成草案。');
    try {
      state = message.state ? normalizeProject(message.state) : createState();
      clearTextDraft();
      history = createHistory();
      renumberFloor(state);
      selected = [];
      soloId = null;
      render();
    } catch (error) { notify(error); }
  });
  byId('apply-node').onclick = async event => {
    const apply = event.currentTarget;
    apply.disabled = true;
    apply.textContent = '保存中…';
    try {
      window.parent.postMessage({ type: 'eagle-layout:apply', ...await prepareLayout(true) }, location.origin);
    } catch (error) { notify(error); }
    finally { apply.disabled = false; apply.textContent = '应用到节点'; }
  };
  window.parent.postMessage({ type: 'eagle-layout:ready' }, location.origin);
} else {
  try {
    const saved = await storage.loadProject();
    state = saved ? normalizeProject(saved) : await demo();
    if (!saved) selected = [state.regions.find(row => row.name === '主标题')?.id].filter(Boolean);
  } catch (error) { notify(error); }
}
byId('sample-typography').hidden = true;
byId('storage-status').textContent = storage.persistent
  ? (nodeEmbed ? '运行使用当前编辑内容 · 应用后保存到工作流' : embed ? '布局通过「应用到节点」保存' : '项目存储在当前浏览器')
  : '本地存储不可用 · 可下载工程';
renumberFloor(state);
render();

function setupWorkspacePanels() {
  const workspace = query('.workspace');
  const storageKey = 'eagle-layout-studio:moss-panels';
  const panels = [
    { key: 'layers', panelId: 'layers-panel', name: '图层栏', direction: 1, minimum: 146, maxShare: .35 },
    { key: 'inspector', panelId: 'properties-panel', name: '属性栏', direction: -1, minimum: 208, maxShare: .4 },
  ];

  function storedPanels() {
    try { return JSON.parse(localStorage.getItem(storageKey)) || {}; }
    catch { return {}; }
  }

  function persist(panel) {
    const { key, width, collapsed } = panel;
    try { localStorage.setItem(storageKey, JSON.stringify({ ...storedPanels(), [key]: { width, collapsed } })); }
    catch { /* Layout editing remains available with storage disabled. */ }
  }

  function widthLimits(panel) {
    const maximum = Math.floor(window.innerWidth * panel.maxShare);
    return [Math.min(panel.minimum, maximum), maximum];
  }

  function syncRange(panel) {
    const [minimum, maximum] = widthLimits(panel);
    panel.splitter.setAttribute('aria-valuemin', String(minimum));
    panel.splitter.setAttribute('aria-valuemax', String(maximum));
    panel.splitter.setAttribute('aria-valuenow', String(panel.element.offsetWidth));
  }

  function writeWidth(panel, width) {
    panel.width = width;
    const property = `--${panel.key}-width`;
    if (width === null) workspace.style.removeProperty(property);
    else workspace.style.setProperty(property, `${width}px`);
  }

  function showFoldState(panel) {
    const { collapsed, element, splitter, toggle, name, direction } = panel;
    element.hidden = splitter.hidden = collapsed;
    const label = `${collapsed ? '展开' : '折叠'}${name}`;
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    toggle.firstElementChild.textContent = (collapsed ? direction : -direction) > 0 ? '›' : '‹';
    if (!collapsed) syncRange(panel);
  }

  const preferences = storedPanels();
  for (const panel of panels) {
    const { key, direction } = panel;
    const saved = preferences[key];
    const splitter = byId(`resize-${key}`);
    const toggle = byId(`toggle-${key}`);
    Object.assign(panel, { splitter, toggle, element: byId(panel.panelId), collapsed: saved?.collapsed === true });
    writeWidth(panel, Number.isFinite(saved?.width) && saved.width > 0 ? saved.width : null);
    showFoldState(panel);
    byId(`divider-${key}`).hidden = false;
    toggle.addEventListener('click', () => {
      panel.collapsed = !panel.collapsed;
      showFoldState(panel);
      persist(panel);
    });

    let drag;
    function updateDrag(event) {
      const width = clamp(Math.round(drag.startWidth + (event.clientX - drag.startX) * direction), ...drag.limits);
      if (width === drag.width) return;
      drag.width = width;
      writeWidth(panel, width);
      splitter.setAttribute('aria-valuenow', String(width));
    }

    splitter.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag) return;
      const startWidth = panel.element.offsetWidth;
      drag = { pointer: event.pointerId, startX: event.clientX, startWidth, width: startWidth,
        restoredWidth: panel.width, limits: widthLimits(panel) };
      splitter.setPointerCapture(event.pointerId);
      splitter.classList.add('is-resizing');
      splitter.focus({ preventScroll: true });
      event.preventDefault();
    });
    splitter.addEventListener('pointermove', event => {
      if (drag?.pointer === event.pointerId) updateDrag(event);
    });
    splitter.addEventListener('pointerup', event => {
      if (drag?.pointer !== event.pointerId) return;
      updateDrag(event);
      if (drag.width !== drag.startWidth) persist(panel);
      else writeWidth(panel, drag.restoredWidth);
      drag = null;
      splitter.classList.remove('is-resizing');
    });
    function cancelDrag(event) {
      if (drag?.pointer !== event.pointerId) return;
      writeWidth(panel, drag.restoredWidth);
      syncRange(panel);
      drag = null;
      splitter.classList.remove('is-resizing');
    }
    splitter.addEventListener('pointercancel', cancelDrag);
    splitter.addEventListener('lostpointercapture', cancelDrag);
    splitter.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const current = panel.element.offsetWidth;
      const delta = (event.key === 'ArrowRight' ? 12 : -12) * direction;
      const width = clamp(current + delta, ...widthLimits(panel));
      if (width === current) return;
      writeWidth(panel, width);
      splitter.setAttribute('aria-valuenow', String(width));
      persist(panel);
    });
  }

  new ResizeObserver(() => {
    for (const panel of panels) if (!panel.collapsed) syncRange(panel);
  }).observe(workspace);
}

if (nodeEmbed) setupWorkspacePanels();
