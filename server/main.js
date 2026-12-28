// ET-MOTION server: serves the page, the media files and the API, runs the jobs, and opens the app window.
// Usage: node server/main.js [--port 7870] [--no-window] [--data DIR]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { APP_DIR, VERSION, PACKAGED, RELEASES_URL, openUrl, findTools, hasNvenc, readJson, mediaKindOf, lanAddresses, run } from "./util.js";
import { recentLog, saveBugReport, sendBugReport, issuePage } from "./bugs.js";   // first: it keeps the error log
import { Settings, LANGS } from "./settings.js";
import { Jobs, Events } from "./jobs.js";
import { Projects } from "./project.js";
import { probe, scan, loadScan, levelAt, listMediaFiles, cacheDir } from "./media.js";
import { analyzeMusic, fitMusic } from "./music.js";
import { nestView, nestsIn, nestSig } from "../web/js/nest.js";
import { renderProject, renderStill, overlayPlan, missingOverlayFrames, overlayDir, pruneCache, rangeFrames } from "./render.js";
import { deliverOf, deliverExt } from "../web/js/deliver.js";
import { loadPlugins, publicInfo, PLUGINS_DIR } from "./plugins.js";
import { syncMedia } from "./sync.js";
import { analyzeShake, loadStab, stabKey, trackPoints } from "./track.js";
import { modelInfo, downloadModel, hasModel, MODELS } from "./ai.js";
import { makeMatte, matteKey, seqMeta, seqDir } from "./matte.js";
import { makeErase, eraseKey, eraseSpec } from "./erase.js";
import { makeSky, skyKey } from "./sky.js";
import { makeDepth, depthKey } from "./depth.js";
import { skyPreset, pictureInfo, SKY_IDS } from "./skies.js";
import * as util from "./util.js";
import { checkUpdate, installUpdate, afterUpdate } from "./updater.js";
import { places, fileThumb, fileLength, copyMedia } from "./importer.js";
import { pipeline } from "node:stream";

// ---------- options ----------
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
const PORT = Number(opt("--port", process.env.ET_MOTION_PORT || 7870));
const NO_WINDOW = argv.includes("--no-window");
const settings = new Settings(opt("--data", undefined));
const events = new Events();
const jobs = new Jobs(events);
const projects = new Projects(settings, events);
const ctx = { settings, events, jobs, projects, dataDir: settings.dataDir };

// ---------- helpers ----------
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".mp4": "video/mp4", ".m4v": "video/mp4",
  ".mov": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska", ".mts": "video/mp2t", ".m2ts": "video/mp2t",
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac",
  ".ogg": "audio/ogg", ".opus": "audio/ogg", ".cube": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8",
};

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function sendJson(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
  res.end(body);
}

function readBody(req, limit = 30 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (d) => {
      size += d.length;
      if (size > limit) { reject(new HttpError(413, "Too large")); req.destroy(); return; }
      chunks.push(d);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const b = await readBody(req);
  if (!b.length) return {};
  try { return JSON.parse(b.toString("utf8")); } catch { throw new HttpError(400, "Bad JSON"); }
}

// Sends a file, with Range support (video seeking).
function sendFile(req, res, file, { cache = "no-cache" } = {}) {
  let st;
  try { st = fs.statSync(file); } catch { throw new HttpError(404, "Not found"); }
  if (!st.isFile()) throw new HttpError(404, "Not found");
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  const range = req.headers.range;
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": cache, "Last-Modified": st.mtime.toUTCString() };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m?.[1] ? Number(m[1]) : 0;
    let end = m?.[2] ? Number(m[2]) : st.size - 1;
    if (!m?.[1] && m?.[2]) { start = Math.max(0, st.size - Number(m[2])); end = st.size - 1; }
    if (start >= st.size || end < start) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }); return res.end(); }
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
    if (req.method === "HEAD") return res.end();
    send(fs.createReadStream(file, { start, end, highWaterMark: PIECE }), res);
  } else {
    res.writeHead(200, { ...headers, "Content-Length": st.size });
    if (req.method === "HEAD") return res.end();
    send(fs.createReadStream(file, { highWaterMark: PIECE }), res);
  }
}
// 1 MB pieces (Node's 64 KB make a disk jump about when several clips are read at once), and the file is
// closed when the page stops reading, as it does at every jump in a video.
const PIECE = 1 << 20;
const send = (from, res) => pipeline(from, res, () => {});

const isLocal = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function pcOnly(req) { if (!isLocal(req)) throw new HttpError(403, "Only on the computer"); }

// ---------- importing media into a project ----------
async function importFiles(projectId, files, job, { from = 0, to = 1 } = {}) {
  const p = projects.load(projectId);
  const known = new Map(Object.values(p.media).map((m) => [m.path.toLowerCase(), m]));
  const added = [];
  const results = [];
  for (let i = 0; i < files.length; i++) {
    const f = path.resolve(files[i]);
    job.progress(from + ((to - from) * i) / files.length, path.basename(f));
    let m = known.get(f.toLowerCase());
    if (!m) {
      try { m = await probe(f); } catch (e) { console.warn("skip", f, e.message); continue; }
      added.push(m);
      known.set(f.toLowerCase(), m);
    }
    // a file whose scan fails once more is still imported (it only misses its small pictures)
    for (let k = 0; k < 2; k++) {
      try {
        await scan(settings.dataDir, m, { signal: job.signal, onProgress: (q) => job.progress(from + ((to - from) * (i + q)) / files.length) });
        break;
      } catch (e) {
        if (e.cancelled || job.signal?.cancelled) throw e;
        console.warn("scan", path.basename(f), e.message);
      }
    }
    results.push(m);
  }
  if (added.length) {
    // another import may have added the same file meanwhile: keep that one, not a second copy
    const same = new Map();
    await projects.update(projectId, (proj) => {
      const have = new Map(Object.values(proj.media).map((m) => [m.path.toLowerCase(), m]));
      for (const m of added) {
        const old = have.get(m.path.toLowerCase());
        if (old) same.set(m.id, old); else { proj.media[m.id] = m; have.set(m.path.toLowerCase(), m); }
      }
    });
    return results.map((m) => same.get(m.id) || m);
  }
  return results;
}

