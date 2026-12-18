// Remove Background and Remove Object, shared by the preview (viewer.js / gl.js) and the export
// (server/render.js).
//
// clip.matte = {on, key, a, b, edge, hard, inv}: people cut out (a grey picture per source frame,
//   white = keep). edge −100..100 shrinks / grows the edge, hard 0..100 makes it harder, inv keeps
//   the background instead.
// clip.erase = {on, key, a, b, shape: {kind, x, y, w, h}, feather, move, tr}: an object painted out
//   (an RGBA picture per source frame over one rectangle, meta.rect). shape: as parts of the
//   picture at source time tr; move: "still" | "scene" | "track".
// key: the server's result (in the media's cache); [a, b]: the source seconds it covers.

import { hexRgb } from "./effects.js";

export const MATTE_DEFAULT = { on: true, edge: 0, hard: 0, inv: false };
export const ERASE_DEFAULT = { on: true, shape: { kind: "ellipse", x: 0.5, y: 0.5, w: 0.16, h: 0.28 }, feather: 25, move: "scene" };

export const matteOf = (clip) => (clip?.matte?.on && clip.matte.key ? { ...MATTE_DEFAULT, ...clip.matte } : null);
export const eraseOf = (clip) => (clip?.erase?.on && clip.erase.key ? clip.erase : null);

// The matte's levels: alpha = clamp((a − lo) / (hi − lo)), then 1 − alpha when inverted.
export function matteLevels(m) {
  const c = 0.5 - (Math.max(-100, Math.min(100, m.edge || 0)) / 220);
  const w = 0.5 * (1 - (Math.max(0, Math.min(100, m.hard || 0)) / 100) * 0.95);
  return { lo: c - w, hi: c + w };
}

// The source frame (of a result made at meta.fps from meta.t0) shown at source time t.
export const seqIndex = (meta, t) => Math.max(0, Math.min(meta.n - 1, Math.round((t - meta.t0) * meta.fps)));

// The source seconds a clip needs (with half a second spare at both ends, as Stabilize).
export function aiRange(clip, media) {
  const a = Math.max(0, (clip.in || 0) - 0.5);
  const b = Math.min(media.duration || Infinity, (clip.in || 0) + clip.dur * (clip.speed || 1) + 0.5);
  return [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000];
}
// True when the clip now uses more than the result covers (trimmed longer since).
export const aiStale = (clip, v) => !!v?.key && ((clip.in || 0) < v.a - 0.02 || (clip.in || 0) + clip.dur * (clip.speed || 1) > v.b + 0.02);

// ---------- Replace Sky ----------
// clip.sky = {on, key, a, b, src, mean, aspect, scale, x, y, follow, wind, edge, hard, bright, warm,
//   match, amount, flip}. key: the server's sky result (a grey picture per source frame, white = sky,
//   and meta: the far scene's motion mx/my, the old sky's colour `mean`, how low the sky reaches
//   `bottom`). src: "preset:<id>" (a built-in sky) or "media:<id>" (a picture of the project); mean
//   and aspect: that picture's average colour (0..1) and width / height. scale 100..300: the least
//   size (%), x, y −50..50: shift (% of the frame), follow 0..150: how much the sky moves with the
//   camera (%), wind −100..100: drift, edge/hard: the sky's edge (as Remove Background), bright and
//   warm −100..100: the new sky's light, match 0..100: how much of the new sky's light the rest of
//   the picture takes, amount 0..100, flip: mirrored.
export const SKY_DEFAULT = { on: true, src: "preset:clouds", mean: [0.6096, 0.7451, 0.9111], aspect: 16 / 9, scale: 110, x: 0, y: 0, follow: 100, wind: 0,
  edge: 0, hard: 0, bright: 0, warm: 0, match: 50, amount: 100, flip: false };
export const skyOf = (clip) => (clip?.sky?.on && clip.sky.key ? { ...SKY_DEFAULT, ...clip.sky } : null);

// Colour gains (multipliers per channel): the new sky's, and the rest of the picture's (it takes some of
// the new sky's light, compared with the old sky's average colour `old`).
export function skyGains(s, old) {
  const b = Math.pow(2, (s.bright || 0) / 100), w = Math.max(-1, Math.min(1, (s.warm || 0) / 100));
  const sky = [b * (1 + 0.25 * w), b, b * (1 - 0.25 * w)];
  const k = (0.35 * Math.max(0, Math.min(100, s.match ?? 50))) / 100;
  const m = s.mean || SKY_DEFAULT.mean, o = old || [0.55, 0.7, 0.9];
  const fg = [0, 1, 2].map((c) => Math.min(2, Math.max(0.25, Math.pow((m[c] * sky[c] + 0.02) / (o[c] + 0.02), k))));
  return { sky, fg };
}

