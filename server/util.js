// Small helpers shared by the server parts: paths, FFmpeg, child processes, JSON files.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")).version;
// An installed copy (made by tools/build.mjs: Windows installer, Mac app) has packaged.json in its folder.
// Its data then lives in the user's own folder, not next to the app.
export const PACKAGED = fs.existsSync(path.join(APP_DIR, "packaged.json"));
export function userDataDir() {
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "ET-MOTION");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "ET-MOTION");
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "et-motion");
}
export const RELEASES_URL = "https://github.com/TahirjanAnwar/et-motion/releases";

// Opens a web page in the user's own browser.
export function openUrl(url) {
  if (!/^https?:\/\//.test(url)) return;
  if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
}

let tools = null;

// FFmpeg builds, in this order: <app>/tools/ffmpeg-*/bin (newest first), the PATH, then the winget
// folder (Gyan.FFmpeg). The first build that can encode on the NVIDIA GPU is used: a newer FFmpeg can
// need a newer graphics driver than the PC has (FFmpeg 8.1+ needs driver 610+, which a GTX 1070 may
// never get), and then an older build in tools/ keeps the GPU export. Without a working GPU: the first.
function ffmpegBuilds() {
  const exe = process.platform === "win32" ? ".exe" : "";
  const dirs = [];
  const newest = (a, b) => b.localeCompare(a, undefined, { numeric: true });
  try {
    const td = path.join(APP_DIR, "tools");
    for (const d of fs.readdirSync(td).filter((n) => /^ffmpeg-/i.test(n)).sort(newest)) dirs.push(path.join(td, d, "bin"));
  } catch { /* no tools folder */ }
  for (const dir of (process.env.PATH || "").split(path.delimiter)) if (dir) dirs.push(dir);
  if (process.platform === "win32") {
    const base = path.join(os.homedir(), "AppData/Local/Microsoft/WinGet/Packages");
    try {
      for (const pkg of fs.readdirSync(base).filter((d) => d.startsWith("Gyan.FFmpeg")).sort().reverse()) {
        const pkgDir = path.join(base, pkg);
        for (const sub of fs.readdirSync(pkgDir).filter((d) => d.startsWith("ffmpeg-")).sort(newest)) dirs.push(path.join(pkgDir, sub, "bin"));
      }
    } catch { /* no winget folder */ }
  }
  const seen = new Set(), builds = [];
  for (const dir of dirs) {
    const ff = path.join(dir, "ffmpeg" + exe), key = path.resolve(ff).toLowerCase();
    if (seen.has(key) || !fs.existsSync(ff)) continue;
    seen.add(key);
    const fp = path.join(dir, "ffprobe" + exe);
    builds.push({ ffmpeg: ff, ffprobe: fs.existsSync(fp) ? fp : null });
  }
  return builds;
}

function nvencWorks(ffmpeg) {
  try {
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=black:s=256x144:d=0.2", "-c:v", "h264_nvenc", "-f", "null", "-"],
      { stdio: "ignore", timeout: 20000, windowsHide: true });
    return true;
  } catch { return false; }
}

let nvenc = null;
export function findTools() {
  if (tools) return tools;
  const builds = ffmpegBuilds();
  let pick = null;
  for (const b of builds) if (nvencWorks(b.ffmpeg)) { pick = b; break; }
  nvenc = !!pick;
  pick = pick || builds[0] || { ffmpeg: null, ffprobe: null };
  tools = { ffmpeg: pick.ffmpeg, ffprobe: pick.ffprobe || builds.find((b) => b.ffprobe)?.ffprobe || null };
  if (pick.ffmpeg) console.log(`FFmpeg: ${pick.ffmpeg}${nvenc ? " (GPU encoding)" : " (no GPU encoding)"}`);
  return tools;
}

export function ffmpegPath() {
  const t = findTools();
  if (!t.ffmpeg) throw new Error("FFmpeg was not found. Run setup.cmd (it installs FFmpeg with winget).");
  return t.ffmpeg;
}

export function ffprobePath() {
  const t = findTools();
  if (!t.ffprobe) throw new Error("ffprobe was not found. Run setup.cmd.");
  return t.ffprobe;
}

// True when the FFmpeg in use can encode on an NVIDIA GPU (tested once with a tiny encode).
export function hasNvenc() {
  findTools();
  return nvenc;
}

// Runs a program and collects its output. onStderr gets each stderr line (for progress).
// signal: an object with .cancelled and .children (a Set) so a job can kill its processes.
export function run(cmd, args, { cwd, onStderr, onStdout, signal, binary = false, input } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.cancelled) return reject(new CancelledError());
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    signal?.children?.add(child);
    const out = [];
    let err = "";
    let lineBuf = "";
    child.stdout.on("data", (d) => { if (onStdout) onStdout(d); else out.push(d); });
    child.stderr.on("data", (d) => {
      const s = d.toString();
      err += s;
      if (err.length > 200000) err = err.slice(-100000);
      if (onStderr) {
        lineBuf += s;
        const parts = lineBuf.split(/\r|\n/);
        lineBuf = parts.pop();
        for (const line of parts) if (line) onStderr(line);
      }
    });
    if (input !== undefined) { child.stdin.end(input); }
    child.on("error", (e) => { signal?.children?.delete(child); reject(e); });
    child.on("close", (code) => {
      signal?.children?.delete(child);
      if (signal?.cancelled) return reject(new CancelledError());
      if (code !== 0) {
        // the real cause, without FFmpeg's closing lines that follow every error
        const noise = /Task finished with error|Terminating thread|Could not open encoder|Nothing was written|Error while filtering|Conversion failed/;
        const lines = err.trim().split(/\r?\n/);
        const useful = lines.filter((l) => !noise.test(l));
        const tail = (useful.length ? useful : lines).slice(-6).join("\n");
        return reject(new Error(`${path.basename(cmd)} failed (${code}): ${tail}`));
      }
      const buf = Buffer.concat(out);
      resolve({ stdout: binary ? buf : buf.toString(), stderr: err });
    });
  });
}

export class CancelledError extends Error {
  constructor() { super("Cancelled"); this.cancelled = true; }
}

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

// Writes JSON through a temp file, so a crash never leaves half a file.
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

export function newId(prefix = "") {
  return prefix + crypto.randomBytes(5).toString("hex");
}

export function hash(value) {
  return crypto.createHash("sha1").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex").slice(0, 16);
}

export const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".mts", ".m2ts", ".mkv", ".mxf", ".avi", ".webm", ".3gp"]);
export const AUDIO_EXT = new Set([".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".aif", ".aiff", ".wma"]);
export const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"]);
export const MODEL_EXT = new Set([".glb", ".gltf", ".obj", ".stl"]);

export function mediaKindOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (IMAGE_EXT.has(ext)) return "image";
  if (MODEL_EXT.has(ext)) return "model";
  return null;
}

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// Local network addresses for the phone link (192.168.x first).
export function lanAddresses() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V/i.test(name)) continue;
      list.push(a.address);
    }
  }
  const rank = (ip) => (ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : ip.startsWith("172.") ? 2 : 3);
  return list.sort((a, b) => rank(a) - rank(b));
}
