import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { downstreamOutputIds, pauseReviewAutoQueue, queueNodeTask, createReviewLoopController, withReviewApprovalScope, withWorkflowInputScope } from "./review_gate_flow.js";
import { findReviewPreview, previewImagePath } from "./review_gate_history.js";
import { createReviewImageEditor } from "./review_image_editor.js";
import "./node_scroll.js";

const STYLE_ID = "eagle-review-gate-style";
const IMAGE_TARGET_TYPES = new Set(["LoadImage", "EagleImageMaskEditor"]);
const reviewNodes = new Set();
const shortcutConnectors = new WeakSet();
const watchedImageGraphs = new WeakSet();
const COLOR_STRENGTH = "颜色校准强度";
const COLOR_METHOD = "颜色校准方式";
const COLOR_METHODS = ["Lab 颜色匹配", "RGB 颜色匹配", "直方图匹配", "保亮度纠偏", "参考色彩匹配"];
const EDITOR_SETTINGS = "图像编辑设置";
const EDITOR_REQUEST = "编辑请求";

function editorSettings(node) {
  const value = node.widgets?.find(widget => widget.name === EDITOR_SETTINGS)?.value;
  try {
    const settings = typeof value === "string" ? JSON.parse(value || "{}") : value;
    return settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {};
  } catch { return {}; }
}

function saveEditorSettings(node, recipe) {
  const widget = node.widgets?.find(item => item.name === EDITOR_SETTINGS);
  if (widget) widget.value = JSON.stringify(recipe);
  node.setDirtyCanvas?.(true, true);
}

function normalizedColorMethod(value) {
  return COLOR_METHODS.includes(value) ? value : COLOR_METHODS[0];
}

function normalizedColorStrength(value) {
  if (typeof value !== "number" && typeof value !== "string") return 0;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : 0;
}

function editableReviewCandidate(view) {
  return !!view?.candidate?.id && !viewingPrevious(view) &&
    ["pending", "completed", "approved", "bypass", "error", "edit_error"].includes(view.state);
}

function hasComparisonInput(node) {
  if (!node.graph) return false;
  const slot = node.inputs?.findIndex((input) => input.name === "对比图像") ?? -1;
  return slot >= 0 && !!node.getInputLink?.(slot);
}

function syncColorControl(node) {
  for (const name of [COLOR_STRENGTH, COLOR_METHOD]) {
    const widget = node.widgets?.find((item) => item.name === name);
    if (!widget) continue;
    const normalize = name === COLOR_STRENGTH ? normalizedColorStrength : normalizedColorMethod;
    widget.value = normalize(widget.value);
    if (!widget._eagleColorControl) {
      const original = {
        type: widget.type, options: { ...(widget.options || {}) },
        computeSize: widget.computeSize, draw: widget.draw,
      };
      widget._eagleColorControl = original;
      const callback = widget.callback;
      widget.callback = function(value) {
        const view = node._eagleReviewView;
        if (view?.showPrevious && view.candidate && view.historyColorValues) {
          widget.value = view.historyColorValues[name];
          node.setDirtyCanvas?.(true, true);
          return;
        }
        if (view?.busy && view.candidate) {
          widget.value = name === COLOR_STRENGTH ? view.candidate.strength : view.candidate.method;
          node.setDirtyCanvas?.(true, true);
          return;
        }
        widget.value = normalize(value);
        const result = callback?.call(this, widget.value, ...Array.prototype.slice.call(arguments, 1));
        scheduleColorPreview(node);
        if (view?.candidate && ["completed", "approved", "bypass"].includes(view.state)) {
          view.status.textContent = "颜色参数已修改，请重新运行以更新预览";
        }
        return result;
      };
      const serialize = widget.serializeValue;
      widget.serializeValue = function() {
        if (!hasComparisonInput(node)) return name === COLOR_STRENGTH ? 0 : COLOR_METHODS[0];
        const value = serialize ? serialize.apply(this, arguments) : widget.value;
        return value?.then ? value.then(normalize) : normalize(value);
      };
    }
    // Converted widgets remain controlled by ComfyUI's connected input socket.
    if (String(widget.type).startsWith("converted-widget")) continue;
    const original = widget._eagleColorControl;
    const available = hasComparisonInput(node);
    const historical = !!(node._eagleReviewView?.showPrevious && node._eagleReviewView?.candidate);
    widget.type = available ? original.type : "hidden";
    widget.options = available ? { ...original.options, disabled: historical } : {
      ...original.options, hidden: true, vueNode: "never", hideInPanel: true,
    };
    widget.hidden = !available;
    widget.disabled = !available || historical;
    widget.computeSize = available ? original.computeSize : () => [0, -4];
    widget.draw = available ? original.draw : () => {};
    if (widget.inputEl) widget.inputEl.style.display = available ? "" : "none";
    // Nodes 2.0 observes array replacement, not nested native widget options.
    const index = node.widgets.indexOf(widget);
    if (index >= 0) node.widgets.splice(index, 1, widget);
    node.setDirtyCanvas?.(true, true);
  }
}

function cancelColorPreview(view) {
  if (!view) return;
  view.colorSequence = (view.colorSequence || 0) + 1;
  if (view.colorTimer != null) clearTimeout(view.colorTimer);
  view.colorRequest?.abort();
  view.editorResultRequest?.abort();
  view.editorResultRequest = null;
  view.colorRequest = null;
  view.colorResolve?.(null);
  view.colorResolve = null;
  view.colorBusy = false;
  view.colorError = false;
}

async function loadColorPreview(item, signal) {
  if (!item?.filename) throw new Error("校正预览为空，请重新调整或重新运行");
  const image = new Image();
  image.src = api.apiURL(previewImagePath(item));
  await Promise.race([
    image.decode(),
    new Promise((_, reject) => {
      const abort = () => reject(Object.assign(new Error("已取消"), { name: "AbortError" }));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    }),
  ]);
}

