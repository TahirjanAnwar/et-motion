// The open project in the page: changes with undo/redo, saving to the server, selection,
// and the timeline editing operations (place, move, trim, split, delete).
import { api, get } from "./api.js";
import { srcTimeOf } from "./keyframes.js";

const CLIENT = Math.random().toString(36).slice(2, 10);
const EPS = 1e-6;

export class Store {
  constructor() {
    this.project = null;
    this.selection = new Set();
    this.history = [];
    this.future = [];
    this.listeners = new Map();
    this.scans = new Map();
    this.saveTimer = null;
    this.saving = null;
    this.dirty = false;
    this.version = 0;
  }

  on(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); return () => this.listeners.get(type).delete(fn); }
  // version: counts the changes, for things worked out from the project and kept until it changes
  emit(type, data) { if (type === "change" || type === "load") this.version++; for (const fn of this.listeners.get(type) || []) { try { fn(data); } catch (e) { console.error(e); } } }

  get fps() { return this.project?.settings.fps || 25; }
  track(kind) { return this.project?.tracks.find((t) => t.kind === kind); }
  trackById(id) { return this.project?.tracks.find((t) => t.id === id); }

  load(project) {
    this.project = project;
    this.selection.clear();
    this.history = []; this.future = [];
    this.dirty = false;
    this.emit("load", project);
    this.emit("history");
    this.emit("change", { load: true });
  }

  // Applies fn to the project (it may change it in place). Saves after a short pause.
  // label names the step in the History panel.
  change(fn, { undo = true, label = "" } = {}) {
    if (!this.project) return;
    const before = JSON.stringify(this.project);
    fn(this.project);
    const after = JSON.stringify(this.project);
    if (before === after) return;
    if (undo) this.pushHistory(before, label);
    this.dirty = true;
    this.emit("change", undo ? {} : { live: true });      // live: a step of a drag (lazy.js, viewer.js)
    this.scheduleSave();
  }

  pushHistory(snapshot, label = "") {
    this.history.push({ s: snapshot, label: label || this.defaultLabel || "", at: Date.now() });
    if (this.history.length > 200) this.history.shift();
    this.future = [];
    this.emit("history");
  }

  restore(snapshot) {
    const media = this.project.media;
    const rev = this.project.rev;
    this.project = JSON.parse(snapshot);
    this.project.media = { ...this.project.media, ...media };    // imported files stay
    this.project.rev = rev;
    for (const id of [...this.selection]) if (!id.startsWith("tr:") && !id.startsWith("to:") && !this.findClip(id)) this.selection.delete(id);
    this.dirty = true;
    this.emit("change", {});
    this.emit("history");
    this.scheduleSave();
  }

  // For sliders: one undo step for a whole drag. beginEdit() before, change(fn, {undo:false}) while
  // moving, endEdit(snapshot, label) at the end.
  beginEdit() { return JSON.stringify(this.project); }
  endEdit(snapshot, label = "") {
    if (!snapshot || snapshot === JSON.stringify(this.project)) return;
    this.pushHistory(snapshot, label);
  }

  // History entries are {s, label, at}; a plain string (older plugins) also works.
  undo() {
    if (!this.history.length) return;
    const e = this.history.pop();
    const ent = typeof e === "string" ? { s: e, label: "" } : e;
    this.future.push({ s: JSON.stringify(this.project), label: ent.label, at: ent.at });
    this.restore(ent.s);
  }
  redo() {
    if (!this.future.length) return;
    const e = this.future.pop();
    this.history.push({ s: JSON.stringify(this.project), label: e.label, at: e.at });
    this.restore(e.s);
  }
  // Goes to the state after history step i (-1 = before every step), for the History panel.
  jumpTo(i) {
    let n = this.history.length - 1 - i;
    while (n > 0 && this.history.length) { this.undo(); n--; }
    while (n < 0 && this.future.length) { this.redo(); n++; }
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 500);
  }

  async save() {
    clearTimeout(this.saveTimer);
    if (!this.project || !this.dirty) return;
    if (this.saving) { await this.saving; return this.save(); }
    this.dirty = false;
    const p = this.project;
    this.saving = api(`/api/projects/${p.id}`, { method: "PUT", body: { project: p, rev: p.rev, source: CLIENT } })
      .then((r) => {
        if (r.conflict) {
          this.project = r.current;
          this.emit("change", { reloaded: true });
          this.emit("conflict", r.current);
        } else if (this.project === p || this.project.id === r.id) {
          this.project.rev = r.rev;
          if (!this.dirty) this.emit("saved");
        }
      })
      .catch((e) => { this.dirty = true; this.emit("error", e); })
      .finally(() => { this.saving = null; });
    await this.saving;
  }

  // A change made by the server or another device.
  async remoteChanged(ev) {
    if (!this.project || ev.id !== this.project.id || ev.source === CLIENT || ev.rev <= this.project.rev) return;
    await this.saving;
    if (this.dirty) return;              // our own save comes next and will report the conflict
    const fresh = await get(`/api/projects/${ev.id}`);
    const sel = new Set(this.selection);
    this.project = fresh;
    this.selection = new Set([...sel].filter((id) => this.findClip(id)));
    this.emit("change", { remote: true });
  }

  // ---------- lookups ----------
  findClip(id) {
    for (const t of this.project?.tracks || []) { const c = t.clips.find((x) => x.id === id); if (c) return { clip: c, track: t }; }
    return null;
  }
  selected() { return [...this.selection].map((id) => this.findClip(id)).filter(Boolean); }
  // The selected transition: {clip, track, side} (side "in" = clip.trans, "out" = clip.transOut).
  selectedTransition() {
    const id = [...this.selection].find((x) => x.startsWith("tr:") || x.startsWith("to:"));
    const f = id ? this.findClip(id.slice(3)) : null;
    const side = id?.startsWith("to:") ? "out" : "in";
    // a transition that was removed is not selected any more
    return f && f.clip[side === "out" ? "transOut" : "trans"] ? { ...f, side } : null;
  }
  select(ids, add = false) {
    if (!add) this.selection.clear();
    for (const id of [].concat(ids)) if (id) { if (add && this.selection.has(id)) this.selection.delete(id); else this.selection.add(id); }
    this.emit("select", [...this.selection]);
  }

  end() {
    let e = 0;
    for (const t of this.project?.tracks || []) for (const c of t.clips) e = Math.max(e, c.start + c.dur);
    return e;
  }

  snapFrame(t) { const f = this.fps; return Math.round(t * f) / f; }

  async scan(media) {
    if (!media?.key) return null;
    if (this.scans.has(media.key)) return this.scans.get(media.key);
    const p = get(`/api/scan/${media.key}`).catch(() => null);
    this.scans.set(media.key, p);
    const s = await p;
    if (!s) this.scans.delete(media.key);
    else this.scans.set(media.key, s);
    return s;
  }
  scanNow(media) { const s = media && this.scans.get(media.key); return s && !(s instanceof Promise) ? s : null; }
}

