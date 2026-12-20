// Media files: probe (what is it), scan (thumbnails with their REAL times + picture measurements)
// and the sound level over time (waveform, loud moments). Scans are cached per file in <data>/cache,
// so a second project with the same footage is instant.
import fs from "node:fs";
import path from "node:path";
import { run, ffmpegPath, ffprobePath, hash, mediaKindOf, readJson, writeJson, newId } from "./util.js";

const DIRECT_VCODECS = new Set(["h264", "hevc", "vp9", "av1"]);
const DIRECT_PIXFMT = new Set(["yuv420p", "yuvj420p", "yuv420p10le"]);
export const SCAN_VERSION = 3;
const SEEK_SCAN_MIN = 3;   // clips longer than this (seconds) are scanned by jumping to each sample
const FEAT_W = 192, FEAT_H = 108;

export function mediaKey(file) {
  const st = fs.statSync(file);
  return hash([path.resolve(file).toLowerCase(), st.size, Math.round(st.mtimeMs)]);
}

function parseRate(r) {
  if (!r || r === "0/0") return 0;
  const [a, b] = r.split("/").map(Number);
  return b ? a / b : a;
}

function parseTime(s) {
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) && t > 946684800000 ? t : null; // ignore cameras with no clock (year < 2000)
}

// What the file is. Returns the media record stored in the project.
export async function probe(file) {
  const kind = mediaKindOf(file);
  if (!kind) throw new Error("Not a video, sound or picture file: " + path.basename(file));
  if (kind === "model") {
    // 3D models are read by the page; the server only keeps where the file is
    const st = fs.statSync(file);
    return { id: newId("m"), key: mediaKey(file), path: path.resolve(file), name: path.basename(file), kind, size: st.size, duration: 0, audio: false, shotAt: Math.round(st.mtimeMs) };
  }
  const { stdout } = await run(ffprobePath(), ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  const j = JSON.parse(stdout);
  const streams = j.streams || [];
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  const st = fs.statSync(file);
  const rec = {
    id: newId("m"), key: mediaKey(file), path: path.resolve(file), name: path.basename(file), kind,
    size: st.size, duration: Number(j.format?.duration) || 0, audio: !!a,
  };
  if (kind === "image") {
    if (!v) throw new Error("Cannot read picture: " + rec.name);
    Object.assign(rec, { width: v.width, height: v.height, duration: 0, audio: false, direct: true });
    return rec;
  }
  if (kind === "video") {
    if (!v) { rec.kind = "audio"; }
    else {
      let rot = 0;
      for (const sd of v.side_data_list || []) if (sd.rotation !== undefined) rot = Number(sd.rotation) || 0;
      if (v.tags?.rotate) rot = Number(v.tags.rotate) || rot;
      const turned = Math.abs(rot) % 180 === 90;
      Object.assign(rec, {
        width: turned ? v.height : v.width, height: turned ? v.width : v.height,
        fps: Math.round((parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate)) * 1000) / 1000,
        vcodec: v.codec_name, pixfmt: v.pix_fmt, profile: v.profile || "", rotation: rot,
      });
      rec.direct = DIRECT_VCODECS.has(v.codec_name) && DIRECT_PIXFMT.has(v.pix_fmt) &&
        !(v.codec_name === "h264" && v.pix_fmt === "yuv420p10le");
      if (!rec.duration) rec.duration = Number(v.duration) || 0;
    }
  }
  if (a) rec.audioRate = Number(a.sample_rate) || 48000;
  rec.shotAt = parseTime(j.format?.tags?.creation_time) ?? parseTime(v?.tags?.creation_time) ?? Math.round(st.mtimeMs);
  return rec;
}

export function cacheDir(dataDir, key) { return path.join(dataDir, "cache", key); }

// Loads a finished scan, or null.
export function loadScan(dataDir, key) {
  const s = readJson(path.join(cacheDir(dataDir, key), "scan.json"));
  return s && s.version === SCAN_VERSION ? s : null;
}

// Thumbnails on keyframes (fast: only keyframes are decoded, and long clips are only read where
// a sample is taken), each with its real time, brightness, contrast, sharpness and a tiny 16x9 signature.
// Also measures the sound level every 0.1 s. Result: <cache>/scan.json + thumbs/00001.jpg ...
// One scan per file at a time: two imports of the same file (a second click, another project, a
// plugin) share the scan that is running instead of writing the same thumbnail files at once
// (that made one of them fail, and its whole import with it).
const SCANNING = new Map();
export async function scan(dataDir, media, opts = {}) {
  for (let tries = 0; ; tries++) {
    const done = loadScan(dataDir, media.key);
    if (done) return done;
    const running = SCANNING.get(media.key);
    if (running && tries < 3) {
      try { return await running; }
      catch (e) { if (opts.signal?.cancelled) throw e; continue; }   // that one stopped: scan it here
    }
    const p = scanOnce(dataDir, media, opts);
    SCANNING.set(media.key, p);
    try { return await p; } finally { if (SCANNING.get(media.key) === p) SCANNING.delete(media.key); }
  }
}

