// The lower-left panels: Project (bins with thumbnails, list or icon view, search, drag to the
// timeline), Info, Markers and History.
import { modelThumb } from "./obj3d.js";
import { h, toast, browse, contextMenu, confirmBox, promptBox } from "./dialogs.js";
import { clipboard } from "./editcmds.js";
import { post, waitJob } from "./api.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { newClipId, overwrite } from "./store.js";
import { fmtTC } from "./timeline.js";
import { MARK_COLORS, marksCsv } from "./edit.js";
import { hoverScrub } from "./hoverscrub.js";
import { lazyPanel } from "./lazy.js";

const folderOf = (p) => { const parts = String(p || "").split(/[\\/]/); return parts.length > 1 ? parts[parts.length - 2] : ""; };
const kindIcon = (m) => (m.kind === "audio" ? "audio" : m.kind === "image" ? "image" : m.kind === "model" ? "cube" : "film");

export class ProjectPanel {
  constructor(el, store, { getTime, jobs, onOpenSource, newItems, add3d }) {
    this.el = el; this.store = store; this.getTime = getTime; this.jobs = jobs; this.onOpenSource = onOpenSource; this.newItems = newItems || []; this.add3d = add3d;
    this.view = localStorage.getItem("etm-bin-view") || "list";
    this.zoom = Number(localStorage.getItem("etm-bin-zoom")) || 50;
    this.query = ""; this.closed = new Set(); this.sel = null;
    this.openBin = null;               // the bin shown in the icon view (null: the top)
    this.sels = new Set();             // the selected files (click, Ctrl+click, Shift+click)
    this.shown = [];                   // the files in the order they are listed (for Shift+click)
    // drawn again only when the files or bins changed: with many files that is slow, and most changes
    // (moving a clip, dragging a value) do not touch them
    const ask = lazyPanel(store, el, () => this.render(), { change: false });
    let sig = "";
    store.on("change", () => {
      let gone = false;
      for (const id of [...this.sels]) if (!store.project?.media[id]) { this.sels.delete(id); gone = true; }
      if (this.sel && !store.project?.media[this.sel]) { this.sel = null; gone = true; }
      const now = this.sig();
      if (now === sig && !gone) return;
      sig = now; ask();
    });
    store.on("load", () => { this.sels.clear(); this.sel = null; });
    el.addEventListener("contextmenu", (e) => {
      if (e.target.closest("input, textarea")) return;
      e.preventDefault();
      const binEl = e.target.closest("[data-bin]");
      if (binEl) { const b = (this.store.project.bins || []).find((x) => x.id === binEl.dataset.bin); if (b) this.binMenu(e.clientX, e.clientY, b); return; }
      const item = e.target.closest("[data-media]");
      if (item && !this.sels.has(item.dataset.media)) this.pick(item.dataset.media, {});
      this.menu(e.clientX, e.clientY);
    });
    el.addEventListener("click", (e) => {
      if (this.boxEnded) { this.boxEnded = false; return; }
      if (!e.target.closest("[data-media], [data-bin], button, input, .folder, select")) { this.sels.clear(); this.sel = null; this.render(); }
    });
    this.render();
  }

  // what this panel shows of the project
  sig() {
    const p = this.store.project;
    return p ? JSON.stringify([p.id, p.name, p.bins, p.settings.fps, Object.values(p.media)]) : "";
  }

