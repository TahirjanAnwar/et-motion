// FilmCraft's right-hand panels:
// - Properties: the selected clip's Transform (position, scale, rotation, opacity, each with a key
//   diamond), Crop and Speed; for a title its text; for sound its volume.
// - Essential Graphics: Browse (title templates, drawn live; click adds at the playhead, drag onto
//   the timeline) and Edit (the selected title).
// - Essential Sound: tag the selected sound clips as Dialogue, Music, SFX or Ambience; each tag has
//   its simple controls (loudness, clarity, ducking ...), done by audio clip effects.
import { TEMPLATES_3D, draw3dThumb } from "./obj3d.js";
import { h, contextMenu, below } from "./dialogs.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { Props } from "./controls.js";
import { keysOf, valueAt, setValue, setKey, removeKeyAt, keyIndex, srcTimeOf } from "./keyframes.js";
import { isVideoKind, isSoundKind } from "./edit.js";
import { TITLE_STYLES, drawTitle, END_POS } from "./fx.js";
import { newFx, fxParams } from "./effects.js";
import { AFX, newAfx, afxParams } from "./audiofx.js";
import { lazyPanel } from "./lazy.js";

const r1 = (x) => Math.round(x * 10) / 10;

// Sound level (dBFS, average power) around time t from a media scan; the same as the server's.
function levelAt(scan, tm, win = 1) {
  if (!scan?.rms?.length) return null;
  const st = scan.rmsStep;
  const a = Math.max(0, Math.floor((tm - win) / st)), b = Math.min(scan.rms.length, Math.ceil((tm + win) / st));
  let p = 0, c = 0;
  for (let i = a; i < b; i++) { p += Math.pow(10, scan.rms[i] / 10); c++; }
  return c ? 10 * Math.log10(p / c + 1e-10) : null;
}

// ---------- Properties ----------
export class PropertiesPanel {
  constructor(el, store, { getTime }) {
    this.el = el; this.store = store; this.getTime = getTime;
    this.editing = false; this.rows = [];
    this.P = new Props(store, this);
    el.classList.add("side-panel", "props-panel");
    const ask = lazyPanel(store, el, () => this.render(), { busy: () => this.editing });
    store.on("select", () => ask());
    this.render();
  }

  onTime() { for (const r of this.rows) r(); }

