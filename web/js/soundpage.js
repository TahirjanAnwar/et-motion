// The Sound page: a mixing console (one channel strip per track: EQ, dynamics, pan, mute/solo, fader
// and meter, and the master) and the Track processing panel (the EQ curve with handles to drag, gate,
// compressor and limiter). Copy / Paste / Delete work on a track's processing.
import { cf } from "./ui.js";
import { h, contextMenu, toast } from "./dialogs.js";
import { t } from "./i18n.js";
import { Props } from "./controls.js";
import { clipboard } from "./editcmds.js";
import { stripOf, stripDefault, stripLive, eqResponse, bandResponse, compCurve, BAND_TYPES, STRIP_RANGES, FREQ_MIN, FREQ_MAX } from "./strip.js";
import { trackLevel, masterLevel } from "./meter.js";

const SEL_KEY = "etm-sound-sel", TAB_KEY = "etm-sound-tab";
const BAND_COL = ["#ff8a4c", "#ffd34d", "#5fd18a", "#5d9fff"];
const fmtHz = (f) => (f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 1 : 2).replace(/\.?0+$/, "") + " kHz" : Math.round(f) + " Hz");
const fmtDb = (v) => (v > 0 ? "+" : "") + (Math.round(v * 10) / 10) + " dB";
const logX = (f, W) => (Math.log(f / FREQ_MIN) / Math.log(FREQ_MAX / FREQ_MIN)) * W;
const xLog = (x, W) => FREQ_MIN * Math.pow(FREQ_MAX / FREQ_MIN, Math.max(0, Math.min(1, x / W)));

