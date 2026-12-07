import {
  drawBox, isFieldLocked, keepsAspectRatio, makeRegion, moveGroup, normalizeRotation, REGION_COLORS, REGION_NAMES,
  rotatedExtents, transformBox,
} from './layout-state.js';

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const RESIZE_CURSORS = ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'];
const SVG = 'http://www.w3.org/2000/svg';
const NAVIGATION_HINT = '中键或空格＋左键平移 · 滚轮缩放';
const clip = (v, min, max) => Math.max(min, Math.min(max, v));

function angleFromCenter(point, row) {
  const x = point.x - (row.x + row.width / 2);
  const y = point.y - (row.y + row.height / 2);
  return Math.hypot(x, y) < 1 ? null : Math.atan2(y, x) * 180 / Math.PI;
}

export function setupCanvas({ getState, getSelected, getSoloId, getTool, select, commit, context, inline, assetURL, status }) {
  const viewport = document.getElementById('viewport');
  const surface = document.getElementById('stage-surface');
  const board = document.getElementById('artboard');
  const background = document.getElementById('background-overlay');
  const imageControls = document.createElement('div');
  imageControls.className = 'image-controls-overlay';
  board.append(imageControls);
  const regions = document.getElementById('region-overlay');
  const grid = document.getElementById('grid-overlay');
  const guides = document.getElementById('guide-overlay');
  const zoomLabel = document.getElementById('zoom-label');
  const imageElements = new Map();
  let drag;
  let dragFrame = 0;
  let spaceHeld = false;
  let zoom = 1;
  let preview = false;
  let displayed;
  let renderKey;
  let viewportWidth;
  let viewportHeight;

  function point(event, state = displayed) {
    const rect = board.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * state.width / rect.width,
      y: (event.clientY - rect.top) * state.height / rect.height,
    };
  }

  function geometry(element, row, state) {
    element.style.left = `${row.x / state.width * 100}%`;
    element.style.top = `${row.y / state.height * 100}%`;
    element.style.width = `${row.width / state.width * 100}%`;
    element.style.height = `${row.height / state.height * 100}%`;
    const rotation = normalizeRotation(row.rotation);
    element.style.transform = rotation ? `rotate(${rotation}deg)` : '';
  }

  function handles(element, rotation = 0) {
    const cursorOffset = Math.round(rotation / 45);
    for (const [index, handle] of HANDLES.entries()) {
      const grip = document.createElement('i');
      grip.className = 'resize-handle';
      grip.dataset.handle = handle;
      if (cursorOffset) grip.style.cursor = RESIZE_CURSORS[((index + cursorOffset) % 4 + 4) % 4];
      element.append(grip);
    }
  }

  function rotationHandle(element) {
    const grip = document.createElement('i');
    grip.className = 'rotation-handle';
    grip.dataset.handle = 'rotate';
    grip.title = '拖动旋转 · Shift 吸附 15°';
    grip.setAttribute('aria-hidden', 'true');
    grip.textContent = '↻';
    element.append(grip);
  }

  function images(state, selection, soloId) {
    const order = [state.original, ...state.backgrounds.slice().reverse()]
      .filter(row => row && !row.hidden && (!soloId || soloId === row.id));
    const showOverflow = order.some(row => row.allowOverflow);
    board.classList.toggle('has-overflow-images', showOverflow);
    const ids = new Set(order.map(row => row.id));
    for (const [id, node] of imageElements) {
      if (ids.has(id)) continue;
      node.remove();
      imageElements.delete(id);
    }
    let nextNode = background.firstElementChild;
    const controls = [];
    for (const row of order) {
      let layer = imageElements.get(row.id);
      if (!layer) {
        layer = document.createElement('div');
        layer.className = 'canvas-image-layer';
        const node = document.createElement('div');
        node.className = 'canvas-image';
        node.dataset.rowId = row.id;
        const image = document.createElement('img');
        image.alt = '';
        image.draggable = false;
        node.append(image);
        layer.append(node);
        imageElements.set(row.id, layer);
      }
      const node = layer.firstElementChild;
      const img = node.firstElementChild;
      if (img.dataset.asset !== row.assetId) {
        img.dataset.asset = row.assetId;
        img.removeAttribute('src');
        assetURL(row.assetId).then(url => {
          if (url && img.dataset.asset === row.assetId) img.src = url;
        }).catch(() => {});
      }
      layer.classList.toggle('allows-overflow', row.allowOverflow);
      node.style.setProperty('--image-dim', String(1 - (row.dim || 0) / 100));
      geometry(node, row, state);
      if (layer !== nextNode) background.insertBefore(layer, nextNode);
      nextNode = layer.nextElementSibling;
      if (selection.includes(row.id) && !row.locked) {
        const control = document.createElement('div');
        control.className = 'canvas-image-controls';
        control.dataset.rowId = row.id;
        geometry(control, row, state);
        handles(control, normalizeRotation(row.rotation));
        if (selection.length === 1 && !isFieldLocked(row, 'rotation')) rotationHandle(control);
        controls.push(control);
      }
    }
    imageControls.replaceChildren(...controls);
  }

  function regionBox(row, state, selection, ghost = false) {
    const element = document.createElement('div');
    element.className = 'region';
    if (ghost) element.classList.add('is-draft');
    element.dataset.rowId = row.id;
    element.dataset.type = row.type;
    element.classList.toggle('is-selected', selection.includes(row.id));
    element.style.setProperty('--region-color', row.color || REGION_COLORS[row.type]);
    geometry(element, row, state);
    const rotation = normalizeRotation(row.rotation);
    const tag = document.createElement('span');
    tag.className = 'region-tag';
    tag.textContent = `${String(row.number ?? '＋').padStart(2, '0')}  ${row.name || REGION_NAMES[row.type]}`;
    element.append(tag);
    if (row.caption || row.text) {
      const content = document.createElement('div');
      content.className = 'region-content';
      content.textContent = row.type === 'text' ? row.text || row.caption : row.caption;
      element.append(content);
    }
    if (selection.includes(row.id) && !row.locked && !ghost) {
      handles(element, rotation);
      if (selection.length === 1 && !isFieldLocked(row, 'rotation')) rotationHandle(element);
    }
    return element;
  }

  function renderGuides(state) {
    const key = JSON.stringify([state.width, state.height, state.guides]);
    if (key === renderKey) return;
    renderKey = key;
    const { width, height, guides: options } = state;
    grid.hidden = !options.grid;
    grid.style.setProperty('--grid-x', `${1600 / width}%`);
    grid.style.setProperty('--grid-y', `${1600 / height}%`);
    guides.setAttribute('viewBox', `0 0 ${width} ${height}`);
    guides.style.color = options.color;
    guides.replaceChildren();
    function line(x1, y1, x2, y2, layer = guides, style) {
      const element = document.createElementNS(SVG, 'line');
      for (const [key, value] of Object.entries({ x1, y1, x2, y2 })) element.setAttribute(key, value);
      if (style) element.classList.add(style);
      layer.append(element);
    }
    function guideLayer(name) {
      const group = document.createElementNS(SVG, 'g');
      group.classList.add(name);
      guides.append(group);
      return group;
    }
    function label(x, y, labelText, align = 'start') {
      const element = document.createElementNS(SVG, 'text');
      element.setAttribute('x', x);
      element.setAttribute('y', y);
      element.setAttribute('text-anchor', align);
      element.setAttribute('font-size', Math.min(width, height) / 48);
      element.textContent = labelText;
      guides.append(element);
    }
    if (options.diagonals) {
      line(0, 0, width, height);
      line(width, 0, 0, height);
    }
    for (const columns of new Set([options.columns, options.thirds ? 3 : 0])) {
      for (let i = 1; i < columns; i++) line(width * i / columns, 0, width * i / columns, height);
    }
    for (const rows of new Set([options.rows, options.thirds ? 3 : 0])) {
      for (let i = 1; i < rows; i++) line(0, height * i / rows, width, height * i / rows);
    }
    if (options.perspective) {
      const perspective = guideLayer('guide-perspective');
      const x = width * clip(Number.isFinite(options.vanishingX) ? options.vanishingX : 50, 0, 100) / 100;
      const y = height * clip(Number.isFinite(options.vanishingY) ? options.vanishingY : 45, 0, 100) / 100;
      for (const edge of [0, height]) {
        if (edge === y) continue;
        for (let division = 0; division <= 6; division++) {
          line(x, y, width * division / 6, edge, perspective, 'guide-ray');
        }
        // Equal world-depth steps project to smaller screen intervals toward the horizon.
        for (let depth = 3; depth <= 7; depth++) {
          const scale = 2 / depth;
          const depthY = y + (edge - y) * scale;
          line(x * (1 - scale), depthY, x + (width - x) * scale, depthY, perspective, 'guide-depth');
        }
      }
      line(0, y, width, y, perspective, 'guide-horizon');
      const marker = document.createElementNS(SVG, 'circle');
      marker.classList.add('guide-vanishing-marker');
      marker.setAttribute('cx', x);
      marker.setAttribute('cy', y);
      marker.setAttribute('r', Math.min(width, height) / 112);
      perspective.append(marker);
    }
    if (options.golden) {
      const golden = guideLayer('guide-golden');
      for (const ratio of [.382, .618]) {
        line(width * ratio, 0, width * ratio, height, golden);
        line(0, height * ratio, width, height * ratio, golden);
      }
    }
    if (options.coordinates !== 'off') {
      const bottom = options.coordinates === 'bottom';
      const unit = Math.min(width, height) / 32;
      const y = bottom ? height - unit * .4 : unit;
      label(unit / 3, y, '0');
      for (let i = 1; i <= 4; i++) {
        label(width * i / 4 - unit / 3, y, Math.round(width * i / 4), 'end');
        const lineY = bottom ? height * (1 - i / 4) + unit : height * i / 4 - unit / 4;
        label(unit / 3, lineY, Math.round(height * i / 4));
      }
    }
  }

  function fitView(event, recenter = false) {
    const { clientWidth, clientHeight } = viewport;
    if (!displayed || !clientWidth || !clientHeight) return;
    const previousWidth = viewportWidth ?? clientWidth;
    const previousHeight = viewportHeight ?? clientHeight;
    viewportWidth = clientWidth;
    viewportHeight = clientHeight;
    const fit = Math.min((clientWidth - 40) / displayed.width, (clientHeight - 40) / displayed.height);
    const scale = Math.max(.005, fit) * zoom;
    const width = Math.round(displayed.width * scale);
    const height = Math.round(displayed.height * scale);
    let marginX = 20 + Math.ceil(clientWidth / 2);
    let marginY = 20 + Math.ceil(clientHeight / 2);
    if (board.classList.contains('has-overflow-images')) {
      // Size the stage from the committed layout while dragging, so the board
      // stays under the pointer. The new bounds take effect when the drag ends.
      const extent = drag?.kind === 'transform' ? drag.state : displayed;
      const soloId = getSoloId();
      for (const row of [extent.original, ...extent.backgrounds]) {
        if (!row?.allowOverflow || row.hidden || (soloId && row.id !== soloId)) continue;
        const bounds = rotatedExtents(row);
        const outsideX = Math.max(-bounds.x, bounds.x + bounds.width - extent.width) * scale;
        const outsideY = Math.max(-bounds.y, bounds.y + bounds.height - extent.height) * scale;
        marginX = Math.max(marginX, 20 + Math.min(16384, Math.ceil(outsideX)));
        marginY = Math.max(marginY, 20 + Math.min(16384, Math.ceil(outsideY)));
      }
    }
    const stageWidth = `${Math.max(clientWidth, width) + 2 * marginX}px`;
    const stageHeight = `${Math.max(clientHeight, height) + 2 * marginY}px`;
    const stageChanged = surface.style.minWidth !== stageWidth || surface.style.minHeight !== stageHeight;
    const firstFit = !board.style.width;
    const sameBoardSize = board.style.width === `${width}px` && board.style.height === `${height}px`;
    const zoomText = `${Math.round(zoom * 100)}%`;
    if (zoomLabel.textContent !== zoomText) zoomLabel.textContent = zoomText;
    if (!stageChanged && sameBoardSize && !recenter && previousWidth === clientWidth && previousHeight === clientHeight) return;

    const before = !firstFit && !recenter ? board.getBoundingClientRect() : null;
    if (!sameBoardSize) {
      board.style.width = `${width}px`;
      board.style.height = `${height}px`;
    }
    if (stageChanged) {
      surface.style.minWidth = stageWidth;
      surface.style.minHeight = stageHeight;
    }
    if (firstFit || recenter) {
      viewport.scrollLeft = (viewport.scrollWidth - clientWidth) / 2;
      viewport.scrollTop = (viewport.scrollHeight - clientHeight) / 2;
    } else if (before.width && before.height) {
      const rect = viewport.getBoundingClientRect();
      const left = rect.left + viewport.clientLeft;
      const top = rect.top + viewport.clientTop;
      const sourceX = event?.clientX ?? left + previousWidth / 2;
      const sourceY = event?.clientY ?? top + previousHeight / 2;
      const targetX = event?.clientX ?? left + clientWidth / 2;
      const targetY = event?.clientY ?? top + clientHeight / 2;
      const after = board.getBoundingClientRect();
      viewport.scrollLeft += after.left - targetX + (sourceX - before.left) * after.width / before.width;
      viewport.scrollTop += after.top - targetY + (sourceY - before.top) * after.height / before.height;
    }
  }

  function render(state = getState()) {
    displayed = state;
    const selection = getSelected();
    const soloId = getSoloId();
    board.dataset.tool = getTool().tool;
    const visibleSelected = row => row && !row.hidden && selection.includes(row.id);
    const hasFocus = selection.length > 0 && (state.regions.some(visibleSelected) ||
      state.backgrounds.some(visibleSelected) || Boolean(visibleSelected(state.original)));
    board.classList.toggle('has-focused-layer', hasFocus);
    images(state, selection, soloId);
    renderGuides(state);
    const boxes = state.regions.slice().reverse()
      .filter(row => !row.hidden && (!soloId || row.id === soloId))
      .map(row => regionBox(row, state, selection));
    if (drag?.kind === 'draw' && drag.box) boxes.push(regionBox({ ...drag.box, type: drag.type }, state, [], true));
    regions.replaceChildren(...boxes);
    fitView();
  }

  function renderDrag() {
    if (dragFrame) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = 0;
      if (drag) render(drag.next ?? drag.state);
    });
  }

  function renderTransform(state, rows) {
    const updated = new Map(rows.map(row => [row.id, row]));
    drag.next = {
      ...state,
      regions: state.regions.map(row => updated.get(row.id) || row),
      backgrounds: state.backgrounds.map(row => updated.get(row.id) || row),
      original: updated.get(state.original?.id) || state.original,
    };
    renderDrag();
  }

  function setZoom(value, event, recenter = false) {
    zoom = clip(value, 1, 8);
    fitView(event, recenter);
  }

  function releaseSpace() {
    spaceHeld = false;
    viewport.classList.remove('is-pan-ready');
  }

  document.addEventListener('keydown', event => {
    if (event.code !== 'Space' || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (target.closest('input, textarea, select, [contenteditable]') ||
        target.closest('button:focus-visible, summary:focus-visible, a:focus-visible, [data-layer]:focus-visible') ||
        document.querySelector('dialog[open], .eagle-prompt-window:not([hidden])')) return;
    if (!spaceHeld && target !== viewport && !viewport.matches(':hover')) return;
    event.preventDefault();
    if (!spaceHeld) {
      spaceHeld = true;
      viewport.classList.add('is-pan-ready');
    }
  });
  document.addEventListener('keyup', event => {
    if (event.code !== 'Space' || !spaceHeld) return;
    event.preventDefault();
    releaseSpace();
  });
  window.addEventListener('blur', () => {
    releaseSpace();
    if (drag?.kind !== 'pan') return;
    const pointerId = drag.pointer;
    end({ pointerId }, true);
    if (viewport.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
  });

  viewport.addEventListener('wheel', event => {
    event.preventDefault();
    setZoom(zoom * Math.exp(-event.deltaY / 500), event);
  }, { passive: false });
  viewport.addEventListener('contextmenu', event => { event.preventDefault(); });
  viewport.addEventListener('auxclick', event => { if (event.button === 1) event.preventDefault(); });
  viewport.addEventListener('pointerdown', event => {
    if (drag || !surface.contains(event.target)) return;
    const { button, pointerId, clientX, clientY } = event;
    const pan = button === 1 || button === 2 || (button === 0 && spaceHeld);
    if (pan || (button === 0 && !event.target.closest('input, textarea, [contenteditable]'))) viewport.focus({ preventScroll: true });
    if (!pan) return;
    event.preventDefault();
    event.stopPropagation();
    drag = { kind: 'pan', pointer: pointerId, button, x: clientX, y: clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add('is-panning');
  }, { capture: true });

  board.addEventListener('pointerdown', event => {
    if (drag || event.button !== 0 || preview) return;
    const state = getState();
    const control = getTool();
    const target = event.target.closest('[data-row-id]');
    const row = target && [...state.regions, ...state.backgrounds, state.original].find(item => item?.id === target.dataset.rowId);
    const handle = event.target.closest('[data-handle]')?.dataset.handle;
    const start = point(event, state);
    const force = event.shiftKey || event.altKey;
    const modifier = event.ctrlKey || event.metaKey;
    const drawingTool = control.tool !== 'select';
    const wrongType = drawingTool && row && row.type !== control.tool;
    const drawing = !getSoloId() && !handle && (force || (drawingTool && (control.only || !row || wrongType)));
    if (drawing) {
      drag = { kind: 'draw', pointer: event.pointerId, state, start, type: drawingTool ? control.tool : control.last };
    } else if (row) {
      if (wrongType) return;
      const alreadySelected = getSelected().includes(row.id);
      if (!alreadySelected || modifier) select(row.id, control.multi || modifier);
      if (modifier || row.locked) return;
      if (handle === 'rotate' && (getSelected().length !== 1 || isFieldLocked(row, 'rotation'))) return;
      drag = { kind: 'transform', pointer: event.pointerId, state, start, row, ids: getSelected(), handle: handle || 'move', toggleOnClick: control.multi && alreadySelected && !handle };
    } else {
      select(null, false);
      return;
    }
    board.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  viewport.addEventListener('pointermove', event => {
    if (drag?.kind === 'pan' && drag.pointer === event.pointerId) {
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.moved ||= Math.hypot(dx, dy) > 4;
      viewport.scrollLeft = drag.left - dx;
      viewport.scrollTop = drag.top - dy;
      return;
    }
    if (!displayed) return;
    const current = point(event);
    const x = Math.round(clip(current.x, 0, displayed.width));
    const y = Math.round(clip(current.y, 0, displayed.height));
    const bottom = displayed.guides.coordinates === 'bottom';
    if (event.target.closest('.artboard') || drag) status(`X ${x} · Y ${bottom ? displayed.height - y : y} px`);
    if (!drag || drag.pointer !== event.pointerId) return;
    const { state, start } = drag;
    const dx = current.x - start.x;
    const dy = current.y - start.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    if (drag.kind === 'draw') {
      drag.box = drawBox(start, current, state.width, state.height, state.guides.snap);
      renderDrag();
      return;
    }
    if (drag.handle === 'rotate') {
      const originAngle = angleFromCenter(start, drag.row);
      const currentAngle = angleFromCenter(current, drag.row);
      if (originAngle === null || currentAngle === null) return;
      const degrees = normalizeRotation(drag.row.rotation) + currentAngle - originAngle;
      const rotation = normalizeRotation(event.shiftKey ? Math.round(degrees / 15) * 15 : degrees);
      renderTransform(state, [{ ...drag.row, rotation }]);
      status(`${rotation}° · Shift 吸附 15°`);
      return;
    }
    const rows = [...state.regions, ...state.backgrounds, state.original].filter(row => row && drag.ids.includes(row.id));
    const modified = drag.handle === 'move'
      ? moveGroup(rows, dx, dy, state.width, state.height, state.guides.snap)
      : [{ ...drag.row, ...transformBox(
        drag.row, drag.handle, dx, dy, state.width, state.height, state.guides.snap,
        keepsAspectRatio(drag.row, state.size.fit),
      ) }];
    renderTransform(state, modified);
  });

  function end(event, cancel = false) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const active = drag;
    drag = null;
    if (dragFrame) {
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
    }
    if (active.kind === 'pan') {
      viewport.classList.remove('is-panning');
      if (!cancel && active.button === 2 && !active.moved) context(event.clientX, event.clientY);
      return;
    }
    if (cancel || !active.moved) {
      if (!cancel && active.toggleOnClick) select(active.row.id, true);
      else render();
      return;
    }
    if (active.kind === 'draw' && active.box) {
      const next = structuredClone(active.state);
      const row = makeRegion(next, active.type, active.box);
      next.regions.unshift(row);
      commit(next, [row.id]);
    } else if (active.next) commit(active.next);
    else render();
  }
  viewport.addEventListener('pointerup', event => end(event));
  viewport.addEventListener('pointercancel', event => end(event, true));
  viewport.addEventListener('lostpointercapture', event => end(event, true));
  viewport.addEventListener('pointerleave', () => { if (!drag) status(NAVIGATION_HINT); });
  regions.addEventListener('dblclick', event => {
    const row = getState().regions.find(item => item.id === event.target.closest('[data-row-id]')?.dataset.rowId);
    const { tool } = getTool();
    if (row && (tool === 'select' || tool === row.type)) inline(row);
  });
  document.querySelector('#zoom-out').onclick = () => setZoom(zoom / 1.25);
  document.querySelector('#zoom-in').onclick = () => setZoom(zoom * 1.25);
  document.querySelector('#zoom-fit').onclick = () => setZoom(1, null, true);
  new ResizeObserver(() => fitView()).observe(viewport);
  status(NAVIGATION_HINT);
  return {
    render,
    setPreview(active) {
      preview = active;
      board.classList.toggle('preview-mode', active);
    },
  };
}