// ---------- plugins ----------
const pluginRoutes = new Map();
function makePluginApi(entry) {
  return {
    id: entry.id, dir: entry.dir, appVersion: VERSION, dataDir: settings.dataDir,
    jobs, projects, settings, events,
    media: { probe, scan, loadScan, levelAt, listMediaFiles, cacheDir },
    music: { analyzeMusic, fitMusic },
    util,
    importFiles,
    projectDir: (id) => projects.dir(id),
    route(method, sub, handler) {
      pluginRoutes.set(`${method.toUpperCase()} /api/plugins/${entry.id}/${sub.replace(/^\//, "")}`, handler);
    },
  };
}
const plugins = await loadPlugins(makePluginApi);

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "$");
  routes.push({ method, re, keys, handler });
};

route("GET", "/api/info", (req) => ({
  app: "ET-MOTION", version: VERSION, local: isLocal(req), langs: LANGS, settings: settings.public(),
  plugins: plugins.map(publicInfo), tools: { ffmpeg: !!findTools().ffmpeg, nvenc: hasNvenc() },
  system: { os: `${os.type()} ${os.release()}`, arch: os.arch(), node: process.version, cpus: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30) },
}));

route("POST", "/api/settings", async (req) => {
  const b = await readJsonBody(req);
  if (b.projectsDir !== undefined) pcOnly(req);
  return settings.update(b);
});

// Folder browser (the page cannot see paths, so the server lists folders and files).
route("GET", "/api/fs", (req, q) => {
  const p = q.get("path") || "";
  const want = (q.get("kinds") || "video,audio,image").split(",");
  if (!p) {
    if (process.platform === "win32") {
      const drives = [];
      for (const l of "CDEFGHIJKLMNOPQRSTUVWXYZ") { const d = `${l}:\\`; try { fs.accessSync(d); drives.push({ name: `${l}:`, path: d, dir: true }); } catch { /* none */ } }
      return { path: "", parent: null, entries: drives, recent: settings.values.recentFolders };
    }
    return { path: "/", parent: null, entries: [{ name: "/", path: "/", dir: true }], recent: settings.values.recentFolders };
  }
  const dir = path.resolve(p);
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw new HttpError(404, "Cannot open folder"); }
  const entries = [];
  for (const e of list) {
    if (e.name.startsWith(".") || e.name.startsWith("$")) continue;
    const full = path.join(dir, e.name);
    let st = null;
    try { st = fs.statSync(full); } catch { /* gone or no access */ }
    if (e.isDirectory()) entries.push({ name: e.name, path: full, dir: true, mtime: st?.mtimeMs || 0 });
    else {
      const k = mediaKindOf(full) || (e.name.toLowerCase().endsWith(".cube") ? "lut" : /\.(xml|fcpxml|edl|otio)$/i.test(e.name) ? "timeline" : null);
      if (k && (want.includes(k))) entries.push({ name: e.name, path: full, dir: false, kind: k, size: st?.size || 0, mtime: st?.mtimeMs || 0 });
    }
  }
  entries.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true })));
  const parent = path.dirname(dir) === dir ? "" : path.dirname(dir);
  return { path: dir, parent, entries, recent: settings.values.recentFolders };
});

route("GET", "/api/projects", () => projects.list());
route("POST", "/api/projects", async (req) => {
  const b = await readJsonBody(req);
  const p = projects.create(String(b.name || "").slice(0, 80) || "Untitled");
  settings.update({ lastProject: p.id });
  return p;
});
route("GET", "/api/projects/:id", (req, q, { id }) => projects.load(id));
route("POST", "/api/projects/:id/save-as", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const p = projects.saveAs(id, String(b.name || "").trim().slice(0, 80) || "Untitled", b.project && typeof b.project === "object" ? b.project : null);
  settings.update({ lastProject: p.id });
  return p;
});
route("PUT", "/api/projects/:id", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  if (!b.project) throw new HttpError(400, "No project");
  try { return projects.save(id, b.project, { rev: b.rev, source: b.source }); }
  catch (e) { if (e.status === 409) return { conflict: true, current: e.current }; throw e; }
});
route("DELETE", "/api/projects/:id", (req, q, { id }) => { pcOnly(req); projects.remove(id); return { ok: true }; });

// Project versions (File → Project versions)
route("GET", "/api/projects/:id/versions", (req, q, { id }) => ({ versions: projects.listVersions(id), autosave: settings.values.autosave }));
route("POST", "/api/projects/:id/versions", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  return { file: projects.keepVersion(id, projects.load(id), { force: true, label: b.label }) };
});
route("GET", "/api/projects/:id/versions/:file", (req, q, { id, file }) => projects.readVersion(id, file));
route("DELETE", "/api/projects/:id/versions/:file", (req, q, { id, file }) => { projects.deleteVersion(id, file); return { ok: true }; });

route("POST", "/api/projects/:id/import", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const kinds = ["video", "audio", "image", "model"];
  const list = (dir) => listMediaFiles(dir, kinds);
  const paths = [];
  for (const p of b.paths || []) {
    try {
      if (fs.statSync(p).isDirectory()) paths.push(...list(p));
      else paths.push(p);
    } catch { /* skip */ }
  }
  if (b.folder) settings.update({ folder: b.folder });
  if (!paths.length) throw new HttpError(400, "No usable files");
  // Import page → Copy media: the files go to that folder first and the copies are imported
  const copyTo = typeof b.copyTo === "string" && b.copyTo && isLocal(req) ? path.resolve(b.copyTo) : null;
  const job = jobs.start("import", `Import ${paths.length}`, async (j) => {
    let files = paths;
    if (copyTo) files = await copyMedia((b.paths || []).filter((p) => fs.existsSync(p)), copyTo, list, j, { from: 0, upto: 0.5 });
    const ms = await importFiles(id, files, j, copyTo ? { from: 0.5, to: 1 } : undefined);
    return { media: ms.map((m) => m.id) };
  }, { project: id });
  return { job: job.id };
});

