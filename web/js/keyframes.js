// Keyframes, shared by the page (preview, Effect Controls, timeline) and the server (export).
// clip.keys = { prop: [{t, v, e}] }, sorted by t.
//   t: the clip's SOURCE time in seconds (clip.in + offset × speed), so keys stay on the picture when
//      the clip is trimmed, split, moved or slowed down.
//   e: how the value leaves and reaches this key: "linear", "hold" (jumps at the next key), "auto"
//      (auto bezier: smooth through the keys around it), "bezier" (its own slopes: si reaching it,
//      so leaving it, in value per source second; the handles of the value graph, moved one by
//      one), "cont" (continuous bezier: the same, its two handles in one line), "easeIn" (slows
//      down into this key), "easeOut" (starts slowly from this key) or "ease" (both, older projects).
// Without keys a property keeps its plain value (clip.motion, clip.opacity, clip.vol).
// Video effect settings can have keys too: prop "fx:<effect id>:<setting>" (clip.fx[i].p[setting]).
// Speed can have keys (prop "speed", in %): a speed ramp (Time Remapping). The speed is a value of the
// SOURCE time like every key, so timeline time ↔ source time comes from the clip's time map (timeMap).

import { fxParams } from "./effects.js";

export const KEY_PROPS = {
  x: { get: (c) => c.motion?.x || 0, set: (c, v) => { c.motion = { ...(c.motion || {}), x: v }; } },
  y: { get: (c) => c.motion?.y || 0, set: (c, v) => { c.motion = { ...(c.motion || {}), y: v }; } },
  scale: { get: (c) => c.motion?.scale ?? 100, set: (c, v) => { c.motion = { ...(c.motion || {}), scale: v }; } },
  rot: { get: (c) => c.motion?.rot || 0, set: (c, v) => { c.motion = { ...(c.motion || {}), rot: v }; } },
  // Motion like the big editors: anchor point (pixels from the centre), scale width (when Uniform Scale
  // is off, c.motion.uni = false), crop left / top / right / bottom (% of the picture)
  ax: mprop("ax", 0), ay: mprop("ay", 0), sw: mprop("sw", 100),
  cl: mprop("cl", 0), ct: mprop("ct", 0), cr: mprop("cr", 0), cb: mprop("cb", 0),
  opacity: { get: (c) => c.opacity ?? 100, set: (c, v) => { c.opacity = v; } },
  speed: { get: (c) => Math.round((c.speed || 1) * 10000) / 100, set: (c, v) => { c.speed = Math.max(0.01, v / 100); } },
  vol: { get: (c) => c.vol || 0, set: (c, v) => { c.vol = v; } },
  // 3D clips (c.o3): place on the picture (%), nearer (+) / farther, turn (degrees), size (%)
  o3x: o3prop("px", 50), o3y: o3prop("py", 50), o3z: o3prop("pz", 0),
  o3rx: o3prop("rx", 0), o3ry: o3prop("ry", 0), o3rz: o3prop("rz", 0), o3s: o3prop("scale", 100),
  // shape clips (c.sh): centre (%), size (% of width / height), turn (degrees)
  shx: shprop("cx", 50), shy: shprop("cy", 50), shw: shprop("w", 30), shh: shprop("h", 30), shr: shprop("rot", 0),
};
function mprop(k, def) { return { get: (c) => c.motion?.[k] ?? def, set: (c, v) => { c.motion = { ...(c.motion || {}), [k]: v }; } }; }
function shprop(k, def) { return { get: (c) => c.sh?.[k] ?? def, set: (c, v) => { c.sh = { ...(c.sh || {}), [k]: v }; } }; }
function o3prop(k, def) { return { get: (c) => c.o3?.[k] ?? def, set: (c, v) => { c.o3 = { ...(c.o3 || {}), [k]: v }; } }; }
function fxProp(prop) {
  const [, id, k] = prop.split(":");
  const find = (c) => (c.fx || []).find((e) => e.id === id);
  return { get: (c) => { const e = find(c); return e ? fxParams(e)[k] ?? 0 : 0; }, set: (c, v) => { const e = find(c); if (e) e.p = { ...(e.p || {}), [k]: v }; } };
}
// Opacity masks (masks.js): "mask:<id>:path" (the point list, field pts), ":feather", ":opacity", ":exp".
function maskProp(prop) {
  const [, id, k0] = prop.split(":"), k = k0 === "path" ? "pts" : k0;
  const DEF = { pts: null, feather: 10, opacity: 100, exp: 0 };
  const find = (c) => (c.masks || []).find((m) => m.id === id);
  return { get: (c) => find(c)?.[k] ?? DEF[k], set: (c, v) => { if (find(c)) c.masks = c.masks.map((m) => (m.id === id ? { ...m, [k]: v } : m)); } };
}
// get / set of the plain value of a property (also an effect's setting or a mask's).
export const propDef = (prop) => KEY_PROPS[prop] || (prop.startsWith("fx:") ? fxProp(prop) : prop.startsWith("mask:") ? maskProp(prop) : { get: () => 0, set: () => {} });
// The key types of the right-click menu, in its order ("ease" stays for older projects).
export const EASES = ["linear", "bezier", "auto", "cont", "hold", "easeIn", "easeOut"];
export const isBezier = (e) => e === "bezier" || e === "cont";

