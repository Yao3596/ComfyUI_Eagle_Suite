import { createPoseScene, defaultBody, JOINTS, FINGER_JOINTS, TORSO_MOVE_JOINTS, CHEST_HANDLES, DEFAULT_WHITE_BACKGROUND } from './rig.js';
import { makePoseZip, parsePose, POSE_IMAGE_SIZE_RANGE, shotFileStem } from './pose-format.js';
import { ACTION_PRESETS, chestMotionAt } from './pose-actions.js';
import { sampleVideoPose } from './pose-video.js';
import { POWER_BODY_PRESETS, POWER_MODEL_ID } from './modular-body.js';

const byId = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const actionButton = action => document.querySelector(`button[data-action="${action}"]`);
const copy = value => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const joints = new Map(JOINTS.map(joint => [joint.id, joint]));
const fingerJoints = new Map(FINGER_JOINTS.map(joint => [joint.id, joint]));
const axes = ['x', 'y', 'z'];
const embed = new URLSearchParams(location.search).get('embed') === '1' && window.parent !== window;
const imageModes = ['white', 'depth', 'pose'];
const inputFor = (axis, numeric = false) => document.querySelector(`input[data-axis${numeric ? '-value' : ''}="${axis}"]`);
const views = { front: '正视图', side: '侧视图', back: '背视图', orbit: '自由视角' };
const formats = { white: '白模图', depth: '深度图', pose: '姿态图', json: 'Eagle 姿势 JSON', openpose: 'OpenPose JSON', openpose25: 'BODY_25 JSON' };
const navigationFields = ['orbit', 'pan', 'zoom'];
const chestVolumes = {
  A: [0, .48, .45, .44], B: [.21, .51, .48, .47], C: [.50, .50, .50, .50], D: [.77, .54, .58, .51],
  E: [.94, .60, .66, .54], F: [2.16, .66, .73, .55], G: [2.66, .72, .81, .57], xl: [4.45, .82, .92, .58],
};
const chestContourOffsets = { natural: [0, 0, 0], round: [.04, .18, 0], upper: [.16, .10, -.02], lower: [-.14, .07, -.02] };
const chestProfileFields = ['chestLift', 'chestRoundness', 'chestInward'];
const curvedBody = { weight: .31, muscle: .24, waist: .14, hips: .99 };
const modularBodyLabels = {
  Body_Type: '体型模板', Tall_Short: '身高', Shoulder_Type: '肩宽', Body_Size: '躯干大小',
  Arm_Size: '手臂大小', Leg_Size: '腿部大小', Head_Size: '头部大小', Hip_Wide: '胯宽', Breast_Size: '胸部体量',
};
const modularTypeLabels = { Regular: '标准', Thin: '偏瘦', Muscular: '健壮', Fat: '丰满' };
const powerBodyPresetLabels = { default: '默认', slim: '纤细', hourglass: '沙漏', full: '丰满' };
let shownShot;
const outputDialog = byId('output-dialog');
const batchDialog = byId('batch-dialog');
const libraryDialog = byId('library-dialog');
const outputCanvas = byId('output-canvas');
const outputData = byId('output-data');
const outputStatus = byId('output-status');
const outputSizes = [byId('output-width'), byId('output-height')];
const outputRatioLock = byId('output-ratio-lock');
const whiteOutputBackground = byId('white-output-background');
const resetWhiteOutputBackground = byId('white-output-background-reset');
const cameraFrame = byId('camera-output-frame');
const viewport = byId('viewport');
const referenceCard = byId('viewport-reference-card');
const viewportReference = byId('viewport-reference');
const detectionImageName = byId('detection-image-name');
const referenceStatus = byId('reference-status');
const referenceModel = byId('reference-model');
const maxImageBytes = 24 * 1024 * 1024;
const undo = [];
const redo = [];
const pendingBodySliders = new Map();
const pendingModularBodySliders = new Map();
const pendingAppearanceSliders = new Map();
const localPoseKey = 'eagle-pose-studio:document:v1';
const personalKey = 'eagle-pose-studio:personal:v1';

let scene;
let selected = joints.has('pelvis') ? 'pelvis' : JOINTS[0]?.id;
let fingerSide = 'left';
let selectedLight = 'key';
let currentTool = 'rotate';
let toolBeforeLight = currentTool;
let currentView = 'orbit';
let output = 'white';
let outputRevision = 0;
let detectionImageRevision = 0;
let previewRevision = 0;
let beforeEdit;
let bodySliderFrame = 0;
let detectionImage;
let previewUrl;
let detectRequest;
let hasConnectedReference = false;
let pendingReferenceId = null;
let hasConnectedModel = false;
let modelRequest = null;
let nextModelRequest = 0;
let modelStatus = {};
let modelsReady;
let modelSelection;
let poseSelectionRevision = 0;
let toastTimer;
let embedReady = false;
let applying = false;
let applyRevision = 0;
let batchExporting = false;
let cancelBatch = false;
let motion;
let motionFrame = 0;
let videoFile;
let videoRequest;

function notify(message) {
  if (libraryDialog.open) {
    byId('library-status').textContent = message instanceof Error ? message.message : String(message);
    return;
  }
  const toast = byId('toast');
  toast.textContent = message instanceof Error ? message.message : String(message);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2800);
}

function tree() {
  const root = byId('rig-tree');
  const children = id => JOINTS.filter(joint => joint.parent === id);
  function row(joint) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.joint = joint.id;
    button.textContent = joint.label;
    button.setAttribute('aria-pressed', String(selected === joint.id));
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      select(joint.id);
    });
    const descendants = children(joint.id);
    if (!descendants.length) return button;
    const branch = document.createElement('details');
    const summary = document.createElement('summary');
    summary.setAttribute('aria-label', `展开或折叠${joint.label}的子骨骼`);
    summary.append(button);
    const list = document.createElement('div');
    list.className = 'rig-children';
    list.append(...descendants.map(row));
    branch.append(summary, list);
    return branch;
  }
  root.replaceChildren(...JOINTS.filter(joint => !joints.has(joint.parent)).map(row));
  byId('rig-count').textContent = `${joints.size} 个关节`;
}

function updateAngles() {
  const values = scene && selected ? scene.getJoint(selected) : null;
  for (const [index, axis] of axes.entries()) {
    const text = Math.round(Number(values?.[index]) || 0);
    for (const numeric of [false, true]) {
      const input = inputFor(axis, numeric);
      input.disabled = !values;
      if (input.value !== String(text)) input.value = text;
    }
  }
  const position = scene && currentTool === 'move' && scene.canMove(selected) ? scene.getJointPosition(selected) : null;
  byId('axis-positions').hidden = !position;
  if (position) {
    for (const [index, input] of all('[data-move-axis]').entries()) {
      if (input !== document.activeElement) input.value = Number(position[index].toFixed(3));
    }
  }
}

function updateSelection() {
  if (Object.hasOwn(CHEST_HANDLES, selected) && !scene.canMove(selected)) {
    selected = null;
    scene.selectJoint(null);
  }
  const finger = fingerJoints.get(selected);
  if (finger && !scene.getHandJoints(finger.side).includes(selected)) {
    selected = finger.parent;
    scene.selectJoint(selected);
  }
  const chest = CHEST_HANDLES[selected];
  const joint = joints.get(selected) || fingerJoints.get(selected) || chest;
  byId('joint-title').textContent = joint?.label ?? '未选择关节';
  const crumbs = [];
  for (let parent = joints.get(joint?.parent); parent && crumbs.length < joints.size; parent = joints.get(parent.parent)) {
    crumbs.unshift(parent.label);
  }
  byId('joint-breadcrumb').textContent = crumbs.join(' / ');
  all('[data-joint]').forEach(button => button.setAttribute('aria-pressed', String(selected === button.dataset.joint)));
  updateFingerPicker();
  actionButton('reset-joint').disabled = !joint || Boolean(chest);
  const side = /^(left|right)(?:Ankle|Toe)$/.exec(selected || '')?.[1];
  const pinned = side && scene?.getState().footLocks[side];
  const movingTorso = currentTool === 'move' && TORSO_MOVE_JOINTS.includes(selected);
  actionButton('reset-offset').hidden = !movingTorso && !chest;
  byId('move-hint').textContent = chest ? '拖动端点可在画面内移动，按 E 可沿彩色轴调整深度或高度。'
    : currentTool !== 'move' ? '按 E 沿世界坐标轴移动骨盆、躯干或四肢控制点。'
    : selected === 'pelvis' ? '拖动彩色轴可移动整个人物。'
      : fingerJoints.has(selected) ? '按 R 可在视口中旋转这节手指。'
      : /^(left|right)ToeBend$/.test(selected || '') ? '按 R 切到旋转，绕趾根屈伸整排脚趾。'
      : movingTorso ? '拖动彩色轴移动此关节和下级骨骼。按住 Shift 以 1 厘米为步长。'
      : pinned ? '这只脚已锁定。解锁后可拖动脚踝或脚尖。'
      : scene?.canMove(selected) ? '拖动彩色轴。脚踝和手腕带动整条肢体，膝或肘改变弯曲方向。'
        : '可选择骨盆、腰椎、胸椎、肩带中心、颈部或四肢的腕、肘、膝、踝、脚尖。';
  updateAngles();
}

function select(id, fromScene = false) {
  const finger = fingerJoints.get(id);
  const chest = Object.hasOwn(CHEST_HANDLES, id) && scene?.canMove(id);
  if (id && !chest && !joints.has(id) && !(finger && scene?.getHandJoints(finger.side).includes(id))) return;
  endEdit();
  selected = id;
  scene?.selectJoint(id);
  if (chest && currentTool !== 'move') setTool('move');
  if ((finger || /^(left|right)ToeBend$/.test(id)) && currentTool !== 'rotate') setTool('rotate');
  const hand = finger?.side || /^(left|right)Wrist$/.exec(id || '')?.[1];
  if (hand) {
    fingerSide = hand;
    byId('finger-editor').open = true;
  }
  if (fromScene) {
    const row = all('[data-joint]').find(button => button.dataset.joint === (chest ? 'chest' : finger?.parent || id));
    for (let branch = row?.closest('.rig-children')?.parentElement; branch; branch = branch.parentElement.closest('details')) branch.open = true;
  }
  updateSelection();
  if (hand && !finger) byId('finger-editor').querySelector('summary').scrollIntoView({ block: 'nearest' });
}

function updateFingerPicker() {
  const supported = new Set(scene.getHandJoints(fingerSide));
  for (const group of all('[data-finger-side]')) group.hidden = group.dataset.fingerSide !== fingerSide;
  for (const button of all('[data-hand-side]')) button.setAttribute('aria-pressed', String(button.dataset.handSide === fingerSide));
  for (const button of all('[data-finger-joint]')) {
    const id = button.dataset.fingerJoint;
    button.disabled = !supported.has(id);
    button.setAttribute('aria-pressed', String(id === selected));
  }
  byId('frame-hand').disabled = !supported.size;
  byId('finger-status').textContent = supported.size ? '' : '当前模型没有可编辑的手指骨骼。';
}

