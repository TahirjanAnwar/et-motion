// Music ducking, shared by the preview (page) and the export (server):
// the music goes down to duckDb wherever camera sound or extra sound (A1) plays.
import { realSpeed } from "./keyframes.js";

export function soundRanges(project) {
  const r = [];
  for (const tr of project.tracks.filter((t) => t.kind === "video" || t.kind === "layer")) {
    for (const c of tr.clips) if (c.sound && realSpeed(c) && project.media[c.media]?.audio) r.push([c.start, c.start + c.dur]);
  }
  for (const t of project.tracks.filter((t) => t.kind === "audio")) for (const c of t.clips) if (!c.mute) r.push([c.start, c.start + c.dur]);
  r.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const x of r) {
    const m = merged[merged.length - 1];
    if (m && x[0] <= m[1] + 0.05) m[1] = Math.max(m[1], x[1]);
    else merged.push([...x]);
  }
  return merged;
}

// Linear music gain at time t (1 = full). The ramp is centred on each range edge.
export function duckGain(ranges, t, duckDb, ramp) {
  const g = Math.pow(10, duckDb / 20);
  let d = 0;
  for (const [a, b] of ranges) d = Math.max(d, Math.min(1, Math.max(0, Math.min((t - (a - ramp / 2)) / ramp, (b + ramp / 2 - t) / ramp))));
  return 1 - (1 - g) * d;
}

export const duckGainJs = duckGain;
