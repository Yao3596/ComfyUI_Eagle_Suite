const TILE_SIZE = 256;
const MAX_HISTORY_BYTES = 96 * 1024 * 1024;
const MAX_HISTORY_STEPS = 24;
const MASK_COLOR = "#ef486f";
const PREVIEW_EDGE = 2048;
const MAX_TIP_EDGE = 1024;

export function useLayerTiles(width, height) {
  return width * height > 4096 * 2048 || Math.max(width, height) > 4096;
}

export function layerPreviewScale(width, height) {
  return useLayerTiles(width, height) ? PREVIEW_EDGE / Math.max(width, height) : 1;
}

function* tiles(width, height, area = { x: 0, y: 0, width, height }) {
  const left = Math.floor(Math.max(0, area.x) / TILE_SIZE) * TILE_SIZE;
  const top = Math.floor(Math.max(0, area.y) / TILE_SIZE) * TILE_SIZE;
  const right = Math.min(width, area.x + area.width);
  const bottom = Math.min(height, area.y + area.height);
  for (let y = top; y < bottom; y += TILE_SIZE) {
    for (let x = left; x < right; x += TILE_SIZE) {
      yield { x, y, width: Math.min(TILE_SIZE, width - x), height: Math.min(TILE_SIZE, height - y) };
    }
  }
}

function featherBrushEdge(gradient, inner, outer, color) {
  const sections = 12;
  for (let step = 0; step <= sections; step++) {
    const position = step / sections;
    // A faster falloff keeps the feather visible where adjacent stamps overlap.
    const alpha = Math.round((1 - position) ** 2 * 255);
    gradient.addColorStop(inner + (outer - inner) * position, color + alpha.toString(16).padStart(2, "0"));
  }
}