function bindFingerEditor() {
  const grid = byId('finger-grid');
  for (const side of ['left', 'right']) {
    const hand = document.createElement('div');
    hand.className = 'finger-joint-grid';
    hand.dataset.fingerSide = side;
    hand.setAttribute('aria-label', side === 'left' ? '左手关节' : '右手关节');
    let row;
    for (const joint of FINGER_JOINTS.filter(item => item.side === side)) {
      if (joint.segment === 1) {
        row = document.createElement('div');
        row.className = 'finger-joint-row';
        const label = document.createElement('span');
        label.textContent = joint.digitLabel;
        row.append(label);
        hand.append(row);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button compact';
      button.dataset.fingerJoint = joint.id;
      button.textContent = joint.segment;
      button.setAttribute('aria-label', `${side === 'left' ? '左手' : '右手'}${joint.label}`);
      button.addEventListener('click', () => select(joint.id));
      row.append(button);
    }
    grid.append(hand);
  }
  for (const button of all('[data-hand-side]')) button.addEventListener('click', () => select(`${button.dataset.handSide}Wrist`));
  byId('frame-hand').addEventListener('click', () => {
    leaveLightTool();
    if (fingerJoints.get(selected)?.side !== fingerSide && selected !== `${fingerSide}Wrist`) select(`${fingerSide}Wrist`);
    scene.frameHand(fingerSide);
  });
}

function updateModelAvailability(info = scene.getModelInfo()) {
  const select = byId('model-preset');
  const library = byId('local-model-options');
  if (!library.children.length && info.localModels.length) {
    library.append(...info.localModels.map(({ id, name }) => new Option(name, id)));
    library.hidden = false;
  }
  for (const option of select.options) option.disabled = !info.models.includes(option.value);
  const linked = select.querySelector('[value="linked-mesh"]');
  linked.hidden = linked.disabled = !info.linkedMeshLoaded;
  const recovery = byId('human-model-recovery');
  const button = byId('retry-human-model');
  const { error, loading } = info.humanModel;
  recovery.hidden = !error && !loading;
  byId('human-model-error').textContent = loading ? '正在重试加载成人白模…' : error;
  button.disabled = loading;
}

async function retryHumanModel() {
  const button = byId('retry-human-model');
  const focused = document.activeElement === button;
  const pending = scene.retryHumanModel();
  updateModelAvailability();
  const loaded = await pending;
  updateModelAvailability();
  if (focused && document.activeElement === document.body) {
    byId(loaded ? 'model-preset' : 'retry-human-model').focus({ preventScroll: true });
  }
}

function updateModel() {
  const state = scene.getState();
  byId('rig-preset').value = state.profile;
  const select = byId('model-preset');
  select.disabled = Boolean(modelSelection || (embed && !embedReady));
  byId('body-shape').hidden = state.model !== 'human';
  byId('rig-profile-field').hidden = !['quaternius', 'segments'].includes(state.model);
  const source = byId('model-source');
  const info = scene.getModelInfo();
  updateModelAvailability(info);
  if (!modelSelection) select.value = state.model;
  for (const element of all('[data-requires-rig]')) element.hidden = info.rigless;
  for (const element of all('[data-tool="rotate"], [data-tool="move"], [data-guide="skeleton"]')) element.disabled = info.rigless;
  if (info.rigless && ['rotate', 'move'].includes(currentTool)) setTool('orbit');
  actionButton('reset').disabled = info.rigless;
  byId('rig-heading').textContent = info.rigless ? '模型' : '骨骼';
  byId('rig-count').hidden = info.rigless;
  byId('viewport-title').textContent = info.rigless ? '模型视图' : '姿势视图';
  byId('viewport-instructions').textContent = info.rigless
    ? '拖动环绕查看模型，滚轮缩放。' : '选择关节，按 E 移动或 R 旋转。';
  updateModelInput();
  source.replaceChildren();
  if (modelSelection) {
    source.textContent = '正在加载白模…';
    return;
  }
  if (/^https?:\/\//u.test(info.source || '')) {
    const link = document.createElement('a');
    link.href = info.source;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = info.name || '模型来源';
    source.append(link);
  } else if (info.name) source.append(info.name);
  if (info.license) source.append(` · ${info.license}`);
  if (info.rigless) source.append(' · 无骨架');
}

function updateModelInput() {
  const button = actionButton('read-model');
  button.hidden = !embed;
  button.disabled = !embedReady || !hasConnectedModel || Boolean(modelRequest || modelSelection || applying);
  button.textContent = modelRequest ? '正在读取网格…' : '读取连线网格';
  button.title = hasConnectedModel ? '运行相连的上游网格节点' : '先连接上游 MESH 输出到角色网格端口';
}

function readConnectedModel() {
  if (actionButton('read-model').disabled) return;
  modelRequest = { id: ++nextModelRequest, selection: beginPoseSelection() };
  const status = byId('linked-model-status');
  status.hidden = false;
  status.textContent = '正在运行上游网格节点…';
  updateModelInput();
  updateApplyButton();
  window.parent.postMessage({ type: 'eagle-pose:read-model', id: modelRequest.id }, location.origin);
}

async function receiveConnectedModel({ id, digest, error }) {
  const request = modelRequest;
  if (id !== request?.id) return;
  const status = byId('linked-model-status');
  try {
    if (error) throw new Error(error);
    status.textContent = '正在载入角色网格…';
    await scene.ensureModel('linked-mesh', digest);
    if (modelRequest !== request) return;
    if (request.selection !== poseSelectionRevision || !hasConnectedModel) {
      status.textContent = '当前模型选择或网格连线已更改。';
      return;
    }
    if (digest !== scene.getState().meshAsset) edit(() => {
      scene.setState({ model: 'linked-mesh', meshAsset: digest, position: [0, 0, 0], footLocks: {} });
      scene.frame();
    });
    status.textContent = '网格已载入。调整机位后，可应用到节点。';
  } catch (failure) {
    if (modelRequest === request) status.textContent = failure.message || '无法加载连线网格。';
  } finally {
    if (modelRequest === request) {
      modelRequest = null;
      updateModelInput();
      updateApplyButton();
    }
  }
}

function beginPoseSelection() {
  if (modelSelection) {
    modelSelection = null;
    updateModel();
    updateApplyButton();
  }
  return ++poseSelectionRevision;
}

async function selectModel(id) {
  beginPoseSelection();
  if (scene.getModelInfo().loadedModels.includes(id)) {
    edit(() => scene.setState({ model: id }));
    return;
  }
  const operation = scene.ensureModel(id).then(loaded => {
    if (loaded && modelSelection === operation) edit(() => scene.setState({ model: id }));
  });
  modelSelection = operation;
  updateModel();
  updateApplyButton();
  try { await operation; }
  catch (error) { if (modelSelection === operation) notify(error); }
  finally {
    if (modelSelection === operation) {
      modelSelection = null;
      updateModel();
      updateApplyButton();
    }
  }
}

function formatRange(input) {
  const display = input.parentElement.querySelector('output');
  if (!display) return;
  const raw = Number(input.value);
  const key = input.dataset.setting;
  display.value = key === 'fov' || key === 'azimuth' || key === 'elevation' ? `${Math.round(raw)}°`
    : key === 'pelvisFollow' ? `${Math.round(raw * 100)}%`
      : raw.toFixed(2);
}

function updateBodyControls(state = scene.getState()) {
  const male = state.body.sex === 'male';
  document.querySelector('.chest-controls').hidden = male;
  byId('male-body-controls').hidden = !male;
  for (const input of all('[data-body], [data-body-value]')) {
    const key = input.dataset.body || input.dataset.bodyValue;
    input.value = state.body[key];
    if (input.type === 'range') updateBodyPercent(key, state.body[key]);
  }
  updateChestPresets(state.body);
}

function modularSliderPercent(value, { min, max }) {
  return `${Math.round(100 * (value - min) / (max - min))}%`;
}

function createModularBodyControl(key, label, control) {
  const caption = document.createElement('label');
  caption.textContent = label;
  if (control.presets) {
    caption.className = 'field';
    const select = document.createElement('select');
    select.dataset.modularBody = key;
    select.replaceChildren(...control.presets.map(preset => new Option(modularTypeLabels[preset] || preset, preset)));
    select.addEventListener('change', () => edit(() => scene.setState({ modularBody: { [key]: select.value } })));
    caption.append(select);
    return caption;
  }
  const row = document.createElement('div');
  row.className = 'setting-range body-range';
  const input = document.createElement('input');
  input.id = `modular-body-${key}`;
  input.dataset.modularBody = key;
  input.type = 'range';
  input.min = control.min;
  input.max = control.max;
  input.step = 'any';
  caption.htmlFor = input.id;
  const display = document.createElement('output');
  display.setAttribute('for', input.id);
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'parameter-reset';
  reset.title = `还原${label}默认值`;
  reset.setAttribute('aria-label', reset.title);
  reset.textContent = '↺';
  reset.addEventListener('click', () => edit(() => scene.setState({ modularBody: { [key]: control.default } })));
  input.addEventListener('input', () => {
    startEdit();
    queueBodySlider(key, input.valueAsNumber, pendingModularBodySliders);
    display.value = modularSliderPercent(input.valueAsNumber, control);
  });
  for (const event of ['change', 'blur', 'pointercancel']) input.addEventListener(event, endEdit);
  row.append(caption, input, display, reset);
  return row;
}

function updateModularBodyControls(state) {
  const controls = scene.getModelInfo().modularBodyControls || {};
  const available = Object.entries(modularBodyLabels).filter(([key]) => Object.hasOwn(controls, key));
  const panel = byId('modular-body-shape');
  panel.hidden = !available.length;
  if (panel.hidden) return;
  const fields = byId('modular-body-fields');
  if (fields.dataset.model !== state.model) {
    fields.replaceChildren(...available
      .map(([key, label]) => createModularBodyControl(key, label, controls[key])));
    fields.dataset.model = state.model;
  }
  for (const input of fields.querySelectorAll('[data-modular-body]')) {
    const key = input.dataset.modularBody;
    const control = controls[key];
    const value = state.modularBody?.[key] ?? control.default;
    input.value = value;
    if (input.type !== 'range') continue;
    const row = input.parentElement;
    row.querySelector('output').value = modularSliderPercent(value, control);
    row.querySelector('button').disabled = Math.abs(value - control.default) < 1e-6;
  }
}

function updateModelShapeValue(slider, value, control) {
  const row = slider.parentElement;
  let caption = control.step != null || control.unit ? modelShapeNumberFormat.format(value) : percentFormat.format(value);
  if (control.unit) caption += control.unit === '%' ? '%' : ' ' + control.unit;
  row.querySelector('output').value = caption;
  row.querySelector('button').disabled = value === control.default;
  if (control.unit) slider.setAttribute('aria-valuetext', caption);
}

function createModelShape(id, control) {
  const row = document.createElement('div');
  row.className = 'setting-range body-range';
  const label = document.createElement('label');
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.id = `model-shape-${id}`;
  slider.dataset.modelShape = id;
  slider.min = control.min;
  slider.max = control.max;
  slider.step = control.step ?? '.01';
  label.htmlFor = slider.id;
  label.textContent = control.label;
  const value = document.createElement('output');
  value.setAttribute('for', slider.id);
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'parameter-reset';
  reset.textContent = '↺';
  reset.title = `还原${control.label}默认值`;
  reset.setAttribute('aria-label', reset.title);
  reset.addEventListener('click', () => edit(() => scene.setState({ appearance: { [id]: control.default } })));
  slider.addEventListener('input', () => {
    startEdit();
    const next = slider.valueAsNumber;
    queueBodySlider(id, next, pendingAppearanceSliders);
    updateModelShapeValue(slider, next, control);
  });
  for (const event of ['change', 'blur', 'pointercancel']) slider.addEventListener(event, endEdit);
  row.append(label, slider, value, reset);
  return row;
}

function createModelGarment(id, control) {
  const label = document.createElement('label');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.dataset.modelGarment = id;
  checkbox.addEventListener('change', () => edit(() => scene.setState({ appearance: { [id]: checkbox.checked } })));
  label.append(checkbox, control.label);
  return label;
}

function createPowerBodyPresets() {
  const presets = document.createElement('div');
  presets.className = 'preset-buttons';
  presets.setAttribute('role', 'group');
  presets.setAttribute('aria-label', '体型预设');
  for (const [id, label] of Object.entries(powerBodyPresetLabels)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button compact';
    button.textContent = label;
    button.dataset.powerBodyPreset = id;
    button.addEventListener('click', () => edit(() => scene.setState({ appearance: POWER_BODY_PRESETS[id] })));
    presets.append(button);
  }
  return presets;
}

function updateModelAppearance(state) {
  const { garments = {}, shapes = {} } = scene.getModelInfo().appearance || {};
  const values = state.modelAppearance?.[state.model];
  const sections = [['model-garments', 'model-garment-fields', garments, createModelGarment],
    ['model-shapes', 'model-shape-fields', shapes, createModelShape]];
  for (const [panelId, fieldId, controls, create] of sections) {
    const panel = byId(panelId);
    const fields = byId(fieldId);
    const entries = Object.entries(controls);
    const powerShapes = panelId === 'model-shapes' && state.model === POWER_MODEL_ID &&
      Object.keys(POWER_BODY_PRESETS.default).every(id => Object.hasOwn(controls, id));
    panel.hidden = !entries.length;
    if (fields.dataset.model !== state.model) {
      fields.replaceChildren(...entries.map(([id, control]) => create(id, control)));
      if (powerShapes) fields.prepend(createPowerBodyPresets());
      fields.dataset.model = state.model;
    }
    if (powerShapes) {
      for (const button of fields.querySelectorAll('[data-power-body-preset]')) {
        const active = Object.entries(POWER_BODY_PRESETS[button.dataset.powerBodyPreset]).every(([id, value]) =>
          Math.abs((values?.[id] ?? controls[id].default) - value) < 1e-6);
        button.setAttribute('aria-pressed', String(active));
      }
    }
    for (const input of fields.querySelectorAll('input')) {
      const id = input.dataset.modelShape || input.dataset.modelGarment;
      const value = values?.[id] ?? controls[id].default;
      if (input.type === 'checkbox') {
        input.checked = value;
      } else {
        input.value = value;
        updateModelShapeValue(input, value, controls[id]);
      }
    }
  }
}

function closestChestVolume(volume) {
  return Object.values(chestVolumes).reduce((nearest, preset) =>
    Math.abs(preset[0] - volume) < Math.abs(nearest[0] - volume) ? preset : nearest);
}

function chestContour(preset, profile) {
  // This volume sits at the transition between the fitted and expanded mesh shapes.
  const offsets = preset === chestVolumes.F && profile === 'upper' ? [.09, .10, -.02] : chestContourOffsets[profile];
  const shape = Object.fromEntries(chestProfileFields.map((key, index) =>
    [key, Number((preset[index + 1] + offsets[index]).toFixed(2))]));
  if (profile === 'round' && preset[0] >= chestVolumes.G[0]) shape.chestRoundness = 1.68;
  return shape;
}

function updateChestPresets(body) {
  const near = closestChestVolume(body.chest);
  byId('chest-volume-preset').value = Object.keys(chestVolumes).find(key => chestVolumes[key][0] === body.chest) || '';
  byId('chest-shape-preset').value = Object.keys(chestContourOffsets).find(profile => {
    const contour = chestContour(near, profile);
    return chestProfileFields.every(key => contour[key] === body[key]);
  }) || '';
}

function bindBodyPresets() {
  const volume = byId('chest-volume-preset');
  const shape = byId('chest-shape-preset');
  volume.addEventListener('change', () => {
    const selected = chestVolumes[volume.value];
    const profile = shape.value || 'natural';
    edit(() => scene.setState({ body: { chest: selected[0], ...chestContour(selected, profile) } }));
  });
  shape.addEventListener('change', () => {
    const closest = closestChestVolume(scene.getState().body.chest);
    const contour = chestContour(closest, shape.value);
    edit(() => scene.setState({ body: contour }));
  });
  actionButton('curved-body').addEventListener('click', () => {
    const selected = chestVolumes.G;
    const shapeUpdate = scene.getState().body.chest < selected[0]
      ? { chest: selected[0], ...chestContour(selected, shape.value || 'natural') } : {};
    edit(() => scene.setState({ body: { ...curvedBody, ...shapeUpdate } }));
  });
}

const percentFormat = new Intl.NumberFormat('en', {
  style: 'percent', useGrouping: false, maximumFractionDigits: 5,
});
const modelShapeNumberFormat = new Intl.NumberFormat('en', {
  useGrouping: false, maximumFractionDigits: 5,
});
function updateBodyPercent(key, value) {
  const field = document.querySelector(`[data-body-percent="${key}"]`);
  if (field !== document.activeElement) field.value = percentFormat.format(value);
  document.querySelector(`[data-body-reset="${key}"]`).disabled = value === defaultBody[key];
}

function clearBodySliders() {
  if (bodySliderFrame) cancelAnimationFrame(bodySliderFrame);
  bodySliderFrame = 0;
  pendingBodySliders.clear();
  pendingModularBodySliders.clear();
  pendingAppearanceSliders.clear();
}

function flushBodySliders() {
  if (!pendingBodySliders.size && !pendingModularBodySliders.size && !pendingAppearanceSliders.size) return;
  const state = {};
  if (pendingBodySliders.size) state.body = Object.fromEntries(pendingBodySliders);
  if (pendingModularBodySliders.size) state.modularBody = Object.fromEntries(pendingModularBodySliders);
  if (pendingAppearanceSliders.size) state.appearance = Object.fromEntries(pendingAppearanceSliders);
  clearBodySliders();
  scene.setState(state);
}

function queueBodySlider(key, value, pending = pendingBodySliders) {
  pending.set(key, value);
  if (bodySliderFrame) return;
  bodySliderFrame = requestAnimationFrame(() => {
    bodySliderFrame = 0;
    flushBodySliders();
  });
}

function bindBodyPercents() {
  for (const field of all('[data-body-percent]')) {
    const key = field.dataset.bodyPercent;
    let original;
    field.addEventListener('focus', () => {
      original = field.value.replace(/%$/, '');
      field.value = original;
      field.select();
    });
    field.addEventListener('blur', () => {
      const text = field.value.normalize('NFKC').trim().replace(/%$/, '').trim();
      const percent = Number(text);
      if (text && text !== original && Number.isFinite(percent)) {
        edit(() => scene.setState({ body: { [key]: percent / 100 } }));
      }
      field.value = percentFormat.format(scene.getState().body[key]);
    });
    field.addEventListener('keydown', event => {
      if (event.isComposing || !['Escape', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') field.value = original;
      field.blur();
    });
  }
  for (const button of all('[data-body-reset]')) {
    const key = button.dataset.bodyReset;
    button.addEventListener('click', () => edit(() => scene.setState({ body: { [key]: defaultBody[key] } })));
  }
}

function updateChestControls(state = scene.getState()) {
  const controls = state.chestControls;
  for (const input of all('[data-chest-toggle]')) input.checked = controls[input.dataset.chestToggle];
  const strength = byId('chest-follow-strength');
  strength.value = controls.strength;
  strength.disabled = !controls.follow;
  strength.parentElement.querySelector('output').value = `${Math.round(controls.strength * 100)}%`;
  for (const input of all('[data-chest-offset]')) {
    const [side, axis] = input.dataset.chestOffset.split(':');
    input.value = Math.round(controls.offsets[side][axis] * 1000) / 10;
  }
}

function setChestControls(patch, quick = false) {
  if (motion) {
    scene.setState({ chestControls: patch });
    motion.original.chestControls = scene.getState().chestControls;
    motion.chestEdited = true;
    seekMotion(motion.time);
    updateChestControls();
  } else if (quick) {
    startEdit();
    scene.setState({ chestControls: patch });
    updateChestControls();
  } else edit(() => scene.setState({ chestControls: patch }));
}

function updateStageSettings() {
  const state = scene.getState();
  updateLightPanel();
  updateBodyControls(state);
  updateModularBodyControls(state);
  updateModelAppearance(state);
  updateChestControls(state);
  state.image_size?.forEach((size, index) => { outputSizes[index].value = size; });
  outputRatioLock.setAttribute('aria-pressed', String(Boolean(state.image_aspect_lock)));
  outputRatioLock.title = state.image_aspect_lock ? '解锁输出宽高比例' : '锁定输出宽高比例';
  whiteOutputBackground.value = state.whiteBackground;
  resetWhiteOutputBackground.disabled = state.whiteBackground === DEFAULT_WHITE_BACKGROUND;
  for (const input of all('[data-setting]')) {
    const key = input.dataset.setting;
    input.value = key === 'fov' ? state.camera.fov : key === 'pelvisFollow' ? state.pelvisFollow
      : navigationFields.includes(key) ? state.navigation[key] : state.lighting[key];
    formatRange(input);
  }
  for (const input of all('[data-landmark]')) input.checked = state.landmarks[input.dataset.landmark];
  for (const button of all('[data-guide]')) {
    const id = button.dataset.guide;
    button.setAttribute('aria-pressed', String(state.viewGuides[id] || (id === 'light' && currentTool === 'light')));
  }
  const picker = byId('shot-picker');
  picker.replaceChildren(new Option('自由视口', ''), ...state.shots.map(shot => new Option(shot.name, shot.id)));
  picker.value = state.activeShot;
  const active = state.shots.find(shot => shot.id === state.activeShot);
  if (shownShot !== state.activeShot) byId('shot-name').value = active?.name || '';
  shownShot = state.activeShot;
  actionButton('update-shot').disabled = !active;
  actionButton('remove-shot').disabled = !active;
  actionButton('open-batch').disabled = !state.shots.length;
  updatePins(state);
}

function updateCameraFrame(rect) {
  cameraFrame.hidden = !rect;
  if (!rect) return;
  Object.assign(cameraFrame.style, {
    left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px`,
  });
}

function changeOutputSize(event) {
  const { image_size: previous, image_aspect_lock: ratio } = scene.getState();
  const size = outputSizes.map(input => input.valueAsNumber);
  if (outputSizes.some(input => !input.validity.valid) || !size.every(Number.isInteger)) {
    previous.forEach((value, index) => { outputSizes[index].value = value; });
    notify(`输出宽高请输入 ${POSE_IMAGE_SIZE_RANGE.join('–')} 像素之间的整数。`);
    return;
  }
  if (ratio) {
    const [min, max] = POSE_IMAGE_SIZE_RANGE;
    const index = outputSizes.indexOf(event.currentTarget);
    const factor = index === 0 ? 1 / ratio : ratio;
    const lower = Math.max(min, Math.ceil(min / factor));
    const upper = Math.min(max, Math.floor(max / factor));
    size[index] = Math.min(upper, Math.max(lower, size[index]));
    size[1 - index] = Math.round(size[index] * factor);
  }
  edit(() => scene.setState({ image_size: size }));
}

function toggleOutputRatioLock() {
  const { image_size: [width, height], image_aspect_lock: ratio } = scene.getState();
  edit(() => scene.setState({ image_aspect_lock: ratio ? null : width / height }));
}

function updatePins(state = scene.getState()) {
  const locked = [];
  for (const [side, label] of [['left', '左脚'], ['right', '右脚']]) {
    const active = Boolean(state.footLocks[side]);
    const button = actionButton(`pin-${side}`);
    button.textContent = active ? `解锁${label}` : `锁定${label}`;
    button.setAttribute('aria-pressed', String(active));
    if (active) locked.push(label);
  }
  byId('joint-limits').checked = state.jointLimits;
  byId('pin-hint').textContent = locked.length ? `${locked.join('与')}已锁定当前位置。拖动骨盆会保留落脚点。`
    : '先落地，再锁定要留在原位的脚。';
}

function updateHistory() {
  actionButton('undo').disabled = !undo.length;
  actionButton('redo').disabled = !redo.length;
}

function saveLocalPose() {
  if (!scene || batchExporting || motion) return;
  const draft = { schema: 'eagle-pose', version: 1, ...scene.getState() };
  if (embed) {
    if (embedReady) window.frameElement?.dispatchEvent(new CustomEvent('eagle-pose:draft', { detail: draft }));
    return;
  }
  try { localStorage.setItem(localPoseKey, JSON.stringify(draft)); }
  catch { /* JSON export still works in browsers that disable local storage. */ }
}

function updateView(value) {
  if (typeof value === 'string') {
    const key = Object.hasOwn(views, value) ? value : Object.keys(views).find(key => views[key] === value);
    if (key) currentView = key;
  }
  byId('view-status').textContent = currentTool === 'light' ? '灯位编辑视角' : views[currentView];
  all('[data-view]').forEach(button => button.setAttribute('aria-pressed', String(currentView === button.dataset.view)));
}

function startEdit() {
  if (motion) stopMotion(false);
  if (scene && !beforeEdit) beforeEdit = copy(scene.getState());
}

function endEdit() {
  if (!beforeEdit || !scene) return;
  flushBodySliders();
  const snapshot = beforeEdit;
  beforeEdit = null;
  const current = scene.getState();
  if (!same(snapshot, current)) {
    undo.push(snapshot);
    if (undo.length > 60) undo.shift();
    redo.length = 0;
    saveLocalPose();
  }
  updateChestPresets(current.body);
  updateModularBodyControls(current);
  updateModelAppearance(current);
  updateHistory();
  updatePins();
}

function edit(run) {
  endEdit();
  startEdit();
  try { return run(); }
  catch (error) {
    if (beforeEdit) scene.setState(beforeEdit);
    throw error;
  } finally {
    endEdit();
    updateModel();
    updateStageSettings();
    updateSelection();
  }
}

function restore(from, to) {
  if (motion) stopMotion(false);
  endEdit();
  const value = from.at(-1);
  if (!value) return;
  const previous = copy(scene.getState());
  scene.setState(value);
  from.pop();
  to.push(previous);
  saveLocalPose();
  updateModel();
  updateStageSettings();
  updateSelection();
  updateHistory();
}

function setAngle(axis, raw) {
  if (!selected || !Number.isFinite(raw)) return;
  const next = [...scene.getJoint(selected)];
  next[axes.indexOf(axis)] = Math.max(-180, Math.min(180, Math.round(raw)));
  scene.setJoint(selected, next);
  updateAngles();
}

function setView(value) {
  leaveLightTool();
  currentView = value;
  scene.setView(value);
  updateView(value);
  saveLocalPose();
}

function setTool(value) {
  if (scene.getModelInfo().rigless && ['rotate', 'move'].includes(value)) value = 'orbit';
  if (value === 'light' && currentTool !== 'light') toolBeforeLight = currentTool;
  currentTool = value;
  scene.setTool(value);
  if (value === 'light') {
    byId('light-panel').open = true;
    scene.selectLight(selectedLight);
    scene.frameLight(selectedLight, true);
    updateLightPanel();
  }
  document.querySelector('[data-guide="light"]').setAttribute('aria-pressed', String(value === 'light' || scene.getState().viewGuides.light));
  updateSelection();
  updateView();
  all('[data-tool]').forEach(button => button.setAttribute('aria-pressed', String(currentTool === button.dataset.tool)));
}

function leaveLightTool() {
  if (currentTool === 'light') setTool(toolBeforeLight);
}

function updateWindowButton() {
  const active = Boolean(document.fullscreenElement) || document.documentElement.classList.contains('is-focus-view');
  const button = actionButton('fullscreen');
  button.setAttribute('aria-pressed', String(active));
  button.setAttribute('aria-label', active ? '退出全窗口' : '全窗口');
  button.title = active ? '退出全窗口（Esc）' : '全窗口';
}

function setFocusView(active) {
  document.documentElement.classList.toggle('is-focus-view', active);
  if (embed) window.parent.postMessage({ type: 'eagle-pose:focus', active }, location.origin);
  updateWindowButton();
}

async function toggleFullWindow() {
  const root = document.documentElement;
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    return;
  }
  if (root.classList.contains('is-focus-view')) {
    setFocusView(false);
    return;
  }
  if (typeof root.requestFullscreen === 'function') {
    try {
      await root.requestFullscreen();
      return;
    } catch {
      // The embedded dialog can fill the browser window if native fullscreen is unavailable.
    }
  }
  setFocusView(true);
}

async function applyParsed(parsed, revision = parsed.kind === 'eagle' ? beginPoseSelection() : poseSelectionRevision) {
  if (revision !== poseSelectionRevision) return;
  if (parsed.kind === 'eagle' && parsed.state.model) {
    await scene.ensureModel(parsed.state.model, parsed.state.meshAsset);
    if (revision !== poseSelectionRevision) return;
  }
  return edit(() => {
    if (parsed.kind === 'eagle') {
      scene.setState({ poseSource: null, fingerRotations: {}, whiteBackground: DEFAULT_WHITE_BACKGROUND, ...parsed.state });
      return '已导入 Eagle 姿势。';
    }
    if (parsed.kind === 'targets') {
      if (scene.getModelInfo().rigless) throw new Error('请切换到带骨架的模型后再估计姿势。');
      const count = scene.applyTargets(parsed.points, { fitAnatomy: true, space: parsed.space, detail: parsed.detail, reanchorFeet: true });
      if (!count) throw new Error('结果中没有可匹配的骨骼。');
      scene.setState({ poseSource: parsed.source ?? null });
      return `${parsed.label || '姿势'} · 已匹配 ${count} 个关节`;
    }
    throw new Error('无法识别姿势文件。');
  });
}

function updateDetect() {
  const busy = Boolean(detectRequest || videoRequest || pendingReferenceId);
  const modelAvailable = modelStatus[referenceModel.value]?.available;
  actionButton('detect').disabled = !modelAvailable || !detectionImage || busy;
  actionButton('detect-connected').disabled = !embedReady || !hasConnectedReference || !modelAvailable || busy;
  actionButton('pick-image').disabled = busy;
  referenceModel.disabled = busy;
  updateVideoControls();
  updateApplyButton();
}

function showModelStatus() {
  const status = modelStatus[referenceModel.value];
  referenceStatus.textContent = status?.detail || '正在读取 Eagle 本机模型状态…';
  updateDetect();
}

async function checkModels() {
  try {
    const response = await fetch('./api/models/status', { cache: 'no-store' });
    if (!response.ok) throw new Error('无法连接姿势估计服务。');
    modelStatus = (await response.json()).models || {};
    if (!modelStatus[referenceModel.value]?.available) {
      const available = Object.keys(modelStatus).find(model => modelStatus[model]?.available);
      if (available) referenceModel.value = available;
    }
    showModelStatus();
  } catch (error) {
    referenceStatus.textContent = error.message;
  } finally { updateDetect(); }
}

async function decodedImageUrl(file) {
  if (!file?.size || (file.type && !file.type.startsWith('image/'))) throw new Error('请选择一张图像。');
  if (file.size > maxImageBytes) throw new Error('请选择一张不超过 24 MiB 的图像。');
  const url = URL.createObjectURL(file);
  const candidate = new Image();
  candidate.src = url;
  try { await candidate.decode(); }
  catch {
    URL.revokeObjectURL(url);
    throw new Error('无法读取这张图像。');
  }
  return url;
}

async function chooseDetectionImage(file, revision = ++detectionImageRevision) {
  try { URL.revokeObjectURL(await decodedImageUrl(file)); }
  catch (error) {
    if (revision === detectionImageRevision) referenceStatus.textContent = error.message;
    return false;
  }
  if (revision !== detectionImageRevision) return false;
  detectionImage = file;
  detectionImageName.textContent = file.name;
  detectionImageName.title = file.name;
  detectionImageName.hidden = false;
  showModelStatus();
  return revision;
}

function showEditingReference(url) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = url;
  if (url) viewportReference.src = url;
  else viewportReference.removeAttribute('src');
  viewportReference.hidden = !url;
  byId('viewport-reference-empty').hidden = Boolean(url);
  byId('viewport-reference-clear').hidden = !url;
}

async function chooseEditingReference(file, revision = ++previewRevision) {
  try {
    const url = await decodedImageUrl(file);
    if (revision === previewRevision) showEditingReference(url);
    else URL.revokeObjectURL(url);
  } catch (error) {
    if (revision === previewRevision) notify(error);
  }
}

async function droppedImage(transfer) {
  const file = [...transfer.files].find(candidate => candidate.type.startsWith('image/') ||
    (!candidate.type && /\.(?:png|jpe?g|webp|gif|avif|bmp|tiff?)$/i.test(candidate.name)));
  if (file) return file;
  const rawUrl = transfer.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#'));
  if (!rawUrl) throw new Error('请拖入一个图像文件。');
  const url = new URL(rawUrl, location.href);
  if (url.origin !== location.origin || !['http:', 'https:', 'blob:'].includes(url.protocol)) {
    throw new Error('请拖入本地图片，或直接拖入当前工作流中的图片。');
  }
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok || Number(response.headers.get('Content-Length')) > maxImageBytes) {
    throw new Error('无法读取拖入的图像，或文件超过 24 MiB。');
  }
  const image = await response.blob();
  return new File([image], url.searchParams.get('filename') || '拖入的图像', { type: image.type });
}

function bindImageDrop(target, { reserve, isCurrent, accept, reportError }) {
  function isImageTransfer(transfer) {
    return Array.from(transfer?.types || []).some(type => type === 'Files' || type === 'text/uri-list');
  }
  target.addEventListener('dragover', event => {
    if (!isImageTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    if (target === referenceCard) viewport.classList.remove('is-image-drop');
    target.classList.add('is-image-drop');
  });
  target.addEventListener('dragleave', event => {
    if (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget)) {
      target.classList.remove('is-image-drop');
    }
  });
  target.addEventListener('drop', event => {
    if (!isImageTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    target.classList.remove('is-image-drop');
    const revision = reserve();
    if (!revision) return;
    void droppedImage(event.dataTransfer).then(file => {
      if (isCurrent(revision)) return accept(file, revision);
    }).catch(error => {
      if (isCurrent(revision)) reportError(error);
    });
  });
}

function canDetectDroppedImage() {
  if (detectRequest || videoRequest || pendingReferenceId) {
    referenceStatus.textContent = '正在估计姿势，请等待当前任务完成。';
    return false;
  }
  return true;
}

async function detectDroppedImage(file, revision) {
  if (!canDetectDroppedImage() || !await chooseDetectionImage(file, revision)) return;
  await modelsReady;
  if (revision === detectionImageRevision) await detect();
}

function detectConnected() {
  if (actionButton('detect-connected').disabled) return;
  pendingReferenceId = ++detectionImageRevision;
  referenceStatus.textContent = '正在读取连线图像…';
  updateDetect();
  window.parent.postMessage({ type: 'eagle-pose:read-reference', id: pendingReferenceId }, location.origin);
}

async function receiveConnectedReference({ id, blob, name, error }) {
  if (!pendingReferenceId || id !== pendingReferenceId) return;
  if (id !== detectionImageRevision || !(blob instanceof Blob) || !blob.size) {
    pendingReferenceId = null;
    if (id === detectionImageRevision) referenceStatus.textContent = error || '无法读取连线图像。';
    updateDetect();
    return;
  }
  const accepted = await chooseDetectionImage(new File([blob], name || 'reference', { type: blob.type }), id);
  if (pendingReferenceId !== id) return;
  pendingReferenceId = null;
  updateDetect();
  if (accepted && id === detectionImageRevision) await detect();
}

async function detect() {
  const model = referenceModel.value;
  if (!modelStatus[model]?.available || !detectionImage || detectRequest || videoRequest) return;
  const file = detectionImage;
  const request = new AbortController();
  detectRequest = request;
  updateDetect();
  referenceStatus.textContent = '正在估计姿势…';
  try {
    const response = await fetch(`./api/models/${encodeURIComponent(model)}/detect`, {
      method: 'POST', signal: request.signal, body: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    });
    const result = await response.json();
    if (!response.ok || !result.pose) throw new Error(result.detail || result.error || '姿势估计失败。');
    if (detectRequest !== request) return;
    const parsed = parsePose(result.pose);
    const outcome = await applyParsed({ ...parsed, source: { model, keypoints: result.pose } });
    referenceStatus.textContent = result.provider ? `${result.provider} · ${outcome}` : outcome;
  } catch (error) {
    if (detectRequest === request && error.name !== 'AbortError') referenceStatus.textContent = error.message;
  } finally {
    if (detectRequest === request) { detectRequest = null; updateDetect(); }
  }
}

function readPersonal() {
  try {
    const items = JSON.parse(localStorage.getItem(personalKey) || '[]');
    return Array.isArray(items) ? items.filter(item => typeof item?.name === 'string' && item.pose).slice(0, 64) : [];
  } catch { return []; }
}

const personalPreviewVersion = 2;

function makePersonalPreview(pose) {
  try {
    const canvas = document.createElement('canvas');
    scene.renderThumbnail(canvas, pose);
    const image = canvas.toDataURL('image/webp', .76);
    return validPersonalPreview(image) ? image : '';
  } catch { return ''; }
}

function validPersonalPreview(value) {
  return typeof value === 'string' && value.length <= 64000 && /^data:image\/(webp|png);base64,/.test(value);
}

async function showPersonalPreview(item) {
  const preview = byId('personal-preview');
  const image = byId('personal-preview-image');
  let source = '';
  if (item) {
    if (item.previewVersion === personalPreviewVersion && validPersonalPreview(item.preview)) {
      source = item.preview;
    } else {
      try {
        const { state } = parsePose(item.pose);
        if (state?.model) await scene.ensureModel(state.model, state.meshAsset);
        if (byId('personal-picker').value !== item.name) return;
        source = makePersonalPreview(state);
        if (source) {
          const updated = readPersonal().map(row => row.name === item.name
            ? { ...row, preview: source, previewVersion: personalPreviewVersion } : row);
          localStorage.setItem(personalKey, JSON.stringify(updated));
        }
      } catch { /* The current preview stays usable when browser storage is full. */ }
    }
  }
  if (byId('personal-picker').value !== (item?.name || '')) return;
  preview.hidden = !source;
  if (source) image.src = source;
  else image.removeAttribute('src');
}

function updatePersonalControls(name = byId('personal-picker').value) {
  const list = readPersonal();
  const picker = byId('personal-picker');
  picker.replaceChildren(new Option(list.length ? '选择已保存动作' : '尚无个人动作', ''), ...list.map(item => new Option(item.name, item.name)));
  const selected = list.find(item => item.name === name);
  picker.value = selected?.name || '';
  for (const action of ['load-personal', 'delete-personal', 'export-personal']) actionButton(action).disabled = !picker.value;
  void showPersonalPreview(selected);
}

function savePersonal() {
  const name = byId('personal-name').value.trim().slice(0, 48);
  if (!name) throw new Error('给当前姿势输入一个名称。');
  const { model, profile, body, bodyProfiles, modularBody, modularBodyProfiles, angles, jointOffsets,
    fingerRotations, position, footLocks, jointLimits, chestControls } = scene.getState();
  if (motion && chestControls.follow) chestControls.offsets = scene.getChestMotionOffsets();
  const pose = { schema: 'eagle-pose', version: 1, model, profile, body, bodyProfiles, modularBody, modularBodyProfiles,
    angles, jointOffsets, fingerRotations, position, footLocks, jointLimits, chestControls };
  const items = readPersonal().filter(item => item.name !== name);
  if (items.length >= 64) throw new Error('个人动作最多保存 64 项。');
  const preview = makePersonalPreview(motion ? pose : undefined);
  try { localStorage.setItem(personalKey, JSON.stringify([{ name, pose, preview, previewVersion: personalPreviewVersion }, ...items])); }
  catch (error) {
    if (!preview || error.name !== 'QuotaExceededError') throw error;
    localStorage.setItem(personalKey, JSON.stringify([{ name, pose }, ...items]));
  }
  updatePersonalControls(name);
  notify(`已保存「${name}」`);
}

function chosenPersonal() {
  return readPersonal().find(item => item.name === byId('personal-picker').value);
}

async function loadPersonal() {
  const item = chosenPersonal();
  if (!item) return;
  const parsed = parsePose(item.pose);
  if (parsed.kind === 'eagle') parsed.state.lighting ??= scene.getState().lighting;
  if (!await applyParsed(parsed)) return;
  libraryDialog.close();
  notify(`已载入「${item.name}」`);
}

function deletePersonal() {
  const item = chosenPersonal();
  if (!item) return;
  localStorage.setItem(personalKey, JSON.stringify(readPersonal().filter(row => row.name !== item.name)));
  updatePersonalControls('');
}

function exportPersonal() {
  const item = chosenPersonal();
  if (!item) return;
  downloadBlob(new Blob([JSON.stringify(item.pose, null, 2)], { type: 'application/json' }), `${shotFileStem(item.name, 0)}.eagle-pose.json`);
}

function renderLibrary() {
  const search = byId('action-search').value.trim().toLowerCase();
  const category = byId('action-category').value;
  const names = { pose: '身体动作', gesture: '手势', idle: '待机' };
  const matches = Object.entries(ACTION_PRESETS).filter(([id, action]) =>
    (category === 'all' || category === action.group) && `${id} ${action.label}`.toLowerCase().includes(search));
  const list = byId('action-list');
  list.replaceChildren(...matches.map(([id, action]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'action-card';
    button.dataset.builtinAction = id;
    const media = document.createElement('span');
    media.className = 'action-card-media';
    const image = document.createElement('img');
    image.alt = '';
    image.width = 300;
    image.height = 400;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.draggable = false;
    image.addEventListener('error', () => { image.hidden = true; }, { once: true });
    image.src = `./assets/action-previews/${id}.webp`;
    media.append(image);
    const caption = document.createElement('span');
    caption.className = 'action-card-caption';
    const label = document.createElement('strong');
    label.textContent = action.label;
    const detail = document.createElement('span');
    detail.textContent = action.duration ? `${names[action.group]} · ${action.duration} 秒` : names[action.group];
    caption.append(label, detail);
    button.append(media, caption);
    button.addEventListener('click', () => {
      try { chooseBuiltin(id); } catch (error) { notify(error); }
    });
    return button;
  }));
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'panel-note';
    empty.textContent = '没有符合条件的动作。';
    list.append(empty);
  }
}

function openLibrary() {
  pauseMotion();
  byId('library-status').textContent = '';
  updatePersonalControls();
  updateVideoControls();
  renderLibrary();
  if (!libraryDialog.open) libraryDialog.showModal();
}

function motionState() {
  const { angles, jointOffsets, position, fingerRotations, poseSource } = scene.getState();
  const upper = scene.getJointPosition('shoulderCenter');
  const lower = scene.getJointPosition('chest');
  const chestMotion = [1, 2].map(axis => .75 * upper[axis] + .25 * lower[axis]);
  return { angles, jointOffsets, position, fingerRotations, poseSource, chestMotion };
}

function chooseBuiltin(id) {
  if (videoRequest || detectRequest) throw new Error('等待当前姿势识别结束。');
  const action = ACTION_PRESETS[id];
  if (!action.duration) {
    edit(() => scene.applyAction(id));
    libraryDialog.close();
    return;
  }
  if (motion) stopMotion(false);
  endEdit();
  const original = scene.getState();
  const frames = [];
  try {
    const intervals = Math.ceil(action.duration * 12);
    let base;
    for (let index = 0; index <= intervals; index++) {
      const time = index * action.duration / intervals;
      base = scene.applyAction(id, time, base);
      frames.push({ time, ...motionState() });
    }
  } finally { scene.setState(original); }
  showMotion(action.label, action.duration, frames);
  libraryDialog.close();
}

function updateVideoControls() {
  const button = actionButton('load-motion');
  if (!button) return;
  button.disabled = !videoFile || Boolean(videoRequest || detectRequest) || !modelStatus.wholebody?.available;
  actionButton('cancel-motion').disabled = !videoRequest;
  actionButton('pick-motion').disabled = Boolean(videoRequest);
}

async function loadVideoMotion() {
  if (!videoFile || videoRequest || detectRequest || !modelStatus.wholebody?.available) return;
  const clip = videoFile;
  const request = new AbortController();
  videoRequest = request;
  updateDetect();
  const status = byId('motion-status');
  status.textContent = '正在读取本机视频…';
  try {
    const parsed = await sampleVideoPose(clip, {
      fps: byId('motion-fps').valueAsNumber, start: byId('motion-start').valueAsNumber,
      duration: byId('motion-duration').valueAsNumber, signal: request.signal,
      async detect(blob, { signal }) {
        const response = await fetch('./api/models/wholebody/detect', { method: 'POST', body: blob, signal,
          headers: { 'Content-Type': blob.type } });
        const result = await response.json();
        if (!response.ok || !result.pose) throw new Error(result.error || '这一帧没有得到人体姿势。');
        return result.pose;
      },
      onProgress({ completed, total, failed }) { status.textContent = `已处理 ${completed}/${total} 帧${failed ? ` · 漏检 ${failed} 帧` : ''}`; },
    });
    endEdit();
    const original = scene.getState();
    const frames = [];
    try {
      scene.setState({ footLocks: {}, poseSource: null });
      for (const { time, pose } of parsed.frames) {
        try {
          const frame = parsePose(pose);
          scene.applyTargets(frame.points, { fitAnatomy: true, space: frame.space, detail: frame.detail });
          frames.push({ time, ...motionState(), poseSource: { model: 'wholebody', keypoints: pose } });
        } catch { /* A frame with unusable body joints is skipped; nearby frames still interpolate. */ }
      }
    } finally { scene.setState(original); }
    if (frames.length < 2) throw new Error(parsed.failed[0]?.message || '至少需要两帧可用的人体姿势。');
    const failed = parsed.failed.length + parsed.frames.length - frames.length;
    status.textContent = `${frames.length} 帧 · ${parsed.duration.toFixed(1)} 秒${failed ? ` · 已跳过 ${failed} 帧` : ''}`;
    if (motion) stopMotion(false);
    showMotion(clip.name, parsed.duration, frames);
    libraryDialog.close();
  } catch (error) {
    status.textContent = request.signal.aborted ? '已取消视频识别。' : error.message;
  } finally {
    videoRequest = null;
    updateDetect();
  }
}

function showMotion(label, duration, frames) {
  motion = { label, duration, frames, original: scene.getState(), time: 0 };
  byId('motion-controls').hidden = false;
  byId('motion-time').max = duration;
  seekMotion(0);
  updateApplyButton();
}

function seekMotion(value) {
  if (!motion || !Number.isFinite(value)) return;
  const { frames } = motion;
  const time = Math.max(0, Math.min(value, motion.duration));
  const found = frames.findIndex(frame => frame.time >= time);
  const index = found < 0 ? frames.length - 1 : found;
  const b = frames[index];
  const a = index && found >= 0 ? frames[index - 1] : b;
  const amount = a === b ? 1 : (time - a.time) / (b.time - a.time);
  const lerp = (from, to) => from + (to - from) * amount;
  const nearest = amount < .5 ? a : b;
  const angles = Object.fromEntries(Object.entries(b.angles).map(([joint, row]) => [joint, row.map((to, axis) => {
    const from = a.angles[joint][axis];
    return from + (((to - from + 540) % 360) - 180) * amount;
  })]));
  scene.setState({ angles, position: b.position.map((to, axis) => lerp(a.position[axis], to)), footLocks: {},
    ...(motion.nearest === nearest ? {} : { jointOffsets: nearest.jointOffsets, fingerRotations: nearest.fingerRotations, poseSource: nearest.poseSource }) });
  scene.setChestMotion(motion.original.chestControls.follow ? chestMotionAt(frames, time) : null);
  motion.nearest = nearest;
  motion.time = time;
  byId('motion-time').value = time;
  byId('motion-label').value = `${motion.label} · ${time.toFixed(2)} / ${motion.duration.toFixed(2)} 秒`;
  updateAngles();
  if (byId('light-panel').open) updateLightPanel();
}

function pauseMotion() {
  if (!motion) return;
  cancelAnimationFrame(motionFrame);
  motionFrame = 0;
  actionButton('toggle-motion').textContent = '播放';
}

function toggleMotion() {
  if (!motion) return;
  if (motionFrame) { pauseMotion(); return; }
  const started = performance.now() - motion.time * 1000;
  let last = 0;
  actionButton('toggle-motion').textContent = '暂停';
  function tick(now) {
    if (!motion) return;
    if (now - last >= 30) {
      seekMotion(((now - started) / 1000) % motion.duration);
      last = now;
    }
    motionFrame = requestAnimationFrame(tick);
  }
  motionFrame = requestAnimationFrame(tick);
}

function stopMotion(commit) {
  if (!motion) return;
  pauseMotion();
  const { original, chestEdited } = motion;
  const frame = commit ? scene.getState() : null;
  if (frame?.chestControls.follow) frame.chestControls.offsets = scene.getChestMotionOffsets();
  scene.setChestMotion();
  motion = null;
  byId('motion-controls').hidden = true;
  scene.setState(original);
  if (frame) edit(() => scene.setState(frame));
  else {
    updateStageSettings();
    updateSelection();
    if (chestEdited) saveLocalPose();
  }
  updateApplyButton();
}

async function showOutput(mode = output) {
  if (modelSelection) await modelSelection;
  output = mode;
  const revision = ++outputRevision;
  const isJson = mode === 'json' || mode === 'openpose' || mode === 'openpose25';
  const download = actionButton('download-output');
  const copyButton = actionButton('copy-output');
  all('[data-output]').forEach(tab => tab.setAttribute('aria-pressed', String(tab.dataset.output === mode)));
  outputCanvas.hidden = true;
  outputData.hidden = true;
  download.disabled = true;
  copyButton.hidden = !isJson;
  copyButton.disabled = true;
  outputStatus.textContent = '正在生成预览…';
  try {
    if (isJson) {
      const state = scene.exportState();
      outputData.value = JSON.stringify(mode === 'openpose' ? state.openpose : mode === 'openpose25' ? state.openpose_body25 : state, null, 2);
      outputData.hidden = false;
      copyButton.disabled = false;
      outputStatus.textContent = formats[mode];
    } else {
      const image = createOutputCanvas();
      await scene.renderOutput(mode, image);
      if (revision !== outputRevision) return;
      outputCanvas.width = image.width;
      outputCanvas.height = image.height;
      outputCanvas.getContext('2d').drawImage(image, 0, 0);
      outputCanvas.hidden = false;
      outputStatus.textContent = `${formats[mode]} · ${image.width} × ${image.height} px`;
    }
    download.disabled = false;
  } catch (error) {
    if (revision === outputRevision) outputStatus.textContent = error.message || '输出预览失败。';
  }
}

function createOutputCanvas() {
  return document.createElement('canvas');
}

function pngBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('无法生成 PNG。'));
  }, 'image/png'));
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadOutput() {
  if (output === 'json' || output === 'openpose' || output === 'openpose25') {
    const file = output === 'openpose' ? 'eagle-openpose.json' : output === 'openpose25' ? 'eagle-body25.json' : 'eagle-pose.json';
    downloadBlob(new Blob([`${outputData.value}\n`], { type: 'application/json' }), file);
    return;
  }
  const mode = output;
  const image = await pngBlob(outputCanvas);
  downloadBlob(image, `eagle-pose-${mode}.png`);
}

function updateBatchButton() {
  const ready = all('[data-batch-shot]:checked').length && all('[data-batch-kind]:checked').length;
  actionButton('execute-batch').disabled = batchExporting || !ready;
}

function openBatch() {
  if (detectRequest || applying) throw new Error('等待当前操作结束后再导出。');
  const { shots } = scene.getState();
  byId('batch-shots').replaceChildren(...shots.map(shot => {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    checkbox.dataset.batchShot = shot.id;
    const title = document.createElement('span');
    title.textContent = shot.name;
    label.append(checkbox, title);
    return label;
  }));
  byId('batch-progress').hidden = true;
  byId('batch-status').textContent = '每个镜头按其保存的相机与动作渲染。';
  updateBatchButton();
  if (!batchDialog.open) batchDialog.showModal();
}

function closeBatch() {
  if (batchExporting) {
    cancelBatch = true;
    byId('batch-status').textContent = '正在取消导出…';
  } else batchDialog.close();
}

async function executeBatch() {
  if (batchExporting || detectRequest || applying) return;
  const config = scene.getState();
  const selected = new Set(all('[data-batch-shot]:checked').map(input => input.dataset.batchShot));
  const kinds = all('[data-batch-kind]:checked').map(input => input.dataset.batchKind);
  const shots = config.shots.filter(shot => selected.has(shot.id));
  if (!shots.length || !kinds.length) return;
  const options = all('#batch-dialog input[type="checkbox"]');
  const progress = byId('batch-progress');
  const status = byId('batch-status');
  const entries = [];
  const manifest = [];
  batchExporting = true;
  cancelBatch = false;
  options.forEach(input => { input.disabled = true; });
  actionButton('close-batch').textContent = '取消';
  updateBatchButton();
  progress.hidden = false;
  progress.max = shots.length;
  progress.value = 0;
  try {
    for (const [index, shot] of shots.entries()) {
      if (cancelBatch) break;
      status.textContent = `正在导出 ${index + 1} / ${shots.length} · ${shot.name}`;
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (shot.actor.model) await scene.ensureModel(shot.actor.model, shot.actor.meshAsset);
      if (cancelBatch) break;
      scene.loadShot(shot.id);
      const folder = shotFileStem(shot.name, config.shots.indexOf(shot));
      const assets = {};
      for (const kind of kinds) {
        if (cancelBatch) break;
        if (kind === 'json') {
          const { shots: _bookmarks, activeShot: _active, ...pose } = scene.exportState();
          assets.eagle = 'eagle.json';
          assets.openpose = 'openpose-coco18.json';
          assets.body25 = 'openpose-body25.json';
          for (const [name, value] of [[assets.eagle, pose], [assets.openpose, pose.openpose], [assets.body25, pose.openpose_body25]]) {
            entries.push({ name: `${folder}/${name}`, data: JSON.stringify(value, null, 2) });
          }
        } else {
          const canvas = createOutputCanvas();
          scene.renderOutput(kind, canvas);
          assets[kind] = `${kind}.png`;
          entries.push({ name: `${folder}/${assets[kind]}`, data: await pngBlob(canvas) });
        }
      }
      manifest.push({ name: shot.name, folder, camera: shot.camera, assets });
      progress.value = index + 1;
    }
    if (cancelBatch) { status.textContent = '已取消导出。'; return; }
    status.textContent = '正在打包 ZIP…';
    entries.push({ name: 'manifest.json', data: JSON.stringify({ schema: 'eagle-pose-batch', version: 1, shots: manifest }, null, 2) });
    const zip = await makePoseZip(entries);
    if (cancelBatch) { status.textContent = '已取消导出。'; return; }
    downloadBlob(zip, 'eagle-pose-shots.zip');
    status.textContent = `已导出 ${shots.length} 个镜头。`;
  } catch (error) {
    status.textContent = error.message || '批量导出失败。';
  } finally {
    scene.setState(config);
    batchExporting = false;
    actionButton('close-batch').textContent = '关闭';
    options.forEach(input => { input.disabled = false; });
    updateBatchButton();
    updateSelection();
  }
}

async function copyOutput() {
  if (!navigator.clipboard?.writeText) {
    outputData.focus();
    outputData.select();
    outputStatus.textContent = 'JSON 已选中，按 Ctrl+C 复制。';
    return;
  }
  await navigator.clipboard.writeText(outputData.value);
  outputStatus.textContent = '已复制姿势 JSON。';
}

function updateApplyButton() {
  if (!embed) return;
  const button = actionButton('apply-node');
  button.disabled = !embedReady || applying || Boolean(modelRequest || modelSelection || detectRequest || videoRequest || motion || pendingReferenceId);
  button.textContent = applying ? '保存中…' : '应用到节点';
}

function setApplying(value) {
  applyRevision++;
  applying = value;
  document.querySelector('.pose-workspace').inert = value;
  document.querySelector('.header-actions').inert = value;
  updateModelInput();
  updateApplyButton();
}

async function applyToNode() {
  if (!embedReady || applying || modelRequest || detectRequest || videoRequest || motion || pendingReferenceId) return;
  setApplying(true);
  const revision = applyRevision;
  try {
    endEdit();
    const pose = scene.exportState();
    // Render before asynchronous PNG encoding so every image shares one pose and camera.
    const frames = imageModes.map(mode => {
      const canvas = createOutputCanvas();
      scene.renderOutput(mode, canvas);
      return [mode, canvas];
    });
    const images = Object.fromEntries(await Promise.all(frames.map(async ([mode, canvas]) => [mode, await pngBlob(canvas)])));
    if (revision !== applyRevision) return;
    window.parent.postMessage({ type: 'eagle-pose:apply', pose, images }, location.origin);
  } catch (error) {
    if (revision !== applyRevision) return;
    setApplying(false);
    window.parent.postMessage({ type: 'eagle-pose:capture-error', message: error.message || '生成姿势输出失败。' }, location.origin);
    throw error;
  }
}

function configureEmbed() {
  if (!embed) return;
  const initialState = scene.getState();
  let restoreRevision = 0;
  let restoring;
  actionButton('outputs').classList.remove('primary');
  actionButton('apply-node').hidden = false;
  actionButton('detect-connected').hidden = false;
  async function restoreEmbeddedPose(pose) {
    const revision = ++restoreRevision;
    const selection = beginPoseSelection();
    embedReady = false;
    if (applying) setApplying(false);
    updateModel();
    updateApplyButton();
    try {
      const parsed = pose ? parsePose(pose) : null;
      if (parsed && parsed.kind !== 'eagle') throw new Error('工作流中的姿势格式无效。');
      if (parsed?.state.model) await scene.ensureModel(parsed.state.model, parsed.state.meshAsset);
      if (revision !== restoreRevision || selection !== poseSelectionRevision) return;
      detectRequest?.abort();
      detectRequest = null;
      detectionImageRevision++;
      previewRevision++;
      pendingReferenceId = null;
      detectionImage = null;
      detectionImageName.hidden = true;
      detectionImageName.textContent = '';
      detectionImageName.removeAttribute('title');
      videoRequest?.abort();
      if (motion) stopMotion(false);
      clearBodySliders();
      beforeEdit = null;
      undo.length = redo.length = 0;
      scene.setState({ ...initialState, ...parsed?.state });
      updateStageSettings();
      updateSelection();
      updateHistory();
    } catch (error) {
      if (revision === restoreRevision) notify(error);
      return error;
    } finally {
      if (revision === restoreRevision) {
        embedReady = true;
        updateModel();
        updateDetect();
      }
    }
  }
  async function captureOnRequest() {
    function reject(message) {
      window.parent.postMessage({ type: 'eagle-pose:capture-error', message }, location.origin);
    }
    try {
      let pending;
      let error;
      do {
        pending = restoring;
        error = await pending;
      } while (pending !== restoring);
      if (error) throw error;
      if (modelSelection) await modelSelection;
      if (applying) return;
      if (actionButton('apply-node').disabled) {
        reject('请结束当前识别或动作预览，再运行工作流。');
        return;
      }
    } catch (error) {
      reject(error.message || '白模加载失败。');
      return;
    }
    void applyToNode().catch(notify);
  }
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    if (event.data?.type === 'eagle-pose:init') restoring = restoreEmbeddedPose(event.data.pose);
    if (event.data?.type === 'eagle-pose:request-apply') void captureOnRequest();
    if (event.data?.type === 'eagle-pose:reference-connection') {
      hasConnectedReference = event.data.connected === true;
      updateDetect();
    }
    if (event.data?.type === 'eagle-pose:reference-result') {
      void receiveConnectedReference(event.data);
    }
    if (event.data?.type === 'eagle-pose:model-connection') {
      hasConnectedModel = event.data.connected === true;
      updateModelInput();
    }
    if (event.data?.type === 'eagle-pose:model-result') void receiveConnectedModel(event.data);
    if (event.data?.type === 'eagle-pose:error' && applying) {
      setApplying(false);
      notify(event.data.message || '无法保存姿势输出。');
    }
    if (event.data?.type === 'eagle-pose:saved' && applying) {
      setApplying(false);
      notify('姿势已应用到节点。');
    }
  });
  window.parent.postMessage({ type: 'eagle-pose:ready' }, location.origin);
}

function updateLightPanel() {
  const slot = scene.getLight(selectedLight);
  byId('light-slot').value = selectedLight;
  for (const input of all('[data-light-param]')) {
    const key = input.dataset.lightParam;
    if (input.type === 'checkbox') input.checked = slot[key];
    else input.value = slot[key];
    if (input.type === 'range') {
      input.parentElement.querySelector('output').value = key === 'intensity' ? slot[key].toFixed(2) : Math.round(slot[key]) + '°';
    }
  }
  for (const input of all('[data-light-axis]')) input.value = Number(slot.position[input.dataset.lightAxis].toFixed(3));
}

function bindLights() {
  const target = document.querySelector('[data-light-param="target"]');
  target.append(...JOINTS.map(joint => new Option(joint.label, joint.id)));
  byId('light-slot').addEventListener('change', event => {
    selectedLight = event.target.value;
    scene.selectLight(selectedLight);
    if (currentTool === 'light' && scene.frameLight(selectedLight, true)) saveLocalPose();
    updateLightPanel();
  });
  for (const input of all('[data-light-param]')) {
    const apply = () => {
      const value = input.type === 'checkbox' ? input.checked : input.type === 'range' ? input.valueAsNumber : input.value;
      scene.setState({ lighting: { slots: { [selectedLight]: { [input.dataset.lightParam]: value } } } });
      updateLightPanel();
    };
    if (input.type === 'range') {
      input.addEventListener('input', () => { startEdit(); apply(); });
      for (const event of ['change', 'blur', 'pointercancel']) input.addEventListener(event, endEdit);
    } else input.addEventListener('change', () => edit(apply));
  }
  for (const input of all('[data-light-axis]')) {
    input.addEventListener('change', () => {
      if (!Number.isFinite(input.valueAsNumber)) { updateLightPanel(); return; }
      const position = scene.getLight(selectedLight).position;
      position[input.dataset.lightAxis] = input.valueAsNumber;
      edit(() => scene.moveLight(selectedLight, position));
    });
    input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
  }
}

function bindInputs() {
  whiteOutputBackground.addEventListener('change', () => edit(() => scene.setState({ whiteBackground: whiteOutputBackground.value })));
  resetWhiteOutputBackground.addEventListener('click', () => edit(() => scene.setState({ whiteBackground: DEFAULT_WHITE_BACKGROUND })));
  bindBodyPresets();
  outputRatioLock.addEventListener('click', toggleOutputRatioLock);
  for (const input of outputSizes) {
    input.addEventListener('change', changeOutputSize);
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      input.blur();
    });
  }
  bindLights();
  bindFingerEditor();
  bindBodyPercents();
  for (const axis of axes) {
    const slider = inputFor(axis);
    const number = inputFor(axis, true);
    slider.addEventListener('input', () => {
      startEdit();
      setAngle(axis, slider.valueAsNumber);
    });
    for (const event of ['change', 'blur', 'pointercancel']) slider.addEventListener(event, endEdit);
    number.addEventListener('change', () => edit(() => setAngle(axis, number.valueAsNumber)));
    number.addEventListener('keydown', event => { if (event.key === 'Enter') number.blur(); });
  }
  byId('rig-preset').addEventListener('change', event => edit(() => scene.setState({ profile: event.target.value })));
  byId('model-preset').addEventListener('change', event => void selectModel(event.target.value).catch(notify));
  byId('retry-human-model').addEventListener('click', retryHumanModel);
  byId('shot-picker').addEventListener('change', async event => {
    const picker = event.currentTarget;
    const id = picker.value;
    const selection = beginPoseSelection();
    const actor = scene.getState().shots.find(shot => shot.id === id)?.actor;
    try {
      if (actor?.model) await scene.ensureModel(actor.model, actor.meshAsset);
      if (selection === poseSelectionRevision && picker.value === id) edit(() => {
        leaveLightTool();
        scene.loadShot(id);
      });
    } catch (error) {
      if (selection === poseSelectionRevision) {
        updateStageSettings();
        notify(error);
      }
    }
  });
  byId('joint-limits').addEventListener('change', event => edit(() => scene.setState({ jointLimits: event.target.checked })));
  batchDialog.addEventListener('change', updateBatchButton);
  batchDialog.addEventListener('cancel', event => {
    if (!batchExporting) return;
    event.preventDefault();
    closeBatch();
  });
  for (const [index, input] of all('[data-move-axis]').entries()) {
    input.addEventListener('change', () => {
      const position = scene.getJointPosition(selected);
      if (!position || !Number.isFinite(input.valueAsNumber)) return;
      position[index] = input.valueAsNumber;
      edit(() => scene.moveJoint(selected, position));
      input.value = Number(scene.getJointPosition(selected)[index].toFixed(3));
    });
    input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
  }
  for (const input of all('[data-body], [data-body-value], [data-setting]')) {
    const bodyKey = input.dataset.body || input.dataset.bodyValue;
    const key = input.dataset.setting;
    const apply = () => {
      const value = ['range', 'number'].includes(input.type) ? input.valueAsNumber : input.value;
      if (bodyKey) scene.setState({ body: { [bodyKey]: value } });
      else if (key === 'fov') scene.setState({ camera: { fov: value } });
      else if (key === 'pelvisFollow') scene.setState({ pelvisFollow: value });
      else if (navigationFields.includes(key)) scene.setState({ navigation: { [key]: value } });
      else scene.setState({ lighting: { [key]: value } });
      if (key) formatRange(input);
    };
    if (input.type === 'range') {
      const exact = bodyKey && document.querySelector(`[data-body-value="${bodyKey}"]`);
      input.addEventListener('input', () => {
        startEdit();
        if (!bodyKey) {
          apply();
          return;
        }
        const value = input.valueAsNumber;
        queueBodySlider(bodyKey, value);
        if (exact) exact.value = value;
        updateBodyPercent(bodyKey, value);
      });
      for (const event of ['change', 'blur', 'pointercancel']) input.addEventListener(event, endEdit);
    } else input.addEventListener('change', () => {
      if (input.dataset.bodyValue && !Number.isFinite(input.valueAsNumber)) { updateBodyControls(); return; }
      edit(apply);
    });
  }
  for (const input of all('[data-landmark]')) {
    input.addEventListener('change', () => edit(() => scene.setState({ landmarks: { [input.dataset.landmark]: input.checked } })));
  }
  for (const input of all('[data-chest-toggle]')) {
    input.addEventListener('change', () => setChestControls({ [input.dataset.chestToggle]: input.checked }));
  }
  for (const input of all('[data-chest-offset]')) {
    input.addEventListener('change', () => {
      if (!Number.isFinite(input.valueAsNumber)) { updateChestControls(); return; }
      const [side, axis] = input.dataset.chestOffset.split(':');
      const offset = scene.getState().chestControls.offsets[side];
      offset[axis] = input.valueAsNumber / 100;
      setChestControls({ offsets: { [side]: offset } });
    });
    input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
  }
  const chestStrength = byId('chest-follow-strength');
  chestStrength.addEventListener('input', () => setChestControls({ strength: chestStrength.valueAsNumber }, true));
  for (const event of ['change', 'blur', 'pointercancel']) chestStrength.addEventListener(event, endEdit);
  referenceModel.addEventListener('change', showModelStatus);
  byId('reference-file').addEventListener('change', event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) void chooseDetectionImage(file);
  });
  const editingReferenceFile = byId('viewport-reference-file');
  byId('viewport-reference-pick').addEventListener('click', () => editingReferenceFile.click());
  byId('viewport-reference-clear').addEventListener('click', () => {
    previewRevision++;
    showEditingReference(null);
  });
  editingReferenceFile.addEventListener('change', event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) void chooseEditingReference(file);
  });
  bindImageDrop(viewport, {
    reserve: () => !scene.getModelInfo().rigless && canDetectDroppedImage() ? ++detectionImageRevision : null,
    isCurrent: revision => revision === detectionImageRevision,
    accept: detectDroppedImage,
    reportError: error => { referenceStatus.textContent = error.message; },
  });
  bindImageDrop(referenceCard, {
    reserve: () => ++previewRevision,
    isCurrent: revision => revision === previewRevision,
    accept: chooseEditingReference,
    reportError: notify,
  });
  byId('pose-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const selection = beginPoseSelection();
    try {
      const message = await applyParsed(parsePose(await file.text()), selection);
      if (message) notify(message);
    } catch (error) {
      if (selection === poseSelectionRevision) notify(error);
    }
  });
  byId('action-search').addEventListener('input', renderLibrary);
  byId('action-category').addEventListener('change', renderLibrary);
  byId('personal-picker').addEventListener('change', () => updatePersonalControls());
  byId('motion-file').addEventListener('change', event => {
    videoFile = event.target.files[0];
    event.target.value = '';
    byId('motion-status').textContent = videoFile?.name || '';
    updateVideoControls();
  });
  byId('motion-time').addEventListener('input', event => {
    pauseMotion();
    seekMotion(event.target.valueAsNumber);
  });
}

function bindButtons() {
  const actions = {
    undo: () => restore(undo, redo), redo: () => restore(redo, undo),
    reset: () => edit(() => scene.preset('neutral')),
    frame: () => { leaveLightTool(); scene.frame(); saveLocalPose(); },
    'locate-light': () => {
      if (currentTool !== 'light') setTool('light');
      scene.frameLight(selectedLight);
    },
    fullscreen: toggleFullWindow,
    'save-shot': () => edit(() => scene.saveShot(byId('shot-name').value)),
    'update-shot': () => edit(() => scene.saveShot(byId('shot-name').value, byId('shot-picker').value)),
    'remove-shot': () => edit(() => scene.removeShot(byId('shot-picker').value)),
    'pin-left': () => edit(() => scene.toggleFootLock('left')),
    'pin-right': () => edit(() => scene.toggleFootLock('right')),
    'ground-feet': () => edit(() => scene.groundFeet()),
    'open-batch': openBatch, 'close-batch': closeBatch, 'execute-batch': executeBatch,
    'reset-joint': () => selected && edit(() => scene.setJoint(selected, [0, 0, 0])),
    'reset-offset': () => edit(() => scene.resetJointOffset(selected)),
    mirror: () => edit(() => scene.mirror()),
    'import-pose': () => byId('pose-file').click(),
    'pick-image': () => byId('reference-file').click(), detect, 'detect-connected': detectConnected, 'read-model': readConnectedModel,
    'open-library': openLibrary, 'close-library': () => libraryDialog.close(),
    'save-personal': savePersonal, 'load-personal': loadPersonal, 'delete-personal': deletePersonal, 'export-personal': exportPersonal,
    'pick-motion': () => byId('motion-file').click(), 'load-motion': loadVideoMotion, 'cancel-motion': () => videoRequest?.abort(),
    'toggle-motion': toggleMotion, 'commit-motion': () => stopMotion(true), 'close-motion': () => stopMotion(false),
    outputs: () => { pauseMotion(); if (!outputDialog.open) outputDialog.showModal(); return showOutput(); },
    'apply-node': applyToNode,
    'close-output': () => outputDialog.close(),
    'download-output': downloadOutput, 'copy-output': copyOutput,
  };
  for (const [key, action] of Object.entries(actions)) {
    actionButton(key)?.addEventListener('click', async () => {
      try { await action(); }
      catch (error) { if (outputDialog.open) outputStatus.textContent = error.message; else notify(error); }
    });
  }
  for (const button of all('[data-pose]')) button.addEventListener('click', () => edit(() => scene.preset(button.dataset.pose)));
  for (const button of all('[data-view]')) button.addEventListener('click', () => setView(button.dataset.view));
  for (const button of all('[data-tool]')) button.addEventListener('click', () => setTool(button.dataset.tool));
  for (const button of all('[data-guide]')) button.addEventListener('click', () => {
    const id = button.dataset.guide;
    const editingLight = id === 'light' && currentTool === 'light';
    if (editingLight) setTool('rotate');
    scene.setState({ viewGuides: { [id]: !editingLight && !scene.getState().viewGuides[id] } });
    updateStageSettings();
    saveLocalPose();
  });
  for (const button of all('[data-output]')) button.addEventListener('click', () => void showOutput(button.dataset.output));
  outputDialog.addEventListener('close', () => { if (!outputDialog.open) outputRevision += 1; });
  document.addEventListener('fullscreenchange', updateWindowButton);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !outputDialog.open && !batchDialog.open && !libraryDialog.open && document.documentElement.classList.contains('is-focus-view')) {
      event.preventDefault();
      setFocusView(false);
      return;
    }
    if (applying || outputDialog.open || batchDialog.open || libraryDialog.open || event.target.matches?.('input,select,textarea,[contenteditable]')) return;
    const key = event.key.toLowerCase();
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.target === byId('pose-canvas') && ['e', 'r'].includes(key)) {
      event.preventDefault();
      setTool(key === 'e' ? 'move' : 'rotate');
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    if (key === 'y' || event.shiftKey) restore(redo, undo);
    else restore(undo, redo);
  });
}

try {
  byId('view-status').textContent = '正在载入模型…';
  scene = await createPoseScene(byId('pose-canvas'), {
    onOutputFrame: updateCameraFrame,
    select: id => select(id, true), selectLight: id => { selectedLight = id; setTool('light'); },
    startEdit, updateEdit: () => {
      updateAngles();
      if (Object.hasOwn(CHEST_HANDLES, selected)) updateChestControls();
      if (byId('light-panel').open) updateLightPanel();
    },
    endEdit, viewChange: updateView, viewSettled: saveLocalPose,
  });
  if (!embed) {
    try {
      const saved = localStorage.getItem(localPoseKey);
      if (saved) {
        const parsed = parsePose(saved);
        if (parsed.kind === 'eagle') {
          if (parsed.state.model) await scene.ensureModel(parsed.state.model, parsed.state.meshAsset);
          scene.setState(parsed.state);
        }
      }
    } catch { /* Ignore old or invalid local pose snapshots. */ }
  }
  tree();
  bindInputs();
  bindButtons();
  select(selected);
  setTool(currentTool);
  updateView();
  updateModel();
  updateStageSettings();
  updateHistory();
  configureEmbed();
  modelsReady = checkModels();
} catch (error) {
  byId('view-status').textContent = '模型载入失败';
  const message = byId('viewport-error');
  message.textContent = error.message || '3D 视图无法初始化。';
  message.hidden = false;
}