async function scanOnce(dataDir, media, { signal, onProgress } = {}) {
  const dir = cacheDir(dataDir, media.key);
  if (media.kind === "model") return { version: SCAN_VERSION, key: media.key, name: media.name, duration: 0, thumbs: [], rms: [], rmsStep: 0.1 };
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "thumbs"), { recursive: true });
  const result = { version: SCAN_VERSION, key: media.key, name: media.name, duration: media.duration, thumbs: [], rms: [], rmsStep: 0.1 };

  const pictures = async () => {
    const fit = (w, h) => `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=area,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
    const graph = (pre = "", post = "") => `[0:v]${pre}showinfo,${post}split=2[a][b];[a]${fit(320, 180)}[t];[b]${fit(FEAT_W, FEAT_H)},format=gray[g]`;
    if (media.kind === "video" && media.duration > SEEK_SCAN_MIN) {
      // Long clips: jump straight to each sample instead of reading the whole file
      // (a 4 GB clip on a USB disk: 95 s to read, ~0.3 s per jump).
      const want = sampleTimes(media.duration);
      const got = new Array(want.length).fill(null);
      let done = 0;
      await pool(want.map((t, i) => async () => {
        let pts = null;
        const chunks = [];
        const tmp = path.join(dir, "thumbs", `s${i}.jpg`);
        try {
          await run(ffmpegPath(), ["-hide_banner", "-v", "info", "-nostdin", "-y", "-noaccurate_seek", "-skip_frame", "nokey",
            "-ss", t.toFixed(3), "-i", media.path, "-an", "-sn", "-dn", "-filter_complex", graph("", "setpts=PTS-STARTPTS,trim=end_frame=1,"),
            "-map", "[t]", "-frames:v", "1", "-q:v", "5", tmp, "-map", "[g]", "-frames:v", "1", "-f", "rawvideo", "pipe:1"], {
            signal,
            onStdout: (d) => chunks.push(d),
            onStderr: (line) => { const m = /Parsed_showinfo.*\bpts_time:\s*([-\d.e]+)/.exec(line); if (m && pts === null) pts = Number(m[1]); },
          });
        } catch (e) { if (e.cancelled || signal?.cancelled) throw e; }
        const buf = Buffer.concat(chunks);
        if (buf.length >= FEAT_W * FEAT_H && fs.existsSync(tmp)) got[i] = { t: Math.max(0, t + (pts ?? 0)), tmp, f: measure(buf.subarray(0, FEAT_W * FEAT_H)) };
        onProgress?.((++done / want.length) * 0.9);
      }), 5, signal);
      // keep each keyframe once, numbered in time order like the thumbnail files
      const seen = new Set();
      for (const g of got) {
        if (!g) continue;
        const k = g.t.toFixed(3);
        if (seen.has(k) || !fs.existsSync(g.tmp)) { fs.rmSync(g.tmp, { force: true }); continue; }
        seen.add(k);
        const n = result.thumbs.length + 1;
        fs.renameSync(g.tmp, path.join(dir, "thumbs", `${String(n).padStart(5, "0")}.jpg`));
        result.thumbs.push({ n, t: Math.round(g.t * 1000) / 1000, ...g.f });
      }
    } else if (media.kind === "video" || media.kind === "image") {
      // Short clips and pictures: read the keyframes in one go.
      const step = media.kind === "image" ? 1 : 2;
      const times = [];
      const frames = [];
      let pending = Buffer.alloc(0);
      const frameBytes = FEAT_W * FEAT_H;
      const sel = media.kind === "image" ? "" : `select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,${step})',`;
      const args = ["-hide_banner", "-v", "info", "-nostdin", "-y"];
      if (media.kind === "video") args.push("-skip_frame", "nokey");
      args.push("-i", media.path, "-an", "-sn", "-dn", "-filter_complex", graph(sel),
        "-map", "[t]", "-fps_mode", "passthrough", "-q:v", "5", path.join(dir, "thumbs", "%05d.jpg"),
        "-map", "[g]", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1");
      await run(ffmpegPath(), args, {
        signal,
        onStdout: (d) => {
          pending = Buffer.concat([pending, d]);
          while (pending.length >= frameBytes) {
            frames.push(measure(pending.subarray(0, frameBytes)));
            pending = pending.subarray(frameBytes);
          }
        },
        onStderr: (line) => {
          const m = /Parsed_showinfo.*\bpts_time:\s*([-\d.e]+)/.exec(line);
          if (m) {
            times.push(Number(m[1]));
            if (media.duration) onProgress?.(Math.min(0.9, (Number(m[1]) / media.duration) * 0.9));
          }
        },
      });
      const n = Math.min(times.length, frames.length);
      for (let i = 0; i < n; i++) result.thumbs.push({ n: i + 1, t: Math.round(times[i] * 1000) / 1000, ...frames[i] });
    }
  };
  const sound = async () => {
    if (media.audio) {
      const sr = 8000;
      const hop = sr * result.rmsStep;
      let acc = 0, cnt = 0, rest = Buffer.alloc(0);
      await run(ffmpegPath(), ["-v", "error", "-nostdin", "-i", media.path, "-vn", "-sn", "-ac", "1", "-ar", String(sr), "-f", "s16le", "pipe:1"], {
        signal,
        onStdout: (d) => {
          let buf = rest.length ? Buffer.concat([rest, d]) : d;
          const usable = buf.length - (buf.length % 2);
          for (let i = 0; i < usable; i += 2) {
            const s = buf.readInt16LE(i) / 32768;
            acc += s * s; cnt++;
            if (cnt === hop) {
              result.rms.push(Math.round(10 * 10 * Math.log10(acc / cnt + 1e-10)) / 10);
              acc = 0; cnt = 0;
            }
          }
          rest = buf.subarray(usable);
        },
      });
      if (cnt > hop / 4) result.rms.push(Math.round(10 * 10 * Math.log10(acc / cnt + 1e-10)) / 10);
    }
  };
  await Promise.all([pictures(), sound()]);
  writeJson(path.join(dir, "scan.json"), result);
  onProgress?.(1);
  return result;
}

