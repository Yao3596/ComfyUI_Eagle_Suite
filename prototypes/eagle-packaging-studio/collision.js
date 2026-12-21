// Millimetres, Y up. A footprint extruded over the object's height gives a
// conservative clearance test for bottles, spheres, arches and flexible bags.
(() => {
  "use strict";
  const EPS = 1e-6;
  const X = [1, 0], Z = [0, 1];
  const round = new Set(["cylinder", "bottle", "sphere", "podium", "orange","cyl","cone","disc","tube","ball","capsule"]);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const delta = (a, b) => [b.x - a.x, b.z - a.z];
  const normal = (x, z) => {
    const length = Math.hypot(x, z);
    return length > EPS ? [x / length, z / length] : X;
  };

  // Cut the upright contour just below the shoulder. Each pair of crossings
  // gives the full width of one tab, even when its tip is chamfered.
  function tabSpans(o) {
    const {outer, tab} = o.plate;
    if (!(tab > 0 && tab < 1) || !outer?.length) return;
    const height = 1 - tab + tab * 1e-7, xs = [];
    for (let i = 0; i < outer.length; i++) {
      const [x,y] = outer[i], [u,v] = outer[(i+1) % outer.length];
      if ((y > height) === (v > height)) continue;
      xs.push((x + (u-x) * (height-y) / (v-y) - .5) * o.w);
    }
    if (xs.length && xs.length <= 16 && !(xs.length % 2)) return xs.sort((a,b) => a-b);
  }

  function bounds(o) {
    const rad = Math.PI / 180;
    const angle = (o.ry || 0) * rad;
    const c = Math.cos(angle), s = Math.sin(angle);
    const w = o.w / 2, d = (o.d ?? o.w) / 2;
    // Three.js positive Y rotation maps the local +X axis towards -Z.
    const axes = [[c, -s], [s, c]];
    const edited = Array.isArray(o.vertices) && o.vertices.length &&
      o.vertices.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite));
    if (!edited && !o.rx && !o.rz) {
      const body = {
        id: o.id, x: o.x, z: o.z, bottom: o.y, top: o.y + o.h, low: 0, w, d,
        axes: round.has(o.shape) ? [] : axes,
      };
      if (o.shape === "panel" && o.plate?.tab) {
        body.tabs = tabSpans(o);
        body.tabHeight = o.plate.tab * o.h;
      }
      if (o.shape === "block" && o.plate?.holes?.length) body.slots = o.plate.holes;
      return body;
    }

    // Three YXZ applies local Z, then X, then Y. Enclose the tilted points
    // before the final yaw so the footprint keeps its two oriented SAT axes.
    const ax = (o.rx || 0) * rad, az = (o.rz || 0) * rad;
    const cx = Math.cos(ax), sx = Math.sin(ax), cz = Math.cos(az), sz = Math.sin(az);
    let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
    let back = Infinity, front = -Infinity;
    function include(x, y, z) {
      const u = cz * x - sz * y, v = sz * x + cz * y;
      const height = cx * v - sx * z, depth = sx * v + cx * z;
      left = Math.min(left, u); right = Math.max(right, u);
      low = Math.min(low, height); high = Math.max(high, height);
      back = Math.min(back, depth); front = Math.max(front, depth);
    }
    if (edited) {
      // Zero-height sheets store out-of-plane edits directly in mm.
      for (const [x,y,z] of o.vertices) include(x * o.w, y * (o.h || 1), z * (o.d ?? o.w));
    } else {
      for (const x of [-w,w]) for (const y of [0,o.h]) for (const z of [-d,d]) include(x,y,z);
    }
    const x = (left + right) / 2, z = (front + back) / 2;
    return {
      id: o.id, x: o.x + c * x + s * z, z: o.z - s * x + c * z,
      bottom: o.y + low, top: o.y + high, low,
      w: (right - left) / 2, d: (front - back) / 2, axes,
    };
  }

  function extent(body, axis) {
    if (!body.axes.length) return Math.max(body.w, body.d);
    return body.w * Math.abs(dot(body.axes[0], axis)) +
           body.d * Math.abs(dot(body.axes[1], axis));
  }

  function footprint(a, b) {
    const offset = delta(a, b);
    const axes = a.axes.concat(b.axes);
    if (!axes.length) axes.push(normal(...offset));
    else if (axes.length === 2) {
      // A circle can clear a box corner while overlapping both face normals.
      const box = a.axes.length ? a : b;
      const [u, v] = box.axes;
      const x = Math.max(-box.w, Math.min(box.w, dot(offset, u)));
      const z = Math.max(-box.d, Math.min(box.d, dot(offset, v)));
      const dx = offset[0] - x * u[0] - z * v[0];
      const dz = offset[1] - x * u[1] - z * v[1];
      if (Math.hypot(dx, dz) > EPS) axes.push(normal(dx, dz));
    }
    let depth = Infinity, direction;
    for (const axis of axes) {
      const separation = dot(offset, axis);
      const overlap = extent(a, axis) + extent(b, axis) - Math.abs(separation);
      if (overlap <= EPS) return null;
      if (overlap < depth) {
        depth = overlap;
        direction = separation < 0 ? [-axis[0], -axis[1]] : axis;
      }
    }
    return { depth, direction };
  }

  const sameLevel = (a, b) => Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom) > EPS;
  const visible = o => o.visible !== false;

  function inSlot(ring, [x,y]) {
    let inside = false;
    for (let i = 0; i < ring.length; i++) {
      const [a,b] = ring[i], [u,v] = ring[(i+1) % ring.length];
      const dx = u-a, dy = v-b;
      // A zero-clearance slot may touch the tab exactly.
      const t = Math.max(0, Math.min(1, ((x-a)*dx+(y-b)*dy)/(dx*dx+dy*dy || 1)));
      if ((x-a-t*dx)**2 + (y-b-t*dy)**2 < EPS*EPS) return true;
      if ((b > y) !== (v > y) && x < a + dx*(y-b)/dy) inside = !inside;
    }
    return inside;
  }

  // A hole only grants clearance to the tab that actually fits it. Project
  // its four corners into the base's normalized XZ coordinates, respecting
  // independent yaw, position and scale changes to both pieces.
  function seatDepth(panel, base) {
    if (!panel.tabs || !base.slots || panel.tabHeight > base.top-base.bottom+EPS) return 0;
    const [u,v] = panel.axes, [dx,dz] = delta(base, panel);
    function corner(x, z) {
      const p = [dx + x*u[0] + z*v[0], dz + x*u[1] + z*v[1]];
      return [.5 + dot(p,base.axes[0])/(2*base.w), .5 + dot(p,base.axes[1])/(2*base.d)];
    }
    const used = new Set();
    for (let i = 0; i < panel.tabs.length; i += 2) {
      const l = panel.tabs[i], r = panel.tabs[i+1];
      const corners = [corner(l,-panel.d), corner(r,-panel.d), corner(r,panel.d), corner(l,panel.d)];
      const slot = base.slots.find(ring => !used.has(ring) && corners.every(p => inSlot(ring,p)));
      if (!slot) return 0;
      used.add(slot);
    }
    return panel.tabHeight;
  }
  const seated = (panel,base) => panel.tabs && base.slots && panel.bottom >= base.bottom-EPS &&
    panel.bottom+panel.tabHeight >= base.top-EPS && seatDepth(panel,base) > 0;
  function contact(a,b) {
    const hit = footprint(a,b);
    return hit && (seated(a,b) || seated(b,a)) ? null : hit;
  }

  function pairs(objects) {
    const bodies = objects.filter(visible).map(bounds), result = [];
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        if (!sameLevel(a, b)) continue;
        const hit = contact(a, b);
        if (!hit) continue;
        const { depth, direction: [x, z] } = hit;
        result.push({ a: a.id, b: b.id, depth, dx: x * depth, dz: z * depth });
      }
    }
    return result;
  }

  function resolve(objects) {
    const fixed = [];
    return objects.map(original => {
      const o = { ...original };
      if (!visible(o)) return o;
      const b = bounds(o);
      if (b.bottom < 0) {
        o.y = 0 - b.low;
        b.top -= b.bottom;
        b.bottom = 0;
      }
      const neighbours = fixed.filter(a => sameLevel(a, b));
      const hits = neighbours.map(a => contact(a, b)).filter(Boolean);
      if (hits.length) {
        // Walk along each candidate direction in order of farthest edge.
        // Each step clears every previous edge, so tight clusters cannot cycle.
        const directions = [...hits.map(hit => hit.direction), X, Z, [-1, 0], [0, -1]];
        let best = Infinity;
        for (const dir of directions) {
          const trial = { ...b };
          const edges = neighbours.map(a => ({
            a, distance: extent(a, dir) + extent(b, dir) - dot(delta(a, b), dir),
          })).sort((l, r) => l.distance - r.distance);
          let distance = 0;
          for (const edge of edges) {
            if (edge.distance <= distance || !contact(edge.a, trial)) continue;
            distance = edge.distance;
            trial.x = b.x + dir[0] * distance;
            trial.z = b.z + dir[1] * distance;
          }
          if (distance < best - EPS) {
            best = distance;
            // A tilted or edited body's footprint is offset from its pivot.
            o.x = original.x + dir[0] * distance;
            o.z = original.z + dir[1] * distance;
          }
        }
      }
      fixed.push(bounds(o));
      return o;
    });
  }

  function floor(objects, id) {
    return objects.map(o => {
      if (o.id !== id || !visible(o)) return { ...o };
      const b = bounds(o);
      let y = 0;
      for (const other of objects) {
        if (other.id === id || !visible(other)) continue;
        const a = bounds(other);
        if (a.bottom > Math.max(0, b.bottom) + EPS) continue;
        if (a.top > y && footprint(a, b) && !seated(a,b)) y = Math.max(y, a.top - seatDepth(b,a));
      }
      return { ...o, y: y - b.low };
    });
  }

  globalThis.EagleCollision = Object.freeze({ pairs, resolve, floor });
})();
