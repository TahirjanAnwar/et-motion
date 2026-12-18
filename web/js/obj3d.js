// 3D clips on the graphics (overlay) tracks: 3D text, 3D shapes, pictures made deep (logos) and model files
// (.glb .gltf .obj .stl). A clip: { type: "3d", start, dur, o3: {...}, keys?, opacity? }.
// They are drawn over the video like titles, in the preview and (as pictures sent to the server) in the export.
import { renderer3d, M4, linColor } from "./g3d.js";
import { shapeGeo, textMask, extrude, pictureMask, loadModel } from "./mesh3d.js";
import { valueAt } from "./keyframes.js";
import { OVERLAY_DRAW, overlayClips } from "./fx.js";

export const MATERIALS = {
  gold: { color: "#ffe29b", metal: 100, rough: 22 },
  rosegold: { color: "#fad0c1", metal: 100, rough: 24 },
  silver: { color: "#f4f4f6", metal: 100, rough: 16 },
  chrome: { color: "#d6d8da", metal: 100, rough: 4 },
  copper: { color: "#f9b993", metal: 100, rough: 28 },
  pearl: { color: "#f6f1e9", metal: 0, rough: 30 },
  matte: { color: "#eeeeee", metal: 0, rough: 85 },
  black: { color: "#141414", metal: 0, rough: 14 },
  red: { color: "#c3172f", metal: 0, rough: 32 },
};
export const ANIMS = ["none", "fade", "grow", "spin", "flyBack", "flyFront", "left", "right", "up", "down"];
export const FONTS3D = {
  sans: ["Oswald", "600 {s}px Oswald, sans-serif"],
  serif: ["Cormorant", "italic 400 {s}px 'Cormorant Garamond', serif"],
  script: ["Great Vibes", "400 {s}px 'Great Vibes', cursive"],
  heavy: ["Arial Black", "900 {s}px 'Arial Black', 'Segoe UI Black', Impact, sans-serif"],
  clean: ["Inter", "600 {s}px Inter, 'Segoe UI', sans-serif"],
  uyghur: ["ئۇيغۇرچە", "700 {s}px 'UKIJ Tuz Qara', 'Microsoft Uighur', sans-serif"],
};
export const KINDS3D = ["text", "shape", "picture", "model"];

export const O3_DEFAULT = {
  kind: "text", text: "", text2: "", font: "serif", shape: "heart", media: "",
  depth: 25, bevel: 30, px: 50, py: 50, pz: 0, rx: 0, ry: 0, rz: 0, scale: 100, spin: 0,
  mat: "gold", color: "#ffe29b", side: "", metal: 100, rough: 22, own: true,
  az: -35, el: 40, power: 100, lightColor: "#fff4e6", fill: 60,
  lens: 50, tilt: 0,
  shadow: false, dark: 55, soft: 40, gap: 0,
  animIn: "grow", animOut: "fade", animDur: 0.8,
};
export const o3Of = (c) => ({ ...O3_DEFAULT, ...(c?.o3 || {}) });

// How a new shape looks
export function shapeDefaults(shape) {
  const L = (m, more = {}) => ({ mat: m, ...MATERIALS[m], ...more });
  return {
    heart: L("rosegold", { spin: 40, depth: 30, bevel: 60 }), rings: L("gold", { spin: 30, rx: 45 }), star: L("gold", { spin: 45, depth: 25 }),
    sphere: L("chrome"), torus: L("gold", { rx: 20 }), box: L("pearl", { rx: 20, ry: 30 }), cylinder: L("silver", { rx: 15 }),
    cone: L("copper", { rx: 10 }), pyramid: L("gold", { rx: 10, ry: 25 }),
  }[shape] || L("gold");
}

// Ready-made 3D titles (Essential Graphics)
export const TEMPLATES_3D = [
  { id: "t3_gold", dur: 5, o3: { kind: "text", text: "A & B", font: "script", mat: "gold", ...MATERIALS.gold, depth: 18, animIn: "spin" } },
  { id: "t3_silver", dur: 5, o3: { kind: "text", text: "SAVE THE DATE", font: "sans", mat: "silver", ...MATERIALS.silver, depth: 22, rx: -8, animIn: "flyBack" } },
  { id: "t3_pearl", dur: 5, o3: { kind: "text", text: "Our Wedding", text2: "2026", font: "serif", mat: "pearl", ...MATERIALS.pearl, depth: 20, animIn: "grow" } },
  { id: "t3_ug", dur: 5, o3: { kind: "text", text: "توي مۇبارەك", font: "uyghur", mat: "gold", ...MATERIALS.gold, depth: 20, animIn: "grow" } },
  { id: "t3_heart", dur: 5, o3: { kind: "shape", shape: "heart", mat: "rosegold", ...MATERIALS.rosegold, depth: 30, bevel: 60, spin: 40, animIn: "grow" } },
  { id: "t3_rings", dur: 5, o3: { kind: "shape", shape: "rings", mat: "gold", ...MATERIALS.gold, spin: 30, rx: 45, animIn: "grow" } },
];

