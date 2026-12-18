// Frames in and out of FFmpeg for the smart tools: read a piece of a file frame by frame (the reader
// waits while a frame is being worked on, so memory stays small), and write picture sequences
// (PNG files 000000.png, 000001.png ...) that the preview and the export both use.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ffmpegPath, hasNvenc, CancelledError } from "./util.js";

// The time of the first frame FFmpeg gives when it starts reading at ss (the first frame at or after ss).
export const firstFrame = (ss, fps) => Math.ceil(Math.max(0, ss) * fps - 1e-3) / fps;

// Frames [ss, ss + dur) of a file as raw pictures w × h (pixfmt "rgb24", "gray" or "rgba").
// crop: {x, y, w, h} in source pixels, taken before scaling. Yields Buffers. inputArgs: read these
// FFmpeg input arguments instead (e.g. a picture sequence); media, ss and dur are then not used.
export async function* frameStream(media, ss, dur, { w, h, pixfmt = "rgb24", crop = null, signal, inputArgs = null } = {}) {
  const bpp = { gray: 1, rgba: 4, rgb48le: 6 }[pixfmt] || 3;
  const size = w * h * bpp;
  const vf = [crop ? `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}` : null, `scale=${w}:${h}:flags=bicubic`, `format=${pixfmt}`].filter(Boolean).join(",");
  const args = ["-hide_banner", "-v", "error", "-nostdin"];
  if (!inputArgs && hasNvenc()) args.push("-hwaccel", "cuda");
  // passthrough: every decoded frame once (by default FFmpeg repeats the first frame when ss falls
  // more than half a frame before it, which would shift every frame by one)
  args.push(...(inputArgs || ["-ss", Math.max(0, ss).toFixed(4), "-t", dur.toFixed(4), "-i", media.path]), "-an", "-vf", vf, "-fps_mode", "passthrough", "-f", "rawvideo", "-");
  const child = spawn(ffmpegPath(), args, { windowsHide: true });
  signal?.children?.add(child);
  let err = "";
  child.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
  const done = new Promise((res) => child.on("close", res));
  let buf = Buffer.alloc(size), fill = 0;
  try {
    for await (const d of child.stdout) {
      let off = 0;
      while (off < d.length) {
        const k = Math.min(size - fill, d.length - off);
        d.copy(buf, fill, off, off + k);
        fill += k; off += k;
        if (fill === size) {
          if (signal?.cancelled) throw new CancelledError();
          yield buf;
          buf = Buffer.alloc(size); fill = 0;
        }
      }
    }
    const code = await done;
    if (signal?.cancelled) throw new CancelledError();
    if (code !== 0) throw new Error("ffmpeg failed: " + err.trim().split(/\r?\n/).slice(-3).join(" "));
  } finally {
    signal?.children?.delete(child);
    if (child.exitCode === null) try { child.kill(); } catch { /* gone */ }
  }
}

// A picture sequence being written: write(buffer) per frame, then end().
export function seqWriter(dir, w, h, pixfmt = "gray", signal) {
  fs.mkdirSync(dir, { recursive: true });
  const child = spawn(ffmpegPath(), ["-hide_banner", "-v", "error", "-nostdin", "-y", "-f", "rawvideo", "-pix_fmt", pixfmt, "-s", `${w}x${h}`,
    "-framerate", "25", "-i", "-", "-start_number", "0", "-compression_level", "3", path.join(dir, "%06d.png")], { windowsHide: true });
  signal?.children?.add(child);
  let err = "";
  child.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
  const closed = new Promise((res) => child.on("close", res));
  let failed = null;
  child.stdin.on("error", (e) => { failed = e; });
  return {
    async write(b) {
      if (failed) throw failed;
      if (!child.stdin.write(b)) await new Promise((res) => child.stdin.once("drain", res));
    },
    async end() {
      child.stdin.end();
      const code = await closed;
      signal?.children?.delete(child);
      if (signal?.cancelled) throw new CancelledError();
      if (code !== 0) throw new Error("ffmpeg failed: " + err.trim().split(/\r?\n/).slice(-3).join(" "));
    },
    kill() { try { child.kill(); } catch { /* gone */ } },
  };
}
