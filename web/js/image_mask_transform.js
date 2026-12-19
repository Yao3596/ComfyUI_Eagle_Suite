// All edits and hit tests use original image pixels. Only the controls use screen pixels.
const HANDLES = ["e", "se", "s", "sw", "w", "nw", "n", "ne"];
const CURSORS = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];
const RAD = Math.PI / 180;
const MAX_SIDE = 1_000_000;

function rotate(x, y, angle) {
  const cos = Math.cos(angle * RAD), sin = Math.sin(angle * RAD);
  return { x: cos * x - sin * y, y: sin * x + cos * y };
}

function direction(handle) {
  return {
    x: Number(handle.includes("e")) - Number(handle.includes("w")),
    y: Number(handle.includes("s")) - Number(handle.includes("n")),
  };
}

function transform(drag, point, snap) {
  const { before, handle, start } = drag;
  const { x, y, width, height, rotation } = before;
  const dx = point.x - start.x, dy = point.y - start.y;
  if (!dx && !dy) return before;
  if (handle === "move") return { x: x + dx, y: y + dy };
  if (handle === "rotate") {
    const cx = x + width / 2, cy = y + height / 2;
    if (point.x === cx && point.y === cy) return null;
    const angle = p => Math.atan2(p.y - cy, p.x - cx) / RAD;
    const degrees = rotation + angle(point) - angle(start);
    const value = snap ? Math.round(degrees / 15) * 15 : degrees;
    return { rotation: ((value % 360 + 540) % 360) - 180 };
  }

  // Project the pointer delta into the layer's axes, then shift the centre
  // back into canvas space. The opposite corner (or edge midpoint) stays put.
  const axis = direction(handle);
  const delta = rotate(dx, dy, -rotation);
  const dw = axis.x * delta.x, dh = axis.y * delta.y;
  let w = Math.min(MAX_SIDE, Math.max(1, width + dw));
  let h = Math.min(MAX_SIDE, Math.max(1, height + dh));
  if (drag.item.ratioLocked) {
    const diagonal = (axis.x * width) ** 2 + (axis.y * height) ** 2;
    const factor = 1 + (dw * width + dh * height) / diagonal;
    const scale = Math.min(MAX_SIDE / Math.max(width, height), Math.max(1 / width, 1 / height, factor));
    w = width * scale;
    h = height * scale;
  }
  const shift = rotate(axis.x * (w - width) / 2, axis.y * (h - height) / 2, rotation);
  return { x: x + (width - w) / 2 + shift.x, y: y + (height - h) / 2 + shift.y, width: w, height: h };
}

function createBox(planes) {
  if (!document.getElementById("eime-layer-transform-style")) {
    const style = document.createElement("style");
    style.id = "eime-layer-transform-style";
    style.textContent = `
      .eime-stage.eime-transform-mode {cursor:default}
      .eime-stage.eime-transform-mode .eime-cursor {display:none}
      .eime-layer-transform {position:absolute;z-index:4;outline:var(--outline-size,1px) solid #99ccff;
        box-shadow:inset 0 0 0 1px #10223899;pointer-events:auto;cursor:move}
      .eime-layer-transform[hidden]{display:none}
      .eime-layer-transform[data-locked]{outline:1px dashed #a8b6c9;cursor:not-allowed}
      .eime-layer-transform[data-locked] i{display:none}
      .eime-layer-transform i {display:grid;place-items:center;box-sizing:border-box;position:absolute;
        width:15px;height:15px;transform:translate(-50%,-50%) scale(var(--grip-scale));touch-action:none}
      .eime-layer-transform i::after {content:"";width:8px;height:8px;background:#d2eaff;
        border:1px solid #26466e;border-radius:2px}
      .eime-layer-transform i:hover::after {background:#60b5ff}
      .eime-layer-transform [data-handle="rotate"] {width:20px;height:20px;left:50%;top:0;
        margin-top:var(--grip-gap);border:1px solid #b4d8ff;background:#234570;cursor:grab;
        border-radius:50%;color:#fff;font:16px/1 system-ui}
      .eime-layer-transform [data-handle="rotate"]::after {display:none}
      .eime-layer-transform [data-handle="rotate"]::before {content:"";position:absolute;
        top:var(--stem-top);width:1px;height:9px;background:#a7d7ff;pointer-events:none}
      .eime-layer-transform [data-handle="rotate"]:hover {background:#3177bc}
      .eime-layer-transform [data-handle="rotate"]:active {cursor:grabbing}
    `;
    document.head.append(style);
  }
  const box = document.createElement("div");
  box.className = "eime-layer-transform";
  box.setAttribute("aria-hidden", "true");
  const grips = {};
  for (const handle of [...HANDLES, "rotate"]) {
    const grip = document.createElement("i");
    grip.dataset.handle = handle;
    if (handle === "rotate") {
      grip.title = "拖动旋转 · Shift 吸附 15°";
      grip.textContent = "↻";
    } else {
      const axis = direction(handle);
      grip.style.left = `${(1 + axis.x) * 50}%`;
      grip.style.top = `${(1 + axis.y) * 50}%`;
      grip.title = "拖动缩放图层";
    }
    grips[handle] = grip;
    box.append(grip);
  }
  planes.append(box);
  return { box, grips };
}