// Timeline time ↔ source time. With speed keys: from the clip's time map; else a straight line.
export function srcTimeOf(clip, tl) {
  if (!clip?.keys?.speed?.length) return (clip.in || 0) + (tl - clip.start) * (clip.speed || 1);
  const m = timeMap(clip), u = tl - clip.start, x = (u - m.u0) / m.dt, n = m.S.length - 1;
  if (x <= 0) return m.S[0] + (u - m.u0) * m.v0;
  if (x >= n) return m.S[n] + (u - m.u0 - n * m.dt) * m.v1;
  const i = Math.floor(x);
  return m.S[i] + (m.S[i + 1] - m.S[i]) * (x - i);
}
export function tlTimeOf(clip, st) {
  if (!clip?.keys?.speed?.length) return clip.start + (st - (clip.in || 0)) / (clip.speed || 1);
  const m = timeMap(clip), S = m.S, n = S.length - 1;
  if (st <= S[0]) return clip.start + m.u0 + (st - S[0]) / m.v0;
  if (st >= S[n]) return clip.start + m.u0 + n * m.dt + (st - S[n]) / m.v1;
  let lo = 0, hi = n;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (S[mid] <= st) lo = mid; else hi = mid; }
  return clip.start + m.u0 + (lo + (st - S[lo]) / Math.max(1e-9, S[hi] - S[lo])) * m.dt;
}
export const speedKeyed = (clip) => !!clip?.keys?.speed?.length;
// The speed (1 = 100%) at timeline time tl.
export function speedAt(clip, tl) {
  if (!speedKeyed(clip)) return clip?.speed || 1;
  return speedOfKeys(clip.keys.speed, srcTimeOf(clip, tl));
}
// The source time where the clip ends (its last frame's end).
export const srcEndOf = (clip) => srcTimeOf(clip, clip.start + clip.dur);
// Plays at its own speed: no speed change and no speed keys (its sound can play).
export const realSpeed = (clip) => !speedKeyed(clip) && (clip?.speed || 1) === 1;
const speedOfKeys = (keys, s) => Math.max(0.01, valueOfKeys(keys, s) / 100);
// The clip's time map: source time S[i] at timeline offset u0 + i·dt (from 1 s before the clip to 1 s
// after it), made by stepping ds/du = speed(s) (midpoint steps). Kept for the last few clips.
const MAPS = new Map(), MAP_DT = 1 / 240;
function timeMap(clip) {
  const ks = clip.keys.speed, in0 = clip.in || 0, dur = Math.max(0, clip.dur || 0);
  const sig = in0 + "|" + dur + "|" + JSON.stringify(ks);
  let m = MAPS.get(sig);
  if (m) return m;
  const dt = MAP_DT, back = Math.ceil(1 / dt), fwd = Math.ceil((dur + 1) / dt);
  const S = new Float64Array(back + fwd + 1), v = (x) => speedOfKeys(ks, x);
  S[back] = in0;
  for (let i = back; i < back + fwd; i++) { const a = v(S[i]); S[i + 1] = S[i] + dt * v(S[i] + (dt * a) / 2); }
  for (let i = back; i > 0; i--) { const a = v(S[i]); S[i - 1] = S[i] - dt * v(S[i] - (dt * a) / 2); }
  m = { S, dt, u0: -back * dt, v0: v(S[0]), v1: v(S[S.length - 1]) };
  if (MAPS.size > 48) MAPS.delete(MAPS.keys().next().value);
  MAPS.set(sig, m);
  return m;
}

