// Opacity masks for the export: a clip's masks (web/js/masks.js, the same maths as the preview) drawn
// into grey PNG pictures in <project>/cache/masks: one picture for masks without keys, one per frame
// of the piece when they have keys. FFmpeg multiplies the clip's alpha by them (render.js).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { hash } from "./util.js";
import { liveMasks, maskAlpha, masksKeyed } from "../web/js/masks.js";

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4), tag = Buffer.from(type, "ascii"), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])));
  return Buffer.concat([len, tag, data, crc]);
}
// An 8-bit grey PNG of w × h pixels (data: Uint8Array, row by row).
export function writeGrayPng(file, w, h, data) {
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w + 1)] = 0; raw.set(data.subarray(y * w, (y + 1) * w), y * (w + 1) + 1); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 3 })), chunk("IEND", Buffer.alloc(0))]);
  const part = file + ".part";
  fs.writeFileSync(part, png);
  fs.renameSync(part, file);
}

// Adds the mask pictures of the piece (timeline frames f0 … f0 + N) to the FFmpeg args as one input.
// The pictures are at most 1920 wide (masks are soft; FFmpeg scales them to the frame).
export function maskInput(o, clip, f0, N, args) {
  const { W, H, fps, projectDir } = o;
  const mw = Math.max(2, Math.round(Math.min(W, 1920) / 2) * 2), mh = Math.max(2, Math.round((H * mw) / W / 2) * 2);
  const keyed = masksKeyed(clip);
  const keys = keyed ? Object.fromEntries(Object.entries(clip.keys).filter(([p]) => p.startsWith("mask:"))) : null;
  const id = hash({ m: liveMasks(clip), keys, map: keyed ? [clip.in, clip.start, clip.speed, clip.keys?.speed || null, f0, N, fps] : null, s: [mw, mh] });
  const dir = path.join(projectDir, "cache", "masks");
  fs.mkdirSync(dir, { recursive: true });
  if (!keyed) {
    const file = path.join(dir, id + ".png");
    if (!fs.existsSync(file)) writeGrayPng(file, mw, mh, maskAlpha(clip, f0 / fps, mw, mh));
    args.push("-loop", "1", "-framerate", String(fps), "-t", ((N + 2) / fps).toFixed(4), "-i", file);
    return;
  }
  const seq = path.join(dir, id), done = path.join(seq, "done");
  if (!fs.existsSync(done)) {
    fs.mkdirSync(seq, { recursive: true });
    for (let n = 0; n < N; n++) writeGrayPng(path.join(seq, String(n).padStart(5, "0") + ".png"), mw, mh, maskAlpha(clip, (f0 + n) / fps, mw, mh));
    fs.writeFileSync(done, String(N));
  }
  args.push("-framerate", String(fps), "-start_number", "0", "-i", path.join(seq, "%05d.png"));
}
