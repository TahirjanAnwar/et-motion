// A click on the Program monitor picks the clip under it, like the big editors: graphics first (they are
// drawn above all video: captions, then the graphics tracks from the top), then the video tracks from
// the top down to V1, each where its picture really is (Motion, crop, fit, opacity and masks).
// Light leaks and adjustment layers cover the whole frame, so they are left out.
import { overlayClips, drawOverlays } from "./fx.js";
import { videoTracks, fitOf } from "./edit.js";
import { liveParts, opacityAt, cropAt } from "./keyframes.js";
import { hasMasks, maskAlpha } from "./masks.js";
import { motionMap } from "./maskui.js";

const under = (c, t) => t >= c.start - 1e-4 && t < c.start + c.dur - 1e-4;
let hit = null;

// The id of the clip at (fx, fy) (parts of the frame) at the playhead, or null.
export function pickClipAt(viewer, store, fx, fy) {
  const p = store.project, t = viewer.t, W = p.settings.width, H = p.settings.height;
  if (fx < 0 || fy < 0 || fx > 1 || fy > 1) return null;
  // graphics: each one drawn alone, small, and its cover looked at around the point
  const w0 = 384, h0 = Math.max(2, Math.round((w0 * H) / W));
  hit ||= document.createElement("canvas");
  if (hit.width !== w0 || hit.height !== h0) { hit.width = w0; hit.height = h0; }
  const g = hit.getContext("2d", { willReadFrequently: true });
  for (const tr of p.tracks) {
    if (tr.hide || (tr.kind !== "overlay" && tr.kind !== "caption")) continue;
    for (const c of tr.clips) {
      if (!under(c, t) || c.type === "light") continue;
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.clearRect(0, 0, w0, h0);
      try { drawOverlays(g, w0, h0, overlayClips({ ...p, tracks: [{ ...tr, clips: [c] }] }), t); } catch { continue; }
      const x = Math.round(fx * w0), y = Math.round(fy * h0);
      const d = g.getImageData(Math.max(0, x - 2), Math.max(0, y - 2), 5, 5).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 30) return c.id;
    }
  }
  // video, from the top track down
  for (const tr of videoTracks(p).filter((x) => !x.hide).reverse()) {
    for (const c0 of tr.clips) {
      if (!under(c0, t) || c0.type === "adjust") continue;
      const m = p.media[c0.media];
      if (!m || m.kind === "audio") continue;
      const c = liveParts(c0);
      if (opacityAt(c, t) <= 0) continue;
      const [qx, qy] = motionMap(c, t, W, H).back(fx * W, fy * H);       // the point in the clip's own frame
      if (qx < 0 || qy < 0 || qx > 1 || qy > 1) continue;
      const cr = cropAt(c, t);
      if (qx < cr.l || qx > 1 - cr.r || qy < cr.t || qy > 1 - cr.b) continue;
      if (fitOf(c, tr) === "fit" && m.width && m.height) {            // bars around a fitted picture
        const sa = m.width / m.height, ta = W / H;
        if (sa > ta ? Math.abs(qy - 0.5) > ta / sa / 2 : Math.abs(qx - 0.5) > sa / ta / 2) continue;
      }
      if (hasMasks(c)) {
        const mw = 192, mh = Math.max(2, Math.round((mw * H) / W)), a = maskAlpha(c, t, mw, mh);
        if (a && a[Math.min(mh - 1, Math.floor(qy * mh)) * mw + Math.min(mw - 1, Math.floor(qx * mw))] < 30) continue;
      }
      return c0.id;
    }
  }
  return null;
}