export function keysOf(clip, prop) { const k = clip?.keys?.[prop]; return k && k.length ? k : null; }
export function hasKeys(clip, props = null) { return (props || Object.keys(clip?.keys || {})).some((p) => keysOf(clip, p)); }

const slowOut = (e) => e === "ease" || e === "easeOut";
const slowIn = (e) => e === "ease" || e === "easeIn";

// The slopes (value per source second) leaving key a and reaching key b: 0 at an eased end, the
// straight line's slope at a linear end, the key's own slope at a bezier key, the smooth slope at an
// auto bezier key (keys and i, the index of a, are needed for that one).
export function segSlopes(a, b, keys = null, i = -1) {
  const dt = b.t - a.t, lin = dt > 0 ? (b.v - a.v) / dt : 0;
  const auto = (j, k) => (keys && j >= 0 ? smoothSlope(keys, j) : k.e === "auto" ? 0 : lin);
  const s0 = isBezier(a.e) ? a.so ?? 0 : a.e === "auto" ? auto(i, a) : slowOut(a.e) ? 0 : lin;
  const s1 = isBezier(b.e) ? b.si ?? 0 : b.e === "auto" ? auto(i < 0 ? -1 : i + 1, b) : slowIn(b.e) ? 0 : lin;
  return [s0, s1];
}
// The cubic of the segment a→b in u = 0..1: v = a.v + c1·u + c2·u² + c3·u³ (Hermite).
export function segCoefs(a, b, keys = null, i = -1) {
  const dt = b.t - a.t, dv = b.v - a.v, [s0, s1] = segSlopes(a, b, keys, i);
  return [dt * s0, 3 * dv - dt * (2 * s0 + s1), -2 * dv + dt * (s0 + s1)];
}
// The smooth slope through key i (for a key that becomes bezier).
export function smoothSlope(keys, i) {
  const a = keys[Math.max(0, i - 1)], b = keys[Math.min(keys.length - 1, i + 1)];
  if (keys.length < 2 || b.t <= a.t) return 0;
  if (i === 0 || i === keys.length - 1) return 0;
  return (b.v - a.v) / (b.t - a.t);
}

