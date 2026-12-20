// Local space is right-handed and Y-up. Dimensions are X, Y, Z in millimetres.
export const primitiveNames = {
  cube: "立方体", plane: "平面", cyl: "圆柱", cone: "圆锥",
  disc: "圆盘", tube: "管状体", ball: "球体", torus: "圆环",
  pyramid: "棱锥", prism: "棱柱", capsule: "胶囊", octa: "八面体",
};
export const primitiveDims = {
  cube: [90, 90, 90], plane: [160, 0, 120], cyl: [88, 110, 88], cone: [96, 120, 96],
  disc: [112, 0, 112], tube: [100, 80, 100], ball: [88, 88, 88], torus: [100, 30, 100],
  pyramid: [100, 110, 100], prism: [112, 84, 80], capsule: [64, 128, 64], octa: [96, 112, 96],
};

const series = (n, f) => Array.from({length: n}, (_, i) => f(i));
const tau = 2 * Math.PI;

// Join consecutive rings with quads. A pole is one shared vertex, never
// coincident copies. Keep n-gon caps intact so each cap selects as one face.
function connect(faces, a, b) {
  const count = Math.max(a.length, b.length);
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    if (a.length === 1) faces.push([a[0], b[j], b[i]]);
    else if (b.length === 1) faces.push([a[i], a[j], b[0]]);
    else faces.push([a[i], a[j], b[j], b[i]]);
  }
}

function lathe(profile, segments, closedProfile = false) {
  const vertices = [], faces = [];
  const rings = profile.map(([r, y]) => {
    if (r < 1e-10) return [vertices.push([0, y, 0]) - 1];
    return series(segments, i => {
      const angle = tau * i / segments;
      return vertices.push([r * Math.cos(angle), y, -r * Math.sin(angle)]) - 1;
    });
  });
  const first = rings[0], last = rings[rings.length - 1];
  for (let i = 1; i < rings.length; i++) connect(faces, rings[i-1], rings[i]);
  if (closedProfile) connect(faces, last, first);
  else {
    if (first !== last && first.length > 1) faces.push(first.slice().reverse());
    if (last.length > 1) faces.push(last);
  }
  return {vertices, faces};
}

function squareBase(shape) {
  const vertices = [[-.5, 0, -.5], [-.5, 0, .5], [.5, 0, .5], [.5, 0, -.5]];
  const base = [0, 1, 2, 3];
  if (shape === "plane") return {vertices, faces: [base]};
  const faces = [base.slice().reverse()];
  if (shape === "cube") {
    vertices.push(...vertices.map(([x, , z]) => [x, 1, z]));
    const top = [4, 5, 6, 7];
    connect(faces, base, top);
    faces.push(top);
  } else {
    vertices.push([0, 1, 0]);
    connect(faces, base, [4]);
  }
  return {vertices, faces};
}

// Each call creates independent, editable vertex and face arrays.
export function topology(shape) {
  switch (shape) {
    case "cube":
    case "plane":
    case "pyramid": return squareBase(shape);
    case "prism": {
      const vertices = [-.5, .5].flatMap(z => [[-.5, 0, z], [.5, 0, z], [0, 1, z]]);
      const faces = [[2, 1, 0], [3, 4, 5]];
      connect(faces, [0, 1, 2], [3, 4, 5]);
      return {vertices, faces};
    }
    case "cyl": return lathe([[.5, 0], [.5, 1]], 24);
    case "cone": return lathe([[.5, 0], [0, 1]], 24);
    case "disc": return lathe([[.5, 0]], 24);
    case "octa": return lathe([[0, 0], [.5, .5], [0, 1]], 4);
    case "tube": return lathe([[.5, 0], [.5, 1], [.32, 1], [.32, 0]], 24, true);
    case "torus":
      return lathe(series(8, i => {
        const t = tau * i / 8;
        return [.35 + .15 * Math.cos(t), .5 + .5 * Math.sin(t)];
      }), 24, true);
    case "ball":
      return lathe(series(11, i => {
        const t = Math.PI * (i - 5) / 10;
        return [.5 * Math.cos(t), .5 + .5 * Math.sin(t)];
      }), 16);
    case "capsule": {
      const cap = upper => series(5, i => {
        const t = Math.PI * (upper ? i : i - 4) / 8;
        return [.5 * Math.cos(t), (upper ? .75 : .25) + .25 * Math.sin(t)];
      });
      return lathe([...cap(false), ...cap(true)], 16);
    }
    default: throw new RangeError(`未知基础模型 ${shape}`);
  }
}

