import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { createApp, defineComponent, h, onBeforeUnmount, onMounted, ref } from "../lib/vue.esm-browser.js";
import "./eagle_vue_theme.js";

const NODE = "EagleMossLayoutDirector";
const DISPLAY_NAME = "🦅 MOSS Layout Design";
const PREVIOUS_DISPLAY_NAMES = new Set(["MOSS Layout Design", "🦅 MOSS 布局导演"]);
const STATE_INPUT = "layout_state";
const REFERENCE_INPUT = "reference_images";
const ASSIST_NODE = "EagleMossPromptAssist";
const VIEW_TYPES = new Set(["input", "output", "temp"]);
const DEFAULT_NODE_SIZE = [1040, 830];
const MIN_NODE_SIZE = [760, 555];
const MIN_VIEWPORT_HEIGHT = 375;
const MAX_VIEWPORT_HEIGHT = 4096;
const LOAD_TIMEOUT = 15000;
const PREPARE_TIMEOUT = 120000;
const ASSIST_TIMEOUT = 240000;
const HIDDEN_STATE = { hidden: true, vueNode: "never", hideInPanel: true };
const DRAFT_PREFIX = "EagleSuite.MossLayoutDirector.draft.v1:";
const sessions = new WeakMap();
const referenceCache = new WeakMap();
const activeEditors = new Set();
let nextWidgetId = 0;
let compactOutputSlots = null;
let graphLoading = false;

function migrateOutputs(graph) {
  // The first seven ports existed before the two JSON formats were added.
  const remap = [6, 0, 1, 2, 3, 4, 5, 5, 6];
  const migrated = new Set();
  for (const node of graph.nodes || []) {
    if (node.type !== NODE) continue;
    const old = node.outputs;
    if ([7, 9].includes(old?.length) && old[0]?.type === "STRING" && old[1]?.type === "IMAGE") {
      node.outputs = [1, 2, 3, 4, 5, 7, 8].map((previous, index) => {
        const slot = old[previous] || { name: index === 5 ? "通用 JSON" : "MOSS JSON", type: "STRING" };
        const links = old.flatMap((source, i) => remap[i] === index ? source?.links || [] : []);
        return { ...slot, slot_index: index, links: links.length ? [...new Set(links)] : null };
      });
      migrated.add(String(node.id));
    }
    if (node.outputs?.[0]?.type === "IMAGE" && node.outputs.length >= 7) {
      for (const output of compactOutputSlots.slice(node.outputs.length)) node.outputs.push({ ...output });
    }
  }
  if (migrated.size) {
    for (const link of [...(graph.links || []), ...(graph.floatingLinks || [])]) {
      if (Array.isArray(link)) {
        if (migrated.has(String(link[1])) && remap[link[2]] !== undefined) link[2] = remap[link[2]];
      } else if (link && migrated.has(String(link.origin_id)) && remap[link.origin_slot] !== undefined) {
        link.origin_slot = remap[link.origin_slot];
      }
    }
  }
  for (const subgraph of graph.definitions?.subgraphs || []) migrateOutputs(subgraph);
}

function stateWidget(node) {
  return node.widgets?.find(widget => widget.name === STATE_INPUT);
}

function promptLink(value) {
  return Array.isArray(value) && value.length === 2 &&
    ["string", "number"].includes(typeof value[0]) && Number.isInteger(value[1]);
}