// ---------- the shapes, kept ready (text and shapes at once, files when loaded) ----------
const cache = new Map();          // key -> geo | { error }
const pending = new Map();        // key -> Promise
const fontsTried = new Set();
const readyFns = new Set();
let projectOf = () => null;
export function use3dProject(fn) { projectOf = fn; }
export function on3dReady(fn) { readyFns.add(fn); }
const ready = () => { for (const fn of readyFns) { try { fn(); } catch (e) { console.error(e); } } };

function put(key, v) {
  cache.set(key, v);
  if (cache.size > 60) for (const k of cache.keys()) { if (cache.size <= 50) break; if (!pending.has(k)) cache.delete(k); }
  return v;
}
function got(key) { const v = cache.get(key); if (v !== undefined) { cache.delete(key); cache.set(key, v); } return v; }
const isRtl = (s) => /[\u0590-\u08FF\uFB1D-\uFEFC]/.test(s || "");
const mediaOf = (id) => projectOf()?.media?.[id] || null;
const mediaUrl = (m) => `/api/media/${projectOf()?.id}/${m.id}`;

function keyOf(o) {
  if (o.kind === "text") return `t|${o.font}|${o.text}|${o.text2}|${o.depth}|${o.bevel}`;
  if (o.kind === "model") { const m = mediaOf(o.media); return m ? `m|${m.key}` : null; }
  if (o.kind === "picture") { const m = mediaOf(o.media); return m ? `p|${m.key}|${o.depth}|${o.bevel}` : null; }
  return `s|${o.shape}|${o.depth}|${o.bevel}`;
}

// the rounded edge, as a part of the height (0..100 % -> 0..0.12)
const bevelOf = (o) => Math.max(0, Math.min(100, o.bevel ?? 30)) * 0.0012;

function textLines(o) {
  const lines = [{ text: o.text || " ", scale: 1 }];
  if (o.text2) lines.push({ text: o.text2, scale: 0.55 });
  return lines;
}

// The shape of a 3D clip now, or null while it is still loading. Starts loading what is missing.
export function geoFor(o) {
  const key = keyOf(o);
  if (!key) return null;
  const have = got(key);
  if (have !== undefined) return have;
  if (pending.has(key)) return null;
  if (o.kind === "text") {
    const font = (FONTS3D[o.font] || FONTS3D.sans)[1];
    const probe = font.replace("{s}", "40");
    const sample = (o.text || "") + (o.text2 || "") || "A";
    if (document.fonts && !fontsTried.has(probe + sample) && !document.fonts.check(probe, sample)) {
      pending.set(key, document.fonts.load(probe, sample).catch(() => null).finally(() => { fontsTried.add(probe + sample); pending.delete(key); ready(); }));
      return null;
    }
    const mask = textMask(textLines(o), font, o.font === "uyghur" || isRtl(o.text) || isRtl(o.text2));
    return put(key, (mask && extrude(mask, { depth: o.depth / 100, bevel: bevelOf(o) })) || { error: "empty" });
  }
  if (o.kind === "shape") return put(key, shapeGeo(o.shape, o.depth / 100, bevelOf(o)));
  const m = mediaOf(o.media);
  const job = (o.kind === "model"
    ? loadModel(mediaUrl(m), m.name, async (rel) => {
      const r = await fetch(`${mediaUrl(m)}/rel?path=${encodeURIComponent(rel)}`);
      if (!r.ok) throw new Error("Missing file next to the model: " + rel);
      return r.arrayBuffer();
    })
    : fetch(mediaUrl(m)).then((r) => { if (!r.ok) throw new Error("Cannot read the picture"); return r.blob(); })
      .then((b) => createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" }))
      .then((img) => extrude(pictureMask(img), { depth: o.depth / 100, bevel: bevelOf(o) }) || { error: "empty" }))
    .then((geo) => put(key, geo), (e) => { console.warn("3D:", e); return put(key, { error: e.message === "COMPRESSED" ? "compressed" : e.message || "error" }); })
    .finally(() => { pending.delete(key); ready(); });
  pending.set(key, job);
  return null;
}

// Waits until the shapes of these 3D options are ready. Throws when a file cannot be used.
export async function ensureGeo(o) {
  for (let i = 0; i < 4; i++) {
    if (!keyOf(o)) return null;
    const g = geoFor(o);
    if (g) { if (g.error && o.kind !== "text") throw new Error(g.error); return g; }
    const key = keyOf(o);
    if (!key) return null;
    await pending.get(key);
  }
  return geoFor(o);
}
export function geoError(o) { const k = keyOf(o); const g = k ? cache.get(k) : null; return g?.error || null; }

// Before an export: every 3D clip's shape loaded.
export async function prepare3d(project) {
  for (const c of overlayClips(project)) if (c.type === "3d") await ensureGeo(o3Of(c));
}

// ---------- drawing ----------
const D2R = Math.PI / 180;
const BASE_DEPTH = 6;
const easeOut = (u) => 1 - Math.pow(1 - u, 3);
const easeBack = (u) => { const c = 1.6; return 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2); };

