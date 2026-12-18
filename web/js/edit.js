// Timeline model helpers shared by the page and the server (no browser code here):
// transitions at cuts, track mixer levels, and editing operations (insert, lift, extract, ripple).
import { srcTimeOf } from "./keyframes.js";
const EPS = 1e-6;

// A transition belongs to the incoming clip (clip.trans = {type, dur}) and sits centred on its cut,
// when the clip before it ends exactly there. Returns windows on the frame grid.
export function transitionWindows(clips, fps) {
  const out = [];
  const list = clips.slice().sort((a, b) => a.start - b.start);
  for (let i = 1; i < list.length; i++) {
    const b = list[i], a = list[i - 1];
    if (!b.trans?.type) continue;
    const cut = Math.round(b.start * fps), aEnd = Math.round((a.start + a.dur) * fps);
    if (Math.abs(aEnd - cut) > 0) continue;
    const aF = Math.round(a.dur * fps), bF = Math.round(b.dur * fps);
    let T = Math.round((b.trans.dur || 1) * fps);
    T = Math.max(2, Math.min(T, (aF - 1) * 2, (bF - 1) * 2));
    if (T < 2) continue;
    const f0 = cut - Math.floor(T / 2), f1 = f0 + T;
    out.push({ a, b, f0, f1, t0: f0 / fps, t1: f1 / fps, type: b.trans.type, selId: "tr:" + b.id });
  }
  return out;
}

// One-sided transitions: a clip that starts with nothing right before it fades in from nothing
// (clip.trans), a clip that ends with no transition into the next clip fades out to nothing
// (clip.transOut). They lie inside the clip. On V1 "nothing" is black; on the upper tracks it is
// what is below.
export function edgeWindows(clips, fps) {
  const out = [];
  const list = clips.slice().sort((a, b) => a.start - b.start);
  list.forEach((c, i) => {
    const f0 = Math.round(c.start * fps), f1 = Math.round((c.start + c.dur) * fps), F = f1 - f0;
    const prev = list[i - 1], next = list[i + 1];
    const touchPrev = prev && Math.round((prev.start + prev.dur) * fps) === f0;
    const touchNext = next && Math.round(next.start * fps) === f1;
    let a = c.trans?.type && !touchPrev ? Math.round((c.trans.dur || 1) * fps) : 0;
    let b = c.transOut?.type && !(touchNext && next.trans?.type) ? Math.round((c.transOut.dur || 1) * fps) : 0;
    if (a + b > F) { const k = F / (a + b); a = Math.floor(a * k); b = Math.floor(b * k); }
    if (a >= 2) out.push({ clip: c, side: "in", f0, f1: f0 + a, t0: f0 / fps, t1: (f0 + a) / fps, type: c.trans.type, selId: "tr:" + c.id });
    if (b >= 2) out.push({ clip: c, side: "out", f0: f1 - b, f1, t0: (f1 - b) / fps, t1: f1 / fps, type: c.transOut.type, selId: "to:" + c.id });
  });
  return out;
}
export const transKey = (side) => (side === "out" ? "transOut" : "trans");

// Linear gain of a track from the mixer: volume (dB), mute and solo.
export function trackGain(project, track) {
  if (!track) return 1;
  const soundTracks = project.tracks.filter((t) => t.kind !== "overlay");
  const solo = soundTracks.some((t) => t.solo);
  if (track.mute || (solo && !track.solo)) return 0;
  return Math.pow(10, ((track.vol || 0) + (project.settings?.mix || 0)) / 20);
}

export function newId(prefix = "c") { return prefix + Math.random().toString(16).slice(2, 12); }

// Cuts every clip on the track at t (keeps both parts). Returns the right part or null.
export function cutAt(track, t) {
  for (const c of track.clips) {
    if (t > c.start + EPS && t < c.start + c.dur - EPS) {
      const right = { ...structuredClone(c), id: newId(), start: t, dur: c.start + c.dur - t };
      if (right.in !== undefined) right.in = srcTimeOf(c, t);
      delete right.trans;
      delete c.transOut;
      c.dur = t - c.start;
      track.clips.push(right);
      track.clips.sort((x, y) => x.start - y.start);
      return right;
    }
  }
  return null;
}

// Moves everything at or after t later by len (an insert edit opens room).
export function rippleOpen(track, t, len) {
  cutAt(track, t);
  for (const c of track.clips) if (c.start >= t - EPS) c.start += len;
}

// Removes [a, b) from a track; with close the clips after it move left (extract), else a gap
// stays (lift).
export function removeRange(track, a, b, close) {
  cutAt(track, a); cutAt(track, b);
  track.clips = track.clips.filter((c) => !(c.start >= a - EPS && c.start + c.dur <= b + EPS));
  if (close) for (const c of track.clips) if (c.start >= b - EPS) c.start -= b - a;
}

// Ripple delete of whole clips: removes them and closes their gaps on their own tracks.
export function rippleDelete(project, ids) {
  const set = new Set(ids);
  for (const tr of project.tracks) {
    const gone = tr.clips.filter((c) => set.has(c.id)).sort((a, b) => b.start - a.start);
    tr.clips = tr.clips.filter((c) => !set.has(c.id));
    for (const g of gone) for (const c of tr.clips) if (c.start >= g.start + g.dur - EPS) c.start -= g.dur;
  }
}