function scheduleColorPreview(node, options = {}) {
  const view = node._eagleReviewView;
  const candidate = view?.candidate;
  if (!editableReviewCandidate(view) || view.busy ||
      (!options.editor && !hasComparisonInput(node))) return Promise.resolve(null);
  if (!options.editor && candidate.referenceChanged) {
    view.status.textContent = "参考图连线已改变，请重新运行以读取新参考；仍可打开大窗调色";
    return Promise.resolve(null);
  }
  const strengthWidget = node.widgets?.find(item => item.name === COLOR_STRENGTH);
  const methodWidget = node.widgets?.find(item => item.name === COLOR_METHOD);
  const converted = widget => String(widget?.type).startsWith("converted-widget");
  if (!options.editor && [strengthWidget, methodWidget].some(converted)) return Promise.resolve(null);
  const strength = candidate.referenceChanged ? 0 : normalizedColorStrength(
    converted(strengthWidget) ? candidate.strength : strengthWidget?.value);
  const method = normalizedColorMethod(converted(methodWidget) ? candidate.method : methodWidget?.value);
  cancelColorPreview(view);
  // An explicit edit reopens this retained result for confirmation. It never
  // queues upstream generation, nor repeats a previous downstream save.
  reviewLoop.forgetNode?.(node);
  view.state = "pending";
  view.root?.classList.toggle("waiting", true);
  let resolve;
  const completed = new Promise(done => { resolve = done; });
  view.colorResolve = resolve;
  const sequence = view.colorSequence;
  const request = new AbortController();
  view.colorRequest = request;
  view.colorBusy = true;
  node._eagleReviewToken = "";
  view.status.textContent = "正在更新颜色预览…";
  updateApproveButton(node, view);
  const isCurrent = () => node._eagleReviewView === view && view.candidate === candidate &&
    view.state === "pending" && view.colorSequence === sequence && !request.signal.aborted;
  view.colorTimer = setTimeout(async () => {
    try {
      const response = await api.fetchApi("/eagle_review/color_preview", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ node_id: candidate.nodeId || String(node.id), candidate_id: candidate.id,
          revision: sequence, strength, method, editor: options.editor || editorSettings(node) }),
        signal: request.signal, timeoutMs: 120000,
      });
      const payload = await response.json();
      if (!isCurrent()) return;
      if (!response.ok) throw new Error(payload.error || `校正失败（HTTP ${response.status}）`);
      if (payload.candidate_id !== candidate.id || payload.revision !== sequence ||
          (payload.ready !== false && !payload.token) ||
          !Array.isArray(payload.images) || !payload.images.length) throw new Error("校正结果已过期，请重新调整或重新运行");
      let loadedIndex = -1;
      const selectedIndex = () => Math.min(candidate.imageIndex || 0, payload.images.length - 1);
      // Paging can continue while the server works. Only unlock after the
      // frame that will actually be displayed has decoded successfully.
      while (isCurrent() && loadedIndex !== selectedIndex()) {
        loadedIndex = selectedIndex();
        await loadColorPreview(payload.images[loadedIndex], request.signal);
      }
      if (!isCurrent()) return;
      candidate.images = payload.images;
      candidate.strength = strength;
      candidate.method = method;
      candidate.editor = payload.editor || options.editor || editorSettings(node);
      if (Array.isArray(payload.original_images)) candidate.originalImages = payload.original_images;
      candidate.ready = payload.ready !== false;
      candidate.summary = payload.summary || candidate.summary;
      if (payload.workflow) candidate.workflow = payload.workflow;
      node._eagleReviewToken = candidate.ready ? payload.token : "";
      view.colorBusy = false;
      view.colorError = false;
      view.status.textContent = candidate.ready ? "等待确认：颜色预览已更新" : "调色预览已更新，请应用模型放大后再确认";
      if (!viewingPrevious(view)) {
        const split = view.splitInput.value;
        const wiping = view.viewport.classList.contains("wiping");
        drawPreview(node, view);
        view.splitInput.value = split;
        if (wiping) setComparisonPosition(view, Number(split));
      }
      resolve({ imageUrl: api.apiURL(previewImagePath(candidate.images[candidate.imageIndex || 0])),
        summary: candidate.summary, ready: candidate.ready });
    } catch (error) {
      if (!isCurrent()) return;
      view.colorBusy = false;
      view.colorError = true;
      view.status.textContent = `颜色预览更新失败：${error.message || String(error)}；可重新调整重试`;
      resolve(null);
    } finally {
      if (isCurrent()) {
        view.colorRequest = null;
        if (view.colorResolve === resolve) view.colorResolve = null;
        updateApproveButton(node, view);
        view.editor?.update();
      }
    }
  }, 120);
  return completed;
}

async function applyEditorModel(node, recipe) {
  const view = node._eagleReviewView;
  const candidate = view?.candidate;
  const request = node.widgets?.find(widget => widget.name === EDITOR_REQUEST);
  if (!editableReviewCandidate(view) || !request || view.busy) {
    throw new Error("请先重新运行到等待确认，再应用模型放大");
  }
  if (app.processingQueue) throw new Error("正在提交其他任务，请稍后再试");
  // Commit the latest color/grade recipe before the heavyweight queue action;
  // a superseded HTTP worker must never feed an older grade to the model.
  const preview = await scheduleColorPreview(node, { editor: recipe });
  if (!preview || node._eagleReviewView !== view || view.candidate !== candidate || view.state !== "pending") {
    throw new Error("调色预览尚未完成或候选已过期，请重试");
  }
  cancelColorPreview(view);
  saveEditorSettings(node, recipe);
  view.editorApplying = view.busy = true;
  view.editorErrorNodes = new Set([String(node.id), candidate.nodeId || String(node.id)]);
  const modelTargets = [];
  if (recipe.upscale?.source === "external") {
    const modelSlot = node.inputs?.findIndex(input => input.name === "upscale_model") ?? -1;
    const modelLink = modelSlot >= 0 ? node.getInputLink?.(modelSlot) : null;
    if (modelLink) modelTargets.push(String(modelLink.origin_id));
    const pending = modelLink ? [modelLink.origin_id] : [];
    const prefix = (candidate.nodeId || "").split(":").slice(0, -1).join(":");
    while (pending.length) {
      const id = pending.pop();
      if (view.editorErrorNodes.has(String(id))) continue;
      view.editorErrorNodes.add(String(id));
      if (prefix) view.editorErrorNodes.add(`${prefix}:${id}`);
      const source = node.graph?.getNodeById?.(id);
      for (const input of source?.inputs || []) {
        const link = node.graph?.links?.get?.(input.link) || node.graph?.links?.[input.link];
        if (link?.origin_id != null) pending.push(link.origin_id);
      }
    }
  }
  node._eagleReviewToken = "";
  view.status.textContent = "已提交模型放大，等待编辑结果…";
  updateApproveButton(node, view);
  request.value = JSON.stringify({ node_id: candidate.nodeId || String(node.id), candidate_id: candidate.id,
    revision: view.colorSequence, editor: recipe });
  try {
    await withWorkflowInputScope(node.graph, modelTargets, () => queueNodeTask(app, node, { api }), node);
    return { submitted: true };
  } catch (error) {
    view.editorApplying = view.busy = false;
    view.colorError = true;
    view.status.textContent = `模型放大提交失败：${error.message || String(error)}`;
    updateApproveButton(node, view);
    throw error;
  } finally {
    request.value = "";
  }
}

async function receiveEditorResult(node, payload) {
  const view = node._eagleReviewView;
  const candidate = view?.candidate;
  if (!view || !candidate || payload.candidate_id !== candidate.id) return;
  cancelColorPreview(view);
  const request = new AbortController();
  view.editorResultRequest = request;
  const sequence = view.colorSequence;
  const current = () => node._eagleReviewView === view && view.candidate === candidate &&
    view.colorSequence === sequence && !request.signal.aborted;
  view.editorApplying = view.busy = true;
  node._eagleReviewToken = "";
  view.status.textContent = "放大已完成，正在加载确认预览…";
  updateApproveButton(node, view);
  try {
    let loaded = -1;
    const index = () => Math.min(candidate.imageIndex || 0, (payload.images?.length || 1) - 1);
    while (current() && loaded !== index()) {
      loaded = index();
      await loadColorPreview(payload.images?.[loaded], request.signal);
    }
    if (!current()) return;
    view.editorResultRequest = null;
    view.editorApplying = view.busy = false;
    showReview(node, payload);
  } catch (error) {
    if (!current()) return;
    view.editorResultRequest = null;
    view.editorApplying = view.busy = false;
    view.colorError = true;
    view.status.textContent = `放大预览加载失败：${error.message || String(error)}；请重试`;
    updateApproveButton(node, view);
  }
}

