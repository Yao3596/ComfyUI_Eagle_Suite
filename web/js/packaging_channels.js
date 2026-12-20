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
  // Slot 9 stays wired and identifies stale responses. Its 32-character ID
  // is deliberately excluded from the compact readout.
  for (const index of [7,11,12,13,14,15,16,17,18,19,20,21,22,29]) {
    const value = values[index];
    if (index === 7 || index === 29) {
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

const minWidth = 224;
const defaultWidth = 248;
const minHeight = node => (node.outputs?.length || 0) * (window.LiteGraph?.NODE_SLOT_HEIGHT || 20) + 10;

function constrain(node, size, width = minWidth) {
  size[0] = Math.max(width, size[0]);
  size[1] = Math.max(minHeight(node), size[1]);
}

function fit(node, width) {
  const size = [...node.size];
  constrain(node, size, width);
  if (size[0] !== node.size[0] || size[1] !== node.size[1]) {
    node.setSize(size);
    node.setDirtyCanvas?.(true, true);
  }
}

function configure(node) {
  if (/^(?:🦅\s*)?包装通道(?:\s*\/\s*同机位素材与参数)?$/.test(node.title)) {
    node.title = "🦅 包装通道";
  }
  fit(node);
  schedule(node);
}

function draw(node, ctx, canvas) {
  if (node.flags?.collapsed || node.collapsed) return;
  // Some frontend versions restore saved dimensions after onConfigure and
  // append new output slots afterwards, bypassing onResize. Only repair
  // undersized nodes, outside the canvas paint pass.
  if (node.size[0] < minWidth || node.size[1] < minHeight(node)) {
    const session = sessionFor(node);
    if (!session.fitting) {
      session.fitting = true;
      queueMicrotask(() => {
        session.fitting = false;
        if (sessions.get(node) === session) fit(node);
      });
    }
  }
  const rows = sessions.get(node)?.rows;
  if (!rows?.length || canvas?.low_quality) return;
  const labelFont = canvas?.inner_text_font || node.innerFontStyle || "12px sans-serif";
  const slotHeight = window.LiteGraph?.NODE_SLOT_HEIGHT || 20;
  const fontSize = Math.max(10, Math.min(13, slotHeight - 5, parseFloat(labelFont.match(/([\d.]+)px/)?.[1]) || 12));
  const font = `500 ${fontSize}px Consolas, "Microsoft YaHei UI", monospace`;
  const width = node.renderingSize?.[0] || node.size[0];
  const left = width < 265 ? 10 : 14;
  const point = [0,0];
  ctx.save();
  try {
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
      const available = Math.min(74, end - left);
      if (available < 24) continue;
      ctx.font = font;
      const badge = flag !== undefined;
      const cellWidth = badge ? Math.min(32, available) : available;
      const first = badge || index === 11 || index === 14 || index === 17 || index === 21;
      const last = badge || index === 13 || index === 16 || index === 20 || index === 22;
      ctx.fillStyle = flag ? "rgba(83,205,154,.14)" : badge ? "rgba(170,187,202,.10)" : "rgba(117,177,242,.095)";
      ctx.beginPath();
      ctx.roundRect(left, y - slotHeight / 2 + (first ? 1 : 0), cellWidth,
        slotHeight - Number(first) - Number(last), [first ? 4 : 0, first ? 4 : 0, last ? 4 : 0, last ? 4 : 0]);
      ctx.fill();
      ctx.fillStyle = flag ? "#85e3bc" : badge ? "#c3ccd7" : "#b7dbff";
      ctx.textAlign = badge ? "center" : "right";
      ctx.fillText(text, left + (badge ? cellWidth / 2 : cellWidth - 6), y + 1, cellWidth - 10);
      const lineStart = left + cellWidth + 9;
      if (end - lineStart > 12) {
        ctx.fillStyle = "rgba(164,195,229,.13)";
        ctx.fillRect(lineStart, Math.round(y), end - lineStart, 1);
      }
    }
  } finally {
    ctx.restore();
  }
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
    after("onNodeCreated", node => fit(node, defaultWidth));
    after("onAdded", schedule);
    after("onConfigure", configure);
    after("onResize", constrain);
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
    if ((node.comfyClass || node.type) === CHANNELS) configure(node);
  }
});
