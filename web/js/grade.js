// Colour grade, shared by the page (WebGL preview) and the server (FFmpeg export), so what you see
// is what you render. All colour steps are baked into one 3D LUT (33 points per side); sharpen and
// vignette work on the picture and are applied by both renderers with the same numbers.
//
// A grade has sections that can each be switched off (g.off = {basic, creative, curves, wheels, hsl, vig}):
//   Basic Correction: temp, tint, exp, con, hi, sh, wh (whites), bl (blacks), sat, inLut (input LUT)
//   Creative: look (built-in look id), lookAmt, lut (custom look .cube), fade (faded film), sharpen, vib
//   Curves: curve = {m, r, g, b}, each a list of [x, y] points from 0 to 1; hue curves
//     hc = {hs, hh, hl, ls, ss} (Hue vs Sat, Hue vs Hue, Hue vs Luma, Luma vs Sat, Sat vs Sat)
//   Color Wheels: wS, wM, wH = {x, y, l} (x, y inside the unit circle, l = lightness -100..100)
//   HSL Secondary: hsl = {hue, hueW, hueSoft, satLo, satHi, lumLo, lumHi, soft, invert, show,
//     temp, tint, con, sat, bright, hueShift}: a colour range is picked and only it is changed
//   Vignette: vAmt (-5..5), vMid (0..100), vRound (-100..100), vFeather (0..100)
// A clip's grade is applied first, then the clip's colour effects (effects.js), then the project look
// on top (like an adjustment layer).
import { colorFn, lutSizeFor, rgbHsl, hslRgb } from "./effects.js";

export const GRADE_DEFAULT = {
  exp: 0, con: 0, hi: 0, sh: 0, wh: 0, bl: 0, sat: 100, temp: 0, tint: 0, inLut: "",
  look: "", lookAmt: 100, lut: "", fade: 0, sharpen: 0, vib: 0,
  curve: null, hc: null, wS: null, wM: null, wH: null, hsl: null,
  vAmt: 0, vMid: 50, vRound: 0, vFeather: 50, off: null, pri: null,
};

// ---------- Color page: primaries, nodes, qualifiers and windows ----------
// Primaries of a node: four wheels (a point {x, y} in the circle, a master l -100..100 that moves the
// red, green and blue together, and yl -100..100 that moves only the luminance: the Y bar) and the
// sliders. Bars show the same numbers per channel. Log wheels (logS, logM, logH) push the shadows,
// midtones and highlights split at lowR / highR. Lum Mix scales the Y-only parts (100 = all of them).
export const PRI_DEFAULT = {
  lift: null, gamma: null, gain: null, offset: null, con: 0, piv: 43.5, sat: 100, hue: 0, temp: 0, tint: 0,
  boost: 0, sh: 0, hl: 0, lmix: 100, logS: null, logM: null, logH: null, lowR: 33, highR: 55,
};
export const PRI_RANGES = {
  con: [-100, 100, 1], piv: [0, 100, 0.5], sat: [0, 200, 1], hue: [-180, 180, 1], temp: [-100, 100, 1], tint: [-100, 100, 1],
  boost: [-100, 100, 1], sh: [-100, 100, 1], hl: [-100, 100, 1], lmix: [0, 100, 1], lowR: [0, 100, 1], highR: [0, 100, 1],
};
export const PRI_WHEELS = ["lift", "gamma", "gain", "offset"];
export const LOG_WHEELS = ["logS", "logM", "logH", "offset"];
const wl = (w) => (w?.l || 0) / 100;
const wy = (w) => (w?.yl || 0) / 100;
// How each wheel turns into numbers per channel: base + colour * kC + master * kM (gamma is the power's
// base: the power used is 1 / value). The Bars show these values.
export const BAR_K = { lift: [0, 0.25, 0.4], gamma: [1, 0.5, 0.6], gain: [1, 0.5, 1], offset: [0, 0.2, 0.25] };
export function wheelValues(kind, w) {
  const [b, kc, km] = BAR_K[kind], c = wheelRgb(w), m = wl(w);
  return c.map((v) => b + v * kc + m * km);
}
// The other way: three channel values back into a wheel {x, y, l} (keeps yl). The colour part is
// clamped to the wheel's edge.
export function wheelFromValues(kind, vals, w0) {
  const [b, kc, km] = BAR_K[kind];
  const d = vals.map((v) => v - b), mean = (d[0] + d[1] + d[2]) / 3;
  const v = d.map((x) => (x - mean) / kc);
  let x = 1.5 * v[0] / 1, y = (1.5 * (v[1] - v[2])) / Math.sqrt(3);
  const amt = Math.hypot(x, y); if (amt > 1) { x /= amt; y /= amt; }
  const r3 = (q) => Math.round(q * 1000) / 1000;
  return { ...(w0 || {}), x: r3(x), y: r3(y), l: Math.round(Math.max(-100, Math.min(100, (mean / km) * 100)) * 10) / 10 };
}
const ss = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
function priFunction(p0) {
  const p = { ...PRI_DEFAULT, ...(p0 || {}) };
  const lift = wheelValues("lift", p.lift), gain = wheelValues("gain", p.gain);
  const gam = wheelValues("gamma", p.gamma).map((v) => 1 / Math.max(0.1, v)), off = wheelValues("offset", p.offset);
  const k = Math.max(0, 1 + p.con / 100), piv = p.piv / 100, sat = Math.max(0, p.sat / 100);
  const tg = [1 + 0.003 * p.temp, 1 - 0.003 * p.tint, 1 - 0.003 * p.temp];
  // the Y-only parts (Bars' Y), scaled by Lum Mix
  const lm = Math.max(0, Math.min(100, p.lmix)) / 100;
  const yL = wy(p.lift) * 0.4, yG = 1 + wy(p.gain), yGm = 1 / Math.max(0.1, 1 + wy(p.gamma) * 0.6), yO = wy(p.offset) * 0.25;
  const yBusy = lm > 0 && (yL || yG !== 1 || yGm !== 1 || yO);
  const shA = (p.sh / 100) * 0.25, hlA = (p.hl / 100) * 0.25, boost = p.boost / 100;
  // log wheels: pushes in the shadows, midtones and highlights
  const lw = [p.logS, p.logM, p.logH].map((w) => wheelRgb(w).map((v) => v * 0.2 + wl(w) * 0.2));
  const logBusy = lw.some((a) => a.some(Boolean));
  let lo = Math.max(0, Math.min(1, p.lowR / 100)), hi = Math.max(0, Math.min(1, p.highR / 100)); if (hi < lo + 0.02) hi = Math.min(1, lo + 0.02);
  const busy = lift.some(Boolean) || gain.some((v) => v !== 1) || gam.some((v) => v !== 1) || off.some(Boolean) || k !== 1 || sat !== 1 || p.hue || tg.some((v) => v !== 1)
    || yBusy || shA || hlA || boost || logBusy;
  if (!busy) return null;
  return (c) => {
    let o = c.map((x, i) => {
      let v = gain[i] * (x + lift[i] * (1 - x));
      v = Math.pow(Math.max(0, v), gam[i]) + off[i];
      v = piv + (v * tg[i] - piv) * k;
      return v;
    });
    if (yBusy) {
      const Y = luma(...c);
      let yt = yG * (Y + yL * (1 - Y));
      yt = Math.pow(Math.max(0, yt), yGm) + yO;
      const dY = (yt - Y) * lm;
      o = o.map((v) => v + dY);
    }
    if (shA || hlA) o = o.map((v0) => { const v = clamp01(v0), wH = clamp01((v - 0.5) * 2), wL = clamp01((0.5 - v) * 2); return v0 + hlA * wH * wH + shA * wL * wL; });
    if (logBusy) {
      const Y = clamp01(luma(...o)), d = 0.12;
      const wS = 1 - ss(lo - d, lo + d, Y), wH = ss(hi - d, hi + d, Y), wM = Math.max(0, 1 - wS - wH);
      o = o.map((v, i) => v + lw[0][i] * wS + lw[1][i] * wM + lw[2][i] * wH);
    }
    if (p.hue) { const q = rgbHsl(o.map(clamp01)); q[0] += p.hue / 360; o = hslRgb(q); }
    if (sat !== 1) o = satMix(o, sat);
    if (boost) { const cc = o.map(clamp01), s0 = Math.max(...cc) - Math.min(...cc); o = satMix(o, Math.max(0, 1 + boost * (1 - s0) * (boost > 0 ? 1.2 : 1))); }
    return o.map(clamp01);
  };
}