function openReviewEditor(node) {
  const view = node._eagleReviewView;
  if (!view || view.busy || viewingPrevious(view)) return;
  view.editor ||= createReviewImageEditor({
    getState() {
      const candidate = view.candidate;
      const item = candidate?.images[candidate.imageIndex || 0];
      const originals = candidate?.originalImages || [];
      const original = originals.length === 1 ? originals[0] : originals[candidate?.imageIndex || 0];
      const references = candidate?.referenceImages || [];
      const reference = references.length === 1 ? references[0] : references[candidate?.imageIndex || 0];
      const modelSlot = node.inputs?.findIndex(input => input.name === "upscale_model") ?? -1;
      return {
        imageUrl: item ? api.apiURL(previewImagePath(item)) : "",
        beforeUrl: original ? api.apiURL(previewImagePath(original)) : "",
        referenceUrl: reference ? api.apiURL(previewImagePath(reference)) : "",
        recipe: editorSettings(node), editable: editableReviewCandidate(view) && !view.busy,
        externalModel: modelSlot >= 0 && !!node.getInputLink?.(modelSlot),
        busy: view.busy || view.colorBusy, summary: candidate?.summary || "",
      };
    },
    async onPreview(recipe, options = {}) {
      if (view !== node._eagleReviewView || !editableReviewCandidate(view)) return null;
      saveEditorSettings(node, recipe);
      if (options.restore && recipe.upscale?.enabled) return applyEditorModel(node, recipe);
      const result = await scheduleColorPreview(node, { editor: recipe });
      if (!result && !options.signal?.aborted) throw new Error(view.status.textContent || "编辑预览未完成，请重试");
      return result;
    },
    async onApply(recipe) {
      saveEditorSettings(node, recipe);
      if (!editableReviewCandidate(view)) {
        view.status.textContent = "编辑设置已保存，请重新运行以更新预览";
        return { saved: true };
      }
      if (recipe.upscale?.enabled) return applyEditorModel(node, recipe);
      const applied = await scheduleColorPreview(node, { editor: recipe });
      if (!applied) throw new Error("编辑预览尚未完成或已过期，请重试");
      return applied;
    },
    async loadModels() {
      const response = await api.fetchApi("/models/upscale_models");
      if (!response.ok) throw new Error("读取本地放大模型失败");
      return response.json();
    },
  });
  view.editor.open();
}

function repeatEnabled(node) {
  return !!node._eagleReviewView &&
    !!(node.widgets || []).find((widget) => widget.name === "保存后重新开始")?.value &&
    downstreamOutputIds(node).length > 0;
}

function findReviewNode(detail) {
  const ids = [detail.node, detail.display_node_id].filter((id) => id != null).map(String);
  return [...reviewNodes].find((node) => ids.includes(String(node.id)));
}

