// The lower-left panels: Project (bins with thumbnails, list or icon view, search, drag to the
// timeline), Info, Markers and History.
import { h, toast, browse, contextMenu } from "./dialogs.js";
import { post, waitJob } from "./api.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { newClipId, overwrite } from "./store.js";
import { fmtTC } from "./timeline.js";
import { MARK_COLORS, marksCsv } from "./edit.js";

const folderOf = (p) => { const parts = String(p || "").split(/[\\/]/); return parts.length > 1 ? parts[parts.length - 2] : ""; };
const kindIcon = (m) => (m.kind === "audio" ? "audio" : m.kind === "image" ? "image" : "film");

export class ProjectPanel {
  constructor(el, store, { getTime, jobs, onOpenSource, newItems }) {
    this.el = el; this.store = store; this.getTime = getTime; this.jobs = jobs; this.onOpenSource = onOpenSource; this.newItems = newItems || [];
    this.view = localStorage.getItem("etm-bin-view") || "list";
    this.zoom = Number(localStorage.getItem("etm-bin-zoom")) || 50;
    this.query = ""; this.closed = new Set(); this.sel = null;
    store.on("change", () => this.render());
    this.render();
  }

  async importDialog() {
    const r = await browse({ title: t("importMedia"), mode: "any" });
    if (!r?.files?.length) return;
    const p = this.store.project;
    await this.store.save();
    try {
      const { job } = await post(`/api/projects/${p.id}/import`, { paths: r.files, folder: r.folder });
      this.jobs.track(job, t("importing"));
      await waitJob(job);
      toast(t("imported"), "ok");
    } catch (e) { if (!e.cancelled) toast(e.message, "error"); }
  }

  add(m, kind) {
    const fps = this.store.fps;
    this.store.change((p) => {
      const trackKind = kind || (m.kind === "audio" ? "audio" : "video");
      const tr = p.tracks.find((x) => x.kind === trackKind);
      const at = Math.round(this.getTime() * fps) / fps;
      const dur = Math.max(1 / fps, Math.floor((m.kind === "image" ? 4 : m.duration) * fps) / fps);
      const clip = { id: newClipId(), media: m.id, start: at, dur, in: 0 };
      if (trackKind === "video") clip.speed = 1;
      overwrite(tr, clip);
    }, { label: t("hPlace") });
  }

