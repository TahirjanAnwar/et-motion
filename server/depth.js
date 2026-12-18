// Depth for Cinematic Light (server side): how near each pixel is, frame after frame, from an AI model
// (Depth Anything V2 Small). The model gives each frame its own scale, so every frame is lined up with
// the one before (least squares) and calmed over time, or the light would flicker.
// The result is a picture per frame in <cache>/<media key>/seq/<key>/: 16-bit nearness (0 = far,
// 1 = near) split into red (high byte) and green (low byte); blue repeats red for a quick look.
import fs from "node:fs";
import path from "node:path";
import { session } from "./ai.js";
import { frameStream, seqWriter, firstFrame } from "./frames.js";
import { seqDir, seqMeta, DEPTH_VERSION } from "./matte.js";
import { hash, writeJson } from "./util.js";

export { DEPTH_VERSION };
const ms = (t) => Math.round(t * 1000);
export const depthKey = (media, a, b) => hash({ v: DEPTH_VERSION, kind: "depth", k: media.key, a: ms(a), b: ms(b) });

const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

// The model's picture size: sides in steps of 14, about 150 000 pixels, the video's shape.
export function depthSize(media) {
  const A = (media.width || 16) / (media.height || 9);
  const h = Math.max(14, Math.round(Math.sqrt(152000 / A) / 14) * 14);
  return { w: Math.max(14, Math.round((h * A) / 14) * 14), h };
}

// The values at parts lo and hi of the sorted list (a sample of every 7th value).
function spread(d) {
  const s = [];
  for (let i = 0; i < d.length; i += 7) s.push(d[i]);
  s.sort((a, b) => a - b);
  return [s[Math.floor(s.length * 0.01)], s[Math.floor(s.length * 0.99)]];
}

export async function makeDepth(dataDir, media, a, b, job) {
  const key = depthKey(media, a, b);
  const have = seqMeta(dataDir, media, key);
  if (have) return { key, ...have };
  const dir = seqDir(dataDir, media, key);
  fs.rmSync(dir, { recursive: true, force: true });
  const fps = media.fps || 25;
  const { w, h } = depthSize(media);
  const P = w * h;
  job.progress(0, "load|");
  const { session: s, ort, device } = await session(dataDir, "depth");
  const x = new Float32Array(3 * P);
  const out = seqWriter(dir, w, h, "rgb24", job.signal);
  const total = Math.max(1, Math.round((b - a) * fps));
  const t0 = firstFrame(a, fps);
  const started = Date.now();
  let prev = null, n = 0;
  const D = new Float32Array(P);
  try {
    for await (const f of frameStream(media, a, b - a, { w, h, pixfmt: "rgb24", signal: job.signal })) {
      for (let i = 0, j = 0; i < P; i++, j += 3) for (let c = 0; c < 3; c++) x[c * P + i] = (f[j + c] / 255 - MEAN[c]) / STD[c];
      const r = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", x, [1, 3, h, w]) });
      const d = r[s.outputNames[0]].data;
      const [lo, hi] = spread(d), k = 1 / Math.max(1e-6, hi - lo);
      if (!prev) {
        for (let i = 0; i < P; i++) D[i] = (d[i] - lo) * k;
      } else {
        // the scale and offset that line this frame up with the one before
        let sd = 0, sD = 0, sdd = 0, sdD = 0, m = 0;
        for (let i = 0; i < P; i += 3) { sd += d[i]; sD += prev[i]; sdd += d[i] * d[i]; sdD += d[i] * prev[i]; m++; }
        const md = sd / m, mD = sD / m, v = sdd / m - md * md;
        const sc = v > 1e-9 ? (sdD / m - md * mD) / v : k, of = mD - sc * md;
        for (let i = 0; i < P; i++) {
          // mostly lined up, a little of its own spread (so it cannot drift away over a long clip)
          const val = 0.85 * (sc * d[i] + of) + 0.15 * (d[i] - lo) * k;
          // calm over time where little changed (a fast change is kept as it is)
          D[i] = Math.abs(val - prev[i]) < 0.06 ? 0.55 * val + 0.45 * prev[i] : val;
        }
      }
      prev = Float32Array.from(D);
      const px = Buffer.allocUnsafe(3 * P);
      for (let i = 0, j = 0; i < P; i++, j += 3) {
        const q = Math.round(Math.min(1, Math.max(0, D[i])) * 65535);
        px[j] = q >> 8; px[j + 1] = q & 255; px[j + 2] = q >> 8;
      }
      await out.write(px);
      n++;
      if (n % 5 === 0) {
        const per = (Date.now() - started) / n / 1000;
        job.progress(Math.min(0.99, n / total), `depth|${n}/${total} · ${device === "gpu" ? "GPU" : "CPU"} · ${Math.round((total - n) * per)} s`);
      }
    }
    await out.end();
  } catch (e) { out.kill(); throw e; }
  const meta = { v: DEPTH_VERSION, kind: "depth", fps, t0, first: Math.round(t0 * fps), n, w, h, device, secs: Math.round((Date.now() - started) / 100) / 10, done: true };
  writeJson(path.join(dir, "meta.json"), meta);
  return { key, ...meta };
}