async function runPromptAssist(node, request, signal) {
  if (node.inputs?.find(input => input.name === "api_config")?.link == null) {
    throw new Error("请先将 Eagle API 配置加载器连接到 api_config 输入。");
  }
  const { output } = await app.graphToPrompt();
  if (signal.aborted) throw signal.reason;
  const candidates = Object.entries(output).filter(([id, entry]) => entry.class_type === NODE &&
    (node.graph === (app.rootGraph || app.graph) ? id === String(node.id) : id.endsWith(`:${node.id}`)));
  if (candidates.length !== 1) throw new Error("找不到当前布局节点在工作流里的执行连接，请检查节点是否启用。");
  const [, { inputs }] = candidates[0];
  if (!promptLink(inputs.api_config)) throw new Error("api_config 连线未生效，请检查上游节点是否启用。");
  const assistInputs = {
    api_config: inputs.api_config,
    layout_state: JSON.stringify(request.state),
    request: request.request,
    scene_mode: request.scene_mode,
    language: request.language,
    fill_policy: request.fill_policy,
    use_reference: request.use_reference === true,
  };
  if (assistInputs.use_reference && promptLink(inputs.reference_images)) {
    assistInputs.reference_images = inputs.reference_images;
  }

  // Submit only the assistant and its actual dependencies, never model sampling outputs.
  const dependencies = new Map();
  function include(link) {
    const id = String(link[0]);
    if (dependencies.has(id)) return;
    const upstream = output[id];
    if (!upstream?.inputs) throw new Error("补全所需的上游节点未启用。");
    dependencies.set(id, upstream);
    for (const value of Object.values(upstream.inputs)) {
      if (promptLink(value)) include(value);
    }
  }
  include(assistInputs.api_config);
  if (assistInputs.reference_images) include(assistInputs.reference_images);
  const target = "eagle-moss-assist";
  dependencies.set(target, { class_type: ASSIST_NODE, inputs: assistInputs });
  const response = await api.fetchApi("/prompt", {
    method: "POST", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: Object.fromEntries(dependencies), partial_execution_targets: [target] }),
  });
  if (!response.ok) throw new Error("补全任务提交失败，请刷新页面并检查模型与参考图连线。");
  const { prompt_id: promptId } = await response.json();
  if (typeof promptId !== "string" || !promptId) throw new Error("没有收到补全任务编号。");

  const deadline = Date.now() + ASSIST_TIMEOUT;
  while (!signal.aborted && Date.now() < deadline) {
    const history = await api.fetchApi(`/history/${encodeURIComponent(promptId)}`, { signal, cache: "no-store" });
    if (!history.ok) throw new Error("无法读取补全任务状态，请检查 ComfyUI 连接。");
    const entry = (await history.json())[promptId];
    if (entry) {
      const suggestion = entry.outputs?.[target]?.eagle_moss_prompt_assist?.[0];
      if (suggestion?.error) throw new Error(suggestion.error);
      if (suggestion) return suggestion;
      throw new Error("补全任务未返回草稿，请检查 API 配置、图像连线和 ComfyUI 运行记录。");
    }
    await new Promise(resolve => setTimeout(resolve, 700));
  }
  throw signal.reason || new Error("等待模型补全超时，请检查队列和 API 状态。");
}

function referenceConnection(node) {
  const graph = node.graph;
  const path = [];
  let linkId = node.inputs?.find(input => input.name === REFERENCE_INPUT)?.link;
  while (linkId != null && !path.includes(linkId)) {
    const link = graph?.getLink?.(linkId) ?? graph?.links?.get?.(linkId) ?? graph?.links?.[linkId];
    const source = link && graph?.getNodeById?.(link.origin_id);
    if (!source) return null;
    path.push(linkId);
    const type = source.comfyClass || source.type;
    const slot = link.origin_slot;
    if (type !== "Reroute" || slot !== 0 || source.inputs?.length !== 1 || source.outputs?.length !== 1) {
      return { source, sourceId: String(link.origin_id), slot, type, path };
    }
    linkId = source.inputs[0].link;
  }
  return null;
}

function viewReference(filename, type, subfolder = "") {
  if (typeof filename !== "string" || typeof subfolder !== "string" || !VIEW_TYPES.has(type)) return null;
  const assetHash = !subfolder && /^blake3:[a-f0-9]{64}$/i.test(filename);
  const validPart = part => part && part !== "." && part !== ".." && !/[\\/:\x00-\x1f\x7f]/.test(part);
  const folder = subfolder.replaceAll("\\", "/");
  if ((!assetHash && (!validPart(filename) || filename.includes(".."))) ||
      (folder && !folder.split("/").every(validPart))) return null;
  const params = new URLSearchParams({ filename, type, subfolder: folder });
  const url = new URL(api.apiURL("/view?" + params), window.location.href);
  return url.origin === window.location.origin ? { url: url.href, name: filename } : null;
}

function selectedLoadImage(node) {
  const selected = node.widgets?.find(widget => widget.name === "image")?.value;
  if (typeof selected !== "string") return null;
  const annotation = selected.match(/ \[(input|output|temp)\]$/);
  const path = (annotation ? selected.slice(0, annotation.index) : selected).replaceAll("\\", "/").split("/");
  const filename = path.pop();
  if (path[0] === "") return null;
  return viewReference(filename, annotation?.[1] || "input", path.join("/"));
}

