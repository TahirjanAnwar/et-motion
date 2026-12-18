// Nesting on the page: Nest (Alt+N) puts the selected clips into a nested sequence. A double-click on a nest
// clip opens it as a tab next to the Timeline tab (each tab keeps its own playhead); the Timeline tab is the
// main sequence, a tab's ✕ closes it.
import { t } from "./i18n.js";
import { newClipId, overwrite } from "./store.js";
import { h, toast, promptBox } from "./dialogs.js";
import { graphicsTrack } from "./edit.js";
import { nestOf, nestKind, tracksEnd } from "./nest.js";
import { ensureNests } from "./panels.js";

const hexId = (prefix) => prefix + Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, "0")).join("");
const clone = (x) => JSON.parse(JSON.stringify(x));
const EPS = 1e-6;
const free = (tr, a, b) => !tr.clips.some((c) => c.start < b - EPS && c.start + c.dur > a + EPS);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Every track list of the project: the shown one, the ones of the sequences around an open nest, the nests'.
function allTrackLists(p) {
  const lists = [p.tracks];
  for (const e of p.stack || []) lists.push(e.tracks);
  for (const n of Object.values(p.nests || {})) if (n.tracks) lists.push(n.tracks);
  return lists;
}

// Goes out of the open nests down to level (0 = the main sequence), inside a store change.
function popTo(pp, level) {
  const fps = pp.settings.fps;
  while ((pp.stack?.length || 0) > level) {
    const e = pp.stack.pop();
    const nn = pp.nests[e.nid];
    nn.tracks = pp.tracks;
    nn.marks = pp.marks || [];
    pp.tracks = e.tracks; pp.marks = e.marks || []; pp.io = e.io || null;
    // nest clips that now run past the nest's end are made shorter
    const len = tracksEnd(nn.tracks);
    for (const list of allTrackLists(pp)) for (const tr of list) for (const c of tr.clips) {
      if (nestOf(pp, c) === e.nid && (c.in || 0) + c.dur > len + EPS) c.dur = Math.max(1 / fps, len - (c.in || 0));
    }
    if (pp.media[nn.media]) pp.media[nn.media].duration = Math.max(pp.media[nn.media].duration || 0, len);
  }
  if (pp.stack && !pp.stack.length) delete pp.stack;
}

// Goes into the nests of path (each one inside the one before), inside a store change.
function pushPath(pp, path) {
  for (const nid of path) {
    const nn = pp.nests?.[nid];
    if (!nn?.tracks) return;
    pp.stack = [...(pp.stack || []), { nid, name: nn.name, tracks: pp.tracks, marks: pp.marks || [], io: pp.io || null }];
    pp.tracks = nn.tracks;
    pp.marks = nn.marks || [];
    pp.io = null;
    nn.tracks = null;
  }
}

export class Nesting {
  constructor(store, { viewer, layout, timeline }) {
    Object.assign(this, { store, viewer, layout, timeline });
    this.tabs = [];                // open nest tabs: { path: [nid, …] } (the main sequence is the Timeline tab)
    this.times = new Map();        // playhead and zoom of each tab ("" = main): { t, pps, scroll }
    layout.tabExtras.timeline = (btn, active) => this.tabButtons(btn, active);
    store.on("change", () => this.syncTabs());
    store.on("load", () => { this.tabs = []; this.times.clear(); this.syncTabs(true); });
  }

  path() { return (this.store.project?.stack || []).map((e) => e.nid); }

  // ---------- making a nest ----------
  async nestSelected() {
    const s = this.store;
    const sel = s.selected().filter((x) => !x.track.lock);
    if (!sel.length) { toast(t("nestSelectFirst")); return; }
    const p = s.project;
    const ids = new Set(sel.map((x) => x.clip.id));
    const used = p.tracks.filter((tr) => tr.clips.some((c) => ids.has(c.id)));
    const kind = nestKind(used);
    const a = Math.min(...sel.map((x) => x.clip.start)), b = Math.max(...sel.map((x) => x.clip.start + x.clip.dur));
    const n = Object.keys(p.nests || {}).length + 1;
    const name = await promptBox(t("nestName"), `${t("nestedSequence")} ${n}`, t("nest"));
    if (!name) return;
    const nid = hexId("n"), mid = kind === "graphics" ? null : hexId("m");
    s.change((pp) => {
      // the nest keeps every track (so its timeline looks like the main one), with only the chosen clips,
      // moved so the first one starts at 0
      const tracks = pp.tracks.map((tr) => ({ ...clone({ ...tr, clips: [] }), clips: tr.clips.filter((c) => ids.has(c.id)).map((c) => ({ ...clone(c), start: c.start - a })) }));
      for (const tr of pp.tracks) tr.clips = tr.clips.filter((c) => !ids.has(c.id));
      pp.nests = pp.nests || {};
      pp.nests[nid] = { id: nid, name, kind, tracks, media: mid, sig: "" };
      const clip = { id: newClipId(), nest: nid, start: a, in: 0, dur: b - a };
      let tr;
      if (kind === "picture") {
        // on the lowest picture track that had a chosen clip
        tr = ["video", "layer"].map((k) => pp.tracks.find((x) => x.kind === k && used.some((u) => u.id === x.id))).find(Boolean);
        Object.assign(clip, { media: mid, sound: true });
      } else if (kind === "graphics") {
        tr = graphicsTrack(pp, a, b);
        Object.assign(clip, { type: "nest" });
      } else {
        tr = pp.tracks.find((x) => (x.kind === "audio" || x.kind === "music") && used.some((u) => u.id === x.id) && free(x, a, b))
          || pp.tracks.find((x) => x.kind === "audio" && free(x, a, b));
        if (!tr) {
          let k = 2;
          while (pp.tracks.some((x) => x.id === "a" + k)) k++;
          tr = { id: "a" + k, kind: "audio", clips: [] };
          const last = pp.tracks.map((x) => x.kind).lastIndexOf("audio");
          pp.tracks.splice(last + 1, 0, tr);
        }
        Object.assign(clip, { media: mid });
      }
      if (mid) pp.media[mid] = { id: mid, name: name + ".mp4", kind: "video", nest: nid, pending: true, path: "", key: "", duration: b - a, audio: true, width: pp.settings.width, height: pp.settings.height, fps: pp.settings.fps };
      overwrite(tr, clip);
      s.selection.clear();
      s.selection.add(clip.id);
    }, { label: t("nest") });
    s.emit("select", [...s.selection]);
    this.make();
  }

