// Projects: one folder each (project.json + music/, luts/, cache/, exports/) inside the projects folder.
import fs from "node:fs";
import path from "node:path";
import { readJson, writeJson, newId } from "./util.js";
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

  load(id) {
    const p = readJson(path.join(this.dir(id), "project.json"));
    if (!p) throw Object.assign(new Error("Project not found"), { status: 404 });
    // older projects had one overlay track: add the titles track above it
    if (!p.tracks.some((t) => t.id === "t1")) p.tracks.unshift({ id: "t1", kind: "overlay", name: "T", clips: [] });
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
    return next;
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
