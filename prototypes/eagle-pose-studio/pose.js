import { createPoseScene, poseKey, focalFromFov, fovFromFocal, defaultBody, GROUND_PIVOT, JOINTS, FINGER_JOINTS, fingerCurlRange, TORSO_MOVE_JOINTS, CHEST_HANDLES, DEFAULT_WHITE_BACKGROUND } from './rig.js';
import { makePoseZip, parsePose, POSE_IMAGE_SIZE_RANGE, shotFileStem } from './pose-format.js';
import { ACTION_PRESETS, canUseAction, chestMotionAt } from './pose-actions.js';
import { estimateReferenceLight } from './pose-landmarks.js';
import { sampleVideoPose, sampleImageBatch } from './pose-video.js';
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
const formats = { white: '白模图', depth: '深度图', pose: '姿态图', json: 'Eagle 姿势 JSON', lighting: '光照 JSON', moss: 'MOSS 布局 JSON', universal: '通用布局 JSON', openpose: 'OpenPose JSON', openpose25: 'BODY_25 JSON' };
const navigationFields = ['orbit', 'pan', 'zoom'];
const chestVolumes = {
  A: [0, .48, .45, .44], B: [.21, .51, .48, .47], C: [.50, .50, .50, .50], D: [.77, .54, .58, .51],
  E: [.94, .60, .66, .54], F: [2.16, .66, .73, .55], G: [2.66, .72, .81, .57], xl: [4.45, .82, .92, .58],
};
const chestContourOffsets = { natural: [0, 0, 0], round: [.04, .18, 0], upper: [.16, .10, -.02], lower: [-.14, .07, -.02] };
const chestProfileFields = ['chestLift', 'chestRoundness', 'chestInward'];
const curvedBody = { weight: .31, muscle: .24, waist: .14, hips: .99 };
const modularBodyLabels = {
  Body_Type: '体型模板', Tall_Short: '身高', LegLength: '双腿长度',
  Breast_Size: '胸部体量', ChestLift: '提拉', ChestRound: '圆度', ChestGather: '聚拢',
  ChestMuscle: '胸肌体量', AbsDefinition: '腹肌轮廓', Shoulder_Type: '肩宽', Athletic: '肌肉量',
  WaistWidth: '腰宽', Hip_Wide: '胯宽', GluteVolume: '臀部体量', Leg_Size: '大腿宽度',
  Arm_Size: '手臂粗细', Head_Size: '头部大小', Body_Size: '身体宽度',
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
const lensControls = new Map(all('.lens-range').map(row => {
  const slider = row.querySelector('[data-setting]');
  const number = row.querySelector('[data-lens-value]');
  return [slider.dataset.setting, { slider, number }];
}));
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
let selected = GROUND_PIVOT.id;
let selectionModel;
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
let missingFbx;
let repairedFbxError;
let poseSelectionRevision = 0;
let toastTimer;
let embedReady = false;
let applying = false;
let applyRevision = 0;
let batchExporting = false;
let cancelBatch = false;
let motion;
let motionFrame = 0;
let keyPlayback = 0;
let timelineOpen = false;
let clip;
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
  const skeleton = JOINTS.filter(joint => !joints.has(joint.parent)).map(row);
  for (const branch of skeleton) branch.dataset.requiresRig = '';
  root.replaceChildren(row(GROUND_PIVOT), ...skeleton);
  byId('rig-count').textContent = `${joints.size} 个关节`;
}

function updateAngles() {
  updateCurls();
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
  const state = scene.getState();
  if (selectionModel !== state.model) {
    selectionModel = state.model;
    selected = GROUND_PIVOT.id;
    scene.selectJoint(selected);
  }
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
  const ground = selected === GROUND_PIVOT.id;
  const joint = ground ? GROUND_PIVOT : joints.get(selected) || fingerJoints.get(selected) || chest;
  byId('joint-heading').textContent = ground ? '当前控制点' : '当前关节';
  byId('rotation-heading').textContent = ground ? '整体旋转' : '局部旋转';
  byId('angle-hint').hidden = ground;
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
  const pinned = side && state.footLocks[side];
  const movingTorso = currentTool === 'move' && TORSO_MOVE_JOINTS.includes(selected);
  actionButton('reset-offset').hidden = !movingTorso && !chest;
  byId('move-hint').textContent = ground ? '按 R 绕脚底中心旋转，按 E 移动整个模型。'
    : chest ? '拖动端点可在画面内移动，按 E 可沿彩色轴调整深度或高度。'
    : currentTool !== 'move' ? '按 E 沿世界坐标轴移动骨盆、躯干或四肢控制点。'
    : selected === 'pelvis' ? '移动骨盆时，已锁定的脚会保持在原位。'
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
  if (id && id !== GROUND_PIVOT.id && !chest && !joints.has(id) && !(finger && scene?.getHandJoints(finger.side).includes(id))) return;
  endEdit();
  selected = id;
  scene?.selectJoint(id);
  if (id === GROUND_PIVOT.id && !['move', 'rotate'].includes(currentTool)) setTool('rotate');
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

// Coupled bend amounts in degrees, from knuckle to fingertip. Thumb opposition
// has a separate curve so it can cross the fingers without matching their arc.
const closing = { thumb: [32, 30, 38], index: [72, 87, 54], middle: [76, 90, 58],
  ring: [79, 90, 60], pinky: [82, 88, 58] };
function fingerValues(digit = null) {
  return FINGER_JOINTS.filter(j => j.side === fingerSide && (!digit || digit === j.digit) &&
    scene.getHandJoints(fingerSide).includes(j.id));
}
function updateCurls() {
  if (!scene || !byId('finger-editor').open) return;
  const joints = fingerValues();
  byId('hand-curls').hidden = joints.length === 0;
  const ratio = items => Math.round(100 * items.reduce((sum, j) =>
    sum + scene.getFingerCurl(j.id) / closing[j.digit][j.segment-1], 0) / Math.max(1, items.length));
  const hand = byId('hand-curl');
  hand.value = ratio(joints);
  hand.nextElementSibling.value = hand.value + '%';
  const closure = scene.getThumbClosure(fingerSide);
  byId('thumb-closure-row').hidden = closure == null;
  if (closure != null) {
    const input = byId('thumb-closure');
    const value = Math.round(closure);
    input.value = value;
    input.nextElementSibling.value = (value > 0 ? '+' : '') + value + '%';
  }
  for (const input of all('[data-finger-curl]')) {
    if (input.closest('[data-finger-side]').hidden) continue;
    const items = joints.filter(j => j.digit === input.dataset.fingerCurl);
    input.disabled = !items.length;
    input.value = ratio(items);
    input.title = items.length ? items[0].digitLabel + '联动 ' + input.value + '%' : '无可用指节';
  }
  const current = joints.find(j => j.id === selected);
  byId('joint-curl-row').hidden = !current;
  if (current) {
    const input = byId('joint-curl');
    input.previousElementSibling.textContent = current.digitLabel + ' ' + current.segment + ' 节';
    const [min, max] = byId('joint-limits').checked ? fingerCurlRange(current.id)
      : [-15, current.digit === 'thumb' ? 75 : [95,110,85][current.segment-1]];
    input.min = min;
    input.max = max;
    input.value = Math.round(scene.getFingerCurl(current.id));
    input.nextElementSibling.value = Math.round(scene.getFingerCurl(current.id)) + '°';
  }
}
function linkHandSlider(input, apply) {
  input.addEventListener('input', () => {
    startEdit();
    apply(input.valueAsNumber);
    updateAngles();
  });
  for (const event of ['change','blur','pointercancel']) input.addEventListener(event, endEdit);
}
function closingAngles(percent, digit) {
  return Object.fromEntries(fingerValues(digit).map(j => [j.id, percent * closing[j.digit][j.segment-1] / 100]));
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
        const curl = document.createElement('input');
        curl.type = 'range';
        curl.min = 0; curl.max = 100; curl.step = 1;
        curl.dataset.fingerCurl = joint.digit;
        curl.setAttribute('aria-label', (side === 'left' ? '左手' : '右手') + joint.digitLabel + '联动弯曲');
        linkHandSlider(curl, value => scene.setFingerCurls(closingAngles(value, joint.digit)));
        row.append(label, curl);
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
  byId('finger-editor').addEventListener('toggle', updateCurls);
  byId('hand-more-toggle').addEventListener('click', event => {
    const more = byId('hand-more');
    more.hidden = !more.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!more.hidden));
  });
  linkHandSlider(byId('hand-curl'), value => scene.setFingerCurls(closingAngles(value)));
  linkHandSlider(byId('joint-curl'), value => scene.setFingerCurls({ [selected]: value }));
  linkHandSlider(byId('thumb-closure'), value => scene.setThumbClosure(fingerSide, value));
  for (const button of all('[data-hand-pose]')) button.addEventListener('click', () => edit(() => {
    const mode = button.dataset.handPose;
    if (mode === 'reset') {
      const { fingerRotations } = scene.getState();
      for (const j of fingerValues()) delete fingerRotations[j.id];
      scene.setState({ fingerRotations });
    } else scene.setHandPose(fingerSide, mode, closing);
  }));
  byId('frame-hand').addEventListener('click', () => {
    leaveLightTool();
    if (fingerJoints.get(selected)?.side !== fingerSide && selected !== `${fingerSide}Wrist`) select(`${fingerSide}Wrist`);
    scene.frameHand(fingerSide);
  });
}