// The Import page: places at the left, starred folders, a small picture and the length of a file.
route("GET", "/api/places", () => ({ ...places(), favorites: settings.values.importFavorites || [], recent: settings.values.recentFolders }));
route("POST", "/api/places/favorites", async (req) => {
  const b = await readJsonBody(req);
  settings.update({ importFavorites: Array.isArray(b.favorites) ? b.favorites : [] });
  return { favorites: settings.values.importFavorites || [] };
});
route("GET", "/api/fs-thumb", async (req, q, params, res) => {
  const f = await fileThumb(settings.dataDir, q.get("path") || "").catch(() => null);
  if (!f) throw new HttpError(404, "No picture");
  sendFile(req, res, f, { cache: "max-age=86400" });
});
route("GET", "/api/fs-length", async (req, q) => ({ duration: await fileLength(q.get("path") || "").catch(() => null) }));
// a video file itself (only media files), for the hover preview of the Import page
route("GET", "/api/fs-file", (req, q, params, res) => {
  const f = path.resolve(q.get("path") || "");
  if (mediaKindOf(f) !== "video") throw new HttpError(404, "Not a video");
  sendFile(req, res, f, { cache: "max-age=3600" });
});

route("GET", "/api/scan/:key", (req, q, { key }) => {
  if (!/^[0-9a-f]{16}$/.test(key)) throw new HttpError(400, "Bad key");
  const s = loadScan(settings.dataDir, key);
  if (!s) throw new HttpError(404, "Not scanned");
  return s;
});

route("GET", "/api/thumb/:key/:n", (req, q, { key, n }, res) => {
  if (!/^[0-9a-f]{16}$/.test(key) || !/^\d+$/.test(n)) throw new HttpError(400, "Bad");
  sendFile(req, res, path.join(cacheDir(settings.dataDir, key), "thumbs", `${String(n).padStart(5, "0")}.jpg`), { cache: "max-age=86400" });
});

route("GET", "/api/media/:pid/:mid", (req, q, { pid, mid }, res) => {
  const p = projects.load(pid);
  const m = p.media[mid];
  if (!m?.path) throw new HttpError(404, "No such media");      // (a nest still being made has no file yet)
  sendFile(req, res, m.path, { cache: "max-age=3600" });
});

// Files next to a 3D model (.bin parts, textures, .mtl), only inside the model's own folder.
route("GET", "/api/media/:pid/:mid/rel", (req, q, { pid, mid }, res) => {
  const p = projects.load(pid);
  const m = p.media[mid];
  if (!m || m.kind !== "model") throw new HttpError(404, "No such model");
  const dir = path.dirname(m.path);
  const f = path.resolve(dir, String(q.get("path") || "").replace(/^[/\\]+/, ""));
  if (!f.toLowerCase().startsWith(dir.toLowerCase() + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) throw new HttpError(404, "Not found");
  sendFile(req, res, f, { cache: "max-age=3600" });
});

route("GET", "/api/lut", (req, q, params, res) => {
  const p = q.get("path") || "";
  if (!p.toLowerCase().endsWith(".cube")) throw new HttpError(400, "Not a LUT");
  sendFile(req, res, p);
});

// Rendering: 1) prepare (which overlay frames are missing) 2) upload them 3) start.
route("POST", "/api/projects/:id/render/prepare", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const p0 = projects.load(id);
  const p = Array.isArray(b.tracks) ? nestView(p0, b.tracks) : p0;   // a nested sequence's own overlays
  const plan = overlayPlan(p, b.res);
  const range = Array.isArray(b.range) && b.range.length === 2 ? b.range.map(Number) : null;
  let { need } = rangeFrames(p, range);
  if (b.still !== undefined) { const Ft = Math.round(Number(b.still) * p.settings.fps); need = (f) => f === Ft; }   // Export Frame: one picture
  return { key: plan.key, W: plan.W, H: plan.H, fps: plan.fps, rev: p.rev, missing: missingOverlayFrames(projects.dir(id), plan).filter(need), total: plan.frames.length };
});

// VFX page pictures (text, colour, picture and mask nodes), drawn by the page at the export size.
route("POST", "/api/projects/:id/render/vfx-missing", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const dir = path.join(projects.dir(id), "cache", "vfx");
  const keys = (Array.isArray(b.keys) ? b.keys : []).filter((k) => /^[0-9a-f]{16}$/.test(k));
  return { missing: keys.filter((k) => !fs.existsSync(path.join(dir, k + ".png"))) };
});
route("PUT", "/api/projects/:id/render/vfx/:key", async (req, q, { id, key }) => {
  if (!/^[0-9a-f]{16}$/.test(key)) throw new HttpError(400, "Bad");
  const buf = await readBody(req, 120 * 1024 * 1024);
  if (buf.subarray(1, 4).toString() !== "PNG") throw new HttpError(400, "Not a PNG");
  const dir = path.join(projects.dir(id), "cache", "vfx");
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, key + ".png");
  fs.writeFileSync(f + ".tmp", buf);
  fs.renameSync(f + ".tmp", f);
  return { ok: true };
});

