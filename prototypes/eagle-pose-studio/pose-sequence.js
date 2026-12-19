import { makePoseZip, POSE_IMAGE_SIZE_RANGE } from './pose-format.js';

const MAX_FRAMES = 600;
const MAX_BYTES = 512 * 1024 * 1024;
const MODES = ['depth', 'white', 'pose'];

// makePoseZip streams each entry for its CRC, then reuses the Blob in the archive.
// Check cancellation there too, while a long sequence is being packaged.
class SequenceFile extends Blob {
  constructor(content, signal) {
    super([content]);
    this.signal = signal;
  }
  stream() {
    this.signal?.throwIfAborted();
    return super.stream();
  }
}

function encodePng(canvas, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      canvas.toBlob(blob => {
        signal?.removeEventListener('abort', cancel);
        if (blob?.size && blob.type === 'image/png') resolve(blob);
        else reject(new Error('无法生成序列 PNG，请降低输出分辨率。'));
      }, 'image/png');
    } catch (error) {
      signal?.removeEventListener('abort', cancel);
      reject(error);
    }
  });
}

/** Export the active model's K-frame timeline, including its last tick when sampled. */
export async function exportPoseSequence(scene, { signal, onProgress, mode = 'all', step = 1 } = {}) {
  signal?.throwIfAborted();
  if (mode !== 'all' && !MODES.includes(mode)) throw new RangeError('请选择白模、深度、OpenPose 或全部序列。');
  const clip = scene.getClip();
  if (!Array.isArray(clip?.keys) || clip.keys.length < 2) throw new Error('请先为当前角色设置至少两个 K 帧。');
  const last = Math.round(clip.duration * clip.fps);
  if (!Number.isInteger(clip.fps) || clip.fps <= 0 || !Number.isFinite(clip.duration) || !Number.isSafeInteger(last) || Math.abs(last - clip.duration * clip.fps) > 1e-7 || last < 1) {
    throw new RangeError('时间轴帧率或时长无效。');
  }
  if (!Number.isInteger(step) || step < 1 || step > last) throw new RangeError('采样间隔必须是时间轴范围内的正整数。');
  const total = Math.floor(last / step) + 1;
  if (total > MAX_FRAMES) throw new RangeError(`最多导出 ${MAX_FRAMES} 帧，请增大采样间隔或缩短时间轴。`);

  const original = scene.getState();
  // Match rig.js readClips before the first seek so setState can restore the
  // normalized keys, including defaults expanded from a compact imported clip.
  if (JSON.stringify(original.keyframes ?? {}).length > 2_500_000) {
    throw new RangeError('关键帧数据过大，请减少关键帧数量。');
  }
  const [min, max] = POSE_IMAGE_SIZE_RANGE;
  const size = original.image_size;
  if (!Array.isArray(size) || size.length !== 2 || !size.every(n => Number.isInteger(n) && n >= min && n <= max)) {
    throw new RangeError('输出图像尺寸无效，请检查工作台中的宽高。');
  }
  const modes = mode === 'all' ? MODES : [mode];
  const entries = [];
  const frames = [];
  let bytes = 0;
  function add(name, content) {
    signal?.throwIfAborted();
    const data = new SequenceFile(content, signal);
    bytes += data.size;
    if (bytes > MAX_BYTES) throw new RangeError('序列超过 512 MiB，请增大采样间隔、降低分辨率或减少输出类型。');
    entries.push({ name, data });
    return name;
  }

  const canvas = document.createElement('canvas');
  try {
    for (let index = 0; index < total; index++) {
      signal?.throwIfAborted();
      const sourceFrame = index * step;
      const stem = 'frame_' + String(index + 1).padStart(5, '0');
      const assets = {};
      scene.seekClip(sourceFrame);

      // The pose layout needs a depth silhouette even for white/pose-only exports.
      // Always capture depth first and reuse one full-size canvas for every pass.
      scene.renderOutput('depth', canvas);
      const { shots: _shots, activeShot: _shot, keyframes: _clips, ...pose } =
        scene.exportState(canvas, { includeTimeline: false });
      if (index === 0) {
        add('eagle-motion.json', JSON.stringify({ ...pose, keyframes: { [clip.model]: { ...clip, frame: 0 } } }));
      }
      assets.eagle = add('eagle/' + stem + '.json', JSON.stringify(pose));
      for (const kind of modes) {
        if (kind !== 'depth') scene.renderOutput(kind, canvas);
        if (canvas.width !== size[0] || canvas.height !== size[1]) throw new Error('输出尺寸发生变化，请重新导出。');
        assets[kind] = add(kind + '/' + stem + '.png', await encodePng(canvas, signal));
      }
      frames.push({ number: index + 1, source_frame: sourceFrame, time: sourceFrame / clip.fps, assets });
      onProgress?.({ completed: index + 1, total });
    }
  } finally {
    canvas.width = canvas.height = 0;
    scene.setState(original);
  }

  add('manifest.json', JSON.stringify({
    schema: 'eagle-pose-sequence', version: 1, model: clip.model, image_size: size,
    source_fps: clip.fps, fps: clip.fps / step, step, source_duration: clip.duration, duration: total * step / clip.fps,
    count: total, first_frame_number: 1, modes, motion: 'eagle-motion.json', frames,
  }, null, 2));
  const archive = await makePoseZip(entries);
  signal?.throwIfAborted();
  if (archive.size > MAX_BYTES) throw new RangeError('ZIP 超过 512 MiB，请降低分辨率或增大采样间隔。');
  return archive;
}
