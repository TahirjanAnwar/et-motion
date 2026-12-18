// Sync by sound: finds where clips from different cameras and sound recorders sit in time, by
// matching their sound (like a clap or speech heard by every microphone).
// 1) Each file gets a "sound print": its loudness envelope, 100 values a second (cached per file).
// 2) The prints are cross-correlated (FFT): the best lag is where the two files line up (±10 ms).
// 3) The lag is fine-tuned on 10 seconds of the real sound with GCC-PHAT (to a fraction of a frame).
// Offsets are per media file: off = the time on the reference file's clock where the file starts.
import fs from "node:fs";
import path from "node:path";
import { run, ffmpegPath } from "./util.js";
import { cacheDir } from "./media.js";
import { xcorr, bestLag } from "./dsp.js";

const SR = 8000, HOP = 80, FR = SR / HOP;      // 100 print values a second
const PRINT_VERSION = 1;

// The loudness envelope of a file (ln of the energy of each 10 ms, after a high-pass).
export async function soundPrint(dataDir, media, { signal, onProgress } = {}) {
  const file = path.join(cacheDir(dataDir, media.key), `print_v${PRINT_VERSION}.f32`);
  if (fs.existsSync(file)) {
    const b = fs.readFileSync(file);
    return new Float32Array(b.buffer, b.byteOffset, b.length / 4).slice();
  }
  const dur = media.duration || 1;
  const out = new Float32Array(Math.ceil(dur * FR) + FR);
  let n = 0, prev = 0, acc = 0, cnt = 0, carry = null, got = 0, lastP = 0;
  const onStdout = (d) => {
    let buf = carry ? Buffer.concat([carry, d]) : d;
    const usable = buf.length & ~1;
    carry = usable < buf.length ? buf.subarray(usable) : null;
    for (let i = 0; i < usable; i += 2) {
      const x = buf.readInt16LE(i) / 32768;
      const y = x - 0.97 * prev;                 // pre-emphasis: rumble and hum count less
      prev = x;
      acc += y * y;
      if (++cnt === HOP) {
        if (n < out.length) out[n++] = Math.log(1e-6 + acc / HOP);
        acc = 0; cnt = 0;
      }
    }
    got += usable / 2;
    const p = got / SR / dur;
    if (onProgress && p - lastP > 0.01) { lastP = p; onProgress(Math.min(1, p)); }
  };
  await run(ffmpegPath(), ["-hide_banner", "-v", "error", "-nostdin", "-i", media.path, "-vn", "-ac", "1", "-ar", String(SR), "-f", "s16le", "-"],
    { onStdout, signal });
  const print = out.slice(0, n);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(print.buffer));
  return print;
}

// What the correlation uses: the envelope minus its half-second average (so loudness and microphone
// differences matter less), standardized and clipped.
function feature(print) {
  const n = print.length, f = new Float64Array(n), W = 25;
  const cs = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + print[i];
  let s = 0, s2 = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - W), b = Math.min(n, i + W + 1);
    f[i] = print[i] - (cs[b] - cs[a]) / (b - a);
    s += f[i]; s2 += f[i] * f[i];
  }
  const mean = s / n, sd = Math.sqrt(Math.max(1e-12, s2 / n - mean * mean));
  for (let i = 0; i < n; i++) f[i] = Math.max(-4, Math.min(4, (f[i] - mean) / sd));
  return f;
}

// Raw sound of a stretch of a file (mono, 8 kHz).
async function soundWindow(media, ss, dur, signal) {
  const pad = Math.max(0, -ss);
  const { stdout } = await run(ffmpegPath(), ["-hide_banner", "-v", "error", "-nostdin", "-ss", Math.max(0, ss).toFixed(4), "-t", Math.max(0.1, dur - pad).toFixed(4),
    "-i", media.path, "-vn", "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"], { binary: true, signal });
  const raw = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 4));
  const out = new Float64Array(Math.round(dur * SR));
  out.set(raw.subarray(0, out.length - Math.round(pad * SR)), Math.round(pad * SR));
  return out;
}