const reviewLoop = createReviewLoopController({
  findNode: findReviewNode,
  isEnabled: repeatEnabled,
  async queueNext(node) {
    // Text saves can finish before the current prompt's browser submission
    // returns. Wait for that serializer, rather than submitting a duplicate.
    for (let attempt = 0; app.processingQueue && attempt < 200; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (!repeatEnabled(node)) return;
    showReview(node, { state: "upstream" });
    await queueNodeTask(app, node, { downstream: true });
  },
  onComplete(node, repeating) {
    showReview(node, { state: repeating ? "upstream" : "completed" });
  },
  onError(node, error) {
    showReview(node, { state: "error", summary: error.message || String(error) });
  },
});

function installStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    .eg-review{box-sizing:border-box;display:flex;flex-direction:column;gap:8px;width:100%;height:100%;min-width:0;min-height:0;padding:10px;border:1px solid #333d4e;border-radius:8px;background:#141923;color:#dce6f5;font:12px/1.5 system-ui,sans-serif;overflow:auto;contain:size layout paint style}
    .eg-review *{box-sizing:border-box}
    .eg-review__heading,.eg-review__transfer{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
    .eg-review__heading{position:relative;flex-shrink:0}
    .eg-review__transfer{margin-left:auto;min-width:0}
    .eg-review__transfer button{padding:0 8px}
    .eg-review__target-picker{min-width:0;max-width:180px}
    .eg-review__target-picker summary{min-height:28px;padding:3px 8px;border:1px solid #42516a;border-radius:6px;background:#202b3e;cursor:pointer;list-style:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .eg-review__target-picker summary::-webkit-details-marker{display:none}
    .eg-review__target-picker summary::after{content:" ▾"}
    .eg-review__target-options{position:absolute;z-index:2;right:0;top:calc(100% + 4px);width:min(162px,100%);max-height:215px;overflow:auto;overscroll-behavior:contain;display:grid;gap:4px;padding:4px;border:1px solid #42516a;border-radius:6px;background:#141923}
    .eg-review .eg-review__target-option{display:flex;align-items:center;gap:8px;width:100%;padding:4px;text-align:left;border-color:transparent}
    .eg-review__target-option:hover,.eg-review__target-option[aria-pressed="true"]{border-color:#528ce6}
    .eg-review__target-thumb{display:block;flex:0 0 44px;width:44px;height:36px;background:#0d1118;border-radius:4px;overflow:hidden}
    .eg-review__target-thumb img{width:100%;height:100%;object-fit:contain}
    .eg-review__target-id{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .eg-review__transfer-feedback{color:#aab5c6;overflow-wrap:anywhere}
    .eg-review__transfer-feedback:empty{display:none}
    .eg-review__status{font-weight:600;color:#a9c7f3}
    .eg-review__history-label{color:#aab5c6}
    .eg-review.waiting{border-color:#528ce6}
    .eg-review__summary{color:#aab5c6;white-space:pre-wrap;overflow-wrap:anywhere}
    .eg-review__viewport{position:relative;flex:1 1 0;min-height:100px;overflow:hidden;border:1px solid #2c3442;border-radius:6px;background:#0d1118;--eg-review-split:0%}
    .eg-review__viewport.comparing{cursor:ew-resize;touch-action:pan-y}
    .eg-review__viewport:focus-within{outline:1px solid #528ce6}
    .eg-review__viewport.wiping::after{content:"";position:absolute;top:0;bottom:0;left:var(--eg-review-split);width:2px;transform:translateX(-50%);background:#fff;box-shadow:0 0 3px #000a;pointer-events:none}
    .eg-review__image{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain}
    .eg-review__reference{clip-path:inset(0 calc(100% - var(--eg-review-split)) 0 0);background:#0d1118}
    .eg-review__split{position:absolute;inset:0;margin:0;opacity:0;pointer-events:none}
    .eg-review__toolbar,.eg-review__pages{display:flex;align-items:center;gap:8px}
    .eg-review__toolbar{justify-content:space-between;flex-shrink:0;flex-wrap:wrap}
    .eg-review [hidden]{display:none}
    .eg-review__open{margin-left:auto;color:#aecbfa;text-decoration:none}
    .eg-review__open:hover{text-decoration:underline}
    .eg-review__buttons{display:flex;gap:8px;margin-top:auto;flex-shrink:0}
    .eg-review button{min-height:28px;border:1px solid #42516a;border-radius:6px;background:#202b3e;color:#dce6f5;cursor:pointer}
    .eg-review__buttons button{flex:1;min-height:32px}
    .eg-review__pages button{width:30px}
    .eg-review__buttons button.primary{background:#28569a;border-color:#4685d4;color:white}
    .eg-review button:disabled{opacity:.45;cursor:default}
  `;
  document.head.appendChild(style);
}

function syncReviewPorts(node) {
  // Keep workflow keys and custom labels intact. Only the result follows the source.
  const input = node.inputs?.[0];
  if (input?.name === "value") {
    input.localized_name = "预览输入";
    input.type = "*";
  }
  const output = node.outputs?.[0];
  if (!output) return false;
  output.localized_name = "确认结果";
  if (!node.graph) return false;
  const link = node.getInputLink?.(0);
  const source = link && node.graph.getNodeById?.(link.origin_id)?.outputs?.[link.origin_slot];
  const type = source?.type ?? link?.type;
  const inputType = typeof type === "string" && type ? type : "*";
  const outputType = node.properties?.eagleReviewAlwaysAny === true ? "*" : inputType;
  if (output.type !== outputType) {
    if (node.setOutputDataType) node.setOutputDataType(0, outputType);
    else output.type = outputType;
    node.setDirtyCanvas?.(true, true);
    // LiteGraph updates existing links, but doesn't notify a chained review node.
    for (const next of node.getOutputNodes?.(0) ?? []) {
      if (next.type === "EagleReviewGate" && next.getInputLink?.(0)?.origin_id === node.id) syncReviewPorts(next);
    }
  }
  // Use the actual input for the image shortcut even when the output stays wildcard.
  return inputType === "IMAGE" || !!(link && inputType === "*" && node._eagleReviewView?.candidate?.images.length);
}

function installSaveShortcut() {
  const canvas = app.canvas;
  const connector = canvas?.linkConnector;
  if (!connector?.events || shortcutConnectors.has(connector)) return;
  shortcutConnectors.add(connector);
  // The two canvas modes share this event before the default link menu opens.
  connector.events.addEventListener("dropped-on-canvas", (event) => {
    const [drag] = connector.renderLinks;
    const pointer = event.detail;
    const node = drag?.node;
    if (connector.renderLinks.length !== 1 || drag?.toType !== "input" || drag.fromReroute ||
        node?.type !== "EagleReviewGate" || node.graph !== canvas.graph ||
        drag.fromSlotIndex !== 0 || pointer?.shiftKey ||
        !Number.isFinite(pointer?.canvasX) || !Number.isFinite(pointer?.canvasY) || !syncReviewPorts(node)) return;

    const saver = globalThis.LiteGraph?.createNode("EagleSaver");
    const input = saver?.findInputSlot("images");
    if (!saver || input == null || input < 0) return;
    saver.pos = [pointer.canvasX, pointer.canvasY];
    const graph = node.graph;
    graph.add(saver);
    if (!node.connect(0, saver, input)) {
      graph.remove(saver);
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    canvas.setDirty(true, true);
  }, { capture: true });
}

async function fetchOriginalImage(item) {
  let response;
  try {
    response = await api.fetchApi(previewImagePath(item), { timeoutMs: 120000 });
  } catch {
    throw new Error("无法从 ComfyUI 读取预览原图，请检查连接后重试");
  }
  if (response.status === 404) throw new Error("原图已过期，请重新运行预览");
  if (!response.ok) throw new Error(`读取原图失败（HTTP ${response.status}）`);
  const blob = await response.blob();
  if (!blob.size) throw new Error("原图文件为空");
  return blob;
}

async function clipboardImage(image, item) {
  const url = new URL(api.apiURL(previewImagePath(item)), location.href).href;
  if (image.complete && image.currentSrc === url && image.naturalWidth && image.naturalHeight) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d").drawImage(image, 0, 0);
      return await new Promise((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法编码预览原图")), "image/png");
      });
    } catch {
      // The original file is still copyable if this browser cannot encode a canvas at that size.
    }
  }
  const blob = await fetchOriginalImage(item);
  return blob.slice(0, blob.size, "image/png");
}

async function copyPreviewImage(view) {
  const candidate = shownCandidate(view);
  const item = candidate?.images[candidate.imageIndex];
  if (!item || view.copy.disabled || view.copyBusy || (!viewingPrevious(view) && (view.colorBusy || view.colorError))) return;
  if (!navigator.clipboard?.write || typeof ClipboardItem !== "function") {
    view.transferFeedback.textContent = "浏览器未开放图像剪贴板，可在「查看原图」中复制。";
    return;
  }
  view.copyBusy = view.copy.disabled = true;
  view.transferFeedback.textContent = "正在复制原图…";
  try {
    const png = clipboardImage(view.image, item);
    // Start clipboard writing while the click grants permission to write.
    await Promise.all([png, navigator.clipboard.write([new ClipboardItem({ "image/png": png })])]);
    view.transferFeedback.textContent = "已复制图像";
  } catch (error) {
    view.transferFeedback.textContent = error.name === "NotAllowedError"
      ? "剪贴板访问被拒绝，可在「查看原图」中复制。"
      : `复制失败：${error.message || String(error)}`;
  } finally {
    view.copyBusy = false;
    updateTransferButtons(view);
  }
}

function imageInputWidget(node) {
  if (!IMAGE_TARGET_TYPES.has(node.type) || node.inputs?.some((input) =>
    (input.widget?.name === "image" || ["image", "image_input"].includes(input.name)) && input.link != null)) return;
  return node.widgets?.find((widget) => widget.name === "image");
}

function imageTargetBusy(node) {
  const editor = node._eagleImageMaskEditor;
  return node.isUploading || editor?.busy || editor?.request || editor?.requestSubmitting ||
    editor?.surface?.stroke || editor?.surface?.dirtyLayers.size;
}

function imageTargetLabel(target) {
  return `${target.title || "加载图像"} (#${target.id})`;
}

function refreshImageTargets(node, view) {
  const targets = (node.graph?._nodes || []).filter(imageInputWidget);
  const chosen = targets.find(({ id }) => String(id) === view.targetId);
  if (!chosen) view.targetId = null;
  const selected = chosen || targets[0];
  const label = selected ? imageTargetLabel(selected) : "";
  const idText = selected ? `#${selected.id}` : "";
  view.targetPicker.hidden = targets.length < 2;
  if (view.targetPicker.hidden) view.targetPicker.open = false;
  // A focus refresh during pointerdown must preserve the summary's click target.
  if (view.targetSummary.textContent !== idText) view.targetSummary.textContent = idText;
  view.targetSummary.ariaLabel = label ? `选择发送目标，当前为${label}` : "选择发送目标";
  view.send.title = label ? `发送到${label}` : "当前画布没有可用的加载图像节点";
  return { targets, selected };
}

function renderImageTargets(node, view) {
  const { targets, selected } = refreshImageTargets(node, view);
  if (!view.targetPicker.open) return;
  view.targetOptions.replaceChildren(...targets.map((target) => {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "eg-review__target-option";
    option.ariaLabel = imageTargetLabel(target);
    option.ariaPressed = String(target === selected);

    const thumb = document.createElement("span");
    thumb.className = "eg-review__target-thumb";
    const filename = imageInputWidget(target)?.value;
    const hasFile = typeof filename === "string" && filename.length > 0;
    if (hasFile) {
      const query = new URLSearchParams({ filename });
      let path = "/eagle_review/input_thumbnail?";
      if (filename.startsWith("blake3:")) {
        path = "/view?";
        query.set("type", "input");
        query.set("preview", "webp;65");
      }
      const preview = document.createElement("img");
      preview.alt = "";
      preview.loading = "lazy";
      preview.decoding = "async";
      preview.addEventListener("error", () => { preview.hidden = true; });
      preview.src = api.apiURL(path + query);
      thumb.append(preview);
    }

    const id = document.createElement("span");
    id.className = "eg-review__target-id";
    id.textContent = `#${target.id}`;
    option.append(thumb, id);
    option.addEventListener("click", () => {
      view.targetId = String(target.id);
      view.targetPicker.open = false;
      refreshImageTargets(node, view);
      view.targetSummary.focus();
    });
    return option;
  }));
}

function watchImageTargets(graph) {
  if (!graph?.events?.addEventListener || watchedImageGraphs.has(graph)) return;
  watchedImageGraphs.add(graph);
  const update = (event) => {
    if (!IMAGE_TARGET_TYPES.has(event.detail?.node?.type)) return;
    for (const node of reviewNodes) {
      const view = node._eagleReviewView;
      if (node.graph !== graph || !view?.candidate?.images.length || viewingPrevious(view)) continue;
      if (view.targetPicker.open) renderImageTargets(node, view);
      else refreshImageTargets(node, view);
    }
  };
  graph.events.addEventListener("node:added", update);
  graph.events.addEventListener("node:removed", update);
}

function setImageSource(element, url) {
  if (element.getAttribute?.("src") !== url) {
    if (url) element.src = url;
    else element.removeAttribute?.("src");
  }
}

async function transferPreviewToInput(item) {
  let response;
  try {
    response = await api.fetchApi("/eagle_review/transfer_image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: item.filename, subfolder: item.subfolder, type: item.type }),
      timeoutMs: 120000,
    });
  } catch {
    throw new Error("无法连接 ComfyUI 的图像传输接口，请检查连接后重试");
  }
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(result?.error || (response.status === 404
      ? "图像传输接口尚未加载，请重启 ComfyUI"
      : `保存到输入目录失败（HTTP ${response.status}）`));
  }
  if (typeof result?.name !== "string" || !result.name) throw new Error("ComfyUI 未返回文件名");
  return result.subfolder ? `${result.subfolder}/${result.name}` : result.name;
}

async function sendPreviewImage(node, view) {
  const candidate = view.candidate;
  const item = candidate?.images[candidate.imageIndex];
  if (!item || view.send.disabled || view.sendBusy || view.colorBusy || view.colorError || viewingPrevious(view)) return;
  const graph = node.graph;
  const { selected: target } = refreshImageTargets(node, view);
  if (!target) {
    view.transferFeedback.textContent = "当前画布没有可用的加载图像节点";
    return;
  }
  if (imageTargetBusy(target)) {
    view.transferFeedback.textContent = "目标节点正在上传或有未保存的编辑";
    return;
  }

  const widget = imageInputWidget(target);
  const previousValue = widget.value;
  view.sendBusy = view.send.disabled = true;
  view.transferFeedback.textContent = "正在传输原图…";
  try {
    const path = await transferPreviewToInput(item);

    if (node.graph !== graph || node._eagleReviewView !== view || graph.getNodeById(target.id) !== target ||
        imageInputWidget(target) !== widget || widget.value !== previousValue || imageTargetBusy(target)) {
      throw new Error("目标节点或图片已更改，请重新选择");
    }
    const values = widget.options?.values;
    graph.beforeChange?.();
    try {
      if (Array.isArray(values) && !values.includes(path)) values.push(path);
      widget.value = path;
      widget.callback?.(path);
      target.onWidgetChanged?.(widget.name, path, previousValue, widget);
    } finally {
      graph.afterChange?.();
    }
    target.setDirtyCanvas?.(true, true);
    view.transferFeedback.textContent = `已发送到${imageTargetLabel(target)}`;
  } catch (error) {
    view.transferFeedback.textContent = `传输失败：${error.message || String(error)}`;
  } finally {
    view.sendBusy = false;
    updateTransferButtons(view);
  }
}

function viewingPrevious(view) {
  return !!view.previousCandidate && (view.showPrevious || !view.candidate);
}

function shownCandidate(view) {
  return viewingPrevious(view) ? view.previousCandidate : view.candidate;
}

function rememberCandidate(view) {
  if (view.candidate?.images.length || view.candidate?.legacyPreview) {
    view.previousCandidate = view.candidate;
  }
}

function updateTransferButtons(view) {
  const unsettled = !viewingPrevious(view) && !!(view.colorBusy || view.colorError);
  view.copy.disabled = !!view.copyBusy || unsettled;
  view.send.disabled = !!view.sendBusy || unsettled;
}

function updateApproveButton(node, view) {
  view.approve.disabled = !node._eagleReviewToken || view.busy || viewingPrevious(view) || view.colorBusy || view.colorError;
  if (view.editButton) view.editButton.disabled = view.busy || viewingPrevious(view) || !view.candidate?.images.length;
  updateTransferButtons(view);
}

async function restorePreview(node, offset = 0) {
  const view = node._eagleReviewView;
  if (!view || view.state || view.historyRequest || view.candidate || view.previousCandidate || !node.getInputLink?.(0)) return;
  const request = new AbortController();
  view.historyRequest = request;
  view.historyMore.hidden = true;
  view.status.textContent = "正在查找这个节点的历史预览…";
  try {
    const { candidate, missing, nextOffset } = await findReviewPreview(node, offset, request.signal);
    if (request.signal.aborted) return;
    if (candidate) {
      view.previousCandidate = candidate;
      view.status.textContent = "已恢复最近的图像预览";
      drawPreview(node, view);
    } else {
      view.status.textContent = missing ? "历史原图已被清理，请重新运行以生成预览" : "运行工作流后在这里确认";
      view.historyOffset = nextOffset;
      view.historyMore.hidden = nextOffset == null;
      view.historyMore.textContent = "查找更早的预览";
    }
  } catch (error) {
    if (request.signal.aborted) return;
    view.status.textContent = error.message || "读取历史预览失败";
    view.historyOffset = offset;
    view.historyMore.textContent = "重新读取历史";
    view.historyMore.hidden = false;
  } finally {
    if (view.historyRequest === request) view.historyRequest = null;
  }
}

function downloadWorkflow(candidate) {
  const item = candidate?.images[candidate.imageIndex];
  if (!item || !candidate.workflow) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(candidate.workflow, null, 2)], {
    type: "application/json",
  }));
  const download = document.createElement("a");
  download.download = `${item.filename.replace(/\.[^.]+$/, "")}.workflow.json`;
  download.href = url;
  document.body.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function comparisonArea(view) {
  const box = view.image.getBoundingClientRect();
  const imageWidth = (image) => image.naturalHeight
    ? Math.min(box.width, box.height * image.naturalWidth / image.naturalHeight)
    : 0;
  const width = Math.max(imageWidth(view.image), imageWidth(view.referenceImage)) || box.width;
  return { box, width, inset: (box.width - width) / 2 };
}

function setComparisonPosition(view, percent, area) {
  const betweenImages = percent > 0 && percent < 100;
  let clip = percent;
  if (betweenImages) {
    const { box, width, inset } = area ?? comparisonArea(view);
    if (box.width) clip = (inset + width * percent / 100) / box.width * 100;
  }
  if (percent) view.viewport.style.setProperty("--eg-review-split", `${clip}%`);
  view.viewport.classList.toggle("wiping", betweenImages);
  view.referenceImage.hidden = percent === 0;
}

function drawPreview(node, view) {
  const candidate = shownCandidate(view);
  const historical = viewingPrevious(view);
  const index = candidate?.imageIndex ?? 0;
  const count = candidate?.images.length ?? 0;
  const references = candidate?.referenceImages ?? [];
  const item = candidate?.images[index];
  const url = item ? api.apiURL(previewImagePath(item)) : candidate?.legacyPreview || "";
  const reference = references.length === 1 ? references[0] : references[index];
  const canCompare = !!(item && reference);
  setImageSource(view.image, url);
  setImageSource(view.referenceImage, canCompare ? api.apiURL(previewImagePath(reference)) : "");
  view.splitInput.hidden = !canCompare;
  view.splitInput.value = "50";
  view.viewport.classList.toggle("comparing", canCompare);
  setComparisonPosition(view, 0);
  view.historyLabel.hidden = !historical;
  view.historyToggle.hidden = !view.previousCandidate || !view.candidate;
  view.historyToggle.textContent = historical ? "本轮" : "上一轮";
  view.viewport.hidden = !url;
  view.toolbar.hidden = !url && view.historyToggle.hidden;
  view.pages.hidden = count < 2;
  view.page.textContent = `${index + 1} / ${count}`;
  view.previous.disabled = index <= 0;
  view.next.disabled = index + 1 >= count;
  view.open.hidden = !url;
  view.open.href = url;
  view.open.textContent = item ? "查看原图" : "打开预览";
  view.workflowDownload.hidden = !item || !candidate?.workflow;
  view.summary.textContent = view.errorSummary || candidate?.summary || "";
  view.summary.hidden = !view.summary.textContent;
  view.transfer.hidden = !item;
  view.send.hidden = historical;
  view.transferFeedback.textContent = "";
  if (item && !historical) {
    watchImageTargets(node.graph);
    refreshImageTargets(node, view);
  } else {
    view.targetPicker.open = false;
    view.targetPicker.hidden = true;
  }
  updateApproveButton(node, view);
}

function tokenWidget(node) {
  return (node.widgets || []).find((widget) => widget.name === "确认令牌");
}

function hideTokenWidget(node) {
  for (const name of ["确认令牌", EDITOR_SETTINGS, EDITOR_REQUEST]) {
    const widget = node.widgets?.find(item => item.name === name);
    if (!widget) continue;
    widget.type = "hidden";
    widget.options = Object.assign({}, widget.options || {}, {
      hidden: true, vueNode: "never", hideInPanel: true,
    });
    widget.hidden = true;
    widget.computeSize = () => [0, -4];
    widget.draw = () => {};
  }
}

function showReview(node, payload) {
  const view = node._eagleReviewView;
  if (!payload || ["pending", "bypass", "empty"].includes(payload.state)) syncReviewPorts(node);
  if (!view) return;
  if (!payload || payload.state === "upstream" || (payload.candidate_id && view.candidate?.id &&
      payload.candidate_id !== view.candidate.id)) {
    view.editor?.dispose();
    view.editor = null;
  }
  cancelColorPreview(view);
  view.historyRequest?.abort();
  view.historyRequest = null;
  view.historyMore.hidden = true;
  const state = payload && payload.state;
  if (payload?.revision) view.colorSequence = Math.max(view.colorSequence || 0, payload.revision);
  if (payload?.edit_applied || state === "edit_error" || (view.editorApplying &&
      ["expired", "empty", "upstream", "completed", "error"].includes(state))) {
    view.editorApplying = view.busy = false;
  }
  view.state = state;
  view.historyColorValues = null;
  if (["upstream", "pending", "approved", "bypass", "expired", "empty"].includes(state)) {
    pauseReviewAutoQueue(app);
  }
  node._eagleReviewToken = state === "pending" && payload.ready !== false ? String(payload.token || "") : "";
  const labels = {
    pending: "等待确认：后续节点已暂停",
    approved: "已确认：正在继续后续节点",
    bypass: "无需确认：已直接放行",
    expired: "确认已过期，请重新运行",
    empty: "没有输入内容，请检查连线",
    upstream: "上游执行中，等待本轮输入到达…",
    completed: "本轮执行完成，已结束",
    error: "本轮已停止",
    edit_error: "编辑失败，请重试",
  };
  view.status.textContent = labels[state] || "运行工作流后在这里确认";
  view.errorSummary = ["error", "edit_error"].includes(state) ? payload.summary || "" : "";
  if (!payload) {
    view.candidate = view.previousCandidate = null;
    view.showPrevious = false;
  } else if (state === "upstream") {
    rememberCandidate(view);
    view.candidate = null;
    view.showPrevious = false;
  } else if (["pending", "bypass", "empty"].includes(state)) {
    const sameCandidate = payload.candidate_id && payload.candidate_id === view.candidate?.id;
    const previousIndex = sameCandidate ? view.candidate.imageIndex : 0;
    const referenceChanged = !!(sameCandidate && view.candidate.referenceChanged);
    if (!sameCandidate) rememberCandidate(view);
    view.candidate = {
      id: payload.editor_adjustable !== false && typeof payload.candidate_id === "string" ? payload.candidate_id : "",
      nodeId: typeof payload.node_id === "string" ? payload.node_id : String(node.id),
      strength: normalizedColorStrength(payload.strength ?? node.widgets?.find(item => item.name === COLOR_STRENGTH)?.value),
      method: normalizedColorMethod(payload.method ?? node.widgets?.find(item => item.name === COLOR_METHOD)?.value),
      editor: payload.editor || editorSettings(node), ready: payload.ready !== false,
      referenceChanged,
      images: Array.isArray(payload.images) ? payload.images.filter((item) => item?.filename) : [],
      originalImages: Array.isArray(payload.original_images) ? payload.original_images.filter(item => item?.filename) : [],
      referenceImages: !referenceChanged && Array.isArray(payload.reference_images)
        ? payload.reference_images.filter((item) => item?.filename) : [],
      imageIndex: previousIndex,
      legacyPreview: typeof payload.preview === "string" ? payload.preview : "",
      summary: payload.summary || "",
      workflow: payload.workflow && typeof payload.workflow === "object" && !Array.isArray(payload.workflow)
        ? payload.workflow : null,
    };
  }
  drawPreview(node, view);
  syncColorControl(node);
  view.root.classList.toggle("waiting", state === "pending");
  view.editor?.update();
  if (state === "pending" && view.candidate.id && !view.candidate.referenceChanged && typeof payload.strength === "number") {
    const strength = normalizedColorStrength(node.widgets?.find(item => item.name === COLOR_STRENGTH)?.value);
    const method = normalizedColorMethod(node.widgets?.find(item => item.name === COLOR_METHOD)?.value);
    if (strength !== view.candidate.strength || method !== view.candidate.method) scheduleColorPreview(node);
  }
}

function createPreviewImage(imageAlt) {
  const image = document.createElement("img");
  image.className = "eg-review__image";
  image.alt = imageAlt;
  image.decoding = "async";
  return image;
}

function createReview(node) {
  if (node._eagleReviewView || typeof node.addDOMWidget !== "function") return;
  installStyle();
  const root = document.createElement("div");
  root.className = "eg-review";
  root.setAttribute("data-eagle-wheel", "canvas");
  const status = document.createElement("div");
  status.className = "eg-review__status";
  status.ariaLive = "polite";
  const historyLabel = document.createElement("span");
  historyLabel.className = "eg-review__history-label";
  historyLabel.textContent = "上轮预览";
  const heading = document.createElement("div");
  heading.className = "eg-review__heading";
  const historyMore = document.createElement("button");
  historyMore.type = "button";
  historyMore.hidden = true;
  historyMore.addEventListener("click", () => void restorePreview(node, view.historyOffset));
  const transfer = document.createElement("div");
  transfer.className = "eg-review__transfer";
  const targetPicker = document.createElement("details");
  targetPicker.className = "eg-review__target-picker";
  const targetSummary = document.createElement("summary");
  targetSummary.title = "选择发送目标图像节点";
  const targetOptions = document.createElement("div");
  targetOptions.className = "eg-review__target-options";
  targetPicker.append(targetSummary, targetOptions);
  const send = document.createElement("button");
  send.type = "button";
  send.textContent = "发送到加载图像";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = "复制图像";
  const editButton = document.createElement("button");
  editButton.type = "button";
  editButton.textContent = "调色 / 模型放大";
  editButton.setAttribute("aria-haspopup", "dialog");
  editButton.addEventListener("click", event => {
    event.stopPropagation();
    openReviewEditor(node);
  });
  transfer.append(editButton, targetPicker, send, copy);
  heading.append(status, historyLabel, historyMore, transfer);
  const transferFeedback = document.createElement("div");
  transferFeedback.className = "eg-review__transfer-feedback";
  transferFeedback.ariaLive = "polite";
  const summary = document.createElement("div");
  summary.className = "eg-review__summary";
  const viewport = document.createElement("div");
  viewport.className = "eg-review__viewport";
  const image = createPreviewImage("最终图像");
  const referenceImage = createPreviewImage("对比图像");
  referenceImage.className += " eg-review__reference";
  const splitInput = document.createElement("input");
  splitInput.className = "eg-review__split";
  splitInput.type = "range";
  splitInput.value = "50";
  splitInput.ariaLabel = "对比位置";
  viewport.append(image, referenceImage, splitInput);
  const toolbar = document.createElement("div");
  toolbar.className = "eg-review__toolbar";
  const pages = document.createElement("div");
  pages.className = "eg-review__pages";
  const previous = document.createElement("button");
  previous.textContent = "‹";
  previous.ariaLabel = "上一张";
  const page = document.createElement("span");
  const next = document.createElement("button");
  next.textContent = "›";
  next.ariaLabel = "下一张";
  const historyToggle = document.createElement("button");
  historyToggle.type = "button";
  const workflowDownload = document.createElement("button");
  workflowDownload.type = "button";
  workflowDownload.textContent = "下载工作流 JSON";
  const open = document.createElement("a");
  open.className = "eg-review__open";
  open.target = "_blank";
  open.rel = "noopener";
  pages.append(previous, page, next);
  toolbar.append(pages, historyToggle, workflowDownload, open);
  const buttons = document.createElement("div");
  buttons.className = "eg-review__buttons";
  const approve = document.createElement("button");
  approve.className = "primary";
  approve.textContent = "继续下游";
  approve.disabled = true;
  const regenerate = document.createElement("button");
  regenerate.textContent = "重新运行";
  buttons.append(approve, regenerate);
  root.append(heading, transferFeedback, summary, viewport, toolbar, buttons);
  const view = {
    root, status, summary, viewport, image, toolbar, pages, page, previous, next, open, approve, regenerate,
    transfer, targetPicker, targetSummary, targetOptions, send, copy, editButton, transferFeedback,
    referenceImage, splitInput, historyLabel, historyToggle, historyMore, workflowDownload,
    candidate: null, previousCandidate: null, showPrevious: false, targetId: null,
    errorSummary: "", busy: false,
  };
  node._eagleReviewView = view;
  node.addDOMWidget("eagle_review_gate", "div", root, {
    serialize: false, hideInPanel: true,
    getMinHeight: () => 180,
    getMaxHeight: () => 4096,
  });
  showReview(node, null);

  function moveImage(offset) {
    const candidate = shownCandidate(view);
    if (!candidate) return;
    const index = candidate.imageIndex + offset;
    if (index < 0 || index >= candidate.images.length) return;
    candidate.imageIndex = index;
    drawPreview(node, view);
  }
  previous.addEventListener("click", () => moveImage(-1));
  next.addEventListener("click", () => moveImage(1));
  historyToggle.addEventListener("click", () => {
    view.showPrevious = !view.showPrevious;
    view.historyColorValues = view.showPrevious ? Object.fromEntries(
      (node.widgets || []).filter(widget => [COLOR_STRENGTH, COLOR_METHOD].includes(widget.name))
        .map(widget => [widget.name, widget.value]),
    ) : null;
    syncColorControl(node);
    drawPreview(node, view);
  });
  workflowDownload.addEventListener("click", () => downloadWorkflow(shownCandidate(view)));
  function moveSplit(event) {
    if (splitInput.hidden) return;
    const area = comparisonArea(view);
    if (!area.width) return;
    const fraction = (event.clientX - area.box.left - area.inset) / area.width;
    const percent = Math.max(0, Math.min(100, fraction * 100));
    splitInput.value = String(percent);
    setComparisonPosition(view, percent, area);
  }
  function resetPointerSplit() {
    if (!splitInput.matches(":focus-visible")) setComparisonPosition(view, 0);
  }
  for (const event of ["pointerenter", "pointermove", "pointerdown"]) viewport.addEventListener(event, moveSplit);
  viewport.addEventListener("pointerleave", resetPointerSplit);
  viewport.addEventListener("pointercancel", resetPointerSplit);
  viewport.addEventListener("pointerup", (event) => {
    if (event.pointerType === "touch") resetPointerSplit();
  });
  const keyboardSplit = () => setComparisonPosition(view, Number(splitInput.value));
  splitInput.addEventListener("focus", keyboardSplit);
  splitInput.addEventListener("input", keyboardSplit);
  splitInput.addEventListener("blur", () => setComparisonPosition(view, 0));
  const updateTargets = () => {
    if (!viewingPrevious(view)) refreshImageTargets(node, view);
  };
  send.addEventListener("pointerenter", updateTargets);
  transfer.addEventListener("focusin", updateTargets);
  root.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
    if (!targetPicker.contains(event.target)) targetPicker.open = false;
  });
  root.addEventListener("wheel", (event) => {
    if (event.defaultPrevented || targetOptions.contains(event.target)) return;
    // Nodes 2 normally forwards this in capture. Classic DOM overlays, and a
    // focused Nodes 2 widget, receive it here instead. Use Comfy's own gesture.
    app.canvas?.processMouseWheel?.(event);
    if (event.defaultPrevented) event.stopPropagation();
  }, { passive: false });
  targetPicker.addEventListener("toggle", () => {
    if (targetPicker.open) renderImageTargets(node, view);
    else targetOptions.replaceChildren();
  });
  targetPicker.addEventListener("focusout", (event) => {
    if (!targetPicker.contains(event.relatedTarget)) targetPicker.open = false;
  });
  targetPicker.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !targetPicker.open) return;
    event.stopPropagation();
    targetPicker.open = false;
    targetSummary.focus();
  });
  send.addEventListener("click", (event) => {
    event.stopPropagation();
    void sendPreviewImage(node, view);
  });
  copy.addEventListener("click", (event) => {
    event.stopPropagation();
    void copyPreviewImage(view);
  });

  approve.addEventListener("click", async (event) => {
    event.stopPropagation();
    const token = node._eagleReviewToken;
    const widget = tokenWidget(node);
    if (!token || !widget || view.busy || view.colorBusy || view.colorError || viewingPrevious(view)) return;
    if (app.processingQueue) {
      view.status.textContent = "正在提交其他任务，请稍后继续";
      return;
    }
    const outputIds = downstreamOutputIds(node);
    if (!outputIds.length) {
      view.status.textContent = "未找到下游保存或其他输出节点，请检查连线";
      return;
    }
    view.busy = true;
    approve.disabled = true;
    pauseReviewAutoQueue(app);
    widget.value = token;
    try {
      const accepted = await withReviewApprovalScope(node, outputIds, () => app.queuePrompt(0, 1, outputIds));
      if (!accepted) throw new Error("ComfyUI 未接受局部执行");
      // Submission finishes before backend execution. Consume the local
      // action now so another click cannot submit this same result again.
      if (node._eagleReviewToken === token) node._eagleReviewToken = "";
      if (!["completed", "upstream"].includes(view.state)) {
        view.status.textContent = "已提交确认，后续节点执行中…";
      }
    } catch (error) {
      view.status.textContent = "继续失败：" + (error.message || String(error));
    } finally {
      widget.value = "";
      view.busy = false;
      updateApproveButton(node, view);
    }
  });

  regenerate.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (view.busy) return;
    if (app.processingQueue) {
      view.status.textContent = "正在提交其他任务，请稍后重新运行";
      return;
    }
    view.busy = true;
    approve.disabled = true;
    pauseReviewAutoQueue(app);
    showReview(node, { state: "upstream" });
    try {
      const accepted = await app.queuePrompt(0);
      if (!accepted) throw new Error("ComfyUI 未接受运行请求");
      view.status.textContent = "已提交重新运行，等待新结果…";
    } catch (error) {
      view.status.textContent = "重新运行失败：" + (error.message || String(error));
    } finally {
      view.busy = false;
      updateApproveButton(node, view);
    }
  });
}

app.registerExtension({
  name: "EagleSuite.ReviewGate",
  setup() {
    installSaveShortcut();
    // An all-inactive prompt is a no-op; continuous mode must not repeatedly
    // submit that empty work while there is no active output to execute.
    api.addEventListener("executed", (event) => {
      if (event.detail?.output?.eagle_inactive_execution?.[0]) pauseReviewAutoQueue(app);
      reviewLoop.onExecuted(event.detail || {});
    });
    api.addEventListener("execution_success", (event) => { void reviewLoop.onSuccess(event.detail || {}); });
    api.addEventListener("execution_error", (event) => reviewLoop.onFailed(event.detail || {}));
    api.addEventListener("execution_interrupted", (event) => reviewLoop.onFailed(event.detail || {}));
    for (const name of ["execution_error", "execution_interrupted"]) api.addEventListener(name, event => {
      const id = event.detail?.node_id ?? event.detail?.node ?? event.detail?.display_node_id;
      for (const node of reviewNodes) {
        const view = node._eagleReviewView;
        if (!view?.editorApplying || id == null || !view.editorErrorNodes?.has(String(id))) continue;
        view.editorApplying = view.busy = false;
        view.colorError = true;
        view.status.textContent = "模型放大未完成，请检查执行错误后重试";
        updateApproveButton(node, view);
      }
    });
    api.addEventListener("eagle_preview_waiting", (event) => {
      for (const id of event.detail?.node_ids || []) {
        const node = findReviewNode({ node: id });
        if (node) showReview(node, { state: "upstream" });
      }
    });
  },
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "EagleReviewGate") return;
    for (const name of ["确认令牌", EDITOR_SETTINGS, EDITOR_REQUEST]) {
      const tokenDefinition = nodeData.input?.required?.[name] || nodeData.input?.optional?.[name];
      if (Array.isArray(tokenDefinition)) {
        tokenDefinition[1] = Object.assign({}, tokenDefinition[1] || {}, {
          hidden: true, vueNode: "never", hideInPanel: true,
        });
      }
    }
    const menu = nodeType.prototype.getExtraMenuOptions;
    nodeType.prototype.getExtraMenuOptions = function (canvas, options) {
      const result = menu?.apply(this, arguments);
      const alwaysAny = this.properties?.eagleReviewAlwaysAny === true;
      options.unshift({
        content: (alwaysAny ? "☑ " : "☐ ") + "输出始终使用 ANY",
        callback: () => {
          const graph = this.graph;
          graph?.beforeChange?.();
          try {
            this.properties ??= {};
            this.properties.eagleReviewAlwaysAny = !alwaysAny;
            syncReviewPorts(this);
          } finally {
            graph?.afterChange?.();
          }
        },
      });
      return result;
    };
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      created?.apply(this, arguments);
      reviewNodes.add(this);
      installSaveShortcut();
      if (this._eagleReviewView) return;
      if (!this.size || this.size[0] < 390 || this.size[1] < 280) this.setSize([500, 460]);
      createReview(this);
      hideTokenWidget(this);
      syncColorControl(this);
      setTimeout(() => { hideTokenWidget(this); syncColorControl(this); }, 0);
    };
    const connected = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function (kind, index, isConnected) {
      const result = connected?.apply(this, arguments);
      if (kind === 1 && index === 0) {
        showReview(this, null);
        if (isConnected) setTimeout(() => void restorePreview(this), 0);
      } else if (kind === 1 && this.inputs?.[index]?.name === "对比图像") {
        const view = this._eagleReviewView;
        const hadLiveEdit = view?.colorBusy || view?.colorError;
        cancelColorPreview(view);
        if (hadLiveEdit) this._eagleReviewToken = "";
        syncColorControl(this);
        setTimeout(() => syncColorControl(this), 0);
        if (view?.candidate || view?.previousCandidate) {
          if (view.candidate) {
            view.candidate.referenceImages = [];
            view.candidate.referenceChanged = true;
          }
          drawPreview(this, view);
          view.editor?.update();
          view.status.textContent = "参考图连线已改变，请重新运行以读取新参考；仍可打开大窗调色";
        }
      }
      return result;
    };
    const configured = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const result = configured?.apply(this, arguments);
      if (["🦅 保存前确认", "保存前确认"].includes(this.title)) this.title = "🦅 预览确认";
      reviewLoop.forgetNode(this);
      showReview(this, null);
      // Pending values live only in the current backend process. Never reuse
      // a serialized approval token after opening a workflow.
      const widget = tokenWidget(this);
      if (widget) widget.value = "";
      const editRequest = this.widgets?.find(item => item.name === EDITOR_REQUEST);
      if (editRequest) editRequest.value = "";
      hideTokenWidget(this);
      syncColorControl(this);
      setTimeout(() => {
        const restoredWidget = tokenWidget(this);
        if (restoredWidget) restoredWidget.value = "";
        const editRequest = this.widgets?.find(item => item.name === EDITOR_REQUEST);
        if (editRequest) editRequest.value = "";
        hideTokenWidget(this);
        syncColorControl(this);
        syncReviewPorts(this);
        void restorePreview(this);
      }, 0);
      return result;
    };
    const executed = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (data) {
      const result = executed?.apply(this, arguments);
      if (Array.isArray(data?.eagle_review)) {
        if (data.eagle_review[0]?.edit_applied) void receiveEditorResult(this, data.eagle_review[0]);
        else showReview(this, data.eagle_review[0]);
      }
      return result;
    };
    const removed = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      reviewNodes.delete(this);
      reviewLoop.forgetNode(this);
      this._eagleReviewView?.historyRequest?.abort();
      this._eagleReviewView?.editor?.dispose();
      cancelColorPreview(this._eagleReviewView);
      this._eagleReviewView = null;
      this._eagleReviewToken = "";
      return removed?.apply(this, arguments);
    };
  },
});