export class SoundPage {
  constructor({ store, viewer, layout, cmds }) {
    this.store = store; this.viewer = viewer; this.layout = layout;
    this.console = document.getElementById("console");
    this.fxBox = document.getElementById("trackfx");
    this.sel = localStorage.getItem(SEL_KEY) || "master";
    this.tab = localStorage.getItem(TAB_KEY) || "eq";
    this.editing = false;
    this.props = new Props(store, this);
    this.meters = [];
    store.on("change", () => { if (!this.editing) this.render(); else this.drawEq(); });
    store.on("load", () => this.render());
    layout.onPage(() => this.render());
    cmds.add("console", this.cmds());
    cmds.add("trackfx", this.cmds());
    const tick = () => { this.drawMeters(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }

  on() { return this.layout.page === "sound"; }

  // The tracks with sound: the video tracks (camera sound) from V1 up, then the sound and music tracks.
  tracks() {
    const p = this.store.project;
    if (!p) return [];
    const vids = [...p.tracks.filter((x) => x.kind === "video"), ...p.tracks.filter((x) => x.kind === "layer").reverse()];
    const out = vids.map((tr, i) => ({ tr, label: "V" + (i + 1), desc: t("tCameraSound") }));
    let n = 1;
    for (const tr of p.tracks.filter((x) => x.kind === "audio" || x.kind === "music"))
      out.push({ tr, label: "A" + n++, desc: t(tr.kind === "music" ? "tMusic" : "tSound") });
    return out;
  }
  cur() {
    if (this.sel === "master") return { master: true, label: t("master"), desc: "", strip: this.store.project?.settings.master };
    const x = this.tracks().find((q) => q.tr.id === this.sel);
    return x ? { ...x, strip: x.tr.strip } : null;
  }
  pick(id) { this.sel = id; localStorage.setItem(SEL_KEY, id); this.render(); }
  // Changes the processing of the chosen track (or the master) inside a store change.
  withStrip(pp, fn, id = this.sel) {
    if (id === "master") { pp.settings.master = stripOf(pp.settings.master); fn(pp.settings.master); return; }
    const tr = pp.tracks.find((x) => x.id === id);
    if (!tr) return;
    tr.strip = stripOf(tr.strip); fn(tr.strip);
  }

  render() {
    if (!this.on() || !this.store.project) return;
    if (!this.cur()) this.sel = "master";
    this.renderConsole();
    this.renderFx();
  }

  // ---------- the console ----------
  renderConsole() {
    const p = this.store.project, el = this.console;
    el.replaceChildren();
    this.meters = [];
    const row = h("div", { class: "sp-strips" });
    for (const x of this.tracks()) row.append(this.strip(x.tr.id, x.label, x.desc, x.tr));
    row.append(h("div", { class: "sp-gap" }), this.strip("master", t("master"), "", null));
    el.append(row);
    if (!p) return;
  }

  strip(id, label, desc, tr) {
    const p = this.store.project, master = id === "master";
    const s = stripOf(master ? p.settings.master : tr.strip);
    const box = h("div", { class: "sp-strip" + (this.sel === id ? " sel" : "") + (master ? " master" : ""), "data-id": id });
    box.addEventListener("pointerdown", () => { if (this.sel !== id) this.pick(id); });
    box.addEventListener("contextmenu", (e) => { e.preventDefault(); this.pick(id); this.menu(e, id); });
    // EQ thumbnail
    const eq = h("canvas", { class: "sp-eq", width: 136, height: 60, title: t("eqHelp") });
    this.drawMini(eq, s);
    eq.addEventListener("click", () => { this.tab = "eq"; localStorage.setItem(TAB_KEY, "eq"); this.pick(id); });
    // dynamics lamps
    const lamp = (on, k) => h("span", { class: "sp-lamp" + (on ? " on" : "") }, k);
    const dyn = h("div", { class: "sp-dyn", title: t("dynamics"), onclick: () => { this.tab = "dyn"; localStorage.setItem(TAB_KEY, "dyn"); this.pick(id); } },
      h("span", { class: "dim" }, t("dynamicsShort")), lamp(s.gate.on, "G"), lamp(s.comp.on, "C"), lamp(s.lim.on, "L"));
    // pan
    const pan = master ? h("div", { class: "sp-pan-none" }) : this.panKnob(id, s.pan);
    // mute / solo
    const tog = (k, letter, cls) => h("button", { class: "ms " + cls + (tr?.[k] ? " on" : ""), title: t(k === "mute" ? "hMute" : "hSolo"),
      onclick: () => this.store.change((pp) => { const x = pp.tracks.find((q) => q.id === id); x[k] = !x[k]; }, { label: t(k === "mute" ? "hMute" : "hSolo") }) }, letter);
    // fader (a track's volume; the master's is the Mix level) and meter
    const v = master ? Number(p.settings.mix) || 0 : tr.vol || 0;
    const [lo, hi] = master ? [-20, 6] : [-60, 6];
    const fader = h("input", { type: "range", min: lo, max: hi, step: 0.5, value: v, class: "fader" });
    const val = h("span", { class: "val sp-db" }, fmtDb(v));
    const setV = (pp, nv) => { if (master) pp.settings.mix = nv; else pp.tracks.find((x) => x.id === id).vol = nv; };
    let snap = null;
    fader.addEventListener("pointerdown", () => { snap = this.store.beginEdit(); this.editing = true; });
    fader.addEventListener("input", () => { const nv = Number(fader.value); val.textContent = fmtDb(nv); this.store.change((pp) => setV(pp, nv), { undo: false }); });
    fader.addEventListener("change", () => { if (snap) this.store.endEdit(snap, t("hVolume")); snap = null; this.editing = false; });
    fader.addEventListener("dblclick", () => this.store.change((pp) => setV(pp, 0), { label: t("hVolume") }));
    const meter = h("canvas", { class: "sp-meter", width: 14, height: 160 });
    this.meters.push({ id, c: meter });
    const live = stripLive(master ? p.settings.master : tr.strip);
    box.append(
      h("div", { class: "sp-head" }, h("span", { class: "strip-name" }, label), live ? h("span", { class: "sp-fx-dot", title: t("processingOn") }) : null),
      h("div", { class: "dim small strip-desc" }, desc || "\u00a0"),
      eq, dyn, pan,
      master ? h("div", { class: "row sp-ms" }) : h("div", { class: "row sp-ms" }, tog("mute", "M", "m"), tog("solo", "S", "s")),
      h("div", { class: "sp-fade" }, h("div", { class: "fader-wrap" }, fader), meter),
      val);
    return box;
  }

  panKnob(id, pan) {
    const c = h("canvas", { class: "sp-knob", width: 44, height: 44, title: t("pan") });
    const lab = h("span", { class: "dim small" }, pan === 0 ? "C" : (pan < 0 ? "L" : "R") + Math.abs(pan));
    const draw = (v) => {
      const g = c.getContext("2d");
      g.clearRect(0, 0, 44, 44);
      const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25, mid = Math.PI * 1.5, a = mid + (v / 100) * Math.PI * 0.75;
      g.lineWidth = 4; g.lineCap = "round";
      g.strokeStyle = "#3a3a3a"; g.beginPath(); g.arc(22, 22, 16, a0, a1); g.stroke();
      g.strokeStyle = "#5d9fff"; g.beginPath(); g.arc(22, 22, 16, Math.min(mid, a), Math.max(mid, a) + 0.0001); g.stroke();
      g.fillStyle = "#2a2a2a"; g.beginPath(); g.arc(22, 22, 11, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "#e0e0e0"; g.lineWidth = 2; g.beginPath(); g.moveTo(22, 22); g.lineTo(22 + Math.cos(a) * 11, 22 + Math.sin(a) * 11); g.stroke();
    };
    draw(pan);
    c.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); c.setPointerCapture(e.pointerId);
      const y0 = e.clientY, x0 = e.clientX, v0 = pan;
      this.props.begin(t("pan"));
      const mv = (ev) => {
        const nv = Math.max(-100, Math.min(100, Math.round(v0 + (ev.clientX - x0 - (ev.clientY - y0)) * (ev.shiftKey ? 0.25 : 1))));
        draw(nv); lab.textContent = nv === 0 ? "C" : (nv < 0 ? "L" : "R") + Math.abs(nv);
        this.props.live((pp) => this.withStrip(pp, (s) => { s.pan = nv; }, id));
      };
      const up = () => { c.removeEventListener("pointermove", mv); c.removeEventListener("pointerup", up); this.props.end(); };
      c.addEventListener("pointermove", mv); c.addEventListener("pointerup", up);
    });
    c.addEventListener("dblclick", () => this.store.change((pp) => this.withStrip(pp, (s) => { s.pan = 0; }, id), { label: t("pan") }));
    return h("div", { class: "sp-pan" }, c, lab);
  }