  render() {
    const { store, P } = this;
    const scroll = this.el.scrollTop;
    this.rows = [];
    this.el.replaceChildren();
    const sel = store.selected();
    const s = sel[0];
    if (!s || !store.project) { this.el.append(h("div", { class: "empty-hint" }, t("propsHint"))); return; }
    const { clip: c, track } = s;
    const p = store.project, W = p.settings.width, H = p.settings.height, fps = store.fps;
    const media = p.media[c.media];
    const name = c.type === "title" ? (c.text1 || t("title")) : c.type === "caption" ? (c.text || t("caption")) : c.type === "light" ? t("light") : media?.name || "";
    this.el.append(h("div", { class: "pp-name" }, h("span", { class: "label-sq k-" + track.kind }), h("b", { dir: "auto" }, name),
      sel.length > 1 ? h("span", { class: "dim" }, ` +${sel.length - 1}`) : null));
    const upd = (fn) => (pp, v) => { const f = store.findClip(c.id); if (f) fn(f.clip, v, pp); };
    const tAt = () => Math.max(c.start, Math.min(c.start + c.dur - 1 / fps, this.getTime()));

    // a property with a key diamond (FilmCraft: ◇ adds a key and turns animation on)
    const keyedRow = (label, props, fmt) => {
      const vals = props.map(({ prop, range, off = 0, suffix }) => {
        const v = P.value(r1(valueAt(c, prop, tAt()) + off), range, (pp, x) => { const f = store.findClip(c.id); if (f) setValue(f.clip, prop, tAt(), x - off, fps); }, { label, fmt: (x) => `${fmt ? fmt(x) : x}${suffix ? " " + suffix : ""}` });
        this.rows.push(() => { const cl = store.findClip(c.id)?.clip; if (cl && !this.editing) v.set(r1(valueAt(cl, prop, tAt()) + off)); });
        return v;
      });
      const dia = h("button", { class: "pp-key", title: t("addRemoveKey") });
      const state = () => {
        const cl = store.findClip(c.id)?.clip;
        const anim = props.some(({ prop }) => keysOf(cl, prop));
        const on = cl && props.some(({ prop }) => keyIndex(keysOf(cl, prop), srcTimeOf(cl, tAt()), fps) >= 0);
        dia.classList.toggle("anim", !!anim); dia.classList.toggle("on", !!on);
        dia.innerHTML = on ? "◆" : anim ? "◆" : "◇";
      };
      dia.onclick = () => store.change(() => {
        const f = store.findClip(c.id); if (!f) return;
        const cl = f.clip, at = tAt();
        const onKey = props.some(({ prop }) => keyIndex(keysOf(cl, prop), srcTimeOf(cl, at), fps) >= 0);
        for (const { prop } of props) { if (onKey) removeKeyAt(cl, prop, at, fps); else setKey(cl, prop, at, valueAt(cl, prop, at), fps); }
      }, { label: t("addRemoveKey") + " · " + label });
      this.rows.push(state);
      state();
      return h("div", { class: "pp-row" }, h("span", { class: "name" }, label), h("span", { class: "vals" }, ...vals), dia);
    };
    const plainRow = (label, v, range, set, fmt, def) => h("div", { class: "pp-row" }, h("span", { class: "name" }, label),
      h("span", { class: "vals" }, P.value(v, range, upd(set), { label, fmt, def })), h("span"));

    if (isVideoKind(track.kind)) {
      this.el.append(P.section("pp-transform", t("transform"), { fx: false, onReset: () => { const f = store.findClip(c.id); if (f) { delete f.clip.motion; delete f.clip.opacity; if (f.clip.keys) for (const k of ["x", "y", "scale", "rot", "opacity"]) delete f.clip.keys[k]; if (f.clip.keys && !Object.keys(f.clip.keys).length) delete f.clip.keys; } } },
        keyedRow(t("position"), [{ prop: "x", range: [-8000, 8000, 1], off: W / 2, suffix: "X" }, { prop: "y", range: [-8000, 8000, 1], off: H / 2, suffix: "Y" }]),
        keyedRow(t("scale"), [{ prop: "scale", range: [1, 1000, 0.5], suffix: "%" }]),
        keyedRow(t("rotation"), [{ prop: "rot", range: [-3600, 3600, 0.5], suffix: "°" }]),
        keyedRow(t("opacity"), [{ prop: "opacity", range: [0, 100, 1], suffix: "%" }])));
      const crop = (c.fx || []).find((e) => e.type === "crop");
      const cp = crop ? fxParams(crop) : { left: 0, top: 0, right: 0, bottom: 0 };
      const setCrop = (k) => (cl, v) => {
        let e = (cl.fx || []).find((x) => x.type === "crop");
        if (!e) { e = newFx("crop"); cl.fx = [...(cl.fx || []), e]; }
        e.p = { ...(e.p || {}), [k]: v };
      };
      this.el.append(P.section("pp-crop", t("crop"), { fx: false, onReset: () => { const f = store.findClip(c.id); if (f) f.clip.fx = (f.clip.fx || []).filter((e) => e.type !== "crop"); } },
        ...["left", "top", "right", "bottom"].map((k) => plainRow(t("fp_" + k), cp[k] || 0, [0, 100, 0.5], setCrop(k), (v) => v + " %", 0))));
    }
    if (c.type === "title") this.el.append(titleSection(P, c, upd, "pp-text"));
    if (c.type === "caption") this.el.append(h("div", { class: "hint pad-x" }, t("captionInTextPanel")));
    if (isSoundKind(track.kind) || (isVideoKind(track.kind) && media?.audio)) {
      this.el.append(P.section("pp-audio", t("audio"), { fx: false },
        keyedRow(t("volume"), [{ prop: "vol", range: [-60, 15, 0.1], suffix: "dB" }])));
    }
    if (media && (isVideoKind(track.kind) || isSoundKind(track.kind))) {
      const speed = Math.round((c.speed || 1) * 100);
      const btn = h("button", { class: "pp-speed" }, `${t("speed")} ${speed}%`);
      btn.onclick = () => {
        contextMenu(...below(btn), [25, 50, 75, 100, 150, 200, 400].map((v) => ({ label: v + "%", checked: v === speed, onClick: () => store.change(() => {
          const f = store.findClip(c.id); if (!f) return;
          f.clip.speed = v / 100; delete f.clip.speedOff;
          const lim = media.duration || Infinity;
          if (f.clip.in + f.clip.dur * f.clip.speed > lim) f.clip.dur = Math.max(1 / fps, (lim - f.clip.in) / f.clip.speed);
        }, { label: t("speed") }) })));
      };
      this.el.append(h("div", { class: "pad" }, btn));
    }
    this.el.scrollTop = scroll;
  }
}

