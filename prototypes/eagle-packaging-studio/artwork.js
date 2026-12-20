// Small deterministic print plates for the local 3D packaging demo.
(() => {
  "use strict";
  const TAU = Math.PI * 2;
  const LATIN = '"Didot","Bauer Bodoni BT","Bodoni MT","Times New Roman",serif';
  const CN = '"Noto Serif SC","Songti SC","SimSun",serif';
  const SANS = 'Arial,"Microsoft YaHei",sans-serif';
  const mix = (a, b, t) => {
    const rgb = s => (s.length === 4 ? s.slice(1).replace(/./g, c => c + c) : s.slice(1, 7))
      .match(/../g).map(v => parseInt(v, 16));
    const end = rgb(b);
    return "#" + rgb(a).map((v, i) => Math.round(v + (end[i] - v) * t).toString(16).padStart(2, "0")).join("");
  };
  const plates = new Map(), prints = new Map();
  function remember(cache, key, canvas, limit) {
    if (cache.size >= limit) cache.delete(cache.keys().next().value);
    cache.set(key, canvas);
    return canvas;
  }
  function sized(ratio) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(1024 * Math.min(1, ratio));
    canvas.height = Math.round(1024 * Math.min(1, 1 / ratio));
    return canvas;
  }
  function draw({ face = "front", w = face === "side" ? 54 : 90, h = face === "top" ? 54 : 148,
    brand = "YUZU", subtitle = "CITRUS TEA",
    paper = "#f6edd9", ink = "#aa4215", accent = "#f99832", seed = 1 } = {}) {
    const ratio = Math.min(10, Math.max(.1, w / h || 1));
    const master = JSON.stringify([face, brand, subtitle, paper, ink, accent, seed]);
    const key = master + ratio.toFixed(4);
    if (plates.has(key)) return plates.get(key);
    // Resizing a box only reframes the print, so dragging a dimension never
    // re-rasterizes thousands of botanical strokes or reads pixels back.
    const standard = face === "side" ? 54 / 148 : face === "top" ? 90 / 54 : 90 / 148;
    if (!prints.has(master)) {
      const plate = sized(standard);
      print(plate, face, brand, subtitle, paper, ink, accent, seed);
      remember(prints, master, plate, 10);
    }
    const plate = prints.get(master);
    if (Math.abs(ratio - standard) < .0001) return plate;
    const canvas = sized(ratio);
    const c = canvas.getContext("2d", { alpha: false });
    const k = Math.min(canvas.width / plate.width, canvas.height / plate.height);
    const x = Math.round(k * plate.width), y = Math.round(k * plate.height);
    c.fillStyle = paper; c.fillRect(0, 0, canvas.width, canvas.height);
    c.imageSmoothingQuality = "high";
    c.drawImage(plate, Math.round((canvas.width - x) / 2), Math.round((canvas.height - y) / 2), x, y);
    return remember(plates, key, canvas, 12);
  }
  function print(canvas, face, brand, subtitle, paper, ink, accent, seed) {
    let state = (Number(seed) | 0) || 1;
    const rand = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
    const c = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    const dark = mix(ink, "#37281a", .71);
    const peel = mix(accent, "#e86b08", .40);
    const amber = mix(ink, peel, .46);
    const yellow = mix(accent, "#ffdf54", .75);
    const light = mix(accent, "#fffde4", .82);
    const p = (path, fill, stroke, weight = 1) => {
      if (typeof path === "string") path = new Path2D(path);
      if (fill) { c.fillStyle = fill; c.fill(path); }
      if (stroke) { c.lineWidth = weight; c.strokeStyle = stroke; c.stroke(path); }
      return path;
    };
    function oval(x, y, rx, ry, color, angle = 0) {
      c.beginPath();
      c.ellipse(x, y, rx, ry, angle, 0, TAU);
      c.fillStyle = color;
      c.fill();
    }
    function local(x, y, angle, sx, sy, fn) {
      c.save(); c.translate(x, y); c.rotate(angle); c.scale(sx, sy); fn(); c.restore();
    }
    function text(str, font, size, spacing, x, y, color, maxWidth, align = "center") {
      const letters = Array.from(String(str));
      c.font = size + "px " + font;
      c.fillStyle = c.strokeStyle = color;
      c.lineWidth = size * .009;
      const advances = letters.map(ch => c.measureText(ch).width + spacing);
      const length = advances.reduce((a, b) => a + b, 0) - spacing;
      let cursor = align === "center" ? -length / 2 : align === "end" ? -length : 0;
      local(x, y, 0, Math.min(1, maxWidth / Math.max(1, length)), 1, () => {
        letters.forEach((ch, i) => {
          if (font === LATIN && size >= 30) c.strokeText(ch, cursor, 0);
          c.fillText(ch, cursor, 0);
          cursor += advances[i];
        });
      });
    }
    function grain(count, radius, hue) {
      for (let i = 0; i < count; i++) {
        const a = TAU * rand(), r = radius * Math.sqrt(rand());
        const x = r * Math.cos(a), y = r * Math.sin(a);
        const k = rand() * 1.55 + .35;
        c.globalAlpha = .08 + rand() * .22;
        oval(x, y, k, k * (.4 + rand() * .65), rand() < .32 ? "#fffdef" : hue, a);
      }
      c.globalAlpha = 1;
    }
    // Split leaf with a curling midrib, veins and irregular engraving strokes.
    function leaf(x, y, rotation, length, width, shade) {
      local(x, y, rotation, length / 175, width / 80, () => {
        const colors = shade ? ["#263e31", "#435c34", "#7f8c40", "#b6bf74"]
          : ["#465b2c", "#7a8835", "#a4a94c", "#ddd48a"];
        const wash = c.createLinearGradient(25, 32, 144, -53);
        colors.forEach((color, i) => wash.addColorStop(i / 3, color));
        const outline = p("M0 0 C20 -51 81 -68 137 -43 Q161 -34 175 -37 C138 -25 136 -1 102 13 Q35 44 0 0Z", wash, colors[0], 1.35);
        c.clip(outline);
        p("M-2 4 Q75 -32 109 -28 Q152 -35 178 -37 L121 32 L0 42Z", "#3c4a2459");
        for (let i = 0; i < 86; i++) {
          const t = i / 91, sx = 10 + 164 * t, sy = -44 * t + 7 * t * t;
          const line = new Path2D();
          line.moveTo(sx, sy); line.quadraticCurveTo(sx + 20, sy - 12, sx + 23 + 19 * rand(), sy - 58);
          line.moveTo(sx, sy); line.quadraticCurveTo(sx + 24, sy + 8, sx + 47 + 21 * rand(), sy + 49);
          p(line, null, i % 12 === 0 ? "#e7e3a1b8" : (i % 3 ? "#f5e3a23d" : "#102d2087"), i % 12 === 0 ? 1.35 : rand() * 1.1);
        }
        p("M-2 1 Q58 -22 116 -28 L175 -37", null, "#dfcf7c", 2.4);
        p("M-2 3 Q58 -20 116 -26 L175 -37", null, "#39462aff", 1);
      });
    }
    function blossom(x, y, size) {
      local(x, y, .3, size / 34, size / 34, () => {
        for (let i = 0; i < 5; i++) {
          c.rotate(TAU / 5);
          p("M0 0 C-16 -7 -16 -34 -3 -32 Q0 -30 2 -33 C17 -33 14 -4 0 0Z", "#fffef0", "#ac8a55", .95);
          p("M0 -2 Q-4 -18 -2 -24 M0 -3 Q7 -11 8 -21 M-2 -3 L-7 -20", null, "#d5bf8e", .9);
        }
        oval(0, 0, 6, 6, "#b57d26");
        for (let i = 0; i < 17; i++) {
          c.rotate(.37);
          const r = 6 + rand() * 6;
          oval(0, -r, 1.6, 2.1, i % 2 ? "#efa520" : "#ffcf4b");
        }
      });
    }
    function rind(r, variation) {
      const path = new Path2D();
      for (let i = 0; i < 210; i++) {
        const a = i / 210 * TAU;
        const w = r + variation * (.85 * Math.sin(5*a) + .56 * Math.cos(13*a) + .25 * Math.sin(30*a) + .85 * rand());
        path.lineTo(Math.cos(a) * w, Math.sin(a) * w);
      }
      path.closePath(); return path;
    }
    function whole() {
      const paint = c.createRadialGradient(-61, -79, 7, -29, -23, 197);
      [[0, light], [.2, yellow], [.54, accent], [.79, peel], [.96, amber], [1, ink]]
        .forEach(([t, color]) => paint.addColorStop(t, color));
      const silhouette = p(rind(161, 3.1), paint, amber, 2);
      c.clip(silhouette);
      for (let i = 0; i < 210; i++) {
        const x = rand() * 330 - 165, y = rand() * 330 - 165, k = 7 + rand() * 36;
        c.globalAlpha = .025 + rand() * .075;
        oval(x, y, k * .6, k, rand() > .46 ? "#fff8b9" : amber, -x / 115);
      }
      grain(3100, 164, ink);
      for (let i = 0; i < 640; i++) {
        const a = -1.07 + 4.8 * rand(), k = 160 * (1 - .45 * rand() ** 2);
        c.beginPath(); c.arc(0, 0, k, a, a + .04 + rand() * .19);
        c.strokeStyle = i % 4 === 0 ? "#fff8be48" : "#a0461c54";
        c.lineWidth = .3 + rand() * 1.1; c.stroke();
      }
      for (let i = 0; i < 85; i++) {
        const x = -63 + (rand() - .5) * 97, y = -86 + (rand() - .5) * 93;
        oval(x, y, .8 + rand() * 3, .8 + rand() * 2, "#fffecc8c", -.57);
      }
    }
    function slice() {
      const gradient = c.createLinearGradient(-110, 7, 109, 71);
      gradient.addColorStop(0, yellow); gradient.addColorStop(.36, accent); gradient.addColorStop(1, amber);
      local(0, 16, 0, 1, 1, () => p(rind(120, .95), gradient, amber, 1.5));
      grain(950, 135, ink);
      p(rind(120, 1), accent, amber, 1.8);
      p(rind(110, 1.35), "#fff3c6", light, 3);
      const d = TAU / 10;
      for (let i = 0; i < 10; i++) {
        c.rotate(d);
        const part = c.createLinearGradient(15, 0, 97, 0);
        part.addColorStop(0, yellow); part.addColorStop(.48, i % 3 ? accent : peel);
        part.addColorStop(1, i % 2 ? peel : accent);
        const r = 100 + 2.5 * rand();
        const wedge = new Path2D();
        wedge.moveTo(9, -1); wedge.lineTo(r - 10, -27);
        wedge.quadraticCurveTo(r - 3, -29, r - 1, -22);
        wedge.quadraticCurveTo(r + 6, 0, r - 2, 22);
        wedge.quadraticCurveTo(r - 4, 31, r - 12, 26);
        wedge.lineTo(9, 2); wedge.closePath();
        p(wedge, part, "#efa034", 1);
        c.save(); c.clip(wedge);
        for (let j = 0; j < 90; j++) {
          const x = 11 + 95 * Math.sqrt(rand()), y = x * (rand() - .5) * .58;
          oval(x, y, 2 + 11 * rand(), .5 + rand() * 1.4, j % 4 ? "#fff2ad78" : "#b744123f", Math.atan2(y, x));
        }
        c.restore();
        if (i === 4 || i === 7) {
          p("M18 -1 Q36 -12 41 -2 Q36 8 18 -1", "#fff5c5", "#bd7025", 1);
        }
      }
      p(rind(10, 3), light);
    }
    function illustration() {
      local(290, 764, 0, 1, .09, () => {
        const shadow = c.createRadialGradient(0, 0, 0, 0, 0, 246);
        shadow.addColorStop(0, "#90410c55"); shadow.addColorStop(1, "#90410c00");
        oval(0, 0, 246, 246, shadow);
      });
      leaf(262, 461, 3.4, 225, 99, true);
      leaf(251, 435, 4.11, 141, 63, false);
      leaf(298, 392, .52, 190, 83, true);
      leaf(297, 393, -.20, 136, 55, false);
      leaf(163, 642, 2.62, 132, 55, true);
      p("M228 482 Q248 432 293 390 Q320 364 342 342", null, "#57491d", 8);
      p("M230 481 Q249 433 295 389 L342 342", null, "#8c8a3c", 3);
      local(252, 592, .12, 1.02, .96, whole);
      p("M242 461 L219 457 L232 447 L220 434 L242 440 L258 425 L257 444 L281 454 L259 455 L253 471Z", "#53622b", "#36491e", 1.3);
      p("M244 450 L257 423", null, "#435121", 8);
      p("M241 449 L255 423", null, "#9ca056", 2.6);
      local(403, 660, -.27, 1.04, .91, slice);
      blossom(369, 470, 35);
      blossom(425, 493, 25);
      blossom(113, 727, 28);
    }
    function emblem(x, y, scale) {
      local(x, y, 0, scale, scale, () => {
        const circle = new Path2D(); circle.arc(0, 0, 45, 0, TAU);
        p(circle, null, ink, 2);
        for (let i = 0; i < 10; i++) {
          c.rotate(TAU / 10);
          p("M6 0 L33 -9 Q42 -10 39 4 Q39 12 32 9Z", ink);
          oval(26, 2, 6, 1.2, paper, .1);
        }
        p("M-2 -45 Q-7 -75 -41 -68 Q-32 -45 -2 -45 M-1 -46 Q14 -75 43 -65 Q33 -44 -1 -46", ink);
      });
    }
    function front() {
      text(brand, LATIN, 180, 0, 300, 214, ink, 505);
      text(subtitle, LATIN, 31, 7.2, 300, 279, dark, 435);
      illustration();
      text("柚子茶", CN, 40, 11, 300, 869, dark, 260);
      text("净含量  90 g", CN, 17, 1.4, 300, 921, dark, 315);
    }
    function side() {
      text(brand, LATIN, 62, 1.2, 180, 178, ink, 266);
      p("M151 224 H209", null, ink, 2);
      emblem(180, 448, 1.07);
      [..."柚子茶"].forEach((ch, i) => text(ch, CN, 39, 0, 180, 572 + i * 56, dark, 100));
      text(subtitle, LATIN, 16, 3, 180, 904, ink, 276);
    }
    function back() {
      text(brand, LATIN, 90, 0, 300, 169, ink, 453);
      text(subtitle, LATIN, 20, 4, 300, 218, dark, 422);
      emblem(300, 348, .9);
      text("柚子茶", CN, 37, 8, 300, 463, dark, 280);
      p("M70 516 H530 M70 730 H530", null, ink, 1.5);
      [["品名", "柚子茶"], ["净含量", "90 g"], ["冲泡建议", "温水冲泡，轻轻搅拌"], ["储存方式", "干燥阴凉处密封保存"]]
        .forEach(([name, value], i) => {
          text(name, SANS, 19, 1.1, 76, 560 + i * 48, dark, 115, "start");
          text(value, CN, 21, 1.1, 520, 560 + i * 48, dark, 285, "end");
        });
      text("包装设计样稿", CN, 18, 3.5, 300, 874, ink, 372);
    }
    const [width, height] = face === "top" ? [600, 360] : [face === "side" ? 360 : 600, 986];
    c.fillStyle = paper;
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.lineJoin = c.lineCap = "round";
    const scale = Math.min(canvas.width / width, canvas.height / height);
    local((canvas.width - scale * width) * .5, (canvas.height - scale * height) * .5, 0, scale, scale, () => {
      if (face === "top") {
        emblem(300, 137, .74);
        text(brand, LATIN, 64, 1.5, 300, 251, ink, 425);
      } else if (face === "side") side();
      else if (face === "back") back();
      else front();
    });
    const pixels = c.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const noise = ((rand() + rand()) - 1) * 14;
      for (let j = 0; j < 3; j++) pixels.data[i+j] += noise;
    }
    c.putImageData(pixels, 0, 0);
  }
  globalThis.EagleArt = { draw };
})();