  drawMini(c, s) {
    const g = c.getContext("2d"), W = c.width, H = c.height;
    g.fillStyle = "#151515"; g.fillRect(0, 0, W, H);
    g.strokeStyle = "#2a2a2a"; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, H / 2 + 0.5); g.lineTo(W, H / 2 + 0.5); g.stroke();
    const n = 64, fr = Array.from({ length: n }, (_, i) => xLog((i / (n - 1)) * W, W));
    const r = eqResponse(s, fr);
    g.strokeStyle = s.eq.on ? "#5d9fff" : "#555"; g.lineWidth = 1.5;
    g.beginPath();
    r.forEach((db, i) => { const x = (i / (n - 1)) * W, y = H / 2 - (Math.max(-20, Math.min(20, db)) / 20) * (H / 2 - 3); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
  }

  drawMeters() {
    if (!this.on() || !this.meters.length) return;
    const playing = this.viewer.playing;
    for (const m of this.meters) {
      if (!m.c.isConnected) continue;
      const lv = m.id === "master" ? masterLevel() : trackLevel(m.id, playing);
      const g = m.c.getContext("2d"), W = m.c.width, H = m.c.height;
      g.fillStyle = "#0e0e0e"; g.fillRect(0, 0, W, H);
      const bw = (W - 2) / 2;
      for (let i = 0; i < 2; i++) {
        const v = lv[i], top = H * Math.min(1, Math.max(0, -v / 60));
        if (v <= -60) continue;
        const grd = g.createLinearGradient(0, 0, 0, H);
        grd.addColorStop(0, "#ff5947"); grd.addColorStop(0.05, "#ff5947"); grd.addColorStop(0.051, "#e5c94b"); grd.addColorStop(0.15, "#e5c94b"); grd.addColorStop(0.151, "#60b555"); grd.addColorStop(1, "#60b555");
        g.fillStyle = grd; g.fillRect(i * (bw + 2), top, bw, H - top);
      }
    }
  }

  // ---------- the Track processing panel ----------
  renderFx() {
    const box = this.fxBox, cur = this.cur();
    box.replaceChildren();
    if (!cur) return;
    const s = stripOf(cur.strip);
    const tabs = h("div", { class: "ct-tabs" }, ...[["eq", t("eq")], ["dyn", t("dynamics")]].map(([k, name]) =>
      h("button", { class: "small" + (this.tab === k ? " on" : ""), onclick: () => { this.tab = k; localStorage.setItem(TAB_KEY, k); this.renderFx(); } }, name)),
      h("span", { class: "dim small sp-which" }, `${cur.label}${cur.desc ? " · " + cur.desc : ""}`));
    box.append(tabs);
    const body = h("div", { class: "ct-body sp-body" });
    box.append(body);
    if (this.tab === "eq") this.eqTab(body, s); else this.dynTab(body, s, cur.master);
  }

  set(fn, label) { return (pp, v) => this.withStrip(pp, (s) => fn(s, v)); }

  eqTab(body, s) {
    const P = this.props;
    const c = h("canvas", { class: "sp-eqbig" });
    this.eqCanvas = c;
    body.append(h("div", { class: "sp-eqwrap" }, c));
    new ResizeObserver(() => this.drawEq()).observe(c);
    this.eqDrag(c);
    body.append(
      P.toggle(t("eqOn"), s.eq.on, this.set((x, v) => { x.eq.on = v; })),
      this.passRow("hp", t("highPass"), s.eq.hp, STRIP_RANGES.hp),
      this.passRow("lp", t("lowPass"), s.eq.lp, STRIP_RANGES.lp));
    const grid = h("div", { class: "sp-bands" },
      h("span"), h("span", { class: "dim small" }, t("type")), h("span", { class: "dim small" }, t("frequency")), h("span", { class: "dim small" }, t("gain")), h("span", { class: "dim small" }, "Q"));
    s.eq.bands.forEach((b, i) => {
      const on = h("input", { type: "checkbox", checked: b.on });
      on.onchange = () => this.store.change((pp) => this.withStrip(pp, (x) => { x.eq.bands[i].on = on.checked; }), { label: t("band") + " " + (i + 1) });
      const types = i === 0 ? ["lowshelf", "peaking"] : i === 3 ? ["highshelf", "peaking"] : ["peaking", "lowshelf", "highshelf"];
      const sel = h("select", {}, ...types.map((k) => h("option", { value: k, selected: k === b.type }, t("bt_" + k))));
      sel.onchange = () => this.store.change((pp) => this.withStrip(pp, (x) => { x.eq.bands[i].type = sel.value; }), { label: t("band") + " " + (i + 1) });
      const lab = t("band") + " " + (i + 1);
      grid.append(
        h("label", { class: "sp-band-on" }, on, h("span", { class: "sp-band-dot", style: `background:${BAND_COL[i]}` }, String(i + 1))),
        sel,
        P.value(b.f, [20, 20000, 1], this.set((x, v) => { x.eq.bands[i].f = v; }), { fmt: fmtHz, label: lab, def: stripDefault().eq.bands[i].f }),
        P.value(b.g, STRIP_RANGES.g, this.set((x, v) => { x.eq.bands[i].g = v; }), { fmt: fmtDb, label: lab, def: 0 }),
        b.type === "peaking" ? P.value(b.q, STRIP_RANGES.q, this.set((x, v) => { x.eq.bands[i].q = v; }), { fmt: (v) => v.toFixed(2), label: lab, def: 1 }) : h("span", { class: "dim" }, "–"));
    });
    body.append(grid, h("div", { class: "hint pad-s" }, t("eqHelp")));
    requestAnimationFrame(() => this.drawEq());
  }

  passRow(k, name, o, range) {
    const P = this.props;
    const cb = h("input", { type: "checkbox", checked: o.on });
    cb.onchange = () => this.store.change((pp) => this.withStrip(pp, (x) => { x.eq[k].on = cb.checked; }), { label: name });
    return h("div", { class: "prop" }, h("span"), h("label", { class: "name sp-pass" }, cb, " ", name),
      h("span", { class: "ctl" }, P.value(o.f, [range[0], range[1], range[2]], this.set((x, v) => { x.eq[k].f = v; }), { fmt: fmtHz, label: name, def: k === "hp" ? 80 : 16000 })));
  }

  // the big EQ curve, with a handle for each band (drag: frequency and gain; wheel: width; double-click: 0 dB)
  geo() {
    const c = this.eqCanvas, r = c.getBoundingClientRect();
    return { W: r.width, H: r.height, y: (db) => r.height / 2 - (db / 20) * (r.height / 2 - 10), db: (y) => ((r.height / 2 - y) / (r.height / 2 - 10)) * 20 };
  }
  handles(s) {
    const out = s.eq.bands.map((b, i) => ({ i, f: b.f, g: b.g, col: BAND_COL[i], on: b.on }));
    if (s.eq.hp.on) out.push({ i: "hp", f: s.eq.hp.f, g: 0, col: "#c8c8c8", on: true });
    if (s.eq.lp.on) out.push({ i: "lp", f: s.eq.lp.f, g: 0, col: "#c8c8c8", on: true });
    return out;
  }
  drawEq() {
    const c = this.eqCanvas;
    if (!c?.isConnected || this.tab !== "eq") return;
    const cur = this.cur();
    if (!cur) return;
    const s = stripOf(cur.strip);
    const { W, H, y } = this.geo(), d = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(W * d) || c.height !== Math.round(H * d)) { c.width = Math.round(W * d); c.height = Math.round(H * d); }
    const g = c.getContext("2d");
    g.setTransform(d, 0, 0, d, 0, 0);
    g.fillStyle = "#141414"; g.fillRect(0, 0, W, H);
    g.font = cf("10px Inter, 'Segoe UI', sans-serif"); g.textBaseline = "top";
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(logX(f, W)) + 0.5;
      g.strokeStyle = "#262626"; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
      g.fillStyle = "#6a6a6a"; g.fillText(fmtHz(f).replace(" ", ""), x + 3, H - 13);
    }
    for (const db of [-18, -12, -6, 0, 6, 12, 18]) {
      const yy = Math.round(y(db)) + 0.5;
      g.strokeStyle = db === 0 ? "#3a3a3a" : "#222"; g.beginPath(); g.moveTo(0, yy); g.lineTo(W, yy); g.stroke();
      g.fillStyle = "#6a6a6a"; g.fillText((db > 0 ? "+" : "") + db, 3, yy + 2);
    }
    const n = Math.max(64, Math.round(W / 2)), fr = Array.from({ length: n }, (_, i) => xLog((i / (n - 1)) * W, W));
    // each band's own curve, faint
    s.eq.bands.forEach((b, i) => {
      if (!b.on || Math.abs(b.g) < 0.05) return;
      const r = bandResponse(b, fr);
      g.strokeStyle = BAND_COL[i] + "66"; g.lineWidth = 1;
      g.beginPath(); r.forEach((db, k) => { const x = (k / (n - 1)) * W; k ? g.lineTo(x, y(db)) : g.moveTo(x, y(db)); }); g.stroke();
    });
    const r = eqResponse(s, fr);
    g.beginPath();
    r.forEach((db, k) => { const x = (k / (n - 1)) * W; const yy = y(Math.max(-24, Math.min(24, db))); k ? g.lineTo(x, yy) : g.moveTo(x, yy); });
    g.strokeStyle = s.eq.on ? "#e8e8e8" : "#666"; g.lineWidth = 2; g.stroke();
    g.lineTo(W, y(0)); g.lineTo(0, y(0)); g.closePath();
    g.fillStyle = s.eq.on ? "rgba(93,159,255,.16)" : "rgba(120,120,120,.08)"; g.fill();
    for (const hd of this.handles(s)) {
      const x = logX(hd.f, W), yy = y(hd.g);
      g.beginPath(); g.arc(x, yy, 7, 0, Math.PI * 2);
      g.fillStyle = hd.on ? hd.col : "#555"; g.fill();
      g.fillStyle = "#111"; g.textAlign = "center"; g.textBaseline = "middle"; g.font = cf("bold 9px Inter, sans-serif");
      g.fillText(typeof hd.i === "number" ? String(hd.i + 1) : hd.i.toUpperCase(), x, yy + 0.5);
      g.textAlign = "left"; g.textBaseline = "top"; g.font = cf("10px Inter, 'Segoe UI', sans-serif");
    }
  }
  eqDrag(c) {
    const pickAt = (e) => {
      const cur = this.cur(); if (!cur) return null;
      const s = stripOf(cur.strip), { W, y } = this.geo(), r = c.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      let best = null, bd = 14;
      for (const hd of this.handles(s)) { const dd = Math.hypot(logX(hd.f, W) - px, y(hd.g) - py); if (dd < bd) { bd = dd; best = hd; } }
      return best;
    };
    c.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const hd = pickAt(e);
      if (!hd) return;
      e.preventDefault(); c.setPointerCapture(e.pointerId);
      this.props.begin(t("eq"));
      const mv = (ev) => {
        const { W, db } = this.geo(), r = c.getBoundingClientRect();
        const f = Math.round(xLog(ev.clientX - r.left, W));
        const g = Math.round(Math.max(-18, Math.min(18, db(ev.clientY - r.top))) * 10) / 10;
        this.props.live((pp) => this.withStrip(pp, (x) => {
          if (hd.i === "hp") x.eq.hp.f = Math.max(20, Math.min(1000, f));
          else if (hd.i === "lp") x.eq.lp.f = Math.max(1000, Math.min(20000, f));
          else { const b = x.eq.bands[hd.i]; b.f = f; b.g = g; b.on = true; }
        }));
        this.drawEq();
      };
      const up = () => { c.removeEventListener("pointermove", mv); c.removeEventListener("pointerup", up); this.props.end(); this.renderFx(); };
      c.addEventListener("pointermove", mv); c.addEventListener("pointerup", up);
    });
    c.addEventListener("wheel", (e) => {
      const hd = pickAt(e);
      if (!hd || typeof hd.i !== "number") return;
      e.preventDefault();
      this.store.change((pp) => this.withStrip(pp, (x) => { const b = x.eq.bands[hd.i]; b.q = Math.max(0.2, Math.min(10, Math.round(b.q * (e.deltaY < 0 ? 1.15 : 1 / 1.15) * 100) / 100)); }), { label: "Q" });
    }, { passive: false });
    c.addEventListener("dblclick", (e) => {
      const hd = pickAt(e);
      if (!hd || typeof hd.i !== "number") return;
      this.store.change((pp) => this.withStrip(pp, (x) => { x.eq.bands[hd.i].g = 0; }), { label: t("band") + " " + (hd.i + 1) });
    });
    c.addEventListener("pointermove", (e) => { if (!e.buttons) c.style.cursor = pickAt(e) ? "grab" : "default"; });
  }

  dynTab(body, s, master) {
    const P = this.props, d = stripDefault();
    const tog = (k) => (pp, v) => this.withStrip(pp, (x) => { x[k].on = v; });
    const reset = (k) => (pp) => this.withStrip(pp, (x) => { x[k] = stripDefault()[k]; });
    const R = STRIP_RANGES;
    const curve = h("canvas", { class: "sp-comp", width: 120, height: 120 });
    this.drawComp(curve, s.comp);
    body.append(
      P.section("sp-gate", t("gate"), { on: s.gate.on, onToggle: tog("gate"), onReset: reset("gate"), fx: false },
        P.num(t("threshold"), s.gate.thr, R.gateThr, this.set((x, v) => { x.gate.thr = v; }), { slider: true, def: d.gate.thr, fmt: fmtDb }),
        P.num(t("range"), s.gate.range, R.gateRange, this.set((x, v) => { x.gate.range = v; }), { slider: true, def: d.gate.range, fmt: fmtDb }),
        P.num(t("attack"), s.gate.att, R.gateAtt, this.set((x, v) => { x.gate.att = v; }), { def: d.gate.att, fmt: (v) => v + " ms" }),
        P.num(t("release"), s.gate.rel, R.gateRel, this.set((x, v) => { x.gate.rel = v; }), { def: d.gate.rel, fmt: (v) => v + " ms" }),
        h("div", { class: "hint pad-s" }, t("gateHelp"))),
      P.section("sp-comp", t("compressor"), { on: s.comp.on, onToggle: tog("comp"), onReset: reset("comp"), fx: false },
        h("div", { class: "sp-comp-row" }, curve, h("div", { class: "hint" }, t("compHelp"))),
        P.num(t("threshold"), s.comp.thr, R.compThr, this.set((x, v) => { x.comp.thr = v; }), { slider: true, def: d.comp.thr, fmt: fmtDb }),
        P.num(t("ratio"), s.comp.ratio, R.ratio, this.set((x, v) => { x.comp.ratio = v; }), { slider: true, def: d.comp.ratio, fmt: (v) => v.toFixed(1) + ":1" }),
        P.num(t("attack"), s.comp.att, R.compAtt, this.set((x, v) => { x.comp.att = v; }), { def: d.comp.att, fmt: (v) => v + " ms" }),
        P.num(t("release"), s.comp.rel, R.compRel, this.set((x, v) => { x.comp.rel = v; }), { def: d.comp.rel, fmt: (v) => v + " ms" }),
        P.num(t("makeup"), s.comp.makeup, R.makeup, this.set((x, v) => { x.comp.makeup = v; }), { slider: true, def: 0, fmt: fmtDb })),
      P.section("sp-lim", t("limiter"), { on: s.lim.on, onToggle: tog("lim"), onReset: reset("lim"), fx: false },
        P.num(t("ceiling"), s.lim.ceil, R.ceil, this.set((x, v) => { x.lim.ceil = v; }), { slider: true, def: -1, fmt: fmtDb }),
        h("div", { class: "hint pad-s" }, t("limHelp"))),
      master ? null : P.section("sp-panx", t("pan"), { fx: false },
        P.num(t("pan"), s.pan, R.pan, this.set((x, v) => { x.pan = v; }), { slider: true, def: 0, fmt: (v) => (v === 0 ? "C" : (v < 0 ? "L" : "R") + Math.abs(v)) })));
  }
  drawComp(c, comp) {
    const g = c.getContext("2d"), W = c.width, H = c.height;
    const X = (db) => ((db + 60) / 60) * W, Y = (db) => H - ((db + 60) / 60) * H;
    g.fillStyle = "#141414"; g.fillRect(0, 0, W, H);
    g.strokeStyle = "#2a2a2a"; g.lineWidth = 1;
    for (let db = -48; db < 0; db += 12) { g.beginPath(); g.moveTo(X(db) + 0.5, 0); g.lineTo(X(db) + 0.5, H); g.moveTo(0, Y(db) + 0.5); g.lineTo(W, Y(db) + 0.5); g.stroke(); }
    g.strokeStyle = "#3a3a3a"; g.beginPath(); g.moveTo(0, H); g.lineTo(W, 0); g.stroke();
    g.strokeStyle = comp.on ? "#5d9fff" : "#666"; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i <= 60; i++) { const x = -60 + i, yv = compCurve(comp, x) + comp.makeup; i ? g.lineTo(X(x), Y(yv)) : g.moveTo(X(x), Y(yv)); }
    g.stroke();
  }

  // ---------- copy / paste / reset a track's processing ----------
  menu(e, id) {
    contextMenu(e.clientX, e.clientY, [
      { label: t("copyProcessing"), hint: "Ctrl+C", onClick: () => this.cmds().copy() },
      { label: t("pasteProcessing"), hint: "Ctrl+V", disabled: clipboard.kind !== "strip", onClick: () => this.cmds().paste() },
      { label: t("resetProcessing"), hint: "Del", onClick: () => this.cmds().del() },
      { sep: true },
      { label: t("processingToAll"), onClick: () => this.toAll(id) },
    ]);
  }
  toAll(id) {
    const s = structuredClone(stripOf(id === "master" ? this.store.project.settings.master : this.store.project.tracks.find((x) => x.id === id)?.strip));
    const ids = this.tracks().map((x) => x.tr.id).filter((x) => x !== id);
    this.store.change((pp) => { for (const tid of ids) this.withStrip(pp, (x) => Object.assign(x, structuredClone(s)), tid); }, { label: t("processingToAll") });
  }
  cmds() {
    const cur = () => (this.on() ? this.cur() : null);
    return {
      copy: () => { const c = cur(); if (!c) return false; clipboard.kind = "strip"; clipboard.data = structuredClone(stripOf(c.strip)); toast(t("copied"), "ok", 1000); },
      cut: () => false,
      paste: () => {
        if (clipboard.kind !== "strip" || !cur()) return false;
        const d = clipboard.data, keepPan = this.sel === "master";
        this.store.change((pp) => this.withStrip(pp, (x) => { const pan = x.pan; Object.assign(x, structuredClone(d)); if (keepPan) x.pan = pan; }), { label: t("pasteProcessing") });
      },
      duplicate: () => false,
      del: () => { if (!cur()) return false; this.store.change((pp) => this.withStrip(pp, (x) => Object.assign(x, stripDefault())), { label: t("resetProcessing") }); },
      selectAll: () => false,
    };
  }
}