// ---------- timeline operations (work on a project object) ----------
export function newClipId() { return "c" + Math.random().toString(16).slice(2, 12); }

// Source length a clip may use (Infinity for pictures, titles and lights).
export function sourceLimit(project, clip) {
  const m = project.media[clip.media];
  if (!m || m.kind === "image" || !m.duration) return Infinity;
  return m.duration;
}

// Puts `clip` on `track`, cutting away whatever it covers (like "overwrite" in other editors).
export function overwrite(track, clip) {
  const a = clip.start, b = clip.start + clip.dur;
  const out = [];
  for (const c of track.clips) {
    if (c.id === clip.id) continue;
    const ca = c.start, cb = c.start + c.dur;
    if (cb <= a + EPS || ca >= b - EPS) { out.push(c); continue; }
    if (ca < a - EPS) {                       // keep the part before
      const left = { ...c, dur: a - ca };
      out.push(left);
      if (cb > b + EPS) {                     // and the part after (clip lands in the middle)
        const right = { ...structuredClone(c), id: newClipId(), start: b, dur: cb - b };
        if (right.in !== undefined) right.in = srcTimeOf(c, b);
        out.push(right);
      }
    } else if (cb > b + EPS) {                // keep the part after
      const right = { ...c, start: b, dur: cb - b };
      if (right.in !== undefined) right.in = srcTimeOf(c, b);
      out.push(right);
    }
  }
  out.push(clip);
  out.sort((x, y) => x.start - y.start);
  track.clips = out;
}

export function splitClip(track, clip, t) {
  if (t <= clip.start + EPS || t >= clip.start + clip.dur - EPS) return null;
  const right = { ...structuredClone(clip), id: newClipId(), start: t, dur: clip.start + clip.dur - t };
  if (right.in !== undefined) right.in = srcTimeOf(clip, t);
  clip.dur = t - clip.start;
  track.clips.push(right);
  track.clips.sort((x, y) => x.start - y.start);
  return right;
}

export function removeClips(project, ids) {
  const set = new Set(ids);
  for (const t of project.tracks) t.clips = t.clips.filter((c) => !set.has(c.id));
}

// Closes the gap a removed clip leaves (ripple), on one track.
export function closeGap(track, from, len) {
  for (const c of track.clips) if (c.start >= from - EPS) c.start = Math.max(0, c.start - len);
}

export function trackKindFor(media) {
  if (media.kind === "audio") return "audio";
  return "video";
}
