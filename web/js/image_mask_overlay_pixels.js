import { ImageEditorSurface, layerPreviewScale } from "./image_mask_canvas.js";

// The overlay mask is independent of both the source alpha and the node's
// output mask. Its coordinates remain local when the layer is transformed.
export function createOverlayPixels(image, maskImage = null) {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height) throw new Error("图层图像未加载");
  if (maskImage && (maskImage.naturalWidth !== width || maskImage.naturalHeight !== height)) {
    throw new Error("图层蒙版与图像尺寸不一致");
  }

  const element = document.createElement("canvas");
  const scale = layerPreviewScale(width, height);
  element.width = Math.max(1, Math.round(width * scale));
  element.height = Math.max(1, Math.round(height * scale));
  const display = element.getContext("2d", { willReadFrequently: true });
  display.imageSmoothingQuality = "high";
  display.drawImage(image, 0, 0, element.width, element.height);

  let surface = null;
  // Large overlays use the cached image for recovery. Release their full
  // decoded source once drawn. Exports reference the uploaded source file.
  let original = scale === 1 ? image : null;
  image = null;
  let inverted = false;
  let hasMask = !!maskImage;
  let dirty = null;

  function prepareMask() {
    if (surface) return;
    // Keep untouched layers cheap. Only an edited large image needs a
    // reusable downsampled source for restoring pixels under the brush.
    if (scale !== 1) {
      original = document.createElement("canvas");
      original.width = element.width;
      original.height = element.height;
      original.getContext("2d", { willReadFrequently: true }).drawImage(element, 0, 0);
    }
    surface = new ImageEditorSurface({ mask: document.createElement("canvas") }, { width, height }, { mask: maskImage }, false);
    if (!surface.tiled) maskImage = null;
  }

  function render(area) {
    const { width: w, height: h } = element;
    const x = area ? Math.max(0, Math.floor(area.left * w / width) - 2) : 0;
    const y = area ? Math.max(0, Math.floor(area.top * h / height) - 2) : 0;
    const right = area ? Math.min(w, Math.ceil(area.right * w / width) + 2) : w;
    const bottom = area ? Math.min(h, Math.ceil(area.bottom * h / height) + 2) : h;
    if (right <= x || bottom <= y) return;
    display.save();
    display.beginPath();
    display.rect(x, y, right - x, bottom - y);
    display.clip();
    display.clearRect(x, y, right - x, bottom - y);
    display.drawImage(original, 0, 0, w, h);
    display.globalCompositeOperation = inverted ? "destination-in" : "destination-out";
    display.drawImage(surface.canvases.mask, 0, 0, w, h);
    display.restore();
  }

  if (maskImage) {
    prepareMask();
    render();
  }

  function setInverted(value) {
    if (inverted === !!value) return;
    prepareMask();
    inverted = !!value;
    render();
  }

  function mark(point) {
    const radius = surface.stroke.size / 2 + 1;
    dirty ??= { left: width, top: height, right: 0, bottom: 0 };
    dirty.left = Math.min(dirty.left, point.x - radius);
    dirty.top = Math.min(dirty.top, point.y - radius);
    dirty.right = Math.max(dirty.right, point.x + radius);
    dirty.bottom = Math.max(dirty.bottom, point.y + radius);
  }

  function begin(settings, point) {
    if (settings.erase && !hasMask) return;
    prepareMask();
    surface.beginStroke("mask", settings, point);
    mark(point);
  }

  function move(point) {
    if (!surface?.stroke) return;
    if (!dirty) mark(surface.stroke.last);
    surface.moveStroke(point);
    mark(point);
  }

  function flush() {
    if (!dirty) return;
    surface.flushStroke();
    render(dirty);
    dirty = null;
  }

  function end() {
    if (!surface?.stroke) return null;
    mark(surface.stroke.last);
    const { action } = surface.stroke;
    surface.endStroke();
    flush();
    // Hand the tile snapshots to the editor's shared undo stack, keeping
    // the same byte budget and oversize-history cutoff as a native stroke.
    surface.undoStack.pop();
    if (!action.tiles.size && !action.tooLarge) return null;
    const before = hasMask;
    hasMask = true;
    const swap = (filled) => {
      surface.swapTiles(action);
      hasMask = filled;
      render();
    };
    return { bytes: action.bytes, undo: () => swap(before), redo: () => swap(true) };
  }

  async function exportMask() {
    if (!hasMask) return null;
    const canvas = surface.exportLayer("mask");
    const temporary = surface.tiled;
    try {
      return await new Promise((resolve, reject) => canvas.toBlob(
        blob => blob ? resolve(blob) : reject(new Error("无法编码图层蒙版")), "image/png"));
    } finally {
      if (temporary) canvas.width = canvas.height = 0;
    }
  }

  function hit(u, v) {
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return false;
    return display.getImageData(Math.floor(u * element.width), Math.floor(v * element.height), 1, 1).data[3] > 0;
  }

  function retainedBytes() {
    // Count cached pixels and live tiles retained by add/delete history.
    const displayBytes = 4 * element.width * element.height;
    const tiles = surface?.tiled ? surface.contexts.mask.snapshot().bytes : 0;
    return displayBytes * (1 + Number(!!original) + Number(!!surface)) + tiles +
      (maskImage ? 4 * width * height : 0);
  }

  function dispose() {
    surface?.dispose();
    if (original && scale !== 1) original.width = original.height = 0;
    element.width = element.height = 0;
    original = maskImage = surface = null;
  }

  return { element, setInverted, begin, move, flush, end, exportMask, hit, retainedBytes, dispose };
}
