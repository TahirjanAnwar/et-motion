// Projects: one folder each (project.json + music/, luts/, cache/, exports/) inside the projects folder.
import fs from "node:fs";
import path from "node:path";
import { readJson, writeJson, newId, hash } from "./util.js";
import { GRADE_DEFAULT } from "../web/js/grade.js";

export const PROJECT_VERSION = 1;

export function emptyProject(name) {
  const now = Date.now();
  return {
    app: "ET-MOTION", version: PROJECT_VERSION, id: newId("p"), name: name || "Untitled", created: now, modified: now, rev: 1,
    settings: { fps: 25, width: 3840, height: 2160, bars: { on: false, pct: 9 }, look: { ...GRADE_DEFAULT }, duckDb: -10, ramp: 0.8 },
    media: {},
    tracks: [
      { id: "t1", kind: "overlay", name: "T", clips: [] },
      { id: "fx", kind: "overlay", name: "FX", clips: [] },
      { id: "v1", kind: "video", name: "V1", clips: [] },
      { id: "a1", kind: "audio", name: "A1", clips: [] },
      { id: "m1", kind: "music", name: "M", clips: [] },
    ],
    markers: [],
    plugins: {},
  };
}

export class Projects {
  constructor(settings, events) {
    this.settings = settings;
    this.events = events;
    this.locks = new Map();
  }

  get root() { return this.settings.projectsDir; }

  dir(id) {
    if (!/^p[0-9a-f]{10}$/.test(id)) throw new Error("Bad project id");
    return path.join(this.root, id);
  }

  list() {
    const out = [];
    for (const id of fs.readdirSync(this.root)) {
      const p = readJson(path.join(this.root, id, "project.json"));
      if (p?.app === "ET-MOTION") out.push({ id: p.id, name: p.name, modified: p.modified, clips: p.tracks.reduce((s, t) => s + t.clips.length, 0) });
    }
    return out.sort((a, b) => b.modified - a.modified);
  }

  create(name) {
    const p = emptyProject(name);
    fs.mkdirSync(this.dir(p.id), { recursive: true });
    writeJson(path.join(this.dir(p.id), "project.json"), p);
    return p;
  }