function updateModelAvailability(info = scene.getModelInfo()) {
  const select = byId('model-preset');
  const library = byId('local-model-options');
  const imported = byId('fbx-model-options');
  const available = new Set([...select.options].map(option => option.value));
  for (const { id, name } of info.localModels) {
    if (available.has(id)) continue;
    const group = id.startsWith('fbx-') ? imported : library;
    group.append(new Option(name, id));
    group.hidden = false;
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
  byId('preview-quality-field').hidden = !info.hasPreviewLod;
  byId('preview-quality').value = state.previewQuality;
  if (!modelSelection) select.value = state.model;
  for (const element of all('[data-requires-rig]')) element.hidden = info.rigless;
  document.querySelector('[data-guide="skeleton"]').disabled = info.rigless;
  byId('rig-heading').textContent = info.rigless ? '模型' : '骨骼';
  byId('rig-count').hidden = info.rigless;
  byId('viewport-title').textContent = info.rigless ? '模型视图' : '姿势视图';
  byId('viewport-instructions').textContent = info.rigless
    ? '选择脚底中心，按 E 移动或 R 旋转。' : '选择脚底中心或关节，按 E 移动或 R 旋转。';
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
  if (info.fbxParts) source.append(` · ${info.fbxParts} 个蒙皮部件`);
}

function updateModelInput() {
  actionButton('import-fbx').disabled = Boolean(modelRequest || modelSelection || applying || (embed && !embedReady));
  const button = actionButton('read-model');
  button.hidden = !embed;
  button.disabled = !embedReady || !hasConnectedModel || Boolean(modelRequest || modelSelection || applying);
  button.textContent = modelRequest ? '正在读取网格…' : '读取连线网格';
  button.title = hasConnectedModel ? '运行相连的上游网格节点' : '先连接上游 MESH 输出到角色网格端口';
}

function fbxStatus(text, error = false) {
  const status = byId('fbx-status');
  status.hidden = !text;
  status.textContent = text;
  status.dataset.error = String(error);
}

async function ensureSavedModel(state) {
  const revision = poseSelectionRevision;
  fbxStatus('');
  missingFbx = null;
  try { return await scene.ensureModel(state.model, state.meshAsset); }
  catch (error) {
    if (revision === poseSelectionRevision && state.model?.startsWith('fbx-')) {
      missingFbx = { state, error };
      fbxStatus(error.message, true);
    }
    throw error;
  }
}

async function importFbx(file) {
  if (!file || actionButton('import-fbx').disabled) return;
  beginPoseSelection();
  fbxStatus('正在本地读取骨架与蒙皮…');
  const operation = import('./local-fbx.js').catch(() => {
    throw new Error('无法加载 FBX 导入模块，请重启 ComfyUI 后刷新。');
  }).then(({ importLocalFbx }) => importLocalFbx(file, id => scene.ensureModel(id))).then(({ id, saved }) => {
    if (modelSelection !== operation) return;
    edit(() => {
      if (missingFbx?.state.model === id) {
        scene.setState(missingFbx.state);
        repairedFbxError = missingFbx.error;
        missingFbx = null;
      } else if (scene.getState().model !== id) {
        scene.setState({ model: id });
        scene.frame();
      }
    });
    fbxStatus(saved ? '已保存在此浏览器，原文件不会上传。' : '浏览器存储不可用，仅在当前页面生效。', !saved);
  });
  modelSelection = operation;
  updateModel();
  updateApplyButton();
  try { await operation; }
  catch (error) { if (modelSelection === operation) fbxStatus(error.message, true); }
  finally {
    if (modelSelection === operation) {
      modelSelection = null;
      updateModel();
      updateApplyButton();
    }
  }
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
      scene.setState({ model: 'linked-mesh', meshAsset: digest, position: [0, 0, 0], actorRotation: [0, 0, 0], footLocks: {} });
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
  pauseKeys();
  if (modelSelection) {
    modelSelection = null;
    fbxStatus('');
    updateModel();
    updateApplyButton();
  }
  return ++poseSelectionRevision;
}

async function selectModel(id) {
  beginPoseSelection();
  missingFbx = null;
  fbxStatus('');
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
  catch (error) {
    if (modelSelection === operation) {
      if (id.startsWith('fbx-')) fbxStatus(error.message, true);
      else notify(error);
    }
  }
  finally {
    if (modelSelection === operation) {
      modelSelection = null;
      updateModel();
      updateApplyButton();
    }
  }
}

const percentageSettings = ['pelvisFollow', 'gizmoScale', 'skeletonScale'];

function formatRange(input) {
  const display = input.parentElement.querySelector('output');
  if (!display) return;
  const raw = Number(input.value);
  const key = input.dataset.setting;
  display.value = percentageSettings.includes(key) ? `${Math.round(raw * 100)}%` : raw.toFixed(2);
}

function updateBodyControls(state = scene.getState()) {
  const male = state.body.sex === 'male';
  const articulation = document.querySelector('.chest-articulation');
  const place = ['modular-female', 'modular-petite'].includes(state.model) ? byId('modular-body-shape')
    : document.querySelector('.chest-controls .setting-stack');
  if (place && articulation.parentElement !== place) place.append(articulation);
  document.querySelector('.chest-controls').hidden = male;
  byId('male-body-controls').hidden = !male;
  for (const input of all('[data-body], [data-body-value]')) {
    const key = input.dataset.body || input.dataset.bodyValue;
    input.value = state.body[key];
    if (input.type === 'range') updateBodyPercent(key, state.body[key]);
  }
  updateChestPresets(state.body);
}

function modularSliderPercent(value, { min, max, golden, height, signed }) {
  if (golden || height || signed) return (signed && value > 0 ? '+' : '') + Number((100 * value).toFixed(1)) + '%';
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
    if (['Tall_Short','LegLength','Head_Size','Breast_Size'].includes(key)) {
      updateFigureReadout(byId('modular-body-fields'), { ...scene.getState().modularBody, ...Object.fromEntries(pendingModularBodySliders) },
        scene.getModelInfo().modularBodyControls);
    }
  });
  for (const event of ['change', 'blur', 'pointercancel']) input.addEventListener(event, endEdit);
  row.append(caption, input, display, reset);
  return row;
}

function figurePresets(key, values) {
  const group = document.createElement('div');
  group.className = 'figure-presets';
  for (const [label, value, id] of values) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button compact';
    button.textContent = label;
    if (id) button.id = id;
    button.dataset.figurePreset = key;
    button.value = value;
    button.title = label + ' · ' + Number((100 * value).toFixed(1)) + '%';
    button.addEventListener('click', () => edit(() => scene.setState({ modularBody: { [key]: Number(button.value) } })));
    group.append(button);
  }
  return group;
}