function centre(node) {
  const r = node.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

export function createLayerTransform(view, api) {
  const { stage, planes, base } = view;
  const { box, grips } = createBox(planes);
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  let drag = null, frame = 0;

  function refresh() {
    const item = api.selected();
    const active = api.active();
    stage.classList.toggle("eime-transform-mode", active);
    if (active && view.cursor) view.cursor.hidden = true;
    box.hidden = !active || !item || item.visible === false || !base.naturalWidth || !base.naturalHeight;
    if (box.hidden) return;
    box.toggleAttribute("data-locked", !!item.locked);
    Object.assign(box.style, {
      left: `${item.x / base.naturalWidth * 100}%`, top: `${item.y / base.naturalHeight * 100}%`,
      width: `${item.width / base.naturalWidth * 100}%`, height: `${item.height / base.naturalHeight * 100}%`,
      transform: `rotate(${item.rotation || 0}deg)`,
    });
    if (item.locked || drag) return;

    // DOM axes already include the host zoom, frame, canvas rotation and mirrors.
    const bounds = stage.getBoundingClientRect();
    const scale = bounds.width / stage.offsetWidth || 1;
    const n = centre(grips.n), s = centre(grips.s), w = centre(grips.w), e = centre(grips.e);
    const dx = e.x - w.x, dy = e.y - w.y;
    const a = Math.round(Math.atan2(dy, dx) / RAD / 45);
    const sign = dx * (s.y - n.y) - dy * (s.x - n.x) < 0 ? -1 : 1;
    HANDLES.forEach((h, i) => { grips[h].style.cursor = CURSORS[(a + i * sign + 12) % 4]; });
    box.style.setProperty("--grip-scale", String(1 / scale));
    box.style.setProperty("--outline-size", `${Math.max(1, Math.round(1 / scale))}px`);
    const height = Math.hypot(n.x - s.x, n.y - s.y) || 1;
    const clips = [bounds];
    if (view.frame && !view.frame.hidden) clips.push(view.frame.getBoundingClientRect());
    const fits = gap => {
      const x = n.x + (s.x - n.x) * gap / height, y = n.y + (s.y - n.y) * gap / height;
      return clips.every(r => x >= r.left + 11 && x <= r.right - 11 && y >= r.top + 11 && y <= r.bottom - 11);
    };
    // If the top edge is clipped, keep the grip inside. On short layers the
    // inset would overlap the centre, so prefer the space below instead.
    const gaps = height < 80 ? [-25, height + 25, 25] : [-25, 25, height + 25, height - 25];
    const gap = gaps.find(fits) ?? 25;
    box.style.setProperty("--grip-gap", `${gap / scale}px`);
    box.style.setProperty("--stem-top", gap < 0 || gap === height - 25 ? "100%" : "-9px");
  }

  function pick(p) {
    const hits = item => {
      if (!item || item.visible === false) return false;
      const local = rotate(p.x - item.x - item.width / 2, p.y - item.y - item.height / 2, -item.rotation || 0);
      const u = local.x / item.width + .5, v = local.y / item.height + .5;
      return u >= 0 && u < 1 && v >= 0 && v < 1 && (!api.hit || api.hit(item, u, v));
    };
    const selected = api.selected();
    if (hits(selected)) return selected;
    return api.items().findLast(item => item !== selected && hits(item)) ?? null;
  }

  function consume(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function down(event) {
    if (event.button !== 0 || !api.active()) return;
    consume(event);
    if (drag) return;
    stage.focus({ preventScroll: true });
    const start = api.point(event);
    const handle = box.contains(event.target) ? event.target.dataset.handle : null;
    const item = handle ? api.selected() : pick(start);
    if (item !== api.selected()) api.select(item);
    refresh();
    if (!item || item.locked || !api.active()) return;
    const { x, y, width, height, rotation = 0 } = item;
    stage.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, item, handle: handle || "move", start, before: { x, y, width, height, rotation } };
  }

  function apply(event) {
    const patch = transform(drag, api.point(event), event.shiftKey);
    if (patch && Object.keys(patch).some(key => patch[key] !== drag.item[key])) {
      api.change(drag.item, patch);
      refresh();
    }
  }

  function move(event) {
    if (drag?.id !== event.pointerId) return;
    consume(event);
    drag.latest = event;
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      if (drag) apply(drag.latest);
    });
  }

  function finish(commit) {
    if (!drag) return;
    cancelAnimationFrame(frame);
    frame = 0;
    const { id, item, before } = drag;
    drag = null;
    if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    if (Object.keys(before).some(key => item[key] !== before[key])) {
      if (commit) api.commit(item, before);
      else api.change(item, before);
    }
    refresh();
  }

  function end(event) {
    if (drag?.id !== event.pointerId) return;
    consume(event);
    if (event.type === "pointerup") apply(event);
    finish(event.type === "pointerup");
  }

  const cancel = () => finish(false);
  stage.addEventListener("pointerenter", refresh, { signal: listeners.signal });
  stage.addEventListener("pointerdown", down, options);
  stage.addEventListener("pointermove", move, options);
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) stage.addEventListener(type, end, options);
  stage.addEventListener("keydown", event => {
    if (event.key === "Escape" && drag) { consume(event); cancel(); }
  }, options);
  window.addEventListener("blur", cancel, options);
  refresh();
  return {
    refresh, cancel,
    get dragging() { return !!drag; },
    dispose() {
      cancel();
      listeners.abort();
      stage.classList.remove("eime-transform-mode");
      box.remove();
    },
  };
}
