// Dragging clips on the timeline, like the big editors: sideways in time, up and down onto other tracks of
// the same family (video tracks V1, V2 ..., or sound tracks). A video dragged above the top video track goes
// onto a new one. With Ctrl held the clips stay and copies go there. No page code here (it is tested alone).
import { videoTracks, isVideoKind, isSoundKind, fitOf, addTrack } from "./edit.js";
import { overwrite, newClipId } from "./store.js";

// The tracks a clip of this track can go to, in steps: video from V1 up, sound from the top row down.
export function familyOf(project, track) {
  if (isVideoKind(track.kind)) return videoTracks(project);
  if (isSoundKind(track.kind)) return ["audio", "music"].flatMap((k) => project.tracks.filter((x) => x.kind === k));
  return [track];
}

// Plans a drag. orig: {id: clip with trackId} (all dragged clips); id: the one under the mouse; dt: seconds
// moved; step: the place in familyOf() the mouse is at (the length of the list = above the top video track).
// Gives a Map id -> {clip, from, start, to}; to is a track id, or "+1", "+2" ... for new video tracks.
export function planMove(project, orig, id, dt, step) {
  const trackOf = (tid) => project.tracks.find((x) => x.id === tid);
  const main = trackOf(orig[id].trackId), list = familyOf(project, main), video = isVideoKind(main.kind);
  const at = (c) => list.findIndex((x) => x.id === c.trackId);
  const with_ = Object.values(orig).filter((c) => at(c) >= 0);       // the others (titles ...) only move in time
  let by = step - at(orig[id]);
  by = Math.max(by, -Math.min(...with_.map(at)));
  if (!video) by = Math.min(by, list.length - 1 - Math.max(...with_.map(at)));
  if (by && with_.some((c) => list[at(c) + by]?.lock)) by = 0;
  const out = new Map();
  for (const c of Object.values(orig)) {
    const i = at(c), n = i + by;
    out.set(c.id, { clip: c, from: c.trackId, start: c.start + dt, to: i < 0 || !by ? c.trackId : n < list.length ? list[n].id : "+" + (n - list.length + 1) });
  }
  return out;
}
// How many new video tracks a plan needs.
export const newTracksOf = (plan) => Math.max(0, ...[...plan.values()].map((m) => (m.to[0] === "+" ? Number(m.to.slice(1)) : 0)));

// Carries a plan out on the project (inside store.change). copy: the clips stay, copies are placed.
// What lies under a placed clip is cut away. Gives the ids of the placed clips.
export function applyMove(project, plan, copy = false) {
  const made = {};
  for (let n = 1, k = newTracksOf(plan); n <= k; n++) made["+" + n] = addTrack(project, "layer");
  const placed = [];
  for (const [id, m] of plan) {
    const from = project.tracks.find((x) => x.id === m.from), to = made[m.to] || project.tracks.find((x) => x.id === m.to);
    const c0 = from?.clips.find((x) => x.id === id);
    if (!c0 || !to) continue;
    if (copy && to === from && Math.abs(m.start - c0.start) < 1e-6) continue;      // a copy exactly over its original: none
    const c = copy ? { ...structuredClone(c0), id: newClipId() } : c0;
    c.start = m.start;
    // V1 fills the frame, the tracks above show the whole picture: a moved clip keeps the look it had
    if (to !== from && to.kind !== from.kind && isVideoKind(to.kind) && !c.fit) c.fit = fitOf(c, from);
    if (!copy && to !== from) from.clips = from.clips.filter((x) => x !== c0);
    if (copy || to !== from) to.clips.push(c);
    placed.push([to, c]);
  }
  for (const [tr, c] of placed) overwrite(tr, c);
  for (const tr of project.tracks) tr.clips.sort((a, b) => a.start - b.start);
  return placed.map(([, c]) => c.id);
}