// RGB Mixer: each output channel is a mix of the three inputs (the rows), or one grey from the
// mono row; keep = the luminance stays as it was.
export const MIXER_DEFAULT = { r: [1, 0, 0], g: [0, 1, 0], b: [0, 0, 1], mono: false, m: [0.3, 0.59, 0.11], keep: true };
function mixerFunction(m0) {
  if (!m0) return null;
  const m = { ...MIXER_DEFAULT, ...m0 };
  const ident = [m.r, m.g, m.b].every((row, i) => row.every((v, j) => Math.abs(v - (i === j ? 1 : 0)) < 1e-4));
  if (ident && !m.mono) return null;
  return (c) => {
    let o = m.mono ? (() => { const y = m.m[0] * c[0] + m.m[1] * c[1] + m.m[2] * c[2]; return [y, y, y]; })()
      : [m.r, m.g, m.b].map((row) => row[0] * c[0] + row[1] * c[1] + row[2] * c[2]);
    if (m.keep) { const d = luma(...c) - luma(...o); o = o.map((v) => v + d); }
    return o.map(clamp01);
  };
}

// Color Warper: a grid of points on the hue / saturation circle (12 hues x 4 rings). warp["i,j"] =
// [hue move in degrees, saturation move]; the colours between the points move with them, grey stays.
export const WARP_HUES = 12, WARP_RINGS = 4;
function warpFunction(w) {
  if (!w || !Object.values(w).some((v) => v && (v[0] || v[1]))) return null;
  const D = (i, j) => (j < 0 ? [0, 0] : w[`${((i % WARP_HUES) + WARP_HUES) % WARP_HUES},${j}`] || [0, 0]);
  return (c) => {
    const [hh, s, l] = rgbHsl(c);
    if (s < 1e-4) return c;
    const fh = (((hh % 1) + 1) % 1) * WARP_HUES, i0 = Math.floor(fh), th = fh - i0;
    const fs = clamp01(s) * WARP_RINGS;
    let j0, tj;
    if (fs <= 1) { j0 = -1; tj = fs; } else { j0 = Math.min(WARP_RINGS - 2, Math.floor(fs) - 1); tj = clamp01(fs - 1 - j0); }
    const a = D(i0, j0), b = D(i0 + 1, j0), cc = D(i0, j0 + 1), d = D(i0 + 1, j0 + 1);
    const dh = mix(mix(a[0], b[0], th), mix(cc[0], d[0], th), tj), ds = mix(mix(a[1], b[1], th), mix(cc[1], d[1], th), tj);
    if (!dh && !ds) return c;
    return hslRgb([hh + dh / 360, clamp01(s + ds), l]).map(clamp01);
  };
}