const WIND = 0.02;                         // wind 100 = 2% of the frame's width per second
// How big the sky picture is (W × H source pixels: mw × mh), so that it covers the sky over the whole
// result while it moves. {sw, sh, line}: its size and the scene's lowest sky row (from the centre).
export function skyFit(meta, s, mw, mh) {
  const f = Math.max(0, s.follow ?? 100) / 100, ar = s.aspect || 16 / 9;
  const line = ((meta.bottom ?? 0.6) - 0.5) * mh;
  let ax = 0, top = 0;
  for (let n = 0; n < meta.n; n++) {
    const p = skyShift(meta, s, n, mw, mh);
    ax = Math.max(ax, Math.abs(p.x));
    top = Math.max(top, (meta.bottom ?? 0.6) * mh + p.y);
  }
  const S = Math.max(1, (s.scale ?? 110) / 100, (mw + 2 * ax) / mw, (top * ar) / (0.96 * mw));
  return { sw: mw * S, sh: (mw * S) / ar, line, f };
}
// The sky's shift at result frame n (user shift, the camera's motion, the wind), source pixels.
function skyShift(meta, s, n, mw, mh) {
  const f = Math.max(0, s.follow ?? 100) / 100, i = Math.max(0, Math.min(meta.n - 1, n));
  return {
    x: ((s.x || 0) / 100) * mw + f * (meta.mx?.[i] || 0) * mh + ((s.wind || 0) / 100) * WIND * mw * (i / (meta.fps || 25)),
    y: ((s.y || 0) / 100) * mh + f * (meta.my?.[i] || 0) * mh,
  };
}
// The sky picture's centre at result frame n, from the frame's centre (source pixels). The picture's
// bottom sits just under the lowest sky row (its own horizon on the scene's).
export function skyCentre(meta, s, fit, n, mw, mh) {
  const p = skyShift(meta, s, n, mw, mh);
  return { x: p.x, y: fit.line - 0.46 * fit.sh + p.y };
}

// ---------- Cinematic Light ----------
// clip.relight = {on, key, a, b, look, ambient, lights: [light, light], rays, haze, relief}. key: the
// server's depth result (16-bit nearness per source frame) or null (flat light, no depth needed).
// ambient 0..100: how much of the picture's own light stays; rays 0..100: light rays from light 1
// through the bright parts; haze 0..100: air lit by light 1 (far parts more, with depth); relief
// 0..100: how strongly the depth shapes the light.
// A light: {on, kind: "lamp" (a point that falls off) | "sun" (from a direction), x, y (where it is, as
// parts of the picture), z 0..100 (how far in front of the picture), color, power 0..300, size 0..100
// (how far a lamp reaches), soft 0..100 (light wrapping round the shapes)}.
export const LIGHT_DEFAULT = { on: true, kind: "lamp", x: 0.3, y: 0.3, z: 30, color: "#ffd9a8", power: 100, size: 50, soft: 40 };
export const RELIGHT_DEFAULT = { on: true, key: null, look: "custom", ambient: 60, lights: [{ ...LIGHT_DEFAULT }, { ...LIGHT_DEFAULT, on: false, x: 0.75, y: 0.4, color: "#a8c8ff", power: 60 }], rays: 0, haze: 0, relief: 50 };
const L = (o) => ({ ...LIGHT_DEFAULT, ...o });
export const LIGHT_LOOKS = {
  golden: { ambient: 75, rays: 30, haze: 15, lights: [L({ kind: "sun", x: 0.85, y: 0.25, z: 20, color: "#ffb46b", power: 70, soft: 50 }), L({ on: false })] },
  sunbeam: { ambient: 70, rays: 70, haze: 25, lights: [L({ kind: "sun", x: 0.7, y: 0.05, z: 25, color: "#fff0d0", power: 50, soft: 40 }), L({ on: false })] },
  window: { ambient: 45, rays: 0, haze: 0, lights: [L({ kind: "lamp", x: 0.12, y: 0.4, z: 30, color: "#fff4e6", power: 140, size: 70, soft: 70 }), L({ on: false })] },
  spotlight: { ambient: 30, rays: 0, haze: 10, lights: [L({ kind: "lamp", x: 0.5, y: 0.42, z: 22, color: "#fff1dc", power: 170, size: 32, soft: 30 }), L({ on: false })] },
  candle: { ambient: 40, rays: 0, haze: 0, lights: [L({ kind: "lamp", x: 0.5, y: 0.62, z: 14, color: "#ff9a3c", power: 150, size: 30, soft: 50 }), L({ on: false })] },
  moon: { ambient: 35, rays: 0, haze: 10, lights: [L({ kind: "sun", x: 0.2, y: 0.12, z: 60, color: "#9db8ff", power: 60, soft: 40 }), L({ on: false })] },
  neon: { ambient: 40, rays: 0, haze: 0, lights: [L({ kind: "lamp", x: 0.18, y: 0.5, z: 25, color: "#ff3cac", power: 130, size: 45, soft: 40 }), L({ kind: "lamp", x: 0.82, y: 0.5, z: 25, color: "#2b86ff", power: 130, size: 45, soft: 40 })] },
  rim: { ambient: 70, rays: 0, haze: 0, lights: [L({ kind: "lamp", x: 0.5, y: 0.08, z: 4, color: "#ffffff", power: 130, size: 60, soft: 10 }), L({ on: false })] },
};