  async importDialog() {
    const r = await browse({ title: t("importMedia"), mode: "any", kinds: "video,audio,image,model" });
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
    if (m.kind === "model") { this.add3d?.({ kind: "model", media: m.id }); return; }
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
    const bins = p.bins || [], binOf = (m) => (m.bin && bins.find((b) => b.id === m.bin)) || null;
    const list = q ? all.filter((m) => m.name.toLowerCase().includes(q) || folderOf(m.path).toLowerCase().includes(q) || binOf(m)?.name.toLowerCase().includes(q)) : all;
    if (this.openBin && !bins.some((b) => b.id === this.openBin)) this.openBin = null;
    const search = h("input", { type: "search", value: this.query, placeholder: t("search") });
    search.oninput = () => { this.query = search.value; this.render(); const s = this.el.querySelector("input[type=search]"); s.focus(); s.setSelectionRange(s.value.length, s.value.length); };
    const viewBtn = (v, ic, title) => h("button", { class: "tog" + (this.view === v ? " on" : ""), title, html: icon(ic, 14), onclick: () => { this.view = v; localStorage.setItem("etm-bin-view", v); this.render(); } });
    el.append(
      h("div", { class: "bin-top" }, h("span", { class: "pname", dir: "auto" }, p.name + ".etm"), h("span", { class: "count" }, t("nItems", { n: all.length }))),
      h("div", { class: "bin-search" }, h("span", { class: "search-ico", html: icon("search", 13) }), search));
    const scrollBox = h("div", { class: "bin-scroll", style: { "--bz": this.zoom } });
    this.boxSelect(scrollBox);
    if (!all.length) scrollBox.append(h("div", { class: "bin-empty" }, t("noMediaYet")));
    // groups: the bins made in the project first, then the folders the other files came from
    const groups = [], byKey = new Map();
    for (const b of bins) { const g = { key: "bin:" + b.id, name: b.name, bin: b, items: [] }; groups.push(g); byKey.set(g.key, g); }
    for (const m of list) {
      const b = binOf(m), key = b ? "bin:" + b.id : "dir:" + (folderOf(m.path) || t("project"));
      if (!byKey.has(key)) { const g = { key, name: key.slice(4), items: [] }; groups.push(g); byKey.set(key, g); }
      byKey.get(key).items.push(m);
    }
    const fps = this.store.fps;
    this.shown = [];
    if (this.view === "list" && (list.length || bins.length)) {
      const table = h("table", { class: "bin-table" },
        h("colgroup", {}, h("col", { style: { width: "46%" } }), h("col", { style: { width: "14%" } }), h("col", { style: { width: "22%" } }), h("col", { style: { width: "18%" } })),
        h("thead", {}, h("tr", {}, h("th", {}, t("colName")), h("th", {}, t("colFps")), h("th", {}, t("colDuration")), h("th", {}, t("colSize")))));
      const body = h("tbody");
      for (const g of groups) {
        if (q && !g.items.length) continue;
        const open = !this.closed.has(g.key);
        const tr = h("tr", { class: "folder" + (g.bin ? " ubin" : ""), onclick: () => { open ? this.closed.add(g.key) : this.closed.delete(g.key); this.render(); } },
          h("td", { colspan: 4 }, h("div", { class: "nm" }, h("span", { class: "lead" }, open ? "▾" : "▸"), h("span", { html: icon("folder", 14) }), h("span", { dir: "auto" }, `${g.name} (${g.items.length})`))));
        if (g.bin) this.binTarget(tr, g.bin.id);
        body.append(tr);
        if (!open) continue;
        for (const m of g.items) { this.shown.push(m.id); body.append(this.row(m, fps)); }
      }
      table.append(body);
      scrollBox.append(table);
    } else if (list.length || bins.length) {
      // icon view: the bins as folders, then the files that are in no bin; an open bin shows its files
      const grid = h("div", { class: "bin-grid" });
      const ob = this.openBin && bins.find((b) => b.id === this.openBin);
      if (ob) {
        const back = h("div", { class: "bin-path", onclick: () => { this.openBin = null; this.render(); } }, h("span", { class: "lead" }, "◂"), h("span", { html: icon("folder", 14) }), h("span", { dir: "auto" }, ob.name));
        this.binTarget(back, null);
        scrollBox.append(back);
        for (const m of list.filter((x) => x.bin === ob.id)) { this.shown.push(m.id); grid.append(this.tile(m)); }
      } else {
        for (const g of groups.filter((x) => x.bin && (!q || x.items.length))) grid.append(this.binTile(g.bin, g.items.length));
        for (const m of list.filter((x) => !binOf(x))) { this.shown.push(m.id); grid.append(this.tile(m)); }
      }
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
        ib("trash", t("removeMedia"), () => this.removeSelected(), !this.sels.size)));
    scrollBox.scrollTop = scroll;
  }

  // A drag on empty space in the list or the icons draws a box: every file it touches is selected
  // (Shift or Ctrl adds to the selection).
  boxSelect(box) {
    box.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest("[data-media], button, input, select, .folder, thead")) return;
      const r0 = box.getBoundingClientRect();
      const add = e.shiftKey || e.ctrlKey || e.metaKey;
      const d = { x: e.clientX - r0.left + box.scrollLeft, y: e.clientY - r0.top + box.scrollTop, base: add ? new Set(this.sels) : new Set(), moved: false, el: null };
      const move = (ev) => {
        const r = box.getBoundingClientRect();
        const x = ev.clientX - r.left + box.scrollLeft, y = ev.clientY - r.top + box.scrollTop;
        if (!d.moved && Math.hypot(x - d.x, y - d.y) < 4) return;
        if (!d.moved) { d.moved = true; d.el = h("div", { class: "bin-box" }); box.append(d.el); box.setPointerCapture?.(ev.pointerId); }
        const a = { l: Math.min(d.x, x), t: Math.min(d.y, y), r: Math.max(d.x, x), b: Math.max(d.y, y) };
        Object.assign(d.el.style, { left: a.l + "px", top: a.t + "px", width: a.r - a.l + "px", height: a.b - a.t + "px" });
        // the box in screen space, to compare with each file's place
        const sl = { l: a.l + r.left - box.scrollLeft, t: a.t + r.top - box.scrollTop, r: a.r + r.left - box.scrollLeft, b: a.b + r.top - box.scrollTop };
        const sels = new Set(d.base);
        let last = null;
        for (const it of box.querySelectorAll("[data-media]")) {
          const q = it.getBoundingClientRect();
          const hit = q.left < sl.r && q.right > sl.l && q.top < sl.b && q.bottom > sl.t;
          if (hit) { sels.add(it.dataset.media); last = it.dataset.media; }
          it.classList.toggle("sel", sels.has(it.dataset.media));
        }
        this.sels = sels;
        if (last) this.sel = last;
        // near the top or bottom edge the list scrolls
        if (ev.clientY > r.bottom - 16) box.scrollTop += 12; else if (ev.clientY < r.top + 16) box.scrollTop -= 12;
      };
      const up = () => {
        box.removeEventListener("pointermove", move);
        box.removeEventListener("pointerup", up);
        box.removeEventListener("pointercancel", up);
        if (!d.moved) return;
        d.el.remove();
        this.boxEnded = true;
        setTimeout(() => { this.boxEnded = false; }, 0);
        if (!this.sels.size) this.sel = null;
        this.render();
      };
      box.addEventListener("pointermove", move);
      box.addEventListener("pointerup", up);
      box.addEventListener("pointercancel", up);
    });
  }

  // ---------- selection and the edit commands ----------
  pick(id, e) {
    if (e.shiftKey && this.sel && this.shown.includes(this.sel)) {
      const a = this.shown.indexOf(this.sel), b = this.shown.indexOf(id);
      if (!(e.ctrlKey || e.metaKey)) this.sels.clear();
      for (const x of this.shown.slice(Math.min(a, b), Math.max(a, b) + 1)) this.sels.add(x);
    } else if (e.ctrlKey || e.metaKey) { if (this.sels.has(id)) this.sels.delete(id); else this.sels.add(id); this.sel = id; }
    else { this.sels = new Set([id]); this.sel = id; }
    const m = this.store.project.media[id];
    if (m) this.onSelect?.(m);
    this.render();
  }
  selectedIds() { const p = this.store.project; return [...this.sels].filter((id) => p?.media[id]); }

  menu(x, y) {
    const ids = this.selectedIds(), one = ids.length === 1 ? this.store.project.media[ids[0]] : null, mod = navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl+";
    contextMenu(x, y, [
      { label: t("addAtPlayhead"), disabled: !one, onClick: () => this.add(one) },
      { label: t("openInSource"), disabled: !one || one.kind === "model", onClick: () => this.onOpenSource?.(one) },
      ...(one?.kind === "image" ? [{ label: t("make3dLogo"), onClick: () => this.add3d?.({ kind: "picture", media: one.id, depth: 8, mat: "custom", metal: 0, rough: 40, color: "#ffffff" }) }] : []),
      { label: t("openInFolder"), disabled: !one, onClick: () => this.reveal(one) },
      { label: t("moveToBin"), disabled: !ids.length, sub: [
        ...(this.store.project.bins || []).map((b) => ({ label: b.name, checked: ids.every((id) => this.store.project.media[id]?.bin === b.id), onClick: () => this.moveToBin(ids, b.id) })),
        { label: t("newBin") + "…", onClick: () => this.newBin() },
        { label: t("outOfBin"), disabled: !ids.some((id) => this.store.project.media[id]?.bin), onClick: () => this.moveToBin(ids, null) },
      ] },
      { sep: true },
      { label: t("cut"), hint: mod + "X", disabled: !ids.length, onClick: () => this.cmd.cut() },
      { label: t("copy"), hint: mod + "C", disabled: !ids.length, onClick: () => this.cmd.copy() },
      { label: t("paste"), hint: mod + "V", disabled: clipboard.kind !== "media", onClick: () => this.cmd.paste() },
      { label: t("duplicate"), hint: mod + "Shift+D", disabled: !ids.length, onClick: () => this.cmd.duplicate() },
      { label: t("delete"), hint: "Del", disabled: !ids.length, onClick: () => this.cmd.del() },
      { sep: true },
      { label: t("selectAll"), hint: mod + "A", onClick: () => this.cmd.selectAll() },
      { label: t("importMedia") + "…", onClick: () => this.importDialog() },
    ]);
  }

  // ---------- bins (folders made in the project; a file's record keeps its bin's id) ----------
  // A bin row or tile takes files dragged from the panel (binId null: out of the bin).
  binTarget(el, binId) {
    if (binId) el.dataset.bin = binId;
    el.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("etm/media")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; el.classList.add("drop"); } });
    el.addEventListener("dragleave", () => el.classList.remove("drop"));
    el.addEventListener("drop", (e) => {
      el.classList.remove("drop");
      const id = e.dataTransfer.getData("etm/media");
      if (!id) return;
      e.preventDefault();
      this.moveToBin(this.sels.has(id) ? this.selectedIds() : [id], binId);
    });
  }

  binTile(b, n) {
    const el = h("div", { class: "tile bin-tile", title: b.name, ondblclick: () => { this.openBin = b.id; this.render(); } },
      h("div", { class: "tile-pic folder-pic", html: icon("folder", 34) }),
      h("div", { class: "tile-name", dir: "auto" }, b.name),
      h("div", { class: "tile-dur" }, t("nItems", { n })));
    this.binTarget(el, b.id);
    return el;
  }

  // File → New item → Bin: a new bin; the selected files go into it.
  async newBin() {
    const p = this.store.project;
    const name = await promptBox(t("binName"), `${t("bin")} ${(p.bins || []).length + 1}`, t("ok"));
    if (!name) return;
    const id = "b" + Math.random().toString(16).slice(2, 10), ids = this.selectedIds();
    this.store.change((pp) => {
      pp.bins = [...(pp.bins || []), { id, name }];
      for (const mid of ids) if (pp.media[mid]) pp.media[mid].bin = id;
    }, { label: t("newBin") });
    this.closed.delete("bin:" + id);
    this.render();
  }

  moveToBin(ids, binId) {
    if (!ids.length) return;
    this.store.change((pp) => { for (const id of ids) { const m = pp.media[id]; if (!m) continue; if (binId) m.bin = binId; else delete m.bin; } }, { label: t("moveToBin") });
  }

  binMenu(x, y, b) {
    contextMenu(x, y, [
      { label: t("openBin"), onClick: () => { this.view = "icon"; localStorage.setItem("etm-bin-view", "icon"); this.openBin = b.id; this.render(); } },
      { label: t("rename") + "…", onClick: async () => {
        const name = await promptBox(t("binName"), b.name, t("ok"));
        if (name) this.store.change((pp) => { const x = (pp.bins || []).find((q) => q.id === b.id); if (x) x.name = name; }, { label: t("rename") });
      } },
      { label: t("deleteBin"), onClick: () => this.store.change((pp) => {
        pp.bins = (pp.bins || []).filter((q) => q.id !== b.id);
        for (const m of Object.values(pp.media)) if (m.bin === b.id) delete m.bin;     // the files stay in the project
      }, { label: t("deleteBin") }) },
    ]);
  }

  // Shows the file in its folder on this PC, selected.
  async reveal(m) {
    try { await this.store.save(); await post(`/api/projects/${this.store.project.id}/reveal-media`, { media: m.id }); }
    catch (e) { toast(e.message, "error"); }
  }

  // What Cut / Copy / Paste / Duplicate / Delete do when the Project panel is in use.
  get cmd() {
    const copies = (ids) => this.store.change((p) => {
      const made = [];
      for (const id of ids) {
        const m = clipboard.data?.media?.[id] || p.media[id];
        if (!m) continue;
        const nid = "m" + Math.random().toString(16).slice(2, 12);
        p.media[nid] = { ...structuredClone(m), id: nid, name: m.name.replace(/(\.[^.]*)?$/, (ext) => " " + t("copySuffix") + (ext || "")) };
        made.push(nid);
      }
      this.sels = new Set(made); this.sel = made[0] || null;
    }, { label: t("duplicate") });
    return {
      copy: () => { const ids = this.selectedIds(); if (!ids.length) return false; clipboard.kind = "media"; clipboard.data = { ids, media: Object.fromEntries(ids.map((id) => [id, structuredClone(this.store.project.media[id])])) }; },
      cut: () => { const ids = this.selectedIds(); if (!ids.length) return false; clipboard.kind = "media"; clipboard.data = { ids, media: Object.fromEntries(ids.map((id) => [id, structuredClone(this.store.project.media[id])])), cut: true }; this.removeSelected(); },
      paste: () => {
        if (clipboard.kind !== "media") return false;
        const p = this.store.project, { ids, cut } = clipboard.data;
        // a cut file comes back as it was; a copied one as a copy
        if (cut) { this.store.change((pp) => { for (const id of ids) if (!pp.media[id]) pp.media[id] = structuredClone(clipboard.data.media[id]); this.sels = new Set(ids); }, { label: t("paste") }); clipboard.data = { ...clipboard.data, cut: false }; }
        else copies(ids.filter((id) => clipboard.data.media[id] || p.media[id]));
      },
      duplicate: () => { const ids = this.selectedIds(); if (!ids.length) return false; copies(ids); },
      del: () => { if (!this.selectedIds().length) return false; this.removeSelected(); },
      selectAll: () => { this.sels = new Set(this.shown); this.render(); },
    };
  }

  // Takes the selected files out of the project (the files on disk stay). Files used by clips on the
  // timeline are taken out with those clips, after asking.
  async removeSelected() {
    const p = this.store.project, ids = this.selectedIds();
    if (!ids.length) return;
    const set = new Set(ids);
    const used = p.tracks.reduce((n, tr) => n + tr.clips.filter((c) => set.has(c.media)).length, 0);
    if (used && !(await confirmBox(t("mediaInUseAsk", { n: used }), t("delete")))) return;
    this.store.change((pp) => {
      for (const id of ids) delete pp.media[id];
      for (const tr of pp.tracks) tr.clips = tr.clips.filter((c) => !set.has(c.media));
    }, { label: t("removeMedia") });
    this.sels.clear(); this.sel = null;
    this.render();
  }

  common(el, m) {
    el.draggable = true;
    el.dataset.media = m.id;
    el.addEventListener("dragstart", (e) => { e.dataTransfer.setData("etm/media", m.id); e.dataTransfer.effectAllowed = "copy"; });
    el.addEventListener("click", (e) => this.pick(m.id, e));
    el.addEventListener("dblclick", () => (m.kind === "model" ? this.add(m) : this.onOpenSource?.(m)));
    el.title = m.path;
    return el;
  }

  row(m, fps) {
    const thumb = m.pending ? h("span", { html: icon("nest", 14) }) : m.kind === "audio" ? h("span", { html: icon("audio", 14) }) : m.kind === "model" ? modelPic(m, "thumb") : h("img", { class: "thumb", loading: "lazy", src: `/api/thumb/${m.key}/1`, alt: "" });
    const dur = m.kind === "image" || m.kind === "model" ? "—" : fmtTC(m.duration || 0, Math.round(m.fps || fps));
    return this.common(h("tr", { class: "item" + (this.sels.has(m.id) ? " sel" : "") },
      h("td", {}, h("div", { class: "nm" }, h("span", { class: "lead" }), thumb, h("span", { dir: "ltr" }, m.name))),
      h("td", { class: "mono" }, m.fps ? (Math.round(m.fps * 100) / 100).toFixed(2) : "—"),
      h("td", { class: "mono" }, dur),
      h("td", { class: "mono" }, m.width ? `${m.width}×${m.height}` : m.kind)), m);
  }

  tile(m) {
    let pic = m.pending ? h("div", { class: "tile-pic audio", html: icon("nest", 28) }) : m.kind === "audio" ? h("div", { class: "tile-pic audio", html: icon("audio", 28) }) : m.kind === "model" ? modelPic(m, "tile-pic") : h("img", { class: "tile-pic", loading: "lazy", src: `/api/thumb/${m.key}/1`, alt: "" });
    // a video: move the mouse across its picture to see it (hover scrub)
    if (m.kind === "video" && !m.pending && this.store.project) {
      pic = h("div", { class: "tile-picwrap" }, pic);
      hoverScrub(pic, `/api/media/${this.store.project.id}/${m.id}` + (m.nest ? `?k=${m.key}` : ""));
    }
    return this.common(h("div", { class: "tile" + (this.sels.has(m.id) ? " sel" : "") }, pic,
      h("div", { class: "tile-name", dir: "ltr" }, m.name),
      h("div", { class: "tile-dur", dir: "ltr" }, m.kind === "image" ? "" : m.kind === "model" ? "3D" : fmtTC(m.duration || 0, Math.round(m.fps || 25)))), m);
  }
}

// ---------- Info ----------
export class InfoPanel {
  constructor(el, store, { getBinSel }) {
    this.el = el; this.store = store; this.getBinSel = getBinSel;
    const ask = lazyPanel(store, el, () => this.render());
    store.on("select", () => ask());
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
    lazyPanel(store, el, () => this.render(), { busy: () => this.editing });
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

// A 3D model's picture (drawn in the page once the model is loaded); a cube until then.
function modelPic(m, cls) {
  const img = h("img", { class: cls + " model-pic", alt: "", src: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 18"><rect width="32" height="18" fill="#1b1b1b"/><path d="M16 4l5 2.5v5L16 14l-5-2.5v-5z M11 6.5l5 2.5 5-2.5 M16 9v5" fill="none" stroke="#8a8a8a" stroke-width=".8"/></svg>') });
  modelThumb(m).then((url) => { if (url) img.src = url; });
  return img;
}