  // File → Save as: a new project with its own name, made from `project` (the timeline as it is now)
  // or the saved one. Files the project keeps in its own folder (nested sequences, plugin data) are
  // copied with it; caches, exports and versions are not. The original stays as it was last saved.
  saveAs(id, name, project) {
    const src = this.dir(id), from = project || this.load(id);
    const p = emptyProject(name);
    const dst = this.dir(p.id);
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (!e.isDirectory() || ["cache", "exports", "versions"].includes(e.name)) continue;
      fs.cpSync(path.join(src, e.name), path.join(dst, e.name), { recursive: true });
    }
    // the copied plugin notes (.json) name the old project: they name the new one now
    const relink = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) relink(f);
        else if (e.name.endsWith(".json") && fs.statSync(f).size < 64 * 1024 * 1024) {
          const txt = fs.readFileSync(f, "utf8");
          if (txt.includes(id)) fs.writeFileSync(f, txt.split(id).join(p.id));
        }
      }
    };
    relink(dst);
    // paths into the old project folder now point into the new one
    const esc = (s) => JSON.stringify(s).slice(1, -1);
    const json = JSON.stringify(from).split(esc(src + path.sep)).join(esc(dst + path.sep));
    const next = { ...JSON.parse(json), id: p.id, name: p.name, app: "ET-MOTION", version: PROJECT_VERSION, rev: 1, created: p.created, modified: p.modified };
    writeJson(path.join(dst, "project.json"), next);
    return next;
  }

  load(id) {
    const p = readJson(path.join(this.dir(id), "project.json"));
    if (!p) throw Object.assign(new Error("Project not found"), { status: 404 });
    // older projects had one overlay track: add the titles track above it
    if (!p.tracks.some((t) => t.id === "t1")) p.tracks.unshift({ id: "t1", kind: "overlay", name: "T", clips: [] });
    // cinema bars switched on at no size (the old default switch) are off: they are added from Effects now
    const b = p.settings?.bars;
    if (b?.on && !b.ratio && !(Number(b.pct) > 0)) b.on = false;
    return p;
  }

  // Saves when `rev` is the current revision (so the PC and a phone never overwrite each other).
  save(id, project, { rev, source } = {}) {
    const cur = this.load(id);
    if (rev !== undefined && rev !== cur.rev) {
      throw Object.assign(new Error("The project was changed somewhere else."), { status: 409, current: cur });
    }
    const next = { ...project, id, app: "ET-MOTION", version: PROJECT_VERSION, rev: cur.rev + 1, modified: Date.now(), created: cur.created };
    writeJson(path.join(this.dir(id), "project.json"), next);
    this.events?.send("project", { id, rev: next.rev, source: source || "" });
    try { this.keepVersion(id, next); } catch (e) { console.warn("version:", e.message); }
    return next;
  }

  // ---------- versions: copies of the project kept in <project>/versions ----------
  // Automatic ones every few minutes while it changes (the oldest go when there are too many);
  // the user's own ones ("Save a version now") stay until deleted.
  versionsDir(id) { return path.join(this.dir(id), "versions"); }

  versionFiles(id) {
    const dir = this.versionsDir(id);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((n) => /^v\d{13}-(a|m)\.json$/.test(n)).sort()
      .map((n) => ({ file: n, at: Number(n.slice(1, 14)), auto: n.endsWith("-a.json") }));
  }

  listVersions(id) {
    return this.versionFiles(id).map((v) => {
      const j = readJson(path.join(this.versionsDir(id), v.file));
      const p = j?.project;
      let end = 0, clips = 0;
      for (const tr of p?.tracks || []) for (const c of tr.clips) { clips++; end = Math.max(end, c.start + c.dur); }
      return { ...v, label: j?.label || "", clips, seconds: Math.round(end * 10) / 10, name: p?.name || "" };
    }).reverse();
  }

  readVersion(id, file) {
    if (!/^v\d{13}-(a|m)\.json$/.test(file)) throw Object.assign(new Error("Bad version"), { status: 400 });
    const j = readJson(path.join(this.versionsDir(id), file));
    if (!j?.project) throw Object.assign(new Error("Version not found"), { status: 404 });
    return j;
  }

  deleteVersion(id, file) {
    if (!/^v\d{13}-(a|m)\.json$/.test(file)) throw Object.assign(new Error("Bad version"), { status: 400 });
    fs.rmSync(path.join(this.versionsDir(id), file), { force: true });
  }

  keepVersion(id, project, { force = false, label = "" } = {}) {
    const opt = this.settings.values.autosave || { on: true, minutes: 5, keep: 20 };
    if (!force && !opt.on) return null;
    const { rev, modified, ...body } = project;
    const sig = hash(body);
    const files = this.versionFiles(id);
    const last = files.at(-1);
    const now = Date.now();
    if (!force && last && now - last.at < opt.minutes * 60000) return null;
    if (!force && last && readJson(path.join(this.versionsDir(id), last.file))?.sig === sig) return null;
    fs.mkdirSync(this.versionsDir(id), { recursive: true });
    const file = `v${now}-${force ? "m" : "a"}.json`;
    writeJson(path.join(this.versionsDir(id), file), { at: now, label: String(label || "").slice(0, 80), sig, project });
    const autos = this.versionFiles(id).filter((v) => v.auto);
    for (const v of autos.slice(0, Math.max(0, autos.length - opt.keep))) fs.rmSync(path.join(this.versionsDir(id), v.file), { force: true });
    return file;
  }

  // Load, change and save in one step (for server-side jobs), one change at a time per project.
  async update(id, fn, source = "server") {
    const prev = this.locks.get(id) || Promise.resolve();
    let release;
    const mine = new Promise((r) => (release = r));
    this.locks.set(id, prev.then(() => mine));
    await prev;
    try {
      const p = this.load(id);
      const changed = (await fn(p)) || p;
      return this.save(id, changed, { source });
    } finally { release(); }
  }

  rename(id, name) { return this.update(id, (p) => { p.name = String(name || "").slice(0, 80) || p.name; }); }

  remove(id) {
    const dir = this.dir(id);
    const trash = path.join(this.root, ".trash");
    fs.mkdirSync(trash, { recursive: true });
    fs.renameSync(dir, path.join(trash, `${id}-${Date.now()}`));   // moved, not deleted: it can be brought back
  }
}
