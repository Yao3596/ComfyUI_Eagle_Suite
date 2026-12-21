import {icon} from "./icons.js";
import {zipFiles} from "./pack.js";

const channels = {stage:"展台效果", product:"产品彩图", mask:"前景遮罩", depth:"深度图", clay:"白模图", chroma:"色幕图"};
const xyz = {x:[-1200,1200,0], y:[0,1200,0], z:[-1200,1200,0]};
const camera = {
  ...xyz, y:[-1200,1200], yaw:[-1200,1200], pitch:[-180,180], roll:[-180,180], focal:[24,110], zoom:[35,200],
  distance:[100,4000], focus:[10,8000], aperture:[1,22], dof:"boolean",
};
const transform = {
  ...xyz, rx:[-1200,1200], ry:[-1200,1200], rz:[-1200,1200], open:[0,100],
  w:[.1,1200], h:[0,1200], d:[.1,1200], visible:"boolean",
  paper:"color", ink:"color", accent:"color", power:[0,100],
  finish:["哑光","缎面","亮膜"], craft:["none","gold","silver","uv","raise","deboss","holo"],
  cover:["brand","ink","full","mask"],
};
const lighting = {
  ...xyz, y:[-1200,1200], az:[-1200,1200], el:[5,90], key:[0,200], fill:[0,180],
  rim:[0,180], ambient:[0,160], tint:"color", background:"color", shadows:"boolean",
  preset:["","柔光棚拍","窗边暖阳","冷调轮廓","侧逆光"],
};
const lamp = {
  x:[-2000,2000], y:[-2000,2000], z:[-2000,2000], tx:[-2000,2000], ty:[-2000,2000], tz:[-2000,2000],
  power:[0,200], color:"color", angle:[1,89], width:[10,2000], height:[10,2000],
  type:["point","area","spot","directional"], enabled:"boolean", name:"label",
};
const angles = new Set(["yaw","pitch","roll","rx","ry","rz","az"]);
const wrap = n => ((n + 180) % 360 + 360) % 360 - 180;
const clamp = (n, lo, hi, fallback) => Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
const integer = (...args) => Math.round(clamp(...args));
const maxFrames = 600;
const turns = value => Math.round(100 * clamp(value, .01, 20, 1)) / 100;
const defaults = () => ({
  frame:1, frames:72, fps:24, channel:"stage", orbit:false, turns:1, direction:1, ease:false, keys:[],
});

// Only explicit scalar properties belong in a key. Textures, mesh vertices
// and baked cloth frames are owned by the scene and never copied or sampled.
const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
const lampID = id => typeof id === "string" && /^lamp\d{1,8}$/.test(id);
function pose(source, fields, shape) {
  const result = {};
  for (const [name, rule] of Object.entries(fields)) {
    if (!Object.hasOwn(source, name)) continue;
    const value = source[name];
    if (rule === "boolean") {
      if (typeof value === "boolean") result[name] = value;
    } else if (rule === "color") {
      if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) result[name] = value;
    } else if (rule === "label") {
      if (typeof value === "string" && /^[^<>\x00-\x1f]{1,48}$/.test(value)) result[name] = value;
    } else if (typeof rule[0] === "string") {
      if (rule.includes(value)) result[name] = value;
    } else if (Number.isFinite(value)) {
      result[name] = clamp(value, ...rule);
    }
  }
  if (fields === transform) {
    const min = ["block","panel","model"].includes(shape) ? .1 : 5;
    for (const field of ["w","h","d"]) {
      if (field in result) result[field] = field === "h" && ["plane","disc"].includes(shape) ? 0 : Math.max(min, result[field]);
    }
  }
  return result;
}

