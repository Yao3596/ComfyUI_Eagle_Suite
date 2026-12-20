import {icon} from "./icons.js";
import {zipFiles} from "./pack.js";

const channels = {stage:"展台效果", product:"产品彩图", mask:"前景遮罩", depth:"深度图", clay:"白模图"};
const xyz = {x:[-1200,1200,0], y:[0,1200,0], z:[-1200,1200,0]};
const camera = {...xyz, y:[-1200,1200,78], yaw:[-1200,1200,0], pitch:[0,89,14], focal:[24,110,56], zoom:[35,200,100]};
const transform = {...xyz, rx:[-1200,1200,0], ry:[-1200,1200,0], rz:[-1200,1200,0], open:[0,100,0]};
const angles = new Set(["yaw","rx","ry","rz"]);
const wrap = n => ((n + 180) % 360 + 360) % 360 - 180;
const clamp = (n, lo, hi, fallback) => Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
const integer = (...args) => Math.round(clamp(...args));
const maxFrames = 600;
const defaults = () => ({
  frame:1, frames:72, fps:24, channel:"stage", orbit:false, ease:false, keys:[],
});

function pose(source, fields) {
  const result = {};
  for (const [name, bounds] of Object.entries(fields)) {
    if ((name === "rx" || name === "rz") && source[name] == null) continue;
    result[name] = clamp(source[name], ...bounds);
  }
  return result;
}

// The scene loader assigns fresh object IDs. Only bring tracks for known
// objects across, with the same positional mapping used by the scene loader.
export function validMotion(input, originalObjects = [], normalizedObjects = []) {
  const m = defaults();
  if (!input || typeof input !== "object") return m;
  m.frames = integer(input.frames, 2, maxFrames, m.frames);
  m.fps = integer(input.fps, 1, 60, m.fps);
  m.frame = integer(input.frame, 1, m.frames, 1);
  if (Object.hasOwn(channels, input.channel)) m.channel = input.channel;
  m.ease = input.ease === true;
  const keys = new Map();
  for (const key of Array.isArray(input.keys) ? input.keys.slice(0, maxFrames) : []) {
    if (!Number.isInteger(key?.frame) || key.frame < 1 || key.frame > m.frames ||
        !key.cam || typeof key.cam !== "object") continue;
    const objects = {};
    normalizedObjects.forEach((obj, i) => {
      const old = originalObjects[i]?.id;
      if (typeof old !== "string" || !Object.hasOwn(key.objects ?? {}, old)) return;
      const source = key.objects[old];
      if (source && typeof source === "object") objects[obj.id] = pose(source, transform);
    });
    keys.set(key.frame, {frame:key.frame, cam:pose(key.cam, camera), objects});
  }
  m.keys = [...keys.values()].sort((a,b) => a.frame - b.frame);
  m.orbit = m.keys.length > 0 && input.orbit === true;
  return m;
}

// A full orbit samples [0, 360), so the start isn't duplicated at the end.
const orbitOffset = (m, frame) => m.orbit ? 360 * (frame - 1) / m.frames : 0;

export function recordFrame(state) {
  const m = state.motion;
  const cam = pose(state.cam, camera);
  if (m.orbit) cam.yaw = wrap(cam.yaw - orbitOffset(m, m.frame));
  const objects = Object.fromEntries(state.objects.map(o => [o.id, pose(o, transform)]));
  m.keys = m.keys.filter(k => k.frame !== m.frame);
  m.keys.push({frame:m.frame, cam, objects});
  m.keys.sort((a,b) => a.frame - b.frame);
}

// Find the two adjacent samples on each track. A prop added halfway through
// the edit may not have been present in the first saved key.
function sample(m, frame, dest, id) {
  let left, right;
  for (const k of m.keys) {
    if (id !== undefined && !k.objects[id]) continue;
    if (k.frame <= frame) left = k;
    if (k.frame >= frame) { right = k; break; }
  }
  left ??= right;
  right ??= left;
  if (!left) return;
  const a = id === undefined ? left.cam : left.objects[id];
  const b = id === undefined ? right.cam : right.objects[id];
  let t = left === right ? 0 : (frame - left.frame) / (right.frame - left.frame);
  if (m.ease) t = t*t*(3 - 2*t);
  for (const name in a) {
    const start = a[name], end = b[name] ?? start;
    if (!t || start === end) dest[name] = start;
    else if (angles.has(name)) {
      const delta = end - start;
      dest[name] = wrap(start + (Math.abs(delta) <= 180 ? delta : wrap(delta)) * t);
    } else dest[name] = start + (end - start) * t;
  }
}

