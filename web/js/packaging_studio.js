import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { createApp, h, ref, onMounted, onBeforeUnmount, Teleport } from "../lib/vue.esm-browser.js";
import { installHiddenWidgetInputCleanup } from "./hidden_widget_inputs.js";
import "./eagle_vue_theme.js";

const ROOT = "/eagle_packaging";
const hidden = { hidden: true, vueNode: "never", hideInPanel: true };
const sessions = new WeakMap();
const labels = { product: "产品", mask: "遮罩", depth: "深度", clay: "白模", stage: "展台" };
let nextId = 0;

async function request(path, method = "GET", body) {
  const headers = { "X-Eagle-Packaging": "1" };
  if (body) headers["Content-Type"] = "application/zip";
  const response = await api.fetchApi(ROOT + path, { method, body, headers, cache: "no-store" });
  if (response.ok && path === "/editor") return response.text();
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || "连接失败，请使用本机地址打开 ComfyUI（HTTP " + response.status + "）。");
  return data;
}

// Executed only in the opaque-origin sandbox. Use the original P9 renderer
// for every pass. The parent accepts a ZIP only after an explicit Apply.
function attachEditor() {
  globalThis.PackWorkbench.init = ({ el, pack }) => {
    queueMicrotask(() => {
      const show = document.getElementById("showroomTab");
      const dialog = el.closest("dialog");
      const legacy = el.querySelector(".dc-transfer");
      if (legacy) legacy.hidden = true;
      const help = el.querySelector("#dcHelp");
      if (help) help.textContent = "调好镜头后，点击右上角「应用到节点」。要保留可编辑的工程，请用「分享场景」保存。";
      if (!dialog.open) show.click();
      el.open = true;
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = async ({ data }) => {
        try {
          if (!dialog.open) throw Error("请先点击「展示」，确认画面后再应用。");
          const zip = await pack(data.stage);
          port1.postMessage({ zip, requestId: data.requestId });
        } catch (error) {
          port1.postMessage({ error: String(error.message), requestId: data.requestId });
        }
      };
      parent.postMessage("eagle-pack-ready", "*", [port2]);
    });
  };
}

function instrument(html) {
  const hook = /globalThis\.PackWorkbench\s*=\s*\{\s*init\s*\}\s*;/;
  if (!hook.test(html) || !html.includes("<head>")) {
    throw Error("此版本工作台不支持内嵌调机位。可从印前尺发布，再点「读取最新」。");
  }
  const policy = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; worker-src blob:; media-src data: blob:; base-uri 'none'; form-action 'none'";
  return html.replace("<head>", '<head><meta http-equiv="Content-Security-Policy" content="' + policy + '">')
    .replace(hook, match => match + "(" + attachEditor.toString() + ")();");
}

