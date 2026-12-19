const previewFrames = 48;
const maxShortSide = 512;
const maxLongSide = 960;
const mediaTimeout = 8_000;
const invalidVideo = '浏览器无法读取这个视频。请选择可解码的 MP4 或 WebM。';

function abortReason(signal) {
  return signal.reason ?? new DOMException('视频识别已取消。', 'AbortError');
}

function checkAbort(signal) {
  if (signal?.aborted) throw abortReason(signal);
}

function waitForVideo(video, event, ready, signal, start) {
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      video.removeEventListener(event, onReady);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onReady = () => { if (ready()) finish(); };
    const onError = () => finish(new Error(invalidVideo));
    const onAbort = () => finish(abortReason(signal));
    const timer = setTimeout(() => finish(new Error('等待视频解码超时。')), mediaTimeout);
    video.addEventListener(event, onReady);
    video.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      checkAbort(signal);
      if (video.error) onError();
      else {
        start?.();
        onReady();
      }
    } catch (error) {
      finish(error);
    }
  });
}

function withAbort(action, signal) {
  if (!signal) return Promise.resolve().then(action);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve().then(() => {
      checkAbort(signal);
      return action();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function seekFrame(video, time, signal) {
  if (Math.abs(video.currentTime - time) > 1e-5) {
    await waitForVideo(video, 'seeked', () => !video.seeking && Math.abs(video.currentTime - time) <= .01, signal,
      () => { video.currentTime = time; });
  }
  await waitForVideo(video, 'loadeddata', () => video.readyState >= 2, signal);
}

function frameBlob(canvas, context, video, signal) {
  return withAbort(() => new Promise((resolve, reject) => {
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('无法编码当前视频帧。'));
    }, 'image/jpeg', .88);
  }), signal);
}

/**
 * Sample one local clip. Frame times are relative to its starting position;
 * detect receives the source timestamp and cancellation signal as context.
 */
export async function sampleVideoPose(file, { fps = 4, start = 0, duration, signal, detect, onProgress, extended = false } = {}) {
  checkAbort(signal);
  if (!(file instanceof Blob) || !file.size) throw new TypeError('请选择一份本机视频。');
  if (typeof detect !== 'function') throw new TypeError('需要视频帧姿态识别函数。');
  const maxFrames = extended ? 480 : previewFrames;
  const maxFps = extended ? 30 : 8;
  if (!Number.isFinite(fps) || fps < 2 || fps > maxFps) throw new RangeError('采样帧率必须在 2–' + maxFps + ' FPS 之间。');
  if (!Number.isFinite(start) || start < 0) throw new RangeError('视频起始时间必须大于或等于零。');
  if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) {
    throw new RangeError('视频片段时长必须大于零。');
  }

  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  const url = URL.createObjectURL(file);
  try {
    await waitForVideo(video, 'loadedmetadata', () => video.readyState >= 1, signal, () => { video.src = url; });
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) {
      throw new Error('无法读取视频时长或图像尺寸。');
    }
    if (start >= video.duration) throw new RangeError('视频起始时间已到达文件末尾。');
    const available = Math.min(duration ?? video.duration, video.duration - start);
    if (extended && (available > 60 || available * fps > maxFrames + 1e-8)) {
      throw new RangeError('每次最多识别 60 秒、480 帧。请缩短片段或降低采样帧率。');
    }
    const span = Math.min(available, maxFrames / fps);
    const total = Math.min(maxFrames, Math.max(1, Math.ceil(span * fps - 1e-9)));
    const canvas = document.createElement('canvas');
    const width = video.videoWidth;
    const height = video.videoHeight;
    const scale = Math.min(1, maxShortSide / Math.min(width, height), maxLongSide / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('浏览器无法创建视频抽帧画布。');

    const frames = [];
    const failed = [];
    for (let index = 0; index < total; index++) {
      const time = index / fps;
      const sourceTime = start + time;
      try {
        await seekFrame(video, sourceTime, signal);
        const blob = await frameBlob(canvas, context, video, signal);
        const pose = await withAbort(() => detect(blob, { signal, time, sourceTime }), signal);
        if (pose == null) throw new Error('该帧没有返回姿态。');
        frames.push({ time, pose });
      } catch (error) {
        checkAbort(signal);
        failed.push({ time, message: error?.message || '该帧识别失败。' });
      }
      onProgress?.({ completed: index + 1, total, time, failed: failed.length });
    }
    checkAbort(signal);
    return { duration: span, frames, failed };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}


/** IMAGE batches have no intrinsic time base. Use the upstream rate or the editor override. */
export async function sampleImageBatch(images, { sourceFps, fps, start, duration, detect, signal, onProgress }) {
  if (!Array.isArray(images) || !images.length || images.length > 480 ||
      !images.every(image => image instanceof Blob && image.size && image.type.startsWith('image/'))) {
    throw new TypeError('图像序列无效，每次最多 480 帧。');
  }
  if (![sourceFps, fps, start, duration].every(Number.isFinite) ||
      sourceFps < 1 || sourceFps > 240 || fps < 2 || fps > 30 || start < 0 || duration <= 0 || duration > 60) {
    throw new RangeError('请检查序列帧率、起点和时长。');
  }
  const first = Math.ceil(start * sourceFps - 1e-8);
  const stop = Math.min(images.length, Math.ceil((start + duration) * sourceFps - 1e-8));
  if (first >= stop) throw new RangeError('片段起点已超出图像序列。');
  const stride = Math.max(1, sourceFps / fps);
  const indexes = [];
  for (let i = 0; first + Math.round(i * stride) < stop; ++i) indexes.push(first + Math.round(i * stride));
  if (indexes.at(-1) !== stop - 1) indexes.push(stop - 1);
  const frames = [], failed = [];
  for (const [n, index] of indexes.entries()) {
    checkAbort(signal);
    const time = (index - first) / sourceFps;
    try {
      const pose = await withAbort(() => detect(images[index], { signal, time, sourceTime: index / sourceFps }), signal);
      if (!pose) throw new Error('该帧没有返回姿态。');
      frames.push({ time, pose });
    } catch (error) {
      checkAbort(signal);
      failed.push({ time, message: error.message });
    }
    onProgress?.({ completed: n + 1, total: indexes.length, failed: failed.length, time });
  }
  return { duration: (stop - first) / sourceFps, frames, failed };
}
