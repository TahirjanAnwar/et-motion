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
