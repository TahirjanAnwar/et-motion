// The Color page: a strip of the clips, nodes for each clip and for the whole timeline (serial, parallel,
// layer and outside nodes), the tools of the node in use (Primaries wheels / bars / log, RGB Mixer, Curves,
// Warper, Qualifier HSL / RGB / Luma, Window incl. polygon, Key, LUTs), a gallery of stills and the scopes.
// Nodes live in clip.cnodes and project.tnodes (grade.js gradeStack); the preview and the export use the
// same maths (grade.js windowAt, fxgl.js window pass, render.js masks).
import { h, contextMenu, promptBox, toast, browse } from "./dialogs.js";
import { t } from "./i18n.js";
import { Props } from "./controls.js";
import { Lumetri } from "./lumetri.js";
import { PRI_DEFAULT, PRI_RANGES, PRI_WHEELS, LOG_WHEELS, BAR_K, wheelValues, wheelFromValues, MIXER_DEFAULT, WARP_HUES, WARP_RINGS,
  LOOK_IDS, QUAL_DEFAULT, WIN_DEFAULT, nodeOn, HSL_RANGES } from "./grade.js";
import { isVideoKind } from "./edit.js";
import { nearest, fmtTC } from "./timeline.js";
import { clipboard } from "./editcmds.js";
import { rgbHsl, hslRgb } from "./effects.js";

const SVG = "http://www.w3.org/2000/svg";
const s = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const newNodeId = () => "n" + Math.random().toString(36).slice(2, 8);
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const TABS = ["pri", "mixer", "curves", "warp", "qual", "win", "key", "lut"];
const PRI_MODES = ["wheels", "bars", "log"];
const blankNode = (id = newNodeId()) => ({ id, on: true, label: "", g: {} });
// A parallel or layer node joins the node before it.
const isFollower = (n) => n?.kind === "parallel" || n?.kind === "layer";
const QR = { rLo: [0, 100, 1], rHi: [0, 100, 1], gLo: [0, 100, 1], gHi: [0, 100, 1], bLo: [0, 100, 1], bHi: [0, 100, 1], cb: [0, 100, 1], cw: [0, 100, 1] };

