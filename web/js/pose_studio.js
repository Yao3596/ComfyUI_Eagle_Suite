import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { createApp, defineComponent, h, onBeforeUnmount, onMounted, ref } from "../lib/vue.esm-browser.js";
import { bindEagleVueFrameTheme } from "./eagle_vue_theme.js";
import { POSE_REFERENCE_INPUT, POSE_MODEL_INPUT, hasConnectedPoseImage, hasConnectedPoseModel,
  readConnectedPoseImage, readConnectedPoseModel } from "./pose_reference_input.js";

const NODE = "EaglePoseStudio";
const STATE_INPUT = "pose_state";
const DEFAULT_NODE_SIZE = [1180, 890];
const MIN_NODE_SIZE = [960, 620];
const MIN_VIEWPORT_HEIGHT = 500;
const MAX_VIEWPORT_HEIGHT = 4096;
const LOAD_TIMEOUT = 20000;
const CAPTURE_TIMEOUT = 60000;
const HIDDEN_STATE = { hidden: true, vueNode: "never", hideInPanel: true };
const outputs = { white: "白模图", depth: "深度图", pose: "姿态图" };
const LIGHTING_SLOT = 5; // Formerly used by the retired line-art IMAGE output.
const addedJsonOutputs = ["光照 JSON", "MOSS JSON", "通用 JSON"];
const sessions = new WeakMap();
const pendingQueueCaptures = new Set();
let nextWidgetId = 0;
let serializePreviewPrompt = () => app.graphToPrompt();

function stateWidget(node) {
  return node.widgets?.find(widget => widget.name === STATE_INPUT);
}

function hideStateWidget(node) {
  const widget = stateWidget(node);
  if (!widget || (widget.type === "hidden" && widget.hidden && widget.options?.hidden)) return;
  widget.type = "hidden";
  widget.hidden = true;
  widget.options ||= {};
  Object.assign(widget.options, HIDDEN_STATE);
  widget.computeSize = () => [0, -4];
  widget.draw = () => {};
  if (widget.inputEl) widget.inputEl.hidden = true;
  node.widgets.splice(0, node.widgets.length, ...node.widgets);
  node.setDirtyCanvas?.(true, true);
}

function isPose(pose) {
  return pose?.schema === "eagle-pose" && pose.version === 1
    && pose.angles && typeof pose.angles === "object" && !Array.isArray(pose.angles);
}

function readState(raw) {
  try {
    const state = JSON.parse(raw || "{}");
    return isPose(state?.pose) ? state : null;
  } catch {
    return null;
  }
}

function poseSummary(pose) {
  if (pose?.modelRigless) return "已应用 · 网格视角";
  return pose ? "已应用 · " + Object.keys(pose.angles).length + " 个关节" : "尚未应用姿势";
}

function ensureEditorSize(node) {
  const size = node.size || [];
  const next = DEFAULT_NODE_SIZE.map((value, index) =>
    Number(size[index]) >= MIN_NODE_SIZE[index] ? Number(size[index]) : value);
  if (next.some((value, index) => value !== size[index])) node.setSize?.(next);
}

function ensureInputPorts(node) {
  const reference = node.inputs?.find(input => input.name === POSE_REFERENCE_INPUT);
  const label = "参考图像 / 视频";
  if (reference) {
    // Old workflows restore the IMAGE slot after node creation. Preserve its link and position.
    reference.type = "IMAGE,VIDEO";
    reference.localized_name = label;
  } else {
    node.addInput?.(POSE_REFERENCE_INPUT, "IMAGE,VIDEO", { localized_name: label });
  }
  if (!node.inputs?.some(input => input.name === POSE_MODEL_INPUT)) {
    node.addInput?.(POSE_MODEL_INPUT, "MESH", { localized_name: "角色网格" });
  }
}