// The scene loader assigns fresh object IDs. Only bring tracks for known
// objects across, with the same positional mapping used by the scene loader.
export function validMotion(input, originalObjects = [], normalizedObjects = [], extras) {
  const m = defaults();
  if (!record(input)) return m;
  m.frames = integer(input.frames, 2, maxFrames, m.frames);
  m.fps = integer(input.fps, 1, 60, m.fps);
  m.frame = integer(input.frame, 1, m.frames, 1);
  if (typeof input.channel === "string" && Object.hasOwn(channels, input.channel)) m.channel = input.channel;
  m.ease = input.ease === true;
  m.turns = turns(input.turns);
  m.direction = input.direction === -1 ? -1 : 1;
  const knownLights = Array.isArray(extras) ? new Set(extras.slice(0,6).map(o=>o.id)) : null;
  const keys = new Map();
  for (const key of Array.isArray(input.keys) ? input.keys.slice(0, maxFrames) : []) {
    if (!Number.isInteger(key?.frame) || key.frame < 1 || key.frame > m.frames || !record(key.cam)) continue;
    const objects = [];
    normalizedObjects.forEach((obj, i) => {
      const old = originalObjects[i]?.id;
      if (typeof old !== "string" || !record(key.objects) || !Object.hasOwn(key.objects, old)) return;
      const source = key.objects[old];
      if (record(source)) objects.push([obj.id, pose(source, transform, obj.shape)]);
    });
    const sample = {frame:key.frame, cam:pose(key.cam, camera), objects:Object.fromEntries(objects)};
    sample.cam.yaw ??= 0;
    if (record(key.light)) sample.light = pose(key.light, lighting);
    if (record(key.extras)) {
      sample.extras = {};
      for (const id of Object.keys(key.extras).slice(0,6)) {
        if (lampID(id) && (!knownLights || knownLights.has(id)) && record(key.extras[id]))
          sample.extras[id] = pose(key.extras[id], lamp);
      }
    }
    keys.set(key.frame, sample);
  }
  m.keys = [...keys.values()].sort((a,b) => a.frame - b.frame);
  m.orbit = m.keys.length > 0 && input.orbit === true;
  return m;
}

// Whole orbits loop without repeating the start. Partial turns land exactly
// on their requested final angle, e.g. a half turn reaches the reverse side.
function orbitOffset(m, frame) {
  if (!m.orbit) return 0;
  const count = turns(m.turns);
  const intervals = Number.isInteger(count) ? m.frames : m.frames - 1;
  return (m.direction === -1 ? -360 : 360) * count * (frame - 1) / intervals;
}

export function recordFrame(state) {
  const m = state.motion;
  const cam = pose(state.cam, camera);
  cam.yaw ??= 0;
  if (m.orbit) cam.yaw = wrap(cam.yaw - orbitOffset(m, m.frame));
  const objects = Object.fromEntries(state.objects.map(o => [o.id, pose(o, transform, o.shape)]));
  const key = {frame:m.frame, cam, objects};
  if (state.light) {
    key.light = pose(state.light, lighting);
    key.extras = Object.fromEntries((state.light.extras || []).slice(0,6)
      .filter(o => lampID(o.id)).map(o => [o.id, pose(o, lamp)]));
  }
  m.keys = m.keys.filter(k => k.frame !== m.frame);
  m.keys.push(key);
  m.keys.sort((a,b) => a.frame - b.frame);
}

function interpolate(name, start, end, t) {
  if (!t || start === end) return start;
  if (name === "preset") return "";
  if (["paper","ink","accent","tint","background","color"].includes(name)) {
    let hex = "#";
    for (let i = 1; i <= 5; i += 2) {
      const a = parseInt(start.slice(i,i+2),16), b = parseInt(end.slice(i,i+2),16);
      hex += Math.round(a + (b-a)*t).toString(16).padStart(2,"0");
    }
    return hex;
  }
  // Visibility, shadows, depth of field, material modes and lamp types
  // switch on their key, without inventing intermediate values.
  if (typeof start !== "number") return start;
  const delta = end - start;
  if (angles.has(name)) return wrap(start + (Math.abs(delta) <= 180 ? delta : wrap(delta)) * t);
  return start + delta * t;
}