  render() {
    const p = this.store.project, el = this.el;
    const scroll = el.querySelector(".bin-scroll")?.scrollTop || 0;
    el.replaceChildren();
    if (!p) return;
    const all = Object.values(p.media).sort((a, b) => (a.shotAt || 0) - (b.shotAt || 0) || a.name.localeCompare(b.name));
    const q = this.query.toLowerCase();
    const list = q ? all.filter((m) => m.name.toLowerCase().includes(q) || folderOf(m.path).toLowerCase().includes(q)) : all;
    const search = h("input", { type: "search", value: this.query, placeholder: t("search") });
    search.oninput = () => { this.query = search.value; this.render(); const s = this.el.querySelector("input[type=search]"); s.focus(); s.setSelectionRange(s.value.length, s.value.length); };
    const viewBtn = (v, ic, title) => h("button", { class: "tog" + (this.view === v ? " on" : ""), title, html: icon(ic, 14), onclick: () => { this.view = v; localStorage.setItem("etm-bin-view", v); this.render(); } });
    el.append(
      h("div", { class: "bin-top" }, h("span", { class: "pname", dir: "auto" }, p.name + ".etm"), h("span", { class: "count" }, t("nItems", { n: all.length }))),
      h("div", { class: "bin-search" }, h("span", { class: "search-ico", html: icon("search", 13) }), search));
    const scrollBox = h("div", { class: "bin-scroll", style: { "--bz": this.zoom } });
    if (!all.length) scrollBox.append(h("div", { class: "bin-empty" }, t("noMediaYet")));
    // bins = the folders the files came from
    const groups = new Map();
    for (const m of list) { const f = folderOf(m.path) || t("project"); if (!groups.has(f)) groups.set(f, []); groups.get(f).push(m); }
    const fps = this.store.fps;
    if (this.view === "list" && list.length) {
      const table = h("table", { class: "bin-table" },
        h("colgroup", {}, h("col", { style: { width: "46%" } }), h("col", { style: { width: "14%" } }), h("col", { style: { width: "22%" } }), h("col", { style: { width: "18%" } })),
        h("thead", {}, h("tr", {}, h("th", {}, t("colName")), h("th", {}, t("colFps")), h("th", {}, t("colDuration")), h("th", {}, t("colSize")))));
      const body = h("tbody");
      for (const [folder, items] of groups) {
        const open = !this.closed.has(folder);
        body.append(h("tr", { class: "folder", onclick: () => { open ? this.closed.add(folder) : this.closed.delete(folder); this.render(); } },
          h("td", { colspan: 4 }, h("div", { class: "nm" }, h("span", { class: "lead" }, open ? "▾" : "▸"), h("span", { html: icon("folder", 14) }), h("span", { dir: "auto" }, `${folder} (${items.length})`)))));
        if (!open) continue;
        for (const m of items) body.append(this.row(m, fps));
      }
      table.append(body);
      scrollBox.append(table);
    } else if (list.length) {
      const grid = h("div", { class: "bin-grid" });
      for (const m of list) grid.append(this.tile(m));
      scrollBox.append(grid);
    }
    // FilmCraft's bottom bar: list / icon view, a size slider, then add, import, new item and delete
    const zoom = h("input", { type: "range", min: 0, max: 100, value: this.zoom, class: "bin-zoom", title: t("zoom") });
    zoom.oninput = () => { this.zoom = Number(zoom.value); localStorage.setItem("etm-bin-zoom", this.zoom); scrollBox.style.setProperty("--bz", this.zoom); };
    const sel = this.sel && p.media[this.sel];
    const ib = (ic, title, fn, dis) => h("button", { class: "icon-btn", title, html: icon(ic, 16), onclick: fn, disabled: dis || undefined });
    const newBtn = ib("newItem", t("newItem"), () => {
      const r = newBtn.getBoundingClientRect();
      contextMenu(r.left, r.top - 4, this.newItems.map(([label, fn]) => ({ label, onClick: fn })), { up: true });
    });
    el.append(scrollBox,
      h("div", { class: "bin-actions" },
        viewBtn("list", "list", t("listView")), viewBtn("icon", "grid", t("iconView")), zoom,
        h("div", { class: "spacer" }),
        sel ? h("button", { class: "small", title: t("addAtPlayhead"), onclick: () => this.add(sel) }, "＋ " + t("timeline")) : null,
        sel?.kind === "audio" ? h("button", { class: "small", onclick: () => this.add(sel, "music") }, "♫ " + t("asMusic")) : null,
        ib("folder", t("importMedia") + " (Ctrl+I)", () => this.importDialog()),
        this.newItems.length ? newBtn : null,
        ib("trash", t("removeMedia"), () => this.removeSelected(), !sel)));
    scrollBox.scrollTop = scroll;
  }

  // Takes a file out of the project (the file on disk stays). Only when no clip uses it.
  removeSelected() {
    const p = this.store.project, id = this.sel;
    if (!p?.media[id]) return;
    const used = p.tracks.some((tr) => tr.clips.some((c) => c.media === id));
    if (used) { toast(t("mediaInUse"), "info"); return; }
    this.store.change((pp) => { delete pp.media[id]; }, { label: t("removeMedia") });
    this.sel = null;
  }

  common(el, m) {
    el.draggable = true;
    el.addEventListener("dragstart", (e) => { e.dataTransfer.setData("etm/media", m.id); e.dataTransfer.effectAllowed = "copy"; });
    el.addEventListener("click", () => { this.sel = m.id; this.onSelect?.(m); this.render(); });
    el.addEventListener("dblclick", () => this.onOpenSource?.(m));
    el.title = m.path;
    return el;
  }