function installStyle() {
  const id = "eagle-pose-node-style";
  if (document.getElementById(id)) return;
  const css = document.createElement("style");
  css.id = id;
  css.textContent = `
    .eagle-pose-node-root {
      --pose-panel: var(--eagle-vue-panel, var(--eagle-gallery-panel));
      --pose-border: var(--eagle-vue-border, var(--eagle-gallery-border));
      --pose-text: var(--eagle-vue-text, var(--eagle-gallery-text));
      --pose-muted: var(--eagle-vue-muted, var(--eagle-gallery-muted));
      width: 100%; height: 100%; display: grid; grid-template-rows: minmax(0, 1fr) 26px;
      box-sizing: border-box; border: 1px solid var(--pose-border); border-radius: 6px;
      overflow: hidden; color: var(--pose-text); background: var(--pose-panel);
      font: 12px/1.4 system-ui, sans-serif; color-scheme: dark;
    }
    .eagle-pose-node-root:popover-open {
      position: fixed; inset: 0; margin: auto; padding: 0;
      width: calc(100vw - 24px); max-width: none; height: calc(100dvh - 24px); max-height: none;
      border-radius: 10px; box-shadow: 0 12px 48px #0008;
    }
    .eagle-pose-node-root::backdrop { background: rgb(5 9 16 / 62%); }
    .eagle-pose-node-body { position: relative; min-width: 0; min-height: 0; }
    .eagle-pose-node-body iframe { display: block; width: 100%; height: 100%; border: 0; }
    .eagle-pose-node-status {
      display: flex; align-items: center; padding: 0 12px; color: var(--pose-muted);
      border-top: 1px solid var(--pose-border); background: var(--pose-panel);
    }
    .eagle-pose-node-message {
      position: absolute; inset: 0; display: grid; place-content: center; justify-items: center;
      gap: 10px; padding: 16px; text-align: center; background: var(--pose-panel);
    }
    .eagle-pose-node-message button {
      padding: 5px 10px; color: var(--pose-text); cursor: pointer; font: inherit;
      background: var(--eagle-vue-surface-alt, var(--eagle-gallery-surface-alt));
      border: 1px solid var(--pose-border); border-radius: 5px;
    }
  `;
  document.head.append(css);
}

async function uploadOutput(blob, name, signal) {
  const response = await fetch(api.apiURL("/eagle_moss_layout/assets"), { method: "POST", body: blob, signal });
  if (!response.ok) throw new Error("保存" + name + "失败 (" + response.status + ")。");
  const { asset } = await response.json();
  if (typeof asset !== "string" || !/^[0-9a-f]{64}$/.test(asset)) {
    throw new Error("服务器返回的" + name + "编号无效。");
  }
  return asset;
}