// Value of a list of keys at source time st.
export function valueOfKeys(keys, st) {
  if (st <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (st >= last.t) return last.v;
  let i = 0;
  while (i < keys.length - 2 && st >= keys[i + 1].t) i++;
  const a = keys[i], b = keys[i + 1];
  if (a.e === "hold" || b.t <= a.t) return a.v;
  if (Array.isArray(a.v)) return pathBetween(a, b, (st - a.t) / (b.t - a.t));
  const u = (st - a.t) / (b.t - a.t), [c1, c2, c3] = segCoefs(a, b, keys, i);
  return a.v + u * (c1 + u * (c2 + u * c3));
}

// A mask path between two keys (lists of points [x, y, ix, iy, ox, oy]): point by point, eased like
// the keys say (the same number of points; otherwise the first list until the second key).
function pathBetween(a, b, u) {
  if (!Array.isArray(b.v) || a.v.length !== b.v.length) return a.v;
  const s0 = slowOut(a.e) ? 0 : 1, s1 = slowIn(b.e) ? 0 : 1;
  const w = s0 * (u * u * u - 2 * u * u + u) + (-2 * u * u * u + 3 * u * u) + s1 * (u * u * u - u * u);
  return a.v.map((p, i) => p.map((x, j) => x + ((b.v[i][j] ?? x) - x) * w));
}

// Value of a property at timeline time tl.
export function valueAt(clip, prop, tl) {
  const k = keysOf(clip, prop);
  return k ? valueOfKeys(k, srcTimeOf(clip, tl)) : propDef(prop).get(clip);
}

// Motion at timeline time tl: position, scale (height; sx = width), rotation, anchor point.
export function motionAt(clip, tl) {
  const scale = valueAt(clip, "scale", tl);
  return { x: valueAt(clip, "x", tl), y: valueAt(clip, "y", tl), scale, rot: valueAt(clip, "rot", tl),
    sx: clip?.motion?.uni === false ? valueAt(clip, "sw", tl) : scale, ax: valueAt(clip, "ax", tl), ay: valueAt(clip, "ay", tl) };
}
// Crop at tl, as parts of the picture (0..1): {l, t, r, b}
export function cropAt(clip, tl) {
  const v = (p) => Math.max(0, Math.min(100, valueAt(clip, p, tl))) / 100;
  return { l: v("cl"), t: v("ct"), r: v("cr"), b: v("cb") };
}
export const CROP_PROPS = ["cl", "ct", "cr", "cb"];
export const opacityAt = (clip, tl) => valueAt(clip, "opacity", tl);
export const volAt = (clip, tl) => valueAt(clip, "vol", tl);
export const motionKeyed = (clip) => hasKeys(clip, ["x", "y", "scale", "rot", "ax", "ay"]) || (clip?.motion?.uni === false && hasKeys(clip, ["sw"]));

// Effects with keys: the clip with its effects' settings at timeline time tl (the same clip when
// none has keys), for the preview and for the export's pieces.
const frozen = (p) => p.startsWith("fx:") || CROP_PROPS.includes(p);
export const fxKeyed = (clip) => !!clip?.keys && Object.keys(clip.keys).some((p) => frozen(p) && clip.keys[p]?.length);
export function fxAt(clip, tl) {
  if (!fxKeyed(clip)) return clip;
  const st = srcTimeOf(clip, tl);
  // keyed crop: its value now (the export draws it still in each piece)
  let motion = clip.motion;
  for (const p of CROP_PROPS) if (clip.keys[p]?.length) motion = { ...(motion || {}), [p]: Math.round(valueOfKeys(clip.keys[p], st) * 1000) / 1000 };
  const fx = (clip.fx || []).map((e) => {
    let p = null;
    for (const [prop, ks] of Object.entries(clip.keys)) {
      if (!ks?.length || !prop.startsWith("fx:" + e.id + ":")) continue;
      (p ||= { ...(e.p || {}) })[prop.slice(4 + e.id.length)] = Math.round(valueOfKeys(ks, st) * 1000) / 1000;
    }
    return p ? { ...e, p } : e;
  });
  const keys = Object.fromEntries(Object.entries(clip.keys).filter(([p]) => !frozen(p)));
  const out = { ...clip, fx, motion };
  if (!motion) delete out.motion;
  if (Object.keys(keys).length) out.keys = keys; else delete out.keys;
  return out;
}
// Motion, Opacity or Color switched off with the "fx" badge in Effect Controls (clip.off = {motion, opacity, color}):
// the clip as it plays, with those at their defaults (its settings stay, to switch them on again).
export function liveParts(clip) {
  const off = clip?.off;
  if (!off?.motion && !off?.opacity && !off?.color) return clip;
  const out = { ...clip }, drop = [];
  if (off.motion) { delete out.motion; out.push = false; delete out.mblur; drop.push("x", "y", "scale", "rot", "ax", "ay", "sw", "cl", "ct", "cr", "cb"); }
  if (off.opacity) {
    delete out.opacity; delete out.blend; drop.push("opacity");
    for (const m of out.masks || []) drop.push(...["path", "feather", "opacity", "exp"].map((k) => `mask:${m.id}:${k}`));
    delete out.masks;                                        // the masks are part of Opacity
  }
  if (off.color) { delete out.grade; delete out.cnodes; }      // the Color page's work on the clip
  if (out.keys) {
    out.keys = { ...out.keys };
    for (const p of drop) delete out.keys[p];
    if (!Object.keys(out.keys).length) delete out.keys;
  }
  return out;
}

// The keys of one effect (props "fx:<id>:..."), e.g. to drop them with the effect.
export const fxKeyProps = (clip, id) => Object.keys(clip?.keys || {}).filter((p) => p.startsWith("fx:" + id + ":"));

// The key at source time st (within half a frame), or -1.
export function keyIndex(keys, st, fps) {
  return (keys || []).findIndex((k) => Math.abs(k.t - st) < 0.5 / fps);
}

// Adds or updates the key of `prop` at timeline time tl (on the frame grid of the clip's source time).
export function setKey(clip, prop, tl, v, fps) {
  clip.keys = clip.keys || {};
  const list = clip.keys[prop] || (clip.keys[prop] = []);
  tl = Math.round(tl * fps) / fps;                       // keys sit on whole frames
  const st = Math.round(srcTimeOf(clip, tl) * fps * 1000) / (fps * 1000);
  const i = keyIndex(list, st, fps);
  if (i >= 0) list[i].v = v;
  else { list.push({ t: st, v, e: list.length ? list[list.length - 1].e : "linear" }); list.sort((a, b) => a.t - b.t); }
}

export function removeKeyAt(clip, prop, tl, fps) {
  const list = clip.keys?.[prop];
  if (!list) return;
  const i = keyIndex(list, srcTimeOf(clip, tl), fps);
  if (i >= 0) list.splice(i, 1);
  if (!list.length) delete clip.keys[prop];
  if (clip.keys && !Object.keys(clip.keys).length) delete clip.keys;
}

// Turns keys on (one key with the value now) or off (the plain value becomes the value now).
export function toggleKeys(clip, prop, tl, fps) {
  if (keysOf(clip, prop)) {
    const v = valueAt(clip, prop, tl);
    delete clip.keys[prop];
    if (!Object.keys(clip.keys).length) delete clip.keys;
    propDef(prop).set(clip, v);
  } else setKey(clip, prop, tl, propDef(prop).get(clip), fps);
}

// Sets a property at timeline time tl: a key when it has keys, else the plain value.
export function setValue(clip, prop, tl, v, fps) {
  if (keysOf(clip, prop)) setKey(clip, prop, tl, v, fps);
  else propDef(prop).set(clip, v);
}

// Timeline times of all keys of a clip (for the timeline and "next/previous key").
export function keyTimes(clip, props = null) {
  const out = [];
  props ||= Object.keys(clip?.keys || {});
  for (const p of props) for (const k of keysOf(clip, p) || []) out.push(tlTimeOf(clip, k.t));
  return [...new Set(out.map((x) => Math.round(x * 1000) / 1000))].sort((a, b) => a - b);
}

// ---------- FFmpeg expressions ----------
const num = (v) => (Math.abs(v) < 1e-9 ? "0" : String(Math.round(v * 1e6) / 1e6));

// An FFmpeg expression of the key curve, where `st` is an expression of the source time.
export function keysExpr(keys, st) {
  if (keys.length === 1) return num(keys[0].v);
  const pieces = [];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    let body;
    const [c1, c2, c3] = b.t > a.t ? segCoefs(a, b, keys, i) : [0, 0, 0];
    if (a.e === "hold" || b.t <= a.t || (Math.abs(c1) < 1e-9 && Math.abs(c2) < 1e-9 && Math.abs(c3) < 1e-9)) body = num(a.v);
    else {
      const u = `clip((${st}-${num(a.t)})/${num(b.t - a.t)},0,1)`;
      const terms = [];
      if (Math.abs(c3) > 1e-9) terms.push(`${num(c3)}*pow(${u},3)`);
      if (Math.abs(c2) > 1e-9) terms.push(`${num(c2)}*pow(${u},2)`);
      if (Math.abs(c1) > 1e-9) terms.push(`${num(c1)}*${u}`);
      body = `(${num(a.v)}+${terms.join("+")})`;
    }
    pieces.push([b.t, body]);
  }
  let expr = num(keys[keys.length - 1].v);
  for (let i = pieces.length - 1; i >= 0; i--) expr = `if(lt(${st},${num(pieces[i][0])}),${pieces[i][1]},${expr})`;
  return `if(lt(${st},${num(keys[0].t)}),${num(keys[0].v)},${expr})`;
}

// Expression of a property (keys or plain value) for FFmpeg.
export function propExpr(clip, prop, st) {
  const k = keysOf(clip, prop);
  return k ? keysExpr(k, st) : num(propDef(prop).get(clip));
}
