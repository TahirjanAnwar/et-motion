// Keyframes, shared by the page (preview, Effect Controls, timeline) and the server (export).
// clip.keys = { prop: [{t, v, e}] }, sorted by t.
//   t: the clip's SOURCE time in seconds (clip.in + offset × speed), so keys stay on the picture when
//      the clip is trimmed, split, moved or slowed down.
//   e: how the value leaves and reaches this key: "linear", "ease" (in and out), "easeIn" (slows down
//      into this key), "easeOut" (starts slowly from this key) or "hold" (jumps at the next key).
// Without keys a property keeps its plain value (clip.motion, clip.opacity, clip.vol).

export const KEY_PROPS = {
  x: { get: (c) => c.motion?.x || 0, set: (c, v) => { c.motion = { ...(c.motion || {}), x: v }; } },
  y: { get: (c) => c.motion?.y || 0, set: (c, v) => { c.motion = { ...(c.motion || {}), y: v }; } },
  scale: { get: (c) => c.motion?.scale ?? 100, set: (c, v) => { c.motion = { ...(c.motion || {}), scale: v }; } },
  rot: { get: (c) => c.motion?.rot || 0, set: (c, v) => { c.motion = { ...(c.motion || {}), rot: v }; } },
  opacity: { get: (c) => c.opacity ?? 100, set: (c, v) => { c.opacity = v; } },
  vol: { get: (c) => c.vol || 0, set: (c, v) => { c.vol = v; } },
};
export const EASES = ["linear", "ease", "easeIn", "easeOut", "hold"];

export const srcTimeOf = (clip, tl) => (clip.in || 0) + (tl - clip.start) * (clip.speed || 1);
export const tlTimeOf = (clip, st) => clip.start + (st - (clip.in || 0)) / (clip.speed || 1);

export function keysOf(clip, prop) { const k = clip?.keys?.[prop]; return k && k.length ? k : null; }
export function hasKeys(clip, props = Object.keys(KEY_PROPS)) { return props.some((p) => keysOf(clip, p)); }

const slowOut = (e) => e === "ease" || e === "easeOut";
const slowIn = (e) => e === "ease" || e === "easeIn";

// Hermite curve from 0 to 1: slope 0 at an eased end, 1 at a linear end.
export function curve(u, m0, m1) {
  return u * u * u * (m0 + m1 - 2) + u * u * (3 - 2 * m0 - m1) + u * m0;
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
  const u = (st - a.t) / (b.t - a.t);
  return a.v + (b.v - a.v) * curve(u, slowOut(a.e) ? 0 : 1, slowIn(b.e) ? 0 : 1);
}

// Value of a property at timeline time tl.
export function valueAt(clip, prop, tl) {
  const k = keysOf(clip, prop);
  return k ? valueOfKeys(k, srcTimeOf(clip, tl)) : KEY_PROPS[prop].get(clip);
}

export function motionAt(clip, tl) {
  return { x: valueAt(clip, "x", tl), y: valueAt(clip, "y", tl), scale: valueAt(clip, "scale", tl), rot: valueAt(clip, "rot", tl) };
}
export const opacityAt = (clip, tl) => valueAt(clip, "opacity", tl);
export const volAt = (clip, tl) => valueAt(clip, "vol", tl);
export const motionKeyed = (clip) => hasKeys(clip, ["x", "y", "scale", "rot"]);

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
    KEY_PROPS[prop].set(clip, v);
  } else setKey(clip, prop, tl, KEY_PROPS[prop].get(clip), fps);
}

// Sets a property at timeline time tl: a key when it has keys, else the plain value.
export function setValue(clip, prop, tl, v, fps) {
  if (keysOf(clip, prop)) setKey(clip, prop, tl, v, fps);
  else KEY_PROPS[prop].set(clip, v);
}

// Timeline times of all keys of a clip (for the timeline and "next/previous key").
export function keyTimes(clip, props = Object.keys(KEY_PROPS)) {
  const out = [];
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
    if (a.e === "hold" || b.t <= a.t || a.v === b.v) body = num(a.v);
    else {
      const m0 = slowOut(a.e) ? 0 : 1, m1 = slowIn(b.e) ? 0 : 1;
      const u = `clip((${st}-${num(a.t)})/${num(b.t - a.t)},0,1)`;
      const c3 = m0 + m1 - 2, c2 = 3 - 2 * m0 - m1;
      const terms = [];
      if (c3) terms.push(`${num(c3)}*pow(${u},3)`);
      if (c2) terms.push(`${num(c2)}*pow(${u},2)`);
      if (m0) terms.push(u);
      body = `(${num(a.v)}+${num(b.v - a.v)}*(${terms.join("+") || "0"}))`;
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
  return k ? keysExpr(k, st) : num(KEY_PROPS[prop].get(clip));
}