route("PUT", "/api/projects/:id/render/ov/:key/:frame", async (req, q, { id, key, frame }) => {
  if (!/^[0-9a-f]{16}$/.test(key) || !/^\d+$/.test(frame)) throw new HttpError(400, "Bad");
  const buf = await readBody(req, 80 * 1024 * 1024);
  if (buf.subarray(1, 4).toString() !== "PNG") throw new HttpError(400, "Not a PNG");
  const dir = overlayDir(projects.dir(id), key);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${String(frame).padStart(6, "0")}.png`);
  fs.writeFileSync(f + ".tmp", buf);
  fs.renameSync(f + ".tmp", f);
  return { ok: true };
});

route("POST", "/api/projects/:id/render/start", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const kind = b.kind === "preview" ? "preview" : "export";
  if (jobs.busy("render", id)) throw new HttpError(409, "A render is already running");
  const p = projects.load(id);
  if (p.stack?.length) throw new HttpError(409, NEST_OPEN);
  const dir = projects.dir(id);
  const clean = (n) => String(n || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/[. ]+$/, "").trim().slice(0, 120);
  const safe = clean(p.name) || "ET-MOTION";
  const res = Number(b.res) || (kind === "preview" ? 720 : p.settings.height);
  const deliver = kind === "export" && b.deliver ? deliverOf(b.deliver) : null;
  const range = Array.isArray(b.range) && b.range.length === 2 ? b.range.map(Number) : null;
  let out;
  if (kind === "preview") out = path.join(dir, "exports", "preview.mp4");
  else if (b.out && isLocal(req)) out = b.out;
  else {
    // the Export page: a name and a folder (any folder only from the computer itself)
    const folder = b.dir && isLocal(req) ? path.resolve(String(b.dir)) : path.join(dir, "exports");
    const base = clean(b.name) || `${safe}_${res >= 2160 ? "4K" : res + "p"}`;
    const ext = deliver ? deliverExt(deliver) : ".mp4";
    out = path.join(folder, base + ext);
    for (let i = 2; b.unique !== false && fs.existsSync(out) && i < 1000; i++) out = path.join(folder, `${base}_${i}${ext}`);
  }
  const title = kind === "preview" ? "Preview" : b.name ? `Export ${clean(b.name)}` : `Export ${res}p`;
  const job = jobs.start("render", title, async (j) => {
    const r = await renderProject(ctx, p, dir, { res, ovKey: b.ovKey, out, kind, range, deliver }, j);
    pruneCache(dir);
    const rel = path.relative(path.join(dir, "exports"), r.file);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) r.url = `/api/projects/${id}/exports/${encodeURIComponent(rel)}?v=${Date.now()}`;
    return { ...r, kind };
  }, { project: id });
  return { job: job.id, out };
});

// Export Frame: one frame at full size as a picture (the Export Frame window).
route("POST", "/api/projects/:id/render/still", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const p = projects.load(id);
  if (p.stack?.length) throw new HttpError(409, NEST_OPEN);
  const dir = projects.dir(id);
  const clean = (n) => String(n || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/[. ]+$/, "").trim().slice(0, 120);
  const jpg = b.format === "jpg";
  const res = Number(b.res) || p.settings.height;
  const folder = b.dir && isLocal(req) ? path.resolve(String(b.dir)) : path.join(dir, "exports");
  const base = clean(b.name) || clean(p.name) || "Frame";
  const ext = jpg ? ".jpg" : ".png";
  let out = path.join(folder, base + ext);
  for (let i = 2; fs.existsSync(out) && i < 1000; i++) out = path.join(folder, `${base}_${i}${ext}`);
  const job = jobs.start("render", `Frame ${path.basename(out)}`, async (j) => {
    const r = await renderStill(ctx, p, dir, { res, ovKey: b.ovKey, t: Number(b.t) || 0, out, jpg }, j);
    const rel = path.relative(path.join(dir, "exports"), r.file);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) r.url = `/api/projects/${id}/exports/${encodeURIComponent(rel)}?v=${Date.now()}`;
    return r;
  }, { project: id });
  return { job: job.id, out };
});

// ---------- nested sequences ----------
const NEST_OPEN = "A nested sequence is open. Go back to the main sequence first (the bar above the timeline).";

// Renders a nested sequence (its tracks come with the request) to <project>/nests/<nid>_<sig>.mp4.
// The job's result is the media record for it (id b.media); the page puts it in the project, so the
// server never changes the project while the page may be saving it.
route("POST", "/api/projects/:id/nest/render", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const nid = String(b.nid || ""), mid = String(b.media || "");
  if (!/^n[0-9a-f]{10}$/.test(nid) || !/^m[0-9a-z]{6,24}$/.test(mid)) throw new HttpError(400, "Bad nest id");
  if (!Array.isArray(b.tracks) || !b.tracks.length) throw new HttpError(400, "No tracks");
  if (jobs.busy("render", id)) throw new HttpError(409, "A render is already running");
  const p = projects.load(id);
  const dir = projects.dir(id);
  // a nest cannot be inside itself (also not through other nests)
  if (nestsIn(p, b.tracks).has(nid) || b.tracks.some((tr) => (tr.clips || []).some((c) => c.media === mid))) throw new HttpError(400, "A nested sequence cannot be put inside itself.");
  const view = nestView(p, b.tracks);
  const sig = nestSig(p, b.tracks);
  const name = String(b.name || "Nest").replace(/[<>:"/\\|?*\x00-\x1f]/g, "").trim().slice(0, 80) || "Nest";
  const ndir = path.join(dir, "nests");
  const out = path.join(ndir, `${nid}_${sig}.mp4`);
  const job = jobs.start("render", `Nest: ${name}`, async (j) => {
    if (!fs.existsSync(out)) {
      await renderProject(ctx, view, dir, { res: p.settings.height, ovKey: b.ovKey, out, kind: "export", normalize: false }, j);
      // older renders of this nest are not needed any more
      for (const f of fs.readdirSync(ndir)) if (f.startsWith(nid + "_") && path.join(ndir, f) !== out) fs.rm(path.join(ndir, f), { force: true }, () => {});
    }
    j.progress(0.98, "media");
    const rec = await probe(out);
    await scan(settings.dataDir, rec, { signal: j.signal });
    return { media: { ...rec, id: mid, name: name + ".mp4", nest: nid }, sig };
  }, { project: id });
  return { job: job.id };
});

// Where exports go when no folder is chosen.
route("GET", "/api/projects/:id/export-dir", (req, q, { id }) => ({ dir: path.join(projects.dir(id), "exports"), local: isLocal(req) }));

// Shows a rendered file in Explorer / Finder.
route("POST", "/api/projects/:id/reveal-file", async (req, q, { id }) => {
  pcOnly(req);
  const b = await readJsonBody(req);
  const f = path.resolve(String(b.file || ""));
  if (!/\.(mp4|mov|m4a|wav)$/i.test(f) || !fs.existsSync(f)) throw new HttpError(404, "Not found");
  if (process.platform === "win32") spawn("explorer.exe", [`/select,"${f}"`], { detached: true, stdio: "ignore", windowsVerbatimArguments: true }).unref();
  else if (process.platform === "darwin") spawn("open", ["-R", f], { detached: true, stdio: "ignore" }).unref();
  else spawn("xdg-open", [path.dirname(f)], { detached: true, stdio: "ignore" }).unref();
  return { ok: true };
});

route("GET", "/api/projects/:id/exports/:file", (req, q, { id, file }, res) => {
  const name = decodeURIComponent(file);
  if (name.includes("/") || name.includes("\\") || name.includes("..")) throw new HttpError(400, "Bad name");
  sendFile(req, res, path.join(projects.dir(id), "exports", name));
});

// ---------- Home: the plans (a to-do list per project) and the Inspiration board ----------
const homeFile = () => path.join(settings.dataDir, "home.json");
const inspDir = () => path.join(settings.dataDir, "inspiration");
const PIC_RE = /^[a-f0-9]{16}\.(jpe?g|png|webp|gif|bmp)$/i;
function loadHome() {
  const d = readJson(homeFile()) || {};
  return { plans: d.plans && typeof d.plans === "object" && !Array.isArray(d.plans) ? d.plans : {}, ideas: Array.isArray(d.ideas) ? d.ideas : [] };
}
route("GET", "/api/home", () => loadHome());
route("PUT", "/api/home", async (req) => {
  const b = await readJsonBody(req);
  const d = loadHome();
  if (b.plans && typeof b.plans === "object" && !Array.isArray(b.plans)) d.plans = b.plans;
  if (Array.isArray(b.ideas)) d.ideas = b.ideas;
  const tmp = homeFile() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(d, null, 1));
  fs.renameSync(tmp, homeFile());
  // pictures no idea uses any more are deleted (not ones copied in the last minutes: their idea may be on its way)
  const used = new Set(d.ideas.map((x) => x?.file).filter(Boolean));
  try {
    for (const f of fs.readdirSync(inspDir())) {
      const full = path.join(inspDir(), f);
      if (PIC_RE.test(f) && !used.has(f) && Date.now() - fs.statSync(full).mtimeMs > 10 * 60 * 1000) fs.rmSync(full, { force: true });
    }
  } catch { /* no folder yet */ }
  return { ok: true };
});
// A picture from the computer for the Inspiration board: a copy is kept, so it stays when the file moves.
route("POST", "/api/home/picture", async (req) => {
  pcOnly(req);
  const b = await readJsonBody(req);
  const f = path.resolve(String(b.path || ""));
  const ext = (f.match(/\.(jpe?g|png|webp|gif|bmp)$/i) || [])[1];
  if (!ext) throw new HttpError(400, "Not a picture");
  let st;
  try { st = fs.statSync(f); } catch { throw new HttpError(404, "File not found"); }
  if (!st.isFile() || st.size > 60 * 1024 * 1024) throw new HttpError(400, "Not a picture");
  fs.mkdirSync(inspDir(), { recursive: true });
  const file = Array.from({ length: 16 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("") + "." + ext.toLowerCase();
  fs.copyFileSync(f, path.join(inspDir(), file));
  const now = new Date();
  fs.utimesSync(path.join(inspDir(), file), now, now);
  return { file };
});
route("GET", "/api/home/picture/:file", (req, q, { file }, res) => {
  const name = decodeURIComponent(file);
  if (!PIC_RE.test(name)) throw new HttpError(400, "Bad name");
  sendFile(req, res, path.join(inspDir(), name), { cache: "max-age=86400" });
});

// The text of a timeline file (XML, FCPXML, EDL, OTIO) picked in the file browser, for File → Import timeline.
route("POST", "/api/read-timeline", async (req) => {
  pcOnly(req);
  const b = await readJsonBody(req);
  const f = path.resolve(String(b.path || ""));
  if (!/\.(xml|fcpxml|edl|otio|json)$/i.test(f)) throw new HttpError(400, "Not a timeline file");
  let st;
  try { st = fs.statSync(f); } catch { throw new HttpError(404, "File not found"); }
  if (!st.isFile() || st.size > 50 * 1024 * 1024) throw new HttpError(400, "Not a timeline file");
  return { name: path.basename(f), text: fs.readFileSync(f, "utf8") };
});

// Saves a small file made in the page (a still frame PNG, a markers CSV, a timeline) into the project's exports folder.
route("POST", "/api/projects/:id/save-file", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const name = String(b.name || "").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120);
  if (!name || name.startsWith(".") || !/\.(png|csv|txt|edl|xml|fcpxml|otio)$/i.test(name)) throw new HttpError(400, "Bad name");
  const dir = path.join(projects.dir(id), "exports");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const data = b.base64 ? Buffer.from(String(b.data || "").replace(/^data:[^,]*,/, ""), "base64") : Buffer.from(String(b.data || ""), "utf8");
  fs.writeFileSync(file, data);
  return { file, url: `/api/projects/${id}/exports/${encodeURIComponent(name)}` };
});

route("POST", "/api/projects/:id/reveal", (req, q, { id }) => {
  pcOnly(req);
  const dir = path.join(projects.dir(id), "exports");
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref();
  return { ok: true };
});

// Shows a file of the project in its folder (Explorer / Finder), with the file selected.
route("POST", "/api/projects/:id/reveal-media", async (req, q, { id }) => {
  pcOnly(req);
  const b = await readJsonBody(req);
  const m = projects.load(id).media?.[b.media];
  if (!m?.path) throw Object.assign(new Error("Not found"), { status: 404 });
  if (!fs.existsSync(m.path)) throw new Error("Missing file: " + m.path);
  if (process.platform === "win32") spawn("explorer.exe", [`/select,"${m.path}"`], { detached: true, stdio: "ignore", windowsVerbatimArguments: true }).unref();
  else if (process.platform === "darwin") spawn("open", ["-R", m.path], { detached: true, stdio: "ignore" }).unref();
  else spawn("xdg-open", [path.dirname(m.path)], { detached: true, stdio: "ignore" }).unref();
  return { ok: true };
});

// Sync by sound: finds where each file sits on the reference file's clock (the page then moves the clips).
route("POST", "/api/projects/:id/sync", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const p = projects.load(id);
  const ids = [...new Set((b.media || []).filter((m) => p.media[m]))];
  if (!p.media[b.ref] || !ids.length) throw new HttpError(400, "Nothing to sync");
  const job = jobs.start("sync", "Sync", (j) => syncMedia(settings.dataDir, p, b.ref, ids, j), { project: id });
  return { job: job.id };
});

// Stabilize: measures the camera shake of a source range (the page smooths it and sets the clip).
route("POST", "/api/projects/:id/stabilize", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const p = projects.load(id);
  const m = p.media[b.media];
  if (!m || m.kind !== "video") throw new HttpError(400, "Not a video");
  const a = Math.max(0, Number(b.a) || 0), e = Math.min(m.duration || Infinity, Number(b.b) || 0);
  if (!(e > a)) throw new HttpError(400, "Bad range");
  const key = stabKey(m, a, e);
  if (loadStab(settings.dataDir, m, key)) return { key, ready: true };
  const job = jobs.start("stabilize", "Stabilize", async (j) => { await analyzeShake(settings.dataDir, m, a, e, j); return { key }; }, { project: id });
  return { key, job: job.id };
});
route("GET", "/api/projects/:id/stab/:mid/:key", (req, q, { id, mid, key }) => {
  if (!/^[0-9a-f]{16}$/.test(key)) throw new HttpError(400, "Bad key");
  const m = projects.load(id).media[mid];
  const an = m && loadStab(settings.dataDir, m, key);
  if (!an) throw new HttpError(404, "Not analysed");
  return an;
});

// Tracker: follows one or two boxes through a clip's source, forwards or backwards.
route("POST", "/api/projects/:id/track", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const p = projects.load(id);
  const m = p.media[b.media];
  if (!m || m.kind !== "video") throw new HttpError(400, "Not a video");
  const pts = (b.points || []).slice(0, 2).map((x) => ({ x: +x.x, y: +x.y, w: +x.w, h: +x.h, sw: +x.sw, sh: +x.sh }));
  if (!pts.length || pts.some((x) => !(x.w > 2 && x.h > 2 && x.sw >= x.w && x.sh >= x.h))) throw new HttpError(400, "Bad points");
  const from = Math.max(0, Math.min(m.duration, Number(b.from) || 0)), to = Math.max(0, Math.min(m.duration, Number(b.to) || 0));
  if (Math.abs(to - from) < 0.5 / (m.fps || 25)) throw new HttpError(400, "Nothing to track");
  const job = jobs.start("track", "Track", (j) => trackPoints(m, pts, from, to, j), { project: id });
  return { job: job.id };
});

// AI models (downloaded once, when a tool first needs one).
route("GET", "/api/ai", () => ({ models: modelInfo(settings.dataDir) }));
route("POST", "/api/ai/download", async (req) => {
  pcOnly(req);
  const b = await readJsonBody(req);
  if (!MODELS[b.model]) throw new HttpError(400, "Unknown model");
  if (hasModel(settings.dataDir, b.model)) return { ready: true };
  const running = [...jobs.list.values()].find((j) => j.kind === "model" && j.model === b.model && j.status === "running");
  if (running) return { job: running.id };
  const job = jobs.start("model", MODELS[b.model].name, (j) => downloadModel(settings.dataDir, b.model, j));
  job.model = b.model;
  return { job: job.id };
});

// The source range a smart tool works on, checked.
function aiSource(b, id) {
  const p = projects.load(id);
  const m = p.media[b.media];
  if (!m || m.kind !== "video") throw new HttpError(400, "Not a video");
  const a = Math.max(0, Number(b.a) || 0), e = Math.min(m.duration || Infinity, Number(b.b) || 0);
  if (!(e > a)) throw new HttpError(400, "Bad range");
  if (e - a > 600) throw new HttpError(400, "At most 10 minutes at a time");
  return { m, a, e };
}
// Remove Background: people cut out of a source range.
route("POST", "/api/projects/:id/matte", async (req, q, { id }) => {
  const { m, a, e } = aiSource(await readJsonBody(req), id);
  const key = matteKey(m, a, e);
  if (seqMeta(settings.dataDir, m, key)) return { key, ready: true };
  if (!hasModel(settings.dataDir, "rvm")) return { need: "rvm" };
  const job = jobs.start("matte", "Remove background", async (j) => { await makeMatte(settings.dataDir, m, a, e, j); return { key }; }, { project: id });
  return { key, job: job.id };
});
// Remove Object: a shape painted out of a source range.
route("POST", "/api/projects/:id/erase", async (req, q, { id }) => {
  const b = await readJsonBody(req);
  const { m, a, e } = aiSource(b, id);
  const spec = eraseSpec(b);
  const key = eraseKey(m, a, e, spec);
  if (seqMeta(settings.dataDir, m, key)) return { key, ready: true };
  const job = jobs.start("erase", "Remove object", async (j) => { await makeErase(settings.dataDir, m, a, e, spec, j); return { key }; }, { project: id });
  return { key, job: job.id };
});
// Replace Sky: where the sky is in a source range (and how the camera moves).
route("POST", "/api/projects/:id/sky", async (req, q, { id }) => {
  const { m, a, e } = aiSource(await readJsonBody(req), id);
  const key = skyKey(m, a, e);
  if (seqMeta(settings.dataDir, m, key)) return { key, ready: true };
  if (!hasModel(settings.dataDir, "sky")) return { need: "sky" };
  const job = jobs.start("sky", "Find the sky", async (j) => { await makeSky(settings.dataDir, m, a, e, j); return { key }; }, { project: id });
  return { key, job: job.id };
});
// Cinematic Light: how near each part of a source range is.
route("POST", "/api/projects/:id/depth", async (req, q, { id }) => {
  const { m, a, e } = aiSource(await readJsonBody(req), id);
  const key = depthKey(m, a, e);
  if (seqMeta(settings.dataDir, m, key)) return { key, ready: true };
  if (!hasModel(settings.dataDir, "depth")) return { need: "depth" };
  const job = jobs.start("depth", "Find depth", async (j) => { await makeDepth(settings.dataDir, m, a, e, j); return { key }; }, { project: id });
  return { key, job: job.id };
});
// The built-in skies (drawn once, when first asked for) and a project picture used as a sky.
route("GET", "/api/skies", () => ({ skies: SKY_IDS }));
route("GET", "/api/skies/:sid", async (req, q, { sid }) => {
  const { mean, w, h } = await skyPreset(settings.dataDir, sid);
  return { mean, aspect: w / h };
});
route("GET", "/api/skies/:sid/:what", async (req, q, { sid, what }, res) => {
  if (what !== "pic" && what !== "thumb") throw new HttpError(404, "Not found");
  const sk = await skyPreset(settings.dataDir, sid);
  sendFile(req, res, what === "pic" ? sk.file : sk.thumb, { cache: "max-age=604800" });
});
route("GET", "/api/projects/:id/skyinfo/:mid", async (req, q, { id, mid }) => {
  const m = projects.load(id).media[mid];
  if (!m || m.kind !== "image") throw new HttpError(400, "Not a picture");
  const { mean } = await pictureInfo(m.path);
  return { mean, aspect: (m.width || 16) / (m.height || 9) };
});
// A result's details and its pictures (the key is a hash of what made it, so they never change).
route("GET", "/api/projects/:id/seq/:mid/:key", (req, q, { id, mid, key }) => {
  const m = projects.load(id).media[mid];
  const meta = m && seqMeta(settings.dataDir, m, key);
  if (!meta) throw new HttpError(404, "Not made");
  return meta;
});
route("GET", "/api/projects/:id/seq/:mid/:key/:n", (req, q, { id, mid, key, n }, res) => {
  if (!/^[0-9a-f]{16}$/.test(key) || !/^\d{1,6}$/.test(n)) throw new HttpError(400, "Bad name");
  const m = projects.load(id).media[mid];
  if (!m) throw new HttpError(404, "No media");
  sendFile(req, res, path.join(seqDir(settings.dataDir, m, key), `${n.padStart(6, "0")}.png`), { cache: "max-age=604800, immutable" });
});

// Bug Reporter: the server's recent errors, and saving / sending a report.
route("GET", "/api/logs", () => ({ lines: recentLog() }));
route("POST", "/api/bugs", async (req) => {
  pcOnly(req);
  const b = await readJsonBody(req);
  const { _file, ...saved } = saveBugReport(settings.dataDir, b);
  if (!b.send) return saved;
  return { ...saved, ...(await sendBugReport({ ...saved, _file })) };
});
// GitHub's page for a report opens in the computer's own browser (where one is signed in), not in the
// app's window. Its address is too long to hand to Windows, so the browser gets a short one that leads there.
route("POST", "/api/bugs/:id/open", (req, q, { id }) => {
  pcOnly(req);
  if (!issuePage(id)) throw new HttpError(404, "Not found");
  openUrl(`http://127.0.0.1:${PORT}/api/bugs/${id}/open`);
  return { ok: true };
});
route("GET", "/api/bugs/:id/open", (req, q, { id }, res) => {
  pcOnly(req);
  const to = issuePage(id);
  if (!to) throw new HttpError(404, "Not found");
  res.writeHead(302, { Location: to, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  res.end();
});
route("POST", "/api/bugs/reveal", (req) => {
  pcOnly(req);
  const dir = path.join(settings.dataDir, "bug-reports");
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref();
  return { ok: true };
});

route("GET", "/api/jobs", () => jobs.all());
route("POST", "/api/jobs/:id/cancel", (req, q, { id }) => ({ ok: jobs.cancel(id) }));

route("GET", "/api/events", (req, q, params, res) => { events.add(res, { local: isLocal(req) }); });

// Phone: a secret link (QR code) lets one phone on the same Wi-Fi use the app.
route("GET", "/api/phone", async (req) => {
  pcOnly(req);
  const { default: qrcode } = await import("qrcode-generator");
  const ip = lanAddresses()[0];
  const url = ip ? `http://${ip}:${PORT}/p/${settings.values.phone.key}` : "";
  let svg = "";
  if (url) { const qr = qrcode(0, "M"); qr.addData(url); qr.make(); svg = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true }); }
  return { enabled: settings.values.phone.enabled, url, svg, ip: ip || null };
});
route("POST", "/api/phone", async (req) => {
  pcOnly(req);
  const b = await readJsonBody(req);
  settings.values.phone.enabled = !!b.enabled;
  if (b.newKey) settings.values.phone.key = (await import("node:crypto")).randomBytes(12).toString("base64url");
  settings.save();
  setTimeout(() => listen(), 300);
  return { enabled: settings.values.phone.enabled };
});

