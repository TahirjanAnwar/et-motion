// Cinematic Light for the export: the light over the picture, worked out per depth frame with the same
// sums as the preview (web/js/aifx.js lightAt): a gain per colour (stored as gain / 8) and the haze
// added on top, both as 16-bit picture sequences at the depth's size. The export scales them up to the
// source and multiplies / adds them (server/render.js). Without depth (flat light) it is one picture.
// Made once per depth result and light settings, kept in the media's cache like the other results.
import fs from "node:fs";
import path from "node:path";
import { hash, readJson, writeJson } from "./util.js";
import { seqMeta, seqDir } from "./matte.js";
import { depthSize } from "./depth.js";
import { frameStream, seqWriter } from "./frames.js";
import { lightParams, lightAt } from "../web/js/aifx.js";

const LIGHT_VERSION = 2;
export const GAIN_SCALE = 8;                 // the gain is stored divided by this (it can be above 1)
const making = new Map();

// {dir, meta: {fps, t0, n, w, h}, flat} for clip relight r (aifx.js relightOf) on media.
export async function lightMaps(dataDir, media, r, signal) {
  const dm = r.key ? seqMeta(dataDir, media, r.key) : null;
  const { w, h } = dm ? { w: dm.w, h: dm.h } : depthSize(media);
  const A = (media.width || 16) / (media.height || 9);
  const P = lightParams(r, A, !!dm);
  const key = hash({ v: LIGHT_VERSION, kind: "light", d: dm ? r.key : null, P, w, h });
  const dir = seqDir(dataDir, media, key);
  const have = readJson(path.join(dir, "meta.json"));
  if (have?.done) return { dir, meta: have, flat: !dm };
  if (!making.has(key)) making.set(key, make(dataDir, media, r, dm, P, A, w, h, dir, signal).finally(() => making.delete(key)));
  const meta = await making.get(key);
  return { dir, meta, flat: !dm };
}

async function make(dataDir, media, r, dm, P, A, w, h, dir, signal) {
  fs.rmSync(dir, { recursive: true, force: true });
  const n0 = w * h, D = new Float32Array(n0), out = new Float32Array(6);
  const gain = Buffer.alloc(n0 * 6), add = Buffer.alloc(n0 * 6);
  const gw = seqWriter(path.join(dir, "g"), w, h, "rgb48le", signal), aw = seqWriter(path.join(dir, "a"), w, h, "rgb48le", signal);
  const q = (v) => Math.round(Math.min(1, Math.max(0, v)) * 65535);
  const frame = async () => {
    const at = (x, y) => D[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        let d = 0, nx = 0, ny = 0;
        if (dm) {
          d = D[i];
          nx = (at(x + 2, y) - at(x - 2, y)) / ((4 / w) * A);
          ny = (at(x, y + 2) - at(x, y - 2)) / (4 / h);
        }
        lightAt(P, A, (x + 0.5) / w, (y + 0.5) / h, d, nx, ny, out);
        const o = i * 6;
        for (let c = 0; c < 3; c++) { gain.writeUInt16LE(q(out[c] / GAIN_SCALE), o + c * 2); add.writeUInt16LE(q(out[3 + c]), o + c * 2); }
      }
    }
    await gw.write(gain); await aw.write(add);
  };
  let n = 0;
  try {
    if (!dm) { await frame(); n = 1; }
    else {
      const src = path.join(seqDir(dataDir, media, r.key), "%06d.png");
      for await (const f of frameStream(null, 0, 0, { w, h, pixfmt: "rgb24", signal, inputArgs: ["-framerate", String(dm.fps), "-start_number", "0", "-i", src] })) {
        for (let i = 0, j = 0; i < n0; i++, j += 3) D[i] = (f[j] * 256 + f[j + 1]) / 65535;
        await frame();
        n++;
      }
    }
    await gw.end(); await aw.end();
  } catch (e) { gw.kill(); aw.kill(); throw e; }
  const meta = { v: LIGHT_VERSION, kind: "light", fps: dm?.fps || 25, t0: dm?.t0 || 0, first: dm?.first, n, w, h, done: true };
  writeJson(path.join(dir, "meta.json"), meta);
  return meta;
}
