// The VFX page: the clip in use (picked in the clip strip or under the playhead) gets a chain of tool
// nodes between MediaIn and MediaOut: text, background, picture, mask, chroma key and the picture
// effects (blur, glow ...). The Inspector shows the chosen node; text, pictures and masks can be dragged
// on the monitor and the key colour picked there. Nodes can be cut, copied, pasted, duplicated, deleted.
import { h, contextMenu, promptBox, toast } from "./dialogs.js";
import { t } from "./i18n.js";
import { Props } from "./controls.js";
import { clipboard } from "./editcmds.js";
import { isVideoKind } from "./edit.js";
import { FX, fxParams, fxDefaults } from "./effects.js";
import { newVfx, liveVfx, needsImage, vfxImageKey, drawVfxImage, vfxPasses, vfxName, vfxTool, FONTS, TOOLS } from "./vfx.js";
import { loadFonts } from "./fx.js";

const SVG = "http://www.w3.org/2000/svg";
const s = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const PIC_FX = () => Object.keys(FX).filter((k) => FX[k].kind === "pic");
const ICON = { text: "T", background: "▦", picture: "▣", mask: "◐", key: "◇" };

export class VfxPage {
  constructor({ store, viewer, layout, cmds, colorPage }) {
    this.store = store; this.viewer = viewer; this.layout = layout; this.colorPage = colorPage;
    this.el = { nodes: document.getElementById("vfxnodes"), insp: document.getElementById("vfxinspector") };
    this.sel = null; this.sels = new Set();
    this.editing = false; this.picking = false;
    this.props = new Props(store, this);
    this.texs = new Map(); this.pics = new Map();
    this.svg = s("svg", { class: "trk-ov vx-ov" });
    viewer.wrap.append(this.svg);
    // the preview: the clip's nodes run before its colour (gl.js calls this with the clip's frame)
    viewer.vfxFor = (c) => (!this.picking && liveVfx(c).length ? (pgl, prep, W, H, i) => this.run(c, pgl, prep, W, H, i) : null);
    loadFonts().then(() => { this.dropTex(); viewer.requestDraw(); }).catch(() => {});
    document.fonts?.addEventListener?.("loadingdone", () => { this.dropTex(); viewer.requestDraw(); });
    const all = () => this.render();
    store.on("select", () => { this.sels.clear(); all(); });
    store.on("change", () => { if (!this.editing) all(); else this.drawOverlay(); });
    store.on("load", () => { this.sel = null; this.sels.clear(); this.dropTex(); all(); });
    layout.onPage(() => { if (this.picking) this.setPicking(false); else all(); });
    viewer.onTime(() => { if (this.on()) this.drawOverlay(); });
    window.addEventListener("resize", () => this.drawOverlay());
    this.el.nodes.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!e.target.closest(".cn-node")) this.addMenu(e.clientX, e.clientY); });
    cmds.add("vfxnodes", this.cmds());
    cmds.add("vfxinspector", this.cmds());
    all();
  }

  on() { return this.layout.page === "vfx"; }
  cur() {
    const sel = this.store.selected().filter((x) => isVideoKind(x.track.kind) && ["video", "image"].includes(this.store.project?.media[x.clip.media]?.kind));
    return sel.length ? sel[sel.length - 1] : null;
  }
  nodes(c = this.cur()?.clip) { return c?.vfx || []; }
  node(c = this.cur()?.clip) { const ns = this.nodes(c); return ns.find((n) => n.id === this.sel) || null; }
  edit(fn, label, id = this.cur()?.clip.id) { if (!id) return; this.store.change(() => { const f = this.store.findClip(id); if (f) { f.clip.vfx = [...(f.clip.vfx || [])]; fn(f.clip.vfx, f.clip); if (!f.clip.vfx.length) delete f.clip.vfx; } }, { label }); }
  setP(k) { return (pp, v) => { const c = this.cur(); const f = c && this.store.findClip(c.clip.id); const n = f?.clip.vfx?.find((q) => q.id === this.sel); if (n) n.p = { ...n.p, [k]: v }; }; }

  // ---------- the preview ----------
  run(c, pgl, prep, W, H, i) {
    const list = [];
    for (const n of liveVfx(c)) {
      let img = null;
      if (needsImage(n)) { img = this.tex(pgl.gl, n, W, H); if (!img) continue; }
      list.push(...vfxPasses(n, img));
    }
    return pgl.fx.run(prep, list, W, H, H / 1080, "vfxout" + i);
  }
  // The GL texture of a node's drawing at the preview's size (drawn again when it changes).
  tex(gl, n, W, H) {
    const p = this.store.project;
    const key = vfxImageKey(n, W, H, n.p?.src === "picture" ? p.media[n.p.media]?.key || "" : "");
    let x = this.texs.get(key);
    if (x) { this.texs.delete(key); this.texs.set(key, x); return x.tex; }
    const cv = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H });
    if (!drawVfxImage(cv.getContext("2d"), n, W, H, (id) => this.pic(id))) return null;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE12); gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.texs.set(key, { tex, gl });
    while (this.texs.size > 24) { const [k0, v0] = this.texs.entries().next().value; v0.gl.deleteTexture(v0.tex); this.texs.delete(k0); }
    return tex;
  }
  dropTex() { for (const v of this.texs.values()) v.gl.deleteTexture(v.tex); this.texs.clear(); }
  pic(id) {
    const p = this.store.project, m = p?.media[id];
    if (!m) return null;
    let im = this.pics.get(id);
    if (!im) {
      im = new Image();
      im.onload = () => { im.ok = true; this.viewer.requestDraw(); };
      im.src = `/api/media/${p.id}/${id}`;
      this.pics.set(id, im);
    }
    return im.ok ? im : null;
  }

  render() {
    if (!this.on() || !this.store.project) { this.drawOverlay(); return; }
    if (this.sel && !this.node()) this.sel = null;
    if (!this.sel && this.nodes().length) this.sel = this.nodes()[this.nodes().length - 1].id;
    this.renderNodes();
    this.renderInspector();
    this.drawOverlay();
  }

  // ---------- the node graph ----------
  renderNodes() {
    const el = this.el.nodes; el.replaceChildren();
    const c = this.cur(), ns = this.nodes(c?.clip);
    const n = this.node(c?.clip);
    const bar = h("div", { class: "cn-bar" },
      h("button", { class: "small", disabled: !c, title: t("addToolHelp"), onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); this.addMenu(r.left, r.bottom + 2); } }, "＋ " + t("addTool") + " ▾"),
      h("button", { class: "small", disabled: !n, title: t("nodeOnOff") + " (Ctrl+D)", onclick: () => this.toggle() }, t("onOff")),
      h("button", { class: "small", disabled: !this.selIds().length, onclick: () => this.del() }, t("delete")));
    el.append(bar);
    if (!c) { el.append(h("div", { class: "hint pad-x" }, t("pickClipFirst"))); return; }
    const row = h("div", { class: "cn-graph vx-row" });
    const end = (label) => h("div", { class: "cn-node cn-end" }, h("div", { class: "cn-num" }, label));
    row.append(end("MediaIn"), h("div", { class: "cn-wire" }));
    ns.forEach((x, i) => {
      const tool = vfxTool(x);
      const nd = h("div", { class: "cn-node cn-real vx-node" + (x.id === this.sel ? " cur" : "") + (this.sels.has(x.id) ? " sel" : "") + (x.on === false ? " off" : ""), "data-id": x.id, title: t("nodeHelp") },
        h("div", { class: "vx-ico" }, ICON[tool] || "ƒ"),
        h("div", { class: "cn-label" }, vfxName(x, t)));
      nd.addEventListener("click", (e) => this.pick(x.id, e));
      nd.addEventListener("dblclick", () => this.rename(x));
      nd.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!this.sels.has(x.id)) this.pick(x.id, {}); this.nodeMenu(e.clientX, e.clientY, x, i); });
      const wrap = h("div", { class: "vx-col" });
      // a merge gets its source drawn above it, feeding in
      if (x.type === "merge") wrap.append(h("div", { class: "vx-src" }, (ICON[tool] || "") + " " + t(x.p.src === "text" ? "vt_text" : x.p.src === "picture" ? "vt_picture" : "vt_background")), h("div", { class: "vx-feed" }));
      else wrap.append(h("div", { class: "vx-src vx-none" }), h("div", { class: "vx-feed vx-none" }));
      wrap.append(nd);
      row.append(wrap, h("div", { class: "cn-wire" }));
    });
    row.append(end("MediaOut"));
    el.append(row, h("div", { class: "hint pad-x" }, ns.length ? t("vfxHelp") : t("vfxEmpty")));
  }
  selIds() { return this.sels.size ? [...this.sels] : this.sel ? [this.sel] : []; }
  pick(id, e) {
    if (e.ctrlKey || e.metaKey) { if (this.sels.has(id)) this.sels.delete(id); else { if (!this.sels.size && this.sel) this.sels.add(this.sel); this.sels.add(id); } }
    else if (e.shiftKey && this.sel) { const ids = this.nodes().map((x) => x.id), a = ids.indexOf(this.sel), b = ids.indexOf(id); this.sels = new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1)); }
    else this.sels.clear();
    this.sel = id;
    this.render();
  }
  addMenu(x, y) {
    const c = this.cur();
    if (!c) { toast(t("pickClipFirst")); return; }
    const pics = Object.values(this.store.project.media).filter((m) => m.kind === "image");
    const item = (tool) => ({ label: t("vt_" + tool), onClick: () => this.add(tool) });
    contextMenu(x, y, [
      item("text"), item("background"),
      { label: t("vt_picture") + "…", disabled: !pics.length, onClick: () => this.pickPicture((id) => this.add("picture", id)) },
      { sep: true }, item("mask"), item("key"),
      { sep: true }, { label: t("fx_gaussianBlur"), onClick: () => this.add("blur") }, { label: t("fx_glow"), onClick: () => this.add("glow") },
      { label: t("moreEffects") + "…", onClick: () => this.pickEffect((k) => this.add(k)) },
      { sep: true }, { label: t("paste"), hint: "Ctrl+V", disabled: clipboard.kind !== "vfx", onClick: () => this.paste() },
    ]);
  }
  pickPicture(done) {
    const pics = Object.values(this.store.project.media).filter((m) => m.kind === "image");
    const r = this.el.nodes.getBoundingClientRect();
    contextMenu(r.left + 40, r.top + 40, pics.slice(0, 40).map((m) => ({ label: m.name, onClick: () => done(m.id) })));
  }
  pickEffect(done) {
    const r = this.el.nodes.getBoundingClientRect();
    contextMenu(r.left + 40, r.top + 40, PIC_FX().map((k) => ({ label: t("fx_" + k), onClick: () => done(k) })));
  }
  add(tool, extra) {
    const n = newVfx(tool, extra);
    const after = this.sel;
    this.edit((ns) => { const i = ns.findIndex((x) => x.id === after); ns.splice(i < 0 ? ns.length : i + 1, 0, n); }, t("addTool"));
    this.sel = n.id; this.sels.clear();
    this.render();
  }
  toggle() {
    const ids = this.selIds(); if (!ids.length) return;
    this.edit((ns) => { ns.forEach((x, i) => { if (ids.includes(x.id)) ns[i] = { ...x, on: x.on === false }; }); }, t("nodeOnOff"));
  }
  del(ids = this.selIds()) {
    if (!ids.length) return false;
    this.edit((ns) => { for (let i = ns.length - 1; i >= 0; i--) if (ids.includes(ns[i].id)) ns.splice(i, 1); }, t("deleteNode"));
    this.sel = null; this.sels.clear();
    this.render();
  }
  move(id, d) {
    this.edit((ns) => { const i = ns.findIndex((x) => x.id === id), j = i + d; if (i < 0 || j < 0 || j >= ns.length) return; [ns[i], ns[j]] = [ns[j], ns[i]]; }, t("moveNode"));
  }
  rename(x) {
    promptBox(t("nodeName"), x.label || vfxName(x, t)).then((v) => { if (v === null || v === undefined) return; this.edit((ns) => { const i = ns.findIndex((q) => q.id === x.id); if (i >= 0) ns[i] = { ...ns[i], label: String(v).slice(0, 40) }; }, t("rename")); });
  }
  nodeMenu(x, y, n, i) {
    const len = this.nodes().length;
    contextMenu(x, y, [
      { label: t("nodeOnOff"), hint: "Ctrl+D", onClick: () => this.toggle() },
      { label: t("rename"), onClick: () => this.rename(n) },
      { label: t("moveLeft"), disabled: i === 0, onClick: () => this.move(n.id, -1) },
      { label: t("moveRight"), disabled: i === len - 1, onClick: () => this.move(n.id, 1) },
      { sep: true },
      { label: t("cut"), hint: "Ctrl+X", onClick: () => this.cmds().cut() },
      { label: t("copy"), hint: "Ctrl+C", onClick: () => this.cmds().copy() },
      { label: t("paste"), hint: "Ctrl+V", disabled: clipboard.kind !== "vfx", onClick: () => this.paste() },
      { label: t("duplicate"), hint: "Ctrl+Shift+D", onClick: () => this.cmds().duplicate() },
      { label: t("delete"), hint: "Del", onClick: () => this.del() },
    ]);
  }
  paste(list = clipboard.kind === "vfx" ? clipboard.data : null, label = t("paste")) {
    if (!list?.length || !this.cur()) return false;
    const copies = list.map((n) => ({ ...structuredClone(n), id: newVfx("mask").id }));
    const after = this.sel;
    this.edit((ns) => { const i = ns.findIndex((x) => x.id === after); ns.splice(i < 0 ? ns.length : i + 1, 0, ...copies); }, label);
    this.sel = copies[copies.length - 1].id; this.sels = new Set(copies.map((n) => n.id));
    this.render();
  }
  cmds() {
    const sel = () => { if (!this.on()) return []; const ids = this.selIds(); return this.nodes().filter((n) => ids.includes(n.id)); };
    return {
      copy: () => { const ns = sel(); if (!ns.length) return false; clipboard.kind = "vfx"; clipboard.data = structuredClone(ns); toast(t("copiedN", { n: ns.length }), "ok", 1000); },
      cut: () => { const ns = sel(); if (!ns.length) return false; clipboard.kind = "vfx"; clipboard.data = structuredClone(ns); this.del(ns.map((n) => n.id)); },
      paste: () => (this.on() && clipboard.kind === "vfx" ? this.paste() : false),
      duplicate: () => { const ns = sel(); if (!ns.length) return false; this.paste(ns, t("duplicate")); },
      del: () => { const ns = sel(); if (!ns.length) return false; this.del(ns.map((n) => n.id)); },
      selectAll: () => { if (!this.on() || !this.nodes().length) return false; this.sels = new Set(this.nodes().map((n) => n.id)); this.render(); },
    };
  }
  keys(e) {
    if (!this.on()) return false;
    const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && !e.shiftKey && k === "d") { this.toggle(); return true; }
    if (k === "escape" && this.picking) { this.setPicking(false); return true; }
    return false;
  }

  // ---------- the Inspector ----------
  renderInspector() {
    const box = this.el.insp; box.replaceChildren();
    const c = this.cur(), n = this.node(c?.clip);
    if (!c || !n) { box.append(h("div", { class: "hint pad-x vx-empty" }, c ? t("vfxPickNode") : t("pickClipFirst"))); return; }
    const P = this.props, p = n.p || {}, set = (k) => this.setP(k);
    const pct = (v) => Math.round(v * 10) / 10 + "%", deg = (v) => v + "°";
    const rows = [];
    box.append(h("div", { class: "vx-title" }, h("span", { class: "vx-ico" }, ICON[vfxTool(n)] || "ƒ"), h("span", {}, vfxName(n, t))));
    const place = () => [
      P.num(t("posX"), p.x, [-50, 150, 0.5], set("x"), { def: 50, fmt: pct }),
      P.num(t("posY"), p.y, [-50, 150, 0.5], set("y"), { def: 50, fmt: pct }),
      P.num(t("scale"), p.scale, [1, 400, 1], set("scale"), { def: 100, slider: true, fmt: pct }),
      P.num(t("rotation"), p.rot, [-180, 180, 0.5], set("rot"), { def: 0, slider: true, fmt: deg })];
    const blendRows = () => [
      P.num(t("opacity"), p.opacity ?? 100, [0, 100, 1], set("opacity"), { def: 100, slider: true, fmt: pct }),
      P.toggle(t("putUnder"), p.under, set("under"))];
    if (n.type === "merge" && p.src === "text") {
      const ta = h("textarea", { class: "vx-text", rows: 3 }, p.text ?? "");
      let snap = null;
      ta.addEventListener("focus", () => { snap = this.store.beginEdit(); this.editing = true; });
      ta.addEventListener("input", () => this.store.change(this.setPfn("text", ta.value), { undo: false }));
      ta.addEventListener("blur", () => { if (snap) this.store.endEdit(snap, t("vt_text")); snap = null; this.editing = false; this.render(); });
      ta.addEventListener("keydown", (e) => e.stopPropagation());
      rows.push(h("div", { class: "vx-ta" }, ta),
        P.select(t("font"), p.font, FONTS.map((f) => [f, f]), set("font")),
        P.num(t("size"), p.size, [1, 60, 0.5], set("size"), { def: 12, slider: true, fmt: pct }),
        P.toggle(t("bold"), p.bold, set("bold")),
        P.color(t("color"), p.color, set("color")),
        P.num(t("shadow"), p.shadow ?? 0, [0, 100, 1], set("shadow"), { def: 40, slider: true, fmt: pct }),
        ...place(), ...blendRows());
    } else if (n.type === "merge" && p.src === "picture") {
      const pics = Object.values(this.store.project.media).filter((m) => m.kind === "image");
      rows.push(P.select(t("vt_picture"), p.media, pics.map((m) => [m.id, m.name]), set("media")), ...place(), ...blendRows());
    } else if (n.type === "merge") {
      rows.push(P.color(t("color"), p.color, set("color")),
        P.toggle(t("gradient"), p.grad, set("grad")),
        p.grad ? P.color(t("color2"), p.color2, set("color2")) : null,
        p.grad ? P.num(t("angle"), p.angle, [0, 360, 1], set("angle"), { def: 90, slider: true, fmt: deg }) : null,
        ...blendRows(), h("div", { class: "hint pad-s" }, t("bgHelp")));
    } else if (n.type === "mask") {
      rows.push(P.select(t("shape"), p.shape, [["ellipse", t("w_ellipse")], ["rect", t("w_rect")]], set("shape")),
        P.num(t("centreX"), p.cx, [-50, 150, 0.5], set("cx"), { def: 50, fmt: pct }),
        P.num(t("centreY"), p.cy, [-50, 150, 0.5], set("cy"), { def: 50, fmt: pct }),
        P.num(t("width"), p.w, [1, 200, 0.5], set("w"), { def: 50, slider: true, fmt: pct }),
        P.num(t("height"), p.h, [1, 200, 0.5], set("h"), { def: 70, slider: true, fmt: pct }),
        P.num(t("angle"), p.rot, [-180, 180, 0.5], set("rot"), { def: 0, slider: true, fmt: deg }),
        P.num(t("softness"), p.soft, [0, 30, 0.1], set("soft"), { def: 4, slider: true, fmt: pct }),
        P.toggle(t("invert"), p.inv, set("inv")),
        h("div", { class: "hint pad-s" }, t("maskHelp")));
    } else if (n.type === "key") {
      rows.push(P.color(t("keyColor"), p.color, set("color")),
        h("div", { class: "prop-btns" }, h("button", { class: "small" + (this.picking ? " on" : ""), onclick: () => this.setPicking(!this.picking) }, "⌖ " + t("pickOnMonitor"))),
        P.num(t("tolerance"), p.sim, [0, 100, 0.5], set("sim"), { def: 30, slider: true, fmt: pct }),
        P.num(t("softness"), p.blend, [0, 100, 0.5], set("blend"), { def: 10, slider: true, fmt: pct }),
        P.toggle(t("despill"), p.despill, set("despill")),
        h("div", { class: "hint pad-s" }, t("keyHelp")));
    } else if (n.type === "fx") {
      const e = n.p.e, def = FX[e.type], fp = fxParams(e);
      const setE = (k) => (pp, v) => { const cc = this.cur(); const f = cc && this.store.findClip(cc.clip.id); const x = f?.clip.vfx?.find((q) => q.id === this.sel); if (x) x.p = { ...x.p, e: { ...x.p.e, p: { ...(x.p.e.p || {}), [k]: v } } }; };
      for (const d of def?.params || []) {
        const label = t("fp_" + d.k);
        if (d.type === "num") rows.push(P.num(label, fp[d.k], [d.min, d.max, d.step], setE(d.k), { def: d.def, slider: true }));
        else if (d.type === "color") rows.push(P.color(label, fp[d.k], setE(d.k)));
        else if (d.type === "bool") rows.push(P.toggle(label, fp[d.k], setE(d.k)));
        else rows.push(P.select(label, fp[d.k], d.opts.map((o) => [o, t("fo_" + o)]), setE(d.k)));
      }
      rows.push(h("div", { class: "prop-btns" }, h("button", { class: "small", onclick: () => this.store.change(() => this.resetFx(), { label: t("reset") }) }, t("reset"))));
    }
    box.append(h("div", { class: "vx-body" }, ...rows.filter(Boolean)));
  }
  setPfn(k, v) { return () => { const c = this.cur(); const f = c && this.store.findClip(c.clip.id); const n = f?.clip.vfx?.find((q) => q.id === this.sel); if (n) n.p = { ...n.p, [k]: v }; }; }
  resetFx() { const c = this.cur(); const f = c && this.store.findClip(c.clip.id); const n = f?.clip.vfx?.find((q) => q.id === this.sel); if (n?.type === "fx") n.p = { ...n.p, e: { type: n.p.e.type, p: fxDefaults(n.p.e.type) } }; }

  // ---------- the monitor: drag text / pictures / masks, pick the key colour ----------
  drawOverlay() {
    const svg = this.svg; svg.replaceChildren();
    const c = this.cur(), n = this.node(c?.clip), tm = this.viewer.t;
    const show = this.on() && c && n && tm >= c.clip.start && tm < c.clip.start + c.clip.dur && !this.viewer.playing;
    if (!show) { svg.style.display = "none"; return; }
    const ps = this.store.project.settings, W = ps.width, H = ps.height;
    svg.style.display = "";
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const px = W / Math.max(1, this.viewer.wrap.clientWidth), col = "#ffd34d";
    if (this.picking && n.type === "key") {
      const hit = s("rect", { x: 0, y: 0, width: W, height: H, fill: "transparent", style: "cursor: crosshair" });
      hit.addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); this.pickKey(this.toFrame(e)); });
      svg.append(hit);
      return;
    }
    const p = n.p || {};
    let at = null;
    if (n.type === "merge" && p.src !== "color") at = ["x", "y"];
    else if (n.type === "mask") at = ["cx", "cy"];
    if (!at) { svg.style.display = "none"; return; }
    const cx = (p[at[0]] / 100) * W, cy = (p[at[1]] / 100) * H;
    if (n.type === "mask") {
      const g = s("g", { transform: `rotate(${p.rot || 0} ${cx} ${cy})` });
      const w = (p.w / 100) * W, hh = (p.h / 100) * H;
      g.append(p.shape === "rect" ? s("rect", { x: cx - w / 2, y: cy - hh / 2, width: w, height: hh, fill: "none", stroke: col, "stroke-width": 1.5 * px })
        : s("ellipse", { cx, cy, rx: w / 2, ry: hh / 2, fill: "none", stroke: col, "stroke-width": 1.5 * px }));
      svg.append(g);
    }
    const grip = s("circle", { cx, cy, r: 13 * px, fill: "rgba(255,211,77,.22)", stroke: col, "stroke-width": 2.5 * px, class: "trk-move", style: "cursor: move" });
    const tt = s("title"); tt.textContent = t("dragToMove"); grip.append(tt);
    svg.append(s("line", { x1: cx - 16 * px, y1: cy, x2: cx + 16 * px, y2: cy, stroke: col, "stroke-width": 1.5 * px }), s("line", { x1: cx, y1: cy - 16 * px, x2: cx, y2: cy + 16 * px, stroke: col, "stroke-width": 1.5 * px }), grip);
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const [x0, y0] = this.toFrame(e), v0 = [p[at[0]], p[at[1]]];
      this.props.begin(t("dragToMove"));
      const mv = (ev) => {
        const [x, y] = this.toFrame(ev);
        const nx = Math.round((v0[0] + ((x - x0) / W) * 100) * 10) / 10, ny = Math.round((v0[1] + ((y - y0) / H) * 100) * 10) / 10;
        this.props.live((pp) => { this.setP(at[0])(pp, nx); this.setP(at[1])(pp, ny); });
        this.drawOverlay();
      };
      const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); this.props.end(); this.render(); };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    });
  }
  toFrame(ev) { const pt = this.svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const q = pt.matrixTransform(this.svg.getScreenCTM().inverse()); return [q.x, q.y]; }
  // The key colour from the monitor (shown without the VFX nodes while picking).
  pickKey([fx, fy]) {
    const ps = this.store.project.settings;
    const src = this.viewer.glCanvas;
    const cv = document.createElement("canvas"); cv.width = 9; cv.height = 9;
    const sx = (fx / ps.width) * src.width, sy = (fy / ps.height) * src.height;
    const g = cv.getContext("2d", { willReadFrequently: true });
    g.drawImage(src, sx - 4, sy - 4, 9, 9, 0, 0, 9, 9);
    const d = g.getImageData(0, 0, 9, 9).data;
    let r = 0, gg = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
    const k = d.length / 4, hx = (v) => Math.round(v / k).toString(16).padStart(2, "0");
    const colr = "#" + hx(r) + hx(gg) + hx(b);
    this.store.change((pp) => this.setP("color")(pp, colr), { label: t("keyColor") });
    this.setPicking(false);
  }
  // While picking, the monitor shows the clip without its VFX nodes and without colour.
  setPicking(v) { this.picking = v; this.viewer.bypass = v; this.render(); this.viewer.requestDraw(); }
}
export { TOOLS };
