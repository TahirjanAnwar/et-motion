// Plugins: each folder in plugins/ with a plugin.json is one plugin.
//   plugin.json  { "id", "name": {en, ug, tr, ar, nl}, "description": {...}, "version", "icon", "server", "ui" }
//   server.js    export function register(api)  - adds routes and jobs (optional)
//   ui.js        export default function (ui)    - adds a panel to the page (optional)
//   locales/<lang>.json - the plugin's own texts
// New plugins only need a new folder; the app finds them at start.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { APP_DIR, readJson } from "./util.js";

export const PLUGINS_DIR = path.join(APP_DIR, "plugins");

export async function loadPlugins(makeApi) {
  const list = [];
  if (!fs.existsSync(PLUGINS_DIR)) return list;
  for (const name of fs.readdirSync(PLUGINS_DIR).sort()) {
    const dir = path.join(PLUGINS_DIR, name);
    const man = readJson(path.join(dir, "plugin.json"));
    if (!man?.id || man.id !== name || !/^[a-z0-9-]+$/.test(man.id)) continue;
    const entry = { ...man, dir, routes: [], error: null };
    if (man.server) {
      try {
        const mod = await import(pathToFileURL(path.join(dir, man.server)).href);
        await mod.register?.(makeApi(entry));
      } catch (e) {
        entry.error = String(e?.message || e);
        console.error(`[plugin ${man.id}]`, e);
      }
    }
    list.push(entry);
  }
  return list;
}

export function publicInfo(p) {
  const locales = {};
  const ldir = path.join(p.dir, "locales");
  if (fs.existsSync(ldir)) for (const f of fs.readdirSync(ldir)) if (f.endsWith(".json")) locales[f.slice(0, -5)] = true;
  return {
    id: p.id, name: p.name, description: p.description, version: p.version, icon: p.icon || "",
    ui: p.ui ? `/plugins/${p.id}/${p.ui}` : null, locales: Object.keys(locales), error: p.error,
  };
}