function updateFigureReadout(fields, settings, controls) {
  const legs = controls.LegLength;
  if (!legs) return;
  const delta = (settings.LegLength - 1) * legs.span;
  const base = controls.Tall_Short.height + controls.Tall_Short.headDy * settings.Head_Size;
  const h = base + delta;
  const golden = fields.querySelector('#figure-golden');
  golden.value = 1 + (.618 * base - legs.navel) / (.382 * legs.span);
  golden.title = '黄金比例 · ' + (100 * Number(golden.value)).toFixed(1) + '%';
  fields.querySelector('#figure-proportions').textContent = '站高约 ' +
    (100 * h * settings.Tall_Short).toFixed(1) + ' cm · 脐高比 ' + (100 * (legs.navel + delta) / h).toFixed(1) + '%';
  for (const b of fields.querySelectorAll('[data-figure-preset]')) {
    b.setAttribute('aria-pressed', String(Math.abs(settings[b.dataset.figurePreset] - Number(b.value)) < .00001));
  }
}

function updateModularBodyControls(state) {
  const controls = scene.getModelInfo().modularBodyControls || {};
  const available = Object.entries(modularBodyLabels).filter(([key]) => Object.hasOwn(controls, key));
  const panel = byId('modular-body-shape');
  panel.hidden = !available.length;
  if (panel.hidden) return;
  const fields = byId('modular-body-fields');
  if (fields.dataset.model !== state.model) {
    fields.replaceChildren();
    for (const [key, label] of available) {
      fields.append(createModularBodyControl(key, label, controls[key]));
      if (key === 'LegLength') {
        const info = document.createElement('output');
        info.id = 'figure-proportions';
        info.title = '按标准站姿估算。身高等比缩放全身，双腿长度单独调整髋到踝的距离。黄金比例以脐点离地高度约占身高 61.8% 为准。';
        fields.append(figurePresets(key, [['标准比例', 1, 'figure-standard'],
          ['黄金比例', controls.LegLength.golden, 'figure-golden']]), info);
      } else if (key === 'Breast_Size' && controls.LegLength) {
        fields.append(figurePresets(key, [['平胸',0],['自然',.3],['饱满',.55],['XL',.8],['超大',1]]));
      }
    }
    fields.dataset.model = state.model;
  }
  updateFigureReadout(fields, state.modularBody, controls);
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
  byId('model-garments').querySelector('summary').textContent = garments.previewColors ? '外观与配件' : '服装部件';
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
  updateLensControls(state.camera);
  for (const input of all('[data-setting]')) {
    const key = input.dataset.setting;
    if (lensControls.has(key)) continue;
    input.value = percentageSettings.includes(key) ? state[key]
      : navigationFields.includes(key) ? state.navigation[key] : state.lighting[key];
    formatRange(input);
  }
  for (const button of all('[data-skeleton-style]')) {
    button.setAttribute('aria-pressed', String(button.dataset.skeletonStyle === state.skeletonStyle));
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
  refreshTimeline();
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

function showGroundContact({ contacts, nearby }) {
  const note = byId('ground-contact');
  const text = '贴地 · ' + contacts.join('、') + (nearby.length ? '　距地 2 cm 内 · ' + nearby.join('、') : '');
  if (note.textContent !== text) note.textContent = text;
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
  const contact = byId('hand-contact');
  contact.checked = state.handContact;
  contact.parentElement.hidden = !['modular-female', 'modular-petite', 'modular-male'].includes(state.model);
  byId('ground-snap').checked = state.groundSnap;
  byId('ground-contact').hidden = !state.groundSnap || Boolean(state.modelRigless);
  byId('joint-limits').checked = state.jointLimits;
  byId('pin-hint').textContent = locked.length && state.groundSnap
    ? '吸附时锁脚点随角色一起升降。' : locked.length ? `${locked.join('与')}已锁定当前位置。拖动骨盆会保留落脚点。`
    : '先落地，再锁定要留在原位的脚。';
}

function updateHistory() {
  actionButton('undo').disabled = !undo.length;
  actionButton('redo').disabled = !redo.length;
}

function saveLocalPose() {
  if (!scene || batchExporting || motion || videoRequest?.solving) return;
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
  pauseKeys();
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
  pauseKeys();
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
  updateLensControls(scene.getState().camera);
  updateView(value);
  saveLocalPose();
}

function setTool(value) {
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
  const active = document.documentElement.classList.contains('is-focus-view');
  const button = actionButton('fullscreen');
  button.setAttribute('aria-pressed', String(active));
  button.setAttribute('aria-label', active ? '退出大窗' : '大窗预览');
  button.title = active ? '退出大窗（Esc）' : '大窗预览';
  actionButton('close-window').hidden = !active;
}

function setFocusView(active) {
  document.documentElement.classList.toggle('is-focus-view', active);
  if (embed) window.parent.postMessage({ type: 'eagle-pose:focus', active }, location.origin);
  updateWindowButton();
}

function toggleFullWindow() {
  setFocusView(!document.documentElement.classList.contains('is-focus-view'));
}

function bindPanelDividers() {
  const workspace = document.querySelector('.pose-workspace');
  const key = 'eagle-pose-studio:panels:v1';
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* Use responsive defaults. */ }
  const panels = all('.panel-divider').map(divider => {
    const side = divider.dataset.panel;
    const grip = divider.querySelector('.panel-grip');
    const toggle = divider.querySelector('.panel-toggle');
    const width = saved?.[side]?.width;
    return {
      side, divider, grip, toggle, panel: byId(toggle.getAttribute('aria-controls')),
      direction: side === 'left' ? 1 : -1, min: side === 'left' ? 170 : 248,
      width: Number.isFinite(width) ? width : null, closed: saved?.[side]?.closed === true,
    };
  });
  function save() {
    const preferences = Object.fromEntries(panels.map(({ side, width, closed }) => [side, { width, closed }]));
    try { localStorage.setItem(key, JSON.stringify(preferences)); } catch { /* Session-only resizing. */ }
  }
  function layout(changed) {
    // CSS sets a default width of zero when the panel is stacked below the viewport.
    // Keep the user's full-width preference intact when the iframe shrinks.
    const style = getComputedStyle(workspace);
    const budget = Math.max(0, workspace.clientWidth - 380);
    let remaining = budget;
    for (const p of panels) {
      const base = parseFloat(style.getPropertyValue('--default-' + p.side));
      p.stacked = !base;
      p.actual = p.closed || p.stacked ? 0 : Math.max(p.min, Math.min(520, p.width ?? base));
      remaining -= p.actual;
    }
    if (remaining < 0) {
      for (const p of changed === panels[0] ? panels.slice().reverse() : panels) {
        const cut = Math.min(-remaining, Math.max(0, p.actual - p.min));
        p.actual -= cut;
        remaining += cut;
      }
    }
    for (const p of panels) {
      workspace.style.setProperty('--panel-' + p.side, p.actual + 'px');
      p.divider.classList.toggle('is-stacked', p.stacked);
      p.panel.hidden = p.closed;
      p.grip.hidden = p.stacked || p.closed;
      p.toggle.setAttribute('aria-expanded', String(!p.closed));
      p.toggle.title = (p.closed ? '展开' : '收起') + p.toggle.textContent;
      p.toggle.setAttribute('aria-label', p.toggle.title);
      if (p.grip.hidden) continue;
      p.max = Math.min(520, p.actual + remaining);
      p.grip.setAttribute('aria-valuemin', p.min);
      p.grip.setAttribute('aria-valuemax', p.max);
      p.grip.setAttribute('aria-valuenow', p.actual);
      p.grip.setAttribute('aria-valuetext', p.actual + ' 像素');
    }
  }
  for (const p of panels) {
    const { grip, toggle } = p;
    let drag;
    function resize(width) {
      p.width = width == null ? null : Math.max(p.min, Math.min(p.max, Math.round(width)));
      layout(p);
    }
    function finish(commit) {
      if (!drag) return;
      const { pointerId, previous } = drag;
      drag = null;
      grip.classList.remove('is-dragging');
      if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
      if (commit) save();
      else { p.width = previous; layout(); }
    }
    toggle.addEventListener('click', () => {
      p.closed = !p.closed;
      layout(p);
      save();
    });
    grip.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || drag) return;
      event.preventDefault();
      grip.focus({ preventScroll: true });
      grip.setPointerCapture(event.pointerId);
      grip.classList.add('is-dragging');
      drag = { pointerId: event.pointerId, start: event.clientX, actual: p.actual, previous: p.width };
    });
    grip.addEventListener('pointermove', event => {
      if (drag?.pointerId === event.pointerId) resize(drag.actual + (event.clientX - drag.start) * p.direction);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      grip.addEventListener(type, event => {
        if (drag?.pointerId === event.pointerId) finish(type === 'pointerup');
      });
    }
    grip.addEventListener('dblclick', () => { resize(null); save(); });
    p.divider.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !drag) return;
      event.stopPropagation();
      if (event.target !== grip) return;
      if (drag) {
        if (event.key === 'Escape') finish(false);
        return;
      }
      const step = (event.shiftKey ? 32 : 8) * p.direction;
      if (event.key === 'Enter') {
        toggle.click();
        toggle.focus({ preventScroll: true });
      } else if (event.key === 'ArrowLeft') resize(p.actual - step);
      else if (event.key === 'ArrowRight') resize(p.actual + step);
      else if (event.key === 'Home') resize(p.min);
      else if (event.key === 'End') resize(p.max);
      else if (event.key === '0') resize(null);
      else return;
      event.preventDefault();
      save();
    });
  }
  layout();
  new ResizeObserver(() => layout()).observe(workspace);
}