export class ColorPage {
  // a: {store, viewer, layout, cmds, scopes}
  constructor(a) {
    this.a = a; this.store = a.store; this.viewer = a.viewer; this.layout = a.layout;
    this.nodeSel = null;                 // the node in use (id)
    this.nodeSels = new Set();           // the selected nodes (for copy / delete)
    this.stillSel = null;                // the still in use (id)
    this.wipe = null;                    // {id, x}: a still beside the picture
    this.picking = false;                // the qualifier's picker waits for a click on the monitor
    this.tab = TABS.includes(localStorage.getItem("etm-ctab")) ? localStorage.getItem("etm-ctab") : "pri";
    this.priMode = PRI_MODES.includes(localStorage.getItem("etm-primode")) ? localStorage.getItem("etm-primode") : "wheels";
    this.scope = "clip";                 // the nodes being edited: the clip's or the timeline's ("tl")
    this.polyAdd = false;                // a click on the monitor adds a point to the polygon window
    this.editing = false;
    this.props = new Props(this.store, this);
    // the Lumetri curve editors, working on the node in use
    this.ed = {
      store: this.store, props: this.props, curveCh: "m", hcKind: "hs",
      grade: (pp) => this.nodeIn(pp)?.g || {},
      setter: (k) => (pp, v) => { const n = this.nodeIn(pp, true); if (n) n.g = { ...(n.g || {}), [k]: v }; },
      render: () => this.renderTools(),
      get editing() { return false; }, set editing(v) { },
    };
    // the wheels keep the other parts of a wheel (its Y-only lift, yl)
    this.priEd = { ...this.ed, setter: (k) => (pp, v) => { const old = this.nodeIn(pp, true)?.g?.pri?.[k]; this.setPri(pp, k, v && old ? { ...old, ...v } : v); }, render: () => this.renderTools() };
    this.el = { strip: document.getElementById("cstrip"), nodes: document.getElementById("cnodes"), tools: document.getElementById("ctools"), gallery: document.getElementById("gallery") };
    this.svg = s("svg", { class: "trk-ov cp-ov" });
    this.viewer.wrap.append(this.svg);
    // (its strip is on the VFX page too; on the other pages there is nothing of it to draw)
    const all = () => { if (this.stripOn()) this.renderAll(); else this.drawOverlay(); };
    this.store.on("select", () => { this.nodeSels.clear(); all(); });
    this.store.on("change", () => { if (!this.editing) all(); else this.drawOverlay(); });
    this.store.on("load", () => { this.nodeSel = null; this.nodeSels.clear(); this.wipe = null; all(); });
    this.viewer.onTime((tm, playing) => { if (this.stripOn()) { if (!playing) this.follow(); this.drawOverlay(); this.markStrip(); } });
    this.layout.onPage(() => { if (this.stripOn()) this.follow(); this.viewer.bypass = false; all(); this.viewer.requestDraw(); });
    window.addEventListener("resize", () => this.drawOverlay());
    // the strip, the nodes and the gallery have their own right-click menus
    this.el.strip.addEventListener("contextmenu", (e) => e.preventDefault());
    this.el.nodes.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!e.target.closest(".cn-node")) this.nodesMenu(e.clientX, e.clientY); });
    this.el.gallery.addEventListener("contextmenu", (e) => e.preventDefault());
    a.cmds.add("cnodes", this.nodeCmds());
    a.cmds.add("cstrip", this.stripCmds());
    a.cmds.add("gallery", this.stillCmds());
    all();
  }

  on() { return this.layout.page === "color"; }
  // the clip strip is on the VFX page too
  stripOn() { return this.layout.page === "color" || this.layout.page === "vfx"; }

  // ---------- the clip in use ----------
  gradable(track, clip) {
    const m = this.store.project?.media[clip.media];
    return isVideoKind(track.kind) && (m?.kind === "video" || m?.kind === "image");
  }
  clips() {
    const p = this.store.project;
    if (!p) return [];
    const out = [];
    for (const tr of p.tracks) if (isVideoKind(tr.kind)) for (const c of tr.clips) if (this.gradable(tr, c)) out.push({ clip: c, track: tr });
    return out.sort((x, y) => x.clip.start - y.clip.start || (x.track.kind === "video" ? -1 : 1));
  }
  cur() {
    const sel = this.store.selected().filter((x) => this.gradable(x.track, x.clip));
    return sel.length ? sel[sel.length - 1] : null;
  }
  // On this page the clip in use follows the playhead (the top-most clip under it).
  follow() {
    const tm = this.viewer.t, c = this.cur();
    if (c && tm >= c.clip.start - 1e-6 && tm < c.clip.start + c.clip.dur) return;
    const under = this.clips().filter((x) => tm >= x.clip.start && tm < x.clip.start + x.clip.dur);
    if (!under.length) return;
    const p = this.store.project, top = under.sort((x, y) => p.tracks.indexOf(y.track) - p.tracks.indexOf(x.track))[0];
    this.store.select([top.clip.id]);
  }
  pick(c) {
    this.store.select([c.clip.id]);
    const tm = this.viewer.t;
    if (!(tm >= c.clip.start && tm < c.clip.start + c.clip.dur)) { this.viewer.pause(); this.viewer.seek(c.clip.start + Math.min(c.clip.dur / 2, 1)); }
  }

  // ---------- nodes ----------
  // The nodes being edited: the clip's (clip.cnodes) or the timeline's (project.tnodes, on every clip).
  canEdit() { return this.scope === "tl" ? !!this.store.project : !!this.cur(); }
  nodesOf(clip = this.cur()?.clip) { return (this.scope === "tl" ? this.store.project?.tnodes : clip?.cnodes) || []; }
  node(clip = this.cur()?.clip) {
    const ns = this.nodesOf(clip);
    return ns.find((n) => n.id === this.nodeSel) || ns[0] || null;
  }
  // Where the nodes live (inside a store.change): {obj, key}.
  holder() {
    if (this.scope === "tl") return this.store.project ? { obj: this.store.project, key: "tnodes" } : null;
    const c = this.cur(), f = c && this.store.findClip(c.clip.id);
    return f ? { obj: f.clip, key: "cnodes" } : null;
  }
  // The node in use inside a store.change (made when there is none yet and `make`).
  nodeIn(pp, make = false) {
    const hd = this.holder(); if (!hd) return null;
    if (!hd.obj[hd.key]?.length) {
      if (!make) return null;
      hd.obj[hd.key] = [blankNode()];
      this.nodeSel = hd.obj[hd.key][0].id;
    }
    const ns = hd.obj[hd.key];
    return ns.find((n) => n.id === this.nodeSel) || ns[0];
  }
  setPri(pp, k, v) { const n = this.nodeIn(pp, true); if (n) n.g = { ...(n.g || {}), pri: { ...PRI_DEFAULT, ...(n.g?.pri || {}), [k]: v } }; }
  setG(pp, k, v) { const n = this.nodeIn(pp, true); if (!n) return; n.g = { ...(n.g || {}) }; if (v === null || v === undefined) delete n.g[k]; else n.g[k] = v; }
  setNode(fn, label) { this.store.change((pp) => { const n = this.nodeIn(pp, true); if (n) fn(n); }, { label }); }
  // Changes the list of nodes as one undo step.
  editNodes(fn, label) {
    this.store.change(() => {
      const hd = this.holder(); if (!hd) return;
      const ns = hd.obj[hd.key] || [];
      fn(ns);
      if (ns.length) hd.obj[hd.key] = ns; else delete hd.obj[hd.key];
    }, { label });
  }
  editNode(id, fn, label) { this.editNodes((ns) => { const q = ns.find((x) => x.id === id); if (q) fn(q); }, label); }

  // how: after (serial), before, parallel, layer, outside (the key of the node in use, turned inside out).
  addNode(how = "after") {
    if (!this.canEdit()) return;
    const cur = this.node();
    if (how === "outside" && !cur?.q && !cur?.win) { toast(t("outsideNeedsKey"), "info"); return; }
    const id = newNodeId();
    const label = t({ parallel: "addParallel", layer: "addLayer", outside: "addOutside", before: "addNodeBefore" }[how] || "addNode");
    this.editNodes((ns) => {
      if (!ns.length) ns.push(blankNode());
      let i = ns.findIndex((n) => n.id === this.nodeSel); if (i < 0) i = ns.length - 1;
      // the group the node in use is in: a node and the parallel / layer nodes after it
      let a = i; while (a > 0 && isFollower(ns[a])) a--;
      let b = i; while (b + 1 < ns.length && isFollower(ns[b + 1])) b++;
      const nn = blankNode(id);
      if (how === "before") { ns.splice(a, 0, nn); return; }
      if (how === "parallel" || how === "layer") { for (let k = a + 1; k <= b; k++) ns[k].kind = how; nn.kind = how; ns.splice(b + 1, 0, nn); return; }
      if (how === "outside") {
        const src = ns[i];
        if (src.q) nn.q = { ...structuredClone(src.q), invert: !src.q.invert, show: false, hl: false };
        if (src.win) nn.win = { ...structuredClone(src.win), inv: !src.win.inv };
        nn.label = t("outsideLabel");
      }
      ns.splice(b + 1, 0, nn);
    }, label);
    this.nodeSel = id; this.nodeSels = new Set([id]);
    this.renderAll();
  }
  makeSerial() { const n = this.node(); if (n?.kind) this.editNode(n.id, (q) => { delete q.kind; }, t("makeSerial")); }
  toggleNode() { const n = this.node(); if (n) this.editNode(n.id, (q) => { q.on = !nodeOn(q); }, t("nodeOnOff")); }
  resetNode() { const n = this.node(); if (n) this.editNode(n.id, (q) => { q.g = {}; delete q.q; delete q.win; delete q.gain; }, t("resetNode")); }
  deleteNodes(ids = this.nodeSels.size ? [...this.nodeSels] : []) {
    if (!this.canEdit() || !ids.length || !this.nodesOf().length) return false;
    this.editNodes((ns) => {
      const keep = ns.filter((n) => !ids.includes(n.id));
      if (keep[0]?.kind) delete keep[0].kind;          // the first node is never joined to one before it
      ns.length = 0; ns.push(...keep);
    }, t("deleteNode"));
    this.nodeSels.clear(); this.nodeSel = this.nodesOf()[0]?.id || null;
    this.renderAll();
  }
  nodeCmds() {
    const sel = () => this.nodesOf().filter((n) => this.nodeSels.has(n.id));
    const put = (nodes, label) => {
      if (!this.canEdit() || !nodes?.length) return false;
      const made = nodes.map((n) => ({ ...structuredClone(n), id: newNodeId() }));
      this.editNodes((ns) => {
        const i = ns.findIndex((n) => n.id === this.nodeSel);
        ns.splice(i < 0 ? ns.length : i + 1, 0, ...made);
        if (ns[0]?.kind) delete ns[0].kind;
      }, label);
      this.nodeSels = new Set(made.map((n) => n.id)); this.nodeSel = made[made.length - 1].id;
      this.renderAll();
    };
    return {
      copy: () => { const ns = sel(); if (!ns.length) return false; clipboard.kind = "cnodes"; clipboard.data = structuredClone(ns); toast(t("copiedN", { n: ns.length }), "ok", 1000); },
      cut: () => { const ns = sel(); if (!ns.length) return false; clipboard.kind = "cnodes"; clipboard.data = structuredClone(ns); this.deleteNodes(ns.map((n) => n.id)); },
      paste: () => (clipboard.kind === "cnodes" ? put(clipboard.data, t("paste")) : false),
      duplicate: () => put(sel(), t("duplicate")),
      del: () => this.deleteNodes(),
      selectAll: () => { this.nodeSels = new Set(this.nodesOf().map((n) => n.id)); this.renderNodes(); },
    };
  }

  // ---------- grades between clips (the strip) ----------
  gradeOf(c) { return { grade: c.grade ? structuredClone(c.grade) : null, cnodes: c.cnodes ? structuredClone(c.cnodes) : null }; }
  applyGrade(ids, g, label) {
    if (!g || !ids.length) return false;
    this.store.change(() => {
      for (const id of ids) {
        const f = this.store.findClip(id); if (!f) continue;
        if (g.grade) f.clip.grade = structuredClone(g.grade); else delete f.clip.grade;
        if (g.cnodes) f.clip.cnodes = g.cnodes.map((n) => ({ ...structuredClone(n), id: newNodeId() })); else delete f.clip.cnodes;
      }
    }, { label });
  }
  stripCmds() {
    const ids = () => this.store.selected().filter((x) => this.gradable(x.track, x.clip)).map((x) => x.clip.id);
    return {
      copy: () => { const c = this.cur(); if (!c) return false; clipboard.kind = "grade"; clipboard.data = this.gradeOf(c.clip); toast(t("gradeCopied"), "ok", 1000); },
      paste: () => (clipboard.kind === "grade" ? this.applyGrade(ids(), clipboard.data, t("pasteGrade")) : false),
      del: () => { const i = ids(); if (!i.length) return false; this.applyGrade(i, { grade: null, cnodes: null }, t("resetGrade")); },
      selectAll: () => this.store.select(this.clips().map((x) => x.clip.id)),
    };
  }
  stripMenu(x, y, item) {
    const ids = this.store.selected().filter((q) => this.gradable(q.track, q.clip)).map((q) => q.clip.id);
    const all = this.clips(), i = all.findIndex((q) => q.clip.id === item.clip.id);
    const prev = i > 0 ? all[i - 1] : null;
    contextMenu(x, y, [
      { label: t("copyGrade"), hint: "Ctrl+C", onClick: () => { clipboard.kind = "grade"; clipboard.data = this.gradeOf(item.clip); } },
      { label: t("pasteGrade"), hint: "Ctrl+V", disabled: clipboard.kind !== "grade", onClick: () => this.applyGrade(ids, clipboard.data, t("pasteGrade")) },
      { label: t("gradeFromPrev"), disabled: !prev, onClick: () => this.applyGrade(ids, this.gradeOf(prev.clip), t("gradeFromPrev")) },
      { label: t("gradeToAll"), onClick: () => this.applyGrade(all.map((q) => q.clip.id).filter((id) => id !== item.clip.id), this.gradeOf(item.clip), t("gradeToAll")) },
      { sep: true },
      { label: t("resetGrade"), hint: "Del", onClick: () => this.applyGrade(ids, { grade: null, cnodes: null }, t("resetGrade")) },
    ]);
  }

  // ---------- stills ----------
  grabStill() {
    const c = this.cur(); if (!c) { toast(t("pickClipFirst"), "info"); return; }
    const src = this.viewer.useExact ? this.viewer.exact : this.viewer.glCanvas;
    const W = 640, H = Math.round((W * this.store.project.settings.height) / this.store.project.settings.width);
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
    cv.getContext("2d").drawImage(src, 0, 0, W, H);
    const st = { id: "s" + Math.random().toString(36).slice(2, 8), name: `${(this.store.project.stills || []).length + 1}.1`, at: fmtTC(this.viewer.t, this.store.fps), img: cv.toDataURL("image/jpeg", 0.82), ...this.gradeOf(c.clip) };
    this.store.change((p) => { p.stills = [...(p.stills || []), st]; }, { label: t("grabStill") });
    this.stillSel = st.id;
  }
  stillCmds() {
    const st = () => (this.store.project?.stills || []).find((x) => x.id === this.stillSel);
    return {
      copy: () => { const x = st(); if (!x) return false; clipboard.kind = "grade"; clipboard.data = { grade: x.grade, cnodes: x.cnodes }; toast(t("gradeCopied"), "ok", 1000); },
      paste: () => false,
      del: () => { const x = st(); if (!x) return false; this.store.change((p) => { p.stills = (p.stills || []).filter((q) => q.id !== x.id); }, { label: t("deleteStill") }); if (this.wipe?.id === x.id) this.wipe = null; this.stillSel = null; },
    };
  }
  applyStill(x) { const ids = this.store.selected().filter((q) => this.gradable(q.track, q.clip)).map((q) => q.clip.id); if (!ids.length) { toast(t("pickClipFirst"), "info"); return; } this.applyGrade(ids, { grade: x.grade, cnodes: x.cnodes }, t("applyStill")); }
  toggleWipe(x) { this.wipe = this.wipe?.id === x.id ? null : { id: x.id, x: this.wipe?.x ?? 0.5 }; this.renderGallery(); this.drawOverlay(); }

  // ---------- drawing ----------
  renderAll() { this.renderStrip(); this.renderNodes(); this.renderTools(); this.renderGallery(); this.drawOverlay(); }

  renderStrip() {
    const el = this.el.strip; el.replaceChildren();
    const p = this.store.project; if (!p) return;
    const cur = this.cur()?.clip.id, sel = this.store.selection;
    const list = this.clips();
    const row = h("div", { class: "cs-row" });
    list.forEach((x, i) => {
      const m = p.media[x.clip.media];
      let src = "";
      const scan = m && this.store.scanNow(m);
      if (scan?.thumbs?.length) src = `/api/thumb/${m.key}/${nearest(scan.thumbs, (x.clip.in || 0) + Math.min(x.clip.dur / 2, 1) * (x.clip.speed || 1)).n}`;
      else if (m && (scan || m.kind === "image")) src = `/api/thumb/${m.key}/1`;
      else if (m && !this.scanWait?.has(m.key)) {
        // once per file: the strip is drawn again when its thumbnails are known
        (this.scanWait ||= new Set()).add(m.key);
        this.store.scan(m).then((sc) => { if (sc && this.stripOn()) setTimeout(() => this.renderStrip(), 0); });
      }
      const graded = !!(x.clip.cnodes?.length || x.clip.grade);
      const tile = h("div", { class: "cs-clip" + (x.clip.id === cur ? " cur" : sel.has(x.clip.id) ? " sel" : ""), "data-clip": x.clip.id, title: m?.name || "" },
        h("div", { class: "cs-pic" }, src ? h("img", { src, alt: "", draggable: "false" }) : null, graded ? h("span", { class: "cs-dot", title: t("graded") }) : null),
        h("div", { class: "cs-meta" }, h("span", {}, String(i + 1).padStart(2, "0")), h("span", { class: "dim", dir: "ltr" }, fmtTC(x.clip.start, this.store.fps)), h("span", { class: "dim" }, x.track.kind === "video" ? "V1" : "V" + (p.tracks.filter((q) => isVideoKind(q.kind)).indexOf(x.track) + 1))));
      tile.onclick = (e) => { if (e.ctrlKey || e.metaKey) this.store.select([x.clip.id], true); else this.pick(x); };
      tile.oncontextmenu = (e) => { e.preventDefault(); if (!sel.has(x.clip.id)) this.pick(x); this.stripMenu(e.clientX, e.clientY, x); };
      row.append(tile);
    });
    if (!list.length) row.append(h("div", { class: "hint pad" }, t("noClipsToGrade")));
    el.append(row);
    el.querySelector(".cs-clip.cur")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  markStrip() { const cur = this.cur()?.clip.id; this.el.strip.querySelectorAll(".cs-clip").forEach((x) => x.classList.toggle("cur", x.dataset.clip === cur)); }

  renderNodes() {
    const el = this.el.nodes; el.replaceChildren();
    const can = this.canEdit(), ns = this.nodesOf();
    const scopeBtn = (k, name, hint) => h("button", { class: "small" + (this.scope === k ? " on" : ""), title: hint, onclick: () => { if (this.scope === k) return; this.scope = k; this.nodeSel = null; this.nodeSels.clear(); this.polyAdd = false; this.renderAll(); } }, name);
    const bar = h("div", { class: "cn-bar" },
      h("div", { class: "row cn-scope" }, scopeBtn("clip", t("nodeClip"), t("nodesHelp")), scopeBtn("tl", t("nodeTl"), t("tlNodesHelp"))),
      h("button", { class: "small", title: t("addNode") + " (Alt+S)", disabled: !can, onclick: () => this.addNode() }, "＋ " + t("addNode")),
      h("button", { class: "small", title: t("addParallel") + " (Alt+P)", disabled: !can, onclick: () => this.addNode("parallel") }, "⫴ " + t("parallelShort")),
      h("button", { class: "small", title: t("addLayer") + " (Alt+L)", disabled: !can, onclick: () => this.addNode("layer") }, "▤ " + t("layerShort")),
      h("button", { class: "small", title: t("nodeOnOff") + " (Ctrl+D)", disabled: !ns.length, onclick: () => this.toggleNode() }, t("onOff")),
      h("button", { class: "small", disabled: !ns.length, onclick: () => this.resetNode() }, t("reset")),
      h("button", { class: "small", disabled: !this.nodeSels.size, onclick: () => this.deleteNodes() }, t("delete")),
      h("div", { class: "spacer" }),
      h("label", { class: "row cn-bypass", title: t("bypassHelp") + " (Shift+D)" }, (() => { const cb = h("input", { type: "checkbox", checked: !!this.viewer.bypass }); cb.onchange = () => { this.viewer.bypass = cb.checked; this.viewer.requestDraw(); }; return cb; })(), h("span", {}, t("bypass"))));
    el.append(bar);
    if (!can) { el.append(h("div", { class: "hint pad" }, t("pickClipFirst"))); return; }
    const shown = ns.length ? ns : [{ id: null, on: true, label: "", g: {}, ghost: true }];
    const cur = this.node()?.id ?? null;
    if (!this.nodeSels.size && cur) this.nodeSels.add(cur);
    const box = (n, i) => {
      const badges = [n.q ? h("span", { class: "cn-badge", title: t("qualifier") }, "Q") : null,
        n.win ? h("span", { class: "cn-badge", title: t("window") }, { grad: "▤", rect: "▭", poly: "⬠" }[n.win.shape] || "◯") : null,
        n.gain !== undefined && n.gain !== 100 ? h("span", { class: "cn-badge", title: t("keyGain") }, n.gain + "%") : null];
      const b = h("div", { class: "cn-node" + (n.id === cur || (n.ghost && !cur) ? " cur" : "") + (this.nodeSels.has(n.id) ? " sel" : "") + (nodeOn(n) ? "" : " off"), title: t("nodeHelp") },
        h("div", { class: "cn-num" }, String(i + 1).padStart(2, "0")),
        h("div", { class: "cn-label", dir: "auto" }, n.label || (n.ghost ? t("nodeEmpty") : t("node"))),
        h("div", { class: "cn-badges" }, ...badges));
      if (n.ghost) return b;
      b.classList.add("cn-real");
      b.onclick = (e) => {
        if (e.ctrlKey || e.metaKey) { this.nodeSels.has(n.id) ? this.nodeSels.delete(n.id) : this.nodeSels.add(n.id); }
        else this.nodeSels = new Set([n.id]);
        this.nodeSel = n.id; this.polyAdd = false; this.renderNodes(); this.renderTools(); this.drawOverlay();
      };
      b.ondblclick = async () => { const v = await promptBox(t("nodeName"), n.label || ""); if (v !== null && v !== undefined) this.editNode(n.id, (q) => { q.label = String(v).slice(0, 40); }, t("nodeName")); };
      b.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); if (!this.nodeSels.has(n.id)) { this.nodeSels = new Set([n.id]); this.nodeSel = n.id; this.renderNodes(); this.renderTools(); } this.nodesMenu(e.clientX, e.clientY, n); };
      return b;
    };
    const wrap = h("div", { class: "cn-graph" });
    wrap.append(h("span", { class: "cn-port", title: t("nodeIn") }));
    for (let i = 0; i < shown.length; i++) {
      const grp = [i];
      while (i + 1 < shown.length && isFollower(shown[i + 1])) grp.push(++i);
      wrap.append(h("span", { class: "cn-wire" }));
      if (grp.length === 1) { wrap.append(box(shown[i], i)); continue; }
      // parallel / layer nodes: stacked, then joined by their mixer
      const kind = shown[grp[1]].kind;
      wrap.append(h("div", { class: "cn-col" }, ...grp.map((k) => box(shown[k], k))), h("span", { class: "cn-wire short" }),
        h("span", { class: "cn-mix " + kind, title: t(kind === "layer" ? "layerMix" : "parallelMix") }, kind === "layer" ? "▤" : "＋"));
    }
    wrap.append(h("span", { class: "cn-wire" }), h("span", { class: "cn-port out", title: t("nodeOut") }));
    el.append(wrap, h("div", { class: "hint pad" }, t(this.scope === "tl" ? "tlNodesHelp" : "nodesHelp")));
  }
  nodesMenu(x, y, n = null) {
    const cmd = this.nodeCmds(), has = !!n || this.nodeSels.size > 0, can = this.canEdit(), nu = n || this.node();
    contextMenu(x, y, [
      { label: t("addNode"), hint: "Alt+S", disabled: !can, onClick: () => this.addNode() },
      { label: t("addNodeBefore"), hint: "Shift+S", disabled: !can, onClick: () => this.addNode("before") },
      { label: t("addParallel"), hint: "Alt+P", disabled: !can, onClick: () => this.addNode("parallel") },
      { label: t("addLayer"), hint: "Alt+L", disabled: !can, onClick: () => this.addNode("layer") },
      { label: t("addOutside"), hint: "Alt+O", disabled: !can || !(nu?.q || nu?.win), onClick: () => this.addNode("outside") },
      ...(n?.kind ? [{ label: t("makeSerial"), onClick: () => this.makeSerial() }] : []),
      { sep: true },
      { label: t("nodeOnOff"), hint: "Ctrl+D", disabled: !has, onClick: () => this.toggleNode() },
      { label: t("resetNode"), disabled: !has, onClick: () => this.resetNode() },
      { sep: true },
      { label: t("cut"), hint: "Ctrl+X", disabled: !has, onClick: () => cmd.cut() },
      { label: t("copy"), hint: "Ctrl+C", disabled: !has, onClick: () => cmd.copy() },
      { label: t("paste"), hint: "Ctrl+V", disabled: clipboard.kind !== "cnodes", onClick: () => cmd.paste() },
      { label: t("duplicate"), hint: "Ctrl+Shift+D", disabled: !has, onClick: () => cmd.duplicate() },
      { label: t("delete"), hint: "Del", disabled: !has, onClick: () => cmd.del() },
    ]);
  }

  renderTools() {
    const el = this.el.tools, P = this.props;
    const scroll = el.querySelector(".ct-body")?.scrollTop || 0;
    el.replaceChildren();
    const can = this.canEdit(), ns = this.nodesOf();
    const n = this.node();
    const idx = n ? ns.indexOf(n) + 1 : 1;
    const tabs = h("div", { class: "ct-tabs" }, ...TABS.map((k) => h("button", { class: "small" + (k === this.tab ? " on" : ""), onclick: () => { this.tab = k; localStorage.setItem("etm-ctab", k); if (k !== "win") this.polyAdd = false; this.renderTools(); this.drawOverlay(); } }, t("ct_" + k))),
      h("div", { class: "spacer" }), h("span", { class: "dim" }, can ? `${this.scope === "tl" ? t("nodeTl") + " · " : ""}${t("node")} ${String(idx).padStart(2, "0")}${n?.label ? " · " + n.label : ""}` : ""));
    const body = h("div", { class: "ct-body" });
    el.append(tabs, body);
    if (!can) { body.append(h("div", { class: "hint pad" }, t("pickClipFirst"))); return; }
    const g = n?.g || {};
    const sgn = (v) => (v > 0 ? "+" : "") + v;
    const resetBtn = (label, fn) => h("div", { class: "prop-btns" }, h("button", { class: "small", onclick: () => this.setNode(fn, t("reset") + " " + label) }, t("reset")));
    if (this.tab === "pri") {
      const pr = { ...PRI_DEFAULT, ...(g.pri || {}) };
      body.append(h("div", { class: "row ct-modes" },
        ...PRI_MODES.map((k) => h("button", { class: "small" + (this.priMode === k ? " on" : ""), onclick: () => { this.priMode = k; localStorage.setItem("etm-primode", k); this.renderTools(); } }, t("pm_" + k))),
        h("div", { class: "spacer" }),
        h("button", { class: "small", title: t("autoBalanceHelp"), onclick: () => this.autoBalance() }, "Ⓐ " + t("autoBalance")),
        h("button", { class: "small", onclick: () => this.setNode((q) => { q.g = { ...(q.g || {}) }; delete q.g.pri; }, t("reset") + " " + t("ct_pri")) }, t("reset"))));
      if (this.priMode === "bars") body.append(this.bars(pr));
      else {
        const list = this.priMode === "log" ? LOG_WHEELS : PRI_WHEELS;
        body.append(Lumetri.prototype.wheels.call(this.priEd, Object.fromEntries(list.map((k) => [k, pr[k]])), list.map((k) => [k, t("w_" + k)])));
      }
      const num = (k, name, fmt) => P.num(name, pr[k], PRI_RANGES[k], (pp, v) => this.setPri(pp, k, v), { slider: true, def: PRI_DEFAULT[k], fmt });
      const rows = [num("temp", t("temperature"), sgn), num("tint", t("tint"), sgn), num("con", t("contrast"), sgn), num("piv", t("pivot"))];
      if (this.priMode === "log") rows.push(num("lowR", t("lowRange")), num("highR", t("highRange")));
      rows.push(num("boost", t("colorBoost"), sgn), num("sh", t("shadows"), sgn), num("hl", t("highlights"), sgn), num("sat", t("saturation")), num("hue", t("hue"), (v) => sgn(v) + "°"), num("lmix", t("lumMix")));
      body.append(h("div", { class: "ct-sliders" }, ...rows));
    } else if (this.tab === "mixer") {
      const mx = { ...MIXER_DEFAULT, ...(g.mixer || {}) };
      const setM = (pp, fn) => { const nn = this.nodeIn(pp, true); if (nn) this.setG(pp, "mixer", fn({ ...MIXER_DEFAULT, ...(nn.g?.mixer || {}) })); };
      const row = (key, name) => h("div", { class: "mix-row" }, h("div", { class: "lum-sub" }, name),
        ...["R", "G", "B"].map((cn, j) => P.num(cn, mx[key][j], [-2, 3, 0.01], (pp, v) => setM(pp, (cur) => { const r = cur[key].slice(); r[j] = v; return { ...cur, [key]: r }; }),
          { slider: true, def: MIXER_DEFAULT[key][j], fmt: (v) => Number(v).toFixed(2) })));
      body.append(P.toggle(t("monochrome"), mx.mono, (pp, v) => setM(pp, (cur) => ({ ...cur, mono: v }))));
      if (mx.mono) body.append(row("m", t("monoMix"))); else body.append(row("r", t("mixRedOut")), row("g", t("mixGreenOut")), row("b", t("mixBlueOut")));
      body.append(P.toggle(t("keepLum"), mx.keep, (pp, v) => setM(pp, (cur) => ({ ...cur, keep: v }))), h("div", { class: "hint" }, t("rgbMixHelp")),
        resetBtn(t("ct_mixer"), (q) => { q.g = { ...(q.g || {}) }; delete q.g.mixer; }));
    } else if (this.tab === "curves") {
      body.append(Lumetri.prototype.curveEditor.call(this.ed, g), h("div", { class: "lum-sub" }, t("hueSatCurves")), Lumetri.prototype.hueCurveEditor.call(this.ed, g),
        resetBtn(t("curves"), (q) => { q.g = { ...(q.g || {}) }; delete q.g.curve; delete q.g.hc; }));
    } else if (this.tab === "warp") {
      body.append(this.warpEditor(g), h("div", { class: "hint" }, t("warpHelp")), resetBtn(t("ct_warp"), (q) => { q.g = { ...(q.g || {}) }; delete q.g.warp; }));
    } else if (this.tab === "qual") {
      const q = n?.q ? { ...QUAL_DEFAULT, ...n.q } : null;
      const set = (k) => (pp, v) => { const nn = this.nodeIn(pp, true); if (nn) nn.q = { ...QUAL_DEFAULT, ...(nn.q || {}), [k]: v }; };
      const use = P.toggle(t("useQualifier"), !!q, (pp, v) => { const nn = this.nodeIn(pp, true); if (nn) { if (v) nn.q = { ...QUAL_DEFAULT }; else delete nn.q; } });
      body.append(use, h("div", { class: "hint" }, t("qualHelp")));
      if (q) {
        const num = (k, name, fmt) => P.num(name, q[k], HSL_RANGES[k] || QR[k], set(k), { slider: true, def: QUAL_DEFAULT[k], fmt });
        body.append(h("div", { class: "row ct-modes" }, ...["hsl", "rgb", "luma"].map((k) => h("button", { class: "small" + (q.mode === k ? " on" : ""), onclick: () => this.setNode((nn) => { nn.q = { ...QUAL_DEFAULT, ...(nn.q || {}), mode: k }; }, t("qualifier")) }, t("qm_" + k)))),
          h("div", { class: "prop-btns" }, h("button", { class: "small" + (this.picking ? " on" : ""), onclick: () => { this.picking = !this.picking; this.renderTools(); this.drawOverlay(); } }, "⌖ " + t("pickOnMonitor")),
            q.mode === "hsl" ? h("span", { class: "hue-chip", style: { background: `hsl(${q.hue} 80% 50%)` } }) : null));
        if (q.mode === "rgb") body.append(num("rLo", t("redFrom")), num("rHi", t("redTo")), num("gLo", t("greenFrom")), num("gHi", t("greenTo")), num("bLo", t("blueFrom")), num("bHi", t("blueTo")), num("soft", t("softness")));
        else if (q.mode === "luma") body.append(num("lumLo", t("lumFrom")), num("lumHi", t("lumTo")), num("soft", t("softness")));
        else body.append(num("hue", t("hueCenter"), (v) => v + "°"), num("hueW", t("hueRange"), (v) => "±" + v + "°"), num("hueSoft", t("hueSoft")),
          num("satLo", t("satFrom")), num("satHi", t("satTo")), num("lumLo", t("lumFrom")), num("lumHi", t("lumTo")), num("soft", t("softness")));
        body.append(h("div", { class: "lum-sub" }, t("matteFinesse")), num("cb", t("cleanBlack")), num("cw", t("cleanWhite")),
          P.toggle(t("invertKey"), q.invert, set("invert")), P.toggle(t("showMask"), q.show, set("show")), P.toggle(t("highlightKey") + " (Shift+H)", q.hl, set("hl")));
      }
    } else if (this.tab === "win") {
      const w = n?.win ? { ...WIN_DEFAULT, ...n.win } : null;
      const ps = this.store.project.settings, asp = ps.width / ps.height;
      const polyPts = () => Array.from({ length: 6 }, (_, k) => { const a = (k / 6) * Math.PI * 2 - Math.PI / 2; return [r4(0.5 + (0.22 * Math.cos(a)) / asp), r4(0.5 + 0.22 * Math.sin(a))]; });
      const shapes = h("div", { class: "row ct-shapes" }, ...[["", t("none")], ["ellipse", "◯ " + t("w_ellipse")], ["rect", "▭ " + t("w_rect")], ["poly", "⬠ " + t("w_poly")], ["grad", "▤ " + t("w_grad")]].map(([k, name]) =>
        h("button", { class: "small" + ((w?.shape || "") === k ? " on" : ""), onclick: () => { this.polyAdd = false; this.setNode((nn) => {
          if (!k) { delete nn.win; return; }
          nn.win = { ...WIN_DEFAULT, ...(nn.win || {}), shape: k, ...(k === "grad" && nn.win?.shape !== "grad" ? { cy: 0.45, rot: 0, soft: 20 } : {}) };
          if (k === "poly" && !(nn.win.pts?.length >= 3)) nn.win.pts = polyPts();
        }, t("window")); } }, name)));
      body.append(shapes, h("div", { class: "hint" }, t(w?.shape === "poly" ? "polyHelp" : "winHelp")));
      if (w) {
        const set = (k, f = (v) => v) => (pp, v) => { const nn = this.nodeIn(pp, true); if (nn) nn.win = { ...WIN_DEFAULT, ...(nn.win || {}), [k]: f(v) }; };
        const pct = (k, name, lo = 0, hi = 100) => P.num(name, Math.round(w[k] * 1000) / 10, [lo, hi, 0.5], set(k, (v) => r4(v / 100)), { slider: true, def: WIN_DEFAULT[k] * 100, fmt: (v) => v + "%" });
        if (w.shape === "poly") body.append(h("div", { class: "prop-btns" }, h("button", { class: "small" + (this.polyAdd ? " on" : ""), onclick: () => { this.polyAdd = !this.polyAdd; this.renderTools(); this.drawOverlay(); } }, "＋ " + t("polyAdd")), h("span", { class: "dim" }, t("polyPoints", { n: (w.pts || []).length }))));
        else {
          body.append(pct("cx", t("centreX"), -50, 150), pct("cy", t("centreY"), -50, 150));
          if (w.shape !== "grad") body.append(pct("w", t("width"), 1, 300), pct("h", t("height"), 1, 300));
          body.append(P.num(t("angle"), w.rot, [-180, 180, 1], set("rot"), { slider: true, def: 0, fmt: (v) => v + "°" }));
        }
        body.append(P.num(t("softness"), w.soft, [0, 100, 1], set("soft"), { slider: true, def: WIN_DEFAULT.soft }), P.toggle(t("invert"), w.inv, set("inv")));
      }
    } else if (this.tab === "key") {
      body.append(h("div", { class: "lum-sub" }, t("keyOutput")),
        P.num(t("keyGain"), n?.gain ?? 100, [0, 100, 1], (pp, v) => { const nn = this.nodeIn(pp, true); if (nn) { if (v === 100) delete nn.gain; else nn.gain = v; } }, { slider: true, def: 100, fmt: (v) => v + "%" }),
        h("div", { class: "hint" }, t("keyOutHelp")));
      if (n?.q) {
        const set = (k) => (pp, v) => { const nn = this.nodeIn(pp, true); if (nn) nn.q = { ...QUAL_DEFAULT, ...(nn.q || {}), [k]: v }; };
        body.append(h("div", { class: "lum-sub" }, t("qualifier")), P.toggle(t("invertKey"), !!n.q.invert, set("invert")), P.toggle(t("showMask"), !!n.q.show, set("show")), P.toggle(t("highlightKey") + " (Shift+H)", !!n.q.hl, set("hl")));
      }
    } else if (this.tab === "lut") {
      const list = h("div", { class: "lut-list" }, ...["", ...LOOK_IDS].map((id) => h("button", { class: "small lut-item" + ((g.look || "") === id && !g.lut ? " on" : ""),
        onclick: () => this.setNode((q) => { q.g = { ...(q.g || {}) }; if (id) q.g.look = id; else delete q.g.look; delete q.g.lut; }, t("look")) }, id ? t("look_" + id) : t("none"))));
      const lutName = g.lut ? g.lut.split(/[\\/]/).pop() : t("none");
      body.append(h("div", { class: "lum-sub" }, t("builtInLooks")), list,
        h("div", { class: "lum-sub" }, t("customLook")),
        h("div", { class: "prop-btns" }, h("span", { class: "lut-name", dir: "ltr", title: g.lut || "" }, lutName),
          h("button", { class: "small", onclick: async () => { const r = await browse({ title: t("pickLut"), mode: "files", kinds: "lut" }); if (r?.files?.[0]) this.setNode((q) => { q.g = { ...(q.g || {}), lut: r.files[0] }; }, t("customLook")); } }, t("choose")),
          g.lut ? h("button", { class: "small", onclick: () => this.setNode((q) => { q.g = { ...(q.g || {}) }; delete q.g.lut; }, t("customLook")) }, t("remove")) : null),
        P.num(t("intensity"), g.lookAmt ?? 100, [0, 200, 1], (pp, v) => this.setG(pp, "lookAmt", v === 100 ? null : v), { slider: true, def: 100, fmt: (v) => v + "%" }),
        h("div", { class: "hint" }, t("lutHelp")));
    }
    body.scrollTop = scroll;
  }

  // Primaries as bars: Y (brightness only) and red, green, blue for lift, gamma, gain and offset.
  bars(pr) {
    const P = this.props, row = h("div", { class: "pbars" });
    const SPAN = { lift: 0.5, gamma: 0.5, gain: 1, offset: 0.5 };
    for (const kind of PRI_WHEELS) {
      const w0 = { x: 0, y: 0, l: 0, ...(pr[kind] || {}) }, [base, , km] = BAR_K[kind], name = t("w_" + kind);
      const valOf = (ch, w) => (ch === "y" ? base + ((w.yl || 0) / 100) * km : wheelValues(kind, w)[ch]);
      const set = (ch, nv) => {
        if (ch === "y") return { ...w0, yl: Math.round(Math.max(-100, Math.min(100, ((nv - base) / km) * 100)) * 10) / 10 };
        const vv = wheelValues(kind, w0); vv[ch] = nv; return wheelFromValues(kind, vv, w0);
      };
      const cols = h("div", { class: "pbar-cols" });
      for (const [ch, label, col] of [["y", "Y", "#e6e6e6"], [0, "R", "#e5534b"], [1, "G", "#52c463"], [2, "B", "#4f93f2"]]) {
        const fill = h("div", { class: "pbar-fill", style: { background: col } }), num = h("div", { class: "pbar-val", dir: "ltr" });
        const paint = (v) => {
          const f = Math.max(-1, Math.min(1, (v - base) / SPAN[kind]));
          fill.style.top = (f > 0 ? 50 - f * 50 : 50) + "%"; fill.style.height = Math.abs(f) * 50 + "%";
          num.textContent = v.toFixed(2);
        };
        const v0 = valOf(ch, w0);
        paint(v0);
        const track = h("div", { class: "pbar", title: t("barHelp") }, fill, h("div", { class: "pbar-mid" }));
        track.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault(); track.setPointerCapture(e.pointerId);
          const y0 = e.clientY; P.begin(name);
          const mv = (ev) => {
            const r = track.getBoundingClientRect(), k = ev.shiftKey ? 0.2 : 1;
            const nv = Math.round((v0 - ((ev.clientY - y0) / r.height) * 2 * SPAN[kind] * k) * 1000) / 1000;
            const w = set(ch, nv); paint(valOf(ch, w));
            P.live((pp) => this.setPri(pp, kind, w));
          };
          const upf = () => { track.removeEventListener("pointermove", mv); track.removeEventListener("pointerup", upf); P.end(); };
          track.addEventListener("pointermove", mv); track.addEventListener("pointerup", upf);
        });
        track.addEventListener("dblclick", () => this.store.change((pp) => this.setPri(pp, kind, set(ch, base)), { label: name }));
        cols.append(h("div", { class: "pbar-col" }, h("div", { class: "pbar-name", style: { color: col } }, label), track, num));
      }
      row.append(h("div", { class: "pbar-grp" }, h("div", { class: "wheel-name" }, name), cols));
    }
    return row;
  }

  // The colour warper: the hue / saturation circle with a grid of points to drag.
  warpEditor(g) {
    const P = this.props, S = 300, R = 132, cx = S / 2, cy = S / 2;
    const cv = h("canvas", { width: S, height: S, class: "warp-canvas", title: t("warpHelp") });
    const w = { ...(g.warp || {}) };
    const home = (i, j) => [(i / WARP_HUES) * 360, (j + 1) / WARP_RINGS];
    const at = (i, j) => {
      const d = w[`${i},${j}`] || [0, 0], [hu, sa] = home(i, j);
      const a = ((hu + d[0]) * Math.PI) / 180, r = Math.max(0, Math.min(1, sa + d[1])) * R;
      return [cx + Math.cos(a) * r, cy - Math.sin(a) * r];
    };
    const disk = (this.warpDisk ||= (() => {
      const im = new ImageData(S, S);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const dx = (x - cx) / R, dy = (cy - y) / R, r = Math.hypot(dx, dy), o = (y * S + x) * 4;
        if (r > 1) continue;
        const c = hslRgb([(((Math.atan2(dy, dx) / (2 * Math.PI)) % 1) + 1) % 1, r, 0.5]);
        im.data[o] = c[0] * 255; im.data[o + 1] = c[1] * 255; im.data[o + 2] = c[2] * 255; im.data[o + 3] = 255;
      }
      return im;
    })());
    let sel = null;
    const draw = () => {
      const c = cv.getContext("2d");
      c.clearRect(0, 0, S, S); c.putImageData(disk, 0, 0);
      c.fillStyle = "rgba(18,18,18,.45)"; c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.fill();
      c.strokeStyle = "rgba(255,255,255,.55)"; c.lineWidth = 1;
      for (let j = 0; j < WARP_RINGS; j++) { c.beginPath(); for (let i = 0; i <= WARP_HUES; i++) { const [x, y] = at(i % WARP_HUES, j); i ? c.lineTo(x, y) : c.moveTo(x, y); } c.stroke(); }
      for (let i = 0; i < WARP_HUES; i++) { c.beginPath(); c.moveTo(cx, cy); for (let j = 0; j < WARP_RINGS; j++) c.lineTo(...at(i, j)); c.stroke(); }
      for (let i = 0; i < WARP_HUES; i++) for (let j = 0; j < WARP_RINGS; j++) {
        const [x, y] = at(i, j), moved = !!w[`${i},${j}`], on = sel === `${i},${j}`;
        c.fillStyle = on ? "#ffd34d" : moved ? "#fff" : "#2a2a2a"; c.strokeStyle = on ? "#ffd34d" : "#f0f0f0"; c.lineWidth = 1.5;
        c.beginPath(); c.arc(x, y, on ? 5 : 4, 0, Math.PI * 2); c.fill(); c.stroke();
      }
      c.fillStyle = "#f0f0f0"; c.beginPath(); c.arc(cx, cy, 3, 0, Math.PI * 2); c.fill();
    };
    draw();
    const clean = () => { const o = {}; for (const [k, v] of Object.entries(w)) if (v && (Math.abs(v[0]) > 0.05 || Math.abs(v[1]) > 5e-4)) o[k] = v; return Object.keys(o).length ? o : null; };
    const pos = (e) => { const r = cv.getBoundingClientRect(); return [((e.clientX - r.left) * S) / r.width, ((e.clientY - r.top) * S) / r.height]; };
    const nearest = (x, y) => { let best = null, bd = 12; for (let i = 0; i < WARP_HUES; i++) for (let j = 0; j < WARP_RINGS; j++) { const [px, py] = at(i, j), d = Math.hypot(px - x, py - y); if (d < bd) { bd = d; best = [i, j]; } } return best; };
    cv.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const [x, y] = pos(e), hit = nearest(x, y);
      if (!hit) return;
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      const [i, j] = hit, key = `${i},${j}`, [hu, sa] = home(i, j);
      sel = key; draw(); P.begin(t("ct_warp"));
      const mv = (ev) => {
        const [mx, my] = pos(ev), dx = (mx - cx) / R, dy = (cy - my) / R;
        let dh = (Math.atan2(dy, dx) * 180) / Math.PI - hu; dh = ((((dh + 180) % 360) + 360) % 360) - 180;
        const ds = Math.max(0, Math.min(1, Math.hypot(dx, dy))) - sa;
        w[key] = [Math.round(dh * 10) / 10, Math.round(ds * 1000) / 1000];
        draw(); P.live((pp) => this.setG(pp, "warp", clean()));
      };
      const upf = () => { cv.removeEventListener("pointermove", mv); cv.removeEventListener("pointerup", upf); P.end(); };
      cv.addEventListener("pointermove", mv); cv.addEventListener("pointerup", upf);
    });
    cv.addEventListener("dblclick", (e) => {
      const hit = nearest(...pos(e)); if (!hit) return;
      delete w[`${hit[0]},${hit[1]}`]; draw();
      this.store.change((pp) => this.setG(pp, "warp", clean()), { label: t("ct_warp") });
    });
    return h("div", { class: "warp-box" }, cv);
  }

  // Auto balance: the clip's own picture (no grade) gets neutral blacks and whites through this
  // node's lift and gain.
  autoBalance() {
    if (!this.canEdit()) return;
    const v = this.viewer, keep = v.bypass;
    v.bypass = true; v.draw();
    const cv = document.createElement("canvas"); cv.width = 160; cv.height = 90;
    const g2 = cv.getContext("2d", { willReadFrequently: true });
    g2.drawImage(v.glCanvas, 0, 0, 160, 90);
    v.bypass = keep; v.draw();
    const d = g2.getImageData(0, 0, 160, 90).data, ch = [[], [], []];
    for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) ch[k].push(d[i + k] / 255);
    const pc = (a, q) => { const s2 = Float32Array.from(a).sort(); return s2[Math.min(s2.length - 1, Math.floor(q * s2.length))]; };
    const lo = ch.map((a) => pc(a, 0.005)), hi = ch.map((a) => pc(a, 0.995));
    const B = (lo[0] + lo[1] + lo[2]) / 3, Wt = (hi[0] + hi[1] + hi[2]) / 3;
    if (Wt - B < 0.05) { toast(t("autoBalanceFlat"), "info"); return; }
    const lift = [], gain = [];
    for (let i = 0; i < 3; i++) {
      const a = (Wt - B) / Math.max(0.02, hi[i] - lo[i]), b = B - lo[i] * a, gn = a + b;
      gain.push(gn); lift.push(Math.abs(gn) > 1e-3 ? b / gn : 0);
    }
    this.setNode((nn) => {
      const pr = { ...PRI_DEFAULT, ...(nn.g?.pri || {}) };
      pr.lift = wheelFromValues("lift", lift, pr.lift); pr.gain = wheelFromValues("gain", gain, pr.gain);
      nn.g = { ...(nn.g || {}), pri: pr };
    }, t("autoBalance"));
  }

  renderGallery() {
    const el = this.el.gallery; el.replaceChildren();
    const p = this.store.project; if (!p) return;
    const stills = p.stills || [];
    const sel = stills.find((x) => x.id === this.stillSel);
    el.append(h("div", { class: "cg-bar" },
      h("button", { class: "small", title: t("grabStillHelp"), onclick: () => this.grabStill() }, "＋ " + t("grabStill")),
      h("button", { class: "small", disabled: !sel, onclick: () => sel && this.applyStill(sel) }, t("applyStill")),
      h("button", { class: "small" + (sel && this.wipe?.id === sel.id ? " on" : ""), disabled: !sel, onclick: () => sel && this.toggleWipe(sel) }, t("wipe"))));
    const grid = h("div", { class: "cg-grid" });
    for (const x of stills) {
      const tile = h("div", { class: "cg-still" + (x.id === this.stillSel ? " sel" : "") + (this.wipe?.id === x.id ? " wiping" : ""), title: x.at || "" },
        h("img", { src: x.img, alt: "", draggable: "false" }), h("div", { class: "cg-name", dir: "ltr" }, x.name));
      tile.onclick = () => { this.stillSel = x.id; this.renderGallery(); };
      tile.ondblclick = () => this.toggleWipe(x);
      tile.oncontextmenu = (e) => {
        e.preventDefault(); this.stillSel = x.id; this.renderGallery();
        contextMenu(e.clientX, e.clientY, [
          { label: t("applyStill"), onClick: () => this.applyStill(x) },
          { label: this.wipe?.id === x.id ? t("wipeOff") : t("wipe"), onClick: () => this.toggleWipe(x) },
          { label: t("copyGrade"), hint: "Ctrl+C", onClick: () => { clipboard.kind = "grade"; clipboard.data = { grade: x.grade, cnodes: x.cnodes }; } },
          { label: t("rename"), onClick: async () => { const v = await promptBox(t("rename"), x.name); if (v) this.store.change((pp) => { const q = (pp.stills || []).find((y) => y.id === x.id); if (q) q.name = String(v).slice(0, 30); }, { label: t("rename") }); } },
          { sep: true },
          { label: t("delete"), hint: "Del", onClick: () => this.stillCmds().del() },
        ]);
      };
      grid.append(tile);
    }
    if (!stills.length) grid.append(h("div", { class: "hint pad" }, t("galleryEmpty")));
    el.append(grid);
  }

  // ---------- on the Program monitor: the window, the picker and the wipe ----------
  drawOverlay() {
    const svg = this.svg;
    svg.replaceChildren();
    if (!this.on() || !this.store.project) { svg.style.display = "none"; return; }
    const ps = this.store.project.settings, W = ps.width, H = ps.height;
    svg.style.display = "";
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const px = W / Math.max(1, this.viewer.wrap.clientWidth);
    // the wipe: the still on the left of the line
    const still = this.wipe && (this.store.project.stills || []).find((x) => x.id === this.wipe.id);
    if (still) {
      const cid = "cpclip";
      const defs = s("defs"); const cp = s("clipPath", { id: cid }); cp.append(s("rect", { x: 0, y: 0, width: this.wipe.x * W, height: H })); defs.append(cp); svg.append(defs);
      svg.append(s("image", { href: still.img, x: 0, y: 0, width: W, height: H, preserveAspectRatio: "none", "clip-path": `url(#${cid})` }));
      const line = s("line", { x1: this.wipe.x * W, y1: 0, x2: this.wipe.x * W, y2: H, stroke: "#fff", "stroke-width": 2 * px });
      const grip = s("rect", { x: this.wipe.x * W - 10 * px, y: 0, width: 20 * px, height: H, fill: "transparent", class: "trk-move", style: "cursor: ew-resize" });
      svg.append(line, grip);
      grip.addEventListener("pointerdown", (e) => {
        e.preventDefault(); e.stopPropagation();
        const mv = (ev) => { const r = svg.getBoundingClientRect(); const pt = this.toFrame(ev); this.wipe.x = Math.max(0, Math.min(1, pt[0] / W)); this.drawOverlay(); void r; };
        const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
        window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
      });
    }
    // the qualifier's picker: a click on the picture takes its colour
    if (this.picking) {
      const hit = s("rect", { x: 0, y: 0, width: W, height: H, fill: "rgba(255,255,255,0.02)", class: "trk-move", style: "cursor: crosshair" });
      hit.addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); this.pickColour(this.toFrame(e)); });
      svg.append(hit);
    }
    // the window of the node in use
    const c = this.cur(), n = this.node(c?.clip), tm = this.viewer.t;
    if (!n?.win) return;
    if (this.scope !== "tl" && (!c || tm < c.clip.start || tm >= c.clip.start + c.clip.dur)) return;
    const w = { ...WIN_DEFAULT, ...n.win };
    const col = this.tab === "win" ? "#ffd34d" : "rgba(255,211,77,.55)";
    if (w.shape === "poly") { this.drawPoly(svg, w, W, H, px, col); return; }
    const g = s("g", { transform: `rotate(${w.rot} ${w.cx * W} ${w.cy * H})` });
    const cx = w.cx * W, cy = w.cy * H, rx = (w.w * W) / 2, ry = (w.h * H) / 2;
    const line = { fill: "none", stroke: col, "stroke-width": 1.5 * px };
    const sf = Math.max(0.002, w.soft / 100);
    if (w.shape === "grad") {
      const L = Math.hypot(W, H);
      g.append(s("line", { x1: cx - L, y1: cy, x2: cx + L, y2: cy, ...line }));
      for (const d of [-sf * H, sf * H]) g.append(s("line", { x1: cx - L, y1: cy + d, x2: cx + L, y2: cy + d, ...line, "stroke-dasharray": `${5 * px} ${5 * px}`, opacity: 0.7 }));
      const hitG = s("rect", { x: cx - L, y: cy - 14 * px, width: 2 * L, height: 28 * px, fill: "transparent", class: "trk-move" });
      g.append(hitG);
      svg.append(g);
      this.winDrag(hitG, "move");
      const knob = s("circle", { cx, cy: cy - sf * H, r: 6 * px, fill: col, class: "trk-size", style: "cursor: ns-resize" });
      g.append(knob); this.winDrag(knob, "soft");
      const rot = s("circle", { cx: cx + 60 * px, cy, r: 6 * px, fill: "#fff", stroke: col, class: "trk-size", style: "cursor: grab" });
      g.append(rot); this.winDrag(rot, "rot");
      return;
    }
    const shape = (grow, attrs) => (w.shape === "rect"
      ? s("rect", { x: cx - rx - grow, y: cy - ry - grow, width: 2 * (rx + grow), height: 2 * (ry + grow), ...attrs })
      : s("ellipse", { cx, cy, rx: rx + grow, ry: ry + grow, ...attrs }));
    const soft = sf * Math.min(rx, ry);
    g.append(shape(soft, { ...line, "stroke-width": px, "stroke-dasharray": `${4 * px} ${4 * px}`, opacity: 0.7 }), shape(-Math.min(soft, Math.min(rx, ry) * 0.95), { ...line, "stroke-width": px, "stroke-dasharray": `${4 * px} ${4 * px}`, opacity: 0.7 }), shape(0, line));
    const hit = shape(0, { fill: "transparent", class: "trk-move" });
    g.append(hit);
    svg.append(g);
    this.winDrag(hit, "move");
    const hs = 8 * px;
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [1, 0], [0, 1]]) {
      const el = s("rect", { x: cx + dx * rx - hs / 2, y: cy + dy * ry - hs / 2, width: hs, height: hs, fill: col, class: "trk-size" });
      g.append(el); this.winDrag(el, dx && dy ? "size" : dx ? "sizeX" : "sizeY");
    }
    const rot = s("circle", { cx, cy: cy - ry - 22 * px, r: 6 * px, fill: "#fff", stroke: col, class: "trk-size", style: "cursor: grab" });
    g.append(rot, s("line", { x1: cx, y1: cy - ry, x2: cx, y2: cy - ry - 16 * px, ...line }));
    this.winDrag(rot, "rot");
  }
  // A polygon window: its points to drag, the inside to move it, clicks to add points (polyAdd).
  drawPoly(svg, w, W, H, px, col) {
    const P = (w.pts || []).map(([u, v]) => [u * W, v * H]);
    if (this.polyAdd) {
      const hit = s("rect", { x: 0, y: 0, width: W, height: H, fill: "rgba(255,255,255,0.02)", class: "trk-move", style: "cursor: copy" });
      hit.addEventListener("pointerdown", (e) => { if (e.button !== 0) return; e.preventDefault(); e.stopPropagation(); this.polyInsert(this.toFrame(e)); });
      svg.append(hit);
    }
    if (P.length) {
      const d = "M" + P.map((q) => q.map((v) => v.toFixed(1)).join(",")).join("L") + "Z";
      const sf = Math.max(0.002, (w.soft / 100) * 0.15) * H;
      svg.append(s("path", { d, fill: "none", stroke: col, "stroke-width": Math.max(px, sf * 2), opacity: 0.18, "stroke-linejoin": "round", "pointer-events": "none" }));
      const path = s("path", { d, fill: this.polyAdd ? "none" : "transparent", stroke: col, "stroke-width": 1.5 * px, class: this.polyAdd ? "" : "trk-move" });
      svg.append(path);
      if (!this.polyAdd) this.winDrag(path, "move");
    }
    P.forEach(([x, y], i) => {
      const el = s("rect", { x: x - 5 * px, y: y - 5 * px, width: 10 * px, height: 10 * px, fill: i === 0 ? "#fff" : col, stroke: col, class: "trk-size", style: "cursor: move" });
      svg.append(el); this.winDrag(el, "pt" + i);
      el.addEventListener("dblclick", (e) => { e.stopPropagation(); if ((w.pts || []).length > 3) this.setNode((nn) => { nn.win = { ...nn.win, pts: nn.win.pts.filter((_, k) => k !== i) }; }, t("w_poly")); });
    });
  }
  // A new point on the polygon's nearest edge.
  polyInsert([fx, fy]) {
    const ps = this.store.project.settings, W = ps.width, H = ps.height, u = r4(fx / W), v = r4(fy / H);
    this.setNode((nn) => {
      const pts = (nn.win?.pts || []).slice();
      if (pts.length >= 32) return;
      let best = pts.length, bd = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length], dx = (b[0] - a[0]) * W, dy = (b[1] - a[1]) * H;
        const tt = Math.max(0, Math.min(1, ((fx - a[0] * W) * dx + (fy - a[1] * H) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
        const d = Math.hypot(fx - a[0] * W - tt * dx, fy - a[1] * H - tt * dy);
        if (d < bd) { bd = d; best = i + 1; }
      }
      pts.splice(best, 0, [u, v]);
      nn.win = { ...WIN_DEFAULT, ...(nn.win || {}), shape: "poly", pts };
    }, t("w_poly"));
    this.renderTools();
  }
  toFrame(ev) { const pt = this.svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const q = pt.matrixTransform(this.svg.getScreenCTM().inverse()); return [q.x, q.y]; }
  // Moving, sizing, turning a window or its softness on the monitor.
  winDrag(el, what) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      this.viewer.pause();
      const ps = this.store.project.settings, W = ps.width, H = ps.height;
      const n0 = this.node(); if (!n0?.win) return;
      const w0 = { ...WIN_DEFAULT, ...n0.win }, [x0, y0] = this.toFrame(e);
      const a = (w0.rot * Math.PI) / 180;
      const snap = this.store.beginEdit(); this.editing = true;
      const mv = (ev) => {
        const [x, y] = this.toFrame(ev);
        const w = { ...w0 };
        // the pointer in the window's own turned frame
        const dx = x - w0.cx * W, dy = y - w0.cy * H;
        const lx = Math.cos(-a) * dx - Math.sin(-a) * dy, ly = Math.sin(-a) * dx + Math.cos(-a) * dy;
        if (w0.shape === "poly") {
          if (what === "move") w.pts = (w0.pts || []).map(([u, v]) => [r4(u + (x - x0) / W), r4(v + (y - y0) / H)]);
          else if (what.startsWith("pt")) { const i = Number(what.slice(2)); w.pts = (w0.pts || []).map((q, k) => (k === i ? [r4(x / W), r4(y / H)] : q)); }
        } else if (what === "move") { w.cx = r4(w0.cx + (x - x0) / W); w.cy = r4(w0.cy + (y - y0) / H); }
        else if (what === "size") { w.w = r4(Math.max(0.01, (2 * Math.abs(lx)) / W)); w.h = r4(Math.max(0.01, (2 * Math.abs(ly)) / H)); }
        else if (what === "sizeX") w.w = r4(Math.max(0.01, (2 * Math.abs(lx)) / W));
        else if (what === "sizeY") w.h = r4(Math.max(0.01, (2 * Math.abs(ly)) / H));
        else if (what === "rot") { let deg = (Math.atan2(dy, dx) * 180) / Math.PI + (w0.shape === "grad" ? 0 : 90); if (ev.shiftKey) deg = Math.round(deg / 15) * 15; w.rot = Math.round(((deg + 540) % 360) - 180); }
        else if (what === "soft") { const base = w0.shape === "grad" ? H : Math.min(w0.w * W, w0.h * H) / 2; w.soft = Math.round(Math.max(0, Math.min(100, (Math.abs(ly) / base) * 100))); }
        this.store.change(() => { const hd = this.holder(); const nn = hd?.obj[hd.key]?.find((q) => q.id === n0.id); if (nn) nn.win = w; }, { undo: false });
        this.drawOverlay();
      };
      const up = () => {
        window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up);
        this.editing = false; this.store.endEdit(snap, t("window")); this.renderTools();
      };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    });
  }
  // The qualifier centred on the colour clicked on the monitor (as the picture looks now).
  pickColour([fx, fy]) {
    const ps = this.store.project.settings;
    const src = this.viewer.useExact ? this.viewer.exact : this.viewer.glCanvas;
    const cv = document.createElement("canvas"); cv.width = 9; cv.height = 9;
    const sx = (fx / ps.width) * src.width, sy = (fy / ps.height) * src.height;
    const g = cv.getContext("2d", { willReadFrequently: true });
    g.drawImage(src, sx - 4, sy - 4, 9, 9, 0, 0, 9, 9);
    const d = g.getImageData(0, 0, 9, 9).data;
    let r = 0, gg = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
    const n = d.length / 4, c = [r / n / 255, gg / n / 255, b / n / 255];
    const [hh, ss] = rgbHsl(c), l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const pc = (v) => Math.round(Math.max(0, Math.min(100, v * 100)));
    this.setNode((nn) => {
      const q0 = { ...QUAL_DEFAULT, ...(nn.q || {}) };
      if (q0.mode === "rgb") nn.q = { ...q0, rLo: pc(c[0] - 0.12), rHi: pc(c[0] + 0.12), gLo: pc(c[1] - 0.12), gHi: pc(c[1] + 0.12), bLo: pc(c[2] - 0.12), bHi: pc(c[2] + 0.12) };
      else if (q0.mode === "luma") nn.q = { ...q0, lumLo: pc(l - 0.12), lumHi: pc(l + 0.12) };
      else nn.q = { ...q0, hue: Math.round(hh * 360), hueW: ss < 0.12 ? 180 : 18, satLo: pc(ss - 0.3), satHi: pc(ss + 0.35), lumLo: pc(l - 0.3), lumHi: pc(l + 0.3) };
    }, t("pickOnMonitor"));
    this.picking = false;
    this.renderTools(); this.drawOverlay();
  }

  // Keys of this page (before the others). True when one was used.
  keys(e) {
    if (!this.on()) return false;
    const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (e.altKey && !ctrl && e.code === "KeyS") { this.addNode(); return true; }
    if (e.altKey && !ctrl && e.code === "KeyP") { this.addNode("parallel"); return true; }
    if (e.altKey && !ctrl && e.code === "KeyL") { this.addNode("layer"); return true; }
    if (e.altKey && !ctrl && e.code === "KeyO") { this.addNode("outside"); return true; }
    if (!ctrl && !e.altKey && e.shiftKey && k === "s") { this.addNode("before"); return true; }
    if (!ctrl && !e.altKey && e.shiftKey && k === "h") { const n = this.node(); if (n?.q) this.setNode((nn) => { nn.q = { ...QUAL_DEFAULT, ...nn.q, hl: !nn.q.hl }; }, t("highlightKey")); return true; }
    if (ctrl && !e.shiftKey && k === "d") { this.toggleNode(); return true; }
    if (!ctrl && e.shiftKey && !e.altKey && k === "d") { this.viewer.bypass = !this.viewer.bypass; this.viewer.requestDraw(); this.renderNodes(); return true; }
    if (k === "escape" && (this.picking || this.wipe || this.polyAdd)) { this.picking = false; this.wipe = null; this.polyAdd = false; this.renderAll(); return true; }
    return false;
  }
}