// A node of the Color page: {id, on, label, kind (serial / parallel / layer), gain (key output gain,
// 0..100), g (a grade: pri, mixer, warp, curve, hc ...), q (qualifier: only the colours inside are
// changed), win (window)}. A parallel or layer node joins the node before it: parallel nodes add their
// changes, layer nodes go on top of the ones below (where their key is).
export const QUAL_DEFAULT = {
  mode: "hsl", hue: 25, hueW: 30, hueSoft: 30, satLo: 10, satHi: 100, lumLo: 0, lumHi: 100, soft: 20, invert: false, show: false, hl: false,
  rLo: 0, rHi: 100, gLo: 0, gHi: 100, bLo: 0, bHi: 100, cb: 0, cw: 0,
};
export const WIN_DEFAULT = { shape: "ellipse", cx: 0.5, cy: 0.5, w: 0.5, h: 0.5, rot: 0, soft: 15, inv: false, pts: null };
// How much a colour is inside a qualifier (0..1): HSL, RGB or luma ranges, then clean black / white.
export function qualKey(q0, c) {
  const q = { ...QUAL_DEFAULT, ...q0 };
  const w = (q.soft / 100) * 0.3;
  let m;
  if (q.mode === "rgb") m = band(c[0], q.rLo / 100, q.rHi / 100, w) * band(c[1], q.gLo / 100, q.gHi / 100, w) * band(c[2], q.bLo / 100, q.bHi / 100, w);
  else if (q.mode === "luma") m = band(luma(...c), q.lumLo / 100, q.lumHi / 100, w);
  else m = hslKey({ ...q, invert: false }, c);
  if (q.cb > 0) m = clamp01((m - q.cb / 100) / Math.max(1e-3, 1 - q.cb / 100));
  if (q.cw > 0) m = clamp01(m / Math.max(1e-3, 1 - q.cw / 100));
  return q.invert ? 1 - m : m;
}
function nodeParts(n, getLut) {
  return { f: pixelFunction(n.g || {}, getLut), q: n.q ? { ...QUAL_DEFAULT, ...n.q } : null, gain: n.gain === undefined ? 1 : clamp01(n.gain / 100) };
}
// The highlight view: the colours of the key as they are, the rest grey.
const greyOut = (c, m) => { const y = 0.3 + luma(...c) * 0.3; return c.map((v) => clamp01(mix(y, v, m))); };
function nodeFunction(n, getLut) {
  const { f, q, gain } = nodeParts(n, getLut);
  if (!q) return f && gain < 1 ? (c) => { const o = f(c); return c.map((v, i) => mix(v, o[i], gain)); } : gain > 0 ? f : null;
  if (!f && !q.show && !q.hl) return null;
  return (c) => {
    const m = qualKey(q, c);
    if (q.show) return [m, m, m];
    const o = f && m > 0 && gain > 0 ? f(c) : c;
    const out = c.map((v, i) => clamp01(mix(v, o[i], m * gain)));
    return q.hl ? greyOut(out, m) : out;
  };
}
// Parallel or layer nodes together (no windows): one function.
function groupFunction(gr, getLut) {
  const shower = gr.nodes.find((n) => n.q?.show || n.q?.hl);
  if (shower) return nodeFunction(shower, getLut);
  const live = gr.nodes.map((n) => nodeParts(n, getLut)).filter((p) => p.f && p.gain > 0);
  if (!live.length) return null;
  const amt = (p, c) => (p.q ? qualKey(p.q, c) : 1) * p.gain;
  if (gr.kind === "layer") {
    return (c) => {
      let o = c;
      for (const p of live) { const m = amt(p, c); if (m > 0) { const g = p.f(c); o = o.map((v, i) => mix(v, g[i], m)); } }
      return o.map(clamp01);
    };
  }
  return (c) => {
    const o = c.slice();
    for (const p of live) { const m = amt(p, c); if (m > 0) { const g = p.f(c); for (let i = 0; i < 3; i++) o[i] += (g[i] - c[i]) * m; } }
    return o.map(clamp01);
  };
}
export const nodeOn = (n) => n && n.on !== false;

// How much of a window covers point (u, v) of the frame (0..1, y down), for a frame of aspect W/H.
// The preview's shader (fxgl.js) uses the same maths.
export const WIN_SHAPES = { ellipse: 1, rect: 2, grad: 3, poly: 4 };
export function windowAt(w0, u, v, aspect) {
  const w = { ...WIN_DEFAULT, ...w0 };
  const a = (w.rot * Math.PI) / 180, cs = Math.cos(-a), sn = Math.sin(-a);
  const x0 = (u - w.cx) * aspect, y0 = v - w.cy;
  const x = cs * x0 - sn * y0, y = sn * x0 + cs * y0;
  const s = Math.max(0.002, w.soft / 100);
  let t;
  if (w.shape === "poly") {
    // a polygon of points (parts of the frame): soft across its edges
    const pts = w.pts || [];
    if (pts.length < 3) return w.inv ? 1 : 0;
    const px = u * aspect, py = v;
    let inside = false, dm = 1e9;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0] * aspect, yi = pts[i][1], xj = pts[j][0] * aspect, yj = pts[j][1];
      if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      const dx = xj - xi, dy = yj - yi, tt = clamp01(((px - xi) * dx + (py - yi) * dy) / Math.max(1e-9, dx * dx + dy * dy));
      dm = Math.min(dm, Math.hypot(px - xi - tt * dx, py - yi - tt * dy));
    }
    const S = Math.max(0.002, (w.soft / 100) * 0.15);
    t = clamp01(((inside ? -dm : dm) + S) / (2 * S));
  } else if (w.shape === "grad") t = clamp01((y + s) / (2 * s));
  else {
    const ax = Math.max(1e-4, (w.w * aspect) / 2), by = Math.max(1e-4, w.h / 2);
    const d = w.shape === "rect" ? Math.max(Math.abs(x) / ax, Math.abs(y) / by) : Math.hypot(x / ax, y / by);
    t = clamp01((d - 1 + s) / (2 * s));
  }
  const m = 1 - t * t * (3 - 2 * t);
  return w.inv ? 1 - m : m;
}