async function applyParsed(parsed, revision = parsed.kind === 'eagle' ? beginPoseSelection() : poseSelectionRevision) {
  if (revision !== poseSelectionRevision) return;
  if (parsed.kind === 'eagle' && parsed.state.model) {
    await ensureSavedModel(parsed.state);
    if (revision !== poseSelectionRevision) return;
  }
  return edit(() => {
    if (parsed.kind === 'eagle') {
      scene.setState({ poseSource: null, fingerRotations: {}, whiteBackground: DEFAULT_WHITE_BACKGROUND, ...parsed.state });
      return '已导入 Eagle 姿势。';
    }
    if (parsed.kind === 'lighting') {
      scene.setState({ lighting: parsed.lighting });
      return '已导入光照，姿势保持不变。';
    }
    if (parsed.kind === 'targets') {
      if (scene.getModelInfo().rigless) throw new Error('请切换到带骨架的模型后再估计姿势。');
      const count = scene.applyTargets(parsed.points, { fitAnatomy: true, space: parsed.space, detail: parsed.detail, reanchorFeet: true });
      if (!count) throw new Error('结果中没有可匹配的骨骼。');
      const light = parsed.source?.lightEstimate;
      scene.setState({ poseSource: parsed.source ?? null, ...(light && {
        lighting: { slots: { key: { enabled: true, azimuth: light.azimuth, elevation: light.elevation } } },
      }) });
      return `${parsed.label || '姿势'} · 已匹配 ${count} 个关节`;
    }
    throw new Error('无法识别姿势文件。');
  });
}

function updateDetect() {
  const busy = Boolean(detectRequest || videoRequest || pendingReferenceId || batchExporting);
  const modelAvailable = modelStatus[referenceModel.value]?.available;
  actionButton('detect').disabled = !modelAvailable || !detectionImage || busy;
  actionButton('detect-connected').disabled = !embedReady || !hasConnectedReference || (busy && !pendingReferenceId);
  actionButton('detect-connected').textContent = pendingReferenceId ? '取消读取' : '读取连线图像 / 视频';
  actionButton('open-mocap').disabled = busy;
  actionButton('pick-image').disabled = busy;
  referenceModel.disabled = busy;
  byId('estimate-light').disabled = busy;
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
    const data = await response.json();
    modelStatus = data.models || {};
    showInventory(data);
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
    if (target === viewport) {
      const fbx = [...event.dataTransfer.files].find(file => /\.fbx$/i.test(file.name));
      if (fbx) { void importFbx(fbx); return; }
      const source = [...event.dataTransfer.files].find(file => motionFileKind(file));
      if (source) { openMocap(source); return; }
    }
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
  if (pendingReferenceId) {
    window.parent.postMessage({ type:'eagle-pose:cancel-reference', id:pendingReferenceId }, location.origin);
    pendingReferenceId = null;
    detectionImageRevision++;
    referenceStatus.textContent = '已取消读取。';
    updateDetect();
    return;
  }
  pendingReferenceId = ++detectionImageRevision;
  referenceStatus.textContent = '正在读取连线图像或视频…';
  updateDetect();
  window.parent.postMessage({ type: 'eagle-pose:read-reference', id: pendingReferenceId }, location.origin);
}

async function receiveConnectedReference({ id, blob, frames, fps, name, error }) {
  if (!pendingReferenceId || id !== pendingReferenceId) return;
  if (id === detectionImageRevision && (Array.isArray(frames) || (blob instanceof Blob && blob.type.startsWith('video/')))) {
    pendingReferenceId = null;
    updateDetect();
    referenceStatus.textContent = name || '已读取连线动作。';
    openMocap(frames ? { frames, fps, name: name || '图像序列' } : new File([blob], name || 'reference.mp4', {type:blob.type}));
    return;
  }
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
  if (accepted && id === detectionImageRevision) {
    if (modelStatus[referenceModel.value]?.available) await detect();
    else referenceStatus.textContent = '已读取图片，请先配置识别模型。';
  }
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
    const estimate = byId('estimate-light').checked;
    const lightEstimate = estimate && await estimateReferenceLight(file, scene.getState().camera);
    if (detectRequest !== request || request.signal.aborted) return;
    const source = { model, keypoints: result.pose, ...(lightEstimate && { lightEstimate }) };
    const outcome = await applyParsed({ ...parsed, source });
    referenceStatus.textContent = result.provider ? `${result.provider} · ${outcome}` : outcome;
    if (estimate) referenceStatus.textContent += lightEstimate
      ? ' · 主光估算方位 ' + Math.round(lightEstimate.azimuth) + '°，高度 ' + Math.round(lightEstimate.elevation) + '°（灯距沿用）'
      : ' · 明暗方向不明确，已保留原灯光';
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
  const model = scene.getState().model;
  const list = readPersonal().filter(({ pose }) => !pose.portraitId || canUseAction(pose.portraitId, model));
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
  const { model, profile, body, bodyProfiles, modularBody, modularBodyProfiles, angles, jointOffsets, portraitId,
    fingerRotations, position, actorRotation, lighting, footLocks, groundSnap, jointLimits, jointLimitVersion, chestControls } = scene.getState();
  if (motion && chestControls.follow) chestControls.offsets = scene.getChestMotionOffsets();
  const pose = { schema: 'eagle-pose', version: 1, model, profile, body, bodyProfiles, modularBody, modularBodyProfiles,
    angles, jointOffsets, fingerRotations, position, actorRotation, lighting, footLocks, groundSnap, jointLimits, jointLimitVersion, chestControls, ...(portraitId && { portraitId }) };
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
  const model = scene.getState().model;
  const filter = byId('action-category');
  const showPortraits = Object.keys(ACTION_PRESETS).some(id => ACTION_PRESETS[id].adultOnly && canUseAction(id,model));
  const portraitOption = filter.querySelector('[value="portrait"]');
  if (showPortraits && !portraitOption) filter.add(new Option('成人写真', 'portrait'));
  if (!showPortraits && portraitOption) {
    if (filter.value === 'portrait') filter.value = 'all';
    portraitOption.remove();
  }
  const category = filter.value;
  byId('portrait-camera-row').hidden = !showPortraits || !['portrait','all'].includes(category);
  const names = { pose: '身体动作', gesture: '手势', idle: '待机', portrait: '成人写真' };
  const matches = Object.entries(ACTION_PRESETS).filter(([id, action]) =>
    canUseAction(id, model) && (category === 'all' || category === action.group || category === 'featured' && action.featured) && `${id} ${action.label}`.toLowerCase().includes(search));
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
    if (action.featured) button.classList.add('is-featured');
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
  const { angles, jointOffsets, position, actorRotation, fingerRotations, poseSource } = scene.getState(false);
  const upper = scene.getJointPosition('shoulderCenter');
  const lower = scene.getJointPosition('chest');
  const chestMotion = scene.chestTracks() ?? [1, 2].map(axis => .75 * upper[axis] + .25 * lower[axis]);
  return { angles, jointOffsets, position, actorRotation, fingerRotations, poseSource, chestMotion };
}