function installStyle() {
  if (document.getElementById("eagle-pack-style")) return;
  const style = document.createElement("style");
  style.id = "eagle-pack-style";
  style.textContent = `
    .eagle-pack-node-root,.eagle-pack-editor {
      --edge:var(--eagle-vue-border,var(--eagle-gallery-border)); --muted:var(--eagle-vue-muted,var(--eagle-gallery-muted));
      --accent:var(--eagle-vue-primary,var(--eagle-gallery-primary)); --tile:var(--eagle-vue-surface-alt,var(--eagle-gallery-surface-alt));
      color:var(--eagle-vue-text,var(--eagle-gallery-text)); background:var(--eagle-vue-panel,var(--eagle-gallery-panel));
      font:13px/1.45 system-ui,sans-serif; color-scheme:dark; box-sizing:border-box; border:1px solid var(--edge); border-radius:10px;
    }
    .eagle-pack-node-root {height:100%; width:100%; display:flex; flex-direction:column; gap:10px; padding:12px; overflow:auto;}
    :is(.eagle-pack-node-root,.eagle-pack-editor) .ep-row {display:flex; gap:8px; align-items:center; flex-wrap:wrap;}
    :is(.eagle-pack-node-root,.eagle-pack-editor) button {font:inherit; font-weight:500; color:inherit; background:var(--tile); cursor:pointer;
      padding:7px 12px; border-radius:6px; border:1px solid var(--edge); white-space:nowrap;}
    :is(.eagle-pack-node-root,.eagle-pack-editor) button:hover:enabled {border-color:var(--accent); filter:brightness(1.12)}
    :is(.eagle-pack-node-root,.eagle-pack-editor) button:disabled {opacity:.52; cursor:default}
    :is(.eagle-pack-node-root,.eagle-pack-editor) button.ep-main {background:var(--accent); color:white; border-color:transparent}
    .eagle-pack-node-root .ep-row button {flex:1 0 auto}
    .eagle-pack-node-root .ep-tabs {gap:3px; padding:3px; background:#0003; border-radius:7px}
    .eagle-pack-node-root .ep-tabs button {padding:5px 8px; background:transparent; border-color:transparent; color:var(--muted)}
    .eagle-pack-node-root .ep-tabs button[aria-pressed=true] {background:var(--tile); color:inherit; border-color:var(--edge)}
    .eagle-pack-node-root .ep-view {display:grid; place-items:center; flex:1; min-height:120px; overflow:hidden; position:relative;
      background:repeating-conic-gradient(#ffffff0b 0 25%, transparent 0 50%) 0 0/20px 20px #101216; border-radius:7px;}
    .eagle-pack-node-root img {width:100%; height:100%; position:absolute; inset:0; object-fit:contain}
    .eagle-pack-node-root .ep-empty {display:grid; justify-items:center; text-align:center; gap:6px; padding:8px; color:var(--muted)}
    .eagle-pack-node-root .ep-empty svg {stroke:var(--accent); stroke-width:1.25; fill:none; width:44px; height:44px}
    .eagle-pack-node-root .ep-empty strong {color:#e3e7ef; font-size:14px}
    .eagle-pack-node-root .ep-meta {font:12px/1.5 ui-monospace,monospace; color:var(--muted); margin-left:auto}
    .eagle-pack-node-root .ep-mode {display:flex; align-items:center; gap:7px}
    .eagle-pack-node-root .ep-mode:before {content:""; width:7px; height:7px; border-radius:50%; background:var(--muted)}
    .eagle-pack-node-root .ep-mode.ok:before {background:#53cfaa}
    .eagle-pack-editor {padding:0; margin:auto; width:calc(100vw - 28px); max-width:none; height:calc(100dvh - 28px); max-height:none; overflow:hidden}
    .eagle-pack-editor[open] {display:flex; flex-direction:column}
    .eagle-pack-editor::backdrop {background:#030815bd}
    .eagle-pack-editor .ep-row {padding:10px 16px; gap:14px}
    .eagle-pack-editor .ep-row strong {font-size:15px}
    .eagle-pack-editor .ep-row span {flex:1; color:var(--muted)}
    .eagle-pack-editor label {display:flex; align-items:center; gap:5px}
    .eagle-pack-editor input {accent-color:var(--accent)}
    .eagle-pack-editor iframe {border:0; display:block; width:100%; min-height:0; flex:1; background:white}
    :is(.eagle-pack-node-root,.eagle-pack-editor) .ep-error {color:#ffb389!important; overflow-wrap:anywhere}
  `;
  document.head.append(style);
}

