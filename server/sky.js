// Replace Sky (server side): finds the sky in every frame of a piece of a video file and measures how
// the far scene moves, so a new sky can be laid in and move with the camera.
//  1. An AI model (U²-Net trained on skies) marks the sky on a 320 × 320 copy of each frame.
//  2. The mark is smoothed over three frames and fitted to the picture's own edges with a colour
//     guided filter (leaves and branches against the sky stay sharp).
//  3. The camera's motion (the shift from frame to frame) is measured on the land around the sky's
//     lower edge, the farthest part of the scene; the sky moves with it.
// The result is a grey picture per frame (white = sky) in <cache>/<media key>/seq/<key>/, with
// meta.json: the motion (mx, my: the far scene's shift in picture heights from the first frame, centred),
// the old sky's average colour (mean) and how low the sky reaches (bottom, part of the height).
import fs from "node:fs";
import path from "node:path";
import { session } from "./ai.js";
import { frameStream, seqWriter, firstFrame } from "./frames.js";
import { seqDir, seqMeta, workSize, SKY_VERSION } from "./matte.js";
import { pic, frameMotion } from "./track.js";
import { planesOf, shrink, stretch, boxMean, guidedColor, halve } from "./pix.js";
import { hash, writeJson } from "./util.js";

export { SKY_VERSION };
const ms = (t) => Math.round(t * 1000);
export const skyKey = (media, a, b) => hash({ v: SKY_VERSION, kind: "sky", k: media.key, a: ms(a), b: ms(b) });

const M = 320;                                        // the model's picture size
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Clear sky next to trees and edges: the guided fit stays soft (grey) over flat sky, so some old sky
// would show through around the leaves. A pixel that has the colour of the sky close by (where the
// model is fairly sure of sky) is made fully sky. q: the sky (W × H, changed in place).
function clearSky(q, p, cur, sw, sh, W, H) {
  const n = sw * sh, wgt = new Float32Array(n);
  for (let i = 0; i < n; i++) wgt[i] = p[i] > 0.6 ? 1 : 0;
  const den = boxMean(wgt, sw, sh, 8);
  const loc = [0, 1, 2].map((c) => { const t = new Float32Array(n); for (let i = 0; i < n; i++) t[i] = cur.I[c][i] * wgt[i]; return boxMean(t, sw, sh, 8); });
  for (let i = 0; i < n; i++) if (den[i] > 1e-4) for (let c = 0; c < 3; c++) loc[c][i] /= den[i];
  const L = loc.map((pl) => stretch(pl, sw, sh, W, H)), D = stretch(den, sw, sh, W, H), P = stretch(p, sw, sh, W, H);
  const [R, G, B] = cur.F, k = 1 / (2 * 0.035 * 0.035);
  for (let j = 0; j < q.length; j++) {
    if (q[j] >= 0.999 || D[j] < 0.05 || P[j] < 0.25) continue;
    const gate = smooth(0.05, 0.3, D[j]) * smooth(0.25, 0.6, P[j]);
    const dr = R[j] - L[0][j], dg = G[j] - L[1][j], db = B[j] - L[2][j];
    const v = Math.exp(-(dr * dr + dg * dg + db * db) * k) * gate;
    if (v > q[j]) q[j] = v;
  }
}
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