  row(m, fps) {
    const thumb = m.kind === "audio" ? h("span", { html: icon("audio", 14) }) : h("img", { class: "thumb", loading: "lazy", src: `/api/thumb/${m.key}/1`, alt: "" });
    const dur = m.kind === "image" ? "—" : fmtTC(m.duration || 0, Math.round(m.fps || fps));
    return this.common(h("tr", { class: "item" + (this.sel === m.id ? " sel" : "") },
      h("td", {}, h("div", { class: "nm" }, h("span", { class: "lead" }), thumb, h("span", { dir: "ltr" }, m.name))),
      h("td", { class: "mono" }, m.fps ? (Math.round(m.fps * 100) / 100).toFixed(2) : "—"),
      h("td", { class: "mono" }, dur),
      h("td", { class: "mono" }, m.width ? `${m.width}×${m.height}` : m.kind)), m);
  }

  tile(m) {
    const pic = m.kind === "audio" ? h("div", { class: "tile-pic audio", html: icon("audio", 28) }) : h("img", { class: "tile-pic", loading: "lazy", src: `/api/thumb/${m.key}/1`, alt: "" });
    return this.common(h("div", { class: "tile" + (this.sel === m.id ? " sel" : "") }, pic,
      h("div", { class: "tile-name", dir: "ltr" }, m.name),
      h("div", { class: "tile-dur", dir: "ltr" }, m.kind === "image" ? "" : fmtTC(m.duration || 0, Math.round(m.fps || 25)))), m);
  }
}

// ---------- Info ----------
export class InfoPanel {
  constructor(el, store, { getBinSel }) {
    this.el = el; this.store = store; this.getBinSel = getBinSel;
    for (const ev of ["change", "select"]) store.on(ev, () => this.render());
  }
  render() {
    const p = this.store.project, el = this.el;
    el.replaceChildren();
    if (!p) return;
    const fps = p.settings.fps;
    const kv = (rows) => h("div", { class: "kv" }, ...rows.filter(Boolean).flatMap(([k, v]) => [h("span", { class: "k" }, k), h("span", { class: "v", dir: "auto" }, v)]));
    const sel = this.store.selected();
    if (sel.length === 1) {
      const { clip: c } = sel[0];
      const m = p.media[c.media];
      el.append(h("div", { class: "prop-cat" }, m?.name || (c.type === "title" ? t("title") : t("light"))), kv([
        m && [t("path"), m.path], m && [t("type"), m.kind + (m.codec ? " · " + m.codec : "")],
        m?.width && [t("colSize"), `${m.width} × ${m.height}`], m?.fps && [t("colFps"), (Math.round(m.fps * 100) / 100) + " fps"],
        m?.duration && [t("mediaDuration"), fmtTC(m.duration, Math.round(m.fps || fps))],
        c.in !== undefined && [t("sourceIn"), fmtTC(c.in, Math.round(m?.fps || fps))],
        [t("start"), fmtTC(c.start, fps)], [t("end"), fmtTC(c.start + c.dur, fps)], [t("duration"), fmtTC(c.dur, fps)],
        c.speed && c.speed !== 1 && [t("speed"), Math.round(c.speed * 100) + "%"],
      ]));
    } else {
      const m = p.media[this.getBinSel?.()];
      if (m) el.append(h("div", { class: "prop-cat" }, m.name), kv([[t("path"), m.path], [t("type"), m.kind], m.width && [t("colSize"), `${m.width} × ${m.height}`],
        m.fps && [t("colFps"), (Math.round(m.fps * 100) / 100) + " fps"], m.duration && [t("mediaDuration"), fmtTC(m.duration, Math.round(m.fps || fps))], [t("sound"), m.audio ? t("yes") : t("no")]]));
    }
    const clips = p.tracks.reduce((s, tr) => s + tr.clips.length, 0);
    el.append(h("div", { class: "prop-cat" }, t("sequence") + ": " + p.name), kv([
      [t("frameSize"), `${p.settings.width} × ${p.settings.height}`], [t("frameRate"), p.settings.fps + " fps"],
      [t("duration"), fmtTC(this.store.end(), fps)], [t("clipsCount"), String(clips)], [t("mediaCount"), String(Object.keys(p.media).length)],
      p.io && [t("inOut"), `${fmtTC(p.io.in, fps)} → ${fmtTC(p.io.out, fps)}`],
    ]));
  }
}