// Closes the empty space at time t on a track (the gap the playhead is in).
export function closeGapAt(track, t) {
  const list = track.clips.slice().sort((a, b) => a.start - b.start);
  let prevEnd = 0;
  for (const c of list) {
    if (t >= prevEnd - EPS && t < c.start - EPS) {
      const len = c.start - prevEnd;
      for (const d of track.clips) if (d.start >= c.start - EPS) d.start -= len;
      return len;
    }
    prevEnd = Math.max(prevEnd, c.start + c.dur);
  }
  return 0;
}

// Markers: project.marks = [{id, t, name, color, dur, note}]
export const MARK_COLORS = { green: "#3fb27f", red: "#e5534b", purple: "#a371f7", orange: "#f0883e", yellow: "#e5c94b", white: "#d8d8d8", blue: "#2f7fe8", cyan: "#39c5cf" };

export function marksCsv(project, fmt) {
  const rows = [["Name", "In", "Out", "Duration", "Color", "Comment"]];
  for (const m of (project.marks || []).slice().sort((a, b) => a.t - b.t)) {
    rows.push([m.name || "", fmt(m.t), fmt(m.t + (m.dur || 0)), fmt(m.dur || 0), m.color || "green", m.note || ""]);
  }
  return rows.map((r) => r.map((v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v)).join(",")).join("\r\n") + "\r\n";
}

// ---------- video and audio tracks ----------
// V1 is kind "video"; the upper video tracks (V2, V3 ...) are kind "layer" and are listed top first.
export const isVideoKind = (k) => k === "video" || k === "layer";
export const isSoundKind = (k) => k === "audio" || k === "music";

// Video tracks from the bottom (V1) up.
export function videoTracks(project) {
  return [...project.tracks.filter((t) => t.kind === "video"), ...project.tracks.filter((t) => t.kind === "layer").reverse()];
}

// The project look (Color panel → All clips) applies to video files on every track and to pictures on V1.
export function lookFor(project, clip, track) {
  if (clip.nest) return null;            // a nest's clips got the look inside it
  const m = project.media[clip.media];
  return track.kind === "video" || m?.kind === "video" ? project.settings.look : null;
}

// The timeline's Color page nodes go on every picture clip of the video tracks (not inside a nest's
// clip: its clips got them inside it).
export function timelineNodes(project, clip, track) {
  if (clip.nest || !project.tnodes?.length) return null;
  const m = project.media[clip.media];
  return isVideoKind(track.kind) && (m?.kind === "video" || m?.kind === "image") ? project.tnodes : null;
}

// A clip on V1 fills the frame unless set to Fit; on the upper tracks it fits (whole picture shows).
export const fitOf = (clip, track) => clip.fit || (track.kind === "layer" ? "fit" : "fill");

// Adds a video track on top of the others ("layer") or an audio track under the others ("audio").
export function addTrack(project, kind) {
  const prefix = kind === "layer" ? "v" : "a";
  let n = 2;
  while (project.tracks.some((t) => t.id === prefix + n)) n++;
  const tr = { id: prefix + n, kind, name: "", clips: [] };
  const tracks = project.tracks;
  if (kind === "layer") {
    const i = tracks.findIndex((t) => t.kind === "layer" || t.kind === "video");
    tracks.splice(i < 0 ? tracks.length : i, 0, tr);
  } else {
    let i = -1;
    tracks.forEach((t, k) => { if (t.kind === "audio") i = k; });
    tracks.splice(i < 0 ? tracks.length : i + 1, 0, tr);
  }
  return tr;
}

// Only added tracks can be removed (V1, A1, the music, titles and light tracks stay).
export const canDeleteTrack = (track) => track && (track.kind === "layer" || (track.kind === "audio" && track.id !== "a1") || (track.kind === "overlay" && /^g\d+$/.test(track.id)));

// Where a new graphic (title, shape, 3D) goes for [a, b): the Titles track when it is free there,
// else an added graphics track that is free, else a new graphics track on top.
export function graphicsTrack(project, a, b) {
  const free = (tr) => !tr.lock && !tr.clips.some((c) => c.start < b - EPS && c.start + c.dur > a + EPS);
  const ovs = project.tracks.filter((tr) => tr.kind === "overlay");
  const t1 = ovs.find((tr) => tr.id === "t1") || ovs[0];
  if (t1 && free(t1)) return t1;
  const extra = ovs.filter((tr) => /^g\d+$/.test(tr.id));
  // the lowest free one (the list goes from the top down)
  for (let i = extra.length - 1; i >= 0; i--) if (free(extra[i])) return extra[i];
  let n = 2;
  while (project.tracks.some((tr) => tr.id === "g" + n)) n++;
  const tr = { id: "g" + n, kind: "overlay", name: "", clips: [] };
  const i = project.tracks.findIndex((x) => x.kind === "overlay");
  project.tracks.splice(i < 0 ? 0 : i, 0, tr);
  return tr;
}

export function deleteTrack(project, id) {
  const tr = project.tracks.find((t) => t.id === id);
  if (!canDeleteTrack(tr)) return false;
  project.tracks = project.tracks.filter((t) => t !== tr);
  return true;
}