// The teaser look from the teaser skill (Lumetri: Temperature +6, Tint +2, Contrast +14,
// Highlights -22, Shadows +8, Saturation 108).
export const TEASER_LOOK = { exp: 0, con: 14, hi: -22, sh: 8, sat: 108, temp: 6, tint: 2, lut: "" };

export const GRADE_RANGES = {
  exp: [-4, 4, 0.05], con: [-100, 100, 1], hi: [-100, 100, 1], sh: [-100, 100, 1], wh: [-100, 100, 1], bl: [-100, 100, 1],
  sat: [0, 200, 1], temp: [-100, 100, 1], tint: [-100, 100, 1],
  lookAmt: [0, 200, 1], fade: [0, 100, 1], sharpen: [0, 100, 1], vib: [-100, 100, 1],
  vAmt: [-5, 5, 0.1], vMid: [0, 100, 1], vRound: [-100, 100, 1], vFeather: [0, 100, 1],
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const on = (g, sec) => !(g.off && g.off[sec]);
export const sectionOn = on;

// ---------- built-in looks (colour transforms written in code, not LUT files) ----------
function satMix(c, s) { const l = luma(...c); return c.map((v) => l + (v - l) * s); }
function smooth(v, amt) { const s = v * v * (3 - 2 * v); return mix(v, s, amt); }
export const LOOKS = {
  warmWedding: (c) => satMix([c[0] * 1.045 + 0.01, c[1] + 0.004, c[2] * 0.93], 1.06).map((v) => smooth(clamp01(v), 0.25)),
  tealOrange: (c) => {
    const k = (luma(...c) - 0.5) * 2;               // shadows teal, highlights orange
    return satMix([c[0] + 0.07 * k, c[1] + 0.012 * k, c[2] - 0.08 * k], 1.08).map((v) => smooth(clamp01(v), 0.3));
  },
  softFilm: (c) => satMix(c.map((v) => 0.045 + smooth(v, 0.35) * 0.91), 0.88).map((v, i) => v + [0.012, 0.004, -0.01][i]),
  goldenHour: (c) => { const l = luma(...c); return satMix([c[0] * 1.06 + 0.02 * l, c[1] * 1.02 + 0.012 * l, c[2] * 0.88], 1.1); },
  coolMatte: (c) => satMix(c.map((v) => 0.06 + v * 0.9), 0.8).map((v, i) => v + [-0.015, 0.004, 0.03][i]),
  vintage: (c) => {
    const l = luma(...c);
    const sep = [l * 1.07 + 0.03, l * 0.94 + 0.02, l * 0.76 + 0.01];
    return c.map((v, i) => mix(v, sep[i], 0.45) * 0.93 + 0.05);
  },
  blackWhite: (c) => { const l = smooth(luma(...c), 0.3); return [l, l, l]; },
  highContrast: (c) => satMix(c.map((v) => smooth(smooth(v, 1), 0.5)), 1.15),
};
export const LOOK_IDS = Object.keys(LOOKS);

// ---------- curves: monotone cubic through the points (no overshoot) ----------
export const CURVE_DEFAULT = [[0, 0], [1, 1]];
export function curveTable(pts) {
  if (!pts || pts.length < 2) return null;
  const p = pts.slice().sort((a, b) => a[0] - b[0]);
  if (p.length === 2 && p[0][0] === 0 && p[0][1] === 0 && p[1][0] === 1 && p[1][1] === 1) return null;
  const n = p.length, xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
  const d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const tt = 3 / Math.sqrt(s); m[i] = tt * a * d[i]; m[i + 1] = tt * b * d[i]; }
  }
  const table = new Float32Array(1024);
  for (let k = 0; k < 1024; k++) {
    const x = k / 1023;
    if (x <= xs[0]) { table[k] = ys[0]; continue; }
    if (x >= xs[n - 1]) { table[k] = ys[n - 1]; continue; }
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    table[k] = clamp01((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1]);
  }
  return table;
}
const lookup = (t, v) => (t ? t[Math.round(clamp01(v) * 1023)] : v);

