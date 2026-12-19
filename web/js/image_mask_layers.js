import { createOverlayPixels } from "./image_mask_overlay_pixels.js";
import { createLayerTransform } from "./image_mask_transform.js";

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function installStyle() {
  if (document.getElementById("eime-overlay-style")) return;
  const style = document.createElement("style");
  style.id = "eime-overlay-style";
  style.textContent = `
    .eime-panel .eime-workspace{grid-template-columns:39px minmax(0,1fr) clamp(168px,23%,250px)}
    .eime-dialog__host .eime-panel .eime-workspace{grid-template-columns:39px minmax(0,1fr) clamp(210px,21%,290px)}
    .eime-side{display:flex;flex-direction:column;gap:5px;min-height:0;min-width:0}
    .eime-side .eime-properties{flex:1;scrollbar-width:thin}
    .eime-side .eime-properties>*{flex-shrink:0}
    .eime-layer-tabs,.eime-layer-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px}
    .eime-layer-tabs{background:#0e1420;border-radius:6px;padding:3px;border:1px solid #303b4e}
    .eime-layer-tabs button,.eime-layer-panel button{font:inherit;min-height:25px;padding:3px 2px;line-height:1.35}
    .eime-layer-tabs button:not([aria-pressed=true]){border-color:transparent;background:transparent}
    .eime-layer-panel .eime-layer-list{display:flex;flex-direction:column;gap:3px;max-height:160px;overflow:auto;scrollbar-width:thin;overscroll-behavior:contain}
    .eime-layer-row[data-movable]{cursor:grab;touch-action:none;user-select:none}
    .eime-layer-row[data-movable]::before{content:"⠿";color:#99b1cf;font-size:14px}
    .eime-layer-row[data-dragging]{opacity:.55;cursor:grabbing}
    .eime-layer-row[data-drop=before]{box-shadow:inset 0 3px #8bc6ff}
    .eime-layer-row[data-drop=after]{box-shadow:inset 0 -3px #8bc6ff}
    .eime-layer-panel .eime-layer-row{display:flex;gap:4px;align-items:center;padding:4px;text-align:left;min-height:34px;flex-shrink:0}
    .eime-layer-row canvas,.eime-layer-candidates img{width:28px;height:28px;object-fit:contain;border-radius:3px;background:#10151d}
    .eime-layer-row span{min-width:0;flex:1;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
    .eime-layer-row small{font-size:10px}
    .eime-layer-panel input[type=text]{width:100%;min-width:0;padding:5px;border-radius:4px;border:1px solid #44536b;color:inherit;background:#10151d}
    .eime-layer-panel .eime-layer-grid label{display:grid;gap:2px;min-width:0;color:#b2c3dd}
    .eime-layer-panel .eime-layer-grid input{font-size:12px}
    .eime-layer-panel .eime-layer-buttons{display:flex;gap:3px}
    .eime-layer-panel .eime-layer-buttons button{flex:1;white-space:nowrap;font-size:11px}
    .eime-layer-panel .eime-layer-danger{color:#f7babb}
    .eime-layer-panel .eime-layer-tools{position:sticky;top:-7px;padding:5px 0;background:#191f2a;z-index:1}
    .eime-layer-controls{border-top:1px solid #303b4e;padding-top:6px}
    .eime-layer-candidates{display:grid;grid-template-columns:repeat(auto-fill,minmax(60px,1fr));max-height:165px;overflow:auto;gap:4px}
    .eime-layer-candidates label{position:relative;cursor:pointer}
    .eime-layer-candidates input{position:absolute;top:2px;left:2px;margin:0;accent-color:#61a3fa}
    .eime-layer-candidates img{width:100%;height:62px;border:1px solid #3a4456}
    .eime-layer-candidates input:checked+img{border:2px solid #7eb6f9}
    .eime-overlays{position:absolute;inset:0;overflow:hidden;pointer-events:none}
    .eime-bg-field{border-top:1px solid #303b4e;padding-top:6px}
    .eime-bg-field label{white-space:normal}
    @container (max-width:440px){
      .eime-panel .eime-workspace{grid-template-columns:36px minmax(0,1fr);grid-template-rows:minmax(180px,1fr) 190px;flex-basis:380px}
      .eime-side{grid-column:1/-1}
      .eime-side .eime-layer-panel{display:flex}
    }
  `;
  document.head.append(style);
}