// The text of a title clip (Properties and Essential Graphics > Edit).
function titleSection(P, c, upd, key) {
  const rows = [
    P.select(t("style"), c.style, Object.keys(TITLE_STYLES).map((k) => [k, t("ts_" + k)]), upd((cl, v) => { cl.style = v; })),
    P.text(t("text1"), c.text1, upd((cl, v) => { cl.text1 = v; })),
    P.text(t("text2"), c.text2, upd((cl, v) => { cl.text2 = v; })),
  ];
  if (c.style === "end") rows.push(
    P.text(t("text3"), c.text3, upd((cl, v) => { cl.text3 = v; })),
    P.select(t("position"), c.pos || "left", Object.keys(END_POS).map((k) => [k, t("pos_" + k)]), upd((cl, v) => { cl.pos = v; })));
  if (c.style === "text") rows.push(
    P.select(t("font"), c.font || "sans", [["sans", "Oswald"], ["serif", "Cormorant"], ["script", "Great Vibes"], ["uyghur", "ئۇيغۇرچە"]], upd((cl, v) => { cl.font = v; })),
    P.num(t("size"), c.size || 90, [10, 400, 1], upd((cl, v) => { cl.size = v; }), { def: 90 }),
    P.color(t("color"), c.color || "#ffffff", upd((cl, v) => { cl.color = v; })),
    P.num(t("positionX"), c.x ?? 50, [0, 100, 0.5], upd((cl, v) => { cl.x = v; }), { def: 50, fmt: (v) => v + "%" }),
    P.num(t("positionY"), c.y ?? 50, [0, 100, 0.5], upd((cl, v) => { cl.y = v; }), { def: 50, fmt: (v) => v + "%" }),
    c.path ? h("div", { class: "prop" }, h("span"), h("span", { class: "name dim" }, t("followsTrack")), h("span", { class: "ctl" }, h("button", { class: "small", onclick: () => P.store.change(() => { const f = P.store.findClip(c.id); if (f) delete f.clip.path; }, { label: t("stopFollowing") }) }, t("stopFollowing")))) : null);
  return P.section(key, t("textSec"), { fx: false }, ...rows);
}

// ---------- Essential Graphics ----------
const TEMPLATES = [
  { id: "text", style: "text", clip: { text1: "Title", text2: "", font: "sans", size: 90, x: 50, y: 50 } },
  { id: "lower", style: "text", clip: { text1: "Name Surname", text2: "Lower third", font: "sans", size: 64, x: 28, y: 82 } },
  { id: "script", style: "text", clip: { text1: "Forever", text2: "", font: "script", size: 150, x: 50, y: 50 } },
  { id: "serif", style: "text", clip: { text1: "Chapter One", text2: "", font: "serif", size: 110, x: 50, y: 50 } },
  { id: "monogram", style: "monogram", clip: { text1: "A", text2: "B" } },
  { id: "end", style: "end", clip: { text1: "A & B", text2: "", text3: "", pos: "left", y: 175 } },
];