// Updates: the app folder is a git copy; pushing to main ships an update. An installed copy (Windows
// installer, Mac app) looks at the newest GitHub release (updater.js).
route("GET", "/api/update", async (req, q) => {
  pcOnly(req);
  if (PACKAGED) return checkUpdate(q.get?.("force") === "1");
  if (!fs.existsSync(path.join(APP_DIR, ".git"))) return { available: false, reason: "not a git copy" };
  try {
    await run("git", ["fetch", "--quiet"], { cwd: APP_DIR });
    const head = (await run("git", ["rev-parse", "HEAD"], { cwd: APP_DIR })).stdout.trim();
    const up = (await run("git", ["rev-parse", "@{u}"], { cwd: APP_DIR })).stdout.trim();
    const behind = Number((await run("git", ["rev-list", "--count", "HEAD..@{u}"], { cwd: APP_DIR })).stdout.trim());
    return { available: head !== up && behind > 0, behind };
  } catch (e) { return { available: false, reason: e.message }; }
});
route("POST", "/api/open-releases", (req) => { pcOnly(req); openUrl(RELEASES_URL); return { ok: true }; });
route("POST", "/api/update", async (req) => {
  pcOnly(req);
  if (PACKAGED) {
    if (jobs.busy("update")) throw new HttpError(409, "The update is already downloading.");
    const job = jobs.start("update", "Update", (j) => installUpdate(settings.dataDir, j));
    return { job: job.id };
  }
  const before = fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8");
  await run("git", ["pull", "--ff-only", "--quiet"], { cwd: APP_DIR });
  if (fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8") !== before) {
    await run(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund"], { cwd: APP_DIR });
  }
  setTimeout(() => process.exit(3), 600);   // the launcher starts the new version
  return { restarting: true };
});

// ---------- static files ----------
const FONT_DIRS = {
  "great-vibes": "node_modules/@fontsource/great-vibes/files",
  "oswald": "node_modules/@fontsource/oswald/files",
  "cormorant-garamond": "node_modules/@fontsource/cormorant-garamond/files",
  "inter": "node_modules/@fontsource/inter/files",
  "jetbrains-mono": "node_modules/@fontsource/jetbrains-mono/files",
};

function staticFile(req, res, urlPath) {
  if (urlPath.startsWith("/p/")) urlPath = "/";
  let root = path.join(APP_DIR, "web"), rel = urlPath === "/" ? "index.html" : urlPath.slice(1);
  if (urlPath.startsWith("/fonts/")) {
    const [, , fam, name] = urlPath.split("/");
    if (FONT_DIRS[fam] && name) { root = path.join(APP_DIR, FONT_DIRS[fam]); rel = name; }
  } else if (urlPath.startsWith("/plugins/")) {
    root = PLUGINS_DIR; rel = urlPath.slice("/plugins/".length);
    if (/(^|\/)server\.js$/.test(rel)) throw new HttpError(404, "Not found");
  }
  const file = path.resolve(root, rel);
  if (!file.startsWith(root + path.sep)) throw new HttpError(404, "Not found");
  sendFile(req, res, file);
}

// ---------- server ----------
async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);
  // phone guard
  if (!isLocal(req)) {
    const key = settings.values.phone.key;
    if (!settings.values.phone.enabled) { res.writeHead(403); return res.end("Phone use is off."); }
    if (p === `/p/${key}`) {
      // the page is served at the secret link itself, so "Add to Home Screen" on an iPhone keeps
      // the link (home-screen apps have their own cookies and need the key again)
      res.setHeader("Set-Cookie", `etm_key=${encodeURIComponent(key)}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`);
      return sendFile(req, res, path.join(APP_DIR, "web", "index.html"));
    }
    if (cookies(req).etm_key !== key) {
      res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
      return res.end("<h2 style='font-family:sans-serif'>ET-MOTION: scan the QR code on the computer again.</h2>");
    }
  }
  if (p.startsWith("/api/")) {
    const pk = `${req.method} ${p}`;
    if (pluginRoutes.has(pk)) {
      const body = req.method === "GET" ? null : await readJsonBody(req);
      return sendJson(res, (await pluginRoutes.get(pk)({ req, body, query: url.searchParams, local: isLocal(req) })) ?? { ok: true });
    }
    for (const r of routes) {
      if (r.method !== req.method && !(r.method === "GET" && req.method === "HEAD")) continue;
      const m = r.re.exec(p);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
      const out = await r.handler(req, url.searchParams, params, res);
      if (out !== undefined && !res.headersSent) sendJson(res, out);
      return;
    }
    throw new HttpError(404, "No such API");
  }
  if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
  staticFile(req, res, p);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (res.headersSent) { try { res.end(); } catch { /* closed */ } return; }
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    sendJson(res, { error: e.message || String(e) }, status);
  });
});
server.keepAliveTimeout = 5000;

