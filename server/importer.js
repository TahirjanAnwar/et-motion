// The Import page's server side: the places at the left (home folders, drives, cloud folders), a small
// picture and the length of a file before it is imported, and copying files somewhere first.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { run, ffmpegPath, ffprobePath, mediaKindOf, hash, CancelledError } from "./util.js";

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// Home, Desktop, Documents … (when they are kept in OneDrive, that copy), the drives, the cloud folders.
export function places() {
  const home = os.homedir(), win = process.platform === "win32", mac = process.platform === "darwin";
  const od = [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial].filter((p) => p && isDir(p));
  const pick = (name) => [path.join(home, name), ...od.map((o) => path.join(o, name))].find(isDir) || null;
  const local = [["home", home], ["desktop", pick("Desktop")], ["documents", pick("Documents")], ["downloads", pick("Downloads")],
    ["videos", pick(mac ? "Movies" : "Videos")], ["music", pick("Music")], ["pictures", pick("Pictures")]]
    .filter(([, p]) => p && isDir(p)).map(([key, p]) => ({ key, path: p }));
  const devices = [];
  if (win) {
    for (const l of "CDEFGHIJKLMNOPQRSTUVWXYZ") { const d = `${l}:\\`; try { fs.accessSync(d); devices.push({ name: `${l}:`, path: d }); } catch { /* none */ } }
  } else {
    const roots = mac ? ["/Volumes"] : [path.join("/media", os.userInfo().username), "/mnt"];
    for (const r of roots) { try { for (const n of fs.readdirSync(r)) if (isDir(path.join(r, n))) devices.push({ name: n, path: path.join(r, n) }); } catch { /* none */ } }
    if (!mac) devices.unshift({ name: "/", path: "/" });
  }
  const cloud = [];
  for (const o of [...new Set(od)]) cloud.push({ name: path.basename(o), path: o });
  if (mac) { const cs = path.join(home, "Library", "CloudStorage"); try { for (const n of fs.readdirSync(cs)) if (isDir(path.join(cs, n))) cloud.push({ name: n.replace(/-.*$/, ""), path: path.join(cs, n) }); } catch { /* none */ } }
  return { local, devices, cloud };
}

// At most a few FFmpeg runs at once for pictures and lengths; each one may take 20 s.
let busy = 0;
const waiting = [];
async function limited(fn) {
  if (busy >= 3) await new Promise((ok) => waiting.push(ok));
  busy++;
  try { return await fn(); } finally { busy--; waiting.shift()?.(); }
}
function runFor(cmd, args, ms = 20000) {
  const signal = { cancelled: false, children: new Set() };
  const timer = setTimeout(() => { signal.cancelled = true; for (const c of signal.children) c.kill(); }, ms);
  return run(cmd, args, { signal }).finally(() => clearTimeout(timer));
}

// A small JPEG of a video (a frame one second in) or a picture, kept in the cache. Returns its path.
export async function fileThumb(dataDir, file) {
  const f = path.resolve(file), kind = mediaKindOf(f);
  if (kind !== "video" && kind !== "image") return null;
  const st = fs.statSync(f);
  const dir = path.join(dataDir, "cache", "fsthumbs");
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, hash(`${f}|${st.size}|${st.mtimeMs}`) + ".jpg");
  if (fs.existsSync(out)) return out;
  const make = (ss) => runFor(ffmpegPath(), ["-hide_banner", "-v", "error", "-nostdin", "-y", ...(ss ? ["-ss", String(ss)] : []), "-i", f,
    "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "5", out]);
  await limited(async () => {
    try { await make(kind === "video" ? 1 : 0); } catch { /* too short or odd: the first frame */ }
    if (!fs.existsSync(out) || !fs.statSync(out).size) await make(0);
  });
  return fs.existsSync(out) ? out : null;
}

// The length (seconds) of a video or sound file, remembered while the app runs.
const lengths = new Map();
export async function fileLength(file) {
  const f = path.resolve(file), kind = mediaKindOf(f);
  if (kind !== "video" && kind !== "audio") return null;
  const st = fs.statSync(f), key = `${f}|${st.size}|${st.mtimeMs}`;
  if (lengths.has(key)) return lengths.get(key);
  const d = await limited(async () => {
    const r = await runFor(ffprobePath(), ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", f], 15000);
    return Number(String(r.stdout).trim()) || null;
  });
  lengths.set(key, d);
  return d;
}

// Copies the files (and the media in the folders) into `to` before they are imported; a file that is
// already there with the same size is not copied again. Returns the copies' paths.
export async function copyMedia(paths, to, list, job, { from = 0, upto = 0.5 } = {}) {
  fs.mkdirSync(to, { recursive: true });
  const pairs = [];
  for (const p of paths) {
    if (isDir(p)) for (const f of list(p)) pairs.push([f, path.join(to, path.basename(p), path.relative(p, f))]);
    else pairs.push([p, path.join(to, path.basename(p))]);
  }
  const total = pairs.reduce((s, [a]) => s + (fs.statSync(a).size || 1), 0) || 1;
  let done = 0;
  const out = [];
  for (const [a, b] of pairs) {
    if (job?.signal?.cancelled) throw new CancelledError();
    const size = fs.statSync(a).size;
    job?.progress(from + ((upto - from) * done) / total, "copy " + path.basename(a));
    const same = fs.existsSync(b) && fs.statSync(b).size === size;
    if (!same) {
      fs.mkdirSync(path.dirname(b), { recursive: true });
      await fs.promises.copyFile(a, b + ".part");
      fs.renameSync(b + ".part", b);
    }
    done += size || 1;
    out.push(b);
  }
  return out;
}