// ---------- hue / saturation curves ----------
// Hue vs Sat, Hue vs Hue, Hue vs Luma and Luma vs Sat are flat at 0.5 when nothing changes (the hue
// ones wrap around: red at both ends). Sat vs Sat is a normal curve (the diagonal).
export const HUE_CURVES = ["hs", "hh", "hl", "ls", "ss", "sl"];
export const HUE_CURVE_FLAT = [[0, 0.5], [1, 0.5]];
export function smoothTable(pts, periodic) {
  if (!pts || !pts.length) return null;
  const p = pts.slice().sort((a, b) => a[0] - b[0]);
  if (p.every((q) => Math.abs(q[1] - 0.5) < 1e-4)) return null;
  const n = p.length, table = new Float32Array(1024);
  if (n === 1) { table.fill(p[0][1]); return table; }
  // points with neighbours (wrapped around when periodic, held flat at the ends otherwise)
  const at = (i) => {
    if (periodic) { const k = Math.floor(i / n), j = ((i % n) + n) % n; return [p[j][0] + k, p[j][1]]; }
    if (i < 0) return [p[0][0] - 1, p[0][1]];
    if (i >= n) return [p[n - 1][0] + 1, p[n - 1][1]];
    return p[i];
  };
  // monotone tangents: flat where the curve turns or is flat, so a bump never bends the rest
  const slope = (i) => {
    const [xa, ya] = at(i - 1), [x0, y0] = at(i), [x1, y1] = at(i + 1);
    const d0 = (y0 - ya) / Math.max(1e-6, x0 - xa), d1 = (y1 - y0) / Math.max(1e-6, x1 - x0);
    if (d0 * d1 <= 0) return 0;
    const m = (d0 + d1) / 2, lim = 3 * Math.min(Math.abs(d0), Math.abs(d1));
    return Math.sign(m) * Math.min(Math.abs(m), lim);
  };
  for (let k = 0; k < 1024; k++) {
    let x = k / 1023;
    if (!periodic && x <= p[0][0]) { table[k] = p[0][1]; continue; }
    if (!periodic && x >= p[n - 1][0]) { table[k] = p[n - 1][1]; continue; }
    if (periodic && x < p[0][0]) x += 1;
    let i = 0;
    while (i < n - 1 + (periodic ? 1 : 0) && x >= at(i + 1)[0]) i++;
    const [x0, y0] = at(i), [x1, y1] = at(i + 1);
    const hh = Math.max(1e-6, x1 - x0), u = (x - x0) / hh;
    const m0 = slope(i) * hh, m1 = slope(i + 1) * hh;
    const u2 = u * u, u3 = u2 * u;
    table[k] = clamp01((2 * u3 - 3 * u2 + 1) * y0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * y1 + (u3 - u2) * m1);
  }
  return table;
}
const hueTable = (pts) => smoothTable(pts, true);

// ---------- HSL Secondary ----------
export const HSL_DEFAULT = {
  hue: 25, hueW: 30, hueSoft: 30, satLo: 10, satHi: 100, lumLo: 0, lumHi: 100, soft: 20, invert: false, show: false,
  temp: 0, tint: 0, con: 0, sat: 0, bright: 0, hueShift: 0,
};
export const HSL_RANGES = {
  hue: [0, 360, 1], hueW: [0, 180, 1], hueSoft: [0, 100, 1], satLo: [0, 100, 1], satHi: [0, 100, 1], lumLo: [0, 100, 1], lumHi: [0, 100, 1], soft: [0, 100, 1],
  temp: [-100, 100, 1], tint: [-100, 100, 1], con: [-100, 100, 1], sat: [-100, 100, 1], bright: [-100, 100, 1], hueShift: [-180, 180, 1],
};
const band = (v, lo, hi, w) => (w <= 0 ? (v >= lo && v <= hi ? 1 : 0) : clamp01((v - lo + w) / w) * clamp01((hi + w - v) / w));
// How much a colour is inside the picked range (0..1).
export function hslKey(h0, c) {
  const k = { ...HSL_DEFAULT, ...(h0 || {}) };
  const [hh, ss] = rgbHsl(c), l = luma(...c);
  let d = Math.abs(hh * 360 - k.hue); d = Math.min(d, 360 - d);
  const hw = Math.max(0, k.hueW), hs = Math.max(0.5, (k.hueSoft / 100) * 90);
  const kh = k.hueW >= 180 ? 1 : clamp01((hw + hs - d) / hs) * smoothEdge(ss);
  const w = (k.soft / 100) * 0.3;
  const m = kh * band(ss, k.satLo / 100, k.satHi / 100, w) * band(l, k.lumLo / 100, k.lumHi / 100, w);
  return k.invert ? 1 - m : m;
}
function smoothEdge(s) { const t = clamp01((s - 0.02) / 0.08); return t * t * (3 - 2 * t); }
export function hslActive(h0) {
  if (!h0) return false;
  const k = { ...HSL_DEFAULT, ...h0 };
  return k.show || !!(k.temp || k.tint || k.con || k.sat || k.bright || k.hueShift);
}

// ---------- colour wheels: a point in the circle becomes a colour push ----------
export function wheelRgb(w) {
  if (!w || (!w.x && !w.y)) return [0, 0, 0];
  const amt = Math.min(1, Math.hypot(w.x, w.y));
  const ang = Math.atan2(w.y, w.x);
  const c = [Math.cos(ang), Math.cos(ang - (2 * Math.PI) / 3), Math.cos(ang + (2 * Math.PI) / 3)];
  return c.map((v) => (v * amt) / 1.5);            // red at 0°, green at 120°, blue at 240°
}

