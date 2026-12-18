// Remove Background: people are cut out of a piece of a video file with RobustVideoMatting, frame
// after frame (the model remembers the frames before, so the edge stays steady). The result is a
// grey picture sequence (white = keep) in <cache>/<media key>/seq/<key>/ with meta.json; the preview
// and the export both use it as the clip's alpha.
import fs from "node:fs";
import path from "node:path";
import { session } from "./ai.js";
import { frameStream, seqWriter, firstFrame } from "./frames.js";
import { cacheDir } from "./media.js";
import { hash, readJson, writeJson } from "./util.js";

export const MATTE_VERSION = 2;
export const ERASE_VERSION = 8;          // Remove Object (erase.js); here so results can be checked
export const SKY_VERSION = 2;            // Replace Sky (sky.js)
export const DEPTH_VERSION = 1;          // depth for Cinematic Light (depth.js)
const VERSIONS = { matte: MATTE_VERSION, erase: ERASE_VERSION, sky: SKY_VERSION, depth: DEPTH_VERSION };
const ms = (t) => Math.round(t * 1000);
export const seqDir = (dataDir, media, key) => path.join(cacheDir(dataDir, media.key), "seq", key);
export const seqMeta = (dataDir, media, key) => {
  const m = /^[0-9a-f]{16}$/.test(key || "") ? readJson(path.join(seqDir(dataDir, media, key), "meta.json")) : null;
  // a result made by an older version of the app counts as not made (it is made again)
  return m?.done && m.v === VERSIONS[m.kind || "matte"] ? m : null;
};
export const matteKey = (media, a, b) => hash({ v: MATTE_VERSION, kind: "matte", k: media.key, a: ms(a), b: ms(b) });

// The size the model works at: at most 1920 wide (4K is halved), even numbers.
export function workSize(media, maxW = 1920) {
  const mw = media.width || 1920, mh = media.height || 1080;
  const W = Math.max(64, Math.min(maxW, mw) & ~1);
  return { W, H: Math.max(64, Math.round((W * mh) / mw / 2) * 2) };
}

export async function makeMatte(dataDir, media, a, b, job) {
  const key = matteKey(media, a, b);
  const have = seqMeta(dataDir, media, key);
  if (have) return { key, ...have };
  const dir = seqDir(dataDir, media, key);
  fs.rmSync(dir, { recursive: true, force: true });
  const fps = media.fps || 25;
  const { W, H } = workSize(media);
  const P = W * H;
  // the model looks at a smaller copy for the shapes and at the full one for the edges
  const ratio = Math.min(1, (0.25 * 1920) / Math.max(W, H));
  job.progress(0, "load|");
  const { session: s, ort, device } = await session(dataDir, "rvm");
  const zero = new ort.Tensor("float32", new Float32Array([0]), [1, 1, 1, 1]);
  const dr = new ort.Tensor("float32", new Float32Array([ratio]), [1]);
  let rec = [zero, zero, zero, zero];
  const src = new Float32Array(3 * P);
  const out = seqWriter(dir, W, H, "gray", job.signal);
  const total = Math.max(1, Math.round((b - a) * fps));
  const t0 = firstFrame(a, fps);
  let n = 0;
  const started = Date.now();
  try {
    for await (const f of frameStream(media, a, b - a, { w: W, h: H, pixfmt: "rgb24", signal: job.signal })) {
      for (let i = 0, j = 0; i < P; i++, j += 3) { src[i] = f[j] / 255; src[i + P] = f[j + 1] / 255; src[i + 2 * P] = f[j + 2] / 255; }
      const input = new ort.Tensor("float32", src, [1, 3, H, W]);
      let r = null;
      // the first frame a few times, so the model's memory of "the frames before" settles
      for (let k = 0; k < (n === 0 ? 4 : 1); k++) {
        r = await s.run({ src: input, r1i: rec[0], r2i: rec[1], r3i: rec[2], r4i: rec[3], downsample_ratio: dr });
        rec = [r.r1o, r.r2o, r.r3o, r.r4o];
      }
      const pha = r.pha.data, g = Buffer.allocUnsafe(P);
      for (let i = 0; i < P; i++) { const v = pha[i] * 255 + 0.5; g[i] = v < 0 ? 0 : v > 255 ? 255 : v; }
      await out.write(g);
      n++;
      if (n % 5 === 0) {
        const per = (Date.now() - started) / n / 1000;
        job.progress(Math.min(0.99, n / total), `frames|${n}/${total} · ${device === "gpu" ? "GPU" : "CPU"} · ${Math.round((total - n) * per)} s`);
      }
    }
    await out.end();
  } catch (e) { out.kill(); throw e; }
  const meta = { v: MATTE_VERSION, kind: "matte", fps, t0, first: Math.round(t0 * fps), n, w: W, h: H, device, secs: Math.round((Date.now() - started) / 100) / 10, done: true };
  writeJson(path.join(dir, "meta.json"), meta);
  return { key, ...meta };
}