function rememberReferenceImages(node, data) {
  const connection = referenceConnection(node);
  if (!connection) {
    referenceCache.delete(node);
    return;
  }
  const provenance = data?.eagle_moss_reference_source?.[0];
  if (connection.sourceId !== provenance?.[0] || connection.slot !== provenance?.[1]) return;
  const entries = data?.eagle_moss_references;
  const images = Array.isArray(entries)
    ? entries.map(entry => viewReference(entry?.filename, entry?.type, entry?.subfolder)).filter(Boolean)
    : [];
  if (images.length) referenceCache.set(node, { connection, images });
  else referenceCache.delete(node);
}

function readConnectedReferences(node) {
  const connection = referenceConnection(node);
  const cached = referenceCache.get(node);
  if (!connection) {
    referenceCache.delete(node);
    throw new Error("请先将图像节点连接到参考图输入。");
  }
  if (connection.type === "LoadImage" && connection.slot === 0) {
    referenceCache.delete(node);
    const image = selectedLoadImage(connection.source);
    if (!image) throw new Error("请先在加载图像节点中选择一张可用的图像。");
    return [image];
  }
  if (cached && cached.connection.source === connection.source && cached.connection.slot === connection.slot &&
      cached.connection.path.length === connection.path.length &&
      cached.connection.path.every((id, index) => id === connection.path[index])) {
    return cached.images;
  }
  referenceCache.delete(node);
  throw new Error("请先运行一次工作流，让本节点执行后再提取上游参考图。");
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

function isLayout(state) {
  return Array.isArray(state?.regions) && Array.isArray(state?.backgrounds);
}

function readState(raw) {
  try {
    const state = JSON.parse(raw || "{}");
    return isLayout(state) ? state : null;
  } catch {
    return null;
  }
}

function draftKey(node) {
  const workflow = app.extensionManager?.workflow?.activeWorkflow;
  const graph = node.graph;
  const root = graph?.rootGraph ?? graph;
  if (graphLoading || !workflow?.path || !root || node.id == null || String(node.id) === "-1") return null;
  // Loaded legacy workflows can lack an ID in the file. Their runtime graph ID is regenerated on reload.
  const workflowId = workflow.initialState ? workflow.initialState.id ?? null : root.id ?? null;
  const scope = graph === root ? null : graph.id;
  return DRAFT_PREFIX + JSON.stringify([api.user ?? "", workflow.path, workflowId, scope, String(node.id)]);
}

function loadDraft(key, baseline) {
  if (!key) return null;
  try {
    const saved = JSON.parse(window.localStorage.getItem(key));
    return saved?.baseline === baseline && isLayout(saved.state) ? saved.state : null;
  } catch {
    return null;
  }
}

function saveDraft(key, baseline, state) {
  if (!key) return;
  try {
    if (state && JSON.stringify(state) !== baseline) {
      window.localStorage.setItem(key, JSON.stringify({ baseline, state }));
    } else if (loadDraft(key, baseline)) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Keep the in-memory draft available when browser storage is disabled or full.
  }
}

function finishGraphLoad() {
  graphLoading = false;
  for (const editor of activeEditors) editor.sync?.();
}

function ensureEditorSize(node) {
  const size = node.size || [];
  const next = DEFAULT_NODE_SIZE.map((value, index) =>
    Number(size[index]) >= MIN_NODE_SIZE[index] ? Number(size[index]) : value);
  if (next.some((value, index) => value !== size[index])) node.setSize?.(next);
}

function installStyle() {
  if (document.getElementById("eagle-moss-node-style")) return;
  const css = document.createElement("style");
  css.id = "eagle-moss-node-style";
  css.textContent = `
    .eagle-moss-node-root {
      --moss-panel: var(--eagle-vue-panel, var(--comfy-menu-bg, #15171d));
      --moss-border: var(--eagle-vue-border, var(--border-color, #303441));
      --moss-text: var(--eagle-vue-text, var(--fg-color, #e4e7ee));
      --moss-muted: var(--eagle-vue-muted, var(--descrip-text, #9299aa));
      height: 100%; display: grid; grid-template-rows: minmax(0, 1fr) 26px;
      box-sizing: border-box; border: 1px solid var(--moss-border); border-radius: 6px;
      overflow: hidden; color: var(--moss-text); background: var(--moss-panel);
      font: 12px/1.4 system-ui, sans-serif;
    }
    .eagle-moss-node-body { position: relative; min-width: 0; min-height: 0; }
    .eagle-moss-node-body iframe { display: block; width: 100%; height: 100%; border: 0; }
    .eagle-moss-node-status {
      display: flex; align-items: center; padding: 0 12px; color: var(--moss-muted);
      border-top: 1px solid var(--moss-border); background: var(--moss-panel);
    }
    .eagle-moss-node-message {
      position: absolute; inset: 0; display: grid; place-content: center; justify-items: center;
      gap: 10px; padding: 16px; text-align: center; background: var(--moss-panel);
    }
    .eagle-moss-node-message button {
      padding: 5px 10px; color: var(--moss-text); cursor: pointer; font: inherit;
      background: var(--eagle-vue-surface-alt, #20232d); border: 1px solid var(--moss-border); border-radius: 5px;
    }
  `;
  document.head.append(css);
}

const MossLayoutApp = defineComponent({
  name: "MossLayoutApp",
  props: { editor: { type: Object, required: true } },
  setup({ editor }) {
    const frame = ref(null);
    const status = ref("loading");
    const applied = ref(false);
    const url = new URL(api.apiURL("/eagle_moss_layout/studio/index.html?embed=1&host=node"), window.location.href);
    let lastState;
    let lastDraftKey;
    let draft;
    let pendingEdit = false;
    let preparation;
    let nextRequestId = 0;
    let timeout;
    let assistController;

    function reload() {
      status.value = "loading";
      clearTimeout(timeout);
      timeout = setTimeout(() => { status.value = "failed"; }, LOAD_TIMEOUT);
      frame.value.src = url.href;
    }

    function syncState(force = false) {
      const raw = editor.read() || "{}";
      const key = editor.draftKey();
      const state = readState(raw);
      applied.value = Boolean(state);
      const changed = raw !== lastState || key !== lastDraftKey;
      if (!changed && !force) return;
      if (changed) {
        finishPreparation(new Error(`${DISPLAY_NAME}：布局已切换，请重新运行。`));
        draft = loadDraft(key, raw);
        pendingEdit = false;
      }
      lastState = raw;
      lastDraftKey = key;
      if (status.value === "ready") {
        frame.value.contentWindow?.postMessage({ type: "eagle-layout:init", state: draft || state }, url.origin);
      }
    }

    function finishPreparation(error, state) {
      if (!preparation) return;
      const request = preparation;
      preparation = null;
      clearTimeout(request.timer);
      if (error) request.reject(error);
      else request.resolve(JSON.stringify(state));
    }

    function serializeExecution(readAppliedValue) {
      const raw = editor.read() || "{}";
      const key = editor.draftKey();
      if (raw !== lastState || key !== lastDraftKey) syncState();
      if (!pendingEdit && (!draft || JSON.stringify(draft) === raw)) return readAppliedValue();

      const target = frame.value?.isConnected ? frame.value.contentWindow : null;
      if (status.value !== "ready" || !target) {
        const requiresUploads = draft && [draft.original, ...draft.backgrounds].some(row =>
          row?.assetId && !row.hidden && !/^[a-f0-9]{64}$/.test(row.serverAsset));
        if (pendingEdit || requiresUploads) {
          throw new Error(`${DISPLAY_NAME}：请重新打开布局工作台，等待参考图和草稿同步后再运行。`);
        }
        return JSON.stringify(draft);
      }

      if (preparation) return preparation.promise;
      const requestId = ++nextRequestId;
      const promise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          finishPreparation(new Error(`${DISPLAY_NAME}：布局同步超时，请检查工作台中的参考图后重试。`));
        }, PREPARE_TIMEOUT);
        preparation = { requestId, key, raw, resolve, reject, timer };
      });
      preparation.promise = promise;
      try {
        target.postMessage({ type: "eagle-layout:prepare", requestId }, url.origin);
      } catch (error) {
        finishPreparation(error);
      }
      return promise;
    }

    async function receive(event) {
      if (event.origin !== url.origin || event.source !== frame.value?.contentWindow) return;
      if (event.data?.type === "eagle-layout:ready") {
        clearTimeout(timeout);
        status.value = "ready";
        syncState(true);
      } else if (status.value === "ready" && event.data?.type === "eagle-layout:read-references") {
        const { requestId } = event.data;
        if (!Number.isSafeInteger(requestId) && typeof requestId !== "string") return;
        const reply = { type: "eagle-layout:references", requestId };
        try {
          reply.images = editor.readReferences();
        } catch (error) {
          reply.error = error.message;
        }
        event.source.postMessage(reply, url.origin);
      } else if (status.value === "ready" && event.data?.type === "eagle-layout:assist") {
        const request = event.data;
        if (!isLayout(request.state) || typeof request.request !== "string" ||
            (!Number.isSafeInteger(request.requestId) && typeof request.requestId !== "string")) return;
        assistController?.abort();
        const controller = new AbortController();
        assistController = controller;
        const reply = { type: "eagle-layout:assisted", requestId: request.requestId };
        try {
          reply.suggestion = await editor.assist(request, controller.signal);
        } catch (error) {
          reply.error = error.message || "AI 补全失败。";
        } finally {
          if (assistController === controller) assistController = null;
        }
        if (!controller.signal.aborted && event.source === frame.value?.contentWindow) {
          event.source.postMessage(reply, url.origin);
        }
      } else if (event.data?.type === "eagle-layout:prepared" && preparation?.requestId === event.data.requestId) {
        if (preparation.key !== editor.draftKey() || preparation.raw !== (editor.read() || "{}")) {
          finishPreparation(new Error(`${DISPLAY_NAME}：布局已切换，请重新运行。`));
          return;
        }
        if (!isLayout(event.data.state)) {
          finishPreparation(new Error(`${DISPLAY_NAME}：${event.data.error || "未收到有效的布局数据。"}`));
          return;
        }
        if (isLayout(event.data.draft)) {
          draft = event.data.draft;
          saveDraft(editor.draftKey(), editor.read() || "{}", draft);
        }
        finishPreparation(null, event.data.state);
      } else if (status.value === "ready" && event.data?.type === "eagle-layout:apply" && isLayout(event.data.state)) {
        const state = event.data.state;
        const previous = lastState;
        lastState = JSON.stringify(state);
        if (editor.write(lastState)) {
          draft = isLayout(event.data.draft) ? event.data.draft : null;
          pendingEdit = false;
          const key = editor.draftKey();
          saveDraft(key, previous, null);
          saveDraft(key, lastState, draft);
          applied.value = true;
        } else {
          lastState = previous;
        }
      }
    }

    function receiveDraft(event) {
      if (status.value !== "ready" || !isLayout(event.detail)) return;
      pendingEdit = false;
      draft = event.detail;
      saveDraft(editor.draftKey(), editor.read() || "{}", draft);
    }

    function markPendingEdit() {
      if (status.value === "ready") pendingEdit = true;
    }

    onMounted(() => {
      window.addEventListener("message", receive);
      frame.value.addEventListener("eagle-layout:draft", receiveDraft);
      frame.value.addEventListener("eagle-layout:dirty", markPendingEdit);
      editor.sync = syncState;
      editor.serializeExecution = serializeExecution;
      activeEditors.add(editor);
      syncState();
      reload();
    });
    onBeforeUnmount(() => {
      assistController?.abort();
      window.removeEventListener("message", receive);
      frame.value?.removeEventListener("eagle-layout:draft", receiveDraft);
      frame.value?.removeEventListener("eagle-layout:dirty", markPendingEdit);
      clearTimeout(timeout);
      finishPreparation(new Error(`${DISPLAY_NAME}：布局工作台已关闭，请重新运行。`));
      editor.sync = null;
      editor.serializeExecution = null;
      activeEditors.delete(editor);
    });

    return () => h("section", { class: "eagle-moss-node-root", "aria-label": DISPLAY_NAME }, [
      h("div", { class: "eagle-moss-node-body" }, [
        h("iframe", { ref: frame, title: `${DISPLAY_NAME} workbench`, allow: "clipboard-write" }),
        status.value !== "ready" && h("div", { class: "eagle-moss-node-message", role: "status" }, [
          status.value === "failed" ? "布局工作台加载失败" : "正在加载布局工作台…",
          status.value === "failed" && h("button", { type: "button", onClick: reload }, "重试"),
        ]),
      ]),
      h("footer", { class: "eagle-moss-node-status", "aria-live": "polite" }, applied.value ? "布局已应用" : "尚未应用布局"),
    ]);
  },
});