// ---------- the colour of one pixel ----------
// getLut(path) returns a parsed .cube ({size, data}) or null when it is not loaded (yet).
export function pixelFunction(g0, getLut = () => null) {
  if (g0?.node) return nodeFunction(g0.node, getLut);
  if (g0?.group) return groupFunction(g0.group, getLut);
  const g = { ...GRADE_DEFAULT, ...(g0 || {}) };
  const steps = [];
  if (g.pri && on(g, "pri")) { const f = priFunction(g.pri); if (f) steps.push(f); }
  if (g.mixer) { const f = mixerFunction(g.mixer); if (f) steps.push(f); }
  if (g.warp) { const f = warpFunction(g.warp); if (f) steps.push(f); }
  if (on(g, "basic")) {
    const inLut = g.inLut ? getLut(g.inLut) : null;
    if (inLut) steps.push((c) => sampleCube(inLut, c));
    const e = Math.pow(2, g.exp);
    const gain = [e * (1 + 0.003 * g.temp), e * (1 - 0.003 * g.tint), e * (1 - 0.003 * g.temp)];
    const k = Math.max(0, 1 + g.con / 100), h = (g.hi / 100) * 0.25, s = (g.sh / 100) * 0.25;
    const wh = (g.wh / 100) * 0.22, bl = (g.bl / 100) * 0.22;
    const sat = Math.max(0, g.sat / 100);
    if (gain.some((v) => v !== 1) || k !== 1 || h || s || wh || bl) {
      steps.push((c) => c.map((x, i) => {
        let v = 0.5 + (x * gain[i] - 0.5) * k;
        const wH = clamp01((v - 0.5) * 2), wL = clamp01((0.5 - v) * 2);
        v = v + h * wH * wH + s * wL * wL;
        v = v + wh * v * v + bl * (1 - v) * (1 - v);
        return clamp01(v);
      }));
    }
    if (sat !== 1) steps.push((c) => satMix(c, sat).map(clamp01));
  }
  if (on(g, "creative")) {
    const amt = g.lookAmt / 100;
    const user = g.lut ? getLut(g.lut) : null;
    const lookFn = LOOKS[g.look];
    if ((user || lookFn) && amt) {
      steps.push((c) => {
        const o = user ? sampleCube(user, c) : lookFn(c).map(clamp01);
        return c.map((v, i) => clamp01(mix(v, o[i], amt)));
      });
    }
    if (g.fade) { const f = (g.fade / 100) * 0.22; steps.push((c) => c.map((v) => clamp01(v + f * (1 - v) * (1 - v) * (1 - v) - f * 0.15 * v * v))); }
    if (g.vib) {
      const vb = g.vib / 100;
      steps.push((c) => { const s = Math.max(...c) - Math.min(...c); return satMix(c, 1 + vb * (1 - s) * (vb > 0 ? 1.2 : 1)).map(clamp01); });
    }
  }
  if (on(g, "curves") && g.curve) {
    const tm = curveTable(g.curve.m), tr = curveTable(g.curve.r), tg = curveTable(g.curve.g), tb = curveTable(g.curve.b);
    if (tm || tr || tg || tb) steps.push((c) => [lookup(tr, lookup(tm, c[0])), lookup(tg, lookup(tm, c[1])), lookup(tb, lookup(tm, c[2]))]);
  }
  if (on(g, "curves") && g.hc) {
    const ths = hueTable(g.hc.hs), thh = hueTable(g.hc.hh), thl = hueTable(g.hc.hl), tls = smoothTable(g.hc.ls, false), tss = curveTable(g.hc.ss), tsl = smoothTable(g.hc.sl, false);
    if (ths || thh || thl || tls || tss || tsl) {
      steps.push((c) => {
        let [hh, s, l] = rgbHsl(c);
        const hi = Math.round((((hh % 1) + 1) % 1) * 1023), y = luma(...c);
        if (ths) s *= ths[hi] * 2;
        if (tls) s *= tls[Math.round(clamp01(y) * 1023)] * 2;
        if (tss) s = tss[Math.round(clamp01(s) * 1023)];
        if (thl) l += (thl[hi] - 0.5) * 0.8 * Math.min(1, s * 1.5);
        if (tsl) l += (tsl[Math.round(clamp01(s) * 1023)] - 0.5) * 0.8;
        if (thh) hh += thh[hi] - 0.5;
        return hslRgb([hh, clamp01(s), clamp01(l)]).map(clamp01);
      });
    }
  }
  if (on(g, "wheels") && (g.wS || g.wM || g.wH)) {
    const pS = wheelRgb(g.wS), pM = wheelRgb(g.wM), pH = wheelRgb(g.wH);
    const lS = ((g.wS?.l || 0) / 100) * 0.25, lM = ((g.wM?.l || 0) / 100) * 0.25, lH = ((g.wH?.l || 0) / 100) * 0.25;
    if (pS.some(Boolean) || pM.some(Boolean) || pH.some(Boolean) || lS || lM || lH) {
      steps.push((c) => {
        const L = clamp01(luma(...c));
        const ws = (1 - L) * (1 - L), whh = L * L, wm = Math.max(0, 1 - ws - whh);
        return c.map((v, i) => clamp01(v + (pS[i] * 0.25 + lS) * ws + (pM[i] * 0.2 + lM) * wm + (pH[i] * 0.2 + lH) * whh));
      });
    }
  }
  if (on(g, "hsl") && hslActive(g.hsl)) {
    const k = { ...HSL_DEFAULT, ...g.hsl };
    const gain = [1 + 0.004 * k.temp, 1 - 0.004 * k.tint, 1 - 0.004 * k.temp];
    const con = Math.max(0, 1 + k.con / 100), sat = Math.max(0, 1 + k.sat / 100), br = (k.bright / 100) * 0.3;
    steps.push((c) => {
      const m = hslKey(k, c);
      if (k.show) return [m, m, m];
      if (m <= 0) return c;
      let o = c.map((v, i) => 0.5 + (v * gain[i] + br - 0.5) * con);
      if (k.hueShift) { const q = rgbHsl(o.map(clamp01)); q[0] += k.hueShift / 360; o = hslRgb(q); }
      o = satMix(o, sat);
      return c.map((v, i) => clamp01(mix(v, o[i], m)));
    });
  }
  // colour effects of the clip (effects.js), in their order
  for (const e of g.fxc || []) { const f = colorFn(e); if (f) steps.push(f); }
  if (!steps.length) return null;
  return (c) => { for (const f of steps) c = f(c); return c; };
}