// ---------- Markers ----------
export class MarkersPanel {
  constructor(el, store, { getTime, seek, saveFile }) {
    this.el = el; this.store = store; this.getTime = getTime; this.seek = seek; this.saveFile = saveFile;
    store.on("change", () => { if (!this.editing) this.render(); });
  }
  add(at = this.getTime(), extra = {}) {
    const id = "m" + Math.random().toString(16).slice(2, 10);
    this.store.change((p) => {
      p.marks = p.marks || [];
      const n = p.marks.length + 1;
      p.marks.push({ id, t: this.store.snapFrame(at), name: `${t("marker")} ${n}`, color: "green", dur: 0, ...extra });
    }, { label: t("hMarker") });
    return id;
  }
  render() {
    const p = this.store.project, el = this.el;
    el.replaceChildren();
    if (!p) return;
    const fps = p.settings.fps;
    const marks = (p.marks || []).slice().sort((a, b) => a.t - b.t);
    el.append(h("div", { class: "bin-actions top" },
      h("button", { class: "small", onclick: () => this.add() }, "◆ " + t("addMarker")),
      h("div", { class: "spacer" }),
      h("button", { class: "small", disabled: !marks.length, onclick: () => this.saveFile(`${p.name} markers.csv`, marksCsv(p, (s) => fmtTC(s, fps))) }, t("exportCsv"))));
    if (!marks.length) { el.append(h("div", { class: "bin-empty" }, t("noMarkers"))); return; }
    const list = h("div", { class: "list" });
    for (const m of marks) {
      const set = (k) => (v) => this.store.change((pp) => { const x = pp.marks.find((q) => q.id === m.id); if (x) x[k] = v; }, { label: t("hMarker") });
      const col = h("select", { class: "mini-select" }, ...Object.keys(MARK_COLORS).map((c) => h("option", { value: c, selected: c === (m.color || "green") }, t("col_" + c))));
      col.onchange = () => set("color")(col.value);
      const name = h("input", { type: "text", value: m.name || "", dir: "auto" });
      name.onfocus = () => { this.editing = true; };
      name.onchange = () => { this.editing = false; set("name")(name.value); };
      name.onblur = () => { this.editing = false; };
      const dur = h("input", { type: "number", value: m.dur || 0, min: 0, step: 1 / fps, class: "num-sm", title: t("duration") + " (s)" });
      dur.onchange = () => set("dur")(Math.max(0, Number(dur.value) || 0));
      list.append(h("div", { class: "list-row mk", onclick: (e) => { if (!e.target.closest("input, select, button")) this.seek(m.t); } },
        h("span", { class: "mk-dot", style: { background: MARK_COLORS[m.color] || MARK_COLORS.green } }),
        h("span", { class: "tc", dir: "ltr" }, fmtTC(m.t, fps)), name, h("span", { class: "row" }, dur, col,
          h("button", { class: "icon-btn", title: t("delete"), onclick: () => this.store.change((pp) => { pp.marks = pp.marks.filter((q) => q.id !== m.id); }, { label: t("hMarker") }) }, "✕"))));
    }
    el.append(list);
  }
}

// ---------- History ----------
export class HistoryPanel {
  constructor(el, store) {
    this.el = el; this.store = store;
    store.on("history", () => this.render());
    store.on("load", () => this.render());
  }
  render() {
    const el = this.el, s = this.store;
    el.replaceChildren();
    const list = h("div", { class: "list" });
    const row = (label, i, cls) => list.append(h("div", { class: "list-row hist " + cls, onclick: () => s.jumpTo(i) }, h("span", { class: "dim" }, i < 0 ? "◇" : "●"), h("span", { dir: "auto" }, label)));
    row(t("hOpen"), -1, s.history.length ? "" : "on");
    s.history.forEach((e, i) => row((typeof e === "string" ? "" : e.label) || t("hEdit"), i, i === s.history.length - 1 ? "on" : ""));
    s.future.slice().reverse().forEach((e, j) => row((typeof e === "string" ? "" : e.label) || t("hEdit"), s.history.length + j, "future"));
    el.append(list);
    list.lastElementChild?.scrollIntoView?.({ block: "nearest" });
  }
}