function chooseBuiltin(id) {
  if (videoRequest || detectRequest) throw new Error('等待当前姿势识别结束。');
  const action = ACTION_PRESETS[id];
  if (!action.duration) {
    edit(() => {
      scene.applyAction(id);
      if (action.adultOnly && byId('portrait-camera').checked) scene.portraitView();
    });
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

// Older running ComfyUI servers still have the previous static allow-list.
// Load these modules only when requested so the existing pose editor stays usable.
function moduleUnavailable() {
  throw new Error('未能加载动作模块，请重启 ComfyUI 并刷新工作台。');
}
const loadMocap = () => import('./pose-mocap.js').catch(moduleUnavailable);
const mocapDialog = byId('mocap-dialog');
const sequenceDialog = byId('sequence-dialog');
const replaceDialog = byId('replace-dialog');
const motionModel = byId('motion-model');
const motionStatus = byId('motion-status');
let externalModel = {};
let sequenceRequest;

// A workflow reload must wait for any in-flight pose restoration to finish.
function cancellableJob() {
  const controller = new AbortController();
  controller.done = new Promise(resolve => { controller.finish = resolve; });
  return controller;
}

function showInventory(data) {
  externalModel = data.exmr || {};
  byId('motion-exmr').textContent = externalModel.detail || '';
  const list = byId('motion-files');
  list.replaceChildren();
  for (const [group, title] of Object.entries({image:'图片与视频逐帧识别', exmr:'ExMR 独立环境', rgbmocap:'RGBMocap 可选文件'})) {
    const files = (data.inventory || []).filter(item => item.group === group);
    if (!files.length) continue;
    const heading = document.createElement('h4');
    heading.textContent = title;
    list.append(heading);
    for (const file of files) {
      const row = document.createElement('p');
      row.textContent = (file.available ? '✓ ' : '缺少 · ') + file.label;
      row.title = file.detail || '';
      const path = document.createElement('code');
      path.textContent = file.path;
      row.append(path);
      list.append(row);
    }
  }
}

function motionFileKind(file) {
  if (file?.frames) return 'batch';
  if (/\.npz$/i.test(file?.name)) return 'npz';
  if (/\.json$/i.test(file?.name)) return 'json';
  if (file?.type?.startsWith('video/') || /\.(mp4|m4v|webm|mov|mkv|avi)$/i.test(file?.name)) return 'video';
  return '';
}

function updateVideoControls() {
  const kind = motionFileKind(videoFile);
  const batch = kind === 'batch';
  const imported = kind === 'npz' || kind === 'json';
  const busy = Boolean(videoRequest || detectRequest || pendingReferenceId || batchExporting);
  for (const option of motionModel.options) {
    option.disabled = option.value === 'exmr' ? batch || !externalModel.available : !modelStatus[option.value]?.available;
  }
  if (motionModel.selectedOptions[0]?.disabled) {
    motionModel.value = [...motionModel.options].find(option => !option.disabled)?.value || 'mediapipe';
  }
  const exmr = motionModel.value === 'exmr';
  const unavailable = motionModel.selectedOptions[0]?.disabled;
  byId('motion-options').disabled = busy;
  byId('motion-sampling').hidden = imported;
  byId('motion-source-fps').parentElement.hidden = !batch;
  byId('motion-fps').parentElement.hidden = exmr;
  byId('motion-hint').textContent = unavailable ? '未找到识别模型。可直接导入带关节点的 NPZ 或动作 JSON。'
    : batch ? '请核对图像序列原始帧率。只按时间采样，不重复补帧。'
    : exmr ? '独立环境处理所选片段，使用模型原始帧率。视频最大 256 MiB。'
    : '单人动作，每次最多 60 秒、480 个采样帧。未识别的帧由相邻姿势过渡。';
  actionButton('load-motion').disabled = !kind || busy || (!imported && unavailable);
  actionButton('load-motion').textContent = imported ? '导入动作' : '提取动作';
  actionButton('cancel-motion').disabled = !videoRequest;
  actionButton('close-mocap').disabled = Boolean(videoRequest);
  actionButton('pick-motion').disabled = busy;
}

function openMocap(file) {
  if (videoRequest || detectRequest || pendingReferenceId || batchExporting || applying || (embed && !embedReady)) return;
  pauseKeys();
  pauseMotion();
  if (libraryDialog.open) libraryDialog.close();
  if (file) {
    if (!motionFileKind(file)) throw new Error('请选择视频、NPZ 或动作 JSON。');
    videoFile = file;
    byId('motion-name').textContent = file.name;
    byId('motion-start').value = '0';
    if (file.frames) byId('motion-source-fps').value = file.fps || 24;
  }
  const existing = scene.getClip().keys.length;
  motionStatus.textContent = existing ? '已保留 ' + existing + ' 个 K 帧。处理完成后先预览，可手动替换。' : '';
  updateVideoControls();
  if (!mocapDialog.open) mocapDialog.showModal();
}

function motionProgress(prefix) {
  return ({ completed, total, failed }) => {
    const progress = byId('motion-progress');
    progress.max = total;
    progress.value = completed;
    motionStatus.textContent = prefix + ' ' + completed + '/' + total + ' 帧' + (failed ? ' · 漏检 ' + failed : '');
  };
}

async function motionPost(path, body, signal) {
  const response = await fetch('./api/' + path, { method: 'POST', signal, body,
    headers: { 'Content-Type': body.type || 'application/octet-stream' } });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.detail || data?.error || '动作服务未响应，请检查节点服务。');
  return data;
}

async function readMotion(file, signal) {
  const kind = motionFileKind(file);
  const model = motionModel.value;
  const fps = byId('motion-fps').valueAsNumber, start = byId('motion-start').valueAsNumber;
  const duration = byId('motion-duration').valueAsNumber;
  if (kind === 'json') {
    if (file.size > 64 * 1024 * 1024) throw new Error('动作 JSON 超过 64 MiB，请先截取片段。');
    return JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
  }
  if (kind === 'npz') {
    if (file.size > 32 * 1024 * 1024) throw new Error('NPZ 超过 32 MiB，请先截取片段。');
    return motionPost('motion/npz', file, signal);
  }
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration < .1 || duration > 60) {
    throw new Error('起点需大于等于 0，片段时长需在 0.1–60 秒之间。');
  }
  if (model === 'exmr') {
    if (file.size > 256 * 1024 * 1024) throw new Error('ExMR 视频最大为 256 MiB。');
    const suffix = file.name.match(/\.[a-z0-9]+$/i)?.[0].toLowerCase() || '.mp4';
    return motionPost('motion/exmr?' + new URLSearchParams({suffix, start, duration}), file, signal);
  }
  const sourceFps = byId('motion-source-fps').valueAsNumber;
  const options = { fps, sourceFps, start, duration, signal, extended: true, onProgress: motionProgress('识别'),
    async detect(blob) {
      const result = await motionPost('models/' + encodeURIComponent(model) + '/detect', blob, signal);
      if (!result.pose) throw new Error('没有识别到人体。');
      return result.pose;
    },
  };
  const sampled = kind === 'batch' ? await sampleImageBatch(file.frames, options) : await sampleVideoPose(file, options);
  return { ...sampled, schema: 'eagle-motion', version: 1, fps: kind === 'batch' ? Math.min(fps, sourceFps) : fps };
}