async function decode(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

function makeItem(data, image, mask) {
  const pixels = createOverlayPixels(image, mask);
  const item = {
    name: data.name || "图像", image: data.image, mask: data.mask,
    x: data.x, y: data.y, width: data.width, height: data.height,
    rotation: data.rotation || 0, opacity: data.opacity ?? 1,
    inverted: !!data.inverted, visible: data.visible !== false,
    locked: !!data.locked, ratioLocked: data.ratioLocked !== false,
    pixels, sourceWidth: image.naturalWidth, sourceHeight: image.naturalHeight,
  };
  pixels.setInverted(item.inverted);
  const thumb = el("canvas");
  thumb.width = thumb.height = 56;
  const factor = 56 / Math.max(pixels.element.width, pixels.element.height);
  const w = pixels.element.width * factor, h = pixels.element.height * factor;
  thumb.getContext("2d").drawImage(pixels.element, (56-w)/2, (56-h)/2, w, h);
  item.thumb = thumb;
  return item;
}

function fit(view, width, height) {
  const { naturalWidth: w, naturalHeight: h } = view.base;
  const scale = Math.min(w / width, h / height);
  return { x: (w - width*scale)/2, y: (h - height*scale)/2, width: width*scale, height: height*scale, rotation: 0 };
}

function localPoint(item, point) {
  const angle = item.rotation * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const dx = point.x - item.x - item.width/2, dy = point.y - item.y - item.height/2;
  return {
    x: (.5 + (dx*cos + dy*sin) / item.width) * item.sourceWidth,
    y: (.5 + (dy*cos - dx*sin) / item.height) * item.sourceHeight,
  };
}

export function createOverlayPanel(view, api) {
  installStyle();
  const { button, brushSettings, workspace, commands } = api;
  const { base, planes, properties, stage } = view;
  let items = [], selected = null, active = false, tool = "select", generation = 0;
  let loading = null;
  const failed = new Set();
  const stack = el("div", "eime-overlays");
  planes.insertBefore(stack, view.saved.paint);
  const sidebar = el("div", "eime-side");
  const tabs = el("div", "eime-layer-tabs");
  const brushTab = button("笔刷", () => { close(); api.update(); });
  const layerTab = button("图层", () => open());
  tabs.append(brushTab, layerTab);
  const panel = el("aside", "eime-properties eime-layer-panel");
  panel.hidden = true;
  sidebar.append(tabs, properties, panel);
  workspace.append(sidebar);
  const panelTools = el("div", "eime-layer-grid");
  const addButton = button("＋ 加图", () => {
    view.addingLayers = true;
    view.fileInput.click();
  }, "选择一张或多张图片，可直接拖入画布");
  const read = button("读取上游", api.read, "连接「图层图像」后，挑选要导入的图片");
  panelTools.append(addButton, read);
  const batch = el("div", "eime-options");
  batch.hidden = true;
  const list = el("div", "eime-layer-list");
  let sorting = null;
  function cancelSort() {
    if (!sorting) return;
    const { row, marker, id, frame } = sorting;
    sorting = null;
    cancelAnimationFrame(frame);
    row.removeAttribute("data-dragging");
    marker?.removeAttribute("data-drop");
    if (row.hasPointerCapture(id)) row.releasePointerCapture(id);
  }
  function locateDrop() {
    const drag = sorting;
    cancelAnimationFrame(drag.frame);
    const box = list.getBoundingClientRect();
    const edge = Math.min(18, box.height / 5);
    const step = drag.y < box.top + edge ? -5 : drag.y > box.bottom - edge ? 5 : 0;
    const old = list.scrollTop;
    if (step) list.scrollTop += step;
    if (old !== list.scrollTop) drag.frame = requestAnimationFrame(locateDrop);
    // The list is top-first, while compositing and saves are bottom-first.
    const rows = Array.from(list.children);
    const from = rows.indexOf(drag.row);
    rows.splice(from, 1);
    const before = rows.findIndex((row, i) => {
      const rect = row.getBoundingClientRect();
      return drag.y < rect.top + rect.height / 2 + (i < from ? 1 : -1);
    });
    const to = before < 0 ? rows.length : before;
    drag.index = rows.length - to;
    drag.marker?.removeAttribute("data-drop");
    drag.marker = to === from ? null : rows[to] || rows.at(-1);
    if (drag.marker) drag.marker.dataset.drop = rows[to] ? "before" : "after";
  }
  list.addEventListener("pointerdown", e => {
    const row = e.target.closest("[data-movable]");
    if (!row || e.button !== 0 || sorting || !view.surface || api.locked()) return;
    const from = Array.from(list.children).indexOf(row);
    sorting = { row, item:items.at(-1 - from), id:e.pointerId, start:e.clientY, y:e.clientY };
    row.setPointerCapture(e.pointerId);
  });
  list.addEventListener("pointermove", e => {
    if (sorting?.id !== e.pointerId) return;
    sorting.y = e.clientY;
    if (!sorting.marker && Math.abs(sorting.start - sorting.y) < 3 && !sorting.row.hasAttribute("data-dragging")) return;
    sorting.row.dataset.dragging = "";
    locateDrop();
  });
  list.addEventListener("pointerup", e => {
    if (sorting?.id !== e.pointerId) return;
    const { item, index } = sorting;
    cancelSort();
    if (index == null) return;
    moveTo(item, index);
  });
  for (const event of ["lostpointercapture", "pointercancel"]) {
    list.addEventListener(event, e => { if (sorting?.id === e.pointerId) cancelSort(); });
  }
  const empty = el("div", "eime-help", "拖入多张图像，或从上游批次中勾选。底图始终保留。");
  const controls = el("div", "eime-options eime-layer-controls");
  const modes = el("div", "eime-layer-buttons eime-layer-tools");
  const choose = button("选择", () => mode("select"), "V · 移动、缩放、旋转");
  const hide = button("隐藏局部", () => mode("hide"), "B · 隐藏当前层的局部");
  const reveal = button("恢复局部", () => mode("reveal"), "E · 恢复当前层的局部");
  modes.append(choose, hide, reveal);
  const commandsRow = el("div", "eime-layer-buttons");
  const up = button("上移", () => reorder(1));
  const down = button("下移", () => reorder(-1));
  const visible = button("隐藏", () => edit({visible: !selected.visible}));
  const lock = button("锁定", () => edit({locked: !selected.locked}));
  commandsRow.append(up, down, visible, lock);
  const maskActions = el("div", "eime-layer-grid");
  const invert = button("反相蒙版", () => edit({inverted: !selected.inverted}), "交换该层蒙版的保留和隐藏区域");
  const reset = button("适配底图", () => edit(fit(view, selected.sourceWidth, selected.sourceHeight)));
  maskActions.append(invert, reset);
  const help = el("div", "eime-help");
  const name = el("input");
  name.type = "text";
  name.maxLength = 120;
  name.ariaLabel = "图层名称";
  name.addEventListener("change", () => edit({name: name.value.trim() || selected.name}));
  const fields = el("div", "eime-layer-grid");
  const inputs = {};
  for (const [key, text] of [["x","X"],["y","Y"],["width","宽"],["height","高"],["rotation","旋转角度"]]) {
    const label = el("label", "", text + (key === "rotation" ? " °" : ""));
    const input = inputs[key] = el("input");
    input.ariaLabel = "图层" + text;
    input.type = "number";
    input.step = "any";
    const dimension = key === "width" || key === "height";
    input.min = dimension ? 1 : -1000000;
    input.max = 1000000;
    input.addEventListener("change", () => {
      if (!selected || !input.value || !input.validity.valid) { syncFields(); return; }
      const value = input.valueAsNumber;
      const patch = { [key]: value };
      if (selected.ratioLocked && dimension) {
        const other = key === "width" ? "height" : "width";
        patch[other] = Math.min(1e6, Math.max(1, selected[other] * value / selected[key]));
      }
      edit(patch);
    });
    label.append(input);
    fields.append(label);
  }
  const ratio = button("等比缩放", () => edit({ratioLocked: !selected.ratioLocked}));
  fields.append(ratio);
  const opacityRow = el("label", "eime-range", "不透明度");
  const opacity = el("input");
  opacity.type = "range";
  opacity.ariaLabel = "图层不透明度";
  opacity.min = 0;
  opacity.max = 100;
  const opacityText = el("output");
  opacity.addEventListener("input", () => {
    if (!selected) return;
    opacityText.textContent = opacity.value + "%";
    selected.pixels.element.style.opacity = String(opacity.value / 100);
  });
  opacity.addEventListener("change", () => edit({opacity: opacity.value / 100}));
  opacityRow.append(opacity, opacityText);
  const remove = button("删除图层", () => {
    const next = items.filter(item => item !== selected);
    replace(next, next[Math.min(items.indexOf(selected), next.length-1)]);
  });
  remove.className = "eime-layer-danger";
  const brushHost = el("div", "eime-options");
  controls.append(commandsRow, modes, maskActions, help, brushHost, opacityRow, name, fields, remove);
  panel.append(panelTools, batch, empty, list, controls);

  // Background settings live outside the layer stack. They don't modify the input file.
  const background = el("div", "eime-options eime-bg-field");
  const bgLabel = el("label", "eime-inline-label", "PNG 底色");
  const bgColor = el("input");
  bgColor.type = "color";
  bgColor.ariaLabel = "PNG 背景颜色";
  const alphaLabel = el("label", "", "透明区转遮罩");
  const alpha = el("input");
  alpha.type = "checkbox";
  alphaLabel.prepend(alpha);
  bgLabel.append(bgColor);
  background.append(bgLabel, alphaLabel);
  properties.insertBefore(background, api.maskSettings);
  const changeBackground = value => {
    const before = view.adjustments.png_background;
    if (value === before) return;
    if (view.surface) view.surface.recordChange(() => api.background(before), () => api.background(value));
    api.background(value);
  };
  bgColor.addEventListener("change", () => changeBackground(bgColor.value));
  alpha.addEventListener("change", () => changeBackground(alpha.checked ? "alpha" : bgColor.value));

  const transform = createLayerTransform(view, {
    active: () => active && view.tool === "select" && view.ready && !!view.surface &&
      !view.space && !api.locked() && !view.pointer,
    items: () => items, selected: () => selected, select, point: api.point,
    hit: (item, u, v) => item.opacity > 0 && item.pixels.hit(u, v),
    change(item, patch) {
      Object.assign(item, patch);
      place(item);
      syncFields();
    },
    commit(item, before) {
      const after = Object.fromEntries(Object.keys(before).map(key => [key, item[key]]));
      record(() => patchItem(item, before), () => patchItem(item, after));
    },
  });

  function place(item) {
    if (!base.naturalWidth || !base.naturalHeight) return;
    const node = item.pixels.element;
    node.hidden = !item.visible;
    Object.assign(node.style, {
      left: item.x / base.naturalWidth * 100 + "%", top: item.y / base.naturalHeight * 100 + "%",
      width: item.width / base.naturalWidth * 100 + "%", height: item.height / base.naturalHeight * 100 + "%",
      transform: `rotate(${item.rotation}deg)`, opacity: item.opacity,
    });
  }

  function syncFields() {
    if (!selected) return;
    for (const [key,input] of Object.entries(inputs)) {
      input.value = Number(selected[key].toFixed(2));
      input.disabled = selected.locked;
    }
    ratio.ariaPressed = String(selected.ratioLocked);
    opacity.value = Math.round(selected.opacity * 100);
    opacityText.textContent = opacity.value + "%";
    name.value = selected.name;
    visible.textContent = selected.visible ? "隐藏" : "显示";
    lock.textContent = selected.locked ? "解锁" : "锁定";
    for (const input of [opacity,ratio,name,remove,reset,invert]) input.disabled = selected.locked;
    hide.disabled = reveal.disabled = selected.locked || !selected.visible;
    up.disabled = selected.locked || selected === items.at(-1);
    down.disabled = selected.locked || selected === items[0];
    invert.ariaPressed = String(selected.inverted);
    help.textContent = selected.locked ? "图层已锁定" : !selected.visible ? "已隐藏，不参与输出" :
      selected.inverted ? "已反相 · 仅保留蒙版内区域" : "蒙版内隐藏 · 露出下层";
  }

  function drawList() {
    cancelSort();
    list.replaceChildren(...items.slice().reverse().map(item => {
      const row = button("", () => { select(item); mode("select"); });
      row.className = "eime-layer-row";
      row.ariaPressed = String(item === selected);
      row.title = item.name;
      if (!item.locked && items.length > 1) {
        row.dataset.movable = "";
        row.title += " · 拖动调整图层顺序";
      }
      row.append(item.thumb, el("span", "", item.name),
        el("small", "", [item.locked && "锁", !item.visible && "隐", item.inverted && "反"].filter(Boolean).join(" ")));
      return row;
    }));
    empty.hidden = !!items.length;
    controls.hidden = !selected;
    syncFields();
  }

  function render() {
    stack.replaceChildren(...items.map(item => item.pixels.element));
    for (const item of items) place(item);
    drawList();
    transform.refresh();
  }

  function select(item) {
    selected = item || null;
    drawList();
    transform.refresh();
  }

  function record(undo, redo, bytes = 0) {
    const dirty = () => {
      view.surface.dirtyLayers.add("overlays");
      view.status.textContent = "";
    };
    view.surface.recordChange(() => { undo(); dirty(); }, () => { redo(); dirty(); }, bytes);
    dirty();
    api.update();
  }

  function patchItem(item, patch) {
    Object.assign(item, patch);
    if ("inverted" in patch) item.pixels.setInverted(item.inverted);
    place(item);
    selected = item;
    if (item.locked || !item.visible) mode("select");
    drawList();
    transform.refresh();
  }

  function edit(patch) {
    if (!selected || !view.surface) return;
    const item = selected;
    const before = Object.fromEntries(Object.keys(patch).map(k => [k,item[k]]));
    if (Object.keys(patch).every(k => patch[k] === item[k])) return;
    const apply = () => patchItem(item, patch);
    apply();
    record(() => patchItem(item, before), apply);
  }

  function show(next, focus) {
    items = next;
    selected = focus || null;
    if (!selected || selected.locked || !selected.visible) mode("select");
    render();
  }

  function replace(next, focus) {
    const previous = items, oldSelection = selected;
    const changed = next.length > previous.length ? next.filter(i => !previous.includes(i))
      : previous.filter(i => !next.includes(i));
    const bytes = changed.reduce((total, item) => total + item.pixels.retainedBytes(), 0);
    show(next, focus);
    record(() => show(previous, oldSelection), () => show(next, focus), bytes);
  }

  function reorder(direction) {
    moveTo(selected, items.indexOf(selected) + direction);
  }

  function moveTo(item, index) {
    const from = items.indexOf(item);
    if (from < 0 || item.locked || !items[index] || from === index) return;
    const next = [...items];
    next.splice(from, 1);
    next.splice(index, 0, item);
    replace(next, item);
    const row = list.children[next.length - 1 - index];
    const bounds = list.getBoundingClientRect(), rect = row.getBoundingClientRect();
    const scale = bounds.height / list.offsetHeight;
    if (rect.top < bounds.top) list.scrollTop += (rect.top - bounds.top) / scale;
    if (rect.bottom > bounds.bottom) list.scrollTop += (rect.bottom - bounds.bottom) / scale;
  }

  function mode(next) {
    if (!active) return;
    if (next !== "select" && (!selected || selected.locked || !selected.visible)) next = "select";
    tool = next;
    view.tool = next === "select" ? "select" : next === "hide" ? "brush" : "erase";
    for (const [id, button] of [["select",choose],["hide",hide],["reveal",reveal]]) {
      button.ariaPressed = String(id === next);
    }
    if (next === "select") properties.prepend(brushSettings);
    else brushHost.append(brushSettings);
    api.update();
    stage.focus({ preventScroll: true });
  }

  function close() {
    if (!active) return;
    active = false;
    cancelSort();
    transform.cancel();
    properties.prepend(brushSettings);
    properties.insertBefore(background, api.maskSettings);
    properties.hidden = false;
    panel.hidden = true;
    view.tool = "brush";
    api.transform();
  }

  async function open() {
    if (view.pointer || api.locked()) return;
    active = true;
    panel.hidden = false;
    properties.hidden = true;
    panel.append(background);
    if (!selected) select(items.at(-1));
    mode("select");
    api.transform();
    if (loading) await loading;
    if (active && view.ready && items.length && !view.surface) await api.ensure();
    api.update();
  }

  function update(busy) {
    brushTab.ariaPressed = String(!active);
    layerTab.ariaPressed = String(active);
    sidebar.inert = !!busy;
    read.disabled = !view.node.inputs?.some(input => input.name === "layer_images" && input.link != null);
    background.hidden = !view.hasPngBase || !view.ready;
    alpha.checked = view.adjustments.png_background === "alpha";
    if (!alpha.checked) bgColor.value = view.adjustments.png_background;
    else if (!bgColor.dataset.loaded) bgColor.value = "#ffffff";
    bgColor.dataset.loaded = "1";
    bgColor.disabled = alpha.checked;
    if (active) {
      controls.inert = !view.surface;
      for (const control of Array.from(commands.children).slice(-3)) control.disabled = true;
      view.colorLabel.hidden = true;
    }
    transform.refresh();
  }

  function brushTip(diameter) {
    if (!active || tool === "select" || !selected) return null;
    const sx = selected.width / selected.sourceWidth, sy = selected.height / selected.sourceHeight;
    const size = Math.min(4096, Math.max(1, Math.round(diameter / Math.sqrt(sx * sy))));
    const { rotation, flip_x, flip_y } = view.adjustments;
    const angle = view.turn + (rotation + selected.rotation) * (flip_x !== flip_y ? -1 : 1);
    return { size, width:size * sx, height:size * sy, angle };
  }

  function begin(settings, point) {
    const item = selected;
    if (tool === "select" || !item || item.locked || !item.visible || !view.surface) return null;
    const pixels = item.pixels;
    const local = p => localPoint(item, p);
    const { size } = brushTip(settings.size);
    const pos = local(point);
    if (pos.x < -size || pos.y < -size || pos.x > item.sourceWidth + size || pos.y > item.sourceHeight + size) return null;
    pixels.begin({ ...settings, size, erase: (tool === "reveal") !== item.inverted }, pos);
    return {
      moveStroke: p => pixels.move(local(p)),
      flushStroke: () => pixels.flush(),
      endStroke() {
        const change = pixels.end();
        if (!change) return;
        const apply = action => {
          if (action) action();
          item.maskDirty = true;
          select(item);
        };
        apply();
        record(() => apply(change.undo), () => apply(change.redo), change.bytes);
      },
    };
  }

  async function serialize(revision) {
    if (loading) await loading;
    const result = [];
    for (const item of items) {
      if (item.maskDirty) {
        const blob = await item.pixels.exportMask();
        item.mask = blob ? await api.upload(blob, `overlay-mask-${revision}-${result.length}.png`) : undefined;
        item.maskDirty = false;
      }
      const { name, image, mask, x, y, width, height, rotation, opacity, visible, inverted, locked, ratioLocked } = item;
      result.push({ name, image, mask, x, y, width, height, rotation, opacity, visible, inverted, locked, ratioLocked });
    }
    return result;
  }

  async function importOne(asset) {
    const file = asset instanceof File ? asset : await api.fetchDroppedImage(asset);
    const url = URL.createObjectURL(file);
    try {
      const img = await decode(url);
      const ext = ({"image/png":"png","image/webp":"webp","image/jpeg":"jpg"})[file.type.toLowerCase()];
      if (!ext) throw new Error("叠加图层支持 PNG、JPEG 和 WebP");
      const path = await api.upload(file, `layer-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
      return makeItem({ name:file.name, image:path, ...fit(view,img.naturalWidth,img.naturalHeight) }, img, null);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function add(assets) {
    const token = generation;
    if (loading) await loading;
    if (generation !== token || failed.size) return;
    if (!view.ready || !(await api.ensure()) || generation !== token) return;
    const additions = [];
    view.busy = true;
    api.update();
    try {
      for (const asset of assets) {
        view.status.textContent = `正在添加图层 ${additions.length+1} / ${assets.length}`;
        additions.push(await importOne(asset));
        if (token !== generation) return;
      }
      replace([...items,...additions], additions.at(-1));
      batch.hidden = true;
      batch.replaceChildren();
    } finally {
      view.busy = false;
      api.update();
    }
    await open();
    view.status.textContent = `已添加 ${additions.length} 个图层 · 拖动调整位置`;
  }

  function candidates(paths) {
    batch.replaceChildren();
    batch.hidden = !paths.length;
    if (!paths.length) { view.status.textContent = "上游没有返回图像"; return; }
    const choices = el("div", "eime-layer-candidates");
    const selected = new Set();
    const addChecked = button("加入所选", () => {
      api.importAssets(paths.flatMap((path,i) => selected.has(i) ?
        [{ url:api.previewUrl(path),name:`上游图像-${i+1}.png` }] : []));
    });
    addChecked.disabled = true;
    paths.forEach((path,i) => {
      const label = el("label"), check = el("input"), img = new Image();
      check.type = "checkbox";
      check.ariaLabel = `选择上游图像 ${i+1}`;
      check.onchange = () => {
        if (check.checked) selected.add(i); else selected.delete(i);
        addChecked.disabled = !selected.size;
        addChecked.textContent = `加入所选 (${selected.size})`;
      };
      img.loading = "lazy";
      img.src = api.previewUrl(path) + "&preview=webp;200";
      img.alt = `上游图像 ${i+1}`;
      label.append(check,img);
      choices.append(label);
    });
    batch.append(choices, addChecked);
    view.status.textContent = `已读取 ${paths.length} 张，勾选后加入`;
  }

  function load(records = []) {
    const token = ++generation;
    failed.clear();
    view.failedLayers = view.failedLayers.filter(name => name !== "overlays");
    close();
    for (const item of items) item.pixels.dispose();
    show([], null);
    batch.replaceChildren();
    batch.hidden = true;
    loading = null;
    if (!records.length) { api.update(); return; }
    loading = (async () => {
      const loaded = [];
      for (const [index, data] of records.entries()) {
        try {
          const image = await decode(api.previewUrl(data.image));
          if (generation !== token) return;
          const mask = data.mask ? await decode(api.previewUrl(data.mask)) : null;
          if (generation !== token) return;
          loaded.push(makeItem(data,image,mask));
        } catch {
          if (generation !== token) return;
          failed.add(index);
        }
      }
      show(loaded, loaded.at(-1));
      if (failed.size) api.failed();
    })().finally(() => {
      if (generation === token) { loading = null; api.update(); }
    });
  }

  return {
    failed, get loading() { return loading; },
    get active() { return active; },
    get dragging() { return transform.dragging || !!sorting; },
    get brushLabel() { return active && tool !== "select" ? (tool === "hide" ? "隐藏" : "恢复") : ""; },
    add, begin, brushTip, cancel() { cancelSort(); transform.cancel(); }, candidates, close, load, mode, serialize, update,
    snapshot: () => items,
    restore(next) {
      if (items === next || (!items.length && !next.length)) return;
      close();
      show(next,next.at(-1));
      view.surface.dirtyLayers.add("overlays");
    },
    refresh() {
      for (const item of items) place(item);
      transform.refresh();
    },
    dispose() {
      generation++;
      cancelSort();
      transform.dispose();
      for (const item of items) item.pixels.dispose();
    },
  };
}
