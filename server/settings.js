// App settings (settings.json in the data folder) and the data folder itself.
// The data folder is <app>/data unless ET_MOTION_HOME or --data says otherwise (tests use a scratch folder).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { APP_DIR, PACKAGED, userDataDir, readJson, writeJson } from "./util.js";

export const LANGS = ["en", "ug", "tr", "ar", "nl"];

const DEFAULTS = {
  lang: "en",
  projectsDir: "",          // empty = <data>/projects
  lastProject: "",
  phone: { enabled: false, key: "" },
  recentFolders: [],
  autosave: { on: true, minutes: 5, keep: 20 },   // project versions (see project.js)
};

export class Settings {
  constructor(dataDir) {
    // a git copy keeps its data next to the app; an installed copy in the user's own folder
    this.dataDir = path.resolve(dataDir || process.env.ET_MOTION_HOME || (PACKAGED ? userDataDir() : path.join(APP_DIR, "data")));
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.file = path.join(this.dataDir, "settings.json");
    this.values = { ...DEFAULTS, ...readJson(this.file, {}) };
    this.values.phone = { ...DEFAULTS.phone, ...(this.values.phone || {}) };
    this.values.autosave = { ...DEFAULTS.autosave, ...(this.values.autosave || {}) };
    if (!this.values.phone.key) {
      this.values.phone.key = crypto.randomBytes(12).toString("base64url");
      this.save();
    }
  }

  get projectsDir() {
    const dir = this.values.projectsDir || path.join(this.dataDir, "projects");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  save() { writeJson(this.file, this.values); }

  // Only these keys may be changed from the page.
  update(patch) {
    if (patch.lang && LANGS.includes(patch.lang)) this.values.lang = patch.lang;
    if (typeof patch.projectsDir === "string") this.values.projectsDir = patch.projectsDir.trim();
    if (typeof patch.lastProject === "string") this.values.lastProject = patch.lastProject;
    if (patch.autosave && typeof patch.autosave === "object") {
      const a = patch.autosave, cur = this.values.autosave;
      this.values.autosave = {
        on: typeof a.on === "boolean" ? a.on : cur.on,
        minutes: Number.isFinite(+a.minutes) ? Math.max(1, Math.min(120, Math.round(+a.minutes))) : cur.minutes,
        keep: Number.isFinite(+a.keep) ? Math.max(1, Math.min(200, Math.round(+a.keep))) : cur.keep,
      };
    }
    // the Import page's starred folders
    if (Array.isArray(patch.importFavorites)) this.values.importFavorites = patch.importFavorites.filter((f) => typeof f === "string" && f).slice(0, 40);
    if (typeof patch.folder === "string" && patch.folder) {
      const list = [patch.folder, ...this.values.recentFolders.filter((f) => f !== patch.folder)];
      this.values.recentFolders = list.slice(0, 8);
    }
    this.save();
    return this.public();
  }

  public() {
    const { phone, ...rest } = this.values;
    return { ...rest, phoneEnabled: !!phone.enabled, projectsDirShown: this.projectsDir };
  }
}