app.registerExtension({
  name: "EagleSuite.MossLayoutDirector",
  beforeLoadGraph() {
    graphLoading = true;
  },
  beforeConfigureGraph(workflow) {
    graphLoading = true;
    if (compactOutputSlots) migrateOutputs(workflow);
  },
  afterLoadGraph: finishGraphLoad,
  onGraphLoadError: finishGraphLoad,
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE) return;
    const appendedNames = ["正面条件", "颜色图", "深度图"];
    compactOutputSlots = nodeData.output?.[0] === "IMAGE" && nodeData.output[6] === "STRING"
      ? nodeData.output.map((type, index) => ({
        name: nodeData.output_name?.[index] || appendedNames[index - 7] || type,
        type, slot_index: index, links: null,
      }))
      : null;
    nodeData.display_name = DISPLAY_NAME;
    nodeType.title = DISPLAY_NAME;
    const definition = (nodeData.input || nodeData.inputs)?.required?.[STATE_INPUT];
    if (Array.isArray(definition)) definition[1] = { ...definition[1], ...HIDDEN_STATE };

    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function (...args) {
      const result = created?.apply(this, args);
      if (sessions.has(this)) return result;
      hideStateWidget(this);
      installStyle();
      const element = document.createElement("div");
      element.style.cssText = "display:block;width:100%;height:100%;min-width:0;min-height:0;contain:size;overflow:hidden;";
      // A new instance needs a new renderer key even if a restored node reuses its graph ID.
      const widget = this.addDOMWidget(`moss_layout_ui_${++nextWidgetId}`, "div", element, {
        serialize: false, hideInPanel: true,
        getMinHeight: () => MIN_VIEWPORT_HEIGHT,
        getMaxHeight: () => MAX_VIEWPORT_HEIGHT,
      });
      widget.width = undefined;
      ensureEditorSize(this);

      const editor = {
        read: () => stateWidget(this)?.value,
        readReferences: () => readConnectedReferences(this),
        assist: (request, signal) => runPromptAssist(this, request, signal),
        draftKey: () => draftKey(this),
        write: (value) => {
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
        serializeExecution: null,
      };
      const preparedWidgets = new WeakSet();
      const installExecutionSerializer = () => {
        const input = stateWidget(this);
        if (!input || preparedWidgets.has(input)) return;
        preparedWidgets.add(input);
        const serializeApplied = input.serializeValue;
        input.serializeValue = (...args) => {
          const readAppliedValue = () => typeof serializeApplied === "function"
            ? serializeApplied.apply(input, args) : input.value;
          return editor.serializeExecution ? editor.serializeExecution(readAppliedValue) : readAppliedValue();
        };
      };
      installExecutionSerializer();
      const vue = createApp(MossLayoutApp, { editor });
      sessions.set(this, vue);
      const restoreUi = this._eagleRestoreUiState;
      this._eagleRestoreUiState = (...args) => {
        restoreUi?.apply(this, args);
        hideStateWidget(this);
        installExecutionSerializer();
        ensureEditorSize(this);
        editor.sync?.();
      };
      vue.mount(element);
      return result;
    };

    const configure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (...args) {
      referenceCache.delete(this);
      const result = configure?.apply(this, args);
      if (PREVIOUS_DISPLAY_NAMES.has(this.title)) this.title = DISPLAY_NAME;
      this._eagleRestoreUiState?.();
      return result;
    };

    const executed = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (data, ...args) {
      const result = executed?.call(this, data, ...args);
      rememberReferenceImages(this, data);
      return result;
    };

    const connectionsChanged = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function (type, index, ...args) {
      const result = connectionsChanged?.call(this, type, index, ...args);
      if (type === (window.LiteGraph?.INPUT ?? 1) && this.inputs?.[index]?.name === REFERENCE_INPUT) {
        referenceCache.delete(this);
      }
      return result;
    };

    const removed = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function (...args) {
      sessions.get(this)?.unmount();
      sessions.delete(this);
      referenceCache.delete(this);
      this._eagleRestoreUiState = null;
      return removed?.apply(this, args);
    };
  },
});