async function loadVideoMotion() {
  if (actionButton('load-motion').disabled || videoRequest) return;
  const request = videoRequest = cancellableJob();
  const signal = request.signal;
  const progress = byId('motion-progress');
  const file = videoFile;
  motionStatus.textContent = '正在读取动作…';
  progress.removeAttribute('value');
  progress.hidden = false;
  updateDetect();
  try {
    const { retargetMotion } = await loadMocap();
    signal.throwIfAborted();
    const data = await readMotion(file, signal);
    signal.throwIfAborted();
    if (data?.schema === 'eagle-pose') {
      // ZIP exports contain complete snapshots, including the original camera and model.
      const parsed = parsePose(data);
      const track = parsed.state.keyframes?.[parsed.state.model];
      if (!track?.keys?.length) throw new Error('这份文件没有 K 帧，请用顶部「导入姿势」打开。');
      if (scene.getClip().keys.length) throw new Error('当前时间轴已有 K 帧。请先保存，再用顶部「导入姿势」恢复完整镜头。');
      if (motion) stopMotion(false);
      if (parsed.state.model) await ensureSavedModel(parsed.state);
      signal.throwIfAborted();
      timelineOpen = true;
      const outcome = await applyParsed(parsed);
      if (outcome) {
        mocapDialog.close();
        notify('已恢复动作、镜头和灯光。');
      }
      return;
    }
    if (data?.schema !== 'eagle-motion' || data.version !== 1 || !Array.isArray(data.frames)
        || data.frames.length > 3600 || !(Number.isFinite(data.fps) && data.fps > 0 && data.fps <= 60)) {
      throw new Error('请选择 eagle-motion v1 动作，最多 3600 帧、60 fps。');
    }
    const targets = [];
    for (const frame of data.frames) {
      if (!Number.isFinite(frame?.time) || frame.time < 0 || frame.time > 60) throw new Error('动作时间必须在 0 到 60 秒之间。');
      try {
        const parsed = parsePose(frame.pose);
        if (parsed.kind === 'targets' && parsed.points.pelvis) targets.push({ time:frame.time, ...parsed });
      } catch { /* Count unusable samples below. */ }
    }
    if (targets.length < 2) throw new Error(data.failed?.[0]?.message || '至少需要两帧包含骨盆与身体关节的姿势。');
    const offset = targets[0].time;
    for (const frame of targets) frame.time -= offset;
    if (motion) stopMotion(false);
    endEdit();
    request.solving = true;
    const frames = await retargetMotion(scene, targets, { signal, onProgress:motionProgress('重定向'),
      smoothing:byId('motion-smooth').valueAsNumber / 100, footContact:byId('motion-foot').checked });
    signal.throwIfAborted();
    request.solving = false;
    const skipped = (data.failed?.length || 0) + data.frames.length - frames.length;
    const result = frames.length + ' 帧 · ' + frames.at(-1).time.toFixed(2) + ' 秒' + (skipped ? ' · 已跳过 ' + skipped + ' 帧' : '');
    motionStatus.textContent = referenceStatus.textContent = result;
    showMotion(file.name, frames.at(-1).time, frames);
    motion.fps = data.fps;
    motion.tolerance = Number(byId('motion-tolerance').value);
    mocapDialog.close();
    if (byId('motion-auto').checked && !scene.getClip().keys.length) await bakeMotion();
    else notify(result + ' · 可预览或写入 K 帧');
  } catch (error) {
    motionStatus.textContent = signal.aborted ? '已取消处理。' : error.message;
    if (!mocapDialog.open) notify(motionStatus.textContent);
  } finally {
    videoRequest = null;
    request.finish();
    progress.hidden = true;
    updateDetect();
  }
}

async function bakeMotion(replace = false) {
  if (!motion) return;
  pauseMotion();
  const count = scene.getClip().keys.length;
  if (count && !replace) {
    byId('replace-info').textContent = '写入新动作会替换已有的 ' + count + ' 个 K 帧，其他角色的时间轴保持不变。';
    replaceDialog.showModal();
    return;
  }
  const preview = motion;
  const { motionClip } = await loadMocap();
  if (motion !== preview) return;
  const { original, frames, fps } = motion;
  const rate = Math.max(1, Math.min(60, Math.round(fps || 12)));
  const next = motionClip(original.model, frames, rate, motion.tolerance ?? 1, original);
  if (JSON.stringify({ ...original.keyframes, [original.model]:next }).length > 2500000) {
    throw new Error('动作过大，请在动作捕捉中调高 K 帧精简强度或缩短片段后重试。');
  }
  stopMotion(false);
  timelineOpen = true;
  edit(() => { scene.replaceClip(next); scene.seekClip(0); });
  notify('已写入 ' + next.keys.length + ' 个 K 帧 · ' + next.fps + ' fps');
}

function sequenceInfo() {
  const step = byId('sequence-step').valueAsNumber;
  const count = Math.floor(Math.round(clip.duration * clip.fps) / step) + 1;
  const valid = Number.isInteger(step) && step > 0 && count >= 2 && count <= 600;
  byId('sequence-status').textContent = valid ? count + ' 张 / 组 · ' + Number((clip.fps / step).toFixed(3)) + ' fps'
    : '请调整采样间隔，每组可导出 2 至 600 张。';
  actionButton('save-sequence').disabled = !valid || batchExporting;
}

function openSequence() {
  if (motion || batchExporting || applying || clip.keys.length < 2) return;
  pauseKeys();
  endEdit();
  const end = Math.round(clip.duration * clip.fps);
  byId('sequence-step').max = end;
  byId('sequence-step').value = Math.ceil(end / 599);
  sequenceInfo();
  sequenceDialog.showModal();
}

async function saveSequence() {
  if (batchExporting || actionButton('save-sequence').disabled) return;
  const request = sequenceRequest = cancellableJob();
  const status = byId('sequence-status'), progress = byId('sequence-progress');
  function busy(value) {
    batchExporting = value;
    byId('sequence-mode').disabled = byId('sequence-step').disabled = value;
    actionButton('close-sequence').disabled = actionButton('save-sequence').disabled = value;
    actionButton('cancel-sequence').disabled = !value;
    progress.hidden = !value;
    updateDetect();
  }
  busy(true);
  progress.value = 0;
  try {
    const { exportPoseSequence } = await import('./pose-sequence.js').catch(moduleUnavailable);
    const zip = await exportPoseSequence(scene, {
      signal: request.signal, mode:byId('sequence-mode').value, step:byId('sequence-step').valueAsNumber,
      onProgress({completed, total}) {
        progress.max = total;
        progress.value = completed;
        status.textContent = completed === total ? '正在打包…' : '已渲染 ' + completed + ' / ' + total;
      },
    });
    request.signal.throwIfAborted();
    downloadBlob(zip, 'eagle-pose-sequence.zip');
    sequenceDialog.close();
    notify('已导出动作序列。');
  } catch (error) {
    status.textContent = request.signal.aborted ? '已取消导出。' : error.message;
  } finally {
    sequenceRequest = null;
    request.finish();
    busy(false);
    updateStageSettings();
    updateSelection();
  }
}

function bindMotionDialogs() {
  motionModel.addEventListener('change', updateVideoControls);
  byId('motion-smooth').addEventListener('input', event => { byId('motion-smooth-value').value = event.target.value + '%'; });
  byId('sequence-step').addEventListener('input', sequenceInfo);
  for (const [dialog, request] of [[mocapDialog, () => videoRequest], [sequenceDialog, () => sequenceRequest]]) {
    dialog.addEventListener('cancel', event => {
      if (request()) { event.preventDefault(); request().abort(); }
    });
  }
}