// The in and out animation at lt seconds into a clip of length dur.
export function animAt(o, lt, dur) {
  const D = Math.max(0.05, Math.min(o.animDur || 0.8, dur / 2));
  const r = { s: 1, a: 1, x: 0, y: 0, z: 0, ry: 0 };
  const apply = (kind, u) => {
    u = Math.max(0, Math.min(1, u));
    const e = easeOut(u), fadeIn = Math.min(1, u * 2.5);
    if (kind === "fade") r.a *= u * u * (3 - 2 * u);
    else if (kind === "grow") { r.s *= Math.max(0.001, easeBack(u)); r.a *= fadeIn; }
    else if (kind === "spin") { r.ry -= (1 - e) * 360; r.s *= 0.25 + 0.75 * e; r.a *= fadeIn; }
    else if (kind === "flyBack") { r.z -= (1 - e) * 60; r.a *= fadeIn; }
    else if (kind === "flyFront") { r.z += (1 - e) * 5.4; r.a *= fadeIn; }
    else if (kind === "left") { r.x -= (1 - e) * 75; r.a *= fadeIn; }
    else if (kind === "right") { r.x += (1 - e) * 75; r.a *= fadeIn; }
    else if (kind === "up") { r.y += (1 - e) * 70; r.a *= fadeIn; }
    else if (kind === "down") { r.y -= (1 - e) * 70; r.a *= fadeIn; }
  };
  if (o.animIn && o.animIn !== "none" && lt < D) apply(o.animIn, lt / D);
  if (o.animOut && o.animOut !== "none" && dur - lt < D) apply(o.animOut, (dur - lt) / D);
  return r;
}

// Where a 3D clip is at timeline time tl (the keyed values, without the in/out animation).
export function place3dAt(c, tl) {
  const v = (k) => valueAt(c, k, tl);
  return { px: v("o3x"), py: v("o3y"), pz: v("o3z"), rx: v("o3rx"), ry: v("o3ry"), rz: v("o3rz"), scale: v("o3s") };
}