// Sample times: every 2 s in short clips, further apart in long ones (at most ~120 per clip).
function sampleTimes(dur) {
  const step = dur <= 30 ? 2 : dur <= 120 ? 3 : dur <= 600 ? 5 : dur / 120;
  const out = [];
  for (let t = Math.min(1, dur / 4); t < dur - 0.1; t += step) out.push(t);
  return out;
}

// Runs async tasks, `n` at a time.
async function pool(tasks, n, signal) {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      if (signal?.cancelled) return;
      await tasks[next++]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, worker));
}

// Brightness (mean), contrast (std), sharpness (variance of the Laplacian) and a 16x9 signature of a gray frame.
function measure(px) {
  const W = FEAT_W, H = FEAT_H;
  let sum = 0, sq = 0;
  for (let i = 0; i < px.length; i++) { sum += px[i]; sq += px[i] * px[i]; }
  const n = px.length, mean = sum / n;
  const std = Math.sqrt(Math.max(0, sq / n - mean * mean));
  let ls = 0, lsq = 0, ln = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const l = px[i - 1] + px[i + 1] + px[i - W] + px[i + W] - 4 * px[i];
      ls += l; lsq += l * l; ln++;
    }
  }
  const lm = ls / ln;
  const sharp = lsq / ln - lm * lm;
  const sig = [];
  const bw = W / 16, bh = H / 9;
  for (let by = 0; by < 9; by++) {
    for (let bx = 0; bx < 16; bx++) {
      let s = 0, c = 0;
      for (let y = Math.floor(by * bh); y < Math.floor((by + 1) * bh); y++) {
        for (let x = Math.floor(bx * bw); x < Math.floor((bx + 1) * bw); x++) { s += px[y * W + x]; c++; }
      }
      sig.push(Math.round(s / c));
    }
  }
  return { mean: Math.round(mean * 10) / 10, std: Math.round(std * 10) / 10, sharp: Math.round(sharp), sig };
}

// Sound level (dBFS) around time t from a scan (average power over +-win seconds).
export function levelAt(scanData, t, win = 1) {
  if (!scanData?.rms?.length) return -90;
  const st = scanData.rmsStep;
  const a = Math.max(0, Math.floor((t - win) / st)), b = Math.min(scanData.rms.length, Math.ceil((t + win) / st));
  let p = 0, c = 0;
  for (let i = a; i < b; i++) { p += Math.pow(10, scanData.rms[i] / 10); c++; }
  return c ? 10 * Math.log10(p / c + 1e-10) : -90;
}

// Files below a folder (recursive) that ET-MOTION can use, sorted by name.
export function listMediaFiles(folder, kinds = ["video"]) {
  const out = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 6 && !e.name.startsWith(".") && !/^(\$RECYCLE|System Volume)/i.test(e.name)) walk(p, depth + 1); }
      else if (kinds.includes(mediaKindOf(p))) out.push(p);
    }
  };
  walk(folder, 0);
  return out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