function displayKeyFrame(frame) {
  clip.frame = frame;
  const exact = clip.keys.findIndex(key => key.frame === frame);
  const last = Math.round(clip.duration * clip.fps);
  byId('key-frame').value = byId('key-scrub').value = frame;
  byId('key-time').textContent = '/ ' + last + ' · ' + (frame / clip.fps).toFixed(2) + ' s';
  byId('key-prev').disabled = !clip.keys.length || frame <= clip.keys[0].frame;
  byId('key-next').disabled = !clip.keys.length || frame >= clip.keys.at(-1).frame;
  byId('key-delete').disabled = exact < 0;
  byId('key-save').textContent = exact < 0 ? '插入 K 帧' : '更新 K 帧';
  const marks = byId('key-marks');
  marks.querySelector('[aria-current]')?.removeAttribute('aria-current');
  if (exact >= 0) marks.children[exact]?.setAttribute('aria-current', 'true');
}

function refreshTimeline() {
  const toggle = byId('key-toggle');
  const visible = timelineOpen && !motion;
  byId('key-timeline').hidden = !visible;
  toggle.disabled = Boolean(motion);
  toggle.setAttribute('aria-expanded', String(visible));
  clip = scene.getClip();
  const count = clip.keys.length;
  toggle.textContent = count ? '◆ K 帧 · ' + count : '◇ K 帧';
  if (!visible) return;
  byId('key-frame').max = byId('key-scrub').max = Math.round(clip.duration * clip.fps);
  byId('key-fps').value = clip.fps;
  byId('key-duration').value = clip.duration;
  byId('key-play').disabled = count < 2;
  actionButton('export-sequence').disabled = count < 2;
  byId('key-marks').replaceChildren(...clip.keys.map(({ frame }) => {
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.title = '第 ' + frame + ' 帧';
    marker.setAttribute('aria-label', marker.title);
    marker.style.left = 100 * frame / (Math.round(clip.duration * clip.fps)) + '%';
    marker.addEventListener('click', () => jumpToKey(frame));
    return marker;
  }));
  displayKeyFrame(clip.frame);
}

function writeKey(remove = false) {
  if (motion || applying || modelSelection) return;
  timelineOpen = true;
  edit(() => {
    const next = scene.getClip();
    next.keys = next.keys.filter(k => k.frame !== next.frame);
    if (!remove) next.keys.push(poseKey(scene.getState(), next.frame));
    scene.replaceClip(next);
  });
}

function seekKey(frame) {
  frame = Math.round(Math.min(Math.round(clip.duration * clip.fps), Math.max(0, frame)));
  scene.previewInteraction();
  scene.seekClip(frame);
  displayKeyFrame(frame);
  updateAngles();
}

function jumpToKey(frame) {
  if (Number.isFinite(frame)) edit(() => seekKey(frame));
}

function pauseKeys() {
  if (!keyPlayback) return;
  cancelAnimationFrame(keyPlayback);
  keyPlayback = 0;
  const button = byId('key-play');
  button.setAttribute('aria-pressed', 'false');
  button.textContent = '播放';
  endEdit();
  updateStageSettings();
  updateSelection();
}

function playKeys() {
  if (keyPlayback) return pauseKeys();
  if (motion || clip.keys.length < 2) return;
  endEdit();
  startEdit();
  leaveLightTool();
  const total = Math.round(clip.duration * clip.fps);
  const start = clip.frame === total ? 0 : clip.frame;
  const epoch = performance.now();
  const button = byId('key-play');
  button.setAttribute('aria-pressed', 'true');
  button.textContent = '暂停';
  seekKey(start);
  function tick(now) {
    if (!keyPlayback) return;
    const next = Math.min(total, start + Math.floor(Math.max(0, now - epoch) * clip.fps / 1000));
    if (next !== clip.frame) seekKey(next);
    if (next >= total) pauseKeys();
    else keyPlayback = requestAnimationFrame(tick);
  }
  keyPlayback = requestAnimationFrame(tick);
}

function configureTimeline() {
  // Play only while the editor is idle. Manual input keeps the displayed frame.
  document.addEventListener('pointerdown', event => {
    if (event.target !== byId('key-play')) pauseKeys();
  }, true);
  document.addEventListener('wheel', pauseKeys, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseKeys(); });
  byId('key-toggle').addEventListener('click', () => {
    pauseKeys();
    timelineOpen = !timelineOpen;
    refreshTimeline();
  });
  byId('key-play').addEventListener('click', playKeys);
  byId('key-save').addEventListener('click', () => writeKey());
  byId('key-delete').addEventListener('click', () => writeKey(true));
  byId('key-prev').addEventListener('click', () => jumpToKey(clip.keys.findLast(k => k.frame < clip.frame)?.frame));
  byId('key-next').addEventListener('click', () => jumpToKey(clip.keys.find(k => k.frame > clip.frame)?.frame));
  const scrub = byId('key-scrub');
  scrub.addEventListener('input', () => { startEdit(); seekKey(scrub.valueAsNumber); });
  scrub.addEventListener('change', () => { endEdit(); updateStageSettings(); updateSelection(); });
  byId('key-frame').addEventListener('change', event => jumpToKey(event.target.valueAsNumber));
  for (const field of ['fps', 'duration']) {
    byId('key-' + field).addEventListener('change', event => {
      const value = field === 'fps' ? Math.round(event.target.valueAsNumber) : event.target.valueAsNumber;
      if (!Number.isFinite(value) || value < (field === 'fps' ? 1 : 1 / clip.fps) || value > 60) return refreshTimeline();
      const next = scene.getClip();
      const ratio = field === 'fps' ? value / next.fps : 1;
      next[field] = value;
      const end = Math.max(1, Math.round(next.duration * next.fps));
      next.frame = Math.min(end, Math.round(next.frame * ratio));
      for (const key of next.keys) key.frame = Math.round(key.frame * ratio);
      if (next.keys.some((k, i) => k.frame > end || k.frame === next.keys[i-1]?.frame)) {
        notify('修改会截断或合并关键帧，请先调整关键帧。');
        return refreshTimeline();
      }
      edit(() => scene.replaceClip(next));
    });
  }
  for (const input of all('#key-timeline input[type=number]')) {
    input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
  }
}