export function scene3d(o, geo, tr, aspect) {
  const fovY = 2 * Math.atan(12 / Math.max(8, o.lens || 50));
  const tanH = Math.tan(fovY / 2);
  const d = Math.max(0.25, BASE_DEPTH - tr.pz);
  const cam = [((tr.px / 100) * 2 - 1) * tanH * aspect * d, (1 - (tr.py / 100) * 2) * tanH * d, -d];
  const tilt = (o.tilt || 0) * D2R;
  const view = M4.rotX(tilt);
  const wp = M4.point(M4.rotX(-tilt), cam);
  const b = geo.bbox, ext = [0, 1, 2].map((i) => b.max[i] - b.min[i]), mid = [0, 1, 2].map((i) => (b.max[i] + b.min[i]) / 2);
  const unit = geo.fit === "font" ? 0.62 : 1.1 / Math.max(1e-6, ...ext);
  const s = (unit * tr.scale) / 100;
  const rot = M4.mul(M4.rotZ(tr.rz * D2R), M4.mul(M4.rotY(tr.ry * D2R), M4.rotX(tr.rx * D2R)));
  const model = M4.mul(M4.trans(wp[0], wp[1], wp[2]), M4.mul(rot, M4.mul(M4.scale(s), M4.trans(-mid[0], -mid[1], -mid[2]))));
  const az = (o.az || 0) * D2R, el = Math.max(2, Math.min(90, o.el ?? 40)) * D2R;
  const L = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  const lc = linColor(o.lightColor || "#ffffff");
  const face = { color: linColor(o.color), metal: (o.metal ?? 0) / 100, rough: (o.rough ?? 50) / 100 };
  const side = o.side ? { ...face, color: linColor(o.side) } : face;
  const scene = {
    items: [{ geo, model, own: o.own !== false, face, side }],
    fovY, view,
    light: { dir: L, color: lc.map((x) => x * 1.6 * ((o.power ?? 100) / 100)) },
    fill: lc.map((x) => (0.55 + 0.45 * x) * ((o.fill ?? 60) / 100)),
    shadow: null,
  };
  if (o.shadow) {
    const radius = (Math.hypot(...ext) / 2) * s;
    const sBase = (unit * (tr.baseScale ?? tr.scale)) / 100;
    const floorY = wp[1] - (ext[1] / 2) * sBase - ((o.gap || 0) / 100) * ext[1] * sBase;
    scene.shadow = {
      dark: (o.dark ?? 55) / 100, soft: o.soft ?? 40, floorY, center: wp, radius: Math.max(radius, 1e-3),
      foot: Math.max(ext[0], ext[2]) * s * 0.5 || radius, contact: ((o.dark ?? 55) / 100) * 0.45 * Math.max(0, 1 - (o.gap || 0) / 40),
    };
  }
  return scene;
}

// Draws a 3D clip on a 2D canvas (the overlay picture) at lt seconds into the clip.
export function draw3d(ctx, W, H, c, lt) {
  const r = renderer3d();
  if (!r) return;
  const o = o3Of(c);
  const geo = geoFor(o);
  if (!geo || geo.error) return;
  const tl = c.start + lt;
  const an = animAt(o, lt, c.dur);
  const alpha = (valueAt(c, "opacity", tl) / 100) * an.a;
  if (alpha <= 0.002) return;
  const p = place3dAt(c, tl);
  const tr = { ...p, px: p.px + an.x, py: p.py + an.y, pz: p.pz + an.z, ry: p.ry + (o.spin || 0) * lt + an.ry, scale: p.scale * an.s, baseScale: p.scale };
  const cv = r.render(scene3d(o, geo, tr, W / H), W, H);
  ctx.save();
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.drawImage(cv, 0, 0, W, H);
  ctx.restore();
}
OVERLAY_DRAW["3d"] = draw3d;

// A still of 3D options on a canvas (templates, model thumbnails). False while it is still loading.
export function draw3dThumb(cv, o3, { bg = "#0b0b0b", turn = 0 } = {}) {
  const r = renderer3d(), g = cv.getContext("2d");
  g.fillStyle = bg; g.fillRect(0, 0, cv.width, cv.height);
  if (!r) return true;
  const o = { ...O3_DEFAULT, ...o3 };
  const geo = geoFor(o);
  if (!geo) return false;
  if (geo.error) return true;
  const tr = { px: 50, py: 50, pz: 0, rx: o.rx || 0, ry: (o.ry || 0) + turn, rz: o.rz || 0, scale: (o.scale || 100) * (o.kind === "text" ? 1.25 : 1.35) };
  g.drawImage(r.render(scene3d(o, geo, tr, cv.width / cv.height), cv.width, cv.height), 0, 0);
  return true;
}

// A picture of a model file for the Project panel.
const thumbs = new Map();
export function modelThumb(m) {
  if (thumbs.has(m.key)) return thumbs.get(m.key);
  const o = { kind: "model", media: m.id, own: true, rx: 12, ry: -28, animIn: "none", animOut: "none" };
  const job = ensureGeo(o).then(() => {
    const cv = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
    draw3dThumb(cv, o, { bg: "#1b1b1b" });
    return cv.toDataURL("image/jpeg", 0.85);
  }).catch(() => null);
  thumbs.set(m.key, job);
  return job;
}

// Words for the timeline and panels.
export function label3d(c, project, t) {
  const o = o3Of(c);
  if (o.kind === "text") return [o.text, o.text2].filter(Boolean).join(" · ") || t("text3d");
  if (o.kind === "shape") return t("sh_" + o.shape);
  return project?.media?.[o.media]?.name || t(o.kind === "model" ? "model3d" : "picture3d");
}