const PoseStudioApp = defineComponent({
  name: "PoseStudioApp",
  props: { editor: { type: Object, required: true } },
  setup({ editor }) {
    const surface = ref(null);
    const frame = ref(null);
    const status = ref("loading");
    const summary = ref(poseSummary(null));
    const saving = ref(false);
    const url = new URL(api.apiURL("/eagle_pose_studio/studio/index.html?embed=1&host=node"), window.location.href);
    let lastRaw;
    let draft;
    let timeout;
    let upload;
    let capture;
    let referenceRequest;
    let modelRequest;
    let unbindTheme;
    let visibility;

    function post(data) {
      frame.value?.contentWindow?.postMessage(data, url.origin);
    }

    function stopUpload() {
      upload?.abort();
      upload = null;
      saving.value = false;
    }

    function finishCapture(error, value) {
      const request = capture;
      if (!request) return;
      capture = null;
      clearTimeout(request.timer);
      if (error) request.reject(new Error("角色姿势工作台：" + error));
      else request.resolve(value);
    }

    function requestCapture() {
      if (!capture || capture.requested || upload) return;
      capture.requested = true;
      post({ type: "eagle-pose:request-apply" });
    }

    function prepareExecution() {
      if (referenceRequest || !editor.hasOutput()) return;
      const { assets } = readState(editor.read()) || {};
      const containsAsset = mode => typeof assets?.[mode] === "string" && /^[0-9a-f]{64}$/.test(assets[mode]);
      if (Object.keys(outputs).every(containsAsset)) return;
      if (capture) return capture.promise;
      const request = { requested: false };
      request.promise = new Promise((resolve, reject) => Object.assign(request, { resolve, reject }));
      request.timer = setTimeout(() => {
        const message = "生成或保存姿势输出超时，请重新运行。";
        stopUpload();
        finishCapture(message);
        post({ type: "eagle-pose:error", message });
      }, CAPTURE_TIMEOUT);
      capture = request;
      if (status.value === "ready") {
        requestCapture();
      } else if (status.value === "failed" || !frame.value?.getAttribute("src")) {
        visibility?.disconnect();
        visibility = null;
        reload();
      }
      return request.promise;
    }

    function stopReference() {
      referenceRequest?.controller.abort();
      referenceRequest = null;
    }

    function syncReference(changed = false) {
      if (changed && referenceRequest) {
        const { id } = referenceRequest;
        stopReference();
        post({ type: "eagle-pose:reference-result", id, error: "参考图像或视频连线已更改，请重新读取。" });
      }
      if (status.value === "ready") {
        post({ type: "eagle-pose:reference-connection", connected: editor.hasReference() });
      }
    }

    async function readReference(id) {
      if (!Number.isSafeInteger(id) || id <= 0 || referenceRequest?.id === id) return;
      stopReference();
      const request = { id, controller: new AbortController() };
      referenceRequest = request;
      try {
        const media = await editor.readReference(request.controller.signal);
        if (referenceRequest === request) post({ type: "eagle-pose:reference-result", id, ...media });
      } catch (error) {
        if (referenceRequest === request) {
          post({ type: "eagle-pose:reference-result", id, error: error.message || "无法读取连线图像或视频。" });
        }
      } finally {
        if (referenceRequest === request) referenceRequest = null;
      }
    }

    function stopModel() {
      modelRequest?.controller.abort();
      modelRequest = null;
    }

    function syncModel(changed = false) {
      if (changed && modelRequest) {
        const { id } = modelRequest;
        stopModel();
        post({ type: "eagle-pose:model-result", id, error: "角色网格连线已更改，请重新读取。" });
      }
      if (status.value === "ready") {
        post({ type: "eagle-pose:model-connection", connected: editor.hasModel() });
      }
    }

    async function readModel(id) {
      if (!Number.isSafeInteger(id) || id <= 0 || modelRequest?.id === id) return;
      stopModel();
      const request = { id, controller: new AbortController() };
      modelRequest = request;
      try {
        const digest = await editor.readModel(request.controller.signal);
        if (modelRequest === request) post({ type: "eagle-pose:model-result", id, digest });
      } catch (error) {
        if (modelRequest === request) {
          post({ type: "eagle-pose:model-result", id, error: error.message || "无法读取连线网格。" });
        }
      } finally {
        if (modelRequest === request) modelRequest = null;
      }
    }

    function focusView(active) {
      const element = surface.value;
      if (!element || typeof element.showPopover !== "function") return;
      if (!active) {
        if (element.matches(":popover-open")) element.hidePopover();
        element.removeAttribute("popover");
        return;
      }
      if (element.matches(":popover-open")) return;
      element.setAttribute("popover", "manual");
      try {
        // The top layer escapes ComfyUI's canvas clipping without reparenting the iframe.
        element.showPopover();
      } catch {
        element.removeAttribute("popover");
      }
    }

    function reload() {
      stopUpload();
      stopReference();
      stopModel();
      focusView(false);
      status.value = "loading";
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        status.value = "failed";
        finishCapture("工作台加载超时，请重新运行。");
      }, LOAD_TIMEOUT);
      frame.value.src = url.href;
    }

    function loadWhenVisible() {
      if (!window.IntersectionObserver) {
        reload();
        return;
      }
      visibility = new IntersectionObserver(entries => {
        const visible = entries.some(({ isIntersecting, intersectionRect }) =>
          isIntersecting && intersectionRect.width > 0 && intersectionRect.height > 0);
        if (!visible || !visibility) return;
        visibility.disconnect();
        visibility = null;
        reload();
      });
      visibility.observe(surface.value);
    }

    function syncState(force = false) {
      const raw = editor.read();
      if (raw === lastRaw && !force) return;
      const pose = readState(raw)?.pose;
      summary.value = poseSummary(pose);
      if (raw !== lastRaw) {
        lastRaw = raw;
        draft = null;
        if (referenceRequest) syncReference(true);
        if (modelRequest) syncModel(true);
        finishCapture("工作流已更新，请重新运行。");
        if (upload) {
          stopUpload();
          post({ type: "eagle-pose:error", message: "工作流已更新，请重新应用当前姿势。" });
        }
      }
      if (status.value === "ready") post({ type: "eagle-pose:init", pose: draft || pose });
    }

    async function apply({ pose, images }) {
      if (upload) return;
      if (!isPose(pose) || !Object.keys(outputs).every(mode =>
        images?.[mode] instanceof Blob && images[mode].type === "image/png" && images[mode].size > 0)) {
        const message = "姿势或输出图不完整，请重新应用。";
        finishCapture(message);
        post({ type: "eagle-pose:error", message });
        return;
      }
      const request = new AbortController();
      upload = request;
      saving.value = true;
      try {
        const assets = await Promise.all(Object.entries(outputs).map(async ([mode, name]) =>
          [mode, await uploadOutput(images[mode], name, request.signal)]));
        if (upload !== request || request.signal.aborted) return;
        const previous = lastRaw;
        const value = JSON.stringify({ pose, assets: Object.fromEntries(assets) });
        lastRaw = value;
        try {
          if (!editor.write(value)) throw new Error("无法写入工作流。");
        } catch (error) {
          lastRaw = previous;
          throw error;
        }
        draft = null;
        summary.value = poseSummary(pose);
        post({ type: "eagle-pose:saved" });
        finishCapture(null, value);
      } catch (error) {
        if (upload === request) {
          request.abort();
          const message = error.message || "无法保存姿势输出。";
          finishCapture(message);
          post({ type: "eagle-pose:error", message });
        }
      } finally {
        if (upload === request) {
          upload = null;
          saving.value = false;
        }
      }
    }

    function receive(event) {
      if (event.origin !== url.origin || event.source !== frame.value?.contentWindow) return;
      if (event.data?.type === "eagle-pose:ready") {
        clearTimeout(timeout);
        stopUpload();
        stopReference();
        stopModel();
        focusView(false);
        status.value = "ready";
        syncState(true);
        syncReference();
        syncModel();
        requestCapture();
      } else if (status.value === "ready" && event.data?.type === "eagle-pose:apply") {
        void apply(event.data);
      } else if (status.value === "ready" && event.data?.type === "eagle-pose:capture-error") {
        finishCapture(event.data.message || "无法生成姿势输出，请重新运行。");
      } else if (status.value === "ready" && event.data?.type === "eagle-pose:read-reference") {
        void readReference(event.data.id);
      } else if (event.data?.type === "eagle-pose:cancel-reference" && referenceRequest?.id === event.data.id) {
        stopReference();
      } else if (status.value === "ready" && event.data?.type === "eagle-pose:read-model") {
        void readModel(event.data.id);
      } else if (status.value === "ready" && event.data?.type === "eagle-pose:focus" && typeof event.data.active === "boolean") {
        focusView(event.data.active);
      }
    }

    function receiveDraft(event) {
      if (status.value === "ready" && isPose(event.detail)) draft = event.detail;
    }

    onMounted(() => {
      window.addEventListener("message", receive);
      frame.value.addEventListener("eagle-pose:draft", receiveDraft);
      editor.sync = syncState;
      editor.syncReference = syncReference;
      editor.syncModel = syncModel;
      editor.prepareExecution = prepareExecution;
      unbindTheme = bindEagleVueFrameTheme(surface.value, frame.value);
      syncState();
      loadWhenVisible();
    });

    onBeforeUnmount(() => {
      window.removeEventListener("message", receive);
      frame.value?.removeEventListener("eagle-pose:draft", receiveDraft);
      focusView(false);
      stopUpload();
      stopReference();
      stopModel();
      unbindTheme?.();
      visibility?.disconnect();
      visibility = null;
      clearTimeout(timeout);
      finishCapture("工作台已关闭，请重新运行。");
      editor.sync = null;
      editor.syncReference = null;
      editor.syncModel = null;
      editor.prepareExecution = null;
    });

    return () => h("section", { ref: surface, class: "eagle-pose-node-root", "aria-label": "Eagle 姿势工作台" }, [
      h("div", { class: "eagle-pose-node-body" }, [
        h("iframe", { ref: frame, title: "Eagle 姿势工作台", allow: "clipboard-write" }),
        status.value !== "ready" && h("div", { class: "eagle-pose-node-message", role: "status" }, [
          status.value === "failed" ? "姿势工作台加载失败" : "正在加载姿势工作台…",
          status.value === "failed" && h("button", { type: "button", onClick: reload }, "重试"),
        ]),
      ]),
      h("footer", { class: "eagle-pose-node-status", "aria-live": "polite" }, saving.value ? "正在保存姿势输出…" : summary.value),
    ]);
  },
});

