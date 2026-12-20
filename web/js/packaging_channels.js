import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

const CHANNELS = "EaglePackagingChannels";
const CHANGE = "eagle-packaging-shot-change";
const sessions = new WeakMap();
const validId = id => typeof id === "string" && /^[0-9a-f]{32}$/.test(id);

// Never add widgets or change socket labels. These are annotations on the
// original sockets, so links and serialized workflows retain their identity.
function annotations(values) {
  const rows = [];
  if (!values || typeof values !== "object" || Array.isArray(values)) return rows;
  for (const index of [7,9,11,12,13,14,15,16,17,18,19,20,21,22,29]) {
    const value = values[index];
    if (index === 9) {
      if (validId(value)) rows.push({index, text:value});
    } else if (index === 7 || index === 29) {
      if (typeof value === "boolean") rows.push({index, text:value ? "是" : "否", flag:value});
    } else if (Number.isFinite(value)) {
      rows.push({index, text:String(Number(value.toFixed(3)))});
    }
  }
  return rows;
}

function workbench(node) {
  // A normal link, or a chain of virtual reroutes in an older workflow.
  const seen = new Set();
  while (node?.graph && !seen.has(node)) {
    seen.add(node);
    node = node.getInputNode?.(0);
    if (!node) break;
    const type = node.comfyClass || node.type;
    if (type === "EaglePackagingWorkbench" || type === "EaglePackagingStudio") return node;
    if (type !== "Reroute" && !(node.isVirtualNode && node.inputs?.length === 1)) break;
  }
  return null;
}

function pinned(source) {
  const id = source?.widgets?.find(w => w.name === "shot_id")?.value;
  return validId(id) ? id : "";
}

function show(node, session, values) {
  session.rows = annotations(values);
  node.setDirtyCanvas?.(true, false);
}

function sessionFor(node) {
  let session = sessions.get(node);
  if (!session) {
    session = {rows:[], revision:0, changed:event => {
      if (event.detail?.node === workbench(node)) schedule(node);
    }};
    sessions.set(node, session);
    window.addEventListener(CHANGE, session.changed);
  }
  return session;
}

// Resolve restored widgets and links after LiteGraph finishes its mutation.
// Neither drawing nor dragging a node initiates any network request.
function schedule(node) {
  const session = sessionFor(node);
  if (session.queued) return;
  session.queued = true;
  queueMicrotask(async () => {
    session.queued = false;
    if (sessions.get(node) !== session) return;
    const source = workbench(node), id = pinned(source);
    if (session.source === source && session.id === id) return;
    session.source = source;
    session.id = id;
    const revision = ++session.revision;
    show(node, session, null);
    if (!id) return; // Follow-latest values come from the actual execution.
    try {
      const response = await api.fetchApi("/eagle_packaging/values?id=" + id, {
        cache:"no-store", headers:{"X-Eagle-Packaging":"1"}
      });
      if (!response.ok) return;
      const values = await response.json();
      if (sessions.get(node) === session && session.revision === revision &&
          pinned(source) === id && (!values?.[9] || values[9] === id)) show(node, session, values);
    } catch {
      // Older servers and unavailable shots still support normal execution.
    }
  });
}

function executed(node, message) {
  let values = message?.pack_values?.[0];
  if (typeof values === "string") {
    try { values = JSON.parse(values); } catch { return; }
  }
  if (!values) return;
  const source = workbench(node), id = pinned(source);
  if (id && values[9] && values[9] !== id) return;
  const session = sessionFor(node);
  session.source = source;
  session.id = id;
  ++session.revision; // A late preview response must not replace these values.
  show(node, session, values);
}

function draw(node, ctx, canvas) {
  const rows = sessions.get(node)?.rows;
  if (!rows?.length || node.flags?.collapsed || node.collapsed || canvas?.low_quality) return;
  const labelFont = canvas?.inner_text_font || node.innerFontStyle || "12px sans-serif";
  const slotHeight = window.LiteGraph?.NODE_SLOT_HEIGHT || 20;
  const fontSize = Math.max(10, Math.min(13, slotHeight - 5, parseFloat(labelFont.match(/([\d.]+)px/)?.[1]) || 12));
  const font = `500 ${fontSize}px Consolas, "Microsoft YaHei UI", monospace`;
  const width = node.renderingSize?.[0] || node.size[0];
  const left = width < 265 ? 11 : 16;
  const point = [0,0];
  ctx.save();
  try {
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const {index,text,flag} of rows) {
      const slot = node.outputs?.[index];
      if (!slot) continue;
      const pos = node.getConnectionPos(false, index, point);
      const y = pos[1] - node.pos[1];
      if (!Number.isFinite(y) || y < fontSize/2 || y > node.size[1]) continue;
      // LiteGraph paints labels right-aligned, 10 px before each socket.
      // Reserve their actual localized/renamed width before laying out values.
      ctx.font = labelFont;
      const label = slot.label || slot.localized_name || slot.name || "";
      const end = Math.min(width, pos[0] - node.pos[0]) - 10 - ctx.measureText(label).width - 12;
      const available = end - left;
      if (available < 18) continue;
      ctx.font = font;
      let value = text;
      if (index === 9 && ctx.measureText(value).width > available) {
        const n = Math.floor((available - ctx.measureText("…").width) / ctx.measureText("0").width);
        if (n < 3) continue;
        value = text.slice(0, Math.ceil(n/2)) + "…" + text.slice(-Math.floor(n/2));
      }
      const length = ctx.measureText(value).width;
      ctx.fillStyle = flag === true ? "#79dbb1" : flag === false ? "#abb8c6" : "#a4ceff";
      ctx.fillText(value, left, y + 1, available);
      if (available - length > 36) {
        ctx.fillStyle = "rgba(164,195,229,0.13)";
        ctx.fillRect(left + length + 9, Math.round(y), available - length - 9, 1);
      }
    }
  } finally {
    ctx.restore();
  }
}

function fit(node, width = 224) {
  const minHeight = (node.outputs?.length || 0) * (window.LiteGraph?.NODE_SLOT_HEIGHT || 20) + 6;
  const [w,h] = node.size;
  if (w < width || h < minHeight) node.setSize([Math.max(w,width), Math.max(h,minHeight)]);
}

app.registerExtension({
  name:"Eagle.PackagingChannels",
  beforeRegisterNodeDef(nodeType, data) {
    if (data.name !== CHANNELS) return;
    const proto = nodeType.prototype;
    function after(name, fn) {
      const original = proto[name];
      proto[name] = function (...args) {
        const result = original?.apply(this, args);
        fn(this, ...args);
        return result;
      };
    }
    after("onNodeCreated", node => fit(node, 325));
    after("onAdded", schedule);
    after("onConfigure", node => { fit(node); schedule(node); });
    after("onResize", (_, size) => { if (size[0] < 224) size[0] = 224; });
    after("onConnectionsChange", (node, kind, slot) => {
      if (kind === (window.LiteGraph?.INPUT ?? 1) && slot === 0) schedule(node);
    });
    after("onExecuted", executed);
    after("onDrawForeground", draw);
    after("onRemoved", node => {
      const session = sessions.get(node);
      if (session) window.removeEventListener(CHANGE, session.changed);
      sessions.delete(node);
    });
  },
  loadedGraphNode(node) {
    if ((node.comfyClass || node.type) === CHANNELS) schedule(node);
  }
});