// Find the two adjacent samples on each track. A prop or lamp added halfway
// through an edit may not have been present in the first saved key.
function sample(m, index, dest, track) {
  const keys = m.keys;
  let l = index, r = keys[index]?.frame === m.frame ? index : index + 1;
  while (l >= 0 && !track(keys[l])) l--;
  while (r < keys.length && !track(keys[r])) r++;
  if (l < 0) l = r;
  if (r >= keys.length) r = l;
  if (l >= keys.length) return;
  const a = track(keys[l]), b = track(keys[r]);
  let t = l === r ? 0 : (m.frame - keys[l].frame) / (keys[r].frame - keys[l].frame);
  if (m.ease) t = t*t*(3 - 2*t);
  for (const name of Object.keys(a)) {
    dest[name] = interpolate(name, a[name], b[name] ?? a[name], t);
  }
}

export function applyFrame(state, frame) {
  const m = state.motion;
  m.frame = integer(frame, 1, m.frames, m.frame);
  if (!m.keys.length) return;
  let index = m.keys.length - 1;
  while (index >= 0 && m.keys[index].frame > m.frame) index--;
  sample(m, index, state.cam, key => key.cam);
  if (m.orbit) state.cam.yaw = wrap(state.cam.yaw + orbitOffset(m, m.frame));
  if (state.light) {
    sample(m, index, state.light, key => key.light);
    for (const o of state.light.extras || []) sample(m, index, o, key => key.extras?.[o.id]);
  }
  for (const o of state.objects) {
    sample(m, index, o, key => key.objects[o.id]);
    if (o.shape === "plane" || o.shape === "disc") o.h = 0;
  }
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

  function key() {
    if (exporting) return;
    const m = current(), exists = m.keys.some(k => k.frame === m.frame);
    edit((_, s) => recordFrame(s));
    toast(`第 ${m.frame} 帧 · 已${exists ? "更新" : "记录"}关键帧`);
  }

  function orbitControls() {
    const m = current(), count = turns(m.turns);
    return `<section class="motion-orbit">
      <button data-motion="orbit" aria-pressed="${m.orbit}">${glyph("orbit")}相机环绕<span class="grow"></span><span>${m.orbit ? "已开启" : "已关闭"} · ${Math.round(count*3600)/10}°</span></button>
      <div class="orbit-options">
        <label>圈数<input type="number" data-motion-field="turns" min="0.01" max="20" step="0.01" value="${count}" aria-label="环绕圈数" title="0.01–20 圈，可输入小数"></label>
        <div class="segments" role="group" aria-label="环绕方向">
          <button data-motion="forward" aria-pressed="${m.direction!==-1}">正向</button>
          <button data-motion="reverse" aria-pressed="${m.direction===-1}">反向</button>
        </div>
      </div>
      ${m.orbit && count*2 >= m.frames ? '<p class="orbit-warning">每帧转角过大，请增加总帧数或减少圈数。</p>' : ""}
    </section>`;
  }

  function html() {
    const m = current(), s = getState();
    return `<div id="motion-panel">
      <section>
        <div class="heading"><h3>动画设置</h3><div class="grow"></div><span class="sm">${(m.frames/m.fps).toFixed(2)} 秒</span></div>
        <div class="motion-numbers">
          <label>总帧数<input type="number" data-motion-field="frames" min="2" max="${maxFrames}" value="${m.frames}"></label>
          <label>帧率<input type="number" data-motion-field="fps" min="1" max="60" value="${m.fps}"><small>fps</small></label>
        </div>
        <div class="segments"><button data-motion="linear" class="${m.ease?"":"on"}">线性</button><button data-motion="ease" class="${m.ease?"on":""}">缓入缓出</button></div>
      </section>
      ${orbitControls()}
      <section>
        <div class="heading"><h3>关键帧</h3><div class="grow"></div><span class="sm">${m.keys.length} 个</span></div>
        <div class="row motion-keyrow">
          <label for="motion-frame">当前帧</label><input type="number" min="1" max="${m.frames}" id="motion-frame" data-motion-field="frame" value="${m.frame}">
          <select aria-label="跳转至关键帧" id="motion-keys" data-motion-field="jump" ${m.keys.length?"":"disabled"}><option value="">跳转至…</option>${m.keys.map(k=>`<option value="${k.frame}">第 ${k.frame} 帧</option>`).join("")}</select>
        </div>
        <div class="row motion-actions">
          <button data-motion="key" title="记录当前场景 · K" aria-keyshortcuts="K">${glyph("key")}<span id="motion-key-text">记录关键帧</span><kbd>K</kbd></button>
          <button data-motion="delete" class="icon" title="删除当前关键帧" aria-label="删除当前关键帧">${icon("trash")}</button>
        </div>
        <p>任意面板按 K 记录镜头、灯光、物体变换、颜色和工艺。移到另一帧，调整场景后再次按 K。显隐和工艺类型在关键帧切换。</p>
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
    const m = current(), keyed = m.keys.some(k => k.frame === m.frame);
    if (panel) {
      byId("motion-frame").value = m.frame;
      byId("motion-keys").value = keyed ? m.frame : "";
      byId("motion-key-text").textContent = keyed ? "更新关键帧" : "记录关键帧";
      panel.querySelector('[data-motion="delete"]').disabled = !keyed;
    }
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
    const m = current();
    timeline.hidden = !byId("motion-panel") && !(m.orbit && document.querySelector(".motion-orbit"));
    if (timeline.hidden) { stop(); timeline.replaceChildren(); return; }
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
      if (current() !== m || byId("timeline").hidden) { stop(); return; }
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
    if (m.channel !== "stage" && !state.objects.some(o => (state.outputOnly?.length ? state.outputOnly.includes(o.id) : o.product) && (o.visible || m.keys.some(k=>k.objects[o.id]?.visible)))) {
      toast("此通道需要至少一个可见的产品。");
      return;
    }
    const original = {cam:state.cam, light:state.light, objects:state.objects, frame:m.frame};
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
      if (state.light) state.light = {...state.light, extras:state.light.extras?.map(o=>({...o}))};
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
      state.light = original.light;
      state.objects = original.objects;
      m.frame = original.frame;
      dialog.close();
      dialog.remove();
      exporting = false;
      setBusy(false);
      paint();
      settled?.(false); // Sequence export restored the original frame.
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
    } else if (field === "frames" || field === "fps" || field === "channel" || field === "turns") {
      edit((m, s) => {
        if (field === "frames") {
          if (value && Number(value) < m.keys.length) toast("已保留所有关键帧，总帧数不能小于关键帧数。");
          retime(m, value ? Number(value) : m.frames);
          applyFrame(s, m.frame);
        } else if (field === "turns") {
          m.turns = turns(value ? Number(value) : m.turns);
          if (m.orbit) applyFrame(s, m.frame);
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
    else if (cmd === "key") key();
    else if (cmd === "export") exportSequence();
    else if (["prev","next","jump"].includes(cmd)) {
      stop();
      seek(cmd === "jump" ? Number(b.dataset.frame) : current().frame + (cmd === "prev" ? -1 : 1));
      settled?.();
    } else edit((m, s) => {
      if (cmd === "delete") {
        m.keys = m.keys.filter(k => k.frame !== m.frame);
        if (!m.keys.length) m.orbit = false;
      }
      if (cmd === "orbit") {
        if (!m.keys.length) { m.frame = 1; recordFrame(s); }
        m.orbit = !m.orbit;
      }
      if (cmd === "forward" || cmd === "reverse") {
        m.direction = cmd === "reverse" ? -1 : 1;
        if (!m.orbit) return;
      }
      if (cmd === "ease" || cmd === "linear") m.ease = cmd === "ease";
      applyFrame(s, m.frame);
    });
  });
  return {html, orbitControls, key, refresh, stop, isPlaying:() => !!tick};
}