function panel(node) {
  const widget = () => node.widgets.find(w => w.name === "shot_id");
  const current = () => widget()?.value || "";
  const mode = ref(""), shot = ref(null), role = ref("product"), online = ref(false);
  const dialog = ref(null), frame = ref(null), stage = ref(true), ready = ref(false);
  const busy = ref(""), error = ref("");
  let channel, pending, timer, disposed = false, revision = 0, captureId = 0;
  function select(info, pinned) {
    shot.value = info;
    mode.value = pinned;
    if (!info?.files[role.value]) role.value = "product";
  }
  function apply(info, pinned) {
    if (disposed) return;
    if (current() !== pinned) {
      node.graph?.beforeChange?.();
      widget().value = pinned;
      node.graph?.afterChange?.();
      node.setDirtyCanvas?.(true, true);
    }
    select(info, pinned);
  }
  async function sync() {
    const id = current(), token = ++revision;
    error.value = "";
    if (mode.value !== id) select(null, id);
    try {
      const data = await request("/status" + (id ? "?id=" + encodeURIComponent(id) : ""));
      if (token !== revision) return;
      if (!id) online.value = true;
      select(data.shot, id);
    } catch (e) {
      if (token !== revision) return;
      online.value = false;
      select(null, id);
      error.value = e.message;
    }
  }
  async function run(label, fn) {
    if (busy.value) return;
    revision++;
    busy.value = label;
    error.value = "";
    try { await fn(); }
    catch (e) { error.value = e.message; }
    finally { busy.value = ""; }
  }
  async function connect() {
    const data = await request("/connect", "POST");
    online.value = true;
    return data.shot;
  }
  function onReady(event) {
    if (event.source !== frame.value?.contentWindow || event.origin !== "null"
        || event.data !== "eagle-pack-ready" || !event.ports[0]) return;
    channel?.close();
    channel = event.ports[0];
    ready.value = true;
    clearTimeout(timer);
  }
  async function open() {
    await connect();
    if (disposed) return;
    if (!frame.value.srcdoc) {
      const html = instrument(await request("/editor"));
      if (disposed) return;
      timer = setTimeout(() => { error.value = "未能初始化工作台，请检查浏览器 WebGL 和印前尺版本。"; }, 30000);
      frame.value.srcdoc = html;
    }
    dialog.value.showModal();
  }
  async function publish() {
    const requestId = ++captureId;
    let limit;
    const zip = await new Promise((resolve, reject) => {
      pending = reject;
      limit = setTimeout(() => reject(Error("渲染超时，请降低分辨率后重试。")), 120000);
      channel.onmessage = ({ data }) => {
        if (data?.requestId !== requestId) return;
        if (data?.zip instanceof Blob && data.zip.size > 0 && data.zip.size <= 322 * 1024 ** 2) resolve(data.zip);
        else reject(Error(data?.error || "无效的素材包，请降低分辨率。"));
      };
      channel.postMessage({ stage: stage.value, requestId });
    }).finally(() => {
      clearTimeout(limit);
      pending = null;
      channel.onmessage = null;
    });
    busy.value = "正在发布机位…";
    const data = await request("/publish", "POST", zip);
    if (disposed) return;
    apply(data.shot, data.shot.id);
    role.value = data.shot.files.stage ? "stage" : "product";
    dialog.value.close();
  }
  function action(key, text, work, primary = false, disabled = false) {
    return h("button", { "data-action": key, type: "button", class: primary ? "ep-main" : "",
      disabled: disabled || !!busy.value, onClick: () => run(text + "…", work) }, text);
  }
  onMounted(() => {
    window.addEventListener("message", onReady);
    sync();
  });
  onBeforeUnmount(() => {
    disposed = true;
    revision++;
    pending?.(Error("已关闭节点。"));
    channel?.close();
    clearTimeout(timer);
    window.removeEventListener("message", onReady);
  });
  const view = () => {
    const info = shot.value;
    const row = (children, extra = "") => h("div", { class: "ep-row " + extra }, children);
    const view = info ? h("img", {
      src: api.apiURL(ROOT + "/preview/" + info.id + "/" + role.value), alt: labels[role.value],
      onError: () => { error.value = "预览已失效，请重新读取最新机位。"; }
    }) : h("div", { class: "ep-empty" }, [
      h("svg", { viewBox: "0 0 40 40" }, [h("path", { d: "M20 3 36 12V29L20 38 4 29V12ZM4 12 20 21 36 12M20 21V38M12 7.5 28 16.5V24" })]),
      h("strong", mode.value ? "找不到固定机位" : "等待包装机位"),
      h("span", "打开 3D 工作台调节镜头，或读取已发布的机位"),
    ]);
    return h("div", { class: "eagle-pack-node-root" }, [
      row([h("span", { class: "ep-mode " + (info || online.value ? "ok" : "") },
        mode.value ? "固定机位" : online.value ? "跟随最新" : "未连接"),
        h("span", { class: "ep-meta", title: info?.id || mode.value },
          info ? info.width + " × " + info.height + "  ·  " + info.id.slice(0, 8) : "印前尺  /  P9")]),
      h("div", { class: "ep-view" }, [view]),
      info && row(Object.entries(labels).filter(([key]) => info.files[key]).map(([key, label]) =>
        h("button", { type: "button", "aria-pressed": role.value === key, onClick: () => { role.value = key; } }, label)), "ep-tabs"),
      (error.value || busy.value) && h("div", { class: error.value ? "ep-error" : "", role: "status" }, error.value || busy.value),
      row([
        action("refresh", online.value || mode.value ? "读取最新" : "连接工作台", async () => {
          const latest = await connect();
          if (!latest && mode.value) throw Error("工作台尚未发布机位，已保留当前固定机位。");
          apply(latest, "");
        }),
        action("pin", mode.value ? "已固定" : "固定机位", async () => {
          const data = await request("/pin/" + info.id, "POST");
          apply(data.shot, data.shot.id);
        }, false, !info || !!mode.value),
      ]),
      action("open", "打开 3D 包装工作台", open, true),
      h(Teleport, { to: "body" }, h("dialog", { class: "eagle-pack-editor", ref: dialog,
        onCancel: e => { if (busy.value) e.preventDefault(); } }, [
        row([h("strong", "包装预览台"),
          h("span", { class: error.value ? "ep-error" : "", role: "status" },
            error.value || busy.value || (ready.value ? "可拖入 .yqcs 场景或 .yqc 产品。应用会更新工作台的最新机位并固定到此节点。" : "正在加载 3D 工作台…")),
          h("label", [h("input", { type: "checkbox", checked: stage.value, disabled: !!busy.value,
            onChange: event => { stage.value = event.target.checked; } }), "包含展台"]),
          action("close", "收起", () => dialog.value.close()),
          action("apply", "应用到节点", publish, true, !ready.value)]),
        h("iframe", { ref: frame, title: "印前尺 3D 包装工作台", allow: "fullscreen",
          sandbox: "allow-scripts allow-forms allow-downloads allow-modals", referrerpolicy: "no-referrer" }),
      ])),
    ]);
  };
  return { view, sync };
}