export class GraphicsPanel {
  constructor(el, store, { getTime, addTitle, add3d }) {
    this.el = el; this.store = store; this.getTime = getTime; this.addTitle = addTitle; this.add3d = add3d;
    this.tab = "browse"; this.editing = false;
    this.P = new Props(store, this);
    el.classList.add("side-panel", "eg-panel");
    const ask = lazyPanel(store, el, () => this.render(), { busy: () => this.editing, change: false });
    store.on("select", () => { const c = this.title(); if (c && this.tab === "browse") this.tab = "edit"; ask(); });
    store.on("change", (ev) => { if (this.tab === "edit") ask(!!ev?.live); });
    new ResizeObserver(() => this.drawThumbs()).observe(el);
    this.render();
  }

  title() { const s = this.store.selected()[0]; return s?.clip.type === "title" ? s : null; }

  render() {
    this.el.replaceChildren();
    const tabs = h("div", { class: "seg-tabs" }, ...["browse", "edit"].map((k) => h("button", { class: this.tab === k ? "on" : "", onclick: () => { this.tab = k; this.render(); } }, t("eg_" + k))));
    this.el.append(tabs);
    if (this.tab === "browse") {
      this.thumbs = [];
      const grid = h("div", { class: "eg-grid" });
      for (const tp of TEMPLATES) {
        const cv = h("canvas", { class: "eg-thumb" });
        const item = h("div", { class: "eg-item", draggable: "true", title: t("egAddHint") }, cv, h("span", {}, t("tpl_" + tp.id)));
        item.onclick = () => this.add(tp);
        item.ondragstart = (e) => { e.dataTransfer.setData("etm/title", JSON.stringify(tp)); e.dataTransfer.effectAllowed = "copy"; };
        grid.append(item);
        this.thumbs.push([cv, tp]);
      }
      this.el.append(grid);
      // 3D titles and shapes
      const grid3 = h("div", { class: "eg-grid" });
      for (const tp of TEMPLATES_3D) {
        const cv = h("canvas", { class: "eg-thumb" });
        const item = h("div", { class: "eg-item", draggable: "true", title: t("egAddHint") }, cv, h("span", {}, t("tpl_" + tp.id)));
        item.onclick = () => this.add3d?.(tp.o3, this.getTime(), tp.dur);
        item.ondragstart = (e) => { e.dataTransfer.setData("etm/title", JSON.stringify(tp)); e.dataTransfer.effectAllowed = "copy"; };
        grid3.append(item);
        this.thumbs.push([cv, tp]);
      }
      this.el.append(h("div", { class: "eg-head" }, t("fx3d")), grid3);
      requestAnimationFrame(() => this.drawThumbs());
    } else {
      const s = this.title();
      if (!s) { this.el.append(h("div", { class: "empty-hint" }, t("egEditHint"))); return; }
      const upd = (fn) => (pp, v) => { const f = this.store.findClip(s.clip.id); if (f) fn(f.clip, v, pp); };
      this.el.append(titleSection(this.P, s.clip, upd, "eg-text"));
    }
  }