app.registerExtension({
  name: "EagleSuite.PoseStudio",
  setup() {
    const graphToPrompt = app.graphToPrompt;
    // A preview serializes upstream dependencies without consuming main-queue capture requests.
    serializePreviewPrompt = graphToPrompt.bind(app);
    app.graphToPrompt = async function (...args) {
      const editors = [...pendingQueueCaptures];
      pendingQueueCaptures.clear();
      // Some extensions restore widget values or build the prompt twice.
      // Apply the pose before any widget serializer reads it.
      if (editors.length) await Promise.all(editors.map(editor => editor.prepareExecution?.()));
      return graphToPrompt.apply(this, args);
    };
  },
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE) return;
    const definition = (nodeData.input || nodeData.inputs)?.required?.[STATE_INPUT];
    if (Array.isArray(definition)) definition[1] = { ...definition[1], ...HIDDEN_STATE };

    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function (...args) {
      const result = created?.apply(this, args);
      if (sessions.has(this)) return result;
      hideStateWidget(this);
      ensureInputPorts(this);
      installStyle();
      const element = document.createElement("div");
      element.style.cssText = "display:block;width:100%;height:100%;min-width:0;min-height:0;contain:size;overflow:hidden;";
      const widget = this.addDOMWidget("pose_studio_ui_" + (++nextWidgetId), "div", element, {
        serialize: false, hideInPanel: true,
        getMinHeight: () => MIN_VIEWPORT_HEIGHT,
        getMaxHeight: () => MAX_VIEWPORT_HEIGHT,
      });
      widget.width = undefined;
      ensureEditorSize(this);

      const editor = {
        read: () => stateWidget(this)?.value,
        hasOutput: () => this.outputs?.some(output => output.links?.length),
        hasReference: () => hasConnectedPoseImage(this),
        readReference: signal => readConnectedPoseImage(this, signal, serializePreviewPrompt),
        hasModel: () => hasConnectedPoseModel(this),
        readModel: signal => readConnectedPoseModel(this, signal, serializePreviewPrompt),
        write: value => {
          const input = stateWidget(this);
          if (!input) return false;
          if (input.value !== value) {
            this.graph?.beforeChange?.();
            input.value = value;
            this.graph?.afterChange?.();
            this.setDirtyCanvas?.(true, true);
          }
          return true;
        },
        sync: null,
        syncReference: null,
        syncModel: null,
        prepareExecution: null,
      };
      const preparedWidgets = new WeakSet();
      const installQueuePreparation = () => {
        const input = stateWidget(this);
        if (!input || preparedWidgets.has(input)) return;
        preparedWidgets.add(input);
        const beforeQueued = input.beforeQueued;
        input.beforeQueued = (...args) => {
          const result = beforeQueued?.apply(input, args);
          const { NEVER = 2, BYPASS = 4 } = window.LiteGraph ?? {};
          if (this.mode !== NEVER && this.mode !== BYPASS) pendingQueueCaptures.add(editor);
          return result;
        };
      };
      installQueuePreparation();
      const vue = createApp(PoseStudioApp, { editor });
      sessions.set(this, { vue, editor });
      const restoreUi = this._eagleRestoreUiState;
      this._eagleRestoreUiState = (...args) => {
        restoreUi?.apply(this, args);
        hideStateWidget(this);
        installQueuePreparation();
        ensureInputPorts(this);
        ensureEditorSize(this);
        editor.sync?.();
        editor.syncReference?.();
        editor.syncModel?.(true);
      };
      vue.mount(element);
      return result;
    };

    const configure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (...args) {
      const result = configure?.apply(this, args);
      const retired = this.outputs?.[LIGHTING_SLOT];
      if (this.outputs?.length === LIGHTING_SLOT + 1 && retired?.name === "结构线稿" && retired.type === "IMAGE") {
        this.removeOutput?.(LIGHTING_SLOT);
      }
      // Keep existing output links and stop at any foreign slot or older backend.
      for (const [index, name] of addedJsonOutputs.entries()) {
        const slot = LIGHTING_SLOT + index;
        if (nodeData.output_name?.[slot] !== name || nodeData.output?.[slot] !== "STRING") break;
        if (this.outputs?.length === slot) this.addOutput?.(name, "STRING");
        else if (this.outputs?.[slot]?.name !== name || this.outputs[slot].type !== "STRING") break;
      }
      this._eagleRestoreUiState?.();
      return result;
    };

    const removed = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function (...args) {
      const session = sessions.get(this);
      pendingQueueCaptures.delete(session?.editor);
      session?.vue.unmount();
      sessions.delete(this);
      this._eagleRestoreUiState = null;
      return removed?.apply(this, args);
    };

    const connectionsChange = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function (type, slot, ...args) {
      const result = connectionsChange?.call(this, type, slot, ...args);
      if (type === (window.LiteGraph?.INPUT ?? 1)) {
        const name = this.inputs?.[slot]?.name;
        const editor = sessions.get(this)?.editor;
        if (name === POSE_REFERENCE_INPUT) editor?.syncReference?.(true);
        if (name === POSE_MODEL_INPUT) editor?.syncModel?.(true);
      }
      return result;
    };
  },
});
