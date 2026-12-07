import { normalizeRotation, REGION_COLORS, REGION_NAMES } from './layout-state.js';

const ARTBOARD_COLOR = '#1c2732';
const MAX_PREVIEW_PIXELS = 32 * 1024 * 1024;
const fontFamily = '"Microsoft YaHei UI", "Segoe UI", sans-serif';

async function loadImage(row, assetURL) {
  const url = await assetURL(row.assetId);
  if (!url) throw new Error(`找不到「${row.name || '参考图'}」的图片数据。`);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    throw new Error(`无法读取「${row.name || '参考图'}」的图片。`);
  }
  return image;
}

function rotateAboutCenter(context, row) {
  const angle = normalizeRotation(row.rotation);
  if (!angle) return;
  const centerX = row.x + row.width / 2;
  const centerY = row.y + row.height / 2;
  context.translate(centerX, centerY);
  context.rotate(angle * Math.PI / 180);
  context.translate(-centerX, -centerY);
}

function drawImage(context, row, image) {
  const dim = Math.max(0, Math.min(100, Number(row.dim) || 0));
  context.save();
  rotateAboutCenter(context, row);
  context.filter = `brightness(${100 - dim}%)`;
  context.drawImage(image, row.x, row.y, row.width, row.height);
  context.restore();
}

function drawLines(context, text, x, y, width, bottom, lineHeight) {
  if (width <= 0 || y >= bottom) return;
  const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    let line = '';
    for (const { segment } of segments.segment(paragraph)) {
      if (line && context.measureText(line + segment).width > width) {
        context.fillText(line, x, y);
        y += lineHeight;
        if (y >= bottom) return;
        line = segment;
      } else {
        line += segment;
      }
    }
    if (line) context.fillText(line, x, y);
    y += lineHeight;
    if (y >= bottom) return;
  }
}

function drawRegion(context, row, scale, textShadow) {
  const { x, y, width, height } = row;
  const line = Math.max(1, 1.5 * scale);
  const inset = 5 * scale;
  const badgeHeight = 22 * scale;
  const color = row.color || REGION_COLORS[row.type] || '#5ed6be';
  context.save();
  rotateAboutCenter(context, row);
  context.beginPath();
  context.rect(x, y, width, height);
  context.clip();
  context.fillStyle = color;
  context.globalAlpha = 0.08;
  context.fillRect(x, y, width, height);
  context.globalAlpha = 1;
  context.strokeStyle = color;
  context.lineWidth = line;
  context.strokeRect(x + line / 2, y + line / 2, Math.max(0, width - line), Math.max(0, height - line));

  const title = `${String(row.number ?? '').padStart(2, '0')}  ${REGION_NAMES[row.type] || ''}`;
  context.font = `700 ${12 * scale}px ${fontFamily}`;
  context.fillRect(x, y, context.measureText(title).width + inset * 2, badgeHeight);
  context.fillStyle = '#162128';
  context.textBaseline = 'middle';
  context.fillText(title, x + inset, y + badgeHeight / 2);

  const text = (row.type === 'text' ? row.text || row.caption : row.caption) || '';
  if (text) {
    const fontSize = 15 * scale;
    context.font = `500 ${fontSize}px ${fontFamily}`;
    context.textBaseline = 'top';
    context.fillStyle = '#f2f7ff';
    if (textShadow) {
      context.shadowColor = '#111a23';
      context.shadowBlur = 3 * scale;
    }
    drawLines(context, text, x + inset, y + badgeHeight + inset, width - inset * 2, y + height, fontSize * 1.35);
  }
  context.restore();
}

export async function renderPreview(state, assetURL) {
  const { width, height } = state;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('画布缺少有效的像素尺寸。');
  }
  if (width * height > MAX_PREVIEW_PIXELS) {
    throw new Error('画布过大，PNG 预览最多支持 32 Mi 像素。');
  }

  const imageRows = [state.original, ...state.backgrounds.slice().reverse()]
    .filter((row) => row && !row.hidden);
  const pendingImages = new Map();
  for (const row of imageRows) {
    if (!pendingImages.has(row.assetId)) pendingImages.set(row.assetId, loadImage(row, assetURL));
  }
  const images = await Promise.all(imageRows.map((row) => pendingImages.get(row.assetId)));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('浏览器无法创建 PNG 预览画布。');
  context.fillStyle = ARTBOARD_COLOR;
  context.fillRect(0, 0, width, height);
  for (const [index, row] of imageRows.entries()) drawImage(context, row, images[index]);

  const scale = Math.max(0.6, Math.min(3, Math.min(width, height) / 1024));
  for (const row of state.regions.slice().reverse()) {
    if (!row.hidden) drawRegion(context, row, scale, state.textShadow === true);
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('浏览器无法生成 PNG，请尝试缩小画布。'));
    }, 'image/png');
  });
}