// Sharpen and vignette of one grade.
function spatialOf(g) {
  const sharpen = on(g, "creative") ? g.sharpen || 0 : 0;
  const vig = on(g, "vig") && g.vAmt ? { amt: g.vAmt, mid: g.vMid ?? 50, round: g.vRound ?? 0, feather: g.vFeather ?? 50 } : null;
  return { sharpen, vig };
}

export function isNeutral(g0) {
  if (!g0) return true;
  const g = { ...GRADE_DEFAULT, ...g0 };
  const s = spatialOf(g);
  return !pixelFunction(g, () => ({ size: 2, data: new Float32Array(24) })) && !s.sharpen && !s.vig;
}

// The grades that apply to a clip, clip first: [clip grade, clip nodes, the clip's colour effects,
// timeline nodes, project look] (neutral ones left out). fx: the clip's colour effects (effects.js colorFx).
// nodes: the clip's Color page nodes; tnodes: the timeline's nodes (they go on every clip).
export function gradeStack(look, clipGrade, fx = [], nodes = null, tnodes = null) {
  const fxc = fx.length ? { fxc: fx.map((e) => ({ type: e.type, p: e.p })) } : null;
  return [clipGrade, ...nodeEntries(nodes), fxc, ...nodeEntries(tnodes), look].filter((g) => g && (g.node ? !isNeutralNode(g.node) : g.group ? !!groupFunction(g.group, () => ({ size: 2, data: new Float32Array(24) })) : !isNeutral(g)));
}
const nodeData = (n) => ({ g: n.g || null, q: n.q || null, ...(n.gain !== undefined && n.gain !== 100 ? { gain: n.gain } : {}) });
// Nodes in order: serial ones one by one; a node with parallel / layer nodes after it makes a group
// (when one of them has a window, they are taken one by one like serial nodes).
function nodeEntries(nodes) {
  const all = nodes || [], out = [];
  for (let i = 0; i < all.length; i++) {
    const grp = [all[i]];
    while (i + 1 < all.length && (all[i + 1].kind === "parallel" || all[i + 1].kind === "layer")) grp.push(all[++i]);
    const kind = grp[1]?.kind, live = grp.filter(nodeOn);
    if (!live.length) continue;
    if (kind && live.length > 1 && !live.some((x) => x.win)) out.push({ group: { kind, nodes: live.map(nodeData) } });
    else for (const x of live) out.push({ node: nodeData(x), win: x.win || null });
  }
  return out;
}
function isNeutralNode(n) { return !nodeFunction(n, () => ({ size: 2, data: new Float32Array(24) })); }

// A stack cut where a node has a window: [{stack}] for one LUT over the whole picture, or
// [{stack}, {win, stack: [node]}, {stack} ...]: the window's node is mixed in through its shape.
export function colorStages(stack) {
  const out = [];
  let cur = [];
  for (const g of stack) {
    if (g.node && g.win) { out.push({ stack: cur }); out.push({ win: g.win, stack: [{ node: g.node }] }); cur = []; }
    else cur.push(g.node ? { node: g.node } : g);
  }
  out.push({ stack: cur });
  return out;
}

export function stackLuts(stack) {
  const out = new Set();
  for (const g0 of stack) {
    const gs = g0.node ? [g0.node.g || {}] : g0.group ? g0.group.nodes.map((n) => n.g || {}) : [g0];
    for (const g of gs) { if (g.lut && on(g, "creative")) out.add(g.lut); if (g.inLut && on(g, "basic")) out.add(g.inLut); }
  }
  return [...out];
}

// For a stack: sharpen adds up, the top-most vignette wins (the project look's before the clip's).
export function spatial(stack) {
  let sharpen = 0, vig = null;
  for (const g of stack) { if (g.node || g.group) continue; const s = spatialOf({ ...GRADE_DEFAULT, ...g }); sharpen += s.sharpen; if (s.vig) vig = s.vig; }
  return { sharpen: Math.min(200, sharpen), vig };
}

// Vignette strength at a point (u, v in 0..1) for a frame of aspect W/H. The picture becomes
// c * (1 - k) when the amount is below 0 (darker), c + (1 - c) * k above 0 (lighter).
// The preview shader in gl.js uses the same formula.
export function vignetteAt(vig, u, v, aspect) {
  const r = vig.round / 100;                        // -1 = follows the frame's shape, +1 = a circle
  const sx = r >= 0 ? mix(1, aspect, r) : 1;
  const dx = (u - 0.5) * 2 * sx, dy = (v - 0.5) * 2;
  const pw = 2 + Math.max(0, -r) * 6;               // squarer when roundness is below 0
  const d = Math.pow(Math.pow(Math.abs(dx), pw) + Math.pow(Math.abs(dy), pw), 1 / pw) / Math.pow(Math.pow(sx, pw) + 1, 1 / pw);
  const mid = 0.25 + (vig.mid / 100) * 0.7, fea = 0.05 + (vig.feather / 100) * 0.9;
  const t = clamp01((d - (mid - fea / 2)) / fea);
  return t * t * (3 - 2 * t) * Math.min(1, Math.abs(vig.amt) / 5);
}

// ---------- baking ----------
export const LUT_SIZE = 33;
// Bakes the colour steps of a stack into a 3D LUT (r, g, b per entry, red changing fastest).
// Returns null when the colours do not change.
export function bakeLut(stack, getLut = () => null, size = 0) {
  size = size || Math.max(LUT_SIZE, ...stack.map((g) => (g.fxc ? lutSizeFor(g.fxc) : LUT_SIZE)));
  const fns = stack.map((g) => pixelFunction(g, getLut)).filter(Boolean);
  if (!fns.length) return null;
  const data = new Float32Array(size * size * size * 3);
  let i = 0;
  for (let b = 0; b < size; b++) for (let gg = 0; gg < size; gg++) for (let r = 0; r < size; r++) {
    let c = [r / (size - 1), gg / (size - 1), b / (size - 1)];
    for (const f of fns) c = f(c);
    data[i++] = c[0]; data[i++] = c[1]; data[i++] = c[2];
  }
  return { size, data };
}