  // Makes the files of the nests that changed (in the background, shown in the jobs bar).
  make() {
    ensureNests(this.store).catch((e) => toast(t("nestFailed") + ": " + e.message, "error", 8000));
  }

  // ---------- tabs ----------
  isNest(c) { const p = this.store.project, nid = nestOf(p, c); return !!(nid && p.nests?.[nid]); }

  // A double-click on a nest clip: its tab opens (next to the one shown), at the same moment of the picture.
  open(c) {
    const p = this.store.project, nid = nestOf(p, c), n = p.nests?.[nid];
    if (!n) return;
    const cur = this.path();
    if (cur.includes(nid)) return;
    const path = [...cur, nid];
    if (!this.tabs.some((x) => same(x.path, path))) {
      const i = this.tabs.findIndex((x) => same(x.path, cur));
      this.tabs.splice(i < 0 ? this.tabs.length : i + 1, 0, { path });
    }
    this.times.set(path.join("/"), { t: Math.max(0, this.viewer.t - c.start + (c.in || 0)) });
    this.show(path);
  }

  // Shows the sequence of a tab (path [] = the main sequence).
  show(path) {
    const s = this.store, cur = this.path();
    if (same(cur, path)) { this.layout.show("timeline"); return; }
    const tl = this.timeline;
    this.times.set(cur.join("/"), { t: this.viewer.t, pps: tl.pps, scroll: tl.scroll, fitted: tl.fitted });
    // the common start of both paths stays open
    let k = 0;
    while (k < cur.length && k < path.length && cur[k] === path[k]) k++;
    s.change((pp) => { popTo(pp, k); pushPath(pp, path.slice(k)); s.selection.clear(); }, { label: path.length ? t("openNest") : t("closeNest") });
    this.layout.show("timeline");
    const v = this.times.get(path.join("/")) || {};
    // each tab keeps its zoom; a tab seen for the first time shows its whole sequence
    if (v.pps && !v.fitted) { tl.pps = v.pps; tl.scroll = v.scroll || 0; tl.fitted = false; tl.invalidate(); } else tl.fit();
    this.viewer.seek(Math.min(v.t || 0, Math.max(0, s.end() - 1 / s.fps)));
    if (path.length < cur.length || k < cur.length) this.make();
  }

  closeTab(path) {
    this.tabs = this.tabs.filter((x) => !same(x.path, path) && !(x.path.length > path.length && same(x.path.slice(0, path.length), path)));
    const cur = this.path();
    if (cur.length >= path.length && same(cur.slice(0, path.length), path)) this.show(path.slice(0, -1));
    else this.layout.refreshTabs("timeline");
  }

  // The tab list follows the project: the open nest always has a tab, gone nests lose theirs.
  syncTabs(force = false) {
    const p = this.store.project;
    const before = JSON.stringify(this.tabs);
    this.tabs = this.tabs.filter((x) => x.path.every((nid) => p?.nests?.[nid]));
    const cur = this.path();
    if (cur.length && !this.tabs.some((x) => same(x.path, cur))) this.tabs.push({ path: cur });
    const names = this.tabs.map((x) => p.nests[x.path.at(-1)]?.name).join("\n");
    const key = JSON.stringify(this.tabs) + "|" + cur.join("/") + "|" + names;
    if (force || key !== this.lastKey || before !== JSON.stringify(this.tabs)) { this.lastKey = key; this.layout.refreshTabs("timeline"); }
  }

  // The tabs after the Timeline tab. The Timeline tab itself is the main sequence: it looks chosen only
  // while no nest is shown, and a click on it goes back to the main sequence.
  tabButtons(btn, active) {
    const p = this.store.project, cur = this.path();
    btn.classList.toggle("seq-off", !!cur.length);
    btn.addEventListener("click", () => { if (this.path().length) this.show([]); });
    return this.tabs.map((x) => {
      const n = p?.nests?.[x.path.at(-1)];
      const on = active && same(x.path, cur);
      const close = h("span", { class: "tab-close", title: t("closePanel"), onclick: (e) => { e.stopPropagation(); this.closeTab(x.path); } }, "✕");
      return h("button", { class: "seq-tab" + (on ? " on" : ""), title: x.path.map((nid) => p.nests[nid]?.name).join(" ▸ "), onclick: () => this.show(x.path) },
        h("span", { class: "seq-ico" }, "⧉"), h("span", { class: "tab-name", dir: "auto" }, n?.name || "?"), close);
    });
  }
}
