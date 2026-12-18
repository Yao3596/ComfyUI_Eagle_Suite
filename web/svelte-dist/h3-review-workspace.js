var Or = Array.isArray, $i = Array.prototype.indexOf, Kt = Array.prototype.includes, $t = Array.from, Dr = Object.defineProperty, He = Object.getOwnPropertyDescriptor, Ir = Object.getOwnPropertyDescriptors, Ji = Object.prototype, Xi = Array.prototype, Cn = Object.getPrototypeOf, yr = Object.isExtensible;
const Zi = () => {
};
function Qi(e) {
  return e();
}
function yn(e) {
  for (var t = 0; t < e.length; t++)
    e[t]();
}
function Fr() {
  var e, t, n = new Promise((r, i) => {
    e = r, t = i;
  });
  return { promise: n, resolve: e, reject: t };
}
const U = 2, st = 4, Rt = 8, Br = 1 << 24, ue = 16, ae = 32, Te = 64, wn = 128, Ln = 256, ie = 512, F = 1024, H = 2048, se = 4096, z = 8192, G = 16384, ut = 32768, Ut = 1 << 25, at = 65536, Wt = 1 << 17, es = 1 << 18, ft = 1 << 19, jr = 1 << 20, ke = 1 << 25, ze = 65536, Vt = 1 << 21, rt = 1 << 22, Ae = 1 << 23, Ke = /* @__PURE__ */ Symbol("$state"), Hr = /* @__PURE__ */ Symbol("component"), ts = /* @__PURE__ */ Symbol("legacy props"), ns = /* @__PURE__ */ Symbol(""), Kr = /* @__PURE__ */ Symbol("attributes"), Sn = /* @__PURE__ */ Symbol("class"), rs = /* @__PURE__ */ Symbol("style"), En = /* @__PURE__ */ Symbol("text"), At = new class extends Error {
  name = "StaleReactionError";
  message = "The reaction that called `getAbortSignal()` was re-run or destroyed";
}(), is = (
  // We gotta write it like this because after downleveling the pure comment may end up in the wrong location
  !!globalThis.document?.contentType && /* @__PURE__ */ globalThis.document.contentType.includes("xml")
), ss = 1, as = 2, ls = 16, os = 1, us = 2, fs = 4, cs = 8, ds = 16, vs = 1, hs = 2, j = /* @__PURE__ */ Symbol("uninitialized"), ps = "http://www.w3.org/1999/xhtml";
function _s() {
  console.warn("https://svelte.dev/e/derived_inert");
}
function gs() {
  console.warn("https://svelte.dev/e/svelte_boundary_reset_noop");
}
function Ur(e) {
  return e === this.v;
}
function ms(e, t) {
  return e != e ? t == t : e !== t || e !== null && typeof e == "object" || typeof e == "function";
}
function Wr(e) {
  return !ms(e, this.v);
}
function Vr(e) {
  throw new Error("https://svelte.dev/e/lifecycle_outside_component");
}
function bs() {
  throw new Error("https://svelte.dev/e/async_derived_orphan");
}
function ys(e, t, n) {
  throw new Error("https://svelte.dev/e/each_key_duplicate");
}
function ws(e) {
  throw new Error("https://svelte.dev/e/effect_in_teardown");
}
function Ss() {
  throw new Error("https://svelte.dev/e/effect_in_unowned_derived");
}
function Es(e) {
  throw new Error("https://svelte.dev/e/effect_orphan");
}
function ks() {
  throw new Error("https://svelte.dev/e/effect_update_depth_exceeded");
}
function Ts(e) {
  throw new Error("https://svelte.dev/e/props_invalid_value");
}
function xs() {
  throw new Error("https://svelte.dev/e/state_descriptors_fixed");
}
function Ns() {
  throw new Error("https://svelte.dev/e/state_prototype_fixed");
}
function Ms() {
  throw new Error("https://svelte.dev/e/state_unsafe_mutation");
}
function Rs() {
  throw new Error("https://svelte.dev/e/svelte_boundary_reset_onerror");
}
let ct = !1;
function As() {
  ct = !0;
}
let C = null;
function lt(e) {
  C = e;
}
function zr(e, t = !1, n) {
  C = {
    p: C,
    i: !1,
    c: null,
    e: null,
    s: e,
    x: null,
    r: (
      /** @type {Effect} */
      k
    ),
    l: ct && !t ? { s: null, u: null, $: [] } : null
  };
}
function qr(e) {
  var t = (
    /** @type {ComponentContext} */
    C
  ), n = t.e;
  if (n !== null) {
    t.e = null;
    for (var r of n)
      oi(r);
  }
  return e !== void 0 && (t.x = e), t.i = !0, C = t.p, On(e);
}
function On(e = {}) {
  return Dr(e, Hr, { value: !0 }), e;
}
function dt() {
  return !ct || C !== null && C.l === null;
}
let et = [];
function Ps() {
  var e = et;
  et = [], yn(e);
}
function Re(e) {
  if (et.length === 0) {
    var t = et;
    queueMicrotask(() => {
      t === et && Ps();
    });
  }
  et.push(e);
}
const Cs = -7169;
function O(e, t) {
  e.f = e.f & Cs | t;
}
function Dn(e) {
  (e.f & ie) !== 0 || e.deps === null ? O(e, F) : O(e, se);
}
function Yr(e) {
  if (e !== null)
    for (const t of e)
      (t.f & U) === 0 || (t.f & ze) === 0 || (t.f ^= ze, Yr(
        /** @type {Derived} */
        t.deps
      ));
}
function Gr(e, t, n) {
  (e.f & H) !== 0 ? t.add(e) : (e.f & se) !== 0 && n.add(e), Yr(e.deps), O(e, F);
}
let Dt = !1;
function Ls(e) {
  var t = Dt;
  try {
    return Dt = !1, [e(), Dt];
  } finally {
    Dt = t;
  }
}
function Pt(e) {
  var t = T, n = k;
  le(null), oe(null);
  try {
    return e();
  } finally {
    le(t), oe(n);
  }
}
function Os(e, t, n, r) {
  const i = dt() ? xt : In;
  var a = e.filter((h) => !h.settled), o = t.map(i);
  if (n.length === 0 && a.length === 0) {
    r(o);
    return;
  }
  var l = (
    /** @type {Effect} */
    k
  ), u = Ds(), f = a.length === 1 ? a[0].promise : a.length > 1 ? Promise.all(a.map((h) => h.promise)) : null;
  function p(h) {
    if ((l.f & G) === 0) {
      u();
      try {
        r([...o, ...h]);
      } catch (d) {
        ve(d, l);
      }
      zt();
    }
  }
  var c = $r();
  if (n.length === 0) {
    f.then(() => p([])).finally(c);
    return;
  }
  function _() {
    Promise.all(n.map((h) => /* @__PURE__ */ Is(h))).then(p).catch((h) => ve(h, l)).finally(c);
  }
  f ? f.then(() => {
    u(), _(), zt();
  }) : _();
}
function Ds() {
  var e = (
    /** @type {Effect} */
    k
  ), t = T, n = C, r = (
    /** @type {Batch} */
    N
  );
  return function(a = !0) {
    oe(e), le(t), lt(n), a && (e.f & G) === 0 && (r?.activate(), r?.apply());
  };
}
function zt(e = !0) {
  oe(null), le(null), lt(null), e && N?.deactivate();
}
function $r() {
  var e = (
    /** @type {Effect} */
    k
  ), t = e.b, n = (
    /** @type {Batch} */
    N
  ), r = !!t?.is_rendered();
  return t?.update_pending_count(1, n), n.increment(r, e), () => {
    t?.update_pending_count(-1, n), n.decrement(r, e);
  };
}
// @__NO_SIDE_EFFECTS__
function xt(e) {
  var t = U | H;
  return k !== null && (k.f |= ft), {
    ctx: C,
    deps: null,
    effects: null,
    equals: Ur,
    f: t,
    fn: e,
    reactions: null,
    rv: 0,
    v: (
      /** @type {V} */
      j
    ),
    wv: 0,
    parent: k,
    ac: null
  };
}
const St = /* @__PURE__ */ Symbol("obsolete");
// @__NO_SIDE_EFFECTS__
function Is(e, t, n) {
  let r = (
    /** @type {Effect | null} */
    k
  );
  r === null && bs();
  var i = (
    /** @type {Promise<V>} */
    /** @type {unknown} */
    void 0
  ), a = qe(
    /** @type {V} */
    j
  ), o = !T, l = /* @__PURE__ */ new Set();
  return Qs(() => {
    var u = (
      /** @type {Effect} */
      k
    ), f = Fr();
    i = f.promise;
    try {
      Promise.resolve(e()).then(f.resolve, (h) => {
        h !== At && f.reject(h);
      }).finally(zt);
    } catch (h) {
      f.reject(h), zt();
    }
    var p = (
      /** @type {Batch} */
      N
    );
    if (o) {
      if ((u.f & ut) !== 0)
        var c = $r();
      if (
        // boundary can be null if the async derived is inside an $effect.root not connected to the component render tree
        r.b?.is_rendered()
      )
        p.async_deriveds.get(u)?.reject(St);
      else
        for (const h of l.values())
          h.reject(St);
      l.add(f), p.async_deriveds.set(u, f);
    }
    const _ = (h, d = void 0) => {
      c?.(), l.delete(f), d !== St && (p.activate(), d ? (a.f |= Ae, ot(a, d)) : ((a.f & Ae) !== 0 && (a.f ^= Ae), ot(a, h)), p.deactivate());
    };
    f.promise.then(_, (h) => _(null, h || "unknown"));
  }), Kn(() => {
    for (const u of l)
      u.reject(St);
  }), new Promise((u) => {
    function f(p) {
      function c() {
        p === i ? u(a) : f(i);
      }
      p.then(c, c);
    }
    f(i);
  });
}
// @__NO_SIDE_EFFECTS__
function In(e) {
  const t = /* @__PURE__ */ xt(e);
  return t.equals = Wr, t;
}
function Fs(e) {
  var t = e.effects;
  if (t !== null) {
    e.effects = null;
    for (var n = 0; n < t.length; n += 1)
      $(
        /** @type {Effect} */
        t[n]
      );
  }
}
function Fn(e) {
  var t, n = k, r = e.parent;
  if (!xe && r !== null && e.v !== j && // if it was never evaluated before, it's guaranteed to fail downstream, so we try to execute instead
  (r.f & (G | z)) !== 0)
    return _s(), e.v;
  oe(r);
  try {
    e.f &= ~ze, Fs(e), t = _i(e);
  } finally {
    oe(n);
  }
  return t;
}
function Jr(e) {
  var t = Fn(e);
  if (!e.equals(t) && (e.wv = hi(), (!N?.is_fork || e.deps === null) && (N !== null ? (N.capture(e, t, !0), kn?.capture(e, t, !0)) : e.v = t, e.deps === null))) {
    O(e, F);
    return;
  }
  xe || (fe !== null ? (Hn() || N?.is_fork) && fe.set(e, t) : Dn(e));
}
function Bs(e) {
  if (e.effects !== null)
    for (const t of e.effects)
      (t.teardown || t.ac) && (t.teardown?.(), t.ac !== null && Pt(() => {
        t.ac.abort(At), t.ac = null;
      }), t.fn !== null && (t.teardown = Zi), Mt(t, 0), Un(t));
}
function Xr(e) {
  if (e.effects !== null)
    for (const t of e.effects)
      t.teardown && t.fn !== null && Ye(t);
}
let vn = null, Je = null, N = null, kn = null, fe = null, Tn = null, hn = !1, tt = null, jt = null;
var wr = 0;
let js = 1;
class Pe {
  id = js++;
  /** True as soon as `#process` was called */
  #t = !1;
  linked = !0;
  /** @type {Batch | null} */
  #a = null;
  /** @type {Batch | null} */
  #e = null;
  /** @type {Map<Effect, ReturnType<typeof deferred<any>>>} */
  async_deriveds = /* @__PURE__ */ new Map();
  /**
   * The current values of any signals that are updated in this batch.
   * Tuple format: [value, is_derived] (note: is_derived is false for deriveds, too, if they were overridden via assignment)
   * They keys of this map are identical to `this.#previous`
   * @type {Map<Value, [any, boolean]>}
   */
  current = /* @__PURE__ */ new Map();
  /**
   * The values of any signals (sources and deriveds) that are updated in this batch _before_ those updates took place.
   * They keys of this map are identical to `this.#current`
   * @type {Map<Value, any>}
   */
  previous = /* @__PURE__ */ new Map();
  /**
   * When the batch is committed (and the DOM is updated), we need to remove old branches
   * and append new ones by calling the functions added inside (if/each/key/etc) blocks
   * @type {Set<(batch: Batch) => void>}
   */
  #o = /* @__PURE__ */ new Set();
  /**
   * If a fork is discarded, we need to destroy any effects that are no longer needed
   * @type {Set<(batch: Batch) => void>}
   */
  #r = /* @__PURE__ */ new Set();
  /**
   * The number of async effects that are currently in flight
   */
  #s = 0;
  /**
   * Async effects that are currently in flight, _not_ inside a pending boundary
   * @type {Map<Effect, number>}
   */
  #n = /* @__PURE__ */ new Map();
  /**
   * A deferred that resolves when the batch is committed, used with `settled()`
   * TODO replace with Promise.withResolvers once supported widely enough
   * @type {{ promise: Promise<void>, resolve: (value?: any) => void, reject: (reason: unknown) => void } | null}
   */
  #l = null;
  /**
   * The root effects that need to be flushed
   * @type {Effect[]}
   */
  #i = [];
  /**
   * Effects created while this batch was active.
   * @type {Effect[]}
   */
  #p = [];
  /**
   * Deferred effects (which run after async work has completed) that are DIRTY
   * @type {Set<Effect>}
   */
  #u = /* @__PURE__ */ new Set();
  /**
   * Deferred effects that are MAYBE_DIRTY
   * @type {Set<Effect>}
   */
  #f = /* @__PURE__ */ new Set();
  /**
   * A map of branches that still exist, but will be destroyed when this batch
   * is committed — we skip over these during `process`.
   * The value contains child effects that were dirty/maybe_dirty before being reset,
   * so they can be rescheduled if the branch survives.
   * @type {Map<Effect, { d: Effect[], m: Effect[] }>}
   */
  #d = /* @__PURE__ */ new Map();
  /**
   * Inverse of #skipped_branches which we need to tell prior batches to unskip them when committing
   * @type {Set<Effect>}
   */
  #_ = /* @__PURE__ */ new Set();
  is_fork = !1;
  #c = !1;
  constructor() {
    Je === null ? vn = Je = this : (Je.#e = this, this.#a = Je), Je = this;
  }
  #b() {
    if (this.is_fork) return !0;
    for (const r of this.#n.keys()) {
      for (var t = r, n = !1; t.parent !== null; ) {
        if (this.#d.has(t)) {
          n = !0;
          break;
        }
        t = t.parent;
      }
      if (!n)
        return !0;
    }
    return !1;
  }
  /**
   * Add an effect to the #skipped_branches map and reset its children
   * @param {Effect} effect
   */
  skip_effect(t) {
    this.#d.has(t) || this.#d.set(t, { d: [], m: [] }), this.#_.delete(t);
  }
  /**
   * Remove an effect from the #skipped_branches map and reschedule
   * any tracked dirty/maybe_dirty child effects
   * @param {Effect} effect
   * @param {(e: Effect) => void} callback
   */
  unskip_effect(t, n = (r) => this.schedule(r)) {
    var r = this.#d.get(t);
    if (r) {
      this.#d.delete(t);
      for (var i of r.d)
        O(i, H), n(i);
      for (i of r.m)
        O(i, se), n(i);
    }
    this.#_.add(t);
  }
  #g() {
    this.#t = !0, wr++ > 1e3 && (this.#h(), Hs());
    for (const u of this.#u)
      this.#f.delete(u), O(u, H), this.schedule(u);
    for (const u of this.#f)
      O(u, se), this.schedule(u);
    const t = this.#i;
    this.#i = [], this.apply();
    var n = tt = [], r = [], i = jt = [];
    for (const u of t)
      try {
        this.#w(u, n, r);
      } catch (f) {
        throw ei(u), this.#b() || this.discard(), f;
      }
    if (N = null, i.length > 0) {
      var a = Pe.ensure();
      for (const u of i)
        a.schedule(u);
    }
    if (tt = null, jt = null, this.#b()) {
      this.#v(r), this.#v(n);
      for (const [u, f] of this.#d)
        Qr(u, f);
      i.length > 0 && /** @type {unknown} */
      N.#g();
      return;
    }
    const o = this.#y();
    if (o) {
      this.#v(r), this.#v(n), o.#S(this);
      return;
    }
    this.#u.clear(), this.#f.clear();
    for (const u of this.#o) u(this);
    this.#o.clear(), kn = this, Sr(r), Sr(n), kn = null, this.#l?.resolve();
    var l = (
      /** @type {Batch | null} */
      /** @type {unknown} */
      N
    );
    if (this.#s === 0 && (this.#i.length === 0 || l !== null) && this.#h(), this.#i.length > 0)
      if (l !== null) {
        const u = l;
        u.#i.push(...this.#i.filter((f) => !u.#i.includes(f)));
      } else
        l = this;
    l !== null && (pe.clear(), l.#g());
  }
  /**
   * Traverse the effect tree, executing effects or stashing
   * them for later execution as appropriate
   * @param {Effect} root
   * @param {Effect[]} effects
   * @param {Effect[]} render_effects
   */
  #w(t, n, r) {
    t.f ^= F;
    for (var i = t.first; i !== null; ) {
      var a = i.f, o = (a & (ae | Te)) !== 0, l = o && (a & F) !== 0, u = l || (a & z) !== 0 || this.#d.has(i);
      if (!u && i.fn !== null) {
        o ? i.f ^= F : (a & st) !== 0 ? n.push(i) : vt(i) && ((a & ue) !== 0 && this.#f.add(i), Ye(i));
        var f = i.first;
        if (f !== null) {
          i = f;
          continue;
        }
      }
      for (; i !== null; ) {
        var p = i.next;
        if (p !== null) {
          i = p;
          break;
        }
        i = i.parent;
      }
    }
  }
  #y() {
    for (var t = this.#a; t !== null; ) {
      if (!t.is_fork) {
        for (const [n, [, r]] of this.current)
          if (t.current.has(n) && !r)
            return t;
      }
      t = t.#a;
    }
    return null;
  }
  /**
   * @param {Batch} batch
   */
  #S(t) {
    for (const [r, i] of t.current)
      !this.previous.has(r) && t.previous.has(r) && this.previous.set(r, t.previous.get(r)), this.current.set(r, i);
    for (const [r, i] of t.async_deriveds) {
      const a = this.async_deriveds.get(r);
      a && i.promise.then(a.resolve).catch(a.reject);
    }
    t.async_deriveds.clear(), this.transfer_effects(t.#u, t.#f);
    const n = (r) => {
      var i = r.reactions;
      if (i !== null && !((r.f & U) !== 0 && (r.f & (H | se)) === 0))
        for (const l of i) {
          var a = l.f;
          if ((a & U) !== 0)
            n(
              /** @type {Derived} */
              l
            );
          else {
            var o = (
              /** @type {Effect} */
              l
            );
            a & (rt | ue) && !this.async_deriveds.has(o) && (this.#f.delete(o), O(o, H), this.schedule(o));
          }
        }
    };
    for (const r of this.current.keys())
      n(r);
    this.oncommit(() => t.discard()), t.#h(), N = this, this.#g();
  }
  /**
   * @param {Effect[]} effects
   */
  #v(t) {
    for (var n = 0; n < t.length; n += 1)
      Gr(t[n], this.#u, this.#f);
  }
  /**
   * Associate a change to a given source with the current
   * batch, noting its previous and current values
   * @param {Value} source
   * @param {any} value
   * @param {boolean} [is_derived]
   */
  capture(t, n, r = !1) {
    t.v !== j && !this.previous.has(t) && this.previous.set(t, t.v), (t.f & Ae) === 0 && (this.current.set(t, [n, r]), fe?.set(t, n)), this.is_fork || (t.v = n);
  }
  activate() {
    N = this;
  }
  deactivate() {
    N = null, fe = null;
  }
  flush() {
    try {
      hn = !0, N = this, this.#g();
    } finally {
      wr = 0, Tn = null, tt = null, jt = null, hn = !1, N = null, fe = null, pe.clear();
    }
  }
  discard() {
    for (const t of this.#r) t(this);
    this.#r.clear();
    for (const t of this.async_deriveds.values())
      t.reject(St);
    this.#h(), this.#l?.resolve();
  }
  /**
   * @param {Effect} effect
   */
  register_created_effect(t) {
    this.#p.push(t);
  }
  #m() {
    for (let c = vn; c !== null; c = c.#e) {
      var t = c.id < this.id, n = [];
      for (const [_, [h, d]] of this.current) {
        if (c.current.has(_)) {
          var r = (
            /** @type {[any, boolean]} */
            c.current.get(_)[0]
          );
          if (t && h !== r)
            c.current.set(_, [h, d]);
          else
            continue;
        }
        n.push(_);
      }
      if (t)
        for (const [_, h] of this.async_deriveds) {
          const d = c.async_deriveds.get(_);
          d && h.promise.then(d.resolve).catch(d.reject);
        }
      var i = [...c.current.keys()].filter(
        (_) => !/** @type {[any, boolean]} */
        c.current.get(_)[1]
      );
      if (!(!c.#t || i.length === 0)) {
        var a = i.filter((_) => !this.current.has(_));
        if (a.length === 0)
          t && c.discard();
        else if (n.length > 0) {
          if (t)
            for (const _ of this.#_)
              c.unskip_effect(_, (h) => {
                (h.f & (ue | rt)) !== 0 ? c.schedule(h) : c.#v([h]);
              });
          c.activate();
          var o = /* @__PURE__ */ new Set(), l = /* @__PURE__ */ new Map();
          for (var u of n)
            Zr(u, a, o, l);
          l = /* @__PURE__ */ new Map();
          var f = [...c.current].filter(([_, h]) => {
            const d = this.current.get(_);
            return d ? d[0] !== h[0] || d[1] !== h[1] : !0;
          }).map(([_]) => _);
          if (f.length > 0)
            for (const _ of this.#p)
              (_.f & (G | z | Wt)) === 0 && Bn(_, f, l) && ((_.f & (rt | ue)) !== 0 ? (O(_, H), c.schedule(_)) : c.#u.add(_));
          if (c.#i.length > 0 && !c.#c) {
            c.apply();
            for (var p of c.#i)
              c.#w(p, [], []);
            c.#i = [];
          }
          c.deactivate();
        }
      }
    }
  }
  /**
   * @param {boolean} blocking
   * @param {Effect} effect
   */
  increment(t, n) {
    if (this.#s += 1, t) {
      let r = this.#n.get(n) ?? 0;
      this.#n.set(n, r + 1);
    }
  }
  /**
   * @param {boolean} blocking
   * @param {Effect} effect
   */
  decrement(t, n) {
    if (this.#s -= 1, t) {
      let r = this.#n.get(n) ?? 0;
      r === 1 ? this.#n.delete(n) : this.#n.set(n, r - 1);
    }
    this.#c || (this.#c = !0, Re(() => {
      this.#c = !1, this.linked && this.flush();
    }));
  }
  /**
   * @param {Set<Effect>} dirty_effects
   * @param {Set<Effect>} maybe_dirty_effects
   */
  transfer_effects(t, n) {
    for (const r of t)
      this.#u.add(r);
    for (const r of n)
      this.#f.add(r);
    t.clear(), n.clear();
  }
  /** @param {(batch: Batch) => void} fn */
  oncommit(t) {
    this.#o.add(t);
  }
  /** @param {(batch: Batch) => void} fn */
  ondiscard(t) {
    this.#r.add(t);
  }
  settled() {
    return (this.#l ??= Fr()).promise;
  }
  static ensure() {
    if (N === null) {
      const t = N = new Pe();
      hn || Re(() => {
        t.#t || t.flush();
      });
    }
    return N;
  }
  apply() {
    {
      fe = null;
      return;
    }
  }
  /**
   *
   * @param {Effect} effect
   */
  schedule(t) {
    if (Tn = t, t.b?.is_pending && (t.f & (st | Rt | Br)) !== 0 && (t.f & ut) === 0) {
      t.b.defer_effect(t);
      return;
    }
    for (var n = t; n.parent !== null; ) {
      n = n.parent;
      var r = n.f;
      if (tt !== null && n === k && (T === null || (T.f & U) === 0))
        return;
      if ((r & (Te | ae)) !== 0) {
        if ((r & F) === 0)
          return;
        n.f ^= F;
      }
    }
    this.#i.push(n);
  }
  #h() {
    if (this.linked) {
      var t = this.#a, n = this.#e;
      t === null ? vn = n : t.#e = n, n === null ? Je = t : n.#a = t, this.linked = !1;
    }
  }
}
function Hs() {
  try {
    ks();
  } catch (e) {
    ve(e, Tn);
  }
}
let Se = null;
function Sr(e) {
  var t = e.length;
  if (t !== 0) {
    for (var n = 0; n < t; ) {
      var r = e[n++];
      if ((r.f & (G | z)) === 0 && vt(r) && (Se = /* @__PURE__ */ new Set(), Ye(r), r.deps === null && r.first === null && r.nodes === null && r.teardown === null && r.ac === null && fi(r), Se?.size > 0)) {
        pe.clear();
        for (const i of Se) {
          if ((i.f & (G | z)) !== 0) continue;
          const a = [i];
          let o = i.parent;
          for (; o !== null; )
            Se.has(o) && (Se.delete(o), a.push(o)), o = o.parent;
          for (let l = a.length - 1; l >= 0; l--) {
            const u = a[l];
            (u.f & (G | z)) === 0 && Ye(u);
          }
        }
        Se.clear();
      }
    }
    Se = null;
  }
}
function Zr(e, t, n, r) {
  if (!n.has(e) && (n.add(e), e.reactions !== null))
    for (const i of e.reactions) {
      const a = i.f;
      (a & U) !== 0 ? Zr(
        /** @type {Derived} */
        i,
        t,
        n,
        r
      ) : (a & (rt | ue)) !== 0 && (a & H) === 0 && Bn(i, t, r) && (O(i, H), jn(
        /** @type {Effect} */
        i
      ));
    }
}
function Bn(e, t, n) {
  const r = n.get(e);
  if (r !== void 0) return r;
  if (e.deps !== null)
    for (const i of e.deps) {
      if (Kt.call(t, i))
        return !0;
      if ((i.f & U) !== 0 && Bn(
        /** @type {Derived} */
        i,
        t,
        n
      ))
        return n.set(
          /** @type {Derived} */
          i,
          !0
        ), !0;
    }
  return n.set(e, !1), !1;
}
function jn(e) {
  N.schedule(e);
}
function Qr(e, t) {
  if (!((e.f & ae) !== 0 && (e.f & F) !== 0)) {
    (e.f & H) !== 0 ? t.d.push(e) : (e.f & se) !== 0 && t.m.push(e), O(e, F);
    for (var n = e.first; n !== null; )
      Qr(n, t), n = n.next;
  }
}
function ei(e) {
  O(e, F);
  for (var t = e.first; t !== null; )
    ei(t), t = t.next;
}
let qt = /* @__PURE__ */ new Set();
const pe = /* @__PURE__ */ new Map();
let ti = !1;
function qe(e, t) {
  var n = {
    f: 0,
    // TODO ideally we could skip this altogether, but it causes type errors
    v: e,
    reactions: null,
    equals: Ur,
    rv: 0,
    wv: 0
  };
  return n;
}
// @__NO_SIDE_EFFECTS__
function Ne(e, t) {
  const n = qe(e);
  return na(n), n;
}
// @__NO_SIDE_EFFECTS__
function x(e, t = !1, n = !0) {
  const r = qe(e);
  return t || (r.equals = Wr), ct && n && C !== null && C.l !== null && (C.l.s ??= []).push(r), r;
}
function Ks(e, t) {
  return g(
    e,
    L(() => s(e))
  ), t;
}
function g(e, t, n = !1) {
  T !== null && // since we are untracking the function inside `$inspect.with` we need to add this check
  // to ensure we error if state is set inside an inspect effect
  (!ce || (T.f & Wt) !== 0) && dt() && (T.f & (U | ue | rt | Wt)) !== 0 && (_e === null || !_e.has(e)) && Ms();
  let r = n ? nt(t) : t;
  return ot(e, r, jt);
}
function ot(e, t, n = null) {
  if (!e.equals(t)) {
    xe ? pe.set(e, t) : pe.has(e) || pe.set(e, e.v);
    var r = Pe.ensure();
    if (r.capture(e, t), (e.f & U) !== 0) {
      const i = (
        /** @type {Derived} */
        e
      );
      (e.f & H) !== 0 && Fn(i), fe === null && Dn(i);
    }
    e.wv = hi(), ni(e, H, n), dt() && k !== null && (k.f & F) !== 0 && (k.f & (ae | Te)) === 0 && (ne === null ? ra([e]) : ne.push(e)), !r.is_fork && qt.size > 0 && !ti && Us();
  }
  return t;
}
function Us() {
  ti = !1;
  for (const e of qt) {
    (e.f & F) !== 0 && O(e, se);
    let t;
    try {
      t = vt(e);
    } catch {
      t = !0;
    }
    t && Ye(e);
  }
  qt.clear();
}
function kt(e) {
  g(e, e.v + 1);
}
function ni(e, t, n) {
  var r = e.reactions;
  if (r !== null)
    for (var i = dt(), a = r.length, o = 0; o < a; o++) {
      var l = r[o], u = l.f;
      if (!(!i && l === k)) {
        var f = (u & H) === 0;
        if (f && O(l, t), (u & Wt) !== 0)
          qt.add(
            /** @type {Effect} */
            l
          );
        else if ((u & U) !== 0) {
          var p = (
            /** @type {Derived} */
            l
          );
          fe?.delete(p), (u & ze) === 0 && (u & ie && (k === null || (k.f & Vt) === 0) && (l.f |= ze), ni(p, se, n));
        } else if (f) {
          var c = (
            /** @type {Effect} */
            l
          );
          (u & ue) !== 0 && Se !== null && Se.add(c), n !== null ? n.push(c) : jn(c);
        }
      }
    }
}
function nt(e) {
  if (typeof e != "object" || e === null || Ke in e || Hr in e)
    return e;
  const t = Cn(e);
  if (t !== Ji && t !== Xi)
    return e;
  var n = /* @__PURE__ */ new Map(), r = Or(e), i = /* @__PURE__ */ Ne(0), a = Ve, o = (l) => {
    if (Ve === a)
      return l();
    var u = T, f = Ve;
    le(null), Tr(a);
    var p = l();
    return le(u), Tr(f), p;
  };
  return r && n.set("length", /* @__PURE__ */ Ne(
    /** @type {any[]} */
    e.length
  )), new Proxy(
    /** @type {any} */
    e,
    {
      defineProperty(l, u, f) {
        (!("value" in f) || f.configurable === !1 || f.enumerable === !1 || f.writable === !1) && xs();
        var p = n.get(u);
        return p === void 0 ? o(() => {
          var c = /* @__PURE__ */ Ne(f.value);
          return n.set(u, c), c;
        }) : g(p, f.value, !0), !0;
      },
      deleteProperty(l, u) {
        var f = n.get(u);
        if (f === void 0) {
          if (u in l) {
            const p = o(() => /* @__PURE__ */ Ne(j));
            n.set(u, p), kt(i);
          }
        } else
          g(f, j), kt(i);
        return !0;
      },
      get(l, u, f) {
        if (u === Ke)
          return e;
        var p = n.get(u), c = u in l;
        if (p === void 0 && (!c || He(l, u)?.writable) && (p = o(() => {
          var h = nt(c ? l[u] : j), d = /* @__PURE__ */ Ne(h);
          return d;
        }), n.set(u, p)), p !== void 0) {
          var _ = s(p);
          return _ === j ? void 0 : _;
        }
        return Reflect.get(l, u, f);
      },
      getOwnPropertyDescriptor(l, u) {
        var f = Reflect.getOwnPropertyDescriptor(l, u);
        if (f && "value" in f) {
          var p = n.get(u);
          p && (f.value = s(p));
        } else if (f === void 0) {
          var c = n.get(u), _ = c?.v;
          if (c !== void 0 && _ !== j)
            return {
              enumerable: !0,
              configurable: !0,
              value: _,
              writable: !0
            };
        }
        return f;
      },
      has(l, u) {
        if (u === Ke)
          return !0;
        var f = n.get(u), p = f !== void 0 && f.v !== j || Reflect.has(l, u);
        if (f !== void 0 || k !== null && (!p || He(l, u)?.writable)) {
          f === void 0 && (f = o(() => {
            var _ = p ? nt(l[u]) : j, h = /* @__PURE__ */ Ne(_);
            return h;
          }), n.set(u, f));
          var c = s(f);
          if (c === j)
            return !1;
        }
        return p;
      },
      set(l, u, f, p) {
        var c = n.get(u), _ = u in l;
        if (r && u === "length")
          for (var h = f; h < /** @type {Source<number>} */
          c.v; h += 1) {
            var d = n.get(h + "");
            d !== void 0 ? g(d, j) : h in l && (d = o(() => /* @__PURE__ */ Ne(j)), n.set(h + "", d));
          }
        if (c === void 0)
          (!_ || He(l, u)?.writable) && (c = o(() => /* @__PURE__ */ Ne(void 0)), g(c, nt(f)), n.set(u, c));
        else {
          _ = c.v !== j;
          var y = o(() => nt(f));
          g(c, y);
        }
        var I = Reflect.getOwnPropertyDescriptor(l, u);
        if (I?.set && I.set.call(p, f), !_) {
          if (r && typeof u == "string") {
            var P = (
              /** @type {Source<number>} */
              n.get("length")
            ), S = Number(u);
            Number.isInteger(S) && S >= P.v && g(P, S + 1);
          }
          kt(i);
        }
        return !0;
      },
      ownKeys(l) {
        s(i);
        var u = Reflect.ownKeys(l).filter((c) => {
          var _ = n.get(c);
          return _ === void 0 || _.v !== j;
        });
        for (var [f, p] of n)
          p.v !== j && !(f in l) && u.push(f);
        return u;
      },
      setPrototypeOf() {
        Ns();
      }
    }
  );
}
var Er, ri, ii, si;
function Ws() {
  if (Er === void 0) {
    Er = window, ri = /Firefox/.test(navigator.userAgent);
    var e = Element.prototype, t = Node.prototype, n = Text.prototype;
    ii = He(t, "firstChild").get, si = He(t, "nextSibling").get, yr(e) && (e[Sn] = void 0, e[Kr] = null, e[rs] = void 0, e.__e = void 0), yr(n) && (n[En] = void 0);
  }
}
function Ue(e = "") {
  return document.createTextNode(e);
}
// @__NO_SIDE_EFFECTS__
function Nt(e) {
  return (
    /** @type {TemplateNode | null} */
    ii.call(e)
  );
}
// @__NO_SIDE_EFFECTS__
function Ct(e) {
  return (
    /** @type {TemplateNode | null} */
    si.call(e)
  );
}
function K(e, t) {
  return /* @__PURE__ */ Nt(e);
}
function Vs(e, t = !1) {
  {
    var n = /* @__PURE__ */ Nt(e);
    return n instanceof Comment && n.data === "" ? /* @__PURE__ */ Ct(n) : n;
  }
}
function ee(e, t = !1) {
  return /* @__PURE__ */ Nt(e);
}
function R(e, t = 1, n = !1) {
  let r = e;
  for (; t--; )
    r = /** @type {TemplateNode} */
    /* @__PURE__ */ Ct(r);
  return r;
}
function zs(e) {
  e.textContent = "";
}
function ai() {
  return !1;
}
function qs(e, t, n) {
  return (
    /** @type {T extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[T] : Element} */
    n ? document.createElement(e, { is: n }) : document.createElement(e)
  );
}
function Ys(e) {
  var t = k;
  if (t === null)
    return T.f |= Ae, e;
  if ((t.f & ut) === 0 && (t.f & st) === 0)
    throw e;
  ve(e, t);
}
function ve(e, t) {
  if (!(t !== null && (t.f & G) !== 0)) {
    for (; t !== null; ) {
      if ((t.f & wn) !== 0 && (t.f & (G | Ut)) === 0) {
        if ((t.f & ut) === 0)
          throw e;
        try {
          t.b.error(e);
          return;
        } catch (n) {
          e = n;
        }
      }
      t = t.parent;
    }
    throw e;
  }
}
function li(e) {
  k === null && (T === null && Es(), Ss()), xe && ws();
}
function Gs(e, t) {
  var n = t.last;
  n === null ? t.last = t.first = e : (n.next = e, e.prev = n, t.last = e);
}
function ge(e, t) {
  var n = k;
  n !== null && (n.f & z) !== 0 && (e |= z);
  var r = {
    ctx: C,
    deps: null,
    nodes: null,
    f: e | H | ie,
    first: null,
    fn: t,
    last: null,
    next: null,
    parent: n,
    b: n && n.b,
    prev: null,
    teardown: null,
    wv: 0,
    ac: null
  };
  N?.register_created_effect(r);
  var i = r;
  if ((e & st) !== 0)
    tt !== null ? tt.push(r) : Pe.ensure().schedule(r);
  else if (t !== null) {
    try {
      Ye(r);
    } catch (o) {
      throw $(r), o;
    }
    i.deps === null && i.teardown === null && i.nodes === null && i.first === i.last && // either `null`, or a singular child
    (i.f & ft) === 0 && (i = i.first, (e & ue) !== 0 && (e & at) !== 0 && i !== null && (i.f |= at));
  }
  if (i !== null && (i.parent = n, n !== null && Gs(i, n), T !== null && (T.f & U) !== 0 && (e & Te) === 0)) {
    var a = (
      /** @type {Derived} */
      T
    );
    (a.effects ??= []).push(i);
  }
  return r;
}
function Hn() {
  return T !== null && !ce;
}
function Kn(e) {
  const t = ge(Rt, null);
  return O(t, F), t.teardown = e, t;
}
function xn(e) {
  li();
  var t = (
    /** @type {Effect} */
    k.f
  ), n = !T && (t & ae) !== 0 && C !== null && !C.i;
  if (n) {
    var r = (
      /** @type {ComponentContext} */
      C
    );
    (r.e ??= []).push(e);
  } else
    return oi(e);
}
function oi(e) {
  return ge(st | jr, e);
}
function $s(e) {
  return li(), ge(Rt | jr, e);
}
function Js(e) {
  Pe.ensure();
  const t = ge(Te | ft, e);
  return (n = {}) => new Promise((r) => {
    n.outro ? We(t, () => {
      $(t), r(void 0);
    }) : ($(t), r(void 0));
  });
}
function Xs(e) {
  return ge(st, e);
}
function D(e, t) {
  var n = (
    /** @type {ComponentContextLegacy} */
    C
  ), r = { effect: null, ran: !1, deps: e };
  n.l.$.push(r), r.effect = Jt(() => {
    if (e(), !r.ran) {
      r.ran = !0;
      var i = (
        /** @type {Effect} */
        k
      );
      try {
        oe(i.parent), L(t);
      } finally {
        oe(i);
      }
    }
  });
}
function Zs() {
  var e = (
    /** @type {ComponentContextLegacy} */
    C
  );
  Jt(() => {
    for (var t of e.l.$) {
      t.deps();
      var n = t.effect;
      (n.f & F) !== 0 && n.deps !== null && O(n, se), vt(n) && Ye(n), t.ran = !1;
    }
  });
}
function Qs(e) {
  return ge(rt | ft, e);
}
function Jt(e, t = 0) {
  return ge(Rt | t, e);
}
function we(e, t = [], n = [], r = []) {
  Os(r, t, n, (i) => {
    ge(Rt, () => {
      e(...i.map(s));
    });
  });
}
function Xt(e, t = 0) {
  var n = ge(ue | t, e);
  return n;
}
function re(e) {
  return ge(ae | ft, e);
}
function ui(e) {
  var t = e.teardown;
  if (t !== null) {
    const n = xe, r = T;
    kr(!0), le(null);
    try {
      t.call(null);
    } catch (i) {
      ve(i, e.parent);
    } finally {
      kr(n), le(r);
    }
  }
}
function Un(e, t = !1) {
  var n = e.first;
  for (e.first = e.last = null; n !== null; ) {
    const i = n.ac;
    i !== null && Pt(() => {
      i.abort(At);
    });
    var r = n.next;
    (n.f & Te) !== 0 ? n.parent = null : $(n, t), n = r;
  }
}
function ea(e) {
  for (var t = e.first; t !== null; ) {
    var n = t.next;
    (t.f & ae) === 0 && $(t), t = n;
  }
}
function $(e, t = !0) {
  var n = !1;
  (t || (e.f & es) !== 0) && e.nodes !== null && e.nodes.end !== null && (ta(
    e.nodes.start,
    /** @type {TemplateNode} */
    e.nodes.end
  ), n = !0), e.f |= Ut, Un(e, t && !n), Mt(e, 0);
  var r = e.nodes && e.nodes.t;
  if (r !== null)
    for (const a of r)
      a.stop();
  ui(e), e.f ^= Ut, e.f |= G;
  var i = e.parent;
  i !== null && i.first !== null && fi(e), e.next = e.prev = e.teardown = e.ctx = e.deps = e.fn = e.nodes = e.ac = e.b = null;
}
function ta(e, t) {
  for (; e !== null; ) {
    var n = e === t ? null : /* @__PURE__ */ Ct(e);
    e.remove(), e = n;
  }
}
function fi(e) {
  var t = e.parent, n = e.prev, r = e.next;
  n !== null && (n.next = r), r !== null && (r.prev = n), t !== null && (t.first === e && (t.first = r), t.last === e && (t.last = n));
}
function We(e, t, n = !0) {
  var r = [];
  e.f |= Ln, ci(e, r, !0);
  var i = () => {
    n && $(e), t && t();
  }, a = r.length;
  if (a > 0) {
    var o = () => --a || i();
    for (var l of r)
      l.out(o);
  } else
    i();
}
function ci(e, t, n) {
  if ((e.f & z) === 0) {
    e.f ^= z;
    var r = e.nodes && e.nodes.t;
    if (r !== null)
      for (const l of r)
        (l.is_global || n) && t.push(l);
    for (var i = e.first; i !== null; ) {
      var a = i.next;
      if ((i.f & Te) === 0) {
        var o = (i.f & at) !== 0 || // If this is a branch effect without a block effect parent,
        // it means the parent block effect was pruned. In that case,
        // transparency information was transferred to the branch effect.
        (i.f & ae) !== 0 && (e.f & ue) !== 0;
        ci(i, t, o ? n : !1);
      }
      i = a;
    }
  }
}
function Yt(e) {
  e.f &= ~Ln, di(e, !0);
}
function di(e, t) {
  if ((e.f & Ln) === 0 && (e.f & z) !== 0) {
    e.f ^= z, (e.f & F) === 0 && (O(e, H), Pe.ensure().schedule(e));
    for (var n = e.first; n !== null; ) {
      var r = n.next, i = (n.f & at) !== 0 || (n.f & ae) !== 0;
      di(n, i ? t : !1), n = r;
    }
    var a = e.nodes && e.nodes.t;
    if (a !== null)
      for (const o of a)
        (o.is_global || t) && o.in();
  }
}
function Wn(e, t) {
  if (e.nodes)
    for (var n = e.nodes.start, r = e.nodes.end; n !== null; ) {
      var i = n === r ? null : /* @__PURE__ */ Ct(n);
      t.append(n), n = i;
    }
}
let Ht = !1, xe = !1;
function kr(e) {
  xe = e;
}
let T = null, ce = !1;
function le(e) {
  T = e;
}
let k = null;
function oe(e) {
  k = e;
}
let _e = null;
function na(e) {
  T !== null && (_e ??= /* @__PURE__ */ new Set()).add(e);
}
let Y = null, X = 0, ne = null;
function ra(e) {
  ne = e;
}
let vi = 1, je = 0, Ve = je;
function Tr(e) {
  Ve = e;
}
function hi() {
  return ++vi;
}
function vt(e) {
  var t = e.f;
  if ((t & H) !== 0)
    return !0;
  if (t & U && (e.f &= ~ze), (t & se) !== 0) {
    for (var n = (
      /** @type {Value[]} */
      e.deps
    ), r = n.length, i = 0; i < r; i++) {
      var a = n[i];
      if (vt(
        /** @type {Derived} */
        a
      ) && Jr(
        /** @type {Derived} */
        a
      ), a.wv > e.wv)
        return !0;
    }
    (t & ie) !== 0 && // During time traveling we don't want to reset the status so that
    // traversal of the graph in the other batches still happens
    fe === null && O(e, F);
  }
  return !1;
}
function pi(e, t, n = !0) {
  var r = e.reactions;
  if (r !== null && !(_e !== null && _e.has(e)))
    for (var i = 0; i < r.length; i++) {
      var a = r[i];
      (a.f & U) !== 0 ? pi(
        /** @type {Derived} */
        a,
        t,
        !1
      ) : t === a && (n ? O(a, H) : (a.f & F) !== 0 && O(a, se), jn(
        /** @type {Effect} */
        a
      ));
    }
}
function _i(e) {
  var t = Y, n = X, r = ne, i = T, a = _e, o = C, l = ce, u = Ve, f = e.f;
  Y = /** @type {null | Value[]} */
  null, X = 0, ne = null, T = (f & (ae | Te)) === 0 ? e : null, _e = null, lt(e.ctx), ce = !1, Ve = ++je, e.ac !== null && (Pt(() => {
    e.ac.abort(At);
  }), e.ac = null);
  try {
    e.f |= Vt;
    var p = (
      /** @type {Function} */
      e.fn
    ), c = p();
    e.f |= ut;
    var _ = xr(e);
    if (dt() && ne !== null && !ce && _ !== null && (e.f & (U | se | H)) === 0)
      for (var h = 0; h < /** @type {Source[]} */
      ne.length; h++)
        pi(
          ne[h],
          /** @type {Effect} */
          e
        );
    if (i !== null && i !== e) {
      if (je++, i.deps !== null)
        for (let d = 0; d < n; d += 1)
          i.deps[d].rv = je;
      if (t !== null)
        for (const d of t)
          d.rv = je;
      ne !== null && (r === null ? r = ne : r.push(.../** @type {Source[]} */
      ne));
    }
    return (e.f & Ae) !== 0 && (e.f ^= Ae), c;
  } catch (d) {
    return xr(e), Ys(d);
  } finally {
    e.f ^= Vt, Y = t, X = n, ne = r, T = i, _e = a, lt(o), ce = l, Ve = u;
  }
}
function xr(e) {
  var t = e.deps, n = N?.is_fork;
  if (Y !== null) {
    var r;
    if (n || Mt(e, X), t !== null && X > 0)
      for (t.length = X + Y.length, r = 0; r < Y.length; r++)
        t[X + r] = Y[r];
    else
      e.deps = t = Y;
    if (Hn() && (e.f & ie) !== 0)
      for (r = X; r < t.length; r++)
        (t[r].reactions ??= []).push(e);
  } else !n && t !== null && X < t.length && (Mt(e, X), t.length = X);
  return t;
}
function ia(e, t) {
  let n = t.reactions;
  if (n !== null) {
    var r = $i.call(n, e);
    if (r !== -1) {
      var i = n.length - 1;
      i === 0 ? n = t.reactions = null : (n[r] = n[i], n.pop());
    }
  }
  if (n === null && (t.f & U) !== 0 && // Destroying a child effect while updating a parent effect can cause a dependency to appear
  // to be unused, when in fact it is used by the currently-updating parent. Checking `new_deps`
  // allows us to skip the expensive work of disconnecting and immediately reconnecting it
  (Y === null || !Kt.call(Y, t))) {
    var a = (
      /** @type {Derived} */
      t
    );
    (a.f & ie) !== 0 && (a.f ^= ie, a.f &= ~ze), a.v !== j && Dn(a), a.ac !== null && Pt(() => {
      a.ac.abort(At), a.ac = null, O(a, H);
    }), Bs(a), Mt(a, 0);
  }
}
function Mt(e, t) {
  var n = e.deps;
  if (n !== null)
    for (var r = t; r < n.length; r++)
      ia(e, n[r]);
}
function Ye(e) {
  var t = e.f;
  if ((t & G) === 0) {
    O(e, F);
    var n = k, r = Ht;
    k = e, Ht = (t & (ae | Te)) === 0;
    try {
      (t & (ue | Br)) !== 0 ? ea(e) : Un(e), ui(e);
      var i = _i(e);
      e.teardown = typeof i == "function" ? i : null, e.wv = vi;
      var a;
    } finally {
      Ht = r, k = n;
    }
  }
}
function s(e) {
  var t = e.f, n = (t & U) !== 0;
  if (T !== null && !ce) {
    var r = k !== null && (k.f & G) !== 0;
    if (!r && (_e === null || !_e.has(e))) {
      var i = T.deps;
      if ((T.f & Vt) !== 0)
        e.rv < je && (e.rv = je, Y === null && i !== null && i[X] === e ? X++ : Y === null ? Y = [e] : Y.push(e));
      else {
        T.deps ??= [], Kt.call(T.deps, e) || T.deps.push(e);
        var a = e.reactions;
        a === null ? e.reactions = [T] : Kt.call(a, T) || a.push(T);
      }
    }
  }
  if (xe && pe.has(e))
    return pe.get(e);
  if (n) {
    var o = (
      /** @type {Derived} */
      e
    );
    if (xe) {
      var l = o.v;
      return ((o.f & F) === 0 && o.reactions !== null || mi(o)) && (l = Fn(o)), pe.set(o, l), l;
    }
    var u = (o.f & ie) === 0 && !ce && T !== null && (Ht || (T.f & ie) !== 0), f = (o.f & ut) === 0;
    vt(o) && (u && (o.f |= ie), Jr(o)), u && !f && (Xr(o), gi(o));
  }
  if (fe?.has(e))
    return fe.get(e);
  if ((e.f & Ae) !== 0)
    throw e.v;
  return e.v;
}
function gi(e) {
  if (e.f |= ie, e.deps !== null)
    for (const t of e.deps)
      (t.reactions ??= []).push(e), (t.f & U) !== 0 && (t.f & ie) === 0 && (Xr(
        /** @type {Derived} */
        t
      ), gi(
        /** @type {Derived} */
        t
      ));
}
function mi(e) {
  if (e.v === j) return !0;
  if (e.deps === null) return !1;
  for (const t of e.deps)
    if (pe.has(t) || (t.f & U) !== 0 && mi(
      /** @type {Derived} */
      t
    ))
      return !0;
  return !1;
}
function L(e) {
  var t = ce;
  try {
    return ce = !0, e();
  } finally {
    ce = t;
  }
}
function bi(e) {
  if (!(typeof e != "object" || !e || e instanceof EventTarget)) {
    if (Ke in e)
      Nn(e);
    else if (!Array.isArray(e))
      for (let t in e) {
        const n = e[t];
        typeof n == "object" && n && Ke in n && Nn(n);
      }
  }
}
function Nn(e, t = /* @__PURE__ */ new Set()) {
  if (typeof e == "object" && e !== null && // We don't want to traverse DOM elements
  !(e instanceof EventTarget) && !t.has(e)) {
    t.add(e), e instanceof Date && e.getTime();
    for (let r in e)
      try {
        Nn(e[r], t);
      } catch {
      }
    const n = Cn(e);
    if (n !== Object.prototype && n !== Array.prototype && n !== Map.prototype && n !== Set.prototype && n !== Date.prototype) {
      const r = Ir(n);
      for (let i in r) {
        const a = r[i].get;
        if (a)
          try {
            a.call(e);
          } catch {
          }
      }
    }
  }
}
const sa = ["touchstart", "touchmove"];
function aa(e) {
  return sa.includes(e);
}
const It = /* @__PURE__ */ Symbol("events"), la = /* @__PURE__ */ new Set(), Nr = /* @__PURE__ */ new Set();
function oa(e, t, n, r = {}) {
  function i(a) {
    if (r.capture || Mn.call(t, a), !a.cancelBubble)
      return Pt(() => n?.call(this, a));
  }
  return e.startsWith("pointer") || e.startsWith("touch") || e === "wheel" ? Re(() => {
    t.addEventListener(e, i, r);
  }) : t.addEventListener(e, i, r), i;
}
function W(e, t, n, r, i) {
  var a = { capture: r, passive: i }, o = oa(e, t, n, a);
  (t === document.body || // @ts-ignore
  t === window || // @ts-ignore
  t === document || // Firefox has quirky behavior, it can happen that we still get "canplay" events when the element is already removed
  t instanceof HTMLMediaElement) && Kn(() => {
    t.removeEventListener(e, o, a);
  });
}
let pn = null, _n = !1;
function Mn(e) {
  var t = this, n = (
    /** @type {Node} */
    t.ownerDocument
  ), r = e.type, i = e.composedPath?.() || [], a = (
    /** @type {null | Element} */
    i[0] || e.target
  );
  pn = e, _n || (_n = !0, setTimeout(() => {
    _n = !1, pn = null;
  }));
  var o = 0, l = pn === e && e[It];
  if (l) {
    var u = i.indexOf(l);
    if (u !== -1 && (t === document || t === /** @type {any} */
    window)) {
      e[It] = t;
      return;
    }
    var f = i.indexOf(t);
    if (f === -1)
      return;
    u <= f && (o = u);
  }
  if (a = /** @type {Element} */
  i[o] || e.target, a !== t) {
    Dr(e, "currentTarget", {
      configurable: !0,
      get() {
        return a || n;
      }
    });
    var p = T, c = k;
    le(null), oe(null);
    try {
      for (var _, h = []; a !== null && a !== t; ) {
        try {
          var d = a[It]?.[r];
          d != null && (!/** @type {any} */
          a.disabled || // DOM could've been updated already by the time this is reached, so we check this as well
          // -> the target could not have been disabled because it emits the event in the first place
          e.target === a) && d.call(a, e);
        } catch (y) {
          _ ? h.push(y) : _ = y;
        }
        if (e.cancelBubble) break;
        o++, a = o < i.length ? (
          /** @type {Element} */
          i[o]
        ) : null;
      }
      if (_) {
        for (let y of h)
          queueMicrotask(() => {
            throw y;
          });
        throw _;
      }
    } finally {
      e[It] = t, delete e.currentTarget, le(p), oe(c);
    }
  }
}
const ua = (
  // We gotta write it like this because after downleveling the pure comment may end up in the wrong location
  globalThis?.window?.trustedTypes && /* @__PURE__ */ globalThis.window.trustedTypes.createPolicy("svelte-trusted-html", {
    /** @param {string} html */
    createHTML: (e) => e
  })
);
function fa(e) {
  return (
    /** @type {string} */
    ua?.createHTML(e) ?? e
  );
}
function ca(e) {
  var t = qs("template");
  return t.innerHTML = fa(e.replaceAll("<!>", "<!---->")), t.content;
}
function Mr(e, t) {
  var n = (
    /** @type {Effect} */
    k
  );
  n.nodes === null && (n.nodes = { start: e, end: t, a: null, t: null });
}
// @__NO_SIDE_EFFECTS__
function me(e, t) {
  var n = (t & vs) !== 0, r = (t & hs) !== 0, i, a = !e.startsWith("<!>");
  return () => {
    i === void 0 && (i = ca(a ? e : "<!>" + e), n || (i = /** @type {TemplateNode} */
    /* @__PURE__ */ Nt(i)));
    var o = (
      /** @type {TemplateNode} */
      r || ri ? document.importNode(i, !0) : i.cloneNode(!0)
    );
    if (n) {
      var l = (
        /** @type {TemplateNode} */
        /* @__PURE__ */ Nt(o)
      ), u = (
        /** @type {TemplateNode} */
        o.lastChild
      );
      Mr(l, u);
    } else
      Mr(o, o);
    return o;
  };
}
function de(e, t) {
  e !== null && e.before(
    /** @type {Node} */
    t
  );
}
function da(e) {
  let t = 0, n = qe(0), r;
  return () => {
    Hn() && (s(n), Jt(() => (t === 0 && (r = L(() => e(() => kt(n)))), t += 1, () => {
      Re(() => {
        t -= 1, t === 0 && (r?.(), r = void 0, kt(n));
      });
    })));
  };
}
var va = at | ft;
function ha(e, t, n, r) {
  new pa(e, t, n, r);
}
class pa {
  /** @type {Boundary | null} */
  parent;
  is_pending = !1;
  /**
   * API-level transformError transform function. Transforms errors before they reach the `failed` snippet.
   * Inherited from parent boundary, or defaults to identity.
   * @type {(error: unknown) => unknown}
   */
  transform_error;
  /** @type {TemplateNode} */
  #t;
  /** @type {TemplateNode | null} */
  #a = null;
  /** @type {BoundaryProps} */
  #e;
  /** @type {((anchor: Node) => void)} */
  #o;
  /** @type {Effect} */
  #r;
  /** @type {Effect | null} */
  #s = null;
  /** @type {Effect | null} */
  #n = null;
  /** @type {Effect | null} */
  #l = null;
  /** @type {DocumentFragment | null} */
  #i = null;
  #p = 0;
  #u = 0;
  #f = !1;
  /** @type {Set<Effect>} */
  #d = /* @__PURE__ */ new Set();
  /** @type {Set<Effect>} */
  #_ = /* @__PURE__ */ new Set();
  /**
   * A source containing the number of pending async deriveds/expressions.
   * Only created if `$effect.pending()` is used inside the boundary,
   * otherwise updating the source results in needless `Batch.ensure()`
   * calls followed by no-op flushes
   * @type {Source<number> | null}
   */
  #c = null;
  #b = da(() => (this.#c = qe(this.#p), () => {
    this.#c = null;
  }));
  /**
   * @param {TemplateNode} node
   * @param {BoundaryProps} props
   * @param {((anchor: Node) => void)} children
   * @param {((error: unknown) => unknown) | undefined} [transform_error]
   */
  constructor(t, n, r, i) {
    this.#t = t, this.#e = n, this.#o = (a) => {
      var o = (
        /** @type {Effect} */
        k
      );
      o.b = this, o.f |= wn, r(a);
    }, this.parent = /** @type {Effect} */
    k.b, this.transform_error = i ?? this.parent?.transform_error ?? ((a) => a), this.#r = Xt(() => {
      this.#v();
    }, va);
  }
  #g() {
    try {
      this.#s = re(() => this.#o(this.#t));
    } catch (t) {
      this.error(t);
    }
  }
  /**
   * @param {unknown} error The deserialized error from the server's hydration comment
   */
  #w(t) {
    const n = this.#e.failed, { reset: r, invoke_onerror: i } = this.#y(t);
    Re(i), n && (this.#l = re(() => {
      n(
        this.#t,
        () => t,
        () => r
      );
    }));
  }
  /**
   * Creates the `reset` function for a failed boundary, along with a function
   * that invokes `onerror` with it (if provided)
   * @param {unknown} error
   * @returns {{ reset: () => void, invoke_onerror: () => void }}
   */
  #y(t) {
    var n = !1, r = !1;
    const i = () => {
      if (n) {
        gs();
        return;
      }
      n = !0, r && Rs(), this.#l !== null && We(this.#l, () => {
        this.#l = null;
      }), this.#h(() => {
        this.#v();
      });
    };
    return { reset: i, invoke_onerror: () => {
      try {
        r = !0, this.#e.onerror?.(t, i), r = !1;
      } catch (o) {
        ve(o, this.#r && this.#r.parent);
      }
    } };
  }
  #S() {
    const t = this.#e.pending;
    t && (this.is_pending = !0, this.#n = re(() => t(this.#t)), Re(() => {
      var n = this.#i = document.createDocumentFragment(), r = Ue(), i = !1;
      if (n.append(r), this.#s = this.#h(() => {
        try {
          return re(() => this.#o(r));
        } catch (a) {
          try {
            this.error(a), i = !0;
          } catch (o) {
            ve(o, this.#r.parent);
          }
          return null;
        }
      }), this.#s === null) {
        this.#i = null, i && this.#m(
          /** @type {Batch} */
          N
        );
        return;
      }
      this.#u === 0 && (this.#t.before(n), this.#i = null, We(
        /** @type {Effect} */
        this.#n,
        () => {
          this.#n = null;
        }
      ), this.#m(
        /** @type {Batch} */
        N
      ));
    }));
  }
  #v() {
    try {
      if (this.is_pending = this.has_pending_snippet(), this.#u = 0, this.#p = 0, this.#s = re(() => {
        this.#o(this.#t);
      }), this.#u > 0) {
        var t = this.#i = document.createDocumentFragment();
        Wn(this.#s, t);
        const n = (
          /** @type {(anchor: Node) => void} */
          this.#e.pending
        );
        this.#n = re(() => n(this.#t));
      } else
        this.#m(
          /** @type {Batch} */
          N
        );
    } catch (n) {
      this.error(n);
    }
  }
  /**
   * @param {Batch} batch
   */
  #m(t) {
    this.is_pending = !1, t.transfer_effects(this.#d, this.#_);
  }
  /**
   * Defer an effect inside a pending boundary until the boundary resolves
   * @param {Effect} effect
   */
  defer_effect(t) {
    Gr(t, this.#d, this.#_);
  }
  /**
   * Returns `false` if the effect exists inside a boundary whose pending snippet is shown
   * @returns {boolean}
   */
  is_rendered() {
    return !this.is_pending && (!this.parent || this.parent.is_rendered());
  }
  has_pending_snippet() {
    return !!this.#e.pending;
  }
  /**
   * @template T
   * @param {() => T} fn
   */
  #h(t) {
    var n = k, r = T, i = C;
    oe(this.#r), le(this.#r), lt(this.#r.ctx);
    try {
      return Pe.ensure(), t();
    } finally {
      oe(n), le(r), lt(i);
    }
  }
  /**
   * Updates the pending count associated with the currently visible pending snippet,
   * if any, such that we can replace the snippet with content once work is done
   * @param {1 | -1} d
   * @param {Batch} batch
   */
  #E(t, n) {
    if (!this.has_pending_snippet()) {
      this.parent && this.parent.#E(t, n);
      return;
    }
    this.#u += t, this.#u === 0 && (this.#m(n), this.#n && We(this.#n, () => {
      this.#n = null;
    }), this.#i && (this.#t.before(this.#i), this.#i = null));
  }
  /**
   * Update the source that powers `$effect.pending()` inside this boundary,
   * and controls when the current `pending` snippet (if any) is removed.
   * Do not call from inside the class
   * @param {1 | -1} d
   * @param {Batch} batch
   */
  update_pending_count(t, n) {
    this.#E(t, n), this.#p += t, !(!this.#c || this.#f) && (this.#f = !0, Re(() => {
      this.#f = !1, this.#c && ot(this.#c, this.#p);
    }));
  }
  get_effect_pending() {
    return this.#b(), s(
      /** @type {Source<number>} */
      this.#c
    );
  }
  /** @param {unknown} error */
  error(t) {
    if (!this.#e.onerror && !this.#e.failed)
      throw t;
    N?.is_fork ? (this.#s && N.skip_effect(this.#s), this.#n && N.skip_effect(this.#n), this.#l && N.skip_effect(this.#l), N.oncommit(() => {
      this.#k(t);
    })) : this.#k(t);
  }
  /**
   * @param {unknown} error
   */
  #k(t) {
    this.#s && ($(this.#s), this.#s = null), this.#n && ($(this.#n), this.#n = null), this.#l && ($(this.#l), this.#l = null);
    let n = this.#e.failed;
    const r = (i) => {
      const { reset: a, invoke_onerror: o } = this.#y(i);
      o(), n && (this.#l = this.#h(() => {
        try {
          return re(() => {
            var l = (
              /** @type {Effect} */
              k
            );
            l.b = this, l.f |= wn, n(
              this.#t,
              () => i,
              () => a
            );
          });
        } catch (l) {
          return ve(
            l,
            /** @type {Effect} */
            this.#r.parent
          ), null;
        }
      }));
    };
    Re(() => {
      var i;
      try {
        i = this.transform_error(t);
      } catch (a) {
        ve(a, this.#r && this.#r.parent);
        return;
      }
      i !== null && typeof i == "object" && typeof /** @type {any} */
      i.then == "function" ? i.then(
        r,
        /** @param {unknown} e */
        (a) => ve(a, this.#r && this.#r.parent)
      ) : r(i);
    });
  }
}
function te(e, t) {
  var n = t == null ? "" : typeof t == "object" ? `${t}` : t;
  n !== /** @type {any} */
  (e[En] ??= e.nodeValue) && (e[En] = n, e.nodeValue = `${n}`);
}
function _a(e, t) {
  return ga(e, t);
}
const Ft = /* @__PURE__ */ new Map();
function ga(e, { target: t, anchor: n, props: r = {}, events: i, context: a, intro: o = !0, transformError: l }) {
  Ws();
  var u = void 0, f = Js(() => {
    var p = n ?? t.appendChild(Ue());
    ha(
      /** @type {TemplateNode} */
      p,
      {
        pending: () => {
        }
      },
      (h) => {
        zr({});
        var d = (
          /** @type {ComponentContext} */
          C
        );
        a && (d.c = a), i && (r.$$events = i), u = e(h, r) || On(), qr();
      },
      l
    );
    var c = /* @__PURE__ */ new Set(), _ = (h) => {
      for (var d = 0; d < h.length; d++) {
        var y = h[d];
        if (!c.has(y)) {
          c.add(y);
          var I = aa(y);
          for (const B of [t, document]) {
            var P = Ft.get(B);
            P === void 0 && (P = /* @__PURE__ */ new Map(), Ft.set(B, P));
            var S = P.get(y);
            S === void 0 ? (B.addEventListener(y, Mn, { passive: I }), P.set(y, 1)) : P.set(y, S + 1);
          }
        }
      }
    };
    return _($t(la)), Nr.add(_), () => {
      for (var h of c)
        for (const I of [t, document]) {
          var d = (
            /** @type {Map<string, number>} */
            Ft.get(I)
          ), y = (
            /** @type {number} */
            d.get(h)
          );
          --y == 0 ? (I.removeEventListener(h, Mn), d.delete(h), d.size === 0 && Ft.delete(I)) : d.set(h, y);
        }
      Nr.delete(_), p !== n && p.parentNode?.removeChild(p);
    };
  });
  return Rn.set(u, f), u;
}
let Rn = /* @__PURE__ */ new WeakMap();
function ma(e, t) {
  const n = Rn.get(e);
  return n ? (Rn.delete(e), n(t)) : Promise.resolve();
}
class yi {
  /** @type {TemplateNode} */
  anchor;
  /** @type {Map<Batch, Key>} */
  #t = /* @__PURE__ */ new Map();
  /**
   * Map of keys to effects that are currently rendered in the DOM.
   * These effects are visible and actively part of the document tree.
   * Example:
   * ```
   * {#if condition}
   * 	foo
   * {:else}
   * 	bar
   * {/if}
   * ```
   * Can result in the entries `true->Effect` and `false->Effect`
   * @type {Map<Key, Effect>}
   */
  #a = /* @__PURE__ */ new Map();
  /**
   * Similar to #onscreen with respect to the keys, but contains branches that are not yet
   * in the DOM, because their insertion is deferred.
   * @type {Map<Key, Branch>}
   */
  #e = /* @__PURE__ */ new Map();
  /**
   * Keys of effects that are currently outroing
   * @type {Set<Key>}
   */
  #o = /* @__PURE__ */ new Set();
  /**
   * Whether to pause (i.e. outro) on change, or destroy immediately.
   * This is necessary for `<svelte:element>`
   */
  #r = !0;
  /**
   * @param {TemplateNode} anchor
   * @param {boolean} transition
   */
  constructor(t, n = !0) {
    this.anchor = t, this.#r = n;
  }
  /**
   * @param {Batch} batch
   */
  #s = (t) => {
    if (this.#t.has(t)) {
      var n = (
        /** @type {Key} */
        this.#t.get(t)
      ), r = this.#a.get(n);
      if (r)
        Yt(r), this.#o.delete(n);
      else {
        var i = this.#e.get(n);
        i && (Yt(i.effect), this.#a.set(n, i.effect), this.#e.delete(n), i.fragment.lastChild.remove(), this.anchor.before(i.fragment), r = i.effect);
      }
      for (const [a, o] of this.#t) {
        if (this.#t.delete(a), a === t)
          break;
        const l = this.#e.get(o);
        l && ($(l.effect), this.#e.delete(o));
      }
      for (const [a, o] of this.#a) {
        if (a === n || this.#o.has(a)) continue;
        const l = () => {
          if (Array.from(this.#t.values()).includes(a)) {
            var f = document.createDocumentFragment();
            Wn(o, f), f.append(Ue()), this.#e.set(a, { effect: o, fragment: f });
          } else
            $(o);
          this.#o.delete(a), this.#a.delete(a);
        };
        this.#r || !r ? (this.#o.add(a), We(o, l, !1)) : l();
      }
    }
  };
  /**
   * @param {Batch} batch
   */
  #n = (t) => {
    this.#t.delete(t);
    const n = Array.from(this.#t.values());
    for (const [r, i] of this.#e)
      n.includes(r) || ($(i.effect), this.#e.delete(r));
  };
  /**
   *
   * @param {any} key
   * @param {null | ((target: TemplateNode) => void)} fn
   */
  ensure(t, n) {
    var r = (
      /** @type {Batch} */
      N
    ), i = ai();
    if (n && !this.#a.has(t) && !this.#e.has(t))
      if (i) {
        var a = document.createDocumentFragment(), o = Ue();
        a.append(o), this.#e.set(t, {
          effect: re(() => n(o)),
          fragment: a
        });
      } else
        this.#a.set(
          t,
          re(() => n(this.anchor))
        );
    if (this.#t.set(r, t), i) {
      for (const [l, u] of this.#a)
        l === t ? r.unskip_effect(u) : r.skip_effect(u);
      for (const [l, u] of this.#e)
        l === t ? r.unskip_effect(u.effect) : r.skip_effect(u.effect);
      r.oncommit(this.#s), r.ondiscard(this.#n);
    } else
      this.#s(r);
  }
}
function Xe(e, t, n = !1) {
  var r = new yi(e), i = n ? at : 0;
  function a(o, l) {
    r.ensure(o, l);
  }
  Xt(() => {
    var o = !1;
    t((l, u = 0) => {
      o = !0, a(u, l);
    }), o || a(-1, null);
  }, i);
}
const ba = /* @__PURE__ */ Symbol("NaN");
function ya(e, t, n) {
  var r = new yi(e), i = !dt();
  Xt(() => {
    var a = t();
    a !== a && (a = /** @type {any} */
    ba), i && a !== null && typeof a == "object" && (a = /** @type {V} */
    {}), r.ensure(a, n);
  });
}
function wa(e, t, n) {
  for (var r = [], i = t.length, a, o = t.length, l = 0; l < i; l++) {
    let c = t[l];
    We(
      c,
      () => {
        if (a) {
          if (a.pending.delete(c), a.done.add(c), a.pending.size === 0) {
            var _ = (
              /** @type {Set<EachOutroGroup>} */
              e.outrogroups
            );
            An(e, $t(a.done)), _.delete(a), _.size === 0 && (e.outrogroups = null);
          }
        } else
          o -= 1;
      },
      !1
    );
  }
  if (o === 0) {
    var u = r.length === 0 && n !== null && e.pending.size === 0;
    if (u) {
      var f = (
        /** @type {Element} */
        n
      ), p = (
        /** @type {Element} */
        f.parentNode
      );
      zs(p), p.append(f), e.items.clear();
    }
    An(e, t, !u);
  } else
    a = {
      pending: new Set(t),
      done: /* @__PURE__ */ new Set()
    }, (e.outrogroups ??= /* @__PURE__ */ new Set()).add(a);
}
function An(e, t, n = !0) {
  var r;
  if (e.pending.size > 0) {
    r = /* @__PURE__ */ new Set();
    for (const o of e.pending.values())
      for (const l of o)
        r.add(
          /** @type {EachItem} */
          e.items.get(l).e
        );
  }
  for (var i = 0; i < t.length; i++) {
    var a = t[i];
    if (r?.has(a)) {
      a.f |= ke;
      const o = document.createDocumentFragment();
      Wn(a, o);
    } else
      $(t[i], n);
  }
}
var Rr;
function Sa(e, t, n, r, i, a = null) {
  var o = e, l = /* @__PURE__ */ new Map();
  {
    var u = (
      /** @type {Element} */
      e
    );
    o = u.appendChild(Ue());
  }
  var f = null, p = /* @__PURE__ */ In(() => {
    var S = n();
    return (
      /** @type {V[]} */
      Or(S) ? S : S == null ? [] : $t(S)
    );
  }), c, _ = /* @__PURE__ */ new Map(), h = !0;
  function d(S) {
    (P.effect.f & G) === 0 && (P.pending.delete(S), P.fallback = f, Ea(P, c, o, t, r), f !== null && (c.length === 0 ? (f.f & ke) === 0 ? Yt(f) : (f.f ^= ke, Et(f, null, o)) : We(f, () => {
      f = null;
    })));
  }
  function y(S) {
    P.pending.delete(S);
  }
  var I = Xt(() => {
    c = /** @type {V[]} */
    s(p);
    for (var S = c.length, B = /* @__PURE__ */ new Set(), M = (
      /** @type {Batch} */
      N
    ), V = ai(), q = 0; q < S; q += 1) {
      var Ce = c[q], J = r(Ce, q), Z = h ? null : l.get(J);
      Z ? (Z.v && ot(Z.v, Ce), Z.i && ot(Z.i, q), V && M.unskip_effect(Z.e)) : (Z = ka(
        l,
        h ? o : Rr ??= Ue(),
        Ce,
        J,
        q,
        i,
        t,
        n
      ), h || (Z.e.f |= ke), l.set(J, Z)), B.add(J);
    }
    if (S === 0 && a && !f && (h ? f = re(() => a(o)) : (f = re(() => a(Rr ??= Ue())), f.f |= ke)), S > B.size && ys(), !h)
      if (_.set(M, B), V) {
        for (const [Zt, Qt] of l)
          B.has(Zt) || M.skip_effect(Qt.e);
        M.oncommit(d), M.ondiscard(y);
      } else
        d(M);
    s(p);
  }), P = { effect: I, items: l, pending: _, outrogroups: null, fallback: f };
  h = !1;
}
function bt(e) {
  for (; e !== null && (e.f & ae) === 0; )
    e = e.next;
  return e;
}
function Ea(e, t, n, r, i) {
  var a = t.length, o = e.items, l = bt(e.effect.first), u, f = null, p = [], c = [], _, h, d, y;
  for (y = 0; y < a; y += 1) {
    if (_ = t[y], h = i(_, y), d = /** @type {EachItem} */
    o.get(h).e, e.outrogroups !== null)
      for (const J of e.outrogroups)
        J.pending.delete(d), J.done.delete(d);
    if ((d.f & z) !== 0 && Yt(d), (d.f & ke) !== 0)
      if (d.f ^= ke, d === l)
        Et(d, null, n);
      else {
        var I = f ? f.next : l;
        d === e.effect.last && (e.effect.last = d.prev), d.prev && (d.prev.next = d.next), d.next && (d.next.prev = d.prev), Me(e, f, d), Me(e, d, I), Et(d, I, n), f = d, p = [], c = [], l = bt(f.next);
        continue;
      }
    if (d !== l) {
      if (u !== void 0 && u.has(d)) {
        if (p.length < c.length) {
          var P = c[0], S;
          f = P.prev;
          var B = p[0], M = p[p.length - 1];
          for (S = 0; S < p.length; S += 1)
            Et(p[S], P, n);
          for (S = 0; S < c.length; S += 1)
            u.delete(c[S]);
          Me(e, B.prev, M.next), Me(e, f, B), Me(e, M, P), l = P, f = M, y -= 1, p = [], c = [];
        } else
          u.delete(d), Et(d, l, n), Me(e, d.prev, d.next), Me(e, d, f === null ? e.effect.first : f.next), Me(e, f, d), f = d;
        continue;
      }
      for (p = [], c = []; l !== null && l !== d; )
        (u ??= /* @__PURE__ */ new Set()).add(l), c.push(l), l = bt(l.next);
      if (l === null)
        continue;
    }
    (d.f & ke) === 0 && p.push(d), f = d, l = bt(d.next);
  }
  if (e.outrogroups !== null) {
    for (const J of e.outrogroups)
      J.pending.size === 0 && (An(e, $t(J.done)), e.outrogroups?.delete(J));
    e.outrogroups.size === 0 && (e.outrogroups = null);
  }
  if (l !== null || u !== void 0) {
    var V = [];
    if (u !== void 0)
      for (d of u)
        (d.f & z) === 0 && V.push(d);
    for (; l !== null; )
      (l.f & z) === 0 && l !== e.fallback && V.push(l), l = bt(l.next);
    var q = V.length;
    if (q > 0) {
      var Ce = a === 0 ? n : null;
      wa(e, V, Ce);
    }
  }
}
function ka(e, t, n, r, i, a, o, l) {
  var u = (o & ss) !== 0 ? (o & ls) === 0 ? /* @__PURE__ */ x(n, !1, !1) : qe(n) : null, f = (o & as) !== 0 ? qe(i) : null;
  return {
    v: u,
    i: f,
    e: re(() => (a(t, u ?? n, f ?? i, l), () => {
      e.delete(r);
    }))
  };
}
function Et(e, t, n) {
  if (e.nodes)
    for (var r = e.nodes.start, i = e.nodes.end, a = t && (t.f & ke) === 0 ? (
      /** @type {EffectNodes} */
      t.nodes.start
    ) : n; r !== null; ) {
      var o = (
        /** @type {TemplateNode} */
        /* @__PURE__ */ Ct(r)
      );
      if (a.before(r), r === i)
        return;
      r = o;
    }
}
function Me(e, t, n) {
  t === null ? e.effect.first = n : t.next = n, n === null ? e.effect.last = t : n.prev = t;
}
const Ar = [...` \t
\r\f \v\uFEFF`];
function Ta(e, t, n) {
  var r = "" + e;
  if (n) {
    for (var i of Object.keys(n))
      if (n[i])
        r = r ? r + " " + i : i;
      else if (r.length)
        for (var a = i.length, o = 0; (o = r.indexOf(i, o)) >= 0; ) {
          var l = o + a;
          (o === 0 || Ar.includes(r[o - 1])) && (l === r.length || Ar.includes(r[l])) ? r = (o === 0 ? "" : r.substring(0, o)) + r.substring(l + 1) : o = l;
        }
  }
  return r === "" ? null : r;
}
function xa(e, t, n, r, i, a) {
  var o = (
    /** @type {any} */
    e[Sn]
  );
  if (o !== n || o === void 0) {
    var l = Ta(n, r, a);
    l == null ? e.removeAttribute("class") : e.className = l, e[Sn] = n;
  } else if (a && i !== a)
    for (var u in a) {
      var f = !!a[u];
      (i == null || f !== !!i[u]) && e.classList.toggle(u, f);
    }
  return a;
}
const Na = /* @__PURE__ */ Symbol("is custom element"), Ma = /* @__PURE__ */ Symbol("is html"), Ra = is ? "progress" : "PROGRESS";
function yt(e, t) {
  var n = Vn(e);
  n.value === (n.value = // treat null and undefined the same for the initial value
  t ?? void 0) || // @ts-expect-error
  // `progress` elements always need their value set when it's `0`
  e.value === t && (t !== 0 || e.nodeName !== Ra) || (e.value = t ?? "");
}
function gn(e, t) {
  var n = Vn(e);
  n.checked !== (n.checked = // treat null and undefined the same for the initial value
  t ?? void 0) && (e.checked = t);
}
function Bt(e, t, n, r) {
  var i = Vn(e);
  i[t] !== (i[t] = n) && (t === "loading" && (e[ns] = n), n == null ? e.removeAttribute(t) : typeof n != "string" && Aa(e).has(t) ? e[t] = n : e.setAttribute(t, n));
}
function Vn(e) {
  return (
    /** @type {Record<string | symbol, unknown>} **/
    /** @type {any} */
    e[Kr] ??= {
      [Na]: e.nodeName.includes("-"),
      [Ma]: e.namespaceURI === ps
    }
  );
}
var Pr = /* @__PURE__ */ new Map();
function Aa(e) {
  var t = e.getAttribute("is") || e.nodeName, n = Pr.get(t);
  if (n) return n;
  Pr.set(t, n = /* @__PURE__ */ new Set());
  for (var r, i = e, a = Element.prototype; a !== i; ) {
    r = Ir(i);
    for (var o in r)
      r[o].set && // better safe than sorry, we don't want spread attributes to mess with HTML content
      o !== "innerHTML" && o !== "textContent" && o !== "innerText" && n.add(o);
    i = Cn(i);
  }
  return n;
}
function wt(e, t, n) {
  var r = He(e, t);
  r && r.set && (e[t] = n, Kn(() => {
    e[t] = null;
  }));
}
function mn(e, t) {
  return e === t || e?.[Ke] === t;
}
function Pa(e = On(), t, n, r) {
  var i = (
    /** @type {ComponentContext} */
    C.r
  ), a = (
    /** @type {Effect} */
    k
  );
  return Xs(() => {
    var o, l;
    return Jt(() => {
      o = l, l = [], L(() => {
        mn(n(...l), e) || (t(e, ...l), o && mn(n(...o), e) && t(null, ...o));
      });
    }), () => {
      let u = a;
      for (; u !== i && u.parent !== null && u.parent.f & Ut; )
        u = u.parent;
      const f = () => {
        l && mn(n(...l), e) && t(null, ...l);
      }, p = u.teardown;
      u.teardown = () => {
        f(), p?.();
      };
    };
  }), e;
}
function Ca(e = !1) {
  const t = (
    /** @type {ComponentContextLegacy} */
    C
  ), n = t.l.u;
  if (!n) return;
  let r = () => bi(t.s);
  if (e) {
    let i = 0, a = (
      /** @type {Record<string, any>} */
      {}
    );
    const o = /* @__PURE__ */ xt(() => {
      let l = !1;
      const u = t.s;
      for (const f in u)
        u[f] !== a[f] && (a[f] = u[f], l = !0);
      return l && i++, i;
    });
    r = () => s(o);
  }
  n.b.length && $s(() => {
    Cr(t, r), yn(n.b);
  }), xn(() => {
    const i = L(() => n.m.map(Qi));
    return () => {
      for (const a of i)
        typeof a == "function" && a();
    };
  }), n.a.length && xn(() => {
    Cr(t, r), yn(n.a);
  });
}
function Cr(e, t) {
  if (e.l.s)
    for (const n of e.l.s) s(n);
  t();
}
function Ze(e, t, n, r) {
  var i = !ct || (n & us) !== 0, a = (n & cs) !== 0, o = (n & ds) !== 0, l = (
    /** @type {V} */
    r
  ), u = !0, f = (
    /** @type {Derived<V> | undefined} */
    void 0
  ), p = () => o && i ? (f ??= /* @__PURE__ */ xt(
    /** @type {() => V} */
    r
  ), s(f)) : (u && (u = !1, l = o ? L(
    /** @type {() => V} */
    r
  ) : (
    /** @type {V} */
    r
  )), l);
  let c;
  if (a) {
    var _ = Ke in e || ts in e;
    c = He(e, t)?.set ?? (_ && t in e ? (M) => e[t] = M : void 0);
  }
  var h, d = !1;
  a ? [h, d] = Ls(() => (
    /** @type {V} */
    e[t]
  )) : h = /** @type {V} */
  e[t], h === void 0 && r !== void 0 && (h = p(), c && (i && Ts(), c(h)));
  var y;
  if (i ? y = () => {
    var M = (
      /** @type {V} */
      e[t]
    );
    return M === void 0 ? p() : (u = !0, M);
  } : y = () => {
    var M = (
      /** @type {V} */
      e[t]
    );
    return M !== void 0 && (l = /** @type {V} */
    void 0), M === void 0 ? l : M;
  }, i && (n & fs) === 0)
    return y;
  if (c) {
    var I = e.$$legacy;
    return (
      /** @type {() => V} */
      (function(M, V) {
        return arguments.length > 0 ? ((!i || !V || I || d) && c(V ? y() : M), M) : y();
      })
    );
  }
  var P = !1, S = ((n & os) !== 0 ? xt : In)(() => (P = !1, y()));
  a && s(S);
  var B = (
    /** @type {Effect} */
    k
  );
  return (
    /** @type {() => V} */
    (function(M, V) {
      if (arguments.length > 0) {
        const q = V ? s(S) : i && a ? nt(M) : M;
        return g(S, q), P = !0, l !== void 0 && (l = q), M;
      }
      return xe && P || (B.f & G) !== 0 ? S.v : s(S);
    })
  );
}
function La(e) {
  C === null && Vr(), ct && C.l !== null ? Da(C).m.push(e) : xn(() => {
    const t = L(e);
    if (typeof t == "function") return (
      /** @type {() => void} */
      t
    );
  });
}
function Oa(e) {
  C === null && Vr(), La(() => () => L(e));
}
function Da(e) {
  var t = (
    /** @type {ComponentContextLegacy} */
    e.l
  );
  return t.u ??= { a: [], b: [], m: [] };
}
const Ia = "5";
typeof window < "u" && ((window.__svelte ??= {}).v ??= /* @__PURE__ */ new Set()).add(Ia);
As();
const Fa = /* @__PURE__ */ new Set(["approved", "approve", "auto", "approve_stop"]);
function Ba(e, t) {
  if (!e || e.awaiting_review || !t || !(t.clip_path || t.preview_url)) return null;
  const n = String(e.run_name || "").trim(), { index: r, revision: i } = t, a = String(t.decision || "").trim().toLowerCase();
  if (!n || !Fa.has(a) || !Number.isSafeInteger(r) || r < 0 || !Number.isSafeInteger(i) || i < 1) return null;
  const o = e.preview_clip || e.clip_path, l = t.preview_url || t.clip_path && t.clip_path === o && e.preview_url;
  let u = "";
  if (l)
    try {
      u = new URL(l, "http://localhost").searchParams.get("clip") || "";
    } catch {
    }
  return { run_id: n, index: r, revision: i, ...u ? { preview_token: u } : {} };
}
const ja = 2, Tt = 5, Pn = 17, wi = 3592;
function he(e, t = 0) {
  const n = Number(e);
  return Number.isFinite(n) ? n : t;
}
function Ha(e) {
  if (e && typeof e == "object") return (
    /** @type {Record<string, any>} */
    e
  );
  if (typeof e != "string" || !e.trim()) return {};
  try {
    const t = JSON.parse(e);
    return t && typeof t == "object" ? t : {};
  } catch {
    return {};
  }
}
function Si(e) {
  const t = Math.trunc(he(e, 0));
  if (t <= 0) return 0;
  const n = Math.min(wi, Math.max(Tt, t));
  return Tt + Pn * Math.round((n - Tt) / Pn);
}
function el(e) {
  const t = Number(e);
  return Number.isInteger(t) && (t === 0 || t >= Tt && t <= wi && (t - Tt) % Pn === 0);
}
function Lr(e) {
  const t = String(e || "").trim();
  if (!t) return "";
  const n = t.match(/^s?(\d+):r?(\d+)/i);
  return n ? `${Number(n[1])}:${Number(n[2])}` : "";
}
function tl(e) {
  if (!e || typeof e != "object") throw new Error("审片接口未返回 JSON 对象");
  const t = (
    /** @type {Record<string, any>} */
    e
  );
  if (t.resolved === !1 || t.resolved_success === !1)
    throw new Error(String(t.error || t.message || "审片 token 尚未成功解析"));
  if (t.resolved !== !0 && t.resolved_success !== !0)
    throw new Error("审片接口未确认 resolved=true");
  return t;
}
function it(e) {
  const t = Ha(e), n = t.retry && typeof t.retry == "object" ? t.retry : t, r = t.options && typeof t.options == "object" ? t.options : t;
  return {
    version: ja,
    selectedTakeKey: Lr(t.selectedTakeKey || t.selected_take_key || ""),
    retryPrompt: String(n.prompt ?? n.retryPrompt ?? ""),
    retrySeed: Math.trunc(he(n.seed ?? n.retrySeed, -1)),
    retryLength: Si(n.length ?? n.retryLength),
    retryRunName: String(n.runName ?? n.retryRunName ?? "").trim(),
    retryTakeKey: Lr(n.takeKey ?? n.retryTakeKey),
    assemblePartial: !!(r.assemblePartial ?? r.assemble_partial ?? !0),
    timeoutMinutes: Math.max(0, he(r.timeoutMinutes ?? r.timeout_minutes, 0)),
    unloadModels: !!(r.unloadModels ?? r.unload_models ?? !1),
    autoplay: !!(r.autoplay ?? !1)
  };
}
function Ka(e) {
  const t = it(e);
  return JSON.stringify({
    version: t.version,
    selectedTakeKey: t.selectedTakeKey,
    retry: {
      prompt: t.retryPrompt,
      seed: t.retrySeed,
      length: t.retryLength,
      ...t.retryRunName && t.retryTakeKey ? { runName: t.retryRunName, takeKey: t.retryTakeKey } : {}
    },
    options: {
      assemblePartial: t.assemblePartial,
      timeoutMinutes: t.timeoutMinutes,
      unloadModels: t.unloadModels,
      autoplay: t.autoplay
    }
  });
}
function Ee(e) {
  return !e || typeof e != "object" ? "" : `${Math.trunc(he(e.index, 0))}:${Math.trunc(he(e.revision, 1))}`;
}
function Gt(e) {
  const t = e && typeof e == "object" ? (
    /** @type {Record<string, any>} */
    e
  ) : {}, n = Array.isArray(t.history) ? t.history.filter((r) => r && typeof r == "object").map((r) => ({ ...r })) : [];
  return !n.length && (t.preview_clip || t.clip_path) && n.push({
    index: he(t.current_index, 0),
    revision: he(t.revision, 1),
    clip_path: String(t.preview_clip || t.clip_path),
    prompt: String(t.prompt || ""),
    seed: he(t.seed, -1),
    length: he(t.length, 0)
  }), { ...t, history: n };
}
function zn(e) {
  if (!e || typeof e != "object") return "idle";
  if (e.mode === "history" || e.read_only === !0 || e.restored_history === !0) return "history";
  if (e.awaiting_review) return "reviewing";
  const t = String(e.decision || "").toLowerCase();
  return t === "stop" || t === "approve_stop" ? "stopped" : t === "retry" || t === "reroll" || t === "resume" ? "retrying" : t === "error" ? "error" : t === "approve" || t === "auto" || e.approved === !0 ? "approved" : e.history?.length || e.preview_clip || e.clip_path || e.preview_url ? "ready" : "idle";
}
function qn(e) {
  const t = (
    /** @type {Array<Record<string, any>>} */
    e.history || []
  ), n = e.preview_clip || e.clip_path;
  return n && t.find((r) => r.clip_path === n) || t.find((r) => r.active && Number(r.index) === Number(e.current_index)) || t.at(-1) || null;
}
function Qe(e) {
  return zn(e) !== "reviewing" ? "" : String(e.token || "") || JSON.stringify([e.run_name, Ee(qn(e))]);
}
function bn(e, t, n) {
  if (zn(t) !== "reviewing") return e;
  const r = qn(t), i = String(t.run_name || "").trim(), a = Ee(r);
  return n && i && a && e.retryRunName === i && e.retryTakeKey === a ? e : {
    ...e,
    selectedTakeKey: a,
    retryPrompt: String(t.prompt ?? r?.prompt ?? ""),
    retrySeed: Math.trunc(he(t.seed ?? r?.seed, -1)),
    retryLength: 0,
    retryRunName: i,
    retryTakeKey: a
  };
}
var Ua = /* @__PURE__ */ me('<p class="svelte-ah6v1b"> </p>'), Wa = /* @__PURE__ */ me('<button><strong class="svelte-ah6v1b"> </strong> <span class="svelte-ah6v1b"> </span></button>'), Va = /* @__PURE__ */ me('<nav class="takes svelte-ah6v1b" aria-label="候选片段"></nav>'), za = /* @__PURE__ */ me('<video controls="" playsinline="" preload="metadata" class="svelte-ah6v1b"></video>', 2), qa = /* @__PURE__ */ me('<!> <div class="scrubber svelte-ah6v1b"><time class="svelte-ah6v1b"> </time> <input aria-label="视频播放进度" type="range" min="0" step="0.01" class="svelte-ah6v1b"/> <time class="svelte-ah6v1b"> </time></div>', 1), Ya = /* @__PURE__ */ me('<div class="empty svelte-ah6v1b"> </div>'), Ga = /* @__PURE__ */ me('<div class="continuation svelte-ah6v1b"><button type="button" class="svelte-ah6v1b">尾帧送回导演台</button> <span role="status" class="svelte-ah6v1b"> </span></div>'), $a = /* @__PURE__ */ me('<p class="summary svelte-ah6v1b"> </p>'), Ja = /* @__PURE__ */ me('<small class="svelte-ah6v1b"> </small>'), Xa = /* @__PURE__ */ me('<main class="review-workspace svelte-ah6v1b"><header class="svelte-ah6v1b"><div class="svelte-ah6v1b"><h3 class="svelte-ah6v1b">🦅 H3 审片工作台</h3> <!></div> <span class="phase svelte-ah6v1b"> </span></header> <!> <section class="player-card svelte-ah6v1b"><!></section> <!> <!> <section class="form-card svelte-ah6v1b"><label class="prompt svelte-ah6v1b"><span class="svelte-ah6v1b">重试提示词</span> <textarea placeholder="只在重试时覆盖当前镜头提示词" class="svelte-ah6v1b"></textarea></label> <div class="grid svelte-ah6v1b"><label class="svelte-ah6v1b"><span class="svelte-ah6v1b">种子</span><input type="number" class="svelte-ah6v1b"/></label> <label class="svelte-ah6v1b"><span class="svelte-ah6v1b">重试覆盖帧数（0 或 17k+5）</span><input type="number" min="0" max="3592" step="1" class="svelte-ah6v1b"/> <small class="svelte-ah6v1b"> </small> <!></label> <label class="svelte-ah6v1b"><span class="svelte-ah6v1b">下次等待自动通过（秒）</span><input type="number" min="0" max="86400" step="1" class="svelte-ah6v1b"/> <small class="svelte-ah6v1b">0 = 无限等待 · 仅对下次等待生效</small></label></div> <div class="toggles svelte-ah6v1b"><label class="svelte-ah6v1b"><input type="checkbox" class="svelte-ah6v1b"/> 停止时合成已批准片段</label> <label class="svelte-ah6v1b"><input type="checkbox" class="svelte-ah6v1b"/> 等待时卸载模型</label> <label class="svelte-ah6v1b"><input type="checkbox" class="svelte-ah6v1b"/> 切换候选时自动播放</label></div></section> <footer class="svelte-ah6v1b"><button class="approve svelte-ah6v1b">批准并继续</button> <button class="svelte-ah6v1b">按修改重试</button> <button class="svelte-ah6v1b">换种子</button> <button class="svelte-ah6v1b">从所选场景重做</button> <button class="stop svelte-ah6v1b">批准并停止</button></footer> <div class="status svelte-ah6v1b" aria-live="polite"> </div></main>');
function Za(e, t) {
  zr(t, !1);
  const n = /* @__PURE__ */ x(), r = /* @__PURE__ */ x(), i = /* @__PURE__ */ x(), a = /* @__PURE__ */ x(), o = /* @__PURE__ */ x(), l = /* @__PURE__ */ x(), u = /* @__PURE__ */ x(), f = /* @__PURE__ */ x(), p = /* @__PURE__ */ x(), c = /* @__PURE__ */ x(), _ = /* @__PURE__ */ x(), h = /* @__PURE__ */ x(), d = /* @__PURE__ */ x(), y = /* @__PURE__ */ x(), I = /* @__PURE__ */ x(), P = /* @__PURE__ */ x(), S = /* @__PURE__ */ x(), B = /* @__PURE__ */ x(), M = /* @__PURE__ */ x(), V = /* @__PURE__ */ x(), q = /* @__PURE__ */ x();
  let Ce = Ze(t, "initialReview", 24, () => ({})), J = Ze(t, "initialWorkspace", 24, () => ({})), Z = Ze(t, "resolveVideoUrl", 8, (v, b) => b || String(v || "")), Zt = Ze(t, "onWorkspaceChange", 8, () => {
  }), Qt = Ze(t, "onDecision", 8, async () => {
  }), en = Ze(t, "onContinuation", 8, void 0), m = /* @__PURE__ */ x(Gt(Ce())), E = /* @__PURE__ */ x(bn(it(J()), s(m), !0)), Le = /* @__PURE__ */ x(!1), be = /* @__PURE__ */ x(), Oe = /* @__PURE__ */ x(0), Ge = /* @__PURE__ */ x(0), ht = /* @__PURE__ */ x(""), pt = /* @__PURE__ */ x(""), De = /* @__PURE__ */ x(), Ie = /* @__PURE__ */ x(""), Yn = /* @__PURE__ */ x(0), tn;
  function Gn(v) {
    const b = Gt(v), w = Qe(s(m)), A = Qe(b);
    (b.run_name !== s(m).run_name || b.awaiting_review) && (s(De)?.abort(), g(pt, "")), g(m, b), !(A && A === w) && ((!A || s(Ie) !== String(s(m).token || "")) && g(Ie, ""), g(ht, ""), g(Le, !1), A ? (g(E, bn(s(E), s(m), !w)), Lt()) : w && (g(E, {
      ...s(E),
      retryRunName: "",
      retryTakeKey: "",
      retryLength: 0
    }), Lt()));
  }
  function $n(v) {
    g(E, bn(it(v), s(m), !0));
  }
  function Jn(v) {
    g(Le, !!v);
  }
  function Xn(v) {
    g(Ie, String(v || ""));
  }
  function nn() {
    const v = s(be);
    if (v) {
      try {
        v.pause();
      } catch {
      }
      v.removeAttribute("src");
      try {
        v.load();
      } catch {
      }
      g(be, void 0);
    }
  }
  Oa(() => {
    clearTimeout(tn), s(De)?.abort(), nn();
  });
  function Zn(v) {
    if (clearTimeout(tn), !v) return;
    const b = Math.max(0, v - Date.now());
    g(Yn, Math.ceil(b / 1e3)), b > 0 && (tn = window.setTimeout(() => Zn(v), b % 1e3 || 1e3));
  }
  function Lt() {
    Zt()?.(Ka(s(E)));
  }
  function Ei(v) {
    g(E, { ...s(E), selectedTakeKey: Ee(v) }), g(Oe, 0), g(Ge, 0), Lt();
  }
  function Fe(v) {
    g(E, it({ ...s(E), ...v })), Lt();
  }
  function ki(v) {
    const b = (
      /** @type {HTMLInputElement} */
      v.currentTarget
    ), w = Si(b.value);
    b.value = String(w), Fe({ retryLength: w });
  }
  function Ti() {
    const v = s(be);
    g(Ge, v && Number.isFinite(v.duration) ? v.duration : 0), g(Oe, v && Number.isFinite(v.currentTime) ? v.currentTime : 0), s(E).autoplay && v?.play?.().catch(() => {
    });
  }
  function xi() {
    const v = s(be);
    g(Oe, v && Number.isFinite(v.currentTime) ? v.currentTime : 0);
  }
  function Ni(v) {
    const b = (
      /** @type {HTMLInputElement} */
      v.currentTarget
    ), w = Number(b.value || 0);
    s(be) && Number.isFinite(w) && Ks(be, s(be).currentTime = w), g(Oe, w);
  }
  function Qn(v) {
    const b = Math.max(0, Number(v) || 0), w = Math.floor(b / 60), A = (b - w * 60).toFixed(2).padStart(5, "0");
    return `${String(w).padStart(2, "0")}:${A}`;
  }
  async function Mi() {
    const v = s(_);
    if (!v || s(De) || !en()) return;
    const b = `场景 ${v.index + 1} · r${String(v.revision).padStart(4, "0")}`, w = new AbortController();
    g(De, w), g(pt, "正在回传尾帧…");
    try {
      await en()(v, w.signal), w.signal.aborted || g(pt, `${b} 的尾帧已送回导演台`);
    } catch (A) {
      w.signal.aborted || g(pt, `尾帧回传失败。${A instanceof Error ? A.message : String(A)}`);
    } finally {
      g(De, void 0);
    }
  }
  async function _t(v) {
    const b = Qe(s(m));
    if (s(Le) || s(d) || !b) return;
    const w = String(s(m).token || "");
    g(Le, !0), g(ht, "正在提交决策…");
    try {
      const A = await Qt()?.(v, {
        retry_prompt: s(E).retryPrompt,
        retry_seed: Number(s(E).retrySeed ?? -1),
        retry_length: v === "retry" ? s(E).retryLength : 0,
        resume_scene: v === "resume" ? s(l) : 0,
        assemble_partial_on_stop: !!s(E).assemblePartial,
        auto_continue_timeout_minutes: Number(s(E).timeoutMinutes || 0),
        unload_models_while_waiting: !!s(E).unloadModels,
        token: w,
        run_name: String(s(m).run_name || "")
      });
      if (b !== Qe(s(m))) return;
      const Q = String(A?.lockedToken || w);
      Q && g(Ie, Q), g(ht, {
        approve: "已提交批准",
        approve_stop: "已提交批准并停止",
        retry: "已提交重试",
        reroll: "已提交换种子",
        resume: "已提交从所选场景重做"
      }[v] || "决策已提交");
    } catch (A) {
      b === Qe(s(m)) && g(ht, `提交失败：${A instanceof Error ? A.message : String(A)}`);
    } finally {
      b === Qe(s(m)) && g(Le, !1);
    }
  }
  D(() => s(m), () => {
    g(n, s(m).history || []);
  }), D(() => s(m), () => {
    g(r, qn(s(m)));
  }), D(
    () => (s(n), s(E), s(r)),
    () => {
      g(i, s(n).find((v) => Ee(v) === s(E).selectedTakeKey) || s(r));
    }
  ), D(() => s(i), () => {
    g(a, Ee(s(i)));
  }), D(
    () => (s(i), s(r), s(a), Ee),
    () => {
      g(o, !!(s(i) && s(r) && s(a) !== Ee(s(r))));
    }
  ), D(() => (s(i), s(m)), () => {
    g(l, s(i) ? Number(s(i).index || 0) + 1 : Number(s(m).current_index || 0) + 1);
  }), D(() => s(i), () => {
    g(u, Number(s(i)?.revision || 1));
  }), D(() => s(m), () => {
    g(f, s(m).preview_clip || s(m).clip_path || "");
  }), D(() => (s(i), s(f)), () => {
    g(p, s(i)?.clip_path || s(f));
  }), D(
    () => (bi(Z()), s(p), s(i), s(f), s(m)),
    () => {
      g(c, Z()(s(p), s(i)?.preview_url || (s(p) === s(f) ? s(m).preview_url : "")));
    }
  ), D(() => (s(m), s(i)), () => {
    g(_, Ba(s(m), s(i)));
  }), D(() => s(m), () => {
    g(h, zn(s(m)));
  }), D(() => (s(Ie), s(m)), () => {
    g(d, !!(s(Ie) && s(Ie) === String(s(m).token || "")));
  }), D(() => (s(Le), s(d), s(h)), () => {
    g(y, s(Le) || s(d) || s(h) !== "reviewing");
  }), D(() => (s(h), s(m), s(d)), () => {
    g(I, s(h) === "reviewing" && s(m).token && !s(d) && Number.isFinite(s(m).review_deadline_ms) ? s(m).review_deadline_ms : 0);
  }), D(() => s(I), () => {
    Zn(s(I));
  }), D(() => s(E), () => {
    g(P, Number((s(E).timeoutMinutes * 60).toPrecision(15)));
  }), D(() => (s(h), s(m), s(r)), () => {
    g(S, s(h) === "reviewing" ? Number(s(m).length ?? s(r)?.length ?? 0) : 0);
  }), D(() => s(m), () => {
    g(B, Math.max(1, Number(s(m).fps || s(m).output_fps || 24)));
  }), D(() => (s(E), s(B)), () => {
    g(M, s(E).retryLength > 0 ? s(E).retryLength / s(B) : 0);
  }), D(() => (s(m), s(h)), () => {
    g(V, {
      idle: "空闲",
      ready: "片段已就绪",
      reviewing: "等待审片",
      approved: s(m).mode === "auto" || s(m).decision === "auto" ? "自动通过" : "已批准",
      retrying: "正在重试",
      stopped: "已停止",
      error: "发生错误",
      history: "只读回看"
    }[s(h)] || s(h));
  }), D(() => (s(o), s(m), s(h)), () => {
    g(q, {
      idle: "运行工作流以生成候选片段",
      ready: "可回看已生成的片段",
      reviewing: s(o) ? "批准与重试作用于当前待审版本" : "检查视频后选择下一步",
      approved: "可回看已通过的片段",
      retrying: "已提交重做，等待新片段",
      stopped: s(m).decision === "approve_stop" ? "已批准当前片段并停止循环" : "循环已停止",
      error: "审片流程发生错误",
      history: "历史快照"
    }[s(h)]);
  }), Zs();
  var Ri = {
    setReview: Gn,
    setWorkspace: $n,
    setBusy: Jn,
    setLockedToken: Xn,
    disposeMedia: nn
  };
  Ca();
  var rn = Xa(), er = K(rn), tr = K(er), Ai = R(K(tr), 2);
  {
    var Pi = (v) => {
      var b = Ua(), w = ee(b);
      we((A) => te(w, `场景 ${s(l) ?? ""} · r${A ?? ""}${s(o) ? " · 历史版本" : ""}`), [
        () => (s(u), L(() => String(s(u)).padStart(4, "0")))
      ]), de(v, b);
    };
    Xe(Ai, (v) => {
      (s(i) || s(p)) && v(Pi);
    });
  }
  var Ci = R(tr, 2), Li = ee(Ci), nr = R(er, 2);
  {
    var Oi = (v) => {
      var b = Va();
      Sa(b, 5, () => s(n), (w) => Ee(w), (w, A) => {
        var Q = Wa();
        let $e;
        var Be = K(Q), cn = ee(Be), dn = R(Be, 2), gt = ee(dn);
        we(
          (ye, mt, Gi) => {
            $e = xa(Q, 1, "svelte-ah6v1b", null, $e, { active: ye }), te(cn, `S${mt ?? ""}`), te(gt, `r${Gi ?? ""}`);
          },
          [
            () => Ee(s(A)) === s(a),
            () => (s(A), L(() => Number(s(A).index || 0) + 1)),
            () => (s(A), L(() => String(Number(s(A).revision || 1)).padStart(4, "0")))
          ]
        ), W("click", Q, () => Ei(s(A))), de(w, Q);
      }), de(v, b);
    };
    Xe(nr, (v) => {
      s(n), L(() => s(n).length > 0) && v(Oi);
    });
  }
  var rr = R(nr, 2), Di = K(rr);
  {
    var Ii = (v) => {
      var b = qa(), w = Vs(b);
      ya(w, () => s(c), (gt) => {
        var ye = za();
        Pa(ye, (mt) => g(be, mt), () => s(be)), we(() => Bt(ye, "src", s(c))), W("loadedmetadata", ye, Ti), W("timeupdate", ye, xi), de(gt, ye);
      });
      var A = R(w, 2), Q = K(A), $e = ee(Q, !0), Be = R(Q, 2), cn = R(Be, 2), dn = ee(cn, !0);
      we(
        (gt, ye, mt) => {
          te($e, gt), Bt(Be, "max", ye), yt(Be, s(Oe)), te(dn, mt);
        },
        [
          () => (s(Oe), L(() => Qn(s(Oe)))),
          () => (s(Ge), L(() => Math.max(0.01, s(Ge)))),
          () => (s(Ge), L(() => Qn(s(Ge))))
        ]
      ), W("input", Be, Ni), de(v, b);
    }, Fi = (v) => {
      var b = Ya(), w = ee(b, !0);
      we(() => te(w, s(h) === "history" ? "暂无历史片段" : "暂无候选片段")), de(v, b);
    };
    Xe(Di, (v) => {
      s(c) ? v(Ii) : v(Fi, -1);
    });
  }
  var ir = R(rr, 2);
  {
    var Bi = (v) => {
      var b = Ga(), w = K(b), A = R(w, 2), Q = ee(A, !0);
      we(
        ($e) => {
          Bt(w, "aria-disabled", $e), te(Q, s(pt));
        },
        [
          () => (s(De), L(() => !!s(De)))
        ]
      ), W("click", w, Mi), de(v, b);
    };
    Xe(ir, (v) => {
      en() && s(_) && v(Bi);
    });
  }
  var sr = R(ir, 2);
  {
    var ji = (v) => {
      var b = $a(), w = ee(b, !0);
      we(() => te(w, (s(m), L(() => s(m).summary)))), de(v, b);
    };
    Xe(sr, (v) => {
      s(m), L(() => s(m).summary) && v(ji);
    });
  }
  var ar = R(sr, 2), lr = K(ar), sn = R(K(lr), 2), or = R(lr, 2), ur = K(or), an = R(K(ur)), fr = R(ur, 2), Ot = R(K(fr)), cr = R(Ot, 2), Hi = ee(cr, !0), Ki = R(cr, 2);
  {
    var Ui = (v) => {
      var b = Ja(), w = ee(b);
      we(() => te(w, `当前待审原始帧数 ${s(S) ?? ""}`)), de(v, b);
    };
    Xe(Ki, (v) => {
      s(S) > 0 && v(Ui);
    });
  }
  var Wi = R(fr, 2), dr = R(K(Wi)), Vi = R(or, 2), vr = K(Vi), hr = K(vr), pr = R(vr, 2), _r = K(pr), zi = R(pr, 2), gr = K(zi), mr = R(ar, 2), ln = K(mr), on = R(ln, 2), un = R(on, 2), fn = R(un, 2), br = R(fn, 2), qi = R(mr, 2), Yi = ee(qi, !0);
  return we(
    (v) => {
      Bt(rn, "data-phase", s(h)), te(Li, `${s(V) ?? ""}${s(I) ? ` · 剩余 ${s(Yn)} 秒` : ""}`), yt(sn, (s(E), L(() => s(E).retryPrompt))), sn.disabled = s(y), yt(an, (s(E), L(() => s(E).retrySeed))), an.disabled = s(y), yt(Ot, (s(E), L(() => s(E).retryLength))), Ot.disabled = s(y), te(Hi, v), yt(dr, s(P)), gn(hr, (s(E), L(() => s(E).assemblePartial))), gn(_r, (s(E), L(() => s(E).unloadModels))), gn(gr, (s(E), L(() => s(E).autoplay))), ln.disabled = s(y), on.disabled = s(y), un.disabled = s(y), fn.disabled = s(y) || !s(i), br.disabled = s(y), te(Yi, s(ht) || (s(d) ? "本次决策已提交" : s(q)));
    },
    [
      () => (s(E), s(M), s(B), L(() => s(E).retryLength ? `约 ${s(M).toFixed(2)} 秒 @ ${s(B)}fps` : "0 = 沿用当前帧长"))
    ]
  ), W("input", sn, (v) => Fe({ retryPrompt: v.currentTarget.value })), W("change", an, (v) => Fe({ retrySeed: Number(v.currentTarget.value) })), W("change", Ot, ki), W("change", dr, (v) => Fe({ timeoutMinutes: Number(v.currentTarget.value) / 60 })), W("change", hr, (v) => Fe({ assemblePartial: v.currentTarget.checked })), W("change", _r, (v) => Fe({ unloadModels: v.currentTarget.checked })), W("change", gr, (v) => Fe({ autoplay: v.currentTarget.checked })), W("click", ln, () => _t("approve")), W("click", on, () => _t("retry")), W("click", un, () => _t("reroll")), W("click", fn, () => _t("resume")), W("click", br, () => _t("approve_stop")), de(e, rn), wt(t, "setReview", Gn), wt(t, "setWorkspace", $n), wt(t, "setBusy", Jn), wt(t, "setLockedToken", Xn), wt(t, "disposeMedia", nn), qr(Ri);
}
function nl(e, t = {}) {
  if (!(e instanceof Element)) throw new TypeError("A DOM target is required");
  const n = _a(Za, {
    target: e,
    props: {
      initialReview: Gt(t.review),
      initialWorkspace: it(t.workspace),
      resolveVideoUrl: t.resolveVideoUrl,
      onWorkspaceChange: t.onWorkspaceChange,
      onDecision: t.onDecision,
      onContinuation: t.onContinuation
    }
  });
  return {
    /** @param {unknown} value */
    setReview(r) {
      n.setReview?.(Gt(r));
    },
    /** @param {unknown} value */
    setWorkspace(r) {
      n.setWorkspace?.(it(r));
    },
    /** @param {unknown} value */
    setBusy(r) {
      n.setBusy?.(!!r);
    },
    /** @param {unknown} value */
    setLockedToken(r) {
      n.setLockedToken?.(r);
    },
    disposeMedia() {
      n.disposeMedia?.();
    },
    destroy() {
      return ma(n);
    }
  };
}
export {
  ja as REVIEW_WORKSPACE_SCHEMA_VERSION,
  tl as assertResolvedDecision,
  el as isValidRetryLength,
  nl as mountH3ReviewWorkspace,
  Gt as normalizeReview,
  it as normalizeWorkspace,
  Ka as serializeWorkspace,
  Si as snapRetryLength
};