export async function makeSky(dataDir, media, a, b, job) {
  const key = skyKey(media, a, b);
  const have = seqMeta(dataDir, media, key);
  if (have) return { key, ...have };
  const dir = seqDir(dataDir, media, key);
  fs.rmSync(dir, { recursive: true, force: true });
  const fps = media.fps || 25;
  const { W, H } = workSize(media, 1280);
  const sw = Math.max(32, Math.round(W / 4)), sh = Math.max(18, Math.round(H / 4));       // small copies
  const gw = Math.min(640, W) & ~1, gh = Math.round((gw * H) / W / 2) * 2;               // motion pictures
  job.progress(0, "load|");
  const { session: s, ort, device } = await session(dataDir, "sky");
  const out = seqWriter(dir, W, H, "gray", job.signal);
  const total = Math.max(1, Math.round((b - a) * fps));
  const t0 = firstFrame(a, fps);
  const started = Date.now();
  // results over the frames
  const mx = [], my = [], bottoms = [];
  let cx = 0, cy = 0, vel = { x: 0, y: 0 }, lost = 0, guess = { x: 0, y: 0 }, prevPic = null, prevSky = null;
  const sum = [0, 0, 0];
  let cnt = 0, n = 0;

  // frame `cur` once the next one is known: its sky (smoothed with the frames on both sides)
  const emit = async (prev, cur, next) => {
    const p = new Float32Array(sw * sh);
    for (let i = 0; i < p.length; i++) p[i] = 0.25 * prev.p[i] + 0.5 * cur.p[i] + 0.25 * next.p[i];
    // (never sky far from where the model saw some)
    const q = guidedColor(cur.I, p, sw, sh, 4, 1e-3, cur.F, W, H, { plane: boxMean(p, sw, sh, 3), lo: 0.02, hi: 0.15 });
    clearSky(q, p, cur, sw, sh, W, H);
    const g = Buffer.allocUnsafe(W * H);
    for (let i = 0; i < q.length; i++) { const v = q[i]; g[i] = v <= 0 ? 0 : v >= 1 ? 255 : v * 255 + 0.5; }
    await out.write(g);
    // how low the sky reaches, and the old sky's colour
    let low = 0;
    for (let y = 0; y < sh; y++) {
      let c = 0;
      for (let x = 0; x < sw; x++) {
        const v = p[y * sw + x];
        if (v > 0.5) c++;
        if (v > 0.8) { sum[0] += cur.I[0][y * sw + x]; sum[1] += cur.I[1][y * sw + x]; sum[2] += cur.I[2][y * sw + x]; cnt++; }
      }
      if (c >= sw * 0.01) low = (y + 1) / sh;
    }
    bottoms.push(low);
    // the camera's motion from the frame before, on the far land just around the sky's lower edge
    // (shift only: near ground and lens bending would add a turn that is not there)
    const pc = pic(cur.gray, gw, gh);
    if (prevPic) {
      const ps = prevSky, lo = Math.max(0, ps.low - 0.15), hi = ps.low + 0.15;
      const skip = (x, y) => y < lo || y > hi || ps.p[Math.min(sh - 1, Math.floor(y * sh)) * sw + Math.min(sw - 1, Math.floor(x * sw))] > 0.2;
      const m = frameMotion(prevPic, pc, guess, skip);
      if (m) { vel = { x: m.sx / gh, y: m.sy / gh }; lost = 0; guess = { x: m.sx, y: m.sy }; }
      else { lost++; vel = lost > 3 ? { x: vel.x * 0.8, y: vel.y * 0.8 } : vel; }      // keep going a little
      cx += vel.x; cy += vel.y;
    }
    mx.push(cx); my.push(cy);
    prevPic = pc; prevSky = { p, low };
    n++;
    if (n % 5 === 0) {
      const per = (Date.now() - started) / n / 1000;
      job.progress(Math.min(0.99, n / total), `sky|${n}/${total} · ${device === "gpu" ? "GPU" : "CPU"} · ${Math.round((total - n) * per)} s`);
    }
  };

  // a frame's sky is finished once the frame after it is known; meanwhile the graphics card already
  // works on the next frame (A, B, C: frames waiting; X: the frame just read)
  let A = null, B = null, C = null, k = 0;
  const inputs = [new Float32Array(3 * M * M), new Float32Array(3 * M * M)];
  try {
    for await (const f of frameStream(media, a, b - a, { w: W, h: H, pixfmt: "rgb24", signal: job.signal })) {
      const F = planesOf(f, W, H);
      // half and quarter copies: the model's input, the motion pictures and the guide come from them
      const Hf = F.map((pl) => halve(pl, W, H)), hw = W >> 1, hh = H >> 1;
      const I = sw === hw >> 1 && sh === hh >> 1 ? Hf.map((pl) => halve(pl, hw, hh)) : F.map((pl) => shrink(pl, W, H, sw, sh));
      const input = inputs[k++ & 1];
      for (let c = 0; c < 3; c++) {
        const sm = shrink(Hf[c], hw, hh, M, M), o = c * M * M;
        for (let i = 0; i < M * M; i++) input[o + i] = (sm[i] - MEAN[c]) / STD[c];
      }
      const running = s.run({ [s.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, M, M]) });
      const lum = new Float32Array(hw * hh);
      for (let i = 0; i < lum.length; i++) lum[i] = 0.299 * Hf[0][i] + 0.587 * Hf[1][i] + 0.114 * Hf[2][i];
      const gs = gw === hw && gh === hh ? lum : shrink(lum, hw, hh, gw, gh), gray = new Uint8Array(gw * gh);
      for (let i = 0; i < gray.length; i++) gray[i] = Math.min(255, gs[i] * 255 + 0.5);
      if (B && C) await emit(A ?? B, B, C);
      const r = await running;
      const X = { F, I, gray, p: stretch(Float32Array.from(r[s.outputNames[0]].data), M, M, sw, sh) };
      if (B && C) { A = B; B = C; C = X; } else if (B) C = X; else B = X;
    }
    if (B && C) { await emit(A ?? B, B, C); await emit(B, C, C); } else if (B) await emit(B, B, B);
    await out.end();
  } catch (e) { out.kill(); throw e; }
  // the motion centred (the sky picture then needs the least room), rounded
  const centre = (arr) => { let lo = Infinity, hi = -Infinity; for (const v of arr) { lo = Math.min(lo, v); hi = Math.max(hi, v); } const c = (lo + hi) / 2; return arr.map((v) => Math.round((v - c) * 1e5) / 1e5); };
  const sorted = [...bottoms].sort((x, y) => x - y);
  const bottom = Math.min(1, Math.max(0.08, sorted[Math.floor(sorted.length * 0.9)] ?? 0.5));
  const mean = cnt > 50 ? sum.map((v) => Math.round((v / cnt) * 1e4) / 1e4) : [0.55, 0.7, 0.9];
  const meta = { v: SKY_VERSION, kind: "sky", fps, t0, first: Math.round(t0 * fps), n, w: W, h: H, device, mean, bottom: Math.round(bottom * 1e4) / 1e4,
    mx: centre(mx), my: centre(my), secs: Math.round((Date.now() - started) / 100) / 10, done: true };
  writeJson(path.join(dir, "meta.json"), meta);
  return { key, ...meta };
}