function showMotion(label, duration, frames) {
  motion = { label, duration, frames, original: scene.getState(), time: 0 };
  refreshTimeline();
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
  const rotation = (from, to) => to.map((angle, i) => from[i] + (((angle - from[i] + 540) % 360) - 180) * amount);
  const angles = Object.fromEntries(Object.entries(b.angles).map(([joint, row]) => [joint, rotation(a.angles[joint], row)]));
  const actorRotation = rotation(a.actorRotation, b.actorRotation);
  scene.setState({ angles, actorRotation, portraitId: null, position: b.position.map((to, axis) => lerp(a.position[axis], to)), footLocks: {},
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
  const isJson = !imageModes.includes(mode);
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
      const documentData = mode === 'openpose' ? state.openpose : mode === 'openpose25' ? state.openpose_body25
        : mode === 'lighting' ? state.light_rig : mode === 'moss' ? state.moss_layout
        : mode === 'universal' ? state.universal_layout : state;
      outputData.value = JSON.stringify(documentData, null, 2).replace(
        /\[\n[\s0-9+.,e-]+\n\s*\]/g, values => values.replace(/\s+/g, '').replaceAll(',', ', '));
      outputData.hidden = false;
      copyButton.disabled = false;
      outputStatus.textContent = mode === 'moss' || mode === 'universal'
        ? formats[mode] + (state.actor_bbox ? ' · ' + state.image_size.join(' × ') +
          (mode === 'moss' ? ' · 中心坐标，使用相同画布尺寸' : ' · 包含镜头、灯光与姿势') : ' · 当前取景框内没有可见角色')
        : formats[mode];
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
  if (!imageModes.includes(output)) {
    const file = output === 'moss' ? 'moss-layout.json' : output === 'universal' ? 'eagle-layout.json'
      : output === 'lighting' ? 'eagle-lighting.json' : output === 'openpose' ? 'eagle-openpose.json' : output === 'openpose25' ? 'eagle-body25.json' : 'eagle-pose.json';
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
      let depthCanvas;
      for (const kind of kinds) {
        if (cancelBatch) break;
        if (kind === 'json') {
          const { shots: _bookmarks, activeShot: _active, ...pose } = scene.exportState(depthCanvas);
          assets.eagle = 'eagle.json';
          assets.lighting = 'lighting.json';
          assets.moss = 'moss-layout.json';
          assets.universal = 'eagle-layout.json';
          assets.openpose = 'openpose-coco18.json';
          assets.body25 = 'openpose-body25.json';
          for (const [name, value] of [[assets.eagle, pose], [assets.lighting, pose.light_rig],
            [assets.moss, pose.moss_layout], [assets.universal, pose.universal_layout], [assets.openpose, pose.openpose], [assets.body25, pose.openpose_body25]]) {
            entries.push({ name: `${folder}/${name}`, data: JSON.stringify(value, null, 2) });
          }
        } else {
          const canvas = createOutputCanvas();
          scene.renderOutput(kind, canvas);
          if (kind === 'depth') depthCanvas = canvas;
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
  button.disabled = !embedReady || batchExporting || applying || Boolean(modelRequest || modelSelection || detectRequest || videoRequest || motion || pendingReferenceId);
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
  pauseKeys();
  if (!embedReady || batchExporting || applying || modelRequest || detectRequest || videoRequest || motion || pendingReferenceId) return;
  setApplying(true);
  const revision = applyRevision;
  try {
    endEdit();
    // Render before asynchronous PNG encoding so every image shares one pose and camera.
    const frames = imageModes.map(mode => {
      const canvas = createOutputCanvas();
      scene.renderOutput(mode, canvas);
      return [mode, canvas];
    });
    const pose = scene.exportState(frames.find(([mode]) => mode === 'depth')[1]);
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
      if (parsed?.state.model) await ensureSavedModel(parsed.state);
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
      const job = videoRequest || sequenceRequest;
      if (job) {
        job.abort();
        await job.done;
        if (revision !== restoreRevision || selection !== poseSelectionRevision) return;
      }
      for (const dialog of [mocapDialog, sequenceDialog, replaceDialog]) if (dialog.open) dialog.close();
      if (motion) stopMotion(false);
      videoFile = null;
      byId('motion-name').textContent = '支持视频、RGBMocap / ExMR 的 NPZ 和 Eagle 动作 JSON';
      clearBodySliders();
      beforeEdit = null;
      undo.length = redo.length = 0;
      const restored = { ...initialState, ...parsed?.state };
      if (parsed) {
        restored.jointLimitVersion = parsed.state.jointLimitVersion;
        restored.modularBody = parsed.state.modularBody;
      }
      scene.setState(restored);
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
      if (modelSelection) await modelSelection;
      if (error && error !== repairedFbxError) throw error;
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

function updateLensControls(camera) {
  const values = { ...camera, focalLength: focalFromFov(camera.fov), fisheye: camera.fisheye * 100 };
  for (const [key, { slider, number }] of lensControls) {
    slider.value = values[key];
    number.value = slider.value;
  }
  byId('depth-of-field').checked = camera.depthOfField;
  byId('lens-focus-settings').hidden = !camera.depthOfField;
  actionButton('focus-target').hidden = !camera.depthOfField;
}

function changeLens(key, value) {
  leaveLightTool();
  const camera = key === 'focalLength' ? { fov: fovFromFocal(value) }
    : key === 'fisheye' ? { fisheye: value / 100 } : { [key]: value };
  scene.setState({ camera });
}

function bindLensControls() {
  for (const button of all('[data-lens-preset]')) {
    button.addEventListener('click', () => edit(() => {
      leaveLightTool();
      scene.setLensPreset(button.dataset.lensPreset);
    }));
  }
  for (const [key, { slider, number }] of lensControls) {
    for (const property of ['min', 'max', 'step']) number[property] = slider[property];
    number.addEventListener('change', () => {
      if (!Number.isFinite(number.valueAsNumber)) {
        number.value = slider.value;
        return;
      }
      // Use the slider's limits and precision for both input methods.
      slider.value = number.value;
      edit(() => changeLens(key, slider.valueAsNumber));
    });
    number.addEventListener('keydown', event => { if (event.key === 'Enter') number.blur(); });
  }
  byId('depth-of-field').addEventListener('change', event => edit(() => changeLens('depthOfField', event.target.checked)));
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
  configureTimeline();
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
  bindLensControls();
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
  byId('preview-quality').addEventListener('change', event => edit(() => scene.setState({ previewQuality: event.target.value })));
  byId('model-preset').addEventListener('change', event => void selectModel(event.target.value).catch(notify));
  byId('fbx-file').addEventListener('change', event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    void importFbx(file);
  });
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
  byId('hand-contact').addEventListener('change', event => edit(() => scene.setState({ handContact: event.target.checked })));
  byId('ground-snap').addEventListener('change', event => edit(() => scene.setState({ groundSnap: event.target.checked })));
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
      else if (lensControls.has(key)) {
        changeLens(key, value);
        updateLensControls(scene.getState().camera);
        return;
      } else if (percentageSettings.includes(key)) scene.setState({ [key]: value });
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
    if (motionFileKind(file)) openMocap(file);
    else if (file) void chooseDetectionImage(file);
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
    const file = event.target.files[0];
    event.target.value = '';
    if (file) {
      try { openMocap(file); }
      catch (error) { motionStatus.textContent = error.message; }
    }
  });
  byId('motion-time').addEventListener('input', event => {
    pauseMotion();
    seekMotion(event.target.valueAsNumber);
  });
}

function bindButtons() {
  bindMotionDialogs();
  const actions = {
    'open-mocap': openMocap, 'library-mocap': openMocap, 'close-mocap': () => mocapDialog.close(),
    'bake-motion': bakeMotion, 'close-replace': () => replaceDialog.close(),
    'confirm-replace': () => { replaceDialog.close(); return bakeMotion(true); },
    'export-sequence': openSequence, 'close-sequence': () => sequenceDialog.close(),
    'save-sequence': saveSequence, 'cancel-sequence': () => sequenceRequest?.abort(),
    undo: () => restore(undo, redo), redo: () => restore(redo, undo),
    reset: () => {
      videoRequest?.abort();
      return edit(() => scene.resetPose());
    },
    frame: () => { leaveLightTool(); scene.frame(); updateLensControls(scene.getState().camera); saveLocalPose(); },
    'locate-light': () => {
      if (currentTool !== 'light') setTool('light');
      scene.frameLight(selectedLight);
    },
    fullscreen: toggleFullWindow, 'close-window': () => setFocusView(false),
    'focus-target': () => edit(() => {
      leaveLightTool();
      scene.focusCameraTarget();
    }),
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
    'import-fbx': () => byId('fbx-file').click(),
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
  for (const button of all('[data-skeleton-style]')) button.addEventListener('click', () => {
    edit(() => scene.setState({ skeletonStyle: button.dataset.skeletonStyle, viewGuides: { skeleton: true } }));
  });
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
  document.addEventListener('keydown', event => {
    if (mocapDialog.open || sequenceDialog.open || replaceDialog.open) return;
    if (event.key === 'Escape' && !outputDialog.open && !batchDialog.open && !libraryDialog.open && document.documentElement.classList.contains('is-focus-view')) {
      event.preventDefault();
      setFocusView(false);
      return;
    }
    if (applying || outputDialog.open || batchDialog.open || libraryDialog.open) return;
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'k' &&
        !event.target.matches?.('input:not([type=range]),select,textarea,[contenteditable]')) {
      event.preventDefault();
      if (!event.repeat) writeKey();
      return;
    }
    if (event.target.matches?.('input,select,textarea,[contenteditable]')) return;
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
  bindPanelDividers();
  byId('view-status').textContent = '正在载入模型…';
  scene = await createPoseScene(byId('pose-canvas'), {
    onOutputFrame: updateCameraFrame, groundContact: showGroundContact,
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
          if (parsed.state.model) await ensureSavedModel(parsed.state);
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
