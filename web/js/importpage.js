// The Import page, laid out like the big editors' import screen: places at the left (starred folders,
// home folders, drives, cloud), the folder in the middle as tiles with pictures (or a list) and tick
// boxes, Import settings at the right (put them in a new bin, copy them first, add them to the
// timeline), and at the bottom the picked files with Cancel and Import.
import { h, toast, browse, contextMenu } from "./dialogs.js";
import { t } from "./i18n.js";
import { get, post, waitJob } from "./api.js";
import { icon } from "./icons.js";
import { newClipId } from "./store.js";
import { hoverScrub } from "./hoverscrub.js";

const KEY = "etm-imp";
const fmtLen = (s) => {
  if (!s) return "";
  s = Math.round(s);
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return (hh ? hh + ":" + String(mm).padStart(2, "0") : mm) + ":" + String(ss).padStart(2, "0");
};
const fmtSize = (b) => (b >= 1024 ** 3 ? (b / 1024 ** 3).toFixed(1) + " GB" : b >= 1024 ** 2 ? Math.round(b / 1024 ** 2) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
const sep = (p) => (p.includes("\\") ? "\\" : "/");
const baseName = (p) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

const norm = (p) => String(p || "").replace(/\\/g, "/").toLowerCase();

export class ImportPage {
  constructor({ store, layout, jobs, onDone }) {
    this.store = store; this.layout = layout; this.jobs = jobs; this.onDone = onDone;
    let s = {};
    try { s = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { /* fresh */ }
    this.st = { view: "grid", size: 170, sort: "name", filter: "all", path: "", bin: true, copy: false, copyTo: "", timeline: false, ...s };
    this.sel = new Map();           // path -> entry
    this.entries = []; this.query = ""; this.places = null; this.busy = false;
    this.lengths = new Map();
    this.el = h("div", { id: "import-page", class: "imp", hidden: true });
    document.body.append(this.el);
    window.addEventListener("resize", () => { if (this.isOpen()) this.place(); });
    // files that arrive while the page is open (another import) get their mark at once
    store.on("change", () => { if (!this.isOpen()) return; const was = this.knownSig; this.known(); if (was !== this.knownSig && !this.busy) this.render(); });
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.target.closest("input")) { e.preventDefault(); this.close(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && !e.target.closest("input")) { e.preventDefault(); this.selectAll(true); }
      e.stopPropagation();
    });
  }
  // The files the project has already, by path, and by name and size (a copy made by "Copy media" lies
  // somewhere else). Marked "Imported" on this page.
  known() {
    const p = this.store.project, sig = p ? p.id + "|" + Object.keys(p.media).join() : "";
    if (this.knownSig !== sig) {
      this.knownSig = sig;
      this.has = new Set(Object.values(p?.media || {}).flatMap((m) => [norm(m.path), m.size ? `${m.name}|${m.size}`.toLowerCase() : ""]).filter(Boolean));
    }
    return this.has;
  }
  isIn(e) { return !e.dir && (this.known().has(norm(e.path)) || (e.size > 0 && this.known().has(`${e.name}|${e.size}`.toLowerCase()))); }
  doneMark(e) { return this.isIn(e) ? h("span", { class: "imp-done", title: t("importedHelp") }, "✓ " + t("imported")) : null; }
  save() { localStorage.setItem(KEY, JSON.stringify(this.st)); }
  isOpen() { return !this.el.hidden; }
  // over the work area, under the top bar
  place() {
    const r = document.getElementById("work").getBoundingClientRect();
    Object.assign(this.el.style, { top: r.top + "px", left: "0px", right: "0px", bottom: "0px" });
  }

  async open() {
    if (!this.store.project) { toast(t("openProjectFirst"), "info"); return; }
    this.place();
    this.el.hidden = false;
    document.body.classList.add("importing");
    document.querySelectorAll("#pages [data-page]").forEach((b) => b.classList.toggle("on", b.id === "page-import"));
    if (!this.places) await this.loadPlaces();
    await this.go(this.st.path || this.places?.local?.[0]?.path || "");
    this.el.tabIndex = -1; this.el.focus();
  }
  close() {
    this.el.hidden = true;
    document.body.classList.remove("importing");
    document.querySelectorAll("#pages [data-page]").forEach((b) => b.classList.toggle("on", b.dataset.page === this.layout.page));
  }
  async loadPlaces() {
    try { this.places = await get("/api/places"); } catch (e) { this.places = { local: [], devices: [], cloud: [], favorites: [], recent: [] }; toast(e.message, "error"); }
  }
  async go(p) {
    let data;
    try { data = await get(`/api/fs?path=${encodeURIComponent(p || "")}&kinds=video,audio,image,model`); }
    catch (e) { toast(e.message, "error"); if (p) return this.go(""); return; }
    this.cur = data; this.entries = data.entries; this.query = "";
    this.st.path = data.path; this.save();
    this.render();
  }

  // ---------- drawing ----------
  render() {
    const el = this.el;
    const scroll = el.querySelector(".imp-grid")?.scrollTop || 0;
    el.replaceChildren(h("div", { class: "imp-body" }, this.side(), this.middle(), this.settings()), this.tray());
    const g = el.querySelector(".imp-grid"); if (g) g.scrollTop = scroll;
  }
  side() {
    const P = this.places || {};
    const item = (ic, name, p, extra = {}) => h("button", { class: "imp-place" + (this.cur?.path === p ? " on" : ""), title: p, dir: "auto", onclick: () => this.go(p), ...extra }, h("span", { class: "imp-pico", html: icon(ic, 15) }), h("span", { class: "imp-pname" }, name));
    const group = (title, items) => (items.length ? h("div", { class: "imp-group" }, h("div", { class: "imp-ghead" }, title), ...items) : null);
    const fav = (P.favorites || []).map((p) => item("folder", baseName(p), p, { oncontextmenu: (e) => { e.preventDefault(); contextMenu(e.clientX, e.clientY, [{ label: t("removeFavorite"), onClick: () => this.toggleFav(p) }]); } }));
    const recent = (P.recent || []).slice(0, 5).map((p) => item("folder", baseName(p), p));
    const local = (P.local || []).map((x) => item({ home: "home", desktop: "layout", documents: "list", downloads: "down", videos: "film", music: "music", pictures: "image" }[x.key] || "folder", t("pl_" + x.key), x.path));
    const devices = (P.devices || []).map((x) => item("folder", x.name, x.path));
    const cloud = (P.cloud || []).map((x) => item("globe", x.name, x.path));
    return h("div", { class: "imp-side" }, group(t("favoritesWord"), fav), group(t("recentFolders"), recent), group(t("localWord"), local), group(t("devicesWord"), devices), group(t("cloudWord"), cloud));
  }
  visible() {
    const q = this.query.toLowerCase(), f = this.st.filter;
    const list = this.entries.filter((e) => (!q || e.name.toLowerCase().includes(q)) && (e.dir || f === "all" || e.kind === f));
    const by = this.st.sort;
    list.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1)
      : by === "date" ? (b.mtime || 0) - (a.mtime || 0)
        : by === "size" ? (b.size || 0) - (a.size || 0)
          : a.name.localeCompare(b.name, undefined, { numeric: true })));
    return list;
  }
  middle() {
    const cur = this.cur || { path: "", parent: null };
    // the path bar: each folder on the way can be clicked; ☆ stars this folder
    const crumbs = h("div", { class: "imp-crumbs", dir: "ltr" });
    crumbs.append(h("button", { class: "imp-crumb", title: t("devicesWord"), onclick: () => this.go(""), html: icon("folder", 15) }));
    if (cur.path) {
      const s = sep(cur.path), parts = cur.path.split(/[\\/]+/).filter(Boolean);
      let acc = cur.path.startsWith("/") ? "/" : "";
      parts.forEach((part, i) => {
        acc = i === 0 && !cur.path.startsWith("/") ? part + s : acc + (acc.endsWith(s) ? "" : s) + part;
        const target = acc;
        crumbs.append(h("span", { class: "imp-sep" }, "›"), h("button", { class: "imp-crumb" + (i === parts.length - 1 ? " last" : ""), onclick: () => this.go(target) }, part.replace(/:$/, ":")));
      });
      const starred = (this.places?.favorites || []).includes(cur.path);
      crumbs.append(h("button", { class: "imp-star" + (starred ? " on" : ""), title: starred ? t("removeFavorite") : t("addFavorite"), onclick: () => this.toggleFav(cur.path) }, starred ? "★" : "☆"));
    }
    const list = this.visible();
    const allOn = list.length > 0 && list.every((e) => this.sel.has(e.path));
    const selAll = h("label", { class: "imp-selall" }, h("input", { type: "checkbox", checked: allOn, onchange: (e) => this.selectAll(e.target.checked) }), h("span", {}, t("selectAll")));
    const size = h("input", { type: "range", min: 110, max: 300, step: 10, value: this.st.size, class: "imp-size", title: t("tileSize") });
    size.oninput = () => { this.st.size = Number(size.value); this.save(); this.el.querySelector(".imp-grid")?.style.setProperty("--tile", this.st.size + "px"); };
    const vbtn = (v, ic) => h("button", { class: "icon-btn" + (this.st.view === v ? " on" : ""), title: t(v === "grid" ? "iconView" : "listView"), html: icon(ic, 15), onclick: () => { this.st.view = v; this.save(); this.render(); } });
    const sortBtn = h("button", { class: "icon-btn", title: t("sortBy"), html: icon("list", 15), onclick: (e) => contextMenu(e.clientX, e.clientY, ["name", "date", "size"].map((k) => ({ label: t("sort_" + k), checked: this.st.sort === k, onClick: () => { this.st.sort = k; this.save(); this.render(); } }))) });
    const filtBtn = h("button", { class: "icon-btn" + (this.st.filter !== "all" ? " on" : ""), title: t("showOnly"), html: icon("search", 15), onclick: (e) => contextMenu(e.clientX, e.clientY, [["all", t("allMedia")], ["video", t("video")], ["audio", t("audio")], ["image", t("picturesWord")]].map(([k, l]) => ({ label: l, checked: this.st.filter === k, onClick: () => { this.st.filter = k; this.save(); this.render(); } }))) });
    const search = h("input", { type: "search", class: "imp-search", placeholder: t("search"), value: this.query });
    search.addEventListener("input", () => { this.query = search.value; const g = this.grid(this.visible()); this.el.querySelector(".imp-grid").replaceWith(g); });
    const bar = h("div", { class: "imp-bar" }, crumbs, h("div", { class: "imp-tools" }, selAll, size, vbtn("grid", "grid"), vbtn("list", "list"), sortBtn, filtBtn, search));
    return h("div", { class: "imp-mid" }, bar, this.grid(list));
  }
  grid(list) {
    const g = h("div", { class: "imp-grid " + (this.st.view === "list" ? "list" : "tiles"), style: `--tile:${this.st.size}px` });
    if (!list.length) g.append(h("div", { class: "hint imp-empty" }, this.cur?.path ? t("noMediaHere") : t("pickAPlace")));
    if (this.st.view === "list" && list.length) g.append(h("div", { class: "imp-lrow head" }, h("span"), h("span", {}, t("nameWord")), h("span", {}, t("type")), h("span", {}, t("duration")), h("span", {}, t("sizeWord")), h("span", {}, t("dateWord"))));
    for (const e of list) g.append(this.st.view === "list" ? this.row(e) : this.tile(e));
    this.lazyLengths(g);
    return g;
  }
  sub(e) { return e.dir ? t("folderWord").toUpperCase() : (this.lengths.get(e.path) ? fmtLen(this.lengths.get(e.path)) : e.kind === "image" ? t("picturesWord") : ""); }
  pic(e, cls) {
    if (e.dir) return h("div", { class: cls + " ico", html: icon("folder", 46) });
    if (e.kind === "video" || e.kind === "image") {
      const box = h("div", { class: cls }, h("img", { loading: "lazy", alt: "", src: `/api/fs-thumb?path=${encodeURIComponent(e.path)}`, onerror: (ev) => { ev.target.replaceWith(h("span", { html: icon(e.kind === "image" ? "image" : "film", 36) })); } }));
      // move the mouse across a video's picture: it plays through (only the big tiles, not the tray)
      if (e.kind === "video" && cls === "imp-pic") hoverScrub(box, `/api/fs-file?path=${encodeURIComponent(e.path)}`);
      return box;
    }
    return h("div", { class: cls + " ico", html: icon(e.kind === "audio" ? "audio" : e.kind === "model" ? "cube" : "film", 40) });
  }
  check(e) {
    const cb = h("input", { type: "checkbox", class: "imp-cb", checked: this.sel.has(e.path) });
    cb.addEventListener("click", (ev) => { ev.stopPropagation(); this.toggle(e, cb.checked); });
    return cb;
  }
  tile(e) {
    const on = this.sel.has(e.path);
    const tile = h("div", { class: "imp-tile" + (on ? " sel" : "") + (e.dir ? " dir" : "") + (this.isIn(e) ? " done" : ""), title: e.path, "data-path": e.path, "data-kind": e.kind || "" },
      this.pic(e, "imp-pic"), this.check(e),
      h("div", { class: "imp-tname", dir: "auto" }, e.name), h("div", { class: "imp-tsub" }, h("span", { class: "imp-tlen" }, this.sub(e)), this.doneMark(e)));
    tile.onclick = () => this.toggle(e, !this.sel.has(e.path));
    tile.ondblclick = () => { if (e.dir) this.go(e.path); };
    return tile;
  }
  row(e) {
    const r = h("div", { class: "imp-lrow" + (this.sel.has(e.path) ? " sel" : ""), title: e.path, "data-path": e.path, "data-kind": e.kind || "" },
      this.check(e), h("span", { class: "imp-lname", dir: "auto" }, h("span", { html: icon(e.dir ? "folder" : e.kind === "audio" ? "audio" : e.kind === "image" ? "image" : "film", 14) }), " " + e.name, this.doneMark(e)),
      h("span", {}, e.dir ? t("folderWord") : { video: t("video"), audio: t("audio"), image: t("picturesWord"), model: "3D" }[e.kind] || ""), h("span", { class: "imp-len" }, e.dir ? "" : fmtLen(this.lengths.get(e.path))),
      h("span", {}, e.dir ? "" : fmtSize(e.size || 0)), h("span", {}, e.mtime ? new Date(e.mtime).toLocaleDateString() : ""));
    r.onclick = () => this.toggle(e, !this.sel.has(e.path));
    r.ondblclick = () => { if (e.dir) this.go(e.path); };
    return r;
  }
  // the lengths of the visible videos and sounds, asked for a few at a time
  lazyLengths(g) {
    const io = new IntersectionObserver((ents) => {
      for (const en of ents) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        const p = en.target.dataset.path, k = en.target.dataset.kind;
        if ((k !== "video" && k !== "audio") || this.lengths.has(p)) continue;
        this.lengths.set(p, 0);
        get(`/api/fs-length?path=${encodeURIComponent(p)}`).then((r) => {
          this.lengths.set(p, r.duration || 0);
          const s = en.target.querySelector(".imp-tlen, .imp-len"); if (s) s.textContent = fmtLen(r.duration);
        }).catch(() => {});
      }
    }, { root: g });
    requestAnimationFrame(() => g.querySelectorAll("[data-path]").forEach((x) => io.observe(x)));
  }

  // ---------- right: Import settings ----------
  settings() {
    const s = this.st;
    const tog = (on, set) => { const cb = h("input", { type: "checkbox", checked: !!on }); cb.onchange = () => { set(cb.checked); this.save(); this.render(); }; return h("label", { class: "switch" }, cb, h("span")); };
    const sec = (title, on, set, ...body) => h("div", { class: "imp-sset" }, h("div", { class: "imp-shead" }, h("span", {}, title), tog(on, set)), on ? h("div", { class: "imp-sbody" }, ...body) : null);
    const binName = h("input", { type: "text", value: s.binName || baseName(this.cur?.path || "") || t("newBinName"), dir: "auto" });
    binName.addEventListener("change", () => { s.binName = binName.value.trim(); this.save(); });
    binName.addEventListener("keydown", (e) => e.stopPropagation());
    const copyBtn = h("button", { class: "xp-link", dir: "ltr", onclick: async () => {
      const r = await browse({ title: t("copyTo"), mode: "folder", start: s.copyTo || this.cur?.path || "" });
      if (r?.folder) { s.copyTo = r.folder; this.save(); this.render(); }
    } }, s.copyTo || t("chooseFolder") + "…");
    return h("div", { class: "imp-right" },
      h("div", { class: "imp-rhead" }, t("importSettings")),
      sec(t("putInBin"), s.bin, (v) => { s.bin = v; }, h("div", { class: "imp-lbl" }, t("nameWord")), binName),
      sec(t("copyMedia"), s.copy, (v) => { s.copy = v; }, h("div", { class: "imp-lbl" }, t("copyTo")), copyBtn, h("div", { class: "hint small" }, t("copyMediaHelp"))),
      sec(t("addToTimeline"), s.timeline, (v) => { s.timeline = v; }, h("div", { class: "hint small" }, t("addToTimelineHelp"))));
  }

  // ---------- bottom: the picked files, Cancel, Import ----------
  tray() {
    const picks = [...this.sel.values()];
    const strip = h("div", { class: "imp-strip" });
    for (const e of picks.slice(0, 40)) {
      const x = h("div", { class: "imp-chip", title: e.path }, this.pic(e, "imp-cpic"), h("button", { class: "imp-cx", title: t("remove"), onclick: () => this.toggle(e, false) }, "✕"));
      strip.append(x);
    }
    // while importing: how far it is (the scan of long clips on a slow disk takes a while)
    const count = h("div", { class: "imp-count" }, this.busy ? this.busyText() : picks.length ? t("nPicked", { n: picks.length }) : t("pickFiles"));
    this.countEl = count;
    const go = h("button", { class: "primary imp-go", disabled: !picks.length || this.busy, onclick: () => this.doImport() }, t("import"));
    return h("div", { class: "imp-tray" }, strip, count, h("div", { class: "imp-acts" },
      h("button", { class: "imp-cancel", onclick: () => this.close() }, t("cancel")), go));
  }

  // ---------- picking ----------
  toggle(e, on) {
    if (on) this.sel.set(e.path, e); else this.sel.delete(e.path);
    this.render();
  }
  selectAll(on) {
    for (const e of this.visible()) { if (on) this.sel.set(e.path, e); else this.sel.delete(e.path); }
    this.render();
  }
  async toggleFav(p) {
    const fav = new Set(this.places?.favorites || []);
    if (fav.has(p)) fav.delete(p); else fav.add(p);
    try { const r = await post("/api/places/favorites", { favorites: [...fav] }); this.places.favorites = r.favorites; } catch (e) { toast(e.message, "error"); }
    this.render();
  }

  // ---------- import ----------
  async doImport() {
    const picks = [...this.sel.values()];
    if (!picks.length || this.busy) return;
    const s = this.st, p = this.store.project;
    if (s.copy && !s.copyTo) { toast(t("chooseCopyFolder"), "info"); return; }
    this.busy = true; this.render();
    try {
      await this.store.save();
      const { job } = await post(`/api/projects/${p.id}/import`, { paths: picks.map((e) => e.path), folder: this.cur?.path || "", copyTo: s.copy ? s.copyTo : undefined });
      this.jobs?.track?.(job, t("importing"));
      this.jobInfo = null;
      const r = await waitJob(job, (j) => { this.jobInfo = j; if (this.countEl?.isConnected) this.countEl.textContent = this.busyText(); });
      const ids = r?.media || [];
      // the project as the server has it now, then the bin and the timeline
      for (let i = 0; i < 25 && ids.some((id) => !this.store.project.media[id]); i++) await new Promise((ok) => setTimeout(ok, 200));
      const have = ids.filter((id) => this.store.project.media[id]);
      if (have.length && (s.bin || s.timeline)) this.store.change((pp) => this.placeImported(pp, have), { label: t("import") });
      this.sel.clear();
      toast(t("imported"), "ok");
      this.close();
      this.onDone?.(have);
    } catch (e) { if (!e.cancelled) toast(e.message, "error"); }
    finally { this.busy = false; if (this.isOpen()) this.render(); }
  }
  busyText() {
    const j = this.jobInfo, pct = Math.round((j?.progress || 0) * 100);
    return `${t("importing")}… ${pct}%` + (j?.message ? ` · ${j.message}` : "");
  }
  placeImported(p, ids) {
    const s = this.st;
    if (s.bin) {
      const name = (s.binName || baseName(this.cur?.path || "") || t("newBinName")).trim();
      let b = (p.bins ||= []).find((x) => x.name === name);
      if (!b) { b = { id: "b" + Math.random().toString(36).slice(2, 9), name }; p.bins.push(b); }
      for (const id of ids) if (p.media[id]) p.media[id].bin = b.id;
    }
    if (s.timeline) {
      // one after the other at the end: pictures and videos on V1, sounds on A1
      const fps = p.settings.fps;
      const v1 = p.tracks.find((x) => x.kind === "video"), a1 = p.tracks.find((x) => x.kind === "audio");
      const endOf = (tr) => tr ? tr.clips.reduce((m, c) => Math.max(m, c.start + c.dur), 0) : 0;
      let tv = endOf(v1), ta = endOf(a1);
      for (const id of ids) {
        const m = p.media[id]; if (!m) continue;
        const dur = Math.max(1 / fps, Math.floor((m.kind === "image" ? 4 : m.duration || 4) * fps) / fps);
        const clip = { id: newClipId(), media: id, in: 0, dur };
        if (m.kind === "audio") { if (!a1) continue; a1.clips.push({ ...clip, start: ta }); ta += dur; }
        else if (m.kind === "video" || m.kind === "image") { if (!v1) continue; v1.clips.push({ ...clip, start: tv, speed: 1 }); tv += dur; }
      }
    }
  }
}