const n01 = (v, d) => (Number.isFinite(+v) ? +v : d);
export function relightOf(clip) {
  const r = clip?.relight;
  if (!r?.on) return null;
  const lights = [0, 1].map((i) => ({ ...LIGHT_DEFAULT, ...(RELIGHT_DEFAULT.lights[i]), ...(r.lights?.[i] || {}) }));
  return { ...RELIGHT_DEFAULT, ...r, lights };
}

// The numbers the light maths uses (shared by the preview's shader and the export's light maps).
// A: the picture's width / height. Each light: {on, sun, p: [x, y, z] (frame heights from the centre;
// for a sun: its direction), c: [r, g, b] × power, R (reach), wrap}.
export function lightParams(r, A, hasDepth) {
  const lights = r.lights.map((l) => {
    const c = hexRgb(l.color), pw = n01(l.power, 100) / 100;
    const x = (n01(l.x, 0.5) - 0.5) * A, y = n01(l.y, 0.5) - 0.5;
    const sun = l.kind === "sun";
    let p = sun ? [x, y, 0.05 + (n01(l.z, 30) / 100) * 1.5] : [x, y, 0.02 + (n01(l.z, 30) / 100) * 0.8];
    if (sun) { const d = Math.hypot(...p); p = p.map((v) => v / d); }
    return { on: l.on !== false && pw > 0, sun, p, c: c.map((v) => v * pw), R: 0.05 + (n01(l.size, 50) / 100) * 1.2, wrap: n01(l.soft, 40) / 100, uv: [n01(l.x, 0.5), n01(l.y, 0.5)] };
  });
  const first = lights.find((l) => l.on) || lights[0];
  return {
    ambient: n01(r.ambient, 60) / 100, lights, relief: hasDepth ? (n01(r.relief, 50) / 100) * 0.6 : 0,
    rays: n01(r.rays, 0) / 100, haze: n01(r.haze, 0) / 100, glow: first.c, depth: !!hasDepth,
    glowAt: first.uv.map((v) => Math.min(1, Math.max(0, v))),          // rays start inside the picture
  };
}

// Light at one point: gain [r, g, b] and added light [r, g, b] (before rays). u, v: the point (parts
// of the picture); d: its nearness (0..1, 0 without depth); nx, ny: the depth's slope there (change
// of nearness per frame height, x and y). The preview's shader (aigl.js) does the same sums.
export const SLOPE_MAX = 1.5;                   // steeper depth (an object's outline) counts as this steep
export function lightAt(P, A, u, v, d, nx, ny, out) {
  const sl = Math.hypot(nx, ny);
  if (sl > SLOPE_MAX) { nx *= SLOPE_MAX / sl; ny *= SLOPE_MAX / sl; }
  const h = d * P.relief;
  let Nx = -nx * P.relief, Ny = -ny * P.relief, Nz = 1;
  const nl = Math.hypot(Nx, Ny, Nz); Nx /= nl; Ny /= nl; Nz /= nl;
  const Sx = (u - 0.5) * A, Sy = v - 0.5;
  let gr = P.ambient, gg = P.ambient, gb = P.ambient;
  for (const l of P.lights) {
    if (!l.on) continue;
    let lx, ly, lz, fall = 1;
    if (l.sun) { [lx, ly, lz] = l.p; }
    else {
      lx = l.p[0] - Sx; ly = l.p[1] - Sy; lz = l.p[2] - h;
      const dist = Math.hypot(lx, ly, lz) || 1e-6;
      lx /= dist; ly /= dist; lz /= dist;
      fall = 1 / (1 + (dist / l.R) * (dist / l.R));
    }
    const ndl = Nx * lx + Ny * ly + Nz * lz;
    const lam = Math.min(1, Math.max(0, (ndl + l.wrap) / (1 + l.wrap))) * fall * 1.6;
    gr += l.c[0] * lam; gg += l.c[1] * lam; gb += l.c[2] * lam;
  }
  // haze: far parts (with depth) take light 1's colour
  const hz = P.haze * (P.depth ? Math.pow(1 - Math.min(1, Math.max(0, d)), 1.5) : 0.5);
  out[0] = gr * (1 - hz); out[1] = gg * (1 - hz); out[2] = gb * (1 - hz);
  out[3] = P.glow[0] * 0.85 * hz; out[4] = P.glow[1] * 0.85 * hz; out[5] = P.glow[2] * 0.85 * hz;
  return out;
}

export const RAYS_N = 24, RAYS_THR = 0.62, RAYS_DECAY = 0.965;
// Light rays at point (u, v): bright parts between it and light 1, smeared towards the light.
// lum(u, v): the picture's brightness (0..1) there. Returns the amount (times light 1's colour).
export function raysAt(P, u, v, lum) {
  if (P.rays <= 0) return 0;
  const [lu, lv] = P.glowAt;
  let acc = 0, w = 1, ws = 0;
  for (let i = 1; i <= RAYS_N; i++) {
    const t = (i / RAYS_N) * 0.85;
    const b = Math.max(0, lum(u + (lu - u) * t, v + (lv - v) * t) - RAYS_THR) / (1 - RAYS_THR);
    acc += b * w; ws += w; w *= RAYS_DECAY;
  }
  return (acc / ws) * P.rays * 2.2;
}
