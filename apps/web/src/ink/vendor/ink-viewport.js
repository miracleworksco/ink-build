/* oxlint-disable */
/* Synced from ink/viewport/web (INKB v3, INKD v2, src 1880af12823e) via scripts/sync-ink-viewport.mjs */
function ct(s) {
  const e = new Uint8Array(s, 0, Math.min(4, s.byteLength));
  return String.fromCharCode(...e);
}
const ti = { INKB: { plain: 2, gzipped: 3 }, INKD: { plain: 1, gzipped: 2 } };
function cs(s, e, n) {
  const t = ct(s);
  if (t !== e || s.byteLength < 16)
    throw new Error(`Invalid scene bundle magic: ${t} (expected ${e})`);
  const i = new DataView(s),
    a = i.getUint32(4, !0),
    { plain: r, gzipped: o } = ti[e];
  if (a === o && n === !1)
    throw new Error(
      `${e} version ${a} is gzipped: read it with parseBundleAsync, parseDeltaAsync or parseBundleOrDeltaAsync`,
    );
  if (a !== r && a !== o) throw new Error(`Unsupported ${e} version: ${a} (expected ${r} or ${o})`);
  const l = i.getUint32(8, !0),
    u = i.getUint32(12, !0),
    f = 16 + Math.ceil(l / 16) * 16;
  if (f + u > s.byteLength) throw new Error(`Truncated scene bundle (${s.byteLength} < ${f + u})`);
  return { gzipped: a === o, jsonLen: l, binLen: u, binOffset: f };
}
function ht(s, e) {
  const { jsonLen: n, binOffset: t, binLen: i } = cs(s, e, !1);
  return {
    manifest: JSON.parse(new TextDecoder().decode(new Uint8Array(s, 16, n))),
    payload: { buffer: s, binOffset: t, binLen: i },
  };
}
async function hs(s, e) {
  const { gzipped: n, jsonLen: t, binLen: i, binOffset: a } = cs(s, e, null);
  if (!n) {
    const { manifest: l, payload: u } = ht(s, e);
    return { manifest: l, payload: Promise.resolve(u) };
  }
  const r = JSON.parse(new TextDecoder().decode(await Tn(new Uint8Array(s, 16, t)))),
    o = Tn(new Uint8Array(s, a, i)).then((l) => ({
      buffer: l.buffer,
      binOffset: 0,
      binLen: l.byteLength,
    }));
  return (o.catch(() => {}), { manifest: r, payload: o });
}
const si = 1032,
  wn = 256 << 20;
async function Tn(s) {
  const e = s.length,
    n = e >= 18 ? (s[e - 4] | (s[e - 3] << 8) | (s[e - 2] << 16) | (s[e - 1] << 24)) >>> 0 : 0,
    t = Math.min(n, e * si, wn),
    i = new DecompressionStream("gzip"),
    a = i.writable.getWriter();
  a.write(s)
    .then(() => a.close())
    .catch(() => {});
  const r = i.readable.getReader();
  let o = new Uint8Array(t),
    l = 0;
  for (;;) {
    const { done: u, value: f } = await r.read();
    if (u) break;
    if (l + f.length > wn)
      throw (r.cancel().catch(() => {}), new Error(`gzip inflates past ${wn >> 20} MiB: refused`));
    if (l + f.length > o.length) {
      const c = new Uint8Array(Math.min(Math.max(o.length * 2, l + f.length), wn));
      (c.set(o.subarray(0, l)), (o = c));
    }
    (o.set(f, l), (l += f.length));
  }
  return l === o.length ? o : o.slice(0, l);
}
function Pn(s, e, n) {
  if (
    !Number.isSafeInteger(s) ||
    s < 0 ||
    s % 4 !== 0 ||
    !Number.isSafeInteger(e) ||
    e < 0 ||
    e % 4 !== 0 ||
    s + e > n
  )
    throw new Error(`Invalid word range: ${e} bytes at ${s} in ${n} bytes`);
}
function ds(s) {
  const e = (t, i, a) => {
      if (!Number.isInteger(i) || i < 0 || i >= a)
        throw new Error(`Invalid scene: ${t} ${String(i)} of ${a}`);
    },
    n = s.shown.length;
  for (const t of s.shown) e("shown body", t, s.bodies.length);
  for (const t of s.instances)
    if ((e("instance slot", t.body, n), t.xf.length !== 12))
      throw new Error(`Invalid scene: ${t.xf.length} words in a placement, not 12`);
  for (const t of s.moving_parts) {
    e("moving part slot", t.body, n);
    for (const i of t.bodies) e("moving part body", i, s.bodies.length);
  }
  if (s.motion) {
    if (s.motion.times.length === 0) throw new Error("Invalid scene: motion without times");
    for (const t of s.motion.moving_instances) e("moving instance", t, s.instances.length);
    for (const t of s.motion.rigid_groups ?? [])
      for (const i of t) e("rigid group member", i, s.instances.length);
  }
}
function ps(s, e) {
  (Pn(s.geo_offset, s.geo_bytes, e), Pn(s.moment_at * 4, s.moment_words * 4, s.geo_bytes));
}
function ms(s, e) {
  const { buffer: n, binOffset: t } = e;
  return (ps(s, e.binLen), ds(s), { manifest: s, buffer: n, binOffset: t, ...vs(s, e) });
}
function ii(s) {
  const { manifest: e, payload: n } = ht(s, "INKB");
  return ms(e, n);
}
async function gs(s) {
  const { manifest: e, payload: n } = await hs(s, "INKB"),
    t = n.then((i) => ms(e, i));
  return (t.catch(() => {}), { manifest: e, bundle: t });
}
async function Yr(s) {
  return (await gs(s)).bundle;
}
function ai(s) {
  const { manifest: e, payload: n } = ht(s, "INKD");
  return _s(e, n);
}
async function ri(s) {
  const { manifest: e, payload: n } = await hs(s, "INKD");
  return _s(e, await n);
}
function _s(s, e) {
  const { buffer: n, binOffset: t, binLen: i } = e;
  Pn(s.patch_geo_offset, s.patch_geo_bytes, i);
  const a = t + s.patch_geo_offset;
  if (
    !Number.isSafeInteger(s.base_geo_words) ||
    s.base_geo_words < 0 ||
    s.base_geo_words * 4 + s.patch_geo_bytes !== s.geo_bytes
  )
    throw new Error(
      `A delta's patch at word ${s.base_geo_words} does not end its scene's ${s.geo_bytes} bytes`,
    );
  ds(s);
  const r = new Uint8Array(n, a, s.patch_geo_bytes);
  return { manifest: s, patch: r, ...vs(s, e) };
}
function $r(s) {
  return ct(s) === "INKD" ? { kind: "delta", delta: ai(s) } : { kind: "full", bundle: ii(s) };
}
async function ln(s) {
  return ct(s) === "INKD"
    ? { kind: "delta", delta: await ri(s) }
    : { kind: "full", bundle: await gs(s) };
}
async function Jr(s) {
  const e = await ln(s);
  return e.kind === "full" ? { kind: "full", bundle: await e.bundle.bundle } : e;
}
function vs(s, { buffer: e, binOffset: n, binLen: t }) {
  const i = (u, f) => (Pn(u, f * 4, t), [e, n + u, f]);
  let a = null,
    r = null,
    o = null,
    l = null;
  if (s.motion && !s.motion_kept) {
    const u = s.motion,
      f = u.times.length,
      c = u.moving_instances.length;
    if (
      u.rigid_groups &&
      u.rigid_groups.length > 0 &&
      u.group_xf_offset !== void 0 &&
      u.member_rel_offset !== void 0
    ) {
      r = new Float32Array(...i(u.group_xf_offset, f * u.rigid_groups.length * 12));
      const d = u.rigid_groups.reduce((h, p) => h + p.length, 0);
      o = new Float32Array(...i(u.member_rel_offset, d * 12));
    } else c > 0 && (a = new Float32Array(...i(u.xf_offset, f * c * 12)));
    u.moment_words > 0 && (l = new Uint32Array(...i(u.moments_offset, f * u.moment_words)));
  }
  return { motionXf: a, motionGroupXf: r, motionMemberRel: o, motionMoments: l };
}
function oi(s, e = globalThis.location?.href) {
  const n = new URL(s, e ?? "http://localhost/");
  return n.pathname !== "/bundle" || !["localhost", "127.0.0.1", "[::1]"].includes(n.hostname)
    ? s
    : (n.searchParams.has("plain") || n.searchParams.set("plain", "1"),
      n.searchParams.has("base") &&
        !n.searchParams.has("keep_motion") &&
        n.searchParams.set("keep_motion", "1"),
      n.href);
}
const wt = 89.5,
  yt = 0.3,
  ke = Math.tan((15 * Math.PI) / 180);
function Ee(s) {
  const e = (s.yaw * Math.PI) / 180,
    n = (s.pitch * Math.PI) / 180,
    t = Math.cos(n),
    i = [-t * Math.cos(e), -t * Math.sin(e), -Math.sin(n)],
    a = Math.hypot(i[0], i[1]),
    r = [i[1] / a, -i[0] / a, 0],
    o = [r[1] * i[2], -r[0] * i[2], r[0] * i[1] - r[1] * i[0]];
  return [r, o, i];
}
function Yn(s, e, n, t = -55, i = 30, a) {
  const r = [0.5 * (s[0] + e[0]), 0.5 * (s[1] + e[1]), 0.5 * (s[2] + e[2])],
    o = Math.max(0.5 * Math.hypot(e[0] - s[0], e[1] - s[1], e[2] - s[2]), 1),
    l = (y) => Math.max(0, Math.min(0.45, y ?? 0)),
    u = l(a?.top),
    f = l(a?.bottom),
    c = l(a?.left),
    d = l(a?.right),
    h = Math.max(1 - c - d, 0.25),
    p = Math.max(1 - u - f, 0.25),
    m = c - d,
    g = f - u,
    v = ke * Math.max(n, 0.2),
    w = 0.88,
    b = { eye: [0, 0, 0], yaw: t, pitch: i },
    [k, x, A] = Ee(b);
  let P = (o / Math.max(ke * Math.min(h, p), 1e-4)) * 0.25;
  for (let y = 0; y < 8; y++) {
    const B = (y & 1 ? e[0] : s[0]) - r[0],
      I = (y & 2 ? e[1] : s[1]) - r[1],
      F = (y & 4 ? e[2] : s[2]) - r[2],
      M = B * k[0] + I * k[1] + F * k[2],
      G = B * x[0] + I * x[1] + F * x[2],
      L = B * A[0] + I * A[1] + F * A[2],
      _ = Math.abs(M - m * L * v) / (v * h * w) - L,
      S = Math.abs(G - g * L * ke) / (ke * p * w) - L,
      C = -L + o * 0.1;
    (_ > P && (P = _), S > P && (P = S), C > P && (P = C));
  }
  return (
    (b.eye = [
      r[0] - A[0] * P - k[0] * (m * P * v) - x[0] * (g * P * ke),
      r[1] - A[1] * P - k[1] * (m * P * v) - x[1] * (g * P * ke),
      r[2] - A[2] * P - k[2] * (m * P * v) - x[2] * (g * P * ke),
    ]),
    { pose: b, center: r, radius: o }
  );
}
function Fn(s, e, n, t) {
  const [i, a, r] = Ee(s),
    o = e[0] - s.eye[0],
    l = e[1] - s.eye[1],
    u = e[2] - s.eye[2],
    f = o * i[0] + l * i[1] + u * i[2],
    c = o * a[0] + l * a[1] + u * a[2],
    d = o * r[0] + l * r[1] + u * r[2],
    h = ((((s.yaw + n + 180) % 360) + 360) % 360) - 180,
    p = Math.max(-wt, Math.min(wt, s.pitch + t)),
    m = { eye: [0, 0, 0], yaw: h, pitch: p },
    [g, v, w] = Ee(m);
  return (
    (m.eye = [
      e[0] - (g[0] * f + v[0] * c + w[0] * d),
      e[1] - (g[1] * f + v[1] * c + w[1] * d),
      e[2] - (g[2] * f + v[2] * c + w[2] * d),
    ]),
    m
  );
}
function li(s, e, n, t) {
  return Fn(s, e, -n * yt, t * yt);
}
function ui(s, e, n, t, i) {
  const [a, r] = Ee(s),
    o = (2 * ke * e) / Math.max(n, 1);
  return {
    ...s,
    eye: [
      s.eye[0] + (-t * a[0] + i * r[0]) * o,
      s.eye[1] + (-t * a[1] + i * r[1]) * o,
      s.eye[2] + (-t * a[2] + i * r[2]) * o,
    ],
  };
}
function bs(s, e, n, t) {
  const i = s.eye[0] - e[0],
    a = s.eye[1] - e[1],
    r = s.eye[2] - e[2],
    o = Math.hypot(i, a, r),
    l = Math.max(2, t * 0.02),
    u = t * 16,
    f = Math.max(l / Math.max(o, 1e-6), Math.min(u / Math.max(o, 1e-6), n));
  return {
    ...s,
    eye: [e[0] + i * f, e[1] + a * f, e[2] + r * f],
  };
}
function fi(s, e, n) {
  if (n <= 0) return s;
  if (n >= 1) return e;
  const t = (l, u) => [
      l[0] + (u[0] - l[0]) * n,
      l[1] + (u[1] - l[1]) * n,
      l[2] + (u[2] - l[2]) * n,
    ],
    i = ((((e.yaw - s.yaw + 180) % 360) + 360) % 360) - 180,
    a = e.pitch - s.pitch,
    r = Fn(s, s.center, i * n, a * n),
    o = Fn(e, e.center, i * (n - 1), a * (n - 1));
  return {
    eye: t(r.eye, o.eye),
    yaw: r.yaw,
    pitch: r.pitch,
    center: t(s.center, e.center),
    radius: s.radius + (e.radius - s.radius) * n,
  };
}
function ci(s, e, n, t) {
  const i = Math.hypot(e[0] - s.eye[0], e[1] - s.eye[1], e[2] - s.eye[2]),
    a = { eye: [0, 0, 0], yaw: n, pitch: Math.max(-90, Math.min(90, t)) },
    [, , r] = Ee(a);
  return ((a.eye = [e[0] - r[0] * i, e[1] - r[1] * i, e[2] - r[2] * i]), a);
}
function hi(s, e, n, t, i, a = t / i) {
  const [r, o, l] = Ee(s),
    u = ((2 * e) / t - 1) * a * ke,
    f = (1 - (2 * n) / i) * ke,
    c = l[0] + r[0] * u + o[0] * f,
    d = l[1] + r[1] * u + o[1] * f,
    h = l[2] + r[2] * u + o[2] * f,
    p = Math.hypot(c, d, h);
  return [c / p, d / p, h / p];
}
function di(s, e, n, t, i, a, r, o) {
  if (!o) {
    const h = hi(s, e, n, t, i, a);
    return [s.eye[0] + h[0] * r, s.eye[1] + h[1] * r, s.eye[2] + h[2] * r];
  }
  const [l, u, f] = Ee(s),
    c = ((2 * e) / t - 1) * a * ke * o,
    d = (1 - (2 * n) / i) * ke * o;
  return s.eye.map((h, p) => h + l[p] * c + u[p] * d + f[p] * r);
}
function Nn() {
  return ke;
}
function pi(s, e, n, t) {
  const i = s[e + 0],
    a = s[e + 1],
    r = s[e + 2],
    o = s[e + 3],
    l = s[e + 4],
    u = s[e + 5],
    f = s[e + 6],
    c = s[e + 7],
    d = s[e + 8],
    h = s[e + 9],
    p = s[e + 10],
    m = s[e + 11],
    g = i * (u * p - f * h) - a * (l * p - f * d) + r * (l * h - u * d),
    v = (u * p - f * h) / g,
    w = (r * h - a * p) / g,
    b = (a * f - r * u) / g,
    k = (f * d - l * p) / g,
    x = (i * p - r * d) / g,
    A = (r * l - i * f) / g,
    P = (l * h - u * d) / g,
    y = (a * d - i * h) / g,
    B = (i * u - a * l) / g;
  ((n[t + 0] = v),
    (n[t + 1] = w),
    (n[t + 2] = b),
    (n[t + 3] = -(v * o + w * c + b * m)),
    (n[t + 4] = k),
    (n[t + 5] = x),
    (n[t + 6] = A),
    (n[t + 7] = -(k * o + x * c + A * m)),
    (n[t + 8] = P),
    (n[t + 9] = y),
    (n[t + 10] = B),
    (n[t + 11] = -(P * o + y * c + B * m)));
}
function $n(s, e, n, t, i, a) {
  const r = s[e],
    o = s[e + 1],
    l = s[e + 2],
    u = s[e + 3],
    f = s[e + 4],
    c = s[e + 5],
    d = s[e + 6],
    h = s[e + 7],
    p = s[e + 8],
    m = s[e + 9],
    g = s[e + 10],
    v = s[e + 11],
    w = n[t],
    b = n[t + 1],
    k = n[t + 2],
    x = n[t + 3],
    A = n[t + 4],
    P = n[t + 5],
    y = n[t + 6],
    B = n[t + 7],
    I = n[t + 8],
    F = n[t + 9],
    M = n[t + 10],
    G = n[t + 11];
  ((i[a + 0] = r * w + o * A + l * I),
    (i[a + 1] = r * b + o * P + l * F),
    (i[a + 2] = r * k + o * y + l * M),
    (i[a + 3] = r * x + o * B + l * G + u),
    (i[a + 4] = f * w + c * A + d * I),
    (i[a + 5] = f * b + c * P + d * F),
    (i[a + 6] = f * k + c * y + d * M),
    (i[a + 7] = f * x + c * B + d * G + h),
    (i[a + 8] = p * w + m * A + g * I),
    (i[a + 9] = p * b + m * P + g * F),
    (i[a + 10] = p * k + m * y + g * M),
    (i[a + 11] = p * x + m * B + g * G + v));
}
function Zr(s, e) {
  const n = new Float64Array(12);
  return ($n(s, 0, e, 0, n, 0), n);
}
function Jn(s, e, n, t, i, a, r) {
  for (let o = 0; o < 3; o++) {
    let l = s[e + o * 4 + 3],
      u = l;
    for (let f = 0; f < 3; f++) {
      const c = s[e + o * 4 + f],
        d = c * n[f],
        h = c * t[f];
      d < h ? ((l += d), (u += h)) : ((l += h), (u += d));
    }
    ((a[r + o] = l - i), (a[r + 4 + o] = u + i));
  }
}
function eo(s, e, n, t, i = 1e-3) {
  const a = [0, 0, 0, 0, 0, 0, 0, 0];
  return (
    Jn(s, e, n, t, i, a, 0),
    [
      [a[0], a[1], a[2]],
      [a[4], a[5], a[6]],
    ]
  );
}
const qn = 1e35,
  xt = [0, 0, 0, qn, 0, 0, 0, qn, 0, 0, 0, qn];
function mi(s, e, n, t, i, a) {
  const r = Math.floor(Math.min(s.length, e.length, a.length) / 12),
    o = i[0] - t[0],
    l = i[1] - t[1],
    u = i[2] - t[2];
  for (let f = 0; f < r; f++) {
    const c = f * 12;
    if (n?.[f]) {
      a.set(xt, c);
      continue;
    }
    let d = !0;
    for (let D = 0; D < 12 && d; D++) d = s[c + D] === e[c + D];
    if (d) {
      a.set([1, 0, 0, o, 0, 1, 0, l, 0, 0, 1, u], c);
      continue;
    }
    const h = e[c],
      p = e[c + 1],
      m = e[c + 2],
      g = e[c + 4],
      v = e[c + 5],
      w = e[c + 6],
      b = e[c + 8],
      k = e[c + 9],
      x = e[c + 10],
      A = h * (v * x - w * k) - p * (g * x - w * b) + m * (g * k - v * b);
    if (!Number.isFinite(A) || Math.abs(A) < 1e-18) {
      a.set(xt, c);
      continue;
    }
    const P = (v * x - w * k) / A,
      y = (m * k - p * x) / A,
      B = (p * w - m * v) / A,
      I = (w * b - g * x) / A,
      F = (h * x - m * b) / A,
      M = (m * g - h * w) / A,
      G = (g * k - v * b) / A,
      L = (p * b - h * k) / A,
      _ = (h * v - p * g) / A,
      S = i[0] - e[c + 3],
      C = i[1] - e[c + 7],
      $ = i[2] - e[c + 11];
    for (let D = 0; D < 3; D++) {
      const q = s[c + D * 4],
        W = s[c + D * 4 + 1],
        U = s[c + D * 4 + 2],
        te = q * P + W * I + U * G,
        X = q * y + W * F + U * L,
        z = q * B + W * M + U * _;
      ((a[c + D * 4] = te),
        (a[c + D * 4 + 1] = X),
        (a[c + D * 4 + 2] = z),
        (a[c + D * 4 + 3] = te * S + X * C + z * $ + (s[c + D * 4 + 3] - t[D])));
    }
  }
}
function kt(s, e, n, t, i, a, r) {
  let o = !0;
  for (let be = 0; be < 12; be++)
    if (s[e + be] !== n[t + be]) {
      o = !1;
      break;
    }
  if (o) {
    for (let be = 0; be < 12; be++) a[r + be] = s[e + be];
    return;
  }
  const l = s[e + 0],
    u = s[e + 1],
    f = s[e + 2],
    c = s[e + 3],
    d = s[e + 4],
    h = s[e + 5],
    p = s[e + 6],
    m = s[e + 7],
    g = s[e + 8],
    v = s[e + 9],
    w = s[e + 10],
    b = s[e + 11],
    k = n[t + 0],
    x = n[t + 1],
    A = n[t + 2],
    P = n[t + 3],
    y = n[t + 4],
    B = n[t + 5],
    I = n[t + 6],
    F = n[t + 7],
    M = n[t + 8],
    G = n[t + 9],
    L = n[t + 10],
    _ = n[t + 11],
    S = l * (h * w - p * v) - u * (d * w - p * g) + f * (d * v - h * g);
  if (Math.abs(S) < 1e-12) {
    for (let be = 0; be < 12; be++) a[r + be] = s[e + be] + (n[t + be] - s[e + be]) * i;
    return;
  }
  const C = (h * w - p * v) / S,
    $ = (f * v - u * w) / S,
    D = (u * p - f * h) / S,
    q = (p * g - d * w) / S,
    W = (l * w - f * g) / S,
    U = (f * d - l * p) / S,
    te = (d * v - h * g) / S,
    X = (u * g - l * v) / S,
    z = (l * h - u * d) / S,
    E = k * C + x * q + A * te,
    H = k * $ + x * W + A * X,
    Q = k * D + x * U + A * z,
    Z = y * C + B * q + I * te,
    R = y * $ + B * W + I * X,
    T = y * D + B * U + I * z,
    N = M * C + G * q + L * te,
    V = M * $ + G * W + L * X,
    ee = M * D + G * U + L * z,
    j = E + R + ee;
  let O, oe, ie, se;
  j >= Math.max(E, R, ee)
    ? ((O = Math.sqrt(Math.max(0, 1 + j)) * 0.5),
      (oe = (V - T) / (4 * O)),
      (ie = (Q - N) / (4 * O)),
      (se = (Z - H) / (4 * O)))
    : E >= R && E >= ee
      ? ((oe = Math.sqrt(Math.max(0, 1 + E - R - ee)) * 0.5),
        (ie = (Z + H) / (4 * oe)),
        (se = (N + Q) / (4 * oe)),
        (O = (V - T) / (4 * oe)))
      : R >= ee
        ? ((ie = Math.sqrt(Math.max(0, 1 + R - E - ee)) * 0.5),
          (se = (V + T) / (4 * ie)),
          (oe = (H + Z) / (4 * ie)),
          (O = (Q - N) / (4 * ie)))
        : ((se = Math.sqrt(Math.max(0, 1 + ee - E - R)) * 0.5),
          (oe = (Q + N) / (4 * se)),
          (ie = (T + V) / (4 * se)),
          (O = (Z - H) / (4 * se)));
  const _e = Math.hypot(O, oe, ie, se),
    ae = O < 0 ? -1 / _e : 1 / _e;
  ((O *= ae), (oe *= ae), (ie *= ae), (se *= ae));
  const ce = Math.hypot(oe, ie, se),
    re = Math.atan2(ce, O),
    fe = 2 * re,
    me = P - (E * c + H * m + Q * b),
    le = F - (Z * c + R * m + T * b),
    ue = _ - (N * c + V * m + ee * b);
  if (fe < 1e-9) {
    ((a[r + 0] = l),
      (a[r + 1] = u),
      (a[r + 2] = f),
      (a[r + 3] = c + me * i),
      (a[r + 4] = d),
      (a[r + 5] = h),
      (a[r + 6] = p),
      (a[r + 7] = m + le * i),
      (a[r + 8] = g),
      (a[r + 9] = v),
      (a[r + 10] = w),
      (a[r + 11] = b + ue * i));
    return;
  }
  const Y = 1 / Math.sin(re),
    K = oe * Y,
    ne = ie * Y,
    J = se * Y,
    ye = K * me + ne * le + J * ue,
    Te = K * ye,
    en = ne * ye,
    nn = J * ye,
    Ue = me - Te,
    qe = le - en,
    We = ue - nn,
    tn = 1 / Math.tan(fe * 0.5),
    sn = 0.5 * (Ue + (ne * We - J * qe) * tn),
    an = 0.5 * (qe + (J * Ue - K * We) * tn),
    hn = 0.5 * (We + (K * qe - ne * Ue) * tn),
    dn = i * fe,
    Me = Math.sin(dn),
    Ne = Math.cos(dn),
    Se = 1 - Ne,
    He = Ne + K * K * Se,
    pe = K * ne * Se - J * Me,
    Ae = K * J * Se + ne * Me,
    pn = ne * K * Se + J * Me,
    mn = Ne + ne * ne * Se,
    gn = ne * J * Se - K * Me,
    _n = J * K * Se - ne * Me,
    vn = J * ne * Se + K * Me,
    bn = Ne + J * J * Se;
  ((a[r + 0] = He * l + pe * d + Ae * g),
    (a[r + 1] = He * u + pe * h + Ae * v),
    (a[r + 2] = He * f + pe * p + Ae * w),
    (a[r + 4] = pn * l + mn * d + gn * g),
    (a[r + 5] = pn * u + mn * h + gn * v),
    (a[r + 6] = pn * f + mn * p + gn * w),
    (a[r + 8] = _n * l + vn * d + bn * g),
    (a[r + 9] = _n * u + vn * h + bn * v),
    (a[r + 10] = _n * f + vn * p + bn * w));
  const Dn = c - sn,
    Cn = m - an,
    Un = b - hn;
  ((a[r + 3] = He * Dn + pe * Cn + Ae * Un + sn + Te * i),
    (a[r + 7] = pn * Dn + mn * Cn + gn * Un + an + en * i),
    (a[r + 11] = _n * Dn + vn * Cn + bn * Un + hn + nn * i));
}
const Ie = 4294967295,
  St = 19,
  Pe = 16;
function Rn(s) {
  return Math.min(19, Math.max(4, Math.min(s, Math.ceil(Math.log2(Math.max(s, 2))) + 3)));
}
function ws(s, e, n) {
  return n ? !!(e?.ghost || (e?.clear !== void 0 ? e.clear >= 0.3 : s.clear)) : s.clear;
}
function yn(s) {
  const e = Math.max(0, Math.min(1, s));
  return e <= 0.04045 ? e / 12.92 : Math.pow((e + 0.055) / 1.055, 2.4);
}
function je(s, e) {
  ((s[e] = s[e + 1] = s[e + 2] = 1 / 0), (s[e + 4] = s[e + 5] = s[e + 6] = -1 / 0));
}
function Ke(s, e, n, t) {
  for (let i = 0; i < 3; i++)
    (n[t + i] < s[e + i] && (s[e + i] = n[t + i]),
      n[t + 4 + i] > s[e + 4 + i] && (s[e + 4 + i] = n[t + 4 + i]));
}
function rn(s, e) {
  const n = Math.max(0, s[e + 4] - s[e]),
    t = Math.max(0, s[e + 5] - s[e + 1]),
    i = Math.max(0, s[e + 6] - s[e + 2]);
  return n * t + t * i + i * n;
}
function gi(s, e, n) {
  const t = s.slice();
  if (
    (n &&
      ((t[0] = t[0] * 0.35 + 0.28),
      (t[1] = t[1] * 0.35 + 0.33),
      (t[2] = t[2] * 0.35 + 0.4),
      (t[3] = 0),
      (t[4] = 0.85),
      (t[7] = 0)),
    e.color &&
      ((t[0] = yn(e.color[0])), (t[1] = yn(e.color[1])), (t[2] = yn(e.color[2])), (t[7] = 0)),
    e.dim !== void 0 && e.dim > 0)
  ) {
    const i = Math.max(0, Math.min(1, e.dim)),
      r = 0.16 + 0.35 * (0.2126 * t[0] + 0.7152 * t[1] + 0.0722 * t[2]);
    ((t[0] = t[0] * (1 - i) + r * i),
      (t[1] = t[1] * (1 - i) + r * i),
      (t[2] = t[2] * (1 - i) + r * 1.04 * i),
      (t[3] = t[3] * (1 - 0.6 * i)),
      (t[4] = Math.min(0.95, t[4] + (0.85 - t[4]) * 0.5 * i)),
      (t[7] = 0));
  }
  if (e.highlight) {
    const i = Math.max(0, Math.min(1, e.highlight[3]));
    for (let a = 0; a < 3; a++) t[a] = t[a] * (1 - i) + yn(e.highlight[a]) * i;
    t[7] = 0;
  }
  return (e.clear !== void 0 && ((t[5] = Math.max(0, Math.min(0.98, e.clear))), (t[7] = 0)), t);
}
function _i(s, e, n, t) {
  const i = e.length,
    a = Math.max(2 * i + 2, 1),
    r = new Uint32Array(a * 8),
    o = new Float32Array(r.buffer);
  let l = 0;
  const u = [Ie, Ie],
    f = new Uint32Array(i),
    c = new Float32Array(i * 8),
    d = new Float64Array(i),
    h = [],
    p = [];
  for (let z = 0; z < i; z++) {
    const E = e[z];
    ((f[z] = E.inst),
      c.set(E.lo, z * 8),
      c.set(E.hi, z * 8 + 4),
      (d[z] =
        Math.max(1e-6, E.hi[0] - E.lo[0]) *
        Math.max(1e-6, E.hi[1] - E.lo[1]) *
        Math.max(1e-6, E.hi[2] - E.lo[2])),
      (E.clear ? p : h).push(z));
  }
  const m = 1 << (St - 1),
    g = s.instances.reduce((z, E) => z + (E.clear ? 1 : 0), 0),
    v = Rn(s.instances.length),
    w = p.length <= g ? Rn(g) : v;
  let b = v;
  const k = (z) => 1 + (z <= 1 ? 0 : Math.ceil(Math.log2(z))),
    x = new Float64Array(Pe * 8),
    A = new Int32Array(Pe),
    P = new Float64Array(Pe),
    y = new Float64Array(32),
    B = new Float64Array(8),
    I = (z, E) => c[z * 8 + E] + c[z * 8 + 4 + E],
    F = (z, E, H, Q) => Math.min(Pe - 1, Math.max(0, Math.floor((I(z, E) - H) * Q))),
    M = (z, E, H, Q) => {
      for (let Z = E + 1; Z < H; Z++) {
        const R = z[Z],
          T = I(R, Q);
        let N = Z - 1;
        for (; N >= E;) {
          const V = I(z[N], Q);
          if (V > T || (V === T && z[N] > R)) ((z[N + 1] = z[N]), N--);
          else break;
        }
        z[N + 1] = R;
      }
    },
    G = (z, E, H, Q, Z) => {
      const R = z * 8;
      je(o, R);
      for (let ae = H; ae < Q; ae++) Ke(o, R, c, E[ae] * 8);
      const T = Q - H;
      if (T === 1) {
        const ae = f[E[H]];
        return ((r[R + 3] = ae), (r[R + 7] = Ie), [ae, d[E[H]]]);
      }
      const N = (ae) => ae > 0 && ae < T && Z + 1 + k(Math.max(ae, T - ae)) <= b;
      let V = 0,
        ee = T >>> 1;
      if (T <= 32) {
        let ae = 1 / 0;
        for (let ce = 0; ce < 3; ce++) {
          (M(E, H, Q, ce), je(B, 0));
          for (let re = T - 1; re >= 1; re--)
            (Ke(B, 0, c, E[H + re] * 8), (y[re] = rn(B, 0) * (T - re)));
          je(B, 0);
          for (let re = 1; re < T; re++) {
            if ((Ke(B, 0, c, E[H + re - 1] * 8), !N(re))) continue;
            const fe = rn(B, 0) * re + y[re];
            fe < ae && ((ae = fe), (V = ce), (ee = re));
          }
        }
        V !== 2 && M(E, H, Q, V);
      } else {
        const ae = [1 / 0, 1 / 0, 1 / 0],
          ce = [-1 / 0, -1 / 0, -1 / 0];
        for (let le = H; le < Q; le++)
          for (let ue = 0; ue < 3; ue++) {
            const Y = I(E[le], ue);
            (Y < ae[ue] && (ae[ue] = Y), Y > ce[ue] && (ce[ue] = Y));
          }
        let re = 1 / 0,
          fe = 0,
          me = T;
        for (let le = 0; le < 3; le++) {
          const ue = ce[le] - ae[le];
          if (!(ue > 0 && Number.isFinite(ue))) continue;
          const Y = Pe / ue;
          for (let J = 0; J < Pe; J++) (je(x, J * 8), (A[J] = 0));
          for (let J = H; J < Q; J++) {
            const ye = F(E[J], le, ae[le], Y);
            (Ke(x, ye * 8, c, E[J] * 8), A[ye]++);
          }
          je(B, 0);
          let K = 0;
          for (let J = Pe - 1; J >= 1; J--)
            (A[J] > 0 && (Ke(B, 0, x, J * 8), (K += A[J])), (P[J] = K > 0 ? rn(B, 0) * K : 0));
          je(B, 0);
          let ne = 0;
          for (let J = 1; J < Pe; J++) {
            if ((A[J - 1] > 0 && (Ke(B, 0, x, (J - 1) * 8), (ne += A[J - 1])), !N(ne))) continue;
            const ye = rn(B, 0) * ne + P[J],
              Te = Math.abs(ne - (T - ne));
            (ye < re || (ye === re && Te < me)) && ((re = ye), (V = le), (fe = J), (me = Te));
          }
        }
        if (re < 1 / 0) {
          const le = Pe / (ce[V] - ae[V]);
          let ue = H,
            Y = Q;
          for (; ue < Y;) {
            const K = E[ue];
            F(K, V, ae[V], le) < fe ? ue++ : (Y--, (E[ue] = E[Y]), (E[Y] = K));
          }
          ee = ue - H;
        } else {
          const le = o[R + 4] - o[R],
            ue = o[R + 5] - o[R + 1],
            Y = o[R + 6] - o[R + 2];
          ((V = le >= ue && le >= Y ? 0 : ue >= Y ? 1 : 2),
            (ee = T >>> 1),
            E.subarray(H, Q).sort((K, ne) => I(K, V) - I(ne, V) || K - ne));
        }
      }
      const j = l;
      l += 2;
      const [O, oe] = G(j, E, H, H + ee, Z + 1),
        [ie, se] = G(j + 1, E, H + ee, Q, Z + 1),
        _e = oe >= se ? O : ie;
      return (
        (r[R + 3] = j), (r[R + 7] = ((V & 3) | ((_e << 2) >>> 0)) >>> 0), [_e, oe >= se ? oe : se]
      );
    },
    L = [h, p];
  for (let z = 0; z < 2; z++) {
    if (L[z].length > m)
      throw new Error(
        `Scene has ${L[z].length} ${z === 0 ? "solid" : "clear"} instances, exceeding TLAS capacity (${m} at depth ${St})`,
      );
    if (L[z].length > 0) {
      b = z === 0 ? v : w;
      const E = Uint32Array.from(L[z]);
      ((u[z] = l), (l += 1), G(u[z], E, 0, E.length, 0));
    }
  }
  l === 0 && (l = 1);
  const _ = l * 8,
    S = [],
    C = /* @__PURE__ */ new Map();
  for (const [z, E] of n) {
    const H = !t && !!E.ghost;
    if (
      !H &&
      E.color === void 0 &&
      E.highlight === void 0 &&
      E.dim === void 0 &&
      E.clear === void 0
    )
      continue;
    const Q = s.instances[z];
    Q &&
      (C.set(z, s.looks.length + S.length),
      S.push(gi(s.looks[Q.look] ?? [0.5, 0.5, 0.5, 0, 0.5, 0, 0, 0], E, H)));
  }
  const $ = _,
    D = $ + s.instances.length * 4,
    q = s.looks.length + S.length,
    W = new Uint32Array(Math.max(D + q * 8, 8));
  W.set(r.subarray(0, _), 0);
  for (let z = 0; z < s.instances.length; z++) {
    const E = s.instances[z],
      H = n.get(z),
      Q = $ + z * 4;
    ((W[Q + 0] = (ws(E, H, t) ? 1 : 0) | (t && H?.ghost ? 2 : 0)),
      (W[Q + 1] = C.get(z) ?? E.look),
      (W[Q + 2] = Ie),
      (W[Q + 3] = 0));
  }
  const U = new Float32Array(W.buffer);
  (s.looks.forEach((z, E) => U.set(z, D + E * 8)),
    S.forEach((z, E) => U.set(z, D + (s.looks.length + E) * 8)));
  const te = new Int32Array(s.instances.length).fill(-1);
  let X = 0;
  for (let z = 0; z < l; z++) {
    const E = z * 8;
    if (W[E + 7] === Ie) {
      const H = W[E + 3];
      H < te.length && (te[H] = z);
    } else X += rn(U, E);
  }
  return {
    words: W,
    floats: U,
    roots: u,
    irecAt: $,
    looksAt: D,
    nodeCount: l,
    leafNodeOfInst: te,
    baseInternalSa: X,
  };
}
function vi(s, e, n, t) {
  switch (s) {
    case 5:
      return -e;
    case 6:
      return Math.abs(e);
    case 7:
      return Math.sqrt(Math.max(0, e));
    case 8:
      return e * e;
    case 9:
      return Math.exp(e);
    case 10:
      return e < 0 ? 0 : Math.log(e);
    case 11:
      return Math.sin(e);
    case 12:
      return Math.cos(e);
    case 13:
      return Math.tan(e);
    case 14:
      return Math.floor(e);
    case 15:
      return e + n;
    case 16:
      return e - n;
    case 17:
      return e * n;
    case 18:
      return n === 0 ? 0 : e / n;
    case 19:
      return Math.min(e, n);
    case 20:
      return Math.max(e, n);
    case 21:
      return Math.atan2(e + 0, n + 0);
    case 22:
      return e === 1 ? 1 : e < 0 && !Number.isInteger(n) ? 0 : Math.pow(e + 0, n);
    case 23:
      return e > 0 && n > 0 ? Math.hypot(e, n) : Math.max(e, n);
    case 24:
      return e < 0 ? n : t;
    default:
      throw new Error(`Unknown moment opcode ${s}`);
  }
}
const At = Math.fround(1e18),
  It = 34028234663852886e22;
function bi({ steps: s, outputs: e }) {
  const n = new Float64Array(s.length);
  return (t) => {
    for (let a = 0; a < s.length; a++) {
      const [r, o, l, u] = s[a],
        f = r === 0 ? o : r === 4 ? t : vi(r, n[o], n[l], n[u]);
      n[a] = Number.isNaN(f) ? 0 : f;
    }
    const i = new Float32Array(e.length);
    for (let a = 0; a < e.length; a++) {
      const r = n[e[a]];
      i[a] = r < -At ? -It : r > At ? It : r;
    }
    return new Uint32Array(i.buffer);
  };
}
const xn = 44,
  Et = 24;
function Fe(s) {
  const e = { ...s };
  return (
    s.transform &&
      (e.transform = Float32Array.from(Array.prototype.slice.call(s.transform, 0, 12))),
    s.offset && (e.offset = [s.offset[0], s.offset[1], s.offset[2]]),
    e
  );
}
function wi(s) {
  if (!s || s.length < 12) return !1;
  for (let e = 0; e < 12; e++) if (!Number.isFinite(s[e])) return !1;
  return !0;
}
function kn(s, e) {
  if (s === e) return !0;
  if (!s || !e || s.length !== e.length) return !1;
  for (let n = 0; n < s.length; n++)
    if (s[n] !== e[n] && !(Number.isNaN(s[n]) && Number.isNaN(e[n]))) return !1;
  return !0;
}
class Mt {
  bundle;
  /** Un-offset transforms (bundle initial poses + time-evaluated motion). */
  baseXf;
  /** Effective transforms (`transform * baseXf + offset` per part override). */
  xf;
  shown;
  instWords;
  instFloats;
  toBody;
  // flat nInst * 12 inv(xf) buffer (0 per-instance heap objects)
  overrides = /* @__PURE__ */ new Map();
  /** True when the active sheets pipeline supports formulas (or the model has no formulas). */
  allowClearOverrides = !0;
  movingInsts;
  placedAt = null;
  lastTables = null;
  momentAt;
  leadScratch = new Float32Array(12);
  constructor(e) {
    this.bundle = e;
    const n = e.manifest;
    this.momentAt = n.motion?.moment_program ? bi(n.motion.moment_program) : null;
    const t = n.instances.length;
    ((this.baseXf = new Float32Array(t * 12)), (this.xf = new Float32Array(t * 12)));
    for (let r = 0; r < t; r++) this.baseXf.set(n.instances[r].xf, r * 12);
    (this.xf.set(this.baseXf),
      (this.shown = Uint32Array.from(n.shown)),
      (this.instWords = new Uint32Array(t * xn)),
      (this.instFloats = new Float32Array(this.instWords.buffer)),
      (this.toBody = new Float64Array(t * 12)));
    const i = /* @__PURE__ */ new Set();
    if (n.motion)
      if (n.motion.rigid_groups && n.motion.rigid_groups.length > 0)
        for (const r of n.motion.rigid_groups) for (const o of r) i.add(o);
      else for (const r of n.motion.moving_instances) i.add(r);
    const a = /* @__PURE__ */ new Set();
    for (const r of n.moving_parts) r.bodies.length > 1 && a.add(r.body);
    if (a.size > 0) for (let r = 0; r < t; r++) a.has(n.instances[r].body) && i.add(r);
    this.movingInsts = Uint32Array.from(i);
    for (const r of i) this.instFloats[r * xn + 39] = 1;
    this.rebuildInstances();
  }
  /**
   * Replace every override (each cloned, so a caller reusing its arrays cannot change what is
   * stored): what changed, so a placement-only change can skip rebuilding the tables.
   */
  setOverrides(e) {
    const n = new Map(this.overrides);
    this.overrides.clear();
    const t = this.bundle.manifest.instances.length;
    for (const [i, a] of e) Number.isInteger(i) && i >= 0 && i < t && this.overrides.set(i, Fe(a));
    return this.diffOverrides(n);
  }
  clearOverrides() {
    const e = new Map(this.overrides);
    return (this.overrides.clear(), this.diffOverrides(e));
  }
  /** True when an active override moves its part (`transform` or `offset`). */
  hasTransformOverrides() {
    return this.placedCount > 0;
  }
  /** True when an active override changes how its part looks or whether it is drawn (anything but `transform`/`offset`). */
  hasAppearanceOverrides() {
    return this.appearanceCount > 0;
  }
  placedCount = 0;
  appearanceCount = 0;
  diffOverrides(e) {
    ((this.placedCount = 0), (this.appearanceCount = 0));
    for (const a of this.overrides.values()) {
      (a.transform || a.offset) && this.placedCount++;
      for (const r in a)
        if (r !== "transform" && r !== "offset" && a[r] !== void 0) {
          this.appearanceCount++;
          break;
        }
    }
    let n = this.lastTables === null;
    const t = [],
      i = (a) => {
        const r = e.get(a),
          o = this.overrides.get(a);
        (!n &&
          (r?.hidden !== o?.hidden ||
            r?.ghost !== o?.ghost ||
            r?.clear !== o?.clear ||
            r?.dim !== o?.dim ||
            !kn(r?.color, o?.color) ||
            !kn(r?.highlight, o?.highlight)) &&
          (n = !0),
          (!kn(r?.transform, o?.transform) || !kn(r?.offset, o?.offset)) && t.push(a));
      };
    for (const a of e.keys()) i(a);
    for (const a of this.overrides.keys()) e.has(a) || i(a);
    return { structural: n, dirtyTransformInsts: t };
  }
  deformingCache;
  formulaInstsCache = null;
  sweptBoundsCache = null;
  /**
   * True when `eye` is inside or immediately adjacent to any deforming / formula-marched body's
   * world AABB (e.g. flying into or inside a timing belt). Runs in O(K) over formula instances
   * directly against the live refit TLAS leaf AABBs (~1 us).
   */
  eyeNearFormulaBody(e) {
    const n = this.lastTables;
    if (!n) return !1;
    if (this.formulaInstsCache === null) {
      const u = this.deformingInstances(),
        f = [];
      if (u) for (let c = 0; c < u.length; c++) u[c] && f.push(c);
      else if (this.bundle.manifest.has_moving) {
        const c = /* @__PURE__ */ new Set();
        for (const h of this.bundle.manifest.moving_parts) c.add(h.body);
        const d = this.bundle.manifest.instances;
        for (let h = 0; h < d.length; h++) c.has(d[h].body) && f.push(h);
      }
      this.formulaInstsCache = Int32Array.from(f);
    }
    const t = this.formulaInstsCache;
    if (t.length === 0) return !1;
    const i = n.floats,
      a = n.leafNodeOfInst,
      r = e[0],
      o = e[1],
      l = e[2];
    for (let u = 0; u < t.length; u++) {
      const f = a[t[u]];
      if (f === void 0 || f < 0) continue;
      const c = f * 8,
        d = i[c],
        h = i[c + 1],
        p = i[c + 2],
        m = i[c + 4],
        g = i[c + 5],
        v = i[c + 6],
        b = 0.25 * Math.max(m - d, g - h, v - p);
      if (r >= d - b && r <= m + b && o >= h - b && o <= g + b && l >= p - b && l <= v + b)
        return !0;
    }
    return !1;
  }
  /** Playback can advance body windows even without a motion table. */
  get motionSpan() {
    const e = this.bundle.manifest,
      n = e.time_span;
    return n && n[1] > n[0] && (e.motion || e.moving_parts.some((t) => t.bodies.length > 1))
      ? n
      : null;
  }
  /**
   * World-space manifest bounds expanded by nine playback samples.
   * Cached per scene and restores the state's transforms cleanly after sampling.
   */
  sweptBounds() {
    if (this.sweptBoundsCache) return this.sweptBoundsCache;
    const e = this.bundle.manifest,
      n = [e.lo[0], e.lo[1], e.lo[2]],
      t = [e.hi[0], e.hi[1], e.hi[2]],
      i = this.motionSpan;
    if (i) {
      const a = this.baseXf.slice(),
        r = this.shown.slice(),
        o = this.placedAt,
        l = 9;
      for (let u = 0; u < l; u++) {
        const f = i[0] + ((i[1] - i[0]) * u) / (l - 1);
        this.setTime(f);
        for (let c = 0; c < e.instances.length; c++)
          ys(this.baseXf, c * 12, e.bodies[this.shown[e.instances[c].body]], n, t);
      }
      (this.baseXf.set(a), this.shown.set(r), (this.placedAt = o), this.rebuildInstances());
    }
    return ((this.sweptBoundsCache = [n, t]), this.sweptBoundsCache);
  }
  /**
   * Per instance, 1 where its body's shape changes with time (`deforming_bodies`, the windows of
   * `moving_parts`); null where the bundle cannot say (an older one with moment words), so no
   * instance's history is carried rigidly across moments.
   */
  deformingInstances() {
    if (this.deformingCache !== void 0) return this.deformingCache;
    const e = this.bundle.manifest;
    if (!e.deforming_bodies && (e.motion?.moment_words ?? e.moment_words ?? 0) > 0)
      return ((this.deformingCache = null), null);
    const n = new Set(e.deforming_bodies ?? []);
    for (const t of e.moving_parts) t.bodies.length > 1 && n.add(t.body);
    return (
      (this.deformingCache = Uint8Array.from(e.instances, (t) => (n.has(t.body) ? 1 : 0))),
      this.deformingCache
    );
  }
  /** Set time t (seconds); returns moment words to upload to prg[moment_at..], or null. */
  setTime(e) {
    const n = this.bundle.manifest;
    if (!n.time_span || e === this.placedAt) return { moments: null, moved: !1 };
    this.placedAt = e;
    const [t, i] = n.time_span,
      a = Math.max(t, Math.min(i, e));
    let r = !1;
    for (const l of n.moving_parts) {
      const u = l.bodies.length;
      if (u <= 1) continue;
      const f = Math.min(u - 1, Math.max(0, Math.floor(((a - t) / Math.max(i - t, 1e-12)) * u))),
        c = l.bodies[f];
      this.shown[l.body] !== c && ((this.shown[l.body] = c), (r = !0));
    }
    let o = null;
    if (n.motion) {
      const l = n.motion.times,
        u = l.length;
      let f = 0;
      for (; f + 1 < u && l[f + 1] <= a;) f++;
      const c = f + 1 < u && a > l[f] ? (a - l[f]) / (l[f + 1] - l[f]) : 0,
        d = n.motion.rigid_groups,
        h = this.bundle.motionGroupXf,
        p = this.bundle.motionMemberRel;
      if (d && d.length > 0 && h && p) {
        const v = Math.min(f + 1, u - 1),
          w = d.length * 12,
          b = this.leadScratch;
        let k = 0;
        for (let x = 0; x < d.length; x++) {
          kt(h, f * w + x * 12, h, v * w + x * 12, c, b, 0);
          const A = d[x];
          for (let P = 0; P < A.length; P++) $n(b, 0, p, k++ * 12, this.baseXf, A[P] * 12);
        }
        r = !0;
      } else {
        const v = n.motion.moving_instances,
          w = this.bundle.motionXf;
        if (w && v.length > 0) {
          const b = v.length * 12,
            k = Math.min(f + 1, u - 1);
          for (let x = 0; x < v.length; x++) {
            const A = v[x];
            kt(w, f * b + x * 12, w, k * b + x * 12, c, this.baseXf, A * 12);
          }
          r = !0;
        }
      }
      const m = this.bundle.motionMoments,
        g = n.motion.moment_words;
      if (this.momentAt) o = this.momentAt(a);
      else if (m && g > 0) {
        o = new Uint32Array(g);
        const v = Math.min(f + 1, u - 1);
        if (c === 0 || f === v) o.set(m.subarray(f * g, (f + 1) * g));
        else {
          const w = new Float32Array(m.buffer, m.byteOffset, m.length),
            b = new Float32Array(o.buffer);
          for (let k = 0; k < g; k++) {
            const x = w[f * g + k],
              A = w[v * g + k];
            b[k] = x + (A - x) * c;
          }
        }
      }
    }
    return (r && this.updateMovingInstances(), { moments: o, moved: r });
  }
  /** Fast incremental update for only moving/window-swapped instances (zero allocations, skips static parts). */
  updateMovingInstances() {
    const e = this.movingInsts;
    for (let n = 0; n < e.length; n++) this.applyInstanceTransform(e[n]);
  }
  /** Re-place only `indices` (their overrides' `transform`/`offset` changed): `xf`, `toBody` and their `Inst` words. */
  updateDirtyInstances(e) {
    const n = this.bundle.manifest.instances.length;
    for (let t = 0; t < e.length; t++) {
      const i = e[t];
      i >= 0 && i < n && this.applyInstanceTransform(i);
    }
  }
  /**
   * Instance `i`'s effective placement `xf = transform * baseXf (+ offset)` (composed in f64), its
   * inverse `toBody` (f64), and its `Inst` words: the inverse over the unit split hi/lo, then the
   * shown body's tree, anchor, corner and unit. (shader.wgsl turns normals by `m0..m2` transposed,
   * exact for any invertible placement once `toBody = inv(xf)`.)
   */
  applyInstanceTransform(e) {
    const n = this.bundle.manifest,
      t = this.instFloats,
      i = this.instWords,
      a = n.instances[e],
      r = this.overrides.get(e),
      o = e * 12,
      l = this.xf;
    if (r && wi(r.transform)) $n(r.transform, 0, this.baseXf, o, l, o);
    else for (let c = 0; c < 12; c++) l[o + c] = this.baseXf[o + c];
    r?.offset && ((l[o + 3] += r.offset[0]), (l[o + 7] += r.offset[1]), (l[o + 11] += r.offset[2]));
    const u = n.bodies[this.shown[a.body]];
    pi(l, o, this.toBody, o);
    const f = e * xn;
    for (let c = 0; c < 3; c++) {
      const d = 1 / u.unit[c];
      for (let h = 0; h < 3; h++) {
        const p = this.toBody[o + c * 4 + h] * d,
          m = Math.fround(p);
        ((t[f + c * 4 + h] = m), (t[f + Et + c * 4 + h] = Math.fround(p - m)));
      }
    }
    ((t[f + 12] = u.n[0]),
      (t[f + 13] = u.n[1]),
      (t[f + 14] = u.n[2]),
      (t[f + 15] = u.n[3]),
      (i[f + 16] = u.root),
      (i[f + 17] = u.depth),
      (i[f + 18] = u.la),
      (i[f + 19] = a.body),
      (t[f + 20] = u.anchor[0]),
      (t[f + 21] = u.anchor[1]),
      (t[f + 22] = u.anchor[2]),
      (t[f + 23] = u.anchor[3]),
      (t[f + 36] = u.lo[0]),
      (t[f + 37] = u.lo[1]),
      (t[f + 38] = u.lo[2]),
      (t[f + 40] = u.unit[0]),
      (t[f + 41] = u.unit[1]),
      (t[f + 42] = u.unit[2]),
      (t[f + 43] = this.deformingInstances()?.[e] ?? 1));
  }
  /**
   * Fast O(N) bottom-up TLAS BVH refit for animation frames (zero allocations).
   * Refits the leaves of the timeline's moving instances (unless `includeMoving` is false) and of
   * `extraInsts` (parts whose override placement changed); falls back to a full SAH `buildTables()`
   * only if no cached topology exists or the refit bloated the internal nodes' area by > 1.85x.
   */
  refitTables(e, n) {
    const t = this.lastTables;
    if (!t) {
      const f = this.buildTables(this.rebuildInstances());
      return { ...f, tlasWordLen: f.irecAt, full: !0 };
    }
    const i = this.bundle.manifest,
      a = t.floats,
      r = t.words,
      o = t.leafNodeOfInst,
      l = (f) => {
        const c = o[f];
        if (c < 0) return;
        const d = i.bodies[this.shown[i.instances[f].body]];
        Jn(this.xf, f * 12, d.bounds_lo, d.bounds_hi, 1e-3, a, c * 8);
      };
    if (n?.includeMoving !== !1) {
      const f = this.movingInsts;
      for (let c = 0; c < f.length; c++) l(f[c]);
    }
    if (e) {
      const f = o.length;
      for (let c = 0; c < e.length; c++) {
        const d = e[c];
        d >= 0 && d < f && l(d);
      }
    }
    let u = 0;
    for (let f = t.nodeCount - 1; f >= 0; f--) {
      const c = f * 8;
      if (r[c + 7] === Ie) continue;
      const d = r[c + 3] * 8,
        h = d + 8,
        p = a[d + 0] < a[h + 0] ? a[d + 0] : a[h + 0],
        m = a[d + 1] < a[h + 1] ? a[d + 1] : a[h + 1],
        g = a[d + 2] < a[h + 2] ? a[d + 2] : a[h + 2],
        v = a[d + 4] > a[h + 4] ? a[d + 4] : a[h + 4],
        w = a[d + 5] > a[h + 5] ? a[d + 5] : a[h + 5],
        b = a[d + 6] > a[h + 6] ? a[d + 6] : a[h + 6];
      ((a[c + 0] = p),
        (a[c + 1] = m),
        (a[c + 2] = g),
        (a[c + 4] = v),
        (a[c + 5] = w),
        (a[c + 6] = b));
      const k = v - p,
        x = w - m,
        A = b - g;
      u += k * x + x * A + A * k;
    }
    if (t.baseInternalSa > 0 && u > t.baseInternalSa * 1.85) {
      const f = this.buildTables(this.rebuildInstances());
      return { ...f, tlasWordLen: f.irecAt, full: !0 };
    }
    return {
      words: t.words,
      roots: t.roots,
      irecAt: t.irecAt,
      looksAt: t.looksAt,
      tlasWordLen: t.nodeCount * 8,
      full: !1,
    };
  }
  rebuildInstances() {
    const e = this.bundle.manifest,
      n = [],
      t = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < e.instances.length; i++) {
      this.applyInstanceTransform(i);
      const a = e.instances[i],
        r = this.overrides.get(i),
        o = e.bodies[this.shown[a.body]];
      o.empty ||
        r?.hidden ||
        (Jn(this.xf, i * 12, o.bounds_lo, o.bounds_hi, 1e-3, t, 0),
        n.push({
          inst: i,
          clear: ws(a, r, this.allowClearOverrides),
          lo: [t[0], t[1], t[2]],
          hi: [t[4], t[5], t[6]],
        }));
    }
    return n;
  }
  /** Double-precision eye-to-body split (mirrors Scene::set_eye). */
  setEye(e) {
    const n = this.bundle.manifest,
      t = this.instFloats,
      i = this.toBody,
      a = e[0],
      r = e[1],
      o = e[2],
      l = n.instances.length;
    for (let u = 0; u < l; u++) {
      const f = n.bodies[this.shown[n.instances[u].body]],
        c = u * 12,
        d = u * xn;
      for (let h = 0; h < 3; h++) {
        const p = c + h * 4,
          m = (i[p] * a + i[p + 1] * r + i[p + 2] * o + i[p + 3] - f.lo[h]) / f.unit[h],
          g = Math.fround(m);
        ((t[d + h * 4 + 3] = g), (t[d + Et + h * 4 + 3] = Math.fround(m - g)));
      }
    }
  }
  /** Build packed tables buffer: [tlas (solid + clear) | irec | looks]. */
  buildTables(e) {
    const n = _i(this.bundle.manifest, e, this.overrides, this.allowClearOverrides);
    return (
      (this.lastTables = { ...n, roots: [n.roots[0], n.roots[1]] }),
      { words: n.words, roots: n.roots, irecAt: n.irecAt, looksAt: n.looksAt }
    );
  }
}
function ys(s, e, n, t, i) {
  if (!(!n || n.empty))
    for (let a = 0; a < 8; a++) {
      const r = a & 1 ? n.bounds_hi[0] : n.bounds_lo[0],
        o = a & 2 ? n.bounds_hi[1] : n.bounds_lo[1],
        l = a & 4 ? n.bounds_hi[2] : n.bounds_lo[2];
      for (let u = 0; u < 3; u++) {
        const f = s[e + u * 4] * r + s[e + u * 4 + 1] * o + s[e + u * 4 + 2] * l + s[e + u * 4 + 3];
        (f < t[u] && (t[u] = f), f > i[u] && (i[u] = f));
      }
    }
}
const yi = `// The first thing each pixel's ray hits, in single precision.
//
// Lines starting \`//S:\` are switched on when work is counted per pixel;
// \`//E:\` for the frame's own entry point; \`//F:\` or \`//D:\` for a fused or
// Dekker's product; \`//H:\` when geometry overflows Bank 0 (\`prg\`, <= 64 MiB)
// into \`geo_hi\` (\`texture_2d_array<u32>\`); \`//K:\` and \`//Q:\` for boxes marched with a formula (a
// refused box: a fitted body's, or any of a part drawn from its formula;
// frame.rs \`Switches\`): \`//K:\` marches it in the walk, \`//Q:\` notes it for
// the formula pass (lit/formula_walk.wgsl). Without either it is passed.
// MAXSTEPS, TREE_STACK and the slices' numbers are put in front by frame.rs.

struct Cam {
  eye: vec4f,
  right: vec4f,
  up: vec4f,
  fwd: vec4f,
  scale: f32,
  aspect: f32,
  width: u32,
  height: u32,
}
struct TNode {
  lo: vec3f,
  a: u32,
  hi: vec3f,
  b: u32,
}
// (What a moving picture's walk reads of a body first, its map and box
// (\`FAST_F32\`), in the first 64 bytes; what it reads next before the rest.)
struct Inst {
  m0: vec4f,
  m1: vec4f,
  m2: vec4f,
  n: vec4f,
  root: u32,
  depth: u32,
  la: u32,
  body: u32,
  anchor: vec4f,
  s0: vec4f,
  s1: vec4f,
  s2: vec4f,
  lo: vec4f,     // the body's low corner, mm
  unit: vec4f,   // a grid unit, mm; w = 1 for deforming instances
}
struct Hit {
  t: f32,
  nx: f32,
  ny: f32,
  nz: f32,
  cell: i32,
  inst: i32,
}
struct Meta {
  aidx: u32,
  ops: u32,
  prg_len: u32,
  cell: f32,  // near-real's \`cell\`, mm
  tree: u32,
  surf: u32,
  irec: u32,
  looks: u32,
  sky: u32,
  sum_at: u32,
  spare0: u32,
  geo_split: u32,
}

@group(0) @binding(0) var<uniform> cam: Cam;
// The scene's tables in 16-byte rows (frame::Meta's \`irec\`, \`looks\`, \`sky\`
// are word offsets, each a multiple of 4: lit/mod.rs).
@group(0) @binding(1) var<storage, read> tables: array<vec4u>;
@group(0) @binding(2) var<storage, read> insts: array<Inst>;
@group(0) @binding(4) var<storage, read> prg: array<u32>;
//H: @group(0) @binding(5) var geo_hi: texture_2d_array<u32>;
@group(0) @binding(6) var<storage, read_write> hits: array<Hit>;
@group(0) @binding(7) var<uniform> lay: Meta;
//S: @group(0) @binding(9) var<storage, read_write> stats: array<vec4u>;

fn geo_word(idx: u32) -> u32 {
//H:   if lay.geo_split != 0u && idx >= lay.geo_split {
//H:     let hi = idx - lay.geo_split;
//H:     let texel = hi >> 2u;
//H:     let x = i32(texel & 1023u);
//H:     let y = i32((texel >> 10u) & 1023u);
//H:     let layer = i32(texel >> 20u);
//H:     let v = textureLoad(geo_hi, vec2i(x, y), layer, 0);
//H:     let lo2 = select(v.x, v.y, (hi & 1u) != 0u);
//H:     let hi2 = select(v.z, v.w, (hi & 1u) != 0u);
//H:     return select(lo2, hi2, (hi & 2u) != 0u);
//H:   }
  return prg[idx];
}

fn tlas_node(i: u32) -> TNode {
  let p = tables[2u * i];
  let q = tables[2u * i + 1u];
  return TNode(bitcast<vec3f>(p.xyz), p.w, bitcast<vec3f>(q.xyz), q.w);
}
fn tree_at(i: u32) -> u32 {
  return geo_word(lay.tree + i);
}
fn surf_u32(i: u32) -> u32 {
  return geo_word(lay.surf + i);
}
fn surf_at(i: u32) -> f32 {
  return bitcast<f32>(geo_word(lay.surf + i));
}

// A surface along the ray, s running 0 to 1 across the box, is a quadratic
// (l0 s + l1) s + l2: a plane or a quadric as it is. p + k sqrt(q)
// (scene.rs, "rule") is the plane p and the quadric Q = k^2 q - p^2 with a
// rule over their two signs; p + k |plane| ("fold") is p + k plane, p - k
// plane and the plane, again with a rule. So a surface is up to three
// quadratics ("parts"), and all the solver ever asks of one is its roots.
var<private> n_atoms: u32;
var<private> nearest: u32;   // the surface whose crossing is nearest the way in
var<private> gap: f32;
var<private> ops_at: u32;
var<private> table: u32;     // a truth table of up to 32 bits
var<private> ref0: u32;      // the box's surfaces if one or two, else
var<private> ref1: u32;      // (ref0) where their list starts
var<private> tabled: bool;
var<private> which: u32;     // the surface crossed
var<private> leaving: bool;  // crossed going out of the material
var<private> thin: f32;      // THIN as a fraction of the ray's stretch in the box
var<private> m_rp: u32;      // surfaces p + k sqrt(q) with k > 0, a bit each
var<private> m_rn: u32;      // the same with k < 0
var<private> m_f: u32;       // surfaces p + k |plane|
var<private> steps: u32;
var<private> solves: u32;
// The work a pixel's rays have done, in units (a step through a tree; a
// pass over a box's surfaces: a unit a surface, and a unit for every
// eight steps of its and/or/not tree for each of the four crossings it
// yields), and the most they may do (\`budget\`, set by a program that
// bounds it: the lit frame's passes, lit/common.wgsl \`Round\`; unbounded
// otherwise). Work is paid for before it is done: where the next piece of
// it would pass the budget, the ray stops short of it (\`halt\` STOPPED) and
// the walk over the bodies (lit/common.wgsl) asks for more and walks the
// body it stopped in again, or stops for good (RAN_OUT: drawn again in a
// later round, or past the ladder's top not drawn in this picture). README,
// "Bounded submissions".
var<private> spent: u32;
var<private> budget: u32 = 0xffffffffu;
var<private> halt: u32;
var<private> tier: u32;     // the step of the ladder the budget is on (lit/common.wgsl)
const STOPPED: u32 = 1u;
const RAN_OUT: u32 = 2u;
// The quick march (\`//K:\`, shapes.rs \`Cross::Quick\`) left a box to the
// proving march and nothing nearer was found: drawn again in the next
// round by the proving march (lit/common.wgsl \`end_work\`).
const DEFER: u32 = 4u;
fn ran_out() -> bool {
  return halt >= RAN_OUT;
}
// Pay \`n\` units for the work about to be done; false (and STOPPED) where
// that would pass the budget, and nothing is paid.
//K: fn changing_pay(n: u32) -> bool {
//K:   return spend(n);
//K: }
fn spend(n: u32) -> bool {
  if !BOUNDED {
    return true;
  }
  if spent + n > budget {
    halt = max(halt, STOPPED);
    return false;
  }
  spent += n;
  return true;
}
var<private> entered_insts: u32;
// Three things a program that follows other rays than the eye's sets
// (the lit frame: lamps, clear walls). Whoever does not leaves them be.
var<private> ray_from: vec3f;      // where the ray starts, from the eye, mm
var<private> seam: bool = true;    // a ray that comes into a box in material has its hit there
// The clear walls' ray (sheets.wgsl): \`seam\` only where the box is come into
// through its body's bounds, or the ray was out of material SEAM_NEAR
// before the way in. A box whose slot beside it is empty may have material there (the
// exporter leaves out boxes wholly in material), and the face between them is no face. (Boxes of a part drawn
// from its formula: no \`seam\`.)
var<private> seam_walls: bool = false;
const SEAM_NEAR: f32 = 2e-3;
// A cut of the scene (lit/common.wgsl \`slice_walk\`; nothing sets it but the
// lit frame's passes): the ray begins \`clip_t\` along (what is before it is
// cut away). \`capping\`: where it begins inside a body's material, that is
// its hit, on the cut, facing \`cap_n\`. Whether it does is the first box of
// the body the ray meets from there (\`cap_pending\`): fitted bodies and
// parts drawn from their formula keep boxes only about their surfaces, so
// a point deep in a solid is in no box, and its material is what the first
// box past it starts in (solve's \`start_in\` or the formula march's
// \`cross_started_in\`).
var<private> clip_t: f32 = 0.0;
var<private> capping: bool = false;
var<private> cap_n: vec3f;
var<private> cap_pending: bool = false;
var<private> start_in: bool;
// The nearest along the ray a box of a part drawn from its formula was
// left unsure (\`//K:\`, shapes.rs \`changing_cross\`): a hit no nearer than
// it, or no hit at all, is unsure (a wall may have been passed there).
var<private> unsure_from: f32 = 1e30;
// The nearest along the ray a march of a part drawn from its formula passed
// values at or above zero but within their rounding of it (shapes.rs
// \`cross_band\`): a graze shallower than rounding may be there, which a
// reference in double calls a wall (the heat exchanger's: 0.8 nanometres
// deep for 7 micrometres along a ray). The answer is unsure from there
// unless the ray's hit is no more than BAND_EXCUSE beyond it (a depth the
// picture is held to anyway: any wall in the band is that near), or for a
// lamp's ray, unless it is stopped (\`band_unsure\`).
var<private> band_from: f32 = 1e30;
const BAND_EXCUSE: f32 = 0.008;
fn band_unsure(hit: f32, lamp: bool) {
  if band_from < 1e30 && (hit >= 1e30 || (!lamp && hit - band_from > BAND_EXCUSE)) {
    unsure_from = min(unsure_from, band_from);
  }
}
// The nearest along the ray a box was left by the quick march to the
// proving one (\`//K:\`, shapes.rs \`Cross::Quick\`): a hit no nearer than it,
// or none, is not an answer; the pixel is drawn again (DEFER).
var<private> defer_from: f32 = 1e30;
// A first-hit picture's pixel whose answer is unsure: its word has this bit.
const UNSURE_HIT: u32 = 0x40000000u;
var<private> tnodes: u32;    // counted: boxes solved with 2 to 4 surfaces, and (from bit 16) more

// The box's jth surface: its kind and where its numbers are.
fn surface(j: u32) -> u32 {
  if n_atoms <= 2u {
    return select(ref1, ref0, j == 0u);
  }
  return geo_word(lay.aidx + ref0 + j);
}

fn opb(i: u32) -> u32 {
  return (geo_word(lay.ops + (i >> 2u)) >> ((i & 3u) * 8u)) & 255u;
}

// A quadric c (ten numbers at surf_at(at)) along x + D s.
fn along(at: u32, plane: bool, x: vec3f, D: vec3f) -> vec3f {
  let c0 = surf_at(at);
  let g = vec3f(surf_at(at + 1u), surf_at(at + 2u), surf_at(at + 3u));
  if plane {
    return vec3f(0.0, dot(g, D), c0 + dot(g, x));
  }
  let sq = vec3f(surf_at(at + 4u), surf_at(at + 5u), surf_at(at + 6u));
  let mx = vec3f(surf_at(at + 7u), surf_at(at + 8u), surf_at(at + 9u)); // xy, xz, yz
  let a = dot(sq, D * D) + mx.x * D.x * D.y + mx.y * D.x * D.z + mx.z * D.y * D.z;
  let b = dot(g, D) + 2.0 * dot(sq, x * D) + mx.x * (x.x * D.y + x.y * D.x) + mx.y * (x.x * D.z + x.z * D.x) + mx.z * (x.y * D.z + x.z * D.y);
  let c = c0 + dot(g, x) + dot(sq, x * x) + mx.x * x.x * x.y + mx.y * x.x * x.z + mx.z * x.y * x.z;
  return vec3f(a, b, c);
}

// Each bit in nz has one packed word. Count through this bit so even a
// missing coefficient reads inside the record (the preceding coefficient,
// or the header before the first). Neighbouring rays can then load together
// even when their surfaces store different coefficients.
fn unit_coeff(base: u32, nz: u32, um: u32, us: u32, bit: u32) -> f32 {
  let unit = select(0.0, select(1.0, -1.0, (us & bit) != 0u), (um & bit) != 0u);
//H:   // The overflow texture costs more to read than the branch saves.
//H:   if (nz & bit) == 0u { return unit; }
  let rank = countOneBits(nz & (2u * bit - 1u));
  let word = surf_u32(base - 1u + rank);
  return bitcast<f32>(select(bitcast<u32>(unit), word, (nz & bit) != 0u));
}

fn along_unit_plane(base: u32, h: u32, x: vec3f, D: vec3f) -> vec3f {
  let nz = h & 15u;
  let um = (h >> 4u) & 15u;
  let us = (h >> 8u) & 15u;
  let c0 = unit_coeff(base, nz, um, us, 1u);
  let gx = unit_coeff(base, nz, um, us, 2u);
  let gy = unit_coeff(base, nz, um, us, 4u);
  let gz = unit_coeff(base, nz, um, us, 8u);
  let g = vec3f(gx, gy, gz);
  return vec3f(0.0, dot(g, D), c0 + dot(g, x));
}

fn along_unit_quadric(base: u32, h: u32, x: vec3f, D: vec3f) -> vec3f {
  let nz = h & 1023u;
  let um = (h >> 10u) & 1023u;
  let us = (h >> 20u) & 1023u;
  let c0 = unit_coeff(base, nz, um, us, 1u);
  let gx = unit_coeff(base, nz, um, us, 2u);
  let gy = unit_coeff(base, nz, um, us, 4u);
  let gz = unit_coeff(base, nz, um, us, 8u);
  let sx = unit_coeff(base, nz, um, us, 16u);
  let sy = unit_coeff(base, nz, um, us, 32u);
  let sz = unit_coeff(base, nz, um, us, 64u);
  let g = vec3f(gx, gy, gz);
  let sq = vec3f(sx, sy, sz);
  var a = dot(sq, D * D);
  var b = dot(g, D) + 2.0 * dot(sq, x * D);
  var c = c0 + dot(g, x) + dot(sq, x * x);
  if ((nz | um) & 896u) != 0u {
    let mxy = unit_coeff(base, nz, um, us, 128u);
    let mxz = unit_coeff(base, nz, um, us, 256u);
    let myz = unit_coeff(base, nz, um, us, 512u);
    a += mxy * D.x * D.y + mxz * D.x * D.z + myz * D.y * D.z;
    b += mxy * (x.x * D.y + x.y * D.x) + mxz * (x.x * D.z + x.z * D.x) + myz * (x.y * D.z + x.z * D.y);
    c += mxy * x.x * x.y + mxz * x.x * x.z + myz * x.y * x.z;
  }
  return vec3f(a, b, c);
}

// A crossing counts from WIN before the box, so that rounding cannot drop
// one on a face from both boxes that share the face (near-real: 5e-7, in
// double).
const WIN: f32 = 1e-5;
// Material the ray is in for under THIN millimetres is not there: two
// surfaces that should coincide and miss by nanometres (the
// reference's rule and its 100 nm). Both its
// crossings are passed, in whichever boxes they fall: a box looks THIN past
// its far face for the way out, and THIN in from its near face.
const THIN: f32 = 1e-4;

// The signs of every surface's parts, a bit a surface: x, y, z the first,
// second and third part. Which surfaces are negative by their own rules:
fn negative(n: vec3u) -> u32 {
  let plain = ~(m_rp | m_rn | m_f);
  // p + k sqrt(q) < 0: p < 0 and Q < 0 (k > 0), p < 0 or Q > 0 (k < 0).
  // p + k |plane| < 0: the part for the side of the plane the point is on.
  return (n.x & plain) | (m_rp & n.x & n.y) | (m_rn & (n.x | ~n.y)) | (m_f & ((n.x & ~n.z) | (n.y & n.z)));
}
// Is a point in the material, by the box's and/or tree over those signs?
fn inside(bits: u32) -> bool {
  if tabled { // a truth table over the signs
    return ((table >> bits) & 1u) != 0u;
  }
  if opb(ops_at) == 255u {
    return ((opb(ops_at + 1u + (bits >> 3u)) >> (bits & 7u)) & 1u) != 0u;
  }
  // Shared web walks accept either representation. Specialized walks can fold the tag test.
  if OPS_REG64 || opb(ops_at) == 253u {
    // Register-allocated boolean DAG (<= 64 live bits in two u32 scalars, zero local-memory spill).
    var r0 = 0u;
    var r1 = 0u;
    let count = opb(ops_at + 1u);
    var last = 0u;
    for (var k = 0u; k < count; k++) {
      let o = ops_at + 2u + 3u * k;
      let hd = opb(o);
      let kind = hd >> 6u;
      let dst = hd & 63u;
      let a = opb(o + 1u);
      // Neighbouring rays need different operations. Read the whole step
      // together and select its result (sign, and, or, not) in registers.
      let b = opb(o + 2u);
      let va = (select(r1, r0, a < 32u) >> (a & 31u)) & 1u;
      let vb = (select(r1, r0, b < 32u) >> (b & 31u)) & 1u;
      let sign_bit = (bits >> (a & 31u)) & 1u;
      let low = select(sign_bit, va & vb, kind == 1u);
      let high = select(va | vb, va ^ 1u, kind == 3u);
      last = select(low, high, kind >= 2u);
      let mask = 1u << (dst & 31u);
      if dst < 32u {
        r0 = (r0 & ~mask) | (last << (dst & 31u));
      } else {
        r1 = (r1 & ~mask) | (last << (dst & 31u));
      }
    }
    return last != 0u;
  }
  // Steps in order, each an and/or/not of earlier steps or a surface's sign.
  var v: array<u32, 8>;
  let count = opb(ops_at + 1u);
  var last = 0u;
  for (var k = 0u; k < count; k++) {
    let o = ops_at + 2u + 3u * k;
    let kind = opb(o);
    let a = opb(o + 1u);
    let b = opb(o + 2u);
    let va = (v[a >> 5u] >> (a & 31u)) & 1u;
    let vb = (v[b >> 5u] >> (b & 31u)) & 1u;
    if kind == 2u {
      last = (bits >> a) & 1u;
    } else if kind == 3u {
      last = va & vb;
    } else if kind == 4u {
      last = va | vb;
    } else {
      last = va ^ 1u;
    }
    v[k >> 5u] = (v[k >> 5u] & ~(1u << (k & 31u))) | (last << (k & 31u));
  }
  return last != 0u;
}
// A crossing of part \`code >> 5\` of surface \`code & 31\` turns its sign.
fn turned(n: vec3u, code: u32) -> vec3u {
  let part = code >> 5u;
  let bit = 1u << (code & 31u);
  return n ^ vec3u(select(0u, bit, part == 0u), select(0u, bit, part == 1u), select(0u, bit, part == 2u));
}

// The solver keeps no list of crossings. A pixel's own list is not memory to
// a GPU: it is cleared at every call and read through a chain of selects,
// so a list with room for 32 surfaces made a box of five cost ten times a
// box of one (README, "Light frames"). Instead the surfaces are gone over
// ("a pass") and the four nearest crossings after a given one kept, in
// order; when those are used up and there are more, the surfaces are gone
// over again from the last. Most boxes are done in one pass. A crossing is
// (s, q): where it is along the stretch, and q, which says whose it is and
// puts crossings at the same s in the order they were found (surface j,
// part, root: q = j * 8 + part * 2 + root).
var<private> ngs: vec3u;     // the signs of every surface's parts, a bit a surface
// The same at s = -seam_from (\`solve\`'s \`near\`): where a ray that comes into a
// box in material was a little before it.
var<private> ngs_before: vec3u;
var<private> seam_from: f32 = 1e30;
var<private> neg_before: bool;
var<private> from_s: f32;    // crossings up to this one are done with
var<private> from_q: u32;
var<private> e_s: vec4f;     // the next crossings after it, nearest first,
var<private> e_q: vec4u;
var<private> e_n: u32;       // how many of them,
var<private> e_more: bool;   // and whether there are more behind them

// (//TEMPLATE-BEGIN and //TEMPLATE-END used to hold a solver that main.rs
// made three times over. Nothing is made from them now; they stay, empty,
// for any other text of the program that still cuts the shader at them.)
//TEMPLATE-BEGIN
//TEMPLATE-END

// A crossing found: kept if it comes after (from_s, from_q) and is among
// the four nearest such.
fn offer(s: f32, q: u32) {
  if !(s > from_s || (s == from_s && q > from_q)) {
    return;
  }
  // Each sweep offers crossings in increasing q (surface, part, root).
  // Equal distances stay in that order. Shift the slots after the first
  // strictly farther crossing, dropping the fourth when the list is full.
  let before = vec4f(s) < e_s;
  let shift = vec4<bool>(false, before.xyz);
  e_s = select(select(e_s, vec4f(s), before), e_s.xxyz, shift);
  e_q = select(select(e_q, vec4u(q), before), e_q.xxyz, shift);
  e_n++;
}

// One part, q.x s^2 + q.y s + q.z: its roots inside the window are offered
// as crossings, and its sign where the window starts is returned (true:
// negative). The sign is never asked of the numbers again: far before the
// box it is the leading term's, and every root passed since turns it. So
// what the solver believes about a sign and where it believes the sign
// changes cannot disagree, whatever the rounding. \`loud\` parts are real
// surfaces (the nearest crossing to the way in is the wall when the ray
// comes in already in material).
fn roots(q: vec3f, code: u32, loud: bool) -> bool {
  let A = q.x;
  let B = q.y;
  let C = q.z;
  var neg = select(select((C < 0.0), (B > 0.0), (B != 0.0)), (A < 0.0), (A != 0.0));
  if SEAM_WALLS {
    neg_before = neg;
  }
  var r0 = 1e30;
  var r1 = 1e30;
  if A == 0.0 {
    if B != 0.0 {
      r0 = -C / B;
    }
  } else {
    let disc = B * B - 4.0 * A * C;
    if disc > 0.0 { // (touching zero without crossing it turns nothing)
      let sq = sqrt(disc);
      let v = -0.5 * (B + select(sq, -sq, B < 0.0));
      r0 = v / A;
      r1 = C / v;
    }
  }
  for (var i = 0u; i < 2u; i++) {
    let rr = select(r1, r0, i == 0u);
    if rr >= 1e30 {
      continue;
    }
    if NEED_NORMAL && loud && abs(rr) < gap {
      gap = abs(rr);
      nearest = code & 31u;
    }
    if SEAM_WALLS && rr <= -seam_from {
      neg_before = !neg_before;
    }
    if rr > -WIN {
      if rr < 1.0 + WIN + thin {
        offer(rr, ((code & 31u) << 3u) | ((code >> 5u) << 1u) | i);
      }
    } else {
      neg = !neg;
    }
  }
  return neg;
}

fn roots_plane(B: f32, C: f32, j: u32) -> bool {
  var neg = select((C < 0.0), (B > 0.0), (B != 0.0));
  if SEAM_WALLS {
    neg_before = neg;
  }
  if B != 0.0 {
    let rr = -C / B;
    if rr < 1e30 {
      if NEED_NORMAL && abs(rr) < gap {
        gap = abs(rr);
        nearest = j;
      }
      if SEAM_WALLS && rr <= -seam_from {
        neg_before = !neg_before;
      }
      if rr > -WIN {
        if rr < 1.0 + WIN + thin {
          offer(rr, j << 3u);
        }
      } else {
        neg = !neg;
      }
    }
  }
  return neg;
}

// A pass over the box's surfaces: the next crossings after (from_s,
// from_q), and every part's sign where the window starts. Paid for first:
// a unit a surface, and for each of the (at most four) crossings it yields
// the steps of the and/or/not tree \`inside\` goes through, a unit for eight
// (none for a box whose tree is a table). False, and nothing done, where
// that would pass the budget.
fn sweep(x: vec3f, D: vec3f) -> bool {
  var units = max(n_atoms, 1u);
  if !tabled && opb(ops_at) != 255u {
    units += 4u * ((opb(ops_at + 1u) + 7u) >> 3u);
  }
  if !spend(units) {
    return false;
  }
  e_n = 0u;
  e_s = vec4f(1e30);
  e_q = vec4u(0xffffffffu);
  nearest = 0u;
  gap = 1e30;
  m_rp = 0u;
  m_rn = 0u;
  m_f = 0u;
  var ng = vec3u(0u);
  var ngb = vec3u(0u);
  for (var j = 0u; j < n_atoms; j++) {
    let r = surface(j);
    let kind = r >> 30u;
    let at = r & 0x3fffffffu;
    let bit = 1u << j;
    // Every lane needs the first word (masks or the fold's k). Fetch
    // it together before the lanes split by surface kind.
    let hdr = surf_u32(at);
    if kind == 0u {
      let q = along_unit_plane(at + 1u, hdr, x, D);
      ng.x |= select(0u, bit, roots_plane(q.y, q.z, j));
      if SEAM_WALLS { ngb.x |= select(0u, bit, neg_before); }
    } else if kind == 1u {
      ng.x |= select(0u, bit, roots(along_unit_quadric(at + 1u, hdr, x, D), j, true));
      if SEAM_WALLS { ngb.x |= select(0u, bit, neg_before); }
    } else if kind == 2u {
      // p + k sqrt(q): sparse plane p and sparse quadric Q; bit 14 of mask is k < 0.
      // With only the low mask bits set, there are no implicit units.
      let pm = hdr & 15u;
      let qm = (hdr >> 4u) & 1023u;
      ng.x |= select(0u, bit, roots(along_unit_plane(at + 1u, pm, x, D), j, false));
      if SEAM_WALLS { ngb.x |= select(0u, bit, neg_before); }
      ng.y |= select(0u, bit, roots(along_unit_quadric(at + 1u + countOneBits(pm), qm, x, D), j | 32u, true));
      if SEAM_WALLS { ngb.y |= select(0u, bit, neg_before); }
      if (hdr & 16384u) == 0u {
        m_rp |= bit;
      } else {
        m_rn |= bit;
      }
    } else {
      // p + k |plane|: each side of the plane on its own, nothing squared.
      let k = bitcast<f32>(hdr);
      let p = along(at + 1u, false, x, D);
      let l = along(at + 11u, true, x, D);
      ng.x |= select(0u, bit, roots(p + k * l, j, true));
      if SEAM_WALLS { ngb.x |= select(0u, bit, neg_before); }
      ng.y |= select(0u, bit, roots(p - k * l, j | 32u, true));
      if SEAM_WALLS { ngb.y |= select(0u, bit, neg_before); }
      ng.z |= select(0u, bit, roots(l, j | 64u, false));
      if SEAM_WALLS { ngb.z |= select(0u, bit, neg_before); }
      m_f |= bit;
    }
  }
  // Count every crossing past the resume key, even one beyond the
  // nearest four. Only the finished sweep needs the list size and overflow.
  e_more = e_n > 4u;
  e_n = min(e_n, 4u);
  ngs = ng;
  if SEAM_WALLS { ngs_before = ngb; }
  return true;
}

// near-real's \`tree\` (common.h) as a sweep. The ray inside the box is
// x + D s, s from 0 to 1. Returns s of the first crossing into material
// that is not a sheet (or out of it, for a ray that starts inside the box in
// material), or 9 for none.
fn solve(prog: u32, x: vec3f, D: vec3f, entered: bool, near: f32) -> f32 {
  return solve_w0(prog, geo_word(prog), x, D, entered, near);
}

fn solve_w0(prog: u32, w0: u32, x: vec3f, D: vec3f, entered: bool, near: f32) -> f32 {
  n_atoms = w0 & 63u;
  tabled = (w0 & 256u) != 0u;
  if tabled && n_atoms <= 4u {
    table = w0 >> 16u;
    ops_at = 0u;
    ref0 = 0u;
    ref1 = 0u;
    if n_atoms >= 1u {
      ref0 = geo_word(prog + 1u);
    }
    if n_atoms == 2u {
      ref1 = geo_word(prog + 2u);
    }
  } else if (w0 & 1024u) != 0u {
    table = 0u;
    ops_at = geo_word(lay.ops + (w0 >> 16u));
    ref0 = geo_word(prog + 1u);
    ref1 = 0u;
  } else {
    table = geo_word(prog + 1u);
    ops_at = table;
    ref0 = geo_word(prog + 2u);
    ref1 = 0u;
    if n_atoms == 2u {
      ref1 = geo_word(prog + 3u);
    }
  }
//S:   tnodes += select(select(1u << 16u, 1u, n_atoms <= 4u), 0u, n_atoms <= 1u);
  from_s = -1e30;
  from_q = 0u;
  seam_from = near;
  start_in = false;
  var state = false;
  var phase = 1u;
  var bits = 0u;
  var ng = vec3u(0u);
  var c = 0.0;
  var first = 0u;
  // Up to 32 surfaces of three parts of two roots, four crossings
  // per sweep. Only the first sweep establishes the material at entry.
  for (var batch = 0u; batch < 32u * 3u * 2u / 4u; batch++) {
    if !sweep(x, D) {
      return 9.0; // out of work: the walk retries this box with more
    }
    if batch == 0u {
      ng = ngs;
      bits = negative(ng);
      state = inside(bits);
      var wall = entered && state;
      if SEAM_WALLS && wall && near < 1e20 {
        wall = !inside(negative(ngs_before));
      }
      // 0: in material where the ray comes in; 1: looking for a crossing into
      // material (or out, if it began inside); 2: into material at c, looking
      // for the way out within THIN. (\`near\`: how far before the way in, in s,
      // the ray must have been out of material for that to be a wall; 1e30:
      // no matter.) 3: checking material at the cut, after the negative roots.
      phase = select(1u, 0u, wall);
      if CAN_CAP && cap_pending {
        phase = 3u;
      }
    }
    // One turn per crossing, plus a last one with no crossing to
    // resolve a pending wall. If there are more, look at those first.
    for (var i = 0u; i < 5u; i++) {
      if i == 4u && e_more {
        break;
      }
      let have = i < e_n;
      let s = select(select(e_s.z, e_s.w, i >= 3u), select(e_s.x, e_s.y, i == 1u), i < 2u);
      let q = select(select(e_q.z, e_q.w, i >= 3u), select(e_q.x, e_q.y, i == 1u), i < 2u);
      if CAN_CAP && phase == 3u {
        if !(have && s < thin) && state {
          start_in = true;
          return 0.0;
        }
        if s >= 0.0 && !state {
          phase = 1u;
        }
      }
      if phase == 2u && !(have && s - c < thin) {
        // No way out within THIN: a wall.
        if c >= 1.0 + WIN {
          return 9.0; // past this box: the next one's to report
        }
        if NEED_NORMAL {
          which = surface(first >> 3u);
          leaving = false;
        }
        return c;
      }
      if phase == 0u && !(have && s < thin) {
        // In material where the ray comes in, and still in it THIN on: that
        // point is the answer (the box before may not have said so:
        // near-real's seam rule).
        if NEED_NORMAL {
          which = surface(nearest);
          leaving = false;
        }
        return 0.0;
      }
      if !have {
        return 9.0;
      }
      // The crossing turns its part's sign.
      ng = turned(ng, (q >> 3u) | (((q >> 1u) & 3u) << 5u));
      let nb = negative(ng);
      if nb == bits {
        continue;
      }
      bits = nb;
      let now = inside(bits);
      if CAN_CAP && phase == 3u {
        state = now;
        if s >= 0.0 && !now {
          phase = 1u;
        }
      } else if phase == 0u {
        if !now { // the material ended within THIN of the way in: passed
          state = false;
          phase = 1u;
        }
      } else if phase == 2u {
        if !now { // out again within THIN: a sheet, passed
          phase = 1u;
        }
      } else if now != state {
        if state { // the ray began in this box, in material: the way out
          if NEED_NORMAL {
            which = surface(q >> 3u);
            leaving = true;
          }
          return s;
        }
        c = s;
        first = q;
        phase = 2u;
      }
    }
    // Keep the signs reached so far and resume after the fourth root.
    from_s = e_s.w;
    from_q = e_q.w;
  }
  return 9.0;
}

fn grad_quadric(base: u32, nz: u32, um: u32, us: u32, p: vec3f) -> vec3f {
  var g = vec3f(
    unit_coeff(base, nz, um, us, 2u),
    unit_coeff(base, nz, um, us, 4u),
    unit_coeff(base, nz, um, us, 8u));
  if ((nz | um) & 112u) != 0u {
    g += 2.0 * vec3f(
      unit_coeff(base, nz, um, us, 16u),
      unit_coeff(base, nz, um, us, 32u),
      unit_coeff(base, nz, um, us, 64u)) * p;
  }
  if ((nz | um) & 896u) != 0u {
    let mxy = unit_coeff(base, nz, um, us, 128u);
    let mxz = unit_coeff(base, nz, um, us, 256u);
    let myz = unit_coeff(base, nz, um, us, 512u);
    g += vec3f(mxy * p.y + mxz * p.z, mxy * p.x + myz * p.z, mxz * p.x + myz * p.y);
  }
  return g;
}
// The crossed surface's own slope at h (grid units about the anchor).
fn slope_of(r: u32, h: vec3f) -> vec3f {
  let kind = r >> 30u;
  let at = r & 0x3fffffffu;
  var base = at + 1u;
  var nz = 0u;
  var um = 0u;
  var us = 0u;
  var flip = false;
  var fold_k = 0.0;
  var fold_g = vec3f(0.0);
  let hdr = surf_u32(at);
  if kind == 0u {
    nz = hdr & 15u;
    um = (hdr >> 4u) & 15u;
    us = (hdr >> 8u) & 15u;
  } else if kind == 1u {
    nz = hdr & 1023u;
    um = (hdr >> 10u) & 1023u;
    us = (hdr >> 20u) & 1023u;
  } else if kind == 2u {
    // On the surface the slope of p + k sqrt(q) is Q's, turned by k's sign.
    base = at + 1u + countOneBits(hdr & 15u);
    nz = (hdr >> 4u) & 1023u;
    flip = (hdr & 16384u) != 0u;
  } else {
    fold_g = vec3f(surf_at(at + 12u), surf_at(at + 13u), surf_at(at + 14u));
    let side = surf_at(at + 11u) + dot(fold_g, h);
    let k = bitcast<f32>(hdr);
    fold_k = select(k, -k, side < 0.0);
    nz = 1023u;
  }
  var g = grad_quadric(base, nz, um, us, h);
  if flip {
    g = -g;
  }
  return g + fold_k * fold_g;
}

fn safe_inv(d: vec3f) -> vec3f {
  let tiny = vec3f(1e-20);
  return 1.0 / select(d, select(tiny, -tiny, d < vec3f(0.0)), abs(d) < tiny);
}

var<private> best: f32;
var<private> res: Hit;
// \`DEFER_NORMAL\` (the eye's passes, which want the normal of the hit that
// stands alone): a box's hit (try_box) notes where its slope is to be had
// (\`win_*\`), and \`finish_normal\` gives \`res\` it once the walk is done. Every
// other hit, its normal given, says there is none to give.
var<private> win_need_normal: bool = false;
var<private> win_which: u32 = 0u;
var<private> win_h: vec3f = vec3f(0.0);
var<private> win_leaving: bool = false;

// Pairs of singles. A point of a ray is the eye plus a direction times a
// distance: with the eye 10 m off, or a body 4 m across, those are two
// numbers in the thousands of grid units whose sum is wanted to a ten
// millionth of a box, and single precision keeps seven digits. So the eye, the direction and the point where the ray
// comes into a body are each kept as two singles, the second what the first
// rounds away, and only where the box's own anchor is taken off is the sum
// made one number again: from there on every number is the size of the box.
// (The matrices and the eye are split in double when the camera is set:
// scene.rs, \`set_eye\`.)
var<private> zero: u32;      // 0, read from a buffer: a compiler cannot know it
var<private> dg_lo: vec3f;   // what the direction in a body's grid units rounds away,
var<private> o1_lo: vec3f;   // and what the point the walk starts from does

// x, rounded to a single here and now, and nothing a compiler can see
// through. It may otherwise carry a product straight into the sum after it,
// unrounded (one fused step), or tidy (a + b) - a into b; the sums below
// are exact only if every step is done as written and rounded on its own.
// (Measured: without this the Radeon's compiler left a body 4 m across
// 1.3 micrometres out, as if the pairs were not there.)
fn rnd(x: f32) -> f32 {
  return bitcast<f32>(bitcast<u32>(x) ^ zero);
}
// a + b: the rounded sum, and exactly what the rounding lost (Knuth).
fn two_sum(a: f32, b: f32) -> vec2f {
  let s = rnd(a + b);
  let bb = rnd(s - a);
  return vec2f(s, rnd(rnd(a - rnd(s - bb)) + rnd(b - bb)));
}
// The same where a is the larger (Dekker).
fn tidy(a: f32, b: f32) -> vec2f {
  let s = rnd(a + b);
  return vec2f(s, rnd(b - rnd(s - a)));
}
// a as two halves of 12 digits each (Veltkamp), whose products are exact.
fn halves(a: f32) -> vec2f {
  let c = rnd(4097.0 * a);
  let hi = rnd(c - rnd(c - a));
  return vec2f(hi, rnd(a - hi));
}
// a * b: the rounded product, and exactly what the rounding lost. Where
// the GPU's fused multiply-add is exact (\`//F:\`; frame.rs asks it at the
// start: \`fused\`) that is one step; elsewhere (\`//D:\`) Dekker's sum of the
// halves' products. (On the GB10 the fused form takes the lit frame's
// first pass from 14.0 to 12.2 ms.)
fn two_prod(a: f32, b: f32) -> vec2f {
  let p = rnd(a * b);
//F:   return vec2f(p, fma(a, b, -p));
//D:   let x = halves(a);
//D:   let y = halves(b);
//D:   return vec2f(p, rnd(rnd(rnd(rnd(rnd(x.x * y.x) - p) + rnd(x.x * y.y)) + rnd(x.y * y.x)) + rnd(x.y * y.y)));
}
fn pair_add(a: vec2f, b: vec2f) -> vec2f {
  let s = two_sum(a.x, b.x);
  return tidy(s.x, rnd(s.y + rnd(a.y + b.y)));
}
fn pair_times(a: vec2f, b: f32) -> vec2f {
  let p = two_prod(a.x, b);
  return tidy(p.x, rnd(p.y + rnd(a.y * b)));
}
// Sums of numbers under NEAR grid units are left to single precision,
// which loses up to a ten-thousandth of a unit of them (a unit is a body's
// smallest box: 0.02 to 0.1 micrometres on a 1,155-body robot). In pairs a box cost
// the GB10 up to twice the time (README, "The far eye"); with 64 units
// instead of 1,024 the pairs were still used 4 mm from a wall, because a
// box's anchor alone is up to 55 units from it.
const NEAR: f32 = 1024.0;
// A point's coordinate (a pair) plus a direction's (a pair) times a
// distance, less a whole number near it: one single, good to its last digit.
fn along_ray(o: vec2f, dir: vec2f, t: f32, less: f32) -> f32 {
  let p = pair_add(o, pair_times(dir, t));
  return rnd(p.x - less) + p.y;
}

// A detail cell's entire diagonal must fit within 1.5 pixels. At axial
// depth z one pixel spans 2*scale*z/height. Foreshorten once more for
// the radial direction off axis. Use the near side and physical units,
// not the clipped ray span (even a large cell can be grazed).
fn tiny_cell(ii: u32, size: i32, t: f32, d: vec3f, lo: vec3f, prog: u32) -> bool {
  let I = &insts[ii];
  let cosine = dot(d, cam.fwd.xyz);
  let limit = 3.0 * cam.scale * t * cosine * cosine / f32(cam.height);
  let extent = f32(size) * I.unit.xyz;
  if I.unit.w != 0.0 || dot(extent, extent) >= limit * limit {
    return false;
  }
  // The entry face in world space, as for an ordinary hit. No pending
  // slope from a farther fitted surface may replace this normal.
  let row = select(select(I.m2.xyz, I.m1.xyz, lo.y >= lo.z), I.m0.xyz, lo.x >= max(lo.y, lo.z));
  let n = normalize(row) * select(1.0, -1.0, dot(row, d) > 0.0);
  best = t;
  win_need_normal = false;
  res = Hit(t, n.x, n.y, n.z, i32(prog), i32(ii));
  return true;
}

// One box of one instance: clip the ray to it, solve, keep a nearer hit.
// o1 is a point of the ray in the body's grid units and t0 its distance
// from the eye; \`word\` is the box's leaf word, bmin its low corner.
fn try_box(ii: u32, word: u32, bmin: vec3i, o1: vec3f, t0: f32, came_in: f32, dg: vec3f, inv: vec3f, d: vec3f) -> bool {
  let I = &insts[ii];
  let bsz = vec3i(1 << ((word >> 28u) & 7u));
  var A = I.anchor.xyz;
  if I.la != 255u {
    let asz = i32(1u << (2u * I.la));
    A = vec3f((bmin & vec3i(~(asz - 1))) + vec3i(asz / 2));
  }
  // The box about its anchor: whole numbers. The ray's distances to its
  // faces say whether it meets the box and through which face.
  // (In a moving picture's passes, \`FAST_F32\`, in singles alone.)
  var h0 = o1 - A;
  if !FAST_F32 {
    h0 = vec3f(rnd(o1.x - A.x), rnd(o1.y - A.y), rnd(o1.z - A.z)) + o1_lo;
  }
  let blo = vec3f(bmin) - A;
  let bhi = blo + vec3f(bsz);
  let ta = (blo - h0) * inv;
  let tb = (bhi - h0) * inv;
  let lo = min(ta, tb);
  let hi = max(ta, tb);
  var te = max(max(lo.x, lo.y), lo.z);
  let tf = min(min(hi.x, hi.y), hi.z);
  if !(tf >= max(te, clip_t - t0)) || ((!CAN_CAP || !cap_pending) && t0 + te >= best) {
    return false;
  }
  solves++;
  // Where the ray comes in: the walk's point plus the direction times the
  // distance to the box, in pairs of singles, about the box's anchor. Its
  // distance is only known to the rounding of large numbers, which moves
  // the point along the ray, not off it; and it is put on the face it came
  // through exactly. From there on every number is the size of the box.
  let forward = dg >= vec3f(0.0);
  // (From where the ray begins: its start, or the cut, \`clip_t\`.)
  let outside = te > clip_t - t0 || (t0 == came_in && came_in > 0.0 && clip_t <= came_in);
  te = max(te, clip_t - t0);
  var x = h0 + dg * te;
  if !FAST_F32 && max(max(abs(h0.x), abs(h0.y)), abs(h0.z)) + abs(te) * max(max(abs(dg.x), abs(dg.y)), abs(dg.z)) > NEAR {
    // (Only where the two numbers are large enough for a single sum to
    // lose anything: in pairs a box costs the GB10 up to twice the time.)
    x = vec3f(
      along_ray(vec2f(o1.x, o1_lo.x), vec2f(dg.x, dg_lo.x), te, A.x),
      along_ray(vec2f(o1.y, o1_lo.y), vec2f(dg.y, dg_lo.y), te, A.y),
      along_ray(vec2f(o1.z, o1_lo.z), vec2f(dg.z, dg_lo.z), te, A.z));
  }
  x = clamp(x, blo, bhi);
  if outside {
    if lo.x >= lo.y && lo.x >= lo.z {
      x.x = select(bhi.x, blo.x, forward.x);
    } else if lo.y >= lo.z {
      x.y = select(bhi.y, blo.y, forward.y);
    } else {
      x.z = select(bhi.z, blo.z, forward.z);
    }
  }
  let tv = (select(blo, bhi, forward) - x) * inv;
  let span = max(min(min(tv.x, tv.y), tv.z), 0.0);
  let D = dg * span;
  thin = THIN / max(span, 1e-20);
  let prog = word & 0xfffffffu;
  let w0 = geo_word(prog);
  // A thread can be fitted (a Boolean sweep over several surfaces), or
  // marched inline or in a separate pass. Never fill an unowned/refused
  // cell, a deforming window, a cut, or the view from inside a body.
  if FAST_F32 && EYE_RAY && !SEAM_WALLS && outside && came_in > 0.0 && all(cap_n == vec3f(0.0)) {
    var detail = (w0 & 63u) > 1u;
    if (w0 & 0xffffu) == 512u {
//Q:       detail = (geo_word(prog + 1u) & 0x80000000u) != 0u;
//K:       let id = geo_word(prog + 1u);
//K:       detail = (id & 0x80000000u) != 0u && changing_mine(id & 0x7fffffffu);
    }
    if detail && tiny_cell(ii, bsz.x, t0 + te, d, lo, prog) {
//K:       changing_at.w = -1.0;
      return true;
    }
  }
//K:   if (w0 & 0xffffu) == 512u && (geo_word(prog + 1u) & 0x80000000u) != 0u {
//K:     // A box of a part drawn from its formula (src/shapes.rs): the formula,
//K:     // made shader code, marched here in the walk (\`changing_cross\`), so the
//K:     // ray stops at its first crossing. Refused by the work bound, \`halt\`
//K:     // says so and the body is walked again.
//K:     let rec = prog;
//K:     // (The first box past the cut: marched as come into from outside so
//K:     // a sample inside material at its start can report the cut.
//K:     // One another group's pass marches is that pass's to say.)
//K:     let capped = cap_pending;
//K:     cap_pending = false;
//K:     if capped && clip_t >= best {
//K:       return false;
//K:     }
//K:     // (A box of a formula another group's pass marches: passed here.)
//K:     if !changing_mine(geo_word(rec + 1u) & 0x7fffffffu) {
//K:       return false;
//K:     }
//K:     let pm = I.lo.xyz + (A + x) * I.unit.xyz;
//K:     let md = dg * I.unit.xyz;
//K:     let far = max(best - (t0 + te), 0.0);
//K:     // A zero search distance still tests the start for a cap. Keep the
//K:     // box's end so shallow-cap confirmation uses the right formula.
//K:     let search = select(min(span, far), span, capped);
//K:     // (A ray that starts inside the body's bounds, \`came_in == 0\`, may already be in solid
//K:     // material when it crosses an internal brick face — e.g. flying inside a belt; only
//K:     // treat brick faces as \`entered\` surface seams when the ray entered from outside the
//K:     // body's bounds or on a slice cap, so interior rays step cleanly to the true exit wall.)
//K:     cross_begin(rec, pm, md, search, (outside && (!EYE_RAY || came_in > 0.0) && seam && !seam_walls) || capped, far);
//K:     cross_tin = t0 + te;
//K:     loop {
//K:       if cross_turn() {
//K:         break;
//K:       }
//K:     }
//K:     if capped && cross_started_in && cross_result == 0.0 && halt == 0u {
//K:       if changing_unsure { unsure_from = min(unsure_from, clip_t); }
//K:       changing_at.w = -1.0;
//K:       return cap_hit(ii, rec);
//K:     }
//K:     if capped && changing_defer { defer_from = min(defer_from, clip_t); }
//K:     return cross_end(ii, d);
//K:   }
//Q:   if (w0 & 0xffffu) == 512u && (geo_word(prog + 1u) & 0x80000000u) != 0u {
//Q:     // A box of a part drawn from its formula, marched in a pass of its
//Q:     // own (lit/formula_walk.wgsl): noted, and the walk goes on as far as
//Q:     // the next such box.
//Q:     // (The first box past the cut is marched as come into from outside
//Q:     // and marked: in material at its start, the hit is the cut's.)
//Q:     // (See \`//K:\` above: an eye ray starting inside the body's bounds does not treat
//Q:     // internal brick faces as \`entered\` surface seams, preventing inside-belt voxel tearing.)
//Q:     park_offer(ii, prog, t0 + te, I.lo.xyz + (A + x) * I.unit.xyz, span, (outside && (!EYE_RAY || came_in > 0.0) && seam && !seam_walls) || cap_pending, cap_pending);
//Q:     cap_pending = false;
//Q:     return false;
//Q:   }
  if (w0 & 0xffffu) == 512u {
//AO:     if (geo_word(prog + 1u) & 0x80000000u) != 0u {
//AO:       // The same cap test as the inline march. A formula the ray can
//AO:       // pay for needs the interpreter, so retry that pixel in full.
//AO:       let capped = cap_pending;
//AO:       cap_pending = false;
//AO:       if !(capped && clip_t >= best) {
//AO:         halt = select(STOPPED, DEFER, (w0 >> 16u) <= budget - spent);
//AO:       }
//AO:     }
//GROUND:     // Only approximate a static surface on an uncut floor. A time window can
//GROUND:     // precede the part, and a slice can keep empty space inside a cell.
//GROUND:     if I.unit.w == 0.0 && all(lit.slice.xyz == vec3f(0.0)) && (geo_word(prog + 1u) & 0x80000000u) != 0u && t0 + te < best {
//GROUND:       best = t0 + te;
//GROUND:       res = Hit(best, 0.0, 0.0, 1.0, i32(prog), i32(ii));
//GROUND:       return true;
//GROUND:     }
    return false; // (a refused box where none marches it: passed)
  }
  var near = 1e30;
  if SEAM_WALLS && seam_walls {
    // (Come in through the body's bounds: nothing of it is before.)
    let k = select(select(2u, 1u, lo.y >= lo.z), 0u, lo.x >= lo.y && lo.x >= lo.z);
    let face = x[k] + A[k];
    if face != 0.0 && face != I.n[k] {
      // (Past the window, WIN before the box, at least.)
      near = max(SEAM_NEAR / max(span, 1e-20), 2.0 * WIN);
    }
  }
  let s = solve_w0(prog, w0, x, D, outside && seam, near);
  if CAN_CAP && cap_pending && halt == 0u {
    // (The first box past the cut: in material where the ray begins in it,
    // the ray began in the body's material.)
    cap_pending = false;
    if start_in {
      return cap_hit(ii, prog);
    }
  }
  if s > 2.0 {
    return false;
  }
  let t = t0 + te + s * span;
  if t >= best {
    return false;
  }
  best = t;
  if NEED_NORMAL && DEFER_NORMAL {
    win_need_normal = true;
    win_which = which;
    win_h = x + D * s;
    win_leaving = leaving;
    res = Hit(t, 0.0, 0.0, 0.0, i32(prog), i32(ii));
  } else if NEED_NORMAL {
    let g = slope_of(which, x + D * s);
    var nw = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;
    let len = length(nw);
    if len > 0.0 {
      nw = nw / len;
      if (dot(nw, d) > 0.0) != leaving {
        nw = -nw;
      }
    } else {
      nw = -normalize(d);
    }
    res = Hit(t, nw.x, nw.y, nw.z, i32(prog), i32(ii));
  } else {
    res = Hit(t, 0.0, 0.0, 0.0, i32(prog), i32(ii));
  }
  return true;
}

// The ray began in the material of body \`ii\` at the cut: its hit is there.
fn cap_hit(ii: u32, cell: u32) -> bool {
  best = clip_t;
  res = Hit(clip_t, cap_n.x, cap_n.y, cap_n.z, i32(cell), i32(ii));
  win_need_normal = false;
  return true;
}

// The normal of a box's hit (try_box) put off to the walk's end
// (\`DEFER_NORMAL\`): the same numbers as try_box's own.
fn finish_normal(d: vec3f) {
  if !DEFER_NORMAL || !win_need_normal || res.inst < 0 {
    return;
  }
  win_need_normal = false;
  let I = &insts[u32(res.inst)];
  let g = slope_of(win_which, win_h);
  var nw = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;
  let len = length(nw);
  if len > 0.0 {
    nw = nw / len;
    if (dot(nw, d) > 0.0) != win_leaving {
      nw = -nw;
    }
  } else {
    nw = -normalize(d);
  }
  res = Hit(res.t, nw.x, nw.y, nw.z, res.cell, res.inst);
}

// The ray is followed a slice of distance at a time, every body within the
// slice before any body beyond it. A body's bounds say where its boxes
// may be, not where they are: followed a body at a time, a ray walked
// right through the first body whose bounds it was in, far past the wall
// another body had for it a few millimetres on, and most of a close-up's
// time went on boxes behind its picture (README, "Light frames").
// (As they start, a body is followed whole: a program that goes through
// the bodies its own way, as the lit frame does, need not know of slices.)
var<private> slice_from: f32 = 0.0;
var<private> slice_to: f32 = 1e30;
var<private> cut: u32;       // how many bodies' walks were cut at the slice's end

// Where a ray is inside a node of the instances' tree: in and out.
//K: // A box of a part drawn from its formula (try_box), its march done:
//K: // true where what it found is the ray's hit (\`res\`, its normal given by
//K: // \`changing_normal\` once the walk is done). Refused by the work bound,
//K: // \`halt\` says so and the body is walked again.
//K: var<private> cross_tin: f32;
//K: fn cross_end(ii: u32, d: vec3f) -> bool {
//K:   let s = cross_result;
//K:   let rec = cb_rec;
//K:   let span = cb_span;
//K:   if changing_unsure && s >= 0.0 {
//K:     unsure_from = min(unsure_from, cross_tin);
//K:   }
//K:   if cross_band >= 0.0 && s >= 0.0 {
//K:     band_from = min(band_from, cross_tin + cross_band);
//K:   }
//K:   if changing_defer && s >= 0.0 {
//K:     // (Left by the quick march to a later round's proving one: nothing
//K:     // past it is wanted, a hit there would not be the answer.)
//K:     defer_from = min(defer_from, cross_tin);
//K:     best = min(best, defer_from);
//K:   }
//K:   if s < 0.0 || s > 1.0 {
//K:     return false;
//K:   }
//K:   // (The depth, its rounding carried: unsure past DEPTH_ROUNDING.)
//K:   let dd = depth_of(cross_tin, cross_hit);
//K:   let t = dd.x;
//K:   if t >= best {
//K:     return false;
//K:   }
//K:   if dd.y > DEPTH_ROUNDING {
//K:     unsure_from = min(unsure_from, t);
//K:   }
//K:   best = t;
//K:   res = Hit(t, 0.0, 0.0, 1.0, i32(rec), i32(ii));
//K:   win_need_normal = false;
//K:   changing_at = vec4f(cb_p + cb_md * cross_hit, t);
//K:   changing_rec = rec;
//K:   return true;
//K: }
//K: // Where the hit of a part drawn from its formula is (the body's
//K: // millimetres) and how far: try_box.
//E: //K: @group(0) @binding(18) var<storage, read_write> kcarry: array<vec2f>;
//K: var<private> changing_at: vec4f = vec4f(0.0, 0.0, 0.0, -1.0);
//K: var<private> changing_rec: u32 = 0xffffffffu;
//K: // The ray's hit, if a part drawn from its formula's (try_box), given its
//K: // normal: the formula's slope there, turned out of its body. Once a walk
//K: // is done, by whoever wants it.
//K: fn changing_normal(d: vec3f) {
//K:   if res.cell != i32(changing_rec) || res.inst < 0 || res.t != changing_at.w {
//K:     return;
//K:   }
//K:   let rec = u32(res.cell);
//K:   let I = &insts[u32(res.inst)];
//K:   let g = changing_slope(geo_word(rec + 1u) & 0x7fffffffu, changing_at.xyz, geo_word(rec + 2u)).yzw * I.unit.xyz;
//K:   var nw = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;
//K:   let len = length(nw);
//K:   if len > 0.0 {
//K:     nw = nw / len;
//K:   } else {
//K:     nw = -normalize(d);
//K:   }
//K:   res = Hit(res.t, nw.x, nw.y, nw.z, res.cell, res.inst);
//K: }

fn reach(node: u32, eye: vec3f, winv: vec3f) -> vec2f {
  let nd = tlas_node(node);
  let ta = (nd.lo - eye) * winv;
  let tb = (nd.hi - eye) * winv;
  let lo = min(ta, tb);
  let hi = max(ta, tb);
  return vec2f(max(max(max(lo.x, lo.y), lo.z), 0.0), min(min(hi.x, hi.y), hi.z));
}

fn pair_sum3(x: vec2f, y: vec2f, z: vec2f) -> vec2f {
  return pair_add(pair_add(x, y), z);
}

// A row of a matrix (a pair a number) times the ray's direction: a pair.
fn pair_dot(m: vec3f, m_lo: vec3f, d: vec3f) -> vec2f {
  return pair_sum3(pair_times(vec2f(m.x, m_lo.x), d.x), pair_times(vec2f(m.y, m_lo.y), d.y), pair_times(vec2f(m.z, m_lo.z), d.z));
}

// pair_add with a zero pair on either side. Adding zero loses no
// high bits in two_sum, but the low part still needs renormalizing.
fn add_zero(p: vec2f) -> vec2f {
  return tidy(rnd(p.x + 0.0), rnd(p.y + 0.0));
}

// Transform a ray using both halves of the instance matrix. Test all
// off-diagonal terms for exact zero, ignoring only the sign bit.
fn map_ray(ii: u32, d: vec3f) -> mat3x2f {
  let I = &insts[ii];
  let off = bitcast<vec2u>(I.m0.yz) | bitcast<vec2u>(I.m1.xz) | bitcast<vec2u>(I.m2.xy);
  let low = bitcast<vec2u>(I.s0.yz) | bitcast<vec2u>(I.s1.xz) | bitcast<vec2u>(I.s2.xy);
  if any(((off | low) << vec2u(1u)) != vec2u(0u)) {
    return mat3x2f(
      pair_dot(I.m0.xyz, I.s0.xyz, d),
      pair_dot(I.m1.xyz, I.s1.xyz, d),
      pair_dot(I.m2.xyz, I.s2.xyz, d));
  }
  // Match (x + y) + z: the x and y products pass through both sums,
  // the z product only through the last.
  let x = pair_times(vec2f(I.m0.x, I.s0.x), d.x);
  let y = pair_times(vec2f(I.m1.y, I.s1.y), d.y);
  let z = pair_times(vec2f(I.m2.z, I.s2.z), d.z);
  return mat3x2f(
    add_zero(add_zero(x)),
    add_zero(add_zero(y)),
    add_zero(z));
}

fn oct_half_mask(h: u32) -> u32 {
  let m0 = select(0u, 0x00330033u, (h & 1u) != 0u);
  let m1 = select(0u, 0x00cc00ccu, (h & 2u) != 0u);
  let m2 = select(0u, 0x33003300u, (h & 4u) != 0u);
  let m3 = select(0u, 0xcc00cc00u, (h & 8u) != 0u);
  return m0 | m1 | m2 | m3;
}

fn rank64(mlo: u32, mhi: u32, bit: u32) -> u32 {
  let mask = (1u << (bit & 31u)) - 1u;
  let word = select(mhi, mlo, bit < 32u);
  return countOneBits(word & mask) + select(0u, countOneBits(mlo), bit >= 32u);
}

// Decode an occupied slot. Solid and transparent walks use the same brick format.
fn brick_child(cur_word: u32, cur_mlo: u32, cur_mhi: u32, bit: u32) -> u32 {
  let cur_node = cur_word & 0x3fffffffu;
  let packed = (cur_word & 0x40000000u) != 0u;
  let rank = rank64(cur_mlo, cur_mhi, bit);
  // Fetch the child or the packed node's header in one read across lanes.
  var kid = tree_at(cur_node + 2u + select(rank, 0u, packed));
  if packed {
    let om = kid;
    if (om & 0x600u) != 0u {
      let psh = (om >> 9u) - 1u;
      let per_w_mask = (32u >> psh) - 1u;
      let idx_w = om & 15u;
      let pw = tree_at(cur_node + 3u + (rank >> (5u - psh)));
      let pi = (pw >> ((rank & per_w_mask) << psh)) & ((1u << (1u << psh)) - 1u);
      kid = tree_at(cur_node + 3u + idx_w + pi);
    } else if (om & 256u) == 0u {
      let oct = ((bit >> 1u) & 1u) | ((bit >> 2u) & 2u) | ((bit >> 3u) & 4u);
      if ((om >> oct) & 1u) != 0u {
        kid = tree_at(cur_node + 3u + countOneBits(om & ((1u << oct) - 1u)));
      } else {
        let rlo = cur_mlo & ~oct_half_mask(om & 15u);
        let rhi = cur_mhi & ~oct_half_mask((om >> 4u) & 15u);
        kid = tree_at(cur_node + 3u + countOneBits(om & 255u) + rank64(rlo, rhi, bit));
      }
    } else {
      kid = tree_at(cur_node + 3u);
    }
  }
  return kid;
}

// Pick the first face crossed, preferring x then y on ties. Keep the axis
// as a mask so neither walk needs to index the cell coordinates dynamically.
struct BrickExit {
  t: f32,
  axis: vec3<bool>,
  next: i32,
  limit: i32,
  changed: u32,
}
fn brick_exit(tv: vec3f, c: vec3i, next: vec3i, top: vec3i) -> BrickExit {
  let y = tv.y < tv.x;
  let xy = select(tv.x, tv.y, y);
  let z = tv.z < xy;
  let old = select(select(c.x, c.y, y), c.z, z);
  let nw = select(select(next.x, next.y, y), next.z, z);
  let limit = select(select(top.x, top.y, y), top.z, z);
  return BrickExit(select(xy, tv.z, z), vec3<bool>(!y & !z, y & !z, z), nw, limit, u32(old ^ nw));
}

// Each lane owns one column beside its scene stack. The solid and clear
// walks use it in turn, saving a parent only when descending from it.
// Where the formula interpreter needs that space, keep the path private.
var<private> f_lane: u32 = 0u;
var<workgroup> brick_nodes: array<u32, select(1u, GROUP_SIZE * BRICK_DEPTH, STACK_SHARED)>;

// One instance: step through its tree of 4 x 4 x 4 blocks, front to back,
// from where the slice starts to where it ends.
fn instance(ii: u32, d: vec3f) {
  let I = &insts[ii];
//CACHE:   if ground_reuse && I.lo.w == 0.0 { return; }
  // The ray in the body's grid units, direction and eye: as pairs at rest,
  // in singles alone in a moving picture's passes (\`FAST_F32\`), whose boxes
  // are then met only to the rounding of large numbers.
  var dg: vec3f;
  var og: vec3f;
  var dx: vec2f;
  var dy: vec2f;
  var dz: vec2f;
  var og_lo: vec3f;
  if FAST_F32 {
    dg = vec3f(dot(I.m0.xyz, d), dot(I.m1.xyz, d), dot(I.m2.xyz, d));
    og = vec3f(I.m0.w, I.m1.w, I.m2.w);
    if (!EYE_RAY || cam.eye.w > 0.0) && any(ray_from != vec3f(0.0)) {
      og += vec3f(dot(I.m0.xyz, ray_from), dot(I.m1.xyz, ray_from), dot(I.m2.xyz, ray_from));
    }
  } else {
    // First the bounds in singles, padded past anything their rounding
    // could move them (the eye 71 m off, a ray along a face): a ray they
    // miss, the pairs below miss too, and costs none of their work.
    let dg_f = vec3f(dot(I.m0.xyz, d), dot(I.m1.xyz, d), dot(I.m2.xyz, d));
    var og_f = vec3f(I.m0.w, I.m1.w, I.m2.w);
    let m_l1 = vec3f(dot(abs(I.m0.xyz), vec3f(1.0)), dot(abs(I.m1.xyz), vec3f(1.0)), dot(abs(I.m2.xyz), vec3f(1.0)));
    var from_pad = vec3f(0.0);
    if (!EYE_RAY || cam.eye.w > 0.0) && any(ray_from != vec3f(0.0)) {
      og_f += vec3f(dot(I.m0.xyz, ray_from), dot(I.m1.xyz, ray_from), dot(I.m2.xyz, ray_from));
      from_pad = 1e-5 * m_l1 * (abs(ray_from.x) + abs(ray_from.y) + abs(ray_from.z));
    }
    let pad_base = vec3f(1e-4) * (abs(og_f) + I.n.xyz + vec3f(1.0)) + from_pad;
    // (Along an axis the ray all but runs beside, its bounds say nothing of
    // when it comes in: only whether it is between them, below.)
    let np = abs(dg_f) > 1e-4 * m_l1;
    let inv_f = select(vec3f(1.0), vec3f(1.0) / dg_f, np);
    let ta_f = (-pad_base - og_f) * inv_f;
    let tb_f = (I.n.xyz + pad_base - og_f) * inv_f;
    let lo_f = select(vec3f(-1e30), min(ta_f, tb_f), np);
    let hi_f = select(vec3f(1e30), max(ta_f, tb_f), np);
    let t0_f = max(max(max(max(lo_f.x, lo_f.y), lo_f.z), 0.0), max(slice_from, clip_t)) * 0.999;
    let t1_f = min(min(hi_f.x, hi_f.y), hi_f.z) * 1.001;
    if !(t1_f > t0_f) || t0_f >= best {
      return;
    }
    let t_bound = max(min(t1_f, best), 0.0);
    let pad_p = pad_base + 2e-4 * m_l1 * t_bound;
    if any(!np & ((og_f < -pad_p) | (og_f > I.n.xyz + pad_p))) {
      return;
    }
    zero = bitcast<u32>(I.anchor.w);
    // (The eye, and from it to where this ray starts.)
    var ex = vec2f(I.m0.w, I.s0.w);
    var ey = vec2f(I.m1.w, I.s1.w);
    var ez = vec2f(I.m2.w, I.s2.w);
    let dir = map_ray(ii, d);
    dx = dir[0];
    dy = dir[1];
    dz = dir[2];
    if (!EYE_RAY || cam.eye.w > 0.0) && any(ray_from != vec3f(0.0)) {
      let offset = map_ray(ii, ray_from);
      ex = pair_add(ex, offset[0]);
      ey = pair_add(ey, offset[1]);
      ez = pair_add(ez, offset[2]);
    }
    dg = vec3f(dx.x, dy.x, dz.x);
    dg_lo = vec3f(dx.y, dy.y, dz.y);
    og = vec3f(ex.x, ey.x, ez.x);
    og_lo = vec3f(ex.y, ey.y, ez.y);
  }
  let inv = safe_inv(dg);
  let ta = -og * inv;
  let tb = (I.n.xyz - og) * inv;
  let lo = min(ta, tb);
  let hi = max(ta, tb);
  // (From where this slice starts, if the body was come into before it.)
  let came_in = max(max(max(lo.x, lo.y), lo.z), 0.0);
  let t0 = max(max(came_in, slice_from), clip_t);
  let t1 = min(min(hi.x, hi.y), hi.z);
  // (Distances from a far eye are only good to their seventh digit: a ray
  // that by them just misses the bounds is walked all the same, and the
  // boxes' own tests, which are exact, say what it meets.)
  if !(t1 * 1.000001 > t0) || t0 >= best {
    return;
  }
  if CAN_CAP {
    // (Cut inside the body's bounds: the first box met says whether the cut
    // is in its material.)
    cap_pending = capping && clip_t > came_in;
  }
  entered_insts += u32(came_in >= slice_from);
  // The point the walk starts from: t0 along the ray, to its last digit.
  var o1: vec3f;
  if FAST_F32 {
    o1 = og + dg * t0;
  } else {
    let px = pair_add(vec2f(og.x, og_lo.x), pair_times(dx, t0));
    let py = pair_add(vec2f(og.y, og_lo.y), pair_times(dy, t0));
    let pz = pair_add(vec2f(og.z, og_lo.z), pair_times(dz, t0));
    o1 = vec3f(px.x, py.x, pz.x);
    o1_lo = vec3f(px.y, py.y, pz.y);
  }
  let forward = dg >= vec3f(0.0);
  let top = vec3i(I.n.xyz);
  var lvl = I.depth - 1u;
  var ns: array<u32, BRICK_DEPTH>;
  var cur_word = I.root;
  var cur_mlo = tree_at(cur_word & 0x3fffffffu);
  var cur_mhi = tree_at((cur_word & 0x3fffffffu) + 1u);
  var t = 0.0;
  var c = clamp(vec3i(floor(o1)), vec3i(0), top - 1) & vec3i(~((1 << (2u * lvl)) - 1));
  // Gather occupied slots before decoding them, then leaves before solving
  // them. Rays can reach each stage together after different numbers of
  // empty slots or descents. A zero size starts a block without advancing.
  var guard = 0u;
  var bmin = vec3i(0);
  var bsz = vec3i(0);
  loop {
    var kid: u32;
    loop {
      var bit: u32;
      loop {
        if bsz.x != 0 {
          let sh = 2u * lvl;
          // On to whatever lies past this box or empty slot.
          let far = vec3f(bmin) + select(vec3f(0.0), vec3f(bsz), forward);
          let tv = (far - o1) * inv;
          let face = brick_exit(tv, c, bmin + select(vec3i(-1), bsz, forward), top);
          let te = face.t;
          if ((!CAN_CAP || !cap_pending) && t0 + te >= best) || te >= t1 - t0 {
            return;
          }
          if t0 + te >= slice_to {
            cut++; // the rest of this body is a later slice's
            return;
          }
          t = max(t, te);
          if u32(face.next) >= u32(face.limit) {
            return;
          }
          // Two bits per axis select the slot. Only a change above those
          // bits leaves this block and needs the common ancestor.
          if (face.changed >> (sh + 2u)) != 0u {
            lvl = firstLeadingBit(face.changed) >> 1u;
            if STACK_SHARED {
              cur_word = brick_nodes[lvl * GROUP_SIZE + f_lane];
            } else {
              cur_word = ns[lvl];
            }
            let next_node = cur_word & 0x3fffffffu;
            cur_mlo = tree_at(next_node);
            cur_mhi = tree_at(next_node + 1u);
          }
          if bsz.x != (1 << sh) {
            // A box wider than a slot: the ray may leave it from another
            // slot than the one it was found in.
            c = clamp(vec3i(floor(o1 + dg * t)), bmin, bmin + bsz - 1);
          }
          c = select(c, vec3i(face.next), face.axis);
          c = c & vec3i(~((1 << (2u * lvl)) - 1));
        }
        if guard >= MAXSTEPS {
          steps += 1u << 20u; // ran out of steps: counted, shown as a miss
          return;
        }
        guard++;
        steps++;
        if !spend(1u) {
          return; // out of work: the ray is drawn again with more
        }
        let sh = 2u * lvl;
        let s = (vec3u(c) >> vec3u(sh)) & vec3u(3u);
        bit = s.x | (s.y << 2u) | (s.z << 4u);
        let held = (((select(cur_mhi, cur_mlo, bit < 32u)) >> (bit & 31u)) & 1u) != 0u;
        bmin = c;
        bsz = vec3i(1 << sh);
        if held {
          break;
        }
      }
      kid = brick_child(cur_word, cur_mlo, cur_mhi, bit);
      if (kid & 0x80000000u) == 0u {
        break;
      }
      // A smaller block: go in where the ray now is.
      if STACK_SHARED {
        brick_nodes[lvl * GROUP_SIZE + f_lane] = cur_word;
      } else {
        ns[lvl] = cur_word;
      }
      lvl -= 1u;
      cur_word = kid & 0x7fffffffu;
      let next_node = cur_word & 0x3fffffffu;
      cur_mlo = tree_at(next_node);
      cur_mhi = tree_at(next_node + 1u);
      let p = vec3i(floor(o1 + dg * t));
      c = clamp(p, c, c + bsz - 1) & vec3i(~((1 << (2u * lvl)) - 1));
      bsz = vec3i(0);
    }
    bsz = vec3i(1 << ((kid >> 28u) & 7u));
    bmin = c & ~(bsz - vec3i(1));
    if try_box(ii, kid, bmin, o1, t0, came_in, dg, inv, d) {
      return; // boxes come front to back: the first hit is the nearest
    }
    if halt != 0u {
      return; // (the box not paid for: the walk stops at it)
    }
  }
}

// (//E: the frame's own entry point; a program with another leaves it out.)
//E: @compute @workgroup_size(8, 8)
//E: fn main(@builtin(global_invocation_id) gid: vec3u) {
//E:   if gid.x >= cam.width || gid.y >= cam.height {
//E:     return;
//E:   }
//E:   let i = gid.y * cam.width + gid.x;
//E:   let px = (2.0 * (f32(gid.x) + 0.5) / f32(cam.width) - 1.0) * cam.aspect * cam.scale;
//E:   let py = (1.0 - 2.0 * (f32(gid.y) + 0.5) / f32(cam.height)) * cam.scale;
//E:   let dd = cam.fwd.xyz + cam.right.xyz * px + cam.up.xyz * py;
//E:   let d = dd * (1.0 / sqrt(dot(dd, dd)));
//E:   best = 1e30;
//E:   unsure_from = 1e30;
//E:   band_from = 1e30;
//E:   res = Hit(3.4028234663852886e38, 0.0, 0.0, 0.0, -1, -1);
//E: //K:   // (Parts drawn from their formula are marched a group of formulas a
//E: //K:   // pass (shapes.rs \`Moving::groups\`, main.rs): each pass walks every
//E: //K:   // body, marches only its group's boxes, and starts from what the
//E: //K:   // passes before it found: the nearest hit, where a box was left
//E: //K:   // unsure, where a band began. The last one's answer is the ray's.)
//E: //K:   if K_GROUP > 0u {
//E: //K:     let h = hits[i];
//E: //K:     if h.cell >= 0 {
//E: //K:       res = h;
//E: //K:       best = h.t;
//E: //K:     }
//E: //K:     unsure_from = kcarry[i].x;
//E: //K:     band_from = kcarry[i].y;
//E: //K:   }
//E:   // The instances: a small tree of their bounds, the nearer child first
//E:   // (by where the ray comes into each), gone through once a slice. A slice starts where the last ended and
//E:   // is SLICE_GROW times as deep (the first: SLICE cells, from the first
//E:   // bounds the ray comes to). Where at most one body was cut at the end
//E:   // of the last, nothing competes with it until the next bounds start:
//E:   // the slice's depth is counted from there. A hit inside a finished
//E:   // slice is the nearest: every body has been followed that far.
//E:   let eye = cam.eye.xyz;
//E:   let winv = safe_inv(d);
//E:   var stack: array<u32, TREE_STACK>;
//E:   slice_from = 0.0;
//E:   slice_to = 0.0;
//E:   var deep = SLICE * lay.cell;
//E:   for (var slice = 0u; slice < 64u; slice++) {
//E:     cut = 0u;
//E:     var next = 1e30; // the nearest bounds that start beyond this slice
//E:     var sp = 0u;
//E:     var node = 0u;
//E:     // (The whole tree's bounds first; then every node is reached through
//E:     // its parent, which has looked at its bounds.)
//E:     let all = reach(0u, eye, winv);
//E:     var go = all.y * 1.000001 >= all.x && all.x < best && all.y >= slice_from;
//E:     if go && all.x >= slice_to {
//E:       next = all.x;
//E:       go = false;
//E:     }
//E:     while go {
//E:       let nd = tlas_node(node);
//E:       if nd.b == 0xffffffffu {
//E:         instance(nd.a, d);
//E:       } else {
//E:         // Both children: the nearer first, the other kept for later.
//E:         let ra = reach(nd.a, eye, winv);
//E:         let rb = reach(nd.a + 1u, eye, winv);
//E:         var a = ra.y * 1.000001 >= ra.x && ra.x < best && ra.y >= slice_from;
//E:         var b = rb.y * 1.000001 >= rb.x && rb.x < best && rb.y >= slice_from;
//E:         if a && ra.x >= slice_to {
//E:           next = min(next, ra.x);
//E:           a = false;
//E:         }
//E:         if b && rb.x >= slice_to {
//E:           next = min(next, rb.x);
//E:           b = false;
//E:         }
//E:         if a && b {
//E:           let swap = select(rb.x < ra.x || (rb.x == ra.x && d[nd.b & 3u] < 0.0), d[nd.b & 3u] < 0.0, BY_AXIS);
//E:           stack[sp] = nd.a + u32(!swap);
//E:           sp++;
//E:           node = nd.a + u32(swap);
//E:           continue;
//E:         } else if a || b {
//E:           node = nd.a + u32(b);
//E:           continue;
//E:         }
//E:       }
//E:       if sp == 0u {
//E:         break;
//E:       }
//E:       sp--;
//E:       node = stack[sp];
//E:     }
//E:     if best <= slice_to || (cut == 0u && next >= 1e30) {
//E:       break;
//E:     }
//E:     slice_from = slice_to;
//E:     slice_to = select(next, slice_to, cut > 1u) + select(1e30, deep, slice < SLICES);
//E:     deep *= SLICE_GROW;
//E:   }
//E: //K:   changing_normal(d);
//E: //K:   if !K_LAST {
//E: //K:     hits[i] = res;
//E: //K:     kcarry[i] = vec2f(unsure_from, band_from);
//E: //K:     return;
//E: //K:   }
//E:   // (Unsure: a hit's word with UNSURE_HIT; no hit, its instance -2.)
//E:   band_unsure(select(1e30, res.t, res.cell >= 0), false);
//E:   let unsure = unsure_from < 1e30 && (res.cell < 0 || unsure_from <= res.t);
//E:   hits[i] = Hit(res.t, res.nx, res.ny, res.nz, select(res.cell, res.cell | i32(UNSURE_HIT), unsure && res.cell >= 0), select(res.inst, -2, unsure && res.cell < 0));
//E: //S:   stats[i] = vec4u(steps, solves, entered_insts, tnodes);
//E: }
`,
  $e = `// The lit frame: what every pass of it shares. src/bin/lit.rs puts this
// after shader.wgsl (the boxes, their solver and the walk through a body,
// used as they are; that file's own \`main\` is cut off) and before one
// pass's own file. The frame is \`one\`'s sharp frame (the C++ look's light.h, in git, with
// flags mcwsg): each part's own look, clear walls, the lamp's shadow, a
// floor, the same sky and tone curve.
//
// A ray is always the same question, "what is the first surface from
// here", asked of the same boxes. What differs between the passes is who
// asks: every pixel (eye), the pixels whose ray crossed a clear or ghosted
// body's bounds (sheets), and every pixel again for its lamp ray and its
// colour (shade). Boxes marched with a formula are the formula pass's
// (formula_walk.wgsl).
//

struct Lit {
  sun: vec4f,     // towards the lamp; w: its light on a surface facing it
  sky_e: vec4f,   // the sky's light on level ground; w: the floor's height
  centre: vec4f,  // the scene's centre; w: how far out the floor has faded away
  exposure: f32,
  eps: f32,       // how far a lamp ray starts off its surface, mm
  flags: u32,     // \`one\`'s: LOOKS 1, SHADOW 2, GROUND 4, QUICK 256, CLEAR 512 (clear walls and ghosts)
  row: u32,       // pixels in a row of the list's dispatch
  solid: u32,     // where the tree of the solid bodies' bounds starts in \`tlas\` (NONE: there are none)
  clear: u32,     // and the clear and ghosted bodies' (the sheets pass's)
  sample: u32,    // a sum of pictures (shade.wgsl): 0 none, 1 the first, k the k-th
  spare: u32,
  slice: vec4f,   // the cut: xyz the unit normal of the half kept, w the eye's height over it (0: no cut)
}
// What a pixel's ray found: the first solid surface.
struct G {
  t: f32,
  nx: f32,
  ny: f32,
  nz: f32,
  inst: i32,   // -1: nothing
  look: u32,   // which of \`looks\`
  flags: u32,  // 1: the ray crossed a clear or ghosted body's bounds; UNFINISHED; UNSURE
  sun: u32,    // bits 0..7: lamp visibility, 8..15: short-range AO, 16..31: blocker inst + 1
}
// A look as ink holds it, colour already linear.
struct Look {
  base: vec3f,
  metal: f32,
  rough: f32,
  clear: f32,
  spare: vec2f,
}
// The light a look gives of itself, its colour's times: bits 12..24 of its
// seventh number (\`spare.x\`, looks.rs \`Finish\`), in 64ths.
fn glow_of(finish: u32) -> f32 {
  return f32(finish >> 12u) * (1.0 / 64.0);
}
// What the clear walls and ghosts in front of a pixel do to it: the light
// they send towards the eye, how they tint what is behind, and the nearest
// one (a clear wall's or a ghost's: what a pick takes where nothing solid is
// behind).
struct Veil {
  glare: vec3f,
  front_t: f32,
  tint: vec3f,
  front_inst: i32, // -1: no face. Bit 30: the nearest face is unsure. Bit 29: the nearest face leaves material.
}
const VEIL_EXIT: u32 = 0x20000000u;

const SHADOW: u32 = 2u;
const GROUND: u32 = 4u;
const CLEAR: u32 = 512u;
// The sun buffer's low byte holds the lamp result, the next byte holds
// short-range occlusion (ao.wgsl), and the upper 16 bits hold the previous
// shadow blocker instance + 1 (0 = none) for moving-frame reuse (lamp.wgsl).
const LAMP_MASK: u32 = 255u;
const AO_SHIFT: u32 = 8u;
const BLOCKER_SHIFT: u32 = 16u;
const BLOCKER_MAX: u32 = 65535u;

@group(0) @binding(20) var<uniform> lit: Lit;
@group(0) @binding(21) var<storage, read_write> gbuf: array<G>;
// Per placed body (packed in \`tables\` at \`lay.irec\`): x bit 0: clear, bit 1: ghosted; y: its look.
// Looks packed in \`tables\` at \`lay.looks\`.
const GHOSTED: u32 = 2u;

fn irec_at(i: u32) -> vec4u {
  return tables[(lay.irec >> 2u) + i];
}
fn look_at(i: u32) -> Look {
  let b = (lay.looks >> 2u) + 2u * i;
  let p = tables[b];
  let q = tables[b + 1u];
  return Look(bitcast<vec3f>(p.xyz), bitcast<f32>(p.w), bitcast<f32>(q.x), bitcast<f32>(q.y), bitcast<vec2f>(q.zw));
}

// Where a ray starts (\`ray_from\`, from the eye) and whether a box come into
// already in material answers with the way in (\`seam\`: near-real's rule;
// not for a ray inside a clear wall, which would get a face at every box)
// are shader.wgsl's own.

// Which pixels a submission draws, and the work each may do (README,
// "Bounded submissions"): a band of rows (\`listed\` 0: rows y0 to y0 + rows),
// or \`listed\` pixels of \`todo\` from y0 (pixels the round before left).
//
// Every unit of work a submission's rays do is paid for, before it is
// done, out of the submission's \`pool\`: a pass's group of 64 pixels takes
// \`first\` units for each of them when it begins (one ask of the pool for
// the group), a ray that would pass its own climbs a ladder (\`more\`, 0:
// none) a step at a time while the pool lasts, and what the group's rays
// were given and did not use is given back when the last of them is done
// (one more). Refused, the pixel is marked (G.flags UNFINISHED: later
// passes leave it) and put on \`left\` for the next round; past the ladder's
// top it is marked and counted, not drawn. The formula pass's marches are
// paid for out of the same pool (formula_march.wgsl \`changing_pay\`), and the
// paint by its formula's steps (shade.wgsl). So a submission's work is at most the pool and the little
// a pixel does uncounted (draw.rs \`Model::draw\`, lit/mod.rs \`Ladder::most\`),
// whatever the rays. Unbounded (\`first\` all ones) for a program that does
// not bound its submissions.
struct Round {
  y0: u32,
  rows: u32,
  listed: u32,
  first: u32,
  more: vec4u,
  pool: u32,
  shares: u32,  // the pool in this many shares
  spare: vec2u,
}
// \`spare.x\`: the formula walk's parity (bit 0), native-only shade flags
// (\`ROUND_GBUF_READY\`, \`ROUND_DEFER_SHADE\`), and the browser's switches
// (web/src/layout.ts \`ROUND_*\`; never set by the window): a moving picture's eye's
// crossings closed coarser (cross_sampling.wgsl \`cross_fast\`), and, moving
// and at rest alike, the clear walls in one layer (sheets.wgsl \`one_layer\`).
// \`spare.y\`: LOD.
const ROUND_GBUF_READY: u32 = 0x10000000u;
const ROUND_DEFER_SHADE: u32 = 0x20000000u;
const ROUND_FAST_CROSS: u32 = 0x40000000u;
const ROUND_ONE_LAYER: u32 = 0x80000000u;
@group(0) @binding(40) var<uniform> round: Round;
@group(0) @binding(41) var<storage, read> todo: array<u32>;
// [0]: pixels left for the next round; [1]: the most work one ray did;
// [2]: the work done, in sixteens; [3]: pixels not drawn (past the
// ladder's top); [4]: shade deferred (1 when ROUND_DEFER_SHADE skipped shade); [5..9): steps given, a step of
// the ladder each; [9]: the tiles the eye's pass listed for the clear walls'
// (eye.wgsl, down from the end of the buffer); [10]: groups the pool refused (counted
// where asked, but [0] and [3]); [11]: pixels whose eye's ray has an
// unsure answer, [12]: lamp rays taken as stopped on an unsure answer
// (shapes.rs \`changing_cross\`); [13] pixels left to the next round not for
// want of work (shader.wgsl DEFER, the formula pass's \`leave_for_later\`, of
// those in [0]); [14] pieces of boxes the formula pass's quick march left to
// its proving march; [15]: painted pixels a shade without paint left to
// \`shade_paint\` (shade.wgsl \`//Y:\`, a browser's alone: from [80], as its
// \`left\` holds no pixel for a later round); [16..80): the pool given out, in 64
// shares (a group draws on the share its number hashes to: a million rays
// adding to one word wait for each other); then from [80] the pixels left.
@group(0) @binding(42) var<storage, read_write> left: array<atomic<u32>>;
// A measurement (frame.rs \`counting\`, src/bin/profile): a pass's rays and
// their work added up at \`b\` (0 the eye's, 16 the clear walls', 32 the
// lamp's): rays, steps through trees, boxes solved, bodies entered, (none),
// solves of 2 to 4 surfaces and of 5 or more, rays that ran out of work,
// and the most steps and solves one invocation took.
const UNFINISHED: u32 = 4u;
const UNSURE: u32 = 8u;   // (a G's flag: its hit is an unsure answer: shapes.rs \`changing_cross\`)
const SHARES: u32 = 64u;
const LEFT_AT: u32 = 16u + SHARES;
const PAINTED: u32 = 15u;
var<private> spent_before: u32;  // (counted work: where this ray's began)
// The group's: the share of the pool it draws on, whether its rays' first
// units were given, what its rays give back, and how many are done.
var<workgroup> g_share: u32;
var<workgroup> g_given: u32;
var<workgroup> g_back: atomic<u32>;
var<workgroup> g_done: atomic<u32>;
var<private> began: bool;

// \`n\` units from the group's share of the pool, or false and nothing taken.
fn take(n: u32) -> bool {
  let at = g_share;
  if atomicAdd(&left[at], n) + n > round.pool / max(round.shares, 1u) {
    atomicSub(&left[at], n);
    return false;
  }
  return true;
}

// A pass's group begins, every thread of it before any leaves: one of them
// asks the pool for every thread's first units.
var<private> f_spill_tid: u32 = 0u;
fn begin_group(index: u32, group: u32) {
  f_lane = index;
  if !BOUNDED {
    return;
  }
  if index == 0u {
    g_share = 16u + ((group * 2654435761u) >> 26u) % max(round.shares, 1u);
    g_given = u32(round.first == 0xffffffffu || take(GROUP_SIZE * round.first));
    atomicStore(&g_back, 0u);
    atomicStore(&g_done, 0u);
    if g_given == 0u && lit.spare != 0u {
      atomicAdd(&left[10], 1u);
    }
  }
  workgroupBarrier();
  began = false;
}

// A thread of the group done, every one of them once: what it was given
// and did not use (all its first units, where it did no counted work) is
// added up, and the last thread done gives the group's back to the pool.
// (No barrier: threads done early leave the GPU to others.)
fn end_group() {
  if !BOUNDED {
    return;
  }
  var back = select(0u, round.first, g_given != 0u);
  if began {
    back = select(0u, budget - spent, budget >= spent);
  }
  atomicAdd(&g_back, back);
  if atomicAdd(&g_done, 1u) == GROUP_SIZE - 1u && round.first != 0xffffffffu {
    let all = atomicLoad(&g_back);
    if all > 0u {
      atomicSub(&left[g_share], all);
    }
  }
}

// The pixel thread \`gid\` draws this round, or none (x beyond the picture).
// A list's 64 a group are taken in turn: neighbours in the list are
// neighbours on the screen, mostly.
fn pixel_of(gid: vec3u) -> vec2u {
  if !BOUNDED || round.listed == 0u {
    let y = gid.y + round.y0;
    if gid.x >= cam.width || gid.y >= round.rows || y >= cam.height {
      return vec2u(0xffffffffu, 0u);
    }
    return vec2u(gid.x, y);
  }
  let k = (gid.x >> 3u) * 64u + gid.y * 8u + (gid.x & 7u);
  if k >= round.listed {
    return vec2u(0xffffffffu, 0u);
  }
  // (Bit 31: what a pixel carries to this round: lit/formula_walk.wgsl.)
  let p = todo[round.y0 + k] & 0x7fffffffu;
  return vec2u(p % cam.width, p / cam.width);
}

// The most a pixel's rays may do on step \`t\` of the ladder.
fn budget_at(t: u32) -> u32 {
  if t == 0u {
    return round.first;
  }
  return round.more[t - 1u];
}

// A ray's work in this pass begun: nothing done, its first units to do,
// if its group was given them (else it asks for them, at its first step).
fn begin_work() {
  halt = 0u;
  if !BOUNDED {
    return;
  }
  if began && round.first != 0xffffffffu {
    let rem = select(0u, budget - spent, budget >= spent);
    if rem > 0u {
      atomicAdd(&g_back, rem);
    }
  }
  spent = 0u;
  tier = 0u;
  spent_before = 0u;
  budget = select(select(0u, round.first, !began && g_given != 0u), 0xffffffffu, round.first == 0xffffffffu);
  began = true;
}

// The ladder has a step above step \`t\`.
fn has_more(t: u32) -> bool {
  return t < 4u && round.more[t] > budget_at(t);
}

// Past its budget: its first units (where its group was not given them)
// or the next step of the ladder, if the pool has it.
fn promote() -> bool {
  var level = budget_at(tier);
  var up = 0u;
  if budget >= level {
    if !has_more(tier) {
      return false;
    }
    level = round.more[tier];
    up = 1u;
  }
  if !take(level - budget) {
    return false;
  }
  if lit.spare != 0u {
    atomicAdd(&left[5u + min(tier, 3u)], 1u);
  }
  tier += up;
  budget = level;
  return true;
}

// Count the ray's work where asked. The formula march reports each piece
// to its box's answer buffer and leaves the pixel itself to the settle pass.
fn count_work() {
  if lit.spare != 0u {
    atomicMax(&left[1], spent);
    atomicAdd(&left[2], (spent - spent_before + 15u) >> 4u);
  }
}

// Mark pixel \`i\` unfinished and queue it for a later round (or tally it if past the ladder's top).
fn leave_pixel(i: u32) {
  gbuf[i].flags |= UNFINISHED;
  if halt == DEFER {
    // (Left by the quick march: the next round's proving march draws it.)
    atomicAdd(&left[13], 1u);
    let k = atomicAdd(&left[0], 1u);
    atomicStore(&left[LEFT_AT + k], i);
  } else if BOUNDED {
    if !has_more(tier) {
      atomicAdd(&left[3], 1u);
    } else {
      let k = atomicAdd(&left[0], 1u);
      atomicStore(&left[LEFT_AT + k], i);
    }
  }
}

// The ray's work done. A ray that ran out is marked and put on the next
// round's list, or only counted if it is past the ladder's top.
fn end_work(i: u32) {
  if BOUNDED {
    count_work();
  }
  if ran_out() {
    // The composite also needs this when paint ran out and left image[i]
    // unwritten. A later round traces the pixel afresh.
    leave_pixel(i);
  }
}

// eye.w is zero for a pinhole, or the distance to the plane whose scale
// stays fixed in parallel projection. Keep hit distances relative to each
// pixel's origin, and instance transforms relative to the shared camera.
var<private> pixel_origin: vec3f;

fn pixel_dir(p: vec2u) -> vec3f {
  let px = (2.0 * (f32(p.x) + 0.5) / f32(cam.width) - 1.0) * cam.aspect * cam.scale;
  let py = (1.0 - 2.0 * (f32(p.y) + 0.5) / f32(cam.height)) * cam.scale;
  if cam.eye.w > 0.0 {
    // The jitter and tile centre in fwd move the origin, never the direction.
    let x = px + dot(cam.fwd.xyz, cam.right.xyz);
    let y = py + dot(cam.fwd.xyz, cam.up.xyz);
    pixel_origin = (cam.right.xyz * x + cam.up.xyz * y) * cam.eye.w;
    return normalize(cross(cam.up.xyz, cam.right.xyz));
  }
  let dd = cam.fwd.xyz + cam.right.xyz * px + cam.up.xyz * py;
  return dd * (1.0 / sqrt(dot(dd, dd)));
}

fn no_hit() -> Hit {
  return Hit(3.4028234663852886e38, 0.0, 0.0, 0.0, -1, -1);
}

// The placed bodies of one kind whose bounds a ray meets, one at a time,
// nearer first (shader.wgsl's own loop over the scene's tree, here over the
// tree that starts at \`root\`: the solid bodies' or the clear ones'. A ray
// meets one kind, never both: light passes clear walls, and the eye's ray
// notes them apart). \`leaves_from\` starts it (a root of NONE: a tree with
// nothing in it, which the walk leaves at once); \`next_leaf\` gives the next
// placed body whose bounds overlap the ray (from \`o\`, the same each call)
// from \`near\` to \`reach\`, or -1, and where that overlap begins in \`leaf_t\`.
// (Of the ray's direction a walk keeps one over it, \`inv\`, whose signs are
// its own.)
// A child's bounds are met with its parent, and the walk goes on into the
// nearer with it in hand, neither read nor met again; the farther is kept
// (\`stack\`: its index alone) and read and met again once popped, which is
// cheaper than carrying where the ray comes into it (a stack of pairs cost
// Apple's M4 a third of a millisecond in the eye's pass). \`node\`: where a walk
// stopped (past its budget, or the root not yet begun) goes on, read and
// met again.
struct Leaves {
  inv: vec3f,
  sp: u32,
  node: u32,
  stack: array<u32, TREE_STACK>,
}
var<private> leaf_t: f32;
const NONE: u32 = 0xffffffffu;
// The walk's way back up in the group's memory, a column a thread
// (\`STACK_SHARED\`: where the formulas' registers leave room). A thread's
// own array, indexed as it runs, is kept in device
// memory on Apple's M4, and the walk's every push and pop went there.
var<workgroup> g_stack: array<u32, STACK_WORDS>;
fn stack_push(w: ptr<function, Leaves>, v: u32) {
  if STACK_SHARED {
    g_stack[(*w).sp * GROUP_SIZE + (f_lane & (GROUP_SIZE - 1u))] = v;
  } else {
    (*w).stack[(*w).sp] = v;
  }
  (*w).sp++;
}
fn stack_pop(w: ptr<function, Leaves>) -> u32 {
  (*w).sp--;
  if STACK_SHARED {
    return g_stack[(*w).sp * GROUP_SIZE + (f_lane & (GROUP_SIZE - 1u))];
  }
  return (*w).stack[(*w).sp];
}
fn leaves_from(w: ptr<function, Leaves>, root: u32, d: vec3f) {
  (*w).inv = safe_inv(d);
  leaves_again(w, root);
}
// The same walk's ray (its \`inv\` kept) through another tree.
fn leaves_again(w: ptr<function, Leaves>, root: u32) {
  (*w).sp = 0u;
  (*w).node = root;
}
fn box_entry_normal(lo: vec3f, d: vec3f) -> vec3f {
  if lo.x >= lo.y && lo.x >= lo.z {
    return vec3f(select(-1.0, 1.0, d.x < 0.0), 0.0, 0.0);
  }
  if lo.y >= lo.z {
    return vec3f(0.0, select(-1.0, 1.0, d.y < 0.0), 0.0);
  }
  return vec3f(0.0, 0.0, select(-1.0, 1.0, d.z < 0.0));
}
// Where a ray from \`o\` (\`inv\`: one over its direction) comes into a node's
// bounds and leaves them.
fn node_span(o: vec3f, inv: vec3f, nd: TNode) -> vec2f {
  let ta = (nd.lo - o) * inv;
  let tb = (nd.hi - o) * inv;
  let lo = min(ta, tb);
  let hi = max(ta, tb);
  return vec2f(max(max(max(lo.x, lo.y), lo.z), 0.0), min(min(hi.x, hi.y), hi.z));
}
// The same along a walk: a moving picture's (\`FAST_F32\`) in one multiply-add
// a slab, with \`noi\` = -o * inv worked once a walk; a resting one's exactly
// as \`node_span\`.
fn walk_span(o: vec3f, noi: vec3f, inv: vec3f, nd: TNode) -> vec2f {
  if FAST_F32 {
    let ta = fma(nd.lo, inv, noi);
    let tb = fma(nd.hi, inv, noi);
    let lo = min(ta, tb);
    let hi = max(ta, tb);
    return vec2f(max(max(max(lo.x, lo.y), lo.z), 0.0), min(min(hi.x, hi.y), hi.z));
  }
  return node_span(o, inv, nd);
}
// Whether a ray in bounds from s.x to s.y is in them between near and reach
// (allowing for the same far-eye rounding as the body's own bounds test).
fn span_meets(s: vec2f, near: f32, reach: f32) -> bool {
  return s.y >= s.x && s.x < reach && (s.y >= near || s.y * 1.000001 >= near);
}

// (-2: the ray's work is past its budget; asked again after \`more_work\`,
// it goes on where it stopped. -3: sub-pixel hierarchical LOD proxy node hit
// updated \`res\` and tightened \`best\` without descending its subtree.)
fn next_leaf(w: ptr<function, Leaves>, o: vec3f, near: f32, reach: f32, lod_rad: f32) -> i32 {
  if near >= reach {
    return -1;
  }
  // (\`USE_LOD\`: a pass that may be given a proxy's size, frame.rs \`Switches::no_lod\`.)
  let lod = USE_LOD && lod_rad > 0.0 && !capping;
  // (A proxy must not straddle the slice's far side, where one is set.)
  let sliced = USE_LOD && any(lit.slice.xyz != vec3f(0.0));
  // The node in hand (\`idx\`, read into \`nd\`): the ray meets its bounds from
  // \`span.x\` to \`span.y\`. \`held\`: read and met; else to be read (NONE: the
  // nearest kept) and met.
  let inv = (*w).inv;
  let noi = -o * inv;
  var idx = (*w).node;
  (*w).node = NONE;
  var nd: TNode;
  var span = vec2f(0.0);
  var held = false;
  let max_guard = 2u << TREE_STACK;
  for (var guard = 0u; guard < max_guard; guard++) {
    if !held {
      if idx == NONE {
        if (*w).sp == 0u {
          return -1;
        }
        idx = stack_pop(w);
      }
      nd = tlas_node(idx);
      span = walk_span(o, noi, inv, nd);
      if !span_meets(span, near, reach) {
        // (Passed: the ray's reach has since come in front of it.)
        idx = NONE;
        continue;
      }
      held = true;
    }
    if !spend(1u) {
      (*w).node = idx;
      return -2;
    }
    // Hierarchical LOD proxy shortcut (eye rays only): when an entire TLAS subtree
    // (or tiny leaf) projects smaller than \`lod_rad\` radians and does not straddle
    // a slice boundary (\`!capping && tn > near && (slice off || tf <= reach)\`),
    // collapse it into an O(1) prefiltered proxy hit using the dominant representative
    // instance packed in \`nd.b >> 2u\` (0 extra storage buffers, 0 extra VRAM).
    // (Squared: no square root a node.)
    if lod && span.x > near && (!sliced || span.y <= reach) {
      let e = nd.hi - nd.lo;
      let r = span.x * lod_rad;
      if dot(e, e) <= r * r {
        let rep = select(nd.b >> 2u, nd.a, nd.b == NONE);
        let n = box_entry_normal(min((nd.lo - o) * (*w).inv, (nd.hi - o) * (*w).inv), (*w).inv);
        best = span.x;
        // Hit layout: (t, nx, ny, nz, cell, inst); its normal already given.
        res = Hit(span.x, n.x, n.y, n.z, 0, i32(rep));
        win_need_normal = false;
        return -3;
      }
    }
    if nd.b == NONE {
      leaf_t = max(span.x, near);
      return i32(nd.a);
    }
    // (What is wanted of the node in hand taken before its children are
    // read: it is not held beside them.)
    let kids = nd.a;
    let axis = nd.b & 3u;
    let ca = tlas_node(kids);
    let cb = tlas_node(kids + 1u);
    let sa = walk_span(o, noi, inv, ca);
    let sb = walk_span(o, noi, inv, cb);
    let hit_a = span_meets(sa, near, reach);
    let hit_b = span_meets(sb, near, reach);
    var to_b = hit_b;
    if hit_a & hit_b {
      // Only two hits need ordering. A negative ray along the split axis gives B the tie.
      to_b = select(sb.x < sa.x, sb.x <= sa.x, inv[axis] < 0.0);
      stack_push(w, kids + u32(!to_b));
    }
    // Into the nearer child met, in hand: neither read nor met again.
    if hit_a | hit_b {
      idx = kids + u32(to_b);
      span = select(sa, sb, to_b);
      if to_b {
        nd = cb;
      } else {
        nd = ca;
      }
    } else {
      idx = NONE;
      held = false;
    }
  }
  return -1;
}
// The first surface of the bodies of the tree at \`root\` along the ray from
// \`ray_from\` (\`res\`; \`best\` is how far the ray reaches). \`any\`: the first
// hit found ends it.
// Past its budget, the walk asks for more in one place, at the top of its
// loop, and a body it stopped in is walked again from its start (\`redo\`).
// (Each place it is asked, and each call of a walk, is code the compiler
// makes again: asked in three places, the passes were a quarter to twice
// slower where no ray ran out.)
// \`walk_first\`: a body to walk before the tree's (-1: none), for a ray that
// has a guess at its hit (the eye's in a moving picture: reproj_seed.wgsl).
// Hit there, the ray's reach is that hit before the tree is walked, and each
// body in front is left at it; the tree's walk passes the body by.
var<private> walk_first: i32 = -1;
//DEPTH: var<private> walk_limit: f32 = 1e30;
//DEPTH: var<private> walk_accept: f32;
fn walk_scene(d: vec3f, root: u32, any: bool) {
  var w: Leaves;
  leaves_from(&w, root, d);
  walk_scene_with(&w, d, any);
}
// The same, its walk \`w\` begun (\`leaves_from\`) by the caller, which may walk
// it on through another tree after (the eye's: \`clear_bounds_with\`).
fn walk_scene_with(w: ptr<function, Leaves>, d: vec3f, any: bool) {
  let o = cam.eye.xyz + ray_from;
  // Keep lamp/shadow rays (\`any\`) exact so oblique shadows never stretch a proxy footprint.
  let lod_rad = select(bitcast<f32>(round.spare.y), 0.0, any);
  let first = walk_first;
  var redo = first;
  loop {
    if halt != 0u && !more_work() {
      return;
    }
    var ii = redo;
    redo = -1;
    if ii < 0 {
      var reach = best;
//DEPTH:       reach = min(reach, walk_limit);
      ii = next_leaf(w, o, clip_t, reach, lod_rad);
      if ii == -2 {
        continue;
      }
      if ii == -3 {
        if any {
          return;
        }
        continue;
      }
      if ii < 0 {
        return;
      }
      if ii == first {
        continue;
      }
    }
    instance(u32(ii), d);
//DEPTH:     // A skipped body could have clipped a marginal hit and changed the
//DEPTH:     // rest of the walk. Require the first hit to clear the margin. From
//DEPTH:     // then on the same hit bounds both walks, so the trial is over.
//DEPTH:     if walk_limit < 1e30 && res.cell >= 0 {
//DEPTH:       if best + 2.0 * held(best) >= walk_accept { return; }
//DEPTH:       walk_limit = 1e30;
//DEPTH:     }
    if halt != 0u {
      redo = ii;
    } else if any && res.cell >= 0 {
      return;
    }
  }
}
// The ray's work is past its budget: more, if a ticket for it is left;
// else RAN_OUT, and false.
fn more_work() -> bool {
  if !BOUNDED {
    return false;
  }
  // (Once refused, refused: a later ask could be given what another ray
  // just handed back, and a pixel whose walk was cut short taken as whole.)
  if ran_out() || !promote() {
    halt = max(halt, RAN_OUT);
    return false;
  }
  halt = 0u;
  return true;
}
// How far along a ray from the eye the nearest clear body's bounds begin
// (1e30: it meets none). When \`stop_first\` is true, returns on the first
// clear body overlapping \`kept\` (only whether any clear body lies before
// the solid hit is needed).
// Along the ray of walk \`w\` (its \`inv\` alone kept: the stack and node are
// begun again here).
// The root's bounds are met first, before the stack is touched: most of a
// picture's rays pass every clear body by (or meet one alone), and are done
// in a few multiplies.
fn clear_bounds_with(w: ptr<function, Leaves>, kept: vec2f, stop_first: bool) -> f32 {
  if lit.clear == NONE || !(kept.x < kept.y) || (lit.flags & CLEAR) == 0u {
    return 1e30;
  }
  if halt != 0u && !more_work() {
    return 1e30;
  }
  let o = cam.eye.xyz + pixel_origin;
  let root = tlas_node(lit.clear);
  let rs = node_span(o, (*w).inv, root);
  if !span_meets(rs, kept.x, kept.y) {
    return 1e30;
  }
  if root.b == NONE {
    return max(rs.x, kept.x);
  }
  leaves_again(w, lit.clear);
  var near = 1e30;
  loop {
    if halt != 0u && !more_work() {
      break;
    }
    let k = next_leaf(w, o, kept.x, min(near, kept.y), 0.0);
    if k == -2 {
      continue;
    }
    if k < 0 {
      break;
    }
    near = leaf_t;
    if stop_first {
      break;
    }
  }
  return near;
}

// The look of the box just hit (\`res\`): its body's.
fn look_of_hit() -> u32 {
  return irec_at(u32(res.inst)).y;
}

// How far along a pixel's ray the floor is, or 1e30.
fn floor_t(d: vec3f) -> f32 {
  if (lit.flags & GROUND) != 0u && d.z < 0.0 {
    let t = (lit.sky_e.w - cam.eye.z - pixel_origin.z) / d.z;
    if t > 0.0 {
      return t;
    }
  }
  return 1e30;
}

// An sRGB colour as light.
fn linear(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}

// The sky a surface sees (never the camera): brightest overhead, a band of
// haze at the horizon, the floor's own bounce below.
// x to the fifth (Schlick's Fresnel) in three multiplies, not a pow's log and exp.
fn pow5(x: f32) -> f32 {
  let x2 = x * x;
  return x2 * x2 * x;
}
fn sky(d: vec3f) -> vec3f {
  if d.z < 0.0 {
    return vec3f(0.30) * select(0.6, 1.0, (lit.flags & GROUND) != 0u);
  }
  let h = pow(1.0 - d.z, 4.0);
  return vec3f(0.68, 0.75, 0.88) * (1.0 - h) + vec3f(1.05, 1.0, 0.95) * h;
}

// The surface a pixel shows, as the colours see it: the first solid surface
// or the floor where that is nearer; \`n\` faces the eye.
struct Seen {
  hit: bool,
  ground: bool,
  t: f32,
  n: vec3f,
}
// What single precision holds a point at distance t from the eye to: four
// of its steps there (each at most 2^-23 of t). A ray set off from a
// surface at t is moved this much more past a clear face, and twice this
// much more off a lit surface, or rounding can put it back on the near
// side: at 71 m a step is 0.008 mm, and the 0.001 mm on and the 0.0004 mm
// off (the small model's \`eps\`) were lost in it (tests/lit.rs, "far, 71 m"
// and "plates, 71 m": 113 tints of 125, and 2,340 lamp answers of 29,519,
// wrong without it). Close up it is nothing: 0.0001 mm at 100 mm.
fn held(t: f32) -> f32 {
  return 4.8e-7 * abs(t);
}
fn seen(g: G, d: vec3f) -> Seen {
  var s = Seen(g.inst >= 0, false, g.t, vec3f(0.0, 0.0, 1.0));
  let tg = floor_t(d);
  if tg < 1e30 && tg < select(3.4028234663852886e38, g.t, s.hit) {
    s = Seen(true, true, tg, vec3f(0.0, 0.0, 1.0));
  } else if s.hit {
    let n = vec3f(g.nx, g.ny, g.nz);
    s.n = select(n, -n, dot(n, d) > 0.0);
  }
  return s;
}
// How far the floor has faded into the backdrop at a point \`p\` from the eye
// (1: wholly, and what lights it no longer shows).
fn faded(p: vec3f) -> f32 {
  let q = cam.eye.xyz + p - lit.centre.xyz;
  let f = min(1.0, sqrt(q.x * q.x + q.y * q.y) / lit.centre.w);
  return f * f * (3.0 - 2.0 * f);
}

// The cut (lib.rs \`SlicePlane\`): what of a ray from \`o\` (from the eye, mm)
// along \`d\` is in the half kept: from x to y along it (x > y: none of it).
// (0, 1e30) where nothing is cut. The ray's height over the plane is
// worked out from the eye (\`slice.w\`, in double on the CPU): at 10 m from
// the plane's point it is still good to a single's last digit.
fn slice_span(o: vec3f, d: vec3f) -> vec2f {
  let n = lit.slice.xyz;
  if all(n == vec3f(0.0)) {
    return vec2f(0.0, 1e30);
  }
  let h0 = dot(o, n) + lit.slice.w;
  let dn = dot(d, n);
  if h0 >= 0.0 {
    return vec2f(0.0, select(1e30, min(-h0 / dn, 1e30), dn < 0.0));
  }
  if dn <= 0.0 {
    return vec2f(1e30, -1.0);
  }
  return vec2f(min(-h0 / dn, 1e30), 1e30);
}
// A walk of a ray from \`o\` along \`d\` cut to the half kept (shader.wgsl
// \`clip_t\`): where it begins is set, and where it ends returned (for
// \`best\`; below zero: nothing of it kept). \`caps\`: a ray that comes into
// the half kept inside a body's material has its hit there, on the cut.
// The eye and occlusion rays see caps. Lamp and clear wall rays are only
// clipped: a lamp ray off a cut face that heads into the half kept goes
// through the solid's own material, and is stopped by it as it should be.
fn slice_walk(o: vec3f, d: vec3f, caps: bool) -> f32 {
  let s = slice_span(o, d);
  clip_t = min(s.x, 1e30);
  capping = caps && s.x > 0.0 && s.x < 1e30;
  cap_n = -lit.slice.xyz;
  return s.y;
}
`,
  xs = `// Pass 1, every pixel: the first solid surface along its ray. Clear and
// ghosted bodies are not met, only their bounds: a pixel whose ray crossed
// them is marked for the pass that follows it through (sheets.wgsl). A ray
// that runs out of its round's work is marked unfinished and left for a
// round with more (common.wgsl \`Round\`).
//
// Where parts are drawn from their formula in passes of their own (\`//Q:\`,
// formula_walk.wgsl), a ray that comes to such a box waits for its march;
// \`eye_again\` walks the pixels a march put back, from where they were.
// (\`//N:\`: the lines for a walk that does not. \`//P:\`: with a moving picture's
// body guesses from the picture before, lit/pre.rs.)

//P: // The bodies to walk first (reproj_seed.wgsl; active where \`cam.right.w\` is set).
//P: @group(0) @binding(32) var seeds: texture_2d<u32>;

// The clear walls' pass draws a set of rows a tile of 8 x 8 pixels a group,
// and only the tiles with a marked pixel in them (sheets.wgsl \`sheets_tiled\`):
// a group of this pass is such a tile. The first of its threads whose ray
// crossed a clear or ghosted body's bounds before what is behind lists the
// tile (\`g_tile\`: listed), counted at left[9] and put down from the end of
// \`left\`, clear of the pixels left for the next round (lit/mod.rs \`left_words\`).
var<workgroup> g_tile: atomic<u32>;
var<private> eye_clear: bool = false;

@compute @workgroup_size(8, 8)
fn eye(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
  if lane == 0u {
    atomicStore(&g_tile, 0u);
  }
  begin_group(lane, wg.x + 65536u * wg.y);
  if !BOUNDED {
    // (Every thread starts after that store: \`begin_group\` waits for it only where work is bounded.)
    workgroupBarrier();
  }
  eye_pixel(id);
  if eye_clear && (!BOUNDED || round.listed == 0u) && atomicExchange(&g_tile, 1u) == 0u {
    let k = atomicAdd(&left[9], 1u);
    if LEFT_AT + cam.width * cam.height + k < arrayLength(&left) {
      atomicStore(&left[arrayLength(&left) - 1u - k], wg.x | (wg.y << 16u));
    }
  }
  end_group();
}
fn eye_pixel(id: vec3u) {
  let px = pixel_of(id);
  if px.x == 0xffffffffu {
    return;
  }
  let i = px.y * cam.width + px.x;
//Q:   fslot = slot_of(id);
//Q:   if !BOUNDED {
//Q:     eye_ray(i, px, false, false);
//Q:     return;
//Q:   }
//Q:   var again = false;
//Q:   if carry_in(fslot) {
//Q:     if (fjob_flags(fslot) & F_EYE_DONE) != 0u {
//Q:       // (Its eye's answer stands from the round before; the lamp's waits.)
//Q:       gbuf[i].flags &= ~UNFINISHED;
//Q:       return;
//Q:     }
//Q:     again = true;
//Q:   }
//Q:   eye_ray(i, px, again, false);
//N:   eye_ray(i, px, false, false);
}
//Q: // A later round: the pixels the formula's march put back.
//Q: @compute @workgroup_size(64)
//Q: fn eye_again(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {
//Q:   begin_group(lane, wg.x + nw.x * wg.y);
//Q:   let slot = walk_slot(gid.x + 64u * nw.x * gid.y);
//Q:   if slot != 0xffffffffu {
//Q:     fslot = slot;
//Q:     let i = pixel_at(slot);
//Q:     eye_ray(i, vec2u(i % cam.width, i / cam.width), true, true);
//Q:   }
//Q:   end_group();
//Q: }
fn eye_ray(i: u32, px: vec2u, again: bool, later: bool) {
  let d = pixel_dir(px);
  begin_work();
  ray_from = pixel_origin;
  seam = true;
  // (Cut: from where the ray comes into the half kept, a hit on the cut
  // where that is in a body's material; to where it leaves it.)
  let kept = slice_walk(ray_from, d, true);
  best = kept;
  unsure_from = 1e30;
  band_from = 1e30;
  defer_from = 1e30;
  res = no_hit();
  win_need_normal = false;
  var seed = 1e30;
//Q:   park_begin(again, later);
//Q:   if again {
//Q:     // (What this pass does uncounted, paid for in a round after the first.)
//Q:     while !spend(16u) && more_work() {
//Q:     }
//Q:     let g = gbuf[i];
//Q:     if g.inst >= 0 {
//Q:       seed = g.t;
//Q:       best = seed;
//Q:     }
//Q:   }
//P:   // (A moving picture's guess, reproj_seed.wgsl: the body walked first.)
//P:   walk_first = -1;
//P:   if cam.right.w != 0.0 && !again && !capping {
//P:     let raw = textureLoad(seeds, vec2i(px), 0).x;
//P:     walk_first = select(i32(raw), i32(raw & 0xffffu) - 1, cam.right.w == 1.0);
//P:   }
  // (One walk for the solid bodies and, after, the clear ones' bounds: its
  // ray's \`inv\` kept, one walk's state in the pass, not three.)
  var w: Leaves;
  leaves_from(&w, lit.solid, d);
//DEPTH:   // A previous sample's depth can prune whole subtrees. Keep the normal
//DEPTH:   // visit order (including ties) and give each body the real best hit.
//DEPTH:   // Allow some room for jitter. If no hit stands clearly in front of
//DEPTH:   // the limit, discard the trial and walk again without it.
//DEPTH:   if lit.sample > 1u && lit.solid != NONE && cam.right.w == 0.0 && all(lit.slice.xyz == vec3f(0.0)) && bitcast<f32>(round.spare.y) == 0.0 {
//DEPTH:     let last = gbuf[i];
//DEPTH:     let root = tlas_node(lit.solid);
//DEPTH:     // The tree uses world singles, the bodies a split eye. Inside 8192 mm
//DEPTH:     // their two half-ulp errors fit within the bounds' 0.001 mm pad.
//DEPTH:     if last.inst >= 0 && last.t > 0.0 && all(max(abs(cam.eye.xyz), max(abs(root.lo), abs(root.hi))) < vec3f(8192.0)) {
//DEPTH:       // A crossing can precede its box by WIN of the span. Allow for
//DEPTH:       // that on both the skipped body and the one the trial finds.
//DEPTH:       let margin = WIN * length(root.hi - root.lo);
//DEPTH:       walk_limit = last.t * 1.02 + margin;
//DEPTH:       walk_accept = last.t * 1.02 - margin;
//DEPTH:     }
//DEPTH:   }
//DEPTH:   loop {
  walk_scene_with(&w, d, false);
//DEPTH:     if walk_limit >= 1e30 { break; }
//DEPTH:     walk_limit = 1e30;
//DEPTH:     best = kept;
//DEPTH:     res = no_hit();
//DEPTH:     win_need_normal = false;
//DEPTH:     leaves_again(&w, lit.solid);
//DEPTH:   }
  // (The hit's normal, put off from each box hit to the one that stands.)
  finish_normal(d);
//P:   walk_first = -1;
//K:   changing_normal(d);
  // (A box left by the quick march with nothing nearer: drawn again.)
  if defer_from < 1e30 && (res.cell < 0 || defer_from <= res.t) && !ran_out() {
    halt = DEFER;
  }
  var hit_t = select(seed, res.t, res.cell >= 0);
  var look = 0u;
  if res.cell >= 0 {
    look = look_of_hit();
  }
  // (As far as the clear walls' pass looks: sheets.wgsl \`far\`. Nothing
  // behind, 1e30: held of 1e20, which leaves it 1e30. A march can only bring
  // the hit nearer, so bounding by the current hit errs on the side of looking.)
  var reach = best;
//Q:   reach = hit_t;
  let behind = min(reach, floor_t(d));
  let clear_far = min(kept, behind + 2e-3 + held(min(behind, 1e20)));
  var near = 1e30;
  // (Where a formula's march waits, every clear body's: the nearest; else
  // only whether one is before.)
  var stop_first = true;
//Q:   stop_first = !(f_n > 0u || f_full);
//Q:   if again {
//Q:     near = fjob_load(fslot).near;
//Q:   } else if !ran_out() {
  near = clear_bounds_with(&w, vec2f(clip_t, clear_far), stop_first);
//Q:   }
  // (Marked for the clear walls' pass, its tile with it: a march can only
  // bring the hit nearer, so a pixel that waits for one is marked no more
  // often than its tile is listed.)
  eye_clear = near < behind + 2e-3 + held(min(behind, 1e20));
//Q:   if (f_n > 0u || f_full) && !ran_out() {
//Q:     // A box of a part drawn from its formula to march first: what the
//Q:     // walk found stands for now, the pixel waits.
//Q:     if res.cell >= 0 || !again {
//Q:       gbuf[i] = G(res.t, res.nx, res.ny, res.nz, res.inst, look, 0u, 0u);
//Q:     }
//Q:     fjob_set_near(fslot, near);
//Q:     park(min(hit_t, kept), 0u);
//Q:     end_work(i);
//Q:     return;
//Q:   }
  var flags = 0u;
  if eye_clear {
    flags |= 1u;
  }
  // (An unsure answer of a part drawn from its formula: marked and counted.)
  band_unsure(hit_t, false);
  if unsure_from < 1e30 && (hit_t >= 1e30 || unsure_from <= hit_t) && !ran_out() {
    flags |= UNSURE;
    atomicAdd(&left[11], 1u);
  }
  end_work(i);
  if ran_out() {
    gbuf[i] = G(1e30, 0.0, 0.0, 1.0, -1, 0u, UNFINISHED, 0u);
    return;
  }
//Q:   if res.cell < 0 && seed < 1e30 {
//Q:     // (The hit a march found in a round before stands.)
//Q:     gbuf[i].flags = flags;
//Q:     return;
//Q:   }
  gbuf[i] = G(res.t, res.nx, res.ny, res.nz, res.inst, look, flags, 0u);
}
`,
  xi = `// Pass 3, the pixels whose ray crossed a clear or ghosted body's bounds
// before whatever it hit: every clear face and every ghost's face on the
// way, laid over what is behind them nearest first. A set of rows is drawn a
// tile of 8 x 8 pixels a group, the tiles the eye's pass found such a pixel
// in (eye.wgsl; \`sheets_tiled\`, plan_sheets.wgsl): the rest of the picture
// starts no thread. A later round's listed pixels are \`sheets\`. At a clear
// face a little light mirrors off (more at a glancing angle; the sky by
// formula, \`one\`'s "quick" setting) and the rest goes on, tinted by its look
// (its paint where a field gives it: \`//K:\`). A clear body that glows (an
// LED's lens: looks.rs \`Finish\`) gives its look's colour times its glow where
// the ray goes into it, as a solid one does where it is seen (shade.wgsl).
// Thin sheets: no bending. A ghost's face (a body shown \`InstanceMode::Ghost\`,
// common.wgsl GHOSTED) is a faint grey-blue film, stronger where it turns away
// from the eye, so its outline reads and what is behind it shows through:
// ghosts behind ghosts, behind clear walls and in front of them each in their
// place, in every look (the plain look's veil holds ghosts alone). Neither
// casts a shadow: the lamp's rays walk the solid bodies only.
//
// A clear body's tree is walked once, front to back, and each of its boxes
// swept once (\`sheet_walk\`): every face in a box is taken from the box's one
// list of crossings, where the first-hit walk (shader.wgsl \`instance\`) would
// start again from the tree's root for each. What a face is stays that
// walk's: the first surface of the body from 0.001 mm past the last one
// (\`one\`'s numbers; more by what single precision holds the face's distance
// to: common.wgsl \`held\`, 0.03 mm at 71 m), so the crossings within that
// stretch are passed, as a walk started there would not see them. A body
// with a box of a part drawn from its formula goes on from there a face a
// walk (\`//X:\`: the march is \`instance\`'s).
//
// The nearest SHEETS_KEEP faces are kept (sixteen, each body walked for
// SHEETS_FACES faces), nearest first, and once all are, nothing as far as the
// farthest is looked for (\`s_far\`). A moving picture's are a resting one's
// (in singles alone: \`FAST_F32\`), so stopping shows no layer of glass that
// moving did not: with four kept and two a body, a competition robot's stacked and
// pocketed polycarbonate changed 5.4% of its clear pixels as the eye stopped,
// some by 184 of 255. A face within 0.002 mm of the last one kept of the same
// body is the same face (a body's faces are found in order along the ray).
//
// A body's faces along a ray alternate, into material and out of it, so a
// face that goes the same way as the one before it in that body is that
// face found again, and is passed. In single precision a surface is known
// to some tens of nanometres across it, which along a ray that meets it at
// a glancing angle is micrometres (at 2.5 degrees, 0.1 micrometres across
// is 2.3 along): the walk goes on 0.001 mm on, still within that, and
// finds the same crossing a few micrometres further, past the 0.002 mm
// that would have made it the same face. One frame of the GB300 counted
// such a face twice in 719 of 20,216 pixels looking down a hole of the
// test model's plate, a Radeon 8060S in 180 (tests/lit.rs, "down").
@group(0) @binding(25) var<storage, read_write> veil: array<Veil>;

// A ghost's film, as light: laid over the picture before its tone curve,
// it is what the curve makes the screen's grey-blue 0.42 0.52 0.68 (shade.wgsl
// \`curve\`, exposure 0.6). And how much of what is behind a face of it covers
// where it faces the eye and where it turns away: a ray crosses a ghost
// twice, in and out, the two the one film's 0.12 and 0.55 the window laid
// over the picture before.
const FILM: vec3f = vec3f(0.19, 0.27, 0.48);
const FACING: f32 = 0.07;
const EDGE: f32 = 0.36;

// Where a face \`t\` from the eye along \`d\` is in its body's millimetres (the
// frame its paint is written in), as shade.wgsl's \`body_point\`.
fn face_point(ii: u32, d: vec3f, t: f32) -> vec3f {
  let I = &insts[ii];
  let og = vec3f((*I).m0.w, (*I).m1.w, (*I).m2.w) + vec3f(dot((*I).m0.xyz, pixel_origin), dot((*I).m1.xyz, pixel_origin), dot((*I).m2.xyz, pixel_origin));
  let dg = vec3f(dot((*I).m0.xyz, d), dot((*I).m1.xyz, d), dot((*I).m2.xyz, d));
  return (*I).lo.xyz + (og + dg * t) * (*I).unit.xyz;
}

// A direction as two numbers and back (the octahedron's fold).
fn fold(n: vec3f) -> vec2f {
  let p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
  let q = (vec2f(1.0) - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
  return select(p, q, n.z < 0.0);
}
fn unfold(p: vec2f) -> vec3f {
  var n = vec3f(p, 1.0 - abs(p.x) - abs(p.y));
  let back = max(-n.z, 0.0);
  n = vec3f(n.xy - back * select(vec2f(-1.0), vec2f(1.0), n.xy >= vec2f(0.0)), n.z);
  return normalize(n);
}

//NX: @compute @workgroup_size(8, 8)
//NX: fn sheets(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
//NX:   begin_group(lane, wg.x + 65536u * wg.y);
//NX:   let px = pixel_of(id);
//NX:   if px.x != 0xffffffffu {
//NX:     sheets_pixel(px);
//NX:   }
//NX:   end_group();
//NX: }
//X: // Marching clear walls run 16 threads a group so \`changing_slope\`'s registers fit in
//X: // workgroup memory (\`fw\`, zero private scratch VRAM); each thread covers 2x2 of an 8x8 tile.
//X: // The 4 sub-pixels share one dynamic loop so drivers do not unroll \`sheets_pixel\` 4x-8x.
//X: @compute @workgroup_size(4, 4)
//X: fn sheets(@builtin(local_invocation_id) at: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {
//X:   let wg_idx = wg.x + nw.x * wg.y;
//X:   begin_group(lane, wg_idx);
//X:   f_spill_tid = wg_idx * 16u + lane;
//X:   let listed = BOUNDED && round.listed != 0u;
//X:   let tx = (cam.width + 7u) >> 3u;
//X:   let blocks = select(tx * ((round.rows + 7u) >> 3u), (round.listed + 63u) >> 6u, listed);
//X:   let total = blocks * 4u;
//X:   let step_block = nw.x * nw.y * 4u - 3u;
//X:   var s = wg_idx * 4u;
//X:   while s < total {
//X:     let g = s >> 2u;
//X:     let sub = s & 3u;
//X:     var q: vec3u;
//X:     if listed {
//X:       let local = sub * 16u + lane;
//X:       q = vec3u(g * 8u + (local & 7u), local >> 3u, 0u);
//X:     } else {
//X:       q = vec3u((g % tx) * 8u + at.x * 2u + (sub & 1u), (g / tx) * 8u + at.y * 2u + (sub >> 1u), 0u);
//X:     }
//X:     let px = pixel_of(q);
//X:     if px.x != 0xffffffffu {
//X:       sheets_pixel(px);
//X:     }
//X:     s += select(1u, step_block, sub == 3u);
//X:   }
//X:   end_group();
//X: }
//Y: // A group's pixels whose ray crossed a painted clear body (\`sheets_trace\`):
//Y: // how many, each's place among them, its pixel index, and where they are put
//Y: // in \`left\`, all together (as shade.wgsl's \`//Y:\` does for \`shade_paint\`).
//Y: var<workgroup> wg_sheet_n: atomic<u32>;
//Y: var<workgroup> wg_sheet_base: u32;
//Y: var<private> sheet_k: u32 = 0xffffffffu;
//Y: var<private> sheet_px: u32 = 0u;
// A set of rows' (\`round.listed\` 0): group k draws the k-th tile the eye's
// pass listed, 65535 groups a row of the dispatch (plan_sheets.wgsl).
//NX: @compute @workgroup_size(8, 8)
//NX: fn sheets_tiled(@builtin(local_invocation_id) at: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
//NX:   begin_group(lane, wg.x + 65536u * wg.y);
//NX:   let k = wg.x + 65535u * wg.y;
//NX:   // (As eye.wgsl put it: down from the end of \`left\`, clear of the pixels left.)
//NX:   if k < atomicLoad(&left[9]) && LEFT_AT + cam.width * cam.height + k < arrayLength(&left) {
//NX:     let tile = atomicLoad(&left[arrayLength(&left) - 1u - k]);
//NX:     let row = (tile >> 16u) * 8u + at.y;
//NX:     let px = vec2u((tile & 0xffffu) * 8u + at.x, round.y0 + row);
//NX:     if px.x < cam.width && row < round.rows && px.y < cam.height {
//NX:       sheets_pixel(px);
//NX:     }
//NX:   }
//Y:   workgroupBarrier();
//Y:   if lane == 0u {
//Y:     let n = atomicLoad(&wg_sheet_n);
//Y:     if n > 0u {
//Y:       wg_sheet_base = atomicAdd(&left[PAINTED], n);
//Y:     }
//Y:   }
//Y:   workgroupBarrier();
//Y:   if sheet_k != 0xffffffffu {
//Y:     atomicStore(&left[LEFT_AT + wg_sheet_base + sheet_k], sheet_px);
//Y:   }
//NX:   end_group();
//NX: }
//X: @compute @workgroup_size(4, 4)
//X: fn sheets_tiled(@builtin(local_invocation_id) at: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {
//X:   let wg_idx = wg.x + nw.x * wg.y;
//X:   begin_group(lane, wg_idx);
//X:   f_spill_tid = wg_idx * 16u + lane;
//X:   let total = atomicLoad(&left[9]) * 4u;
//X:   let step_tile = nw.x * nw.y * 4u - 3u;
//X:   var s = wg_idx * 4u;
//X:   while s < total {
//X:     let k = s >> 2u;
//X:     let sub = s & 3u;
//X:     if LEFT_AT + cam.width * cam.height + k < arrayLength(&left) {
//X:       let tile = atomicLoad(&left[arrayLength(&left) - 1u - k]);
//X:       let row = (tile >> 16u) * 8u + at.y * 2u + (sub >> 1u);
//X:       let px = vec2u((tile & 0xffffu) * 8u + at.x * 2u + (sub & 1u), round.y0 + row);
//X:       if px.x < cam.width && row < round.rows && px.y < cam.height {
//X:         sheets_pixel(px);
//X:       }
//X:     }
//X:     s += select(1u, step_tile, sub == 3u);
//X:   }
//X:   end_group();
//X: }
//K: // The pixels a paint-free \`sheets_tiled\` left (\`//Y:\`, web/src/shader_plan.ts),
//K: // 32 a group and packed tight: the rare clear bodies with paint (e.g. an
//K: // electronics housing's transmission field) would otherwise give every
//K: // unpainted clear panel the paint interpreter's registers and workgroup
//K: // memory. Its groups are planned by \`plan_paint\` (plan_sheets.wgsl).
//K: @compute @workgroup_size(32)
//K: fn sheets_paint(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
//K:   let group = wg.x + 65535u * wg.y;
//K:   begin_group(lane, group);
//K:   let k = group * 32u + lane;
//K:   if k < atomicLoad(&left[PAINTED]) {
//K:     let i = atomicLoad(&left[LEFT_AT + k]);
//K:     sheets_pixel(vec2u(i % cam.width, i / cam.width));
//K:   }
//K:   end_group();
//K: }
fn sheets_pixel(px: vec2u) {
  let i = px.y * cam.width + px.x;
  let g = gbuf[i];
  if (g.flags & 1u) == 0u || (g.flags & UNFINISHED) != 0u {
    return;
  }
  let d = pixel_dir(px);
  let behind = min(select(1e30, g.t, g.inst >= 0), floor_t(d));
  let out = sheets_trace(i, d, behind);
//Y:   if sheet_k != 0xffffffffu {
//Y:     return;
//Y:   }
  if ran_out() {
    gbuf[i].flags = g.flags | UNFINISHED;
    return;
  }
  if out.front_inst < 0 {
    // (No face on the way: the pixel is as if its ray had crossed no clear
    // body's bounds, and its veil is left unwritten and unread.)
    gbuf[i].flags = g.flags & ~1u;
    return;
  }
  veil[i] = out;
}

// The faces kept, nearest first. A face: how far, its slope (two numbers:
// folded onto a square); what it lets through (its tint, 8 bits a colour; top
// byte 1 where the ray goes into the body there, 0 where it leaves) or, top
// byte 255, that it is a ghost's; a dull face's metal, roughness, how much it
// covers and whether the ray goes into the body there (\`dull\`); and which
// instance the face came from.
struct Faces {
  face: array<vec3f, SHEETS_KEEP>,
  lets: array<u32, SHEETS_KEEP>,
  dulls: array<u32, SHEETS_KEEP>,
  bodies: array<i32, SHEETS_KEEP>,
  n: u32,
}

// As far as a face is wanted: what is behind (the solid surface or the
// floor), the cut, and once SHEETS_KEEP faces are kept the farthest of them.
var<private> s_far: f32;
// The body being walked: where its walk goes on from (0: its start), which
// way its last face went (1 out of material, -1 into it, 0 none yet), and
// how many faces it has given.
var<private> s_along: f32;
var<private> s_way: i32;
var<private> s_faces: u32;
// The last face of it kept, how far (-3e38: none yet).
var<private> s_kept: f32;
// The clear walls in one layer: each body's front face alone, and the nearest
// two faces kept (\`round.spare.x\`'s ROUND_ONE_LAYER: the browser's \`performance\`
// quality, moving and at rest alike, so stopping changes no glass). Unset (the
// window never sets it), every layer, as ever.
fn one_layer() -> bool {
  return (round.spare.x & ROUND_ONE_LAYER) != 0u;
}

// A face of instance \`inst\` found \`t\` along \`d\`, its slope \`nw\` (out of
// material) and which way it goes: kept if it is new and among the nearest.
fn keep_face(f: ptr<function, Faces>, t: f32, nw: vec3f, inst: u32, way: i32, d: vec3f) {
  let same = 2e-3 + 2.0 * held(t);
  if abs(t - s_kept) < same || ((*f).n == SHEETS_KEEP && t >= (*f).face[SHEETS_KEEP - 1u].x) {
    return;
  }
  var through = 0xff000000u;
  var dull = 0u;
  if (irec_at(inst).x & GHOSTED) == 0u {
    let l = look_at(irec_at(inst).y);
    var base = l.base;
    var clear = l.clear;
    var metal = l.metal;
    var rough = l.rough;
//K:     // Paint a field gives (shapes.rs \`changing_paint\`: the look's
//K:     // eighth number k + 1): its colour and transmission where the
//K:     // ray crosses, paid for first as shade.wgsl pays for it.
//K:     _ = geo_word(0u);
//K:     let kp = bitcast<u32>(l.spare.y);
//K:     if kp != 0u {
//K:       let fp = face_point(inst, d, t);
//K:       let cost = changing_units(changing_paint_steps(kp - 1u, fp), 1u) + 8u;
//K:       while !spend(cost) && more_work() {
//K:       }
//K:       if ran_out() {
//K:         return;
//K:       }
//K:       let c = changing_paint(kp - 1u, fp);
//K:       base = select(base, linear(clamp(vec3f(c[0], c[1], c[2]), vec3f(0.0), vec3f(1.0))), vec3<bool>(c[0] > -1e29, c[1] > -1e29, c[2] > -1e29));
//K:       clear = select(clear, clamp(c[5], 0.0, 1.0), c[5] > -1e29);
//K:       metal = select(metal, clamp(c[3], 0.0, 1.0), c[3] > -1e29);
//K:       rough = select(rough, max(clamp(c[4], 0.0, 1.0), 0.08), c[4] > -1e29);
//K:     }
    // (\`CLEAR_DULL\` false: every clear body's look is clear enough to see
    // through, so no face is dull.)
    if !CLEAR_DULL || clear >= 0.3 {
      through = pack4x8unorm(vec4f(sqrt(vec3f(clear) + base * (1.0 - clear)), 0.0)) | select(0u, 1u << 24u, way == -1);
    } else {
      // A region the field leaves (nearly) opaque: a faceplate, a label,
      // an insert. Its colour kept as its square root (dark ones keep
      // their levels in 8 bits), top byte 2.
      through = pack4x8unorm(vec4f(sqrt(base), 0.0)) | (2u << 24u);
      dull = pack4x8unorm(vec4f(metal, rough, 1.0 - clear / 0.3, select(0.0, 1.0, way == -1)));
    }
  }
  // In its place among them: the farther ones a slot on, the farthest
  // dropped once all are kept.
  var j = min((*f).n, SHEETS_KEEP - 1u);
  for (; j > 0u && (*f).face[j - 1u].x > t; j--) {
    (*f).face[j] = (*f).face[j - 1u];
    (*f).lets[j] = (*f).lets[j - 1u];
    (*f).dulls[j] = (*f).dulls[j - 1u];
    (*f).bodies[j] = (*f).bodies[j - 1u];
  }
  (*f).face[j] = vec3f(t, fold(nw));
  (*f).lets[j] = through;
  (*f).dulls[j] = dull;
  (*f).bodies[j] = i32(inst) | select(0, i32(VEIL_EXIT), way == 1);
  (*f).n = min((*f).n + 1u, SHEETS_KEEP);
  s_kept = t;
  // (All kept: nothing as far as the farthest is wanted; in one layer, the second nearest.)
  if (*f).n == SHEETS_KEEP {
    s_far = min(s_far, (*f).face[SHEETS_KEEP - 1u].x);
  }
  if one_layer() && (*f).n >= 2u {
    s_far = min(s_far, (*f).face[1].x);
  }
}

// One box of instance \`ii\`, as shader.wgsl's \`try_box\` comes to it (its
// lines, to the sweep: clipped to where the body's walk goes on from), and
// every face the ray has in it, each as \`solve_w0\` would find it from where
// the last left off: its crossings are gone over once, in order, with that
// solver's rules (in material where the ray comes in; into material and
// still in it THIN on; out of material), and after a face those of the next
// 0.001 mm are passed and the material asked again there. True: the walk of
// this body ends here (out of work, \`halt\`; its faces all found; a box of a
// formula).
fn sheet_box(ii: u32, word: u32, bmin: vec3i, o1: vec3f, t0: f32, came_in: f32, dg: vec3f, inv: vec3f, d: vec3f, cut_at: f32, f: ptr<function, Faces>) -> bool {
  let I = &insts[ii];
  let bsz = vec3i(1 << ((word >> 28u) & 7u));
  var A = I.anchor.xyz;
  if I.la != 255u {
    let asz = i32(1u << (2u * I.la));
    A = vec3f((bmin & vec3i(~(asz - 1))) + vec3i(asz / 2));
  }
  var h0 = o1 - A;
  if !FAST_F32 {
    h0 = vec3f(rnd(o1.x - A.x), rnd(o1.y - A.y), rnd(o1.z - A.z)) + o1_lo;
  }
  let blo = vec3f(bmin) - A;
  let bhi = blo + vec3f(bsz);
  let ta = (blo - h0) * inv;
  let tb = (bhi - h0) * inv;
  let lo = min(ta, tb);
  let hi = max(ta, tb);
  var te = max(max(lo.x, lo.y), lo.z);
  let tf = min(min(hi.x, hi.y), hi.z);
  let clip = max(cut_at, s_along);
  let origin = vec3f(I.m0.w, I.m1.w, I.m2.w) + vec3f(dot(I.m0.xyz, pixel_origin), dot(I.m1.xyz, pixel_origin), dot(I.m2.xyz, pixel_origin));
  if !(tf >= max(te, clip - t0)) || t0 + te >= s_far {
    return false;
  }
  let forward = dg >= vec3f(0.0);
  let outside = te > clip - t0 || (t0 == came_in && came_in > 0.0 && clip <= came_in);
  te = max(te, clip - t0);
  var x = h0 + dg * te;
  if !FAST_F32 && max(max(abs(h0.x), abs(h0.y)), abs(h0.z)) + abs(te) * max(max(abs(dg.x), abs(dg.y)), abs(dg.z)) > NEAR {
    x = vec3f(
      along_ray(vec2f(o1.x, o1_lo.x), vec2f(dg.x, dg_lo.x), te, A.x),
      along_ray(vec2f(o1.y, o1_lo.y), vec2f(dg.y, dg_lo.y), te, A.y),
      along_ray(vec2f(o1.z, o1_lo.z), vec2f(dg.z, dg_lo.z), te, A.z));
  }
  x = clamp(x, blo, bhi);
  if outside {
    if lo.x >= lo.y && lo.x >= lo.z {
      x.x = select(bhi.x, blo.x, forward.x);
    } else if lo.y >= lo.z {
      x.y = select(bhi.y, blo.y, forward.y);
    } else {
      x.z = select(bhi.z, blo.z, forward.z);
    }
  }
  let tv = (select(blo, bhi, forward) - x) * inv;
  let span = max(min(min(tv.x, tv.y), tv.z), 0.0);
  let D = dg * span;
  thin = THIN / max(span, 1e-20);
  let prog = word & 0xfffffffu;
  let w0 = geo_word(prog);
  if (w0 & 0xffffu) == 512u {
    return false; // (a refused box where none marches it: passed)
  }
  // A box come into in material is a face into it while the ray is out of
  // this body's material (a face on a box's side is the box before's at its
  // end, or the next one's at its start, as rounding has it), and not once
  // it is in; nor where the ray was in material SEAM_NEAR before a way in
  // that is not through the body's bounds (shader.wgsl \`seam_walls\`: a box
  // beside one left out as wholly in material).
  let entered = outside && s_way != -1;
  var near = 1e30;
  if SEAM_WALLS {
    let k = select(select(2u, 1u, lo.y >= lo.z), 0u, lo.x >= lo.y && lo.x >= lo.z);
    let face = x[k] + A[k];
    if face != 0.0 && face != I.n[k] {
      near = max(SEAM_NEAR / max(span, 1e-20), 2.0 * WIN);
    }
  }
  // (The box's surfaces and its and/or tree: \`solve_w0\`'s.)
  n_atoms = w0 & 63u;
  tabled = (w0 & 256u) != 0u;
  if tabled && n_atoms <= 4u {
    table = w0 >> 16u;
    ops_at = 0u;
    ref0 = 0u;
    ref1 = 0u;
    if n_atoms >= 1u {
      ref0 = geo_word(prog + 1u);
    }
    if n_atoms == 2u {
      ref1 = geo_word(prog + 2u);
    }
  } else if (w0 & 1024u) != 0u {
    table = 0u;
    ops_at = geo_word(lay.ops + (w0 >> 16u));
    ref0 = geo_word(prog + 1u);
    ref1 = 0u;
  } else {
    table = geo_word(prog + 1u);
    ops_at = table;
    ref0 = geo_word(prog + 2u);
    ref1 = 0u;
    if n_atoms == 2u {
      ref1 = geo_word(prog + 3u);
    }
  }
  from_s = -1e30;
  from_q = 0u;
  seam_from = near;
  if !sweep(x, D) {
    return true;
  }
  var ng = ngs;
  var bits = negative(ng);
  // Establish the material and any wall on entry once. Only crossings
  // ahead of us (and the short step past a face) need the loop.
  var state = inside(bits);
  var wall = entered && state;
  if SEAM_WALLS && wall && near < 1e20 {
    wall = !inside(negative(ngs_before));
  }
  // (\`solve_w0\`'s: 0 in material where the ray comes in, 1 looking for a
  // crossing into material or out of it, 2 into material at c, looking for
  // the way out within THIN.)
  var phase = select(1u, 0u, wall);
  var c = 0.0;
  var first = 0u;
  var i = 0u;
  // Skip crossings close to a face just taken. Only the signs after
  // the last skipped crossing matter when the walk resumes.
  var resuming = false;
  var resume = 0.0;
  // (A crossing a turn, and two for each face.)
  for (var turn = 0u; turn < 320u; turn++) {
    // A face found this turn: where, its surface, whether the ray leaves material there.
    var hit = -1.0;
    var which_r = 0u;
    var out_of = false;
    if i >= e_n && e_more {
      // The four are used up and there are more: again, from the last.
      from_s = e_s.w;
      from_q = e_q.w;
      if !sweep(x, D) {
        return true;
      }
      i = 0u;
    }
    let have = i < e_n;
    let s = select(select(e_s.z, e_s.w, i >= 3u), select(e_s.x, e_s.y, i == 1u), i < 2u);
    let q = select(select(e_q.z, e_q.w, i >= 3u), select(e_q.x, e_q.y, i == 1u), i < 2u);
    if resuming {
      if have && s <= resume {
        i++;
        ng = turned(ng, (q >> 3u) | (((q >> 1u) & 3u) << 5u));
        continue;
      }
      phase = 1u;
      resuming = false;
      let nb = negative(ng);
      if nb != bits {
        bits = nb;
        state = inside(bits);
      }
      continue;
    } else if phase == 2u && !(have && s - c < thin) {
      // No way out within THIN: a wall.
      if c >= 1.0 + WIN {
        return false; // past this box: the next one's to report
      }
      hit = c;
      which_r = surface(first >> 3u);
    } else if phase == 0u && !(have && s < thin) {
      // In material where the ray comes in, and still in it THIN on.
      hit = 0.0;
      which_r = surface(nearest);
    } else if !have {
      return false;
    } else {
      // The crossing turns its part's sign.
      i++;
      ng = turned(ng, (q >> 3u) | (((q >> 1u) & 3u) << 5u));
      let nb = negative(ng);
      if nb == bits {
        continue;
      }
      bits = nb;
    }
    if hit < 0.0 {
      let now = inside(bits);
      if phase == 0u {
        if !now { // the material ended within THIN of the way in: passed
          state = false;
          phase = 1u;
        }
        continue;
      }
      if phase == 2u {
        if !now { // out again within THIN: a sheet, passed
          phase = 1u;
        }
        continue;
      }
      if now == state {
        continue;
      }
      if !state {
        c = s;
        first = q;
        phase = 2u;
        continue;
      }
      // The ray was in material: the way out.
      hit = s;
      which_r = surface(q >> 3u);
      out_of = true;
    }
    // A face, \`hit\` of the way across the box: past it the ray is in
    // material, or out of it.
    state = !out_of;
    let t = t0 + te + hit * span;
    if t >= s_far {
      return true;
    }
    s_faces++;
    if t < cut_at {
      s_along = max(s_along, cut_at) + 1e-3 + held(cut_at);
    } else if out_of || s_way != -1 {
      // (The normal is the field's slope: it points out of material. An
      // into-material crossing always gives way -1, so skip it when already
      // in material without reading the surface slope.)
      let g = slope_of(which_r, x + D * hit);
      var nw = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;
      let len = length(nw);
      if len > 0.0 {
        nw = nw / len;
        if (dot(nw, d) > 0.0) != out_of {
          nw = -nw;
        }
      } else {
        nw = -normalize(d);
      }
      let way = select(-1, 1, dot(nw, d) > 0.0);
      if way != s_way {
        s_way = way;
        keep_face(f, t, nw, ii, way, d);
        if halt != 0u {
          return true;
        }
      }
      s_along = t + 1e-3 + held(t);
    } else {
      s_along = t + 1e-3 + held(t);
    }
    if s_faces >= select(SHEETS_FACES, 1u, one_layer()) {
      return true;
    }
    // With no more crossings this box has no further faces.
    if i >= e_n && !e_more {
      return false;
    }
    resume = (s_along - (t0 + te)) / max(span, 1e-20);
    if resume > 1.0 {
      return false;
    }
    resuming = true;
  }
  return false;
}

// Instance \`ii\`'s faces from where its walk goes on from (\`s_along\`; none
// before \`cut_at\`, the cut) as far as \`s_far\`: its tree of 4 x 4 x 4 blocks
// stepped through once, front to back (shader.wgsl \`instance\`'s walk, a body
// followed whole), each box of it given to \`sheet_box\`. Out of work (\`halt\`),
// it is walked again from \`s_along\` once given more.
fn sheet_walk(ii: u32, d: vec3f, cut_at: f32, f: ptr<function, Faces>) {
  let I = &insts[ii];
  let clip = max(cut_at, s_along);
  let origin = vec3f(I.m0.w, I.m1.w, I.m2.w) + vec3f(dot(I.m0.xyz, pixel_origin), dot(I.m1.xyz, pixel_origin), dot(I.m2.xyz, pixel_origin));
  // The ray in the body's grid units, direction and eye: as pairs at rest,
  // in singles alone in a moving picture's (\`FAST_F32\`).
  var dg: vec3f;
  var og: vec3f;
  var dx: vec2f;
  var dy: vec2f;
  var dz: vec2f;
  var og_lo: vec3f;
  if FAST_F32 {
    dg = vec3f(dot(I.m0.xyz, d), dot(I.m1.xyz, d), dot(I.m2.xyz, d));
    og = origin;
  } else {
    // First the bounds in singles, padded past anything their rounding
    // could move them: a ray they miss, the pairs below miss too.
    let dg_f = vec3f(dot(I.m0.xyz, d), dot(I.m1.xyz, d), dot(I.m2.xyz, d));
    let og_f = origin;
    let m_l1 = vec3f(dot(abs(I.m0.xyz), vec3f(1.0)), dot(abs(I.m1.xyz), vec3f(1.0)), dot(abs(I.m2.xyz), vec3f(1.0)));
    let pad_base = vec3f(1e-4) * (abs(og_f) + I.n.xyz + vec3f(1.0));
    let np = abs(dg_f) > 1e-4 * m_l1;
    let inv_f = select(vec3f(1.0), vec3f(1.0) / dg_f, np);
    let ta_f = (-pad_base - og_f) * inv_f;
    let tb_f = (I.n.xyz + pad_base - og_f) * inv_f;
    let lo_f = select(vec3f(-1e30), min(ta_f, tb_f), np);
    let hi_f = select(vec3f(1e30), max(ta_f, tb_f), np);
    let t0_f = max(max(max(max(lo_f.x, lo_f.y), lo_f.z), 0.0), clip) * 0.999;
    let t1_f = min(min(hi_f.x, hi_f.y), hi_f.z) * 1.001;
    if !(t1_f > t0_f) || t0_f >= s_far {
      return;
    }
    let t_bound = max(min(t1_f, s_far), 0.0);
    let pad_p = pad_base + 2e-4 * m_l1 * t_bound;
    if any(!np & ((og_f < -pad_p) | (og_f > I.n.xyz + pad_p))) {
      return;
    }
    zero = bitcast<u32>(I.anchor.w);
    let dir = map_ray(ii, d);
    dx = dir[0];
    dy = dir[1];
    dz = dir[2];
    dg = vec3f(dx.x, dy.x, dz.x);
    dg_lo = vec3f(dx.y, dy.y, dz.y);
    let delta = map_ray(ii, pixel_origin);
    let ex = pair_add(vec2f(I.m0.w, I.s0.w), delta[0]);
    let ey = pair_add(vec2f(I.m1.w, I.s1.w), delta[1]);
    let ez = pair_add(vec2f(I.m2.w, I.s2.w), delta[2]);
    og = vec3f(ex.x, ey.x, ez.x);
    og_lo = vec3f(ex.y, ey.y, ez.y);
  }
  let inv = safe_inv(dg);
  let ta = -og * inv;
  let tb = (I.n.xyz - og) * inv;
  let lo = min(ta, tb);
  let hi = max(ta, tb);
  let came_in = max(max(max(lo.x, lo.y), lo.z), 0.0);
  let t0 = max(came_in, clip);
  let t1 = min(min(hi.x, hi.y), hi.z);
  if !(t1 * 1.000001 > t0) || t0 >= s_far {
    return;
  }
  // The point the walk starts from: t0 along the ray, to its last digit.
  var o1: vec3f;
  if FAST_F32 {
    o1 = og + dg * t0;
  } else {
    let px = pair_add(vec2f(og.x, og_lo.x), pair_times(dx, t0));
    let py = pair_add(vec2f(og.y, og_lo.y), pair_times(dy, t0));
    let pz = pair_add(vec2f(og.z, og_lo.z), pair_times(dz, t0));
    o1 = vec3f(px.x, py.x, pz.x);
    o1_lo = vec3f(px.y, py.y, pz.y);
  }
  let forward = dg >= vec3f(0.0);
  let top = vec3i(I.n.xyz);
  var lvl = I.depth - 1u;
  var ns: array<u32, BRICK_DEPTH>;
  var cur_word = I.root;
  var cur_mlo = tree_at(cur_word & 0x3fffffffu);
  var cur_mhi = tree_at((cur_word & 0x3fffffffu) + 1u);
  var t = 0.0;
  var c = clamp(vec3i(floor(o1)), vec3i(0), top - 1) & vec3i(~((1 << (2u * lvl)) - 1));
  // Like instance(), gather occupied slots, then leaves. A zero size
  // starts a block without advancing.
  var guard = 0u;
  var bmin = vec3i(0);
  var bsz = vec3i(0);
  loop {
    var kid: u32;
    loop {
      var bit: u32;
      loop {
        if bsz.x != 0 {
          let sh = 2u * lvl;
          // On to whatever lies past this box or empty slot.
          let far = vec3f(bmin) + select(vec3f(0.0), vec3f(bsz), forward);
          let tv = (far - o1) * inv;
          let face = brick_exit(tv, c, bmin + select(vec3i(-1), bsz, forward), top);
          let te = face.t;
          if t0 + te >= s_far || te >= t1 - t0 {
            return;
          }
          t = max(t, te);
          if u32(face.next) >= u32(face.limit) {
            return;
          }
          // As in instance(), climb only if a bit above the slot changed.
          if (face.changed >> (sh + 2u)) != 0u {
            lvl = firstLeadingBit(face.changed) >> 1u;
            if STACK_SHARED {
              cur_word = brick_nodes[lvl * GROUP_SIZE + f_lane];
            } else {
              cur_word = ns[lvl];
            }
            let next_node = cur_word & 0x3fffffffu;
            cur_mlo = tree_at(next_node);
            cur_mhi = tree_at(next_node + 1u);
          }
          if bsz.x != (1 << sh) {
            // A box wider than a slot: the ray may leave it from another
            // slot than the one it was found in.
            c = clamp(vec3i(floor(o1 + dg * t)), bmin, bmin + bsz - 1);
          }
          c = select(c, vec3i(face.next), face.axis);
          c = c & vec3i(~((1 << (2u * lvl)) - 1));
        }
        if guard >= MAXSTEPS {
          return;
        }
        guard++;
        if !spend(1u) {
          return; // out of work: walked again with more
        }
        let sh = 2u * lvl;
        let s = (vec3u(c) >> vec3u(sh)) & vec3u(3u);
        bit = s.x | (s.y << 2u) | (s.z << 4u);
        let held = (((select(cur_mhi, cur_mlo, bit < 32u)) >> (bit & 31u)) & 1u) != 0u;
        bmin = c;
        bsz = vec3i(1 << sh);
        if held {
          break;
        }
      }
      kid = brick_child(cur_word, cur_mlo, cur_mhi, bit);
      if (kid & 0x80000000u) == 0u {
        break;
      }
      // A smaller block: go in where the ray now is.
      if STACK_SHARED {
        brick_nodes[lvl * GROUP_SIZE + f_lane] = cur_word;
      } else {
        ns[lvl] = cur_word;
      }
      lvl -= 1u;
      cur_word = kid & 0x7fffffffu;
      let next_node = cur_word & 0x3fffffffu;
      cur_mlo = tree_at(next_node);
      cur_mhi = tree_at(next_node + 1u);
      let p = vec3i(floor(o1 + dg * t));
      c = clamp(p, c, c + bsz - 1) & vec3i(~((1 << (2u * lvl)) - 1));
      bsz = vec3i(0);
    }
    bsz = vec3i(1 << ((kid >> 28u) & 7u));
    bmin = c & ~(bsz - vec3i(1));
    if sheet_box(ii, kid, bmin, o1, t0, came_in, dg, inv, d, cut_at, f) {
      return;
    }
  }
}

fn sheets_trace(i: u32, d: vec3f, behind: f32) -> Veil {
  // As far as what is behind: the solid surface or the floor.
  s_far = 1e20;
  if behind < 1e30 {
    s_far = behind + 2e-3 + held(behind);
  }
  // (Cut: the faces in the half kept, none on the cut itself.)
  let kept = slice_span(pixel_origin, d);
  s_far = min(s_far, kept.y);
  var out = Veil(vec3f(0.0), 1e30, vec3f(1.0), -1);
  if kept.x >= s_far {
    return out;
  }
  begin_work();
  var faces: Faces;
  seam_walls = true;
  ray_from = pixel_origin;
  // (Where a march of a part drawn from its formula was left unsure, or
  // passed a band, nearest along the ray of every body's: \`//X:\`.)
  unsure_from = 1e30;
  band_from = 1e30;
  defer_from = 1e30;
  var w: Leaves;
  leaves_from(&w, lit.clear, d);
  // (Past its budget the walk asks for more in one place, and the body it
  // stopped in is walked on from its last face: common.wgsl \`walk_scene\`.)
  var redo = -1;
  loop {
    if halt != 0u && !more_work() {
      break;
    }
    var ii = redo;
    redo = -1;
    if ii < 0 {
      ii = next_leaf(&w, cam.eye.xyz + pixel_origin, kept.x, s_far, 0.0);
      if ii == -2 {
        continue;
      }
      if ii < 0 {
        break;
      }
//Y:       // Painted clear body: leave this pixel to \`sheets_paint\` (preserving gbuf[i].flags).
//Y:       let ir = irec_at(u32(ii));
//Y:       if (ir.x & GHOSTED) == 0u && bitcast<u32>(look_at(ir.y).spare.y) != 0u {
//Y:         sheet_k = atomicAdd(&wg_sheet_n, 1u);
//Y:         sheet_px = i;
//Y:         return out;
//Y:       }
      s_along = 0.0;
      s_way = 0;
      s_faces = 0u;
      s_kept = -3e38;
    }
//NX:     sheet_walk(u32(ii), d, kept.x, &faces);
//X:     // Formula-marching clear walls walk every face through \`instance\` alone (fitted and
//X:     // formula boxes alike), avoiding compiling both \`sheet_walk\` and \`instance\` in one shader.
//X:     for (; s_faces < select(SHEETS_FACES, 1u, one_layer()); s_faces++) {
//X:       // (A box come into in material is a face into it while the ray is
//X:       // out of this body's material, and not once it is in.)
//X:       seam = s_way != -1;
//X:       clip_t = max(kept.x, s_along);
//X:       best = s_far;
//X:       res = no_hit();
//X:       instance(u32(ii), d);
//X:       changing_normal(d);
//X:       if halt != 0u || res.cell < 0 {
//X:         break;
//X:       }
//X:       let t = res.t;
//X:       if t < kept.x {
//X:         s_along = max(s_along, kept.x) + 1e-3 + held(kept.x);
//X:         continue;
//X:       }
//X:       // (The normal is the field's slope: it points out of material.)
//X:       let nw = vec3f(res.nx, res.ny, res.nz);
//X:       let way = select(-1, 1, dot(nw, d) > 0.0);
//X:       if way != s_way {
//X:         s_way = way;
//X:         keep_face(&faces, t, nw, u32(ii), way, d);
//X:         if halt != 0u {
//X:           break;
//X:         }
//X:       }
//X:       s_along = t + 1e-3 + held(t);
//X:     }
    if halt != 0u {
      redo = ii;
    }
  }
  if defer_from < 1e30 && !ran_out() {
    halt = DEFER;
  }
  end_work(i);
  if ran_out() {
    return out;
  }
  // Nearest first.
  for (var k = 0u; k < faces.n; k++) {
    if k >= 2u && one_layer() {
      break;
    }
    let t = faces.face[k].x;
    let n2 = faces.face[k].yz;
    let through = faces.lets[k];
    let dull = faces.dulls[k];
    let body_raw = faces.bodies[k];
    let body = body_raw & ~i32(VEIL_EXIT);
    if k == 0u {
      band_unsure(t, false);
      out.front_t = t;
      out.front_inst = body_raw | select(0, i32(UNSURE_HIT), unsure_from <= t);
    }
    if lay_face(&out, d, n2, through, dull, body) {
      break;
    }
  }
  return out;
}

// A kept face laid over the veil so far, the nearer ones': the light it
// sends to the eye, and its tint on what is behind. True: nothing behind
// it shows.
fn lay_face(out: ptr<function, Veil>, d: vec3f, n2: vec2f, through: u32, dull: u32, body: i32) -> bool {
  let v = -d;
  var nw = unfold(n2);
  if dot(nw, d) > 0.0 {
    nw = -nw;
  }
  let tag = through >> 24u;
  if tag == 255u {
    // A ghost's film: more of it where the face turns away.
    let facing = max(dot(nw, v), 0.0);
    let edge = (1.0 - facing) * (1.0 - facing);
    let a = FACING + (EDGE - FACING) * edge;
    (*out).glare += (*out).tint * FILM * (0.85 + 0.15 * facing) * a;
    (*out).tint *= 1.0 - a;
  } else if CLEAR_DULL && tag == 2u {
    // A dull face: lit as a solid surface is (shade.wgsl, without the
    // lamp's shadow, which the lamp pass's solid bodies alone cast), over
    // what is behind as much as it covers; all of it, and nothing behind shows.
    let c = unpack4x8unorm(through).xyz;
    let base = c * c;
    let mr = unpack4x8unorm(dull);
    var shown = dull_face(base, mr.x, max(mr.y, 0.08), nw, v);
    let finish = u32(bitcast<f32>(tables[(lay.looks >> 2u) + 2u * irec_at(u32(body)).y + 1u].z));
    if mr.w > 0.5 && finish >= 4096u {
      shown += base * glow_of(finish);
    }
    (*out).glare += (*out).tint * shown * mr.z;
    if mr.z >= 0.99 {
      (*out).tint = vec3f(0.0);
      return true;
    }
    let clear = 0.3 * (1.0 - mr.z);
    let f = 0.04 + 0.96 * pow5(1.0 - max(dot(nw, v), 0.0));
    (*out).tint *= (1.0 - mr.z) * sqrt(vec3f(clear) + base * (1.0 - clear)) * (1.0 - f);
  } else {
    let f = 0.04 + 0.96 * pow5(1.0 - max(dot(nw, v), 0.0));
    (*out).glare += (*out).tint * sky(nw * (2.0 * dot(nw, v)) - v) * f;
    if tag == 1u {
      // Its own light, where the ray goes in: its look's colour (a
      // paint's would want one more number kept a face).
      let lk = irec_at(u32(body)).y;
      let finish = u32(bitcast<f32>(tables[(lay.looks >> 2u) + 2u * lk + 1u].z));
      if finish >= 4096u {
        (*out).glare += (*out).tint * look_at(lk).base * glow_of(finish);
      }
    }
    (*out).tint *= unpack4x8unorm(through).xyz * (1.0 - f);
  }
  return false;
}

const PI: f32 = 3.14159265;
const WARM: vec3f = vec3f(1.0, 0.95, 0.86);
// A dull face's light towards the eye along \`v\`: shade.wgsl's lamp (GGX,
// Smith, Schlick), its sky's matte part, and its mirror of the sky by
// Karis's fit (\`sheen\`).
fn dull_face(base: vec3f, metal: f32, rough: f32, n: vec3f, v: vec3f) -> vec3f {
  let f0 = vec3f(0.04) * (1.0 - metal) + base * metal;
  let nv = max(dot(n, v), 1e-4);
  let l = lit.sun.xyz;
  let nl = dot(n, l);
  var c = vec3f(0.0);
  if nl > 0.0 {
    let vl = v + l;
    let hh = dot(vl, vl);
    if hh > 1e-8 {
      let nl_s = max(nl, 1e-4);
      let h = vl * inverseSqrt(hh);
      let nh = max(dot(n, h), 0.0);
      let a2 = rough * rough * rough * rough;
      let q = nh * nh * (a2 - 1.0) + 1.0;
      let D = a2 / (PI * q * q);
      let Gs = 0.5 / (nl_s * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl_s * nl_s));
      let F = f0 + (vec3f(1.0) - f0) * pow5(1.0 - max(dot(v, h), 0.0));
      c = (base * ((1.0 - metal) / PI) * (vec3f(1.0) - F) + F * (D * Gs)) * (nl * lit.sun.w) * WARM;
    }
  }
  let k = 0.5 + 0.5 * n.z;
  let e = sky(vec3f(0.0, 0.0, -1.0)) * PI * (1.0 - k) + lit.sky_e.xyz * k;
  let c0 = 1.0 - rough;
  let a004 = min(c0 * c0, exp2(-9.28 * nv)) * c0 + (-0.0275 * rough + 0.0425);
  let ab = vec2f(-1.04 * a004 + (-0.572 * rough + 1.04), 1.04 * a004 + (0.022 * rough - 0.04));
  let sheen = f0 * ab.x + vec3f(ab.y);
  return c + base * e * ((1.0 - metal) / PI) * (1.0 - (0.04 * ab.x + ab.y)) + sky(n * (2.0 * nv) - v) * max(sheen, vec3f(0.0));
}
`,
  ki = `// Between the eye's pass and the clear walls' over a set of rows: the groups
// the clear walls' pass is dispatched with (frame.rs \`F_SHEETS_ARGS\`), one
// for each tile of 8 x 8 pixels the eye's pass listed (eye.wgsl: counted at
// left[9]), 65535 a row, the most a dispatch takes in one dimension. A
// picture with no clear wall in sight starts no group at all.
@group(0) @binding(42) var<storage, read_write> left: array<atomic<u32>>;
@group(0) @binding(54) var<storage, read_write> fargs: array<u32>;

@compute @workgroup_size(1)
fn plan_sheets() {
  var n = atomicLoad(&left[9]);
  let cap = fargs[19];
  if cap > 0u {
    n = min(n, cap);
  }
  fargs[16] = min(n, 65535u);
  fargs[17] = (n + 65534u) / 65535u;
  fargs[18] = 1u;
}

// After a shade without paint (shade.wgsl \`//Y:\`): \`shade_paint\`'s groups
// (frame.rs \`F_PAINT_ARGS\`), one for each 32 of the painted pixels it left
// (counted at left[15]), 65535 a row.
@compute @workgroup_size(1)
fn plan_paint() {
  let groups = (atomicLoad(&left[15]) + 31u) / 32u;
  fargs[20] = min(groups, 65535u);
  fargs[21] = (groups + 65534u) / 65535u;
  fargs[22] = 1u;
}
`,
  ks = `// Pass 4, every pixel: whether its surface sees the lamp. One ray to it,
// the first hit of any solid body ending it (clear and ghosted bodies cast
// none: they are not in the solid tree). The colours (shade.wgsl) read the answer: 0 the lamp
// does not reach it, 1 it does, 2 no ray was needed (no surface, the
// surface faces away, the floor has faded there, or no shadows are drawn),
// 3 not reaching it and 4 reaching it, unsure (a part drawn from its
// formula left a stretch unproved before the answer: shapes.rs
// \`changing_cross\`).
//
// Where parts are drawn from their formula in passes of their own (\`//Q:\`,
// formula_walk.wgsl: a fitted body's refused boxes too), a ray that comes
// to such a box with no solid wall on its way waits for the box's march;
// \`lamp_again\` walks the pixels a march put back. (\`//N:\`: the lines for a
// (\`//N:\`: the lines for a walk that does not.)
// Lamp answer is stored in gbuf[i].sun (low byte: visibility, bits 16..31: blocker inst + 1).
//
// A moving picture's quad pass (\`lamp_half\`) parks its one ray the same way
// (\`//QM:\`, the browser's moving lamp built parked): the quad's pixels that
// want the answer ride in its slot's \`near\` (formula_walk.wgsl \`fjob_set_quad\`),
// lit meanwhile, and the march's answer is put to each of them (\`fsun_put\`).
//P: // The bodies to walk first (reproj_seed.wgsl; high 16 bits hold the previous blocker when \`cam.right.w == 1.0\`).
//P: @group(0) @binding(32) var seeds: texture_2d<u32>;

@compute @workgroup_size(8, 8)
fn lamp(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
  begin_group(lane, wg.x + 65536u * wg.y);
  lamp_pixel(id);
  end_group();
}
fn lamp_pixel(id: vec3u) {
  let px = pixel_of(id);
  if px.x == 0xffffffffu {
    return;
  }
  let i = px.y * cam.width + px.x;
  let g = gbuf[i];
  if (g.flags & UNFINISHED) != 0u {
    return;
  }
//Q:   fslot = slot_of(id);
//Q:   var again = false;
//Q:   if carry_in(fslot) && (fjob_flags(fslot) & F_LAMP) != 0u {
//Q:     again = true;
//Q:   }
//Q:   lamp_ray(i, px, g, again, false);
//N:   lamp_ray(i, px, g, false, false);
}
//Q: // A later round: the pixels the formula's march put back.
//Q: @compute @workgroup_size(64)
//Q: fn lamp_again(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {
//Q:   begin_group(lane, wg.x + nw.x * wg.y);
//Q:   let slot = walk_slot(gid.x + 64u * nw.x * gid.y);
//Q:   if slot != 0xffffffffu {
//Q:     fslot = slot;
//Q:     let i = pixel_at(slot);
//Q:     lamp_ray(i, vec2u(i % cam.width, i / cam.width), gbuf[i], true, true);
//Q:   }
//Q:   end_group();
//Q: }
fn lamp_ray(i: u32, px: vec2u, g: G, again: bool, later: bool) {
  let d = pixel_dir(px);
  begin_work();
  let s = seen(g, d);
  let l = lit.sun.xyz;
  var k = 2u;
  if s.hit && (lit.flags & SHADOW) != 0u && dot(s.n, l) > 0.0 && !(s.ground && faded(pixel_origin + d * s.t) >= 1.0) {
    if (lit.flags & GROUND) != 0u && l.z < 0.0 {
      k = 0u; // (a lamp below the floor lights nothing)
    } else {
      ray_from = pixel_origin + d * s.t + s.n * (lit.eps + 2.0 * held(s.t)) + l * 1e-3;
      // A box the ray comes into already in material stops it there
      // (near-real's rule, as the eye's rays have it). Without it such a box
      // let the lamp ray through, and the printer's shadows sparkled (the
      // picture review of 2026-11-14, fault 4): of the 851 lamp answers the
      // rule changes over its opening view and nine close-ups, the kernel
      // has a wall on every one; on a 1,155-body robot's nine cameras it changes none
      // (README, "The seam rule for lamp rays").
      seam = true;
      unsure_from = 1e30;
      band_from = 1e30;
      defer_from = 1e30;
//K:       // (A part drawn from its formula: any crossing stops the ray.)
//K:       cross_any = true;
      // (Cut: only what is in the half kept stops it. Off a cut face the
      // lamp is seen only across the cut, where nothing is.)
      let kept = slice_walk(ray_from, l, false);
      best = kept;
      res = no_hit();
//P:       // (The blocker this pixel's ray met in the picture before, walked first: a
//P:       // resting picture's next sample, or a moving one's. Not a walk taken up again.)
//P:       walk_first = -1;
//P:       if cam.right.w == 1.0 && lit.solid != NONE && !again {
//P:         walk_first = i32(textureLoad(seeds, vec2i(px), 0).x >> BLOCKER_SHIFT) - 1;
//P:       }
//Q:       park_begin(again, later);
//Q:       if again {
//Q:         // (What this pass does uncounted, paid for in a round after the first.)
//Q:         while !spend(16u) && more_work() {
//Q:         }
//Q:       }
      walk_scene(l, lit.solid, true);
//P:       walk_first = -1;
      if defer_from < 1e30 && (res.cell < 0 || defer_from <= res.t) && !ran_out() {
        halt = DEFER;
      }
//Q:       if (f_n > 0u || f_full) && res.cell < 0 && !ran_out() {
//Q:         // (No solid wall on its way, a box marched with a formula: the
//Q:         // pixel waits. A first walk's slot stands for its pixel alone: no
//Q:         // quad a moving picture before left in it; a later one's keeps it.)
//Q:         if !later {
//Q:           fjob_set_quad(fslot, 0u);
//Q:         }
//Q:         park(max(kept, 0.0), F_LAMP);
//Q:         end_work(i);
//Q:         return;
//Q:       }
//Q:       if later && ran_out() && fjob_quad(fslot) != 0u {
//Q:         // (A moving quad's ray out of work: its pixels stay lit, as parked.)
//Q:         return;
//Q:       }
      end_work(i);
      if ran_out() {
        gbuf[i].flags = g.flags | UNFINISHED;
        return;
      }
      // (Unsure, a part drawn from its formula left so before the answer: 3
      // stopped, 4 free.)
      band_unsure(select(1e30, res.t, res.cell >= 0), true);
      let unsure = unsure_from < 1e30 && (res.cell < 0 || unsure_from <= res.t);
      k = select(select(1u, 4u, unsure), select(0u, 3u, unsure), res.cell >= 0);
      if res.cell >= 0 && res.inst >= 0 && u32(res.inst) < BLOCKER_MAX {
        k |= (u32(res.inst) + 1u) << BLOCKER_SHIFT;
      }
      if unsure {
        atomicAdd(&left[12], 1u);
      }
    }
  }
//Q:   if later {
//Q:     // (A later round's: to the moving quad its ray stood for too.)
//Q:     fsun_put(fslot, i, k);
//Q:     return;
//Q:   }
  gbuf[i].sun = k;
}
//M: // Moving-frame half-resolution shadow pass: one shadow ray per 2x2 pixel quad,
//M: // from its first sunlit pixel (a part's before the floor's), taken from a corner
//M: // that turns each moving frame (\`cam.up.w\`: web/src/renderer.ts), so over four
//M: // frames each pixel's own ray is traced and quad boundaries do not grid-lock.
//M: // Back-facing and sky pixels keep 2, no shadow bled across to them.
//M: @compute @workgroup_size(8, 8)
//M: fn lamp_half(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
//M:   begin_group(lane, wg.x + 65536u * wg.y);
//M:   lamp_quad(id);
//M:   end_group();
//M: }
//M: fn lamp_quad(id: vec3u) {
//M:   let x0 = id.x * 2u;
//M:   let y0 = round.y0 + id.y * 2u;
//M:   let y_end = min(round.y0 + round.rows, cam.height);
//M:   if x0 >= cam.width || y0 >= y_end {
//M:     return;
//M:   }
//M:   let l = lit.sun.xyz;
//M:   let shadows = (lit.flags & SHADOW) != 0u;
//M:   let has_ground = (lit.flags & GROUND) != 0u;
//M:   let phase = u32(cam.up.w) & 3u;
//M:   // (Bit q: pixel (q & 1, q >> 1) of the quad is written; needs the lamp's answer.)
//M:   var written = 0u;
//M:   var need = 0u;
//M:   var rep = 4u;
//M:   var rep_s = Seen(false, false, 0.0, vec3f(0.0));
//M:   var rep_origin = vec3f(0.0);
//M:   var rep_d = vec3f(0.0);
//M:   var rep_px = vec2u(0u);
//M:   for (var q_raw = 0u; q_raw < 4u; q_raw++) {
//M:     let q = (q_raw + phase) & 3u;
//M:     let px = vec2u(x0 + (q & 1u), y0 + (q >> 1u));
//M:     if px.x >= cam.width || px.y >= y_end {
//M:       continue;
//M:     }
//M:     let g = gbuf[px.y * cam.width + px.x];
//M:     if (g.flags & UNFINISHED) != 0u {
//M:       continue;
//M:     }
//M:     written |= 1u << q;
//M:     if shadows && (g.inst >= 0 || has_ground) {
//M:       let d = pixel_dir(px);
//M:       if g.inst >= 0 || d.z < 0.0 {
//M:         let s = seen(g, d);
//M:         if s.hit && dot(s.n, l) > 0.0 && !(s.ground && faded(pixel_origin + d * s.t) >= 1.0) {
//M:           need |= 1u << q;
//M:           if rep == 4u || (rep_s.ground && !s.ground) {
//M:             rep = q;
//M:             rep_s = s;
//M:             rep_origin = pixel_origin;
//M:             rep_d = d;
//M:             rep_px = px;
//M:           }
//M:         }
//M:       }
//M:     }
//M:   }
//M:   var k = 2u;
//M:   if rep != 4u {
//M:     if has_ground && l.z < 0.0 {
//M:       k = 0u; // (a lamp below the floor lights nothing)
//M:     } else {
//M:       begin_work();
//M:       ray_from = rep_origin + rep_d * rep_s.t + rep_s.n * (lit.eps + 2.0 * held(rep_s.t)) + l * 1e-3;
//M:       let kept = slice_walk(ray_from, l, false);
//M:       let ri = rep_px.y * cam.width + rep_px.x;
//M:       // Fast root-AABB cull before loading temporal seeds or walking the TLAS:
//M:       // ~75% of floor quads point clear of the solid scene's root bounds and are immediately lit.
//M:       var miss_root = lit.solid == NONE || kept <= 0.0;
//M:       if !miss_root {
//M:         let root_span = node_span(cam.eye.xyz + ray_from, safe_inv(l), tlas_node(lit.solid));
//M:         miss_root = !span_meets(root_span, 0.0, kept);
//M:       }
//M:       if miss_root {
//M:         end_work(ri);
//M:         k = 1u;
//M:       } else {
//M:         seam = true;
//M:         unsure_from = 1e30;
//M:         band_from = 1e30;
//M:         defer_from = 1e30;
//M:         best = kept;
//M:         res = no_hit();
//P://M:         walk_first = -1;
//P://M:         if cam.right.w == 1.0 && lit.solid != NONE {
//P://M:           let raw = textureLoad(seeds, vec2i(rep_px), 0).x;
//P://M:           walk_first = i32(raw >> BLOCKER_SHIFT) - 1;
//P://M:         }
//QM:         // (Parked as the resting lamp's rays are: a box of a part drawn from its
//QM:         // formula waits for the march, its answer the quad's, never a pop on stop.)
//QM:         fslot = (rep_px.y - round.y0) * cam.width + rep_px.x;
//QM:         park_begin(false, false);
//M:         walk_scene(l, lit.solid, true);
//P://M:         walk_first = -1;
//QM:         if (f_n > 0u || f_full) && res.cell < 0 && !ran_out() {
//QM:           // Lit meanwhile (rounds that run out leave it so, never grey), and
//QM:           // the quad's pixels that want the answer kept in the slot.
//QM:           for (var q = 0u; q < 4u; q++) {
//QM:             if (written & (1u << q)) != 0u {
//QM:               let i = (y0 + (q >> 1u)) * cam.width + x0 + (q & 1u);
//QM:               gbuf[i].sun = select(2u, 1u, (need & (1u << q)) != 0u);
//QM:             }
//QM:           }
//QM:           fjob_set_quad(fslot, need);
//QM:           park(max(kept, 0.0), F_LAMP);
//QM:           end_work(ri);
//QM:           return;
//QM:         }
//M:         end_work(ri);
//M:         if ran_out() {
//M:           for (var q = 0u; q < 4u; q++) {
//M:             if (written & (1u << q)) != 0u {
//M:               let i = (y0 + (q >> 1u)) * cam.width + x0 + (q & 1u);
//M:               if (need & (1u << q)) == 0u {
//M:                 gbuf[i].sun = 2u;
//M:               } else if q != rep {
//M:                 leave_pixel(i);
//M:               }
//M:             }
//M:           }
//M:           return;
//M:         }
//M:         k = select(1u, 0u, res.cell >= 0);
//M:         if res.cell >= 0 && res.inst >= 0 && u32(res.inst) < BLOCKER_MAX {
//M:           k |= (u32(res.inst) + 1u) << BLOCKER_SHIFT;
//M:         }
//M:       }
//M:     }
//M:   }
//M:   for (var q = 0u; q < 4u; q++) {
//M:     if (written & (1u << q)) != 0u {
//M:       let i = (y0 + (q >> 1u)) * cam.width + x0 + (q & 1u);
//M:       gbuf[i].sun = select(2u, k, (need & (1u << q)) != 0u);
//M:     }
//M:   }
//M: }
`,
  Si = `// Short rays off the surfaces of a resting picture. Run after the lamp's
// resolves and before shade, over the same pixels. The lamp has already
// reset the high bits of gbuf[i].sun for these pixels.

const AO_WORK: u32 = 48u;
// Between native AO dispatches only, in G.flags. No per-pixel queue.
const AO_RETRY: u32 = 16u;

fn ao_hash(x: u32) -> u32 {
  var h = (x ^ (x >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  return h ^ (h >> 16u);
}

// Cosine-weighted hemisphere, with a per-pixel rotation of a progressive
// low-discrepancy sequence. The 16 directions cover the hemisphere even
// where neighbouring pixels get very different rotations. A moving picture
// (sample 0) steps along the sequence a frame (\`cam.up.w\`: web/src/renderer.ts),
// so its one ray a quad does not hold a direction still.
fn ao_dir(n: vec3f, px: vec2u) -> vec3f {
  let hash = ao_hash(px.x * 0x9e3779b9u + px.y * 0x85ebca6bu);
  let rotation = vec2f(f32(hash & 65535u), f32(hash >> 16u)) / 65536.0;
  let seq = select(lit.sample, u32(cam.up.w), lit.sample == 0u);
  let uv = fract(rotation + f32(seq) * vec2f(0.754877666, 0.569840296));
  let angle = 6.2831853 * uv.y;
  let r = sqrt(uv.x);
  let b = normalize(cross(select(vec3f(0, 0, 1), vec3f(1, 0, 0), abs(n.z) > 0.99), n));
  return n * sqrt(1.0 - uv.x) + r * (b * cos(angle) + cross(n, b) * sin(angle));
}

@compute @workgroup_size(8, GROUP_SIZE / 8u)
fn ao(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
  let px = pixel_of(id);
  if px.x == NONE || lit.solid == NONE {
    return;
  }
  let i = px.y * cam.width + px.x;
//RETRY:   if (gbuf[i].flags & AO_RETRY) == 0u { return; }
//RETRY:   gbuf[i].flags &= ~AO_RETRY;
  let g = gbuf[i];
  if (g.flags & (UNFINISHED | UNSURE)) != 0u {
    return;
  }
  let d = pixel_dir(px);
  let s = seen(g, d);
  // Leave uncertain lamp answers in their original form for the final
  // uncertainty tally, which also runs for moving pictures.
  if !s.hit || (g.sun & LAMP_MASK) > 2u {
    return;
  }
  let k = ao_cast(d, s, px, lane);
//AO:   if halt == DEFER {
//AO:     gbuf[i].flags |= AO_RETRY;
//AO:     return;
//AO:   }
  if k != 0u {
    gbuf[i].sun = g.sun | (k << AO_SHIFT);
  }
}

// How much the short ray off surface \`s\` (seen along \`d\` from pixel \`px\`)
// darkens it, 0 to 255: 0 where no ray is cast or it meets nothing.
fn ao_cast(d: vec3f, s: Seen, px: vec2u, lane: u32) -> u32 {
  // light() sets eps to 2e-5 of the scene radius. Use 5% of the
  // diagonal and the same precision-aware surface lift as the lamp.
  let reach = 5000.0 * lit.eps;
  let lift = lit.eps + 2.0 * held(s.t);
  if !(reach > lift) {
    return 0u;
  }
  let p = pixel_origin + d * s.t;
//G:   // (The floor's shade is its map's, shade.wgsl \`ground_shade_at\`: no short rays off it.)
//G:   if s.ground {
//G:     return 0u;
//G:   }
  if s.ground {
    let root = tlas_node(lit.solid);
    let world = cam.eye.xyz + p;
    // Floor pixels farther than the radius from the solids cannot see any.
    if any(world < root.lo - reach) || any(world > root.hi + reach) || faded(p) >= 1.0 {
      return 0u;
    }
  }
  let direction = ao_dir(s.n, px);
  ray_from = p + s.n * lift;
  f_lane = lane;
  spent = 0u;
  budget = AO_WORK;
  // (Cut: only what is in the half kept darkens it.)
  let kept = slice_walk(ray_from, direction, true);
  if kept < 0.0 {
    return 0u;
  }
  best = min(reach, kept);
  res = no_hit();
  unsure_from = 1e30;
  defer_from = 1e30;
  var walk: Leaves;
  leaves_from(&walk, lit.solid, direction);
  let walk_o = cam.eye.xyz + ray_from;
  loop {
    let ii = next_leaf(&walk, walk_o, clip_t, best, 0.0);
    if ii == -2 {
      return 0u;
    }
    if ii < 0 {
      break;
    }
    instance(u32(ii), direction);
    if halt != 0u {
      return 0u;
    }
  }
  if res.cell < 0 {
    return 0u;
  }
  let weight = 1.0 - smoothstep(0.0, reach, res.t);
  return u32(255.0 * weight + 0.5);
}
//M: // A moving picture's: one short ray a 2x2 quad, off its first solid
//M: // surface the lamp has answered (else its first floor), taken from a corner
//M: // that turns each frame (\`cam.up.w\`, as \`lamp_quad\`), its darkening given to
//M: // each pixel of the quad on the same surface (as solid, facing within 41
//M: // degrees, as far within 3%), and none to the others: none across an outline.
//M: @compute @workgroup_size(8, 8)
//M: fn ao_half(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
//M:   let x0 = id.x * 2u;
//M:   let y0 = round.y0 + id.y * 2u;
//M:   let y_end = min(round.y0 + round.rows, cam.height);
//M:   if x0 >= cam.width || y0 >= y_end || lit.solid == NONE {
//M:     return;
//M:   }
//M:   var ok = array<bool, 4>(false, false, false, false);
//M:   var seens: array<Seen, 4>;
//M:   var rep = 4u;
//M:   let phase = u32(cam.up.w) & 3u;
//M:   for (var q_raw = 0u; q_raw < 4u; q_raw++) {
//M:     let q = (q_raw + phase) & 3u;
//M:     let px = vec2u(x0 + (q & 1u), y0 + (q >> 1u));
//M:     if px.x >= cam.width || px.y >= y_end {
//M:       continue;
//M:     }
//M:     let g = gbuf[px.y * cam.width + px.x];
//M:     if (g.flags & (UNFINISHED | UNSURE)) != 0u || (g.sun & LAMP_MASK) > 2u {
//M:       continue;
//M:     }
//M:     let s = seen(g, pixel_dir(px));
//M:     if !s.hit {
//M:       continue;
//M:     }
//M:     ok[q] = true;
//M:     seens[q] = s;
//M:     if rep == 4u || (seens[rep].ground && !s.ground) {
//M:       rep = q;
//M:     }
//M:   }
//M:   if rep == 4u {
//M:     return;
//M:   }
//M:   let r = seens[rep];
//M:   let rpx = vec2u(x0 + (rep & 1u), y0 + (rep >> 1u));
//M:   let k = ao_cast(pixel_dir(rpx), r, rpx, lane);
//M:   if k == 0u {
//M:     return;
//M:   }
//M:   for (var q = 0u; q < 4u; q++) {
//M:     let s = seens[q];
//M:     if ok[q] && s.ground == r.ground && (s.ground || (dot(s.n, r.n) >= 0.75 && abs(s.t - r.t) <= max(0.03 * r.t, 2.0))) {
//M:       let i = (y0 + (q >> 1u)) * cam.width + x0 + (q & 1u);
//M:       gbuf[i].sun = gbuf[i].sun | (k << AO_SHIFT);
//M:     }
//M:   }
//M: }
`,
  Ai = `// The floor's ambient shade (web/src/ground.ts, lit/ground.rs): what stands on
// or hangs over the floor, as the floor sees it, kept in a small map of the
// floor (not a picture's pixels: it is the same from every eye, and made
// again only when a part moves). Two rays a texel that has anything over
// it, straight up from just under the floor and straight down from over the
// model. These find the lowest and highest surfaces, using the enclosing
// cells for formula parts. Store the interval (the slab) in units of the
// map's \`half\` to fit a half-float. \`ground_gather\` (lit/ground_ao.wgsl)
// turns nearby slabs into the fraction of studio light they block.
// The shade (shade.wgsl \`//G:\`) dims the floor by that fraction.

// The map: a square of the floor, \`half\` each way from \`centre\` (mm).
struct Ground {
  centre: vec2f,
  half: f32,
  floor: f32,
//CACHE:   reuse: f32,
}
@group(0) @binding(33) var<uniform> ground_map: Ground;
@group(0) @binding(31) var ground_slab: texture_storage_2d<rgba16float, write>;

// Nothing over a texel: its slab's low side (lit/ground_ao.wgsl \`NONE\`).
const GROUND_NONE: f32 = 1000.0;

// Web playback: a complete ray that missed or hit a stationary body also
// gives the nearest hit among just the stationary bodies. Keep that distance
// (negative for a miss, zero to walk everything), and the ceiling it used.
// A nearer moving hit leaves any known stationary answer intact.
//CACHE: struct GroundHits { up: f32, down: f32, ceiling: f32 }
//CACHE: @group(0) @binding(34) var<storage, read_write> ground_hits: array<GroundHits>;
//CACHE: var<private> ground_reuse: bool;
//CACHE: var<private> stationary: f32;

// How far along the ray from \`o\` (the world's, mm) the first solid surface
// is, within \`reach\`; below zero: none.
fn ground_ray(o: vec3f, dir: vec3f, far: f32) -> f32 {
  begin_work();
  ray_from = o - cam.eye.xyz;
  seam = true;
  unsure_from = 1e30;
  band_from = 1e30;
  defer_from = 1e30;
  // (Cut: only what is in the half kept shades the floor.)
  best = min(slice_walk(ray_from, dir, false), far);
//CACHE:   ground_reuse = stationary != 0.0;
//CACHE:   if stationary > 0.0 { best = min(best, stationary); }
  res = no_hit();
  walk_scene(dir, lit.solid, false);
//CACHE:   if res.cell < 0 {
//CACHE:     if !ground_reuse { stationary = -1.0; }
//CACHE:     return stationary;
//CACHE:   }
//CACHE:   if insts[u32(res.inst)].lo.w == 0.0 { stationary = res.t; }
  return select(-1.0, res.t, res.cell >= 0);
}

@compute @workgroup_size(8, 8)
fn ground_cast(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
  begin_group(lane, wg.x + 65536u * wg.y);
  let n = textureDimensions(ground_slab);
  if id.x < n.x && id.y < n.y {
    var slab = vec2f(GROUND_NONE, 0.0);
    var outside = vec2f(0.0);
//CACHE:     let index = id.x + n.x * id.y;
//CACHE:     let cache = arrayLength(&ground_hits) >= n.x * n.y;
//CACHE:     var next: GroundHits;
    if lit.solid != NONE {
      let root = tlas_node(lit.solid);
      let xy = ground_map.centre + ((vec2f(id.xy) + 0.5) / vec2f(n) * 2.0 - 1.0) * ground_map.half;
      // (Off the floor's own plane: a part standing on it has a face there.)
      let lift = 0.01 + 100.0 * lit.eps;
      let tall = root.hi.z - ground_map.floor + 2.0 * lift;
      if all(xy >= root.lo.xy) && all(xy <= root.hi.xy) && tall > 0.0 {
//CACHE:         var last: GroundHits;
//CACHE:         if cache && ground_map.reuse != 0.0 { last = ground_hits[index]; }
//CACHE:         let same = last.ceiling == root.hi.z;
//CACHE:         // The way up starts at the floor even when the ceiling moves.
//CACHE:         // Keep a hit still within reach. A miss needs the same reach.
//CACHE:         let within = last.up > 0.0 && last.up < tall;
//CACHE:         stationary = select(0.0, last.up, same || within);
        let up = ground_ray(vec3f(xy, ground_map.floor - lift), vec3f(0.0, 0.0, 1.0), tall);
//CACHE:         next = GroundHits(stationary, 0.0, root.hi.z);
        if up >= 0.0 {
//CACHE:           stationary = select(0.0, last.down, same);
          let down = ground_ray(vec3f(xy, root.hi.z + lift), vec3f(0.0, 0.0, -1.0), tall);
//CACHE:           next.down = stationary;
          // (The way down missed what the way up met, a sheet edge-on: a slab of no height.)
          let low = max(up - lift, 0.0);
          let top = select(low, max(tall - down - lift, low), down >= 0.0);
          slab = vec2f(low, top) / ground_map.half;
        }
      } else {
        // Which side of the solid bounds this empty texel lies on, per axis.
        outside = select(vec2f(0.0), vec2f(1.0), xy > root.hi.xy) - select(vec2f(0.0), vec2f(1.0), xy < root.lo.xy);
      }
    }
//CACHE:     if cache { ground_hits[index] = next; }
    textureStore(ground_slab, vec2i(id.xy), vec4f(slab, outside));
  }
  end_group();
}
`,
  Ii = `// Pass 5, every pixel: its colour. The surface the earlier passes found (or
// the floor), its look, whether it sees the lamp (lamp.wgsl), the open sky by
// formula, the clear walls in front, the tone curve. The light is
// the C++ look's light.h's (in git), formula for formula, for the frame \`one\` draws with
// flags mcwsg and no jitter (the lamp is then one point: a sharp shadow).
@group(0) @binding(25) var<storage, read> veil: array<Veil>;
// image[0..lay.sum_at]: RGBA8 pixels (alpha 0: not drawn, unfinished; its colour is an
// older picture's); image[lay.sum_at..]: vec4f resting sum (4 words/pixel), or in a browser's
// moving picture (\`//W:\`, sample 0, no sum) what the display's history keys each pixel by:
// 2 words a pixel (web/src/display.wgsl \`hit_of\`).
@group(0) @binding(26) var<storage, read_write> image: array<u32>;
//I: @group(0) @binding(28) var studio_env: texture_cube<f32>;
//I: @group(0) @binding(29) var studio_samp: sampler;
//G: // The floor's ambient shade (lit/ground.wgsl): a map of the floor under the
//G: // model, \`half\` each way from \`centre\`, of how much of the studio's light
//G: // what stands on it and hangs over it keeps off each place.
//G: struct Ground {
//G:   centre: vec2f,
//G:   half: f32,
//G:   floor: f32,
//G: }
//G: @group(0) @binding(33) var<uniform> ground_map: Ground;
//G: @group(0) @binding(30) var ground_shade: texture_2d<f32>;
//G: const FLOOR_KEY: f32 = 0.52;
//G: fn ground_shade_at(p: vec3f) -> f32 {
//G:   let uv = (cam.eye.xy + p.xy - ground_map.centre) / (2.0 * ground_map.half) + 0.5;
//G:   // (None past the map's edge, and none of its last texels' smeared beyond it.)
//G:   let off = max(abs(uv.x - 0.5), abs(uv.y - 0.5));
//G:   if !(off < 0.5) {
//G:     return 0.0;
//G:   }
//G:   let kept = textureSampleLevel(ground_shade, studio_samp, uv, 0.0).r * (1.0 - smoothstep(0.44, 0.5, off));
//G:   // (Slightly tighter contact curve: parts touching the sweep anchor firmly while overhead parts stay soft.)
//G:   return 1.0 - pow(clamp(1.0 - kept, 0.0, 1.0), 1.85);
//G: }

fn sum_load(i: u32) -> vec4f {
  let b = lay.sum_at + 4u * i;
  return vec4f(bitcast<f32>(image[b]), bitcast<f32>(image[b + 1u]), bitcast<f32>(image[b + 2u]), bitcast<f32>(image[b + 3u]));
}
fn sum_store(i: u32, v: vec4f) {
  let b = lay.sum_at + 4u * i;
  image[b] = bitcast<u32>(v.x);
  image[b + 1u] = bitcast<u32>(v.y);
  image[b + 2u] = bitcast<u32>(v.z);
  image[b + 3u] = bitcast<u32>(v.w);
}
//W: // What the display (web/src/display.wgsl \`hit_of\`) keys pixel \`i\`'s
//W: // history by: its solid hit, or the front of its veil where nothing solid
//W: // shows through it or the veil hides most of it (a solid behind clear
//W: // glass keeps its own parallax), as depth and instance (1e30, -1: none; an
//W: // unfinished pixel, none), so it reads two words a pixel, not the G-buffer
//W: // and the veil.
//W: const VEIL_KEY_TINT: f32 = 0.5;
//W: fn src_meta(i: u32, g: G) {
//W:   var t = 1e30;
//W:   var inst = -1;
//W:   if (g.flags & UNFINISHED) == 0u {
//W:     t = g.t;
//W:     inst = g.inst;
//W:     if (g.flags & 1u) != 0u {
//W:       let vt = veil[i].front_t;
//W:       let vi = veil[i].front_inst;
//W:       let tint = veil[i].tint;
//W:       if vi >= 0 && (inst < 0 || (vt < t && max(tint.x, max(tint.y, tint.z)) < VEIL_KEY_TINT)) {
//W:         t = vt;
//W:         inst = vi & ~i32(UNSURE_HIT | VEIL_EXIT);
//W:       }
//W:     }
//W:     if inst < 0 {
//W:       t = 1e30;
//W:     }
//W:   }
//W:   image[lay.sum_at + 2u * i] = bitcast<u32>(t);
//W:   image[lay.sum_at + 2u * i + 1u] = bitcast<u32>(inst);
//W: }
fn sky_rough_at(idx: u32) -> vec3f {
  return bitcast<vec3f>(tables[(lay.sky >> 2u) + idx].xyz);
}

const PI: f32 = 3.14159265;
// The lamp is a little warm against the sky's blue, as daylight is.
const WARM: vec3f = vec3f(1.0, 0.95, 0.86);

struct Surf {
  p: vec3f,  // from the eye
  n: vec3f,
  base: vec3f,
  metal: f32,
  rough: f32,
  // A grain's lines (\`grained\`): along \`t\`, the mirror part blurred across
  // them by \`-aniso\` more and along them by as much less. 0: no lines.
  t: vec3f,
  aniso: f32,
}

// How a surface returns light arriving along l towards the eye along v: a
// matte part (not for metals) plus a mirror part blurred by roughness (GGX,
// Smith, Schlick).
fn returns(s: Surf, v: vec3f, l: vec3f) -> vec3f {
  let nl = dot(s.n, l);
  let nv_raw = dot(s.n, v);
  // (An eye straight down the lamp's ray from behind: no half-way direction.)
  let vl = v + l;
  let hh = dot(vl, vl);
  if nl <= 0.0 || nv_raw <= 0.0 || hh <= 1e-12 {
    return vec3f(0.0);
  }
  let nv = max(nv_raw, 1e-4);
  let nl_s = max(nl, 1e-4);
  let h = vl * inverseSqrt(hh);
  let nh = dot(s.n, h);
  let vh = max(dot(v, h), 0.0);
  let a = s.rough * s.rough;
  let a2 = a * a;
  let q = nh * nh * (a2 - 1.0) + 1.0;
  var D = a2 / (PI * q * q);
  var Gs = 0.5 / (nl_s * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl_s * nl_s));
//B:   if s.aniso != 0.0 {
//B:     // (Burley's stretched GGX: brushed metal's highlight is a streak across its lines.)
//B:     let at = max(a * (1.0 + s.aniso), 1e-3);
//B:     let ab = max(a * (1.0 - s.aniso), 1e-3);
//B:     let b_ax = cross(s.n, s.t);
//B:     let w = vec3f(ab * dot(s.t, h), at * dot(b_ax, h), at * ab * nh);
//B:     let k = at * ab / dot(w, w);
//B:     D = at * ab * k * k / PI;
//B: //I:     let tv = dot(s.t, v);
//B: //I:     let bv = dot(b_ax, v);
//B: //I:     let tl = dot(s.t, l);
//B: //I:     let bl = dot(b_ax, l);
//B: //I:     let lv = nl_s * length(vec3f(at * tv, ab * bv, nv));
//B: //I:     let ll = nv * length(vec3f(at * tl, ab * bl, nl_s));
//B: //I:     Gs = 0.5 / max(lv + ll, 1e-5);
//B:   }
  let fr = pow5(1.0 - vh);
  let f0 = f0_of(s);
  let F = f0 + (vec3f(1.0) - f0) * fr;
  var matte = s.base * ((1.0 - s.metal) / PI);
//I:   // (What the mirror part returns of this light the matte part cannot,
//I:   // plus Disney/Burley rough-diffuse retro-reflection for matte plastics, rubber and FR-4.)
//I:   let fd90 = 0.5 + 2.0 * s.rough * vh * vh;
//I:   let fd = (1.0 + (fd90 - 1.0) * pow5(1.0 - nl_s)) * (1.0 + (fd90 - 1.0) * pow5(1.0 - nv));
//I:   matte *= (vec3f(1.0) - F) * fd;
  return (matte + F * (D * Gs)) * nl;
}
// Mirror strength over all directions, without rays (Karis's fit): f0
// times x, plus y.
fn sheen_ab(s: Surf, v: vec3f) -> vec2f {
  let nv = max(dot(s.n, v), 0.0);
  let r = s.rough;
  let c0 = 1.0 - r;
  let c1 = -0.0275 * r + 0.0425;
  let c2 = -0.572 * r + 1.04;
  let c3 = 0.022 * r - 0.04;
  let a004 = min(c0 * c0, exp2(-9.28 * nv)) * c0 + c1;
  return vec2f(-1.04 * a004 + c2, 1.04 * a004 + c3);
}
//I: // What a clear coat (\`shade\`'s, over paint and anodising) returns of light
//I: // arriving along l towards the eye along v: \`returns\` for a smooth
//I: // dielectric of no colour (f0 0.04, no matte part, no grain), to the bit.
//I: fn coat_returns(n: vec3f, v: vec3f, l: vec3f, rough: f32) -> f32 {
//I:   let nl = dot(n, l);
//I:   let nv_raw = dot(n, v);
//I:   let vl = v + l;
//I:   let hh = dot(vl, vl);
//I:   if nl <= 0.0 || nv_raw <= 0.0 || hh <= 1e-12 {
//I:     return 0.0;
//I:   }
//I:   let nv = max(nv_raw, 1e-4);
//I:   let nl_s = max(nl, 1e-4);
//I:   let h = vl * inverseSqrt(hh);
//I:   let nh = dot(n, h);
//I:   let a = rough * rough;
//I:   let a2 = a * a;
//I:   let q = nh * nh * (a2 - 1.0) + 1.0;
//I:   let D = a2 / (PI * q * q);
//I:   let Gs = 0.5 / (nl_s * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl_s * nl_s));
//I:   let F = 0.04 + 0.96 * pow5(1.0 - max(dot(v, h), 0.0));
//I:   return F * (D * Gs) * nl;
//I: }
//I: // An edge's light. A real part's edges are broken (a file's pass, a tumble,
//I: // a small chamfer): a sliver of surface that turns from one face to the next
//I: // and so mirrors some softbox whichever way its faces point, and at an
//I: // outline turns edge-on to the eye, where every material is a mirror. It is
//I: // what draws a dark part's form in a photograph. The exact shape has none,
//I: // so the shading gives each sharp edge a break of EDGE_MM, as much of it as
//I: // a pixel holds (close up: all of the pixel; a whole machine in view: next
//I: // to none), from the four pixels beside this one, never the shape, its hits
//I: // or its shadows:
//I: // - a fold outwards whose two faces show (found from its left and upper
//I: //   side: a pixel wide): the normal turned to the fold's middle;
//I: // - an outline (the next pixel's surface is another part's behind, or
//I: //   none): some of the light from behind the part, which the break's last
//I: //   turn mirrors (\`RIM\`);
//I: // - a fold inwards, or a part just in front: dimmed, as the bottom of a
//I: //   corner is.
//I: const EDGE_MM: f32 = 0.35;
//I: // How much of the studio behind it an outline's pixel mirrors. A look, not
//I: // a measure: Schlick's rise over what shows of a round break of EDGE_MM is
//I: // a tenth or so, over a third of the break's width.
//I: const RIM: f32 = 0.22;
//I: struct Edge {
//I:   n: vec3f,     // a fold outwards: the other face's normal (towards the eye)
//I:   ridge: f32,   // and how sharp it is, 0 to 1
//I:   rim: vec2f,   // an outline: the pixels' steps out of the part across it, added up (whole numbers)
//I:   crease: f32,  // a fold inwards, a part just in front: how much, 0 to 1
//I:   lamp: bool,   // the fold's other face sees the lamp
//I: }
//I: fn edge_at(px: vec2u, p: vec3f, n: vec3f, d: vec3f, inst: i32, t: f32) -> Edge {
//I:   var e = Edge(vec3f(0.0), 0.0, vec2f(0.0), 0.0, false);
//I:   let tol = 4.0 * select(t, cam.eye.w, cam.eye.w > 0.0) * cam.scale / f32(cam.height);
//I:   // (How far over the floor, where there is one: a part meets it in a fold inwards.)
//I:   let over = select(1e30, abs(cam.eye.z + p.z - lit.sky_e.w), (lit.flags & GROUND) != 0u);
//I:   // (\`pixel_dir\`'s ray before it is made a unit, and a pixel's step of it each way.)
//I:   let fx = (2.0 * (f32(px.x) + 0.5) / f32(cam.width) - 1.0) * cam.aspect * cam.scale;
//I:   let fy = (1.0 - 2.0 * (f32(px.y) + 0.5) / f32(cam.height)) * cam.scale;
//I:   let dd = cam.fwd.xyz + cam.right.xyz * fx + cam.up.xyz * fy;
//I:   let sx = cam.right.xyz * (2.0 * cam.aspect * cam.scale / f32(cam.width));
//I:   let sy = cam.up.xyz * (-2.0 * cam.scale / f32(cam.height));
//I:   let facing = max(abs(dot(n, d)), 0.25);
//I:   // (A band of rows drawn a submission at a time: the rows under it are an
//I:   // older picture's until theirs is, unless every band has already filled gbuf.)
//I:   let y_end = i32(select(cam.height, min(round.y0 + round.rows, cam.height), round.listed == 0u && (round.spare.x & ROUND_GBUF_READY) == 0u));
//I:   for (var k = 0u; k < 4u; k++) {
//I:     let off = vec2i(select(0, 1 - i32(k & 2u), (k & 1u) == 0u), select(0, 1 - i32(k & 2u), (k & 1u) != 0u));
//I:     let q = vec2i(px) + off;
//I:     if q.x < 0 || q.y < 0 || q.x >= i32(cam.width) || q.y >= y_end {
//I:       continue;
//I:     }
//I:     let Q = &gbuf[u32(q.y) * cam.width + u32(q.x)];
//I:     if ((*Q).flags & UNFINISHED) != 0u {
//I:       continue;
//I:     }
//I:     let hop = vec2f(off);
//I:     if (*Q).inst < 0 {
//I:       // (Nothing solid: the backdrop, or the floor.)
//I:       if over < 2.0 * tol {
//I:         e.crease = 1.0;
//I:       } else {
//I:         e.rim += hop;
//I:       }
//I:       continue;
//I:     }
//I:     let dq0 = dd + sx * hop.x + sy * hop.y;
//I:     let dq = select(dq0 * inverseSqrt(dot(dq0, dq0)), d, cam.eye.w > 0.0);
//I:     let tq = (*Q).t;
//I:     var nq = vec3f((*Q).nx, (*Q).ny, (*Q).nz);
//I:     nq = select(nq, -nq, dot(nq, dq) > 0.0);
//I:     let dp = select(dq * tq - p, d * (tq - t) + (sx * hop.x + sy * hop.y) * cam.eye.w, cam.eye.w > 0.0);
//I:     // (Two faces that meet between the pixels: each point within a pixel
//I:     // or two, as the other face shows it, of the other's plane. Else one
//I:     // is in front of the other.)
//I:     if abs(dot(dp, n)) * max(abs(dot(nq, dq)), 0.25) <= tol && abs(dot(dp, nq)) * facing <= tol {
//I:       let sharp = smoothstep(0.03, 0.3, 1.0 - dot(n, nq));
//I:       if dot(dp, nq - n) <= 0.0 {
//I:         e.crease = max(e.crease, sharp);
//I:       } else if k < 2u && (*Q).inst == inst && sharp > e.ridge {
//I:         let sun = (*Q).sun & LAMP_MASK;
//I:         e.ridge = sharp;
//I:         e.n = nq;
//I:         e.lamp = ((lit.flags & SHADOW) == 0u || (sun != 0u && sun != 3u)) && dot(nq, lit.sun.xyz) > 0.0;
//I:       }
//I:     } else if tq > t {
//I:       // (Behind it the part itself, a bore's far wall, a seam's floor: no
//I:       // studio's light comes round from there.)
//I:       if (*Q).inst != inst {
//I:         e.rim += hop;
//I:       }
//I:     } else {
//I:       // (Within 6 mm in front: a plate on a plate, a screw's head on its seat.)
//I:       e.crease = max(e.crease, 0.6 * (1.0 - smoothstep(0.0, 6.0, t - tq)));
//I:     }
//I:   }
//I:   return e;
//I: }
// Where a pixel's paint is read, in its body's millimetres (the frame its
// paint is written in): where the ray meets the body (the eye and the ray in
// the body's grid units, \`insts\`, as the first pass put them), then \`inward\`
// mm into the material, against the normal \`n\` that faces the eye.
//
// Not at the hit itself, which is on either side of the surface: a crossing
// is closed to within 2 µm (the browser's moving picture, cross_sampling.wgsl
// \`cross_fast\`). Over a face two pieces of a paint end on (a heatsink cut by
// the shroud's cap, both topped at one height) the two are equally near, and
// the paint (std.ink \`paint\`) is the heatsink's; just under it, the cap's.
// Read at the hit, the face was one or the other pixel by pixel: rings. Just
// inside, the point is in one piece and out of the other by twice \`inward\`.
fn paint_point(g: G, d: vec3f, n: vec3f, inward: f32) -> vec3f {
  let I = &insts[u32(g.inst)];
  let og = vec3f((*I).m0.w, (*I).m1.w, (*I).m2.w) + vec3f(dot((*I).m0.xyz, pixel_origin), dot((*I).m1.xyz, pixel_origin), dot((*I).m2.xyz, pixel_origin));
  let dg = vec3f(dot((*I).m0.xyz, d), dot((*I).m1.xyz, d), dot((*I).m2.xyz, d));
  let ng = vec3f(dot((*I).m0.xyz, n), dot((*I).m1.xyz, n), dot((*I).m2.xyz, n)) * (*I).unit.xyz;
  return (*I).lo.xyz + (og + dg * g.t) * (*I).unit.xyz - ng * (inward * inverseSqrt(max(dot(ng, ng), 1e-30)));
}
// How far in the paint is read (\`paint_point\`): a tenth of a pixel, and at
// least 4 µm: past a moving crossing's 2 µm and a single's rounding of a
// depth far from the eye (a resting picture's hits are within nanometres:
// tests/lit.rs \`pieces_ending_on_one_face_paint_it_one_colour\`), and far
// under any piece drawn to be seen (a fan's blade is half a millimetre).
fn paint_inward(t: f32) -> f32 {
  return max(0.004, 0.1 * select(t, cam.eye.w, cam.eye.w > 0.0) * 2.0 * cam.scale / f32(cam.height));
}

// A look's seventh number (looks.rs \`Finish\`): its grain (bits 0..2; the
// body's axis it follows, 2..4; how steep, 4..12) and the light it gives of
// itself (12..24: common.wgsl \`glow_of\`).
const GRAIN: u32 = 3u;
// A lattice point's height in -1..1.
fn grain_hash(c: vec3i) -> f32 {
  let h = bitcast<vec3u>(c) * vec3u(73856093u, 19349663u, 83492791u);
  var x = h.x ^ h.y ^ h.z;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  x = x ^ (x >> 16u);
  return f32(x >> 8u) * (2.0 / 16777216.0) - 1.0;
}
// How smooth noise slopes at x, from the eight lattice points round x
// (Quilez's value noise's derivatives; the grain wants no height).
fn grain_slope(x: vec3f) -> vec3f {
  let i = floor(x);
  let f = x - i;
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let c = vec3i(i);
  let a = grain_hash(c);
  let b = grain_hash(c + vec3i(1, 0, 0));
  let cc = grain_hash(c + vec3i(0, 1, 0));
  let d = grain_hash(c + vec3i(1, 1, 0));
  let e = grain_hash(c + vec3i(0, 0, 1));
  let ff = grain_hash(c + vec3i(1, 0, 1));
  let g = grain_hash(c + vec3i(0, 1, 1));
  let h = grain_hash(c + vec3i(1, 1, 1));
  let k1 = b - a;
  let k2 = cc - a;
  let k3 = e - a;
  let k4 = a - b - cc + d;
  let k5 = a - cc - e + g;
  let k6 = a - b - e + ff;
  let k7 = -a + b + cc - d + e - ff - g + h;
  return du * vec3f(
    k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z,
    k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x,
    k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y,
  );
}
// A grain (looks.rs \`GRAINS\`) turns the shading's normal, never the shape:
// the hit, its shadow and its occlusion stay the exact surface's. Brushed:
// fine lines along the body's axis; turned: rings around it; blasted: an
// even stipple. Two scales of it, each faded out as it nears a pixel's
// width on the surface (what it would alias into; wider where the surface
// turns away from the eye), its slopes then a little more roughness. Lines
// blur the mirror across them (\`Surf.aniso\`).
fn grained(s: ptr<function, Surf>, g: G, d: vec3f, t: f32, finish: u32) {
  let kind = finish & GRAIN;
  let ax = (finish >> 2u) & 3u;
  let steep = f32((finish >> 4u) & 255u) * (0.25 / 255.0);
  let period = select(select(0.12, 0.18, kind == 2u), 0.15, kind == 1u);
  // (A pixel's width where the ray lands, stretched along the surface as it
  // turns away: up to ten times, past which the grain is gone anyway.)
  let facing = max(abs(dot((*s).n, d)), 0.1);
  let pixel = max(select(t, cam.eye.w, cam.eye.w > 0.0) * 2.0 * cam.scale / f32(cam.height) / facing, 1e-7);
  let ii = u32(g.inst);
  var n = normalize((*s).n);
  var axis = vec3f(0.0);
  // Both scales already under a pixel (the second is finer still): no slope,
  // all of it roughness, and the body's place and axes unread (the many
  // pixels of a whole model in view): what the loop below gives with every
  // \`keep\` 0, to the bit.
  let amp1 = steep * 0.6;
  var lost = steep * steep + amp1 * amp1;
  if period <= pixel {
    if kind != 3u {
      // (Only the one axis the lines follow: a row of \`insts\`' map to its grid.)
      if ax == 0u {
        axis = insts[ii].m0.xyz;
      } else if ax == 1u {
        axis = insts[ii].m1.xyz;
      } else {
        axis = insts[ii].m2.xyz;
      }
      axis = normalize(axis);
    }
  } else {
    let I = &insts[ii];
    let e = select(select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), ax == 1u), vec3f(1.0, 0.0, 0.0), ax == 0u);
    // (A body's axes where the eye is: the rows of \`insts\`' map to its grid.)
    let r0 = normalize((*I).m0.xyz);
    let r1 = normalize((*I).m1.xyz);
    let r2 = normalize((*I).m2.xyz);
    axis = r0 * e.x + r1 * e.y + r2 * e.z;
    // Brushed: slow along the axis; turned: slow across it.
    let stretch = select(select(vec3f(1.0), mix(vec3f(0.025), vec3f(1.0), e), kind == 2u), mix(vec3f(1.0), vec3f(0.025), e), kind == 1u);
    // (\`body_point\`, from the one read of the body above.)
    let og = vec3f((*I).m0.w, (*I).m1.w, (*I).m2.w) + vec3f(dot((*I).m0.xyz, pixel_origin), dot((*I).m1.xyz, pixel_origin), dot((*I).m2.xyz, pixel_origin));
    let dg = vec3f(dot((*I).m0.xyz, d), dot((*I).m1.xyz, d), dot((*I).m2.xyz, d));
    let bp = (*I).lo.xyz + (og + dg * g.t) * (*I).unit.xyz;
    var slope = vec3f(0.0);
    lost = 0.0;
    var p = period;
    var amp = steep;
    for (var o = 0u; o < 2u; o++) {
      let keep = smoothstep(1.0, 3.0, p / pixel);
      if keep > 0.0 {
        slope += grain_slope(bp * stretch / p + f32(o) * 17.31) * stretch * (amp * keep);
      }
      lost += amp * amp * (1.0 - keep * keep);
      p *= 0.37;
      amp *= 0.6;
    }
    let gw = r0 * slope.x + r1 * slope.y + r2 * slope.z;
    n = normalize((*s).n - (gw - (*s).n * dot(gw, (*s).n)));
  }
  (*s).n = n;
  // (Lines' slopes are mostly their streak already: \`Surf.aniso\`, \`streaked\`.)
  (*s).rough = min(sqrt((*s).rough * (*s).rough + select(0.5, 0.15, kind != 3u) * lost), 1.0);
  if kind != 3u {
    let along = select(cross(axis, n), axis - n * dot(axis, n), kind == 1u);
    let l = length(along);
    if l > 0.2 {
      (*s).t = along / l;
      (*s).aniso = -0.55 * smoothstep(0.2, 0.5, l);
    }
  }
}

// What lines (\`grained\`) mirror: their grooves scatter the mirror across them
// (along \`b\`), so three mirrors fanned across the lines, each blurred as the
// surface is (sharper taps measured darker and gappier: three thin copies of a
// softbox, not one wide streak), each dimmed where it dips below the true
// surface \`n0\` (where it would see the part, not the sky) and the three then
// shared out again among those left: a silhouette keeps the centre's light.
// The centre's own dip is the caller's.
fn streaked(s: Surf, v: vec3f, n0: vec3f) -> vec3f {
  let b = cross(s.n, s.t);
  let spread = abs(s.aniso) * clamp(s.rough * 1.45, 0.11, 0.58);
  var sum = vec3f(0.0);
  var weight = 0.0;
  for (var k = -2; k <= 2; k++) {
    let frac = f32(k) * 0.5;
    let m = normalize(s.n + (frac * spread) * b);
    let d = m * (2.0 * dot(m, v)) - v;
    let under = clamp(1.0 + 1.2 * dot(d, n0), 0.0, 1.0);
    let kw = select(select(0.11, 0.22, abs(k) == 1), 0.34, k == 0);
    let w = kw * under * under;
    sum += mirrored(d, s.rough) * w;
    weight += w;
  }
  return sum / max(weight, 1e-4);
}
// The sky a part of roughness \`r\` mirrors in direction \`d\`, from the table
// (or the prefiltered HDR studio softbox cubemap when //I: is enabled: its
// faces are written for the very direction a lookup sends, studio_env.wgsl
// \`cube_dir\`).
fn mirrored(d: vec3f, r: f32) -> vec3f {
//I:   return textureSampleLevel(studio_env, studio_samp, d, clamp(r, 0.0, 1.0) * 6.0).rgb;
//I:   /*
  let hs = 361.0;
  let rs = 17.0;
  let u = clamp((asin(clamp(d.z, -1.0, 1.0)) / PI + 0.5) * (hs - 1.0), 0.0, hs - 1.0);
  let w = clamp(r, 0.0, 1.0) * (rs - 1.0);
  let j = min(u32(u), 359u);
  let k = min(u32(w), 15u);
  let fu = u - f32(j);
  let frac = w - f32(k);
  let base = select(17u * 361u, 0u, (lit.flags & GROUND) != 0u) + k * 361u + j;
  let a = mix(sky_rough_at(base), sky_rough_at(base + 1u), fu);
  let b = mix(sky_rough_at(base + 361u), sky_rough_at(base + 362u), fu);
  return mix(a, b, frac);
//I:   */
}
//I: fn studio_floor_base() -> vec3f {
//I:   if lay.spare0 == 1u { return vec3f(0.011, 0.013, 0.018); }
//I:   if lay.spare0 == 2u { return vec3f(0.52, 0.50, 0.47); }
//I:   return vec3f(0.72, 0.73, 0.75);
//I: }
//I: fn studio_backdrop(d: vec3f) -> vec3f {
//I:   let fb = studio_floor_base();
//I:   let base = (WARM * (lit.sun.w * lit.sun.z) + lit.sky_e.xyz) * (fb / PI);
//I:   let grad = clamp(d.z * 0.5 + 0.5, 0.0, 1.0);
//I:   let edge = select(POOL_EDGE, 0.72, lay.spare0 == 1u);
//I:   return base * (edge * mix(0.90, 1.08, grad));
//I: }
//I: // The pool of light a part stands in on the sweep: the floor a little
//I: // brighter under it and dimmer away from it, as far as where it has faded
//I: // into the backdrop (\`faded\`), which is as dim as the pool's edge. So the
//I: // part sits in the picture's brightest place and not in an even grey.
//I: const POOL_EDGE: f32 = 0.90;
//I: fn studio_pool(p: vec3f) -> f32 {
//I:   let q = cam.eye.xyz + p - lit.centre.xyz;
//I:   let x = min(1.0, sqrt(q.x * q.x + q.y * q.y) / lit.centre.w);
//I:   let edge = select(POOL_EDGE, 0.72, lay.spare0 == 1u);
//I:   let peak = select(1.06, 1.02, lay.spare0 == 1u);
//I:   return mix(peak, edge, smoothstep(0.08, 1.0, x));
//I: }
// The floor with nothing on it: the floor fades into this far away, so
// there is no horizon, only what the machine does to the floor.
fn backdrop() -> vec3f {
  return (WARM * (lit.sun.w * lit.sun.z) + lit.sky_e.xyz) * (0.42 / PI);
}
// Film-like roll-off (Narkowicz's fit of ACES), then the display's curve.
fn film(c: vec3f) -> vec3f {
  return clamp(c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
//I: // Studio PBR Neutral tone map (Khronos PBR Neutral + smooth AgX-style highlight
//I: // desaturation): preserves deep blacks on anodised aluminium and rubber without
//I: // milky lift, keeps exact hues on PETG/FR-4/anodising, and rolls bright metallic
//I: // speculars and LEDs cleanly to luminous white with zero hue skew.
//I: fn studio_neutral(lin: vec3f) -> vec3f {
//I:   var c = max(lin, vec3f(0.0));
//I:   let lo = min(c.x, min(c.y, c.z));
//I:   let offset = select(0.018, 0.45 * (lo - 6.25 * lo * lo), lo < 0.08);
//I:   c = max(c - vec3f(offset), vec3f(0.0));
//I:   let peak = max(c.x, max(c.y, c.z));
//I:   const START: f32 = 0.68;
//I:   if peak > START {
//I:     let d = 1.0 - START;
//I:     let new_peak = 1.0 - (d * d) / (peak + d - START);
//I:     c *= new_peak / peak;
//I:     let g = 1.0 - 1.0 / (0.15 * (peak - new_peak) + 1.0);
//I:     c = mix(c, vec3f(new_peak), g);
//I:   }
//I:   return clamp(c, vec3f(0.0), vec3f(1.0));
//I: }
fn curve(lin: vec3f) -> vec3f {
//I:   let x = studio_neutral(lin);
//I:   return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, 12.92 * x, x <= vec3f(0.0031308));
//I:   /*
  let x = film(lin);
  return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, 12.92 * x, x <= vec3f(0.0031308));
//I:   */
}

// The mirror's strength head on (Schlick's f0): a dielectric's 4%, a metal's own colour.
fn f0_of(s: Surf) -> vec3f {
  return vec3f(0.04) * (1.0 - s.metal) + s.base * s.metal;
}
// What surface \`s\` returns towards the eye along \`v\`: the lamp where it sees
// it (\`sunlit\`), the sky and the studio, less what its short rays found in
// the way (\`sun\`'s, \`//A:\`), and on the floor its map's shade (\`//G:\`).
// \`n0\`: the surface's own normal, which a grain turns \`s.n\` from (its coat
// lies on \`n0\`). \`shadowed\`: another part keeps the lamp off it. \`blur\`: the
// least roughness it mirrors the studio with (an edge's break).
fn shade_solid(s: Surf, v: vec3f, n0: vec3f, ground: bool, sunlit: bool, shadowed: bool, blur: f32, sun: u32) -> vec3f {
  var lamp = vec3f(0.0);
  if sunlit {
    lamp = returns(s, v, lit.sun.xyz);
  }
  // The sky as if nothing were in the way: its matte part and its mirror
  // part, blurred by the part's roughness.
  let k = 0.5 + 0.5 * s.n.z;
  var e = sky(vec3f(0.0, 0.0, -1.0)) * PI * (1.0 - k) + lit.sky_e.xyz * k;
//I:   // Studio floor bounce matches the actual studio sweep (dark sweep in Dark Studio,
//I:   // bright luminous sweep in Lightbox) instead of legacy daytime floor bounce.
//I:   let floor_e = (WARM * (lit.sun.w * max(lit.sun.z, 0.0)) + lit.sky_e.xyz) * studio_floor_base() * 0.85;
//I:   e = floor_e * (1.0 - k) + lit.sky_e.xyz * k;
  var diffuse = s.base * e * ((1.0 - s.metal) / PI);
//I:   if !ground {
//I:     let env_diff = mirrored(s.n, 1.0) * (0.55 * PI);
//I:     diffuse = s.base * mix(e, env_diff, 0.55) * ((1.0 - s.metal) / PI);
//I:   }
  let refl_dir = s.n * (2.0 * dot(s.n, v)) - v;
  var env_refl = vec3f(0.0);
//B:   if s.aniso != 0.0 {
//B:     env_refl = streaked(s, v, n0);
//B:   } else {
  var env_rough = s.rough;
//I:   env_rough = max(env_rough, blur);
  env_refl = mirrored(refl_dir, env_rough);
//B:   }
//B:   // (A mirror the grain turned below the true surface sees the part, not the sky.)
//B:   let under = clamp(1.0 + 1.2 * dot(refl_dir, n0), 0.0, 1.0);
//B:   env_refl *= under * under;
  let ab = sheen_ab(s, v);
  let f0 = f0_of(s);
  var reflection = (f0 * ab.x + vec3f(ab.y)) * env_refl;
//I:   if !ground {
//I:     // What the mirror part returns the matte part cannot: a matte
//I:     // surface's edges are not lit twice over (Karis's fit, f0 0.04).
//I:     // And what a rough metal returns in more than one bounce among its
//I:     // facets, which one GGX bounce leaves out and which keeps rough
//I:     // aluminium from going grey (Fdez-Aguera 2019).
//I:     diffuse *= 1.0 - (0.04 * ab.x + ab.y);
//I:     reflection *= vec3f(1.0) + f0 * (1.0 / max(ab.x + ab.y, 0.5) - 1.0);
//I:     // A thin clear coat over smooth paint and anodising, over any grain:
//I:     // its own sharp mirror and highlight, and what it mirrors the layer
//I:     // under it does not get. Fades out on bare metals so raw aluminium,
//I:     // steel, brass and copper keep full unattenuated metallic reflectance.
//I:     let w = 0.3 * (1.0 - smoothstep(0.2, 0.6, s.rough)) * (1.0 - 0.85 * smoothstep(0.7, 0.95, s.metal));
//I:     if w > 0.0 {
//I:       let coat_rough = max(s.rough * 0.35, 0.05);
//I:       let coat = (0.04 + 0.96 * pow5(1.0 - max(dot(n0, v), 0.0))) * w;
//I:       let rc = n0 * (2.0 * dot(n0, v)) - v;
//I:       diffuse *= 1.0 - coat;
//I:       reflection = reflection * (1.0 - coat) + mirrored(rc, coat_rough) * coat;
//I:       // (The lamp's light crosses the coat twice, in along l and out
//I:       // along v, and loses what it mirrors each way.)
//I:       let coat_l = (0.04 + 0.96 * pow5(1.0 - max(dot(n0, lit.sun.xyz), 0.0))) * w;
//I:       lamp *= (1.0 - coat) * (1.0 - coat_l);
//I:       if sunlit {
//I:         lamp += vec3f(coat_returns(n0, v, lit.sun.xyz, coat_rough) * w);
//I:       }
//I:     }
//I:   }
//I:   if !ground && shadowed {
//I:     // In another part's shadow: what keeps the lamp off a place keeps
//I:     // some of the studio's light off it too (it is near, and in the
//I:     // way of the sky by the lamp). Without rays of its own to say how
//I:     // much: 0.7 of it left, so the inside of a machine is dimmer than
//I:     // its outside and a shadow on a part is one. (A mirror's own, less:
//I:     // what it mirrors is one way, mostly not the way of the lamp.)
//I:     diffuse *= 0.7;
//I:     reflection *= mix(1.0, 0.7, smoothstep(0.08, 0.5, s.rough));
//I:   }
//A:   var occlusion = f32((sun >> AO_SHIFT) & 255u) * (0.8 / 255.0);
//A: //G:   // (The floor's shade is its map's alone, \`ground_shade_at\`: its short rays are not cast, ao.wgsl \`ao_cast\`.)
//A: //G:   occlusion = select(occlusion, 0.0, ground);
//A: //I:   if occlusion > 0.0 {
//A: //I:     let vis = clamp(1.0 - occlusion * 1.12, 0.0, 1.0);
//A: //I:     // Jimenez multi-bounce colored diffuse AO keeps crevices on anodised parts and PETG rich in hue.
//A: //I:     let ao_a = 2.0404 * s.base - vec3f(0.3324);
//A: //I:     let ao_b = -4.7951 * s.base + vec3f(0.6417);
//A: //I:     let ao_c = 2.7552 * s.base + vec3f(0.6903);
//A: //I:     let diff_ao = clamp(vis * (vis * (vis * ao_a + ao_b) + ao_c), vec3f(0.0), vec3f(1.0));
//A: //I:     // Lagarde/Frostbite specular occlusion darkens metallic crevices, heatsink fins, and bores realistically.
//A: //I:     let nv_ao = max(dot(s.n, v), 0.0);
//A: //I:     let spec_ao = clamp(pow(nv_ao + vis, exp2(-16.0 * s.rough - 1.0)) - 1.0 + vis, 0.0, 1.0);
//A: //I:     diffuse *= diff_ao;
//A: //I:     reflection *= mix(0.22, 1.0, mix(vis, spec_ao, 0.72));
//A: //I:   }
//A: //I:   /*
//A:   diffuse *= 1.0 - occlusion;
//A:   reflection *= 1.0 - occlusion * smoothstep(0.08, 0.65, s.rough);
//A: //I:   */
//G:   if ground {
//G:     // The sweep is lit as a photographer lights one: mostly by the
//G:     // studio from all round, the lamp only FLOOR_KEY of what it gives a
//G:     // part (the rest of its light on the floor comes from all round
//G:     // too: an open floor is as bright as it was). So the lamp's shadow
//G:     // is a light one, and what grounds a part is the soft shade under
//G:     // and round it: the studio's light the part itself keeps off.
//G:     // (Of the lamp's matte light alone: its highlight on a glossy floor is the lamp's.)
//G:     // (\`dim\`, not the pass's own name: web/src/shaders.ts \`liveWgsl\` keeps what a name reads.)
//G:     let dim = ground_shade_at(s.p);
//G:     // (The lamp's matte light as \`returns\` has it: less what the floor mirrors of it.)
//G:     let vl = v + lit.sun.xyz;
//G:     let matte = 0.96 * (1.0 - pow5(1.0 - max(dot(v, vl) * inverseSqrt(max(dot(vl, vl), 1e-12)), 0.0)));
//G:     let fill = s.base * (max(lit.sun.z, 0.0) * matte * (1.0 - FLOOR_KEY) / PI);
//G:     diffuse += fill * WARM * lit.sun.w;
//G:     if sunlit {
//G:       lamp = max(lamp - fill, vec3f(0.0));
//G:     }
//G:     diffuse *= 1.0 - dim;
//G:     reflection *= 1.0 - dim;
//G:     lamp *= 1.0 - 0.52 * dim;
//G:   }
//I:   if ground {
//I:     // (The pool: of the floor's matte light, and damped floor glare in Dark Studio so the
//I:     // obsidian sweep stays sleek without a bright grey circular spotlight blob.)
//I:     let pool = studio_pool(s.p);
//I:     diffuse *= pool;
//I:     lamp *= pool;
//I:     reflection *= select(1.0, 0.28, lay.spare0 == 1u);
//I:   }
  return lamp * WARM * lit.sun.w + diffuse + reflection;
}

//Y: // A group's painted pixels (\`shade_pixel\`): how many, each's place among
//Y: // them, and where they are put in \`left\`, all together.
//Y: var<workgroup> wg_paint_n: atomic<u32>;
//Y: var<workgroup> wg_paint_base: u32;
//Y: var<private> paint_k: u32 = 0xffffffffu;
@compute @workgroup_size(8, GROUP_SIZE / 8u)
fn shade(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
  begin_group(lane, wg.x + 65536u * wg.y);
  // (This round's pixels, and not one left unfinished: common.wgsl \`Round\`.)
  let px = pixel_of(id);
  // When shade shares round 0 with trace, skip shading if any pixel was left
  // unfinished so edge_at only runs after every neighbour in gbuf is final.
  if BOUNDED && (round.spare.x & ROUND_DEFER_SHADE) != 0u && atomicLoad(&left[0]) != 0u {
    if id.x == 0u && id.y == 0u {
      atomicStore(&left[4], 1u);
    }
  } else if px.x != 0xffffffffu {
    shade_pixel(px);
  }
//Y:   // The group's painted pixels side by side in \`left\`, one count added for
//Y:   // them all: a group of \`shade_paint\` is then neighbours on the screen, which
//Y:   // mostly share a leaf of their paint, not the 64 that took a place first.
//Y:   // (A group's memory starts at 0.)
//Y:   workgroupBarrier();
//Y:   if lane == 0u {
//Y:     let n = atomicLoad(&wg_paint_n);
//Y:     if n > 0u {
//Y:       wg_paint_base = atomicAdd(&left[PAINTED], n);
//Y:     }
//Y:   }
//Y:   workgroupBarrier();
//Y:   if paint_k != 0xffffffffu {
//Y:     atomicStore(&left[LEFT_AT + wg_paint_base + paint_k], px.y * cam.width + px.x);
//Y:   }
  end_group();
}
//K: // The painted pixels a shade without paint left (\`//Y:\`, web/src/shader_plan.ts), 32 a
//K: // group and packed tight: the 2% of a picture that is painted, scattered, would
//K: // otherwise hold every group of the whole picture's shade to its slowest lane and
//K: // the paint's registers. 32, not 64: half the group's memory for the
//K: // interpreter's registers (interp.wgsl \`F_LANES\`), twice the groups a core
//K: // holds. Its groups are planned by \`plan_paint\` (plan_sheets.wgsl).
//K: @compute @workgroup_size(32)
//K: fn shade_paint(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
//K:   let group = wg.x + 65535u * wg.y;
//K:   begin_group(lane, group);
//K:   let k = group * 32u + lane;
//K:   if k < atomicLoad(&left[PAINTED]) {
//K:     let i = atomicLoad(&left[LEFT_AT + k]);
//K:     shade_pixel(vec2u(i % cam.width, i / cam.width));
//K:   }
//K:   end_group();
//K: }
fn shade_pixel(px: vec2u) {
  let i = px.y * cam.width + px.x;
  let g = gbuf[i];
//W:   if lit.sample == 0u {
//W:     src_meta(i, g);
//W:   }
  if (g.flags & UNFINISHED) != 0u {
    // (Not drawn in this submission; a later round draws it. The first
    // picture of a sum empties its sum, so nothing of another picture's is
    // left in it where none of this one's comes. Its colour, an older
    // picture's, is marked so: alpha 0.)
    image[i] &= 0x00ffffffu;
    if lit.sample == 1u {
      sum_store(i, vec4f(0.0));
    }
    return;
  }
  let d = pixel_dir(px);
  let v = -d;
  let seen = seen(g, d);
  let hit = seen.hit;
  let ground = seen.ground;
  var s: Surf;
  s.n = seen.n;
  var finish = 0u;
  if ground {
    s.base = vec3f(0.42);
    s.metal = 0.0;
    s.rough = 0.9;
//I:     s.base = studio_floor_base();
//I:     s.rough = select(0.78, 0.38, lay.spare0 == 1u);
  } else if hit {
    let l = look_at(g.look);
//Y:     // Painted: left to \`shade_paint\`, which draws it with its paint after
//Y:     // this pass (one word a pixel, up from \`LEFT_AT\`: a browser's \`left\`
//Y:     // holds no pixel for a later round).
//Y:     if bitcast<u32>(l.spare.y) != 0u {
//Y:       paint_k = atomicAdd(&wg_paint_n, 1u);
//Y:       return;
//Y:     }
    s.base = l.base;
    s.metal = l.metal;
    s.rough = l.rough;
//K:     // Paint a field gives on a part drawn from its formula (src/shapes.rs):
//K:     // the look's eighth number is k + 1, part k's paint made shader code,
//K:     // run where the ray lands; a channel it does not give is the look's.
//K:     // Paid for first, a unit a step (and eight for its channels),
//K:     // as any work of a submission is (common.wgsl); refused, the pixel
//K:     // is drawn in a later round.
//K:     _ = geo_word(0u); // (bound whatever the paint reads: lit/mod.rs)
//K:     let kp = bitcast<u32>(l.spare.y);
//K:     if kp != 0u {
//K:       let bp = paint_point(g, d, seen.n, paint_inward(seen.t));
//K:       // (Unbounded, a browser's: nothing to pay, nothing refused.)
//K:       if BOUNDED {
//K:         let cost = changing_units(changing_paint_steps(kp - 1u, bp), 1u) + 8u;
//K:         begin_work();
//K:         while !spend(cost) && more_work() {
//K:         }
//K:         end_work(i);
//K:         if ran_out() {
//K:           image[i] &= 0x00ffffffu;
//K:           if lit.sample == 1u {
//K:             sum_store(i, vec4f(0.0));
//K:           }
//K:           return;
//K:         }
//K:       }
//K:       let c = changing_paint(kp - 1u, bp);
//K:       let rgb = linear(clamp(vec3f(c[0], c[1], c[2]), vec3f(0.0), vec3f(1.0)));
//K:       s.base = select(s.base, rgb, vec3<bool>(c[0] > -1e29, c[1] > -1e29, c[2] > -1e29));
//K:       s.metal = select(s.metal, clamp(c[3], 0.0, 1.0), c[3] > -1e29);
//K:       s.rough = select(s.rough, max(clamp(c[4], 0.0, 1.0), 0.08), c[4] > -1e29);
//K:     }
    finish = u32(l.spare.x);
//B:     if (finish & GRAIN) != 0u {
//B:       grained(&s, g, d, seen.t, finish);
//B:     }
  }
  s.p = pixel_origin + d * seen.t;
  var c = backdrop();
//I:   c = studio_backdrop(d);
//I:   var edge = Edge(vec3f(0.0), 0.0, vec2f(0.0), 0.0, false);
//I:   var edge_cover = 0.0;
//I:   if hit && !ground {
//I:     // (How much of the pixel a break of EDGE_MM is.)
//I:     edge_cover = clamp(EDGE_MM * f32(cam.height) / max(select(seen.t, cam.eye.w, cam.eye.w > 0.0) * 2.0 * cam.scale, 1e-6), 0.0, 1.0);
//I:     edge = edge_at(px, s.p, seen.n, d, g.inst, seen.t);
//I:   }
  if hit {
    // The lamp, unless the lamp pass found something solid between it and
    // here, or the true surface faces away from it: the lamp pass sends no
    // ray from there (2), and a grain may turn the shading's normal to it.
    // (Without shadows, SHADOW unset, nothing is shadowed: quality.ts's \`performance\`.)
    let lighting = g.sun;
    var direct = lighting;
    direct &= LAMP_MASK;
    let shadowed = (lit.flags & SHADOW) != 0u && (direct == 0u || direct == 3u);
    let sunlit = !shadowed && dot(seen.n, lit.sun.xyz) > 0.0;
    c = shade_solid(s, v, seen.n, ground, sunlit, shadowed, 0.0, lighting);
//I:     // A fold outwards: its break, \`ridge\` of the pixel, shaded as a face at
//I:     // the fold's middle (it mirrors every way between its faces' ways: a
//I:     // wide blur, and no grain's streak across it), lit where either face
//I:     // sees the lamp, and mixed in as the share of the pixel it is: so a
//I:     // break keeps its light however coarsely the picture is drawn.
//I:     let ridge = edge.ridge * edge_cover;
//I:     let mid = seen.n + edge.n;
//I:     if ridge > 0.0 && dot(mid, mid) > 1e-6 {
//I:       var break_s = s;
//I:       break_s.n = normalize(mid);
//I:       break_s.aniso = 0.0;
//I:       let edge_blur = mix(0.42, 0.22, s.metal);
//I:       let lit_break = shade_solid(break_s, v, break_s.n, false, sunlit || edge.lamp, shadowed && !edge.lamp, edge_blur, lighting);
//I:       c = mix(c, lit_break, ridge);
//I:     }
//I:     if !ground {
//I:       c *= 1.0 - 0.36 * edge.crease * edge_cover;
//I:       // An outline's break turns edge-on to the eye, and mirrors the
//I:       // studio from behind the part, a little to the outline's side.
//I:       // (Not a round part's limb: its own shading has that already. Nor
//I:       // a pixel with outlines on opposite sides, which add up to none.)
//I:       let rl = dot(edge.rim, edge.rim);
//I:       let sharp = smoothstep(0.15, 0.5, dot(seen.n, v)) * edge_cover;
//I:       if rl > 0.5 && sharp > 0.0 {
//I:         let side = (cam.right.xyz * edge.rim.x - cam.up.xyz * edge.rim.y) * inverseSqrt(rl);
//I:         let rim_k = select(RIM, 0.30, lay.spare0 == 1u);
//I:         c += mirrored(normalize(d + side * 0.45), 0.28) * (vec3f(1.0) - f0_of(s)) * (rim_k * sharp);
//I:       }
//I:     }
    // Light of its own (an LED's lens): neither shadowed nor occluded.
    if finish >= 4096u {
      c += s.base * glow_of(finish);
    }
    if ground {
      let f = faded(s.p);
      var bg = backdrop();
//I:       bg = studio_backdrop(d);
      c = c * (1.0 - f) + bg * f;
    }
  }
  if (g.flags & 1u) != 0u {
    c = veil[i].glare + veil[i].tint * c;
  }
  // One very bright pixel is held to 20 (as \`one\` holds a sample).
  let m = max(c.x, max(c.y, c.z));
  if m > 20.0 {
    c = c * (20.0 / m);
  }
  // A single lens and grain pattern across the whole picture, even when drawn in tiles.
  var film_px = px;
  var film_size = vec2u(cam.width, cam.height);
//W:   if round.more.z != 0u {
//W:     film_px += round.more.xy;
//W:     film_size = round.more.zw;
//W:   }
//I:   // A lens's fall-off towards the picture's corners: clean bright sweep in Lightbox, subtle studio frame in Dark.
//I:   let vg = (vec2f(film_px) + 0.5) / vec2f(film_size) - 0.5;
//I:   let vig = select(0.05, 0.11, lay.spare0 == 1u);
//I:   c *= 1.0 - vig * smoothstep(0.08, 0.5, dot(vg, vg));
  var shown = curve(c * lit.exposure);
  // At rest the window draws the picture again from eyes moved by parts of
  // a pixel and shows the mean (view.rs): each pixel becomes the share of
  // it each thing covers, as the screen's colours are mixed.
  if lit.sample == 1u {
    sum_store(i, vec4f(shown, 1.0));
  } else if lit.sample > 1u {
    let a = sum_load(i) + vec4f(shown, 1.0);
    sum_store(i, a);
    shown = a.xyz / a.w;
  }
  // Rounded to the screen's 256 levels at a point of its own in each pixel
  // (interleaved gradient noise, Jimenez 2014), not always at the half: a
  // gradient that changes by one level over hundreds of pixels, as the floor
  // fading into the backdrop, is then a fine grain, not rings. The same in
  // every picture of a pixel, so the moving picture stays the resting one.
  var grain = fract(52.9829189 * fract(0.06711056 * f32(film_px.x) + 0.00583715 * f32(film_px.y)));
//W:   // (The browser's moving picture is rounded at the half: its display
//W:   // dithers it once, at the display's own size, display.wgsl; a grain here
//W:   // would be scaled up and dithered over again.)
//W:   if lit.sample == 0u {
//W:     grain = 0.5;
//W:   }
  let o = vec3u(clamp(255.0 * shown + grain, vec3f(0.0), vec3f(255.0)));
  image[i] = o.x | (o.y << 8u) | (o.z << 16u) | 0xff000000u;
}
`,
  dt = `// Parts drawn from their formula, marched in passes of their own (README,
// "Formulas in a pass of their own"). The walk of the boxes (the eye's and
// the lamp's passes, \`//Q:\` lines) runs no formula: where a ray comes to a
// box of such a part it notes the box and goes on, and the pixel waits.
// Then the march (formula_march.wgsl) runs the boxes of every waiting
// pixel, each box's stretch cut in as many pieces as the GPU has threads
// to spare, all at once in passes of small shaders; and a last pass
// settles each pixel or puts it back for another round of the walk, which
// passes every box marched before.
//
// Which boxes a round marches: of the boxes of formula parts the ray comes
// to that no earlier round marched, the first few by (earliest possible
// hit, box entry, instance, record). A cap can hit at the cut, before its
// box entry. The first box left out bounds the walk and settling (\`q\`).
// How many: F_KFIRST in the first round, twice as many each round after,
// as far as the boxes' room (\`fbox\`) holds for every pixel the round walks,
// at most F_KMOST. Room is handed out to a pixel at the first such box it
// comes to; where there is none left, the pixel keeps none this round and
// is walked again in the next (a round's waiting pixels hold room, not
// every pixel of the picture).

// What a pixel's rounds know (a slot each pixel of a submission's set; 36
// bytes, frame.rs \`FormulaJob\`).
struct FJob {
  q: f32,        // nearest possible hit of a box not kept (1e30: none)
  unsure: f32,   // the nearest a box was left unsure, so far
  best: f32,     // the nearest hit so far (1e30: none)
  near: f32,     // (the eye) where the nearest clear body's bounds begin
  packed: u32,   // flags (bits 0..4) | n (bits 5..9) | base (bits 10..31)
  dtin: f32,     // the key of the last box marched: where the ray came in,
  dinst: u32,    // its instance,
  drec: u32,     // its record
  band: f32,     // shader.wgsl \`band_from\`, so far
}
const F_MARCHED: u32 = 1u;  // boxes up to the key d are done
const F_LAMP: u32 = 2u;     // a lamp's ray (any crossing stops it)
const F_MARCHED_CAP: u32 = 4u; // the resume key's earliest hit is at the cut
const F_EYE_DONE: u32 = 8u; // (carried) the eye's answer is in gbuf, the lamp's is waited on

struct FLay {
  cap: u32,
  carry_cap: u32,
  box_cap: u32,
  job_at: u32,
  list_at: u32,
  carry_at: u32,
  box_at: u32,
  bin_at: u32, // fbin: a stage-0 march's boxes by group (fbin_scatter), box_cap words after fbox
}
@group(0) @binding(49) var<uniform> flay: FLay;
// Packed formula scratch: [fjob | flist | fcarry | fbox | fbin] at offsets in \`flay\`.
@group(0) @binding(50) var<storage, read_write> fmem: array<u32>;
// Packed formula atomics: [fctl (0..16) | the march's groups (16..112) | fres (112..)].
@group(0) @binding(52) var<storage, read_write> fatom: array<atomic<u32>>;
// The dispatches' sizes (x, y, z, and a spare): the walk's, the march's,
// the proving march's, the settling's, (the clear walls' and the paint's,)
// the binning's and each group's march (a buffer of their own: a dispatch
// may not bind the one it reads its size from).
@group(0) @binding(54) var<storage, read_write> fargs: array<u32>;

const F_JOB: u32 = 9u;
const F_FLAGS_MASK: u32 = 31u;
const F_N_SHIFT: u32 = 5u;
const F_N_MASK: u32 = 31u;
const F_BASE_SHIFT: u32 = 10u;
const F_BOX: u32 = 8u;
const F_RES_AT: u32 = 112u;
const F_CAP: u32 = 0x40000000u;
const F_REC: u32 = 0x3fffffffu;
const F_REFUSED: u32 = 1u;
const F_STARTED_IN: u32 = 2u;
const F_CUR: u32 = 0u;
const F_N: u32 = 1u;
const F_PARKED: u32 = 3u;
const F_PROOF: u32 = 4u;
const F_M1: u32 = 5u;
const F_M2: u32 = 6u;
const F_K: u32 = 7u;
const F_ROUND: u32 = 8u;
const F_BLOCKS: u32 = 9u;
const F_USED: u32 = 10u; // bits 0..7: rounds that ran; bit 31: fbox overflowed
// A stage-0 march of several groups' shaders marches each group's boxes
// alone (lit/mod.rs \`Marches::bin\`): how many each (F_GCNT), where its
// run of fbin begins (F_GOFF), and where its next box goes (F_GCUR).
const F_MAX_GROUPS: u32 = 32u;
const F_GCNT: u32 = 16u;
const F_GOFF: u32 = 48u;
const F_GCUR: u32 = 80u;
const F_KFIRST: u32 = 4u;
const F_KMOST: u32 = 31u;
const F_WALK_ARGS: u32 = 0u;
const F_MARCH_ARGS: u32 = 4u;
const F_PROOF_ARGS: u32 = 8u;
const F_SETTLE_ARGS: u32 = 12u;
const F_BIN_ARGS: u32 = 24u;
const F_GROUP_ARGS: u32 = 28u; // F_MAX_GROUPS of them
// Each group's normals, a thread a waiting slot where its group kept boxes,
// else none (F_MAX_GROUPS of them; only where \`fargs\` has room: the web
// player's, lit/mod.rs's has none and runs every normal on F_SETTLE_ARGS).
const F_NORM_ARGS: u32 = 156u;
const CARRIED: u32 = 0x80000000u;
const F_INF: u32 = 0x7f800000u;

fn fcap() -> u32 {
  return flay.cap;
}
fn fcarry_cap() -> u32 {
  return flay.carry_cap;
}
fn fboxes() -> u32 {
  return flay.box_cap;
}
fn fjob_base(slot: u32) -> u32 {
  return flay.job_at + slot * F_JOB;
}
fn fjob_pack(flags: u32, n: u32, base: u32) -> u32 {
  return (flags & F_FLAGS_MASK) | ((n & F_N_MASK) << F_N_SHIFT) | (base << F_BASE_SHIFT);
}
fn fjob_flags_of(p: u32) -> u32 {
  return p & F_FLAGS_MASK;
}
fn fjob_n_of(p: u32) -> u32 {
  return (p >> F_N_SHIFT) & F_N_MASK;
}
fn fjob_base_of(p: u32) -> u32 {
  return p >> F_BASE_SHIFT;
}
fn fjob_load(slot: u32) -> FJob {
  let b = fjob_base(slot);
  return FJob(
    bitcast<f32>(fmem[b]),
    bitcast<f32>(fmem[b + 1u]),
    bitcast<f32>(fmem[b + 2u]),
    bitcast<f32>(fmem[b + 3u]),
    fmem[b + 4u],
    bitcast<f32>(fmem[b + 5u]),
    fmem[b + 6u],
    fmem[b + 7u],
    bitcast<f32>(fmem[b + 8u]),
  );
}
fn fjob_flags(slot: u32) -> u32 {
  return fmem[fjob_base(slot) + 4u] & F_FLAGS_MASK;
}
fn fjob_set_flags(slot: u32, v: u32) {
  let idx = fjob_base(slot) + 4u;
  fmem[idx] = (fmem[idx] & ~F_FLAGS_MASK) | (v & F_FLAGS_MASK);
}
fn fjob_set_near(slot: u32, v: f32) {
  fmem[fjob_base(slot) + 3u] = bitcast<u32>(v);
}
// A lamp's \`near\`: F_QUAD | a moving quad's pixels that want its answer
// (lamp.wgsl \`lamp_quad\`), or 0.
const F_QUAD: u32 = 0x80000000u;
fn fjob_set_quad(slot: u32, need: u32) {
  fmem[fjob_base(slot) + 3u] = select(0u, F_QUAD | (need & 15u), need != 0u);
}
fn fjob_quad(slot: u32) -> u32 {
  let q = fmem[fjob_base(slot) + 3u];
  return select(0u, q, (q & F_QUAD) != 0u);
}
// The lamp's answer \`k\` for the pixel \`i\` of \`slot\`, and for every pixel of its
// quad that wants it where its ray stood for a moving quad.
fn fsun_put(slot: u32, i: u32, k: u32) {
  gbuf[i].sun = k;
  let quad = fjob_quad(slot);
  if quad == 0u {
    return;
  }
  // (The quads begin on the band's even rows: lamp.wgsl \`lamp_quad\`.)
  let x0 = (i % cam.width) & ~1u;
  let y = i / cam.width;
  let y0 = round.y0 + ((y - round.y0) & ~1u);
  for (var q = 0u; q < 4u; q++) {
    if (quad & (1u << q)) != 0u {
      gbuf[(y0 + (q >> 1u)) * cam.width + x0 + (q & 1u)].sun = k;
    }
  }
}
fn fjob_set_n(slot: u32, v: u32) {
  let idx = fjob_base(slot) + 4u;
  fmem[idx] = (fmem[idx] & ~(F_N_MASK << F_N_SHIFT)) | ((v & F_N_MASK) << F_N_SHIFT);
}
fn flist_at(i: u32) -> u32 {
  return flay.list_at + i;
}
fn fres_at(r: u32) -> u32 {
  return F_RES_AT + r;
}

// The walk's: the slot, where its boxes go and how many it may keep, how
// many it keeps, the last of them by key, where the first not kept
// begins, and the key of the last box marched.
var<private> fslot: u32;
var<private> f_base: u32;
var<private> f_k: u32 = 1u;
// The round's own k (\`F_K\`: every walk's alike), which the march strides by; a
// pixel short of room may keep fewer (\`park_offer\`), never more.
var<private> f_k_round: u32 = 1u;
var<private> f_n: u32 = 0u;
// No room was left for its boxes: none kept, walked again next round.
var<private> f_full: bool = false;
var<private> fm_key: FKey;
var<private> fm_at: u32;
var<private> fq: f32 = 1e30;
var<private> fd_have: bool = false;
var<private> fd_key: FKey;
// The flags the rounds before left.
var<private> f_was: u32 = 0u;

struct FKey {
  earliest: f32,
  tin: f32,
  inst: u32,
  rec: u32, // includes F_CAP for saving and restoring the resume key
}

fn fkey(tin: f32, ii: u32, rec: u32, at_cut: f32) -> FKey {
  return FKey(select(tin, min(tin, at_cut), (rec & F_CAP) != 0u), tin, ii, rec & (F_REC | F_CAP));
}

fn fkey_before(a: FKey, b: FKey) -> bool {
  if a.earliest != b.earliest {
    return a.earliest < b.earliest;
  }
  if a.tin != b.tin {
    return a.tin < b.tin;
  }
  if a.inst != b.inst {
    return a.inst < b.inst;
  }
  return (a.rec & F_REC) < (b.rec & F_REC);
}

// The next single above x (x finite): a box that begins exactly where the
// first not kept begins is still met.
fn f_above(x: f32) -> f32 {
  if x >= 1e30 {
    return x;
  }
  return bitcast<f32>(bitcast<u32>(x) + select(1u, 0xffffffffu, x < 0.0));
}

fn fbox_at(rec: u32) -> u32 {
  return flay.box_at + rec * F_BOX;
}
fn fbox_key(b: u32, at_cut: f32) -> FKey {
  return fkey(bitcast<f32>(fmem[b + 4u]), fmem[b + 5u], fmem[b + 6u], at_cut);
}

// try_box (\`//Q:\`): a box of a part drawn from its formula, which the ray
// comes into \`tin\` from where it starts. Kept if among the f_k first by
// key; the first not kept bounds the walk. (A box met twice, its body
// walked again with more work, may be kept twice: it is marched twice,
// and the rest is as it would be.)
fn park_offer(ii: u32, rec: u32, tin: f32, p: vec3f, span: f32, entered: bool, cap: bool) {
  let key = fkey(tin, ii, rec | select(0u, F_CAP, cap), clip_t);
  if fd_have && !fkey_before(fd_key, key) {
    return; // (marched in an earlier round)
  }
  if f_n == 0u && !f_full {
    // (The pixel's room, at its first such box. Where half the room is taken a
    // pixel keeps one box, where a quarter is two: a view inside a part drawn
    // from its formula, every pixel at its boxes, walks more pixels a round,
    // each fewer boxes, rather than leave most for a round that may not come.
    // Where room is plenty, as many as ever. The room's last few, to the last.)
    let room = fboxes();
    let used = atomicLoad(&fatom[F_BLOCKS]);
    if f_k > 1u && used >= (room >> 1u) {
      f_k = 1u;
    } else if f_k > 2u && used >= (room >> 2u) {
      f_k = 2u;
    } else if f_k > 4u && used >= (room >> 3u) {
      f_k = 4u;
    }
    f_base = atomicAdd(&fatom[F_BLOCKS], f_k);
    if f_base < room && f_base + f_k > room {
      f_k = room - f_base;
      f_full = false;
    } else {
      f_full = f_base + f_k > room;
    }
  }
  if f_full || (f_n >= f_k && !fkey_before(key, fm_key)) {
    fq = min(fq, key.earliest);
    best = min(best, f_above(fq));
    return;
  }
  var at = f_n;
  let replaced = f_n >= f_k;
  if replaced {
    at = fm_at;
    fq = min(fq, fm_key.earliest);
    best = min(best, f_above(fq));
  } else {
    f_n++;
  }
  let b = fbox_at(f_base + at);
  fmem[b] = bitcast<u32>(p.x);
  fmem[b + 1u] = bitcast<u32>(p.y);
  fmem[b + 2u] = bitcast<u32>(p.z);
  fmem[b + 3u] = bitcast<u32>(span);
  fmem[b + 4u] = bitcast<u32>(tin);
  fmem[b + 5u] = ii;
  fmem[b + 6u] = key.rec | (u32(entered) << 31u);
  fmem[b + 7u] = fslot;
  // The last kept, by key.
  if replaced {
    fm_key = key;
    fm_at = at;
    for (var k = 0u; k < f_n; k++) {
      let kept = fbox_key(fbox_at(f_base + k), clip_t);
      if fkey_before(fm_key, kept) {
        fm_key = kept;
        fm_at = k;
      }
    }
  } else if f_n == 1u || fkey_before(fm_key, key) {
    fm_key = key;
    fm_at = at;
  }
}

// Binned as the walk parks them (the web player, 2 to 8 groups' shaders):
// at the end of fmem, past each group's run of box_cap words of fbin, a
// byte a formula (its group, 0xff none) and then two words, how many
// formulas the bytes tell (0: not binned here; \`fbin_*\` or one shader) and
// where the bytes begin. lit/mod.rs's fmem ends at fbin: never binned here.
fn f_direct_bin() -> bool {
  let n = arrayLength(&fmem);
  return n > flay.bin_at + flay.box_cap + 2u && fmem[n - 2u] > 0u;
}
fn f_group_lut(fid: u32) -> u32 {
  let n = arrayLength(&fmem);
  if fid >= fmem[n - 2u] {
    return 0xffffffffu;
  }
  return (fmem[fmem[n - 1u] + (fid >> 2u)] >> ((fid & 3u) * 8u)) & 0xffu;
}

// A walk begins: nothing kept; in a later round, the key of the last box
// marched and what the rounds before knew (\`again\`). \`later\`: a later
// round's walk.
fn park_begin(again: bool, later: bool) {
  f_n = 0u;
  f_full = false;
  // (A moving picture's first walk keeps twice as many where the room is
  // large: its rounds are few. A resting one's, F_KFIRST, as ever.)
  let k_first = select(F_KFIRST, 2u * F_KFIRST, (round.spare.x & ROUND_FAST_CROSS) != 0u && fboxes() >= 262144u);
  f_k = select(k_first, max(atomicLoad(&fatom[F_K]), 1u), later);
  f_k_round = f_k;
  fq = 1e30;
  fd_have = false;
  f_was = 0u;
  if again {
    let j = fjob_load(fslot);
    let fl = fjob_flags_of(j.packed);
    fd_have = (fl & F_MARCHED) != 0u;
    fd_key = fkey(j.dtin, j.dinst, j.drec | select(0u, F_CAP, (fl & F_MARCHED_CAP) != 0u), clip_t);
    unsure_from = j.unsure;
    band_from = j.band;
    f_was = fl;
  }
}

// The walk done, boxes to march: the pixel waits on the march's list (or,
// where none could be kept, on the next walk's).
fn park(best_so_far: f32, flags: u32) {
  let jb = fjob_base(fslot);
  let fl = flags | (f_was & (F_MARCHED | F_MARCHED_CAP));
  fmem[jb] = bitcast<u32>(fq);
  fmem[jb + 1u] = bitcast<u32>(unsure_from);
  fmem[jb + 8u] = bitcast<u32>(band_from);
  fmem[jb + 2u] = bitcast<u32>(best_so_far);
  if f_n == 0u {
    fmem[jb + 4u] = fjob_pack(fl, 0u, 0u);
    let next = 1u - (atomicLoad(&fatom[F_CUR]) & 1u);
    fmem[flist_at(next * fcap() + atomicAdd(&fatom[F_N + next], 1u))] = fslot;
    return;
  }
  fmem[jb + 4u] = fjob_pack(fl, f_n, f_base);
  atomicStore(&fatom[F_K], f_k_round);
  let direct = f_direct_bin();
  for (var k = 0u; k < f_n; k++) {
    let bk = f_base + k;
    let r = fres_at(4u * bk);
    atomicStore(&fatom[r], F_INF);
    atomicStore(&fatom[r + 1u], F_INF);
    atomicStore(&fatom[r + 2u], 0u);
    atomicStore(&fatom[r + 3u], F_INF);
    if direct {
      // (Its group's run of fbin, for that group's march alone: \`fplan_direct\`.)
      let g = f_group_lut(geo_word((fmem[fbox_at(bk) + 6u] & F_REC) + 1u) & 0x7fffffffu);
      if g < F_MAX_GROUPS {
        let dst = atomicAdd(&fatom[F_GCNT + g], 1u);
        if dst < flay.box_cap {
          fmem[flay.bin_at + g * flay.box_cap + dst] = bk;
        }
      }
    }
  }
  let k = atomicAdd(&fatom[F_PARKED], 1u);
  fmem[flist_at(2u * fcap() + k)] = fslot;
}

// What a later round of the picture carries: the pixel's place on \`left\`
// (k) and the half of fcarry its round writes.
fn carry_out(k: u32, i: u32) -> u32 {
  let half = 1u - (round.spare.x & 1u);
  if k >= fcarry_cap() / 2u {
    return i;
  }
  let at = flay.carry_at + 8u * (half * (fcarry_cap() / 2u) + k);
  let j = fjob_load(fslot);
  fmem[at] = bitcast<u32>(j.dtin);
  fmem[at + 1u] = j.dinst;
  fmem[at + 2u] = j.drec;
  fmem[at + 3u] = fjob_flags_of(j.packed);
  fmem[at + 4u] = bitcast<u32>(j.unsure);
  fmem[at + 5u] = 0u;
  fmem[at + 6u] = bitcast<u32>(j.near);
  fmem[at + 7u] = bitcast<u32>(j.band);
  return i | CARRIED;
}
// A pixel the round before left with what it carries, read into its slot:
// true where it carries anything.
fn carry_in(k: u32) -> bool {
  let half = round.spare.x & 1u;
  if !BOUNDED || round.listed == 0u || (todo[round.y0 + k] & CARRIED) == 0u {
    return false;
  }
  let at = flay.carry_at + 8u * (half * (fcarry_cap() / 2u) + round.y0 + k);
  let jb = fjob_base(fslot);
  fmem[jb + 5u] = fmem[at];
  fmem[jb + 6u] = fmem[at + 1u];
  fmem[jb + 7u] = fmem[at + 2u];
  fmem[jb + 4u] = fmem[at + 3u] & F_FLAGS_MASK;
  fmem[jb + 1u] = fmem[at + 4u];
  fmem[jb + 3u] = fmem[at + 6u];
  fmem[jb + 8u] = fmem[at + 7u];
  return true;
}

// A pixel left after the submission's last round of the formula's march:
// on \`left\` for a later round of the picture, with what it carries.
fn leave_for_later(i: u32) {
  atomicAdd(&left[13], 1u);
  let k = atomicAdd(&left[0], 1u);
  atomicStore(&left[LEFT_AT + k], carry_out(k, i));
}

// The slot of the pixel thread \`gid\` draws in a pass over the submission's
// set (\`pixel_of\`'s order).
fn slot_of(gid: vec3u) -> u32 {
  if round.listed == 0u {
    return gid.y * cam.width + gid.x;
  }
  return (gid.x >> 3u) * 64u + gid.y * 8u + (gid.x & 7u);
}
// The pixel of a slot.
fn pixel_at(slot: u32) -> u32 {
  if round.listed == 0u {
    return round.y0 * cam.width + slot;
  }
  return todo[round.y0 + slot] & 0x7fffffffu;
}
// The k-th slot on the walk list a later round takes, or none.
fn walk_slot(k: u32) -> u32 {
  let cur = atomicLoad(&fatom[F_CUR]) & 1u;
  if k >= atomicLoad(&fatom[F_N + cur]) {
    return 0xffffffffu;
  }
  return fmem[flist_at(cur * fcap() + k)];
}

// Between the passes of a round, one thread: the sizes of the next
// dispatch, for \`n\` threads (64 a group; wide lists in rows of groups).
fn f_args(at: u32, n: u32, cap: u32) {
  var g = (n + 63u) / 64u;
  if cap > 0u && fargs[cap + 3u] > 0u {
    g = min(g, fargs[cap + 3u]);
  }
  let x = min(g, 32768u);
  fargs[at] = x;
  fargs[at + 1u] = select((g + x - 1u) / max(x, 1u), 0u, g == 0u);
  fargs[at + 2u] = 1u;
}
// The threads the march passes aim to keep busy: a box's stretch is cut
// in as many pieces as leave a list this long, at most F_MOST.
const F_THREADS: u32 = 262144u;
const F_MOST: u32 = 32u;
// (The proving march's: its pieces are fewer and each takes longer.)
const F_THREADS2: u32 = 262144u;
const F_MOST2: u32 = 256u;

fn f_left() -> u32 {
  return 2u * fcap() + min(fcap(), fboxes());
}
fn f_room() -> u32 {
  let avail = flay.carry_at - flay.list_at;
  let used = f_left();
  if avail <= used {
    return 0u;
  }
  return (avail - used) >> 1u;
}

// Keep the original walk's sampling grid, including its spare slots.
// Binning changes which threads run. Using the busiest group's size here
// would also move sample boundaries when compiled shaders replace bytecode.
// \`fargs[F_WALK_ARGS + 3u]\` caps pieces per box when non-zero (e.g. 1 in
// native passes so adaptive banding and retry batches never shift ray samples).
fn f_slots(parked: u32) -> u32 {
  return parked * max(atomicLoad(&fatom[F_K]), 1u);
}
fn f_plan_pieces(parked: u32) -> u32 {
  let cap = fargs[F_WALK_ARGS + 3u];
  let most = select(F_MOST, min(F_MOST, cap), cap > 0u);
  let m = clamp(F_THREADS / max(f_slots(parked), 1u), 1u, most);
  atomicStore(&fatom[F_M1], m);
  f_args(F_SETTLE_ARGS, parked, F_SETTLE_ARGS);
  return m;
}
@compute @workgroup_size(1)
fn fplan_march() {
  let parked = atomicLoad(&fatom[F_PARKED]);
  let m = f_plan_pieces(parked);
  f_args(F_MARCH_ARGS, f_slots(parked) * m, F_MARCH_ARGS);
}
// Before binning a march of several groups' shaders: no box in any group
// yet, and a thread a box the round's walk kept.
@compute @workgroup_size(1)
fn fplan_bin() {
  for (var g = 0u; g < F_MAX_GROUPS; g++) {
    atomicStore(&fatom[F_GCNT + g], 0u);
  }
  f_args(F_BIN_ARGS, f_slots(atomicLoad(&fatom[F_PARKED])), 0u);
}
// Between counting and placing them: each group's run of fbin, how many
// pieces a box (one for every group: the proving march cuts again by it),
// and each group's march, a thread a piece of its boxes alone.
fn f_plan_g() {
  let parked = atomicLoad(&fatom[F_PARKED]);
  let m = f_plan_pieces(parked);
  for (var g = 0u; g < F_MAX_GROUPS; g++) {
    let c = atomicLoad(&fatom[F_GCNT + g]);
    f_args(F_GROUP_ARGS + 4u * g, c * m, F_MARCH_ARGS);
    if F_NORM_ARGS + 4u * g + 2u < arrayLength(&fargs) {
      f_args(F_NORM_ARGS + 4u * g, select(0u, parked, c > 0u), F_SETTLE_ARGS);
    }
  }
}
@compute @workgroup_size(1)
fn fplan_groups() {
  var off = 0u;
  for (var g = 0u; g < F_MAX_GROUPS; g++) {
    let c = atomicLoad(&fatom[F_GCNT + g]);
    atomicStore(&fatom[F_GOFF + g], off);
    atomicStore(&fatom[F_GCUR + g], off);
    off += c;
  }
  f_plan_g();
}
@compute @workgroup_size(1)
fn fplan_direct() {
  for (var g = 0u; g < F_MAX_GROUPS; g++) {
    atomicStore(&fatom[F_GOFF + g], g * flay.box_cap);
  }
  f_plan_g();
}
//J: // A box the round's walk kept, as a thread of the binning's (\`fbin_count\`'s
//J: // order: the k-th box of every waiting slot, then the next k), and the
//J: // group whose shader marches its formula (\`formula_group\`, made with the
//J: // groups' shaders): none past the slot's boxes or of no group's formula.
//J: fn fbin_box(t: u32) -> vec2u {
//J:   let parked = atomicLoad(&fatom[F_PARKED]);
//J:   let fk = max(atomicLoad(&fatom[F_K]), 1u);
//J:   if t >= parked * fk {
//J:     return vec2u(0u, 0xffffffffu);
//J:   }
//J:   let slot = fmem[flist_at(2u * fcap() + t % parked)];
//J:   let packed = fmem[fjob_base(slot) + 4u];
//J:   let kk = t / parked;
//J:   if kk >= fjob_n_of(packed) {
//J:     return vec2u(0u, 0xffffffffu);
//J:   }
//J:   let k = fjob_base_of(packed) + kk;
//J:   let rec = fmem[fbox_at(k) + 6u];
//J:   return vec2u(k, formula_group(geo_word((rec & F_REC) + 1u) & 0x7fffffffu));
//J: }
//J: @compute @workgroup_size(64)
//J: fn fbin_count(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nw: vec3u) {
//J:   _ = lay.prg_len;
//J:   let b = fbin_box(gid.x + 64u * nw.x * gid.y);
//J:   if b.y < F_MAX_GROUPS {
//J:     atomicAdd(&fatom[F_GCNT + b.y], 1u);
//J:   }
//J: }
//J: @compute @workgroup_size(64)
//J: fn fbin_scatter(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nw: vec3u) {
//J:   _ = lay.prg_len;
//J:   let b = fbin_box(gid.x + 64u * nw.x * gid.y);
//J:   if b.y < F_MAX_GROUPS {
//J:     fmem[flay.bin_at + atomicAdd(&fatom[F_GCUR + b.y], 1u)] = b.x;
//J:   }
//J: }
// Before the proving march: the pieces the quick one left, each cut again.
@compute @workgroup_size(1)
fn fplan_proof() {
  let n = min(atomicLoad(&fatom[F_PROOF]), f_room());
  let m = clamp(F_THREADS2 / max(n, 1u), 1u, F_MOST2);
  atomicStore(&fatom[F_M2], m);
  f_args(F_PROOF_ARGS, n * m, F_MARCH_ARGS);
}
// Before settling: the slots that waited. (\`fplan_march\`, \`fplan_groups\`
// and \`fplan_direct\` size it too: nothing dispatches this now.)
@compute @workgroup_size(1)
fn fplan_settle() {
  f_args(F_SETTLE_ARGS, atomicLoad(&fatom[F_PARKED]), F_SETTLE_ARGS);
}
// Before the next walk: the list the march put pixels back on is the one
// walked; the one walked before, and the march's, emptied.
@compute @workgroup_size(1)
fn fplan_walk() {
  let cur = atomicLoad(&fatom[F_CUR]) & 1u;
  let next = 1u - cur;
  let cur_n = atomicLoad(&fatom[F_N + cur]);
  let parked = atomicLoad(&fatom[F_PARKED]);
  let blocks = atomicLoad(&fatom[F_BLOCKS]);
  let r_now = atomicLoad(&fatom[F_ROUND]);
  let n = atomicLoad(&fatom[F_N + next]);
  var used = atomicLoad(&fatom[F_USED]);
  if parked > 0u || cur_n > 0u {
    used = (used & 0x80000000u) | max(used & 255u, r_now + 1u);
  }
  if n > 0u {
    used = (used & 0x80000000u) | max(used & 255u, r_now + 2u);
  }
  if blocks > fboxes() {
    used |= 0x80000000u;
  }
  atomicStore(&fatom[F_USED], used);
  atomicStore(&fatom[F_CUR], next);
  atomicStore(&fatom[F_N + cur], 0u);
  atomicStore(&fatom[F_PARKED], 0u);
  atomicStore(&fatom[F_PROOF], 0u);
  atomicStore(&fatom[F_BLOCKS], 0u);
  // (The next walk bins its boxes afresh: \`park\`.)
  for (var g = 0u; g < F_MAX_GROUPS; g++) {
    atomicStore(&fatom[F_GCNT + g], 0u);
  }
  // (Boxes a pixel: twice the round before's, as many as their room holds
  // for every one walked. At rest the round before's is at most
  // F_KFIRST << (r - 1); a moving picture's first may be more.)
  let r = min(atomicAdd(&fatom[F_ROUND], 1u) + 1u, 8u);
  let twice = max(F_KFIRST << r, 2u * atomicLoad(&fatom[F_K]));
  atomicStore(&fatom[F_K], clamp(fboxes() / max(n, 1u), 1u, min(F_KMOST, twice)));
  f_args(F_WALK_ARGS, n, 0u);
}
// After a submission's last round of the eye's (or the lamp's) walk: the
// pixels still waiting are left for a later round of the picture, with
// what they carry to it.
@compute @workgroup_size(64)
fn fleave_eye(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let slot = walk_slot(gid.x + 64u * nw.x * gid.y);
  if slot == 0xffffffffu {
    return;
  }
  fslot = slot;
  let i = pixel_at(slot);
  gbuf[i].flags |= UNFINISHED;
  leave_for_later(i);
}
@compute @workgroup_size(64)
fn fleave_lamp(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let slot = walk_slot(gid.x + 64u * nw.x * gid.y);
  if slot == 0xffffffffu {
    return;
  }
  fslot = slot;
  // (A moving quad's: left lit, as \`lamp_quad\` left it.)
  if fjob_quad(slot) != 0u {
    return;
  }
  let i = pixel_at(slot);
  if (round.spare.x & 0x40000000u) != 0u {
    gbuf[i].sun = 1u;
    atomicAdd(&left[13], 1u);
    return;
  }
  gbuf[i].flags |= UNFINISHED;
  fjob_set_flags(slot, fjob_flags(slot) | F_EYE_DONE);
  leave_for_later(i);
}
`,
  Ei = `// The march of the boxes the walk left waiting (formula_walk.wgsl), in
// passes of their own: their shader holds the formulas and the march
// (shapes.rs \`changing_cross\`) and nothing of the walk, so it is small and
// every thread of a group marches. Each box's stretch is cut in pieces
// (as many as leave F_THREADS threads busy, at most F_MOST: one where the
// GPU is full, many where only a few rays are left), each marched by a
// thread of its own as a box is, and each box's answer is the first of
// its pieces': its first crossing, and the nearest a piece was left
// unsure. F_STAGE (put in front by lit/mod.rs): 0 the march of the
// round's boxes, whose pieces the quick march leaves go on the proving
// march's list; 1 that proving march, each piece cut again. F_GROUP (put
// in front too): in a stage-0 march of several groups' shaders binned by
// group (formula_walk.wgsl \`fbin_scatter\`), this shader's group, whose
// boxes alone it is given; else 0xffffffff, every box offered. Then
// \`fsettle\` settles each pixel from its boxes' answers, or puts it back.
//
// A piece is marched as a box whose ray comes in from outside (a crossing
// at its start is the crossing there: what the march of the whole box
// finds there too). A box whose ray starts in material and looks for where
// it leaves it (not \`entered\`, an eye's ray) is not cut.

// What settling a pixel costs beside its formula, in units (reading the
// boxes, the slope at a hit, the marks): paid before, as all work is.
const F_SETTLE: u32 = 16u;

// The pixel a thread marches for (what WFH_FORMULA_TRACE follows).
var<private> pix: u32;

// The march's pay (shapes.rs \`changing_cross\`): the ray's work, more from
// the pool when that runs out, as a walk's ray climbs its ladder.
fn changing_pay(n: u32) -> bool {
  while !spend(n) {
    if !more_work() {
      return false;
    }
  }
  return true;
}

// The ray's direction in a box's body, a millimetre of it (as the walk
// works it out: the matrices' rows in pairs, shader.wgsl \`instance\`).
fn f_md(ii: u32, d: vec3f) -> vec3f {
  let I = &insts[ii];
  zero = bitcast<u32>(I.anchor.w);
  let dir = map_ray(ii, d);
  return vec3f(dir[0].x, dir[1].x, dir[2].x) * I.unit.xyz;
}
// The ray's direction: the eye's through the pixel, or the lamp's.
fn f_dir(slot: u32, lamp: bool) -> vec3f {
  if lamp {
    return lit.sun.xyz;
  }
  let i = pixel_at(slot);
  return pixel_dir(vec2u(i % cam.width, i / cam.width));
}

fn f_cut(d: vec3f, lamp: bool) -> f32 {
  if lamp {
    return 0.0;
  }
  return slice_span(pixel_origin, d).x;
}

@compute @workgroup_size(64)
fn fmarch(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {
  _ = lay.prg_len;
  let wg_idx = wg.x + nw.x * wg.y;
  begin_group(lane, wg_idx);
  let t0 = wg_idx * 64u + lane;
  f_spill_tid = t0;
  let stride = 64u * nw.x * nw.y;
  if F_STAGE == 0u && F_GROUP != 0xffffffffu {
    // A thread a piece of a box of this shader's group alone (fbin, laid out
    // by formula_walk.wgsl \`fbin_scatter\`): box-innermost, as below.
    let cnt = atomicLoad(&fatom[F_GCNT + F_GROUP]);
    if cnt > 0u {
      let m = max(atomicLoad(&fatom[F_M1]), 1u);
      let total = cnt * m;
      let goff = atomicLoad(&fatom[F_GOFF + F_GROUP]);
      for (var t = t0; t < total; t += stride) {
        let k = fmem[flay.bin_at + goff + t % cnt];
        let slot = fmem[fbox_at(k) + 7u];
        march_piece(slot, fjob_load(slot), k, t / cnt, m, 0u, 1u, 0.0);
      }
    }
  } else if F_STAGE == 0u {
    // Pixel-innermost mapping: wave 0 runs box 0 / piece 0 for every parked pixel
    // (100% active lanes, coherent adjacent pixels), so later pieces and boxes see
    // hits written to \`fatom\` and early-out before calling \`changing_cross\`.
    let parked = atomicLoad(&fatom[F_PARKED]);
    if parked > 0u {
      let m = max(atomicLoad(&fatom[F_M1]), 1u);
      let fk = max(atomicLoad(&fatom[F_K]), 1u);
      let total = parked * m * fk;
      for (var t = t0; t < total; t += stride) {
        let si = t % parked;
        let rem = t / parked;
        let piece = rem % m;
        let kk = rem / m;
        let slot = fmem[flist_at(2u * fcap() + si)];
        let j = fjob_load(slot);
        if kk < fjob_n_of(j.packed) {
          march_piece(slot, j, fjob_base_of(j.packed) + kk, piece, m, 0u, 1u, 0.0);
        }
      }
    }
  } else {
    // A thread a part of a piece the quick march left (piece-innermost so part 0
    // runs across all deferred pieces before later parts launch).
    let n = min(atomicLoad(&fatom[F_PROOF]), f_room());
    if n > 0u {
      let m = max(atomicLoad(&fatom[F_M2]), 1u);
      let total = n * m;
      let m1 = atomicLoad(&fatom[F_M1]);
      for (var t = t0; t < total; t += stride) {
        let k = t % n;
        let part = t / n;
        let e = fmem[flist_at(f_left() + 2u * k)];
        let done = bitcast<f32>(fmem[flist_at(f_left() + 2u * k + 1u)]);
        let slot = fmem[fbox_at(e >> 6u) + 7u];
        march_piece(slot, fjob_load(slot), e >> 6u, e & 63u, m1, part, m, done);
      }
    }
  }
  end_group();
}

// Piece \`part\` of \`parts\` of piece \`piece\` of \`pieces\` of box \`k\` (in
// fbox) of \`slot\`. False where nothing past it is wanted (a crossing
// found or known before it, or refused).
// (\`done\`: of piece \`piece\`, what the quick march proved before is passed.)
fn march_piece(slot: u32, j: FJob, k: u32, piece: u32, pieces: u32, part: u32, parts: u32, done: f32) -> bool {
  let b = fbox_at(k);
  let r = fres_at(4u * k);
  let lamp = (fjob_flags_of(j.packed) & F_LAMP) != 0u;
  let jn = fjob_n_of(j.packed);
  let jbase = fjob_base_of(j.packed);
  let rec = fmem[b + 6u];
  let entered = (rec >> 31u) != 0u;
  let cut = entered || lamp;
  if !cut && (piece > 0u || part > 0u) {
    return true; // (not cut: the first piece is the whole box)
  }
  let tin = bitcast<f32>(fmem[b + 4u]);
  let far = j.best - tin;
  let cap = (rec & F_CAP) != 0u && !lamp;
  if cap && far <= 0.0 && (piece > 0u || part > 0u) {
    return false;
  }
  // (A box of a formula another group's shader marches: not this one's.
  // shapes.rs \`Moving::groups\`. A binned march is given its own alone.)
  if F_GROUP == 0xffffffffu && !changing_mine(geo_word((rec & F_REC) + 1u) & 0x7fffffffu) {
    return true;
  }
  // Fast shadow early-out before computing ray direction / box slices: any box
  // of this pixel that already found an occluder settles the shadow ray.
  if lamp {
    for (var q = 0u; q < jn; q++) {
      if bitcast<f32>(atomicLoad(&fatom[fres_at(4u * (jbase + q))])) < 3.4e38 {
        return false;
      }
    }
  }
  let extent = bitcast<f32>(fmem[b + 3u]);
  let span = select(min(extent, max(far, 0.0)), extent, cap);
  let ii = fmem[b + 5u];
  // (The piece of the box: [a0, e0]; its part: [a, e].)
  let np = select(1u, pieces, cut);
  let ip = select(0u, piece, cut);
  let a0 = span * f32(ip) / f32(np) + done;
  let e0 = select(span, span * f32(ip + 1u) / f32(np), ip + 1u < np);
  let nq = select(1u, parts, cut);
  let iq = select(0u, part, cut);
  let a = select(a0, a0 + (e0 - a0) * f32(iq) / f32(nq), iq > 0u);
  let e = select(e0, a0 + (e0 - a0) * f32(iq + 1u) / f32(nq), iq + 1u < nq);
  let at = u32(a > 0.0);
  // A proved cap hits at the cut. At equal depth, settle keeps the walk's
  // hit first, then the first box in this batch.
  let d = f_dir(slot, lamp);
  let at_cut = f_cut(d, lamp);
  var known = j.best;
  var known_box = 0u;
  var known_cap = false;
  if !lamp {
    for (var q = 0u; q < jn; q++) {
      let qb = fbox_at(jbase + q);
      let qr = fres_at(4u * (jbase + q));
      let c = bitcast<f32>(atomicLoad(&fatom[qr]));
      if c < 3.4e38 {
        let capped = (fmem[qb + 6u] & F_CAP) != 0u && (atomicLoad(&fatom[qr + 2u]) & F_STARTED_IN) != 0u;
        let hit = select(bitcast<f32>(fmem[qb + 4u]) + c, at_cut, capped);
        if hit < known {
          known = hit;
          known_box = q + 1u;
          known_cap = capped;
        }
      }
    }
  }
  let starts_cap = cap && a == 0.0;
  let earliest = select(tin + a, at_cut, starts_cap);
  let own_box = k - jbase + 1u;
  let wins_tie = ((starts_cap || known_cap) && known_box > own_box) || (starts_cap && known_box == own_box && !known_cap);
  if earliest >= known && !(earliest == known && wins_tie) {
    return false;
  }
  let wall_can_win = tin < known || (tin == known && known_box > own_box);
  let known_far = min(far, known - tin);
  // Keep the piece's own span fixed so concurrent hits from sibling boxes only
  // early-out via \`search\` without shifting sample steps or brackets.
  let e_eff = e;
  let search = select(known_far - a, 0.0, starts_cap && !wall_can_win);
  begin_work();
  pix = pixel_at(slot);
  cross_any = lamp;
  // (Coarser crossings for a moving picture's eye alone, and only a ray come
  // into the box from outside: one that starts in material looks for where it
  // leaves it, past walls as thin as a belt's, and steps as a resting one's.)
  cross_fast = !lamp && entered && (round.spare.x & ROUND_FAST_CROSS) != 0u;
  let md = f_md(ii, d);
  let p = vec3f(bitcast<f32>(fmem[b]), bitcast<f32>(fmem[b + 1u]), bitcast<f32>(fmem[b + 2u]));
  cross_from(p, a);
  changing_unsure = false;
  changing_defer = false;
  cross_band = -1.0;
  quick_done = 0.0;
  var s = -1.0;
  if changing_pay(F_SETTLE) {
    s = changing_cross(rec & F_REC, p, md, e_eff - a, entered || at > 0u, search);
  }
  if s < 0.0 || ran_out() {
    atomicOr(&fatom[r + 2u], F_REFUSED);
    count_work();
    return false;
  }
  count_work();
  if changing_defer {
    let q = atomicAdd(&fatom[F_PROOF], 1u);
    atomicAdd(&left[14], 1u);
    if q >= f_room() {
      atomicOr(&fatom[r + 2u], F_REFUSED);
      return false;
    }
    fmem[flist_at(f_left() + 2u * q)] = (k << 6u) | piece;
    fmem[flist_at(f_left() + 2u * q + 1u)] = bitcast<u32>(quick_done);
    return true;
  }
  if changing_unsure {
    atomicMin(&fatom[r + 1u], bitcast<u32>(a));
  }
  if cross_band >= 0.0 {
    atomicMin(&fatom[r + 3u], bitcast<u32>(a + cross_band));
  }
  if s <= 1.0 {
    if cap && a == 0.0 && cross_started_in && cross_hit == 0.0 {
      atomicOr(&fatom[r + 2u], F_STARTED_IN);
    }
    atomicMin(&fatom[r], bitcast<u32>(a + cross_hit));
    return false;
  }
  return true;
}

// A thread a waiting slot: its boxes' answers settle the pixel, or put it
// back for the next round's walk.
@compute @workgroup_size(64)
fn fsettle(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let wg_idx = wg.x + nw.x * wg.y;
  begin_group(lane, wg_idx);
  let parked = atomicLoad(&fatom[F_PARKED]);
  let stride = 64u * nw.x * nw.y;
  for (var t = wg_idx * 64u + lane; t < parked; t += stride) {
    settle(fmem[flist_at(2u * fcap() + t)]);
  }
  end_group();
}

fn settle(slot: u32) {
  fslot = slot;
  let j = fjob_load(slot);
  let i = pixel_at(slot);
  let lamp = (fjob_flags_of(j.packed) & F_LAMP) != 0u;
  let jn = fjob_n_of(j.packed);
  let jbase = fjob_base_of(j.packed);
  let at_cut = f_cut(f_dir(slot, lamp), lamp);
  begin_work();
  pix = i;
  var hit = 1e30;
  var win = 0u;
  var cap = false;
  var unsure = j.unsure;
  band_from = j.band;
  var refused = !changing_pay(F_SETTLE);
  // The nearest a box whose march was refused could hit. Its refusal leaves
  // the pixel unfinished only where that is not past the nearest hit found:
  // whether a box beyond it marched before a nearer box's hit stopped it
  // (march_piece's \`known\`) is down to the GPU's order, the answer is not.
  var refused_from = 1e30;
  var m = FKey(-3.4e38, -3.4e38, 0u, 0u);
  for (var k = 0u; k < jn; k++) {
    let b = fbox_at(jbase + k);
    let r = fres_at(4u * (jbase + k));
    let tin = bitcast<f32>(fmem[b + 4u]);
    let c = bitcast<f32>(atomicLoad(&fatom[r]));
    let u = bitcast<f32>(atomicLoad(&fatom[r + 1u]));
    let answer = atomicLoad(&fatom[r + 2u]);
    if (answer & F_REFUSED) != 0u {
      // (A cap can hit at the cut, before its box entry.)
      let earliest = select(tin, min(tin, at_cut), (fmem[b + 6u] & F_CAP) != 0u && !lamp);
      refused_from = min(refused_from, earliest);
    }
    if c < 3.4e38 && (fmem[b + 6u] & F_CAP) != 0u && (answer & F_STARTED_IN) != 0u && !lamp {
      if u <= 0.0 {
        unsure = min(unsure, at_cut);
      }
      if at_cut < hit {
        hit = at_cut;
        win = k;
        cap = true;
      }
    } else if c < 3.4e38 && tin + c < hit {
      hit = tin + c;
      win = k;
      cap = false;
    }
    if u < 3.4e38 {
      unsure = min(unsure, tin + u);
    }
    let bd = bitcast<f32>(atomicLoad(&fatom[r + 3u]));
    if bd < 3.4e38 {
      band_from = min(band_from, tin + bd);
    }
    // Only a box left before the walk's hit can send this ray back for
    // another round. Otherwise put_back will never need the resume key.
    if !(j.q >= j.best) {
      let key = fbox_key(b, at_cut);
      if fkey_before(m, key) {
        m = key;
      }
    }
  }
  // (A lamp's ray asks whether anything is there: any crossing answers it.)
  refused = refused || (refused_from < 1e30 && select(refused_from <= min(hit, j.best), !(hit < j.best), lamp));
  if !refused && !lamp && hit < j.best && !cap {
    let wb = fbox_at(jbase + win);
    let wrec = fmem[wb + 6u] & F_REC;
    let units = changing_units(changing_cost(changing_rec_steps(geo_word(wrec)), geo_word(wrec + 1u) & 0x7fffffffu), CHANGING_SLOPE_COST);
    refused = !changing_pay(units);
  }
  if refused {
    halt = RAN_OUT;
    end_work(i);
    if lamp {
      // (A moving quad's ray: its pixels stay lit, as \`lamp_quad\` left them.)
      if fjob_quad(slot) == 0u {
        gbuf[i].flags |= UNFINISHED;
      }
    } else {
      gbuf[i] = G(1e30, 0.0, 0.0, 1.0, -1, 0u, UNFINISHED, 0u);
    }
    return;
  }
  end_work(i);
  if lamp {
    unsure_from = unsure;
    if hit < j.best || j.q >= j.best {
      band_unsure(select(1e30, hit, hit < j.best), true);
      unsure = unsure_from;
    }
    if hit < j.best {
      let u = unsure < 1e30 && unsure <= hit;
      fsun_put(slot, i, select(0u, 3u, u));
      if u {
        atomicAdd(&left[12], 1u);
      }
    } else if j.q >= j.best {
      let u = unsure < 1e30;
      fsun_put(slot, i, select(1u, 4u, u));
      if u {
        atomicAdd(&left[12], 1u);
      }
    } else {
      put_back(slot, unsure, m);
    }
    return;
  }
  if hit < j.best && !cap {
    let wb = fbox_at(jbase + win);
    let dd = depth_of(bitcast<f32>(fmem[wb + 4u]), bitcast<f32>(atomicLoad(&fatom[fres_at(4u * (jbase + win))])));
    hit = dd.x;
    if dd.y > DEPTH_ROUNDING {
      unsure = min(unsure, hit);
    }
  }
  if hit < j.best {
    let b = fbox_at(jbase + win);
    let ii = fmem[b + 5u];
    let d = f_dir(slot, false);
    if cap {
      gbuf[i] = G(hit, -lit.slice.x, -lit.slice.y, -lit.slice.z, i32(ii), irec_at(ii).y, 0u, gbuf[i].sun);
    } else {
      gbuf[i] = G(hit, -d.x, -d.y, -d.z, i32(ii), irec_at(ii).y, 0u, gbuf[i].sun);
      fjob_set_flags(slot, fjob_flags(slot) | F_NORMAL);
    }
    fjob_set_n(slot, win);
  } else {
    hit = j.best;
  }
  if hit <= j.q {
    unsure_from = unsure;
    band_unsure(hit, false);
    settle_eye(i, hit, unsure_from, j);
  } else {
    put_back(slot, unsure, m);
  }
}

const F_NORMAL: u32 = 16u;
@compute @workgroup_size(16)
fn fnormal(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(num_workgroups) nw: vec3u) {
  _ = lay.prg_len;
  let wg_idx = wg.x + nw.x * wg.y;
  f_lane = lane;
  f_spill_tid = wg_idx * 16u + lane;
  let parked = atomicLoad(&fatom[F_PARKED]);
  let stride = 64u * nw.x * nw.y;
  for (var base = 64u * wg_idx; base < parked; base += stride) {
    for (var sub = 0u; sub < 4u; sub++) {
      let t = base + sub * 16u + lane;
      if t < parked {
        fnormal_one(t);
      }
    }
  }
}

fn fnormal_one(t: u32) {
  let slot = fmem[flist_at(2u * fcap() + t)];
  let j = fjob_load(slot);
  let fl = fjob_flags_of(j.packed);
  if (fl & F_NORMAL) == 0u {
    return;
  }
  let b = fbox_at(fjob_base_of(j.packed) + fjob_n_of(j.packed));
  let rec = fmem[b + 6u] & F_REC;
  let k = geo_word(rec + 1u) & 0x7fffffffu;
  if !changing_mine(k) {
    return;
  }
  fjob_set_flags(slot, fl & ~F_NORMAL);
  let i = pixel_at(slot);
  let ii = fmem[b + 5u];
  let d = f_dir(slot, false);
  let md = f_md(ii, d);
  let tin = bitcast<f32>(fmem[b + 4u]);
  let at = vec3f(bitcast<f32>(fmem[b]), bitcast<f32>(fmem[b + 1u]), bitcast<f32>(fmem[b + 2u])) + md * (gbuf[i].t - tin);
  let I = &insts[ii];
  let g = changing_slope(k, at, geo_word(rec + 2u)).yzw * I.unit.xyz;
  var n = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;
  let len = length(n);
  if len > 0.0 {
    n = n / len;
  } else {
    n = -d;
  }
  gbuf[i].nx = n.x;
  gbuf[i].ny = n.y;
  gbuf[i].nz = n.z;
}

fn settle_eye(i: u32, hit: f32, unsure: f32, j: FJob) {
  let d = pixel_dir(vec2u(i % cam.width, i / cam.width));
  var flags = 0u;
  let behind = min(hit, floor_t(d));
  if j.near < behind + 2e-3 + held(min(behind, 1e20)) {
    flags |= 1u;
  }
  if unsure < 1e30 && (hit >= 1e30 || unsure <= hit) {
    flags |= UNSURE;
    atomicAdd(&left[11], 1u);
  }
  gbuf[i].flags = flags;
}

fn put_back(slot: u32, unsure: f32, m: FKey) {
  let jb = fjob_base(slot);
  fmem[jb + 1u] = bitcast<u32>(unsure);
  fmem[jb + 8u] = bitcast<u32>(band_from);
  let old_p = fmem[jb + 4u];
  let fl = (fjob_flags_of(old_p) & ~F_MARCHED_CAP) | F_MARCHED | select(0u, F_MARCHED_CAP, (m.rec & F_CAP) != 0u);
  fmem[jb + 4u] = (old_p & ~F_FLAGS_MASK) | fl;
  fmem[jb + 5u] = bitcast<u32>(m.tin);
  fmem[jb + 6u] = m.inst;
  fmem[jb + 7u] = m.rec & F_REC;
  let next = 1u - (atomicLoad(&fatom[F_CUR]) & 1u);
  let n = atomicAdd(&fatom[F_N + next], 1u);
  fmem[flist_at(next * fcap() + n)] = slot;
}

`,
  Sn = `// Formulas run by one interpreter (interp.rs, its layout there): the same
// text for every model, its formulas words of \`prg\`. Each step is the
// arithmetic compiled.rs writes for it (its plain value \`NAME\`, its slope
// \`NAME_slope\`), so the picture is the compiled code's. Registers are the
// thread's own (F_REGS), in its group's memory; a program that needs more
// and may not spill (a paint, or a formula of more slots than its head can
// say; interp.rs \`WIDE\`) has its head say so, and is run with every register in
// the thread's own memory (F_WIDE, slower: \`fx_run\`, the same loop made of
// \`fw_run\` by interp.rs \`wgsl\`). Only a model with such a program is drawn
// with the text that has that loop (F_WIDE over 1): the loop in a pass
// slows every formula's (the robot arm's picture by 40%), run or not.
// A formula needing more than the group's registers spills values to
// slots of the thread's own memory (\`fs\`, F_SPILL of them; \`fds\` for a
// slope's), stored where made and loaded again where read (interp.rs
// \`allot\`): its instructions are in the \`//V:\` lines, which only the text
// of a model with such a program has (interp.rs \`wgsl\`), so no other
// model's pays for them. A pass that reaches \`fs\` zeroes it for every
// thread it starts, so paints, run once a pixel, are run by \`fp_run\`, a
// loop without them (paint.rs splits a paint until it fits). A text that
// runs paints alone (interp.rs \`Text::paint\`) has as many registers as its
// paints name (F_REGS). Every register a program names is under its file's
// size (interp.rs \`program\` refuses one that needs more), masked to it
// anyway. (A register past the last is the last: interp.rs never names one.)
fn f_reg(r: u32) -> u32 {
  return min(r, F_REGS - 1u);
}
const F_SWAP: u32 = 32u;
const F_BCONST: u32 = 64u;
const F_BMOMENT: u32 = 128u;
const F_MOMENT: u32 = 29u;
const F_PIECE: u32 = 26u;
const F_JOIN: u32 = 27u;
const F_NOP: u32 = 28u;
const F_NONE: u32 = 255u;
// (interp.rs \`NO_STORE\`: a value no instruction reads.)
const F_NO_STORE: u32 = 248u;
// (A program's head's second word: its registers are the wide file's.)
const F_WIDE_BIT: u32 = 65536u;
// (A paint's head's second word, its first 0: no instructions, its six
// channels' values the words after it, a channel given where its bit of the
// low six is: interp.rs \`CONST_PAINT\`.)
const F_CONST_PAINT: u32 = 32768u;
// (interp.rs SPILL and RELOAD.)
const F_SPILL_OP: u32 = 30u;
const F_RELOAD: u32 = 31u;
//VP: var<private> fs: array<f32, F_SPILL>;
//VP: fn f_spilled(s: u32) -> f32 { return fs[min(s, F_SPILL - 1u)]; }
//VP: fn f_spill(s: u32, v: f32) { fs[min(s, F_SPILL - 1u)] = v; }
//VP: var<private> fds: array<vec4f, F_SPILLD>;
//VP: fn fd_spilled(s: u32) -> vec4f { return fds[min(s, F_SPILLD - 1u)]; }
//VP: fn fd_spill(s: u32, v: vec4f) { fds[min(s, F_SPILLD - 1u)] = v; }
//VS: @group(0) @binding(51) var<storage, read_write> fspill: array<u32>;
//VS: fn f_spilled(s: u32) -> f32 { return bitcast<f32>(fspill[f_spill_tid * F_SPILL + min(s, F_SPILL - 1u)]); }
//VS: fn f_spill(s: u32, v: f32) { fspill[f_spill_tid * F_SPILL + min(s, F_SPILL - 1u)] = bitcast<u32>(v); }
//VS: fn fd_spilled(s: u32) -> vec4f { let i = (f_spill_tid * F_SPILLD + min(s, F_SPILLD - 1u)) * 4u; return vec4f(bitcast<f32>(fspill[i]), bitcast<f32>(fspill[i + 1u]), bitcast<f32>(fspill[i + 2u]), bitcast<f32>(fspill[i + 3u])); }
//VS: fn fd_spill(s: u32, v: vec4f) { let i = (f_spill_tid * F_SPILLD + min(s, F_SPILLD - 1u)) * 4u; fspill[i] = bitcast<u32>(v.x); fspill[i + 1u] = bitcast<u32>(v.y); fspill[i + 2u] = bitcast<u32>(v.z); fspill[i + 3u] = bitcast<u32>(v.w); }

// The table's place: the programs' last word.
fn f_head() -> u32 {
  return geo_word(lay.prg_len - 1u);
}
// The table's first word is 0 at run time, which no compiler can know.
fn fence_word() -> u32 {
  return geo_word(f_head());
}
fn grids_at() -> u32 {
  return geo_word(f_head() + 1u);
}
// Formula k's program (a formula of no model's: none).
fn f_program(k: u32) -> u32 {
  let h = f_head();
  return select(0xffffffffu, geo_word(h + 4u + 3u * k), k < geo_word(h + 2u));
}
fn changing_mine(k: u32) -> bool {
  return true;
}
// Its part's whole formula, and the steps that runs with every piece.
fn changing_whole(k: u32) -> vec2u {
  let h = f_head();
  if k >= geo_word(h + 2u) {
    return vec2u(k, 0u);
  }
  return vec2u(geo_word(h + 5u + 3u * k), geo_word(h + 6u + 3u * k));
}

// (The registers in the group's memory, a column a thread: \`f_lane\`, the
// thread's place in its group of F_LANES (64, or 32 for scalar passes), set by
// common.wgsl \`begin_group\`.)
var<workgroup> fw: array<f32, F_REGS * F_LANES>;
fn fw_get(r: u32) -> f32 {
  return fw[f_reg(r) * F_LANES + (f_lane & (F_LANES - 1u))];
}
fn fw_set(r: u32, v: f32) {
  fw[f_reg(r) * F_LANES + (f_lane & (F_LANES - 1u))] = v;
}
// (The wide file: the thread's own.)
var<private> fx: array<f32, F_WIDE>;
fn fx_get(r: u32) -> f32 {
  return fx[min(r, F_WIDE - 1u)];
}
fn fx_set(r: u32, v: f32) {
  fx[min(r, F_WIDE - 1u)] = v;
}
fn f_get(r: u32, wide: bool) -> f32 {
  if F_WIDE > 1u && wide {
    return fx_get(r);
  }
  return fw_get(r);
}

// Four instructions of a program from word w.
fn f_block(w: u32) -> array<vec2u, 4> {
  return array<vec2u, 4>(vec2u(geo_word(w), geo_word(w + 1u)), vec2u(geo_word(w + 2u), geo_word(w + 3u)), vec2u(geo_word(w + 4u), geo_word(w + 5u)), vec2u(geo_word(w + 6u), geo_word(w + 7u)));
}

// Whether a piece's guard (F_PIECE: word 0 \`w0\`, word 1 \`w1\`) runs it in
// a box of pieces \`pieces\`: a mask's bits (w1 the pieces it guards), or,
// with F_SWAP, a piece by number (an indexed formula's, interp.rs) looked
// for in the box's set at word \`pieces\` (every piece: 0xffffffff); with
// F_BCONST too, 32 pieces by their word w1 of the set (none where it is 0).
fn f_piece(pieces: u32, w0: u32, w1: u32) -> bool {
  if (w0 & F_SWAP) == 0u {
    return (pieces & w1) != 0u;
  }
  if pieces == 0xffffffffu {
    return true;
  }
  if (w0 & F_BCONST) != 0u {
    return geo_word(pieces + w1) != 0u;
  }
  return ((geo_word(pieces + (w1 >> 5u)) >> (w1 & 31u)) & 1u) != 0u;
}

// RUN: (from here to END, the loop on the group's registers; interp.rs
// \`wgsl\` makes \`fx_\` of every \`fw_\` in it for the wide file.)
// The second operand: a constant, a moment's number (read from its word
// where it is read: interp.rs), or a register.
fn fw_b(w0: u32, w1: u32) -> f32 {
  if (w0 & F_BCONST) != 0u {
    return bitcast<f32>(w1);
  }
  if (w0 & F_BMOMENT) != 0u {
    return bitcast<f32>(geo_word(w1));
  }
  return fw_get(w0 >> 24u);
}

// x, y and z in registers 0, 1 and 2 from a program's start (interp.rs
// \`PINNED\`); its instructions after the head.
fn fw_begin(at: u32, p: vec3f) -> u32 {
  fw_set(0u, p.x);
  fw_set(1u, p.y);
  fw_set(2u, p.z);
  return at + 4u;
}

// The program at \`at\` at p, the pieces \`pieces\` run: its value (its
// registers left in \`fw\`, a paint's channels among them). Four
// instructions are fetched at once, and the next four while they run (a
// program has eight NOPs after its last): a thread waits on what it reads
// (instructions, a grid's samples, a moment's number: read where an
// instruction reads it, from words every thread shares); the kind of step
// is found in a few tests, not one a kind (each thread of a group runs its
// own formula).
fn fw_run(at: u32, p: vec3f, pieces: u32) -> f32 {
  let n = geo_word(at);
  let out = geo_word(at + 1u);
  let joins = (out >> 8u) & 255u;
  // (The union's start: the largest single, not an infinity.)
  var r = bitcast<f32>(select(0xff7fffffu, 0x7f7fffffu, joins == 19u));
  let base = fw_begin(at, p);
  var i = 0u;
  var c = f_block(base);
  while i < n {
    let nx = f_block(base + 2u * i + 8u);
    // (Where the next four begin: four on, or where a piece skipped ends.)
    var to = i + 4u;
    for (var k = 0u; k < 4u; k++) {
      let w0 = c[k].x;
      let w1 = c[k].y;
      let op = w0 & 31u;
      let a0 = fw_get((w0 >> 16u) & 255u);
      var a = a0;
      var v = 0.0;
      if op < 15u {
        if op < 9u {
          if op == 0u {
            v = bitcast<f32>(w1);
          } else if op < 4u {
            v = select(select(p.z, p.y, op == 2u), p.x, op == 1u);
          } else {
            // neg, abs, sqrt, square
            let s = select(sqrt(max(a, 0.0)), a * a, op == 8u);
            v = select(select(s, abs(a), op == 6u), -a, op == 5u);
          }
        } else {
          switch op {
            case 9u: { v = exp(a); }
            case 10u: { v = select(0.0, log(a), a > 0.0); }
            case 11u: { v = sin(a); }
            case 12u: { v = cos(a); }
            case 13u: { v = select(0.0, tan(a), cos(a) != 0.0); }
            default: { v = floor(a); }
          }
        }
      } else if op < 21u {
        // add, sub, mul, div, min, max
        let b0 = fw_b(w0, w1);
        let sw = (w0 & F_SWAP) != 0u;
        a = select(a0, b0, sw);
        let b = select(b0, a0, sw);
        let s = select(a + b, a - b, op == 16u);
        let m = select(min(a, b), max(a, b), op == 20u);
        let d = select(0.0, a / b, b != 0.0);
        v = select(select(select(m, d, op == 18u), a * b, op == 17u), s, op < 17u);
      } else if op < 24u {
        let b0 = fw_b(w0, w1);
        let sw = (w0 & F_SWAP) != 0u;
        a = select(a0, b0, sw);
        let b = select(b0, a0, sw);
        switch op {
          case 21u: { v = atan2(a, b); }
          case 22u: { v = c_power(a, b); }
          default: { v = emax(a, b); }
        }
      } else if op == 24u {
        v = fw_get(select(w1 & 255u, w0 >> 24u, a < 0.0));
      } else if op == 25u {
        v = grid_value(w1 >> 11u, (w1 >> 8u) & 7u, vec3f(a, fw_get(w0 >> 24u), fw_get(w1 & 255u)));
      } else if op == F_MOMENT {
        v = bitcast<f32>(geo_word(w1));
//V:      } else if op == F_RELOAD {
//V:        v = f_spilled(w1);
      } else {
        // A piece's guard (its pieces not run: skipped), a piece joined, a
        // NOP, a spill: no register written.
//V:        if op == F_SPILL_OP {
//V:          f_spill(w1, a);
//V:        }
        if op == F_PIECE && !f_piece(pieces, w0, w1) {
          to = i + k + 1u + (w0 >> 8u);
          break;
        }
        if op == F_JOIN {
          r = select(max(r, a), min(r, a), joins == 19u);
        }
        continue;
      }
      let o = (w0 >> 8u) & 255u;
      if o < F_NO_STORE {
        fw_set(o, v);
      }
    }
    if to == i + 4u {
      c = nx;
    } else {
      c = f_block(base + 2u * to);
    }
    i = to;
  }
  if joins != 0u {
    return r;
  }
  return fw_get(out & 255u);
}
// END

// The program at \`at\` at p (\`fw_run\`), in the file its head says.
fn f_run(at: u32, p: vec3f, pieces: u32) -> f32 {
  if F_WIDE > 1u && (geo_word(at + 1u) & F_WIDE_BIT) != 0u {
    return fx_run(at, p, pieces);
  }
  return fw_run(at, p, pieces);
}

// (Formula k's place kept the same way.)
var<private> fi_k: u32 = 0xffffffffu;
var<private> fi_kat: u32 = 0xffffffffu;
fn changing_value(k: u32, p: vec3f, pieces: u32) -> f32 {
  if k != fi_k {
    fi_k = k;
    fi_kat = f_program(k);
  }
  if fi_kat == 0xffffffffu {
    return 1.0;
  }
  return f_run(fi_kat, p, pieces);
}

// The value and its gradient (compiled.rs \`NAME_slope\`): a register's
// value in x, its gradient per millimetre in yzw. Narrow programs reuse
// \`fw\` in workgroup memory (16 threads * 63 vec4f = 16,128 bytes, zero
// private scratch VRAM); only wide programs (\`F_SLOPE_PRIV > 1\`) use
// private memory.
var<private> fd_wide: array<vec4f, F_SLOPE_PRIV>;
fn fd_get(r: u32) -> vec4f {
  if F_SLOPE_PRIV > 1u || F_LANES < 64u {
    return fd_wide[min(r, F_SLOPE_PRIV - 1u)];
  }
  let i = f_reg(r) * 64u + (f_lane & 15u);
  return vec4f(fw[i], fw[i + 16u], fw[i + 32u], fw[i + 48u]);
}
fn fd_set(r: u32, v: vec4f) {
  if F_SLOPE_PRIV > 1u || F_LANES < 64u {
    fd_wide[min(r, F_SLOPE_PRIV - 1u)] = v;
    return;
  }
  let i = f_reg(r) * 64u + (f_lane & 15u);
  fw[i] = v.x;
  fw[i + 16u] = v.y;
  fw[i + 32u] = v.z;
  fw[i + 48u] = v.w;
}
fn f_bd(w0: u32, w1: u32) -> vec4f {
  if (w0 & F_BCONST) != 0u {
    return vec4f(bitcast<f32>(w1), 0.0, 0.0, 0.0);
  }
  if (w0 & F_BMOMENT) != 0u {
    return vec4f(bitcast<f32>(geo_word(w1)), 0.0, 0.0, 0.0);
  }
  return fd_get(w0 >> 24u);
}
fn changing_slope(k: u32, p: vec3f, pieces: u32) -> vec4f {
  let at = f_program(k);
  if at == 0xffffffffu {
    return vec4f(1.0, 0.0, 0.0, 0.0);
  }
  let n = geo_word(at);
  let out = geo_word(at + 1u);
  let joins = (out >> 8u) & 255u;
  var r = bitcast<f32>(select(0xff7fffffu, 0x7f7fffffu, joins == 19u));
  var g = vec3f(0.0);
  let base = at + 4u;
  var i = 0u;
  fd_set(0u, vec4f(p.x, 1.0, 0.0, 0.0));
  fd_set(1u, vec4f(p.y, 0.0, 1.0, 0.0));
  fd_set(2u, vec4f(p.z, 0.0, 0.0, 1.0));
  while i < n {
    let w0 = geo_word(base + 2u * i);
    let w1 = geo_word(base + 2u * i + 1u);
    i++;
    let op = w0 & 31u;
    if op == F_PIECE {
      if !f_piece(pieces, w0, w1) {
        i += w0 >> 8u;
      }
      continue;
    }
    let A0 = fd_get((w0 >> 16u) & 255u);
    let a = A0.x;
    let da = A0.yzw;
    if op == F_JOIN {
      if select(a > r, a < r, joins == 19u) {
        r = a;
        g = da;
      }
      continue;
    }
    var v = 0.0;
    var d = vec3f(0.0);
    switch op {
      case 0u: { v = bitcast<f32>(w1); }
      case 1u: { v = p.x; d = vec3f(1.0, 0.0, 0.0); }
      case 2u: { v = p.y; d = vec3f(0.0, 1.0, 0.0); }
      case 3u: { v = p.z; d = vec3f(0.0, 0.0, 1.0); }
      case 5u: { v = -a; d = -da; }
      case 6u: { v = abs(a); d = select(da, -da, a < 0.0); }
      case 7u: {
        v = sqrt(max(a, 0.0));
        d = select(vec3f(0.0), da * (0.5 / v), a > 0.0);
      }
      case 8u: { v = a * a; d = 2.0 * a * da; }
      case 9u: { v = exp(a); d = v * da; }
      case 10u: {
        v = select(0.0, log(a), a > 0.0);
        d = select(vec3f(0.0), da / a, a > 0.0);
      }
      case 11u: { v = sin(a); d = cos(a) * da; }
      case 12u: { v = cos(a); d = -sin(a) * da; }
      case 13u: {
        v = select(0.0, tan(a), cos(a) != 0.0);
        d = select(vec3f(0.0), da / (cos(a) * cos(a)), cos(a) != 0.0);
      }
      case 14u: { v = floor(a); }
      case 29u: { v = bitcast<f32>(geo_word(w1)); }
//V:      case 30u: { fd_spill(w1, A0); }
//V:      case 31u: { let s = fd_spilled(w1); v = s.x; d = s.yzw; }
      case 15u, 16u, 17u, 18u, 19u, 20u, 21u, 22u, 23u: {
        let B0 = f_bd(w0, w1);
        let sw = (w0 & F_SWAP) != 0u;
        let A = select(A0, B0, sw);
        let B = select(B0, A0, sw);
        let a = A.x;
        let da = A.yzw;
        let b = B.x;
        let db = B.yzw;
        switch op {
          case 15u: { v = a + b; d = da + db; }
          case 16u: { v = a - b; d = da - db; }
          case 17u: { v = a * b; d = a * db + b * da; }
          case 18u: {
            v = select(0.0, a / b, b != 0.0);
            d = select(vec3f(0.0), (da - v * db) / b, b != 0.0);
          }
          case 19u: { v = min(a, b); d = select(db, da, a < b); }
          case 20u: { v = max(a, b); d = select(db, da, a > b); }
          case 21u: { v = atan2(a, b); d = atan2_slope(a, b, da, db); }
          case 22u: {
            v = c_power(a, b);
            d = select(vec3f(0.0), v * (b / a * da + log(max(a, 1e-30)) * db), a > 0.0);
          }
          default: { v = emax(a, b); d = emax_slope(a, b, da, db, v); }
        }
      }
      case 24u: {
        let chosen = fd_get(select(w1 & 255u, w0 >> 24u, a < 0.0));
        v = chosen.x;
        d = chosen.yzw;
      }
      case 25u: {
        let B = fd_get(w0 >> 24u);
        let C = fd_get(w1 & 255u);
        let id = w1 >> 11u;
        let m = (w1 >> 8u) & 7u;
        let q = vec3f(a, B.x, C.x);
        v = grid_value(id, m, q);
        // (The interpolant's slope by the chain rule through its
        // coordinates: each axis's derivative the component with that
        // axis more, 0 along one it already has or a coordinate that does
        // not change.)
        let dq = array<vec3f, 3>(da, B.yzw, C.yzw);
        for (var ax = 0u; ax < 3u; ax++) {
          if ((m >> ax) & 1u) == 0u && any(dq[ax] != vec3f(0.0)) {
            d += grid_value(id, m | (1u << ax), q) * dq[ax];
          }
        }
      }
      default: {}
    }
    let o = (w0 >> 8u) & 255u;
    if o < F_NO_STORE {
      fd_set(o, vec4f(v, d));
    }
  }
  if joins != 0u {
    return vec4f(r, g);
  }
  return fd_get(out & 255u);
}

// A paint's program at \`at\` at p, on \`fp_get\`/\`fp_set\` (a thread's own array
// \`fp_r\` in \`shade_paint\`, the group's \`fw\` elsewhere: interp.rs \`wgsl\`).
// Keeps \`fw_run\`'s four-wide prefetch and branchless arithmetic (to the bit)
// without pieces, joins or spills; its grids go through \`fp_grid\`, which a
// text whose paints read none makes 0.
fn fp_b(w0: u32, w1: u32) -> f32 {
  if (w0 & F_BCONST) != 0u {
    return bitcast<f32>(w1);
  }
  if (w0 & F_BMOMENT) != 0u {
    return bitcast<f32>(geo_word(w1));
  }
  return fp_get(w0 >> 24u);
}
fn fp_begin(at: u32, p: vec3f) -> u32 {
  fp_set(0u, p.x);
  fp_set(1u, p.y);
  fp_set(2u, p.z);
  return at + 4u;
}
fn fp_read(r: u32, wide: bool) -> f32 {
  if F_WIDE > 1u && wide {
    return fx_get(r);
  }
  return fp_get(r);
}
fn fp_run(at: u32, p: vec3f) {
  let n = geo_word(at);
  let base = fp_begin(at, p);
  var i = 0u;
  var c = f_block(base);
  while i < n {
    let nx = f_block(base + 2u * i + 8u);
    for (var k = 0u; k < 4u; k++) {
      let w0 = c[k].x;
      let w1 = c[k].y;
      let op = w0 & 31u;
      let a0 = fp_get((w0 >> 16u) & 255u);
      var a = a0;
      var v = 0.0;
      if op < 15u {
        if op < 9u {
          if op == 0u {
            v = bitcast<f32>(w1);
          } else if op < 4u {
            v = select(select(p.z, p.y, op == 2u), p.x, op == 1u);
          } else {
            // neg, abs, sqrt, square
            let s = select(sqrt(max(a, 0.0)), a * a, op == 8u);
            v = select(select(s, abs(a), op == 6u), -a, op == 5u);
          }
        } else {
          switch op {
            case 9u: { v = exp(a); }
            case 10u: { v = select(0.0, log(a), a > 0.0); }
            case 11u: { v = sin(a); }
            case 12u: { v = cos(a); }
            case 13u: { v = select(0.0, tan(a), cos(a) != 0.0); }
            default: { v = floor(a); }
          }
        }
      } else if op < 21u {
        // add, sub, mul, div, min, max
        let b0 = fp_b(w0, w1);
        let sw = (w0 & F_SWAP) != 0u;
        a = select(a0, b0, sw);
        let b = select(b0, a0, sw);
        let s = select(a + b, a - b, op == 16u);
        let m = select(min(a, b), max(a, b), op == 20u);
        let d = select(0.0, a / b, b != 0.0);
        v = select(select(select(m, d, op == 18u), a * b, op == 17u), s, op < 17u);
      } else if op < 24u {
        let b0 = fp_b(w0, w1);
        let sw = (w0 & F_SWAP) != 0u;
        a = select(a0, b0, sw);
        let b = select(b0, a0, sw);
        switch op {
          case 21u: { v = atan2(a, b); }
          case 22u: { v = c_power(a, b); }
          default: { v = emax(a, b); }
        }
      } else if op == 24u {
        v = fp_get(select(w1 & 255u, w0 >> 24u, a < 0.0));
      } else if op == 25u {
        v = fp_grid(w1 >> 11u, (w1 >> 8u) & 7u, vec3f(a, fp_get(w0 >> 24u), fp_get(w1 & 255u)));
      } else if op == F_MOMENT {
        v = bitcast<f32>(geo_word(w1));
      } else {
        continue;
      }
      let o = (w0 >> 8u) & 255u;
      if o < F_NO_STORE {
        fp_set(o, v);
      }
    }
    c = nx;
    i += 4u;
  }
}

// Part k's paint's program where p is: its cells' tree (interp.rs \`table\`,
// paint.rs), two words a node, a leaf's first word 3 (none: 0xffffffff).
// (Kept for the next ask where a pixel asks its cost, then its paint: a
// bounded pass's. Another asks once.)
var<private> fp_key: vec4u = vec4u(0xffffffffu);
var<private> fp_at: u32 = 0xffffffffu;
fn f_paint_at(k: u32, p: vec3f) -> u32 {
  if !BOUNDED {
    return f_paint_find(k, p);
  }
  let key = vec4u(k, bitcast<vec3u>(p));
  if all(key == fp_key) {
    return fp_at;
  }
  fp_key = key;
  fp_at = f_paint_find(k, p);
  return fp_at;
}
fn f_paint_find(k: u32, p: vec3f) -> u32 {
  let h = f_head();
  if k >= geo_word(h + 3u) {
    return 0xffffffffu;
  }
  let t = geo_word(h + 4u + 3u * geo_word(h + 2u) + 2u * k);
  if t == 0xffffffffu {
    return t;
  }
  var n = t;
  for (var d = 0u; d < 64u; d++) {
    let w0 = geo_word(n);
    if (w0 & 3u) == 3u {
      break;
    }
    n = t + 2u * ((w0 >> 2u) + select(1u, 0u, p[w0 & 3u] < bitcast<f32>(geo_word(n + 1u))));
  }
  return geo_word(n + 1u);
}
// Part k's paint at p (compiled.rs \`wgsl_paint\`): its six channels, -1e30
// where the body's own number holds. A leaf of constants (\`F_CONST_PAINT\`)
// is its words, read without running anything.
fn changing_paint(k: u32, p: vec3f) -> array<f32, 6> {
  var c = array<f32, 6>(-1e30, -1e30, -1e30, -1e30, -1e30, -1e30);
  let at = f_paint_at(k, p);
  if at == 0xffffffffu {
    return c;
  }
  let head = geo_word(at + 1u);
  if geo_word(at) == 0u && (head & F_CONST_PAINT) != 0u {
    for (var j = 0u; j < 6u; j++) {
      if ((head >> j) & 1u) != 0u {
        c[j] = bitcast<f32>(geo_word(at + 2u + j));
      }
    }
    return c;
  }
  let wide = (head & F_WIDE_BIT) != 0u;
  if F_WIDE > 1u && wide {
    fx_run(at, p, 0xffffffffu);
  } else {
    fp_run(at, p);
  }
  let ch = vec2u(geo_word(at + 2u), geo_word(at + 3u));
  for (var j = 0u; j < 6u; j++) {
    let r = (ch[j / 4u] >> (8u * (j % 4u))) & 255u;
    if r != F_NONE {
      c[j] = fp_read(r, wide);
    }
  }
  return c;
}
// Its steps there, what running it costs (shade.wgsl pays for them): as
// many steps of shader code as \`changing_cost\` says.
fn changing_paint_steps(k: u32, p: vec3f) -> u32 {
  let at = f_paint_at(k, p);
  if at == 0xffffffffu {
    return 0u;
  }
  return min(geo_word(at), 0xfffffffu / F_COST) * F_COST;
}
// What an instruction costs, in steps of shader code (TURNS
// \`changing_cost\`, interp.rs \`COST\`): a native group's formula (one
// \`changing_mine\` leaves to them, interp.rs \`wgsl_mine\`) its own step.
fn changing_step_cost(k: u32) -> u32 {
  return select(1u, F_COST, changing_mine(k));
}
`,
  Mi = `// What every formula made shader code needs once (compiled.rs PRELUDE).
//
// The value of a formula (\`NAME\`, \`NAME_slope\`) is plain single precision:
// what the sampling march, the hit's normal and paint use. What the proving
// marches rely on (\`NAME_range\`: every value a formula takes over a box;
// \`NAME_drange\`: that and its slope's range along a way; \`NAME_err\`, a
// point's value and bound, is the range over the point's own small box) is
// interval arithmetic: every number is a pair (lo, hi) the real value is
// between, and every operation on them is one of the PRIMITIVES below,
// whose ends are moved out, once, in \`iv_round\`, by what the GPU's
// arithmetic may take from them under WGSL's rules (section "Floating
// Point Accuracy"):
// - + - * are correctly rounded, but either way: under one unit (2^-23 of
//   the value). / is 2.5 units for a divisor in [2^-126, 2^126]; sqrt as
//   1 / inverseSqrt, taken as 8; exp and exp2 3 + 2|x| units; log and log2
//   3 units, or 2^-21 within [0.5, 2].
// - Subnormal numbers may be flushed to zero, in an operand or a result:
//   every end is moved out by IV_TINY beside its units, more than a flush
//   of a result takes; an end that is itself subnormal is first moved out
//   to IV_TINY (\`iv_norm\`), so a flush of an operand only ever moves an end
//   outward.
// - A compiler may reassociate (WGSL 15.7.5): each primitive's result is
//   passed through \`fz\` (an exclusive or with a word that is 0 at run time
//   but that no compiler can know is: \`fence_word\`), so each operation
//   runs on the operands written.
// - It may assume no overflow, infinity or NaN, and once an intermediate
//   overflows or is infinite or NaN the value is indeterminate (WGSL 15.7):
//   nothing can be caught after the fact, so the rule is a precondition,
//   kept BEFORE each operation. Every number the bound arithmetic runs on
//   is finite: an end is within IV_BIG or is the mark IV_INF = 1e19
//   (unbounded that way, perhaps infinite), so sums stay under 2e19 and
//   products under 1e38, a single's; every argument of a division, sqrt,
//   exp and log is checked or clamped into its domain before the call.
//   What comes in is finite by construction: a constant and a moment's
//   number by the CPU (compiled.rs \`interval_of\`, \`moment_word\`: an
//   infinite kernel value comes in as a finite mark of its sign), a grid's
//   samples (grids.rs \`Grid::unsound\`: no bound reads a grid with one not
//   finite), the slope bound (shapes.rs \`lip_of\`, by its bits), the held ray (the
//   walk's singles). \`iv_norm\`'s comparisons
//   normalise finite ends; they are not a NaN detector.
// - An interval holds the KERNEL's value (ink-core graph.rs \`un_f64\`,
//   \`bin_f64\`: an extended real; NaN never, for a provable formula,
//   compiled.rs \`Changing::unprovable\`): an unbounded end holds the
//   infinity that way too, and each operation's special points (ln 0 =
//   -infinity, x / 0 = 0, pow(0, -n) = +infinity, atan2 of either zero on
//   the negative axis = +pi, ...) are the kernel's
//   (tests/kernel_semantics.rs \`special_points_are_the_kernels\`, its
//   table in the README).
// The COMPOSITES (sin, cos, tan, atan2, powers, emax, a grid's reading,
// slope ranges, the marches' proofs) are written only as calls of the
// primitives, a polynomial's remainder stated as one interval added; none
// does float arithmetic of its own (tests/mechanism.rs
// \`bound_code_does_no_arithmetic_but_the_primitives_own\` checks the
// shader text).

// The fence (above): every \`_range\`, \`_drange\` and march sets it first
// (\`iv_begin\`).
var<private> fz0: u32 = 0u;
fn fz(x: f32) -> f32 {
  return bitcast<f32>(bitcast<u32>(x) ^ fz0);
}
fn fz2(x: vec2f) -> vec2f {
  return bitcast<vec2f>(bitcast<vec2u>(x) ^ vec2u(fz0));
}
fn fz3(x: vec3f) -> vec3f {
  return bitcast<vec3f>(bitcast<vec3u>(x) ^ vec3u(fz0));
}
fn iv_begin() {
  fz0 = fence_word();
}

// A unit in the last place, relative (2^-23).
const IV_U: f32 = 1.1920929e-7;
// More than any flush to zero takes (2^-126 = 1.2e-38), many times over.
const IV_TINY: f32 = 1e-36;
// Ends past this are unbounded; an unbounded end is IV_INF (its sums with
// any end stay past IV_BIG, its products finite: 1e38).
const IV_BIG: f32 = 1e18;
const IV_INF: f32 = 1e19;
const IV_NEG_INF: f32 = -1e19;
// Arguments the GPU's functions are trusted on: sqrt's and log's above
// IV_LEAST (2^-100: well normal), exp's and exp2's within these.
const IV_LEAST: f32 = 7.888609e-31;
const IV_SQRT_LEAST: f32 = 8.881784e-16;

// ==== PRIMITIVES ====
// Each takes and gives normalised intervals (\`iv_norm\`); tests/mechanism.rs
// \`primitives_hold_every_value_on_this_gpu\` holds each against double.

// An interval as every primitive leaves it: an end past IV_BIG, infinite
// or NaN unbounded that way (a lower end past +IV_BIG lowered to IV_BIG,
// an upper end past -IV_BIG raised to it: both still bounds); a subnormal
// end moved out to IV_TINY (a GPU may flush it to 0, which could move it
// in).
fn iv_norm(o: vec2f) -> vec2f {
  // (The subnormal ends found from their bits, before any operation that
  // might flush them.)
  let b = bitcast<vec2u>(o);
  let sub = ((b & vec2u(0x7f800000u)) == vec2u(0u)) & ((b & vec2u(0x007fffffu)) != vec2u(0u));
  let lo = select(min(o.x, IV_BIG), IV_NEG_INF, !(o.x >= -IV_BIG));
  let hi = select(max(o.y, -IV_BIG), IV_INF, !(o.y <= IV_BIG));
  return vec2f(select(lo, -IV_TINY, sub.x), select(hi, IV_TINY, sub.y));
}
// The one place rounding is accounted: \`r\`'s ends, each worked out by one
// operation of the GPU on its operands, each within \`n\` units in the last
// place of its real value s (and \`ab\` more, absolute) beside a flush.
// Moved out by that many units of the end c as computed (a unit of s is at
// most one of c where n <= 1: c is s rounded; else at most two), plus ab
// and IV_TINY (a flush: what only a tiny c can have lost), then one single
// further out (\`iv_next_out\`: what rounding that subtraction itself may
// have taken), normalised. The unit of c is its exponent's power of two
// times 2^-23, read from its bits: d is exact but for the IV_TINY and ab
// added.
fn iv_round(r: vec2f, n: vec2f, ab: f32) -> vec2f {
  let c = fz2(r);
  let p2 = bitcast<vec2f>(bitcast<vec2u>(c) & vec2u(0x7f800000u));
  let m = select(2.0 * n, n, n <= vec2f(1.0));
  let d = p2 * (m * IV_U) + vec2f(ab + IV_TINY);
  let o = fz2(vec2f(c.x - d.x, c.y + d.y));
  return iv_norm(iv_next_out(o));
}
// The single below o.x and the one above o.y (a 0 end: IV_TINY out).
fn iv_next_out(o: vec2f) -> vec2f {
  let b = bitcast<vec2u>(o);
  let lo = select(select(-IV_TINY, bitcast<f32>(b.x + 1u), o.x < 0.0), bitcast<f32>(b.x - 1u), o.x > 0.0);
  let hi = select(select(IV_TINY, bitcast<f32>(b.y + 1u), o.y > 0.0), bitcast<f32>(b.y - 1u), o.y < 0.0);
  return vec2f(lo, hi);
}
fn iv_all() -> vec2f {
  return vec2f(IV_NEG_INF, IV_INF);
}
fn iv_known(a: vec2f) -> bool {
  return a.x >= -IV_BIG && a.y <= IV_BIG;
}
fn iv_zero(a: vec2f) -> bool {
  return a.x == 0.0 && a.y == 0.0;
}
// A single that is the value exactly (a sample, a box's end, a whole number).
fn iv_exact(x: f32) -> vec2f {
  return iv_norm(vec2f(x));
}
// A box's own ends, as given (each coordinate's least and most).
fn iv_coord(lo: f32, hi: f32) -> vec2f {
  return iv_norm(vec2f(lo, hi));
}
// A single within \`n\` units of the value (a moment's number, rounded from
// double: half a unit, and a flush).
fn iv_single(x: f32, n: f32) -> vec2f {
  if !(abs(x) <= IV_BIG) {
    return iv_all();
  }
  return iv_round(vec2f(x), vec2f(n), 0.0);
}
fn iv_neg(a: vec2f) -> vec2f {
  return vec2f(-a.y, -a.x);
}
fn iv_abs(a: vec2f) -> vec2f {
  return vec2f(max(max(a.x, -a.y), 0.0), max(-a.x, a.y));
}
fn iv_min(a: vec2f, b: vec2f) -> vec2f {
  return min(a, b);
}
fn iv_max(a: vec2f, b: vec2f) -> vec2f {
  return max(a, b);
}
// Either of a and b.
fn iv_hull(a: vec2f, b: vec2f) -> vec2f {
  return vec2f(min(a.x, b.x), max(a.y, b.y));
}
// a, where the value is known to be within k too (sin within [-1, 1]).
fn iv_meet(a: vec2f, k: vec2f) -> vec2f {
  let r = vec2f(max(a.x, k.x), min(a.y, k.y));
  return select(r, k, r.x > r.y);
}
fn iv_floor(a: vec2f) -> vec2f {
  return floor(a);
}
// The kernel's select: b where a < 0, else c.
fn iv_select(a: vec2f, b: vec2f, c: vec2f) -> vec2f {
  return select(select(iv_hull(b, c), c, a.x >= 0.0), b, a.y < 0.0);
}
fn iv_fix(r: vec2f, lo_inf: bool, hi_inf: bool) -> vec2f {
  return vec2f(select(r.x, IV_NEG_INF, lo_inf), select(r.y, IV_INF, hi_inf));
}
// (An exact 0 added or multiplied by changes nothing or makes 0 exactly:
// no widening, so a chain of them stays exact.)
// (An unbounded end plus any end is past IV_BIG: unbounded.)
fn iv_add(a: vec2f, b: vec2f) -> vec2f {
  let r = iv_round(a + b, vec2f(1.0), 0.0);
  return select(select(r, a, iv_zero(b)), b, iv_zero(a));
}
fn iv_sub(a: vec2f, b: vec2f) -> vec2f {
  return iv_add(a, iv_neg(b));
}
fn iv_mul(a: vec2f, b: vec2f) -> vec2f {
  let p = vec4f(a.x * b.x, a.x * b.y, a.y * b.x, a.y * b.y);
  let r = iv_round(vec2f(min(min(p.x, p.y), min(p.z, p.w)), max(max(p.x, p.y), max(p.z, p.w))), vec2f(1.0), 0.0);
  return select(select(iv_all(), r, iv_known(a) && iv_known(b)), vec2f(0.0), iv_zero(a) || iv_zero(b));
}
// The kernel's a / b (graph.rs \`div_f64\`): 0 where b is 0, either zero. A
// divisor exactly 0: 0; a dividend exactly 0: 0 (0 / x, and the kernel's
// 0 / 0); one whose
// range holds 0, or comes within 2^-100 of it, or a quotient past IV_BIG:
// unbounded.
fn iv_div(a: vec2f, b: vec2f) -> vec2f {
  if iv_zero(a) || iv_zero(b) {
    return vec2f(0.0);
  }
  if !iv_known(a) || !iv_known(b) || !(b.x > 0.0 || b.y < 0.0) {
    return iv_all();
  }
  let least = select(-b.y, b.x, b.x > 0.0);
  let most = max(abs(a.x), abs(a.y));
  if !(least >= IV_LEAST) || !(most <= IV_BIG * least) {
    return iv_all();
  }
  let p = vec4f(a.x / b.x, a.x / b.y, a.y / b.x, a.y / b.y);
  return iv_round(vec2f(min(min(p.x, p.y), min(p.z, p.w)), max(max(p.x, p.y), max(p.z, p.w))), vec2f(2.5), 0.0);
}
fn iv_sq(a: vec2f) -> vec2f {
  let m = iv_abs(a);
  let r = iv_round(m * m, vec2f(1.0), 0.0);
  return vec2f(max(r.x, 0.0), r.y);
}
// sqrt(max(a, 0)), the kernel's (+infinity's root unbounded, -infinity's
// 0): an end under IV_LEAST taken as 0 (below)
// or IV_LEAST (above), whose roots are exact bounds.
fn iv_sqrt(a: vec2f) -> vec2f {
  if a.y <= 0.0 {
    return vec2f(0.0);
  }
  let l = select(sqrt(clamp(a.x, IV_LEAST, IV_BIG)), 0.0, a.x <= IV_LEAST);
  let h = select(sqrt(clamp(a.y, IV_LEAST, IV_BIG)), IV_SQRT_LEAST, a.y <= IV_LEAST);
  let r = iv_round(vec2f(l, h), vec2f(8.0), 0.0);
  return iv_fix(vec2f(max(r.x, 0.0), r.y), false, a.y > IV_BIG);
}
// exp: rising; an argument below -87 gives at least 0, above 41 unbounded.
fn iv_exp(a: vec2f) -> vec2f {
  let x = clamp(a, vec2f(-87.0), vec2f(41.0));
  let r = iv_round(exp(x), vec2f(3.0) + 2.0 * abs(x), 0.0);
  return iv_fix(vec2f(select(max(r.x, 0.0), 0.0, a.x < -87.0), r.y), false, a.y > 41.0);
}
fn iv_exp2(a: vec2f) -> vec2f {
  let x = clamp(a, vec2f(-125.0), vec2f(59.0));
  let r = iv_round(exp2(x), vec2f(3.0) + 2.0 * abs(x), 0.0);
  return iv_fix(vec2f(select(max(r.x, 0.0), 0.0, a.x < -125.0), r.y), false, a.y > 59.0);
}
// The kernel's ln (graph.rs \`ln_f64\`): ln a where a > 0, -infinity where
// a is 0 (either zero), 0 where a < 0. A wholly negative a: exactly 0.
// Else an argument that may be under IV_LEAST (0 among it) leaves the low
// end unbounded; the high end is ln of max(a.y, IV_LEAST) (rising), and 0
// where a may be negative. (It was 0 at a = 0, the old viewer's own rule:
// round eight, finding 2.)
fn iv_log(a: vec2f) -> vec2f {
  if a.y < 0.0 {
    return vec2f(0.0);
  }
  let x = clamp(a, vec2f(IV_LEAST), vec2f(IV_BIG));
  let r = iv_round(log(x), vec2f(3.0), 4.8e-7);
  let lo = select(r.x, IV_NEG_INF, a.x < IV_LEAST);
  let hi = select(r.y, max(r.y, 0.0), a.x < 0.0);
  return iv_fix(vec2f(lo, hi), false, a.y > IV_BIG);
}
// log2 where a > 0 (pow's; the caller has a above IV_LEAST).
fn iv_log2(a: vec2f) -> vec2f {
  if !(a.x >= IV_LEAST) {
    return iv_all();
  }
  let x = clamp(a, vec2f(IV_LEAST), vec2f(IV_BIG));
  let r = iv_round(log2(x), vec2f(3.0), 4.8e-7);
  return iv_fix(r, false, a.y > IV_BIG);
}

// A point's value and bound from the range over its box (\`NAME_err\`): a
// value near its middle and how far either end is from it, rounded up
// (unknown: IV_BIG).
fn iv_midrad(r: vec2f) -> vec2f {
  if !iv_known(r) {
    return vec2f(0.0, IV_BIG);
  }
  let m = fz(0.5 * r.x + 0.5 * r.y);
  let s = fz2(vec2f(r.y - m, m - r.x));
  let t = fz2(s + abs(s) * (3.0 * IV_U) + vec2f(IV_TINY));
  return vec2f(m, max(max(t.x, t.y), 0.0));
}
// The box p - pe .. p + pe (pe >= 0), each end rounded out: per axis.
fn iv_box(p: vec3f, pe: vec3f) -> array<vec2f, 3> {
  let lo = fz3(p - pe);
  let hi = fz3(p + pe);
  let l = fz3(lo - fz3(abs(lo) * (3.0 * IV_U) + vec3f(IV_TINY)));
  let h = fz3(hi + fz3(abs(hi) * (3.0 * IV_U) + vec3f(IV_TINY)));
  return array<vec2f, 3>(iv_norm(vec2f(l.x, h.x)), iv_norm(vec2f(l.y, h.y)), iv_norm(vec2f(l.z, h.z)));
}

// ==== COMPOSITES ====
// Only calls of the primitives, comparisons of ends (which way to go) and
// constant intervals (a remainder stated as one).

// Plain values (no bound), for the sampling march, normals and paint:
// not bound code.
fn c_power(a: f32, b: f32) -> f32 {
  var v = 0.0;
  if a > 0.0 {
    v = pow(a, b);
  } else if a == 0.0 {
    v = select(0.0, 1.0, b == 0.0);
  } else if floor(b) == b {
    v = pow(-a, b) * select(1.0, -1.0, fract(abs(b) * 0.5) == 0.5);
  }
  return select(0.0, v, abs(v) < 3.0e38);
}
fn emax(a: f32, b: f32) -> f32 {
  let m = max(a, b);
  let pa = max(a, 0.0);
  let pb = max(b, 0.0);
  return select(m, sqrt(pa * pa + pb * pb), m > 0.0);
}
// (atan2's slope, a function so that no constant operand's square is left
// for the compiler to fold past a single: round eight, finding 4.)
fn atan2_slope(a: f32, b: f32, da: vec3f, db: vec3f) -> vec3f {
  let r = a * a + b * b;
  return select(vec3f(0.0), (b * da - a * db) / r, r > 0.0);
}
fn emax_slope(a: f32, b: f32, da: vec3f, db: vec3f, v: f32) -> vec3f {
  let m = max(a, b);
  let pa = max(a, 0.0);
  let pb = max(b, 0.0);
  return select(select(db, da, a > b), (pa * da + pb * db) / max(v, 1e-30), m > 0.0);
}

// A moment's number: the kernel's value rounded from double to a single by
// the CPU (half a unit); one past IV_BIG, infinite among them, comes as the
// largest single of its sign (compiled.rs \`moment_word\`, finite): at least
// IV_BIG that way, perhaps infinite.
fn iv_moment(m: f32) -> vec2f {
  if m > IV_BIG {
    return vec2f(IV_BIG, IV_INF);
  }
  if m < -IV_BIG {
    return vec2f(IV_NEG_INF, -IV_BIG);
  }
  return iv_single(m, 0.5);
}

// sin and cos over a (the sin's range, then the cos's): at a single m near
// a's middle (\`iv_sincos_at\`), then about it: sin x = sin m + cos m D -
// sin(xi) D^2 / 2 and cos x = cos m - sin m D - cos(xi) D^2 / 2 for D = x -
// m, the last term stated as [-1/2, 1/2] D^2 (a box's range stays as narrow
// as its slope makes it; Horner's rule on a wide interval is not). Within
// [-1, 1]. |a| past 1e5: [-1, 1].
fn iv_sincos(a: vec2f) -> vec4f {
  let unit = vec4f(-1.0, 1.0, -1.0, 1.0);
  if !(a.x >= -1e5) || !(a.y <= 1e5) {
    return unit;
  }
  let m = iv_midrad(a).x;
  let sc = iv_sincos_at(m);
  let d = iv_sub(a, iv_exact(m));
  let rest = iv_mul(vec2f(-0.5, 0.5), iv_sq(d));
  let s = iv_add(iv_add(sc.xy, iv_mul(sc.zw, d)), rest);
  let c = iv_add(iv_sub(sc.zw, iv_mul(sc.xy, d)), rest);
  return vec4f(iv_meet(s, unit.xy), iv_meet(c, unit.zw));
}
// sin and cos of a single x (taken exactly), as intervals. x = k pi/2 + r
// for a whole k (any k is right): r = x - k C1 - k C2 - k C3 (k C1, k C2
// exact for |k| < 2^16), less k times pi/2's rest (C1 + C2 + C3 is pi/2 to
// 5.2e-14: the interval S_REST). Then sin r and cos r by their Taylor
// polynomials to r^13 and r^14 for |r| <= 1.6, coefficients as intervals
// holding 1/n!, remainders under 1.6^15/15! = 8.9e-10 and 1.6^16/16! =
// 8.9e-11 (S_TAIL, C_TAIL); the quadrant k mod 4 then says which is which,
// and the sign.
const S_C1: f32 = 1.5703125;
const S_C2: f32 = 4.8255920410156250e-4;
const S_C3: f32 = 1.2675908e-6;
const S_REST: vec2f = vec2f(-6e-14, 6e-14);
const S_TAIL: vec2f = vec2f(-9e-10, 9e-10);
const C_TAIL: vec2f = vec2f(-9e-11, 9e-11);
const S_TWO_PI: vec2f = vec2f(0.6366197466850281, 0.6366198062896729);
// (The coefficients of sin r / r and cos r in r^2, highest first: intervals
// holding 1/n! with its sign; sin's has one 0 first, to run with cos's.)
var<private> S_SIN: array<vec2f, 8> = array<vec2f, 8>(
  vec2f(0.0),
  vec2f(1.6059042984295502e-10, 1.6059044372074283e-10),
  vec2f(-2.5052109720036242e-08, -2.5052107943679403e-08),
  vec2f(2.7557318844628753e-06, 2.7557321118365508e-06),
  vec2f(-0.00019841270113829523, -0.00019841268658638),
  vec2f(0.00833333283662796, 0.008333333767950535),
  vec2f(-0.1666666716337204, -0.1666666567325592),
  vec2f(1.0),
);
var<private> S_COS: array<vec2f, 8> = array<vec2f, 8>(
  vec2f(-1.1470746227870698e-11, -1.147074536050896e-11),
  vec2f(2.0876755879584152e-09, 2.08767581000302e-09),
  vec2f(-2.755731998149713e-07, -2.7557317139326187e-07),
  vec2f(2.48015858232975e-05, 2.4801587642286904e-05),
  vec2f(-0.0013888889225199819, -0.00138888880610466),
  vec2f(0.0416666641831398, 0.0416666679084301),
  vec2f(-0.5),
  vec2f(1.0),
);
fn iv_sincos_at(x: f32) -> vec4f {
  let unit = vec4f(-1.0, 1.0, -1.0, 1.0);
  let a = iv_exact(x);
  // (k: x times 2/pi, plus a half, its floor: a choice, not a bound.)
  let kk = iv_floor(iv_add(iv_mul(a, S_TWO_PI), vec2f(0.5)));
  let k = iv_exact(kk.x);
  var r = iv_sub(a, iv_mul(k, vec2f(S_C1)));
  r = iv_sub(r, iv_mul(k, vec2f(S_C2)));
  r = iv_sub(r, iv_mul(k, vec2f(S_C3)));
  r = iv_sub(r, iv_mul(iv_abs(k), S_REST));
  if !(r.x >= -1.6) || !(r.y <= 1.6) {
    return unit;
  }
  // (Horner's rule for both, highest power first, as a loop the compiler
  // cannot unroll: its count is the fence's 0 plus 8.)
  let q = iv_sq(r);
  var ps = vec2f(0.0);
  var pc = vec2f(0.0);
  for (var j = 0u; j < 8u + fz0; j++) {
    ps = iv_add(iv_mul(ps, q), S_SIN[j]);
    pc = iv_add(iv_mul(pc, q), S_COS[j]);
  }
  let s = iv_add(iv_mul(ps, r), S_TAIL);
  let c = iv_add(pc, C_TAIL);
  // (The quadrant: k mod 4, from k's whole value.)
  let quad = i32(kk.x) & 3;
  var sc = vec4f(s, c);
  if quad == 1 {
    sc = vec4f(c, iv_neg(s));
  } else if quad == 2 {
    sc = vec4f(iv_neg(s), iv_neg(c));
  } else if quad == 3 {
    sc = vec4f(iv_neg(c), s);
  }
  return vec4f(iv_meet(sc.xy, unit.xy), iv_meet(sc.zw, unit.zw));
}
// tan: sin over cos (a cos that may be 0, near a pole: unbounded).
fn iv_tan(a: vec2f) -> vec2f {
  let sc = iv_sincos(a);
  return iv_div(sc.xy, sc.zw);
}
// atan of a single z (taken exactly): its size m; past 1, pi/2 - atan(1/m)
// (1/m an interval); then past tan(pi/8) = 0.41421356, pi/4 +
// atan((w - 1) / (w + 1)); atan v for |v| <= 0.4143 by its series to v^17,
// coefficients as intervals holding 1/n, remainder under 0.4143^19/19 =
// 2.9e-9 (A_TAIL); its sign z's. Each case chosen by a select of
// intervals, so the series is worked out once.
const A_TAIL: vec2f = vec2f(-3e-9, 3e-9);
const A_PI4: vec2f = vec2f(0.7853981256484985, 0.7853981852531433);
const A_PI2: vec2f = vec2f(1.570796251296997, 1.5707963705062866);
const A_PI: vec2f = vec2f(3.141592502593994, 3.1415927410125732);
var<private> A_SER: array<vec2f, 9> = array<vec2f, 9>(
  vec2f(0.05882352590560913, 0.05882352963089943),
  vec2f(-0.06666667014360428, -0.06666666269302368),
  vec2f(0.07692307233810425, 0.07692307978868484),
  vec2f(-0.09090909361839294, -0.09090908616781235),
  vec2f(0.1111111044883728, 0.1111111119389534),
  vec2f(-0.1428571492433548, -0.1428571343421936),
  vec2f(0.19999998807907104, 0.20000000298023224),
  vec2f(-0.3333333432674408, -0.3333333134651184),
  vec2f(1.0),
);
fn iv_atan_at(z: f32) -> vec2f {
  if !(z <= IV_BIG) {
    return A_PI2;
  }
  if !(z >= -IV_BIG) {
    return iv_neg(A_PI2);
  }
  let m = iv_abs(iv_exact(z));
  let big = m.x > 1.0;
  let w = select(m, iv_div(vec2f(1.0), m), big);
  let red = w.x > 0.41421356;
  let v = select(w, iv_div(iv_sub(w, vec2f(1.0)), iv_add(w, vec2f(1.0))), red);
  if !(v.x >= -0.4143) || !(v.y <= 0.4143) {
    return iv_hull(iv_neg(A_PI2), A_PI2);
  }
  let q = iv_sq(v);
  var p = vec2f(0.0);
  for (var j = 0u; j < 9u + fz0; j++) {
    p = iv_add(iv_mul(p, q), A_SER[j]);
  }
  var t = iv_add(iv_mul(p, v), A_TAIL);
  t = select(t, iv_add(A_PI4, t), red);
  t = select(t, iv_sub(A_PI2, t), big);
  return select(t, iv_neg(t), z < 0.0);
}
// atan over an interval z: rising, so its low end's low end and its high
// end's high end (one end at a time, in a loop the compiler keeps).
fn iv_atan(z: vec2f) -> vec2f {
  var r = vec2f(IV_INF, IV_NEG_INF);
  for (var e = 0u; e < 2u + fz0; e++) {
    let end = select(z.xx, z.yy, e == 1u);
    r = iv_hull(r, iv_atan_at(end.x));
  }
  return r;
}
// The kernel's atan2(a, b) over a box: where b > 0 throughout, atan(a/b);
// where a > 0 throughout, pi/2 - atan(b/a); where a < 0 throughout,
// -pi/2 - atan(b/a); else (the box may hold the origin, or the cut along
// negative b where the value jumps by 2 pi) all it can be, [-pi, pi]. A
// quotient past IV_BIG is unbounded, and atan's unbounded ends are +-pi/2.
fn iv_atan2(a: vec2f, b: vec2f) -> vec2f {
  let all = iv_hull(iv_neg(A_PI), A_PI);
  let right = b.x > 0.0;
  if !right && !(a.x > 0.0) && !(a.y < 0.0) {
    return all;
  }
  let t = iv_atan(iv_div(select(b, a, right), select(a, b, right)));
  let off = select(select(iv_neg(A_PI2), A_PI2, a.x > 0.0), vec2f(0.0), right);
  return iv_meet(iv_add(off, select(iv_neg(t), t, right)), all);
}
// The kernel's power (graph.rs \`pow_f64\`) a^n for a whole n, |n| < 64, by
// squaring: an even power of |a| (its ranges' products rising), an odd one
// a times that; a negative one 1 over it, where that may be 0 (0 among
// it) unbounded: the kernel's pow(0, -n) is +infinity, not division's 0.
// (Past double's reach the kernel's value is the infinity, which an
// unbounded end holds; the old rule took 0 in there: round eight.)
fn iv_powi(a: vec2f, n: i32) -> vec2f {
  if n == 0 {
    return vec2f(1.0);
  }
  let m = u32(abs(n));
  let e = iv_powe(iv_abs(a), m & ~1u);
  var r = select(e, iv_mul(a, e), (m & 1u) == 1u);
  if n < 0 {
    if !(r.x > 0.0 || r.y < 0.0) {
      return iv_all();
    }
    r = iv_div(vec2f(1.0), r);
  }
  return r;
}
// x^m for x >= 0 (an interval of them), m even or 0, by squaring.
fn iv_powe(x: vec2f, m: u32) -> vec2f {
  var r = vec2f(1.0);
  var b = x;
  var k = m;
  loop {
    if k == 0u {
      break;
    }
    if (k & 1u) != 0u {
      r = iv_mul(r, b);
    }
    k = k >> 1u;
    if k != 0u {
      b = iv_sq(b);
    }
  }
  return r;
}
// The kernel's pow(a, b), nothing known of b: where a is surely above
// IV_LEAST, exp2(b log2 a) (an unbounded b: [0, unbounded], which holds
// the kernel's 0, 1 and +infinity); else all it can be (0 for a negative
// base to a power not whole, +infinity for 0 to a negative one).
fn iv_pow(a: vec2f, b: vec2f) -> vec2f {
  if !(a.x >= IV_LEAST) {
    return iv_all();
  }
  return iv_exp2(iv_mul(b, iv_log2(a)));
}
// emax: where max(a, b) > 0, sqrt(max(a,0)^2 + max(b,0)^2), else max(a,
// b); where the switch may be inside, either (the two meet at it).
fn iv_emax(a: vec2f, b: vec2f) -> vec2f {
  let m = iv_max(a, b);
  let p = iv_sqrt(iv_add(iv_sq(iv_max(a, vec2f(0.0))), iv_sq(iv_max(b, vec2f(0.0)))));
  return select(select(iv_hull(m, p), m, m.y <= 0.0), p, m.x > 0.0);
}

// ---- Slope ranges (\`_drange\`) ----
// How far a stretch's value may jump beside what its slope's range says
// (\`_drange\` sets it, its high end): its change over the stretch is the
// slope's range times the stretch's length, give or take this. Unbounded:
// unknown.
var<private> dr_jump: f32 = 0.0;
// A floor's steps over r: none where r is one whole number's, else how many.
fn dr_jfloor(r: vec2f) -> vec2f {
  let f = iv_floor(r);
  return iv_hull(vec2f(0.0), iv_sub(iv_exact(f.y), iv_exact(f.x)));
}
// The range of a step's slope along a direction over a box, by the chain
// rule on the ranges of its operands and their slopes; all it can be
// (\`iv_all\`) where the step may jump or its slope has no bound.
fn dr_abs(r: vec2f, q: vec2f) -> vec2f {
  return select(select(iv_hull(q, iv_neg(q)), iv_neg(q), r.y < 0.0), q, r.x > 0.0);
}
fn dr_sqrt(r: vec2f, q: vec2f) -> vec2f {
  if r.y <= 0.0 || iv_zero(q) {
    return vec2f(0.0);
  }
  if r.x > IV_LEAST {
    return iv_mul(q, iv_div(vec2f(0.5), iv_sqrt(r)));
  }
  return iv_all();
}
// (ln is 0 for a negative argument and -infinity at 0: a stretch whose
// argument may reach 0 jumps there, all it can be.)
fn dr_log(r: vec2f, q: vec2f) -> vec2f {
  if r.y < 0.0 || iv_zero(q) {
    return vec2f(0.0);
  }
  if r.x > 0.0 {
    return iv_div(q, r);
  }
  return iv_all();
}
fn dr_div(ra: vec2f, qa: vec2f, rb: vec2f, qb: vec2f) -> vec2f {
  if iv_zero(rb) {
    return vec2f(0.0);
  }
  return iv_div(iv_sub(iv_mul(qa, rb), iv_mul(ra, qb)), iv_sq(rb));
}
// min(a, b): a's slope where a is below b throughout, b's where above, else either.
fn dr_min(ra: vec2f, qa: vec2f, rb: vec2f, qb: vec2f) -> vec2f {
  return select(select(iv_hull(qa, qb), qb, rb.y < ra.x), qa, ra.y < rb.x);
}
fn dr_union(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(iv_min(a.xy, b.xy), dr_min(a.xy, a.zw, b.xy, b.zw));
}
fn dr_cut(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(iv_max(a.xy, b.xy), dr_min(iv_neg(a.xy), a.zw, iv_neg(b.xy), b.zw));
}
// atan2's slope, (b qa - a qb) / (a^2 + b^2), where the box leaves out the
// cut along negative b and the origin (as iv_atan2).
fn dr_atan2(ra: vec2f, qa: vec2f, rb: vec2f, qb: vec2f) -> vec2f {
  if rb.x > 0.0 || ra.x > 0.0 || ra.y < 0.0 {
    return iv_div(iv_sub(iv_mul(rb, qa), iv_mul(ra, qb)), iv_add(iv_sq(ra), iv_sq(rb)));
  }
  return iv_all();
}
fn dr_powi(ra: vec2f, qa: vec2f, n: i32) -> vec2f {
  if n == 0 {
    return vec2f(0.0);
  }
  return iv_mul(iv_mul(iv_exact(f32(n)), iv_powi(ra, n - 1)), qa);
}
fn dr_pow(ra: vec2f, qa: vec2f, rb: vec2f, qb: vec2f, r: vec2f) -> vec2f {
  if ra.x > IV_LEAST {
    return iv_mul(r, iv_add(iv_mul(rb, iv_div(qa, ra)), iv_mul(iv_log(ra), qb)));
  }
  return iv_all();
}
// emax's slope is a's times a weight in [0, 1] plus b's times another.
fn dr_emax(qa: vec2f, qb: vec2f) -> vec2f {
  return iv_add(iv_hull(qa, vec2f(0.0)), iv_hull(qb, vec2f(0.0)));
}
`,
  zi = `// A sampled grid's reading (grids.rs): \`grid_value\` plain (the sampling
// march's, normals'), \`grid_range\` an interval holding the kernel's
// component over a box (the proving marches'), \`grid_dq\` its change along
// a way. The bound code is made of PRELUDE's primitives only: the cell
// coordinate (q - o) / h worked out on intervals (the descriptor holds the
// singles either side of the kernel's origin and spacing), clamped into the
// grid as the kernel clamps it, and per cell the box meets the lerps on
// intervals of the samples (exact singles), divided by the spacing once per
// differentiated axis. A flush or rounding anywhere is in the interval it
// happened in, carried through the division: round seven of the review,
// finding 1 (a difference of two samples flushed to 0, then divided by a
// spacing of 1e-6, drew a surface 0.735 mm off, sure).
fn grid_sample(at: u32, n: vec3u, i: vec3u) -> f32 {
  return bitcast<f32>(geo_word(at + (i.z * n.y + i.y) * n.x + i.x));
}
fn grid_value(id: u32, mask: u32, q: vec3f) -> f32 {
  let b = grids_at() + GRID_DESC * id;
  let o = vec3f(bitcast<f32>(geo_word(b)), bitcast<f32>(geo_word(b + 1u)), bitcast<f32>(geo_word(b + 2u)));
  // The lower endpoint doubles as the sentinel for unreadable bounds.
  let h = bitcast<f32>(geo_word(b + 11u));
  let n = vec3u(geo_word(b + 4u), geo_word(b + 5u), geo_word(b + 6u));
  let at = geo_word(b + 7u);
  let u = clamp((q - o) / h, vec3f(0.0), vec3f(n - 1u));
  let i = min(vec3u(floor(u)), max(n, vec3u(2u)) - 2u);
  let t = u - vec3f(i);
  let j = min(i + 1u, n - 1u);
  let d = vec3<bool>((mask & 1u) != 0u, (mask & 2u) != 0u, (mask & 4u) != 0u);
  let x00 = grid_lerp(grid_sample(at, n, i), grid_sample(at, n, vec3u(j.x, i.y, i.z)), t.x, d.x);
  let x10 = grid_lerp(grid_sample(at, n, vec3u(i.x, j.y, i.z)), grid_sample(at, n, vec3u(j.x, j.y, i.z)), t.x, d.x);
  let x01 = grid_lerp(grid_sample(at, n, vec3u(i.x, i.y, j.z)), grid_sample(at, n, vec3u(j.x, i.y, j.z)), t.x, d.x);
  let x11 = grid_lerp(grid_sample(at, n, vec3u(i.x, j.y, j.z)), grid_sample(at, n, j), t.x, d.x);
  var r = grid_lerp(grid_lerp(x00, x10, t.y, d.y), grid_lerp(x01, x11, t.y, d.y), t.z, d.z);
  for (var k = 0u; k < countOneBits(mask); k++) {
    r = r / h;
  }
  return r;
}
// a + (b - a) t, or b - a along a differentiated axis (plain).
fn grid_lerp(a: f32, b: f32, t: f32, diff: bool) -> f32 {
  let d = b - a;
  return select(a + d * t, d, diff);
}

// ---- Bound code (PRELUDE's primitives only) ----
// The grid's origin along each axis and spacing as intervals holding the
// kernel's doubles (grids.rs \`words\`); a spacing whose low end is 0 marks
// a grid whose samples are not all finite singles within IV_BIG: unknown.
fn grid_o(b: u32, k: u32) -> vec2f {
  return iv_coord(bitcast<f32>(geo_word(b + k)), bitcast<f32>(geo_word(b + 8u + k)));
}
fn grid_h(b: u32) -> vec2f {
  return iv_coord(bitcast<f32>(geo_word(b + 3u)), bitcast<f32>(geo_word(b + 11u)));
}
// A grid index as a single, exactly: every index of a grid the bounds read
// is at most 2^24 (grids.rs MOST_POINTS: a grid with an axis longer is
// unsound, its spacing word 0, and no bound reads it), and every whole
// number to 2^24 is a single (round eight, finding 3: f32(16777217u)
// rounded to 16777216).
fn grid_index(i: u32) -> f32 {
  return f32(i);
}
// The cell coordinate along an axis of a coordinate's interval a, clamped
// into the grid's [0, n - 1] as the kernel clamps it.
fn grid_u(a: vec2f, o: vec2f, h: vec2f, n: u32) -> vec2f {
  let u = iv_div(iv_sub(a, o), h);
  return iv_min(iv_max(u, vec2f(0.0)), iv_exact(grid_index(n - 1u)));
}
// The cells an axis's coordinate interval meets (the kernel's cell of u is
// min(floor(u), n - 2)): first and last.
fn grid_cells(u: vec2f, n: u32) -> vec2u {
  let f = iv_floor(u);
  let last = max(n, 2u) - 2u;
  return vec2u(min(u32(f.x), last), min(u32(f.y), last));
}
// u's part in cell c, less c: t in [0, 1].
fn grid_t(u: vec2f, c: u32) -> vec2f {
  let cc = iv_exact(grid_index(c));
  return iv_meet(iv_sub(iv_meet(u, iv_hull(cc, iv_add(cc, vec2f(1.0)))), cc), vec2f(0.0, 1.0));
}
fn grid_s(at: u32, n: vec3u, i: vec3u) -> vec2f {
  return iv_exact(grid_sample(at, n, i));
}
// a + (b - a) t on intervals, or b - a along a differentiated axis.
fn grid_ilerp(a: vec2f, b: vec2f, t: vec2f, diff: bool) -> vec2f {
  let d = iv_sub(b, a);
  return select(iv_add(a, iv_mul(d, t)), d, diff);
}
// Component \`mask\` over the box ax x ay x az (\`_range\`'s grid step): the
// hull over the cells it meets (at most 64, else all it can be) of the
// cell's interpolant over the box's part in it, divided by the spacing
// once per differentiated axis.
fn grid_range(id: u32, mask: u32, ax: vec2f, ay: vec2f, az: vec2f) -> vec2f {
  let b = grids_at() + GRID_DESC * id;
  let h = grid_h(b);
  if !(h.x > 0.0) || !iv_known(ax) || !iv_known(ay) || !iv_known(az) {
    return iv_all();
  }
  let n = vec3u(geo_word(b + 4u), geo_word(b + 5u), geo_word(b + 6u));
  let at = geo_word(b + 7u);
  let ux = grid_u(ax, grid_o(b, 0u), h, n.x);
  let uy = grid_u(ay, grid_o(b, 1u), h, n.y);
  let uz = grid_u(az, grid_o(b, 2u), h, n.z);
  let cx = grid_cells(ux, n.x);
  let cy = grid_cells(uy, n.y);
  let cz = grid_cells(uz, n.z);
  // (Each axis's count first: their product could wrap past 2^32.)
  if cx.y - cx.x >= 64u || cy.y - cy.x >= 64u || cz.y - cz.x >= 64u || (cx.y - cx.x + 1u) * (cy.y - cy.x + 1u) * (cz.y - cz.x + 1u) > 64u {
    return iv_all();
  }
  let d = vec3<bool>((mask & 1u) != 0u, (mask & 2u) != 0u, (mask & 4u) != 0u);
  var r = vec2f(IV_INF, IV_NEG_INF);
  for (var kz = cz.x; kz <= cz.y; kz++) {
    for (var ky = cy.x; ky <= cy.y; ky++) {
      for (var kx = cx.x; kx <= cx.y; kx++) {
        let i = vec3u(kx, ky, kz);
        let j = min(i + 1u, n - 1u);
        let tx = grid_t(ux, kx);
        let ty = grid_t(uy, ky);
        let tz = grid_t(uz, kz);
        let x00 = grid_ilerp(grid_s(at, n, i), grid_s(at, n, vec3u(j.x, i.y, i.z)), tx, d.x);
        let x10 = grid_ilerp(grid_s(at, n, vec3u(i.x, j.y, i.z)), grid_s(at, n, vec3u(j.x, j.y, i.z)), tx, d.x);
        let x01 = grid_ilerp(grid_s(at, n, vec3u(i.x, i.y, j.z)), grid_s(at, n, vec3u(j.x, i.y, j.z)), tx, d.x);
        let x11 = grid_ilerp(grid_s(at, n, vec3u(i.x, j.y, j.z)), grid_s(at, n, j), tx, d.x);
        let v = grid_ilerp(grid_ilerp(x00, x10, ty, d.y), grid_ilerp(x01, x11, ty, d.y), tz, d.z);
        r = iv_hull(r, v);
      }
    }
  }
  for (var k = 0u; k < countOneBits(mask); k++) {
    r = iv_div(r, h);
  }
  return r;
}
// The range of the change of component \`mask\` along a way whose
// coordinates change by qx, qy, qz over the box ax x ay x az (\`_drange\`'s
// chain rule): per axis it is not differentiated along, the range of its
// derivative there (0 among it where the box leaves the grid along that
// axis: the component reads the point clamped into the grid) times that
// coordinate's change. All it can be where the component is differentiated
// along an axis the box crosses a cell's face along (it jumps there).
fn grid_dq(id: u32, mask: u32, ax: vec2f, ay: vec2f, az: vec2f, qx: vec2f, qy: vec2f, qz: vec2f) -> vec2f {
  let b = grids_at() + GRID_DESC * id;
  let h = grid_h(b);
  if !(h.x > 0.0) || !iv_known(ax) || !iv_known(ay) || !iv_known(az) {
    return iv_all();
  }
  let n = vec3u(geo_word(b + 4u), geo_word(b + 5u), geo_word(b + 6u));
  let a3 = array<vec2f, 3>(ax, ay, az);
  let qs = array<vec2f, 3>(qx, qy, qz);
  var r = vec2f(0.0);
  for (var k = 0u; k < 3u; k++) {
    let nk = n[k];
    let u = iv_div(iv_sub(a3[k], grid_o(b, k)), h);
    let top = iv_exact(grid_index(nk - 1u));
    let c = grid_cells(iv_min(iv_max(u, vec2f(0.0)), top), nk);
    if (mask & (1u << k)) != 0u {
      if c.x != c.y {
        return iv_all();
      }
      continue;
    }
    let q = qs[k];
    if iv_zero(q) {
      continue;
    }
    var dk = grid_range(id, mask | (1u << k), ax, ay, az);
    // (Outside the grid along k, or possibly: 0 there.)
    if u.x < 0.0 || u.y > top.x {
      dk = iv_hull(dk, vec2f(0.0));
    }
    r = iv_add(r, iv_mul(dk, q));
  }
  return r;
}
`,
  Ti = `// A box's record's steps, from its first word (shapes.rs \`steps_code\`).
fn changing_rec_steps(w: u32) -> u32 {
  let c = w >> 16u;
  if c < 0x8000u {
    return c;
  }
  return (0x800u | (c & 0x7ffu)) << (((c >> 11u) & 15u) + 4u);
}
// What \`steps\` of formula k cost, in steps of shader code (what a unit of
// work is made of: shapes.rs STEPS_PER_UNIT): as many where the formula is
// shader code, more where the interpreter runs it (interp.rs \`COST\`); to
// 2^28, so eight points of it stay in 32 bits.
fn changing_cost(steps: u32, k: u32) -> u32 {
  let c = changing_step_cost(k);
  return min(steps, 0xfffffffu / c) * c;
}
var<private> cb_rec: u32;
var<private> cb_p: vec3f;
var<private> cb_md: vec3f;
var<private> cb_span: f32;
var<private> cb_entered: bool;
var<private> cb_far: f32;
var<private> cross_result: f32;
// What the quick march proved of a stretch it left to the proving march:
// [0, quick_done) (the formula pass starts the proving march there).
var<private> quick_done: f32 = 0.0;
// Where a band of values within rounding of zero began (-1: none), along
// the stretch: the quick and proving marches' \`changing_cross\`.
var<private> cross_band: f32 = -1.0;
// The ray a march is given is the box's point and way as the GPU holds them
// (shader.wgsl try_box \`pm\`, \`md\`; the formula pass's box record): \`cross_p0\`
// and md. Every point the march asks is p0 + md (a + q), a where the march
// starts along the box's ray (0 in the walk, a piece's start in the formula
// pass: \`cross_from\`), q along its stretch: worked out on intervals
// (PRELUDE's primitives), the box the point is in, coordinate by
// coordinate (\`cross_x\`, \`cross_y\`, \`cross_z\`), which the formula's range
// is taken over (round six of the review, finding 2: a point at z = 1e6
// rounded onto the plane z = 999999.75 itself).
var<private> cross_p0: vec3f = vec3f(0.0);
var<private> cross_a: f32 = 0.0;
var<private> cross_x: vec2f;
var<private> cross_y: vec2f;
var<private> cross_z: vec2f;
fn cross_at(md: vec3f, q: f32) {
  let t = iv_add(iv_exact(cross_a), iv_exact(q));
  cross_x = iv_add(iv_exact(cross_p0.x), iv_mul(iv_exact(md.x), t));
  cross_y = iv_add(iv_exact(cross_p0.y), iv_mul(iv_exact(md.y), t));
  cross_z = iv_add(iv_exact(cross_p0.z), iv_mul(iv_exact(md.z), t));
}
// The march from a along the box's ray from its point p0 (the march is
// then given p0 as its p).
fn cross_from(p0: vec3f, a: f32) {
  cross_p0 = p0;
  cross_a = a;
}
// The march's own proofs, on PRELUDE's primitives (a stretch it calls
// empty is no longer than what its numbers prove: every quotient and end
// rounded the safe way).
// A box's slope bound from its word (\`prg[4 rec + 3]\`, the file's single):
// one whose exponent bits are all ones (an infinity, NaN: none given) or
// whose sign is set is 0, none, decided on its bits before any float
// operation reads it (PRELUDE's rule: no infinity or NaN reaches the bound
// arithmetic, WGSL 15.7).
fn lip_of(w: u32) -> f32 {
  return bitcast<f32>(select(w, 0u, (w & 0x7f800000u) == 0x7f800000u || (w & 0x80000000u) != 0u));
}
// The slope along md at most: lip |md|.
fn pr_reach(lip: f32, md: vec3f) -> vec2f {
  let m2 = iv_add(iv_add(iv_sq(iv_exact(md.x)), iv_sq(iv_exact(md.y))), iv_sq(iv_exact(md.z)));
  return iv_mul(iv_exact(lip), iv_sqrt(m2));
}
// How far a value at least \`lo\` proves empty, the slope at most \`reach\`:
// lo / reach, rounded down (0 or less: nothing).
fn pr_step(lo: f32, reach: vec2f) -> f32 {
  return iv_div(iv_exact(lo), reach).x;
}
// x + s, rounded down: where a stretch proved from x for s ends.
fn pr_on(x: f32, s: f32) -> f32 {
  return iv_add(iv_exact(x), iv_exact(s)).x;
}
// Whether what the values at xp and x (their ranges' low ends lop, lo)
// prove from each end, over the slope bound, covers [xp, x].
fn pr_cover(lop: f32, lo: f32, reach: vec2f, xp: f32, x: f32) -> bool {
  let s = iv_add(iv_div(iv_exact(lop), reach), iv_div(iv_exact(lo), reach));
  return s.x >= iv_sub(iv_exact(x), iv_exact(xp)).y;
}
// A value's low end less a jump, rounded down.
fn pr_less(lo: f32, jump: f32) -> f32 {
  return iv_sub(iv_exact(lo), iv_exact(jump)).x;
}
// Whether a value at least fe at x, falling at most -slope_lo a unit,
// stays above 0 to x2.
fn pr_holds(fe: f32, slope_lo: f32, x: f32, x2: f32) -> bool {
  let len = iv_sub(iv_exact(x2), iv_exact(x));
  return iv_add(iv_exact(fe), iv_mul(iv_min(iv_exact(slope_lo), vec2f(0.0)), len)).x > 0.0;
}
// How far a value at least fe proves on, the slope at least slope_lo < 0:
// fe / -slope_lo, rounded down.
fn pr_reach_at(fe: f32, slope_lo: f32) -> f32 {
  return iv_div(iv_exact(fe), iv_neg(iv_exact(slope_lo))).x;
}
// Where a march found its crossing, along its stretch (\`cross_hit\`), and
// that as a fraction of the stretch (its answer).
var<private> cross_hit: f32 = 0.0;
var<private> cross_started_in: bool = false;
fn cross_found(at: f32, span: f32) -> f32 {
  cross_hit = at;
  return at / max(span, 1e-20);
}
// The depth of a sure hit (round seven of the review, finding 2): the box's
// distance from the eye \`tin\` (a single, the walk's: the ray as held) plus
// the crossing \`c\` along the box's ray (a single within one rounding of
// its value: a piece's start plus the march's crossing in it). Its real
// value's interval, as a value and how far the interval's ends are from it
// (\`iv_midrad\`): the depth is sure only where that is at most
// DEPTH_ROUNDING (the formula pass's settling says the pixel unsure
// otherwise). With the march's own 0.008 (CHANGING_CONFIRM and its
// halving, BAND_EXCUSE) and the choice between boxes by their sums as
// singles (a unit of the depth, under 0.0005 mm there), a sure depth is
// within 0.01 mm. A single's unit is 2^-23 of it; two roundings and their
// bound's own: past about 4 m from the eye a depth is unsure.
const DEPTH_ROUNDING: f32 = 0.0015;
fn depth_of(tin: f32, c: f32) -> vec2f {
  iv_begin();
  return iv_midrad(iv_add(iv_exact(tin), iv_single(c, 1.0)));
}
// (The same of a piece's start a and its crossing at: a + at, as the
// formula pass adds them, then the depth.)
fn depth_from(tin: f32, a: f32, at: f32) -> vec2f {
  return depth_of(tin, a + at);
}
fn cross_begin(rec: u32, p: vec3f, md: vec3f, span: f32, entered: bool, far: f32) {
  cross_from(p, 0.0);
  cb_rec = rec;
  cb_p = p;
  cb_md = md;
  cb_span = span;
  cb_entered = entered;
  cb_far = far;
}
fn cross_turn() -> bool {
  cross_result = changing_cross(cb_rec, cb_p, cb_md, cb_span, cb_entered, cb_far);
  return true;
}
`,
  Pi = `const CROSS_THIN: f32 = 1e-4;
const CROSS_GRAIN: f32 = 1.0 / 1048576.0;
const CROSS_OVER: f32 = 1.6;
const CROSS_PROBE: f32 = 0.008;
fn changing_units(steps: u32, points: u32) -> u32 {
  return (steps * points + 255u) / 256u;
}
// (One place runs the formula, whatever the march is doing: the GPU's
// compiler copies a function into every place that calls it, and each
// copy of every part's formula took code and registers from the whole walk.)
// A ray that only asks whether anything is there (the lamp's) sets this:
// a change of sign is its answer, with no closing in on it.
var<private> cross_any: bool = false;
// The browser's moving picture's eye ray (formula_march.wgsl \`march_piece\`,
// common.wgsl ROUND_FAST_CROSS) sets this: a crossing closed to 2 µm (still
// far finer than a pixel), a bolder first jump, and at most 512 runs, so one
// grazing ray never holds its wavefront. Unset (a resting picture's ray, a
// pick's, the lamp's, the window's, shapes.rs's), it is as before.
var<private> cross_fast: bool = false;
const CROSS_SAMPLE: u32 = 0u;
const CROSS_OVER_TRY: u32 = 1u;
const CROSS_PROBE_TRY: u32 = 2u;
const CROSS_CLOSE: u32 = 3u;
fn changing_cross(rec: u32, p: vec3f, md: vec3f, span: f32, entered: bool, far: f32) -> f32 {
  cross_started_in = false;
  let r = rec;
  let k = geo_word(r + 1u) & 0x7fffffffu;
  let pieces = geo_word(r + 2u);
  let lip = bitcast<f32>(geo_word(r + 3u));
  let steps = changing_rec_steps(geo_word(r));
  let md_len = length(md);
  let bounded = lip > 0.0 && lip < 3.0e38;
  let reach = lip * md_len;
  let sphere_ok = bounded && reach > 0.0 && span > 0.0;
  let stop = max(select(select(CROSS_THIN, 2e-3, cross_fast), 1e-3, cross_any), span * CROSS_GRAIN);
  let over_from = select(CROSS_OVER, 1.75, cross_fast);
  let max_runs = select(2048u, 512u, cross_fast);
  let limit = min(span, max(far, 0.0));
  // Lamp rays (\`cross_any\`) never sample past \`limit\` (e.g. a slice plane);
  // eye rays step to \`span\` and early-out via \`limit\` so concurrent \`known\`
  // updates from sibling boxes never alter step sizes or root brackets.
  let step_end = select(span, limit, cross_any);
  // Uniform-grid parameters used only when \`!sphere_ok\` (unbounded or extreme Lipschitz).
  let plain = span * md_len / CROSS_STEP;
  let finer = select(clamp(CROSS_FINE_STEPS / max(f32(steps) * plain, 1.0), 1.0, CROSS_FINER), 1.0, bounded || cross_any);
  let step = CROSS_STEP / finer;
  let points = clamp(u32(ceil(span * md_len / step)) + 1u, 4u, 1024u);
  let last = f32(points - 1u);
  var mode = CROSS_SAMPLE;
  var x = 0.0;      // where the formula is run next
  var q = 0u;       // sample index (0 = first eval; >0 = uniform index when !sphere_ok)
  var tp = 0.0;     // last proved point, and the formula value there
  var fp = 0.0;
  var over = over_from;
  var ahead_after = 0.0;
  var obs_reach = max(4.0 * md_len, 1e-6);
  var lo = 0.0;     // a change of sign, closing in
  var hi = 0.0;
  var flo = 0.0;
  var fhi = 0.0;
  var fa = 0.0;     // their weights (Illinois), and which end moved last
  var fb = 0.0;
  var side = 0;
  var halve = false;
  // (Paid for eight points at a time; a point of more than 256 units, one
  // at a time: eight of an interpreted wheel's 396,716 instructions are
  // more than a pixel's rays may do, draw.rs TOP.)
  let cost = changing_cost(steps, k);
  let each = select(8u, 1u, cost > 65536u);
  for (var runs = 0u; runs < max_runs; runs++) {
    if runs % each == 0u && !changing_pay(changing_units(cost, each)) {
      return -1.0;
    }
    // (From the piece's start, \`cross_a\` along the box's ray from p: the
    // formula pass cuts a box's stretch in pieces, \`cross_from\`.)
    let f = changing_value(k, p + md * (cross_a + x), pieces);
    // What it says, and where the formula is run next.
    var advance = false;
    if mode == CROSS_SAMPLE {
      if q == 0u {
        if (entered || cross_any) && f < 0.0 {
          cross_started_in = true;
          return cross_found(0.0, span);
        }
        tp = 0.0;
        fp = f;
        advance = true;
      } else if (f < 0.0) != (fp < 0.0) {
        if cross_any {
          return cross_found(tp, span);
        }
        lo = tp; hi = x; flo = fp; fhi = f;
        mode = CROSS_CLOSE;
      } else {
        if sphere_ok {
          if abs(f) > abs(fp) * 1.05 {
            over = over_from;
          }
        } else {
          obs_reach = max(obs_reach, 2.0 * abs(f - fp) / max(x - tp, 1e-6));
        }
        tp = x;
        fp = f;
        advance = true;
      }
    } else if mode == CROSS_OVER_TRY {
      // Over-relaxed Lipschitz jump: verified empty iff the two spheres cover [tp, x].
      if (f < 0.0) == (fp < 0.0) && abs(fp) + abs(f) > reach * (x - tp) {
        tp = x;
        fp = f;
        mode = CROSS_SAMPLE;
        advance = true;
      } else if (f < 0.0) != (fp < 0.0) && cross_any {
        return cross_found(tp, span);
      } else {
        over = 1.0;
        mode = CROSS_SAMPLE;
        x = min(tp + max(0.98 * abs(fp) / reach, stop), step_end);
      }
    } else if mode == CROSS_PROBE_TRY {
      // Short lookahead probe near a surface to break Lipschitz Zeno stepping.
      if (f < 0.0) != (fp < 0.0) {
        if cross_any {
          return cross_found(tp, span);
        }
        lo = tp; hi = x; flo = fp; fhi = f;
        mode = CROSS_CLOSE;
      } else if abs(fp) + abs(f) > reach * (x - tp) {
        tp = x;
        fp = f;
        mode = CROSS_SAMPLE;
        advance = true;
      } else {
        ahead_after = x;
        over = 1.0;
        mode = CROSS_SAMPLE;
        x = min(tp + max(0.98 * abs(fp) / reach, stop), step_end);
      }
    } else {
      if f == 0.0 {
        return cross_found(x, span);
      }
      let width = hi - lo;
      if (f < 0.0) == (flo < 0.0) {
        lo = x; flo = f; fa = f;
        if side == -1 { fb *= 0.5; }
        side = -1;
      } else {
        hi = x; fhi = f; fb = f;
        if side == 1 { fa *= 0.5; }
        side = 1;
      }
      halve = !halve && hi - lo > 0.5 * width;
    }
    if mode == CROSS_SAMPLE && advance {
      if sphere_ok {
        let r0 = abs(fp) / reach;
        if tp >= limit || tp + r0 * 0.999 >= limit {
          return 2.0;
        }
        q = 1u;
        if r0 < CROSS_PROBE && tp >= ahead_after && tp + CROSS_PROBE <= step_end {
          mode = CROSS_PROBE_TRY;
          x = tp + CROSS_PROBE;
        } else if over > 1.0 && r0 >= 4.0 * stop {
          mode = CROSS_OVER_TRY;
          x = min(tp + over * r0, step_end);
        } else {
          x = min(tp + max(r0 * 0.98, stop), step_end);
        }
      } else {
        if tp >= limit {
          return 2.0;
        }
        let min_step = max(span / last, stop);
        if q == 0u {
          // Take one fine step first so \`obs_reach\` measures the local slope before jumping.
          q = 1u;
          x = min(tp + min_step, step_end);
        } else {
          let cap_step = select(0.35, 0.5, cross_any) / max(md_len, 1e-6);
          let jump = clamp(abs(fp) / obs_reach, min_step, max(cap_step, min_step));
          x = min(tp + jump, step_end);
        }
      }
    }
    if mode == CROSS_CLOSE {
      if lo >= far {
        return 2.0;
      }
      if cross_any {
        // The far sample may be exactly at the cut, with a crossing
        // strictly before it. As in the proving march, keep the bracket's
        // start for a ray that only asks whether it was stopped.
        return cross_found(lo, span);
      }
      let width = hi - lo;
      if width <= stop {
        break;
      }
      if side == 0 {
        fa = flo;
        fb = fhi;
      }
      x = lo + 0.5 * width;
      if !halve {
        x = clamp(lo + width * abs(fa) / max(abs(fa) + abs(fb), 1e-30), lo + 0.01 * width, hi - 0.01 * width);
      }
    }
  }
  if mode != CROSS_CLOSE {
    return 2.0;
  }
  return cross_found(lo + (hi - lo) * abs(flo) / max(abs(flo) + abs(fhi), 1e-30), span);
}
`,
  Fi = `// A moving picture's pass before the eye's (and, in the web player, a big
// model's first resting sample's): for each pixel, the body the picture before
// showed where this pixel's ray now looks, for the eye to walk first (eye.wgsl
// \`walk_first\`), and the blocker its lamp ray met (lamp.wgsl). Only a guess:
// the eye's walk tests it and every body that could be nearer as it does any,
// so a wrong one costs a little time and nothing else. Most are right (the same body nine pixels of
// ten on a turning model), and a ray that has its hit before it walks the
// tree stops in each body in front at that hit, not at the body's far side.
//
// Where the ray's surface is, to find it in the picture before: first at the
// depth the picture before had at this screen position (else about how far the
// model is), then refined at the surface the picture before had there, thrice.

struct Cam {
  eye: vec4f,    // \`before\`: its eye from this picture's, w: fallback distance to model centre.
  right: vec4f,
  up: vec4f,
  fwd: vec4f,    // \`before\`, w: the floor's height from this picture's eye (1e30: no floor).
  scale: f32,
  aspect: f32,
  width: u32,
  height: u32,
}
const UNFINISHED: u32 = 4u;
const NONE: u32 = 0xffffffffu;

@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<uniform> before: Cam;
// What each pixel of the picture before saw (the eye's pass has yet to write this one's):
// its G (common.wgsl, 32 bytes) as two 16-byte rows, gbuf[2i] = (t, nx, ny, nz) and
// gbuf[2i + 1] = (inst, look, flags, sun). The second alone tells sky, floor and the
// unfinished; only a body's pixel reads its depth from the first.
@group(0) @binding(2) var<storage, read> gbuf: array<vec4u>;
@group(0) @binding(3) var seeds: texture_storage_2d<r32uint, write>;

// A pixel of the picture before: its instance, flags and lamp's answer (\`gbuf[2i + 1]\`).
struct Seen {
  inst: i32,
  flags: u32,
  sun: u32,
}
fn seen_at(i: u32) -> Seen {
  let b = gbuf[2u * i + 1u];
  return Seen(bitcast<i32>(b.x), b.z, b.w);
}
// Its depth (\`gbuf[2i].x\`), read only where it shows a body.
fn depth_at(i: u32) -> f32 {
  return bitcast<f32>(gbuf[2u * i].x);
}

fn facing(c: Cam) -> vec3f {
  let f = cross(c.up.xyz, c.right.xyz);
  return normalize(select(-f, f, dot(f, c.fwd.xyz) > 0.0));
}
fn dir_of(c: Cam, p: vec2u) -> vec3f {
  let px = (2.0 * (f32(p.x) + 0.5) / f32(c.width) - 1.0) * c.aspect * c.scale;
  let py = (1.0 - 2.0 * (f32(p.y) + 0.5) / f32(c.height)) * c.scale;
  return normalize(c.fwd.xyz + c.right.xyz * px + c.up.xyz * py);
}
// What \`pixel_at\` reads of a camera that is the same for every point: its
// facing, and its forward's share along that, its right and its up.
struct Facing {
  f0: vec3f,
  fz: f32,
  fx: f32,
  fy: f32,
}
fn facing_of(c: Cam) -> Facing {
  let f0 = facing(c);
  return Facing(f0, dot(c.fwd.xyz, f0), dot(c.fwd.xyz, c.right.xyz), dot(c.fwd.xyz, c.up.xyz));
}
// The pixel of \`c\` (facing \`cf\`) whose ray passes the point \`q\` from its eye (x below zero: none).
fn pixel_at(c: Cam, cf: Facing, q: vec3f) -> vec2i {
  let z = dot(q, cf.f0);
  if !(z > 0.0) {
    return vec2i(-1);
  }
  let s = z / cf.fz;
  let px = dot(q, c.right.xyz) / s - cf.fx;
  let py = dot(q, c.up.xyz) / s - cf.fy;
  let at = vec2f((px / (c.aspect * c.scale) + 1.0) * 0.5 * f32(c.width), (1.0 - py / c.scale) * 0.5 * f32(c.height));
  if !(at.x >= 0.0 && at.y >= 0.0 && at.x < f32(c.width) && at.y < f32(c.height)) {
    return vec2i(-1);
  }
  return vec2i(at);
}

@compute @workgroup_size(8, 8)
fn seed(@builtin(global_invocation_id) id: vec3u) {
  if id.x >= cam.width || id.y >= cam.height {
    return;
  }
  var out = NONE;
  var blocker = 0u;
  let d = dir_of(cam, id.xy);
  var t = before.eye.w;
  // Seed initial depth guess from the same screen UV in the picture before
  // (already within ~1% of the true surface depth on a 60 FPS orbit, even on wide 10x scenes).
  let q0 = vec2u(
    min((id.x * before.width) / max(cam.width, 1u), before.width - 1u),
    min((id.y * before.height) / max(cam.height, 1u), before.height - 1u),
  );
  let i0 = q0.y * before.width + q0.x;
  let g0 = seen_at(i0);
  let bf = facing_of(before);
  // (The blockers are packed only where \`cam.right.w == 1.0\`: else none is looked for.)
  let blockers = cam.right.w == 1.0;
  if (g0.flags & UNFINISHED) == 0u {
    if g0.inst >= 0 {
      let t0 = dot(before.eye.xyz + dir_of(before, q0) * depth_at(i0), d);
      if t0 > 0.0 {
        t = t0;
      }
    } else if blockers {
      // Floor pixels carry their shadow blocker in the upper 16 bits of g.sun:
      // the one the picture before had where this ray meets the floor (else
      // at the same screen position).
      blocker = g0.sun & 0xffff0000u;
      if d.z < -1e-4 && before.fwd.w < 1e20 {
        let ft = before.fwd.w / d.z;
        if ft > 0.0 && ft < 1e7 {
          let q = pixel_at(before, bf, d * ft - before.eye.xyz);
          if q.x >= 0 {
            let g = seen_at(u32(q.y) * before.width + u32(q.x));
            if (g.flags & UNFINISHED) == 0u && g.inst < 0 {
              blocker = g.sun & 0xffff0000u;
            }
          }
        }
      }
    }
  }
  // Stationary camera (e.g. animation playback): same screen pixel is already the exact guess.
  let same_cam = dot(before.eye.xyz, before.eye.xyz) < 1e-10 && dot(cam.fwd.xyz, before.fwd.xyz) > 0.99999;
  if same_cam {
    if (g0.flags & UNFINISHED) == 0u && g0.inst >= 0 {
      out = u32(g0.inst);
      blocker = g0.sun & 0xffff0000u;
    }
  } else {
    // (Once the pixel found repeats, so do its body and depth: nothing more to find.)
    var prev_q = vec2i(-1);
    for (var k = 0u; k < 2u; k++) {
      let q = pixel_at(before, bf, d * t - before.eye.xyz);
      if q.x < 0 || all(q == prev_q) {
        break;
      }
      prev_q = q;
      let qi = u32(q.y) * before.width + u32(q.x);
      let g = seen_at(qi);
      if (g.flags & UNFINISHED) != 0u {
        break;
      }
      if g.inst < 0 {
        break;
      }
      out = u32(g.inst);
      blocker = g.sun & 0xffff0000u;
      let t_new = dot(before.eye.xyz + dir_of(before, vec2u(q)) * depth_at(qi), d);
      // (Within a hundredth of the depth guessed: the next look finds the same.)
      let near_same = abs(t_new - t) <= 0.01 * max(t, 1e-3);
      t = t_new;
      if !(t > 0.0) || (k == 0u && near_same) {
        break;
      }
    }
  }
  // When \`cam.right.w == 1.0\` (< 65535 instances), pack both eye guess (low 16 bits, +1)
  // and shadow blocker guess (high 16 bits, +1) into the same r32uint texel (0 extra VRAM).
  var packed = out;
  if blockers {
    let eye_lo = select(0u, out + 1u, out < 65535u);
    packed = eye_lo | blocker;
  }
  textureStore(seeds, vec2i(id.xy), vec4u(packed, 0u, 0u, 0u));
}
`,
  zt = 19,
  Ri = 8,
  Zn = 63,
  Tt = 248,
  Bi = 32,
  Li = 4,
  Oi = 12;
function Be(s, e) {
  const n = s.split(`
`),
    t = new Array(n.length);
  for (let i = 0; i < n.length; i++) {
    let a = n[i],
      r = !0;
    for (; r;) {
      r = !1;
      for (const o of e)
        if (a.startsWith(o)) {
          let l = a.slice(o.length);
          (l.startsWith(" //") && (l = l.slice(1)), (a = l), (r = !0));
          break;
        }
    }
    t[i] = a;
  }
  return (
    t.join(`
`) +
    `
`
  );
}
const Gi =
    /^(?:@[A-Za-z_]\w*(?:\s*\([^)]*\))?\s*)*(fn|struct|var(?:\s*<[^>]*>)?|const|override|alias)\s+([A-Za-z_]\w*)/,
  Ni = /[A-Za-z_]\w*/g,
  Di = /[A-Za-z_]\w*\s*:/g,
  Ci = /\.\s*[A-Za-z_]\w*/g;
function Ge(s, e) {
  const n = [];
  let t = 0,
    i = "",
    a = 0;
  for (let d = 0; d < s.length; d++) {
    const h = s[d];
    if (h === "/" && s[d + 1] === "/") {
      const p = s.indexOf(
        `
`,
        d,
      );
      d = p < 0 ? s.length : p - 1;
      continue;
    }
    if (h === "/" && s[d + 1] === "*") {
      let p = 1;
      for (d += 2; d < s.length && p > 0; d++)
        s[d] === "/" && s[d + 1] === "*"
          ? (p++, d++)
          : s[d] === "*" && s[d + 1] === "/" && (p--, d++);
      (d--, (i += " "));
      continue;
    }
    ((i += h),
      h === "{" ? a++ : h === "}" && a--,
      a === 0 &&
        (h === ";" || h === "}") &&
        (n.push({ text: s.slice(t, d + 1), bare: i }), (t = d + 1), (i = "")));
  }
  const r = s.slice(t),
    o = /* @__PURE__ */ new Map(),
    l = [],
    u = n.map((d) => d.bare.replace(Ci, "."));
  for (let d = 0; d < n.length; d++) {
    const h = n[d].bare.trim(),
      p = Gi.exec(h);
    if (p && p[1] === "struct") {
      const m = u[d].indexOf("{");
      m >= 0 && (u[d] = u[d].slice(0, m) + u[d].slice(m).replace(Di, ":"));
    }
    if (!p) {
      h !== "" && h !== ";" && l.push(d);
      continue;
    }
    if (o.has(p[2])) throw new Error(`liveWgsl: ${p[2]} declared twice`);
    (o.set(p[2], d),
      p[1] === "fn" &&
        /@(?:compute|vertex|fragment)\b/.test(h.slice(0, p.index + p[0].length)) &&
        (e === void 0 || p[2] === e) &&
        l.push(d));
  }
  const f = /* @__PURE__ */ new Set();
  for (; l.length > 0;) {
    const d = l.pop();
    if (!f.has(d)) {
      f.add(d);
      for (const h of u[d].match(Ni) ?? []) {
        const p = o.get(h);
        p !== void 0 && !f.has(p) && l.push(p);
      }
    }
  }
  let c = "";
  for (let d = 0; d < n.length; d++) f.has(d) && (c += n[d].text);
  return c + r;
}
const Pt = ki;
function Je(s) {
  const e = `const MAXSTEPS: u32 = 4096u;
const TREE_STACK: u32 = ${s.treeStack ?? zt}u;
const BRICK_DEPTH: u32 = ${s.brickDepth ?? Ri}u;
const SLICE: f32 = 1.0;
const SLICE_GROW: f32 = 8.0;
const SLICES: u32 = 3u;
const BY_AXIS: bool = false;
const BOUNDED: bool = ${s.bounded ?? !1};
const NEED_NORMAL: bool = ${s.needNormal ?? !0};
const DEFER_NORMAL: bool = ${s.deferNormal ?? !1};
const EYE_RAY: bool = ${s.eyeRay ?? !1};
const SEAM_WALLS: bool = ${s.seamWalls ?? !1};
const CAN_CAP: bool = ${s.canCap ?? !0};
const OPS_REG64: bool = ${s.opsReg64 ?? !1};
const FAST_F32: bool = ${s.fastF32 ?? !1};
const SHEETS_FACES: u32 = ${s.sheetsFaces ?? 32}u;
const SHEETS_KEEP: u32 = ${s.sheetsKeep ?? 16}u;
const USE_LOD: bool = ${s.useLod ?? !0};
const CLEAR_DULL: bool = ${s.clearDull ?? !0};
const GROUP_SIZE: u32 = ${s.groupSize ?? 64}u;
const STACK_SHARED: bool = true;
const STACK_WORDS: u32 = ${(s.treeStack ?? zt) * (s.groupSize ?? 64)}u;
`,
    n = [s.fused ? "//F:" : "//D:"];
  return (
    s.geoHi && n.push("//H:"),
    s.changing && n.push("//K:"),
    s.parked && n.push("//Q:"),
    s.ground && n.push("//GROUND:"),
    e + Be(yi, n)
  );
}
function Ze(s) {
  return s.includes("var<workgroup> fw")
    ? s
        .replace(
          `const STACK_SHARED: bool = true;
`,
          `const STACK_SHARED: bool = false;
`,
        )
        .replace(
          /const STACK_WORDS: u32 = \d+u;\n/,
          `const STACK_WORDS: u32 = 1u;
`,
        )
    : s;
}
const Ft = `fn changing_mine(k: u32) -> bool {
  return true;
}
`;
function Rt(s, e) {
  const n = Ss(s, Zn, 64, !0);
  if (!e) return n;
  if (!n.includes(Ft)) throw new Error("interp.wgsl's changing_mine");
  const t =
    e.length === 0
      ? `fn changing_mine(k: u32) -> bool {
  return false;
}
`
      : `fn changing_mine(k: u32) -> bool {
  switch k {
    case ${e.map((i) => `${i}u`).join(", ")}: { return true; }
    default: { return false; }
  }
}
`;
  return n.replace(Ft, t);
}
function Ui(s, e = !1) {
  const n = s.wide && !!s.paint_wide,
    t = Math.min(Math.max(s.paint_regs ?? Zn, 8), Zn);
  return Ss(
    { wide: n, slots: s.paint_slots ?? s.slots, slope_slots: 0 },
    t,
    32,
    s.paint_grids ?? !0,
    e,
  );
}
function Ss(s, e, n, t, i = !1) {
  const a = Sn.indexOf("// RUN:"),
    r = Sn.indexOf("// END"),
    o = (m) => (s.slots > 0 ? m.replaceAll("//V:", "").replaceAll("//VP:", "") : m),
    l = s.wide ? Tt : 1,
    u = s.wide ? Tt : 1,
    f = Sn.slice(a, r),
    c = s.wide
      ? o(f).replaceAll("fw_", "fx_")
      : `fn fx_run(at: u32, p: vec3f, pieces: u32) -> f32 {
  return 1.0;
}
`,
    d =
      n === 32 && !i
        ? `var<private> fp_r: array<f32, F_REGS>;
fn fp_get(r: u32) -> f32 {
  return fp_r[f_reg(r)];
}
fn fp_set(r: u32, v: f32) {
  fp_r[f_reg(r)] = v;
}
`
        : `fn fp_get(r: u32) -> f32 {
  return fw_get(r);
}
fn fp_set(r: u32, v: f32) {
  fw_set(r, v);
}
`,
    h = t
      ? `fn fp_grid(id: u32, m: u32, q: vec3f) -> f32 {
  return grid_value(id, m, q);
}
`
      : `fn fp_grid(id: u32, m: u32, q: vec3f) -> f32 {
  return 0.0;
}
`,
    p = `const GRID_DESC: u32 = ${Oi}u;
${zi}`;
  return (
    `const F_REGS: u32 = ${e}u;
const F_LANES: u32 = ${n}u;
const F_WIDE: u32 = ${l}u;
const F_SLOPE_PRIV: u32 = ${u}u;
const F_SPILL: u32 = ${Math.max(s.slots, 1)}u;
const F_SPILLD: u32 = ${Math.max(s.slope_slots, 1)}u;
const F_COST: u32 = ${Bi}u;
` +
    o(Sn) +
    c +
    d +
    h +
    Mi +
    p
  );
}
function As() {
  return (
    Ti +
    `const CROSS_STEP: f32 = 0.02;
const CROSS_FINER: f32 = 8.0;
const CROSS_FINE_STEPS: f32 = 32768.0;
const CHANGING_SLOPE_COST: u32 = ${Li}u;
var<private> changing_unsure: bool = false;
var<private> changing_defer: bool = false;
` +
    Pi
  );
}
function pt(s) {
  return s.includes("3.4028235e38") ? s.replaceAll("3.4028235e38", "3.4028234e38") : s;
}
function zn(s, e, n, t = [], i = {}, a) {
  const r = n ? ["//N:", "//K:", ...t] : ["//N:", ...t],
    o = Ze(Je({ fused: s, changing: n !== null, ...i }) + Be($e + e, r) + (n ? pt(n) + As() : ""));
  return a === void 0 ? o : Ge(o, a);
}
function et(s, e, n, t, i = {}, a = !1, r) {
  const o = t && e !== null,
    l = [...(n ? ["//M:"] : []), o ? "//X:" : "//NX:", ...(a ? ["//Y:"] : [])];
  return Ge(
    zn(s, xi, e, l, {
      ...i,
      needNormal: !0,
      eyeRay: !0,
      seamWalls: !0,
      canCap: !1,
      groupSize: o ? 16 : 64,
      ...(n ? { fastF32: !0 } : {}),
    }),
    r,
  );
}
function Is(s, e, n, t = {}, i = !1, a = !1) {
  const r = [
      ...(n ? ["//A:"] : []),
      ...(i ? ["//B:"] : []),
      ...(a ? ["//Y:"] : []),
      "//I:",
      "//W:",
      "//G:",
    ],
    o = e ? ["//N:", "//K:", ...r] : ["//N:", ...r];
  return Ge(
    Ze(
      Je({ fused: s, changing: !1, ...t }) +
        $e +
        Be(Ii, o) +
        (e
          ? pt(e) +
            `fn changing_units(steps: u32, points: u32) -> u32 {
  return (steps * points + 255u) / 256u;
}
`
          : ""),
    ),
    e ? "shade_paint" : void 0,
  );
}
function qi(s, e = {}) {
  const n = Je({ fused: s, ground: !0, ...e }) + $e + Ai;
  return Ge(Ze(Be(n, ["//CACHE:"])), "ground_cast");
}
function Wi(s) {
  return [...s.matchAll(/^\s*@group\(0\)\s*@binding\((\d+)\)/gm)]
    .map((e) => Number(e[1]))
    .sort((e, n) => e - n);
}
function Bt(s, e, n = {}, t, i = []) {
  return Ge(
    Ze(Je({ fused: s, parked: !0, ...n }) + $e + Be(dt, ["//Q:"]) + Be(e, ["//Q:", ...i])),
    t,
  );
}
function mt(s, e, n = 0, t = {}, i = null) {
  return Ze(
    Je({ fused: s, ...t }) +
      $e +
      `const F_STAGE: u32 = ${n}u;
const F_GROUP: u32 = ${i ?? 4294967295}u;
` +
      dt +
      Ei +
      pt(e) +
      As(),
  );
}
const cn = 32,
  Hi = 12e3;
function Wn(s) {
  const e = s.indexOf("fn changing_mine(k: u32) -> bool {");
  if (e < 0) return null;
  const n = s.slice(
    e,
    s.indexOf(
      `
}
`,
      e,
    ),
  );
  if (/^\s*return true;/m.test(n)) return null;
  const t = /case ([^:]*):/.exec(n);
  return t ? t[1].split(",").map((i) => Number.parseInt(i.trim(), 10)) : [];
}
function Lt(s) {
  if (s.length < 2 || s.length > cn || s.some((t) => t === null)) return null;
  const e = s.flat();
  if (e.length > Hi || new Set(e).size !== e.length) return null;
  let n = `fn formula_group(k: u32) -> u32 {
  switch k {
`;
  return (
    s.forEach((t, i) => {
      t.length > 0 &&
        (n += `    case ${t.map((a) => `${a}u`).join(", ")}: { return ${i}u; }
`);
    }),
    n +
      `    default: { return 0xffffffffu; }
  }
}
`
  );
}
const ji = 8;
function Ki(s) {
  if (s.length < 2 || s.length > ji || s.some((a) => a === null)) return null;
  const e = s.flat();
  if (
    e.length === 0 ||
    new Set(e).size !== e.length ||
    e.some((a) => !Number.isInteger(a) || a < 0)
  )
    return null;
  const n = e.reduce((a, r) => Math.max(a, r), 0) + 1,
    t = new Uint8Array(Math.ceil(n / 4) * 4).fill(255);
  s.forEach((a, r) => {
    for (const o of a) t[o] = r;
  });
  const i = new Uint32Array(t.length / 4);
  for (let a = 0; a < i.length; a++)
    i[a] = (t[4 * a] | (t[4 * a + 1] << 8) | (t[4 * a + 2] << 16) | (t[4 * a + 3] << 24)) >>> 0;
  return { groups: s.length, count: n, words: i };
}
const Es = `@group(0) @binding(42) var<storage, read_write> left: array<atomic<u32>>;
@group(0) @binding(52) var<storage, read_write> fatom: array<atomic<u32>>;
const LEFT_WORDS: u32 = 80u;
const CTL_WORDS: u32 = ${16 + 3 * cn}u;
fn clear_left_words(lane: u32) {
  for (var i = lane; i < LEFT_WORDS; i += 64u) {
    atomicStore(&left[i], 0u);
  }
}
fn clear_fatom_words(lane: u32) {
  for (var i = lane; i < CTL_WORDS; i += 64u) {
    atomicStore(&fatom[i], 0u);
  }
}
@compute @workgroup_size(64)
fn clear_frame(@builtin(local_invocation_index) lane: u32) {
  clear_left_words(lane);
  clear_fatom_words(lane);
}
@compute @workgroup_size(64)
fn clear_left(@builtin(local_invocation_index) lane: u32) {
  clear_left_words(lane);
}
@compute @workgroup_size(64)
fn clear_fatom(@builtin(local_invocation_index) lane: u32) {
  clear_fatom_words(lane);
}
@compute @workgroup_size(1)
fn clear_painted() {
  atomicStore(&left[15u], 0u);
}
`;
function Vi(s, e, n, t = {}) {
  return Ge(Ze(Je({ fused: s, parked: !0, ...t }) + $e + Be(dt, ["//Q:", "//J:"]) + e), n);
}
const Ot = /* @__PURE__ */ Be(xs, ["//P:"]),
  Gt = /* @__PURE__ */ Be(ks, ["//P:"]),
  Xi = Fi,
  Le = {
    eye: xs,
    lamp: ks,
    ao: Si,
  },
  Qi = `// Procedural HDR Studio Softbox IBL generator (prefiltered GGX mip levels).
// Shared single source of truth for native Vulkan/Metal (lit/studio.rs) and WebGPU (web/src/studio.ts).
// Renders the studio environment (z-up) into the six faces of an rgba16float
// cubemap (one array layer a face), a roughness a mip level.

struct EnvParams {
  width: u32,
  height: u32,
  preset: u32,     // 0: Lightbox, 1: Dark Studio, 2: Workshop
  rough_bits: u32, // bitcast f32 roughness for this mip
}

@group(0) @binding(0) var<uniform> params: EnvParams;
@group(0) @binding(1) var out_env: texture_storage_2d_array<rgba16float, write>;

const PI: f32 = 3.14159265;
const TAU: f32 = 6.28318530;

// Soft-edged rectangular studio softbox in spherical coordinates (az, el in rad)
fn softbox(d: vec3f, center_az: f32, center_el: f32, half_az: f32, half_el: f32, feather: f32) -> f32 {
  let az = atan2(d.y, d.x);
  let el = asin(clamp(d.z, -1.0, 1.0));
  var da = az - center_az;
  if da > PI { da -= TAU; }
  if da < -PI { da += TAU; }
  let de = el - center_el;
  let wx = 1.0 - smoothstep(half_az - feather, half_az + feather, abs(da));
  let wy = 1.0 - smoothstep(half_el - feather, half_el + feather, abs(de));
  return wx * wy;
}

// Overhead rectangular ceiling softbox projected onto z > 0 plane, with an
// optional directional scrim gradient (\`gx\`, \`gy\`) so even flat horizontal
// aluminum panels sweep smoothly from luminous highlight to rich midtone.
fn overhead_box(d: vec3f, cx: f32, cy: f32, hx: f32, hy: f32, feather: f32) -> f32 {
  if d.z <= 0.08 {
    return 0.0;
  }
  let p = d.xy / d.z;
  let wx = 1.0 - smoothstep(hx - feather, hx + feather, abs(p.x - cx));
  let wy = 1.0 - smoothstep(hy - feather, hy + feather, abs(p.y - cy));
  return wx * wy;
}

fn grad_overhead_box(d: vec3f, cx: f32, cy: f32, hx: f32, hy: f32, feather: f32, gx: f32, gy: f32) -> f32 {
  let w = overhead_box(d, cx, cy, hx, hy, feather);
  if w <= 0.0 {
    return 0.0;
  }
  let p = (d.xy / d.z - vec2f(cx, cy)) / vec2f(max(hx, 1e-3), max(hy, 1e-3));
  let ramp = clamp(1.0 + gx * p.x + gy * p.y, 0.35, 1.55);
  return w * ramp;
}

// Graduated vertical studio light card: smooth falloff from top-key edge to bottom
// so vertical sheet-metal walls and extrusions show natural photographic gradation.
fn grad_softbox(d: vec3f, center_az: f32, center_el: f32, half_az: f32, half_el: f32, feather: f32, gaz: f32, gel: f32) -> f32 {
  let az = atan2(d.y, d.x);
  let el = asin(clamp(d.z, -1.0, 1.0));
  var da = az - center_az;
  if da > PI { da -= TAU; }
  if da < -PI { da += TAU; }
  let de = el - center_el;
  let wx = 1.0 - smoothstep(half_az - feather, half_az + feather, abs(da));
  let wy = 1.0 - smoothstep(half_el - feather, half_el + feather, abs(de));
  let w = wx * wy;
  if w <= 0.0 {
    return 0.0;
  }
  let ramp = clamp(1.0 + gaz * (da / max(half_az, 1e-3)) + gel * (de / max(half_el, 1e-3)), 0.35, 1.55);
  return w * ramp;
}

// A crisp bright band just above the horizon all the way round (a cyclorama's
// lit sweep): the specular horizon line along every cylinder, fillet, and chamfer
// that reads unmistakably as machined metal.
fn horizon_line(d: vec3f) -> f32 {
  let el = asin(clamp(d.z, -1.0, 1.0));
  return 1.0 - smoothstep(0.012, 0.042, abs(el - 0.045));
}

// The floor's own bounce below the horizon: brightest where it meets the sweep,
// gently darker straight down while preserving form on undersides.
fn floor_bounce(d: vec3f) -> f32 {
  return 0.72 + 0.95 * exp(5.2 * min(d.z, 0.0));
}

fn eval_studio(d: vec3f, preset: u32) -> vec3f {
  // 0 = Lightbox (KeyShot/Apple-style luminous product cyclorama: wide graduated overhead scrim,
  //     warm key wall + cool fill card spanning below the horizon, focused negative-fill flags, crisp rim strips)
  // 1 = Dark Studio (sleek Leica/Apple dark sweep: high-contrast graduated key/overhead scrims,
  //     sculpted lower-horizon metallic cards, crisp dual cool rim strips for black hardware separation)
  // 2 = Workshop (warm neutral daylight softboxes + balanced bench bounce)
  if preset == 1u {
    // Dark Studio
    var c = mix(vec3f(0.036, 0.042, 0.056), vec3f(0.095, 0.112, 0.150), clamp(d.z * 0.5 + 0.5, 0.0, 1.0));
    if d.z < 0.0 {
      c = vec3f(0.038, 0.043, 0.055) * floor_bounce(d);
    }
    // Deep negative-fill studio flags between light strips for razor-sharp chrome & anodized banding
    let neg1 = softbox(d, -0.32, 0.06, 0.26, 0.30, 0.07);
    let neg2 = softbox(d, -2.92, 0.06, 0.26, 0.30, 0.07);
    let neg3 = softbox(d, 1.72, 0.08, 0.26, 0.28, 0.07);
    c *= 1.0 - 0.65 * max(neg1, max(neg2, neg3));
    // Subtle graduated ceiling wash: sweeps flat horizontal metal plates without flooding curved chrome/domes
    c += vec3f(0.55, 0.58, 0.64) * grad_overhead_box(d, -0.12, 0.32, 1.75, 1.35, 0.36, -0.50, -0.35);
    // Crisp high-contrast overhead studio light bar (sharp specular reflections on cylinders, chamfers, domes)
    c += vec3f(5.4, 5.35, 5.25) * overhead_box(d, -0.05, 0.15, 0.92, 0.28, 0.08);
    // Tall warm-white key strip spanning across horizon so front vertical metal walls have a silky gradient
    c += vec3f(4.4, 4.15, 3.80) * grad_softbox(d, -1.82, 0.16, 0.34, 0.48, 0.08, 0.25, 0.35);
    // Sculpted cool-silver fill card (front-right, deliberately softer than key for 3D face separation)
    c += vec3f(1.25, 1.36, 1.56) * grad_softbox(d, 0.60, -0.16, 0.36, 0.30, 0.10, -0.22, 0.28);
    // Secondary back-left subtle bounce card for 360-degree orbit continuity
    c += vec3f(0.95, 1.04, 1.20) * grad_softbox(d, 2.38, -0.16, 0.36, 0.28, 0.10, 0.20, 0.25);
    // Crisp dual cool rim strips (back-right & back-left) so black belts, heatsinks & screws pop cleanly
    c += vec3f(4.6, 5.3, 6.4) * softbox(d, 0.98, 0.34, 0.12, 0.46, 0.04);
    c += vec3f(3.2, 3.7, 4.5) * softbox(d, 2.48, 0.32, 0.12, 0.44, 0.04);
    c += vec3f(0.68, 0.76, 0.92) * horizon_line(d);
    return c;
  }

  if preset == 2u {
    // Neutral Workshop
    var c: vec3f;
    if d.z < 0.0 {
      c = vec3f(0.38, 0.36, 0.33) * floor_bounce(d);
    } else {
      let h = pow(1.0 - d.z, 2.6);
      c = mix(vec3f(0.42, 0.43, 0.46), vec3f(0.78, 0.73, 0.66), h);
    }
    // Focused negative-fill contrast flags
    let neg1 = softbox(d, -0.35, 0.10, 0.26, 0.28, 0.08);
    let neg2 = softbox(d, 1.68, 0.10, 0.26, 0.28, 0.08);
    c *= 1.0 - 0.58 * max(neg1, neg2);
    // Subtle graduated warm ceiling wash + crisp overhead skylight panel
    c += vec3f(0.75, 0.72, 0.66) * grad_overhead_box(d, -0.12, 0.28, 1.75, 1.35, 0.36, -0.45, -0.30);
    c += vec3f(4.2, 4.02, 3.76) * overhead_box(d, -0.08, 0.10, 0.98, 0.44, 0.14);
    // Tall warm side window key spanning across the horizon
    c += vec3f(3.7, 3.48, 3.16) * grad_softbox(d, -1.80, 0.16, 0.40, 0.48, 0.10, 0.25, 0.32);
    // Lower-horizon bounce fill card (front-right)
    c += vec3f(1.35, 1.34, 1.32) * grad_softbox(d, 0.62, -0.18, 0.44, 0.34, 0.12, -0.22, 0.28);
    // Cool opposite rim/fill strip
    c += vec3f(2.4, 2.55, 2.90) * softbox(d, 1.08, 0.36, 0.18, 0.42, 0.07);
    c += vec3f(1.15, 1.10, 1.00) * horizon_line(d);
    return c;
  }

  // Preset 0: Lightbox (Apple/KeyShot-style industrial product cyclorama)
  var c: vec3f;
  if d.z < 0.0 {
    // Balanced luminous sweep bounce so vertical aluminum reads crisp silver with real tonal depth
    c = vec3f(0.35, 0.37, 0.40) * floor_bounce(d);
  } else {
    let h = pow(1.0 - d.z, 2.6);
    c = mix(vec3f(0.34, 0.37, 0.43), vec3f(0.76, 0.78, 0.82), h);
  }
  // Crisp negative-fill studio flags placed between light cards so curved & chamfered metals
  // display unmistakable dark-to-bright machined banding without blacking out flat vertical walls.
  let neg1 = softbox(d, -0.32, 0.06, 0.27, 0.31, 0.07);
  let neg2 = softbox(d, -2.92, 0.06, 0.27, 0.31, 0.07);
  let neg3 = softbox(d, 1.72, 0.06, 0.25, 0.29, 0.07);
  c *= 1.0 - 0.72 * max(neg1, max(neg2, neg3));
  // Subtle graduated overhead scrim: sweeps flat aluminum covers smoothly without washing out chrome/domes
  c += vec3f(0.85, 0.88, 0.92) * grad_overhead_box(d, -0.12, 0.32, 1.80, 1.40, 0.36, -0.55, -0.38);
  // Crisp main overhead softbox core (razor-clean studio reflection on domes, bends, fasteners, cylinders)
  c += vec3f(5.0, 5.05, 5.15) * overhead_box(d, -0.05, 0.08, 0.95, 0.34, 0.09);
  // Tall front-left warm key light wall spanning across the horizon
  c += vec3f(3.85, 3.74, 3.58) * grad_softbox(d, -1.82, 0.14, 0.38, 0.48, 0.09, 0.25, 0.35);
  // Front-right sculpted cool fill card (deliberately lower than key so adjacent faces separate cleanly)
  c += vec3f(1.15, 1.22, 1.32) * grad_softbox(d, 0.62, -0.18, 0.40, 0.32, 0.11, -0.22, 0.28);
  // Back-left lower-horizon bounce card (keeps vertical faces luminous from rear/left orbits)
  c += vec3f(1.05, 1.11, 1.20) * grad_softbox(d, 2.38, -0.18, 0.38, 0.30, 0.11, 0.20, 0.25);
  // Crisp cool rim strips on opposite back corners for sharp silver edge definition
  c += vec3f(4.0, 4.45, 5.20) * softbox(d, 1.00, 0.36, 0.13, 0.44, 0.045);
  c += vec3f(2.8, 3.15, 3.85) * softbox(d, 2.52, 0.34, 0.13, 0.40, 0.045);
  c += vec3f(1.25, 1.28, 1.33) * horizon_line(d);
  return c;
}

// The direction a cubemap lookup sends to texel (u, v) (each -1..1, u along
// a row, v down the rows) of face \`face\` (+X, -X, +Y, -Y, +Z, -Z): the
// inverse of the Vulkan / WebGPU / Metal face selection (major axis ma, then
// u = sc / |ma|, v = tc / |ma|), so \`textureSampleLevel(env, samp, d, lod)\`
// reads back what was written for \`d\`, whatever way is up.
fn cube_dir(face: u32, u: f32, v: f32) -> vec3f {
  switch face {
    case 0u: { return normalize(vec3f(1.0, -v, -u)); }
    case 1u: { return normalize(vec3f(-1.0, -v, u)); }
    case 2u: { return normalize(vec3f(u, 1.0, v)); }
    case 3u: { return normalize(vec3f(u, -1.0, -v)); }
    case 4u: { return normalize(vec3f(u, -v, 1.0)); }
    default: { return normalize(vec3f(-u, -v, -1.0)); }
  }
}

fn radical_inverse(bits_in: u32) -> f32 {
  var bits = bits_in;
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}

@compute @workgroup_size(8, 8)
fn build_env(@builtin(global_invocation_id) id: vec3u) {
  if id.x >= params.width || id.y >= params.height || id.z >= 6u {
    return;
  }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(f32(params.width), f32(params.height)) * 2.0 - 1.0;
  let n = cube_dir(id.z, uv.x, uv.y);
  let rough = bitcast<f32>(params.rough_bits);

  if rough <= 0.02 {
    let col = eval_studio(n, params.preset);
    textureStore(out_env, vec2i(id.xy), i32(id.z), vec4f(col, 1.0));
    return;
  }

  let up = select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(n.z) > 0.99);
  let tangent = normalize(cross(up, n));
  let bitangent = cross(n, tangent);

  let a = rough * rough;
  let a2 = a * a;
  let samples = 256u;
  var acc = vec3f(0.0);
  var wsum = 0.0;

  for (var i = 0u; i < samples; i++) {
    let u = (f32(i) + 0.5) / f32(samples);
    let v = radical_inverse(i);
    let phi = TAU * v;
    let cos_h = sqrt((1.0 - u) / (1.0 + (a2 - 1.0) * u));
    let sin_h = sqrt(max(0.0, 1.0 - cos_h * cos_h));
    let h = tangent * (sin_h * cos(phi)) + bitangent * (sin_h * sin(phi)) + n * cos_h;
    let l = normalize(2.0 * dot(n, h) * h - n);
    let nl = dot(n, l);
    if nl > 0.0 {
      acc += eval_studio(l, params.preset) * nl;
      wsum += nl;
    }
  }

  let col = acc / max(wsum, 1e-4);
  textureStore(out_env, vec2i(id.xy), i32(id.z), vec4f(col, 1.0));
}
`,
  Ye = [
    {
      id: 0,
      name: "Lightbox",
      dark: !1,
      sunAz: -48,
      sunEl: 50,
      sunE: 3.7,
      exposure: 0.68,
      skyDiffuse: [1.95, 2.02, 2.12],
      floorBase: [0.72, 0.73, 0.75],
    },
    {
      id: 1,
      name: "Dark Studio",
      dark: !0,
      sunAz: -45,
      sunEl: 46,
      sunE: 3.5,
      exposure: 0.74,
      skyDiffuse: [0.62, 0.68, 0.8],
      floorBase: [0.011, 0.013, 0.018],
    },
    {
      id: 2,
      name: "Workshop",
      dark: !1,
      sunAz: -40,
      sunEl: 54,
      sunE: 3.5,
      exposure: 0.68,
      skyDiffuse: [2.02, 1.96, 1.85],
      floorBase: [0.52, 0.5, 0.47],
    },
  ],
  Hn = 128,
  An = 7;
class gt {
  texture;
  view;
  sampler;
  pipeline;
  uniformBuf;
  paramStride;
  constructor(e, n) {
    this.pipeline = n;
    const t = Math.max(e.limits?.minUniformBufferOffsetAlignment ?? 256, 16);
    ((this.paramStride = Math.ceil(16 / t) * t),
      (this.texture = e.createTexture({
        label: "studio-hdr-ibl",
        size: [Hn, Hn, 6],
        mipLevelCount: An,
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      })),
      (this.view = this.texture.createView({ dimension: "cube", arrayLayerCount: 6 })),
      (this.sampler = e.createSampler({
        label: "studio-ibl-sampler",
        magFilter: "linear",
        minFilter: "linear",
        mipmapFilter: "linear",
        addressModeU: "clamp-to-edge",
        addressModeV: "clamp-to-edge",
        addressModeW: "clamp-to-edge",
      })),
      (this.uniformBuf = e.createBuffer({
        label: "studio-env-params",
        size: this.paramStride * An,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })));
  }
  static async create(e, n = 0) {
    const t = e.createShaderModule({ label: "studio-env", code: Qi }),
      i = await e.createComputePipelineAsync({
        label: "build-studio-env",
        layout: "auto",
        compute: { module: t, entryPoint: "build_env" },
      }),
      a = new gt(e, i);
    return (a.rebuild(e, n), a);
  }
  rebuild(e, n) {
    const t = new Float32Array(1),
      i = new Uint32Array(t.buffer),
      a = e.createCommandEncoder({ label: "rebuild-studio-env" });
    for (let r = 0; r < An; r++) {
      const o = Math.max(1, Hn >> r),
        l = r / (An - 1);
      t[0] = l;
      const u = r * this.paramStride;
      e.queue.writeBuffer(this.uniformBuf, u, new Uint32Array([o, o, n, i[0]]));
      const f = this.texture.createView({
          dimension: "2d-array",
          baseMipLevel: r,
          mipLevelCount: 1,
          arrayLayerCount: 6,
        }),
        c = e.createBindGroup({
          layout: this.pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.uniformBuf, offset: u, size: 16 } },
            { binding: 1, resource: f },
          ],
        }),
        d = a.beginComputePass();
      (d.setPipeline(this.pipeline),
        d.setBindGroup(0, c),
        d.dispatchWorkgroups(Math.ceil(o / 8), Math.ceil(o / 8), 6),
        d.end());
    }
    e.queue.submit([a.finish()]);
  }
}
async function Yi(s) {
  if (!navigator.gpu) throw new Error("WebGPU is not available in this browser.");
  const e = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!e) throw new Error("No WebGPU adapter found.");
  const n = Math.min(e.limits.maxBufferSize, 2 * 1024 * 1024 * 1024),
    t = Math.min(e.limits.maxStorageBufferBindingSize, 1024 * 1024 * 1024),
    a = !!e.features?.has("timestamp-query") ? ["timestamp-query"] : [],
    r = await e.requestDevice({
      requiredFeatures: a,
      requiredLimits: {
        maxBufferSize: n,
        maxStorageBufferBindingSize: t,
        maxStorageBuffersPerShaderStage: 8,
        maxComputeWorkgroupStorageSize: 16384,
      },
    }),
    o = s.getContext("webgpu");
  if (!o) throw new Error("Failed to create WebGPU canvas context.");
  const l = navigator.gpu.getPreferredCanvasFormat();
  return (
    o.configure({ device: r, format: l, alphaMode: "opaque" }), { device: r, context: o, format: l }
  );
}
async function $i(s) {
  const e = new Float32Array([
      1.0000001, 1.0000001, 3.2517391, 2.6130875, 16777215, 1.0000001, 1e-3, 12345.678, -7.123456,
      9.876543, 4097, 4097, 0.1, 0.1, 123456.79, -0.0012345679,
    ]),
    n = s.createBuffer({ size: 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  s.queue.writeBuffer(n, 0, e);
  const t = s.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }),
    i = s.createBuffer({ size: 32, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
    r = s.createShaderModule({
      label: "fma-probe",
      code: `
    @group(0) @binding(0) var<storage, read> pairs: array<vec2f, 8>;
    @group(0) @binding(1) var<storage, read_write> lost: array<f32, 8>;
    @compute @workgroup_size(1) fn main() {
      for (var i = 0u; i < 8u; i++) {
        let a = pairs[i].x; let b = pairs[i].y;
        let p = bitcast<f32>(bitcast<u32>(a * b) ^ bitcast<u32>(lost[i]));
        lost[i] = fma(a, b, -p);
      }
    }
  `,
    }),
    o = await s.createComputePipelineAsync({
      layout: "auto",
      compute: { module: r, entryPoint: "main" },
    }),
    l = s.createBindGroup({
      layout: o.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: n } },
        { binding: 1, resource: { buffer: t } },
      ],
    }),
    u = s.createCommandEncoder(),
    f = u.beginComputePass();
  (f.setPipeline(o),
    f.setBindGroup(0, l),
    f.dispatchWorkgroups(1, 1, 1),
    f.end(),
    u.copyBufferToBuffer(t, 0, i, 0, 32),
    s.queue.submit([u.finish()]),
    await i.mapAsync(GPUMapMode.READ));
  const c = new Float32Array(i.getMappedRange().slice(0));
  (i.unmap(), n.destroy(), t.destroy(), i.destroy());
  for (let d = 0; d < 8; d++) {
    const h = e[2 * d],
      p = e[2 * d + 1],
      m = Math.fround(h * p - Math.fround(h * p));
    if (c[d] !== m) return !1;
  }
  return !0;
}
const Ji = `// WebGPU display composite + Temporal Super-Resolution (TAA) during motion:
// compute pass writes ping-pong rgba8unorm history (a moving picture's dithered a level,
// so 8 bits never stall on a smooth gradient; its alpha the samples it holds, \`MAX_ACCUM\`,
// never shown: blit.wgsl) and, where a selection or arrows are drawn
// over it (FLAG_WRITE_OUT), a full-resolution rgba8unorm output texture (0 storage writes
// in fragment!), followed by a trivial 0-storage-buffer blit of whichever it wrote last.

struct DisplayUniform {
  src_size: vec2u,
  dst_size: vec2u,
  selected_inst: i32,
  flags: u32,       // bit 0: taa_active, bit 1: has_history, bit 2: has_floor, bit 3: redisplay_only, bit 4: has_selection, bit 5: rigid_motion
  hist_w: u32,      // width of the active history region (= dst_size.x)
  hist_h: u32,      // height of the active history region (= dst_size.y)
  curr_r: vec4f,    // xyz = current right, w = aspect * lens_scale
  curr_u: vec4f,    // xyz = current up,    w = lens_scale
  curr_f: vec4f,    // xyz = current unjittered fwd, w = floor_z
  eye_delta: vec4f, // xyz = curr_eye - prev_eye (computed in f64 on CPU), w = scene_eps
  prev_r: vec4f,    // xyz = prev right, w = prev_aspect * prev_lens_scale
  prev_u: vec4f,    // xyz = prev up,    w = prev_lens_scale
  prev_f: vec4f,    // xyz = prev unjittered fwd, w = curr_eye.z
  jitter_uv: vec4f, // xy = curr jitter in src px, zw = active history UV scale (dstW/texW, dstH/texH)
  sum_at: u32,      // where a moving picture's shade put each pixel's \`hit_of\` (FLAG_FAST_META)
  pad0: u32,
  pad1: u32,
  pad2: u32,
}

@group(0) @binding(0) var<uniform> disp: DisplayUniform;
@group(0) @binding(1) var<storage, read> image_buf: array<u32>;
@group(0) @binding(2) var<storage, read> gbuf: array<u32>;
@group(0) @binding(3) var<storage, read> veil: array<u32>;
// What surface each history texel holds, 4 bytes (\`pack_meta\`): read from the history, written for the next.
@group(0) @binding(4) var prev_meta: texture_2d<u32>;
@group(0) @binding(5) var curr_meta: texture_storage_2d<r32uint, write>;
@group(0) @binding(6) var prev_hist: texture_2d<f32>;
@group(0) @binding(7) var curr_hist: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(8) var out_tex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(9) var<storage, read> selected_bits: array<u32>;
// Per instance, three rows \`[M | t]\` taking a point it shows now (relative to the eye now) to
// where it was in the history (relative to the eye then), worked in f64 on the CPU
// (nav.ts \`rigidMotion\`); \`|t.x| > 1e30\`: it does not move rigidly. Read only with FLAG_RIGID_MOTION.
@group(0) @binding(10) var<storage, read> motion: array<vec4f>;
// The history's own bilinear filter, where all four texels of a footprint are the surface's.
@group(0) @binding(11) var hist_samp: sampler;

const UNFINISHED: u32 = 4u;
const UNSURE_HIT: i32 = 1 << 30;
const VEIL_EXIT: i32 = 1 << 29;
const VEIL_FLAGS: i32 = UNSURE_HIT | VEIL_EXIT;
const FLAG_TAA: u32 = 1u;
const FLAG_HAS_HIST: u32 = 2u;
const FLAG_HAS_FLOOR: u32 = 4u;
const FLAG_REDISPLAY: u32 = 8u;
const FLAG_HAS_SEL: u32 = 16u;
const FLAG_RIGID_MOTION: u32 = 32u;
// The shade wrote each pixel's \`hit_of\` at \`sum_at\` (lit/shade.wgsl \`//W:\`, sample 0).
const FLAG_FAST_META: u32 = 64u;
// Something is drawn over the picture (a selection, arrows), or it is read back: \`out_tex\` is written.
const FLAG_WRITE_OUT: u32 = 128u;
// Native HiDPI/5K tile write: copies interior \`(pad1.x, pad1.y) + id\` from \`image_buf\` directly
// into \`(pad0.x, pad0.y) + id\` of \`out_tex\` without touching moving TAA history.
const FLAG_TILE_WRITE: u32 = 256u;
const INST_FLOOR: i32 = -2;

fn clamped(p: vec2i) -> u32 {
  let q = clamp(p, vec2i(0), vec2i(i32(disp.src_size.x) - 1, i32(disp.src_size.y) - 1));
  return u32(q.y) * disp.src_size.x + u32(q.x);
}

fn decode_rgb(c: u32) -> vec3f {
  return vec3f(f32(c & 255u), f32((c >> 8u) & 255u), f32((c >> 16u) & 255u)) / 255.0;
}

fn sample_img_fill(p: vec2i) -> vec4f {
  var sum = vec3f(0.0);
  var cnt = 0.0;
  let c0 = image_buf[clamped(p + vec2i(-1, 0))];
  if (c0 >> 24u) != 0u { sum += decode_rgb(c0); cnt += 1.0; }
  let c1 = image_buf[clamped(p + vec2i(1, 0))];
  if (c1 >> 24u) != 0u { sum += decode_rgb(c1); cnt += 1.0; }
  let c2 = image_buf[clamped(p + vec2i(0, -1))];
  if (c2 >> 24u) != 0u { sum += decode_rgb(c2); cnt += 1.0; }
  let c3 = image_buf[clamped(p + vec2i(0, 1))];
  if (c3 >> 24u) != 0u { sum += decode_rgb(c3); cnt += 1.0; }
  if cnt > 0.0 {
    return vec4f(sum / cnt, 1.0);
  }
  let d0 = image_buf[clamped(p + vec2i(-1, -1))];
  if (d0 >> 24u) != 0u { sum += decode_rgb(d0); cnt += 1.0; }
  let d1 = image_buf[clamped(p + vec2i(1, -1))];
  if (d1 >> 24u) != 0u { sum += decode_rgb(d1); cnt += 1.0; }
  let d2 = image_buf[clamped(p + vec2i(-1, 1))];
  if (d2 >> 24u) != 0u { sum += decode_rgb(d2); cnt += 1.0; }
  let d3 = image_buf[clamped(p + vec2i(1, 1))];
  if (d3 >> 24u) != 0u { sum += decode_rgb(d3); cnt += 1.0; }
  if cnt > 0.0 {
    return vec4f(sum / cnt, 1.0);
  }
  return vec4f(0.0, 0.0, 0.0, 0.0);
}

// (An unfinished pixel's colour, an older picture's, has alpha 0: lit/shade.wgsl.
// Never decode stale RGB bytes from image_buf when alpha is 0 because movingScale changes
// image_buf's row stride across frames, turning stale reads into horizontal stripes or ghosts.)
fn sample_img_valid(p: vec2i) -> vec4f {
  let c = image_buf[clamped(p)];
  if (c >> 24u) != 0u {
    return vec4f(decode_rgb(c), 1.0);
  }
  return sample_img_fill(p);
}

// Lightweight cross-tap color read for variance clipping (falls back to valid footprint RGB).
fn sample_img_fast(p: vec2i, fallback: vec3f) -> vec3f {
  let c = image_buf[clamped(p)];
  return select(fallback, decode_rgb(c), (c >> 24u) != 0u);
}

// (A clear body's front face keys a pixel's history only where nothing solid shows through
// it, or it hides most of what does: a solid behind clear glass keeps its own parallax.
// lit/shade.wgsl \`src_meta\`, as written for FLAG_FAST_META.)
const VEIL_KEY_TINT: f32 = 0.5;

fn hit_of(p: vec2i) -> vec2u {
  let i = clamped(p);
  if (disp.flags & FLAG_FAST_META) != 0u {
    let b = disp.sum_at + 2u * i;
    return vec2u(image_buf[b], image_buf[b + 1u]);
  }
  let flags = gbuf[8u * i + 6u];
  if (flags & UNFINISHED) != 0u {
    return vec2u(bitcast<u32>(1e30), bitcast<u32>(-1));
  }
  var t = bitcast<f32>(gbuf[8u * i]);
  var inst = bitcast<i32>(gbuf[8u * i + 4u]);
  if (flags & 1u) != 0u {
    let vt = bitcast<f32>(veil[8u * i + 3u]);
    let vinst_raw = bitcast<i32>(veil[8u * i + 7u]);
    let tint = bitcast<vec3f>(vec3u(veil[8u * i + 4u], veil[8u * i + 5u], veil[8u * i + 6u]));
    if vinst_raw >= 0 && (inst < 0 || (vt < t && max(tint.x, max(tint.y, tint.z)) < VEIL_KEY_TINT)) {
      t = vt;
      inst = vinst_raw & ~VEIL_FLAGS;
    }
  }
  if inst < 0 {
    t = 1e30;
  }
  return vec2u(bitcast<u32>(t), bitcast<u32>(inst));
}

// Lightweight 2-word fast hit read for moving TAA (avoids inlining gbuf+veil fallback).
fn hit_fast(p: vec2i) -> vec2u {
  let b = disp.sum_at + 2u * clamped(p);
  return vec2u(image_buf[b], image_buf[b + 1u]);
}

// Fast-path source hit metadata (reads the 2-word fast table directly when FLAG_FAST_META is set).
fn hit_at(p: vec2i) -> vec2u {
  if (disp.flags & FLAG_FAST_META) != 0u {
    return hit_fast(p);
  }
  return hit_of(p);
}

fn is_selected(inst: i32) -> bool {
  if (disp.flags & FLAG_HAS_SEL) == 0u || inst < 0 {
    return false;
  }
  let word = u32(inst) >> 5u;
  return word < arrayLength(&selected_bits) && (selected_bits[word] & (1u << (u32(inst) & 31u))) != 0u;
}

fn selected_at(p: vec2i) -> bool {
  if (disp.flags & FLAG_HAS_SEL) == 0u {
    return false;
  }
  let i = clamped(p);
  let flags = gbuf[8u * i + 6u];
  if (flags & UNFINISHED) != 0u {
    return false;
  }
  if is_selected(bitcast<i32>(gbuf[8u * i + 4u])) {
    return true;
  }
  if (flags & 1u) != 0u {
    let inst = bitcast<i32>(veil[8u * i + 7u]);
    return inst >= 0 && is_selected(inst & ~VEIL_FLAGS);
  }
  return false;
}

fn apply_selection(color: vec3f, nearest_src: vec2i) -> vec3f {
  if (disp.flags & FLAG_HAS_SEL) == 0u {
    return color;
  }
  let c_idx = clamped(nearest_src);
  if (gbuf[8u * c_idx + 6u] & UNFINISHED) != 0u {
    return color;
  }
  let is_1d = disp.src_size.x <= 1u || disp.src_size.y <= 1u;
  if selected_at(nearest_src) {
    if is_1d {
      return mix(color, vec3f(0.18, 0.56, 0.96), 0.48);
    }
    return color;
  }
  // Every >=2x2 selected block intersecting [-2..2]^2 must hit at least one even-coordinate probe.
  let near_sel = is_1d
    || selected_at(nearest_src + vec2i(-2, -2)) || selected_at(nearest_src + vec2i(0, -2)) || selected_at(nearest_src + vec2i(2, -2))
    || selected_at(nearest_src + vec2i(-2, 0))  || selected_at(nearest_src + vec2i(2, 0))
    || selected_at(nearest_src + vec2i(-2, 2))  || selected_at(nearest_src + vec2i(0, 2))  || selected_at(nearest_src + vec2i(2, 2));
  if !near_sel {
    return color;
  }
  var srow: array<u32, 7>;
  var frow: array<u32, 7>;
  for (var ry = 0; ry < 7; ry++) {
    var sb = 0u;
    var fb = 0u;
    for (var rx = 0; rx < 7; rx++) {
      let q = nearest_src + vec2i(rx - 3, ry - 3);
      if (gbuf[8u * clamped(q) + 6u] & UNFINISHED) == 0u {
        fb |= 1u << u32(rx);
        if selected_at(q) {
          sb |= 1u << u32(rx);
        }
      }
    }
    srow[ry] = sb;
    frow[ry] = fb;
  }
  var sel_w = 0.0;
  var tot_w = 0.0;
  for (var dy = -2; dy <= 2; dy++) {
    let r = dy + 3;
    let sr = srow[r];
    let fr = frow[r];
    let su = srow[r - 1];
    let sd = srow[r + 1];
    for (var dx = -2; dx <= 2; dx++) {
      let b = u32(dx + 3);
      if ((fr >> b) & 1u) == 0u {
        continue;
      }
      let w = exp(-0.42 * f32(dx * dx + dy * dy));
      tot_w += w;
      if ((sr >> b) & 1u) != 0u {
        let solid = is_1d
          || ((((sr >> (b - 1u)) | (sr >> (b + 1u))) & 1u) != 0u
          && (((su >> b) | (sd >> b)) & 1u) != 0u);
        if solid {
          sel_w += w;
        }
      }
    }
  }
  let g = select(0.0, sel_w / tot_w, tot_w > 1e-5);
  var out = color;
  if g > 0.02 {
    let lum = dot(color, vec3f(0.2126, 0.7152, 0.0722));
    let accent = mix(vec3f(0.26, 0.64, 1.0), vec3f(0.08, 0.44, 0.92), smoothstep(0.22, 0.68, lum));
    let core = smoothstep(0.06, 0.22, g);
    let casing = smoothstep(0.02, 0.08, g) * (1.0 - core) * 0.72;
    if casing > 1e-4 {
      let rim = select(vec3f(0.96, 0.98, 1.0), vec3f(0.04, 0.06, 0.10), lum > 0.38);
      out = mix(out, rim, casing);
    }
    if core > 1e-4 {
      out = mix(out, accent, core * 0.96);
    }
  }
  return out;
}

fn rgb_to_ycocg(c: vec3f) -> vec3f {
  let co = c.r - c.b;
  let t = c.b + co * 0.5;
  let cg = c.g - t;
  let y = t + cg * 0.5;
  return vec3f(y, co, cg);
}

fn ycocg_to_rgb(ycc: vec3f) -> vec3f {
  let t = ycc.x - ycc.z * 0.5;
  let g = ycc.z + t;
  let b = t - ycc.y * 0.5;
  let r = b + ycc.y;
  return vec3f(r, g, b);
}

// Ray-to-AABB clip from \`center\` towards \`dst\`, preserving chroma on metallic highlights.
fn clip_aabb(aabb_min: vec3f, aabb_max: vec3f, center: vec3f, dst: vec3f) -> vec3f {
  let d = dst - center;
  let eps = vec3f(1e-6);
  let t_lo = (aabb_min - center) / select(d, eps, abs(d) < eps);
  let t_hi = (aabb_max - center) / select(d, eps, abs(d) < eps);
  let t_exit = max(t_lo, t_hi);
  var t = 1.0;
  if abs(d.x) >= 1e-6 { t = min(t, t_exit.x); }
  if abs(d.y) >= 1e-6 { t = min(t, t_exit.y); }
  if abs(d.z) >= 1e-6 { t = min(t, t_exit.z); }
  return center + d * clamp(t, 0.0, 1.0);
}

fn pixel_ray(id: vec2u) -> vec3f {
  let ndc_x = (2.0 * (f32(id.x) + 0.5) / f32(disp.dst_size.x) - 1.0) * disp.curr_r.w;
  let ndc_y = (1.0 - 2.0 * (f32(id.y) + 0.5) / f32(disp.dst_size.y)) * disp.curr_u.w;
  return normalize(disp.curr_f.xyz + disp.curr_r.xyz * ndc_x + disp.curr_u.xyz * ndc_y);
}

fn floor_hit_t(d: vec3f) -> f32 {
  if (disp.flags & FLAG_HAS_FLOOR) != 0u && d.z < -1e-4 {
    let ft = (disp.curr_f.w - disp.prev_f.w) / d.z;
    if ft > 0.0 && ft < 1e7 {
      return ft;
    }
  }
  return 1e30;
}

// Two of this frame's surfaces (\`surface_at\`) the same: one instance, at about one depth.
fn same_surface(a: vec2u, b: vec2u) -> bool {
  let ia = bitcast<i32>(a.y);
  if ia != bitcast<i32>(b.y) {
    return false;
  }
  if ia < 0 && ia != INST_FLOOR {
    return true;
  }
  let ta = bitcast<f32>(a.x);
  let tb = bitcast<f32>(b.x);
  return abs(ta - tb) <= max(0.05 * max(ta, tb), disp.eye_delta.w * 250.0);
}

// This frame's surface at source pixel \`p\` (depth, instance), using precomputed floor distance \`ft\`.
fn surface_at_ft(p: vec2i, ft: f32) -> vec2u {
  let h = select(hit_of(p), hit_fast(p), (disp.flags & FLAG_FAST_META) != 0u);
  if bitcast<i32>(h.y) < 0 && ft < 1e29 {
    return vec2u(bitcast<u32>(ft), bitcast<u32>(INST_FLOOR));
  }
  return h;
}

// Moving-path surface test using the 2-word fast table directly (zero gbuf/veil register bloat).
fn same_fast_surface(p: vec2i, ft: f32, ref_surf: vec2u) -> bool {
  let h = hit_fast(p);
  let s = select(h, vec2u(bitcast<u32>(ft), bitcast<u32>(INST_FLOOR)), bitcast<i32>(h.y) < 0 && ft < 1e29);
  return same_surface(s, ref_surf);
}

// This frame's colour of surface \`near\` over the 2x2 source footprint round a display pixel:
// its taps' bilinear weights \`w\`, over the taps that show \`near\` alone, so a silhouette just
// revealed (no history) is as sharp as the source draws it, never bled with what is behind.
fn edge_aware(i0: vec2i, w: vec4f, c00: vec3f, c10: vec3f, c01: vec3f, c11: vec3f, near: vec2u, ft: f32, nearest: vec3f) -> vec3f {
  let hi = vec2i(disp.src_size) - vec2i(1);
  var sum = vec3f(0.0);
  var ws = 0.0;
  if w.x > 0.0 && same_surface(surface_at_ft(clamp(i0, vec2i(0), hi), ft), near) {
    sum += c00 * w.x;
    ws += w.x;
  }
  if w.y > 0.0 && same_surface(surface_at_ft(clamp(i0 + vec2i(1, 0), vec2i(0), hi), ft), near) {
    sum += c10 * w.y;
    ws += w.y;
  }
  if w.z > 0.0 && same_surface(surface_at_ft(clamp(i0 + vec2i(0, 1), vec2i(0), hi), ft), near) {
    sum += c01 * w.z;
    ws += w.z;
  }
  if w.w > 0.0 && same_surface(surface_at_ft(clamp(i0 + vec2i(1, 1), vec2i(0), hi), ft), near) {
    sum += c11 * w.w;
    ws += w.w;
  }
  return select(nearest, sum / max(ws, 1e-6), ws > 1e-6);
}

// A surface (depth, instance) as the history keeps it, in one word: the depth's top 16 bits
// (bfloat16: its whole range, within 0.8%, well inside the 5% a match allows) and the
// instance's 16 (mod 65533; 0xfffe the floor, 0xffff nothing).
const META_FLOOR: u32 = 0xfffeu;
const META_NONE: u32 = 0xffffu;
fn pack_meta(surf: vec2u) -> u32 {
  let inst = bitcast<i32>(surf.y);
  let inst_u = select(select(META_NONE, META_FLOOR, inst == INST_FLOOR), u32(inst) % 65533u, inst >= 0);
  return (surf.x & 0xffff0000u) | inst_u;
}
fn unpack_meta(packed: u32) -> vec2u {
  let lo = packed & 0xffffu;
  let inst = select(i32(lo), select(-1, INST_FLOOR, lo == META_FLOOR), lo >= META_FLOOR);
  return vec2u(packed & 0xffff0000u, bitcast<u32>(inst));
}
fn load_meta(p: vec2i) -> vec2u {
  return unpack_meta(textureLoad(prev_meta, p, 0).x);
}
fn store_meta(p: vec2u, surf: vec2u) {
  textureStore(curr_meta, vec2i(p), vec4u(pack_meta(surf), 0u, 0u, 0u));
}

fn meta_matches(pt: f32, pinst: i32, reproj_inst: i32, expected_t: f32, depth_tol: f32) -> bool {
  if reproj_inst >= 0 {
    // (The history keeps an instance mod 65533: \`pack_meta\`.)
    return pinst == i32(u32(reproj_inst) % 65533u) && abs(pt - expected_t) <= depth_tol;
  }
  if reproj_inst == INST_FLOOR {
    return pinst == INST_FLOOR && abs(pt - expected_t) <= 0.1 * expected_t;
  }
  return pinst < 0 && pinst != INST_FLOOR;
}

// The history keeps each pixel's colour and, in \`.a\`, how many samples it holds (of MAX_ACCUM):
// a resting picture's, all of them. While the camera is still, jittered rays landing inside the
// display pixel accumulate unconditionally (converging to multi-sample AA without silhouette
// shimmer); while moving, history weight is capped so speculars and shadows stay responsive.
const MAX_ACCUM: f32 = 24.0;
// A moving history's weight is capped by how far the picture moved under the pixel: fast
// (>= 4.5 display px a frame) it tracks; slow (<= 0.75) it holds still, a thin edge the most.
const MAX_HIST_W_FAST: f32 = 4.2;
const MAX_HIST_W_SLOW: f32 = 8.0;
const MAX_HIST_W_SLOW_EDGE: f32 = 10.0;
// How many standard deviations of the source's neighbourhood a moving history may stray from
// its mean (variance clipping, Salvi 2016), beyond the 2x2 footprint's own extremes.
const CLIP_GAMMA: f32 = 1.25;
// At a silhouette, the same of the taps showing the history's own surface alone, a little
// wider (one tap has no spread of its own: at least \`EDGE_SIGMA_FLOOR\`).
const EDGE_CLIP_GAMMA: f32 = 1.55;
const EDGE_SIGMA_FLOOR: vec3f = vec3f(0.015, 0.008, 0.008);

// This frame's surface at source pixel \`p\` (depth, instance), the floor's under the display
// pixel's ray \`d\` where no solid shows.
fn surface_at(p: vec2i, d: vec3f) -> vec2u {
  let h = hit_at(p);
  if bitcast<i32>(h.y) < 0 {
    let ft = floor_hit_t(d);
    if ft < 1e29 {
      return vec2u(bitcast<u32>(ft), bitcast<u32>(INST_FLOOR));
    }
  }
  return h;
}

// Where the history saw surface \`surf\` along the display pixel's ray \`d\`: its place in the
// history (\`uv\`), the 2x2 texels round it (\`p0\`, \`pf\`), and which of them are this surface's
// (\`ok\`, bit k: texel (k & 1, k >> 1); 0: none, or out of the history).
struct Reproj {
  uv: vec2f,
  p0: vec2i,
  pf: vec2f,
  ok: u32,
}

fn reproject(d: vec3f, surf: vec2u) -> Reproj {
  var r = Reproj(vec2f(0.0), vec2i(0), vec2f(0.0), 0u);
  let t = bitcast<f32>(surf.x);
  let inst = bitcast<i32>(surf.y);
  var p_prev = select(d, disp.eye_delta.xyz + d * t, t < 1e29);
  var rigid = true;
  if (disp.flags & FLAG_RIGID_MOTION) != 0u && inst >= 0 {
    // Parts moved since the history: carry the point back by its own instance's motion.
    let at = 3u * u32(inst);
    rigid = at + 2u < arrayLength(&motion);
    if rigid {
      let m0 = motion[at];
      let m1 = motion[at + 1u];
      let m2 = motion[at + 2u];
      let p = d * t;
      rigid = abs(m0.w) <= 1e30;
      p_prev = vec3f(dot(m0.xyz, p) + m0.w, dot(m1.xyz, p) + m1.w, dot(m2.xyz, p) + m2.w);
    }
  }
  let pz = select(-1.0, dot(p_prev, disp.prev_f.xyz), rigid);
  if pz <= 1e-4 {
    return r;
  }
  let prev_ndc = vec2f(dot(p_prev, disp.prev_r.xyz) / (pz * disp.prev_r.w), dot(p_prev, disp.prev_u.xyz) / (pz * disp.prev_u.w));
  r.uv = vec2f(prev_ndc.x * 0.5 + 0.5, 0.5 - prev_ndc.y * 0.5);
  if !(all(r.uv > vec2f(0.0)) && all(r.uv < vec2f(1.0))) {
    return r;
  }
  // Strict instance + depth validation over the 2x2 bilinear history footprint.
  let expected_t = select(1e30, length(p_prev), t < 1e29);
  let depth_tol = max(0.05 * expected_t, disp.eye_delta.w * 250.0);
  let ppx = r.uv * vec2f(disp.dst_size) - 0.5;
  r.p0 = vec2i(floor(ppx));
  r.pf = clamp(ppx - vec2f(r.p0), vec2f(0.0), vec2f(1.0));
  let dst_max = vec2i(i32(disp.hist_w) - 1, i32(disp.hist_h) - 1);
  for (var k = 0u; k < 4u; k++) {
    let pq = clamp(r.p0 + vec2i(i32(k & 1u), i32(k >> 1u)), vec2i(0), dst_max);
    let pm = load_meta(pq);
    if meta_matches(bitcast<f32>(pm.x), bitcast<i32>(pm.y), inst, expected_t, depth_tol) {
      r.ok |= 1u << k;
    }
  }
  return r;
}

// The history at texel position \`p\` (in texels of the active region), filtered.
fn hist_at(p: vec2f, inv: vec2f) -> vec4f {
  return textureSampleLevel(prev_hist, hist_samp, p * inv, 0.0);
}

// What the history holds of the surface \`r\` found, colour and weight (\`.a\`), or \`.a\` < 0: none.
// (\`is_sky\`: the backdrop, a smooth gradient, its footprint's bilinear blend in one fetch.)
fn history_of(r: Reproj, is_sky: bool) -> vec4f {
  let dst_max = vec2i(i32(disp.hist_w) - 1, i32(disp.hist_h) - 1);
  if is_sky && r.ok == 15u && all(r.p0 >= vec2i(0)) && all(r.p0 + vec2i(1) <= dst_max) {
    return textureSampleLevel(prev_hist, hist_samp, r.uv * disp.jitter_uv.zw, 0.0);
  }
  if r.ok == 15u && all(r.p0 >= vec2i(1)) && all(r.p0 + vec2i(2) <= dst_max) {
    // Inside a surface, away from the history's edge: Catmull-Rom in five bilinear taps
    // (Jimenez 2016), so a history resampled every frame of an orbit is not blurred again
    // each time. The cubic overshoots: the result is held to its own five taps' extremes (the
    // outer taps' weights are negative, so it never leans toward what lies past a silhouette).
    let inv = 1.0 / vec2f(textureDimensions(prev_hist));
    let f = r.pf;
    let f2 = f * f;
    let f3 = f2 * f;
    let w0 = -0.5 * f3 + f2 - 0.5 * f;
    let w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
    let w2 = -1.5 * f3 + 2.0 * f2 + 0.5 * f;
    let w3 = 0.5 * f3 - 0.5 * f2;
    let w12 = w1 + w2;
    let c = vec2f(r.p0) + 0.5;
    let t12 = c + w2 / w12;
    let t0 = c - 1.0;
    let t3 = c + 2.0;
    let ta = hist_at(vec2f(t12.x, t0.y), inv);
    let tb = hist_at(vec2f(t0.x, t12.y), inv);
    let tm = hist_at(t12, inv);
    let te = hist_at(vec2f(t3.x, t12.y), inv);
    let tg = hist_at(vec2f(t12.x, t3.y), inv);
    let wsum = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
    let cr = (ta * (w12.x * w0.y) + tb * (w0.x * w12.y) + tm * (w12.x * w12.y) + te * (w3.x * w12.y) + tg * (w12.x * w3.y)) / max(wsum, 1e-6);
    return clamp(cr, min(min(ta, tb), min(tm, min(te, tg))), max(max(ta, tb), max(tm, max(te, tg))));
  }
  // A silhouette, or the history's edge: the texels of this surface alone, weighted as a
  // bilinear tap would.
  var sum = vec4f(0.0);
  var w_sum = 0.0;
  for (var k = 0u; k < 4u; k++) {
    if (r.ok & (1u << k)) != 0u {
      let pq = clamp(r.p0 + vec2i(i32(k & 1u), i32(k >> 1u)), vec2i(0), dst_max);
      let w = select(1.0 - r.pf.x, r.pf.x, (k & 1u) != 0u) * select(1.0 - r.pf.y, r.pf.y, k >= 2u);
      sum += textureLoad(prev_hist, pq, 0) * w;
      w_sum += w;
    }
  }
  if w_sum <= 1e-4 {
    return vec4f(-1.0);
  }
  return sum / w_sum;
}

@compute @workgroup_size(8, 8)
fn composite(@builtin(global_invocation_id) id: vec3u) {
  if id.x >= disp.dst_size.x || id.y >= disp.dst_size.y {
    return;
  }
  if (disp.flags & FLAG_TILE_WRITE) != 0u {
    let src_p = vec2i(id.xy) + vec2i(i32(disp.pad1 & 0xffffu), i32(disp.pad1 >> 16u));
    let dst_p = vec2i(id.xy) + vec2i(i32(disp.pad0 & 0xffffu), i32(disp.pad0 >> 16u));
    let s = sample_img_valid(src_p);
    let c = select(vec3f(0.5), s.rgb, s.a > 0.0);
    textureStore(out_tex, dst_p, vec4f(apply_selection(c, src_p), 1.0));
    return;
  }
  let ratio = vec2f(disp.src_size) / vec2f(disp.dst_size);
  let p_center = (vec2f(id.xy) + 0.5) * ratio;
  let p_unjit = p_center - 0.5 - disp.jitter_uv.xy;
  // Match floor(x + 0.5) tie-breaking with JS Math.round() and f >= 0.5 so color, metadata,
  // and pick() always agree on exact midpoints.
  let nearest_src = clamp(vec2i(floor(p_unjit + 0.5)), vec2i(0), vec2i(disp.src_size) - vec2i(1));

  // Fast selection-only re-composite from the latest resolved history without altering history.
  if (disp.flags & FLAG_REDISPLAY) != 0u {
    let base = textureLoad(prev_hist, vec2i(id.xy), 0).rgb;
    textureStore(out_tex, vec2i(id.xy), vec4f(apply_selection(base, nearest_src), 1.0));
    return;
  }

  // Non-TAA path (full-res rest samples or initial fallback): exact pass-through + seed history.
  if (disp.flags & FLAG_TAA) == 0u {
    let p = p_center - 0.5;
    let i0 = vec2i(floor(p));
    let f = p - floor(p);
    let s00 = sample_img_valid(i0);
    var c = s00.rgb;
    var valid = s00.a > 0.0;
    if any(f != vec2f(0.0)) {
      let s10 = sample_img_valid(i0 + vec2i(1, 0));
      let s01 = sample_img_valid(i0 + vec2i(0, 1));
      let s11 = sample_img_valid(i0 + vec2i(1, 1));
      let w00 = (1.0 - f.x) * (1.0 - f.y) * s00.a;
      let w10 = f.x * (1.0 - f.y) * s10.a;
      let w01 = (1.0 - f.x) * f.y * s01.a;
      let w11 = f.x * f.y * s11.a;
      let ws = w00 + w10 + w01 + w11;
      if ws > 0.0 {
        c = (s00.rgb * w00 + s10.rgb * w10 + s01.rgb * w01 + s11.rgb * w11) / ws;
        valid = true;
      } else {
        valid = false;
      }
    }
    if !valid {
      if (disp.flags & FLAG_HAS_HIST) != 0u {
        c = textureLoad(prev_hist, vec2i(id.xy), 0).rgb;
      } else {
        c = vec3f(0.5);
      }
    }
    // (Weight 1, all of MAX_ACCUM: a resting picture is the whole of what the history holds.)
    textureStore(curr_hist, vec2i(id.xy), vec4f(c, select(1.0 / 255.0, 1.0, valid)));
    store_meta(id.xy, surface_at(nearest_src, pixel_ray(id.xy)));
    if (disp.flags & FLAG_WRITE_OUT) != 0u {
      textureStore(out_tex, vec2i(id.xy), vec4f(apply_selection(c, nearest_src), 1.0));
    }
    return;
  }

  // Moving Temporal Super-Resolution: read the 4 enclosing source pixels once (bilinear
  // fallback + tight 2x2 YCoCg clamp + nearest sample).
  let i0 = vec2i(floor(p_unjit));
  let f = p_unjit - vec2f(i0);
  let s00 = sample_img_valid(i0);
  let s10 = sample_img_valid(i0 + vec2i(1, 0));
  let s01 = sample_img_valid(i0 + vec2i(0, 1));
  let s11 = sample_img_valid(i0 + vec2i(1, 1));
  let any_valid = (s00.a + s10.a + s01.a + s11.a) > 0.0;
  if !any_valid {
    let fallback_hist = select(vec4f(0.5, 0.5, 0.5, 1.0 / 255.0), textureLoad(prev_hist, vec2i(id.xy), 0), (disp.flags & FLAG_HAS_HIST) != 0u);
    let kept_w = clamp(fallback_hist.a * 0.5, 1.0 / 255.0, 1.0);
    textureStore(curr_hist, vec2i(id.xy), vec4f(fallback_hist.rgb, kept_w));
    let kept_meta = select(pack_meta(vec2u(bitcast<u32>(1e30), bitcast<u32>(-1))), textureLoad(prev_meta, vec2i(id.xy), 0).x, (disp.flags & FLAG_HAS_HIST) != 0u);
    textureStore(curr_meta, vec2i(id.xy), vec4u(kept_meta, 0u, 0u, 0u));
    if (disp.flags & FLAG_WRITE_OUT) != 0u {
      textureStore(out_tex, vec2i(id.xy), vec4f(apply_selection(fallback_hist.rgb, nearest_src), 1.0));
    }
    return;
  }
  let w00 = (1.0 - f.x) * (1.0 - f.y) * s00.a;
  let w10 = f.x * (1.0 - f.y) * s10.a;
  let w01 = (1.0 - f.x) * f.y * s01.a;
  let w11 = f.x * f.y * s11.a;
  let w_sum = w00 + w10 + w01 + w11;
  let fallback_rgb = (s00.rgb * s00.a + s10.rgb * s10.a + s01.rgb * s01.a + s11.rgb * s11.a) / (s00.a + s10.a + s01.a + s11.a);
  let c00 = select(fallback_rgb, s00.rgb, s00.a > 0.0);
  let c10 = select(fallback_rgb, s10.rgb, s10.a > 0.0);
  let c01 = select(fallback_rgb, s01.rgb, s01.a > 0.0);
  let c11 = select(fallback_rgb, s11.rgb, s11.a > 0.0);
  let curr_rgb = select(fallback_rgb, (s00.rgb * w00 + s10.rgb * w10 + s01.rgb * w01 + s11.rgb * w11) / max(w_sum, 1e-6), w_sum > 1e-6);
  let near_x = select(c00, c10, f.x >= 0.5);
  let near_y = select(c01, c11, f.x >= 0.5);
  let nearest_rgb = select(near_x, near_y, f.y >= 0.5);

  // (How far, in display pixels, the nearest source sample landed from this pixel's centre.)
  let off_dst = (p_unjit - vec2f(nearest_src)) / ratio;
  let off_x = abs(off_dst.x) > 0.5;
  let off_y = abs(off_dst.y) > 0.5;
  let in_pixel = !off_x && !off_y;
  let g_near = exp(-2.0 * dot(off_dst, off_dst));

  let d_cur = pixel_ray(id.xy);
  let ft_cur = floor_hit_t(d_cur);
  let near = surface_at_ft(nearest_src, ft_cur);
  var key = near;
  var resolved = curr_rgb;
  var out_w = select(0.25, g_near, in_pixel);
  var did_update = true;

  let cam_moved =
    dot(disp.eye_delta.xyz, disp.eye_delta.xyz) > 1e-8
    || dot(disp.curr_f.xyz, disp.prev_f.xyz) < 0.999999
    || dot(disp.curr_r.xyz, disp.prev_r.xyz) < 0.999999
    || (disp.flags & FLAG_RIGID_MOTION) != 0u;

  if (disp.flags & FLAG_HAS_HIST) != 0u {
    if !cam_moved {
      // Still camera: zero motion and zero disocclusion. Accumulate every jittered ray that
      // lands inside this display pixel directly (unclipped, no silhouette rejection) so edges
      // and thin features converge smoothly to exact multi-sample AA without shimmering.
      let hist = textureLoad(prev_hist, vec2i(id.xy), 0);
      let prev_w = hist.a * MAX_ACCUM;
      if in_pixel && prev_w < MAX_ACCUM - 0.5 {
        if prev_w < 0.5 {
          // First in-pixel ray replaces the soft off-pixel fallback cleanly with zero bilinear bias.
          resolved = nearest_rgb;
          out_w = g_near;
        } else {
          let w_s = g_near;
          resolved = mix(hist.rgb, nearest_rgb, w_s / max(prev_w + w_s, 1e-6));
          out_w = min(prev_w + w_s, MAX_ACCUM);
        }
        key = near;
      } else {
        resolved = hist.rgb;
        out_w = prev_w;
        key = load_meta(vec2i(id.xy));
        did_update = false;
      }
    } else if bitcast<i32>(near.y) == -1
      && all(max(max(c00, c10), max(c01, c11)) - min(min(c00, c10), min(c01, c11)) < vec3f(0.004)) {
      // Pure smooth backdrop away from silhouettes (all 4 taps within 1/255): bilinear curr_rgb is
      // already exact, skipping 4 prev_meta loads, prev_hist fetch, and YCoCg variance clipping.
      resolved = curr_rgb;
      out_w = MAX_HIST_W_FAST;
      key = near;
    } else {
      var surf = near;
      var matched_other = false;
      var matched_rgb = nearest_rgb;
      var g_sample = g_near;
      var r = reproject(d_cur, near);
      // When an off-pixel silhouette jitter misses history, check only neighbor taps along the
      // axis(es) where \`nearest_src\` actually landed outside this display pixel (never cross a
      // vertical edge in X just because Y was off-pixel, which would comb sibling rows).
      if r.ok == 0u && !in_pixel {
        var best_g = -1.0;
        for (var k = 0; k < 4; k++) {
          let tc = clamp(i0 + vec2i(k & 1, k >> 1u), vec2i(0), vec2i(disp.src_size) - vec2i(1));
          if all(tc == nearest_src) {
            continue;
          }
          if (tc.x != nearest_src.x && !off_x) || (tc.y != nearest_src.y && !off_y) {
            continue;
          }
          let tap = surface_at_ft(tc, ft_cur);
          if any(tap != near) {
            let tr = reproject(d_cur, tap);
            if tr.ok != 0u {
              let toff = (p_unjit - vec2f(tc)) / ratio;
              let tg = exp(-2.0 * dot(toff, toff));
              if tg > best_g {
                best_g = tg;
                r = tr;
                surf = tap;
                matched_other = true;
                let tx = select(c00, c10, (k & 1) != 0);
                let ty = select(c01, c11, (k & 1) != 0);
                matched_rgb = select(tx, ty, k >= 2);
                g_sample = tg;
              }
            }
          }
        }
      }
      let surf_inst = bitcast<i32>(surf.y);
      let is_sky = surf_inst < 0 && surf_inst != INST_FLOOR;
      let y00 = rgb_to_ycocg(c00);
      let y10 = rgb_to_ycocg(c10);
      let y01 = rgb_to_ycocg(c01);
      let y11 = rgb_to_ycocg(c11);
      var y_min = min(min(y00, y10), min(y01, y11));
      var y_max = max(max(y00, y10), max(y01, y11));
      let luma_span = y_max.x - y_min.x;
      // Smooth backdrop (sky, or unshadowed floor gradient away from shadow edges): 1-tap hardware
      // bilinear is exact and cuts 4K history texture traffic by 5x.
      let smooth_bg = is_sky || (surf_inst == INST_FLOOR && luma_span < 0.03);
      let hist = history_of(r, smooth_bg);
      if hist.a >= 0.0 {
        var mu = 0.25 * (y00 + y10 + y01 + y11);
        var is_edge = r.ok != 15u;
        if smooth_bg && !is_edge {
          // Smooth sky or unshadowed floor interior: keep the 2x2 footprint box directly (0 extra reads).
        } else {
          let cx = f.x >= 0.5;
          let cy = f.y >= 0.5;
          let po_x = nearest_src + vec2i(select(-1, 1, cx), 0);
          let po_y = nearest_src + vec2i(0, select(-1, 1, cy));
          let ox = rgb_to_ycocg(sample_img_fast(po_x, fallback_rgb));
          let oy = rgb_to_ycocg(sample_img_fast(po_y, fallback_rgb));
          // Check depth/instance discontinuity only on silhouettes or high-contrast pixels
          // (thin struts, gear teeth, screw holes) using fast 2-word metadata (0 gbuf/veil spill).
          if (disp.flags & FLAG_FAST_META) != 0u && (is_edge || luma_span >= 0.06) {
            let s00 = same_fast_surface(i0, ft_cur, surf);
            let s10 = same_fast_surface(i0 + vec2i(1, 0), ft_cur, surf);
            let s01 = same_fast_surface(i0 + vec2i(0, 1), ft_cur, surf);
            let s11 = same_fast_surface(i0 + vec2i(1, 1), ft_cur, surf);
            is_edge = is_edge || !(s00 && s10 && s01 && s11);
            if is_edge {
              // Clipped toward the taps of the history's own surface alone, so what lies past
              // a silhouette never drags a thin feature's valid history to its own colour.
              var cnt = 0.0;
              var s1 = vec3f(0.0);
              var s2 = vec3f(0.0);
              y_min = vec3f(1e9);
              y_max = vec3f(-1e9);
              if s00 { cnt += 1.0; s1 += y00; s2 += y00 * y00; y_min = min(y_min, y00); y_max = max(y_max, y00); }
              if s10 { cnt += 1.0; s1 += y10; s2 += y10 * y10; y_min = min(y_min, y10); y_max = max(y_max, y10); }
              if s01 { cnt += 1.0; s1 += y01; s2 += y01 * y01; y_min = min(y_min, y01); y_max = max(y_max, y01); }
              if s11 { cnt += 1.0; s1 += y11; s2 += y11 * y11; y_min = min(y_min, y11); y_max = max(y_max, y11); }
              if cnt == 0.0 {
                let ym = rgb_to_ycocg(matched_rgb);
                cnt = 1.0; s1 = ym; s2 = ym * ym; y_min = ym; y_max = ym;
              }
              mu = s1 / cnt;
              let spread = EDGE_CLIP_GAMMA * max(sqrt(max(s2 / cnt - mu * mu, vec3f(0.0))), EDGE_SIGMA_FLOOR);
              y_min = min(y_min, mu - spread);
              y_max = max(y_max, mu + spread);
            }
          }
          if !is_edge {
            // Inside a surface: the 2x2 footprint's box, widened by the spread of the cross, so
            // where the picture is busy valid history is not clipped to flicker.
            let n_x = select(select(y00, y10, !cx), select(y01, y11, !cx), cy);
            let n_y = select(select(y00, y10, cx), select(y01, y11, cx), !cy);
            let yn = rgb_to_ycocg(nearest_rgb);
            let m1 = (yn + n_x + n_y + ox + oy) * 0.2;
            let m2 = (yn * yn + n_x * n_x + n_y * n_y + ox * ox + oy * oy) * 0.2;
            let sigma = sqrt(max(m2 - m1 * m1, vec3f(0.0)));
            y_min = min(y_min, m1 - CLIP_GAMMA * sigma);
            y_max = max(y_max, m1 + CLIP_GAMMA * sigma);
          }
        }
        let h_ycc = clip_aabb(y_min, y_max, mu, rgb_to_ycocg(hist.rgb));
        let h_rgb = clamp(ycocg_to_rgb(h_ycc), vec3f(0.0), vec3f(1.0));

        // On flat interiors (r.ok == 15), blend bilinear curr_rgb with sharp nearest_rgb to avoid
        // spatial phase shift on gradients; on silhouettes, use only this surface's sample color.
        let sample_rgb = select(matched_rgb, mix(curr_rgb, nearest_rgb, g_sample * 0.65), !matched_other && r.ok == 15u);
        // (How far, in display pixels, the history moved under this pixel.)
        let motion_px = length(r.uv * vec2f(disp.dst_size) - (vec2f(id.xy) + 0.5));
        let slow = 1.0 - smoothstep(0.75, 4.5, motion_px);
        let max_hist_w = mix(MAX_HIST_W_FAST, select(MAX_HIST_W_SLOW, MAX_HIST_W_SLOW_EDGE, is_edge), slow);
        let w_hist = min(hist.a * MAX_ACCUM, max_hist_w);
        // Steady on flat interiors (effective alpha ~0.04..0.2 as the motion slows), the clip
        // keeping it from ghosting; gentle on off-pixel silhouette taps, so a slow orbit's
        // jitter never tugs a thin edge back and forth.
        let w_sample = select(0.35 + 0.85 * g_sample, 0.30 * g_sample, matched_other) * select(1.0, 0.65, is_edge && !in_pixel);
        resolved = mix(h_rgb, sample_rgb, w_sample / max(w_hist + w_sample, 1e-6));
        out_w = min(w_hist + w_sample, MAX_ACCUM);
        key = surf;
      } else {
        resolved = edge_aware(i0, vec4f(w00, w10, w01, w11), c00, c10, c01, c11, near, ft_cur, nearest_rgb);
      }
    }
  } else {
    resolved = edge_aware(i0, vec4f(w00, w10, w01, w11), c00, c10, c01, c11, near, ft_cur, nearest_rgb);
  }

  // (Kept in 8 bits a channel, rounded at a point of its own in each pixel and frame: a
  // triangular dither of a level, Jimenez's interleaved gradient noise twice, so a blend
  // that moves a colour by less than half a level still moves it on average. Skipped when
  // an untouched still-camera pixel is copied straight through, preventing ±1 LSB drift.)
  var kept = resolved;
  if did_update {
    let seed = vec2f(id.xy) + fract(disp.jitter_uv.xy * 7.31) * 97.0;
    let n1 = fract(52.9829189 * fract(dot(seed, vec2f(0.06711056, 0.00583715))));
    let n2 = fract(52.9829189 * fract(dot(seed + vec2f(47.0, 17.0), vec2f(0.06711056, 0.00583715))));
    kept = clamp(resolved + vec3f((n1 + n2 - 1.0) / 255.0), vec3f(0.0), vec3f(1.0));
  }
  textureStore(curr_hist, vec2i(id.xy), vec4f(kept, clamp(out_w / MAX_ACCUM, 1.0 / 255.0, 1.0)));
  store_meta(id.xy, key);
  if (disp.flags & FLAG_WRITE_OUT) != 0u {
    textureStore(out_tex, vec2i(id.xy), vec4f(apply_selection(resolved, nearest_src), 1.0));
  }
}
`,
  Zi = `// Zero-storage-buffer fullscreen hardware-filtered blit from composite texture sub-rect to canvas,
// sharpened where the picture was scaled up (FidelityFX RCAS, robust contrast-adaptive sharpening).

struct Blit {
  uv: vec4f,     // xy = active UV scale (w/texW, h/texH), zw = max safe center UV
  params: vec4f, // xy = one texel in UV (1/texW, 1/texH), z = RCAS strength (0: none), w = 0
}

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var src_samp: sampler;
@group(0) @binding(2) var<uniform> blit: Blit;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let x = f32((i << 1u) & 2u);
  let y = f32(i & 2u);
  return VsOut(vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0), vec2f(x, y));
}

// The most a tap may pull against its neighbours (RCAS's limit: 0.25 - 1/16).
const RCAS_LIMIT: f32 = 0.1875;

fn tap(uv: vec2f) -> vec3f {
  return textureSampleLevel(src_tex, src_samp, clamp(uv, vec2f(0.0), blit.uv.zw), 0.0).rgb;
}

fn luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.5, 1.0, 0.5));
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = clamp(in.uv * blit.uv.xy, vec2f(0.0), blit.uv.zw);
  // (Opaque: a history's alpha is its TSR weight, display.wgsl \`MAX_ACCUM\`.)
  let c = textureSampleLevel(src_tex, src_samp, uv, 0.0).rgb;
  let strength = blit.params.z;
  if strength <= 0.001 {
    return vec4f(c, 1.0);
  }
  // A cross of four neighbours; the negative lobe each pulls with is the most that neither
  // clips the result below 0 nor above 1 where the cross's own extremes are, so it never rings.
  let t = blit.params.xy;
  let n = tap(uv - vec2f(0.0, t.y));
  let s = tap(uv + vec2f(0.0, t.y));
  let e = tap(uv + vec2f(t.x, 0.0));
  let w = tap(uv - vec2f(t.x, 0.0));
  let mn4 = min(min(n, s), min(e, w));
  let mx4 = max(max(n, s), max(e, w));
  let hit_min = min(mn4, c) / max(4.0 * mx4, vec3f(1e-5));
  let hit_max = (vec3f(1.0) - max(mx4, c)) / min(4.0 * mn4 - 4.0, vec3f(-1e-5));
  let lobe_rgb = max(-hit_min, hit_max);
  let lobe = max(-RCAS_LIMIT, min(max(lobe_rgb.r, max(lobe_rgb.g, lobe_rgb.b)), 0.0)) * strength;
  // (Noise: where the centre stands out of an otherwise flat cross, pull less.)
  let ln = luma(n);
  let ls = luma(s);
  let le = luma(e);
  let lw = luma(w);
  let lc = luma(c);
  let range = max(max(max(ln, ls), max(le, lw)), lc) - min(min(min(ln, ls), min(le, lw)), lc);
  let noise = saturate(abs(0.25 * (ln + ls + le + lw) - lc) / max(range, 1e-5));
  let k = lobe * (1.0 - 0.5 * noise);
  let sharp = (c + k * (n + s + e + w)) / (1.0 + 4.0 * k);
  return vec4f(clamp(sharp, vec3f(0.0), vec3f(1.0)), 1.0);
}
`,
  Nt = 176,
  ea = 32,
  Ve = 2,
  na = 2048e3;
function ta(s, e, n) {
  const t = e.module("blit", Zi);
  return {
    composite: () =>
      s.createComputePipelineAsync({
        label: "display-composite",
        layout: "auto",
        compute: { module: e.module("display", Ji), entryPoint: "composite" },
      }),
    blit: () =>
      s.createRenderPipelineAsync({
        label: "display-blit",
        layout: "auto",
        vertex: { module: t, entryPoint: "vs" },
        fragment: { module: t, entryPoint: "fs", targets: [{ format: n }] },
        primitive: { topology: "triangle-list" },
      }),
  };
}
function sa(s, e, n) {
  const t = Math.min(na, n);
  let i = 1,
    a = 1;
  for (; (Math.ceil(s / i) + 2 * Ve) * (Math.ceil(e / a) + 2 * Ve) > t;) s / i >= e / a ? i++ : a++;
  const r = [];
  for (let o = 0; o < a; o++) {
    const l = Math.floor((o * e) / a),
      u = Math.floor(((o + 1) * e) / a);
    for (let f = 0; f < i; f++) {
      const c = Math.floor((f * s) / i),
        d = Math.floor(((f + 1) * s) / i);
      r.push({ x0: c, y0: l, w: d - c, h: u - l });
    }
  }
  return r;
}
function ia(s, e, n, t) {
  const i = Math.max(0, s.x0 - Ve),
    a = Math.max(0, s.y0 - Ve),
    r = Math.min(e, s.x0 + s.w + Ve),
    o = Math.min(n, s.y0 + s.h + Ve);
  return { x0: s.x0, y0: s.y0, w: s.w, h: s.h, ox: i, oy: a, tw: r - i, th: o - a, last: t };
}
class aa {
  constructor(e, n, t, i, a) {
    ((this.device = e),
      (this.context = n),
      (this.dispPipe = t),
      (this.blitPipe = i),
      (this.retire = a),
      (this.dispUniform = e.createBuffer({
        label: "disp",
        size: Nt,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })),
      (this.blitUniform = e.createBuffer({
        label: "blit-uv",
        size: ea,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })),
      (this.blitSamp = e.createSampler({ magFilter: "linear", minFilter: "linear" })));
  }
  dispTex = null;
  histTex = null;
  /** What surface each history texel holds (display.wgsl `pack_meta`): `r32uint`, 4 B/px, read and written in turn. */
  histMeta = null;
  dispTexSize = [0, 0];
  /** The composite reading history 0 (writing 1), and the reverse. */
  dispGroups = null;
  blitGroup = null;
  /** The blit of each history texture (display.wgsl): a picture with nothing over it is shown from its history. */
  histBlitGroups = null;
  /** The texture the canvas was last drawn from (a snapshot reads it back). */
  shownTex = null;
  // Lazy native HiDPI / 5K progressive tiled crisp snap-back target (allocated only when canvas > maxRenderPixels).
  hiResTex = null;
  hiResTexSize = [0, 0];
  hiResBlitGroup = null;
  hiResDispGroup = null;
  dispUniform;
  blitUniform;
  blitSamp;
  /** The composite's groups on the frame's buffers are made again at the next frame (`all`: and the blit's, nothing shown). */
  unbind(e = !1) {
    ((this.dispGroups = null),
      (this.hiResDispGroup = null),
      e && ((this.blitGroup = null), (this.histBlitGroups = null), (this.shownTex = null)));
  }
  /** The native tiles' target, dropped (`retire`). */
  dropHiRes() {
    (this.retire(this.hiResTex),
      (this.hiResTex = null),
      (this.hiResTexSize = [0, 0]),
      (this.hiResBlitGroup = null),
      (this.hiResDispGroup = null));
  }
  /** Every target dropped, so no picture of a scene before bleeds into the next. */
  drop() {
    (this.retire(this.dispTex),
      this.retire(this.hiResTex),
      this.retire(this.histTex?.[0]),
      this.retire(this.histTex?.[1]),
      this.retire(this.histMeta?.[0]),
      this.retire(this.histMeta?.[1]),
      (this.dispTex = null),
      (this.dispTexSize = [0, 0]),
      (this.histTex = null),
      (this.histMeta = null),
      (this.hiResTex = null),
      (this.hiResTexSize = [0, 0]),
      (this.hiResBlitGroup = null),
      (this.hiResDispGroup = null),
      this.unbind(!0));
  }
  /**
   * The TSR target and its history, grown (never shrunk, within `capPx` pixels) to hold `w` x `h`,
   * its groups on `src`: the rect drawn, within `maxTextureDimension2D`. `resized`: made again, the history lost.
   */
  ensure(e, n, t, i) {
    const a = this.device.limits.maxTextureDimension2D,
      r = Math.max(1, Math.min(e, a)),
      o = Math.max(1, Math.min(n, a));
    if (
      this.dispTex &&
      this.histTex &&
      this.histMeta &&
      r <= this.dispTexSize[0] &&
      o <= this.dispTexSize[1] &&
      this.dispGroups &&
      this.blitGroup
    )
      return { size: [r, o], resized: !1 };
    const l =
      !this.dispTex ||
      !this.histTex ||
      !this.histMeta ||
      r > this.dispTexSize[0] ||
      o > this.dispTexSize[1];
    let u = Math.min(a, Math.max(r, this.dispTexSize[0])),
      f = Math.min(a, Math.max(o, this.dispTexSize[1]));
    if ((u * f > Math.max(t, r * o) && ((u = r), (f = o)), l)) {
      (this.retire(this.dispTex),
        this.retire(this.hiResTex),
        (this.hiResTex = null),
        (this.hiResTexSize = [0, 0]),
        (this.hiResBlitGroup = null),
        (this.hiResDispGroup = null),
        this.retire(this.histTex?.[0]),
        this.retire(this.histTex?.[1]),
        this.retire(this.histMeta?.[0]),
        this.retire(this.histMeta?.[1]),
        (this.dispTex = this.device.createTexture({
          label: "display-out",
          size: [u, f, 1],
          format: "rgba8unorm",
          usage:
            GPUTextureUsage.STORAGE_BINDING |
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.COPY_SRC |
            GPUTextureUsage.RENDER_ATTACHMENT,
        })));
      const p =
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC;
      ((this.histTex = [
        this.device.createTexture({
          label: "taa-hist-0",
          size: [u, f, 1],
          format: "rgba8unorm",
          usage: p,
        }),
        this.device.createTexture({
          label: "taa-hist-1",
          size: [u, f, 1],
          format: "rgba8unorm",
          usage: p,
        }),
      ]),
        (this.shownTex = null));
      const m = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
      ((this.histMeta = [
        this.device.createTexture({
          label: "taa-meta-0",
          size: [u, f, 1],
          format: "r32uint",
          usage: m,
        }),
        this.device.createTexture({
          label: "taa-meta-1",
          size: [u, f, 1],
          format: "r32uint",
          usage: m,
        }),
      ]),
        (this.dispTexSize = [u, f]));
    }
    const c = this.dispTex.createView(),
      d = [this.histTex[0].createView(), this.histTex[1].createView()],
      h = [this.histMeta[0].createView(), this.histMeta[1].createView()];
    return (
      (this.dispGroups = [
        this.dispGroupOf(c, h[0], h[1], d[0], d[1], i),
        this.dispGroupOf(c, h[1], h[0], d[1], d[0], i),
      ]),
      (this.blitGroup = this.blitGroupOf(c)),
      (this.histBlitGroups = [this.blitGroupOf(d[0]), this.blitGroupOf(d[1])]),
      { size: [r, o], resized: l }
    );
  }
  /** The native tiles' `cw` x `ch` target and its groups: false where it cannot be made (yet). */
  ensureHiRes(e, n, t) {
    const i = this.device.limits.maxTextureDimension2D;
    if (
      e > i ||
      n > i ||
      !t.imageBuf ||
      !t.gbuf ||
      !t.veilBuf ||
      !this.histTex ||
      !this.histMeta ||
      !t.selectedBuf
    )
      return !1;
    (!this.hiResTex || this.hiResTexSize[0] !== e || this.hiResTexSize[1] !== n) &&
      (this.retire(this.hiResTex),
      (this.hiResTex = this.device.createTexture({
        label: "hi-res-out",
        size: [e, n, 1],
        format: "rgba8unorm",
        usage:
          GPUTextureUsage.STORAGE_BINDING |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      })),
      (this.hiResTexSize = [e, n]),
      (this.hiResBlitGroup = null),
      (this.hiResDispGroup = null));
    const r = this.hiResTex.createView();
    if (((this.hiResBlitGroup ??= this.blitGroupOf(r)), !this.hiResDispGroup)) {
      const [o, l, u, f] = [
        this.histMeta[0].createView(),
        this.histMeta[1].createView(),
        this.histTex[0].createView(),
        this.histTex[1].createView(),
      ];
      this.hiResDispGroup = this.dispGroupOf(r, o, l, u, f, t);
    }
    return !0;
  }
  /** The composite (display.wgsl) into `out`, reading the history `histRead` and its meta, writing the others. */
  dispGroupOf(e, n, t, i, a, r) {
    return this.device.createBindGroup({
      layout: this.dispPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.dispUniform } },
        { binding: 1, resource: { buffer: r.imageBuf } },
        { binding: 2, resource: { buffer: r.gbuf } },
        { binding: 3, resource: { buffer: r.veilBuf } },
        { binding: 4, resource: n },
        { binding: 5, resource: t },
        { binding: 6, resource: i },
        { binding: 7, resource: a },
        { binding: 8, resource: e },
        { binding: 9, resource: { buffer: r.selectedBuf } },
        { binding: 10, resource: { buffer: r.motionBuf } },
        { binding: 11, resource: this.blitSamp },
      ],
    });
  }
  blitGroupOf(e) {
    return this.device.createBindGroup({
      layout: this.blitPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: e },
        { binding: 1, resource: this.blitSamp },
        { binding: 2, resource: { buffer: this.blitUniform } },
      ],
    });
  }
  /**
   * The blit's uniform (blit.wgsl `Blit`): `bw` x `bh` of a `texW` x `texH` texture to the canvas,
   * RCAS-sharpened by `rcas`.
   */
  writeBlit(e, n, t, i, a) {
    this.device.queue.writeBuffer(
      this.blitUniform,
      0,
      new Float32Array([
        e / t,
        n / i,
        Math.max(0, (e - 0.5) / t),
        Math.max(0, (n - 0.5) / i),
        1 / t,
        1 / i,
        a,
        0,
      ]),
    );
  }
  /** The composite's uniform (display.wgsl `Disp`) for `d`. */
  writeDisplay(e) {
    const { eye: n, r: t, u: i, f0: a, scale: r, aspect: o } = e.cam,
      l = e.prev ?? e.cam,
      u = new ArrayBuffer(Nt),
      f = new Uint32Array(u),
      c = new Int32Array(u),
      d = new Float32Array(u);
    ((f[0] = e.srcW),
      (f[1] = e.srcH),
      (f[2] = e.dstW),
      (f[3] = e.dstH),
      (c[4] = e.selectedInst | 0),
      (f[5] = e.flags | (e.selectedCount > 0 ? 16 : 0)),
      (f[6] = e.dstW),
      (f[7] = e.dstH),
      d.set([t[0], t[1], t[2], o * r], 8),
      d.set([i[0], i[1], i[2], r], 12),
      d.set([a[0], a[1], a[2], e.floorZ], 16),
      d.set([n[0] - l.eye[0], n[1] - l.eye[1], n[2] - l.eye[2], e.sceneEps], 20),
      d.set([l.r[0], l.r[1], l.r[2], l.aspect * l.scale], 24),
      d.set([l.u[0], l.u[1], l.u[2], l.scale], 28),
      d.set([l.f0[0], l.f0[1], l.f0[2], n[2]], 32),
      d.set([e.jx, e.jy, e.dstW / Math.max(e.texW, 1), e.dstH / Math.max(e.texH, 1)], 36),
      (f[40] = e.sumAt),
      (f[41] = (e.tile0 ?? 0) >>> 0),
      (f[42] = (e.tile1 ?? 0) >>> 0),
      this.device.queue.writeBuffer(this.dispUniform, 0, u));
  }
  /** The blit to the canvas from `group`'s texture (`label`, `timestampWrites`: as the frame's pass is timed). */
  present(e, n, t, i) {
    const a = e.beginRenderPass({
      ...(t ? { label: t } : {}),
      ...(i ? { timestampWrites: i } : {}),
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          loadOp: "clear",
          storeOp: "store",
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    (a.setPipeline(this.blitPipe), a.setBindGroup(0, n), a.draw(3), a.end());
  }
  /**
   * The picture last shown (`shownTex`, else `display-out`), its first `srcW` x `srcH`, as a PNG:
   * Each requested side is clamped to 64–2048 px. With one side specified, preserve
   * the aspect ratio down to a single pixel on the other side.
   */
  async snapshot(e, n, t) {
    const i = Math.ceil((e * 4) / 256) * 256,
      a = this.device.createBuffer({
        label: "snapshot-readback",
        size: i * n,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
    try {
      const r = this.device.createCommandEncoder({ label: "snapshot-copy" });
      (r.copyTextureToBuffer(
        { texture: this.shownTex ?? this.dispTex, origin: { x: 0, y: 0, z: 0 } },
        { buffer: a, bytesPerRow: i, rowsPerImage: n },
        { width: e, height: n, depthOrArrayLayers: 1 },
      ),
        this.device.queue.submit([r.finish()]),
        await a.mapAsync(GPUMapMode.READ));
      const o = new Uint8Array(a.getMappedRange()),
        l = new Uint8ClampedArray(e * n * 4);
      for (let u = 0; u < n; u++) l.set(o.subarray(u * i, u * i + e * 4), u * e * 4);
      for (let u = 3; u < l.length; u += 4) l[u] = 255;
      return (a.unmap(), oa(l, e, n, t));
    } finally {
      a.destroy();
    }
  }
  destroy() {
    (this.dispUniform.destroy(),
      this.blitUniform.destroy(),
      this.dispTex?.destroy(),
      this.hiResTex?.destroy(),
      (this.hiResTex = null),
      (this.hiResTexSize = [0, 0]),
      (this.hiResBlitGroup = null),
      (this.hiResDispGroup = null),
      this.histTex?.[0].destroy(),
      this.histTex?.[1].destroy(),
      this.histMeta?.[0].destroy(),
      this.histMeta?.[1].destroy());
  }
}
function ra(s, e, n) {
  const t = (r) => Math.max(64, Math.min(2048, Math.round(r))),
    i = n?.width ? t(n.width) : s,
    a = n?.height ? t(n.height) : e;
  return n?.width && !n.height
    ? { width: i, height: Math.max(1, Math.round((i * e) / s)) }
    : n?.height && !n.width
      ? { width: Math.max(1, Math.round((a * s) / e)), height: a }
      : { width: i, height: a };
}
function oa(s, e, n, t) {
  const i = (h, p) => {
      const m = document.createElement("canvas");
      return ((m.width = h), (m.height = p), m);
    },
    a = i(e, n),
    r = a.getContext("2d");
  if (!r) throw new Error("2D canvas context unavailable for snapshot encoding.");
  r.putImageData(new ImageData(s, e, n), 0, 0);
  const { width: o, height: l } = ra(e, n, t);
  let u = a;
  if (o !== e || l !== n) {
    u = i(o, l);
    const h = u.getContext("2d");
    if (!h) throw new Error("2D canvas context unavailable for snapshot resize.");
    h.drawImage(a, 0, 0, o, l);
  }
  const f = u.toDataURL("image/png"),
    c = "data:image/png;base64,";
  return { pngBase64: f.startsWith(c) ? f.slice(c.length) : f, width: o, height: l };
}
const la = 1,
  ua = 2,
  fa = 4,
  ca = 256,
  ha = 512,
  da = 1 << 17,
  de = 32,
  we = 32,
  _t = 320,
  nt = 13,
  pa = 15,
  tt = 16 + 3 * cn,
  Bn = 4 * tt,
  ma = 10,
  ga = 4 * (28 + 8 * cn),
  _a = 9,
  Dt = 8,
  Ct = 4,
  he = 8,
  Ms = 0,
  va = 16,
  Ut = 48,
  ba = 64,
  qt = 80,
  Wt = 96,
  Ht = 112,
  wa = 4 * (28 + 4 * cn),
  ya = 1073741824,
  xa = 2147483648;
function st(s) {
  return Math.min(s.limits.maxStorageBufferBindingSize, s.limits.maxBufferSize);
}
function zs(s, e, n, t, i, a, r, o, l = 0) {
  const u = new ArrayBuffer(80),
    f = new Float32Array(u),
    c = new Uint32Array(u);
  return (
    f.set([s[0], s[1], s[2], l], 0),
    f.set([e[0], e[1], e[2], 0], 4),
    f.set([n[0], n[1], n[2], 0], 8),
    f.set([t[0], t[1], t[2], 0], 12),
    (f[16] = i),
    (f[17] = a),
    (c[18] = r),
    (c[19] = o),
    u
  );
}
function Ts(s, e, n) {
  const t = new ArrayBuffer(48),
    i = new Uint32Array(t);
  return (
    (i[0] = s),
    (i[1] = e),
    (i[2] = 0),
    (i[3] = 4294967295),
    n?.tile && i.set([n.tile.ox, n.tile.oy, n.cw, n.ch], 4),
    (i[8] = 0),
    (i[9] = 1),
    (i[10] = n?.roundSpare ?? 0),
    (new Float32Array(t)[11] = n?.lodRad ?? 0),
    t
  );
}
function ka(s, e, n, t, i, a) {
  const r = new ArrayBuffer(48),
    o = new Uint32Array(r),
    l = new Float32Array(r);
  if (
    ((o[0] = s.meta_aidx),
    (o[1] = s.meta_ops),
    (o[2] = s.prg_len),
    (l[3] = s.cell),
    (o[4] = s.tree_at),
    (o[5] = s.surf_at),
    (e | n) & 3)
  )
    throw new Error("the tables' parts start on 16-byte rows");
  return ((o[6] = e), (o[7] = n), (o[8] = 0), (o[9] = t), (o[10] = i), (o[11] = a), r);
}
function Sa(s) {
  const e = new ArrayBuffer(96),
    n = new Float32Array(e),
    t = new Uint32Array(e);
  (n.set([s.sun[0], s.sun[1], s.sun[2], s.sunE], 0),
    n.set([s.sky[0], s.sky[1], s.sky[2], s.floorZ], 4),
    n.set([s.center[0], s.center[1], s.center[2], s.radius * 2.4], 8),
    (n[12] = s.exposure),
    (n[13] = 2e-5 * s.radius),
    (t[14] = s.flags),
    (t[15] = 0),
    (t[16] = s.roots[0]),
    (t[17] = s.roots[1]),
    (t[18] = s.sample),
    (t[19] = 0));
  const i = s.slice?.normal;
  return (
    n.set(
      i && Number.isFinite(s.slice.h)
        ? [i[0], i[1], i[2], Math.max(-1e30, Math.min(1e30, s.slice.h))]
        : [0, 0, 0, 0],
      20,
    ),
    e
  );
}
function Aa(s, e, n) {
  let t = s;
  const i = 9e5;
  let a = Math.max(i, Math.min(s, 2304e3));
  const r = n ? n.groups : 1,
    o = n ? n.words.length + 2 : 0,
    l = (c, d) => {
      const h = 2 * c + Math.min(c, d),
        p = 0,
        m = p + c * _a,
        g = m + h,
        v = g,
        w = v + d * Dt,
        b = w + r * d,
        k = b + o;
      return { jobAt: p, listAt: m, carryAt: g, boxAt: v, binAt: w, lutAt: b, bytes: k * 4 };
    };
  let u = l(t, a);
  const f = Math.floor((e - l(t, 0).bytes) / 4 / (Dt + r + 1));
  for (
    u.bytes > e && f >= (n ? 262144 : 0.75 * i) && ((a = Math.min(a, f)), (u = l(t, a)));
    (u.bytes > e || (tt + a * Ct) * 4 > e) && (t > 4096 || a > 4096);
  )
    ((t = Math.max(4096, Math.floor(t * 0.75))),
      (a = Math.max(4096, Math.floor(a * 0.75))),
      (u = l(t, a)));
  return {
    cap: t,
    layout: u,
    fatomBytes: (tt + a * Ct) * 4,
    /** `flay`: the scratch's room and sections. */
    flay: new Uint32Array([t, 0, a, u.jobAt, u.listAt, u.carryAt, u.boxAt, u.binAt]),
  };
}
function Ia(s) {
  return Ps(new DataView(s), 0, de);
}
function Ps(s, e, n) {
  const t = s.getUint32(e + 24, !0);
  if ((t & 4) !== 0) return null;
  let i = s.getInt32(e + 16, !0),
    a = s.getFloat32(e, !0);
  if ((t & 1) !== 0) {
    const r = s.getFloat32(n + 12, !0),
      o = s.getInt32(n + 28, !0) & -1610612737;
    o >= 0 && (i < 0 || r < a) && ((i = o), (a = r));
  }
  return { inst: i, t: a };
}
function Ea(s, e, n, t) {
  const i = new DataView(s),
    a = e * (de + we),
    r = [];
  for (let o = 0; o < n; o++) {
    const l = [];
    let u = null,
      f = -1,
      c = !0;
    for (let d = 0; d <= e; d++) {
      const h = d < e ? Ps(i, o * a + d * de, o * a + e * de + d * we) : null;
      (d < e && !h && (c = !1),
        h && h.inst >= 0 && (u ? (u[1] = d) : (u = [d, d])),
        h?.inst === t ? f < 0 && (f = d) : f >= 0 && (l.push([f, d - 1]), (f = -1)));
    }
    r.push({ runs: l, scene: u, complete: c });
  }
  return r;
}
const In = 16,
  Ma = 1e3,
  it = 110,
  jt = 2,
  za = 40,
  vt = 8,
  Fs = 350,
  Ta = 600,
  Pa = 64,
  Fa = 128,
  ze = 3,
  De = 1024,
  Ra = 30,
  Ba = 2304e3,
  La = 8;
function Oa(s, e, n, t) {
  const i = t ? 16 : Pa;
  return Math.min(n, s > 0 ? Math.max(i, Math.floor(Fs / (s * e))) : Fa);
}
function Ga(s, e, n, t) {
  const i = (m) => s[4 * m] > 0,
    a = (m) => s[4 * m + 1] > s[4 * m],
    r = (m) => ((s[4 * m + 2] | s[4 * m + 3]) & 2147483648) !== 0,
    o = [];
  let l = 0,
    u = 0;
  for (let m = 0; m < e.length; m++)
    i(m) || a(m)
      ? o.push(m)
      : ((l = Math.max(l, s[4 * m + 2] & 255)), (u = Math.max(u, s[4 * m + 3] & 255)));
  const f = n && e.some((m, g) => i(g)),
    c = t && e.some((m, g) => a(g)),
    d = [],
    h = [];
  let p = !1;
  for (const m of o) {
    const [g, v] = e[m];
    if (r(m) && v >= La * 2) {
      const w = (v + 1) >> 1;
      (d.push([g, w], [g + w, v - w]), h.push(w));
    } else f || c ? d.push([g, v]) : (p = !0);
  }
  return {
    unfinished: o,
    eyeUsed: l,
    lampUsed: u,
    bumpEye: f,
    bumpLamp: c,
    retry: d,
    halves: h,
    dropped: p,
  };
}
class Rs {
  constructor(e, n, t) {
    ((this.timer = e), (this.fargs = n), (this.fuse = t));
  }
  cp = null;
  tsWrites = void 0;
  /** The frame's timed span began with its compute pass (`timeFrom`). */
  timed = !1;
  /** The frame's next compute pass begins its timed span. */
  timeFrom(e) {
    this.tsWrites = e;
  }
  /** The frame's compute pass, begun if need be; none unfused. */
  cpOf(e) {
    if (this.fuse)
      return (
        this.cp ||
          (this.tsWrites
            ? ((this.cp = e.beginComputePass({
                label: "frame-compute",
                timestampWrites: this.tsWrites,
              })),
              (this.tsWrites = void 0),
              (this.timed = !0))
            : (this.cp = e.beginComputePass({ label: "frame-compute" }))),
        this.cp
      );
  }
  /** The frame's compute pass ended (before a copy, a render pass, `finish`). */
  end() {
    (this.cp?.end(), (this.cp = null));
  }
  finish(e) {
    return (this.end(), e.finish());
  }
  /** One dispatch's pass: the frame's, else one of its own, ended by `done`. */
  begin(e, n) {
    return this.cpOf(e) ?? e.beginComputePass(this.timer.passDesc(n));
  }
  done(e) {
    e !== this.cp && e.end();
  }
  /** `p` over `gx` x `gy` workgroups. */
  pass(e, n, t, i, a = "pass") {
    const r = this.begin(e, a);
    (r.setPipeline(n.pipeline),
      r.setBindGroup(0, n.group),
      r.dispatchWorkgroups(t, i, 1),
      this.done(r));
  }
  /** A clear: a dispatch in the frame's pass, else `clearBuffer` (`left`'s and, with formulas, theirs; theirs; the painted pixels' count). */
  clear(e, n, t, i, a) {
    const r = n.clears,
      o = r ? (t === "frame" ? (n.formula ? r.frame : r.left) : r[t]) : null;
    if (this.fuse && o) {
      const l = this.cpOf(e);
      (l.setPipeline(o.pipeline), l.setBindGroup(0, o.group), l.dispatchWorkgroups(1, 1, 1));
      return;
    }
    (this.end(),
      t === "frame"
        ? (e.clearBuffer(i, 0, _t), n.formula && e.clearBuffer(a, 0, Bn))
        : t === "fatom"
          ? e.clearBuffer(a, 0, Bn)
          : e.clearBuffer(i, 4 * pa, 4));
  }
  /** A pass that plans (`plan`, one workgroup) then runs `p` over what it planned (the indirect arguments at `at`). */
  planned(e, n, t, i, a) {
    const r = this.begin(e, n);
    (r.setPipeline(t.pipeline),
      r.setBindGroup(0, t.group),
      r.dispatchWorkgroups(1, 1, 1),
      r.setPipeline(i.pipeline),
      r.setBindGroup(0, i.group),
      r.dispatchWorkgroupsIndirect(this.fargs, a),
      this.done(r));
  }
  /** The clear walls over the rows the eye's pass just drew: a group for each tile it listed, and no other. */
  sheets(e, n, t, i) {
    n.planSheets &&
      (this.planned(e, "sheets", n.planSheets, t, ba),
      i && n.planPaint && this.planned(e, "sheets-paint", n.planPaint, i, qt));
  }
  /** The painted pixels the shade left, with their paint (`plan_paint`: their groups). */
  shadePaint(e, n, t) {
    this.planned(e, "shade-paint", n, t, qt);
  }
  /**
   * The formulas' rounds after the eye's (or the lamp's) pass. `moving`: a moving picture drawn with its own eye
   * (`eyeFast`), whose later walks are in singles too (`eyeAgainFast`), as its lamp's parked quads' are (`lampAgainFast`).
   */
  formulaRounds(e, n, t, i, a = !1) {
    const r = n.formula;
    if (!r) return;
    const o = this.begin(e, t ? "lamp-formula" : "eye-formula"),
      l = (p, m) => {
        (o.setPipeline(p.pipeline),
          o.setBindGroup(0, p.group),
          m !== null ? o.dispatchWorkgroupsIndirect(this.fargs, m) : o.dispatchWorkgroups(1, 1, 1));
      },
      u = a && n.eyeAgainFast ? n.eyeAgainFast : r.eyeAgain,
      f = a && n.lampAgainFast ? n.lampAgainFast : r.lampAgain,
      { marches: c, normals: d } = a && r.moving ? r.moving : r,
      h = r.directBin || r.bin !== null;
    for (let p = 0; p < i; p++) {
      if (r.directBin) (l(r.planDirect, null), c.forEach((m, g) => l(m, Ht + 16 * g)));
      else if (r.bin)
        (l(r.planBin, null),
          l(r.bin[0], Wt),
          l(r.planGroups, null),
          l(r.bin[1], Wt),
          c.forEach((m, g) => l(m, Ht + 16 * g)));
      else {
        l(r.planMarch, null);
        for (const m of c) l(m, va);
      }
      (l(r.settle, Ut),
        t || d.forEach((m, g) => l(m, h ? wa + 16 * g : Ut)),
        l(r.planWalk, null),
        l(p + 1 < i ? (t ? f : u) : t ? r.leaveLamp : r.leaveEye, Ms));
    }
    this.done(o);
  }
}
function Na(s, e) {
  return s.useGeoHi === e.useGeoHi && s.opsReg64 === e.opsReg64 && s.hasClear === e.hasClear;
}
function Bs() {
  return {
    eye: null,
    eyeFast: null,
    eyeAgainFast: null,
    lampAgainFast: null,
    clears: null,
    sheets: null,
    sheetsPaint: null,
    sheetsFast: null,
    sheetsFastPaint: null,
    sheetsOverride: null,
    planSheets: null,
    lamp: null,
    lampFast: null,
    ao: null,
    aoFast: null,
    ground: null,
    shade: null,
    shadePaint: null,
    planPaint: null,
    formula: null,
  };
}
function Da(s) {
  const e = [],
    n = (...i) => {
      for (const a of i) a && e.push(a);
    };
  (n(s.eye, s.eyeFast, s.eyeAgainFast, s.lampAgainFast),
    s.clears && n(s.clears.frame, s.clears.left, s.clears.fatom, s.clears.painted),
    n(
      s.sheets,
      s.sheetsPaint,
      s.sheetsFast,
      s.sheetsFastPaint,
      s.sheetsOverride,
      s.planSheets,
      s.lamp,
      s.lampFast,
      s.ao,
      s.aoFast,
      s.ground,
    ),
    n(...(s.shade ?? []), ...(s.shadePaint ?? []), s.planPaint));
  const t = s.formula;
  return (
    t &&
      (n(
        t.eyeAgain,
        t.lampAgain,
        t.planMarch,
        t.planWalk,
        t.leaveEye,
        t.leaveLamp,
        t.settle,
        t.planBin,
        t.planGroups,
        t.planDirect,
      ),
      n(...t.marches, ...(t.bin ?? []), ...t.normals)),
    t?.moving && n(t.moving.marches.at(-1), t.moving.normals.at(-1)),
    e
  );
}
const Ls = 12e3;
function En(s) {
  if (!s || s.length < 15e4) return !1;
  let e = 0,
    n = 0;
  for (; (n = s.indexOf("case ", n)) !== -1;) {
    if ((e++, e > Ls)) return !0;
    n += 5;
  }
  return !1;
}
function xe(s, e, n, t = Wi(n)) {
  return { label: s, entry: e, code: n, bindings: t };
}
const Ln = { treeStack: 12, brickDepth: 3 },
  at = { treeStack: 4, brickDepth: 3 },
  On = [0, 1, 2, 4, 5, 7, 20, 21, 25, 40, 42];
function Kt(s, e) {
  const n = { geoHi: e, opsReg64: !e, bounded: !1 },
    t = [],
    i = (w) => (t.push(w), w),
    a = (w) => {
      const b = w(!1),
        k = w(!0);
      return (x) => (x ? k : b);
    },
    r = { ...n, deferNormal: !0, eyeRay: !0 },
    o = { ...n, needNormal: !1, canCap: !1, useLod: !1 },
    l = { ...o, bounded: !0, canCap: !0 },
    u = { ...n, useLod: !1 },
    f = a((w) => {
      const b = (I, F, M, G, L = []) =>
          i(xe(I, F, w ? Bt(s, M, G, F, L) : zn(s, M, null, L, G, F))),
        k = b("eye", "eye", Ot, r, w ? [] : ["//DEPTH:"]),
        x = a((I) => b("lamp", "lamp", I ? Gt : Le.lamp, o)),
        A = w ? b("eye_again", "eye_again", Le.eye, r) : null,
        P = w ? b("lamp_again", "lamp_again", Le.lamp, o) : null,
        y = (I, F) => {
          const M = { fastF32: !0, ...(I ? { treeStack: Rn(127) } : F ? Ln : {}) },
            G = { ...r, ...M, useLod: !I },
            L = { ...o, ...M };
          return {
            eyeFast: b("eye-fast", "eye", Ot, G),
            lampFast: b("lamp-fast", "lamp_half", I ? Le.lamp : Gt, L, [
              "//M:",
              ...(w ? ["//QM:"] : []),
            ]),
            eyeAgainFast: w ? b("eye_again-fast", "eye_again", Le.eye, G) : null,
            lampAgainFast: w ? b("lamp_again-fast", "lamp_again", Le.lamp, L) : null,
          };
        },
        B = y(!1, !1);
      return {
        eye: k,
        lamp: x,
        eyeAgain: A,
        lampAgain: P,
        small: e ? B : y(!0, !1),
        compact: e ? B : y(!1, !0),
        full: B,
      };
    }),
    c = e ? On : On.filter((w) => w !== 5),
    d = (w) =>
      a((b) =>
        a((k) =>
          i(
            xe(
              k ? "sheets-fast" : "sheets",
              "sheets_tiled",
              et(s, null, k, !1, w, b, "sheets_tiled"),
              c,
            ),
          ),
        ),
      ),
    h = d(u),
    p = e ? () => h : a((w) => d({ ...u, ...at, clearDull: w })),
    m = a((w) =>
      a((b) =>
        i(
          xe(
            b ? "shade-ao" : "shade-no-ao",
            "shade",
            Is(s, null, b, n, !0, w),
            [0, 1, 7, 20, 21, 25, 26, 28, 29, 30, 33, 40, 41, 42, 2],
          ),
        ),
      ),
    ),
    g = Bt(s, "", n),
    v = (w, b) => i(xe(w, w, g, b));
  return {
    jobs: t,
    scene: f,
    sheets: h,
    thin: p,
    shade: m,
    planSheets: i(xe("plan-sheets", "plan_sheets", Pt, [42, 54])),
    planPaint: i(xe("plan-paint", "plan_paint", Pt, [42, 54])),
    ground: i(xe("ground-cast", "ground_cast", qi(s, o))),
    ao: i(xe("ao", "ao", zn(s, Le.ao, null, ["//G:"], l, "ao"))),
    aoFast: a((w) =>
      i(
        xe(
          "ao-fast",
          "ao_half",
          zn(
            s,
            Le.ao,
            null,
            ["//M:", "//G:"],
            { ...l, ...(w && !e ? Ln : {}), fastF32: !0 },
            "ao_half",
          ),
        ),
      ),
    ),
    march: v("fplan_march", [52, 54]),
    walk: v("fplan_walk", [49, 52, 54]),
    leaveEye: v("fleave_eye", [0, 21, 40, 41, 42, 49, 50, 52]),
    leaveLamp: v("fleave_lamp", [0, 21, 40, 41, 42, 49, 50, 52]),
    bin: v("fplan_bin", [52, 54]),
    groups: v("fplan_groups", [52, 54]),
    direct: v("fplan_direct", [49, 52, 54]),
  };
}
function Ca(s) {
  const e = Kt(s, !1),
    n = Kt(s, !0);
  return { single: e, wide: n, jobs: [...e.jobs, ...n.jobs] };
}
const Vt = /* @__PURE__ */ new Map();
function Os(s) {
  let e = Vt.get(s);
  return (e || Vt.set(s, (e = Ca(s))), e);
}
function Ua(s, { useGeoHi: e, opsReg64: n, hasClear: t }, i, a, r = !1) {
  const o = s.has_moving && s.marched > 0,
    l = s.has_moving && s.interp ? Rt(s.interp) : null,
    u = s.has_moving && s.interp ? Ui(s.interp, r) : null,
    f = s.compiled_groups && s.compiled_groups.length > 0 ? s.compiled_groups : null,
    c = f && (!l || f.length <= 32) && f.every((Y) => !En(Y)) ? f : null,
    d = c && (!s.hybrid || (l && s.hybrid.ids.length <= Ls)) ? c : null,
    h = d && s.hybrid ? Rt(s.hybrid, s.hybrid.ids) : null,
    p = h && s.hybrid?.moving && !En(s.hybrid.moving) ? s.hybrid.moving : null,
    m = d ? (h ? [...d, h] : d) : null,
    g = m ? Lt(m.map(Wn)) : null,
    v = g ? Ki(m.map(Wn)) : null,
    w = s.compiled_empty && !En(s.compiled_empty) ? s.compiled_empty : null,
    b = h ?? w,
    k =
      s.compiled_paint && (!u || s.compiled_paint.length <= 128e3) && !En(s.compiled_paint)
        ? s.compiled_paint
        : null,
    x = d ? d.reduce((Y, K) => Y + K.length, 0) : 0,
    A = !!(m && l && (m.length > 1 || x > 25e4)),
    P = A ? [l] : (m ?? (l ? [l] : [])),
    y = !A && d && b ? b : l,
    B = s.looks.some((Y) => Y[7] !== 0),
    I = s.has_moving && B ? (k ?? u) : null,
    F = o || !!s.clear_needs_formulas,
    M = Cs(s),
    G = F ? (M && (l || (!o && k)) ? (l ?? k) : !A && d && d.length === 1 && !h ? d[0] : l) : null,
    L = Ns(s),
    _ = !L && M && I !== null,
    S = !o || !!G,
    C = o && P.length > 0,
    $ = C && (A || !d),
    D = Os(i),
    q = e || !n ? D.wide : D.single,
    W = q.scene(C),
    { lean: U, small: te, seed: X, leanGlass: z, dull: E } = Ds(s, S),
    H = !te || a,
    Q = (z ? q.thin(E) : q.sheets)(_),
    Z = q.shade(I !== null),
    R = { geoHi: e, bounded: !1, opsReg64: n },
    T = (Y) => (e ? Y : Y.filter((K) => K !== 5)),
    N = (Y, K = !1) =>
      xe(
        K ? "sheets-override" : Y ? "sheets-fast" : "sheets",
        "sheets_tiled",
        et(i, G, Y, o, { ...R, useLod: !1 }, !1, "sheets_tiled"),
        T(On),
      ),
    V = L ? null : G ? N(!1, !0) : q.sheets(!1)(!1),
    ee = (Y) => (L && G ? N(Y) : Q(Y)),
    j = (Y) =>
      xe(
        Y ? "sheets-fast-paint" : "sheets-paint",
        "sheets_paint",
        et(i, I, Y, !1, { ...R, useLod: !1 }, !1, "sheets_paint"),
        T(On),
      ),
    O = s.looks.some((Y) => (Y[6] & 3) !== 0),
    oe = (Y) =>
      I === null
        ? null
        : xe(Y ? "shade-paint-ao" : "shade-paint-no-ao", "shade_paint", Is(i, I, Y, R, O), [
            0,
            1,
            7,
            20,
            21,
            25,
            26,
            28,
            29,
            30,
            33,
            40,
            42,
            ...T([2, 4, 5]),
          ]),
    ie = [W.eye, ee(!1), W.lamp(X), Z(!1), q.planSheets],
    se = I === null ? null : ie.length;
  I !== null && ie.push(oe(!1), q.planPaint);
  const _e = _ ? ie.length : null;
  _ && ie.push(j(!1));
  const ae = {
      ...(H ? (U ? W.compact : W.full) : W.small),
      sheetsFast: t ? ee(!0) : null,
      sheetsFastPaint: t && _ ? j(!0) : null,
    },
    ce = { ao: q.ao, aoFast: q.aoFast(U), shade: Z(!0), shadePaint: oe(!0) },
    re = q.ground,
    fe = C ? P.length : 0,
    me = C && y ? Lt(P.map(Wn)) : null,
    le = !!(me && v && !A),
    ue = ie.length;
  if (C && y) {
    const Y = mt(i, y, 0, R);
    (ie.push(
      W.eyeAgain,
      W.lampAgain,
      q.march,
      q.walk,
      q.leaveEye,
      q.leaveLamp,
      xe("fsettle", "fsettle", Y, T(Gs)),
      q.bin,
      q.groups,
      q.direct,
    ),
      ie.push(...rt(i, P, me, !le, R, T, "")));
  }
  return {
    jobs: ie,
    moving: ae,
    aoJobs: ce,
    groundJob: re,
    nGroups: fe,
    formulaBase: ue,
    paintAt: se,
    sheetsPaintAt: _e,
    sheetsOverrideJob: V,
    eyeLod: H,
    parked: C,
    settleText: y,
    deferCompiled: A,
    fastTexts: m,
    fastSettle: b,
    fastBins: g,
    directLut: v,
    initialBins: me,
    initialDirect: le,
    hybridCode: h,
    movingHybrid: p,
    baseSpec: R,
    withGeoHi: T,
    sheetsSupportsFormulas: S,
    usingInterp: $,
  };
}
const Gs = [0, 1, 4, 5, 7, 20, 21, 40, 41, 42, 49, 50, 52];
function rt(s, e, n, t, i, a, r, o = 0) {
  const l = [];
  if (
    (e.forEach((u, f) => {
      const c = o + f,
        d = mt(s, u, 0, i, n ? c : null);
      l.push(
        {
          label: `fmarch${r}-${c}`,
          entry: "fmarch",
          code: d,
          bindings: a([0, 2, 4, 5, 7, 20, 40, 41, 42, 49, 50, 52]),
        },
        {
          label: `fnormal${r}-${c}`,
          entry: "fnormal",
          code: d,
          bindings: a([0, 2, 4, 5, 7, 20, 21, 40, 41, 49, 50, 52]),
        },
      );
    }),
    n && t)
  ) {
    const u = a([4, 5, 7, 49, 50, 52]);
    for (const f of ["fbin_count", "fbin_scatter"])
      l.push({ label: `${f}${r}`, entry: f, code: Vi(s, n, f, i), bindings: u });
  }
  return l;
}
function qa(s, e) {
  const { parked: n, settleText: t, nGroups: i, formulaBase: a } = s;
  if (!n || !t) return null;
  const r = [],
    o = [];
  for (let u = 0; u < i; u++) (r.push(e[a + 10 + u * 2]), o.push(e[a + 11 + u * 2]));
  const l = a + 10 + i * 2;
  return {
    eyeAgain: e[a],
    lampAgain: e[a + 1],
    planMarch: e[a + 2],
    planWalk: e[a + 3],
    leaveEye: e[a + 4],
    leaveLamp: e[a + 5],
    settle: e[a + 6],
    planBin: e[a + 7],
    planGroups: e[a + 8],
    planDirect: e[a + 9],
    marches: r,
    bin: s.initialBins && !s.initialDirect ? [e[l], e[l + 1]] : null,
    directBin: s.initialDirect,
    normals: o,
  };
}
function Wa(s, e) {
  const {
    deferCompiled: n,
    fastTexts: t,
    fastSettle: i,
    settleText: a,
    fastBins: r,
    directLut: o,
    baseSpec: l,
    withGeoHi: u,
  } = s;
  return !n || !t
    ? null
    : [
        { label: "fsettle-fast", entry: "fsettle", code: mt(e, i ?? a, 0, l), bindings: u(Gs) },
        ...rt(e, t, r, !o, l, u, "-fast"),
        ...(s.movingHybrid ? rt(e, [s.movingHybrid], r, !1, l, u, "-moving", t.length - 1) : []),
      ];
}
function Ha(s, e, n) {
  const t = e.fastTexts.length;
  ((s.settle = n[0]),
    (s.marches = Array.from({ length: t }, (i, a) => n[1 + a * 2])),
    (s.normals = Array.from({ length: t }, (i, a) => n[2 + a * 2])),
    (s.bin = e.fastBins && !e.directLut ? [n[1 + 2 * t], n[2 + 2 * t]] : null),
    (s.directBin = !!e.directLut),
    e.movingHybrid &&
      n.at(-2) &&
      n.at(-1) &&
      (s.moving = {
        marches: [...s.marches.slice(0, -1), n.at(-2)],
        normals: [...s.normals.slice(0, -1), n.at(-1)],
      }));
}
function Ns(s) {
  return s.clear_has_formulas ?? !!s.clear_needs_formulas;
}
function Ds(s, e) {
  const n = s.instances.length,
    t = s.instances.reduce((o, l) => o + Number(l.clear), 0),
    i = Rn(n) <= Ln.treeStack && Xt(s, !1, e) <= Ln.brickDepth,
    a = t <= at.treeStack && Xt(s, !0, e) <= at.brickDepth,
    r =
      a &&
      s.instances.some((o) => {
        const l = s.looks[o.look];
        return o.clear && l[5] < 0.3 && l[7] === 0;
      });
  return { lean: i, small: n < 128, seed: n < 65535 && n - t >= 128, leanGlass: a, dull: r };
}
function Xt(s, e, n) {
  const t = /* @__PURE__ */ new Map();
  for (const a of s.moving_parts) t.set(a.body, a.bodies);
  let i = 1;
  for (const a of s.instances)
    if (!(!n && a.clear !== e))
      for (const r of [s.shown[a.body], ...(t.get(a.body) ?? [])])
        i = Math.max(i, s.bodies[r]?.depth ?? 8);
  return i;
}
function Cs(s) {
  return s.instances.some((e) => e.clear && (s.looks[e.look]?.[7] ?? 0) !== 0);
}
function Qt(s, e, n) {
  const t = s.looks.some((a) => (a[6] & 3) !== 0),
    i = s.looks.some((a) => a[7] !== 0);
  return [t, i, e, !!s.clear_needs_formulas, Ns(s), Cs(s), ...Object.values(Ds(s, n))].join();
}
const ja = 96;
function Yt(s, e, n) {
  let t = s.get(e);
  for (t ? s.delete(e) : (t = n()), s.set(e, t); s.size > ja;) s.delete(s.keys().next().value);
  return t;
}
class ot {
  constructor(e, n = /* @__PURE__ */ new Map()) {
    ((this.device = e), (this.modules = n));
  }
  base = /* @__PURE__ */ new Map();
  pipelines = /* @__PURE__ */ new Map();
  compiled = /* @__PURE__ */ new WeakSet();
  warmPaused = 0;
  warmWaiters = [];
  /** Pause speculative `warmBase` launches while a scene load or first picture is in flight. */
  pauseWarm() {
    this.warmPaused++;
  }
  /** Resume speculative `warmBase` launches once foreground scene compilation and first draw finish. */
  resumeWarm() {
    if (this.warmPaused > 0 && --this.warmPaused === 0)
      for (const e of this.warmWaiters.splice(0)) e();
  }
  waitUnpaused() {
    if (this.warmPaused !== 0) return new Promise((e) => this.warmWaiters.push(e));
  }
  /** A cache hit can still be compiling. Only a finished pipeline can skip the preview. */
  ready(e, n) {
    const t = `${e}\0${n}`,
      i = this.base.get(t) ?? this.pipelines.get(t);
    return !!i && this.compiled.has(i);
  }
  /** `code`'s shader module, made once while kept. */
  module(e, n) {
    return Yt(this.modules, n, () => this.device.createShaderModule({ label: e, code: n }));
  }
  /** Reserve the library outside the formula LRU. Start one job so a load can immediately
   * submit its first picture, then leave half the compile slots free for scene work. */
  async warmBase(e) {
    for (const { entry: i, code: a } of e) {
      const r = `${i}\0${a}`;
      this.base.has(r) ||
        (this.base.set(r, this.pipelines.get(r) ?? null), this.pipelines.delete(r));
    }
    let n = 0;
    const t = () => {
      const { label: i, entry: a, code: r } = e[n++];
      return this.compute(i, a, r).catch(() => {});
    };
    if (e.length) {
      if ((await this.waitUnpaused(), !this.base.size)) return;
      await t();
    }
    await Promise.all(
      Array.from({ length: vt / 2 }, async () => {
        for (
          ;
          this.base.size &&
          n < e.length &&
          (await this.waitUnpaused(), !(!this.base.size || n >= e.length));
        )
          await t();
      }),
    );
  }
  /** A compute pipeline, made once for its entry and code. */
  compute(e, n, t) {
    const i = `${n}\0${t}`,
      a = () => {
        const l = this.device.createComputePipelineAsync({
          label: e,
          layout: "auto",
          compute: { module: this.module(e, t), entryPoint: n },
        });
        return (
          l.then(
            () => this.compiled.add(l),
            () => {
              (this.base.get(i) === l && this.base.set(i, null),
                this.pipelines.get(i) === l && this.pipelines.delete(i));
            },
          ),
          l
        );
      },
      r = this.base.get(i);
    if (r === void 0) return Yt(this.pipelines, i, a);
    if (r) return r;
    const o = a();
    return (this.base.set(i, o), o);
  }
  clear() {
    (this.base.clear(), this.pipelines.clear(), this.modules.clear(), (this.warmPaused = 0));
    for (const e of this.warmWaiters.splice(0)) e();
  }
}
function Us(s, e, n) {
  if (
    !Number.isSafeInteger(e) ||
    e < 0 ||
    !Number.isSafeInteger(n) ||
    n > s.length ||
    e + 2 > n ||
    s[e] !== 254
  )
    return !1;
  const t = s[e + 1];
  if (e + 2 + t * 3 > n) return !1;
  const i = e + 2,
    a = new Int16Array(256).fill(-1, 0, t),
    r = new Int8Array(256).fill(-1, 0, t);
  for (let c = 0; c < t; c++) {
    const d = i + 3 * c,
      h = s[d],
      p = s[d + 1],
      m = s[d + 2];
    if (h === 3 || h === 4) {
      if (p >= c || m >= c) return !1;
      ((a[p] = c), (a[m] = c));
    } else if (h !== 2) {
      if (p >= c) return !1;
      a[p] = c;
    }
  }
  let o = 4294967295,
    l = 4294967295;
  const u = () => {
      if (o !== 0) {
        const c = o & -o;
        return ((o ^= c), 31 - Math.clz32(c));
      }
      if (l !== 0) {
        const c = l & -l;
        return ((l ^= c), 63 - Math.clz32(c));
      }
      return -1;
    },
    f = (c) => {
      c < 32 ? (o |= 1 << c) : (l |= 1 << (c - 32));
    };
  for (let c = 0; c < t; c++) {
    const d = i + 3 * c,
      h = s[d],
      p = s[d + 1],
      m = s[d + 2];
    let g,
      v,
      w = 0;
    if (h === 2) ((g = 0), (v = p));
    else {
      const k = r[p];
      if (k < 0) return !1;
      if (((v = k), h === 3 || h === 4)) {
        const x = r[m];
        if (x < 0) return !1;
        ((g = h === 3 ? 1 : 2),
          (w = x),
          a[p] === c && (f(k), (r[p] = -1)),
          a[m] === c && r[m] >= 0 && (f(x), (r[m] = -1)));
      } else ((g = 3), a[p] === c && (f(k), (r[p] = -1)));
    }
    let b = 0;
    if (c + 1 < t) {
      if (((b = u()), b < 0)) return !1;
      a[c] > c ? (r[c] = b) : f(b);
    }
    ((s[d] = (g << 6) | b), (s[d + 1] = v), (s[d + 2] = w));
  }
  return ((s[e] = 253), !0);
}
function qs(s, e, n, t) {
  for (const i of t) {
    const a = n + i - e;
    if (!Number.isSafeInteger(i) || i < 0 || a < 0 || a >= s.length) return !1;
    if (s[a] === 253) {
      if (a + 2 > s.length || a + 2 + s[a + 1] * 3 > s.length) return !1;
    } else if (!Us(s, a, s.length)) return !1;
  }
  return !0;
}
function Ka(s, e, n, t, i = []) {
  const a = { ok: !1, writes: [] },
    r = e * 4,
    o = n * 4,
    l = Math.min(s.byteLength, t);
  if (
    !Number.isSafeInteger(e) ||
    !Number.isSafeInteger(n) ||
    e < 0 ||
    n < e ||
    !Number.isSafeInteger(l) ||
    o > l
  )
    return a;
  const u = [];
  if (o > r + 4) {
    const f = new DataView(s.buffer, s.byteOffset + r, o - r),
      c = f.getUint32(0, !0);
    if (c !== 0) {
      if (c < 4 || (c & 3) !== 0 || c >= o - r) return a;
      const d = [];
      for (let h = 0; h < c >>> 2; h++) {
        const p = f.getUint32(h * 4, !0);
        if (p + 2 > o - r) return a;
        const m = s[r + p];
        if (m !== 255) {
          if (m === 253) {
            if (p + 2 + s[r + p + 1] * 3 > o - r) return a;
            continue;
          }
          if (m !== 254) return a;
          d.push(p);
        }
      }
      if (d.length > 0) {
        const h = new Uint8Array(s.subarray(r, o));
        for (const p of d) if (!Us(h, p, h.length)) return a;
        u.push({ at: r, bytes: h });
      }
    }
  }
  if (i.length > 0) {
    let f = l;
    for (const h of i) f = Math.min(f, r + h);
    const c = f - (f % 4);
    if (l % 4 !== 0 || c < o || c >= l) return a;
    const d = new Uint8Array(s.subarray(c, l));
    if (!qs(d, c, r, i)) return a;
    u.push({ at: c, bytes: d });
  }
  return { ok: !0, writes: u };
}
const Va = 33554432,
  Re = 1024,
  Ws = 1024,
  Gn = Re * Ws;
function Hs(s) {
  return Math.max(4, Math.min(Va, Math.floor(st(s) / 4)) & -4);
}
function $t(s, e) {
  const n = e / 4,
    t = Hs(s);
  return { geoSplit: n <= t ? n : t, limitWords: t };
}
function Jt(s, e) {
  return Math.max(16, Math.min(e, s + Math.min(s >>> 2, 8 * 1024 * 1024)) & -4);
}
function Xa(s, e) {
  const n = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    t = Math.max(1, s.limits.maxTextureArrayLayers ?? 256);
  if (!e) {
    const d = s.createTexture({
      label: "geo-hi-empty",
      size: [1, 1, Math.min(2, t)],
      format: "rgba32uint",
      usage: n,
    });
    return (
      s.queue.writeTexture(
        { texture: d },
        new Uint32Array(4),
        { bytesPerRow: 16, rowsPerImage: 1 },
        [1, 1, 1],
      ),
      d
    );
  }
  const i = e.length,
    a = Math.ceil(i / 4),
    r = Math.ceil(a / Gn);
  if (r > t)
    throw new Error(
      `Geometry overflow needs ${r} layers of 16 MiB, exceeding device maxTextureArrayLayers (${t})`,
    );
  const o = Math.min(Math.max(r, 2), t),
    l = r > 1 ? Ws : Math.ceil(a / Re),
    u = s.createTexture({ label: "geo-hi", size: [Re, l, o], format: "rgba32uint", usage: n }),
    f = Re * l * 4;
  let c = null;
  for (let d = 0; d < r; d++) {
    const h = d * Gn * 4,
      p = Math.min(h + f, i);
    let m;
    (p - h === f
      ? (m = e.subarray(h, p))
      : ((!c || c.length !== f) && (c = new Uint32Array(f)),
        c.fill(0),
        c.set(e.subarray(h, p), 0),
        (m = c)),
      s.queue.writeTexture(
        { texture: u, origin: [0, 0, d] },
        m.buffer,
        { offset: m.byteOffset, bytesPerRow: Re * 16, rowsPerImage: l },
        [Re, l, 1],
      ));
  }
  return u;
}
function Qa(s, e, n, t, i) {
  if (!i.length) return;
  const a = t + i.length;
  if (!Number.isSafeInteger(t) || t < 0 || a > n.length) throw new Error("Motion outside geometry");
  const r = (a + 3) >>> 2;
  for (let o = t >>> 2; o < r;) {
    const l = Math.floor(o / Gn),
      u = o - l * Gn,
      f = Math.floor(u / Re),
      c = u - f * Re,
      d = Math.min(o + (Re - c), r),
      h = d - o,
      p = new Uint32Array(h * 4);
    for (let m = 0; m < h * 4; m++) {
      const g = o * 4 + m;
      g < n.length && (p[m] = g >= t && g < a ? i[g - t] : n[g]);
    }
    (s.queue.writeTexture(
      { texture: e, origin: [c, f, l] },
      p,
      { bytesPerRow: h * 16, rowsPerImage: 1 },
      [h, 1, 1],
    ),
      (o = d));
  }
}
const Ya = `// Lightweight depth-tested 3D arrow overlay (mirrors viewport/src/viewer/arrows.wgsl).
// Drawn onto dispTex (rgba8unorm, sRGB-encoded) after display composite using a two-pass
// depth-prepass + equal-depth alpha-blend so overlapping arrows never double-blend, and
// occluded portions behind SDF geometry (gbuf) render faint (X-ray) for clear assembly guidance.

struct ArrowView {
  win: vec4f,     // xy: dispW, dispH; z: unused; w: near plane distance (mm)
  right: vec4f,   // xyz: camera right, w: aspect * lens_scale
  up: vec4f,      // xyz: camera up,    w: lens_scale
  fwd: vec4f,     // xyz: camera fwd,   w: unused
  seen: vec4f,    // xy: src jitter (px); zw: srcW, srcH
}

@group(0) @binding(0) var<uniform> view: ArrowView;
@group(0) @binding(1) var<storage, read> gbuf: array<u32>;

const UNFINISHED: u32 = 4u;
const SLACK: f32 = 1.002;
const FAINT: f32 = 0.28;

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) rel: vec3f,
  @location(1) n: vec3f,
  @location(2) color: vec3f,
}

@vertex
fn vs(
  @location(0) m: vec4f,     // xy: ring unit circle, z: ring kind 0..5
  @location(1) tail: vec4f,  // xyz: tail - eye (mm), w: length (mm)
  @location(2) dir: vec4f,   // xyz: unit axis, w: shaft radius (mm)
  @location(3) side: vec4f,  // xyz: unit perp, w: head length (mm)
  @location(4) color: vec4f, // xyz: sRGB color, w: head radius (mm)
) -> Out {
  let len = tail.w;
  let base = max(0.0, len - side.w);
  let cone = normalize(vec3f(m.xy * max(side.w, 1e-4), max(color.w, 1e-4)));
  var z = 0.0;
  var rad = dir.w;
  var n = vec3f(m.xy, 0.0);
  switch u32(m.z) {
    case 0u: {}
    case 1u: { z = base; }
    case 2u: { n = vec3f(0.0, 0.0, -1.0); }
    case 3u: { z = base; rad = color.w; n = vec3f(0.0, 0.0, -1.0); }
    case 4u: { z = base; rad = color.w; n = cone; }
    default: { z = len; rad = 0.0; n = cone; }
  }
  let across = cross(dir.xyz, side.xyz);
  let v = tail.xyz + side.xyz * (m.x * rad) + across * (m.y * rad) + dir.xyz * z;
  var o: Out;
  // Reversed-Z depth: near / z_cam in [0, 1] -> greater-equal depth compare.
  o.pos = vec4f(
    dot(v, view.right.xyz) / view.right.w,
    dot(v, view.up.xyz) / view.up.w,
    view.win.w,
    dot(v, view.fwd.xyz),
  );
  if view.win.z > 0.0 {
    // Reversed depth with a constant homogeneous divisor.
    o.pos = vec4f(o.pos.xy, view.win.z * view.win.z / (max(0.0, o.pos.w) + view.win.z), view.win.z);
  }
  o.rel = v;
  o.n = side.xyz * n.x + across * n.y + dir.xyz * n.z;
  o.color = color.xyz;
  return o;
}

@fragment
fn fs(o: Out) -> @location(0) vec4f {
  let src_size = view.seen.zw;
  let near = vec2i(floor(o.pos.xy * src_size / view.win.xy - 0.5 - view.seen.xy + 0.5));
  let max_p = vec2i(max(i32(src_size.x) - 1, 0), max(i32(src_size.y) - 1, 0));
  let p = clamp(near, vec2i(0), max_p);
  let i = u32(p.y) * u32(src_size.x) + u32(p.x);
  var behind = false;
  if (gbuf[8u * i + 6u] & UNFINISHED) == 0u && bitcast<i32>(gbuf[8u * i + 4u]) >= 0 {
    behind = select(length(o.rel), dot(o.rel, view.fwd.xyz), view.win.z > 0.0) > bitcast<f32>(gbuf[8u * i]) * SLACK;
  }
  let d = select(normalize(o.rel), view.fwd.xyz, view.win.z > 0.0);
  let n = normalize(o.n);
  let l = normalize(-d + 0.35 * view.up.xyz - 0.25 * view.right.xyz);
  let lit = max(dot(n, l), 0.0);
  let shine = pow(max(dot(n, normalize(l - d)), 0.0), 40.0);
  let sky = 0.5 + 0.5 * n.z;
  let col = min(o.color * (0.30 + 0.62 * lit + 0.08 * sky) + vec3f(0.16 * shine), vec3f(1.0));
  let alpha = select(1.0, FAINT, behind);
  return vec4f(col * alpha, alpha);
}
`,
  $a = 80,
  Zt = 64,
  Ja = 1e-3,
  un = 16,
  lt = un * 15;
function Za(s) {
  const e = [];
  for (const n of s) {
    if (
      !n.from.every(Number.isFinite) ||
      !n.to.every(Number.isFinite) ||
      (n.color && !n.color.every(Number.isFinite))
    )
      continue;
    const t = Math.hypot(n.to[0] - n.from[0], n.to[1] - n.from[1], n.to[2] - n.from[2]);
    !Number.isFinite(t) ||
      t <= 1e-4 ||
      e.push({
        from: [n.from[0], n.from[1], n.from[2]],
        to: [n.to[0], n.to[1], n.to[2]],
        color: n.color
          ? [
              Math.max(0, Math.min(1, n.color[0])),
              Math.max(0, Math.min(1, n.color[1])),
              Math.max(0, Math.min(1, n.color[2])),
            ]
          : void 0,
        radius: n.radius,
        headLength: n.headLength,
        headRadius: n.headRadius,
      });
  }
  return e;
}
function er() {
  const s = new Float32Array(lt * 4);
  let e = 0;
  const n = (t, i, a) => {
    ((s[e++] = t), (s[e++] = i), (s[e++] = a), (s[e++] = 0));
  };
  for (let t = 0; t < un; t++) {
    const i = (2 * Math.PI * t) / un,
      a = (2 * Math.PI * (t + 1)) / un,
      r = (2 * Math.PI * (t + 0.5)) / un,
      o = Math.cos(i),
      l = Math.sin(i),
      u = Math.cos(a),
      f = Math.sin(a),
      c = Math.cos(r),
      d = Math.sin(r);
    (n(o, l, 0),
      n(u, f, 0),
      n(o, l, 1),
      n(u, f, 0),
      n(u, f, 1),
      n(o, l, 1),
      n(0, 0, 2),
      n(u, f, 2),
      n(o, l, 2),
      n(0, 0, 3),
      n(u, f, 3),
      n(o, l, 3),
      n(o, l, 4),
      n(u, f, 4),
      n(c, d, 5));
  }
  return s;
}
class nr {
  constructor(e, n, t) {
    ((this.device = e),
      (this.cache = n),
      (this.retire = t),
      (this.layout = e.createBindGroupLayout({
        label: "arrows",
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: "uniform" },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.FRAGMENT,
            buffer: { type: "read-only-storage" },
          },
        ],
      })),
      (this.viewBuf = e.createBuffer({
        label: "arrow-view",
        size: $a,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })));
    const i = er();
    ((this.meshBuf = e.createBuffer({
      label: "arrow-mesh",
      size: i.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    })),
      e.queue.writeBuffer(this.meshBuf, 0, i));
  }
  /** The caller's arrows (`cleanArrows`), and those drawn: theirs and a sim overlay's vectors (`combine`). */
  explicit = [];
  all = [];
  pipes = null;
  loading = !1;
  destroyed = !1;
  layout;
  compLayout = null;
  compGroup = null;
  viewBuf;
  meshBuf;
  instBuf = null;
  instCap = 0;
  /** On the frame's `gbuf`: made again after it is (`unbind`). */
  group = null;
  depthTex = null;
  msaaTex = null;
  resolveTex = null;
  size = [0, 0];
  /** The arrows drawn: the caller's and `vectors`; their pipelines begun where there are any (`onReady` once made). */
  combine(e, n) {
    ((this.all = [...this.explicit, ...e]), this.all.length > 0 && this.ensurePipes(n));
  }
  /** The `gbuf` was made again: its bind group is, at the next draw. */
  unbind() {
    this.group = null;
  }
  /** The arrows' 4x MSAA depth, colour, and composite pipelines (arrows.wgsl), made with the first arrows shown. */
  ensurePipes(e) {
    if (this.pipes || this.loading || this.destroyed) return;
    this.loading = !0;
    const n = this.cache.module("arrows", Ya),
      t = this.cache.module(
        "arrows-comp",
        `@group(0) @binding(0) var arrow_tex: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let x = select(-1.0, 3.0, i == 1u);
  let y = select(-1.0, 3.0, i == 2u);
  return vec4f(x, y, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return textureLoad(arrow_tex, vec2i(pos.xy), 0);
}`,
      ),
      i = this.device.createPipelineLayout({ label: "arrows", bindGroupLayouts: [this.layout] }),
      a = this.device.createBindGroupLayout({
        label: "arrows-comp",
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        ],
      });
    this.compLayout = a;
    const r = this.device.createPipelineLayout({ label: "arrows-comp", bindGroupLayouts: [a] }),
      o = [
        {
          arrayStride: 16,
          stepMode: "vertex",
          attributes: [{ format: "float32x4", offset: 0, shaderLocation: 0 }],
        },
        {
          arrayStride: Zt,
          stepMode: "instance",
          attributes: [
            { format: "float32x4", offset: 0, shaderLocation: 1 },
            { format: "float32x4", offset: 16, shaderLocation: 2 },
            { format: "float32x4", offset: 32, shaderLocation: 3 },
            { format: "float32x4", offset: 48, shaderLocation: 4 },
          ],
        },
      ];
    Promise.all([
      this.device.createRenderPipelineAsync({
        label: "arrows-depth",
        layout: i,
        vertex: { module: n, entryPoint: "vs", buffers: o },
        fragment: {
          module: n,
          entryPoint: "fs",
          targets: [{ format: "rgba8unorm", writeMask: 0 }],
        },
        primitive: { topology: "triangle-list", cullMode: "back" },
        multisample: { count: 4 },
        depthStencil: { format: "depth32float", depthWriteEnabled: !0, depthCompare: "greater" },
      }),
      this.device.createRenderPipelineAsync({
        label: "arrows-color",
        layout: i,
        vertex: { module: n, entryPoint: "vs", buffers: o },
        fragment: { module: n, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] },
        primitive: { topology: "triangle-list", cullMode: "back" },
        multisample: { count: 4 },
        depthStencil: { format: "depth32float", depthWriteEnabled: !1, depthCompare: "equal" },
      }),
      this.device.createRenderPipelineAsync({
        label: "arrows-comp",
        layout: r,
        vertex: { module: t, entryPoint: "vs" },
        fragment: {
          module: t,
          entryPoint: "fs",
          targets: [
            {
              format: "rgba8unorm",
              blend: {
                color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
                alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
              },
            },
          ],
        },
        primitive: { topology: "triangle-list" },
      }),
    ])
      .then((l) => {
        ((this.loading = !1), !this.destroyed && ((this.pipes = l), this.all.length > 0 && e()));
      })
      .catch(() => {
        this.loading = !1;
      });
  }
  /** The arrows drawn into the first `tw` x `th` of `dispTex` (`dispTexSize` its texture's) from `v`, depth-tested against `gbuf`. */
  encode(e, n, t, i, a, r, o, l = 0) {
    const {
        eye: u,
        r: f,
        u: c,
        f0: d,
        lensScale: h,
        aspect: p,
        srcW: m,
        srcH: g,
        jx: v,
        jy: w,
      } = o,
      b = this.all.length;
    if (b === 0 || !this.pipes) return;
    const [k, x] = t;
    ((!this.depthTex ||
      !this.msaaTex ||
      !this.resolveTex ||
      this.size[0] !== k ||
      this.size[1] !== x) &&
      (this.retire(this.depthTex),
      this.retire(this.msaaTex),
      this.retire(this.resolveTex),
      (this.depthTex = this.device.createTexture({
        label: "arrow-depth",
        size: [k, x, 1],
        sampleCount: 4,
        format: "depth32float",
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      })),
      (this.msaaTex = this.device.createTexture({
        label: "arrow-msaa",
        size: [k, x, 1],
        sampleCount: 4,
        format: "rgba8unorm",
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      })),
      (this.resolveTex = this.device.createTexture({
        label: "arrow-resolve",
        size: [k, x, 1],
        format: "rgba8unorm",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })),
      (this.compGroup = null),
      (this.size = [k, x])),
      !this.compGroup &&
        this.compLayout &&
        this.resolveTex &&
        (this.compGroup = this.device.createBindGroup({
          label: "arrows-comp",
          layout: this.compLayout,
          entries: [{ binding: 0, resource: this.resolveTex.createView() }],
        })),
      this.group ||
        (this.group = this.device.createBindGroup({
          label: "arrows",
          layout: this.layout,
          entries: [
            { binding: 0, resource: { buffer: this.viewBuf } },
            { binding: 1, resource: { buffer: i } },
          ],
        })));
    const A = b * Zt;
    (!this.instBuf || A > this.instCap) &&
      ((this.instCap = Math.max(A * 2, 1024)),
      this.retire(this.instBuf),
      (this.instBuf = this.device.createBuffer({
        label: "arrow-insts",
        size: this.instCap,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      })));
    let P = 0;
    for (const F of this.all) {
      const M = Math.hypot(F.to[0] - F.from[0], F.to[1] - F.from[1], F.to[2] - F.from[2]);
      M > P && (P = M);
    }
    const y = new Float32Array(b * 16);
    for (let F = 0; F < b; F++) {
      const M = this.all[F],
        G = M.to[0] - M.from[0],
        L = M.to[1] - M.from[1],
        _ = M.to[2] - M.from[2],
        S = Math.hypot(G, L, _),
        C = G / S,
        $ = L / S,
        D = _ / S,
        q = Math.min(0.25 * S, Math.max(0.01 * P, Math.min(0.022 * P, 0.035 * S))),
        W = M.radius !== void 0 && Number.isFinite(M.radius) && M.radius > 0 ? M.radius : q,
        U =
          M.headLength !== void 0 && Number.isFinite(M.headLength) && M.headLength > 0
            ? Math.min(M.headLength, S * 0.9)
            : Math.min(4.5 * W, 0.5 * S),
        te =
          M.headRadius !== void 0 && Number.isFinite(M.headRadius) && M.headRadius > 0
            ? M.headRadius
            : 2.2 * W,
        X = Math.abs(C),
        z = Math.abs($),
        E = Math.abs(D);
      let H = 0,
        Q = 0,
        Z = 0;
      X <= z && X <= E ? (H = 1) : z <= E ? (Q = 1) : (Z = 1);
      const R = $ * Z - D * Q,
        T = D * H - C * Z,
        N = C * Q - $ * H,
        V = Math.hypot(R, T, N) || 1,
        ee = M.color ?? [1, 0.55, 0.12],
        j = F * 16;
      ((y[j + 0] = M.from[0] - u[0]),
        (y[j + 1] = M.from[1] - u[1]),
        (y[j + 2] = M.from[2] - u[2]),
        (y[j + 3] = S),
        (y[j + 4] = C),
        (y[j + 5] = $),
        (y[j + 6] = D),
        (y[j + 7] = W),
        (y[j + 8] = R / V),
        (y[j + 9] = T / V),
        (y[j + 10] = N / V),
        (y[j + 11] = U),
        (y[j + 12] = ee[0]),
        (y[j + 13] = ee[1]),
        (y[j + 14] = ee[2]),
        (y[j + 15] = te));
    }
    this.device.queue.writeBuffer(this.instBuf, 0, y);
    const B = new Float32Array(20);
    (B.set([a, r, l, Ja], 0),
      B.set([f[0], f[1], f[2], p * h], 4),
      B.set([c[0], c[1], c[2], h], 8),
      B.set([d[0], d[1], d[2], 0], 12),
      B.set([v, w, m, g], 16),
      this.device.queue.writeBuffer(this.viewBuf, 0, B));
    const I = e.beginRenderPass({
      label: "arrows",
      colorAttachments: [
        {
          view: this.msaaTex.createView(),
          resolveTarget: this.resolveTex.createView(),
          loadOp: "clear",
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          storeOp: "discard",
        },
      ],
      depthStencilAttachment: {
        view: this.depthTex.createView(),
        depthLoadOp: "clear",
        depthStoreOp: "discard",
        depthClearValue: 0,
      },
    });
    if (
      (I.setViewport(0, 0, a, r, 0, 1),
      I.setScissorRect(0, 0, a, r),
      I.setBindGroup(0, this.group),
      I.setVertexBuffer(0, this.meshBuf),
      I.setVertexBuffer(1, this.instBuf),
      I.setPipeline(this.pipes[0]),
      I.draw(lt, b),
      I.setPipeline(this.pipes[1]),
      I.draw(lt, b),
      I.end(),
      this.compGroup)
    ) {
      const F = e.beginRenderPass({
        label: "arrows-comp",
        colorAttachments: [
          {
            view: n.createView(),
            loadOp: "load",
            storeOp: "store",
          },
        ],
      });
      (F.setViewport(0, 0, a, r, 0, 1),
        F.setScissorRect(0, 0, a, r),
        F.setPipeline(this.pipes[2]),
        F.setBindGroup(0, this.compGroup),
        F.draw(3),
        F.end());
    }
  }
  destroy() {
    ((this.destroyed = !0),
      this.viewBuf.destroy(),
      this.meshBuf.destroy(),
      this.instBuf?.destroy(),
      this.depthTex?.destroy(),
      this.msaaTex?.destroy(),
      this.resolveTex?.destroy());
  }
}
const ve = {
  iso: [-55, 30],
  front: [-90, 0],
  back: [90, 0],
  left: [180, 0],
  right: [0, 0],
  top: [-90, 88.8],
  bottom: [-90, -88.8],
};
function jn(s) {
  switch (s) {
    case 2:
      return { kind: "fit" };
    case 3:
      return { kind: "view", yaw: ve.top[0], pitch: ve.top[1] };
    case 4:
      return { kind: "view", yaw: ve.left[0], pitch: ve.left[1] };
    case 5:
      return { kind: "view", yaw: ve.right[0], pitch: ve.right[1] };
    case 6:
      return { kind: "view", yaw: ve.front[0], pitch: ve.front[1] };
    case 7:
      return { kind: "view", yaw: ve.bottom[0], pitch: ve.bottom[1] };
    case 8:
      return { kind: "view", yaw: ve.back[0], pitch: ve.back[1] };
    case 11:
    case 12:
      return { kind: "view", yaw: ve.iso[0], pitch: ve.iso[1] };
    case 27:
      return { kind: "lockRotation" };
    default:
      return null;
  }
}
const Ce = {
  zoom: 4,
  turn: 7,
  power: 1.5,
  dead: 0.05,
  maxDt: 0.05,
};
function tr(s, e) {
  const n = [!0, !0, !0, e, !1, e],
    t = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 6; i++) {
    if (!n[i]) continue;
    const a = s[i] ?? 0,
      r = Math.min(1, Math.max(0, (Math.abs(a) - Ce.dead) / (1 - Ce.dead)));
    t[i] = r > 0 ? Math.pow(r, Ce.power) * Math.sign(a) : 0;
  }
  return t;
}
const js = 9583,
  Ks = 1133,
  sr = /* @__PURE__ */ new Set([50768, 50769, 50772, 50774, 50775, 50778, 50788, 50789, 50793]),
  ir = /* @__PURE__ */ new Set([
    50691, 50693, 50694, 50721, 50723, 50725, 50726, 50727, 50728, 50729, 50731, 50752,
  ]),
  Vs = /3dconnexion|spacemouse|spacenavigator|spacepilot|spaceexplorer|spacetraveler/i,
  Xs = /cadmouse/i;
function Kn(s) {
  const e = s.name ?? s.productName;
  return (e && Xs.test(e)) ||
    !(s.vendorId === js
      ? s.productId === void 0 || !sr.has(s.productId)
      : s.vendorId === Ks &&
        ((s.productId !== void 0 && ir.has(s.productId)) || !!(e && Vs.test(e))))
    ? !1
    : s.collections && s.collections.length > 0
      ? s.collections.some((t) => t.usagePage === 1 && t.usage === 8)
      : !0;
}
const ar = [
  { vendorId: js, usagePage: 1, usage: 8 },
  { vendorId: Ks, usagePage: 1, usage: 8 },
];
function Mn() {
  return (typeof navigator < "u" ? navigator : null)?.hid ?? null;
}
function ge(s) {
  return Number.isFinite(s) ? Math.max(-1, Math.min(1, s)) : 0;
}
class rr {
  hidDevices = /* @__PURE__ */ new Map();
  hidAxes = [0, 0, 0, 0, 0, 0];
  hidButtonsPrev = 0;
  externalActive = !1;
  externalAxes = [0, 0, 0, 0, 0, 0];
  gpButtonsPrev = [];
  queuedActions = [];
  onConnect = null;
  onDisconnect = null;
  onWake;
  /** Destroyed: a device or listener an await brings back after it is let go, not taken. */
  destroyed = !1;
  // Blur zeroes only browser-sourced axes. Native focus gating belongs to the desktop main process,
  // which counts the app's pop-out windows as focused (this realm's window blurs when one takes
  // focus) and sends neutral axes itself on real app blur. Native ownership is never dropped here.
  handleWindowBlur = () => {
    this.hidAxes = [0, 0, 0, 0, 0, 0];
  };
  handleVisibilityChange = () => {
    typeof document < "u" && document.hidden && this.zeroAllAxes();
  };
  constructor(e) {
    ((this.onWake = e ?? null),
      typeof window < "u" && window.addEventListener("blur", this.handleWindowBlur),
      typeof document < "u" &&
        document.addEventListener("visibilitychange", this.handleVisibilityChange),
      this.autoReconnectHid());
  }
  /** Whether WebHID is available in this browser (Chrome/Edge/Arc/Brave/Electron). */
  static get hidSupported() {
    return Mn() !== null;
  }
  /** Whether a SpaceMouse is currently connected via either the native desktop bridge or WebHID. */
  get connected() {
    return this.externalActive || this.hidDevices.size > 0;
  }
  /** Whether the native desktop bridge is currently active (muting WebHID & Gamepad polling). */
  get nativeActive() {
    return this.externalActive;
  }
  /**
   * Enable or disable the authoritative native desktop bridge source.
   * When active, WebHID and Gamepad API inputs are ignored so motion is never double-applied.
   * The desktop host keeps this on across window blur while its native helper lives, so a
   * backgrounded window never falls back to browser HID input.
   */
  setExternalActive(e) {
    this.externalActive !== e &&
      ((this.externalActive = e),
      e
        ? ((this.hidAxes = [0, 0, 0, 0, 0, 0]),
          (this.hidButtonsPrev = 0),
          (this.gpButtonsPrev.length = 0))
        : (this.externalAxes = [0, 0, 0, 0, 0, 0]),
      this.onWake?.());
  }
  /** Inject a 6-DOF frame and 1-based button presses from the native desktop SpaceMouse bridge. */
  pushExternalInput(e, n = []) {
    this.externalActive = !0;
    for (let t = 0; t < 6; t++) this.externalAxes[t] = ge(e[t] ?? 0);
    for (const t of n) {
      const i = jn(t);
      i && this.queuedActions.push(i);
    }
    this.onWake?.();
  }
  /** Zero held axes immediately (e.g. on window blur or tab hide so a held cap never drifts). */
  zeroAllAxes() {
    ((this.hidAxes = [0, 0, 0, 0, 0, 0]), (this.externalAxes = [0, 0, 0, 0, 0, 0]));
  }
  /** Prompt the user (one-time browser picker) to pair a 3Dconnexion SpaceMouse via WebHID. */
  async connect() {
    if (this.externalActive) return !0;
    const e = Mn();
    if (!e) return !1;
    try {
      const n = await e.requestDevice({ filters: ar });
      let t = !1;
      for (const i of n) Kn(i) && (await this.attachHid(i)) && (t = !0);
      return t;
    } catch {
      return !1;
    }
  }
  async autoReconnectHid() {
    const e = Mn();
    if (e)
      try {
        const n = await e.getDevices();
        if (this.destroyed) return;
        for (const t of n) Kn(t) && (await this.attachHid(t));
        if (
          ((this.onConnect = (t) => {
            Kn(t.device) && this.attachHid(t.device);
          }),
          (this.onDisconnect = (t) => {
            const i = this.hidDevices.get(t.device);
            i &&
              (t.device.removeEventListener("inputreport", i),
              this.hidDevices.delete(t.device),
              this.hidDevices.size === 0 &&
                ((this.hidAxes = [0, 0, 0, 0, 0, 0]), (this.hidButtonsPrev = 0)));
          }),
          this.destroyed)
        )
          return;
        (e.addEventListener?.("connect", this.onConnect),
          e.addEventListener?.("disconnect", this.onDisconnect));
      } catch {}
  }
  async attachHid(e) {
    if (this.hidDevices.has(e)) return !0;
    if (this.destroyed) return !1;
    try {
      e.opened || (await e.open());
    } catch {
      return !1;
    }
    if (this.destroyed) return (e.close().catch(() => {}), !1);
    if (this.hidDevices.has(e)) return !0;
    const n = (t) => this.handleHidReport(t.reportId, t.data);
    return (e.addEventListener("inputreport", n), this.hidDevices.set(e, n), !0);
  }
  handleHidReport(e, n) {
    if (this.externalActive) return;
    const t = 1 / 350;
    if (e === 1)
      (n.byteLength >= 12
        ? ((this.hidAxes[0] = ge(n.getInt16(0, !0) * t)),
          (this.hidAxes[1] = ge(n.getInt16(2, !0) * t)),
          (this.hidAxes[2] = ge(n.getInt16(4, !0) * t)),
          (this.hidAxes[3] = ge(n.getInt16(6, !0) * t)),
          (this.hidAxes[4] = ge(n.getInt16(8, !0) * t)),
          (this.hidAxes[5] = ge(n.getInt16(10, !0) * t)))
        : n.byteLength >= 6 &&
          ((this.hidAxes[0] = ge(n.getInt16(0, !0) * t)),
          (this.hidAxes[1] = ge(n.getInt16(2, !0) * t)),
          (this.hidAxes[2] = ge(n.getInt16(4, !0) * t))),
        this.onWake?.());
    else if (e === 2 && n.byteLength >= 6)
      ((this.hidAxes[3] = ge(n.getInt16(0, !0) * t)),
        (this.hidAxes[4] = ge(n.getInt16(2, !0) * t)),
        (this.hidAxes[5] = ge(n.getInt16(4, !0) * t)),
        this.onWake?.());
    else if (e === 3 && n.byteLength >= 1) {
      let i = 0;
      const a = Math.min(n.byteLength, 4);
      for (let o = 0; o < a; o++) i |= n.getUint8(o) << (o * 8);
      const r = i & ~this.hidButtonsPrev;
      if (((this.hidButtonsPrev = i), r !== 0)) {
        for (let o = 0; o < 32; o++)
          if ((r & (1 << o)) !== 0) {
            const l = jn(o + 1);
            l && this.queuedActions.push(l);
          }
        this.onWake?.();
      }
    }
  }
  /** Poll current 6-DOF axes and drain any button actions pressed since last frame. */
  poll() {
    const e = this.queuedActions.length > 0 ? this.queuedActions.splice(0) : [];
    if (this.externalActive) return { axes: [...this.externalAxes], actions: e };
    if (this.hidDevices.size > 0) return { axes: [...this.hidAxes], actions: e };
    const n = typeof navigator < "u" && navigator.getGamepads ? navigator.getGamepads() : [];
    for (const t of n) {
      if (!t || !t.connected || t.axes.length < 6 || !Vs.test(t.id) || Xs.test(t.id)) continue;
      const i = [
        ge(t.axes[0] ?? 0),
        ge(t.axes[1] ?? 0),
        ge(t.axes[2] ?? 0),
        ge(t.axes[3] ?? 0),
        ge(t.axes[4] ?? 0),
        ge(t.axes[5] ?? 0),
      ];
      for (let a = 0; a < t.buttons.length; a++) {
        const r = t.buttons[a]?.pressed ?? !1,
          o = this.gpButtonsPrev[a] ?? !1;
        if (((this.gpButtonsPrev[a] = r), r && !o)) {
          const l = jn(a + 1);
          l && e.push(l);
        }
      }
      return { axes: i, actions: e };
    }
    return (
      this.gpButtonsPrev.length > 0 && (this.gpButtonsPrev.length = 0),
      { axes: [0, 0, 0, 0, 0, 0], actions: e }
    );
  }
  destroy() {
    ((this.destroyed = !0),
      typeof window < "u" && window.removeEventListener("blur", this.handleWindowBlur),
      typeof document < "u" &&
        document.removeEventListener("visibilitychange", this.handleVisibilityChange));
    const e = Mn();
    e &&
      (this.onConnect &&
        (e.removeEventListener?.("connect", this.onConnect), (this.onConnect = null)),
      this.onDisconnect &&
        (e.removeEventListener?.("disconnect", this.onDisconnect), (this.onDisconnect = null)));
    for (const [n, t] of this.hidDevices)
      (n.removeEventListener("inputreport", t), n.close().catch(() => {}));
    (this.hidDevices.clear(), (this.externalActive = !1), this.zeroAllAxes());
  }
}
const Xe = 1.324717957244746,
  Qs = 1 / Xe,
  Ys = 1 / (Xe * Xe),
  es = [
    [-0.25, -0.25],
    [0.25, 0.25],
    [0.25, -0.25],
    [-0.25, 0.25],
  ],
  or = 64,
  ns = 0.44;
function lr(s) {
  const e = s & 3,
    n = ((s >> 2) + e * 17) % or,
    t = (((0.5 + n * Qs) % 1) - 0.5) * ns,
    i = (((0.5 + n * Ys) % 1) - 0.5) * ns;
  return [es[e][0] + t, es[e][1] + i];
}
function ur(s) {
  if (s <= 1) return [0, 0];
  const e = s - 1;
  return [((e * Qs) % 1) - 0.5, ((e * Ys) % 1) - 0.5];
}
function fr(s, e, n = 0.052) {
  if (e <= 1) return s;
  const t = e - 1,
    i = (t / Xe) % 1,
    a = (t / (Xe * Xe)) % 1,
    r = Math.min(1, t / 6),
    o = Math.sqrt(i) * Math.tan(n * r),
    l = 2 * Math.PI * a,
    u = Math.abs(s[2]) > 0.99 ? [1, 0, 0] : [0, 0, 1],
    f = u[1] * s[2] - u[2] * s[1],
    c = u[2] * s[0] - u[0] * s[2],
    d = u[0] * s[1] - u[1] * s[0],
    h = Math.hypot(f, c, d),
    p = [f / h, c / h, d / h],
    m = [s[1] * p[2] - s[2] * p[1], s[2] * p[0] - s[0] * p[2], s[0] * p[1] - s[1] * p[0]],
    g = s[0] + o * (Math.cos(l) * p[0] + Math.sin(l) * m[0]),
    v = s[1] + o * (Math.cos(l) * p[1] + Math.sin(l) * m[1]),
    w = s[2] + o * (Math.cos(l) * p[2] + Math.sin(l) * m[2]),
    b = Math.hypot(g, v, w);
  return [g / b, v / b, w / b];
}
const ts = {
  low: "performance",
  light: "performance",
  medium: "standard",
  high: "standard",
  balanced: "standard",
  ultra: "studio",
};
function $s(s) {
  return s === "auto" || s === "performance" || s === "standard" || s === "studio"
    ? s
    : Object.prototype.hasOwnProperty.call(ts, s)
      ? ts[s]
      : null;
}
function no(s) {
  return (typeof s == "string" ? $s(s) : null) ?? "auto";
}
const Qe = {
    performance: {
      rounds: [1, 2],
      lampRounds: [0, 0],
      floor: 0.4,
      emergencyFloor: 0.3,
      emergencyMs: 30,
      fitMs: 14.8,
      slowMs: 15.5,
      displayPixels: 2304e3,
      rcas: 0.65,
      shadows: !1,
      fullResShadows: !1,
      oneLayerGlass: !0,
      ao: !1,
    },
    // (Motion resolved to 4K's pixels, the moving scale fitted to the GPU's headroom from as low as
    // 0.45: one quality for a mid-range GPU and a strong one alike.)
    standard: {
      rounds: [2, 3],
      lampRounds: [2, 4],
      floor: 0.5,
      emergencyFloor: 0.45,
      emergencyMs: 30,
      fitMs: 14.8,
      slowMs: 15.5,
      displayPixels: 8294400,
      rcas: 0.45,
      shadows: !0,
      fullResShadows: !1,
      oneLayerGlass: !1,
      ao: !1,
    },
    studio: {
      rounds: [2, 4],
      lampRounds: [4, he],
      floor: 0.65,
      emergencyFloor: 0.65,
      emergencyMs: 1 / 0,
      fitMs: 18,
      slowMs: 20.5,
      displayPixels: 8294400,
      rcas: 0.45,
      shadows: !0,
      fullResShadows: !0,
      oneLayerGlass: !1,
      ao: !0,
    },
  },
  Js = "performance",
  Zs = { ms: 22, floor: 0.2 },
  cr = 0.5,
  hr = {
    performance: { to: "standard", scale: 0.85, ms: 11.5 },
    standard: { to: "studio", scale: 0.95, ms: 10 },
  },
  dr = {
    studio: { to: "standard", scale: 0.75, ms: 18 },
    standard: { to: "performance", scale: 0.55, ms: 18 },
  },
  pr = 20,
  ss = 6,
  is = 120;
class ei {
  up = 0;
  down = 0;
  hold = 0;
  /** (At `performance`: moving frames in a row at its floor and still slow; and whether it is drawn below it.) */
  survive = 0;
  survival = !1;
  /** A new quality drawn: its moves counted afresh (a move down's hold kept). */
  restart() {
    ((this.up = this.down = this.survive = 0), (this.survival = !1));
  }
  /** One moving frame's say, at `tier`, by the scale `s` and smoothed time `ms` it left: the quality to move to, if any. */
  judge(e, n, t) {
    this.hold > 0 && this.hold--;
    const i = hr[e],
      a = dr[e];
    return (
      (this.up = i && this.hold === 0 && n >= i.scale - 1e-6 && t < i.ms ? this.up + 1 : 0),
      (this.down = a && n <= a.scale + 1e-6 && t > a.ms ? this.down + 1 : 0),
      e === "performance" &&
        (this.survival
          ? n >= cr - 1e-6 && (this.survival = !1)
          : ((this.survive = n <= Qe.performance.floor + 1e-6 && t > Zs.ms ? this.survive + 1 : 0),
            this.survive >= ss &&
              ((this.survival = !0), (this.survive = this.up = 0), (this.hold = is)))),
      a && this.down >= ss ? ((this.hold = is), a.to) : i && this.up >= pr ? i.to : null
    );
  }
}
const mr = 3.5,
  gr = 1.2,
  Oe = 0.05,
  _r = 60;
function vr(s, e, n, t, i, a) {
  const r = i ? gr : mr,
    o = n > Math.max(s.slowMs * 1.4, 2.5 * e.smoothMs),
    l = o && !e.spikeHeld,
    u = l ? Math.min(n, _r) : n,
    f = Math.min(r, u * 0.4),
    c = Math.max(0.5, u - f),
    d = f + c * (e.scale / t) ** 2,
    h = !l && d > s.slowMs * 1.4 ? 0.55 : 0.3;
  let p = e.smoothMs * (1 - h) + d * h;
  if (l) return { scale: e.scale, smoothMs: p, spikeHeld: o, judged: !1 };
  const m = e.scale,
    g = Math.min(r, p * 0.4),
    v = Math.max(0.5, p - g),
    w = (x) => g + v * ((m + x * Oe) / m) ** 2;
  let b = m;
  if (p > s.slowMs) {
    const x = Math.max(0.5, s.fitMs - g);
    ((b = Math.min(m - Oe, m * Math.sqrt(x / v))), (b = Math.floor(b / Oe + 1e-6) * Oe));
  } else w(2) < s.fitMs * 0.75 ? (b = m + 2 * Oe) : w(1) < s.fitMs * 0.92 && (b = m + Oe);
  const k = a ? Zs.floor : p > s.emergencyMs ? s.emergencyFloor : s.floor;
  return (
    (b = Math.min(1, Math.max(k, Math.round(b / Oe) / (1 / Oe)))),
    b !== m && (p = g + v * (b / m) ** 2),
    { scale: b, smoothMs: p, spikeHeld: o, judged: !0 }
  );
}
function br(s, e, n, t, i) {
  const a = Math.min(Math.max(1, e) / Math.max(t, 1), Math.max(1, n) / Math.max(i, 1));
  return a <= 1.001 ? 0 : s.rcas * Math.min(1, (a - 1) / 0.5);
}
const wr = `// The floor's ambient shade, from the slabs over it (lit/ground.wgsl
// \`ground_cast\`: the lowest and highest solid surface over each texel of the
// floor's map, as heights in the map's \`half\`s, so a texel's side is 2 / n).
// A place on the floor loses the studio's light from every way a slab stands
// in: along each of DIRS ways round it, each slab met is seen from its
// underside to its top, as sines squared of their heights above the horizon,
// between which lies the share of that way's light it keeps off level ground
// (a disc of radius r hung at height h over a place keeps r^2 / (r^2 + h^2)
// of it off: this, to the letter). The shares of the slabs along a way are
// put together as 32 bits, one a thirty-second of the way's light: an arm
// overhead and a foot on the floor keep off their own two shares, not all
// that lies between them. A slab is taken as solid from its underside to
// its top, which a part mostly is.
// No rays: the same map for the same model. A place is taken as no nearer a
// slab than a texel, and the map is smoothed over its neighbours after
// (\`ground_smooth\`): the shade is soft even where a rail lies a millimetre
// over the floor, where the truth is a line finer than the map's texels.

@group(0) @binding(1) var slab: texture_2d<f32>;
@group(0) @binding(2) var shade_out: texture_storage_2d<rgba16float, write>;

const DIRS: u32 = 32u;
const STEPS: u32 = 12u;
// A slab's low side at or past this: nothing over the texel (lit/ground.wgsl \`GROUND_NONE\`).
const NONE: f32 = 500.0;

// The bits of a way's 32 that a slab from \`low\` to \`top\` (heights) at a
// distance whose square is \`d2\` stands in. \`turn\`: where in a bit its
// edges fall, the way's own, so the ways together round no one way.
fn stands_in(low: f32, top: f32, d2: f32, turn: f32) -> u32 {
  let a = u32(clamp(32.0 * low * low / (low * low + d2) + turn, 0.0, 32.0));
  let b = u32(clamp(32.0 * top * top / (top * top + d2) + turn, 0.0, 32.0));
  if b <= a {
    return 0u;
  }
  return (0xffffffffu >> (32u - (b - a))) << a;
}

@compute @workgroup_size(8, 8)
fn ground_gather(@builtin(global_invocation_id) id: vec3u) {
  let n = vec2i(textureDimensions(slab));
  if i32(id.x) >= n.x || i32(id.y) >= n.y {
    return;
  }
  let c = vec2f(id.xy) + 0.5;
  let texel = 2.0 / f32(n.x);
  let own = textureLoad(slab, vec2i(id.xy), 0);
  // (The ways turned a little from texel to texel, interleaved gradient
  // noise: no spokes from a thin post, and \`ground_smooth\` smooths it.)
  let turn = fract(52.9829189 * fract(0.06711056 * c.x + 0.00583715 * c.y));
  var sum = 0u;
  for (var k = 0u; k < DIRS; k++) {
    let a = (f32(k) + turn) * (6.2831853 / f32(DIRS));
    let dir = vec2f(cos(a), sin(a));
    // Outside on either axis and stepping farther out: every tap is empty.
    if any(dir * own.zw > vec2f(0.0)) {
      continue;
    }
    let edge = fract(turn + f32(k) * 0.754877666);
    var bits = 0u;
    // (What is over the place itself, as if a texel off.)
    if own.x < NONE {
      bits = stands_in(own.x, own.y, texel * texel, edge);
    }
    // (Half as far again each step, begun at a distance of the way's own.)
    var d = 0.75 * pow(1.5, fract(f32(k) * 0.618034));
    for (var s = 0u; s < STEPS; s++) {
      let q = vec2i(floor(c + dir * d));
      if any(q < vec2i(0)) || any(q >= n) {
        break;
      }
      let sl = textureLoad(slab, q, 0).rg;
      if sl.x < NONE {
        bits |= stands_in(sl.x, sl.y, (d * d + 1.0) * texel * texel, edge);
      }
      d *= 1.5;
    }
    sum += countOneBits(bits);
  }
  textureStore(shade_out, vec2i(id.xy), vec4f(f32(sum) / f32(32u * DIRS), 0.0, 0.0, 1.0));
}

// The shade smoothed over five texels by five (1 4 6 4 1 each way), from the
// gather's texture (bound as \`slab\`) to the one the shade reads: the turned
// ways' grain gone, and a line a texel wide a soft one.
@compute @workgroup_size(8, 8)
fn ground_smooth(@builtin(global_invocation_id) id: vec3u) {
  let n = vec2i(textureDimensions(slab));
  if i32(id.x) >= n.x || i32(id.y) >= n.y {
    return;
  }
  var sum = 0.0;
  for (var j = -2; j <= 2; j++) {
    let wj = select(select(1.0, 4.0, abs(j) == 1), 6.0, j == 0);
    for (var i = -2; i <= 2; i++) {
      let wi = select(select(1.0, 4.0, abs(i) == 1), 6.0, i == 0);
      let q = clamp(vec2i(id.xy) + vec2i(i, j), vec2i(0), n - vec2i(1));
      sum += wi * wj * textureLoad(slab, q, 0).r;
    }
  }
  textureStore(shade_out, vec2i(id.xy), vec4f(sum / 256.0, 0.0, 0.0, 1.0));
}
`,
  on = 256;
class yr {
  constructor(e) {
    this.device = e;
    const n = (r) =>
      e.createTexture({
        label: r,
        size: [on, on],
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
    ((this.mapTex = n("ground-map")),
      (this.roughTex = n("ground-rough")),
      (this.mapView = this.mapTex.createView()));
    const t = this.roughTex.createView();
    ((this.placeBuf = e.createBuffer({
      label: "ground-place",
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })),
      e.queue.writeBuffer(this.placeBuf, 0, new Float32Array([0, 0, 1, 0])));
    const i = e.createShaderModule({ label: "ground-ao", code: wr }),
      a = (r) =>
        e.createComputePipelineAsync({
          label: r,
          layout: "auto",
          compute: { module: i, entryPoint: r },
        });
    this.whenReady = Promise.all([a("ground_gather"), a("ground_smooth")])
      .then(([r, o]) => {
        this.pipes = {
          gather: r,
          smooth: o,
          gatherGroup: e.createBindGroup({
            layout: r.getBindGroupLayout(0),
            entries: [
              { binding: 1, resource: this.mapView },
              { binding: 2, resource: t },
            ],
          }),
          smoothGroup: e.createBindGroup({
            layout: o.getBindGroupLayout(0),
            entries: [
              { binding: 1, resource: t },
              { binding: 2, resource: this.mapView },
            ],
          }),
        };
      })
      .catch((r) => console.warn("[ground shade]", r));
  }
  /**
   * The map: what `ground_cast` writes (each texel's slab, binding 31) and, when `bake` is done,
   * what the shade reads (the floor's shade there, 0 to 1, binding 30). One texture for both: the
   * slabs are no use once gathered.
   */
  mapView;
  /** The map's place on the floor (binding 33; lit/ground.wgsl `Ground`). */
  placeBuf;
  hits = null;
  eye = null;
  radius = 0;
  mapTex;
  /** The gather's shade, before it is smoothed back into the map. */
  roughTex;
  pipes = null;
  /** Done when `bake` can run: its later passes are made off the caller's thread. */
  whenReady;
  /** A delta may add motion without rebuilding the pass. Bind one record until playback needs the map. */
  stationaryHits(e) {
    const n = (e ? on * on : 1) * 12;
    return (
      (!this.hits || this.hits.size < n) &&
        (this.hits?.destroy(),
        (this.hits = this.device.createBuffer({
          label: "ground-hits",
          size: n,
          usage: GPUBufferUsage.STORAGE,
        }))),
      this.hits
    );
  }
  forgetHits() {
    this.eye = null;
  }
  /** Hide any previous scene's floor map until the new scene's `ground_cast` bakes. */
  clear() {
    this.device.queue.writeBuffer(this.placeBuf, 0, new Float32Array([1e9, 1e9, 1, 1e9]));
  }
  /**
   * The map laid over a model of bounds `lo`..`hi` (mm): the model's footprint and, each way
   * beyond it, as far as its shade reaches (about its height, held between a quarter of the
   * footprint and all of it).
   */
  place(e, n, t, i) {
    const a = 0.5 * Math.max(n[0] - e[0], n[1] - e[1], 1e-3),
      r = Math.max(n[2] - e[2], 0),
      o = 1.05 * a + Math.min(Math.max(r, 0.25 * a), a),
      l = this.eye?.every((u, f) => u === t[f]) && this.radius === i;
    ((this.eye = t),
      (this.radius = i),
      this.device.queue.writeBuffer(
        this.placeBuf,
        0,
        new Float32Array([0.5 * (e[0] + n[0]), 0.5 * (e[1] + n[1]), o, e[2], l ? 1 : 0]),
      ));
  }
  /** The map made again: `cast` is the scene's `ground_cast`, bound. */
  bake(e, n) {
    if (!this.pipes || !n.group) return;
    const t = Math.ceil(on / 8),
      i = (a, r, o) => {
        const l = e.beginComputePass({ label: a });
        (l.setPipeline(r), l.setBindGroup(0, o), l.dispatchWorkgroups(t, t, 1), l.end());
      };
    (i("ground-cast", n.pipeline, n.group),
      i("ground-gather", this.pipes.gather, this.pipes.gatherGroup),
      i("ground-smooth", this.pipes.smooth, this.pipes.smoothGroup));
  }
  destroy() {
    (this.hits?.destroy(), this.mapTex.destroy(), this.roughTex.destroy(), this.placeBuf.destroy());
  }
}
const xr = `// Edge-aware workgroup-tiled bilateral filter for short-range AO.
// Rest frames run a 2-pass separable A-Trous filter (step 1 into \`scratch\`,
// step 2 back into \`gbuf\`, smoothing 1-sample stochastic AO over a 9x9 radius
// while preserving sharp normal/depth/solid-ground creases). Moving frames run
// a single-pass separable 3x3 filter at step 2 (\`filter_fast\`) directly in
// shared memory with zero \`scratch\` traffic: its taps fall in three different
// 2x2 quads each way, so it smooths across the quads' one ray each (lit/ao.wgsl
// \`ao_half\`). Empty tiles (all AO == 0: sky, the floor, open faces) early-out
// after loading their AO alone, never reading the surfaces' depth and normals
// (\`gbuf[2i]\`), nor doing any math or \`gbuf\` write.

struct AoFilterUniform {
  width: u32,
  height: u32,
  pad0: u32,
  pad1: u32,
}

@group(0) @binding(0) var<uniform> af: AoFilterUniform;
// A pixel's G (8 words) as two 16-byte loads: gbuf[2i] = (t, nx, ny, nz),
// gbuf[2i + 1] = (inst, look, flags, sun).
@group(0) @binding(1) var<storage, read_write> gbuf: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> scratch: array<f32>;

const UNFINISHED: u32 = 4u;
const UNSURE: u32 = 8u;

// Encoded surface in shared memory:
//   x < 0.0 : out-of-bounds, unfinished, or unsure (zero edge weight)
//   x == 0.0: ground / sky (inst < 0); yzw unused
//   x > 0.0 : solid surface with depth x and unit normal yzw
fn tile_edge_weight(cg: vec4f, inv_dt: f32, qg: vec4f) -> f32 {
  if qg.x < 0.0 {
    return 0.0;
  }
  let c_solid = cg.x > 0.0;
  let q_solid = qg.x > 0.0;
  if q_solid != c_solid {
    return 0.0;
  }
  if !c_solid {
    // Ground plane: all ground pixels share normal (0,0,1).
    return 1.0;
  }
  let nd = max(dot(cg.yzw, qg.yzw), 0.0);
  if nd < 0.72 {
    return 0.0;
  }
  // (nd^16 in four squarings, not a pow's log and exp.)
  let n2 = nd * nd;
  let n4 = n2 * n2;
  let n8 = n4 * n4;
  let dt = (qg.x - cg.x) * inv_dt;
  return (n8 * n8) * exp(-dt * dt);
}

// A pixel's surface from its second row \`b\` alone: none (x < 0), the floor or sky (x == 0),
// or a solid's to read (x > 0, \`load_geo\`).
fn geo_kind(b: vec4u) -> vec4f {
  if (b.z & (UNFINISHED | UNSURE)) != 0u {
    return vec4f(-1.0, 0.0, 0.0, 0.0);
  }
  if bitcast<i32>(b.x) < 0 {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  return vec4f(1.0, 0.0, 0.0, 0.0);
}

// A solid's depth and normal (\`gbuf[2i]\`), where \`kind\` (\`geo_kind\`) says it shows one.
fn load_geo(q_idx: u32, kind: vec4f) -> vec4f {
  if kind.x <= 0.0 {
    return kind;
  }
  let a = bitcast<vec4f>(gbuf[2u * q_idx]);
  return vec4f(max(a.x, 1e-6), a.yzw);
}

// --- The 16x8 tile + 2px halo = 20x12 (5.4 KB) read from \`gbuf\`: rest pass 1, and the moving pass ---
var<workgroup> s1_geo: array<vec4f, 240>;
var<workgroup> s1_ao: array<f32, 240>;
var<workgroup> s1_h: array<f32, 192>;
var<workgroup> s1_any: atomic<u32>;
var<workgroup> s1_flag: u32;

// Workgroup \`wg\`'s tile, its AO and surfaces, into \`s1_ao\` and \`s1_geo\`: whether any of it has AO.
fn load_tile20(wg: vec3u, lane: u32) -> u32 {
  if lane == 0u {
    atomicStore(&s1_any, 0u);
  }
  workgroupBarrier();

  let w_i = i32(af.width);
  let h_i = i32(af.height);
  let bx = i32(wg.x) * 16 - 2;
  let by = i32(wg.y) * 8 - 2;

  for (var k = lane; k < 240u; k += 128u) {
    let gx = bx + i32(k % 20u);
    let gy = by + i32(k / 20u);
    if gx < 0 || gy < 0 || gx >= w_i || gy >= h_i {
      s1_geo[k] = vec4f(-1.0, 0.0, 0.0, 0.0);
      s1_ao[k] = 0.0;
    } else {
      let q_idx = u32(gy) * af.width + u32(gx);
      let b = gbuf[2u * q_idx + 1u];
      let ao_u = (b.w >> 8u) & 255u;
      s1_ao[k] = f32(ao_u);
      if ao_u != 0u {
        atomicStore(&s1_any, 1u);
      }
      s1_geo[k] = geo_kind(b);
    }
  }
  workgroupBarrier();
  if lane == 0u {
    s1_flag = atomicLoad(&s1_any);
  }
  let any_ao = workgroupUniformLoad(&s1_flag);
  if any_ao == 0u {
    return 0u;
  }
  // (Some AO in the tile: its solids' depths and normals, each by the lane that kinded it.)
  for (var k = lane; k < 240u; k += 128u) {
    let gx = bx + i32(k % 20u);
    let gy = by + i32(k / 20u);
    if gx >= 0 && gy >= 0 && gx < w_i && gy < h_i {
      s1_geo[k] = load_geo(u32(gy) * af.width + u32(gx), s1_geo[k]);
    }
  }
  workgroupBarrier();
  return any_ao;
}

// --- Rest pass 1: step=1 separable 5x5 into \`scratch\` ---
@compute @workgroup_size(16, 8)
fn filter_to_scratch(
  @builtin(workgroup_id) wg: vec3u,
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(local_invocation_index) lane: u32,
) {
  let any_ao = load_tile20(wg, lane);

  let px = wg.x * 16u + lid.x;
  let py = wg.y * 8u + lid.y;
  let in_bounds = px < af.width && py < af.height;

  if any_ao == 0u {
    if in_bounds {
      scratch[py * af.width + px] = 0.0;
    }
    return;
  }

  // Horizontal 5-tap (step=1) for all 16x12 = 192 interior-X rows.
  for (var k = lane; k < 192u; k += 128u) {
    let hx = k & 15u;
    let hy = k >> 4u;
    let ck = hy * 20u + (hx + 2u);
    let cg = s1_geo[ck];
    if cg.x < 0.0 {
      s1_h[k] = s1_ao[ck];
    } else {
      let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);
      var sum = s1_ao[ck] * 0.375;
      var wsum = 0.375;
      let w_m2 = 0.0625 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 2u]);
      let w_m1 = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 1u]);
      let w_p1 = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 1u]);
      let w_p2 = 0.0625 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 2u]);
      sum += s1_ao[ck - 2u] * w_m2 + s1_ao[ck - 1u] * w_m1 + s1_ao[ck + 1u] * w_p1 + s1_ao[ck + 2u] * w_p2;
      wsum += w_m2 + w_m1 + w_p1 + w_p2;
      s1_h[k] = sum / wsum;
    }
  }
  workgroupBarrier();

  if !in_bounds {
    return;
  }
  let idx = py * af.width + px;
  let ck = (lid.y + 2u) * 20u + (lid.x + 2u);
  let cg = s1_geo[ck];
  let sun = gbuf[2u * idx + 1u].w;
  if cg.x < 0.0 || (sun & 255u) > 2u {
    scratch[idx] = s1_ao[ck];
    return;
  }
  let hk = (lid.y + 2u) * 16u + lid.x;
  let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);
  var sum = s1_h[hk] * 0.375;
  var wsum = 0.375;
  let w_m2 = 0.0625 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 40u]);
  let w_m1 = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 20u]);
  let w_p1 = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 20u]);
  let w_p2 = 0.0625 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 40u]);
  sum += s1_h[hk - 32u] * w_m2 + s1_h[hk - 16u] * w_m1 + s1_h[hk + 16u] * w_p1 + s1_h[hk + 32u] * w_p2;
  wsum += w_m2 + w_m1 + w_p1 + w_p2;
  scratch[idx] = sum / wsum;
}

// --- Rest pass 2: step=2 separable 5x5 (16x8 tile + 4px halo = 24x16, 8.5 KB) ---
var<workgroup> s2_geo: array<vec4f, 384>;
var<workgroup> s2_ao: array<f32, 384>;
var<workgroup> s2_h: array<f32, 256>;
var<workgroup> s2_any: atomic<u32>;
var<workgroup> s2_flag: u32;

@compute @workgroup_size(16, 8)
fn filter_to_gbuf(
  @builtin(workgroup_id) wg: vec3u,
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(local_invocation_index) lane: u32,
) {
  if lane == 0u {
    atomicStore(&s2_any, 0u);
  }
  workgroupBarrier();

  let w_i = i32(af.width);
  let h_i = i32(af.height);
  let bx = i32(wg.x) * 16 - 4;
  let by = i32(wg.y) * 8 - 4;

  for (var k = lane; k < 384u; k += 128u) {
    let gx = bx + i32(k % 24u);
    let gy = by + i32(k / 24u);
    if gx < 0 || gy < 0 || gx >= w_i || gy >= h_i {
      s2_geo[k] = vec4f(-1.0, 0.0, 0.0, 0.0);
      s2_ao[k] = 0.0;
    } else {
      let ao = scratch[u32(gy) * af.width + u32(gx)];
      s2_ao[k] = ao;
      if ao > 0.0 {
        atomicStore(&s2_any, 1u);
      }
    }
  }
  workgroupBarrier();
  if lane == 0u {
    s2_flag = atomicLoad(&s2_any);
  }
  // (No AO in the tile: its surfaces never read.)
  if workgroupUniformLoad(&s2_flag) == 0u {
    return;
  }
  for (var k = lane; k < 384u; k += 128u) {
    let gx = bx + i32(k % 24u);
    let gy = by + i32(k / 24u);
    if gx >= 0 && gy >= 0 && gx < w_i && gy < h_i {
      let q_idx = u32(gy) * af.width + u32(gx);
      s2_geo[k] = load_geo(q_idx, geo_kind(gbuf[2u * q_idx + 1u]));
    }
  }
  workgroupBarrier();

  // Horizontal 5-tap (step=2) for all 16x16 = 256 interior-X rows.
  for (var k = lane; k < 256u; k += 128u) {
    let hx = k & 15u;
    let hy = k >> 4u;
    let ck = hy * 24u + (hx + 4u);
    let cg = s2_geo[ck];
    if cg.x < 0.0 {
      s2_h[k] = s2_ao[ck];
    } else {
      let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);
      var sum = s2_ao[ck] * 0.375;
      var wsum = 0.375;
      let w_m2 = 0.0625 * tile_edge_weight(cg, inv_dt, s2_geo[ck - 4u]);
      let w_m1 = 0.25 * tile_edge_weight(cg, inv_dt, s2_geo[ck - 2u]);
      let w_p1 = 0.25 * tile_edge_weight(cg, inv_dt, s2_geo[ck + 2u]);
      let w_p2 = 0.0625 * tile_edge_weight(cg, inv_dt, s2_geo[ck + 4u]);
      sum += s2_ao[ck - 4u] * w_m2 + s2_ao[ck - 2u] * w_m1 + s2_ao[ck + 2u] * w_p1 + s2_ao[ck + 4u] * w_p2;
      wsum += w_m2 + w_m1 + w_p1 + w_p2;
      s2_h[k] = sum / wsum;
    }
  }
  workgroupBarrier();

  let px = wg.x * 16u + lid.x;
  let py = wg.y * 8u + lid.y;
  if px >= af.width || py >= af.height {
    return;
  }
  let ck = (lid.y + 4u) * 24u + (lid.x + 4u);
  let cg = s2_geo[ck];
  if cg.x < 0.0 {
    return;
  }
  let idx = py * af.width + px;
  let sun = gbuf[2u * idx + 1u].w;
  if (sun & 255u) > 2u {
    return;
  }
  let hk = (lid.y + 4u) * 16u + lid.x;
  let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);
  var sum = s2_h[hk] * 0.375;
  var wsum = 0.375;
  let w_m2 = 0.0625 * tile_edge_weight(cg, inv_dt, s2_geo[ck - 96u]);
  let w_m1 = 0.25 * tile_edge_weight(cg, inv_dt, s2_geo[ck - 48u]);
  let w_p1 = 0.25 * tile_edge_weight(cg, inv_dt, s2_geo[ck + 48u]);
  let w_p2 = 0.0625 * tile_edge_weight(cg, inv_dt, s2_geo[ck + 96u]);
  sum += s2_h[hk - 64u] * w_m2 + s2_h[hk - 32u] * w_m1 + s2_h[hk + 32u] * w_p1 + s2_h[hk + 64u] * w_p2;
  wsum += w_m2 + w_m1 + w_p1 + w_p2;
  let ao_byte = u32(clamp(round(sum / wsum), 0.0, 255.0));
  if ao_byte != ((sun >> 8u) & 255u) {
    gbuf[2u * idx + 1u].w = (sun & 0xffff00ffu) | (ao_byte << 8u);
  }
}

// --- Moving single-pass: step=2 separable 3x3 (taps 2 px apart, in the same 20x12 tile) ---
@compute @workgroup_size(16, 8)
fn filter_fast(
  @builtin(workgroup_id) wg: vec3u,
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(local_invocation_index) lane: u32,
) {
  if load_tile20(wg, lane) == 0u {
    return;
  }

  // Horizontal 3-tap (1/4, 1/2, 1/4) at step 2 for all 16x12 = 192 interior-X rows.
  for (var k = lane; k < 192u; k += 128u) {
    let hx = k & 15u;
    let hy = k >> 4u;
    let ck = hy * 20u + (hx + 2u);
    let cg = s1_geo[ck];
    if cg.x < 0.0 {
      s1_h[k] = s1_ao[ck];
    } else {
      let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);
      let wl = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 2u]);
      let wr = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 2u]);
      s1_h[k] = (s1_ao[ck] * 0.5 + s1_ao[ck - 2u] * wl + s1_ao[ck + 2u] * wr) / (0.5 + wl + wr);
    }
  }
  workgroupBarrier();

  let px = wg.x * 16u + lid.x;
  let py = wg.y * 8u + lid.y;
  if px >= af.width || py >= af.height {
    return;
  }
  let ck = (lid.y + 2u) * 20u + (lid.x + 2u);
  let cg = s1_geo[ck];
  if cg.x < 0.0 {
    return;
  }
  let idx = py * af.width + px;
  let sun = gbuf[2u * idx + 1u].w;
  if (sun & 255u) > 2u {
    return;
  }
  let hk = (lid.y + 2u) * 16u + lid.x;
  let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);
  let wu = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 40u]);
  let wd = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 40u]);
  let filtered = (s1_h[hk] * 0.5 + s1_h[hk - 32u] * wu + s1_h[hk + 32u] * wd) / (0.5 + wu + wd);
  let ao_byte = u32(clamp(round(filtered), 0.0, 255.0));
  if ao_byte != ((sun >> 8u) & 255u) {
    gbuf[2u * idx + 1u].w = (sun & 0xffff00ffu) | (ao_byte << 8u);
  }
}
`;
class kr {
  constructor(e) {
    ((this.device = e),
      (this.uniform = e.createBuffer({
        label: "ao-filter",
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })));
  }
  pipes = null;
  /** On the frame's `gbuf` and `todo` (`bind`): none till the pipelines are made. */
  groups = null;
  uniform;
  destroyed = !1;
  get made() {
    return this.pipes !== null;
  }
  get bound() {
    return this.groups !== null;
  }
  /** The pipelines, made once (`onMade`: then, to bind them). */
  make(e, n) {
    if (this.pipes) return Promise.resolve();
    const t = e.module("ao-filter", xr),
      i = (a, r) =>
        this.device.createComputePipelineAsync({
          label: a,
          layout: "auto",
          compute: { module: t, entryPoint: r },
        });
    return Promise.all([
      i("ao-filter-1", "filter_to_scratch"),
      i("ao-filter-2", "filter_to_gbuf"),
      i("ao-filter-fast", "filter_fast"),
    ]).then((a) => {
      this.destroyed || this.pipes || ((this.pipes = a), n());
    });
  }
  /** The bind groups on the frame's buffers (none until the pipelines are made). */
  bind(e, n) {
    if (!this.pipes || !e || !n) return;
    const t = (i, a) =>
      this.device.createBindGroup({
        layout: i.getBindGroupLayout(0),
        entries: a
          ? [
              { binding: 0, resource: { buffer: this.uniform } },
              { binding: 1, resource: { buffer: e } },
              { binding: 2, resource: { buffer: n } },
            ]
          : [
              { binding: 0, resource: { buffer: this.uniform } },
              { binding: 1, resource: { buffer: e } },
            ],
      });
    this.groups = [t(this.pipes[0], !0), t(this.pipes[1], !0), t(this.pipes[2], !1)];
  }
  /** The frame's buffers are made again: the groups are, with them (`bind`). */
  unbind() {
    this.groups = null;
  }
  /** The picture's size, `w` x `h`. */
  write(e, n) {
    this.device.queue.writeBuffer(this.uniform, 0, new Uint32Array([e, n, 0, 0]));
  }
  /** The filters over `w16` x `h8` workgroups: a moving picture's one pass (`fast`), else the two. */
  encode(e, n, t, i, a) {
    const [r, o, l] = this.pipes,
      [u, f, c] = this.groups,
      d = t
        ? [["ao-filter", l, c]]
        : [
            ["ao-filter-1", r, u],
            ["ao-filter-2", o, f],
          ];
    for (const [h, p, m] of d) {
      const g = e.begin(n, h);
      (g.setPipeline(p), g.setBindGroup(0, m), g.dispatchWorkgroups(i, a, 1), e.done(g));
    }
  }
  destroy() {
    ((this.destroyed = !0), this.uniform.destroy());
  }
}
const Sr = `// WebGPU per-sample compute pass for scalar field overlays (runs right after shadePass
// and before display/TAA composite so resting multi-sample supersampling and moving TAA
// anti-alias scalar-shaded silhouettes identically to PBR materials with zero edge fringe).

struct ScalarUniform {
  origin: vec4f, // xyz: volume origin_mm; w: min
  step: vec4f,   // xyz: volume step_mm; w: max
  dims: vec4u,   // xyz: volume dims [nx, ny, nz]; w: flags
  info: vec4u,   // x: colormap (0..3); y: sum_at (roomPixels); z: mask_words; w: part_values_len
  blend: vec4f,  // x: opacity; y: center; z: unused; w: unused
}

struct Cam {
  eye: vec4f,
  right: vec4f,
  up: vec4f,
  fwd: vec4f,
  scale: f32,
  aspect: f32,
  width: u32,
  height: u32,
}

struct Lit {
  sun: vec4f,
  sky_e: vec4f,
  centre: vec4f,
  exposure: f32,
  eps: f32,
  flags: u32,
  row: u32,
  solid: u32,
  clear: u32,
  sample: u32,
  spare: u32,
  slice: vec4f,
}

@group(0) @binding(0) var<uniform> ov: ScalarUniform;
@group(0) @binding(1) var<uniform> cam: Cam;
@group(0) @binding(2) var<uniform> lit: Lit;
@group(0) @binding(3) var<storage, read> seen: array<u32>;
@group(0) @binding(4) var<storage, read> volume: array<u32>;
@group(0) @binding(5) var<storage, read> part_values: array<u32>;
@group(0) @binding(6) var<storage, read> masks: array<u32>;
@group(0) @binding(7) var<storage, read_write> image: array<u32>;
@group(0) @binding(8) var<storage, read_write> prev_sum: array<vec4f>;
@group(0) @binding(9) var<storage, read> veil: array<u32>;

const PI: f32 = 3.14159265;
const WARM: vec3f = vec3f(1.0, 0.95, 0.86);
const UNFINISHED: u32 = 4u;
const VEIL_EXIT: i32 = 1 << 29;
const LAMP_MASK: u32 = 255u;
const AO_SHIFT: u32 = 8u;
const SHADOW: u32 = 2u;
const FLAG_SCALAR: u32 = 1u;
const FLAG_VOLUME: u32 = 2u;
const FLAG_PART_VALS: u32 = 4u;
const FLAG_SCALAR_FILTER: u32 = 8u;
const FLAG_FLUID: u32 = 16u;
const NO_MASK: u32 = 0xffffffffu;

fn is_finite_bits(bits: u32) -> bool {
  return (bits & 0x7f800000u) != 0x7f800000u;
}

fn mask_has(base: u32, inst: u32) -> bool {
  if base == NO_MASK {
    return true;
  }
  let word = inst >> 5u;
  if word >= ov.info.z {
    return false;
  }
  let idx = base + word;
  return idx < arrayLength(&masks) && (masks[idx] & (1u << (inst & 31u))) != 0u;
}

fn srgb_to_linear(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}

fn film(c: vec3f) -> vec3f {
  return clamp(c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

fn curve(lin: vec3f) -> vec3f {
  let c = max(lin, vec3f(0.0));
  var x = film(c);
  let peak = max(c.x, max(c.y, c.z));
  x = mix(x, c * (film(vec3f(peak)).x / max(peak, 1e-6)), 0.5);
  return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, 12.92 * x, x <= vec3f(0.0031308));
}

fn pow5(x: f32) -> f32 {
  let x2 = x * x;
  return x2 * x2 * x;
}

fn sample_viridis(t: f32) -> vec3f {
  let stops = array<vec3f, 11>(
    vec3f(0.2670, 0.0049, 0.3294),
    vec3f(0.2826, 0.1409, 0.4575),
    vec3f(0.2539, 0.2653, 0.5299),
    vec3f(0.2068, 0.3718, 0.5531),
    vec3f(0.1636, 0.4711, 0.5581),
    vec3f(0.1276, 0.5669, 0.5506),
    vec3f(0.1347, 0.6586, 0.5176),
    vec3f(0.2669, 0.7488, 0.4406),
    vec3f(0.4775, 0.8214, 0.3182),
    vec3f(0.7414, 0.8734, 0.1496),
    vec3f(0.9932, 0.9062, 0.1439),
  );
  let s = clamp(t, 0.0, 1.0) * 10.0;
  let i = min(u32(floor(s)), 9u);
  return mix(stops[i], stops[i + 1u], s - f32(i));
}

fn sample_inferno(t: f32) -> vec3f {
  let stops = array<vec3f, 11>(
    vec3f(0.0015, 0.0005, 0.0139),
    vec3f(0.0874, 0.0446, 0.2248),
    vec3f(0.2582, 0.0386, 0.4064),
    vec3f(0.4163, 0.0902, 0.4329),
    vec3f(0.5783, 0.1480, 0.4044),
    vec3f(0.7357, 0.2159, 0.3302),
    vec3f(0.8650, 0.3168, 0.2261),
    vec3f(0.9545, 0.4687, 0.1190),
    vec3f(0.9876, 0.6453, 0.0399),
    vec3f(0.9644, 0.8439, 0.2734),
    vec3f(0.9884, 0.9984, 0.6449),
  );
  let s = clamp(t, 0.0, 1.0) * 10.0;
  let i = min(u32(floor(s)), 9u);
  return mix(stops[i], stops[i + 1u], s - f32(i));
}

fn sample_coolwarm(t: f32) -> vec3f {
  let stops = array<vec3f, 9>(
    vec3f(0.2298, 0.2987, 0.7537),
    vec3f(0.3827, 0.5060, 0.9163),
    vec3f(0.5529, 0.6902, 0.9961),
    vec3f(0.7222, 0.8141, 0.9765),
    vec3f(0.8654, 0.8654, 0.8654),
    vec3f(0.9592, 0.7686, 0.6784),
    vec3f(0.9570, 0.5961, 0.4784),
    vec3f(0.8706, 0.3765, 0.3020),
    vec3f(0.7057, 0.0156, 0.1502),
  );
  let s = clamp(t, 0.0, 1.0) * 8.0;
  let i = min(u32(floor(s)), 7u);
  return mix(stops[i], stops[i + 1u], s - f32(i));
}

fn sample_turbo(t: f32) -> vec3f {
  let x = clamp(t, 0.0, 1.0);
  let x2 = x * x;
  let x3 = x2 * x;
  let x4 = x2 * x2;
  let x5 = x4 * x;
  let r = 0.13572138 + 4.6153926 * x - 42.66032258 * x2 + 132.13108234 * x3 - 152.94239396 * x4 + 59.28637943 * x5;
  let g = 0.09140261 + 2.19418839 * x + 4.84296658 * x2 - 14.18503333 * x3 + 4.27729857 * x4 + 2.82956604 * x5;
  let b = 0.10667330 + 12.64194608 * x - 60.58204836 * x2 + 110.36276771 * x3 - 89.90310912 * x4 + 27.34824973 * x5;
  return clamp(vec3f(r, g, b), vec3f(0.0), vec3f(1.0));
}

fn colormap_srgb(kind: u32, t: f32) -> vec3f {
  switch kind {
    case 1u: { return sample_inferno(t); }
    case 2u: { return sample_coolwarm(t); }
    case 3u: { return sample_turbo(t); }
    default: { return sample_viridis(t); }
  }
}

fn normalize_val(v: f32) -> f32 {
  let lo = ov.origin.w;
  let hi = ov.step.w;
  if !(hi > lo) {
    return 0.5;
  }
  if ov.info.x == 2u {
    let mid = ov.blend.y;
    if mid > lo && mid < hi {
      if v <= mid {
        return clamp(0.5 * (v - lo) / (mid - lo), 0.0, 0.5);
      }
      return clamp(0.5 + 0.5 * (v - mid) / (hi - mid), 0.5, 1.0);
    }
  }
  return clamp((v - lo) / (hi - lo), 0.0, 1.0);
}

fn sample_volume(world_p: vec3f, strict_bounds: bool) -> vec3f {
  let dims = ov.dims.xyz;
  if dims.x == 0u || dims.y == 0u || dims.z == 0u {
    return vec3f(0.0, 0.0, 0.0);
  }
  let rel = (world_p - ov.origin.xyz) / ov.step.xyz;
  let df = vec3f(dims);
  let pad = select(1.25, 0.0, strict_bounds);
  if any(rel < vec3f(-pad)) || any(rel > df + vec3f(pad)) {
    return vec3f(0.0, 0.0, 0.0);
  }
  let u = clamp(rel - vec3f(0.5), vec3f(0.0), max(df - vec3f(1.0), vec3f(0.0)));
  let i0 = vec3u(floor(u));
  let i1 = min(i0 + vec3u(1u), dims - vec3u(1u));
  let f = select(u - vec3f(i0), vec3f(0.0), dims <= vec3u(1u));

  let nx = dims.x;
  let nxy = dims.x * dims.y;
  var sum_v = 0.0;
  var sum_w = 0.0;
  for (var dz = 0u; dz < 2u; dz++) {
    let wz = select(1.0 - f.z, f.z, dz == 1u);
    let iz = select(i0.z, i1.z, dz == 1u);
    for (var dy = 0u; dy < 2u; dy++) {
      let wy = select(1.0 - f.y, f.y, dy == 1u);
      let iy = select(i0.y, i1.y, dy == 1u);
      for (var dx = 0u; dx < 2u; dx++) {
        let wx = select(1.0 - f.x, f.x, dx == 1u);
        let ix = select(i0.x, i1.x, dx == 1u);
        let idx = ix + nx * iy + nxy * iz;
        if idx < arrayLength(&volume) {
          let bits = volume[idx];
          if is_finite_bits(bits) {
            let w = wx * wy * wz;
            sum_v += bitcast<f32>(bits) * w;
            sum_w += w;
          }
        }
      }
    }
  }
  if sum_w <= 1e-6 {
    return vec3f(0.0, 0.0, 0.0);
  }
  return vec3f(sum_v / sum_w, 1.0, sum_w);
}

fn filter_lighting(p: vec2i, inst: i32, t_hit: f32, n: vec3f) -> vec2f {
  let max_xy = vec2i(max(i32(cam.width) - 1, 0), max(i32(cam.height) - 1, 0));
  var sum_lit = 0.0;
  var sum_occ = 0.0;
  var sum_w = 0.0;
  let t_tol = max(0.35, t_hit * 0.03);
  for (var dy = -2; dy <= 2; dy++) {
    for (var dx = -2; dx <= 2; dx++) {
      let q = clamp(p + vec2i(dx, dy), vec2i(0), max_xy);
      let j = u32(q.y) * cam.width + u32(q.x);
      let fl = seen[8u * j + 6u];
      let ji = bitcast<i32>(seen[8u * j + 4u]);
      if (fl & UNFINISHED) != 0u || ji != inst {
        continue;
      }
      let jt = bitcast<f32>(seen[8u * j]);
      if abs(jt - t_hit) > t_tol {
        continue;
      }
      let jn = vec3f(bitcast<f32>(seen[8u * j + 1u]), bitcast<f32>(seen[8u * j + 2u]), bitcast<f32>(seen[8u * j + 3u]));
      let jnl = length(jn);
      if jnl > 1e-6 && abs(dot(n, jn / jnl)) < 0.88 {
        continue;
      }
      let w = exp(-0.22 * f32(dx * dx + dy * dy));
      let sw = seen[8u * j + 7u];
      let direct = sw & LAMP_MASK;
      // (As shade.wgsl: with no shadows drawn no lamp pass ran, and its byte's 0 is no answer.)
      let j_lit = select(1.0, 0.0, (lit.flags & SHADOW) != 0u && (direct == 0u || direct == 3u));
      let j_occ = f32((sw >> AO_SHIFT) & 255u) / 255.0;
      sum_lit += j_lit * w;
      sum_occ += j_occ * w;
      sum_w += w;
    }
  }
  let lit_f = select(1.0, sum_lit / sum_w, sum_w > 1e-5);
  let occ_f = select(0.0, sum_occ / sum_w, sum_w > 1e-5);
  return vec2f(lit_f, occ_f);
}

fn shade_studio_scalar(base_srgb: vec3f, n: vec3f, v: vec3f, lit_f: f32, occ_f: f32) -> vec3f {
  let raw_lin = srgb_to_linear(base_srgb);
  let base = max(raw_lin, vec3f(0.020, 0.020, 0.028));
  let l = lit.sun.xyz;
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 1e-4);

  let rough = 0.58;
  let a = rough * rough;
  let a2 = a * a;
  let f0 = vec3f(0.04);

  var lamp = vec3f(0.0);
  if lit_f > 1e-4 && nl > 0.0 {
    let vl = v + l;
    let hh = dot(vl, vl);
    if hh > 1e-12 {
      let h = vl * inverseSqrt(hh);
      let nh = max(dot(n, h), 0.0);
      let vh = max(dot(v, h), 0.0);
      let q = nh * nh * (a2 - 1.0) + 1.0;
      let D = a2 / (PI * q * q);
      let nl_s = max(nl, 1e-4);
      let Gs = 0.5 / (nl_s * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl_s * nl_s));
      let F = f0 + (vec3f(1.0) - f0) * pow5(1.0 - vh);
      let matte = base * (1.0 / PI) * (vec3f(1.0) - F);
      lamp = (matte + F * (D * Gs) * 0.22) * (nl * lit_f);
    }
  }

  let k = 0.5 + 0.5 * n.z;
  let floor_bounce = max(lit.sky_e.xyz * 0.52, vec3f(0.46) * PI);
  let e = floor_bounce * (1.0 - k) + lit.sky_e.xyz * k;
  var diffuse = base * e * (1.0 / PI);

  let shadow_dim = mix(0.84, 1.0, lit_f);
  diffuse *= shadow_dim * (1.0 - occ_f * 0.34);
  diffuse = max(diffuse, base * 0.18);

  let linear_out = lamp * WARM * lit.sun.w + diffuse;
  return curve(linear_out * lit.exposure);
}

fn pack_dithered(shown: vec3f, px: vec2u) -> u32 {
  let grain = fract(52.9829189 * fract(0.06711056 * f32(px.x) + 0.00583715 * f32(px.y)));
  let o = vec3u(clamp(255.0 * shown + grain, vec3f(0.0), vec3f(255.0)));
  return o.x | (o.y << 8u) | (o.z << 16u) | 0xff000000u;
}

@compute @workgroup_size(8, 8)
fn cs(@builtin(global_invocation_id) id: vec3u) {
  if id.x >= cam.width || id.y >= cam.height {
    return;
  }
  let i = id.y * cam.width + id.x;
  let flags = seen[8u * i + 6u];
  if (flags & UNFINISHED) != 0u {
    if lit.sample == 1u {
      prev_sum[i] = vec4f(0.0);
    }
    return;
  }

  var sum_after = vec4f(0.0);
  var acc_prev = vec4f(0.0);
  var base_rgb = vec3f(0.0);
  if lit.sample == 0u {
    let c = image[i];
    base_rgb = vec3f(f32(c & 255u), f32((c >> 8u) & 255u), f32((c >> 16u) & 255u)) / 255.0;
  } else {
    let b = ov.info.y + 4u * i;
    sum_after = vec4f(
      bitcast<f32>(image[b]),
      bitcast<f32>(image[b + 1u]),
      bitcast<f32>(image[b + 2u]),
      bitcast<f32>(image[b + 3u]),
    );
    if lit.sample == 1u {
      base_rgb = sum_after.rgb;
    } else {
      acc_prev = prev_sum[i];
      base_rgb = max(sum_after.rgb - acc_prev.rgb, vec3f(0.0));
    }
  }

  let inst = bitcast<i32>(seen[8u * i + 4u]);
  var sample_rgb = base_rgb;
  var did_scalar = false;
  let ov_flags = ov.dims.w;
  if (ov_flags & FLAG_SCALAR) != 0u {
    let is_fluid = (ov_flags & FLAG_FLUID) != 0u;
    let fx = (2.0 * (f32(id.x) + 0.5) / f32(cam.width) - 1.0) * cam.aspect * cam.scale;
    let fy = (1.0 - 2.0 * (f32(id.y) + 0.5) / f32(cam.height)) * cam.scale;
    let lateral = cam.right.xyz * fx + cam.up.xyz * fy;
    let forward = normalize(cross(cam.up.xyz, cam.right.xyz));
    let d = select(normalize(cam.fwd.xyz + lateral), forward, cam.eye.w > 0.0);
    let origin = (lateral + cam.fwd.xyz - forward) * cam.eye.w;
    let has_slice = any(lit.slice.xyz != vec3f(0.0));

    // Open fluid section cut-plane (internal pipe/manifold cavities or external wakes).
    if has_slice && (ov_flags & FLAG_VOLUME) != 0u {
      let h0 = lit.slice.w + dot(origin, lit.slice.xyz);
      let dn = dot(d, lit.slice.xyz);
      if h0 < 0.0 && dn > 1e-5 {
        let t_slice = -h0 / dn;
        let v_inst = select(-1, bitcast<i32>(veil[8u * i + 7u]), (flags & 1u) != 0u);
        let v_valid = v_inst >= 0;
        let v_exit = v_valid && (v_inst & VEIL_EXIT) != 0;
        let v_t = select(1e30, bitcast<f32>(veil[8u * i + 3u]), v_valid);
        let solid_backed = inst >= 0;
        let backed = solid_backed || (v_valid && !v_exit);
        let t_solid = select(select(1e30, v_t, v_valid), bitcast<f32>(seen[8u * i]), solid_backed);
        var hit_on_cap = v_exit;
        if solid_backed && abs(t_solid - t_slice) < max(0.12, t_slice * 4.0e-3) {
          var gn = vec3f(
            bitcast<f32>(seen[8u * i + 1u]),
            bitcast<f32>(seen[8u * i + 2u]),
            bitcast<f32>(seen[8u * i + 3u]),
          );
          let gnl = length(gn);
          if gnl > 1e-6 {
            gn = gn / gnl;
            gn = select(gn, -gn, dot(gn, d) > 0.0);
            hit_on_cap = hit_on_cap || dot(gn, -lit.slice.xyz) > 0.90;
          }
        }
        if !hit_on_cap && t_slice > 0.0 && t_slice <= t_solid + 0.04 {
          let slice_p = cam.eye.xyz + origin + d * t_slice;
          let s_cut = sample_volume(slice_p, !backed);
          if s_cut.y > 0.5 && (backed || s_cut.z >= 0.42) {
            let tn = normalize_val(s_cut.x);
            let cmap_srgb = colormap_srgb(ov.info.x, tn);
            sample_rgb = mix(base_rgb, cmap_srgb, clamp(ov.blend.x, 0.0, 1.0));
            did_scalar = true;
          }
        }
      }
    }

    if !did_scalar && inst >= 0 {
      if is_fluid && has_slice {
        // Desaturate context solid housing cleanly so all color belongs exclusively to the fluid field.
        let lum = dot(base_rgb, vec3f(0.2126, 0.7152, 0.0722));
        let neutral = vec3f(lum * 0.94, lum * 0.98, lum * 1.03);
        sample_rgb = mix(base_rgb, neutral, 0.80);
        did_scalar = true;
      } else {
        let allowed = (ov_flags & FLAG_SCALAR_FILTER) == 0u || mask_has(0u, u32(inst));
        if allowed {
          let t_hit = bitcast<f32>(seen[8u * i]);
          let rel_hit = origin + d * t_hit;
          let world_p = cam.eye.xyz + rel_hit;
          var n = vec3f(
            bitcast<f32>(seen[8u * i + 1u]),
            bitcast<f32>(seen[8u * i + 2u]),
            bitcast<f32>(seen[8u * i + 3u]),
          );
          let nl_n = length(n);
          n = select(vec3f(0.0, 0.0, 1.0), n / nl_n, nl_n > 1e-6);
          n = select(n, -n, dot(n, d) > 0.0);
          let on_cap = has_slice
            && abs(dot(rel_hit, lit.slice.xyz) + lit.slice.w) < max(0.08, t_hit * 3.0e-3)
            && dot(n, -lit.slice.xyz) > 0.96;

          var val = 0.0;
          var has_val = false;
          if (ov_flags & FLAG_VOLUME) != 0u && !(is_fluid && on_cap) {
            let s = sample_volume(world_p, false);
            if s.y > 0.5 && (!on_cap || s.z >= 0.45) {
              val = s.x;
              has_val = true;
            }
          }
          if !has_val && (ov_flags & FLAG_PART_VALS) != 0u && u32(inst) < ov.info.w && u32(inst) < arrayLength(&part_values) {
            let bits = part_values[u32(inst)];
            if is_finite_bits(bits) {
              val = bitcast<f32>(bits);
              has_val = true;
            }
          }
          if has_val {
            let tn = normalize_val(val);
            let cmap_srgb = colormap_srgb(ov.info.x, tn);
            let filt = filter_lighting(vec2i(id.xy), inst, t_hit, n);
            let scalar_rgb = select(shade_studio_scalar(cmap_srgb, n, -d, filt.x, filt.y), cmap_srgb, on_cap);
            sample_rgb = mix(base_rgb, scalar_rgb, clamp(ov.blend.x, 0.0, 1.0));
            did_scalar = true;
          }
        }
      }
    }
  }

  if lit.sample == 0u {
    if did_scalar {
      image[i] = pack_dithered(sample_rgb, id.xy);
    }
    return;
  }

  let acc = select(sum_after, vec4f(acc_prev.rgb + sample_rgb, sum_after.w), did_scalar);
  prev_sum[i] = acc;
  if did_scalar {
    let b = ov.info.y + 4u * i;
    image[b] = bitcast<u32>(acc.x);
    image[b + 1u] = bitcast<u32>(acc.y);
    image[b + 2u] = bitcast<u32>(acc.z);
    image[b + 3u] = bitcast<u32>(acc.w);
    image[i] = pack_dithered(acc.rgb / max(acc.w, 1.0), id.xy);
  }
}
`,
  Ar = `// WebGPU screen-space simulation witness reticle pass (drawn onto dispTex after
// display composite and before blit; scalar fields run per-sample in sim_scalar.wgsl
// so resting multi-sample AA and moving TAA preserve crisp, fringe-free silhouettes).

struct OverlayUniform {
  win: vec4f,  // xy: dispW, dispH; z: unused; w: studio_dark (0 light, 1 dark)
  seen: vec4f, // xy: src jitter (px); zw: unused
  info: vec4u, // x: witness_count; yzw: unused
}

struct Cam {
  eye: vec4f,
  right: vec4f,
  up: vec4f,
  fwd: vec4f,
  scale: f32,
  aspect: f32,
  width: u32,
  height: u32,
}

struct WitnessGpu {
  a: vec4f,
  b: vec4f,
  color: vec4f,
  info: vec4u,
}

@group(0) @binding(0) var<uniform> ov: OverlayUniform;
@group(0) @binding(1) var<uniform> cam: Cam;
@group(0) @binding(2) var<storage, read> seen: array<u32>;
@group(0) @binding(3) var<storage, read> witnesses: array<WitnessGpu>;

const PI: f32 = 3.14159265;
const UNFINISHED: u32 = 4u;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
}

fn project_world(pt: vec3f) -> vec3f {
  let rel = pt - cam.eye.xyz;
  let z = select(dot(rel, cam.fwd.xyz), cam.eye.w, cam.eye.w > 0.0);
  if z <= 1e-4 {
    return vec3f(-1e6, -1e6, -1.0);
  }
  let ndc_x = dot(rel, cam.right.xyz) / (z * cam.aspect * cam.scale);
  let ndc_y = dot(rel, cam.up.xyz) / (z * cam.scale);
  let sx = (ndc_x * 0.5 + 0.5) * ov.win.x;
  let sy = (0.5 - ndc_y * 0.5) * ov.win.y;
  return vec3f(sx, sy, z);
}

fn is_occluded_at(proj: vec3f, world_pt: vec3f) -> bool {
  let size = vec2f(f32(cam.width), f32(cam.height));
  let q = clamp(
    vec2i(floor(proj.xy * size / ov.win.xy - 0.5 - ov.seen.xy + 0.5)),
    vec2i(0),
    vec2i(max(i32(cam.width) - 1, 0), max(i32(cam.height) - 1, 0)),
  );
  let idx = u32(q.y) * cam.width + u32(q.x);
  if (seen[8u * idx + 6u] & UNFINISHED) != 0u || bitcast<i32>(seen[8u * idx + 4u]) < 0 {
    return false;
  }
  let g_t = bitcast<f32>(seen[8u * idx]);
  let pt_dist = select(length(world_pt - cam.eye.xyz), dot(world_pt - cam.eye.xyz, cross(cam.up.xyz, cam.right.xyz)), cam.eye.w > 0.0);
  return pt_dist > g_t * 1.018;
}

fn reticle_ring_sdf(severity: u32, delta: vec2f, d_px: f32, r_px: f32) -> f32 {
  if severity == 0u {
    return abs(d_px - r_px);
  }
  let ang = atan2(delta.y, delta.x);
  if severity == 1u {
    let sector = (2.0 * PI) / 8.0;
    let c_ang = round(ang / sector) * sector;
    let half_span = 0.27 * sector;
    let clamped = clamp(ang, c_ang - half_span, c_ang + half_span);
    let arc_pt = vec2f(cos(clamped), sin(clamped)) * r_px;
    return length(delta - arc_pt);
  }
  let sector = (2.0 * PI) / 12.0;
  let c_ang = round(ang / sector) * sector;
  let dot_pt = vec2f(cos(c_ang), sin(c_ang)) * r_px;
  return max(length(delta - dot_pt) - 0.55, 0.0);
}

fn blend_over(dst_rgb: vec3f, dst_a: f32, src_rgb: vec3f, src_a: f32) -> vec4f {
  let out_a = src_a + dst_a * (1.0 - src_a);
  if out_a <= 1e-6 {
    return vec4f(0.0);
  }
  let out_rgb = (src_rgb * src_a + dst_rgb * dst_a * (1.0 - src_a)) / out_a;
  return vec4f(out_rgb, out_a);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  var out_rgb = vec3f(0.0);
  var out_a = 0.0;

  let w_count = min(ov.info.x, arrayLength(&witnesses));
  if w_count > 0u {
    let default_outline = select(vec3f(0.07, 0.08, 0.10), vec3f(0.96, 0.97, 0.99), ov.win.w > 0.5);
    for (var k = 0u; k < w_count; k++) {
      let w = witnesses[k];
      let c_mm = select(w.a.xyz, 0.5 * (w.a.xyz + w.b.xyz), w.b.w > 0.5);
      let proj = project_world(c_mm);
      if proj.z <= 0.0 {
        continue;
      }
      let w_lum = dot(w.color.xyz, vec3f(0.2126, 0.7152, 0.0722));
      let outline_rgb = select(default_outline, vec3f(0.06, 0.07, 0.10), w_lum > 0.60);
      let px_mm = max(2.0 * proj.z * cam.scale / max(ov.win.y, 1.0), 1e-4);
      let r_min = select(18.0, 10.5, w.info.x == 2u);
      let r_max = select(34.0, 16.5, w.info.x == 2u);
      let r_px = clamp(w.a.w / px_mm, r_min, r_max);
      let delta = pos.xy - proj.xy;
      let d_px = length(delta);
      if d_px > r_px + 6.0 {
        continue;
      }
      let occluded = is_occluded_at(proj, c_mm);
      let vis = select(0.98, 0.78, occluded);

      let sdf_px = reticle_ring_sdf(w.info.x, delta, d_px, r_px);
      if sdf_px < 3.8 {
        let halo_a = (1.0 - smoothstep(2.25, 3.35, sdf_px)) * 0.98 * vis;
        if halo_a > 0.005 {
          let b = blend_over(out_rgb, out_a, outline_rgb, halo_a);
          out_rgb = b.xyz; out_a = b.w;
        }
        let core_a = (1.0 - smoothstep(0.95, 1.65, sdf_px)) * vis;
        if core_a > 0.005 {
          let b = blend_over(out_rgb, out_a, w.color.xyz, core_a);
          out_rgb = b.xyz; out_a = b.w;
        }
      }

      if d_px < 4.8 {
        let dot_halo = (1.0 - smoothstep(2.7, 3.9, d_px)) * 0.98 * vis;
        if dot_halo > 0.005 {
          let b = blend_over(out_rgb, out_a, outline_rgb, dot_halo);
          out_rgb = b.xyz; out_a = b.w;
        }
        let dot_core = (1.0 - smoothstep(1.4, 2.2, d_px)) * vis;
        if dot_core > 0.005 {
          let b = blend_over(out_rgb, out_a, w.color.xyz, dot_core);
          out_rgb = b.xyz; out_a = b.w;
        }
      }
    }
  }

  if out_a <= 1e-4 {
    discard;
  }

  return vec4f(out_rgb, out_a);
}
`,
  Ir = `// WebGPU 4x MSAA depth-tested 3D polyline / streamline / witness-caliper capsule shader.
// Mirrors viewport/src/viewer/polylines.wgsl, outputting premultiplied sRGB for 4x MSAA resolve.

struct PolyView {
  win: vec4f,    // xy: dispW, dispH; z: unused; w: near plane (mm)
  right: vec4f,  // xyz: camera right; w: aspect * scale
  up: vec4f,     // xyz: camera up; w: scale
  fwd: vec4f,    // xyz: camera fwd; w: time_s
  seen: vec4f,   // xy: src jitter (px); zw: srcW, srcH
}

struct Lit {
  sun: vec4f,
  sky_e: vec4f,
  centre: vec4f,
  exposure: f32,
  eps: f32,
  flags: u32,
  row: u32,
  solid: u32,
  clear: u32,
  sample: u32,
  spare: u32,
  slice: vec4f,
}

@group(0) @binding(0) var<uniform> view: PolyView;
@group(0) @binding(1) var<storage, read> gbuf: array<u32>;
@group(0) @binding(2) var<uniform> lit: Lit;
@group(0) @binding(3) var<storage, read> veil: array<u32>;

const UNFINISHED: u32 = 4u;
const VEIL_EXIT: i32 = 1 << 29;
const SLACK: f32 = 1.002;
const FAINT: f32 = 0.44;

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) rel: vec3f,
  @location(1) n: vec3f,
  @location(2) color: vec3f,
  @location(3) uv: vec4f,
}

@vertex
fn vs(
  @location(0) m: vec4f,
  @location(1) p0: vec4f,
  @location(2) p1: vec4f,
  @location(3) c0: vec4f,
  @location(4) c1: vec4f,
) -> Out {
  let seg = p1.xyz - p0.xyz;
  let seg_len = length(seg);
  let dir = select(vec3f(0.0, 0.0, 1.0), seg / seg_len, seg_len > 1e-6);
  let ref_ax = select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(dir.z) > 0.9);
  let side = normalize(cross(dir, ref_ax));
  let across = cross(dir, side);
  let rad = max(p0.w, 1e-3);
  let t_end = clamp(m.z, 0.0, 1.0);
  let overlap = min(rad * 0.22, seg_len * 0.18);
  let center = mix(p0.xyz, p1.xyz, t_end) + dir * ((t_end * 2.0 - 1.0) * overlap);
  let v = center + (side * m.x + across * m.y) * rad;

  var o: Out;
  o.pos = vec4f(dot(v, view.right.xyz) / view.right.w, dot(v, view.up.xyz) / view.up.w, view.win.w, dot(v, view.fwd.xyz));
  if view.win.z > 0.0 {
    // Reversed depth with a constant homogeneous divisor.
    o.pos = vec4f(o.pos.xy, view.win.z * view.win.z / (max(0.0, o.pos.w) + view.win.z), view.win.z);
  }
  o.rel = v;
  o.n = normalize(side * m.x + across * m.y);
  o.color = mix(c0.xyz, c1.xyz, t_end);
  o.uv = vec4f(mix(p1.w, c0.w, t_end), c1.w, t_end, rad);
  return o;
}

@fragment
fn fs(o: Out) -> @location(0) vec4f {
  let n_raw = normalize(o.n);
  let has_slice = any(lit.slice.xyz != vec3f(0.0));
  if has_slice {
    let center_rel = o.rel - n_raw * o.uv.w;
    let h_center = dot(center_rel, lit.slice.xyz) + lit.slice.w;
    let front_tol = max(o.uv.w * 2.5, 0.28);
    let back_slab = max(o.uv.w * 11.0, 1.15);
    if h_center < -front_tol || h_center > back_slab {
      discard;
    }
  }

  let src_size = view.seen.zw;
  let near = vec2i(floor(o.pos.xy * src_size / view.win.xy - 0.5 - view.seen.xy + 0.5));
  let max_p = vec2i(max(i32(src_size.x) - 1, 0), max(i32(src_size.y) - 1, 0));
  let p = clamp(near, vec2i(0), max_p);
  let i = u32(p.y) * u32(src_size.x) + u32(p.x);

  let g_flags = gbuf[8u * i + 6u];
  let g_finished = (g_flags & UNFINISHED) == 0u;
  let g_valid = g_finished && bitcast<i32>(gbuf[8u * i + 4u]) >= 0;
  let g_t = select(1e30, bitcast<f32>(gbuf[8u * i]), g_valid);
  let v_inst = select(-1, bitcast<i32>(veil[8u * i + 7u]), g_finished && (g_flags & 1u) != 0u);
  let v_valid = v_inst >= 0;
  let v_exit = v_valid && (v_inst & VEIL_EXIT) != 0;
  let v_t = select(1e30, bitcast<f32>(veil[8u * i + 3u]), v_valid);
  var behind = false;
  if g_valid {
    behind = select(length(o.rel), dot(o.rel, view.fwd.xyz), view.win.z > 0.0) > g_t * SLACK;
  }
  if has_slice {
    if v_exit {
      discard;
    }
    if g_valid {
      if behind {
        discard;
      }
      let d_ray = select(normalize(o.rel), view.fwd.xyz, view.win.z > 0.0);
      let dn_s = dot(d_ray, lit.slice.xyz);
      if lit.slice.w < 0.0 && dn_s > 1e-5 {
        let t_slice_ray = -lit.slice.w / dn_s;
        if g_t <= t_slice_ray + max(0.08, t_slice_ray * 3.0e-3) {
          var gn = vec3f(
            bitcast<f32>(gbuf[8u * i + 1u]),
            bitcast<f32>(gbuf[8u * i + 2u]),
            bitcast<f32>(gbuf[8u * i + 3u]),
          );
          let gnl = length(gn);
          if gnl > 1e-6 {
            gn = gn / gnl;
            gn = select(gn, -gn, dot(gn, d_ray) > 0.0);
            if dot(gn, -lit.slice.xyz) > 0.85 {
              discard;
            }
          }
        }
      }
    } else if !v_valid || select(length(o.rel), dot(o.rel, view.fwd.xyz), view.win.z > 0.0) > v_t * SLACK {
      discard;
    }
  }

  let d = select(normalize(o.rel), view.fwd.xyz, view.win.z > 0.0);
  let n = select(n_raw, -n_raw, dot(n_raw, d) > 0.0);
  let l = normalize(-d + 0.35 * view.up.xyz - 0.25 * view.right.xyz);
  let diffuse = max(dot(n, l), 0.0);
  let shine = pow(max(dot(n, normalize(l - d)), 0.0), 48.0);
  let sky = 0.5 + 0.5 * n.z;
  let ndotv = max(dot(n, -d), 0.0);
  let rim = mix(0.46, 1.0, pow(ndotv, 0.38));
  var base = o.color;

  let flags = u32(round(o.uv.y));
  if (flags & 2u) != 0u {
    let pitch = max(o.uv.w * 36.0, 4.4);
    let base_lum = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    let lift_scale = mix(0.22, 0.45, smoothstep(0.08, 0.45, base_lum));
    let phase = fract(o.uv.x / pitch - view.fwd.w * 1.25);
    let tail = smoothstep(0.45, 0.90, phase) * (1.0 - smoothstep(0.90, 0.955, phase));
    base = min(base * (1.0 + lift_scale * tail), vec3f(1.0));
  }

  let col = min(base * (0.30 + 0.60 * diffuse + 0.10 * sky) * rim + vec3f(0.18 * shine), vec3f(1.0));
  let alpha = select(1.0, FAINT, behind);
  return vec4f(col * alpha, alpha);
}
`;
function Er(s) {
  switch (s) {
    case "inferno":
      return 1;
    case "coolwarm":
      return 2;
    case "turbo":
      return 3;
    default:
      return 0;
  }
}
function Mr(s) {
  switch (s) {
    case "warning":
      return 1;
    case "info":
      return 2;
    default:
      return 0;
  }
}
function zr(s) {
  switch (s) {
    case "warning":
      return [0.769, 0.482, 0.078];
    // #C47B14
    case "info":
      return [0.149, 0.651, 0.784];
    // #26A6C8
    default:
      return [0.788, 0.165, 0.165];
  }
}
function ni(s) {
  return typeof s.center == "number" &&
    Number.isFinite(s.center) &&
    s.center > s.min &&
    s.center < s.max
    ? s.center
    : s.colormap === "coolwarm" && s.min < 0 && s.max > 0
      ? 0
      : 0.5 * (s.min + s.max);
}
function ut(s, e, n, t, i) {
  return !Number.isFinite(s) || !Number.isFinite(e) || !Number.isFinite(n) || !(n > e)
    ? 0.5
    : t === "coolwarm" && Number.isFinite(i) && i > e && i < n
      ? s <= i
        ? Math.min(0.5, Math.max(0, (0.5 * (s - e)) / (i - e)))
        : Math.min(1, Math.max(0.5, 0.5 + (0.5 * (s - i)) / (n - i)))
      : Math.min(1, Math.max(0, (s - e) / (n - e)));
}
const Tr = [
    [0.267, 49e-4, 0.3294],
    [0.2826, 0.1409, 0.4575],
    [0.2539, 0.2653, 0.5299],
    [0.2068, 0.3718, 0.5531],
    [0.1636, 0.4711, 0.5581],
    [0.1276, 0.5669, 0.5506],
    [0.1347, 0.6586, 0.5176],
    [0.2669, 0.7488, 0.4406],
    [0.4775, 0.8214, 0.3182],
    [0.7414, 0.8734, 0.1496],
    [0.9932, 0.9062, 0.1439],
  ],
  Pr = [
    [15e-4, 5e-4, 0.0139],
    [0.0874, 0.0446, 0.2248],
    [0.2582, 0.0386, 0.4064],
    [0.4163, 0.0902, 0.4329],
    [0.5783, 0.148, 0.4044],
    [0.7357, 0.2159, 0.3302],
    [0.865, 0.3168, 0.2261],
    [0.9545, 0.4687, 0.119],
    [0.9876, 0.6453, 0.0399],
    [0.9644, 0.8439, 0.2734],
    [0.9884, 0.9984, 0.6449],
  ],
  Fr = [
    [0.2298, 0.2987, 0.7537],
    [0.3827, 0.506, 0.9163],
    [0.5529, 0.6902, 0.9961],
    [0.7222, 0.8141, 0.9765],
    [0.8654, 0.8654, 0.8654],
    [0.9592, 0.7686, 0.6784],
    [0.957, 0.5961, 0.4784],
    [0.8706, 0.3765, 0.302],
    [0.7057, 0.0156, 0.1502],
  ];
function Vn(s, e) {
  const n = s.length - 1,
    t = Math.min(1, Math.max(0, e)) * n,
    i = Math.min(Math.floor(t), n - 1),
    a = t - i,
    r = s[i],
    o = s[i + 1];
  return [r[0] + (o[0] - r[0]) * a, r[1] + (o[1] - r[1]) * a, r[2] + (o[2] - r[2]) * a];
}
function ft(s, e) {
  const n = Math.min(1, Math.max(0, e));
  if (s === "inferno") return Vn(Pr, n);
  if (s === "coolwarm") return Vn(Fr, n);
  if (s === "turbo") {
    const t = n * n,
      i = t * n,
      a = t * t,
      r = a * n,
      o =
        0.13572138 +
        4.6153926 * n -
        42.66032258 * t +
        132.13108234 * i -
        152.94239396 * a +
        59.28637943 * r,
      l =
        0.09140261 +
        2.19418839 * n +
        4.84296658 * t -
        14.18503333 * i +
        4.27729857 * a +
        2.82956604 * r,
      u =
        0.1066733 +
        12.64194608 * n -
        60.58204836 * t +
        110.36276771 * i -
        89.90310912 * a +
        27.34824973 * r;
    return [Math.min(1, Math.max(0, o)), Math.min(1, Math.max(0, l)), Math.min(1, Math.max(0, u))];
  }
  return Vn(Tr, n);
}
function Rr(s) {
  const n = 10 ** Math.floor(Math.log10(Math.abs(s))),
    t = s / n;
  return (t <= 1.5 ? 1 : t <= 3 ? 2 : t <= 7 ? 5 : 10) * n;
}
function as(s) {
  return !Number.isFinite(s) || s <= 0 || s >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(s)));
}
function rs(s, e) {
  const t = (Math.abs(s) < 0.5 * 10 ** -e ? 0 : s).toFixed(e);
  return t.startsWith("-") ? `−${t.slice(1)}` : t;
}
function Br(s, e, n, t, i = 5) {
  if (!Number.isFinite(s) || !Number.isFinite(e)) return [{ t: 0.5, label: "—" }];
  const a = e - s;
  if (!(a > 1e-12)) return [{ t: 0.5, label: rs(s, as(Math.max(Math.abs(s), 1) * 0.1)) }];
  const r = Rr(a / Math.max(1, i - 1));
  let o = as(r);
  o === 0 && a < 10 && (o = 1);
  const l = Math.ceil(s / r),
    u = Math.floor(e / r),
    f = 0.16 * a,
    c = [s];
  if (u >= l && u - l <= 12)
    for (let h = l; h <= u; h++) {
      const p = h * r;
      p > s + f && p < e - f && c.push(p);
    }
  (c.push(e),
    n === "coolwarm" &&
      Number.isFinite(t) &&
      t > s + f &&
      t < e - f &&
      c.every((h) => Math.abs(h - t) > 0.12 * a) &&
      (c.push(t), c.sort((h, p) => h - p)));
  const d = [];
  for (const h of c) {
    const p = ut(h, s, e, n, t),
      m = Math.abs(h - s) <= 1e-12 * Math.max(a, 1) || Math.abs(h - e) <= 1e-12 * Math.max(a, 1);
    let g = o;
    if (m && g < 4) {
      const b = 10 ** g;
      Math.abs(h - Math.round(h * b) / b) > 1e-3 * a && (g += 1);
    }
    const v = rs(h, g),
      w = d[d.length - 1];
    (w && (w.label === v || Math.abs(p - w.t) < 0.13)) || d.push({ t: p, label: v });
  }
  return d;
}
async function to(s) {
  const e = new Uint8Array(s);
  if (e.length >= 4 && e[0] === 73 && e[1] === 78 && e[2] === 75 && e[3] === 86) {
    if (e.length < 16) throw new Error("INKV payload shorter than 16-byte header");
    const n = new DataView(s),
      t = n.getUint32(4, !0);
    if (t !== 1) throw new Error(`Unsupported INKV version ${t}`);
    const i = n.getUint32(8, !0),
      a = n.getUint32(12, !0),
      r = 16 + Math.ceil(i / 16) * 16;
    if (r + a > e.length) throw new Error("Truncated INKV payload");
    const [o, l] = await Promise.all([Tn(e.subarray(16, 16 + i)), Tn(e.subarray(r, r + a))]),
      u = JSON.parse(new TextDecoder().decode(o));
    if (l.byteLength % 4) throw new Error("Partial INKV float");
    const f = new Float32Array(l.buffer, l.byteOffset, l.byteLength / 4),
      c = (p, m) => {
        if (
          !Number.isSafeInteger(p) ||
          p < 0 ||
          !Number.isSafeInteger(m) ||
          m < 0 ||
          p + m > f.length
        )
          throw new Error("Invalid INKV float range");
        return f.subarray(p, p + m);
      },
      d = u.scalar
        ? {
            units: u.scalar.units ?? "",
            min: u.scalar.min,
            max: u.scalar.max,
            center: u.scalar.center ?? null,
            colormap: u.scalar.colormap ?? "viridis",
            opacity: u.scalar.opacity ?? 1,
            volume: u.scalar.volume
              ? {
                  origin_mm: u.scalar.volume.origin_mm,
                  step_mm: u.scalar.volume.step_mm,
                  dims: u.scalar.volume.dims,
                  values: c(u.scalar.volume.float_offset, u.scalar.volume.float_len).slice(),
                }
              : null,
            part_values: u.scalar.part_values ?? {},
            part_filter: u.scalar.part_filter ?? [],
            fluid: !!u.scalar.fluid,
          }
        : null,
      h = (u.polylines ?? []).map((p) => {
        const m = [],
          g = Number(p.points_offset ?? 0),
          v = Number(p.point_count ?? 0),
          w = c(g, v * 3);
        for (let A = 0; A < w.length; A += 3) m.push([w[A], w[A + 1], w[A + 2]]);
        const b = Number(p.values_offset ?? 0),
          k = Number(p.value_count ?? 0),
          x = Array.from(c(b, k));
        return {
          points_mm: m,
          values: x,
          colormap: p.colormap ?? "viridis",
          min: Number(p.min ?? 0),
          max: Number(p.max ?? 1),
          color: p.color ?? [0.106, 0.478, 0.62],
          radius_mm: Number(p.radius_mm ?? 0.4),
          directed: !!p.directed,
          animated: !!p.animated,
        };
      });
    return {
      id: u.id,
      title: u.title,
      visible: u.visible ?? !0,
      scalar: d,
      vectors: u.vectors ?? [],
      polylines: h,
      witnesses: u.witnesses ?? [],
    };
  }
  return JSON.parse(new TextDecoder().decode(e));
}
function Lr(s) {
  const e = [];
  for (let n = 0; n <= 10; n++) {
    const t = 1 - n / 10,
      [i, a, r] = ft(s, t);
    e.push(
      `rgb(${Math.round(i * 255)}, ${Math.round(a * 255)}, ${Math.round(r * 255)}) ${n * 10}%`,
    );
  }
  return `linear-gradient(to bottom, ${e.join(", ")})`;
}
const os = 64,
  fn = 16,
  Or = 4294967295;
function Xn(s, e) {
  let n = e.length;
  for (; n > 0 && e[n - 1] === "/";) n--;
  const t = e.slice(0, n);
  return t ? (s.startsWith(t) ? s.length === t.length || s[t.length] === "/" : !1) : !0;
}
function Gr() {
  const s = new Float32Array(fn * 6 * 4);
  let e = 0;
  for (let n = 0; n < fn; n++) {
    const t = (2 * Math.PI * n) / fn,
      i = (2 * Math.PI * (n + 1)) / fn,
      [a, r] = [Math.cos(t), Math.sin(t)],
      [o, l] = [Math.cos(i), Math.sin(i)],
      u = [
        [a, r, 0],
        [o, l, 0],
        [a, r, 1],
        [o, l, 0],
        [o, l, 1],
        [a, r, 1],
      ];
    for (const [f, c, d] of u) ((s[e++] = f), (s[e++] = c), (s[e++] = d), (s[e++] = 0));
  }
  return s;
}
class Nr {
  device;
  scalarPipe = null;
  surfPipe = null;
  polyPipes = null;
  loading = !1;
  destroyed = !1;
  scalarLayout;
  surfLayout;
  polyLayout;
  polyCompLayout;
  scalarUniform;
  surfUniform;
  polyView;
  polyMesh;
  polyVerts = fn * 6;
  volBuf;
  partValsBuf;
  masksBuf;
  witBuf;
  prevSumBuf = null;
  prevSumPixels = 0;
  polyInstBuf = null;
  polyInstCap = 0;
  polyDepthTex = null;
  polyMsaaTex = null;
  polyResolveTex = null;
  polyCompGroup = null;
  polyDepthSize = [0, 0];
  scalarGroup = null;
  surfGroup = null;
  polyGroup = null;
  boundGbuf = null;
  boundVeilBuf = null;
  boundImageBuf = null;
  overlays = [];
  focusedWitness = null;
  activeScalar = null;
  vectors = [];
  segments = [];
  partPaths = [];
  scalarFlags = 0;
  scalarOrigin = [0, 0, 0];
  scalarStep = [1, 1, 1];
  scalarDims = [0, 0, 0];
  maskWords = 1;
  partValsLen = 0;
  witnessCount = 0;
  dirtyGpu = !1;
  constructor(e) {
    this.device = e;
    const n = (a, r, o) => ({
      binding: a,
      visibility: o,
      buffer: { type: r },
    });
    ((this.scalarLayout = e.createBindGroupLayout({
      label: "sim-scalar",
      entries: [
        n(0, "uniform", GPUShaderStage.COMPUTE),
        n(1, "uniform", GPUShaderStage.COMPUTE),
        n(2, "uniform", GPUShaderStage.COMPUTE),
        n(3, "read-only-storage", GPUShaderStage.COMPUTE),
        n(4, "read-only-storage", GPUShaderStage.COMPUTE),
        n(5, "read-only-storage", GPUShaderStage.COMPUTE),
        n(6, "read-only-storage", GPUShaderStage.COMPUTE),
        n(7, "storage", GPUShaderStage.COMPUTE),
        n(8, "storage", GPUShaderStage.COMPUTE),
        n(9, "read-only-storage", GPUShaderStage.COMPUTE),
      ],
    })),
      (this.surfLayout = e.createBindGroupLayout({
        label: "sim-overlay",
        entries: [
          n(0, "uniform", GPUShaderStage.FRAGMENT),
          n(1, "uniform", GPUShaderStage.FRAGMENT),
          n(2, "read-only-storage", GPUShaderStage.FRAGMENT),
          n(3, "read-only-storage", GPUShaderStage.FRAGMENT),
        ],
      })),
      (this.polyLayout = e.createBindGroupLayout({
        label: "polylines",
        entries: [
          n(0, "uniform", GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT),
          n(1, "read-only-storage", GPUShaderStage.FRAGMENT),
          n(2, "uniform", GPUShaderStage.FRAGMENT),
          n(3, "read-only-storage", GPUShaderStage.FRAGMENT),
        ],
      })),
      (this.polyCompLayout = e.createBindGroupLayout({
        label: "polylines-comp",
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.FRAGMENT,
            texture: { sampleType: "unfilterable-float" },
          },
        ],
      })),
      (this.scalarUniform = e.createBuffer({
        label: "sim-sc-u",
        size: 80,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })),
      (this.surfUniform = e.createBuffer({
        label: "sim-ov-u",
        size: 48,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })),
      (this.polyView = e.createBuffer({
        label: "poly-view",
        size: 80,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })));
    const t = Gr();
    ((this.polyMesh = e.createBuffer({
      label: "poly-mesh",
      size: t.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    })),
      e.queue.writeBuffer(this.polyMesh, 0, t));
    const i = (a, r) =>
      e.createBuffer({
        label: a,
        size: r,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    ((this.volBuf = i("sim-vol", 16)),
      (this.partValsBuf = i("sim-pvals", 16)),
      (this.masksBuf = i("sim-masks", 16)),
      (this.witBuf = i("sim-wit", 64)));
  }
  hasScalar() {
    return (this.scalarFlags & 1) !== 0;
  }
  hasWitnesses() {
    return this.witnessCount > 0;
  }
  hasPolylines() {
    return this.segments.length > 0;
  }
  hasPostOverlay() {
    return this.hasWitnesses() || this.hasPolylines();
  }
  isActive() {
    return this.hasScalar() || this.hasPostOverlay() || this.vectors.length > 0;
  }
  setPartPaths(e) {
    ((this.partPaths = e), this.overlays.length > 0 && (this.dirtyGpu = !0));
  }
  setOverlays(e, n) {
    ((this.overlays = e.map((t) => ({ ...t }))),
      (this.dirtyGpu = !0),
      this.rebuildCpuAndBuffers(),
      this.isActive() && this.ensurePipes(n));
  }
  setFocusedWitness(e, n) {
    ((this.focusedWitness = e),
      (this.dirtyGpu = !0),
      this.rebuildCpuAndBuffers(),
      this.isActive() && this.ensurePipes(n));
  }
  invalidateScene() {
    ((this.scalarGroup = null),
      (this.surfGroup = null),
      (this.polyGroup = null),
      (this.boundGbuf = null),
      (this.boundVeilBuf = null),
      (this.boundImageBuf = null));
  }
  destroy() {
    ((this.destroyed = !0),
      this.scalarUniform.destroy(),
      this.surfUniform.destroy(),
      this.polyView.destroy(),
      this.polyMesh.destroy(),
      this.volBuf.destroy(),
      this.partValsBuf.destroy(),
      this.masksBuf.destroy(),
      this.witBuf.destroy(),
      this.prevSumBuf?.destroy(),
      this.polyInstBuf?.destroy(),
      this.polyDepthTex?.destroy(),
      this.polyMsaaTex?.destroy(),
      this.polyResolveTex?.destroy());
  }
  ensurePipes(e) {
    if ((this.scalarPipe && this.surfPipe && this.polyPipes) || this.loading || this.destroyed)
      return;
    this.loading = !0;
    const n = this.device.createShaderModule({ label: "sim-scalar", code: Sr }),
      t = this.device.createShaderModule({ label: "sim-overlay", code: Ar }),
      i = this.device.createShaderModule({ label: "polylines", code: Ir }),
      a = this.device.createShaderModule({
        label: "polylines-comp",
        code: `@group(0) @binding(0) var poly_tex: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let x = select(-1.0, 3.0, i == 1u);
  let y = select(-1.0, 3.0, i == 2u);
  return vec4f(x, y, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return textureLoad(poly_tex, vec2i(pos.xy), 0);
}`,
      }),
      r = this.device.createPipelineLayout({
        label: "sim-scalar",
        bindGroupLayouts: [this.scalarLayout],
      }),
      o = this.device.createPipelineLayout({
        label: "sim-overlay",
        bindGroupLayouts: [this.surfLayout],
      }),
      l = this.device.createPipelineLayout({
        label: "polylines",
        bindGroupLayouts: [this.polyLayout],
      }),
      u = this.device.createPipelineLayout({
        label: "polylines-comp",
        bindGroupLayouts: [this.polyCompLayout],
      }),
      f = [
        {
          arrayStride: 16,
          stepMode: "vertex",
          attributes: [{ format: "float32x4", offset: 0, shaderLocation: 0 }],
        },
        {
          arrayStride: os,
          stepMode: "instance",
          attributes: [
            { format: "float32x4", offset: 0, shaderLocation: 1 },
            { format: "float32x4", offset: 16, shaderLocation: 2 },
            { format: "float32x4", offset: 32, shaderLocation: 3 },
            { format: "float32x4", offset: 48, shaderLocation: 4 },
          ],
        },
      ],
      c = {
        color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
      },
      d = {
        color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
      };
    Promise.all([
      this.device.createComputePipelineAsync({
        label: "sim-scalar",
        layout: r,
        compute: { module: n, entryPoint: "cs" },
      }),
      this.device.createRenderPipelineAsync({
        label: "sim-overlay",
        layout: o,
        vertex: { module: t, entryPoint: "vs" },
        fragment: { module: t, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: c }] },
        primitive: { topology: "triangle-list" },
      }),
      this.device.createRenderPipelineAsync({
        label: "polylines-depth",
        layout: l,
        vertex: { module: i, entryPoint: "vs", buffers: f },
        fragment: {
          module: i,
          entryPoint: "fs",
          targets: [{ format: "rgba8unorm", writeMask: 0 }],
        },
        primitive: { topology: "triangle-list", cullMode: "back" },
        depthStencil: { format: "depth32float", depthWriteEnabled: !0, depthCompare: "greater" },
        multisample: { count: 4 },
      }),
      this.device.createRenderPipelineAsync({
        label: "polylines-color",
        layout: l,
        vertex: { module: i, entryPoint: "vs", buffers: f },
        fragment: { module: i, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] },
        primitive: { topology: "triangle-list", cullMode: "back" },
        depthStencil: { format: "depth32float", depthWriteEnabled: !1, depthCompare: "equal" },
        multisample: { count: 4 },
      }),
      this.device.createRenderPipelineAsync({
        label: "polylines-comp",
        layout: u,
        vertex: { module: a, entryPoint: "vs" },
        fragment: { module: a, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: d }] },
        primitive: { topology: "triangle-list" },
      }),
    ])
      .then(([h, p, m, g, v]) => {
        ((this.loading = !1),
          !this.destroyed &&
            ((this.scalarPipe = h), (this.surfPipe = p), (this.polyPipes = [m, g, v]), e()));
      })
      .catch(() => {
        this.loading = !1;
      });
  }
  uploadU32(e, n, t) {
    e.destroy();
    const i = Math.max(16, t.byteLength),
      a = this.device.createBuffer({
        label: n,
        size: i,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    return (this.device.queue.writeBuffer(a, 0, t.buffer, t.byteOffset, t.byteLength), a);
  }
  rebuildCpuAndBuffers() {
    ((this.dirtyGpu = !1),
      (this.activeScalar = null),
      (this.scalarFlags = 0),
      (this.scalarOrigin = [0, 0, 0]),
      (this.scalarStep = [1, 1, 1]),
      (this.scalarDims = [0, 0, 0]),
      (this.segments = []),
      (this.vectors = []));
    const e = this.partPaths.length,
      n = Math.max(1, Math.ceil(e / 32));
    ((this.maskWords = n), (this.partValsLen = e));
    for (const c of this.overlays)
      c.visible !== !1 && c.scalar && (this.activeScalar = { title: c.title, scalar: c.scalar });
    const t = new Array(n).fill(0);
    let i = new Uint32Array([2143289344, 2143289344, 2143289344, 2143289344]);
    const a = new Float32Array(Math.max(1, e));
    if ((a.fill(NaN), this.activeScalar)) {
      const c = this.activeScalar.scalar;
      let d = 1;
      if (c.volume && c.volume.dims.every((h) => h > 0) && c.volume.values.length > 0) {
        ((d |= 2),
          (this.scalarOrigin = c.volume.origin_mm),
          (this.scalarStep = c.volume.step_mm),
          (this.scalarDims = c.volume.dims));
        const h =
          c.volume.values instanceof Float32Array && c.volume.values.buffer instanceof ArrayBuffer
            ? c.volume.values
            : new Float32Array(c.volume.values);
        i = new Uint32Array(h.buffer, h.byteOffset, h.length);
      }
      if (c.part_values && Object.keys(c.part_values).length > 0 && e > 0) {
        d |= 4;
        const h = Object.entries(c.part_values);
        for (let p = 0; p < e; p++) {
          const m = this.partPaths[p];
          if (Object.hasOwn(c.part_values, m)) a[p] = c.part_values[m];
          else {
            const g = h.find(([v]) => Xn(m, v));
            g && (a[p] = g[1]);
          }
        }
      }
      if (c.part_filter && c.part_filter.length > 0 && e > 0) {
        d |= 8;
        for (let h = 0; h < e; h++)
          c.part_filter.some((p) => Xn(this.partPaths[h], p)) && (t[h >>> 5] |= 1 << (h & 31));
      }
      (c.fluid && (d |= 16), (this.scalarFlags = d));
    }
    const r = [];
    let o = 0;
    for (const c of this.overlays) {
      if (c.visible === !1) continue;
      const d = !!c.scalar?.fluid;
      for (const h of c.vectors ?? [])
        this.vectors.push({
          from: [h.origin_mm[0], h.origin_mm[1], h.origin_mm[2]],
          to: [
            h.origin_mm[0] + h.vector_mm[0],
            h.origin_mm[1] + h.vector_mm[1],
            h.origin_mm[2] + h.vector_mm[2],
          ],
          color: h.color,
        });
      for (const h of c.polylines ?? []) {
        if (!h.points_mm || h.points_mm.length < 2) continue;
        const p = !!(h.values && h.values.length === h.points_mm.length),
          m = h.colormap ?? "viridis",
          g = h.min ?? 0,
          v = h.max ?? 1,
          w = m === "coolwarm" && g < 0 && v > 0 ? 0 : 0.5 * (g + v),
          b = h.color ?? [0.106, 0.478, 0.62],
          k = (h.directed ? 1 : 0) | (h.animated ? 2 : 0),
          x = Math.max(0.05, h.radius_mm ?? 0.4),
          A = Math.max(x * 34, 4.2);
        let P = ((o * 0.61803399) % 1) * A;
        o++;
        for (let y = 0; y + 1 < h.points_mm.length; y++) {
          const B = h.points_mm[y],
            I = h.points_mm[y + 1],
            F = Math.hypot(I[0] - B[0], I[1] - B[1], I[2] - B[2]);
          if (!(F > 1e-6 && Number.isFinite(F))) continue;
          const M = p ? ft(m, ut(h.values[y], g, v, m, w)) : b,
            G = p ? ft(m, ut(h.values[y + 1], g, v, m, w)) : b;
          (this.segments.push({ a: B, b: I, c0: M, c1: G, radius: x, s0: P, s1: P + F, flags: k }),
            (P += F));
        }
      }
      for (const h of c.witnesses ?? []) {
        const p = h.geometry.kind === "segment",
          m = h.geometry.kind === "segment" ? h.geometry.a_mm : h.geometry.at_mm,
          g = h.geometry.kind === "segment" ? h.geometry.b_mm : h.geometry.at_mm,
          v =
            this.focusedWitness !== null &&
            this.focusedWitness[0] === c.id &&
            this.focusedWitness[1] === h.id;
        let w = Or;
        if (h.parts && h.parts.length > 0 && e > 0) {
          w = t.length;
          const k = new Array(n).fill(0);
          for (let x = 0; x < e; x++)
            h.parts.some((A) => Xn(this.partPaths[x], A)) && (k[x >>> 5] |= 1 << (x & 31));
          t.push(...k);
        }
        const b = d && h.severity === "info" ? [0.96, 0.97, 0.99] : zr(h.severity);
        if (
          (r.push(
            m[0],
            m[1],
            m[2],
            Math.max(0.25, h.radius_mm),
            g[0],
            g[1],
            g[2],
            p ? 1 : 0,
            b[0],
            b[1],
            b[2],
            v ? 0.44 : 0.28,
            Mr(h.severity),
            w,
            v ? 1 : 0,
            0,
          ),
          p)
        ) {
          const k = Math.hypot(g[0] - m[0], g[1] - m[1], g[2] - m[2]);
          if (k > 1e-4 && Number.isFinite(k)) {
            const x = Math.min(
              Math.max(0.08, h.radius_mm * 0.12),
              Math.min(0.3, Math.max(0.08, k * 0.14)),
            );
            this.segments.push({ a: m, b: g, c0: b, c1: b, radius: x, s0: 0, s1: k, flags: 0 });
          }
        }
      }
    }
    this.witnessCount = r.length / 16;
    const l = new ArrayBuffer(Math.max(1, this.witnessCount) * 64),
      u = new Float32Array(l),
      f = new Uint32Array(l);
    for (let c = 0; c < this.witnessCount; c++) {
      const d = c * 16;
      for (let h = 0; h < 12; h++) u[d + h] = r[d + h];
      for (let h = 12; h < 16; h++) f[d + h] = r[d + h] >>> 0;
    }
    ((this.volBuf = this.uploadU32(this.volBuf, "sim-vol", i)),
      (this.partValsBuf = this.uploadU32(this.partValsBuf, "sim-pvals", new Uint32Array(a.buffer))),
      (this.masksBuf = this.uploadU32(this.masksBuf, "sim-masks", new Uint32Array(t))),
      (this.witBuf = this.uploadU32(this.witBuf, "sim-wit", new Uint32Array(l))),
      (this.scalarGroup = null),
      (this.surfGroup = null));
  }
  encodeScalar(e, n, t, i, a, r, o, l, u) {
    if (
      (this.dirtyGpu && this.rebuildCpuAndBuffers(),
      !this.hasScalar() || !this.scalarPipe || !this.activeScalar)
    )
      return;
    ((!this.prevSumBuf || this.prevSumPixels < o) &&
      (this.prevSumBuf?.destroy(),
      (this.prevSumPixels = Math.max(1, o)),
      (this.prevSumBuf = this.device.createBuffer({
        label: "sim-prev-sum",
        size: this.prevSumPixels * 16,
        usage: GPUBufferUsage.STORAGE,
      })),
      (this.scalarGroup = null)),
      (this.boundGbuf !== i || this.boundVeilBuf !== a) &&
        ((this.scalarGroup = null),
        (this.surfGroup = null),
        (this.polyGroup = null),
        (this.boundGbuf = i),
        (this.boundVeilBuf = a)),
      this.boundImageBuf !== r && ((this.scalarGroup = null), (this.boundImageBuf = r)),
      this.scalarGroup ||
        (this.scalarGroup = this.device.createBindGroup({
          label: "sim-scalar",
          layout: this.scalarLayout,
          entries: [
            { binding: 0, resource: { buffer: this.scalarUniform } },
            { binding: 1, resource: { buffer: n } },
            { binding: 2, resource: { buffer: t } },
            { binding: 3, resource: { buffer: i } },
            { binding: 4, resource: { buffer: this.volBuf } },
            { binding: 5, resource: { buffer: this.partValsBuf } },
            { binding: 6, resource: { buffer: this.masksBuf } },
            { binding: 7, resource: { buffer: r } },
            { binding: 8, resource: { buffer: this.prevSumBuf } },
            { binding: 9, resource: { buffer: a } },
          ],
        })));
    const f = this.activeScalar.scalar,
      c = new ArrayBuffer(80),
      d = new Float32Array(c),
      h = new Uint32Array(c);
    ((d[0] = this.scalarOrigin[0]),
      (d[1] = this.scalarOrigin[1]),
      (d[2] = this.scalarOrigin[2]),
      (d[3] = f.min),
      (d[4] = this.scalarStep[0]),
      (d[5] = this.scalarStep[1]),
      (d[6] = this.scalarStep[2]),
      (d[7] = f.max),
      (h[8] = this.scalarDims[0]),
      (h[9] = this.scalarDims[1]),
      (h[10] = this.scalarDims[2]),
      (h[11] = this.scalarFlags),
      (h[12] = Er(f.colormap)),
      (h[13] = o),
      (h[14] = this.maskWords),
      (h[15] = this.partValsLen),
      (d[16] = Math.min(1, Math.max(0, f.opacity ?? 1))),
      (d[17] = ni(f)),
      (d[18] = 0),
      (d[19] = 0),
      this.device.queue.writeBuffer(this.scalarUniform, 0, c));
    const p = e.beginComputePass({ label: "sim-scalar" });
    (p.setPipeline(this.scalarPipe),
      p.setBindGroup(0, this.scalarGroup),
      p.dispatchWorkgroups(Math.ceil(l / 8), Math.ceil(u / 8), 1),
      p.end());
  }
  encode(e, n, t, i, a, r, o, l, u, f, c, d, h, p, m, g, v, w, b, k, x, A = 0) {
    if ((this.dirtyGpu && this.rebuildCpuAndBuffers(), !!this.hasPostOverlay())) {
      if (
        ((this.boundGbuf !== l || this.boundVeilBuf !== u) &&
          ((this.scalarGroup = null),
          (this.surfGroup = null),
          (this.polyGroup = null),
          (this.boundGbuf = l),
          (this.boundVeilBuf = u)),
        this.segments.length > 0 && this.polyPipes)
      ) {
        const [P, y] = t;
        ((!this.polyDepthTex ||
          !this.polyMsaaTex ||
          !this.polyResolveTex ||
          this.polyDepthSize[0] !== P ||
          this.polyDepthSize[1] !== y) &&
          (this.polyDepthTex?.destroy(),
          this.polyMsaaTex?.destroy(),
          this.polyResolveTex?.destroy(),
          (this.polyDepthTex = this.device.createTexture({
            label: "poly-depth",
            size: [P, y, 1],
            sampleCount: 4,
            format: "depth32float",
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          })),
          (this.polyMsaaTex = this.device.createTexture({
            label: "poly-msaa",
            size: [P, y, 1],
            sampleCount: 4,
            format: "rgba8unorm",
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          })),
          (this.polyResolveTex = this.device.createTexture({
            label: "poly-resolve",
            size: [P, y, 1],
            format: "rgba8unorm",
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
          })),
          (this.polyCompGroup = this.device.createBindGroup({
            label: "polylines-comp",
            layout: this.polyCompLayout,
            entries: [{ binding: 0, resource: this.polyResolveTex.createView() }],
          })),
          (this.polyDepthSize = [P, y])),
          this.polyGroup ||
            (this.polyGroup = this.device.createBindGroup({
              label: "polylines",
              layout: this.polyLayout,
              entries: [
                { binding: 0, resource: { buffer: this.polyView } },
                { binding: 1, resource: { buffer: l } },
                { binding: 2, resource: { buffer: o } },
                { binding: 3, resource: { buffer: u } },
              ],
            })));
        const B = this.segments.length * os;
        (!this.polyInstBuf || B > this.polyInstCap) &&
          ((this.polyInstCap = Math.max(B * 2, 1024)),
          this.polyInstBuf?.destroy(),
          (this.polyInstBuf = this.device.createBuffer({
            label: "poly-insts",
            size: this.polyInstCap,
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
          })));
        const I = new Float32Array(this.segments.length * 16);
        for (let M = 0; M < this.segments.length; M++) {
          const G = this.segments[M],
            L = M * 16;
          ((I[L] = G.a[0] - f[0]),
            (I[L + 1] = G.a[1] - f[1]),
            (I[L + 2] = G.a[2] - f[2]),
            (I[L + 3] = G.radius),
            (I[L + 4] = G.b[0] - f[0]),
            (I[L + 5] = G.b[1] - f[1]),
            (I[L + 6] = G.b[2] - f[2]),
            (I[L + 7] = G.s0),
            (I[L + 8] = G.c0[0]),
            (I[L + 9] = G.c0[1]),
            (I[L + 10] = G.c0[2]),
            (I[L + 11] = G.s1),
            (I[L + 12] = G.c1[0]),
            (I[L + 13] = G.c1[1]),
            (I[L + 14] = G.c1[2]),
            (I[L + 15] = G.flags));
        }
        (this.device.queue.writeBuffer(this.polyInstBuf, 0, I),
          this.device.queue.writeBuffer(
            this.polyView,
            0,
            new Float32Array([
              i,
              a,
              A,
              1e-3,
              c[0],
              c[1],
              c[2],
              m * p,
              d[0],
              d[1],
              d[2],
              p,
              h[0],
              h[1],
              h[2],
              x,
              w,
              b,
              g,
              v,
            ]),
          ));
        const F = e.beginRenderPass({
          label: "polylines",
          colorAttachments: [
            {
              view: this.polyMsaaTex.createView(),
              resolveTarget: this.polyResolveTex.createView(),
              loadOp: "clear",
              clearValue: { r: 0, g: 0, b: 0, a: 0 },
              storeOp: "discard",
            },
          ],
          depthStencilAttachment: {
            view: this.polyDepthTex.createView(),
            depthLoadOp: "clear",
            depthClearValue: 0,
            depthStoreOp: "discard",
          },
        });
        if (
          (F.setViewport(0, 0, i, a, 0, 1),
          F.setBindGroup(0, this.polyGroup),
          F.setVertexBuffer(0, this.polyMesh),
          F.setVertexBuffer(1, this.polyInstBuf, 0, B),
          F.setPipeline(this.polyPipes[0]),
          F.draw(this.polyVerts, this.segments.length),
          F.setPipeline(this.polyPipes[1]),
          F.draw(this.polyVerts, this.segments.length),
          F.end(),
          this.polyCompGroup)
        ) {
          const M = e.beginRenderPass({
            label: "polylines-comp",
            colorAttachments: [{ view: n.createView(), loadOp: "load", storeOp: "store" }],
          });
          (M.setViewport(0, 0, i, a, 0, 1),
            M.setScissorRect(0, 0, i, a),
            M.setPipeline(this.polyPipes[2]),
            M.setBindGroup(0, this.polyCompGroup),
            M.draw(3),
            M.end());
        }
      }
      if (this.hasWitnesses() && this.surfPipe) {
        this.surfGroup ||
          (this.surfGroup = this.device.createBindGroup({
            label: "sim-overlay",
            layout: this.surfLayout,
            entries: [
              { binding: 0, resource: { buffer: this.surfUniform } },
              { binding: 1, resource: { buffer: r } },
              { binding: 2, resource: { buffer: l } },
              { binding: 3, resource: { buffer: this.witBuf } },
            ],
          }));
        const P = new ArrayBuffer(48),
          y = new Float32Array(P),
          B = new Uint32Array(P);
        ((y[0] = i),
          (y[1] = a),
          (y[2] = 0),
          (y[3] = k ? 1 : 0),
          (y[4] = w),
          (y[5] = b),
          (y[6] = 0),
          (y[7] = 0),
          (B[8] = this.witnessCount),
          (B[9] = 0),
          (B[10] = 0),
          (B[11] = 0),
          this.device.queue.writeBuffer(this.surfUniform, 0, P));
        const I = e.beginRenderPass({
          label: "sim-overlay",
          colorAttachments: [{ view: n.createView(), loadOp: "load", storeOp: "store" }],
        });
        (I.setViewport(0, 0, i, a, 0, 1),
          I.setPipeline(this.surfPipe),
          I.setBindGroup(0, this.surfGroup),
          I.draw(3),
          I.end());
      }
    }
  }
}
function Dr(s) {
  if (s.length < 2 || s[1] <= s[0]) return null;
  const e = Number(s[1] - s[0]) / 1e6;
  return Number.isFinite(e) && e >= 0.05 && e < 5e3 ? e : null;
}
class Cr {
  constructor(e) {
    ((this.device = e),
      e.features?.has("timestamp-query") === !0 &&
        ((this.frameQuerySet = e.createQuerySet({
          label: "frame-ts",
          type: "timestamp",
          count: 4,
        })),
        (this.frameResolveBuf = e.createBuffer({
          label: "frame-ts-resolve",
          size: 512,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })),
        (this.frameReadBufs = [
          e.createBuffer({
            label: "frame-ts-read-0",
            size: 16,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          }),
          e.createBuffer({
            label: "frame-ts-read-1",
            size: 16,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          }),
        ])));
  }
  frameQuerySet = null;
  frameResolveBuf = null;
  frameReadBufs = null;
  frameBusy = [!1, !1];
  frameSlot = 0;
  /** Profiling (`profilePasses`): each pass its own, timed (none fused), its label in `slots`. */
  profiling = !1;
  profileBusy = !1;
  slots = [];
  querySet = null;
  resolveBuf = null;
  readBuf = null;
  /** The ring's slot a frame is timed in, the ring moved on; -1 where the frames cannot be timed or the slot is still read. */
  takeFrameSlot() {
    if (!this.frameQuerySet || !this.frameReadBufs) return -1;
    const e = this.frameSlot;
    return this.frameBusy[e] ? -1 : ((this.frameSlot = 1 - e), e);
  }
  /** A frame's span in `slot`: from the start of its compute pass to the end of its blit. */
  frameBegin(e) {
    return { querySet: this.frameQuerySet, beginningOfPassWriteIndex: e * 2 };
  }
  frameEnd(e) {
    return { querySet: this.frameQuerySet, endOfPassWriteIndex: e * 2 + 1 };
  }
  /** `slot`'s pair copied for reading (`readFrameMs`). */
  resolveFrame(e, n) {
    const t = n * 256;
    (e.resolveQuerySet(this.frameQuerySet, n * 2, 2, this.frameResolveBuf, t),
      e.copyBufferToBuffer(this.frameResolveBuf, t, this.frameReadBufs[n], 0, 16));
  }
  /** `slot`'s frame's GPU milliseconds once the GPU is done, without blocking a submit. */
  readFrameMs(e) {
    const n = this.frameReadBufs;
    if (!n) return Promise.resolve(null);
    const t = n[e];
    return (
      (this.frameBusy[e] = !0),
      Promise.resolve(t.mapAsync(GPUMapMode.READ, 0, 16))
        .then(() => {
          const i = new BigUint64Array(t.getMappedRange(0, 16).slice(0));
          return (t.unmap(), Dr(i));
        })
        .catch(() => null)
        .finally(() => {
          this.frameBusy[e] = !1;
        })
    );
  }
  /** A compute pass of its own (`label`), timed while profiling (up to 32 passes). */
  passDesc(e) {
    if (!this.profiling || !this.querySet || this.slots.length >= 32) return { label: e };
    const n = this.slots.length;
    return (
      this.slots.push(e),
      {
        label: e,
        timestampWrites: {
          querySet: this.querySet,
          beginningOfPassWriteIndex: n * 2,
          endOfPassWriteIndex: n * 2 + 1,
        },
      }
    );
  }
  /**
   * Each pass `draw` encodes timed, after `settle` (the frames already on the GPU done, none of
   * them timed): its GPU milliseconds by label, and their total (none without `timestamp-query`).
   */
  async profile(e, n) {
    if (this.profileBusy || !this.device.features?.has("timestamp-query")) return {};
    this.profileBusy = !0;
    try {
      return await this.measure(e, n);
    } finally {
      this.profileBusy = !1;
    }
  }
  async measure(e, n) {
    (this.querySet ||
      ((this.querySet = this.device.createQuerySet({ type: "timestamp", count: 64 })),
      (this.resolveBuf = this.device.createBuffer({
        label: "ts-resolve",
        size: 512,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      })),
      (this.readBuf = this.device.createBuffer({
        label: "ts-read",
        size: 512,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }))),
      await e(),
      (this.slots = []),
      (this.profiling = !0));
    try {
      await n();
    } finally {
      this.profiling = !1;
    }
    const t = this.slots.length;
    if (t === 0) return {};
    const i = this.device.createCommandEncoder({ label: "ts-resolve" });
    (i.resolveQuerySet(this.querySet, 0, t * 2, this.resolveBuf, 0),
      i.copyBufferToBuffer(this.resolveBuf, 0, this.readBuf, 0, t * 16),
      this.device.queue.submit([i.finish()]),
      await this.readBuf.mapAsync(GPUMapMode.READ, 0, t * 16));
    const a = new BigUint64Array(this.readBuf.getMappedRange(0, t * 16).slice(0));
    this.readBuf.unmap();
    const r = {};
    let o = 0;
    for (let l = 0; l < t; l++) {
      const u = Number(a[l * 2 + 1] - a[l * 2]),
        f = Math.max(0, u / 1e6),
        c = this.slots[l];
      ((r[c] = +((r[c] ?? 0) + f).toFixed(3)), (o += f));
    }
    return ((r.totalGpuMs = +o.toFixed(3)), r);
  }
  destroy() {
    (this.querySet?.destroy(),
      this.resolveBuf?.destroy(),
      this.readBuf?.destroy(),
      this.frameQuerySet?.destroy(),
      this.frameResolveBuf?.destroy(),
      this.frameReadBufs?.[0].destroy(),
      this.frameReadBufs?.[1].destroy());
  }
}
class Ur {
  device;
  context;
  format;
  fused;
  studio;
  canvas;
  state = null;
  /** The scene and camera pose most recently traced into `gbuf` (so `pick()` stays exact across deltas). */
  gbufState = null;
  gbufPose = null;
  hasFormulas = !1;
  roots = [Ie, Ie];
  irecAt = 0;
  looksAt = 0;
  pipes;
  // Scene GPU buffers
  camBuf;
  layBuf;
  litBuf;
  roundBuf;
  flayBuf;
  geoBuf = null;
  geoHiTex = null;
  geoHiView = null;
  geoSplit = 0;
  geoHiWords = null;
  tablesBuf = null;
  tablesCapBytes = 0;
  instBuf = null;
  selectedBuf = null;
  selectedWords = new Uint32Array(1);
  selectedCount = 0;
  selectedSet = /* @__PURE__ */ new Set();
  overridesDirty = !1;
  motionDirty = !1;
  /** The timeline moved the moving instances since the tables were last refit (`setTime`). */
  timeMotionDirty = !1;
  /** Bumped whenever an override's `transform`/`offset` alone changes (the history is carried across it). */
  overrideTransformVersion = 0;
  /** Instances whose override placement changed since the tables were last refit. */
  dirtyOverrideInsts = /* @__PURE__ */ new Set();
  pendingMoments = null;
  pendingComposite = !1;
  // Frame GPU buffers
  gbuf = null;
  veilBuf = null;
  imageBuf = null;
  todoBuf = null;
  leftBuf = null;
  fmemBuf = null;
  fatomBuf = null;
  fargsBuf;
  roomPixels = 0;
  fcap = 0;
  passes = Bs();
  /** The formulas' groups the walk bins its boxes by (`FormulaPasses.directBin`), written at the end of `fmem`. */
  directLut = null;
  /** Where in `fmem` (words) the group bytes begin: the two words after them say how many and where. */
  fmemLutAt = 0;
  /** The eye's passes are made with LOD proxies (common.wgsl `USE_LOD`): `setLod` away from 'auto' wants them. */
  eyeLod = !1;
  /** The floor's ambient shade (ground.ts): its map, and whether a part has moved since it was made. */
  ground;
  groundDirty = !0;
  /** AO's passes and filters, made the first time AO is on for a scene (`ensureAo`): the generation they are made for. */
  aoLoadingGen = -1;
  aoJobs = null;
  aoFilters;
  // Temporal body and blocker guesses from the picture before (lit/pre.rs `Pre`), a moving picture's
  // and a big model's resting samples': written by `seedPipe` into `seedTex` (`r32uint`), read by
  // the eye and the lamp (binding 32, 0 storage slots).
  seedPipe;
  seedCamBuf;
  seedTex = null;
  seedGroup = null;
  // The picture before, whose eye's answers seed the next moving or resting picture (null: none to use).
  seedFrom = null;
  // The last frame planned read guesses from `seedTex` (written then, or kept from the one before).
  seedsLive = !1;
  // Display composite + Temporal Super-Resolution (TAA) + blit (0 storage writes in fragment!)
  display;
  nativeHiRes = !0;
  lowPowerMode = "auto";
  quality = "auto";
  resolvedQuality = Js;
  onQualityChange = null;
  auto = new ei();
  spikeHeld = !1;
  // the last moving frame was a spike
  hiResTiles = [];
  hiResTileIdx = 0;
  hiResValid = !1;
  hiResGbufDirty = !1;
  /** Per instance, how it moved since the history (nav.ts `rigidMotion`): written only when parts moved. */
  motionBuf;
  motionWords = new Float32Array(0);
  /** Where the instances were in the history's frame (a model whose parts move); null: not known. */
  prevXf = null;
  arrows;
  simOverlay;
  slicePlane = null;
  // Camera & interaction state
  pose = { eye: [0, -500, 300], yaw: -55, pitch: 30 };
  center = [0, 0, 0];
  radius = 200;
  presetIndex = 0;
  selectedInst = -1;
  playing = !1;
  autoLoop = !0;
  time = 0;
  dirty = !0;
  dirtyEpoch = 0;
  /** A stationary hit survives changes to lighting alone. */
  pickEpoch = 0;
  lastMoveAt = -1 / 0;
  lastNonDragAt = -1 / 0;
  restSample = 0;
  movingScale = 0.75;
  /** AO as `setAo` asked (null: as the quality draws it, `QUALITY[..].ao`). */
  aoOverride = null;
  lodMode = "auto";
  lastLodRad = 0;
  renderW = 0;
  renderH = 0;
  dispW = 0;
  dispH = 0;
  movingFrame = 0;
  lastJitter = [0, 0];
  orthographic = !1;
  lastOrthoDistance = 0;
  lastRenderPose = null;
  lastRenderAspect = 1;
  histIdx = 0;
  histValid = !1;
  prevCam = null;
  shaderCompileMs = 0;
  uploadMs = 0;
  lastFrameMs = 0;
  /** Latest pipelined resting sample's measured duration (ms; GPU timestamp when available), cleared on move. */
  lastRestMs = null;
  inFlight = !1;
  /** Number of callers awaiting `idle()` (e.g. background shader swap); pauses new frames so swaps never starve. */
  idlePending = 0;
  inFlightWaiters = [];
  idleDoneWaiters = [];
  bgCompileActive = 0;
  /** Begins the scene's background compiles, which wait for its first picture (`loadBundle`); null once begun. */
  afterFirstPicture = null;
  /** The `pickEpoch` the scene's last resting picture (or its first of any kind) was drawn for; -1: none yet (`step`). */
  previewEpoch = -1;
  /** The interpreter's picture stays as shown while the compiled passes are made (`loadBundle`): `step` draws what `markDirty` asks alone. */
  previewHeld = !1;
  bgCompileWaiters = [];
  // Moving and fast resting frames still on the GPU, oldest first (at most MOVING_IN_FLIGHT): a
  // pipelined frame returns right after `queue.submit()`, and the next waits only when the budget
  // is full, so the GPU is never left idle while the browser reports completion (Dawn's wakeup).
  pendingWork = [];
  restStatPending = [];
  lastGpuDoneAt = 0;
  pickPending = !1;
  smoothMs = 8;
  generation = 0;
  destroyed = !1;
  bgUpgrading = !1;
  usingInterp = !1;
  rowsPerBand = 0;
  // the last frame's band rows, 0 when as tall as fcap allows
  pacedBands = !1;
  // a band ran near BAND_MS last frame: wait for each band before the next
  bandPxMs = 0;
  // the slowest band's time per pixel, last frame (0: none yet)
  watchdogBand = !1;
  // a band passed WATCHDOG_BAND_MS last frame
  eyeRounds = ze;
  // formula rounds a rest picture's eye (lamp) runs
  lampRounds = ze;
  movingEyeRounds = ze;
  // (The lamp's: start at FIRST_FORMULA_ROUNDS so formula-part shadows never drop on fresh scenes.)
  movingLampRounds = ze;
  /** Moving frames' GPU time (`timestamp-query`), and each pass's when profiling. */
  timer;
  lastGpuFrameMs = null;
  /**
   * Moving frames left in which the eye may run up to FORMULA_ROUNDS: set where a moving frame's
   * eye left pixels unfinished or overflowed its boxes' room (read back unawaited, `movingStatRead`),
   * counted down by clean ones. (Flying inside a belt every pixel waits on its formula.)
   */
  movingOverflowHold = 0;
  /** A moving frame's counts, read back without a wait: none copied in while one is mapped. */
  movingStatRead;
  movingStatBusy = !1;
  /** 2-slot ring for unawaited unfinished-pixel checks on pipelined resting samples (2..16). */
  restStatRead;
  restStatBusy = [!1, !1];
  restStatSlot = 0;
  overflowBandRows = 0;
  // band height cap held across rest samples after fbox overflow
  /** Per-view minimum formula rounds held across a restarted settle after async rest unfinished-pixel recovery. */
  restEyeFloor = 0;
  restLampFloor = 0;
  // Each band's unfinished pixels (left[13]) after the eye's rounds and after the lamp's.
  statBuf;
  statRead;
  zoomLeft = 0;
  fly = null;
  constructor(e, n, t, i, a, r, o, l, u, f) {
    ((this.canvas = e),
      (this.device = n),
      (this.context = t),
      (this.format = i),
      (this.fused = a),
      (this.studio = r),
      (this.seedPipe = u),
      (this.pipes = f instanceof ot ? f : new ot(n, f)));
    const c = (h, p) =>
      n.createBuffer({
        label: h,
        size: p,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    ((this.camBuf = c("cam", 80)),
      (this.seedCamBuf = c("seed-cam", 80)),
      (this.layBuf = c("lay", 48)),
      (this.litBuf = c("lit", 96)),
      (this.roundBuf = c("round", 64)),
      (this.flayBuf = c("flay", 32)),
      (this.fargsBuf = n.createBuffer({
        label: "fargs",
        size: ga,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
      })),
      n.queue.writeBuffer(this.fargsBuf, Ms + 12, new Uint32Array([1])),
      (this.statBuf = n.createBuffer({
        label: "stat",
        size: De * 16,
        usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
      })),
      (this.statRead = n.createBuffer({
        label: "stat-read",
        size: De * 16,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      })),
      (this.movingStatRead = n.createBuffer({
        label: "moving-stat-read",
        size: De * 16,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      })),
      (this.restStatRead = [
        n.createBuffer({
          label: "rest-stat-read-0",
          size: 16,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        }),
        n.createBuffer({
          label: "rest-stat-read-1",
          size: 16,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        }),
      ]),
      (this.timer = new Cr(n)),
      (this.ground = new yr(n)),
      (this.aoFilters = new kr(n)));
    const d = (h) => this.retire(h);
    ((this.display = new aa(n, t, o, l, d)),
      (this.selectedBuf = this.storageBuf("selected-bits", 16)),
      (this.motionBuf = this.storageBuf("rigid-motion", 48)),
      (this.arrows = new nr(n, this.pipes, d)),
      (this.simOverlay = new Nr(n)));
  }
  /** Clears `inFlight` and wakes any microtask waiters immediately (zero setTimeout polling lag). */
  endInFlight() {
    this.inFlight = !1;
    const e = this.inFlightWaiters;
    if (e && e.length > 0) {
      this.inFlightWaiters = [];
      for (const n of e) n();
    }
  }
  /** Wakes any callers waiting on `idlePending === 0` (e.g. `capturePng` or `destroy`). */
  wakeIdleDone() {
    const e = this.idleDoneWaiters;
    if (e && e.length > 0) {
      this.idleDoneWaiters = [];
      for (const n of e) n();
    }
  }
  /** Waits until no `idle()` drain is pending so explicit renders like `capturePng` don't get skipped. */
  async waitNoIdlePending() {
    for (; !this.destroyed && (this.idlePending ?? 0) > 0;)
      await new Promise((e) => {
        (this.idleDoneWaiters ??= []).push(e);
      });
  }
  /** The scene's first picture is on the screen (once `drawn`, where it is still on the GPU), or none is waited for: its background compiles begin. */
  firstPictureShown(e) {
    const n = this.afterFirstPicture;
    ((this.afterFirstPicture = null), n && (e ? e.finally(n) : n()));
  }
  /** Caps concurrent background pipeline compiles at `COMPILE_BATCH` even across superseding `loadBundle` calls. */
  async runInCompileBatch(e) {
    for (; (this.bgCompileActive ?? 0) >= vt;)
      await new Promise((n) => {
        (this.bgCompileWaiters ??= []).push(n);
      });
    this.bgCompileActive = (this.bgCompileActive ?? 0) + 1;
    try {
      return await e();
    } finally {
      this.bgCompileActive = Math.max(0, (this.bgCompileActive ?? 1) - 1);
      const n = this.bgCompileWaiters?.shift();
      n && n();
    }
  }
  /** Drains all in-flight GPU work and holds the frame gate (`idlePending`) until `fn` finishes. */
  async runIdle(e) {
    const n = () =>
      this.inFlight || this.pendingWork.length > 0 || (this.restStatPending?.length ?? 0) > 0;
    this.idlePending = (this.idlePending ?? 0) + 1;
    try {
      do (await this.notInFlight(), await this.flushPendingWork());
      while (!this.destroyed && n());
      return await e();
    } finally {
      ((this.idlePending = Math.max(0, (this.idlePending ?? 1) - 1)),
        this.idlePending === 0 && this.wakeIdleDone());
    }
  }
  /** Waits till no frame is being made and all in-flight GPU work has drained (pausing new frames so swaps never starve). */
  async idle() {
    await this.runIdle(() => {});
  }
  /** The player was destroyed, or moved on from generation `gen` (another scene loaded). */
  stale(e) {
    return this.destroyed || this.generation !== e;
  }
  /** Waits till no frame is being made (event-driven microtask wakeup, no timer polling). */
  async notInFlight() {
    for (; this.inFlight;)
      await new Promise((e) => {
        (this.inFlightWaiters ??= []).push(e);
      });
  }
  /** A storage buffer the CPU writes (`extra`: more usages). */
  storageBuf(e, n, t = 0) {
    return this.device.createBuffer({
      label: e,
      size: n,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | t,
    });
  }
  /** The history and the temporal guesses forgotten (another scene, or its geometry changed). */
  forgetHistory() {
    ((this.histValid = !1),
      (this.prevCam = null),
      (this.prevXf = null),
      (this.seedFrom = null),
      (this.lastRenderPose = null),
      (this.movingFrame = 0),
      (this.lastRestMs = null));
  }
  /**
   * AO's passes for the scene shown (the shade's with AO, the AO rays at rest and moving) and its
   * filters, made the first time AO is on for it: until then, and until they are made, no AO is drawn.
   */
  ensureAo() {
    const e = this.generation,
      n = this.passes;
    if (
      !this.aoEnabled ||
      this.destroyed ||
      !this.state ||
      !n.shade ||
      !this.aoJobs ||
      this.aoLoadingGen === e ||
      (n.shade[1] && (!n.shadePaint || n.shadePaint[1]) && n.ao && n.aoFast && this.aoFilters.made)
    )
      return;
    this.aoLoadingGen = e;
    const { ao: t, aoFast: i, shade: a, shadePaint: r } = this.aoJobs,
      o = (u) => this.pipes.compute(u.label, u.entry, u.code),
      l = () => this.aoFilters.make(this.pipes, () => this.aoFilters.bind(this.gbuf, this.todoBuf));
    Promise.all([o(a), r ? o(r) : null, o(t), o(i), l()])
      .then(([u, f, c, d]) => {
        this.aoLoadingGen === e && (this.aoLoadingGen = -1);
        const h = this.passes;
        if (this.stale(e) || !h.shade) return;
        const p = (m, g) => {
          const v = { label: m.label, pipeline: g, bindings: m.bindings, group: null };
          return (this.bindPass(v), v);
        };
        ((h.shade[1] = p(a, u)),
          h.shadePaint && r && f && (h.shadePaint[1] = p(r, f)),
          (h.ao = p(t, c)),
          (h.aoFast = p(i, d)),
          this.invalidateShading());
      })
      .catch(() => {
        this.aoLoadingGen === e && (this.aoLoadingGen = -1);
      });
  }
  /** Maximum internal render pixels that fit every storage buffer within device limits. */
  maxRenderPixels() {
    const e = Math.max(64, Math.floor(st(this.device) / Math.max(de, we)) - 64);
    return Math.min(e, Ba);
  }
  ensureFrameBuffers(e) {
    const n = Math.max(64, Math.min(e, this.maxRenderPixels()));
    if (n <= this.roomPixels || !this.state) return;
    for (const i of [
      this.gbuf,
      this.veilBuf,
      this.imageBuf,
      this.todoBuf,
      this.leftBuf,
      this.fmemBuf,
      this.fatomBuf,
    ])
      i?.destroy();
    const t = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    if (
      ((this.gbuf = this.device.createBuffer({ label: "gbuf", size: n * de, usage: t })),
      (this.veilBuf = this.device.createBuffer({ label: "veil", size: n * we, usage: t })),
      (this.imageBuf = this.device.createBuffer({ label: "image+sum", size: n * 20, usage: t })),
      (this.todoBuf = this.device.createBuffer({ label: "todo", size: n * 4, usage: t })),
      (this.leftBuf = this.device.createBuffer({
        label: "left",
        size: _t + (n + Math.ceil(n / 8)) * 4,
        usage: t,
      })),
      this.hasFormulas)
    ) {
      const i = this.passes.formula ? this.directLut : null,
        a = Aa(n, st(this.device), i);
      ((this.fcap = a.cap),
        (this.fmemBuf = this.device.createBuffer({
          label: "fmem",
          size: a.layout.bytes,
          usage: t,
        })),
        (this.fatomBuf = this.device.createBuffer({
          label: "fatom",
          size: a.fatomBytes,
          usage: t,
        })),
        this.device.queue.writeBuffer(this.flayBuf, 0, a.flay),
        i &&
          ((this.fmemLutAt = a.layout.lutAt),
          this.device.queue.writeBuffer(this.fmemBuf, a.layout.lutAt * 4, i.words),
          this.writeLutCount()));
    } else
      ((this.fcap = 0),
        (this.fmemBuf = this.device.createBuffer({ label: "fmem-empty", size: 16, usage: t })),
        (this.fatomBuf = this.device.createBuffer({ label: "fatom-empty", size: Bn, usage: t })));
    ((this.roomPixels = n), (this.seedFrom = null), this.rebindAll());
  }
  /**
   * The two words that end `fmem` (lit/formula_walk.wgsl `f_direct_bin`): how many formulas its group bytes
   * tell, 0 till their groups' shaders march (`directBin`: the interpreter's one shader is offered every box),
   * and where the bytes begin.
   */
  writeLutCount() {
    const e = this.directLut,
      n = this.passes.formula;
    if (!e || !this.fmemBuf || !n || this.fcap === 0) return;
    const t = this.fmemLutAt + e.words.length;
    this.device.queue.writeBuffer(
      this.fmemBuf,
      t * 4,
      new Uint32Array([n.directBin ? e.count : 0, this.fmemLutAt]),
    );
  }
  bufferEntry(e) {
    switch (e) {
      case 0:
        return { buffer: this.camBuf };
      case 1:
        return { buffer: this.tablesBuf };
      case 2:
        return { buffer: this.instBuf };
      case 4:
        return { buffer: this.geoBuf };
      case 5:
        return this.geoHiView;
      case 7:
        return { buffer: this.layBuf };
      case 20:
        return { buffer: this.litBuf };
      case 21:
        return { buffer: this.gbuf };
      case 25:
        return { buffer: this.veilBuf };
      case 26:
        return { buffer: this.imageBuf };
      case 28:
        return this.studio.view;
      case 29:
        return this.studio.sampler;
      case 30:
        return this.ground.mapView;
      case 31:
        return this.ground.mapView;
      case 33:
        return { buffer: this.ground.placeBuf };
      case 34:
        return { buffer: this.ground.stationaryHits(!!this.state?.motionSpan) };
      case 32:
        return this.seedView();
      case 40:
        return { buffer: this.roundBuf };
      case 41:
        return { buffer: this.todoBuf };
      case 42:
        return { buffer: this.leftBuf };
      case 49:
        return { buffer: this.flayBuf };
      case 50:
        return { buffer: this.fmemBuf };
      case 52:
        return { buffer: this.fatomBuf };
      case 54:
        return { buffer: this.fargsBuf };
      default:
        throw new Error(`Unknown binding ${e}`);
    }
  }
  /** Per band (4 u32): [eyeUnfin, lampUnfin, eyeUsed|overflow, lampUsed|overflow]. */
  async readStats(e) {
    const n = this.device.createCommandEncoder({ label: "stat-read" });
    return (
      n.copyBufferToBuffer(this.statBuf, 0, this.statRead, 0, e * 16),
      this.device.queue.submit([n.finish()]),
      this.mapWords(this.statRead, e * 16)
    );
  }
  /** The first `bytes` of `buf` (MAP_READ), once the GPU is done with them. */
  async mapWords(e, n) {
    await e.mapAsync(GPUMapMode.READ, 0, n);
    try {
      return new Uint32Array(e.getMappedRange(0, n).slice(0));
    } finally {
      e.unmap();
    }
  }
  bindPass(e) {
    e.group = this.device.createBindGroup({
      ...(e.label ? { label: e.label } : {}),
      layout: e.pipeline.getBindGroupLayout(0),
      entries: e.bindings.map((n) => ({ binding: n, resource: this.bufferEntry(n) })),
    });
  }
  rebindAll() {
    for (const e of Da(this.passes)) this.bindPass(e);
    (this.aoFilters.bind(this.gbuf, this.todoBuf),
      (this.seedGroup = null),
      this.display.unbind(),
      this.arrows.unbind(),
      (this.histValid = !1));
  }
  /** Where the tables' trees, instance records and looks begin. */
  useTables(e) {
    ((this.roots = e.roots), (this.irecAt = e.irecAt), (this.looksAt = e.looksAt));
  }
  uploadTables(e) {
    (this.useTables(e),
      (this.seedFrom = null),
      !this.tablesBuf || e.words.byteLength > this.tablesCapBytes
        ? ((this.tablesCapBytes = Math.max(e.words.byteLength * 2, 1024)),
          this.tablesBuf?.destroy(),
          (this.tablesBuf = this.storageBuf("tables", this.tablesCapBytes)),
          this.device.queue.writeBuffer(this.tablesBuf, 0, e.words),
          this.rebindAll())
        : this.device.queue.writeBuffer(this.tablesBuf, 0, e.words));
  }
  /** The temporal body guesses texture (binding 32), grown to `w` x `h`: whether made again. */
  ensureSeedTexture(e, n) {
    const [t, i] = this.seedTex?.size ?? [0, 0];
    if (this.seedTex && e <= t && n <= i) return !1;
    this.seedTex?.tex.destroy();
    const a = [Math.max(t, e, 1), Math.max(i, n, 1)],
      r = this.device.createTexture({
        label: "seeds",
        size: a,
        format: "r32uint",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
    return (
      (this.seedTex = { size: a, tex: r, view: r.createView() }), (this.seedGroup = null), !0
    );
  }
  seedView() {
    return (this.ensureSeedTexture(1, 1), this.seedTex.view);
  }
  /** The frame's buffers the composite reads. */
  displaySources() {
    return {
      imageBuf: this.imageBuf,
      gbuf: this.gbuf,
      veilBuf: this.veilBuf,
      selectedBuf: this.selectedBuf,
      motionBuf: this.motionBuf,
    };
  }
  /** The canvas's aspect. */
  aspect() {
    return Math.max(this.canvas.width, 1) / Math.max(this.canvas.height, 1);
  }
  /** Start again at a whole frame, even if only its overlays changed. */
  restartSamples() {
    ((this.dirty = !0),
      (this.restSample = 0),
      (this.hiResTiles = []),
      (this.hiResTileIdx = 0),
      (this.hiResValid = !1));
  }
  /** Release the pointer's grace period without cutting short a scrub, zoom or resize. */
  endDrag() {
    this.lastMoveAt = Math.min(this.lastMoveAt, this.lastNonDragAt);
  }
  markDirty(e = !0) {
    (this.pickEpoch++,
      e &&
        ((this.lastMoveAt = performance.now()),
        e !== "drag" && (this.lastNonDragAt = this.lastMoveAt)),
      this.invalidateShading());
  }
  /** Redraw even if a frame is in flight. A light becoming ready cannot move a surface. */
  invalidateShading() {
    (this.restartSamples(),
      this.dirtyEpoch++,
      (this.overflowBandRows = 0),
      (this.restEyeFloor = 0),
      (this.restLampFloor = 0));
  }
  /** Draw moving pictures at `next` from now; false where already. */
  resolveQuality(e) {
    if (e === this.resolvedQuality) return !1;
    ((this.resolvedQuality = e), this.auto.restart());
    const n = Qe[e];
    return (
      (this.movingScale = Math.min(1, Math.max(n.floor, this.movingScale))),
      (this.smoothMs = Math.min(this.smoothMs, n.fitMs)),
      this.markDirty(!1),
      this.ensureAo(),
      this.onQualityChange?.({ tier: this.quality, resolved: e }),
      !0
    );
  }
  /** AO is drawn: as `setAo` asked, else as the quality draws it. */
  get aoEnabled() {
    return this.aoOverride ?? Qe[this.resolvedQuality].ao;
  }
  /** RCAS strength for a picture drawn `srcW` x `srcH` and shown on the canvas (quality.ts `rcasOf`). */
  rcasFor(e, n) {
    return br(Qe[this.resolvedQuality], this.canvas.width, this.canvas.height, e, n);
  }
  uploadMoments(e) {
    if (!this.state || !e) return;
    const n = this.state.bundle.manifest;
    if (n.moment_words <= 0) return;
    if (e.length > n.moment_words) throw new Error("Motion exceeds the scene moment table");
    const t = n.moment_at,
      i = t + e.length,
      a = this.geoSplit;
    if (t < a) {
      const r = Math.min(i, a) - t;
      this.device.queue.writeBuffer(this.geoBuf, t * 4, e.subarray(0, r));
    }
    i > a &&
      this.geoHiTex &&
      this.geoHiWords &&
      Qa(
        this.device,
        this.geoHiTex,
        this.geoHiWords,
        Math.max(0, t - a),
        e.subarray(Math.max(0, a - t)),
      );
  }
  setTime(e) {
    if (!this.state) {
      Number.isFinite(e) && (this.time = e);
      return;
    }
    this.time = e;
    const { moments: n, moved: t } = this.state.setTime(e);
    (n && (this.pendingMoments = n),
      t &&
        ((this.motionDirty = !0),
        (this.timeMotionDirty = !0),
        (!this.state.bundle.manifest.motion || !this.state.deformingInstances()) &&
          (this.histValid = !1)),
      (t || n) && this.markDirty(!this.playing));
  }
  /** Waits for the in-flight frames on the GPU till at most `keep` remain (and async rest checks when draining to 0). */
  async flushPendingWork(e = 0) {
    for (; this.pendingWork.length > e;) await this.pendingWork[0];
    if (e === 0 && this.restStatPending)
      for (; this.restStatPending.length > 0;) await this.restStatPending[0];
  }
  /** Destroys `res` once the moving frames on the GPU are done with it. */
  retire(e) {
    if (!e) return;
    const n = this.pendingWork[this.pendingWork.length - 1];
    n ? n.finally(() => e.destroy()) : e.destroy();
  }
}
class qr extends Ur {
  /** The display composited again now, or after the frame being made. */
  recomposite() {
    this.inFlight ? (this.pendingComposite = !0) : this.redrawCompositeOnly();
  }
  /** The display's camera-dependent overlays over its first `tw` x `th`: a sim overlay's, and the arrows. */
  drawOverlays(e, n, t, i) {
    const { dispTex: a, dispTexSize: r } = this.display;
    !a ||
      !this.gbuf ||
      !this.veilBuf ||
      (this.simOverlay.hasPostOverlay() &&
        this.simOverlay.encode(
          e,
          a,
          r,
          n,
          t,
          this.camBuf,
          this.litBuf,
          this.gbuf,
          this.veilBuf,
          i.eye,
          i.r,
          i.u,
          i.f0,
          i.lensScale,
          i.aspect,
          i.srcW,
          i.srcH,
          i.jx,
          i.jy,
          Ye[this.presetIndex].dark,
          performance.now() * 1e-3,
          this.lastOrthoDistance,
        ),
      this.arrows.all.length > 0 &&
        this.arrows.encode(e, a, r, this.gbuf, n, t, i, this.lastOrthoDistance));
  }
  /** The last picture composited again (a selection, arrows or an overlay changed), and shown. */
  redrawCompositeOnly() {
    if (this.hiResGbufDirty) {
      this.restartSamples();
      return;
    }
    const e = this.display,
      [n, t] = e.dispTexSize;
    if (
      this.inFlight ||
      this.pendingWork.length > 0 ||
      !n ||
      !t ||
      !this.renderW ||
      !this.renderH ||
      !this.dispW ||
      !this.dispH ||
      !e.dispGroups ||
      !e.blitGroup
    ) {
      this.pendingWork.length > 0 && !this.inFlight && (this.pendingComposite = !0);
      return;
    }
    const i = Math.min(this.dispW, n),
      a = Math.min(this.dispH, t),
      r = this.lastRenderPose ?? this.pose,
      [o, l, u] = Ee(r),
      f = Nn(),
      c = this.lastRenderAspect > 0 ? this.lastRenderAspect : this.aspect(),
      [d, h] = this.lastJitter;
    (e.writeDisplay({
      srcW: this.renderW,
      srcH: this.renderH,
      dstW: i,
      dstH: a,
      // FLAG_REDISPLAY reads latest clean history without mutating it; FLAG_WRITE_OUT: drawn to `display-out`, shown from it.
      flags: (this.histValid ? 8 : 0) | 128,
      selectedInst: this.selectedInst,
      selectedCount: this.selectedCount,
      cam: { eye: r.eye, r: o, u: l, f0: u, scale: f, aspect: c },
      prev: this.prevCam,
      floorZ: this.state?.bundle.manifest.lo[2] ?? 0,
      sceneEps: 2e-5 * this.radius,
      jx: d,
      jy: h,
      texW: n,
      texH: t,
      sumAt: this.roomPixels,
    }),
      e.writeBlit(i, a, n, t, this.rcasFor(this.renderW, this.renderH)));
    const p = this.device.createCommandEncoder(),
      m = p.beginComputePass();
    (m.setPipeline(e.dispPipe),
      m.setBindGroup(0, e.dispGroups[this.histIdx]),
      m.dispatchWorkgroups(Math.ceil(i / 8), Math.ceil(a / 8), 1),
      m.end(),
      this.drawOverlays(p, i, a, {
        eye: r.eye,
        r: o,
        u: l,
        f0: u,
        lensScale: f,
        aspect: c,
        srcW: this.renderW,
        srcH: this.renderH,
        jx: d,
        jy: h,
      }),
      e.present(p, e.blitGroup),
      this.device.queue.submit([p.finish()]),
      (e.shownTex = e.dispTex));
  }
  /**
   * A moving frame's eye counts, copied to `movingStatRead` (`bands` null: `left`'s unfinished count
   * alone; else each band's [eyeUnfin, lampUnfin, eyeUsed, lampUsed]), read once the GPU is done and
   * never awaited by a frame. None is copied in again till this one is read (`movingStatBusy`).
   */
  readMovingStats(e, n) {
    const t = e === null ? 4 : e * 16,
      i = this.movingStatRead;
    ((this.movingStatBusy = !0),
      this.mapWords(i, t)
        .then((a) => {
          if (this.stale(n)) return;
          let r = 0,
            o = !1;
          if (e === null) r = a[0] ?? 0;
          else
            for (let l = 0; l < e; l++)
              ((r += a[4 * l] ?? 0), (o ||= ((a[4 * l + 2] ?? 0) & 2147483648) !== 0));
          this.noteMovingStats(r, o);
        })
        .catch(() => {})
        .finally(() => {
          this.movingStatBusy = !1;
        }));
  }
  /** Next free ring slot for a pipelined resting sample's unfinished-pixel readback, or -1 if both are busy. */
  takeRestStatSlot() {
    for (let e = 0; e < 2; e++) {
      const n = (this.restStatSlot + e) & 1;
      if (!this.restStatBusy[n]) return ((this.restStatSlot = 1 - n), n);
    }
    return -1;
  }
  /**
   * Unawaited unfinished-pixel check for a pipelined resting sample (2..16): in the rare event a
   * sub-pixel jitter hits an extra formula round or overflows `fbox`, bumps rounds / caps band rows
   * and restarts the settle cleanly (`shade.wgsl` never adds unfinished pixels into `sum`).
   */
  readRestStats(e, n, t, i, a, r) {
    const o = this.restStatRead[e];
    this.restStatBusy[e] = !0;
    const l = this.mapWords(o, 4)
      .then((u) => {
        if (this.stale(n) || (u[0] ?? 0) === 0) return;
        const c = i ? he : this.restEyeFloor,
          d = a ? he : this.restLampFloor,
          h =
            !i && !a && r >= 16 && this.dirtyEpoch === t
              ? Math.min(this.overflowBandRows || r, (r + 1) >> 1)
              : this.overflowBandRows;
        (i && (this.eyeRounds = he),
          a && (this.lampRounds = he),
          this.dirtyEpoch === t &&
            (this.markDirty(!1),
            (this.restEyeFloor = c),
            (this.restLampFloor = d),
            (this.overflowBandRows = h)));
      })
      .catch(() => {})
      .finally(() => {
        this.restStatBusy[e] = !1;
        const u = this.restStatPending.indexOf(l);
        u >= 0 && this.restStatPending.splice(u, 1);
      });
    this.restStatPending.push(l);
  }
  /**
   * What a moving frame's eye left: a real tear or box-pool overflow (at least 0.02% of pixels,
   * clamped to [64, 256] px, e.g. flying inside a belt where pixels wait on its formula) holds
   * eye rounds up to FORMULA_ROUNDS for MOVING_OVERFLOW_HOLD moving frames, whatever the quality's
   * cap; isolated grazing edge pixels (< 64 px) are filled cleanly by TSR without paying 8-round
   * dispatch overhead. Clean frames count down and restore the scene's settled round count.
   */
  noteMovingStats(e, n) {
    const t = Math.min(256, Math.max(64, Math.floor(this.renderW * this.renderH * 2e-4)));
    e >= t || n
      ? ((this.movingOverflowHold = Ra), (this.movingEyeRounds = he))
      : this.movingOverflowHold > 0 &&
        (this.movingOverflowHold--,
        this.movingOverflowHold === 0 &&
          (this.movingEyeRounds = Math.min(this.movingEyeRounds, this.eyeRounds)));
  }
  /**
   * A moving frame took `frameMs` at `renderedScale`, drawn at quality `tier`: the next moving
   * frame's scale (quality.ts `fitMovingScale`), and (`judge`, `auto`) its say in the quality.
   * `isGpuTime`: `frameMs` comes from hardware `timestamp-query`.
   */
  adaptMovingScale(e, n, t = this.resolvedQuality, i = !0, a = !1) {
    const r = t === this.resolvedQuality,
      o = { scale: this.movingScale, smoothMs: this.smoothMs, spikeHeld: this.spikeHeld },
      l = vr(Qe[t], o, e, n, a, this.auto.survival && r);
    if (
      ((this.movingScale = l.scale),
      (this.smoothMs = l.smoothMs),
      (this.spikeHeld = l.spikeHeld),
      l.judged && i && this.quality === "auto" && r)
    ) {
      const u = this.auto.judge(this.resolvedQuality, this.movingScale, this.smoothMs);
      u && this.resolveQuality(u);
    }
  }
  /** Waits (under `step()`'s `inFlight` lock) till at most `keep` frames are on the GPU: false if the player changed or `idle()` is waiting. */
  async waitFrames(e) {
    if (this.pendingWork.length <= e) return !(this.idlePending > 0);
    const n = this.generation;
    return (
      await this.flushPendingWork(e),
      !(
        this.stale(n) ||
        !this.state ||
        !this.passes.eye ||
        !this.passes.shade ||
        this.pickPending ||
        this.idlePending > 0
      )
    );
  }
  applyFraming({ eye: e, yaw: n, pitch: t, center: i, radius: a }) {
    ((this.pose = { eye: e, yaw: n, pitch: t }), (this.center = i), (this.radius = a));
  }
  /** Smooth wheel zoom and view flights, `dtSec` on: whether the camera moved. */
  glide(e) {
    let n = !1;
    if (this.zoomLeft !== 0 && e > 0) {
      let t = this.zoomLeft * (1 - Math.exp(-e / 0.045)),
        i = this.zoomLeft - t;
      (Math.abs(i) < 2e-3 && ((t = this.zoomLeft), (i = 0)),
        (this.pose = bs(this.pose, this.center, Math.exp(t), this.radius)),
        (this.zoomLeft = i),
        this.markDirty(!0),
        (n = !0));
    }
    if (this.fly && e > 0) {
      this.fly.t += e;
      const t = Math.min(this.fly.t / 0.25, 1);
      (this.applyFraming(fi(this.fly.from, this.fly.to, t * t * (3 - 2 * t))),
        t >= 1 && (this.fly = null),
        this.markDirty(!1),
        (n ||= t < 1));
    }
    return n;
  }
  /** The moments, tables and instances on the GPU brought up to the scene's (a time set, overrides changed). */
  syncScene(e) {
    if (
      ((this.groundDirty || this.overridesDirty || this.dirtyOverrideInsts.size) &&
        this.ground.forgetHits(),
      this.pendingMoments)
    ) {
      const n = this.pendingMoments;
      ((this.pendingMoments = null), this.uploadMoments(n), (this.groundDirty = !0));
    }
    if (this.overridesDirty)
      ((this.overridesDirty = !1),
        (this.motionDirty = !1),
        (this.timeMotionDirty = !1),
        this.dirtyOverrideInsts.clear(),
        this.uploadTables(e.buildTables(e.rebuildInstances())),
        (this.seedFrom = null),
        (this.groundDirty = !0));
    else if (this.motionDirty) {
      this.motionDirty = !1;
      const n = this.dirtyOverrideInsts.size > 0 ? Array.from(this.dirtyOverrideInsts) : void 0,
        t = e.refitTables(n, { includeMoving: this.timeMotionDirty || !n });
      ((this.timeMotionDirty = !1),
        this.dirtyOverrideInsts.clear(),
        t.full || !this.tablesBuf || t.words.byteLength > this.tablesCapBytes
          ? this.uploadTables(t)
          : (this.useTables(t),
            this.device.queue.writeBuffer(this.tablesBuf, 0, t.words, 0, t.tlasWordLen)),
        (this.groundDirty = !0));
    }
  }
  /** Temporal guesses (reproj_seed.wgsl), encoded once before the first band's eye overwrites `gbuf`. */
  encodeSeed(e, n) {
    ((e.seed = !1),
      (this.seedGroup ??= this.device.createBindGroup({
        layout: this.seedPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.camBuf } },
          { binding: 1, resource: { buffer: this.seedCamBuf } },
          { binding: 2, resource: { buffer: this.gbuf } },
          { binding: 3, resource: this.seedTex.view },
        ],
      })));
    const t = e.fe.begin(n, "seed");
    (t.setPipeline(this.seedPipe),
      t.setBindGroup(0, this.seedGroup),
      t.dispatchWorkgroups(e.w8, e.h8, 1),
      e.fe.done(t));
  }
  /** `left`'s unfinished count and, with formulas, the rounds used, copied into `stat` at byte `at` (and `at` + 8). */
  copyStat(e, n, t) {
    (e.fe.end(),
      n.copyBufferToBuffer(this.leftBuf, nt * 4, this.statBuf, t, 4),
      this.passes.formula && n.copyBufferToBuffer(this.fatomBuf, ma * 4, this.statBuf, t + 8, 4));
  }
  /** One band's `rows` traced: the eye, the clear walls, the lamp (`stat`: its 16-byte slot for the counts, or none). */
  traceBand(e, n, t, i) {
    const { fe: a } = e,
      r = this.passes,
      o = Math.ceil(t / 8);
    if (
      (e.seed && this.encodeSeed(e, n),
      a.clear(n, r, "frame", this.leftBuf, this.fatomBuf),
      a.pass(n, e.movingEye ? r.eyeFast : r.eye, e.w8, o, "eye"),
      e.eyeRounds > 0 && a.formulaRounds(n, r, !1, e.eyeRounds, e.movingEye),
      i !== null && this.copyStat(e, n, i * 16),
      this.encodeSheets(a, n, e.moving),
      e.shadows && e.moving && !e.fullResShadows && r.lampFast)
    ) {
      const l = r.formula !== null && e.lampRounds > 0;
      (l && a.clear(n, r, "fatom", this.leftBuf, this.fatomBuf),
        a.pass(
          n,
          r.lampFast,
          Math.ceil(Math.ceil(e.w / 2) / 8),
          Math.ceil(Math.ceil(t / 2) / 8),
          "lamp",
        ),
        l && a.formulaRounds(n, r, !0, e.lampRounds, e.moving));
    } else
      e.shadows &&
        (r.formula && a.clear(n, r, "fatom", this.leftBuf, this.fatomBuf),
        a.pass(n, r.lamp, e.w8, o, "lamp"),
        e.lampRounds > 0 && a.formulaRounds(n, r, !0, e.lampRounds, e.moving));
    i !== null && this.copyStat(e, n, i * 16 + 4);
  }
  /** The clear walls' pass, where there are any: overrides' looks, else the moving or resting sheets. */
  encodeSheets(e, n, t) {
    const i = this.passes;
    this.roots[1] !== Ie &&
      (this.state.hasAppearanceOverrides() && i.sheetsOverride !== null
        ? e.sheets(n, i, i.sheetsOverride, null)
        : t && i.sheetsFast
          ? e.sheets(n, i, i.sheetsFast, i.sheetsFastPaint)
          : i.sheets && e.sheets(n, i, i.sheets, i.sheetsPaint));
  }
  /** The display composited again, if asked for while generation `gen`'s frame was being made. */
  compositeIfPending(e) {
    this.pendingComposite &&
      !this.inFlight &&
      !this.stale(e) &&
      ((this.pendingComposite = !1), this.redrawCompositeOnly());
  }
  /** After the bands: AO, the shade, a scalar overlay, the composite (into the TSR target, or a native tile), and the overlays. */
  post(e, n) {
    const { fe: t } = e,
      i = this.passes,
      a = Math.ceil(e.w / 16);
    e.doAo && e.moving && i.aoFast
      ? (t.pass(
          n,
          i.aoFast,
          Math.ceil(Math.ceil(e.w / 2) / 8),
          Math.ceil(Math.ceil(e.h / 2) / 8),
          "ao",
        ),
        this.aoFilters.encode(t, n, !0, a, e.h8))
      : e.doAo &&
        i.ao &&
        (t.pass(n, i.ao, e.w8, e.h8, "ao"), this.aoFilters.encode(t, n, !1, a, e.h8));
    const r = e.doAo ? 1 : 0;
    (i.shadePaint && t.clear(n, i, "painted", this.leftBuf, this.fatomBuf),
      t.pass(n, i.shade[r], e.w8, e.h8, "shade"),
      i.shadePaint && i.planPaint && t.shadePaint(n, i.planPaint, i.shadePaint[r]),
      this.simOverlay.hasScalar() &&
        this.imageBuf &&
        this.gbuf &&
        this.veilBuf &&
        (t.end(),
        this.simOverlay.encodeScalar(
          n,
          this.camBuf,
          this.litBuf,
          this.gbuf,
          this.veilBuf,
          this.imageBuf,
          this.roomPixels,
          e.w,
          e.h,
        )));
    const o = t.begin(n, "composite");
    (o.setPipeline(this.display.dispPipe),
      o.setBindGroup(0, e.dispGroup),
      o.dispatchWorkgroups(
        Math.ceil((e.tile ? e.tile.w : e.tw) / 8),
        Math.ceil((e.tile ? e.tile.h : e.th) / 8),
        1,
      ),
      t.done(o),
      t.end(),
      e.tile || this.drawOverlays(n, e.tw, e.th, e.view));
  }
  /**
   * Pass 7: the picture blitted to the canvas (`endTs`: the frame's timed span ends with it). False,
   * nothing drawn, for a native tile but the last: the settled picture stays shown, then the whole
   * native one is swapped in at once.
   */
  present(e, n, t) {
    if ((e.fe.end(), e.tile && (!e.tile.last || this.pendingComposite))) return !1;
    const i = this.display,
      a = 1 - this.histIdx;
    return (
      i.present(
        n,
        e.tile ? i.hiResBlitGroup : e.writeOut ? i.blitGroup : i.histBlitGroups[a],
        "blit",
        t,
      ),
      (i.shownTex = e.tile ? i.hiResTex : e.writeOut ? i.dispTex : i.histTex[a]),
      !0
    );
  }
  /** `round` (`packRound`) for `rows` rows from `y0` of `frame`. */
  writeRound(e, n, t) {
    this.device.queue.writeBuffer(this.roundBuf, 0, Ts(n, t, e));
  }
}
function ls(s, e, n) {
  if (s * e <= n) return [s, e];
  const t = Math.sqrt(n / (s * e));
  return [Math.max(64, Math.floor(s * t)), Math.max(64, Math.floor(e * t))];
}
class Wr extends qr {
  /**
   * A frame's decisions, before anything of it is encoded: its sizes and targets, its camera and
   * jitter, the uniforms its passes read (written), its formulas' rounds and its LOD.
   */
  planFrame(e, n, t) {
    const i = e.bundle.manifest,
      a = this.dirtyEpoch,
      r = this.resolvedQuality,
      o = Qe[r],
      l = !this.bgUpgrading,
      u = Math.max(1, this.canvas.width),
      f = Math.max(1, this.canvas.height),
      d =
        this.usingInterp && this.rowsPerBand > 0 && n
          ? Math.min(this.maxRenderPixels(), 48e4)
          : this.maxRenderPixels(),
      [h, p] = ls(u, f, d);
    (this.syncScene(e), this.ensureFrameBuffers(Math.min(u * f, d)));
    const m = this.overrideTransformVersion > 0 || e.hasTransformOverrides(),
      g = e.bundle.manifest.motion || m ? e.xf.length * 4 : 0;
    g > this.motionBuf.size &&
      (this.retire(this.motionBuf),
      (this.motionBuf = this.storageBuf("rigid-motion", g)),
      this.display.unbind());
    const v = Math.max(64, o.displayPixels),
      [w, b] = ls(u, f, v),
      k = this.display.ensure(Math.max(w, h), Math.max(b, p), v, this.displaySources());
    k.resized && (this.histValid = !1);
    const [x, A] = k.size,
      P =
        !n &&
        !this.bgUpgrading &&
        this.nativeHiRes &&
        u * f > d &&
        this.arrows.all.length === 0 &&
        !this.simOverlay.hasPostOverlay() &&
        !this.dirty &&
        this.restSample >= 1 &&
        !this.hiResValid &&
        this.display.ensureHiRes(u, f, this.displaySources());
    let y = null;
    P &&
      (this.hiResTiles.length === 0 &&
        ((this.hiResTiles = sa(u, f, this.maxRenderPixels())), (this.hiResTileIdx = 0)),
      this.hiResTileIdx < this.hiResTiles.length &&
        (y = ia(
          this.hiResTiles[this.hiResTileIdx],
          u,
          f,
          this.hiResTileIdx + 1 >= this.hiResTiles.length,
        )));
    const B = Math.min(1, Math.sqrt(64e4 / Math.max(h * p, 1))),
      I = this.bgUpgrading ? (n ? Math.min(t, B) : B) : n ? t : 1,
      F = y ? y.tw : Math.max(64, Math.round(h * I)),
      M = y ? y.th : Math.max(64, Math.round(p * I));
    !y && (F !== this.renderW || M !== this.renderH) && (this.restSample = 0);
    const G = y ? 1 : n || this.bgUpgrading ? 0 : this.restSample + 1;
    (y || ((this.renderW = F), (this.renderH = M), (this.dispW = x), (this.dispH = A)),
      (this.hiResGbufDirty = y !== null),
      y !== null && ((this.seedFrom = null), (this.seedsLive = !1)));
    const L = [this.pose.eye[0], this.pose.eye[1], this.pose.eye[2]],
      _ = { eye: L, yaw: this.pose.yaw, pitch: this.pose.pitch },
      S = this.time,
      C = this.presetIndex,
      $ = (e.bundle.manifest.motion || m) && e.deformingInstances() ? e.xf.slice() : null,
      D = this.overrideTransformVersion,
      [q, W, U] = Ee(_),
      te = this.orthographic ? Math.hypot(...L.map((pe, Ae) => pe - this.center[Ae])) : 0;
    if (te) for (let pe = 0; pe < 3; pe++) L[pe] -= U[pe] * this.radius;
    const X = !te && n && !this.bgUpgrading && !y;
    X ? (this.movingFrame = (this.movingFrame + 1) & 2147483647) : n || (this.movingFrame = 0);
    const [z, E] = y ? [0, 0] : X ? lr(this.movingFrame) : ur(G),
      H = Nn(),
      Q = u / f;
    y ||
      ((this.lastJitter = [z, E]),
      (this.lastRenderPose = _),
      (this.lastOrthoDistance = te),
      (this.lastRenderAspect = Q));
    let Z = H,
      R = Q,
      T,
      N;
    y
      ? ((Z = H * (y.th / f)),
        (R = y.tw / y.th),
        (T = ((2 * (y.ox + y.tw * 0.5)) / u - 1) * Q * H),
        (N = (1 - (2 * (y.oy + y.th * 0.5)) / f) * H))
      : ((T = ((2 * z) / F) * R * Z), (N = ((-2 * E) / M) * Z));
    const V = [U[0] + q[0] * T + W[0] * N, U[1] + q[1] * T + W[1] * N, U[2] + q[2] * T + W[2] * N];
    G <= 1 && (e.setEye(L), this.device.queue.writeBuffer(this.instBuf, 0, e.instWords));
    const ee = this.device.limits.maxTextureDimension2D,
      j = this.seedFrom,
      O =
        !te &&
        (X || (!n && !y && !this.bgUpgrading && i.instances.length >= Ma)) &&
        F <= ee &&
        M <= ee &&
        j !== null &&
        j.root === this.roots[0] &&
        j.preset === C &&
        U[0] * j.f0[0] + U[1] * j.f0[1] + U[2] * j.f0[2] > 0.94,
      oe = O && this.ensureSeedTexture(F, M);
    if (oe)
      for (const pe of [
        this.passes.eye,
        this.passes.eyeFast,
        this.passes.lamp,
        this.passes.lampFast,
      ])
        pe && pe.bindings.includes(32) && this.bindPass(pe);
    const ie = O && !oe && !n && G >= 2 && this.seedsLive;
    this.seedsLive = O;
    const se = zs(L, q, W, V, Z, R, F, M, te),
      _e = new Float32Array(se),
      ae = se.slice(0);
    if (
      ((_e[7] = O ? (i.instances.length < 65535 ? 1 : 2) : 0),
      (_e[11] = n ? ((this.movingFrame >> 2) & 3) | (((this.movingFrame & 255) + 1) << 2) : 0),
      this.device.queue.writeBuffer(this.camBuf, 0, se),
      O)
    ) {
      const pe = new Float32Array(j.cam.slice(0));
      for (let Ae = 0; Ae < 3; Ae++) pe[Ae] = j.eye[Ae] - L[Ae];
      ((pe[3] = Math.hypot(this.center[0] - L[0], this.center[1] - L[1], this.center[2] - L[2])),
        (pe[15] = Number.isFinite(i.lo[2]) ? i.lo[2] - L[2] : 1e30),
        this.device.queue.writeBuffer(this.seedCamBuf, 0, pe));
    }
    this.device.queue.writeBuffer(
      this.layBuf,
      0,
      ka(i, this.irecAt, this.looksAt, this.roomPixels, this.presetIndex, this.geoSplit),
    );
    const ce = Ye[this.presetIndex],
      re = ((this.pose.yaw + ce.sunAz) * Math.PI) / 180,
      fe = (ce.sunEl * Math.PI) / 180,
      me = n && this.lowPowerMode === !0,
      le = this.passes,
      ue =
        this.aoEnabled &&
        !me &&
        this.roots[0] !== Ie &&
        !!(le.shade?.[1] && (!le.shadePaint || le.shadePaint[1]) && le.ao && this.aoFilters.bound),
      Y = la | (o.shadows ? ua : 0) | fa | ca | ha | (ue ? da : 0),
      K = this.slicePlane;
    (this.device.queue.writeBuffer(
      this.litBuf,
      0,
      Sa({
        sun: fr([Math.cos(fe) * Math.cos(re), Math.cos(fe) * Math.sin(re), Math.sin(fe)], G),
        sunE: ce.sunE,
        sky: ce.skyDiffuse,
        exposure: ce.exposure,
        floorZ: i.lo[2],
        center: this.center,
        radius: this.radius,
        flags: Y,
        roots: this.roots,
        sample: G,
        slice: K && {
          normal: K.normal,
          h:
            (L[0] - K.origin[0]) * K.normal[0] +
            (L[1] - K.origin[1]) * K.normal[1] +
            (L[2] - K.origin[2]) * K.normal[2],
        },
      }),
    ),
      ue && this.aoFilters.write(F, M));
    const ne = this.display,
      [J, ye] = ne.dispTexSize,
      Te = this.prevXf,
      en = this.prevCam !== null && this.prevCam.time === S && this.prevCam.xfVersion === D,
      nn =
        this.prevCam !== null &&
        !en &&
        $ !== null &&
        Te !== null &&
        Te.length === $.length &&
        $.length * 4 <= this.motionBuf.size,
      Ue =
        X &&
        this.histValid &&
        this.prevCam !== null &&
        this.prevCam.dstW === x &&
        this.prevCam.dstH === A &&
        (en || nn) &&
        this.prevCam.preset === C,
      qe = Ue && nn;
    qe &&
      (this.motionWords.length !== $.length && (this.motionWords = new Float32Array($.length)),
      mi(Te, $, e.deformingInstances(), this.prevCam.eye, L, this.motionWords),
      this.device.queue.writeBuffer(this.motionBuf, 0, this.motionWords));
    const We =
      this.selectedCount > 0 || this.arrows.all.length > 0 || this.simOverlay.hasPostOverlay();
    (ne.writeDisplay({
      srcW: F,
      srcH: M,
      dstW: y ? y.w : x,
      dstH: y ? y.h : A,
      // bit 2: FLAG_HAS_FLOOR, bit 5: FLAG_RIGID_MOTION, bit 6: FLAG_FAST_META (the shade's `//W:`, sample 0), bit 7: FLAG_WRITE_OUT, bit 8: FLAG_TILE_WRITE
      flags: y
        ? 260
        : (X ? 1 : 0) | (Ue ? 2 : 0) | 4 | (qe ? 32 : 0) | (G === 0 ? 64 : 0) | (We ? 128 : 0),
      selectedInst: this.selectedInst,
      selectedCount: this.selectedCount,
      cam: { eye: L, r: q, u: W, f0: U, scale: Z, aspect: R },
      prev: this.prevCam,
      floorZ: i.lo[2],
      sceneEps: 2e-5 * this.radius,
      jx: z,
      jy: E,
      texW: y ? u : J,
      texH: y ? f : ye,
      sumAt: this.roomPixels,
      tile0: y ? (y.x0 & 65535) | ((y.y0 & 65535) << 16) : 0,
      tile1: y ? ((y.x0 - y.ox) & 65535) | (((y.y0 - y.oy) & 65535) << 16) : 0,
    }),
      y ? y.last && ne.writeBlit(u, f, u, f, 0) : ne.writeBlit(x, A, J, ye, this.rcasFor(F, M)));
    const tn = this.generation,
      sn = n && le.formula !== null && e.eyeNearFormulaBody(L),
      an = this.movingOverflowHold > 0 || sn,
      hn = n
        ? this.usingInterp
          ? Math.min(he, Math.max(this.movingEyeRounds, 4))
          : sn
            ? he
            : Math.min(an ? he : o.rounds[1], Math.max(this.movingEyeRounds, o.rounds[0]))
        : this.eyeRounds,
      dn =
        !o.shadows || !le.formula
          ? 0
          : n
            ? an
              ? he
              : Math.min(o.lampRounds[1], Math.max(this.movingLampRounds, o.lampRounds[0]))
            : this.lampRounds,
      Me = i.instances.length,
      Ne =
        this.lodMode !== "auto"
          ? y
            ? 0
            : this.lodMode
          : n
            ? Me >= 4e4
              ? 4
              : Me >= 4e3
                ? 2.5
                : Me >= 128
                  ? me || t <= 0.65
                    ? 1.5
                    : 1
                  : 0
            : 0,
      Se = !te && Ne > 0 ? (Ne * 2 * Z) / Math.max(M, 1) : 0;
    this.lastLodRad = Se;
    const He = (G === 0 ? ya : 0) | (o.oneLayerGlass ? xa : 0);
    return {
      gen: tn,
      startEpoch: a,
      tier: r,
      judgeTier: l,
      scale: I,
      sample: G,
      cw: u,
      ch: f,
      time: S,
      preset: C,
      xf: $,
      xfVersion: D,
      shownCam: ae,
      roundSpare: He,
      lodRad: Se,
      pipelined: !1,
      fe: new Rs(this.timer, this.fargsBuf, !this.timer.profiling),
      w: F,
      h: M,
      w8: Math.ceil(F / 8),
      h8: Math.ceil(M / 8),
      moving: n,
      movingEye: n && le.eyeFast !== null,
      shadows: o.shadows,
      fullResShadows: o.fullResShadows,
      doAo: ue,
      eyeRounds: hn,
      lampRounds: dn,
      seed: O && !ie,
      tile: y,
      tw: x,
      th: A,
      dispGroup: y ? ne.hiResDispGroup : ne.dispGroups[this.histIdx],
      writeOut: We,
      pose: _,
      view: { eye: L, r: q, u: W, f0: U, lensScale: Z, aspect: R, srcW: F, srcH: M, jx: z, jy: E },
    };
  }
}
class Hr extends Wr {
  /** The submitted picture's model time and when its draw began on the performance clock. */
  get presentedFrame() {
    return this.state ? this.prevCam : null;
  }
  /** Render one frame if needed; returns stats if a frame was rendered. */
  async step(e) {
    if (
      this.destroyed ||
      !this.state ||
      !this.passes.eye ||
      !this.passes.shade ||
      this.inFlight ||
      this.pickPending ||
      this.idlePending > 0
    )
      return null;
    const n = this.movingScale,
      t = () => this.playing || this.fly !== null || this.zoomLeft !== 0,
      i = () => t() || performance.now() - this.lastMoveAt < it,
      a = i(),
      r = (f) =>
        this.previewHeld
          ? this.previewEpoch === this.pickEpoch && !t()
          : !this.dirty && !f && this.restSample >= In;
    if (r(a)) return null;
    const o = () => {
      const f =
        this.nativeHiRes &&
        !this.hiResValid &&
        this.canvas.width * this.canvas.height > this.maxRenderPixels();
      return this.dirty ||
        this.bgUpgrading ||
        this.pacedBands ||
        this.groundDirty ||
        this.timer.profiling ||
        f ||
        this.restSample < 1 ||
        this.restSample >= In
        ? 0
        : this.lastRestMs !== null && this.lastRestMs < za
          ? jt - 1
          : 0;
    };
    let l = null,
      u = null;
    this.inFlight = !0;
    try {
      const f = a ? jt - 1 : o();
      if (this.pendingWork.length > f && (!(await this.waitFrames(f)) || this.idlePending > 0))
        return null;
      const c = this.glide(e),
        d = this.state.bundle.manifest;
      if (this.playing && d.time_span) {
        const [v, w] = d.time_span,
          b = Math.max(w - v, 1e-6),
          k = v + ((((this.time + e - v) % b) + b) % b);
        this.setTime(k);
      }
      let h = c || i();
      if (!h) {
        const v = o();
        if (this.pendingWork.length > v) {
          if (!(await this.waitFrames(v)) || this.idlePending > 0) return null;
          h = c || i();
        }
      }
      if (r(h)) return null;
      const p = this.pickEpoch,
        m = this.previewEpoch < 0,
        g = this.planFrame(this.state, h, n);
      if (((l = g.gen), !(await this.drawFrame(g)) || this.stale(l))) return null;
      ((m || !h) && (this.previewEpoch = p),
        m &&
          this.firstPictureShown(
            g.pipelined ? this.pendingWork[this.pendingWork.length - 1] : void 0,
          ),
        (u = this.endFrame(g)));
    } finally {
      this.endInFlight();
    }
    return (l !== null && this.compositeIfPending(l), u);
  }
  /**
   * A planned frame drawn: the floor's map where due, the bands traced (a resting frame's checked
   * and retried till nothing is left unfinished), the post passes and the blit; a moving frame
   * returned at its submit (`pendingWork`). False where the player changed meanwhile.
   */
  async drawFrame(e) {
    const {
        fe: n,
        w: t,
        h: i,
        tw: a,
        th: r,
        moving: o,
        tile: l,
        gen: u,
        sample: f,
        scale: c,
        tier: d,
        judgeTier: h,
        startEpoch: p,
      } = e,
      { eye: m, r: g, u: v, f0: w, lensScale: b, aspect: k } = e.view,
      x = this.state.bundle.manifest,
      A = this.passes,
      P = (B, I) => this.writeRound(e, B, I);
    if (this.groundDirty && A.ground) {
      (this.ground.place(x.lo, x.hi, m, this.radius), P(0, i));
      const B = this.device.createCommandEncoder({ label: "ground" });
      (this.ground.bake(B, A.ground),
        this.device.queue.submit([B.finish()]),
        (this.groundDirty = !1));
    }
    const y = performance.now();
    {
      const B =
          A.formula && this.fcap > 0
            ? Math.max(8, Math.min(i, Math.floor(this.fcap / Math.max(t, 1))))
            : i,
        I = !o && this.overflowBandRows > 0 ? Math.min(B, this.overflowBandRows) : B,
        F = this.watchdogBand,
        M = (R) => Oa(R, t, I, F);
      let G = M(this.bandPxMs);
      const L = (R, T, N) => {
          ((this.bandPxMs = R), (this.watchdogBand = T > Ta), (this.pacedBands = T > Fs / 2));
          const V = M(R);
          ((this.rowsPerBand = V < B ? V : 0), (this.lastFrameMs = N));
        },
        _ = this.pacedBands;
      let S = 0,
        C = 0;
      const $ = async (R, T, N) => {
        P(R, T);
        const V = this.device.createCommandEncoder({ label: `band-${R}` });
        this.traceBand(e, V, T, N);
        const ee = performance.now();
        if ((this.device.queue.submit([n.finish(V)]), _)) {
          await this.device.queue.onSubmittedWorkDone();
          const j = performance.now() - ee;
          ((C = Math.max(C, j)), (S = Math.max(S, j / (T * t))), (G = M(S)));
        }
      };
      let D = [],
        q = 0,
        W = !o && A.formula !== null && Math.ceil(i / 16) <= De,
        U = !1,
        te = !1,
        X = !1,
        z = 0,
        E = 0,
        H = null;
      const Q = o && A.formula !== null && !this.movingStatBusy,
        Z = !o && !l && !this.bgUpgrading && !_ && G >= i && n.fuse && (!W || f >= 2);
      if ((o && (this.lastRestMs = null), !_ && G >= i && (!W || f <= 1 || Z))) {
        ((q = i), D.push([0, i]), P(0, i));
        const R = this.device.createCommandEncoder({ label: "frame" }),
          T = W && !Z,
          N = Z && W ? this.takeRestStatSlot() : -1;
        let V = (o || Z) && !T && n.fuse ? this.timer.takeFrameSlot() : -1;
        (V >= 0 && n.timeFrom(this.timer.frameBegin(V)),
          this.traceBand(e, R, i, T ? 0 : null),
          this.post(e, R),
          Q
            ? (n.end(), R.copyBufferToBuffer(this.leftBuf, nt * 4, this.movingStatRead, 0, 4))
            : N >= 0 &&
              (n.end(), R.copyBufferToBuffer(this.leftBuf, nt * 4, this.restStatRead[N], 0, 4)));
        const ee = V >= 0 && n.timed && !T;
        (T
          ? (n.end(), R.copyBufferToBuffer(this.statBuf, 0, this.statRead, 0, 16))
          : this.present(e, R, ee ? this.timer.frameEnd(V) : void 0) || (V = -1),
          ee && V >= 0 ? this.timer.resolveFrame(R, V) : (V = -1));
        const j = performance.now();
        if (
          (this.device.queue.submit([n.finish(R)]),
          Q && this.readMovingStats(null, u),
          N >= 0 &&
            this.readRestStats(N, u, p, e.eyeRounds < he, e.shadows && e.lampRounds < he, i),
          T)
        ) {
          if (((H = await this.mapWords(this.statRead, 16)), this.stale(u))) return !1;
          U = !0;
        } else if (o || Z) {
          ((W = !1), (te = !0), (e.pipelined = !0));
          const O = Promise.resolve(this.device.queue.onSubmittedWorkDone()),
            oe = (se) => {
              const _e = performance.now(),
                ae = Math.max(j, this.lastGpuDoneAt);
              this.lastGpuDoneAt = _e;
              const ce = Math.max(0.5, _e - ae);
              if (this.stale(u)) return;
              const re = se !== null && Number.isFinite(se) && se >= 0.05 && se < 5e3,
                fe = re ? se : ce;
              this.lastGpuFrameMs = re ? se : null;
              const me = fe / (t * i);
              (L(me, me * q * t, fe),
                o ? this.adaptMovingScale(fe, c, d, h, re) : (this.lastRestMs = fe));
            },
            ie = (
              V >= 0
                ? Promise.all([O, this.timer.readFrameMs(V)]).then(([, se]) => oe(se))
                : O.then(() => oe(null))
            ).finally(() => {
              const se = this.pendingWork.indexOf(ie);
              (se >= 0 && this.pendingWork.splice(se, 1), this.compositeIfPending(u));
            });
          this.pendingWork.push(ie);
        } else
          (await this.device.queue.onSubmittedWorkDone(),
            (this.lastGpuDoneAt = performance.now()),
            (te = !0));
      } else
        for (let R = 0; R < i;) {
          if (this.stale(u)) return !1;
          const T = Math.min(G, i - R);
          if (
            ((q = Math.max(q, T)),
            await $(R, T, W || (Q && D.length < De) ? D.length : null),
            this.stale(u))
          )
            return !1;
          (D.push([R, T]), (R += T));
        }
      for (; W;) {
        const R = H ?? (await this.readStats(D.length));
        if (((H = null), this.stale(u))) return !1;
        const T = Ga(R, D, e.eyeRounds < he, e.lampRounds < he);
        if (
          ((z = Math.max(z, T.eyeUsed)), (E = Math.max(E, T.lampUsed)), T.unfinished.length === 0)
        ) {
          X ||
            ((this.eyeRounds = Math.min(he, Math.max(ze, this.restEyeFloor, z + 1))),
            (this.lampRounds = Math.min(he, Math.max(ze, this.restLampFloor, E + 1))),
            z > 0 && (this.movingEyeRounds = Math.min(he, Math.max(1, z))),
            E > 0 && (this.movingLampRounds = Math.min(he, Math.max(1, E))));
          break;
        }
        if (
          (T.bumpEye &&
            ((this.eyeRounds = e.eyeRounds = he),
            e.lampRounds < he && (this.lampRounds = e.lampRounds = he)),
          T.bumpLamp && (this.lampRounds = e.lampRounds = he),
          T.halves.length > 0 &&
            this.dirtyEpoch === p &&
            (this.overflowBandRows = Math.min(this.overflowBandRows || i, ...T.halves)),
          (X ||= T.dropped),
          T.retry.length === 0)
        )
          break;
        ((U = !1), (D = T.retry), (W = D.length <= De));
        for (let N = 0; N < D.length; N++)
          if (this.stale(u) || (await $(D[N][0], D[N][1], W ? N : null), this.stale(u))) return !1;
      }
      if (!te) {
        U || P(0, i);
        const R = this.device.createCommandEncoder({ label: U ? "blit" : "post-blit" });
        U || this.post(e, R);
        const T = Q ? Math.min(D.length, De) : 0;
        (T > 0 && (n.end(), R.copyBufferToBuffer(this.statBuf, 0, this.movingStatRead, 0, T * 16)),
          this.present(e, R),
          this.device.queue.submit([n.finish(R)]),
          T > 0 && this.readMovingStats(T, u),
          U ||
            (await this.device.queue.onSubmittedWorkDone(),
            (this.lastGpuDoneAt = performance.now())));
      }
      (e.pipelined ||
        (_ || ((S = (performance.now() - y) / (t * i)), (C = S * q * t)),
        L(S, C, performance.now() - y)),
        !this.stale(u) && !l
          ? ((this.gbufState = this.state),
            (this.gbufPose = e.pose),
            (this.histIdx = 1 - this.histIdx),
            (this.histValid = !this.bgUpgrading),
            (this.prevCam = {
              eye: m,
              r: g,
              u: v,
              f0: w,
              scale: b,
              aspect: k,
              dstW: a,
              dstH: r,
              time: e.time,
              startedAt: y,
              preset: e.preset,
              xfVersion: e.xfVersion,
            }),
            (this.prevXf = e.xf),
            (this.seedFrom = {
              eye: m,
              f0: w,
              cam: e.shownCam,
              root: this.roots[0],
              time: e.time,
              preset: e.preset,
            }))
          : l && ((this.seedFrom = null), (this.seedsLive = !1)));
    }
    return !0;
  }
  /** After a frame: the moving scale fitted, or the resting picture's samples (or native tiles) moved on; its stats. */
  endFrame(e) {
    const {
      w: n,
      h: t,
      moving: i,
      tile: a,
      sample: r,
      scale: o,
      tier: l,
      judgeTier: u,
      startEpoch: f,
      cw: c,
      ch: d,
      tw: h,
      th: p,
      pipelined: m,
    } = e;
    i
      ? (m || this.adaptMovingScale(this.lastFrameMs, o, l, u), (this.restSample = 0))
      : a && this.dirtyEpoch === f
        ? (this.hiResTileIdx++,
          a.last && ((this.hiResValid = !0), (this.restSample = In)),
          (this.dirty = !1))
        : this.dirtyEpoch === f &&
          (this.lastFrameMs > 500 || (this.lastFrameMs > 200 && r >= 8)
            ? (this.restSample = In)
            : (this.restSample = r),
          (this.dirty = !1));
    const g = a?.last;
    return {
      ms: this.lastFrameMs,
      width: g ? c : n,
      height: g ? d : t,
      scale: g ? 1 : o,
      sample: r,
      moving: i,
      shaderCompileMs: this.shaderCompileMs,
      uploadMs: this.uploadMs,
      resolvedQuality: l,
      displayWidth: g ? c : h,
      displayHeight: g ? d : p,
    };
  }
}
function Qn(s, e) {
  return (
    s.yaw === e.yaw &&
    s.pitch === e.pitch &&
    s.radius === e.radius &&
    s.eye.every((n, t) => n === e.eye[t] && s.center[t] === e.center[t])
  );
}
class jr extends Hr {
  capRotate = !0;
  capActive = !1;
  lastView = null;
  fitInsets = {};
  setOrthographic(e) {
    this.orthographic !== e &&
      ((this.orthographic = e), (this.histValid = !1), (this.seedFrom = null), this.markDirty(!1));
  }
  getFitInsets() {
    return this.fitInsets;
  }
  setFitInsets(e) {
    this.fitInsets = { ...e };
  }
  resetHome(e = !0) {
    this.fitView(!0, e);
  }
  /** The camera's glides (a wheel zoom, a flight) stopped. */
  stopGlide() {
    ((this.fly = null), (this.zoomLeft = 0));
  }
  /** The camera to `to`: flown there (`animate`), else at once. */
  flyTo(e, n) {
    if (((this.zoomLeft = 0), n && this.fly && Qn(this.fly.to, e))) return;
    const t = this.getCameraState();
    if (Qn(t, e)) {
      this.fly = null;
      return;
    }
    (n ? (this.fly = { from: t, to: e, t: 0 }) : ((this.fly = null), this.applyFraming(e)),
      this.markDirty(!1));
  }
  presetAngles(e) {
    return this.orthographic && (e === "top" || e === "bottom")
      ? [ve[e][0], e === "top" ? 90 : -90]
      : ve[e];
  }
  fitView(e = !1, n = !0, t) {
    if (!this.state) return;
    const [i, a] = t ? this.presetAngles(t) : e ? ve.iso : [this.pose.yaw, this.pose.pitch],
      [r, o] = this.state.sweptBounds(),
      l = Yn(r, o, this.aspect(), i, a, this.fitInsets);
    this.flyTo({ ...l.pose, center: l.center, radius: l.radius }, n);
  }
  setView(e, n = !0) {
    const [t, i] = typeof e == "string" ? this.presetAngles(e) : [e.yaw, e.pitch];
    if (!Number.isFinite(t) || !Number.isFinite(i)) return;
    const a = ci(this.pose, this.center, t, i),
      r = this.lastView,
      l =
        r &&
        r.yaw === a.yaw &&
        r.pitch === a.pitch &&
        (this.fly ? this.fly.to === r : Qn(r, this.getCameraState()))
          ? r
          : { ...a, center: this.center, radius: this.radius };
    (this.flyTo(l, n), (this.lastView = this.fly?.to ?? l));
  }
  getCameraState() {
    return {
      orthographic: this.orthographic,
      eye: [...this.pose.eye],
      center: [...this.center],
      yaw: this.pose.yaw,
      pitch: this.pose.pitch,
      radius: this.radius,
      time: this.time,
    };
  }
  restoreCameraState(e) {
    (this.stopGlide(),
      (this.capActive = !1),
      (this.center = [...e.center]),
      (this.radius = e.radius),
      (this.pose = { eye: [...e.eye], yaw: e.yaw, pitch: e.pitch }),
      e.time !== this.time && this.setTime(e.time),
      this.markDirty(!1));
  }
  setCameraPose(e, n, t = !0) {
    const i = n[0] - e[0],
      a = n[1] - e[1],
      r = n[2] - e[2],
      o = Math.hypot(i, a, r);
    if (!(o >= 1e-6 && o < 1 / 0)) return;
    const l = i / o,
      u = a / o,
      f = r / o,
      c = Math.max(
        -89.5,
        Math.min(89.5, (Math.asin(Math.max(-1, Math.min(1, -f))) * 180) / Math.PI),
      ),
      d = Math.hypot(l, u) > 1e-6 ? (Math.atan2(-u, -l) * 180) / Math.PI : this.pose.yaw;
    this.flyTo({ eye: [...e], yaw: d, pitch: c, center: [...n], radius: this.radius }, t);
  }
  focusInstances(e, n = !0, t) {
    if (!this.state || e.length === 0) return !1;
    const i = this.state.bundle.manifest,
      a = this.state.xf,
      r = [1 / 0, 1 / 0, 1 / 0],
      o = [-1 / 0, -1 / 0, -1 / 0];
    for (const c of e) {
      const d = i.instances[c];
      d && ys(a, c * 12, i.bodies[this.state.shown[d.body]], r, o);
    }
    if (!Number.isFinite(r[0]) || !Number.isFinite(o[0])) return !1;
    const [l, u] = t ? this.presetAngles(t) : [this.pose.yaw, this.pose.pitch],
      f = Yn(r, o, this.aspect(), l, u, this.fitInsets);
    return (this.flyTo({ ...f.pose, center: f.center, radius: f.radius }, n), !0);
  }
  orbit(e, n, t) {
    (this.stopGlide(), (this.pose = li(this.pose, t ?? this.center, e, n)), this.markDirty("drag"));
  }
  pan(e, n) {
    this.stopGlide();
    const t = Math.hypot(
        this.pose.eye[0] - this.center[0],
        this.pose.eye[1] - this.center[1],
        this.pose.eye[2] - this.center[2],
      ),
      i = this.pose.eye;
    ((this.pose = ui(this.pose, t, Math.max(this.canvas.clientHeight, 1), e, n)),
      (this.center = [
        this.center[0] + (this.pose.eye[0] - i[0]),
        this.center[1] + (this.pose.eye[1] - i[1]),
        this.center[2] + (this.pose.eye[2] - i[2]),
      ]),
      this.markDirty("drag"));
  }
  zoom(e) {
    Number.isFinite(e) &&
      ((this.fly = null), (this.zoomLeft += e * Math.log(1 - 0.2)), this.markDirty(!0));
  }
  /** Whether the SpaceMouse cap is currently deflecting the camera. */
  get isSpaceMouseMoving() {
    return this.capActive;
  }
  /** Apply 3Dconnexion SpaceMouse 6-DOF axes & button actions (mirrors nav.rs `cap_step`). */
  applySpaceMouse(e, n, t) {
    let i = !1;
    for (const r of n)
      r.kind === "fit"
        ? (this.fitView(!1, !0), (i = !0))
        : r.kind === "view"
          ? (this.setView({ yaw: r.yaw, pitch: r.pitch }, !0), (i = !0))
          : r.kind === "lockRotation" && (this.capRotate = !this.capRotate);
    const a = tr(e, this.capRotate);
    if (a[0] !== 0 || a[1] !== 0 || a[2] !== 0 || a[3] !== 0 || a[5] !== 0) {
      const r = Math.min(Math.max(t, 0), Ce.maxDt);
      if ((this.stopGlide(), r > 0)) {
        const [o, l] = Ee(this.pose),
          c =
            -5 *
            (2 *
              Math.hypot(
                this.center[0] - this.pose.eye[0],
                this.center[1] - this.pose.eye[1],
                this.center[2] - this.pose.eye[2],
              ) *
              Nn()) *
            r,
          d = (o[0] * a[0] - l[0] * a[1]) * c,
          h = (o[1] * a[0] - l[1] * a[1]) * c,
          p = (o[2] * a[0] - l[2] * a[1]) * c;
        ((this.center = [this.center[0] + d, this.center[1] + h, this.center[2] + p]),
          (this.pose = {
            ...this.pose,
            eye: [this.pose.eye[0] + d, this.pose.eye[1] + h, this.pose.eye[2] + p],
          }),
          (this.pose = bs(this.pose, this.center, Math.exp(Ce.zoom * a[2] * r), this.radius)));
        const m = 180 / Math.PI;
        this.pose = Fn(this.pose, this.center, Ce.turn * a[5] * r * m, Ce.turn * a[3] * r * m);
      }
      ((this.capActive = !0), this.markDirty("drag"), (i = !0));
    } else this.capActive && ((this.capActive = !1), this.endDrag());
    return i;
  }
}
const us = (s) => s.map((e) => ({ ...e, override: Fe(e.override) }));
class Kr extends jr {
  lastSelectedPaths = [];
  pendingSelectedQuery = null;
  pendingSelectedIndices = null;
  lastOverrideEntries = null;
  sheetsOverrideJob = null;
  sheetsOverrideLoading = !1;
  onScalarOverlayChange;
  getSlicePlane() {
    return this.slicePlane
      ? {
          origin: [...this.slicePlane.origin],
          normal: [...this.slicePlane.normal],
        }
      : null;
  }
  getPartOverridesSnapshot() {
    return this.lastOverrideEntries ? us(this.lastOverrideEntries) : null;
  }
  restorePartOverridesSnapshot(e) {
    if (this.state) {
      if (!e || e.length === 0) {
        this.clearPartOverrides();
        return;
      }
      this.overridesChanged(this.restoreOverrides(e));
    }
  }
  /** The selected instances' paths. */
  selectedPaths() {
    const e = this.state.bundle.manifest.instances;
    return Array.from(this.selectedSet)
      .map((n) => e[n]?.path)
      .filter((n) => !!n);
  }
  /** `indices` (each a valid instance, once) added to the selection's set and bits. */
  addSelected(e) {
    for (const n of e)
      this.selectedSet.has(n) ||
        (this.selectedSet.add(n), (this.selectedWords[n >>> 5] |= 1 << (n & 31)));
    ((this.selectedCount = this.selectedSet.size),
      (this.selectedInst = this.selectedCount > 0 ? this.selectedSet.values().next().value : -1));
  }
  /** The instances at `paths` (or explicit `indices`) selected, in a selection buffer for `instances`. */
  selectPaths(e, n, t) {
    const i = Math.max(4, Math.ceil(Math.max(e.length, 1) / 32));
    if (
      ((this.selectedWords = new Uint32Array(i)),
      this.selectedBuf?.destroy(),
      (this.selectedBuf = this.storageBuf("selected-bits", i * 4)),
      this.selectedSet.clear(),
      (this.selectedCount = 0),
      (this.selectedInst = -1),
      t && t.length > 0)
    )
      this.addSelected(t.filter((a) => Number.isInteger(a) && a >= 0 && a < e.length));
    else if (n && n.length > 0) {
      const a = /* @__PURE__ */ new Map();
      for (let r = 0; r < e.length; r++) a.set(e[r].path, r);
      this.addSelected(n.map((r) => a.get(r)).filter((r) => r !== void 0));
    }
    (this.device.queue.writeBuffer(this.selectedBuf, 0, this.selectedWords),
      (this.lastSelectedPaths = this.selectedPaths()));
  }
  matchParts(e) {
    if (!this.state) return [];
    const n = e.trim();
    if (!n) return [];
    const t = this.state.bundle.manifest;
    if (n === "*") return Array.from({ length: t.instances.length }, (o, l) => l);
    const i = n.toLowerCase(),
      a = t.instances.map((o) => o.path.toLowerCase()),
      r = a.flatMap((o, l) => (o === i || o.startsWith(`${i}/`) || o.endsWith(`/${i}`) ? [l] : []));
    return r.length > 0 ? r : a.flatMap((o, l) => (o.includes(i) ? [l] : []));
  }
  getSelectedInstances() {
    return Array.from(this.selectedSet);
  }
  selectInstances(e) {
    if (!this.state || !this.selectedBuf) {
      ((this.pendingSelectedQuery = null), (this.lastSelectedPaths = []));
      const t = e.filter((i) => Number.isInteger(i) && i >= 0);
      this.pendingSelectedIndices = t.length > 0 ? t : null;
      return;
    }
    if (
      ((this.pendingSelectedQuery = null),
      (this.pendingSelectedIndices = null),
      e.length <= 1 && e.length === this.selectedCount && (e[0] ?? -1) === this.selectedInst)
    )
      return;
    const n = this.state.bundle.manifest.instances.length;
    (this.selectedSet.clear(),
      this.selectedWords.fill(0),
      this.addSelected(e.filter((t) => Number.isInteger(t) && t >= 0 && t < n)),
      (this.lastSelectedPaths = this.selectedPaths()),
      this.device.queue.writeBuffer(this.selectedBuf, 0, this.selectedWords),
      this.recomposite());
  }
  selectInstance(e) {
    this.selectInstances(e === null ? [] : [e]);
  }
  selectPart(e) {
    if (!e || !e.trim()) return (this.selectInstances([]), []);
    if (!this.state)
      return (
        (this.pendingSelectedQuery = e.trim()),
        (this.pendingSelectedIndices = null),
        (this.lastSelectedPaths = []),
        []
      );
    const n = this.matchParts(e);
    return (this.selectInstances(n), n);
  }
  restoreOverrides(e) {
    if (!this.state) return { structural: !1, dirtyTransformInsts: [] };
    const n = this.state.bundle.manifest,
      t = /* @__PURE__ */ new Map();
    for (let o = 0; o < n.instances.length; o++) {
      const l = n.instances[o].path;
      let u = t.get(l);
      (u || ((u = []), t.set(l, u)), u.push(o));
    }
    const i = /* @__PURE__ */ new Map(),
      a = [];
    for (const o of e)
      if (o.exactPath !== void 0) {
        for (const l of t.get(o.exactPath) ?? []) i.set(l, o.override);
        a.push({ exactPath: o.exactPath, override: Fe(o.override) });
      } else if (o.query !== void 0) {
        const l = this.matchParts(o.query);
        if (l.length === 0 && o.index !== void 0) {
          const u = o.index;
          Number.isInteger(u) &&
            u >= 0 &&
            u < n.instances.length &&
            (i.set(u, o.override),
            a.push({ exactPath: n.instances[u].path, override: Fe(o.override) }));
        } else {
          for (const u of l) i.set(u, o.override);
          a.push({ query: o.query, override: Fe(o.override) });
        }
      } else if (o.index !== void 0) {
        const l = o.index;
        Number.isInteger(l) &&
          l >= 0 &&
          l < n.instances.length &&
          (i.set(l, o.override),
          a.push({ exactPath: n.instances[l].path, override: Fe(o.override) }));
      }
    const r = this.state.setOverrides(i.entries());
    return ((this.lastOverrideEntries = a.length > 0 ? a : null), r);
  }
  applyOverrideMapToState(e) {
    if (!this.state) return { structural: !1, dirtyTransformInsts: [] };
    const n = this.state.bundle.manifest.instances,
      t = /* @__PURE__ */ new Map(),
      i = [],
      a = e instanceof Map ? e.entries() : Object.entries(e),
      r = (l, u) => {
        if (!Number.isInteger(l) || l < 0 || l >= n.length) return;
        t.set(l, u);
        const f = n[l]?.path;
        f && i.push({ exactPath: f, override: u });
      };
    for (const [l, u] of a) {
      if (typeof l == "number") {
        r(l, u);
        continue;
      }
      const f = l.trim(),
        c = this.matchParts(f);
      if (/^\d+$/.test(f) && c.length === 0) r(Number(f), u);
      else {
        for (const d of c) t.set(d, u);
        i.push({ query: l, override: u });
      }
    }
    const o = this.state.setOverrides(t.entries());
    return ((this.lastOverrideEntries = i.length > 0 ? us(i) : null), o);
  }
  ensureSheetsOverride() {
    const e = this.sheetsOverrideJob;
    if (!e || this.passes.sheetsOverride || this.sheetsOverrideLoading || this.destroyed) return;
    this.sheetsOverrideLoading = !0;
    const n = this.generation;
    this.pipes
      .compute(e.label, e.entry, e.code)
      .then((t) => {
        if (((this.sheetsOverrideLoading = !1), this.stale(n))) return;
        const i = { pipeline: t, bindings: e.bindings, group: null };
        (this.roomPixels > 0 && this.bindPass(i),
          (this.passes.sheetsOverride = i),
          this.state && this.state.hasAppearanceOverrides() && this.markDirty(!1));
      })
      .catch(() => {
        this.sheetsOverrideLoading = !1;
      });
  }
  setPartOverrides(e) {
    if (!this.state) {
      const n = [],
        t = e instanceof Map ? e.entries() : Object.entries(e);
      for (const [i, a] of t)
        if (typeof i == "number") n.push({ index: i, override: Fe(a) });
        else {
          const r = i.trim();
          /^\d+$/.test(r)
            ? n.push({ query: i, index: Number(r), override: Fe(a) })
            : r && n.push({ query: i, override: Fe(a) });
        }
      this.lastOverrideEntries = n.length > 0 ? n : null;
      return;
    }
    this.overridesChanged(this.applyOverrideMapToState(e));
  }
  clearPartOverrides() {
    if (((this.lastOverrideEntries = null), !this.state)) return;
    const e = this.state.clearOverrides();
    this.overridesChanged(e);
  }
  /**
   * After the state's overrides changed: where only placements (`transform`/`offset`) did and the
   * tables are on the GPU, the parts are re-placed now (so `focusInstances` and the like see them)
   * and their leaves refit next frame, the history carried by their rigid motion; else the tables
   * are rebuilt and the history dropped.
   */
  overridesChanged(e) {
    if (this.state) {
      if (
        (this.state.hasAppearanceOverrides() && this.ensureSheetsOverride(),
        e.dirtyTransformInsts.length > 0 && this.state.updateDirtyInstances(e.dirtyTransformInsts),
        !e.structural && !this.overridesDirty && this.tablesBuf)
      ) {
        if (e.dirtyTransformInsts.length > 0) {
          for (const n of e.dirtyTransformInsts) this.dirtyOverrideInsts.add(n);
          (this.overrideTransformVersion++, (this.motionDirty = !0), this.markDirty(!0));
        }
        return;
      }
      ((this.overridesDirty = !0),
        this.dirtyOverrideInsts.clear(),
        (this.histValid = !1),
        this.markDirty(!0));
    }
  }
  /** Solids cut through show their material on the plane; the floor is not cut. Kept through reloads. */
  setSlicePlane(e) {
    let n = null;
    if (e && e.origin.every(Number.isFinite) && e.normal.every(Number.isFinite)) {
      const r = Math.hypot(e.normal[0], e.normal[1], e.normal[2]);
      r > 0 &&
        Number.isFinite(r) &&
        (n = {
          origin: [e.origin[0], e.origin[1], e.origin[2]],
          normal: [e.normal[0] / r, e.normal[1] / r, e.normal[2] / r],
        });
    }
    const t = this.slicePlane,
      i = (r) => r.origin[0] * r.normal[0] + r.origin[1] * r.normal[1] + r.origin[2] * r.normal[2];
    (t === null || n === null
      ? t === n
      : Math.hypot(
          t.normal[0] - n.normal[0],
          t.normal[1] - n.normal[1],
          t.normal[2] - n.normal[2],
        ) <= 1e-6 && Math.abs(i(t) - i(n)) <= 1e-5) ||
      ((this.slicePlane = n),
      (this.groundDirty = !0),
      (this.histValid = !1),
      (this.seedFrom = null),
      this.markDirty(!0));
  }
  setArrows(e) {
    ((this.arrows.explicit = Za(e)), this.syncCombinedArrows());
  }
  clearArrows() {
    this.arrows.explicit.length !== 0 && ((this.arrows.explicit = []), this.syncCombinedArrows());
  }
  /** The arrows drawn: the caller's and the sim overlays' vectors (their pipelines made with the first). */
  combineArrows() {
    this.arrows.combine(this.simOverlay.vectors, () => this.recomposite());
  }
  syncCombinedArrows() {
    (this.combineArrows(), this.recomposite());
  }
  setOnScalarOverlayChange(e) {
    ((this.onScalarOverlayChange = e), e(this.simOverlay.activeScalar));
  }
  setSimOverlays(e) {
    const n = this.simOverlay.hasScalar();
    (this.state &&
      this.simOverlay.setPartPaths(this.state.bundle.manifest.instances.map((t) => t.path)),
      this.simOverlay.setOverlays(e, () => {
        this.simOverlay.hasScalar()
          ? ((this.histValid = !1), this.markDirty(!1))
          : this.recomposite();
      }),
      this.onScalarOverlayChange?.(this.simOverlay.activeScalar),
      n || this.simOverlay.hasScalar()
        ? (this.combineArrows(), (this.histValid = !1), this.markDirty(!1))
        : this.syncCombinedArrows());
  }
  clearSimOverlays() {
    this.simOverlay.overlays.length !== 0 && this.setSimOverlays([]);
  }
  getSimOverlays() {
    return this.simOverlay.overlays;
  }
  focusWitness(e, n, t = !0) {
    const a = this.simOverlay.overlays.find((h) => h.id === e)?.witnesses?.find((h) => h.id === n);
    if (!a) return !1;
    this.simOverlay.setFocusedWitness([e, n], () => this.recomposite());
    const r =
        a.camera_focus?.target_mm ??
        (a.geometry.kind === "segment"
          ? [
              0.5 * (a.geometry.a_mm[0] + a.geometry.b_mm[0]),
              0.5 * (a.geometry.a_mm[1] + a.geometry.b_mm[1]),
              0.5 * (a.geometry.a_mm[2] + a.geometry.b_mm[2]),
            ]
          : a.geometry.at_mm),
      o = Math.max(0.5, a.camera_focus?.radius_mm ?? a.radius_mm ?? 2),
      l = Math.tan((0.5 * 35 * Math.PI) / 180),
      u = Math.max(o / (0.28 * l), Math.max(2, this.radius * 0.04));
    let f = a.camera_focus?.direction ?? null;
    if (!f) {
      const h = (this.pose.yaw * Math.PI) / 180,
        p = (this.pose.pitch * Math.PI) / 180;
      f = [Math.cos(p) * Math.cos(h), Math.cos(p) * Math.sin(h), Math.sin(p)];
    }
    const c = Math.hypot(f[0], f[1], f[2]) || 1,
      d = [r[0] + (f[0] / c) * u, r[1] + (f[1] / c) * u, r[2] + (f[2] / c) * u];
    return (this.setCameraPose(d, r, t), !0);
  }
  focusPart(e, n = !0, t) {
    if (!this.state) return !1;
    const i = e.trim();
    return i ? this.focusInstances(this.matchParts(i), n, t) : (this.fitView(!1, n, t), !0);
  }
}
class Vr extends Kr {
  /** `geoBuf`'s size: room past the scene's words for a delta's (`applyDelta`). */
  geoCapBytes = 0;
  opsReg64 = !1;
  /** What the passes were made for that a delta may change (`passFlagsOf`): another, and a delta is refused. */
  passFlags = "";
  revision = null;
  hasLoadedOnce = !1;
  rootGpuError = null;
  bgCompile = Promise.resolve();
  /**
   * The scene's background passes made and put to use (a moving picture's own, the compiled
   * formulas'). They wait for the scene's first picture (`afterFirstPicture`); a caller that asks
   * for them may draw none, so asking begins them.
   */
  get compileReady() {
    return (this.firstPictureShown(), this.bgCompile);
  }
  /**
   * Show a bundle; one still inflating (`readBundleAsync`) has its passes compiled from its
   * manifest meanwhile (`prewarm`), its payload awaited where its buffers are written.
   */
  async loadBundle(e, n) {
    const t = ++this.generation,
      i = performance.now();
    this.pipes.pauseWarm();
    let a = !0,
      r = !1;
    const o = () => {
      a && ((a = !1), this.pipes.resumeWarm());
    };
    try {
      const l = "buffer" in e ? null : this.prewarm(e.manifest),
        u = !!(n?.preserveCamera && (this.state || this.hasLoadedOnce));
      (u
        ? this.state &&
          ((this.lastSelectedPaths = this.selectedPaths()),
          (this.pendingSelectedQuery = null),
          (this.pendingSelectedIndices = null))
        : ((this.hasLoadedOnce = !1),
          (this.lastSelectedPaths = []),
          (this.pendingSelectedQuery = null),
          (this.pendingSelectedIndices = null),
          (this.lastOverrideEntries = null),
          (this.slicePlane = null),
          (this.playing = !1),
          this.stopGlide()),
        (this.rootGpuError = null),
        (this.bgUpgrading = !1),
        (this.previewHeld = !1),
        this.firstPictureShown(),
        (this.state = null),
        (this.gbufState = null),
        (this.gbufPose = null),
        (this.passes = Bs()),
        (this.directLut = null),
        (this.sheetsOverrideJob = null),
        (this.sheetsOverrideLoading = !1),
        (this.groundDirty = !0),
        this.ground.clear(),
        this.display.unbind(!0),
        this.arrows.unbind(),
        this.aoFilters.unbind(),
        this.forgetHistory());
      const f = !!(this.geoBuf || this.tablesBuf || this.instBuf || this.geoHiTex);
      if ((await this.idle(), f && (await this.device.queue.onSubmittedWorkDone()), this.stale(t)))
        return;
      const c = "buffer" in e ? e : await e.bundle;
      if (this.stale(t)) return;
      if (!Number.isSafeInteger(c.binOffset) || c.binOffset < 0 || c.binOffset % 4 !== 0)
        throw new Error("Invalid geometry payload offset");
      ps(c.manifest, c.buffer.byteLength - c.binOffset);
      const d = new Mt(c);
      ((this.state = d), (this.hasLoadedOnce = !0));
      const h = c.manifest;
      ((this.hasFormulas = h.has_moving && h.marched > 0),
        (this.selectedInst = -1),
        this.selectedSet.clear(),
        (this.selectedCount = 0),
        (this.overridesDirty = !1),
        (this.motionDirty = !1),
        (this.timeMotionDirty = !1),
        this.dirtyOverrideInsts.clear(),
        (this.pendingComposite = !1),
        (this.hiResTiles = []),
        (this.hiResTileIdx = 0),
        (this.hiResValid = !1),
        (this.hiResGbufDirty = !1),
        u || this.display.drop(),
        (this.time = u
          ? h.time_span
            ? Math.min(Math.max(this.time, h.time_span[0]), h.time_span[1])
            : 0
          : h.time_span
            ? h.time_span[0]
            : 0),
        h.time_span || (this.playing = !1));
      const p = u && h.time_span ? d.setTime(this.time).moments : null;
      (u && this.lastOverrideEntries && this.restoreOverrides(this.lastOverrideEntries),
        u ||
          ((this.lastOverrideEntries = null),
          (this.lastSelectedPaths = []),
          (this.pendingSelectedQuery = null),
          (this.pendingSelectedIndices = null),
          (this.arrows.explicit = []),
          (this.arrows.all = []),
          this.simOverlay.setOverlays([], () => {}),
          this.onScalarOverlayChange?.(null)),
        this.simOverlay.setPartPaths(h.instances.map((O) => O.path)),
        this.simOverlay.invalidateScene());
      const m = u ? this.pendingSelectedQuery : null,
        g = u ? this.pendingSelectedIndices : null;
      if (((this.pendingSelectedQuery = null), (this.pendingSelectedIndices = null), g !== null))
        this.selectPaths(h.instances, null, g);
      else {
        const O = m
          ? this.matchParts(m).map((oe) => h.instances[oe].path)
          : u && this.lastSelectedPaths.length > 0
            ? this.lastSelectedPaths
            : null;
        this.selectPaths(h.instances, O);
      }
      const v = d.buildTables(d.rebuildInstances());
      this.useTables(v);
      const w = h.geo_bytes / 4,
        { geoSplit: b, limitWords: k } = $t(this.device, h.geo_bytes);
      this.geoSplit = b;
      const x = b * 4,
        A = c.binOffset + h.geo_offset,
        P = Ka(
          new Uint8Array(c.buffer, A, h.geo_bytes),
          h.meta_ops,
          h.tree_at,
          x,
          h.patch_ops_offsets,
        ),
        y = P.ok;
      this.opsReg64 = y;
      const B = w - b,
        I = B > 0;
      if (
        ((this.geoCapBytes = I ? Math.max(x, 16) : Jt(x, k * 4)),
        this.geoBuf?.destroy(),
        (this.geoBuf = this.storageBuf("geo", this.geoCapBytes, GPUBufferUsage.COPY_SRC)),
        x > 0)
      ) {
        this.device.queue.writeBuffer(this.geoBuf, 0, c.buffer, A, x);
        for (const O of P.writes) this.device.queue.writeBuffer(this.geoBuf, O.at, O.bytes);
      }
      this.geoHiTex?.destroy();
      const F = I ? new Uint32Array(c.buffer, A + x, B) : null;
      ((this.geoHiTex = Xa(this.device, F)),
        (this.geoHiView = this.geoHiTex.createView({ dimension: "2d-array" })),
        (this.geoHiWords = F),
        p && this.uploadMoments(p));
      const M = Math.max(v.words.byteLength + Math.min(v.words.byteLength, 4 * 1024 * 1024), 1024);
      if (
        ((this.tablesCapBytes = M),
        this.tablesBuf?.destroy(),
        (this.tablesBuf = this.storageBuf("tables", M)),
        this.device.queue.writeBuffer(this.tablesBuf, 0, v.words),
        this.instBuf?.destroy(),
        (this.instBuf = this.storageBuf("insts", Math.max(d.instWords.byteLength, 16))),
        this.device.queue.writeBuffer(this.instBuf, 0, d.instWords),
        !u)
      ) {
        const [O, oe] = d.sweptBounds(),
          ie = Yn(O, oe, this.aspect(), -55, 30, this.fitInsets);
        ((this.pose = ie.pose), (this.center = ie.center), (this.radius = ie.radius));
      }
      ((this.lastLodRad = 0),
        (this.pendingMoments = null),
        (this.uploadMs = performance.now() - i));
      const G = performance.now(),
        L = this.roots[1] !== Ie,
        _ = { useGeoHi: I, opsReg64: y, hasClear: L },
        S = l && Na(l.flags, _) ? l.plan : this.planShaders(h, _);
      ((d.allowClearOverrides = S.sheetsSupportsFormulas),
        !S.sheetsSupportsFormulas &&
          d.overrides.size > 0 &&
          (this.uploadTables(d.buildTables(d.rebuildInstances())),
          this.device.queue.writeBuffer(this.instBuf, 0, d.instWords)),
        (this.usingInterp = S.usingInterp));
      const C = (O) => (O && h.marched > 8e4 ? 64 : 0);
      ((this.rowsPerBand = C(this.usingInterp || !!S.hybridCode)),
        (this.pacedBands = !0),
        (this.bandPxMs = 0),
        (this.watchdogBand = !1),
        (this.eyeRounds = ze),
        (this.lampRounds = ze),
        (this.movingEyeRounds = ze),
        (this.movingLampRounds = ze),
        (this.movingOverflowHold = 0),
        (this.overflowBandRows = 0),
        (this.movingScale = this.rowsPerBand > 0 ? 0.5 : 0.75),
        (this.auto.survival = !1));
      const $ = async (O) => ({
        label: O.label,
        pipeline: await this.pipes.compute(O.label, O.entry, O.code),
        bindings: O.bindings,
        group: null,
      });
      ((this.aoJobs = S.aoJobs), (this.sheetsOverrideJob = S.sheetsOverrideJob));
      const D = S.jobs.map($);
      ((this.passFlags = Qt(h, L, d.allowClearOverrides)), (this.revision = n?.revision ?? null));
      const q = (O, oe) => $({ label: O, entry: O, code: Ge(Es, O), bindings: oe }),
        W = Promise.all([
          q("clear_frame", [42, 52]),
          q("clear_left", [42]),
          q("clear_fatom", [52]),
          ...(S.paintAt === null ? [] : [q("clear_painted", [42])]),
        ]),
        [U, te] = await Promise.all([Promise.all(D), W]);
      if (this.stale(t)) return;
      const X = this.passes;
      (([X.eye, X.sheets, X.lamp, X.shade, X.planSheets] = [U[0], U[1], U[2], [U[3], null], U[4]]),
        (this.eyeLod = S.eyeLod),
        ([X.shadePaint, X.planPaint] =
          S.paintAt === null ? [null, null] : [[U[S.paintAt], null], U[S.paintAt + 1]]),
        (X.sheetsPaint = S.sheetsPaintAt === null ? null : U[S.sheetsPaintAt]),
        d.hasAppearanceOverrides() && this.ensureSheetsOverride(),
        (X.clears = { frame: te[0], left: te[1], fatom: te[2], painted: te[3] ?? null }),
        (X.formula = qa(S, U)),
        (this.directLut = X.formula ? S.directLut : null),
        (this.shaderCompileMs = performance.now() - G),
        (this.roomPixels = 0),
        this.ensureFrameBuffers(Math.max(this.canvas.width, 1) * Math.max(this.canvas.height, 1)),
        this.ensureAo());
      const {
          eyeFast: z,
          lampFast: E,
          sheetsFast: H,
          sheetsFastPaint: Q,
          eyeAgainFast: Z,
          lampAgainFast: R,
        } = S.moving,
        T = [z, E, H, Q, Z, R],
        N = Wa(S, this.fused);
      Promise.all([$(S.groundJob), this.ground.whenReady])
        .then(([O]) => {
          this.stale(t) ||
            (this.bindPass(O), (X.ground = O), (this.groundDirty = !0), this.invalidateShading());
        })
        .catch((O) => console.warn("[ground shade]", O));
      const V =
        !this.bgCompileActive &&
        N !== null &&
        [...T, ...N].every((O) => !O || this.pipes.ready(O.entry, O.code));
      (this.markDirty(this.rowsPerBand > 0 && (!V || !!S.hybridCode)),
        (this.previewEpoch = -1),
        (this.bgUpgrading = !!(S.deferCompiled && S.fastTexts)),
        (this.previewHeld = this.bgUpgrading));
      const j = [...T, ...(N ?? [])]
        .filter((O) => O !== null)
        .every((O) => this.pipes.ready(O.entry, O.code))
        ? Promise.resolve()
        : new Promise((O) => (this.afterFirstPicture = O));
      ((this.bgCompile = j
        .then(async () => {
          const O = [];
          let oe = 0;
          if (N) {
            const K = N.map((ne, J) => ({ job: ne, idx: J })).sort(
              (ne, J) => J.job.code.length - ne.job.code.length,
            );
            for (const { job: ne, idx: J } of K) O.push({ kind: "upgrade", idx: J, job: ne });
            oe = N.length;
          }
          let ie = 0;
          T.forEach((K, ne) => {
            K && (O.push({ kind: "moving", idx: ne, job: K }), ie++);
          });
          const se = new Array(T.length).fill(null);
          let _e = !1,
            ae = Promise.resolve();
          const ce = () => {
              ae = (async () => {
                if (!_e && (await Promise.resolve(), await this.idle(), !this.stale(t))) {
                  for (const K of se) K && this.bindPass(K);
                  [
                    X.eyeFast,
                    X.lampFast,
                    X.sheetsFast,
                    X.sheetsFastPaint,
                    X.eyeAgainFast,
                    X.lampAgainFast,
                  ] = se;
                }
              })();
            },
            re = N ? new Array(N.length) : [];
          let fe = !1,
            me = Promise.resolve();
          const le = () => {
            me = (async () => {
              !N ||
                fe ||
                this.stale(t) ||
                (await this.idle(),
                !(this.stale(t) || !X.formula) &&
                  (Ha(X.formula, S, re),
                  this.writeLutCount(),
                  (this.bgUpgrading = !1),
                  (this.previewHeld = !1),
                  (this.usingInterp = !1),
                  (this.rowsPerBand = C(!!S.hybridCode)),
                  (this.bandPxMs = 0),
                  (this.pacedBands = this.rowsPerBand > 0),
                  this.rebindAll(),
                  this.markDirty(!1)));
            })();
          };
          ie === 0 && ce();
          let ue = 0;
          const Y = async () => {
            for (; ue < O.length && !this.stale(t);) {
              const K = O[ue++];
              (K.kind === "upgrade" && fe) ||
                (await this.runInCompileBatch(async () => {
                  if (!this.stale(t))
                    if (K.kind === "moving") {
                      try {
                        se[K.idx] = await $(K.job);
                      } catch (ne) {
                        (_e || console.warn("[moving passes]", ne), (_e = !0));
                      }
                      --ie === 0 && ce();
                    } else {
                      if (!fe)
                        try {
                          re[K.idx] = await $(K.job);
                        } catch (ne) {
                          (fe || console.warn("[background compile]", ne),
                            (S.movingHybrid && K.idx >= re.length - 2) || (fe = !0));
                        }
                      --oe === 0 && le();
                    }
                }));
            }
          };
          (await Promise.all(Array.from({ length: Math.min(vt, O.length) }, () => Y())),
            await Promise.all([ae, me]));
        })
        .catch((O) => console.warn("[background compile]", O))
        .finally(() => {
          (this.stale(t) || (this.previewHeld = !1), o());
        })),
        (r = !0),
        V && (await this.bgCompile));
    } finally {
      r || o();
    }
  }
  planShaders(e, n) {
    return Ua(e, n, this.fused, this.lodMode !== "auto", this.device.adapterInfo?.vendor === "amd");
  }
  /**
   * Begin compiling the passes a manifest's scene likely takes (`shaderPlan`) before its payload
   * is read: its ops in 64 registers where they are in Bank 0, its clear instances the manifest's.
   */
  prewarm(e) {
    const n = $t(this.device, e.geo_bytes).geoSplit,
      t = {
        useGeoHi: n < e.geo_bytes / 4,
        opsReg64: e.tree_at <= n,
        hasClear: e.instances.some((a) => a.clear),
      },
      i = this.planShaders(e, t);
    for (const a of i.jobs) this.pipes.compute(a.label, a.entry, a.code).catch(() => {});
    return { flags: t, plan: i };
  }
  /** The revision of the scene shown (`LoadBundleOptions.revision`, or a delta's), if known. */
  get bundleRevision() {
    return this.revision;
  }
  /** Snapshot of the currently loaded bundle and revision (for temporary target-isolated captures). */
  getLoadedBundle() {
    return this.state ? { bundle: this.state.bundle, revision: this.revision } : null;
  }
  getInstanceCount() {
    return this.state ? this.state.bundle.manifest.instances.length : 0;
  }
  getInstancePaths() {
    return this.state ? this.state.bundle.manifest.instances.map((e) => e.path) : [];
  }
  /**
   * Apply a delta (`parseDelta`) from the scene shown, keeping every pipeline, the camera, the
   * selection and the overrides: its words written after the geometry's, its instances, looks and
   * motion in place of theirs. False, the scene as it was, where the delta is not from the
   * revision shown, or needs other passes or more room than Bank 0 has: then load the bundle.
   */
  async applyDelta(e) {
    const n = this.generation,
      t = performance.now(),
      i = this.state,
      a = { ...e.manifest };
    if (
      !i ||
      !this.passes.eye ||
      !this.geoBuf ||
      this.revision === null ||
      a.base_revision !== this.revision
    )
      return !1;
    const r = i.bundle.manifest,
      o = Hs(this.device) * 4,
      l = r.geo_bytes;
    if (
      !Number.isSafeInteger(a.base_geo_words) ||
      a.base_geo_words * 4 !== l ||
      this.geoSplit * 4 < l ||
      a.geo_bytes > o ||
      e.patch.byteLength !== a.patch_geo_bytes ||
      a.patch_geo_bytes % 4 !== 0 ||
      l + a.patch_geo_bytes !== a.geo_bytes
    )
      return !1;
    let u = null,
      f = e.patch;
    if (f.byteLength > 0) {
      const m = new Uint8Array(a.geo_bytes);
      (m.set(new Uint8Array(i.bundle.buffer, i.bundle.binOffset + r.geo_offset, l)),
        m.set(f, l),
        (u = m.buffer),
        (f = m.subarray(l)));
    }
    if (
      this.opsReg64 &&
      a.patch_ops_offsets.length > 0 &&
      ((f = f.slice()), !qs(f, l, r.meta_ops * 4, a.patch_ops_offsets))
    )
      return !1;
    const c = {
        ...r,
        name: a.name,
        lo: a.lo,
        hi: a.hi,
        cell: a.cell,
        clear_needs_formulas: a.clear_needs_formulas,
        clear_has_formulas: a.clear_has_formulas,
        bodies: a.bodies,
        shown: a.shown,
        instances: a.instances,
        looks: a.looks,
        moving_parts: a.moving_parts,
        deforming_bodies: a.deforming_bodies,
        time_span: a.time_span,
        motion: a.motion,
        geo_offset: u ? 0 : r.geo_offset,
        geo_bytes: a.geo_bytes,
        patch_ops_offsets: [...(r.patch_ops_offsets ?? []), ...a.patch_ops_offsets],
      },
      d = a.motion_kept ? i.bundle : e,
      h = {
        manifest: c,
        buffer: u ?? i.bundle.buffer,
        binOffset: u ? 0 : i.bundle.binOffset,
        motionXf: d.motionXf,
        motionGroupXf: d.motionGroupXf,
        motionMemberRel: d.motionMemberRel,
        motionMoments: d.motionMoments,
      },
      p = new Mt(h);
    return (
      (p.allowClearOverrides = i.allowClearOverrides),
      this.runIdle(async () => {
        if ((await this.device.queue.onSubmittedWorkDone(), this.stale(n) || this.state !== i))
          return !1;
        const m = c.time_span ? Math.min(Math.max(this.time, c.time_span[0]), c.time_span[1]) : 0,
          g = c.time_span ? p.setTime(m).moments : null,
          v = this.lastOverrideEntries ? this.lastOverrideEntries.map((k) => ({ ...k })) : null,
          w = this.selectedPaths();
        ((this.state = p), v && this.restoreOverrides(v));
        const b = p.buildTables(p.rebuildInstances());
        if (Qt(c, b.roots[1] !== Ie, p.allowClearOverrides) !== this.passFlags)
          return ((this.state = i), v && (this.lastOverrideEntries = v), !1);
        if (
          ((this.time = m),
          c.time_span || (this.playing = !1),
          (this.pendingMoments = null),
          (this.motionDirty = !1),
          (this.timeMotionDirty = !1),
          (this.overridesDirty = !1),
          this.forgetHistory(),
          this.dirtyOverrideInsts.clear(),
          (this.pendingComposite = !1),
          (this.lastLodRad = 0),
          a.geo_bytes > this.geoCapBytes)
        ) {
          const k = Jt(a.geo_bytes, o),
            x = this.storageBuf("geo", k, GPUBufferUsage.COPY_SRC),
            A = this.device.createCommandEncoder();
          (A.copyBufferToBuffer(this.geoBuf, 0, x, 0, l),
            this.device.queue.submit([A.finish()]),
            this.geoBuf.destroy(),
            (this.geoBuf = x),
            (this.geoCapBytes = k));
        }
        return (
          a.patch_geo_bytes > 0 && this.device.queue.writeBuffer(this.geoBuf, l, f),
          (this.geoSplit = a.geo_bytes / 4),
          this.simOverlay?.setPartPaths(c.instances.map((k) => k.path)),
          this.simOverlay?.invalidateScene(),
          this.selectPaths(c.instances, w),
          this.uploadTables(b),
          (!this.instBuf || this.instBuf.size < p.instWords.byteLength) &&
            (this.instBuf?.destroy(),
            (this.instBuf = this.storageBuf("insts", Math.max(p.instWords.byteLength, 16)))),
          this.device.queue.writeBuffer(this.instBuf, 0, p.instWords),
          this.uploadMoments(g),
          (this.revision = a.revision),
          (this.uploadMs = performance.now() - t),
          (this.shaderCompileMs = 0),
          this.rebindAll(),
          (this.groundDirty = !0),
          this.markDirty(!1),
          !0
        );
      })
    );
  }
}
const Xr = 64;
class bt extends Vr {
  /** This player moves parts by `PartOverride.transform` (SE(3) deltas), refitting rather than rebuilding. */
  supportsTransformOverrides = !0;
  onErrorCb;
  static async create(e, n) {
    const { device: t, context: i, format: a } = await Yi(e),
      r = /* @__PURE__ */ new Map(),
      o = new ot(t, r),
      l = ta(t, o, a),
      [u, f, c, d, h] = await Promise.all([
        $i(t),
        gt.create(t, 0),
        t.createComputePipelineAsync({
          label: "reproj-seed",
          layout: "auto",
          compute: { module: o.module("reproj-seed", Xi), entryPoint: "seed" },
        }),
        l.composite(),
        l.blit(),
        // Scene-independent clear passes overlap with StudioEnv + probeFma so first loadBundle hits cache.
        ...["clear_frame", "clear_left", "clear_fatom", "clear_painted"].map((m) =>
          o.compute(m, m, Ge(Es, m)).catch(() => null),
        ),
      ]),
      p = new bt(e, t, i, a, u, f, d, h, c, o);
    return (
      (p.warmTimer = setTimeout(() => {
        ((p.warmTimer = null), p.destroyed || o.warmBase(Os(u).jobs));
      }, 400)),
      (p.onErrorCb = n?.onError),
      t.addEventListener("uncapturederror", (m) => {
        const g = m.error?.message || String(m.error);
        p.handleUncapturedGpuError(g);
      }),
      t.lost.then((m) => {
        if (!p.destroyed) {
          const g = `WebGPU device lost (${m.reason}): ${m.message}`;
          (console.error(g), n?.onError?.(g));
        }
      }),
      p
    );
  }
  /**
   * Surfaces the first root WebGPU error for the current scene without letting cascading
   * secondary `"is invalid due to a previous error"` messages overwrite it.
   */
  handleUncapturedGpuError(e) {
    console.error("[WebGPU uncaptured error]", e);
    const n = e.includes("is invalid due to a previous error");
    (n && this.rootGpuError !== null) ||
      (!n && this.rootGpuError === null && (this.rootGpuError = e), this.onErrorCb?.(e));
  }
  /** Enable or disable progressive native-resolution (e.g. 5K) tiled crisp snap-back when settled. */
  setNativeHiRes(e) {
    const n = !!e;
    this.nativeHiRes !== n &&
      ((this.nativeHiRes = n), n || this.display.dropHiRes(), this.markDirty(!1));
  }
  getNativeHiRes() {
    return this.nativeHiRes;
  }
  /** Configure weak-GPU / low-power interactive shading budget ('auto' | true | false). */
  setLowPowerMode(e) {
    const n = e === "auto" ? "auto" : !!e;
    this.lowPowerMode !== n && ((this.lowPowerMode = n), this.markDirty(!1));
  }
  getLowPowerMode() {
    return this.lowPowerMode;
  }
  /**
   * How the picture spends the GPU (`QUALITY`): `auto` (from AUTO_START) steps among
   * `performance`, `standard` and `studio` by measured moving frame time (and below `performance`
   * where even that is slow: AUTO_SURVIVAL); any other is held. An old name (`low`, `light`,
   * `medium`, `high`, `balanced`, `ultra`) is taken as its new one; an unknown one throws.
   */
  setQuality(e) {
    const n = typeof e == "string" ? $s(e) : null;
    if (n === null) throw new Error(`unknown quality: ${String(e)}`);
    n !== this.quality &&
      ((this.quality = n),
      (this.auto = new ei()),
      this.resolveQuality(n === "auto" ? Js : n) ||
        this.onQualityChange?.({ tier: this.quality, resolved: this.resolvedQuality }),
      this.markDirty(!1));
  }
  getQuality() {
    return this.quality;
  }
  getResolvedQuality() {
    return this.resolvedQuality;
  }
  /** Told of each change of quality, asked for or `auto`'s own. */
  setOnQualityChange(e) {
    this.onQualityChange = e;
  }
  /** Re-present the retained picture and copy it before WebGPU releases the
   * canvas texture. This includes the final sharpening at full device size,
   * without stopping playback or changing the camera for an inspection. */
  async captureCanvasPng() {
    if ((this.inFlight && (await this.notInFlight()), this.dirty && !(await this.step(0))))
      throw new Error("Picture is not ready.");
    const e = this.display;
    if (this.destroyed || !this.state || !e.shownTex) throw new Error("No displayed picture.");
    const n = this.device.createCommandEncoder({ label: "snapshot-present" });
    return (
      e.present(n, e.blitGroupOf(e.shownTex.createView())),
      this.device.queue.submit([n.finish()]),
      new Promise((t, i) => {
        this.canvas.toBlob((a) => (a ? t(a) : i(new Error("PNG encoding failed."))), "image/png");
      })
    );
  }
  async capturePng(e) {
    if (this.destroyed || !this.state)
      throw new Error("No scene is currently loaded in the viewport.");
    const n = this.autoLoop;
    this.autoLoop = !1;
    try {
      if (
        (this.bgUpgrading && (await this.compileReady),
        this.inFlight && (await this.notInFlight()),
        await this.flushPendingWork(),
        await this.waitNoIdlePending(),
        this.destroyed || !this.state)
      )
        throw new Error("Viewport was destroyed before capture.");
      (this.stopGlide(), (this.lastMoveAt = -1 / 0));
      const t = this.display;
      for (
        let a = 0;
        a < 4 &&
        (this.dirty ||
          this.restSample === 0 ||
          !t.dispTex ||
          this.renderW === 0 ||
          this.renderH === 0);
        a++
      ) {
        if ((await this.waitNoIdlePending(), this.destroyed || !this.state))
          throw new Error("Viewport was destroyed before capture.");
        ((this.dirty = !0),
          (this.restSample = 0),
          await this.step(0),
          await this.flushPendingWork());
      }
      if (this.destroyed || !this.state) throw new Error("Viewport was destroyed before capture.");
      if (this.dirty || this.restSample === 0 || !t.dispTex || this.dispW <= 0 || this.dispH <= 0)
        throw new Error("Viewport display texture is not ready.");
      const i = t.shownTex !== null && t.shownTex === t.hiResTex && t.hiResTexSize[0] > 0;
      return await t.snapshot(
        i ? t.hiResTexSize[0] : this.dispW,
        i ? t.hiResTexSize[1] : this.dispH,
        e,
      );
    } finally {
      this.autoLoop = n;
    }
  }
  /** AO on or off whatever the quality (null: as the quality draws it, only `studio`). */
  setAo(e) {
    const n = e === null ? null : !!e;
    this.aoOverride !== n && ((this.aoOverride = n), this.ensureAo(), this.markDirty(!1));
  }
  /** Configure hierarchical LOD proxy threshold in pixels ('auto' or explicit px; 0 disables LOD). */
  setLod(e) {
    const n = e === "auto" ? "auto" : Number.isFinite(e) ? Math.max(0, e) : "auto";
    if (this.lodMode !== n) {
      if (((this.lodMode = n), (this.histValid = !1), n !== "auto" && !this.eyeLod && this.state)) {
        this.loadBundle(this.state.bundle, {
          preserveCamera: !0,
          revision: this.bundleRevision ?? void 0,
        }).catch((t) => console.warn("[setLod]", t));
        return;
      }
      this.markDirty(!1);
    }
  }
  getLod() {
    return this.lodMode;
  }
  setStudio(e) {
    const n = Ye.length,
      t = Number.isFinite(e) ? Math.round(e) : 0;
    return (
      (this.presetIndex = ((t % n) + n) % n),
      this.studio.rebuild(this.device, this.presetIndex),
      (this.seedFrom = null),
      (this.seedsLive = !1),
      this.markDirty(!1),
      Ye[this.presetIndex].name
    );
  }
  cycleStudio() {
    return this.setStudio(this.presetIndex + 1);
  }
  warmTimer = null;
  destroy() {
    ((this.destroyed = !0),
      this.warmTimer !== null && (clearTimeout(this.warmTimer), (this.warmTimer = null)),
      this.generation++,
      this.endInFlight(),
      this.wakeIdleDone(),
      (this.pendingWork = []),
      (this.restStatPending = []),
      this.pipes.clear());
    for (const e of [
      this.camBuf,
      this.layBuf,
      this.litBuf,
      this.roundBuf,
      this.flayBuf,
      this.fargsBuf,
      this.statBuf,
      this.statRead,
      this.movingStatRead,
      ...this.restStatRead,
    ])
      e.destroy();
    for (const e of [this.aoFilters, this.display, this.simOverlay]) e.destroy();
    for (const e of [
      this.geoBuf,
      this.geoHiTex,
      this.tablesBuf,
      this.instBuf,
      this.gbuf,
      this.veilBuf,
      this.imageBuf,
      this.todoBuf,
      this.leftBuf,
      this.fmemBuf,
      this.fatomBuf,
    ])
      e?.destroy();
    for (const e of [
      this.selectedBuf,
      this.motionBuf,
      this.arrows,
      this.seedTex?.tex,
      this.seedCamBuf,
      this.studio.texture,
      this.ground,
      this.timer,
    ])
      e?.destroy();
    (this.context.unconfigure(), this.device.destroy());
  }
  /** Never mistake a refining picture for empty space, or wait across a move or reload. */
  async finishRestFrame() {
    if (this.playing || this.fly || this.zoomLeft || performance.now() - this.lastMoveAt < it)
      return !1;
    const e = this.pickEpoch,
      n = this.generation;
    return (await this.notInFlight(), !this.stale(n) && this.pickEpoch === e);
  }
  /**
   * Which pixels would pick this occurrence, without changing selection. Sample up to 64
   * canvas-relative CSS rows in the resting view. A tile or proxy needs an exact row trace.
   * Null for a busy or stale picture. Only known hits contribute to the intervals.
   */
  async visibleRows(e, n) {
    if (this.inFlight && !(await this.finishRestFrame())) return null;
    const t = this.state;
    if (
      !t ||
      this.destroyed ||
      !Number.isInteger(e) ||
      !t.bundle.manifest.instances[e] ||
      this.fly ||
      this.zoomLeft ||
      this.playing ||
      this.inFlight ||
      this.pickPending ||
      this.restSample < 1 ||
      this.gbufState !== t ||
      performance.now() - this.lastMoveAt < it
    )
      return null;
    const i = this.canvas.getBoundingClientRect(),
      a = this.renderW,
      r = this.renderH,
      o = this.gbufInexact();
    if (
      !this.gbuf ||
      !this.veilBuf ||
      !a ||
      !r ||
      !(i.width > 0 && i.height > 0) ||
      (o && !this.canRetrace())
    )
      return null;
    const [l, u] = this.lastJitter,
      f = this.pickEpoch,
      c = [
        ...new Set(
          n
            .slice(0, Xr)
            .filter((v) => v >= 0 && v < i.height)
            .map((v) => Math.min(r - 1, Math.max(0, Math.round((v / i.height) * r - 0.5 - u)))),
        ),
      ].sort((v, w) => v - w),
      d = (v) => {
        const w = i.width / a,
          b = i.height / r,
          k = (x) => (x + 0.5 + l) * w;
        return {
          pixel: [w, b],
          rows: v.map((x, A) => ({
            y: (c[A] + 0.5 + u) * b,
            complete: x.complete,
            runs: x.runs.map(([P, y]) => [k(P), k(y)]),
            scene: x.scene && [k(x.scene[0]), k(x.scene[1])],
          })),
        };
      };
    if (!c.length) return d([]);
    const h = this.generation,
      p = a * (de + we),
      m = this.device.createBuffer({
        size: c.length * p,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
    let g = null;
    try {
      o &&
        (this.hiResGbufDirty &&
          this.writeFrameCam(this.lastRenderPose ?? this.pose, a, r, this.lastRenderAspect, l, u),
        (g = this.rowBackup(a, "locate-row-backup")));
      let v = this.device.createCommandEncoder();
      for (const [w, b] of c.entries())
        (g && this.retraceRow(v, g, b, a),
          v.copyBufferToBuffer(this.gbuf, b * a * de, m, w * p, a * de),
          v.copyBufferToBuffer(this.veilBuf, b * a * we, m, w * p + a * de, a * we),
          g && this.restoreRow(v, g, b, a),
          (g || w === c.length - 1) &&
            (this.device.queue.submit([v.finish()]),
            w < c.length - 1 && (v = this.device.createCommandEncoder())));
      try {
        await m.mapAsync(GPUMapMode.READ);
      } catch {
        return null;
      }
      return this.stale(h) || this.state !== t || this.pickEpoch !== f
        ? null
        : d(Ea(m.getMappedRange(), a, c.length, e));
    } finally {
      (m.destroy(), g?.destroy());
    }
  }
  /** The G-buffer does not hold the full frame's exact hits: LOD proxies drew it, or a native tile was drawn over it. */
  gbufInexact() {
    return this.lastLodRad > 0 || this.hiResGbufDirty;
  }
  /** A row of the full frame can be traced again (`retraceRow`). */
  canRetrace() {
    return this.passes.eye !== null && this.leftBuf !== null;
  }
  /** `cam` back to the full frame's (`w` x `h` through jitter `jx`, `jy`), where a native tile's sub-frustum was. */
  writeFrameCam(e, n, t, i, a, r) {
    const [o, l, u] = Ee(e),
      f = Nn(),
      c = ((2 * a) / n) * i * f,
      d = ((-2 * r) / t) * f,
      h = [u[0] + o[0] * c + l[0] * d, u[1] + o[1] * c + l[1] * d, u[2] + o[2] * c + l[2] * d];
    this.device.queue.writeBuffer(
      this.camBuf,
      0,
      zs(e.eye, o, l, h, f, i, n, t, this.lastOrthoDistance),
    );
  }
  /** Room for one row of `w` pixels' `gbuf` and `veil` entries (`retraceRow`). */
  rowBackup(e, n) {
    return this.device.createBuffer({
      label: n,
      size: e * (de + we),
      usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
  }
  /**
   * Encodes row `row` (of `w` pixels) traced again exactly, without LOD proxies, at the camera on
   * `cam`, into `gbuf` and `veil`, the row as drawn kept in `backup` first (`restoreRow` puts it back).
   * Submit before encoding another: it writes `round`.
   */
  retraceRow(e, n, t, i) {
    const a = this.passes;
    (e.copyBufferToBuffer(this.gbuf, t * i * de, n, 0, i * de),
      e.copyBufferToBuffer(this.veilBuf, t * i * we, n, i * de, i * we),
      this.device.queue.writeBuffer(this.roundBuf, 0, Ts(t, 1)),
      e.clearBuffer(this.leftBuf, 0, _t),
      a.formula && this.fatomBuf && e.clearBuffer(this.fatomBuf, 0, Bn));
    const r = new Rs(this.timer, this.fargsBuf, !1);
    (r.pass(e, a.eye, Math.ceil(i / 8), 1),
      a.formula && this.fcap >= i && r.formulaRounds(e, a, !1, he),
      this.encodeSheets(r, e, !1));
  }
  /** Puts back the row `retraceRow` kept in `backup`. */
  restoreRow(e, n, t, i) {
    (e.copyBufferToBuffer(n, 0, this.gbuf, t * i * de, i * de),
      e.copyBufferToBuffer(n, i * de, this.veilBuf, t * i * we, i * we));
  }
  async pick(e, n) {
    if (
      (this.inFlight && !(await this.finishRestFrame())) ||
      !this.state ||
      !this.gbuf ||
      !this.veilBuf ||
      this.renderW === 0 ||
      this.pickPending ||
      this.inFlight ||
      this.destroyed
    )
      return null;
    this.pickPending = !0;
    const t = this.generation;
    let i = null,
      a = null;
    try {
      const r = this.canvas.getBoundingClientRect(),
        o = (e - r.left) / Math.max(r.width, 1),
        l = (n - r.top) / Math.max(r.height, 1),
        u = this.renderW,
        f = this.renderH,
        c = this.lastRenderAspect > 0 ? this.lastRenderAspect : u / Math.max(f, 1),
        [d, h] = this.lastJitter,
        p = this.lastRenderPose ?? this.gbufPose ?? this.pose,
        m = { eye: [...p.eye], yaw: p.yaw, pitch: p.pitch },
        g = Math.min(u - 1, Math.max(0, Math.round(o * u - 0.5 - d))),
        v = Math.min(f - 1, Math.max(0, Math.round(l * f - 0.5 - h))),
        w = v * u + g;
      i = this.device.createBuffer({
        size: de + we,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const b = this.device.createCommandEncoder(),
        k = this.gbufInexact() && this.canRetrace(),
        x = k ? this.state : (this.gbufState ?? this.state);
      (k &&
        (this.hiResGbufDirty && this.writeFrameCam(m, u, f, c, d, h),
        (a = this.rowBackup(u, "pick-row-backup")),
        this.retraceRow(b, a, v, u)),
        b.copyBufferToBuffer(this.gbuf, w * de, i, 0, de),
        b.copyBufferToBuffer(this.veilBuf, w * we, i, de, we),
        a && this.restoreRow(b, a, v, u),
        this.device.queue.submit([b.finish()]));
      try {
        await i.mapAsync(GPUMapMode.READ);
      } catch {
        return null;
      }
      if (this.stale(t) || !this.state) return (i.unmap(), null);
      const A = i.getMappedRange().slice(0);
      i.unmap();
      const P = Ia(A);
      if (!P) return null;
      if (P.inst < 0) return (this.selectInstances([]), null);
      const y = di(m, g + 0.5 + d, v + 0.5 + h, u, f, c, P.t, this.lastOrthoDistance),
        B = x.bundle.manifest.instances[P.inst];
      if (this.state !== x) {
        const I = B?.path;
        if (!I) return null;
        const F = this.state.bundle.manifest.instances.findIndex((M) => M.path === I);
        return F < 0
          ? (this.selectInstances([]), null)
          : (this.selectInstances([F]), { instance: F, path: I, point: y, fromPreviousScene: !0 });
      }
      return (
        this.selectInstances([P.inst]),
        { instance: P.inst, path: B?.path ?? `part ${P.inst}`, point: y }
      );
    } finally {
      (i?.destroy(), a?.destroy(), (this.pickPending = !1));
    }
  }
  /**
   * Profile one frame's per-pass GPU compute times (ms) using WebGPU `timestamp-query`. At rest,
   * `fresh` draws its first sample; else the sample after the last one drawn (its guesses from that).
   */
  async profilePasses(e, n = 1, t = !0) {
    return this.timer.profile(
      () => this.flushPendingWork(),
      async () => {
        const i = this.movingScale;
        ((this.movingScale = n), this.forceFrame(e, t));
        try {
          (await this.step(1 / 60), await this.flushPendingWork());
        } finally {
          this.movingScale = i;
        }
      },
    );
  }
  /** The next `step` draws: a moving frame (an orbit), else a resting one from its first sample (`fresh`) or the next. */
  forceFrame(e, n) {
    e
      ? this.orbit(2.5, 0)
      : ((this.lastMoveAt = 0),
        (this.dirty = !0),
        (this.previewEpoch = Math.min(this.previewEpoch, this.pickEpoch - 1)),
        n && (this.restSample = 0));
  }
  /** Benchmark helper: run N forced frames at specified scale & moving/rest mode. */
  async benchmark(e, n, t = 1) {
    const i = this.movingScale,
      a = [];
    let r = 0,
      o = 0;
    for (let u = 0; u < e; u++) {
      ((this.movingScale = t), this.forceFrame(n, u === 0), await this.notInFlight());
      const f = await this.step(1 / 60);
      f && (a.push(f.ms), (r = f.width), (o = f.height));
    }
    (await this.flushPendingWork(), (this.movingScale = i), a.sort((u, f) => u - f));
    const l = a.reduce((u, f) => u + f, 0) / Math.max(a.length, 1);
    return {
      avgMs: l,
      minMs: a[0] ?? 0,
      maxMs: a[a.length - 1] ?? 0,
      p50Ms: a[Math.floor(a.length / 2)] ?? 0,
      fps: l > 0 ? 1e3 / l : 0,
      width: r,
      height: o,
      shaderCompileMs: this.shaderCompileMs,
      uploadMs: this.uploadMs,
    };
  }
}
class Qr {
  root = null;
  host;
  constructor(e) {
    this.host = e.parentElement;
  }
  update(e, n) {
    if (!e || !this.host || typeof document > "u") {
      this.remove();
      return;
    }
    if (!this.root) {
      const p = document.createElement("div");
      ((p.className = "ink-sim-colorbar"),
        p.setAttribute("aria-label", "Simulation scalar colorbar"),
        Object.assign(p.style, {
          position: "absolute",
          right: "20px",
          bottom: "20px",
          pointerEvents: "none",
          userSelect: "none",
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-end",
          gap: "10px",
          fontFamily: 'ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, monospace',
          fontSize: "11px",
          lineHeight: "1",
          fontVariantNumeric: "tabular-nums",
        }),
        getComputedStyle(this.host).position === "static" &&
          (this.host.style.position = "relative"),
        this.host.appendChild(p),
        (this.root = p));
    }
    const { title: t, scalar: i } = e,
      a = i.units.trim() ? `${t.trim()} (${i.units.trim()})` : t.trim(),
      r = n ? "#E8ECF2" : "#1A1D22",
      o = n ? "0 1px 2px rgba(0,0,0,0.65)" : "0 1px 2px rgba(255,255,255,0.75)",
      l = n ? "rgba(255,255,255,0.16)" : "rgba(20,24,30,0.16)",
      u = ni(i),
      f = Br(i.min, i.max, i.colormap, u, 5);
    if (
      ((this.root.style.color = r),
      (this.root.style.textShadow = o),
      this.root.replaceChildren(),
      a)
    ) {
      const p = document.createElement("div");
      ((p.textContent = a),
        (p.style.fontWeight = "500"),
        (p.style.letterSpacing = "0.01em"),
        this.root.appendChild(p));
    }
    const c = document.createElement("div");
    Object.assign(c.style, {
      display: "flex",
      alignItems: "stretch",
      gap: "6px",
      height: "160px",
    });
    const d = document.createElement("div");
    Object.assign(d.style, {
      position: "relative",
      height: "160px",
      minWidth: "36px",
    });
    for (const p of f) {
      const m = document.createElement("span");
      ((m.textContent = p.label),
        Object.assign(m.style, {
          position: "absolute",
          right: "0",
          top: `${(1 - p.t) * 100}%`,
          transform: "translateY(-50%)",
          whiteSpace: "nowrap",
        }),
        d.appendChild(m));
    }
    const h = document.createElement("div");
    (Object.assign(h.style, {
      width: "10px",
      height: "160px",
      background: Lr(i.colormap),
      backgroundRepeat: "no-repeat",
      boxShadow: `inset 0 0 0 1px ${l}`,
    }),
      c.appendChild(d),
      c.appendChild(h),
      this.root.appendChild(c));
  }
  remove() {
    (this.root?.remove(), (this.root = null));
  }
}
function fs(s) {
  return typeof s == "number" ? s : s === "dark" ? 1 : s === "workshop" ? 2 : 0;
}
async function so(s, e = {}) {
  const n = e.maxDpr ?? 2,
    t = () => {
      const _ = Math.min(window.devicePixelRatio || 1, n),
        S = s.getBoundingClientRect(),
        C = Math.max(1, Math.round((S.width || window.innerWidth) * _)),
        $ = Math.max(1, Math.round((S.height || window.innerHeight) * _));
      return s.width !== C || s.height !== $ ? ((s.width = C), (s.height = $), !0) : !1;
    };
  t();
  const i = await bt.create(s, { onError: e.onError });
  try {
    (e.studio !== void 0 && i.setStudio(fs(e.studio)),
      e.fitInsets && i.setFitInsets(e.fitInsets),
      e.nativeHiRes !== void 0 && i.setNativeHiRes(e.nativeHiRes),
      e.lowPowerMode !== void 0 && i.setLowPowerMode(e.lowPowerMode),
      e.onQualityChange && i.setOnQualityChange(e.onQualityChange),
      e.quality !== void 0 && i.setQuality(e.quality));
  } catch (_) {
    throw (i.destroy(), _);
  }
  let a = !0;
  const r = new rr(),
    o = new Qr(s);
  let l = null;
  i.setOnScalarOverlayChange((_) => {
    ((l = _), o.update(l, Ye[i.presetIndex].dark));
  });
  const u = () => {
    const _ = Ye[i.presetIndex];
    (o.update(l, _.dark), e.onStudioChange?.({ index: i.presetIndex, name: _.name, dark: _.dark }));
  };
  u();
  const f = () => {
      i.markDirty(!0);
    },
    c = typeof ResizeObserver < "u" ? new ResizeObserver(f) : null;
  (c?.observe(s), window.addEventListener("resize", f));
  let d = null,
    h = !1,
    p = !1,
    m = 0,
    g = 0;
  const v = (_) => {
      (d !== null && !_.isPrimary) ||
        ((d = _.pointerId),
        (h = _.button === 1 || _.button === 2 || _.shiftKey),
        (p = !1),
        (m = _.clientX),
        (g = _.clientY),
        s.classList.add("dragging"),
        s.setPointerCapture(_.pointerId));
    },
    w = (_) => {
      if (_.pointerId !== d) return;
      const S = _.clientX - m,
        C = _.clientY - g;
      (Math.hypot(S, C) > 2 && (p = !0),
        (m = _.clientX),
        (g = _.clientY),
        h ? i.pan(S, C) : i.orbit(S, C));
    },
    b = (_) =>
      _.pointerId !== d ? !1 : ((d = null), s.classList.remove("dragging"), i.endDrag(), !0),
    k = async (_) => {
      if (b(_) && !p && _.button === 0) {
        const S = await i.pick(_.clientX, _.clientY);
        a && e.onPick?.(S);
      }
    },
    x = (_) => {
      b(_);
    },
    A = (_) => _.preventDefault(),
    P = (_) => {
      (_.preventDefault(), i.zoom(-_.deltaY / 100));
    };
  (s.addEventListener("pointerdown", v),
    s.addEventListener("pointermove", w),
    s.addEventListener("pointerup", k),
    s.addEventListener("pointercancel", x),
    s.addEventListener("lostpointercapture", x),
    s.addEventListener("contextmenu", A),
    s.addEventListener("wheel", P, { passive: !1 }));
  let y = !1;
  const B = (_) => {
    if (_.ctrlKey || _.metaKey || _.altKey || _.defaultPrevented || _.isComposing) return;
    const S = _.target;
    (S && (S.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(S.tagName))) ||
      (_.key === "h" || _.key === "H" || _.key === "f" || _.key === "F"
        ? i.resetHome(!0)
        : _.key === "s" || _.key === "S"
          ? (i.cycleStudio(), u())
          : _.key === "m" || _.key === "M"
            ? r.connect()
            : _.key === " " &&
              y &&
              (_.preventDefault(), (i.playing = !i.playing), i.markDirty(!1)));
  };
  e.keyboard !== !1 && window.addEventListener("keydown", B);
  let I = 0,
    F = !1,
    M = performance.now(),
    G = !1;
  const L = () => {
    if (!a || ((I = requestAnimationFrame(L)), F)) return;
    const _ = performance.now(),
      S = Math.min((_ - M) / 1e3, 0.1);
    if (((M = _), i.autoLoop)) {
      t() && i.markDirty(!0);
      const { axes: C, actions: $ } = r.poll();
      i.applySpaceMouse(C, $, S);
      const D = i.isSpaceMouseMoving;
      (D
        ? G || e.onSpaceMouseInput?.("move")
        : G
          ? e.onSpaceMouseInput?.("end")
          : $.length > 0 && e.onSpaceMouseInput?.("action"),
        (G = D),
        (F = !0),
        i.step(S).finally(() => {
          F = !1;
        }));
    }
  };
  return (
    (I = requestAnimationFrame(L)),
    {
      player: i,
      spaceMouse: r,
      supportsTransformOverrides: !0,
      async load(_, S) {
        if (typeof _ == "string") {
          const $ = async (W) => {
            const U = await fetch(oi(W));
            if (!U.ok) throw new Error(`Failed to fetch ${W}: ${U.status} ${U.statusText}`);
            const te = U.headers.get("x-ink-bundle-revision"),
              X = te !== null && te.trim() !== "" ? Number(te) : NaN;
            return {
              read: await ln(await U.arrayBuffer()),
              revision: Number.isFinite(X) ? X : void 0,
            };
          };
          let { read: D, revision: q } = await $(_);
          if (D.kind === "delta") {
            if (await i.applyDelta(D.delta)) {
              y = !!D.delta.manifest.time_span;
              return;
            }
            const W = typeof location < "u" ? location.href : "http://localhost",
              U = new URL(_, W);
            if (
              (U.searchParams.delete("base"),
              ({ read: D, revision: q } = await $(U.toString())),
              D.kind === "delta")
            )
              throw new Error(`${U} sent a delta, not a bundle`);
          }
          ((y = !!D.bundle.manifest.time_span),
            await i.loadBundle(D.bundle, { revision: q, ...S }));
          return;
        }
        const C =
          _ instanceof ArrayBuffer
            ? await ln(_)
            : "patch" in _
              ? { kind: "delta", delta: _ }
              : { kind: "full", bundle: _ };
        if (C.kind === "delta") {
          if (!(await i.applyDelta(C.delta)))
            throw new Error("a delta from another revision than the one shown");
          y = !!C.delta.manifest.time_span;
          return;
        }
        ((y = !!C.bundle.manifest.time_span), await i.loadBundle(C.bundle, S));
      },
      get bundleRevision() {
        return i.bundleRevision;
      },
      setStudio(_) {
        (i.setStudio(fs(_)), u());
      },
      cycleStudio() {
        (i.cycleStudio(), u());
      },
      setView(_, S = !0) {
        i.setView(_, S);
      },
      setCameraPose(_, S, C = !0) {
        i.setCameraPose(_, S, C);
      },
      focusPart(_, S = !0, C) {
        return i.focusPart(_, S, C);
      },
      selectPart(_) {
        return i.selectPart(_);
      },
      selectInstance(_) {
        i.selectInstance(_);
      },
      selectInstances(_) {
        i.selectInstances(_);
      },
      setPartOverrides(_) {
        i.setPartOverrides(_);
      },
      clearPartOverrides() {
        i.clearPartOverrides();
      },
      setSlicePlane(_) {
        i.setSlicePlane(_);
      },
      setArrows(_) {
        i.setArrows(_);
      },
      clearArrows() {
        i.clearArrows();
      },
      setSimOverlays(_) {
        i.setSimOverlays(_);
      },
      clearSimOverlays() {
        i.clearSimOverlays();
      },
      focusWitness(_, S, C = !0) {
        return i.focusWitness(_, S, C);
      },
      setLod(_) {
        i.setLod(_);
      },
      setNativeHiRes(_) {
        i.setNativeHiRes(_);
      },
      setLowPowerMode(_) {
        i.setLowPowerMode(_);
      },
      setQuality(_) {
        i.setQuality(_);
      },
      getQuality() {
        return i.getQuality();
      },
      getResolvedQuality() {
        return i.getResolvedQuality();
      },
      setFitInsets(_) {
        i.setFitInsets(_);
      },
      resetHome(_ = !0) {
        i.resetHome(_);
      },
      setTime(_) {
        i.setTime(_);
      },
      setPlaying(_) {
        ((i.playing = _), i.markDirty(!1));
      },
      pick(_, S) {
        return i.pick(_, S);
      },
      async captureSnapshot(_) {
        const S = (_?.only ?? []).map((Z) => Z.trim()).filter(Boolean),
          C = (_?.hide ?? []).map((Z) => Z.trim()).filter(Boolean),
          $ = S.length > 0 || C.length > 0,
          D = !!_?.slice,
          q = _?.bundle !== void 0,
          W = !!(q || $ || _?.focus || _?.view || _?.camera || typeof _?.t == "number"),
          U = q ? i.getLoadedBundle() : null,
          te = W ? i.getCameraState() : null,
          X = D || q ? i.getSlicePlane() : void 0,
          z = $ || q ? i.getPartOverridesSnapshot() : void 0,
          E = q ? i.getSelectedInstances() : null,
          H = q ? i.playing : !1,
          Q = i.getFitInsets();
        try {
          if ((i.setFitInsets({}), _?.bundle !== void 0)) {
            const R = _.bundle,
              T =
                typeof R == "string"
                  ? await (async () => {
                      const N = await fetch(R);
                      if (!N.ok)
                        throw new Error(
                          `Failed to fetch snapshot bundle ${R}: ${N.status} ${N.statusText}`,
                        );
                      return ln(await N.arrayBuffer());
                    })()
                  : R instanceof ArrayBuffer
                    ? await ln(R)
                    : { kind: "full", bundle: R };
            if (T.kind !== "full")
              throw new Error("Snapshot target bundle must be a full INKB bundle.");
            await i.loadBundle(T.bundle, { preserveCamera: !1 });
          }
          typeof _?.t == "number" && i.setTime(_.t);
          let Z = !1;
          if ($) {
            const R = i.getInstanceCount(),
              T = /* @__PURE__ */ new Set();
            let N = null;
            if (S.length > 0) {
              const ee = /* @__PURE__ */ new Set();
              for (const j of S) for (const O of i.matchParts(j)) ee.add(O);
              if (ee.size === 0) {
                const j = i.getInstancePaths().slice(0, 8).join(", ");
                throw new Error(
                  `No parts matched snapshot only=${JSON.stringify(S)} (sample parts: ${j})`,
                );
              }
              for (let j = 0; j < R; j++) ee.has(j) || T.add(j);
              N = Array.from(ee);
            }
            if (C.length > 0) {
              for (const ee of C) for (const j of i.matchParts(ee)) T.add(j);
              N && (N = N.filter((ee) => !T.has(ee)));
            }
            const V = /* @__PURE__ */ new Map();
            for (const ee of T) V.set(ee, { hidden: !0 });
            (i.setPartOverrides(V),
              N &&
                N.length > 0 &&
                !_?.focus &&
                !_?.camera &&
                (Z = i.focusInstances(N, !1, _?.view)));
          }
          return (
            _?.slice && i.setSlicePlane(_.slice),
            _?.focus && (Z = i.focusPart(_.focus, !1, _.view)),
            !Z && _?.view && i.setView(_.view, !1),
            _?.camera && i.setCameraPose(_.camera.eye, _.camera.target, !1),
            await i.capturePng({
              width: _?.width,
              height: _?.height,
            })
          );
        } finally {
          (i.setFitInsets(Q),
            U &&
              (await i.loadBundle(U.bundle, {
                preserveCamera: !1,
                revision: U.revision ?? void 0,
              }),
              E && E.length > 0 && i.selectInstances(E),
              H && ((i.playing = !0), i.markDirty(!1))),
            z !== void 0 && i.restorePartOverridesSnapshot(z),
            X !== void 0 && i.setSlicePlane(X),
            te && i.restoreCameraState(te));
        }
      },
      connectSpaceMouse() {
        return r.connect();
      },
      destroy() {
        ((a = !1),
          cancelAnimationFrame(I),
          c?.disconnect(),
          window.removeEventListener("resize", f),
          window.removeEventListener("keydown", B),
          s.removeEventListener("pointerdown", v),
          s.removeEventListener("pointermove", w),
          s.removeEventListener("pointerup", k),
          s.removeEventListener("pointercancel", x),
          s.removeEventListener("lostpointercapture", x),
          s.removeEventListener("contextmenu", A),
          s.removeEventListener("wheel", P),
          o.remove(),
          r.destroy(),
          i.destroy());
      },
    }
  );
}
export {
  Ye as STUDIO_PRESETS,
  rr as SpaceMouse,
  js as VENDOR_3DCONNEXION,
  Ks as VENDOR_LOGITECH,
  bt as WebGpuPlayer,
  eo as affineBox,
  ft as colormapSrgb,
  Zr as composeXf,
  so as createViewport,
  Tn as gunzip,
  Kn as isSpaceMouseHidDevice,
  Br as niceTicks,
  no as normalizeQualityTier,
  ut as normalizeScalar,
  ii as parseBundle,
  Yr as parseBundleAsync,
  $r as parseBundleOrDelta,
  Jr as parseBundleOrDeltaAsync,
  ai as parseDelta,
  ri as parseDeltaAsync,
  to as parseInkvAsync,
  gs as readBundleAsync,
  ln as readBundleOrDeltaAsync,
};
