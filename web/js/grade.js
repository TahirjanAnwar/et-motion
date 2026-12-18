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
// Primaries of a node: four wheels (a point {x, y} in the circle and a master l, -100..100) and the
// sliders below them.
export const PRI_DEFAULT = { lift: null, gamma: null, gain: null, offset: null, con: 0, piv: 43.5, sat: 100, hue: 0, temp: 0, tint: 0 };
export const PRI_RANGES = { con: [-100, 100, 1], piv: [0, 100, 0.5], sat: [0, 200, 1], hue: [-180, 180, 1], temp: [-100, 100, 1], tint: [-100, 100, 1] };
export const PRI_WHEELS = ["lift", "gamma", "gain", "offset"];
const wl = (w) => (w?.l || 0) / 100;
function priFunction(p0) {
  const p = { ...PRI_DEFAULT, ...(p0 || {}) };
  const L = wheelRgb(p.lift), Gm = wheelRgb(p.gamma), G = wheelRgb(p.gain), O = wheelRgb(p.offset);
  const lift = L.map((v) => v * 0.25 + wl(p.lift) * 0.4), gain = G.map((v) => 1 + v * 0.5 + wl(p.gain));
  const gam = Gm.map((v) => 1 / Math.max(0.1, 1 + v * 0.5 + wl(p.gamma) * 0.6)), off = O.map((v) => v * 0.2 + wl(p.offset) * 0.25);
  const k = Math.max(0, 1 + p.con / 100), piv = p.piv / 100, sat = Math.max(0, p.sat / 100);
  const tg = [1 + 0.003 * p.temp, 1 - 0.003 * p.tint, 1 - 0.003 * p.temp];
  const busy = lift.some(Boolean) || gain.some((v) => v !== 1) || gam.some((v) => v !== 1) || off.some(Boolean) || k !== 1 || sat !== 1 || p.hue || tg.some((v) => v !== 1);
  if (!busy) return null;
  return (c) => {
    let o = c.map((x, i) => {
      let v = gain[i] * (x + lift[i] * (1 - x));
      v = Math.pow(Math.max(0, v), gam[i]) + off[i];
      v = piv + (v * tg[i] - piv) * k;
      return v;
    });
    if (p.hue) { const q = rgbHsl(o.map(clamp01)); q[0] += p.hue / 360; o = hslRgb(q); }
    if (sat !== 1) o = satMix(o, sat);
    return o.map(clamp01);
  };
}

// A node of the Color page: {id, on, label, g (a grade: pri, curve, hc ...), q (qualifier, like the
// HSL secondary's range: only the colours inside are changed), win (window)}.
export const QUAL_DEFAULT = { hue: 25, hueW: 30, hueSoft: 30, satLo: 10, satHi: 100, lumLo: 0, lumHi: 100, soft: 20, invert: false, show: false };
export const WIN_DEFAULT = { shape: "ellipse", cx: 0.5, cy: 0.5, w: 0.5, h: 0.5, rot: 0, soft: 15, inv: false };
function nodeFunction(n, getLut) {
  const f = pixelFunction(n.g || {}, getLut);
  const q = n.q ? { ...QUAL_DEFAULT, ...n.q } : null;
  if (!q) return f;
  return (c) => {
    const m = hslKey(q, c);
    if (q.show) return [m, m, m];
    if (!f || m <= 0) return c;
    const o = f(c);
    return c.map((v, i) => clamp01(mix(v, o[i], m)));
  };
}
export const nodeOn = (n) => n && n.on !== false;

// How much of a window covers point (u, v) of the frame (0..1, y down), for a frame of aspect W/H.
// The preview's shader (fxgl.js) uses the same maths.
export const WIN_SHAPES = { ellipse: 1, rect: 2, grad: 3 };
export function windowAt(w0, u, v, aspect) {
  const w = { ...WIN_DEFAULT, ...w0 };
  const a = (w.rot * Math.PI) / 180, cs = Math.cos(-a), sn = Math.sin(-a);
  const x0 = (u - w.cx) * aspect, y0 = v - w.cy;
  const x = cs * x0 - sn * y0, y = sn * x0 + cs * y0;
  const s = Math.max(0.002, w.soft / 100);
  let t;
  if (w.shape === "grad") t = clamp01((y + s) / (2 * s));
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
export const HUE_CURVES = ["hs", "hh", "hl", "ls", "ss"];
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
  const g = { ...GRADE_DEFAULT, ...(g0 || {}) };
  const steps = [];
  if (g.pri && on(g, "pri")) { const f = priFunction(g.pri); if (f) steps.push(f); }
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
    const ths = hueTable(g.hc.hs), thh = hueTable(g.hc.hh), thl = hueTable(g.hc.hl), tls = smoothTable(g.hc.ls, false), tss = curveTable(g.hc.ss);
    if (ths || thh || thl || tls || tss) {
      steps.push((c) => {
        let [hh, s, l] = rgbHsl(c);
        const hi = Math.round((((hh % 1) + 1) % 1) * 1023), y = luma(...c);
        if (ths) s *= ths[hi] * 2;
        if (tls) s *= tls[Math.round(clamp01(y) * 1023)] * 2;
        if (tss) s = tss[Math.round(clamp01(s) * 1023)];
        if (thl) l += (thl[hi] - 0.5) * 0.8 * Math.min(1, s * 1.5);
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

// The grades that apply to a clip, clip first: [clip grade, the clip's colour effects, project look]
// (neutral ones left out). fx: the clip's colour effects (effects.js colorFx).
// nodes: the clip's Color page nodes (they come after its Color panel grade, before its colour effects).
export function gradeStack(look, clipGrade, fx = [], nodes = null) {
  const fxc = fx.length ? { fxc: fx.map((e) => ({ type: e.type, p: e.p })) } : null;
  const ns = (nodes || []).filter(nodeOn).map((n) => ({ node: { g: n.g || null, q: n.q || null }, win: n.win || null }));
  return [clipGrade, ...ns, fxc, look].filter((g) => g && (g.node ? !isNeutralNode(g.node) : !isNeutral(g)));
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
    const g = g0.node ? g0.node.g || {} : g0;
    if (g.lut && on(g, "creative")) out.add(g.lut); if (g.inLut && on(g, "basic")) out.add(g.inLut);
  }
  return [...out];
}

// For a stack: sharpen adds up, the top-most vignette wins (the project look's before the clip's).
export function spatial(stack) {
  let sharpen = 0, vig = null;
  for (const g of stack) { if (g.node) continue; const s = spatialOf({ ...GRADE_DEFAULT, ...g }); sharpen += s.sharpen; if (s.vig) vig = s.vig; }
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
// clip.motion = {x, y (pixels at full frame size, 0 = centre), scale (%), rot (degrees)}, clip.opacity (%).
export function motionOf(clip) {
  const m = clip?.motion || {};
  return { x: m.x || 0, y: m.y || 0, scale: m.scale ?? 100, rot: m.rot || 0 };
}
export const hasMotion = (clip) => { const m = motionOf(clip); return m.x || m.y || m.scale !== 100 || m.rot; };