// Inline icons use their own paint IDs even when repeated in multiple panels.
let nextIcon = 0;
export function primitiveIcon(shape) {
  const prefix = "eagle-primitive-" + (++nextIcon) + "-";
  const defs = [];
  function gradient(colors, axis = 'x2="100%" y2="0%"', tag = "linearGradient") {
    const id = prefix + defs.length;
    const stops = colors.split(" ");
    defs.push(`<${tag} id="${id}" ${axis}>` + stops.map((color, i) =>
      `<stop offset="${i/(stops.length-1)}" stop-color="#${color}"/>`).join("") + `</${tag}>`);
    return `url(#${id})`;
  }
  const path = (d, fill) => `<path fill="${fill}" d="${d}"/>`;
  const oval = (x, y, w, h, fill) => `<ellipse cx="${x}" cy="${y}" rx="${w}" ry="${h}" fill="${fill}"/>`;
  const diagonal = 'x2="100%" y2="100%"';
  const light = () => gradient("fffefa f5ead9", diagonal);
  const paper = () => gradient("fff9ec e9dcc8 cdbca8", diagonal);
  const edge = () => gradient("d8c9b6 b7a793 998a7a", diagonal);
  const wall = () => gradient("d3c5b1 fff9ea f5ecdd d8cbb7 ab9d8d 948777");
  const shadow = gradient("00000099 00000055 00000000", 'cx="50%" cy="50%" r="50%"', "radialGradient");
  let art = "";
  switch (shape) {
    case "cube":
      art = path("M7 10 21 4 39 9 25 16Z", light()) +
        path("M7 10 25 16V36L7 29Z", paper()) + path("M25 16 39 9V29L25 36Z", edge());
      break;
    case "plane":
      art = path("M2 21 19 11 44 19 27 30Z", light()) +
        '<path d="M10.3 23.9 27.3 13.7M18.7 27 35.7 16.3M7.7 17.7 32.7 26.3M13.3 14.3 38.3 22.7" fill="none" stroke="#c7b69f" stroke-width=".55"/>' +
        path("M2 21 27 30 44 19V20L27 31 2 22Z", edge());
      break;
    case "cyl":
    case "tube":
      art = path("M9 10H37V29A14 6 0 0 1 9 29Z", wall()) + oval(23, 10, 14, 6, light());
      if (shape === "tube") art += oval(23, 10, 9.5, 3.75, gradient("81715e a59581 d8cbb5"));
      break;
    case "cone":
      art = path("M23 4 40 29A17 6 0 0 1 6 29Z", paper()) +
        path("M23 4 40 29Q39 33 27 35Z", edge()) +
        path("M23 4 16 34.5Q12 34 10 32.9Z", "#fffaf070");
      break;
    case "disc":
      art = oval(23, 22, 19, 9, edge()) + oval(23, 21, 19, 9, light());
      break;
    case "ball":
      art = oval(23, 20, 15.5, 15.5, gradient("fffef8 ece2d1 c4b5a0 847867 ab9f8e",
        'cx="32%" cy="24%" r="80%"', "radialGradient"));
      break;
    case "torus": {
      const arc = (y, width, color) => `<ellipse cx="23" cy="${y}" rx="14.3" ry="8.3" fill="none" stroke="${color}" stroke-width="${width}"/>`;
      art = arc(22, 9, edge()) + arc(20, 8.8, paper()) + arc(19.3, 5.5, light());
      break;
    }
    case "pyramid":
      art = path("M23 4 26 36 4 29Z", paper()) + path("M23 4 42 26 26 36Z", edge());
      break;
    case "prism":
      art = path("M16 12 31 6 43 25 28 34Z", edge()) + path("M16 12 28 34 3 29Z", paper());
      break;
    case "octa":
      art = path("M23 3 26 25 6 20Z", light()) + path("M23 3 40 18 26 25Z", paper()) +
        path("M6 20 26 25 23 37Z", edge()) + path("M26 25 40 18 23 37Z", "#938475");
      break;
    case "capsule":
      art = '<g transform="rotate(22 23 20)">' +
        path("M14 12A9 9 0 0 1 32 12V28A9 9 0 0 1 14 28Z", wall()) +
        path("M15 10A8 8 0 0 1 30 8Q21 6 15 14Z", "#fffef850") +
        path("M14 27Q20 35 32 27A9 9 0 0 1 14 27Z", "#75695244") + "</g>";
      break;
    default: throw new RangeError(`未知基础模型 ${shape}`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="46" height="40" viewBox="0 0 46 40"><defs>${defs.join("")}</defs>${oval(24, 35, 21, 4.3, shadow)}${art}</svg>`;
}