  drawThumbs() {
    let waiting = false;
    for (const [cv, tp] of this.thumbs || []) {
      if (!cv.isConnected || !cv.clientWidth) continue;
      const w = cv.clientWidth, hh = Math.round(w * 9 / 16), d = Math.min(2, devicePixelRatio || 1);
      cv.width = Math.round(w * d); cv.height = Math.round(hh * d); cv.style.height = hh + "px";
      if (tp.o3) { if (!draw3dThumb(cv, { ...tp.o3, animIn: "none", animOut: "none" }, { turn: -18 })) waiting = true; continue; }
      const g = cv.getContext("2d");
      g.fillStyle = "#0b0b0b"; g.fillRect(0, 0, cv.width, cv.height);
      const clip = { type: "title", style: tp.style, dur: TITLE_STYLES[tp.style].dur, start: 0, ...tp.clip, text1: tp.clip.text1 };
      drawTitle(g, cv.width, cv.height, clip, Math.min(2, clip.dur / 2));
    }
    if (waiting && (this.thumbTries = (this.thumbTries || 0) + 1) < 40) setTimeout(() => this.drawThumbs(), 250);
  }

  add(tp, at = this.getTime()) { this.addTitle(tp.style, at, tp.clip); }
}

// ---------- Essential Sound ----------
const SOUND_TYPES = ["dialogue", "music", "sfx", "ambience"];

export class SoundPanel {
  constructor(el, store, { getTime }) {
    this.el = el; this.store = store; this.getTime = getTime; this.editing = false;
    this.P = new Props(store, this);
    el.classList.add("side-panel", "es-panel");
    const ask = lazyPanel(store, el, () => this.render(), { busy: () => this.editing });
    store.on("select", () => ask());
    this.render();
  }

  sounds() {
    const p = this.store.project;
    return this.store.selected().filter((s) => isSoundKind(s.track.kind) || (isVideoKind(s.track.kind) && p.media[s.clip.media]?.audio));
  }