// Coarse match of file X against file R: where X starts on R's clock, and how sure it is.
function coarse(fR, fX) {
  const c = xcorr(fR, fX);
  // at least 3 seconds must overlap
  const lo = -(fX.length - 3 * FR), hi = fR.length - 3 * FR;
  if (hi < lo) return null;
  const b = bestLag(c, lo, hi, FR / 2);
  // the best match must stand out: clearly above the rest, or a little less but far above the next best
  const ok = (b.z >= 7 && b.ratio >= 1.3) || (b.z >= 5.5 && b.ratio >= 1.8);
  return { off: b.lag / FR, z: b.z, ratio: b.ratio, ok };
}

// Fine-tunes an offset on the real sound: 8 s windows at three places in the overlap, ±40 ms; the
// window where the match stands out most wins.
async function refine(R, X, off, signal) {
  const a = Math.max(0, off), b = Math.min(R.duration, off + X.duration);
  const L = Math.min(8, b - a);
  if (L < 1) return { off, fine: false };
  const lim = Math.round(0.04 * SR);
  let best = null;
  for (const at of b - a > 3 * L ? [0.25, 0.5, 0.75] : [0.5]) {
    const w0 = a + (b - a - L) * at;
    const [r, x] = await Promise.all([soundWindow(R, w0, L, signal), soundWindow(X, w0 - off, L, signal)]);
    const m = bestLag(xcorr(r, x, { phat: true }), -lim, lim, 40);
    if (!best || m.z > best.z) best = m;
  }
  if (best.z < 5) return { off, fine: false };
  return { off: off + best.lag / SR, fine: true, fz: best.z };
}

// Syncs media files to a reference file. Returns {offsets: {mediaId: {off, z, fine}}, failed: [mediaId]}.
// A file that does not match the reference is tried against files already matched.
export async function syncMedia(dataDir, project, refId, ids, job) {
  const all = [refId, ...ids.filter((id) => id !== refId)];
  const media = Object.fromEntries(all.map((id) => [id, project.media[id]]));
  for (const id of all) if (!media[id]?.audio) throw Object.assign(new Error("noSound"), { media: id, code: "noSound" });
  const feats = {};
  for (let i = 0; i < all.length; i++) {
    const m = media[all[i]];
    job.progress((0.7 * i) / all.length, m.name);
    feats[all[i]] = feature(await soundPrint(dataDir, m, { signal: job.signal, onProgress: (q) => job.progress((0.7 * (i + q)) / all.length) }));
  }
  const offsets = { [refId]: { off: 0, z: Infinity, fine: true } };
  let left = all.slice(1);
  // pass 1 against the reference, then against what is matched (best match wins)
  for (let pass = 0; pass < 3 && left.length; pass++) {
    const next = [];
    for (const id of left) {
      let best = null;
      const anchors = pass === 0 ? [refId] : Object.keys(offsets);
      for (const a of anchors) {
        const r = coarse(feats[a], feats[id]);
        if (r?.ok && (!best || r.z > best.z)) best = { ...r, off: r.off + offsets[a].off, anchor: a, local: r.off };
      }
      if (best) offsets[id] = best; else next.push(id);
    }
    if (next.length === left.length) break;
    left = next;
  }
  job.progress(0.75, "");
  const done = Object.keys(offsets).filter((id) => id !== refId);
  for (let i = 0; i < done.length; i++) {
    const id = done[i], o = offsets[id], A = media[o.anchor];
    const r = await refine(A, media[id], o.local, job.signal);
    offsets[id] = { off: offsets[o.anchor].off + r.off, z: Math.round(o.z * 10) / 10, fine: r.fine };
    job.progress(0.75 + (0.25 * (i + 1)) / done.length);
  }
  return { offsets, failed: left };
}
