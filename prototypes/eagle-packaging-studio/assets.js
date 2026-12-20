// Each swatch owns its paint servers so the same asset can appear in several lists.
let serial = 0;
export function assetIcon(shape) {
  const prefix = "eagle-material-" + ++serial + "-";
  const defs = [];
  const path = (d, fill, extra = "") => `<path fill="${fill}" d="${d}" ${extra}/>`;
  const ellipse = (x, y, w, h, fill, extra = "") =>
    `<ellipse cx="${x}" cy="${y}" rx="${w}" ry="${h}" fill="${fill}" ${extra}/>`;
  const line = (d, color, width = 0.5) => path(d, "none", `stroke="${color}" stroke-width="${width}"`);
  function gradient(colors, axis = 'x2="100%" y2="0%"', type = "linearGradient") {
    const id = prefix + defs.length;
    const stops = colors.split(" ");
    defs.push(`<${type} id="${id}" ${axis}>` +
      stops.map((color, i) => `<stop offset="${i / (stops.length - 1)}" stop-color="#${color}"/>`).join("") +
      `</${type}>`);
    return "url(#" + id + ")";
  }
  const diagonal = 'x2="100%" y2="100%"';
  const radial = colors => gradient(colors, 'cx="34%" cy="27%" r="76%"', "radialGradient");
  const paper = () => gradient("fff9ec f0e6d4 d8cbb9", diagonal);
  const edge = () => gradient("c9bba6 a69a89", diagonal);
  const top = () => gradient("fffdf8 f4ebdc", diagonal);
  const ivory = () => gradient("d4c7b4 fff9ea f5ecdd ded1be b7a996 a3988a");
  const terra = () => gradient("b5643e f3b076 e2925d be6943 88472e");
  const blue = () => gradient("839aa7 c6dcea b1c9d9 91aaba 637f93");
  const body = (cx, y, rx, ry, height, fill) =>
    path(`M${cx-rx} ${y}a${rx} ${ry} 0 0 0 ${2*rx} 0v${height}a${rx} ${ry} 0 0 1 ${-2*rx} 0Z`, fill);
  let art = "";
  switch (shape) {
    case "box":
      art = path("M10 7.5 20 3.5 36 6.8 26 11.4Z", top()) +
        path("M10 7.5 26 11.4V37L10 32.5Z", paper()) +
        path("M26 11.4 36 6.8V32L26 37Z", edge()) +
        line("M10.5 8.8 26 12.5 35.6 8", "#9a836753") +
        line("M10 7.6 26 11.4 36 6.8M26 11.4V36.5", "#fffdf1") +
        path("M16.2 5 19.6 5.8 17.7 6.6 14.4 5.8Z", "#e0925d") +
        path("M10 27 26 31.2V33L10 28.7Z", "#d38758") +
        path("M26 31.2 36 26.4V28L26 33Z", "#a35d3c");
      break;
    case "lid":
      art = path("M6 16.7 25.7 22 40 16 40 29 25.7 35.5 6 29.5Z", edge()) +
        path("M6 17 25.7 22V35.5L6 29.5Z", gradient("f5dfc5 dbb594", diagonal)) +
        path("M6 19.5 25.7 25 40 19V22L25.7 28.4 6 22.7Z", "#68361965") +
        path("M4.8 14.6 19.5 8.6 41.2 13.8 25.8 20.8Z", top()) +
        path("M4.8 14.6 25.8 20.8V27L4.8 21Z", paper()) +
        path("M25.8 20.8 41.2 13.8V20L25.8 27Z", edge()) +
        line("M5 14.7 25.8 20.8 41 14", "#fffffc") +
        path("M14.4 17.4 29 10.9 32.1 11.6 17.3 18.3V24.6L14.4 23.7Z", "#db8f57");
      break;
    case "cylinder":
      art = body(23, 9.4, 11.1, 3.7, 23.2, ivory()) +
        body(23, 10.5, 11.1, 3.7, 2, "#68513b75") +
        body(23, 8.2, 11.4, 3.9, 3.1, terra()) +
        ellipse(23, 8.2, 11.4, 3.9, gradient("ffe4bd e3a16b", diagonal)) +
        ellipse(23, 8.1, 9.7, 2.9, gradient("cf8557 f0bb8b", diagonal), 'stroke="#ffdab3" stroke-width=".5"') +
        body(23, 29.7, 11.1, 3.7, 1, terra()) +
        line("M12 32Q23 39 34 32", "#8f7f6f70");
      break;
    case "bottle":
      art = path("M19 8H27V13C27 16 32.5 16 32.5 21V33C32.5 37.4 13.5 37.4 13.5 33V21C13.5 16 19 16 19 13Z", blue()) +
        path("M16 23V20Q16 18 19 16L21 15C18.3 18 18.2 20 18 23Z", "#ffffff62") +
        body(23, 21.2, 9.5, 2.4, 9.8, ivory()) +
        body(23, 27.8, 9.5, 2.4, 1, blue()) +
        body(23, 9.6, 4, 1.3, 1.5, "#20303d55") +
        body(23, 5.4, 5.2, 1.7, 4.8, gradient("b29c7f f6d6a9 e8c399 c7a178 937756")) +
        ellipse(23, 5.4, 5.2, 1.7, "#fce2bb") +
        line("M14.5 33Q23 37.5 31.5 33", "#e5f6ff90");
      break;
    case "pouch":
      art = path("M13 4 33 6 32 12Q32 20 35.3 33L28 36.5 10 32Q14.8 16 13 4Z", edge()) +
        path("M13 4 32.3 6.2 31.7 11Q28 21 28.7 36.6Q15 36 9.3 32.5Q14.8 16 13 4Z", gradient("ddc8ac fdf3dc f4e1c2 e3c69f")) +
        path("M9.3 32.5 13.5 27.5 17 34.8Z M28.7 36.6 24 33 28.6 28Z", "#ccb18b90") +
        path("M29 36.2 32.2 15 31.6 31 35.1 33Z", "#90795980") +
        path("M13 4 33 6 32.4 9 13.2 6.9Z", "#d4905b") +
        line("M13.1 7.5 32 9.6M13.3 9 31.7 11.2", "#b28058") +
        line("M15 11Q15.5 20 11.6 29M30 12 27.8 24", "#fffcec9a", 0.7) +
        line("M11.7 32Q18 35 27.9 35.7", "#a48b68");
      break;
    case "sleeve":
      art = path("M12 15 27 19 27 33.1 12 28Z", "#8f7459") +
        path("M13 16 29 8.6 41 12 25 20Z", "#eeae7a") +
        path("M25 20 41 12V25L25 33Z", "#ae643c") +
        path("M2.7 19 18.5 11.9 31.5 15.8 15.5 23.5Z", paper()) +
        path("M15.5 23.5 31.5 15.8V25L15.5 33Z", "#b8a283") +
        path("M2.7 19 15.5 23.5V33L2.7 28.5Z", gradient("f3b37d c67142", diagonal)) +
        path("M7.4 20.7Q9 26.2 11.4 22Z", "#80492f") +
        path("M11.8 14.5 27.5 7.5 43.1 12.1 26.6 19.9Z", top()) +
        path("M26.6 19.9 43.1 12.1V25L26.6 33.3Z", gradient("e8dcca b9a78e", diagonal)) +
        path("M11.8 14.5 26.6 19.9V33.3L25.3 32.8V20.9L11.8 16Z", "#d9c4a9") +
        line("M12 14.7 26.6 19.9 43 12.1", "#fffdf3");
      break;
    case "podium":
      art = body(23, 17.5, 18, 6.6, 11.4, ivory()) +
        ellipse(23, 17.5, 18, 6.6, top(), 'stroke="#ffffff80" stroke-width=".6"') +
        body(23, 27.3, 18, 6.6, 1.1, "#7b623522");
      break;
    case "block":
      art = path("M6 14.3 20.4 7.6 40 13 25.3 20.2Z", top()) +
        path("M6 14.3 25.3 20.2V36L6 29.5Z", paper()) +
        path("M25.3 20.2 40 13V28.5L25.3 36Z", edge()) +
        line("M6 14.3 25.3 20.2 40 13", "#fff");
      break;
    case "arch":
      art = path("M10 31.4V15C10 7 17.4 2.6 23.8 3.2 31.5 3.8 36 10 36 18V33L31 36.8Z", gradient("edd5b8 c39d80 95765c", diagonal)) +
        path("M10 31.4V15C10 -1 31 4 31 19V36.8Z", gradient("fff2da e6c7a6", diagonal)) +
        line("M10 15C10 -1 31 4 31 19V36.5", "#fff3d898", 0.8);
      break;
    case "sphere":
      art = ellipse(23, 21.1, 14.7, 14.7, radial("fffdfa f5ebde e1d3c0 bcae9e 918679 b6aa9a"));
      break;
    case "orange":
      art = ellipse(22, 22.4, 14.1, 13.4, radial("ffdc84 ffac3c f1851e d25914 b74412 d67327")) +
        ellipse(20.2, 12, 3, 1.05, "#bf621e83") +
        path("M20.8 12Q19.8 7 23 5.5L24 6 22 12Z", "#7c662e") +
        path("M21 10.8Q25 0 38 5 32 14 21 10.8Z", gradient("c4d875 548644 416434", diagonal)) +
        line("M21 11Q28 6.5 37 5.2", "#d5df8d9e") +
        line("M13 16Q14.6 14 16.5 14", "#fff7c484", 1.1);
      for (let i = 0; i < 48; i++) {
        const r = Math.sqrt(i + 1) * 1.78;
        art += ellipse((22 + r * Math.cos(i * 2.4)).toFixed(2),
          (22.5 + r * 0.92 * Math.sin(i * 2.4)).toFixed(2), 0.32, 0.29, i % 3 ? "#af470c69" : "#ffeda892");
      }
      break;
    case "ring":
      art = '<g transform="rotate(21 23 21)">' +
        ellipse(24.2, 20, 10.2, 13, "none", `stroke="${gradient("b08966 f5cb9e a47855 916345", diagonal)}" stroke-width="6.5"`) +
        ellipse(21.8, 21, 10.2, 13, "none", `stroke="${gradient("fff2d9 eccba8 cf9a71", diagonal)}" stroke-width="5.2"`) +
        line("M10 24C8.6 16 12.1 6.6 20.4 6.3", "#fff5e4ad", 1) + "</g>";
      break;
  }
  const shadow = gradient("0000009c 00000055 00000000", 'cx="49%" cy="50%" r="50%"', "radialGradient");
  return `<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="46" height="40" viewBox="0 0 46 40"><defs>${defs.join("")}</defs>${ellipse(24,34.8,21,4.3,shadow)}${art}</svg>`;
}