export function applyFrame(state, frame) {
  const m = state.motion;
  m.frame = integer(frame, 1, m.frames, m.frame);
  if (!m.keys.length) return;
  sample(m, m.frame, state.cam);
  if (m.orbit) state.cam.yaw = wrap(state.cam.yaw + orbitOffset(m, m.frame));
  for (const o of state.objects) sample(m, m.frame, o, o.id);
}

export function retime(m, count) {
  // Keep every key, even when downsampling would otherwise merge neighbours.
  const frames = integer(count, Math.max(2, m.keys.length), maxFrames, m.frames);
  const scale = n => 1 + Math.round((n-1) * (frames-1) / (m.frames-1));
  let previous = 0;
  const atKey = m.keys.find(k => k.frame === m.frame);
  m.keys.forEach((key, i) => {
    key.frame = clamp(scale(key.frame), previous + 1, frames - m.keys.length + i + 1);
    previous = key.frame;
  });
  m.frame = atKey?.frame ?? scale(m.frame);
  m.frames = frames;
}

const byId = id => document.getElementById(id);
const selected = (v, target) => v === target ? " selected" : "";
const paths = {
  play:"M7 4 20 12 7 20Z", pause:"M8 5v14M16 5v14",
  prev:"M6 5v14M18 5 9 12l9 7", next:"M18 5v14M6 5l9 7-9 7",
  key:"M12 2 22 12 12 22 2 12Z", orbit:"M20 9a9 4.5 0 1 0 1 5M15 9h5V4M12 5v14",
};
const glyph = k => `<svg class="ic" viewBox="0 0 24 24" fill="${k==="play"?"currentColor":"none"}" stroke="currentColor" stroke-width="${k==="pause"?3:1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`;
const button = (k, label) => `<button data-motion="${k}" title="${label}" aria-label="${label}" class="icon bare">${glyph(k)}</button>`;
const playable = m => m.orbit || m.keys.length >= 2;