let currentHost = null;
function listen() {
  const host = settings.values.phone.enabled ? "0.0.0.0" : "127.0.0.1";
  if (host === currentHost) return;
  const start = () => server.listen(PORT, host, () => { currentHost = host; console.log(`ET-MOTION ${VERSION} on http://${host}:${PORT}`); });
  if (server.listening) { server.close(); server.closeAllConnections?.(); setTimeout(start, 200); }
  else start();
}

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.log(`Port ${PORT} is busy: ET-MOTION is probably already open.`);
    if (!NO_WINDOW) openWindow();
    setTimeout(() => process.exit(0), 1500);
  } else { console.error(e); process.exit(1); }
});

function findBrowser() {
  const env = process.env, home = os.homedir();
  if (process.platform === "darwin") {
    const apps = ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"];
    return apps.flatMap((a) => [`/Applications/${a}.app/Contents/MacOS/${a}`, path.join(home, "Applications", `${a}.app/Contents/MacOS/${a}`)]).find((c) => fs.existsSync(c)) || null;
  }
  if (process.platform !== "win32") {
    for (const d of (env.PATH || "").split(path.delimiter)) for (const n of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]) if (fs.existsSync(path.join(d, n))) return path.join(d, n);
    return null;
  }
  const cands = [
    path.join(env["ProgramFiles"] || "C:\\Program Files", "Google/Chrome/Application/chrome.exe"),
    path.join(env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Google/Chrome/Application/chrome.exe"),
    path.join(env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"),
    path.join(env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft/Edge/Application/msedge.exe"),
    path.join(env["ProgramFiles"] || "C:\\Program Files", "Microsoft/Edge/Application/msedge.exe"),
  ];
  return cands.find((c) => fs.existsSync(c)) || null;
}

// Chrome first: it plays HEVC (most camera files) on the graphics card without extra codecs.
function openWindow() {
  const browser = findBrowser();
  const url = `http://127.0.0.1:${PORT}/`;
  // no Chrome or Edge (a Mac with Safari only): the default browser opens the page
  if (!browser) { console.log("Open " + url + " in a browser."); openUrl(url); return; }
  const profile = path.join(settings.dataDir, "window");
  spawn(browser, [`--app=${url}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--window-size=1600,960", "--autoplay-policy=no-user-gesture-required"], { detached: true, stdio: "ignore" }).unref();
}

// Closes the server when the window has been closed for a while (and no job is running).
let lastSeen = Date.now(), everSeen = false;
events.onChange = () => { if (events.localCount() > 0) { everSeen = true; lastSeen = Date.now(); } };
if (!NO_WINDOW) {
  setInterval(() => {
    if (events.localCount() > 0) { lastSeen = Date.now(); return; }
    const running = jobs.all().some((j) => j.status === "running");
    const wait = everSeen ? 20000 : 120000;
    if (!running && Date.now() - lastSeen > wait) { console.log("Window closed: bye."); process.exit(0); }
  }, 5000);
}

listen();
// right after an update the old window reloads by itself; a new one opens only if it does not come
const updated = afterUpdate(settings.dataDir);
if (!NO_WINDOW && !process.env.ET_MOTION_REUSE_WINDOW) {
  if (updated) setTimeout(() => { if (events.localCount() === 0) openWindow(); }, 15000);
  else setTimeout(openWindow, 300);
}
