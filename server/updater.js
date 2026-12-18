// Updates of an installed copy (Windows installer, Mac app): the newest release on GitHub.
// Windows: its installer is downloaded, checked (size and SHA-256 from GitHub) and run quietly; it
// replaces the app and starts it again (/relaunch=1, tools/installer/et-motion.iss), and the open window
// reloads. Mac: the dmg for this Mac is downloaded into Downloads and opened, to drag into Applications.
// A git copy updates with git pull instead (main.js).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { VERSION, RELEASES_URL, writeJson } from "./util.js";

// tests point these at a local server and keep the installer from running
const API = process.env.ET_MOTION_UPDATE_API || "https://api.github.com/repos/TahirjanAnwar/et-motion/releases/latest";
const DRY_RUN = process.env.ET_MOTION_UPDATE_DRYRUN === "1";
const CACHE_MS = 30 * 60 * 1000;     // GitHub allows 60 questions an hour without an account

let cache = null;

// a > b for versions like "0.14.1" / "v0.14.1"
export function newer(a, b) {
  const p = (v) => String(v || "").replace(/^v/i, "").split(/[.-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// the file of a release for this computer
function assetFor(rel) {
  const want = process.platform === "win32" ? /-win-x64\.exe$/i
    : process.platform === "darwin" ? (process.arch === "arm64" ? /-mac-arm64\.dmg$/i : /-mac-x64\.dmg$/i) : null;
  return want ? (rel.assets || []).find((a) => want.test(a.name)) || null : null;
}

async function latest(force = false) {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.rel;
  const r = await fetch(API, { headers: { "User-Agent": "ET-MOTION/" + VERSION, Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  const rel = await r.json();
  cache = { at: Date.now(), rel };
  return rel;
}

// {packaged, available, version (the newest), current, page, size}
export async function checkUpdate(force = false) {
  const base = { packaged: true, current: VERSION, page: RELEASES_URL };
  try {
    const rel = await latest(force);
    const asset = assetFor(rel);
    const version = String(rel.tag_name || "").replace(/^v/i, "");
    return { ...base, version, page: rel.html_url || RELEASES_URL, available: !!asset && newer(version, VERSION), size: asset?.size || 0 };
  } catch (e) {
    return { ...base, available: false, error: e.message };
  }
}

// Downloads the new installer / dmg (progress 0..1 to job), checks it, then runs it (Windows: the app
// closes; the installer starts the new version) or opens it (Mac). Returns what happened.
export async function installUpdate(dataDir, job) {
  const rel = await latest(true);
  const asset = assetFor(rel);
  const version = String(rel.tag_name || "").replace(/^v/i, "");
  if (!asset || !newer(version, VERSION)) throw new Error("There is no newer version.");
  const dir = process.platform === "darwin" ? path.join(os.homedir(), "Downloads") : path.join(os.tmpdir(), "ET-MOTION-update");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, asset.name), part = file + ".part";
  const r = await fetch(asset.browser_download_url, { headers: { "User-Agent": "ET-MOTION/" + VERSION } });
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`);
  const total = asset.size || Number(r.headers.get("content-length")) || 0;
  const sha = crypto.createHash("sha256");
  let got = 0, shown = 0;
  const src = Readable.fromWeb(r.body);
  src.on("data", (b) => {
    if (job?.signal?.cancelled) { src.destroy(Object.assign(new Error("Cancelled"), { cancelled: true })); return; }
    sha.update(b); got += b.length;
    if (total && got - shown > total / 100) { shown = got; try { job?.progress(Math.min(0.99, got / total), "download"); } catch { /* cancelled: stops at the next piece */ } }
  });
  try { await pipeline(src, fs.createWriteStream(part)); }
  catch (e) { fs.rmSync(part, { force: true }); throw e; }
  if (total && got !== total) { fs.rmSync(part, { force: true }); throw new Error("The download was cut off. Please try again."); }
  const want = String(asset.digest || "").replace(/^sha256:/i, "").toLowerCase();
  if (want && sha.digest("hex") !== want) { fs.rmSync(part, { force: true }); throw new Error("The download is damaged. Please try again."); }
  fs.rmSync(file, { force: true });
  fs.renameSync(part, file);

  if (process.platform === "win32") {
    const args = ["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/relaunch=1"];
    // the new server finds this and lets the open window reload instead of opening another one
    writeJson(path.join(dataDir, "update-pending.json"), { from: VERSION, to: version, at: Date.now() });
    if (DRY_RUN) return { dryRun: true, file, args, version };
    spawn(file, args, { detached: true, stdio: "ignore", windowsHide: false }).unref();
    setTimeout(() => process.exit(0), 1500);       // let go of the app's files for the installer
    return { restarting: true, version };
  }
  if (DRY_RUN) return { dryRun: true, file, version };
  spawn("open", [file], { detached: true, stdio: "ignore" }).unref();
  return { opened: true, file, version };
}

// At start: true when this start comes right after an update (the old window reloads by itself).
export function afterUpdate(dataDir) {
  const f = path.join(dataDir, "update-pending.json");
  try {
    const m = JSON.parse(fs.readFileSync(f, "utf8"));
    fs.rmSync(f, { force: true });
    return Date.now() - (m.at || 0) < 10 * 60 * 1000;
  } catch { return false; }
}