export function makeMotion({getState, change, paint, capture, download, toast, setBusy, settled}) {
  let tick = 0, exporting = false;
  const current = () => getState().motion ?? defaults();
  const edit = fn => {
    stop();
    change(() => {
      const state = getState();
      state.motion ??= defaults();
      fn(state.motion, state);
    });
  };

  function html() {
    const m = current(), s = getState();
    return `<div id="motion-panel">
      <section>
        <div class="heading"><h3>动画设置</h3><div class="grow"></div><span class="sm">${(m.frames/m.fps).toFixed(2)} 秒</span></div>
        <div class="motion-numbers">
          <label>总帧数<input type="number" data-motion-field="frames" min="2" max="${maxFrames}" value="${m.frames}"></label>
          <label>帧率<input type="number" data-motion-field="fps" min="1" max="60" value="${m.fps}"><small>fps</small></label>
        </div>
        <button data-motion="orbit" aria-pressed="${m.orbit}">${glyph("orbit")}相机环绕 360°</button>
        <div class="segments"><button data-motion="linear" class="${m.ease?"":"on"}">线性</button><button data-motion="ease" class="${m.ease?"on":""}">缓入缓出</button></div>
      </section>
      <section>
        <div class="heading"><h3>关键帧</h3><div class="grow"></div><span class="sm">${m.keys.length} 个</span></div>
        <div class="row motion-keyrow">
          <label for="motion-frame">当前帧</label><input type="number" min="1" max="${m.frames}" id="motion-frame" data-motion-field="frame" value="${m.frame}">
          <select aria-label="跳转至关键帧" id="motion-keys" data-motion-field="jump" ${m.keys.length?"":"disabled"}><option value="">跳转至…</option>${m.keys.map(k=>`<option value="${k.frame}">第 ${k.frame} 帧</option>`).join("")}</select>
        </div>
        <div class="row motion-actions">
          <button data-motion="key">${glyph("key")}<span id="motion-key-text">记录关键帧</span></button>
          <button data-motion="delete" class="icon" title="删除当前关键帧" aria-label="删除当前关键帧">${icon("trash")}</button>
        </div>
        <p>记录相机、物体位置、旋转与开合度。拖到下一帧，调整场景后再次记录。</p>
      </section>
      <section>
        <div class="heading"><h3>PNG 帧序列</h3><div class="grow"></div><span class="sm">${s.width} × ${s.height}</span></div>
        <div class="row"><label for="motion-pass">输出通道</label>
          <select id="motion-pass" data-motion-field="channel">${Object.entries(channels).map(([k,v])=>`<option value="${k}"${selected(k,m.channel)}>${v}</option>`).join("")}</select>
        </div>
        <button class="primary" data-motion="export" ${playable(m)?"":"disabled"}>${icon("download")}导出帧序列 ZIP</button>
        <p>${playable(m)?`按已记录的动画导出 ${m.frames} 张 PNG。`:"开启环绕或记录至少两个关键帧，即可播放与导出。"}</p>
      </section>
    </div>`;
  }

  function controls() {
    const panel = byId("motion-panel");
    if (!panel) return;
    const m = current(), keyed = m.keys.some(k => k.frame === m.frame);
    byId("motion-frame").value = m.frame;
    byId("motion-keys").value = keyed ? m.frame : "";
    byId("motion-key-text").textContent = keyed ? "更新关键帧" : "记录关键帧";
    panel.querySelector('[data-motion="delete"]').disabled = !keyed;
    const scrub = byId("motion-scrub");
    if (!scrub) return;
    scrub.value = m.frame;
    scrub.style.setProperty("--pct", (m.frame - 1) / (m.frames - 1) * 100 + "%");
    byId("motion-position").textContent = `${m.frame} / ${m.frames}`;
    const play = byId("timeline").querySelector('[data-motion="play"]');
    const label = tick ? "暂停" : "播放";
    if (play.title !== label) {
      play.innerHTML = glyph(tick ? "pause" : "play");
      play.title = label;
      play.setAttribute("aria-label", label);
    }
    play.disabled = !playable(m);
  }

  function refresh() {
    const timeline = byId("timeline");
    if (!timeline) return;
    timeline.hidden = !byId("motion-panel");
    if (timeline.hidden) { stop(); timeline.replaceChildren(); return; }
    const m = current();
    timeline.innerHTML = `${button("prev","上一帧")}${button("play","播放")}${button("next","下一帧")}
      <div class="motion-track"><input id="motion-scrub" aria-label="动画时间轴" type="range" min="1" max="${m.frames}" value="${m.frame}">
      <div class="motion-marks">${m.keys.map(k=>`<button title="第 ${k.frame} 帧" data-motion="jump" data-frame="${k.frame}" style="left:${100*(k.frame-1)/(m.frames-1)}%"></button>`).join("")}</div></div>
      <output id="motion-position"></output>`;
    controls();
  }

  function seek(frame) {
    const s = getState();
    s.motion ??= defaults();
    applyFrame(s, frame);
    controls();
    paint();
  }

  function stop() {
    if (!tick) return;
    cancelAnimationFrame(tick);
    tick = 0;
    controls();
    settled?.();
  }

  function play() {
    if (tick) { stop(); return; }
    const m = current();
    if (!playable(m)) return;
    const start = performance.now(), first = m.frame === m.frames ? 1 : m.frame;
    const step = now => {
      if (current() !== m || !byId("motion-panel")) { stop(); return; }
      const elapsed = Math.max(0, now - start);
      const frame = 1 + ((first - 1 + Math.floor(elapsed * m.fps / 1000)) % m.frames);
      if (m.frame !== frame) seek(frame);
      tick = requestAnimationFrame(step);
    };
    tick = requestAnimationFrame(step);
    seek(first);
  }

  // Drive capture from the exact animation samples rather than wall time.
  // Restore the editor pose even for an unrecorded edit, failure or cancel.
  async function exportSequence() {
    stop();
    const state = getState(), m = current();
    if (exporting || !playable(m)) return;
    if (m.channel !== "stage" && !state.objects.some(o => o.product && o.visible)) {
      toast("此通道需要至少一个可见的产品。");
      return;
    }
    const original = {cam:state.cam, objects:state.objects, frame:m.frame};
    const dialog = document.createElement("dialog");
    dialog.className = "motion-progress";
    dialog.innerHTML = `<h3>导出${channels[m.channel]} · ${m.fps} fps</h3><progress max="${m.frames}" value="0"></progress><div class="row"><output aria-live="polite"></output><div class="grow"></div><button>取消导出</button></div>`;
    const meter = dialog.querySelector("progress"), status = dialog.querySelector("output");
    let cancelled = false;
    dialog.oncancel = e => { e.preventDefault(); cancelled = true; };
    dialog.querySelector("button").onclick = () => { cancelled = true; };
    exporting = true;
    try {
      setBusy(true);
      document.body.append(dialog);
      dialog.showModal();
      state.cam = {...state.cam};
      state.objects = state.objects.map(o => ({...o}));
      const entries = [];
      for (let frame = 1; frame <= m.frames; frame++) {
        if (cancelled) return;
        status.textContent = `正在渲染 ${frame} / ${m.frames}`;
        applyFrame(state, frame);
        const png = await capture(m.channel);
        entries.push([`${m.channel}_${String(frame).padStart(4,"0")}.png`,png]);
        meter.value = frame;
      }
      if (cancelled) return;
      status.textContent = "正在打包 PNG…";
      const zip = await zipFiles(entries);
      if (cancelled) return;
      download(zip, `包装工作台-${m.channel}-${m.frames}帧-${m.fps}fps.zip`);
      toast(`已导出 ${m.frames} 张${channels[m.channel]} PNG。`);
    } catch (error) {
      toast(`导出失败，${error.message}`);
    } finally {
      state.cam = original.cam;
      state.objects = original.objects;
      m.frame = original.frame;
      dialog.close();
      dialog.remove();
      exporting = false;
      setBusy(false);
      paint();
      settled?.();
      if (cancelled) toast("已取消导出。");
    }
  }

  document.addEventListener("pointerdown", e => {
    if (tick && !e.target.closest('[data-motion="play"]')) stop();
  }, true);
  document.addEventListener("input", e => {
    if (exporting || e.target.id !== "motion-scrub") return;
    stop();
    seek(e.target.valueAsNumber);
  });
  document.addEventListener("change", e => {
    const field = e.target.dataset.motionField;
    if (exporting || !field) return;
    const value = e.target.value;
    if (field === "frame" || field === "jump") {
      stop();
      if (value) { seek(Number(value)); settled?.(); }
      else controls();
    } else if (field === "frames" || field === "fps" || field === "channel") {
      edit((m, s) => {
        if (field === "frames") {
          if (value && Number(value) < m.keys.length) toast("已保留所有关键帧，总帧数不能小于关键帧数。");
          retime(m, value ? Number(value) : m.frames);
          applyFrame(s, m.frame);
        } else if (field === "fps") m.fps = integer(value ? Number(value) : m.fps, 1, 60, m.fps);
        else if (Object.hasOwn(channels, value)) m.channel = value;
      });
    }
  });
  document.addEventListener("change", e => {
    if (e.target.id === "motion-scrub") settled?.();
  });
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-motion]");
    if (!b || exporting || b.disabled) return;
    const cmd = b.dataset.motion;
    if (cmd === "play") play();
    else if (cmd === "export") exportSequence();
    else if (["prev","next","jump"].includes(cmd)) {
      stop();
      seek(cmd === "jump" ? Number(b.dataset.frame) : current().frame + (cmd === "prev" ? -1 : 1));
      settled?.();
    } else edit((m, s) => {
      if (cmd === "key") recordFrame(s);
      if (cmd === "delete") {
        m.keys = m.keys.filter(k => k.frame !== m.frame);
        if (!m.keys.length) m.orbit = false;
      }
      if (cmd === "orbit") {
        if (!m.keys.length) { m.frame = 1; recordFrame(s); }
        m.orbit = !m.orbit;
      }
      if (cmd === "ease" || cmd === "linear") m.ease = cmd === "ease";
      if (cmd !== "key") applyFrame(s, m.frame);
    });
  });
  return {html, refresh, stop};
}