app.registerExtension({
  name: "Eagle.PackagingStudio",
  beforeRegisterNodeDef(nodeType, data) {
    if (data.name !== "EaglePackagingStudio") return;
    const input = (data.input || data.inputs)?.required?.shot_id;
    if (input) input[1] = { ...input[1], ...hidden };
    installHiddenWidgetInputCleanup(nodeType, ["shot_id"]);
    function hide(node) {
      const field = node.widgets?.find(w => w.name === "shot_id");
      if (!field) return;
      field.type = "hidden";
      field.hidden = true;
      Object.assign(field.options ||= {}, hidden);
      field.computeSize = () => [0, -4];
      if (field.inputEl) field.inputEl.hidden = true;
      node.widgets.splice(0, node.widgets.length, ...node.widgets);
    }
    const proto = nodeType.prototype;
    const created = proto.onNodeCreated, configure = proto.onConfigure, removed = proto.onRemoved;
    proto.onNodeCreated = function (...args) {
      const result = created?.apply(this, args);
      if (sessions.has(this)) return result;
      hide(this);
      installStyle();
      const host = document.createElement("div");
      host.style.cssText = "width:100%; height:100%; min-width:0; min-height:0; contain:size; overflow:hidden;";
      const widget = this.addDOMWidget("packaging_ui_" + ++nextId, "div", host, {
        serialize: false, hideInPanel: true, getMinHeight: () => 290, getMaxHeight: () => 4096,
      });
      widget.width = undefined;
      this.setSize?.([460, 650]);
      const session = {};
      session.vue = createApp({ setup: () => {
        const { view, sync } = panel(this);
        session.sync = sync;
        return view;
      }});
      sessions.set(this, session);
      session.vue.mount(host);
      return result;
    };
    proto.onConfigure = function (...args) {
      const result = configure?.apply(this, args);
      hide(this);
      sessions.get(this)?.sync();
      return result;
    };
    proto.onRemoved = function (...args) {
      sessions.get(this)?.vue.unmount();
      sessions.delete(this);
      return removed?.apply(this, args);
    };
  },
});
