const sides = ['left', 'right'];
const panel = {
  left:  { label: '场景面板', fold: 'foldLeft',  min: 192, max: 480, other: 'right', sign: 1 },
  right: { label: '属性面板', fold: 'foldRight', min: 250, max: 540, other: 'left', sign: -1 }
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.round(n)));

// Use the editor's own CSS pixels. ComfyUI can scale the entire iframe on its
// canvas, and a workflow can be reopened at a very different node width.
export function setupSplitters({initial, save} = {}) {
  const main = document.querySelector('main');
  const preferred = {}, width = {}, folded = {}, controls = {};
  let drag = null, budget = 0;
  main.classList.add('split-layout');

  function render() {
    const w = main.clientWidth;
    if (!w) return;
    const full = main.classList.contains('full');
    const defaults = {left:clamp(w*.18,218,288),right:clamp(w*.21,278,340)};
    budget = w - 2 - clamp(w*.36, 304, 448);
    let minimum = 0;
    for (const side of sides) {
      const p = panel[side];
      width[side] = folded[side] ? 0 : preferred[side] ?? defaults[side];
      if (!folded[side]) minimum += p.min;
    }

    // Fit both stored widths proportionally without overwriting the user's
    // preference when the node is temporarily made narrower.
    const sum = width.left + width.right;
    if (sum > budget) {
      const ratio = Math.max(0, (budget - minimum) / (sum - minimum));
      for (const side of sides) if (!folded[side]) {
        const min = panel[side].min;
        width[side] = min + Math.floor((width[side] - min)*ratio);
      }
    }
    for (const side of sides) {
      const p = panel[side], {grip, button, toolbar} = controls[side];
      const label = (folded[side] ? '展开' : '折叠') + p.label;
      main.style.setProperty('--split-'+side, width[side]+'px');
      main.classList.toggle(p.fold, folded[side]);
      grip.setAttribute('aria-valuenow', width[side]);
      grip.setAttribute('aria-valuemax', Math.min(p.max, budget - width[p.other]));
      grip.setAttribute('aria-valuetext', folded[side] ? '已折叠' : width[side]+' 像素');
      for (const el of [button,toolbar]) {
        el.title = el === button ? label+' · 拖动调整宽度' : label;
        el.setAttribute('aria-label', label);
        el.setAttribute('aria-expanded', String(!folded[side]));
        el.setAttribute('aria-controls', grip.getAttribute('aria-controls'));
      }
      toolbar.hidden = full;
    }
    main.querySelector('[data-act=full]').classList.toggle('on', full);
  }
  function persist() {
    save?.({...preferred,foldLeft:folded.left,foldRight:folded.right});
  }
  function refresh(value) {
    if (value) for (const side of sides) {
      const p = panel[side];
      preferred[side] = Number.isFinite(value[side]) ? clamp(value[side],p.min,p.max) : null;
      folded[side] = value[p.fold] === true;
    }
    render();
  }
  function toggle(side) {
    folded[side] = !folded[side];
    render();
    persist();
  }
  function reset() {
    main.classList.remove('full');
    refresh({});
    persist();
  }
  function adjust(side, target, otherWidth) {
    const p = panel[side];
    // Dragging close to the outer edge closes a panel, but reopening uses
    // its last useful width. A drag from a closed edge opens it directly.
    folded[side] = target < p.min * .45;
    if (!folded[side]) {
      if (preferred[p.other] > otherWidth && !folded[p.other]) preferred[p.other] = otherWidth;
      preferred[side] = clamp(target, p.min, Math.min(p.max, budget - otherWidth));
    }
    render();
  }

  function install(side) {
    const p = panel[side], aside = main.querySelector('aside.'+side);
    aside.id ||= 'studio-panel-'+side;
    const toolbar = main.querySelector('[data-act='+side+']');
    const rail = document.createElement('div');
    rail.dataset.splitter = side;
    rail.innerHTML = '<div class="split-grip" role="separator" aria-orientation="vertical" aria-valuemin="0" tabindex="0"></div>'+
      '<button class="split-toggle" type="button"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 4L6 8l4 4"/></svg></button>';
    const [grip,button] = rail.children;
    grip.setAttribute('aria-controls',aside.id);
    grip.setAttribute('aria-label',p.label+'宽度');
    grip.title = '拖动调整'+p.label+'宽度 · 双击还原 · 方向键微调';
    controls[side] = {grip, button, toolbar};
    main.append(rail);
    let moved = false;
    rail.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !e.isPrimary || drag) return;
      moved = false;
      drag = {id:e.pointerId, side, x:e.clientX, start:width[side], other:width[p.other],
        scale:main.clientWidth/main.getBoundingClientRect().width,
        old:{...preferred,foldLeft:folded.left,foldRight:folded.right}};
      const target = e.target.closest('button') || grip;
      target.setPointerCapture(e.pointerId);
      target.focus({preventScroll:true});
    });
    rail.addEventListener('pointermove', e => {
      if (drag?.side !== side || drag.id !== e.pointerId) return;
      const delta = (e.clientX - drag.x) * drag.scale * p.sign;
      if (!moved && Math.abs(delta) < 3) return;
      moved = true;
      rail.classList.add('dragging');
      adjust(side,drag.start+delta,drag.other);
    });
    function end(cancel) {
      if (drag?.side !== side) return;
      const previous = drag.old;
      drag = null;
      rail.classList.remove('dragging');
      if (cancel) refresh(previous);
      else if (moved) persist();
    }
    rail.addEventListener('pointercancel', () => end(true));
    rail.addEventListener('lostpointercapture', () => end(false));
    button.addEventListener('click', e => {
      e.stopPropagation();
      if (!moved || e.detail === 0) toggle(side);
    });
    grip.addEventListener('dblclick', () => {
      preferred[side] = null;
      folded[side] = false;
      render();
      persist();
    });
    rail.addEventListener('keydown', e => {
      if (e.key === 'Escape' && drag) end(true);
      else if (e.key === 'Enter' || e.key === ' ') toggle(side);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
        const step = (e.shiftKey ? 32 : 8) * p.sign * (e.key === 'ArrowRight' ? 1 : -1);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? p.max :
          folded[side] && step > 0 ? p.min : width[side]+step;
        adjust(side,next,width[p.other]);
        persist();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }
  sides.forEach(install);
  refresh(initial || {});
  new ResizeObserver(render).observe(main);
  // Other actions such as editing the output size can reveal a folded panel.
  new MutationObserver(() => {
    let changed = false;
    for (const side of sides) {
      const next = main.classList.contains(panel[side].fold);
      if (next !== folded[side]) {folded[side] = next; changed = true}
    }
    render();
    if (changed && !drag) persist();
  }).observe(main,{attributes:true,attributeFilter:['class']});
  return {toggle, reset, refresh};
}