export function cubeText(cube) {
  const lines = [`TITLE "ET-MOTION grade"`, `LUT_3D_SIZE ${cube.size}`, "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"];
  const d = cube.data;
  for (let i = 0; i < d.length; i += 3) lines.push(`${d[i].toFixed(6)} ${d[i + 1].toFixed(6)} ${d[i + 2].toFixed(6)}`);
  return lines.join("\n") + "\n";
}

// Trilinear sample of a cube at colour c (0..1).
export function sampleCube(cube, c) {
  const n = cube.size, d = cube.data;
  const p = c.map((v) => clamp01(v) * (n - 1));
  const i0 = p.map((v) => Math.min(n - 2, Math.floor(v))), f = p.map((v, k) => v - i0[k]);
  const at = (r, g, b, ch) => d[((b * n + g) * n + r) * 3 + ch];
  const [r, g, b] = i0, [fr, fg, fb] = f;
  const out = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = mix(at(r, g, b, ch), at(r + 1, g, b, ch), fr), c10 = mix(at(r, g + 1, b, ch), at(r + 1, g + 1, b, ch), fr);
    const c01 = mix(at(r, g, b + 1, ch), at(r + 1, g, b + 1, ch), fr), c11 = mix(at(r, g + 1, b + 1, ch), at(r + 1, g + 1, b + 1, ch), fr);
    out[ch] = mix(mix(c00, c10, fg), mix(c01, c11, fg), fb);
  }
  return out;
}

// Reads a .cube LUT. Returns {size, data: Float32Array (r,g,b per entry, red changing fastest)}.
export function parseCube(text) {
  let size = 0;
  const vals = [];
  let dmin = [0, 0, 0], dmax = [1, 1, 1];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === "LUT_3D_SIZE") size = Number(parts[1]);
    else if (key === "DOMAIN_MIN") dmin = parts.slice(1, 4).map(Number);
    else if (key === "DOMAIN_MAX") dmax = parts.slice(1, 4).map(Number);
    else if (/^[-+.\d]/.test(parts[0]) && parts.length >= 3) {
      for (let i = 0; i < 3; i++) vals.push((Number(parts[i]) - dmin[i]) / (dmax[i] - dmin[i] || 1));
    }
  }
  if (!size || vals.length < size * size * size * 3) throw new Error("Not a 3D .cube LUT");
  return { size, data: Float32Array.from(vals.slice(0, size * size * size * 3)) };
}

// Sharpen amount for FFmpeg's unsharp filter (luma) and the preview shader.
export const sharpenAmount = (s) => (s / 100) * 1.6;

// ---------- transitions ----------
// id: [FFmpeg xfade name, preview shader number]
export const TRANSITIONS = {
  crossDissolve: ["fade", 0], dipBlack: ["fadeblack", 1], dipWhite: ["fadewhite", 2], dipGray: ["fadegrays", 3], dissolve: ["dissolve", 4],
  wipeLeft: ["wipeleft", 5], wipeRight: ["wiperight", 6], wipeUp: ["wipeup", 7], wipeDown: ["wipedown", 8],
  pushLeft: ["slideleft", 9], pushRight: ["slideright", 10], pushUp: ["slideup", 11], pushDown: ["slidedown", 12],
  irisOpen: ["circleopen", 13], irisClose: ["circleclose", 14], barnH: ["horzopen", 15], barnV: ["vertopen", 16],
  clockWipe: ["radial", 17], crossZoom: ["zoomin", 18], pixelate: ["pixelize", 19], smoothLeft: ["smoothleft", 20], smoothRight: ["smoothright", 21],
};
export const TRANSITION_GROUPS = {
  dissolve: ["crossDissolve", "dipBlack", "dipWhite", "dipGray", "dissolve"],
  wipe: ["wipeLeft", "wipeRight", "wipeUp", "wipeDown", "smoothLeft", "smoothRight", "clockWipe"],
  slide: ["pushLeft", "pushRight", "pushUp", "pushDown"],
  iris: ["irisOpen", "irisClose", "barnH", "barnV"],
  zoom: ["crossZoom"],
  stylize: ["pixelate"],
};

// ---------- motion and opacity (Effect Controls) ----------
// clip.motion = {x, y (pixels at full frame size, 0 = centre), scale (%; the height when uni = false),
// sw (scale width %, when uni = false), rot (degrees), ax, ay (anchor point, pixels from the centre),
// cl, ct, cr, cb (crop %)}, clip.opacity (%).
export function motionOf(clip) {
  const m = clip?.motion || {}, scale = m.scale ?? 100;
  return { x: m.x || 0, y: m.y || 0, scale, rot: m.rot || 0, sx: m.uni === false ? m.sw ?? 100 : scale, ax: m.ax || 0, ay: m.ay || 0 };
}
export const hasMotion = (clip) => { const m = motionOf(clip); return m.x || m.y || m.scale !== 100 || m.rot || m.sx !== m.scale || m.ax || m.ay; };
// crop as parts (0..1) of the picture, or null when there is none
export function cropOf(clip) {
  const m = clip?.motion || {}, v = (k) => Math.max(0, Math.min(100, Number(m[k]) || 0)) / 100;
  const c = { l: v("cl"), t: v("ct"), r: v("cr"), b: v("cb") };
  return c.l || c.t || c.r || c.b ? c : null;
}
