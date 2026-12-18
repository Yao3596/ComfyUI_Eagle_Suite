const STYLE_ID = "eagle-review-image-editor-style";
const CHANNELS = { master: "总曲线", red: "红色", green: "绿色", blue: "蓝色" };
const COLORS = { master: "#d6e3f5", red: "#ef7373", green: "#77d499", blue: "#77aaf5" };
const identity = () => [[0, 0], [1, 1]];
const clone = value => JSON.parse(JSON.stringify(value));
const number = (value, fallback, low, high) => typeof value === "number" && Number.isFinite(value)
  ? Math.min(high, Math.max(low, value)) : fallback;

export function reviewComparisonMode(value) {
  return ["side-by-side", "top-bottom", "wipe"].includes(value) ? value : "side-by-side";
}

export function reviewComparisonFraction(mode, x, y, box) {
  const vertical = mode === "top-bottom", size = vertical ? box.height : box.width;
  if (!(size > 0)) return .5;
  return Math.max(0, Math.min(1, ((vertical ? y : x) - (vertical ? box.top : box.left)) / size));
}

function curve(value) {
  if (!Array.isArray(value) || value.length < 2 || value.length > 16) return identity();
  const points = value.map(point => Array.isArray(point) && point.length === 2 &&
    point.every(item => typeof item === "number" && Number.isFinite(item) && item >= 0 && item <= 1)
    ? point.slice() : null);
  if (points.some(point => !point) || points[0][0] !== 0 || points.at(-1)[0] !== 1 ||
      points.some((point, index) => index && point[0] <= points[index - 1][0])) return identity();
  return points;
}

/** Forgiving frontend counterpart of the backend's canonical edit recipe. */
export function readReviewEditorSettings(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { value = {}; }
  }
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const levels = source.levels && typeof source.levels === "object" ? source.levels : {};
  const upscale = source.upscale && typeof source.upscale === "object" ? source.upscale : {};
  let black = number(levels.black, 0, 0, 1);
  let white = number(levels.white, 1, 0, 1);
  if (white - black < .00001) { black = 0; white = 1; }
  const outputBlack = number(levels.output_black, 0, 0, 1);
  let model = typeof upscale.model === "string" ? upscale.model.replace(/\\/g, "/") : "";
  if (model.length > 1024 || /^(?:\/|[a-z]:)/i.test(model) || model.includes("\0") || model.split("/").includes("..")) model = "";
  return {
    enabled: source.enabled === true,
    exposure: number(source.exposure, 0, -5, 5),
    contrast: number(source.contrast, 1, .25, 4),
    saturation: number(source.saturation, 1, 0, 3),
    temperature: number(source.temperature, 0, -1, 1),
    tint: number(source.tint, 0, -1, 1),
    levels: {
      black, white, gamma: number(levels.gamma, 1, .2, 3),
      output_black: outputBlack,
      output_white: number(levels.output_white, 1, outputBlack, 1),
    },
    curves: Object.fromEntries(Object.keys(CHANNELS).map(key => [key, curve(source.curves?.[key])])),
    upscale: {
      enabled: upscale.enabled === true, source: upscale.source === "external" ? "external" : "local",
      model,
      mode: upscale.mode === "width" ? "width" : "scale",
      factor: number(upscale.factor, 2, 1, 8), width: Math.round(number(upscale.width, 1024, 1, 16384)),
      method: ["lanczos", "bicubic", "bilinear", "area", "nearest-exact"].includes(upscale.method) ? upscale.method : "lanczos",
      multiple: Math.round(number(upscale.multiple, 1, 1, 256)),
    },
  };
}

function installStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    .eg-image-editor{color-scheme:dark;box-sizing:border-box;width:min(94vw,1800px);height:92vh;max-width:none;max-height:none;margin:auto;padding:0;border:1px solid #465269;border-radius:12px;color:#dce6f5;background:#121720;font:14px/1.5 system-ui,sans-serif;overflow:hidden}
    .eg-image-editor::backdrop{background:#000b;backdrop-filter:blur(3px)}
    .eg-image-editor *{box-sizing:border-box}
    .eg-image-editor__layout{height:100%;display:flex;flex-direction:column;min-height:0}
    .eg-image-editor__header,.eg-image-editor__footer{flex-shrink:0;display:flex;align-items:center;gap:12px;padding:12px 18px;background:#1a2130}
    .eg-image-editor__header h2{font:600 17px/1.4 system-ui;margin:0;flex:1}
    .eg-image-editor button,.eg-image-editor select,.eg-image-editor input[type=number]{min-height:30px;background:#222d40;color:inherit;border:1px solid #465269;border-radius:6px;padding:4px 9px;font:inherit}
    .eg-image-editor button{cursor:pointer}.eg-image-editor button:disabled,.eg-image-editor input:disabled,.eg-image-editor select:disabled{opacity:.45;cursor:default}
    .eg-image-editor button:focus-visible,.eg-image-editor input:focus-visible,.eg-image-editor select:focus-visible,.eg-image-editor canvas:focus-visible{outline:2px solid #75aaff;outline-offset:2px}
    .eg-image-editor input[type=checkbox]{accent-color:#659cf6}.eg-image-editor input[type=range]{accent-color:#659cf6;min-width:0;width:100%;margin:0}
    .eg-image-editor__body{display:grid;grid-template-columns:minmax(0,1fr) 330px;flex:1;min-height:0}
    .eg-image-editor__viewer{display:flex;flex-direction:column;min-width:0;min-height:0;background:#0b0f16}
    .eg-image-editor__viewtools{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:8px 12px;flex-shrink:0;border-bottom:1px solid #303b4e}
    .eg-image-editor__viewtools .eg-image-editor__zoom-label{min-width:52px;text-align:center;color:#aebed5;font-variant-numeric:tabular-nums}
    .eg-image-editor__stage{position:relative;overflow:hidden;flex:1;min-height:0;touch-action:none;cursor:grab;background-color:#11151d;background-image:linear-gradient(45deg,#1c2230 25%,transparent 25%),linear-gradient(-45deg,#1c2230 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#1c2230 75%),linear-gradient(-45deg,transparent 75%,#1c2230 75%);background-size:20px 20px;background-position:0 0,0 10px,10px -10px,-10px 0}
    .eg-image-editor__stage:active{cursor:grabbing}.eg-image-editor__stage img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain;transform-origin:center;pointer-events:none;user-select:none}
    .eg-image-editor__stage[data-mode=side-by-side]{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px}
    .eg-image-editor__pane{position:absolute;inset:0;overflow:hidden;min-width:0;min-height:0}
    .eg-image-editor__stage[data-mode=side-by-side] .eg-image-editor__pane{position:relative;inset:auto;width:100%;height:100%;clip-path:none!important}
    .eg-image-editor__pane--a{z-index:2}.eg-image-editor__pane--b{z-index:1}
    .eg-image-editor__ab-label{position:absolute;top:8px;left:8px;z-index:3;padding:3px 8px;border-radius:4px;background:#0b1421d9;color:#e4edfa;font-size:12px;pointer-events:none}
    .eg-image-editor__stage:not([data-mode=side-by-side]) .eg-image-editor__pane--b .eg-image-editor__ab-label{left:auto;right:8px}
    .eg-image-editor__stage[data-mode=top-bottom] .eg-image-editor__pane--b .eg-image-editor__ab-label{top:auto;bottom:8px}
    .eg-image-editor__divider{position:absolute;z-index:4;pointer-events:none;background:#fff;box-shadow:0 0 3px #000c}
    .eg-image-editor__stage[data-mode=wipe] .eg-image-editor__divider{top:0;bottom:0;left:var(--ab-split,50%);width:2px;transform:translateX(-50%)}
    .eg-image-editor__stage[data-mode=top-bottom] .eg-image-editor__divider{left:0;right:0;top:var(--ab-split,50%);height:2px;transform:translateY(-50%)}
    .eg-image-editor__viewchoice{display:flex;align-items:center;gap:5px;font-size:12px}
    .eg-image-editor__viewchoice select{font-size:12px;max-width:170px}
    .eg-image-editor__split-control{display:flex;align-items:center;gap:6px;min-width:150px;font-size:12px}
    .eg-image-editor__split-control input{width:110px!important}
    .eg-image-editor__sidebar{overflow:auto;overscroll-behavior:contain;padding:14px;border-left:1px solid #303b4e;background:#151c27}
    .eg-image-editor fieldset{padding:0;margin:0 0 18px;border:0;min-width:0}.eg-image-editor legend{font-weight:600;margin-bottom:10px;padding:0}.eg-image-editor__check{display:flex;align-items:center;gap:8px;font-weight:600;margin-bottom:12px}
    .eg-image-editor__parameter{display:grid;grid-template-columns:64px minmax(0,1fr) 62px;gap:7px;align-items:center;margin:8px 0}.eg-image-editor__parameter input[type=number]{padding:3px;width:62px;font-size:12px}
    .eg-image-editor__select{display:grid;grid-template-columns:80px minmax(0,1fr);gap:8px;align-items:center;margin:9px 0}.eg-image-editor__select select,.eg-image-editor__select input{width:100%;min-width:0}
    .eg-image-editor__curve{display:block;width:100%;height:200px;background:#0c121c;border:1px solid #37445a;border-radius:6px;touch-action:none;cursor:crosshair}
    .eg-image-editor__hint{font-size:12px;color:#9cabc3;margin:7px 0;overflow-wrap:anywhere}.eg-image-editor__status{flex:1;min-width:0;color:#abc2e4;white-space:pre-wrap;overflow-wrap:anywhere;max-height:54px;overflow:auto}
    .eg-image-editor__footer button.primary{background:#285da6;border-color:#5a91e2}.eg-image-editor [hidden]{display:none!important}
    @media(max-width:850px){.eg-image-editor{width:98vw;height:96vh}.eg-image-editor__body{grid-template-columns:minmax(0,1fr) 275px}.eg-image-editor__sidebar{padding:10px}.eg-image-editor__parameter{grid-template-columns:56px minmax(0,1fr) 55px}.eg-image-editor__parameter input[type=number]{width:55px}.eg-image-editor__header,.eg-image-editor__footer{padding:8px 10px}}
  `;
  document.head.append(style);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** Full-screen staging UI. Preview/apply callbacks own actual pixels and models. */
export function createReviewImageEditor({ getState, onPreview, onApply, loadModels, onClose }) {
  let dialog, nodes, recipe, initial, baseUrl, previewUrl, channel = "master", selected = -1;
  let zoom = 1, panX = 0, panY = 0, dragging, sequence = 0, timer, request;
  let comparisonMode = "side-by-side", comparisonSource = "original", comparisonPosition = .5;
  let previewed = false, previewBusy = false, applying = false, closing = false, disposed = false, session = 0;
  let resizeObserver;
  const parameters = [];
  const state = () => getState?.() || {};
  const report = message => { if (nodes) nodes.status.textContent = message || ""; };
  const setRecipeValue = (path, value) => {
    const [group, key] = path.split(".");
    if (key) recipe[group][key] = value;
    else recipe[group] = value;
  };
  const recipeValue = path => path.split(".").reduce((value, key) => value[key], recipe);
  const isOpen = () => !!dialog?.open && !disposed;

  function cancelPending() {
    clearTimeout(timer);
    request?.abort();
    request = null;
    sequence++;
    previewBusy = false;
  }

  function displayImage() {
    if (!nodes) return;
    const current = state();
    if (current.beforeUrl) baseUrl = current.beforeUrl;
    if (comparisonSource === "reference" && !current.referenceUrl) comparisonSource = "original";
    const sourceUrl = comparisonSource === "reference" ? current.referenceUrl : baseUrl;
    if (sourceUrl && nodes.imageA.getAttribute("src") !== sourceUrl) nodes.imageA.src = sourceUrl;
    if (previewUrl && nodes.image.getAttribute("src") !== previewUrl) nodes.image.src = previewUrl;
    for (const image of [nodes.imageA, nodes.image]) image.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    nodes.stage.dataset.mode = comparisonMode;
    nodes.stage.style.setProperty("--ab-split", `${comparisonPosition * 100}%`);
    nodes.paneA.style.clipPath = comparisonMode === "side-by-side" ? "none" : comparisonMode === "top-bottom"
      ? `inset(0 0 ${(1 - comparisonPosition) * 100}% 0)` : `inset(0 ${(1 - comparisonPosition) * 100}% 0 0)`;
    nodes.divider.hidden = nodes.splitRow.hidden = comparisonMode === "side-by-side";
    nodes.split.value = String(Math.round(comparisonPosition * 100));
    nodes.comparisonMode.value = comparisonMode;
    nodes.comparisonSource.value = comparisonSource;
    nodes.referenceOption.disabled = !current.referenceUrl;
    nodes.labelA.textContent = comparisonSource === "reference" ? "A · 参考图" : "A · 原始图";
    nodes.stage.title = comparisonMode === "wipe" ? "悬浮移动鼠标擦拭对比；拖动平移，滚轮缩放" : "拖动同步平移两张图，滚轮同步缩放";
    nodes.zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }

  function refreshControls() {
    if (!nodes || !recipe) return;
    const current = state();
    nodes.enabled.checked = recipe.enabled;
    nodes.upscaleEnabled.checked = recipe.upscale.enabled;
    for (const item of parameters) {
      const value = recipeValue(item.path);
      item.range.value = String(value);
      item.numeric.value = String(value);
      item.range.disabled = item.numeric.disabled = applying || !recipe.enabled;
    }
    nodes.channel.disabled = nodes.curveReset.disabled = applying || !recipe.enabled;
    nodes.curve.setAttribute("aria-disabled", String(applying || !recipe.enabled));
    nodes.enabled.disabled = nodes.upscaleEnabled.disabled = applying;
    nodes.source.value = recipe.upscale.source;
    nodes.external.disabled = !current.externalModel;
    nodes.source.disabled = !recipe.upscale.enabled || applying;
    nodes.model.disabled = !recipe.upscale.enabled || recipe.upscale.source !== "local" || applying;
    nodes.model.value = recipe.upscale.model;
    for (const key of ["mode", "factor", "width", "method", "multiple"]) {
      nodes[key].value = String(recipe.upscale[key]);
      nodes[key].disabled = !recipe.upscale.enabled || applying;
    }
    nodes.factorRow.hidden = recipe.upscale.mode !== "scale";
    nodes.widthRow.hidden = recipe.upscale.mode !== "width";
    nodes.apply.disabled = applying || previewBusy || !!current.busy;
    nodes.cancel.disabled = nodes.close.disabled = applying || closing;
    nodes.readonly.hidden = !!current.editable;
    nodes.modelHint.textContent = recipe.upscale.source === "external" && !current.externalModel
      ? "请先在节点接入外部放大模型" : "模型放大只在点击“应用并关闭”后执行，调整滑条不会运行模型。";
    drawCurve();
  }

  async function renderPreview(snapshot, options = {}) {
    const currentSession = session;
    const revision = ++sequence;
    request?.abort();
    const controller = new AbortController();
    request = controller;
    previewBusy = true;
    previewed = true;
    refreshControls();
    report(options.restore ? "正在恢复打开前的图像…" : "正在更新实际图像预览…");
    try {
      const result = await onPreview?.(clone(snapshot), { ...options, signal: controller.signal, revision });
      if (disposed || currentSession !== session || revision !== sequence || controller.signal.aborted) return;
      if (result?.imageUrl) {
        const image = new Image();
        image.src = result.imageUrl;
        await image.decode();
        if (disposed || currentSession !== session || revision !== sequence || controller.signal.aborted) return;
        previewUrl = result.imageUrl;
      }
      displayImage();
      report(result?.summary || "预览已更新");
    } catch (error) {
      if (disposed || currentSession !== session || revision !== sequence || controller.signal.aborted) return;
      throw error;
    } finally {
      if (currentSession === session && revision === sequence) {
        previewBusy = false;
        request = null;
        refreshControls();
      }
    }
  }

  function changed({ preview = true, force = false } = {}) {
    recipe = readReviewEditorSettings(recipe);
    refreshControls();
    if (!preview) return;
    cancelPending();
    if (!state().editable) {
      report("本轮已结束，修改将在下次运行生效");
      return;
    }
    if (!recipe.enabled && !force) return;
    previewBusy = true;
    refreshControls();
    timer = setTimeout(() => {
      renderPreview(recipe).catch(error => {
        if (error.name !== "AbortError" && isOpen()) report(`预览失败：${error.message || error}；可重新调整重试`);
      });
    }, 120);
  }

  function curveCoordinates(event) {
    const rect = nodes.curve.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (event.clientX - rect.left - 18) / (rect.width - 36))),
      Math.min(1, Math.max(0, 1 - (event.clientY - rect.top - 18) / (rect.height - 36)))];
  }

  function drawCurve() {
    if (!nodes?.curve || !recipe) return;
    const canvas = nodes.curve;
    const width = canvas.clientWidth || 280, height = canvas.clientHeight || 200;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const xy = point => [18 + point[0] * (width - 36), 18 + (1 - point[1]) * (height - 36)];
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#2b374b";
    ctx.beginPath();
    for (let i = 0; i <= 4; i++) {
      const a = xy([i / 4, 0]), b = xy([i / 4, 1]), c = xy([0, i / 4]), d = xy([1, i / 4]);
      ctx.moveTo(...a); ctx.lineTo(...b); ctx.moveTo(...c); ctx.lineTo(...d);
    }
    ctx.stroke();
    ctx.strokeStyle = "#52627a";
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(...xy([0, 0])); ctx.lineTo(...xy([1, 1])); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = COLORS[channel]; ctx.lineWidth = 2;
    const points = recipe.curves[channel];
    ctx.beginPath(); points.forEach((point, index) => ctx[index ? "lineTo" : "moveTo"](...xy(point))); ctx.stroke();
    points.forEach((point, index) => {
      ctx.beginPath(); ctx.arc(...xy(point), index === selected ? 5 : 4, 0, Math.PI * 2);
      ctx.fillStyle = index === selected ? "#fff" : COLORS[channel]; ctx.fill();
    });
  }

  function numericParameter(parent, path, title, min, max, step) {
    const row = element("div", "eg-image-editor__parameter");
    const label = element("span", "", title);
    const range = element("input"), numeric = element("input");
    range.type = "range"; numeric.type = "number";
    for (const input of [range, numeric]) { input.min = min; input.max = max; input.step = step; }
    range.ariaLabel = title; numeric.ariaLabel = `${title}数值`;
    if (path === "exposure") range.title = numeric.title = "曝光补偿（EV，在线性光中调整）";
    const apply = event => {
      let value = number(Number(event.target.value), recipeValue(path), min, max);
      if (path === "levels.black") value = Math.min(value, recipe.levels.white - .00001);
      if (path === "levels.white") value = Math.max(value, recipe.levels.black + .00001);
      if (path === "levels.output_black") value = Math.min(value, recipe.levels.output_white);
      if (path === "levels.output_white") value = Math.max(value, recipe.levels.output_black);
      setRecipeValue(path, value); changed();
    };
    range.addEventListener("input", apply); numeric.addEventListener("change", apply);
    row.append(label, range, numeric); parent.append(row);
    parameters.push({ path, range, numeric });
  }

  function selectControl(parent, title, options) {
    const row = element("label", "eg-image-editor__select");
    row.append(element("span", "", title));
    const select = element("select"); select.ariaLabel = title;
    for (const [value, label] of options) { const option = element("option", "", label); option.value = value; select.append(option); }
    row.append(select); parent.append(row);
    return { row, select };
  }

  function numberControl(parent, title, min, max, step) {
    const row = element("label", "eg-image-editor__select");
    const input = element("input"); input.type = "number"; input.ariaLabel = title;
    input.min = min; input.max = max; input.step = step;
    row.append(element("span", "", title), input); parent.append(row);
    return { row, input };
  }

  function checkbox(parent, title) {
    const row = element("label", "eg-image-editor__check"), input = element("input");
    input.type = "checkbox"; input.ariaLabel = title;
    row.append(input, document.createTextNode(title)); parent.append(row);
    return input;
  }

  function button(parent, title, callback) {
    const result = element("button", "", title); result.type = "button";
    if (callback) result.addEventListener("click", callback);
    parent.append(result); return result;
  }

  function fit() { zoom = 1; panX = panY = 0; displayImage(); }
  function setZoom(value, x = 0, y = 0) {
    const next = Math.max(.25, Math.min(8, value)), ratio = next / zoom;
    panX = x - (x - panX) * ratio; panY = y - (y - panY) * ratio; zoom = next;
    displayImage();
  }

  function build() {
    installStyle();
    dialog = element("dialog", "eg-image-editor");
    dialog.ariaLabel = "图像调色与放大";
    const layout = element("div", "eg-image-editor__layout");
    const header = element("header", "eg-image-editor__header");
    header.append(element("h2", "", "图像调色与放大"));
    const close = button(header, "关闭", () => void closeEditor(false));
    const body = element("div", "eg-image-editor__body");
    const viewer = element("div", "eg-image-editor__viewer");
    const tools = element("div", "eg-image-editor__viewtools");
    button(tools, "适应", fit);
    button(tools, "缩小", () => setZoom(zoom / 1.25));
    const zoomLabel = element("span", "eg-image-editor__zoom-label", "100%"); tools.append(zoomLabel);
    button(tools, "放大", () => setZoom(zoom * 1.25));
    const viewChoice = (title, options) => {
      const label = element("label", "eg-image-editor__viewchoice", title), select = element("select");
      select.ariaLabel = title;
      for (const [value, text] of options) { const option = element("option", "", text); option.value = value; select.append(option); }
      label.append(select); tools.append(label); return select;
    };
    const comparisonModeControl = viewChoice("对比模式", [["side-by-side", "左右完整并排"], ["top-bottom", "上下 A/B 切分"], ["wipe", "鼠标擦拭"]]);
    const comparisonSourceControl = viewChoice("A 图来源", [["original", "原始图"], ["reference", "参考图"]]);
    const splitRow = element("label", "eg-image-editor__split-control", "分割位置"), split = element("input");
    split.type = "range"; split.min = 0; split.max = 100; split.step = 1; split.value = 50; split.ariaLabel = "A/B 分割位置";
    splitRow.append(split); tools.append(splitRow);
    const stage = element("div", "eg-image-editor__stage"), image = element("img"), imageA = element("img");
    const paneA = element("div", "eg-image-editor__pane eg-image-editor__pane--a"), paneB = element("div", "eg-image-editor__pane eg-image-editor__pane--b");
    const labelA = element("span", "eg-image-editor__ab-label", "A · 原始图"), labelB = element("span", "eg-image-editor__ab-label", "B · 调色结果");
    const divider = element("div", "eg-image-editor__divider"); divider.ariaHidden = "true";
    image.alt = "大屏图像预览"; image.dataset.reviewImage = "b"; image.draggable = false;
    imageA.alt = "A 图对比预览"; imageA.dataset.reviewImage = "a"; imageA.draggable = false;
    paneA.append(imageA, labelA); paneB.append(image, labelB); stage.append(paneA, paneB, divider);
    comparisonModeControl.addEventListener("change", () => { comparisonMode = reviewComparisonMode(comparisonModeControl.value); displayImage(); });
    comparisonSourceControl.addEventListener("change", () => { comparisonSource = comparisonSourceControl.value; displayImage(); });
    split.addEventListener("input", () => { comparisonPosition = Math.max(0, Math.min(1, Number(split.value) / 100)); displayImage(); });
    viewer.append(tools, stage);
    const sidebar = element("aside", "eg-image-editor__sidebar");
    const readonly = element("p", "eg-image-editor__hint", "本轮已结束，修改将在下次运行生效"); sidebar.append(readonly);
    const enabled = checkbox(sidebar, "启用调色");
    const basics = element("fieldset"); basics.append(element("legend", "", "基础调整")); sidebar.append(basics);
    for (const args of [
      ["exposure", "曝光", -5, 5, .05], ["contrast", "对比度", .25, 4, .01],
      ["saturation", "饱和度", 0, 3, .01], ["temperature", "色温", -1, 1, .01], ["tint", "色调", -1, 1, .01],
    ]) numericParameter(basics, ...args);
    const levels = element("fieldset"); levels.append(element("legend", "", "色阶")); sidebar.append(levels);
    for (const args of [
      ["black", "输入黑场", 0, 1, .001], ["white", "输入白场", 0, 1, .001], ["gamma", "中间调", .2, 3, .01],
      ["output_black", "输出黑场", 0, 1, .001], ["output_white", "输出白场", 0, 1, .001],
    ]) numericParameter(levels, `levels.${args[0]}`, ...args.slice(1));
    const curves = element("fieldset"); curves.append(element("legend", "", "曲线")); sidebar.append(curves);
    const channelControl = selectControl(curves, "曲线通道", Object.entries(CHANNELS));
    const canvas = element("canvas", "eg-image-editor__curve"); canvas.tabIndex = 0;
    canvas.setAttribute("role", "img"); canvas.ariaLabel = "颜色曲线编辑区";
    curves.append(canvas, element("p", "eg-image-editor__hint", "双击添加点，拖动调整；选中点后按 Delete 删除。"));
    const curveReset = button(curves, "重置当前曲线", () => { recipe.curves[channel] = identity(); selected = -1; changed(); });
    button(sidebar, "重置调色", () => {
      const upscale = recipe.upscale;
      recipe = readReviewEditorSettings({upscale}); selected = -1;
      changed({force:true});
    });
    const upscaleField = element("fieldset"); upscaleField.style.marginTop = "20px"; sidebar.append(upscaleField);
    const upscaleEnabled = checkbox(upscaleField, "启用模型放大");
    const sourceControl = selectControl(upscaleField, "模型来源", [["local", "本地模型"], ["external", "外部模型端口"]]);
    const modelControl = selectControl(upscaleField, "本地放大模型", [["", "正在读取模型列表…"]]);
    const modeControl = selectControl(upscaleField, "输出尺寸", [["scale", "按倍率"], ["width", "指定宽度"]]);
    const factorControl = numberControl(upscaleField, "放大倍率", 1, 8, .25);
    const widthControl = numberControl(upscaleField, "目标宽度", 1, 16384, 1);
    const methodControl = selectControl(upscaleField, "缩放方式", [["lanczos", "Lanczos"], ["bicubic", "双三次"], ["bilinear", "双线性"], ["area", "区域平均"], ["nearest-exact", "最近邻"]]);
    const multipleControl = numberControl(upscaleField, "尺寸倍数", 1, 256, 1);
    const modelHint = element("p", "eg-image-editor__hint"); upscaleField.append(modelHint);
    body.append(viewer, sidebar);
    const footer = element("footer", "eg-image-editor__footer"), status = element("div", "eg-image-editor__status");
    status.ariaLive = "polite"; footer.append(status);
    const cancel = button(footer, "取消", () => void closeEditor(false));
    const apply = button(footer, "应用并关闭", () => void closeEditor(true)); apply.className = "primary";
    layout.append(header, body, footer); dialog.append(layout); document.body.append(dialog);
    nodes = { close, image, imageA, paneA, labelA, divider, splitRow, split,
      comparisonMode:comparisonModeControl,comparisonSource:comparisonSourceControl,referenceOption:comparisonSourceControl.options[1],
      zoomLabel, stage, readonly, enabled, upscaleEnabled,
      curve: canvas, channel: channelControl.select, curveReset, source: sourceControl.select,
      external: sourceControl.select.options[1], model: modelControl.select, mode: modeControl.select,
      factor: factorControl.input, width: widthControl.input, method: methodControl.select, multiple: multipleControl.input,
      factorRow: factorControl.row, widthRow: widthControl.row, modelHint, cancel, apply, status };
    enabled.addEventListener("change", () => { recipe.enabled = enabled.checked; changed({force:true}); });
    upscaleEnabled.addEventListener("change", () => { recipe.upscale.enabled = upscaleEnabled.checked; changed({preview:false}); });
    for (const key of ["source", "model", "mode", "factor", "width", "method", "multiple"]) {
      nodes[key].addEventListener("change", () => {
        recipe.upscale[key] = ["factor", "width", "multiple"].includes(key) ? Number(nodes[key].value) : nodes[key].value;
        changed({preview:false});
      });
    }
    channelControl.select.addEventListener("change", () => { channel = channelControl.select.value; selected = -1; drawCurve(); });
    const nearest = position => {
      const rect = canvas.getBoundingClientRect();
      let found = -1, distance = 15;
      recipe.curves[channel].forEach((point, index) => {
        const d = Math.hypot((point[0] - position[0]) * (rect.width - 36), (point[1] - position[1]) * (rect.height - 36));
        if (d < distance) { distance = d; found = index; }
      });
      return found;
    };
    canvas.addEventListener("pointerdown", event => {
      if (!recipe.enabled || applying || event.button !== 0) return;
      selected = nearest(curveCoordinates(event));
      if (selected >= 0) { canvas.setPointerCapture(event.pointerId); canvas.focus(); }
      drawCurve();
    });
    canvas.addEventListener("pointermove", event => {
      if (!canvas.hasPointerCapture(event.pointerId) || selected < 0 || !recipe.enabled || applying) return;
      const points = recipe.curves[channel], point = curveCoordinates(event);
      point[0] = selected === 0 ? 0 : selected === points.length - 1 ? 1 :
        Math.min(points[selected + 1][0] - .001, Math.max(points[selected - 1][0] + .001, point[0]));
      points[selected] = point; changed();
    });
    for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, event => {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    });
    canvas.addEventListener("dblclick", event => {
      if (!recipe.enabled || applying) return;
      const point = curveCoordinates(event), points = recipe.curves[channel];
      if (nearest(point) >= 0 || point[0] <= .001 || point[0] >= .999 || points.length >= 16) return;
      points.push(point); points.sort((a, b) => a[0] - b[0]); selected = points.indexOf(point); changed();
    });
    canvas.addEventListener("keydown", event => {
      if (!["Delete", "Backspace"].includes(event.key) || !recipe.enabled || applying) return;
      event.preventDefault();
      const points = recipe.curves[channel];
      if (selected > 0 && selected < points.length - 1) { points.splice(selected, 1); selected = -1; changed(); }
    });
    stage.addEventListener("wheel", event => {
      event.preventDefault(); event.stopPropagation();
      const rect = (event.target.closest?.(".eg-image-editor__pane") || stage).getBoundingClientRect();
      setZoom(zoom * Math.exp(-event.deltaY * .0015), event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
    }, {passive:false});
    stage.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      dragging = {x:event.clientX, y:event.clientY, panX, panY}; stage.setPointerCapture(event.pointerId);
    });
    stage.addEventListener("pointermove", event => {
      if (!dragging || !stage.hasPointerCapture(event.pointerId)) {
        if (comparisonMode === "wipe") {comparisonPosition = reviewComparisonFraction(comparisonMode, event.clientX, event.clientY, stage.getBoundingClientRect()); displayImage();}
        return;
      }
      panX = dragging.panX + event.clientX - dragging.x; panY = dragging.panY + event.clientY - dragging.y; displayImage();
    });
    for (const type of ["pointerup", "pointercancel"]) stage.addEventListener(type, event => {
      dragging = null; if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    });
    stage.addEventListener("dblclick", fit);
    dialog.addEventListener("cancel", event => { event.preventDefault(); void closeEditor(false); });
    dialog.addEventListener("wheel", event => event.stopPropagation());
    dialog.addEventListener("pointerdown", event => event.stopPropagation());
    dialog.addEventListener("keydown", event => event.stopPropagation());
    if (globalThis.ResizeObserver) {
      resizeObserver = new ResizeObserver(() => { if (isOpen()) drawCurve(); });
      resizeObserver.observe(canvas);
    }
  }

  async function closeEditor(applied) {
    if (!isOpen() || applying || closing) return;
    const currentSession = session;
    closing = true; cancelPending();
    try {
      if (applied) {
        applying = true; refreshControls(); report(recipe.upscale.enabled ? "正在应用调色与模型放大…" : "正在应用图像设置…");
        await onApply?.(clone(recipe));
      } else if (previewed && state().editable) {
        await renderPreview(initial, {restore:true});
      }
      if (disposed || currentSession !== session) return;
      dialog.close();
      onClose?.({applied, recipe:clone(applied ? recipe : initial), initialRecipe:clone(initial), previewed});
    } catch (error) {
      if (!disposed && currentSession === session) report(`${applied ? "应用" : "恢复"}失败：${error.message || error}；请重试`);
    } finally {
      if (!disposed && currentSession === session) { applying = closing = false; refreshControls(); }
    }
  }

  async function open() {
    if (disposed) return;
    if (!dialog) build();
    if (dialog.open) return dialog.focus();
    session++; cancelPending();
    recipe = readReviewEditorSettings(state().recipe); initial = clone(recipe);
    baseUrl = state().beforeUrl || state().imageUrl || ""; previewUrl = state().imageUrl || "";
    previewed = applying = closing = false; channel = "master"; selected = -1;
    comparisonMode = "side-by-side"; comparisonSource = state().referenceUrl ? "reference" : "original"; comparisonPosition = .5;
    nodes.channel.value = channel;
    dialog.showModal(); fit(); refreshControls();
    report(state().summary || (state().editable ? "默认关闭调色与模型放大，启用后可调整" : "本轮已结束，修改将在下次运行生效"));
    const currentSession = session;
    try {
      const models = await loadModels?.() || [];
      if (disposed || currentSession !== session) return;
      nodes.model.replaceChildren();
      for (const model of models) {
        if (typeof model !== "string" || !model) continue;
        const option = element("option", "", model); option.value = model; nodes.model.append(option);
      }
      if (recipe.upscale.model && !models.includes(recipe.upscale.model)) {
        const option = element("option", "", `${recipe.upscale.model}（未找到）`); option.value = recipe.upscale.model; nodes.model.append(option);
      }
      if (!nodes.model.options.length) {
        const option = element("option", "", "未找到本地放大模型"); option.value = ""; nodes.model.append(option);
      }
      if (!recipe.upscale.model) recipe.upscale.model = nodes.model.options[0].value;
      refreshControls();
    } catch (error) {
      if (!disposed && currentSession === session) report(`读取放大模型失败：${error.message || error}`);
    }
  }

  function update() {
    if (!isOpen()) return;
    const current = state();
    if (!previewBusy && current.imageUrl) previewUrl = current.imageUrl;
    refreshControls(); displayImage();
  }

  function dispose() {
    disposed = true; session++; cancelPending();
    resizeObserver?.disconnect();
    if (dialog?.open) dialog.close();
    dialog?.remove(); dialog = nodes = null;
  }
  return {open, update, dispose, isOpen};
}
