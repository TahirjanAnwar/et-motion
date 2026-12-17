// Small helpers shared by the server parts: paths, FFmpeg, child processes, JSON files.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")).version;

let tools = null;

// Finds ffmpeg/ffprobe: the PATH first, then the winget folder (Gyan.FFmpeg).
export function findTools() {
  if (tools) return tools;
  const exe = process.platform === "win32" ? ".exe" : "";
  const found = {};
  for (const name of ["ffmpeg", "ffprobe"]) {
    let hit = null;
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      if (!dir) continue;
      const p = path.join(dir, name + exe);
      if (fs.existsSync(p)) { hit = p; break; }
    }
    if (!hit && process.platform === "win32") {
      const base = path.join(os.homedir(), "AppData/Local/Microsoft/WinGet/Packages");
      try {
        for (const pkg of fs.readdirSync(base).filter((d) => d.startsWith("Gyan.FFmpeg")).sort().reverse()) {
          const pkgDir = path.join(base, pkg);
          for (const sub of fs.readdirSync(pkgDir).filter((d) => d.startsWith("ffmpeg-")).sort().reverse()) {
            const p = path.join(pkgDir, sub, "bin", name + exe);
            if (fs.existsSync(p)) { hit = p; break; }
          }
          if (hit) break;
        }
      } catch { /* no winget folder */ }
    }
    found[name] = hit;
  }
  tools = found;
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

let nvenc = null;
// True when this FFmpeg can encode on an NVIDIA GPU (tested once with a tiny encode).
export function hasNvenc() {
  if (nvenc !== null) return nvenc;
  try {
    execFileSync(ffmpegPath(), ["-v", "error", "-f", "lavfi", "-i", "color=black:s=256x144:d=0.2", "-c:v", "h264_nvenc", "-f", "null", "-"],
      { stdio: "ignore", timeout: 20000, windowsHide: true });
    nvenc = true;
  } catch { nvenc = false; }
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

export function mediaKindOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (IMAGE_EXT.has(ext)) return "image";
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