  render() {
    const { P, store } = this;
    this.el.replaceChildren();
    const sel = this.sounds();
    if (!sel.length) { this.el.append(h("div", { class: "empty-hint" }, t("esHint"))); return; }
    const types = new Set(sel.map((s) => s.clip.atype || ""));
    const type = types.size === 1 ? [...types][0] : "";
    const ids = sel.map((s) => s.clip.id);
    const each = (fn, label) => store.change(() => { for (const id of ids) { const f = store.findClip(id); if (f) fn(f.clip); } }, { label });
    if (!type) {
      this.el.append(h("div", { class: "es-title" }, t("esPick")));
      this.el.append(h("div", { class: "es-types" }, ...SOUND_TYPES.map((k) => h("button", { class: "es-type", onclick: () => each((c) => { c.atype = k; }, t("as_" + k)) },
        h("span", { html: icon(k, 22) }), h("span", {}, t("as_" + k))))));
      return;
    }
    const c0 = sel[0].clip;
    this.el.append(h("div", { class: "es-head" }, h("span", { html: icon(type, 18) }), h("b", {}, t("as_" + type)),
      h("button", { class: "small", onclick: () => each((c) => { delete c.atype; }, t("esClear")) }, t("esClear"))));
    // one control on an audio clip effect of this clip (added on first change)
    const afxNum = (key, type2, param, range, fmt) => {
      const e0 = (c0.afx || []).find((e) => e.type === type2 && e.tag === key);
      const v = e0 ? afxParams(e0)[param] : AFX[type2].params.find((x) => x.k === param).def;
      const on = !!e0 && e0.on !== false;
      const set = (cl, val) => {
        let e = (cl.afx || []).find((x) => x.type === type2 && x.tag === key);
        if (!e) { e = { ...newAfx(type2), tag: key }; cl.afx = [...(cl.afx || []), e]; }
        e.p = { ...(e.p || {}), [param]: val }; e.on = true;
      };
      return { v, on, set, row: (name) => P.num(name, v, range, (pp, val) => { for (const id of ids) { const f = store.findClip(id); if (f) set(f.clip, val); } }, { fmt, slider: true }) };
    };
    const toggleSec = (key, title, type2, ...rows) => {
      const e0 = (c0.afx || []).find((e) => e.type === type2 && e.tag === key);
      return P.section("es-" + key, title, {
        fx: false, on: !!e0 && e0.on !== false,
        onToggle: (pp, on) => { for (const id of ids) { const f = store.findClip(id); if (!f) continue; let e = (f.clip.afx || []).find((x) => x.type === type2 && x.tag === key); if (!e && on) { e = { ...newAfx(type2), tag: key }; f.clip.afx = [...(f.clip.afx || []), e]; } if (e) e.on = on; } },
      }, ...rows);
    };
    // Loudness: match to a target (LUFS) by setting the clip volume from the measured loudness
    const media = store.project.media[c0.media];
    const target = { dialogue: -23, music: -25, sfx: -26, ambience: -30 }[type];
    this.el.append(P.section("es-loud", t("esLoudness"), { fx: false },
      h("div", { class: "hint pad-x" }, t("esLoudHint", { lufs: target })),
      P.buttons(h("button", { class: "small", onclick: async () => {
        const vals = [];
        for (const s of sel) { const m = store.project.media[s.clip.media]; const sc = m ? await store.scan(m) : null; vals.push(sc ? levelAt(sc, s.clip.in + s.clip.dur / 2, s.clip.dur / 2) : null); }
        each((c) => { const i = ids.indexOf(c.id); const l = vals[i]; if (l !== null && Number.isFinite(l)) c.vol = r1(Math.max(-60, Math.min(15, target - l))); }, t("esAutoMatch"));
      } }, t("esAutoMatch")))));
    if (type === "dialogue") {
      this.el.append(toggleSec("repair", t("esRepair"), "denoise", afxNum("repair", "denoise", "amount", [0, 100, 1], (v) => v + "%").row(t("esNoise"))));
      this.el.append(toggleSec("clarity", t("esClarity"), "eq", afxNum("clarity", "eq", "presence", [-12, 12, 0.5], (v) => v + " dB").row(t("esPresence")),
        afxNum("clarity", "eq", "low", [-24, 0, 0.5], (v) => v + " dB").row(t("esReduceLow"))));
      this.el.append(toggleSec("dyn", t("esDynamics"), "compressor", afxNum("dyn", "compressor", "amount", [0, 100, 1], (v) => v + "%").row(t("esCompress"))));
      this.el.append(toggleSec("verb", t("esReverb"), "reverb", afxNum("verb", "reverb", "mix", [0, 100, 1], (v) => v + "%").row(t("esAmount"))));
    } else if (type === "music") {
      this.el.append(P.section("es-duck", t("esDucking"), { fx: false },
        P.toggle(t("esDuckUnder"), c0.duck !== false, (pp, v) => { for (const id of ids) { const f = store.findClip(id); if (f) { if (v) delete f.clip.duck; else f.clip.duck = false; } } }),
        h("div", { class: "hint pad-x" }, t("esDuckHint"))));
      this.el.append(toggleSec("mtone", t("esTone"), "eq", afxNum("mtone", "eq", "low", [-12, 12, 0.5], (v) => v + " dB").row(t("esBass")),
        afxNum("mtone", "eq", "high", [-12, 12, 0.5], (v) => v + " dB").row(t("esTreble"))));
    } else {
      this.el.append(toggleSec("verb", t("esReverb"), "reverb", afxNum("verb", "reverb", "mix", [0, 100, 1], (v) => v + "%").row(t("esAmount"))));
      this.el.append(toggleSec("pan", t("esPan"), "pan", afxNum("pan", "pan", "pan", [-100, 100, 1], (v) => (v > 0 ? "R " : v < 0 ? "L " : "") + Math.abs(v)).row(t("esPan"))));
    }
    this.el.append(P.section("es-clipvol", t("esClipVolume"), { fx: false },
      P.num(t("volume"), c0.vol || 0, [-60, 15, 0.1], (pp, v) => { for (const id of ids) { const f = store.findClip(id); if (f) f.clip.vol = v; } }, { fmt: (v) => v + " dB", slider: true, def: 0 }),
      P.toggle(t("mute"), !!c0.mute, (pp, v) => { for (const id of ids) { const f = store.findClip(id); if (f) f.clip.mute = v; } })));
  }
}