function brushTip(size, hardness, color, shape) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.ceil(size);
  const radius = canvas.width / 2;
  const context = canvas.getContext("2d");
  if (shape === "square") {
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (hardness < 1) {
      const edge = (1 - hardness) / 2;
      context.globalCompositeOperation = "destination-in";
      for (const [x, y] of [[canvas.width, 0], [0, canvas.height]]) {
        const gradient = context.createLinearGradient(0, 0, x, y);
        featherBrushEdge(gradient, edge, 0, "#ffffff");
        featherBrushEdge(gradient, 1 - edge, 1, "#ffffff");
        context.fillStyle = gradient;
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
    return canvas;
  }
  let fill = color;
  if (hardness < 1) {
    fill = context.createRadialGradient(radius, radius, radius * hardness, radius, radius, radius);
    featherBrushEdge(fill, 0, 1, color);
  }
  context.fillStyle = fill;
  context.beginPath();
  context.arc(radius, radius, radius, 0, Math.PI * 2);
  context.fill();
  return canvas;
}

function stampBrush(ctx, stroke, x, y) {
  const { tip, size, shape, color } = stroke;
  if (tip) {
    ctx.drawImage(tip, x, y, size, size);
    return;
  }
  // Very large hard tips use geometry so their edges stay sharp even
  // when the brush spans thousands of source pixels.
  ctx.fillStyle = color;
  if (shape === "square") ctx.fillRect(x, y, size, size);
  else {
    const radius = size / 2;
    ctx.beginPath();
    ctx.arc(x + radius, y + radius, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

// Test the nearest point for circle overlap and the farthest for full
// coverage. Only full-flow stamps may skip an already saturated tile.
function brushTileCoverage(context, stroke, tile, x, y) {
  const { size, shape, core, covered } = stroke;
  const key = context.key(tile.x, tile.y);
  if (covered?.has(key)) return "skip";
  const radius = size / 2;
  const dx = Math.abs(tile.x + tile.width / 2 - x - radius);
  const dy = Math.abs(tile.y + tile.height / 2 - y - radius);
  if (shape === "round") {
    const nearX = Math.max(0, dx - tile.width / 2);
    const nearY = Math.max(0, dy - tile.height / 2);
    if (nearX * nearX + nearY * nearY >= radius * radius) return "skip";
  }
  if (!covered) return "partial";
  const farX = dx + tile.width / 2;
  const farY = dy + tile.height / 2;
  const solid = shape === "round" ? farX * farX + farY * farY <= core * core : Math.max(farX, farY) <= core;
  if (!solid) return "partial";
  covered.add(key);
  return "solid";
}

function setMaskPixel(pixels, index, alpha) {
  pixels[index] = 239;
  pixels[index + 1] = 72;
  pixels[index + 2] = 111;
  pixels[index + 3] = alpha;
}

function invertAlpha(imageData) {
  const pixels = imageData.data;
  for (let index = 0; index < pixels.length; index += 4) {
    setMaskPixel(pixels, index, 255 - pixels[index + 3]);
  }
}

function coverage(imageData) {
  for (let index = 3; index < imageData.data.length; index += 4) {
    if (imageData.data[index]) return true;
  }
  return false;
}

function readAlpha(width, height, readTile) {
  const alpha = new Uint8Array(width * height);
  const bounds = { left: width, top: height, right: 0, bottom: 0 };
  for (const { x, y, width: tileWidth, height: tileHeight } of tiles(width, height)) {
    const rgba = readTile(x, y, tileWidth, tileHeight).data;
    let channel = 3;
    let occupied = 0;
    for (let row = y; row < y + tileHeight; row++) {
      const start = row * width + x;
      const end = start + tileWidth;
      for (let pixel = start; pixel < end; pixel++) {
        const value = rgba[channel];
        alpha[pixel] = value;
        occupied |= value;
        channel += 4;
      }
    }
    if (occupied) {
      bounds.left = Math.min(bounds.left, x);
      bounds.top = Math.min(bounds.top, y);
      bounds.right = Math.max(bounds.right, x + tileWidth);
      bounds.bottom = Math.max(bounds.bottom, y + tileHeight);
    }
  }
  return { alpha, bounds };
}

function maxLine(source, output, start, stride, length, radius, queue) {
  let head = 0;
  let tail = 0;
  let next = 0;
  for (let center = 0; center < length; center++) {
    if (head < tail && queue[head] < center - radius) head++;
    const right = Math.min(length - 1, center + radius);
    while (next <= right) {
      const value = source[start + next * stride];
      // Keep only samples that can still be the maximum of a future window.
      while (head < tail && source[start + queue[tail - 1] * stride] <= value) tail--;
      queue[tail++] = next++;
    }
    output[start + center * stride] = source[start + queue[head] * stride];
  }
}

function makeContext(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d", { willReadFrequently: true });
}

// For large images the DOM canvas is a display cache only. Full-resolution
// pixels live in the original image and the tiles touched by editing. No
// display pixels are ever used for undo, colour sampling or PNG export.
class TiledLayer {
  constructor(canvas, width, height, source, inverted) {
    this.width = width;
    this.height = height;
    this.columns = Math.ceil(width / TILE_SIZE);
    this.pending = new Set();
    const scale = layerPreviewScale(width, height);
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    this.display = canvas.getContext("2d", { willReadFrequently: true });
    this.display.imageSmoothingQuality = "high";
    this.reset(source, inverted);
  }

  reset(source = null, inverted = false, blocks = new Map(), sourceIsBase = !!source && inverted) {
    this.source = source;
    this.inverted = inverted;
    this.sourceIsBase = sourceIsBase;
    this.blocks = blocks;
    this.pending.clear();
    this.background(this.display, 0, 0, this.width, this.height);
    for (const block of blocks.values()) this.pending.add(block);
    this.flush();
  }

  snapshot() {
    const { source, inverted, blocks, sourceIsBase } = this;
    let bytes = 0;
    for (const { ctx: { canvas } } of blocks.values()) bytes += canvas.width * canvas.height * 4;
    return { bytes, restore: () => this.reset(source, inverted, blocks, sourceIsBase) };
  }

  invert() {
    // source-out of an opaque colour produces exactly 1 - destination alpha.
    const invertAlpha = (ctx) => {
      ctx.save();
      ctx.globalCompositeOperation = "source-out";
      ctx.fillStyle = MASK_COLOR;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.restore();
    };
    this.flush();
    invertAlpha(this.display);
    for (const { ctx } of this.blocks.values()) invertAlpha(ctx);
    this.inverted = !this.inverted;
  }

  // No source means a blank layer, or a solid selection when inverted.
  background(ctx, x, y, w, h) {
    const { width, height } = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    if (this.inverted) {
      ctx.fillStyle = MASK_COLOR;
      ctx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = "destination-out";
    }
    if (this.source) ctx.drawImage(this.source, x, y, w, h, 0, 0, width, height);
    if (this.sourceIsBase && !this.inverted) {
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = MASK_COLOR;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.globalCompositeOperation = "source-over";
  }

  key(x, y) {
    return Math.floor(y / TILE_SIZE) * this.columns + Math.floor(x / TILE_SIZE);
  }

  // Preserve the previous tile by reference. On untouched areas undo can
  // restore directly from the source without a full RGBA readback per tile.
  snapshotBlock(x, y) {
    const key = this.key(x, y);
    const block = this.blocks.get(key);
    if (block) {
      const { canvas } = block.ctx;
      const ctx = makeContext(canvas.width, canvas.height);
      ctx.drawImage(canvas, 0, 0);
      this.blocks.set(key, { x, y, ctx });
    }
    return { x, y, block };
  }

  swapBlock(tile) {
    const { x, y, block } = tile;
    const key = this.key(x, y);
    tile.block = this.blocks.get(key);
    if (block) this.blocks.set(key, block);
    else this.blocks.delete(key);
    this.pending.add(block ?? { x, y });
  }

  originalBlock(x, y, w = Math.min(TILE_SIZE, this.width - x), h = Math.min(TILE_SIZE, this.height - y)) {
    if (this.scratch?.canvas.width !== w || this.scratch.canvas.height !== h) {
      this.scratch = makeContext(w, h);
    }
    this.background(this.scratch, x, y, w, h);
    return this.scratch;
  }

  edit(x, y) {
    const key = this.key(x, y);
    let block = this.blocks.get(key);
    if (!block) {
      const w = Math.min(TILE_SIZE, this.width - x);
      const h = Math.min(TILE_SIZE, this.height - y);
      const ctx = makeContext(w, h);
      this.background(ctx, x, y, w, h);
      block = { ctx, x, y };
      this.blocks.set(key, block);
    }
    this.pending.add(block);
    return block.ctx;
  }

  previewTile(image, width, height) {
    // A single large reduction can sample between thin strokes. Average pairs
    // of pixels first, reusing the same small canvases for every dirty tile.
    while (image.width > width * 1.5 || image.height > height * 1.5) {
      const w = image.width > width * 1.5 ? Math.ceil(image.width / 2) : image.width;
      const h = image.height > height * 1.5 ? Math.ceil(image.height / 2) : image.height;
      if (w === width && h === height) break;
      const key = `${w},${h}`;
      this.previewBuffers ??= new Map();
      let buffer = this.previewBuffers.get(key);
      if (!buffer) {
        buffer = makeContext(w, h);
        buffer.globalCompositeOperation = "copy";
        this.previewBuffers.set(key, buffer);
      }
      buffer.drawImage(image, 0, 0, w, h);
      image = buffer.canvas;
    }
    return image;
  }

  flush() {
    const ctx = this.display;
    const { width, height } = ctx.canvas;
    // Reserve the final pixel for even a one-column or one-row edge tile.
    const edge = (at, length, size) => at === length ? size : Math.min(size - 1, Math.round(at * size / length));
    for (const { ctx: target, x, y } of this.pending) {
      const { canvas } = target ?? this.originalBlock(x, y);
      const left = edge(x, this.width, width), top = edge(y, this.height, height);
      const w = edge(x + canvas.width, this.width, width) - left;
      const h = edge(y + canvas.height, this.height, height) - top;
      if (w <= 0 || h <= 0) continue;
      ctx.clearRect(left, top, w, h);
      ctx.drawImage(this.previewTile(canvas, w, h), left, top, w, h);
    }
    this.pending.clear();
  }

  render(x, y, width, height) {
    const ctx = makeContext(width, height);
    this.background(ctx, x, y, width, height);
    for (const block of this.blocks.values()) {
      const dx = block.x - x, dy = block.y - y;
      const tile = block.ctx.canvas;
      if (dx >= width || dy >= height || dx + tile.width <= 0 || dy + tile.height <= 0) continue;
      ctx.clearRect(dx, dy, tile.width, tile.height);
      ctx.drawImage(tile, dx, dy);
    }
    return ctx;
  }

  getImageData(x, y, width, height) {
    if (x % TILE_SIZE + width <= TILE_SIZE && y % TILE_SIZE + height <= TILE_SIZE) {
      const block = this.blocks.get(this.key(x, y));
      if (block) return block.ctx.getImageData(x - block.x, y - block.y, width, height);
      // Queries over untouched regions must not allocate persistent tiles.
      return this.originalBlock(x, y, width, height).getImageData(0, 0, width, height);
    }
    return this.render(x, y, width, height).getImageData(0, 0, width, height);
  }

  // Mask operations always write one complete, tile-aligned block.
  putImageData(pixels, x, y) {
    this.edit(x, y).putImageData(pixels, 0, 0);
  }
}

export class ImageEditorSurface {
  constructor(canvases, baseImage, savedLayers, useSourceAlpha = true) {
    this.canvases = canvases;
    this.baseImage = baseImage;
    this.useSourceAlpha = useSourceAlpha;
    this.automaticMask = !savedLayers.mask;
    this.width = baseImage.naturalWidth ?? baseImage.width;
    this.height = baseImage.naturalHeight ?? baseImage.height;
    this.contexts = {};
    this.undoStack = [];
    this.redoStack = [];
    this.dirtyLayers = new Set();
    this.maskRevision = 0;
    this.stroke = null;
    this.tiled = useLayerTiles(this.width, this.height);
    for (const [layer, canvas] of Object.entries(canvases)) {
      if (this.tiled) {
        const invert = layer === "mask" && this.automaticMask && useSourceAlpha;
        this.contexts[layer] = new TiledLayer(canvas, this.width, this.height,
          invert ? baseImage : savedLayers[layer], invert);
        continue;
      }
      canvas.width = this.width;
      canvas.height = this.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      this.contexts[layer] = context;
      if (savedLayers[layer]) context.drawImage(savedLayers[layer], 0, 0);
    }
    if (!this.tiled && this.automaticMask && useSourceAlpha) this.restoreSourceMask(baseImage);
  }

  exportLayer(layer) {
    return this.tiled ? this.contexts[layer].render(0, 0, this.width, this.height).canvas : this.canvases[layer];
  }

  paintSample(x, y) {
    if (!this.tiled) return this.canvases.paint;
    const paint = this.contexts.paint;
    const block = paint.blocks.get(paint.key(x, y));
    return block ? { image: block.ctx.canvas, x: block.x, y: block.y } : paint.source;
  }

  clearLayer(layer) {
    const ctx = this.contexts[layer];
    if (this.tiled) ctx.reset();
    else ctx.clearRect(0, 0, this.width, this.height);
  }

  flushStroke() {
    if (this.tiled && this.stroke) this.contexts[this.stroke.action.layer].flush();
  }

  setSourceAlpha(value, baseImage = this.baseImage) {
    this.baseImage = baseImage;
    if (this.useSourceAlpha === value) return;
    this.useSourceAlpha = value;
    if (!this.automaticMask) return;
    this.restoreSourceMask(baseImage);
    this.maskRevision++;
  }

  restoreSourceMask(baseImage, enabled = this.useSourceAlpha) {
    if (!enabled) return this.clearLayer("mask");
    const mask = this.contexts.mask;
    if (this.tiled) return mask.reset(baseImage, true);
    // A solid destination minus the source yields 1 - alpha without reading
    // the entire image back into JS tile by tile on the first brush stroke.
    mask.save();
    mask.globalCompositeOperation = "copy";
    mask.fillStyle = MASK_COLOR;
    mask.fillRect(0, 0, this.width, this.height);
    mask.globalCompositeOperation = "destination-out";
    mask.drawImage(baseImage, 0, 0);
    mask.restore();
  }

  transaction(layer) {
    return { layer, tiles: new Map(), bytes: 0, tooLarge: false };
  }

  remember(action, tile, snapshot) {
    const key = `${tile.x},${tile.y}`;
    if (action.tooLarge || action.tiles.has(key)) return;
    action.bytes += tile.width * tile.height * 4;
    if (action.bytes > MAX_HISTORY_BYTES) {
      action.tiles.clear();
      action.tooLarge = true;
      return;
    }
    const { x, y, width, height } = tile;
    if (this.tiled) {
      action.tiles.set(key, this.contexts[action.layer].snapshotBlock(x, y));
      return;
    }
    const pixels = snapshot ?? this.contexts[action.layer].getImageData(x, y, width, height);
    action.tiles.set(key, { x, y, pixels });
  }

  commit(action) {
    if (!action.tiles.size && !action.tooLarge) return false;
    if (this.tiled) this.contexts[action.layer].flush();
    if (action.layer === "mask") this.maskRevision++;
    this.dirtyLayers.add(action.layer);
    if (action.tooLarge) {
      if (action.layer === "mask") this.automaticMask = false;
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      return true;
    }
    this.pushHistory(action, action.layer === "mask" ? false : undefined);
    return true;
  }

  pushHistory(action, automaticMask) {
    if (automaticMask !== undefined) {
      action.maskState = { before: this.automaticMask, after: automaticMask, alpha: this.useSourceAlpha };
      this.automaticMask = automaticMask;
    }
    this.redoStack.length = 0;
    this.undoStack.push(action);
    let bytes = this.undoStack.reduce((sum, step) => sum + step.bytes, 0);
    while (this.undoStack.length > MAX_HISTORY_STEPS || bytes > MAX_HISTORY_BYTES) {
      bytes -= this.undoStack.shift().bytes;
    }
  }

  recordChange(undo, redo, bytes = 0, automaticMask) {
    this.pushHistory({ undo, redo, bytes }, automaticMask);
  }

  swapTiles(action) {
    if (action.layer === "mask") this.maskRevision++;
    const context = this.contexts[action.layer];
    for (const tile of action.tiles.values()) {
      if (this.tiled) {
        context.swapBlock(tile);
        continue;
      }
      const { x, y, pixels } = tile;
      tile.pixels = context.getImageData(x, y, pixels.width, pixels.height);
      context.putImageData(pixels, x, y);
    }
    if (this.tiled) context.flush();
    this.dirtyLayers.add(action.layer);
  }

  swap(from, to, direction) {
    const action = from.pop();
    if (!action) return;
    // A stroke stores only changed tiles. Replay on its original alpha
    // baseline, even if the user has since changed the background setting.
    const state = action.maskState;
    if (state && this.automaticMask && state.alpha !== this.useSourceAlpha) {
      this.restoreSourceMask(this.baseImage, state.alpha);
    }
    if (state) this.automaticMask = direction === "undo" ? state.before : state.after;
    if (action[direction]) action[direction]();
    else this.swapTiles(action);
    if (state && this.automaticMask && state.alpha !== this.useSourceAlpha) {
      this.restoreSourceMask(this.baseImage);
    }
    to.push(action);
  }

  undo() { this.swap(this.undoStack, this.redoStack, "undo"); }
  redo() { this.swap(this.redoStack, this.undoStack, "redo"); }

  resetToSource(baseImage, undoSettings, redoSettings) {
    this.baseImage = baseImage;
    if (this.tiled) {
      const { mask, paint } = this.contexts;
      const unchanged = this.automaticMask && mask.source === (this.useSourceAlpha ? baseImage : null);
      const oldMask = unchanged ? null : mask.snapshot();
      const oldPaint = paint.blocks.size || paint.source ? paint.snapshot() : null;
      const bytes = (oldMask?.bytes ?? 0) + (oldPaint?.bytes ?? 0);
      if (bytes > MAX_HISTORY_BYTES) return false;
      const changed = () => {
        if (oldMask) {
          this.maskRevision++;
          this.dirtyLayers.add("mask");
        }
        if (oldPaint) this.dirtyLayers.add("paint");
      };
      const redo = () => {
        if (oldPaint) this.clearLayer("paint");
        if (oldMask) this.restoreSourceMask(baseImage);
        changed();
        redoSettings();
      };
      this.recordChange(() => {
        oldMask?.restore();
        oldPaint?.restore();
        changed();
        undoSettings();
      }, redo, bytes, true);
      redo();
      return true;
    }
    const scratch = document.createElement("canvas");
    scratch.width = scratch.height = TILE_SIZE;
    const source = scratch.getContext("2d", { willReadFrequently: true });
    const paint = this.transaction("paint");
    const mask = this.transaction("mask");
    let bytes = 0;
    for (const tile of tiles(this.width, this.height)) {
      const { x, y, width, height } = tile;
      const painted = this.contexts.paint.getImageData(x, y, width, height);
      if (coverage(painted)) {
        bytes += painted.data.byteLength;
        if (bytes > MAX_HISTORY_BYTES) return false;
        this.remember(paint, tile, painted);
      }

      const edited = this.contexts.mask.getImageData(x, y, width, height);
      let original;
      if (this.useSourceAlpha) {
        source.clearRect(0, 0, width, height);
        source.drawImage(baseImage, x, y, width, height, 0, 0, width, height);
        original = source.getImageData(0, 0, width, height);
      }
      for (let index = 3; index < edited.data.length; index += 4) {
        if (edited.data[index] === (original ? 255 - original.data[index] : 0)) continue;
        bytes += edited.data.byteLength;
        if (bytes > MAX_HISTORY_BYTES) return false;
        this.remember(mask, tile, edited);
        break;
      }
    }

    const changed = [paint, mask].filter(action => action.tiles.size || (action === mask && !this.automaticMask));
    if (paint.tiles.size) this.clearLayer("paint");
    if (mask.tiles.size) {
      this.restoreSourceMask(baseImage);
      this.maskRevision++;
    }
    const swapLayers = () => {
      for (const action of changed) this.swapTiles(action);
    };
    for (const action of changed) this.dirtyLayers.add(action.layer);
    this.recordChange(() => { swapLayers(); undoSettings(); }, () => { swapLayers(); redoSettings(); }, bytes, true);
    redoSettings();
    return true;
  }

  beginStroke(layer, settings, point) {
    const size = Math.max(1, Math.ceil(settings.size));
    const { hardness, shape } = settings;
    const color = layer === "mask" ? MASK_COLOR : settings.color;
    // Cap the raster at 4 MiB even for a 4096 px soft brush.
    const large = size > 2 * TILE_SIZE;
    const tip = large && hardness === 1
      ? null : brushTip(Math.min(size, MAX_TIP_EDGE), hardness, color, shape);
    this.stroke = {
      action: this.transaction(layer),
      tip, size, shape, color, large,
      core: hardness === 1 ? size / 2 : Math.max(0, size / 2 * hardness - Math.ceil(size / MAX_TIP_EDGE)),
      covered: this.tiled && large && settings.flow === 1 ? new Set() : null,
      flow: settings.flow, erase: settings.erase,
      spacing: Math.max(1, size * 0.18),
      nextStamp: 0,
      last: null,
    };
    this.moveStroke(point);
  }

  drawBrushSegment(stroke, begin, end, length, offset, spacing) {
    const { action, size } = stroke;
    const context = this.contexts[action.layer];
    // A small transformed layer can map a short screen drag to millions
    // of source pixels. Skip off-layer dabs without shifting stamp spacing.
    const radius = size / 2 + 1;
    let limit = length;
    const outside = p => p.x < -radius || p.x > this.width + radius ||
      p.y < -radius || p.y > this.height + radius;
    if (outside(begin) || outside(end)) {
      let start = 0;
      for (const [a, b, max] of [[begin.x, end.x, this.width], [begin.y, end.y, this.height]]) {
        if (a === b) {
          if (a < -radius || a > max + radius) limit = -1;
          continue;
        }
        const enter = (-radius - a) * length / (b - a);
        const exit = (max + radius - a) * length / (b - a);
        start = Math.max(start, Math.min(enter, exit));
        limit = Math.min(limit, Math.max(enter, exit));
      }
      if (start > offset && start <= limit) offset += Math.ceil((start - offset) / spacing) * spacing;
      if (start > limit) limit = -1;
    }
    const operation = stroke.erase ? "destination-out" : "source-over";
    if (!this.tiled) {
      context.save();
      context.globalAlpha = stroke.flow;
      context.globalCompositeOperation = operation;
    }
    for (; offset <= limit; offset += spacing) {
      const weight = length ? offset / length : 0;
      const x = begin.x + (end.x - begin.x) * weight - size / 2;
      const y = begin.y + (end.y - begin.y) * weight - size / 2;
      for (const tile of tiles(this.width, this.height, { x, y, width: size, height: size })) {
        const coverage = this.tiled && stroke.large ? brushTileCoverage(context, stroke, tile, x, y) : "partial";
        if (coverage === "skip") continue;
        this.remember(action, tile);
        const target = this.tiled && context.edit(tile.x, tile.y);
        if (target) {
          if (coverage === "solid") {
            if (stroke.erase) target.clearRect(0, 0, tile.width, tile.height);
            else {
              target.fillStyle = stroke.color;
              target.fillRect(0, 0, tile.width, tile.height);
            }
            continue;
          }
          target.save();
          target.globalAlpha = stroke.flow;
          target.globalCompositeOperation = operation;
          stampBrush(target, stroke, x - tile.x, y - tile.y);
          target.restore();
        }
      }
      if (!this.tiled) stampBrush(context, stroke, x, y);
    }
    if (!this.tiled) context.restore();
    if (offset <= length) offset += (Math.floor((length - offset) / spacing) + 1) * spacing;
    return offset - length;
  }

  moveStroke(point) {
    const stroke = this.stroke;
    if (!stroke) return;
    const last = stroke.last || point;
    const distance = Math.hypot(point.x - last.x, point.y - last.y);
    if (stroke.nextStamp <= distance) {
      stroke.nextStamp = this.drawBrushSegment(stroke, last, point, distance, stroke.nextStamp, stroke.spacing);
    } else {
      stroke.nextStamp -= distance;
    }
    stroke.last = point;
  }

  endStroke() {
    const stroke = this.stroke;
    if (!stroke) return;
    if (stroke.last && stroke.nextStamp < stroke.spacing / 2) {
      this.drawBrushSegment(stroke, stroke.last, stroke.last, 0, 0, stroke.spacing);
    }
    this.commit(stroke.action);
    this.stroke = null;
  }

  resetTiledLayer(layer, solid = false) {
    const ctx = this.contexts[layer];
    const previous = ctx.snapshot();
    const changed = () => {
      if (layer === "mask") this.maskRevision++;
      this.dirtyLayers.add(layer);
    };
    const redo = () => { ctx.reset(null, solid); changed(); };
    this.recordChange(() => { previous.restore(); changed(); }, redo, previous.bytes, layer === "mask" ? false : undefined);
    redo();
    return true;
  }

  clear(layer) {
    if (this.tiled) return this.resetTiledLayer(layer);
    const action = this.transaction(layer);
    for (const tile of tiles(this.width, this.height)) this.remember(action, tile);
    this.clearLayer(layer);
    this.commit(action);
  }

  invertMask() {
    if (this.tiled) {
      const invert = () => {
        this.contexts.mask.invert();
        this.maskRevision++;
        this.dirtyLayers.add("mask");
      };
      invert();
      this.recordChange(invert, invert, 0, false);
      return;
    }
    const action = this.transaction("mask");
    const context = this.contexts.mask;
    for (const tile of tiles(this.width, this.height)) {
      this.remember(action, tile);
      const { x, y, width, height } = tile;
      const pixels = context.getImageData(x, y, width, height);
      invertAlpha(pixels);
      context.putImageData(pixels, x, y);
    }
    this.commit(action);
  }

  applyMaskAlpha(alpha, area) {
    const action = this.transaction("mask");
    const context = this.contexts.mask;
    for (const tile of tiles(this.width, this.height, area)) {
      const { x, y, width, height } = tile;
      const before = context.getImageData(x, y, width, height);
      let after;
      let offset = 0;
      for (let row = y; row < y + height; row++) {
        const start = row * this.width + x;
        const end = start + width;
        for (let pixel = start; pixel < end; pixel++, offset += 4) {
          if (before.data[offset + 3] === alpha[pixel]) continue;
          after ??= before.data.slice();
          setMaskPixel(after, offset, alpha[pixel]);
        }
      }
      if (!after) continue;
      this.remember(action, tile, before);
      context.putImageData(new ImageData(after, width, height), x, y);
    }
    return this.commit(action);
  }

  growMask(radius) {
    const distance = Math.round(radius);
    if (!Number.isFinite(distance) || distance <= 0) return false;
    const { width, height } = this;
    const context = this.contexts.mask;
    const { alpha, bounds } = readAlpha(width, height, (x, y, w, h) => context.getImageData(x, y, w, h));
    if (!bounds.right) return false;
    const full = bounds.left === 0 && bounds.top === 0 && bounds.right === width && bounds.bottom === height;
    if (full && !alpha.some((value) => value !== alpha[0])) return false;

    const left = Math.max(0, bounds.left - distance);
    const top = Math.max(0, bounds.top - distance);
    const right = Math.min(width, bounds.right + distance);
    const bottom = Math.min(height, bounds.bottom + distance);
    const area = { x: left, y: top, width: right - left, height: bottom - top };

    const scratch = new Uint8Array(alpha.length);
    const queue = new Int32Array(Math.max(area.width, area.height));
    const horizontal = Math.min(distance, area.width - 1);
    const vertical = Math.min(distance, area.height - 1);
    for (let y = top; y < bottom; y++) {
      maxLine(alpha, scratch, y * width + left, 1, area.width, horizontal, queue);
    }
    for (let x = left; x < right; x++) {
      maxLine(scratch, alpha, top * width + x, width, area.height, vertical, queue);
    }
    return this.applyMaskAlpha(alpha, area);
  }

  replaceMask(image) {
    if ((image?.naturalWidth ?? image?.width) !== this.width ||
        (image?.naturalHeight ?? image?.height) !== this.height) {
      throw new RangeError("分割遮罩与原图尺寸不一致");
    }
    const buffer = document.createElement("canvas");
    buffer.width = buffer.height = TILE_SIZE;
    const context = buffer.getContext("2d", { willReadFrequently: true });
    const { alpha } = readAlpha(this.width, this.height, (x, y, width, height) => {
      context.clearRect(0, 0, width, height);
      context.drawImage(image, x, y, width, height, 0, 0, width, height);
      return context.getImageData(0, 0, width, height);
    });
    return this.applyMaskAlpha(alpha);
  }

  fill(layer, color) {
    const action = this.transaction(layer);
    const context = this.contexts[layer];
    if (layer === "mask") {
      if (this.tiled) return this.resetTiledLayer(layer, true);
      for (const tile of tiles(this.width, this.height)) this.remember(action, tile);
      context.fillStyle = MASK_COLOR;
      context.fillRect(0, 0, this.width, this.height);
      return this.commit(action);
    }

    const buffer = document.createElement("canvas");
    buffer.width = buffer.height = TILE_SIZE;
    const scratch = buffer.getContext("2d");
    const mask = this.contexts.mask;
    for (const tile of tiles(this.width, this.height)) {
      const { x, y, width, height } = tile;
      const pixels = mask.getImageData(x, y, width, height);
      if (!coverage(pixels)) continue;
      this.remember(action, tile);
      scratch.putImageData(pixels, 0, 0);
      scratch.globalCompositeOperation = "source-in";
      scratch.fillStyle = color;
      scratch.fillRect(0, 0, width, height);
      if (this.tiled) context.edit(x, y).drawImage(buffer, 0, 0);
      else context.drawImage(buffer, 0, 0, width, height, x, y, width, height);
    }
    return this.commit(action);
  }

  dispose() {
    for (const canvas of Object.values(this.canvases)) canvas.width = canvas.height = 0;
    this.baseImage = null;
    this.contexts = {};
    this.undoStack.length = this.redoStack.length = 0;
    this.stroke = null;
  }
}
