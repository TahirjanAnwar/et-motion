// Effect Controls: the settings of the selected clip (Motion, Opacity and blend mode, Time Remapping,
// Volume, the title or light leak), of the selected transition, or of the sequence when nothing is
// selected. Motion, Opacity and Volume can change over time: keyframes, shown on lanes at the right.
import { cf } from "./ui.js";
import { sectionsShape } from "./shapeui.js";
import { maskRows } from "./maskui.js";
import { maskProps } from "./masks.js";
import { sections3d } from "./obj3dui.js";
import { h, contextMenu, toast } from "./dialogs.js";
import { t } from "./i18n.js";
import { Props } from "./controls.js";
import { keysOf, tlTimeOf, srcTimeOf, EASES, valueAt, segSlopes, smoothSlope, isBezier, propDef, fxKeyProps, setValue } from "./keyframes.js";
import { BLEND_GROUPS } from "./blend.js";
import { isVideoKind, fitOf } from "./edit.js";
import { LIGHTS, PALETTES, TITLE_STYLES, END_POS, BARS_DEFAULT, BAR_RATIOS, barsPctOf } from "./fx.js";
import { TRANSITIONS, TRANSITION_GROUPS } from "./grade.js";
import { FX, FX_GROUPS, FX_IDS, newFx, fxDefaults, fxParams } from "./effects.js";
import { transKey } from "./edit.js";
import { motionKeyed } from "./keyframes.js";
import { stabRuns, onStabRun } from "./motion.js";
import { stabStale, STAB_DEFAULT } from "./stab.js";
import { aiRuns, onAiRun, seqMissing, lightLook } from "./smartui.js";
import { aiStale, MATTE_DEFAULT, SKY_DEFAULT, relightOf, LIGHT_LOOKS } from "./aifx.js";
import { SKY_PRESETS } from "./skylist.js";
import { icon } from "./icons.js";
import { fmtTC } from "./timeline.js";
import { isFxDrag, dropFx, draggedFx, needsClip } from "./fxdrag.js";
import { clipboard } from "./editcmds.js";
import { lazyPanel } from "./lazy.js";

const sign = (v) => (v > 0 ? "+" : "") + v;

export class EffectControls {
  constructor(el, store, { getTime = () => 0, seek = () => {} } = {}) {
    this.el = el; this.store = store;
    this.getTime = getTime; this.seek = seek;
    this.sections = [];
    this.editing = false;
    this.rows = [];
    this.keySel = [];                        // the selected keys: [{id, prop, t}]
    this.lanes = [];                         // the key lanes drawn now (for box selection)
    this.tlOn = localStorage.getItem("etm.ecTimeline") !== "0";   // the keyframe timeline on the right
    this.kfw = Number(localStorage.getItem("etm.ecKfw")) || 45;   // its width, % of the panel
    this.fxSel = null;                       // the selected effect: {id (clip), key ("fx:<id>", "sky" ...)}
    this.graphs = new Set();                 // properties whose value graph is open
    this.props = new Props(store, this);
    const ask = lazyPanel(store, el, () => this.render(), { busy: () => this.editing });
    store.on("select", () => { this.kfSel = null; this.fxSel = null; ask(); });
    // effects dragged from the Effects panel are added to the clip shown here
    const target = () => { const sel = this.store.selected(); return sel.length === 1 && isVideoKind(sel[0].track.kind) ? sel[0].clip : null; };
    // (cinema bars, light leaks, titles and the like need no clip)
    const ok = () => !needsClip(draggedFx()) || !!target();
    el.addEventListener("dragover", (e) => { if (!isFxDrag(e) || !ok()) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; el.classList.add("drop-on"); });
    el.addEventListener("dragleave", (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove("drop-on"); });
    el.addEventListener("drop", (e) => { el.classList.remove("drop-on"); if (!isFxDrag(e) || !ok()) return; e.preventDefault(); dropFx(this.store, target()?.id || null); });
    // a click beside the effects lets go of the selected one
    el.addEventListener("pointerdown", (e) => { if (this.fxSel && !e.target.closest(".fx-head.selable")) { this.fxSel = null; el.querySelectorAll(".fx-head.sel").forEach((x) => x.classList.remove("sel")); } });
    // Stabilize analyses: show their progress on the selected clip
    onStabRun(() => {
      const st = this.el.querySelector(".stab-status");
      const id = st?.dataset.clip, run = id && stabRuns.get(id);
      if (st && run && !run.error) { st.textContent = t("analysing", { p: Math.round(run.p * 100) }); return; }
      if (!this.editing) this.render();
    });
    // Remove Background / Object: progress in place while the same work runs, else draw again
    onAiRun((why) => {
      const els = [...this.el.querySelectorAll(".ai-status")];
      const running = (st) => { const r = aiRuns.get(st.dataset.run); return r && !r.error && !r.done ? r : null; };
      if (why !== "seq" && els.every((st) => (st.dataset.state === "run") === !!running(st))) {
        for (const st of els) { const r = running(st); if (r) st.textContent = this.aiText(r); }
        return;
      }
      if (!this.editing) this.render();
    });
    new ResizeObserver(() => this.fitWide()).observe(el);
  }

  // The first selected key (or null); setting it selects only that key.
  get kfSel() { return this.keySel[0] || null; }
  set kfSel(v) { this.keySel = v ? [v] : []; }
  isKeySel(id, prop, tt) { return this.keySel.some((s) => s.id === id && s.prop === prop && Math.abs(s.t - tt) < 1e-6); }

  // The keyframe timeline is shown when it is on and the panel is wide enough; its width in pixels.
  fitWide() {
    const w = this.el.clientWidth, on = this.tlOn && w >= 320;
    this.el.classList.toggle("wide", on);
    if (on) this.el.style.setProperty("--kfpx", Math.round(Math.max(70, Math.min(w - 340, (w * this.kfw) / 100))) + "px");
    this.onTime();
  }

  // The playhead moved: values, ◆ and lanes follow.
  onTime() { for (const r of this.rows) r.update(); }
  // a number is being dragged (keys appear as it changes) / was let go
  onLive() { this.onTime(); }
  onEditEnd() { this.render(); }

  // An effect's head selects it (Delete / Backspace then removes it); its arrow, or a double click,
  // opens and closes it.
  selectable(sec, clipId, key) {
    const head = sec.firstChild, toggle = head.onclick;
    head.classList.add("selable");
    head.querySelector(".chev").onclick = (e) => { e.stopPropagation(); toggle(); };
    head.ondblclick = (e) => { if (!e.target.closest("button, label, input")) toggle(); };
    head.onclick = () => {
      this.fxSel = { id: clipId, key };
      this.el.querySelectorAll(".fx-head.sel").forEach((x) => x.classList.remove("sel"));
      head.classList.add("sel");
    };
    if (this.fxSel && this.fxSel.id === clipId && this.fxSel.key === key) head.classList.add("sel");
    return sec;
  }

  // Delete pressed while an effect is selected: it is removed. True when something was removed.
  deleteSelectedFx() {
    const s = this.fxSel;
    if (!s) return false;
    const f = this.store.findClip(s.id);
    if (!f) { this.fxSel = null; return false; }
    const fields = { stab: "stab", matte: "matte", erase: "erase", sky: "sky", relight: "relight", grade: "grade", "trans-in": "trans", "trans-out": "transOut" };
    const name = s.key.startsWith("fx:") ? t("fx_" + (f.clip.fx || []).find((q) => q.id === s.key.slice(3))?.type) : t("effect");
    this.store.change(() => {
      const c = this.store.findClip(s.id)?.clip; if (!c) return;
      if (s.key.startsWith("fx:")) { c.fx = (c.fx || []).filter((q) => q.id !== s.key.slice(3)); if (!c.fx.length) delete c.fx; dropFxKeys(c, s.key.slice(3)); }
      else if (fields[s.key]) { delete c[fields[s.key]]; if (s.key === "grade") delete c.cnodes; }
    }, { label: t("removeEffect") + " " + name });
    this.fxSel = null;
    return true;
  }

  // Copy of the selected effect (Ctrl+C); false when none is selected.
  copySelectedFx() {
    const s = this.fxSel, f = s && this.store.findClip(s.id);
    if (!f) return false;
    const c = f.clip, fields = { stab: "stab", matte: "matte", erase: "erase", sky: "sky", relight: "relight", grade: "grade", "trans-in": "trans", "trans-out": "transOut" };
    let data;
    if (s.key.startsWith("fx:")) { const e = (c.fx || []).find((q) => q.id === s.key.slice(3)); if (!e) return false; data = { fx: structuredClone(e), keys: fxKeysOf(c, e.id) }; }
    else if (fields[s.key] && c[fields[s.key]]) data = { field: fields[s.key], value: structuredClone(c[fields[s.key]]), cnodes: s.key === "grade" && c.cnodes ? structuredClone(c.cnodes) : undefined };
    else return false;
    clipboard.kind = "fx"; clipboard.data = data;
    toast(t("copied"), "ok", 1000);
  }

  // Pastes the copied effect on clips (the selected ones by default).
  pasteFx(ids = this.store.selected().filter((x) => isVideoKind(x.track.kind)).map((x) => x.clip.id)) {
    const d = clipboard.kind === "fx" && clipboard.data;
    if (!d || !ids.length) return false;
    this.store.change(() => {
      for (const id of ids) {
        const c = this.store.findClip(id)?.clip; if (!c) continue;
        if (d.fx) { const nid = "e" + Math.random().toString(36).slice(2, 9); c.fx = [...(c.fx || []), { ...structuredClone(d.fx), id: nid }]; putFxKeys(c, nid, d.keys); }
        else { c[d.field] = structuredClone(d.value); if (d.cnodes) c.cnodes = structuredClone(d.cnodes); }
      }
    }, { label: t("paste") });
  }

  duplicateSelectedFx() {
    const s = this.fxSel;
    if (!s || !s.key.startsWith("fx:")) return false;
    this.store.change(() => {
      const c = this.store.findClip(s.id)?.clip; if (!c) return;
      const i = (c.fx || []).findIndex((q) => q.id === s.key.slice(3)); if (i < 0) return;
      const nid = "e" + Math.random().toString(36).slice(2, 9);
      c.fx.splice(i + 1, 0, { ...structuredClone(c.fx[i]), id: nid });
      putFxKeys(c, nid, fxKeysOf(c, c.fx[i].id));
      this.fxSel = { id: s.id, key: "fx:" + nid };
    }, { label: t("duplicate") });
  }

  // Delete pressed while keys are selected: they are removed (a setting whose last key goes keeps
  // that key's value). True when keys were removed.
  deleteSelectedKey() {
    const sel = this.keySel;
    if (!sel.length) return false;
    this.store.change(() => {
      for (const k of sel) {
        const f = this.store.findClip(k.id);
        const list = f?.clip.keys?.[k.prop];
        if (!list) continue;
        const i = list.findIndex((x) => Math.abs(x.t - k.t) < 1e-6);
        if (i < 0) continue;
        const [gone] = list.splice(i, 1);
        if (!list.length) { delete f.clip.keys[k.prop]; propDef(k.prop).set(f.clip, gone.v); }
        if (!Object.keys(f.clip.keys).length) delete f.clip.keys;
      }
    }, { label: t("deleteKey") });
    this.keySel = [];
    return true;
  }

  // Ctrl+C on selected keys: they are kept with their times from the first of them.
  copyKeys() {
    const sel = this.keySel, c = sel.length && this.store.findClip(sel[0].id)?.clip;
    if (!c) return false;
    const items = [];
    for (const s of sel) {
      if (s.id !== c.id) continue;
      const k = (c.keys?.[s.prop] || []).find((x) => Math.abs(x.t - s.t) < 1e-6);
      if (!k) continue;
      const fx = s.prop.startsWith("fx:") ? (c.fx || []).find((q) => q.id === s.prop.split(":")[1])?.type || null : null;
      items.push({ prop: s.prop, fx, tl: tlTimeOf(c, k.t), k: { ...k } });
    }
    if (!items.length) return false;
    const base = Math.min(...items.map((x) => x.tl));
    clipboard.kind = "keys";
    clipboard.data = items.map((x) => ({ prop: x.prop, fx: x.fx, dt: x.tl - base, k: x.k }));
    toast(t("copied"), "ok", 1000);
    return true;
  }

  // Ctrl+V of copied keys: on the selected clip, the first at the playhead (an effect's keys go to the
  // same effect, or the first effect of its kind on this clip).
  pasteKeys() {
    const d = clipboard.kind === "keys" && clipboard.data, sel = this.store.selected();
    if (!d || sel.length !== 1) return false;
    const id = sel[0].clip.id, fps = this.store.fps, now = this.getTime();
    let n = 0;
    this.store.change(() => {
      const c = this.store.findClip(id)?.clip; if (!c) return;
      const got = [];
      for (const it of d) {
        let prop = it.prop;
        if (it.fx) {
          const [, fid, k] = prop.split(":");
          const e = (c.fx || []).find((q) => q.id === fid) || (c.fx || []).find((q) => q.type === it.fx);
          if (!e) continue;
          prop = `fx:${e.id}:${k}`;
        }
        const tl = Math.round((now + it.dt) * fps) / fps;
        if (tl < c.start - 1e-6 || tl > c.start + c.dur + 1e-6) continue;
        const st = Math.round(srcTimeOf(c, tl) * fps * 1000) / (fps * 1000);
        c.keys ||= {};
        const list = (c.keys[prop] || []).filter((x) => Math.abs(x.t - st) >= 0.5 / fps);
        list.push({ ...structuredClone(it.k), t: st });
        list.sort((x, y) => x.t - y.t);
        c.keys[prop] = list;
        got.push({ id, prop, t: st });
      }
      n = got.length;
      this.keySel = got;
    }, { label: t("paste") });
    if (!n) toast(t("pasteKeysNone"), "warn", 2500);
    return true;
  }

  // Draws (and handles) one key lane: the keys of one setting, or (summary) the keys of a section's
  // settings together. Click a key: only it is selected (and the playhead goes to it); Shift or Ctrl +
  // click adds it or takes it away; dragging moves every selected key; dragging beside the keys draws a
  // box that selects the keys in it, over all lanes; a click beside them moves the playhead and lets go
  // of the keys. Returns its draw function.
  lane(canvas, id, props, { summary = false } = {}) {
    props = [].concat(props);
    const store = this.store;
    const clip = () => store.findClip(id)?.clip;
    const X = (c, tl, w) => ((tl - c.start) / c.dur) * w;
    const all = (c) => props.flatMap((p) => (keysOf(c, p) || []).map((k) => ({ prop: p, k })));
    this.lanes.push({ canvas, id, all });
    const draw = () => {
      const c = clip(); if (!c || !canvas.isConnected) return;
      const dpr = Math.min(2, devicePixelRatio || 1), w = canvas.clientWidth, hh = canvas.clientHeight;
      if (!w) return;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hh * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hh * dpr); }
      const g = canvas.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, hh);
      const y = hh / 2, items = all(c);
      g.fillStyle = "rgba(255,255,255,.06)"; g.fillRect(0, y - 0.5, w, 1);
      if (summary) {
        const at = new Map();
        for (const it of items) {
          const key = Math.round(it.k.t * 1e4);
          at.set(key, { t: it.k.t, sel: (at.get(key)?.sel || false) || this.isKeySel(id, it.prop, it.k.t) });
        }
        for (const { t: kt, sel } of at.values()) {
          const x = X(c, tlTimeOf(c, kt), w);
          if (x < -6 || x > w + 6) continue;
          g.fillStyle = sel ? "#5aa2f5" : "#8f8f8f";
          g.beginPath(); keyShape(g, x, y, "linear", 4); g.fill();
        }
      } else {
        const pts = items.map((it) => [X(c, tlTimeOf(c, it.k.t), w), it]);
        if (pts.length > 1) { g.strokeStyle = "rgba(90,162,245,.45)"; g.beginPath(); g.moveTo(pts[0][0], y); g.lineTo(pts[pts.length - 1][0], y); g.stroke(); }
        for (const [x, it] of pts) {
          if (x < -6 || x > w + 6) continue;
          g.fillStyle = this.isKeySel(id, it.prop, it.k.t) ? "#5aa2f5" : "#d6d6d6";
          g.beginPath(); keyShape(g, x, y, it.k.e, 5); g.fill();
        }
      }
      const px = X(c, this.getTime(), w);
      if (px >= 0 && px <= w) { g.fillStyle = "#4f97f2"; g.fillRect(Math.round(px), 0, 1, hh); }
    };
    // the keys under x: the nearest one (a summary lane: every key at that time)
    const hit = (c, x) => {
      const w = canvas.clientWidth, items = all(c);
      let best = null;
      for (const it of items) { const d = Math.abs(X(c, tlTimeOf(c, it.k.t), w) - x); if (d < 7 && (!best || d < best.d)) best = { it, d }; }
      if (!best) return null;
      // a summary lane, or one line with two values (Position X Y): every key at that time
      const list = summary || props.length > 1 ? items.filter((it) => Math.abs(it.k.t - best.it.k.t) < 1e-4) : [best.it];
      return list.map((it) => ({ id, prop: it.prop, t: it.k.t }));
    };
    canvas.addEventListener("pointerdown", (e) => {
      const c = clip(); if (!c || e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      canvas.setPointerCapture(e.pointerId);
      const r = canvas.getBoundingClientRect(), add = e.shiftKey || e.ctrlKey || e.metaKey;
      const ks = hit(c, e.clientX - r.left);
      if (!ks) { this.boxSelect(e, canvas, c, add); return; }
      const allSel = ks.every((k) => this.isKeySel(k.id, k.prop, k.t));
      if (add && allSel) this.keySel = this.keySel.filter((s) => !ks.some((k) => k.prop === s.prop && Math.abs(k.t - s.t) < 1e-6 && k.id === s.id));
      else if (add) this.keySel = [...this.keySel, ...ks.filter((k) => !this.isKeySel(k.id, k.prop, k.t))];
      else if (!allSel) this.keySel = ks;
      this.onTime();
      if (add && allSel) return;
      if (!add) this.seek(tlTimeOf(c, ks[0].t));
      this.dragKeys(e, canvas, c, r.width);
    });
    canvas.addEventListener("click", (e) => e.stopPropagation());
    canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault(); e.stopPropagation();
      const c = clip(); if (!c) return;
      const r = canvas.getBoundingClientRect();
      const ks = hit(c, e.clientX - r.left);
      if (!ks) return;
      if (!ks.every((k) => this.isKeySel(k.id, k.prop, k.t))) this.keySel = ks;
      this.onTime();
      this.keyMenu(e, id);
    });
    requestAnimationFrame(draw);
    return draw;
  }

  // Drags the selected keys of clip c in time, all by the same amount (a key moved onto another one
  // takes its place).
  dragKeys(e, canvas, c, w) {
    const store = this.store, fps = store.fps, id = c.id;
    const sel = this.keySel.filter((s) => s.id === id);
    if (!sel.length) return;
    const props = [...new Set(sel.map((s) => s.prop))];
    const orig = Object.fromEntries(props.map((p) => [p, (keysOf(c, p) || []).map((k) => ({ ...k }))]));
    const moving = Object.fromEntries(props.map((p) => [p, new Set(orig[p].map((k, i) => (sel.some((s) => s.prop === p && Math.abs(s.t - k.t) < 1e-6) ? i : -1)).filter((i) => i >= 0))]));
    const tls = sel.map((s) => tlTimeOf(c, s.t));
    const lo = c.start - Math.min(...tls), hi = c.start + c.dur - Math.max(...tls);
    const x0 = e.clientX;
    let moved = false, snap = null, dt = 0;
    const apply = (final) => store.change(() => {
      const f = store.findClip(id); if (!f) return;
      const next = [];
      for (const p of props) {
        let list = orig[p].map((k, i) => (moving[p].has(i) ? { ...k, t: Math.round(srcTimeOf(f.clip, tlTimeOf(f.clip, k.t) + dt) * fps * 1000) / (fps * 1000), _m: 1 } : { ...k }));
        if (final) list = list.filter((k) => k._m || !list.some((m) => m._m && Math.abs(m.t - k.t) < 0.5 / fps));
        list.sort((a, b) => a.t - b.t);
        for (const k of list) if (k._m) { next.push({ id, prop: p, t: k.t }); delete k._m; }
        (f.clip.keys ||= {})[p] = list;
      }
      this.keySel = next;
    }, { undo: false });
    const mv = (ev) => {
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      if (!moved) { moved = true; snap = store.beginEdit(); this.editing = true; }
      dt = Math.max(lo, Math.min(hi, Math.round(((ev.clientX - x0) / w) * c.dur * fps) / fps));
      apply(false);
      if (sel.length === 1 && this.keySel[0]) this.seek(tlTimeOf(store.findClip(id).clip, this.keySel[0].t));
      this.onTime();
    };
    const up = () => {
      canvas.removeEventListener("pointermove", mv); canvas.removeEventListener("pointerup", up);
      if (moved) { apply(true); store.endEdit(snap, t("moveKey")); }
      this.editing = false;
      this.render();
    };
    canvas.addEventListener("pointermove", mv); canvas.addEventListener("pointerup", up);
  }

  // Dragging beside the keys: a box that selects the keys inside it, over every lane (Shift / Ctrl:
  // added to the keys already selected). Only a click: the playhead goes there.
  boxSelect(e, canvas, c, add) {
    const base = add ? [...this.keySel] : [];
    const x0 = e.clientX, y0 = e.clientY;
    let box = null;
    const mv = (ev) => {
      if (!box && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      if (!box) { box = h("div", { class: "kf-marquee" }); document.body.append(box); }
      const L = Math.min(x0, ev.clientX), R = Math.max(x0, ev.clientX), T = Math.min(y0, ev.clientY), B = Math.max(y0, ev.clientY);
      Object.assign(box.style, { left: L + "px", top: T + "px", width: R - L + "px", height: B - T + "px" });
      const got = [...base];
      for (const ln of this.lanes) {
        if (!ln.canvas.isConnected) continue;
        const rr = ln.canvas.getBoundingClientRect();
        if (!rr.width || rr.bottom < T || rr.top > B) continue;
        const cc = this.store.findClip(ln.id)?.clip; if (!cc) continue;
        for (const it of ln.all(cc)) {
          const x = rr.left + ((tlTimeOf(cc, it.k.t) - cc.start) / cc.dur) * rr.width;
          if (x >= L - 4 && x <= R + 4 && !got.some((s) => s.id === ln.id && s.prop === it.prop && Math.abs(s.t - it.k.t) < 1e-6)) got.push({ id: ln.id, prop: it.prop, t: it.k.t });
        }
      }
      this.keySel = got;
      this.onTime();
    };
    const up = (ev) => {
      canvas.removeEventListener("pointermove", mv); canvas.removeEventListener("pointerup", up);
      if (box) { box.remove(); return; }
      if (!add) this.keySel = [];
      const r = canvas.getBoundingClientRect();
      this.seek(Math.max(c.start, Math.min(c.start + c.dur, c.start + ((ev.clientX - r.left) / r.width) * c.dur)));
      this.onTime();
    };
    canvas.addEventListener("pointermove", mv); canvas.addEventListener("pointerup", up);
  }

  // The right-click menu of the selected keys: how the value moves between keys, copy, paste, delete.
  keyMenu(e, id) {
    const store = this.store, sel = this.keySel.filter((s) => s.id === id);
    const c = store.findClip(id)?.clip;
    if (!c || !sel.length) return;
    const keyOf = (s) => (c.keys?.[s.prop] || []).find((x) => Math.abs(x.t - s.t) < 1e-6);
    const types = new Set(sel.map((s) => keyOf(s)?.e || "linear"));
    const setE = (ease) => store.change(() => {
      const f = store.findClip(id); if (!f) return;
      for (const s of sel) {
        const list = f.clip.keys?.[s.prop]; if (!list) continue;
        const i = list.findIndex((x) => Math.abs(x.t - s.t) < 1e-6); if (i < 0) continue;
        const kk = list[i];
        if (isBezier(ease)) {
          if (!isBezier(kk.e)) { const s0 = smoothSlope(list, i); kk.si = s0; kk.so = s0; }
          else if (ease === "cont") { const m = ((kk.si ?? 0) + (kk.so ?? 0)) / 2; kk.si = m; kk.so = m; }
        } else { delete kk.si; delete kk.so; }
        kk.e = ease;
      }
    }, { label: t("ease_" + ease) });
    contextMenu(e.clientX, e.clientY, [
      ...EASES.map((ea) => ({ label: t("ease_" + ea), checked: types.size === 1 && types.has(ea), onClick: () => setE(ea) })),
      { sep: true },
      { label: t("copy"), hint: "Ctrl+C", onClick: () => this.copyKeys() },
      { label: t("paste"), hint: "Ctrl+V", disabled: clipboard.kind !== "keys", onClick: () => this.pasteKeys() },
      { label: t("deleteKey"), hint: "Del", onClick: () => this.deleteSelectedKey() },
    ]);
  }

  // The value graph of one property: the curve over the clip, keys you drag up/down (value) and
  // left/right (time), and bezier handles that set how fast the value leaves and reaches a key.
  // Alt + drag a handle moves only that side. Returns its draw function.
  graph(canvas, id, prop, range) {
    const store = this.store, PAD = 9;
    const clip = () => store.findClip(id)?.clip;
    let frozen = null;                                     // the value range, kept while dragging
    const viewOf = (c) => {
      if (frozen) return frozen;
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i <= 120; i++) { const v = valueAt(c, prop, c.start + (i / 120) * c.dur); lo = Math.min(lo, v); hi = Math.max(hi, v); }
      for (const k of keysOf(c, prop) || []) { lo = Math.min(lo, k.v); hi = Math.max(hi, k.v); }
      if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
      const m = (hi - lo) * 0.12;
      return { lo: lo - m, hi: hi + m };
    };
    const geo = (c) => {
      const w = canvas.clientWidth, hh = canvas.clientHeight, v = viewOf(c);
      const X = (st) => ((tlTimeOf(c, st) - c.start) / c.dur) * w;
      const Y = (val) => PAD + (1 - (val - v.lo) / (v.hi - v.lo)) * (hh - 2 * PAD);
      const S = (x) => srcTimeOf(c, c.start + (x / w) * c.dur);
      const V = (y) => v.lo + (1 - (y - PAD) / (hh - 2 * PAD)) * (v.hi - v.lo);
      return { w, hh, v, X, Y, S, V };
    };
    // the bezier handles of key i: [{side, st, val}]
    const handles = (keys, i) => {
      const k = keys[i], out = [];
      if (i > 0) { const p = keys[i - 1], dt = (k.t - p.t) / 3; out.push({ side: "in", st: k.t - dt, val: k.v - segSlopes(p, k, keys, i - 1)[1] * dt }); }
      if (i < keys.length - 1) { const n = keys[i + 1], dt = (n.t - k.t) / 3; out.push({ side: "out", st: k.t + dt, val: k.v + segSlopes(k, n, keys, i)[0] * dt }); }
      return out;
    };
    const isSel = (k) => this.isKeySel(id, prop, k.t);
    const showHandles = (k) => isBezier(k.e) || k.e === "auto" || isSel(k);
    const draw = () => {
      const c = clip(); if (!c || !canvas.isConnected) return;
      const dpr = Math.min(2, devicePixelRatio || 1), cw = canvas.clientWidth, ch = canvas.clientHeight;
      if (!cw) return;
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) { canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr); }
      const g = canvas.getContext("2d"), G = geo(c);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, G.w, G.hh);
      g.fillStyle = "rgba(255,255,255,.05)";
      for (let i = 1; i < 4; i++) g.fillRect(0, Math.round(PAD + (i / 4) * (G.hh - 2 * PAD)), G.w, 1);
      g.fillStyle = "#8a8a8a"; g.font = cf("9px 'Segoe UI', sans-serif"); g.textBaseline = "top";
      const r2 = (x) => String(Math.round(x * 100) / 100);
      g.fillText(r2(G.v.hi), 3, 1); g.textBaseline = "bottom"; g.fillText(r2(G.v.lo), 3, G.hh - 1);
      g.strokeStyle = "#5aa2f5"; g.lineWidth = 1.5; g.beginPath();
      for (let x = 0; x <= G.w; x += 1) { const y = G.Y(valueAt(c, prop, c.start + (x / G.w) * c.dur)); x ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke();
      const keys = keysOf(c, prop) || [];
      keys.forEach((k, i) => {
        const x = G.X(k.t), y = G.Y(k.v);
        if (showHandles(k)) for (const hd of handles(keys, i)) {
          const hx = G.X(hd.st), hy = G.Y(hd.val);
          g.strokeStyle = "rgba(220,220,220,.6)"; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(hx, hy); g.stroke();
          g.fillStyle = "#e6e6e6"; g.fillRect(hx - 3, hy - 3, 6, 6);
        }
        g.fillStyle = isSel(k) ? "#5aa2f5" : "#d6d6d6"; g.strokeStyle = "#111"; g.lineWidth = 1;
        g.beginPath(); keyShape(g, x, y, k.e, 5);
        g.fill(); g.stroke();
      });
      const px = ((this.getTime() - c.start) / c.dur) * G.w;
      if (px >= 0 && px <= G.w) { g.fillStyle = "#4f97f2"; g.fillRect(Math.round(px), 0, 1, G.hh); }
    };
    const hit = (c, x, y) => {
      const G = geo(c), keys = keysOf(c, prop) || [];
      for (let i = 0; i < keys.length; i++) {
        if (!showHandles(keys[i])) continue;
        for (const hd of handles(keys, i)) if (Math.hypot(G.X(hd.st) - x, G.Y(hd.val) - y) < 7) return { i, handle: hd.side };
      }
      let best = null;
      keys.forEach((k, i) => { const d = Math.hypot(G.X(k.t) - x, G.Y(k.v) - y); if (d < 8 && (!best || d < best.d)) best = { i, d }; });
      return best ? { i: best.i } : null;
    };
    const clampV = (v) => Math.max(range[0], Math.min(range[1], v));
    canvas.addEventListener("pointerdown", (e) => {
      const c = clip(); if (!c || e.button !== 0) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const r = canvas.getBoundingClientRect(), fps = store.fps;
      const pos = (ev) => [ev.clientX - r.left, ev.clientY - r.top];
      const [x0, y0] = pos(e);
      const h0 = hit(c, x0, y0);
      if (!h0) {
        this.kfSel = null;
        const seekX = (ev) => this.seek(Math.max(c.start, Math.min(c.start + c.dur, c.start + (pos(ev)[0] / r.width) * c.dur)));
        seekX(e);
        const mv = (ev) => seekX(ev);
        const up = () => { canvas.removeEventListener("pointermove", mv); canvas.removeEventListener("pointerup", up); };
        canvas.addEventListener("pointermove", mv); canvas.addEventListener("pointerup", up);
        this.onTime();
        return;
      }
      const keys0 = keysOf(c, prop);
      this.kfSel = { id, prop, t: keys0[h0.i].t };
      if (!h0.handle) this.seek(tlTimeOf(c, keys0[h0.i].t));
      frozen = geo(c).v;
      const snap = store.beginEdit();
      let moved = false;
      const mv = (ev) => {
        const [x, y] = pos(ev);
        if (!moved && Math.hypot(x - x0, y - y0) < 3) return;
        moved = true; this.editing = true;
        const G = geo(c);
        store.change(() => {
          const f = store.findClip(id); const list = f?.clip.keys?.[prop]; if (!list) return;
          const i = list.findIndex((q) => Math.abs(q.t - this.kfSel.t) < 1e-6); if (i < 0) return;
          const k = list[i];
          if (h0.handle) {
            // slope from the handle: value per source second
            const st = G.S(x), dt = h0.handle === "out" ? Math.max(1e-3, st - k.t) : Math.max(1e-3, k.t - st);
            const slope = h0.handle === "out" ? (G.V(y) - k.v) / dt : (k.v - G.V(y)) / dt;
            // a bezier key's handles move one by one; others become continuous bezier (both handles in
            // one line); Alt breaks them apart
            if (!isBezier(k.e)) {
              const p = list[i - 1], n = list[i + 1];
              k.si = p ? segSlopes(p, k, list, i - 1)[1] : 0; k.so = n ? segSlopes(k, n, list, i)[0] : 0;
              k.e = "cont";
            }
            if (ev.altKey) k.e = "bezier";
            if (h0.handle === "out") k.so = slope; else k.si = slope;
            if (k.e === "cont") { if (h0.handle === "out") k.si = slope; else k.so = slope; }
          } else {
            const tl = Math.round(Math.max(f.clip.start, Math.min(f.clip.start + f.clip.dur, f.clip.start + (x / r.width) * f.clip.dur)) * fps) / fps;
            k.t = Math.round(srcTimeOf(f.clip, tl) * fps * 1000) / (fps * 1000);
            k.v = Math.round(clampV(G.V(y)) * 100) / 100;
            this.kfSel.t = k.t;
            list.sort((a, b) => a.t - b.t);
          }
        }, { undo: false });
        if (!h0.handle) this.seek(tlTimeOf(clip(), this.kfSel.t));
        this.onTime();
      };
      const up = () => {
        canvas.removeEventListener("pointermove", mv); canvas.removeEventListener("pointerup", up);
        this.editing = false; frozen = null;
        if (moved) store.endEdit(snap, h0.handle ? t("ease_bezier") : t("moveKey"));
        this.render();
      };
      canvas.addEventListener("pointermove", mv); canvas.addEventListener("pointerup", up);
      this.onTime();
    });
    canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const c = clip(); if (!c) return;
      const r = canvas.getBoundingClientRect();
      const h0 = hit(c, e.clientX - r.left, e.clientY - r.top);
      if (!h0) return;
      const k = keysOf(c, prop)[h0.i];
      this.kfSel = { id, prop, t: k.t };
      draw();
      this.keyMenu(e, id, prop, k);
    });
    requestAnimationFrame(draw);
    return draw;
  }

  addSection(fn) { this.sections.push(fn); this.render(); }

  // Stabilize: status (analysing / ready / needs a new analysis), then how it smooths and frames.
  stabSection(c, upd) {
    const P = this.props, st = { ...STAB_DEFAULT, ...c.stab }, run = stabRuns.get(c.id);
    const status = h("div", { class: "stab-status hint small pad-x", "data-clip": c.id },
      run ? (run.error ? run.error : t("analysing", { p: Math.round(run.p * 100) })) : stabStale(c) ? t("stabStale")
        : seqMissing(this.store.project.id, c.media, c.stab?.key, "stab") ? t("aiRedo") : t("stabReady"));
    if (run?.error || (!run && (stabStale(c) || seqMissing(this.store.project.id, c.media, c.stab?.key, "stab")))) status.classList.add("warn");
    const again = h("button", { class: "small", disabled: !!run && !run.error, onclick: () => this.onStabilize?.(c.id) }, t("analyseAgain"));
    return P.section("stabilize", t("stabilize"), {
      on: st.on, onToggle: upd((cl, v) => { cl.stab = { ...cl.stab, on: v }; }),
      onReset: () => { const f = this.store.findClip(c.id); if (f) delete f.clip.stab; },
    },
      status,
      P.num(t("smoothness"), st.smooth, [0, 100, 1], upd((cl, v) => { cl.stab = { ...cl.stab, smooth: v }; }), { def: 50, fmt: (v) => v + "%", slider: true }),
      P.select(t("stabResult"), st.result, [["smooth", t("stabSmooth")], ["still", t("stabStill")]], upd((cl, v) => { cl.stab = { ...cl.stab, result: v }; })),
      P.select(t("stabMethod"), st.method, [["rot", t("stabPosRot")], ["pos", t("stabPos")]], upd((cl, v) => { cl.stab = { ...cl.stab, method: v }; })),
      P.select(t("stabFraming"), st.framing, [["crop", t("stabCrop")], ["none", t("stabOnly")]], upd((cl, v) => { cl.stab = { ...cl.stab, framing: v }; })),
      st.framing === "crop" ? P.num(t("stabMax"), st.max, [100, 200, 1], upd((cl, v) => { cl.stab = { ...cl.stab, max: v }; }), { def: 150, fmt: (v) => v + "%" }) : null,
      P.buttons(again));
  }

  // "Working… 40% · Finding the background in other frames 30/75" (the server says "stage|detail")
  aiText(r) {
    const [code, detail] = String(r.msg || "").split("|");
    const stage = detail !== undefined ? t("aiStage_" + code) : r.msg;
    return t("analysing", { p: Math.round((r.p || 0) * 100) }) + (stage ? " · " + stage + (detail ? " " + detail : "") : "");
  }

  aiStatus(c, kind, idle) {
    const r = aiRuns.get(c.id + ":" + kind);
    const run = r && !r.error && !r.done;
    const text = run ? this.aiText(r) : r?.error ? r.error
      : r?.done ? (r.painted > 0.001 ? t(r.ai ? "erasePaintedAI" : "erasePainted", { p: Math.max(1, Math.round(r.painted * 100)) }) : t("eraseAllFound")) : idle.text;
    const el = h("div", { class: "ai-status stab-status hint small pad-x", "data-run": c.id + ":" + kind, "data-state": run ? "run" : "" }, text);
    if (r?.error || (!r && idle.warn)) el.classList.add("warn");
    return el;
  }

  // Remove Background: status, then the edge and what is kept.
  matteSection(c, upd) {
    const P = this.props, mt = { ...MATTE_DEFAULT, ...c.matte }, r = aiRuns.get(c.id + ":matte");
    const old = !r && seqMissing(this.store.project.id, c.media, c.matte?.key), stale = aiStale(c, c.matte) || old;
    const again = h("button", { class: "small", disabled: !!r && !r.error && !r.done, onclick: () => this.onMatte?.(c.id) }, t("analyseAgain"));
    return P.section("matte", t("removeBg"), {
      on: mt.on, onToggle: upd((cl, v) => { cl.matte = { ...cl.matte, on: v }; }),
      onReset: () => { const f = this.store.findClip(c.id); if (f) delete f.clip.matte; },
    },
      this.aiStatus(c, "matte", { text: old ? t("aiRedo") : stale ? t("aiStale") : t("matteReady"), warn: stale }),
      P.num(t("matteEdge"), mt.edge, [-100, 100, 1], upd((cl, v) => { cl.matte = { ...cl.matte, edge: v }; }), { def: 0, slider: true }),
      P.num(t("matteHard"), mt.hard, [0, 100, 1], upd((cl, v) => { cl.matte = { ...cl.matte, hard: v }; }), { def: 0, fmt: (v) => v + "%", slider: true }),
      P.select(t("matteKeep"), mt.inv ? "bg" : "fg", [["fg", t("matteKeepFg")], ["bg", t("matteKeepBg")]], upd((cl, v) => { cl.matte = { ...cl.matte, inv: v === "bg" }; })),
      P.buttons(again));
  }

  // Remove Object: the shape (drawn on the Program monitor), how the object moves, then Remove.
  eraseSection(c, upd) {
    const P = this.props, er = c.erase, r = aiRuns.get(c.id + ":erase");
    const hasTrack = Object.keys(c.track?.res || {}).length > 1;
    const old = !r && seqMissing(this.store.project.id, c.media, er.key), stale = aiStale(c, er) || old;
    const go = h("button", { class: "small primary", disabled: !!r && !r.error && !r.done, onclick: () => this.onErase?.(c.id) }, t("eraseGo"));
    const set = (fn) => upd((cl, v) => { cl.erase = { ...cl.erase, ...fn(v, cl.erase), key: null }; });
    return P.section("erase", t("removeObj"), {
      on: er.on !== false, onToggle: upd((cl, v) => { cl.erase = { ...cl.erase, on: v }; }),
      onReset: () => { const f = this.store.findClip(c.id); if (f) delete f.clip.erase; },
    },
      this.aiStatus(c, "erase", { text: !er.key ? t("eraseHow") : old ? t("aiRedo") : stale ? t("aiStale") : t("eraseReady"), warn: stale }),
      P.select(t("eraseShape"), er.shape.kind, [["ellipse", t("shapeEllipse")], ["box", t("shapeBox")]], set((v, e) => ({ shape: { ...e.shape, kind: v } }))),
      P.num(t("feather"), er.feather, [0, 100, 1], set((v) => ({ feather: v })), { def: 25, fmt: (v) => v + "%", slider: true }),
      P.select(t("eraseMove"), er.move, [["still", t("eraseStill")], ["scene", t("eraseScene")], ...(hasTrack || er.move === "track" ? [["track", t("eraseTrack")]] : [])], set((v) => ({ move: v }))),
      hasTrack ? null : h("div", { class: "hint small pad-x" }, t("eraseTrackHint")),
      P.buttons(go));
  }

  // Replace Sky: status, the sky picture (built-in skies as small pictures, or a picture of the
  // project), where it sits and how it moves, its light, and the edge of the old sky.
  skySection(c, upd) {
    const P = this.props, sk = { ...SKY_DEFAULT, ...c.sky }, r = aiRuns.get(c.id + ":sky"), p = this.store.project;
    const old = !r && seqMissing(p.id, c.media, c.sky?.key), stale = aiStale(c, c.sky) || old;
    const again = h("button", { class: "small", disabled: !!r && !r.error && !r.done, onclick: () => this.onSky?.(c.id) }, t("analyseAgain"));
    const set = (k) => upd((cl, v) => { cl.sky = { ...cl.sky, [k]: v }; });
    const tiles = h("div", { class: "sky-strip" }, ...SKY_PRESETS.map((id) => h("button", {
      class: "sky-tile" + (sk.src === "preset:" + id ? " on" : ""), title: t("sky_" + id),
      style: `background-image:url(/api/skies/${id}/thumb)`, onclick: () => this.onSkySource?.(c.id, "preset:" + id),
    }, h("span", {}, t("sky_" + id)))));
    const pics = Object.values(p.media).filter((m) => m.kind === "image");
    const own = pics.length ? P.select(t("skyOwn"), sk.src.startsWith("media:") ? sk.src : "", [["", "—"], ...pics.map((m) => ["media:" + m.id, m.name])],
      (pp, v) => { if (v) setTimeout(() => this.onSkySource?.(c.id, v)); }) : h("div", { class: "hint small pad-x" }, t("skyOwnHint"));
    return P.section("sky", t("replaceSky"), {
      on: sk.on, onToggle: upd((cl, v) => { cl.sky = { ...cl.sky, on: v }; }),
      onReset: () => { const f = this.store.findClip(c.id); if (f) delete f.clip.sky; },
    },
      this.aiStatus(c, "sky", { text: !c.sky?.key ? t("skyHow") : old ? t("aiRedo") : stale ? t("aiStale") : t("skyReady"), warn: stale }),
      tiles, own,
      P.num(t("skySize"), sk.scale, [100, 300, 1], set("scale"), { def: 110, fmt: (v) => v + "%", slider: true }),
      P.num(t("positionX"), sk.x, [-50, 50, 0.5], set("x"), { def: 0, fmt: (v) => v + "%" }),
      P.num(t("positionY"), sk.y, [-50, 50, 0.5], set("y"), { def: 0, fmt: (v) => v + "%" }),
      P.num(t("skyFollow"), sk.follow, [0, 150, 1], set("follow"), { def: 100, fmt: (v) => v + "%", slider: true, hint: t("skyFollowHint") }),
      P.num(t("skyWind"), sk.wind, [-100, 100, 1], set("wind"), { def: 0, slider: true }),
      P.toggle(t("skyFlip"), sk.flip, set("flip")),
      P.num(t("brightness"), sk.bright, [-100, 100, 1], set("bright"), { def: 0, slider: true }),
      P.num(t("warmth"), sk.warm, [-100, 100, 1], set("warm"), { def: 0, slider: true }),
      P.num(t("skyMatch"), sk.match, [0, 100, 1], set("match"), { def: 50, fmt: (v) => v + "%", slider: true, hint: t("skyMatchHint") }),
      P.num(t("matteEdge"), sk.edge, [-100, 100, 1], set("edge"), { def: 0, slider: true }),
      P.num(t("matteHard"), sk.hard, [0, 100, 1], set("hard"), { def: 0, fmt: (v) => v + "%", slider: true }),
      P.num(t("amount"), sk.amount, [0, 100, 1], set("amount"), { def: 100, fmt: (v) => v + "%", slider: true }),
      P.buttons(again));
  }

  // Cinematic Light: depth (flat light without it), a look, then the light of the picture and two lights.
  lightSection(c, upd) {
    const P = this.props, rl = relightOf({ relight: { ...c.relight, on: true } }), r = aiRuns.get(c.id + ":depth"), p = this.store.project;
    const old = !r && seqMissing(p.id, c.media, c.relight?.key), stale = aiStale(c, c.relight?.key ? c.relight : null) || old;
    const busy = !!r && !r.error && !r.done;
    const depthBtn = h("button", { class: "small" + (c.relight?.key ? "" : " primary"), disabled: busy, onclick: () => this.onDepth?.(c.id) }, c.relight?.key ? t("analyseAgain") : t("findDepth"));
    const set = (k) => upd((cl, v) => { cl.relight = { ...cl.relight, [k]: v, look: "custom" }; });
    const setL = (i, k, f = (v) => v) => upd((cl, v) => {
      const lights = relightOf({ relight: { ...cl.relight, on: true } }).lights.map((l) => ({ ...l }));
      lights[i][k] = f(v);
      cl.relight = { ...cl.relight, lights, look: "custom" };
    });
    const lightRows = (l, i) => {
      const head = P.toggle(t("lightN", { n: i + 1 }), l.on !== false, setL(i, "on"));
      if (l.on === false) return [head];
      return [head,
        P.select(t("lightKind"), l.kind, [["lamp", t("lightLamp")], ["sun", t("lightSun")]], setL(i, "kind")),
        P.color(t("color"), l.color, setL(i, "color")),
        P.num(t("lightPower"), l.power, [0, 300, 1], setL(i, "power"), { def: 100, fmt: (v) => v + "%", slider: true }),
        l.kind === "lamp" ? P.num(t("lightSize"), l.size, [0, 100, 1], setL(i, "size"), { def: 50, slider: true }) : null,
        P.num(t("lightHeight"), l.z, [0, 100, 1], setL(i, "z"), { def: 30, slider: true }),
        P.num(t("lightSoft"), l.soft, [0, 100, 1], setL(i, "soft"), { def: 40, slider: true }),
        P.num(t("positionX"), Math.round(l.x * 1000) / 10, [-50, 150, 0.5], setL(i, "x", (v) => v / 100), { def: 30, fmt: (v) => v + "%" }),
        P.num(t("positionY"), Math.round(l.y * 1000) / 10, [-50, 150, 0.5], setL(i, "y", (v) => v / 100), { def: 30, fmt: (v) => v + "%" })];
    };
    return P.section("relight", t("relight"), {
      on: c.relight.on !== false, onToggle: upd((cl, v) => { cl.relight = { ...cl.relight, on: v }; }),
      onReset: () => { const f = this.store.findClip(c.id); if (f) delete f.clip.relight; },
    },
      this.aiStatus(c, "depth", { text: !c.relight?.key ? t("lightFlat") : old ? t("aiRedo") : stale ? t("aiStale") : t("depthReady"), warn: stale }),
      P.buttons(depthBtn),
      P.select(t("lightLook"), rl.look || "custom", [["custom", t("look_custom")], ...Object.keys(LIGHT_LOOKS).map((k) => [k, t("look_" + k)])],
        upd((cl, v) => lightLook(cl, v))),
      h("div", { class: "hint small pad-x" }, t("lightDrag")),
      P.num(t("lightAmbient"), rl.ambient, [0, 100, 1], set("ambient"), { def: 60, fmt: (v) => v + "%", slider: true }),
      P.num(t("lightRays"), rl.rays, [0, 100, 1], set("rays"), { def: 0, slider: true }),
      P.num(t("lightHaze"), rl.haze, [0, 100, 1], set("haze"), { def: 0, slider: true }),
      c.relight?.key ? P.num(t("lightRelief"), rl.relief, [0, 100, 1], set("relief"), { def: 50, slider: true }) : null,
      ...rl.lights.flatMap(lightRows));
  }

  render() {
    const el = this.el, p = this.store.project, P = this.props;
    const scroll = el.scrollTop;
    el.replaceChildren();
    this.rows = [];
    this.lanes = [];
    if (!p) return;
    const sel = this.store.selected();
    const trSel = this.store.selectedTransition();
    const src = sel.length === 1 ? (p.media[sel[0].clip.media]?.name || (sel[0].clip.type === "title" ? t("title") : sel[0].clip.type === "3d" ? t("clip3d") : sel[0].clip.type === "shape" ? t("shapeClip") : sel[0].clip.type === "nest" ? (p.nests?.[sel[0].clip.nest]?.name || t("nestedSequence")) : sel[0].clip.type === "adjust" ? t("adjustLayer") : t("light"))) : trSel ? t("transition") : sel.length ? t("nClipsSelected", { n: sel.length }) : t("noClip");
    el.append(h("div", { class: "prop-src" }, h("span", { class: "chip-sel", dir: "auto" }, t("source") + " · " + src), h("span", { class: "chip-sel", dir: "auto" }, p.name),
      h("button", { class: "icon-btn kf-tog" + (this.tlOn ? " on" : ""), title: t("kfTimelineView"), onclick: () => {
        this.tlOn = !this.tlOn; localStorage.setItem("etm.ecTimeline", this.tlOn ? "1" : "0"); this.render(); this.fitWide();
      } }, "◆")));
    const box = h("div", { class: "props" });
    el.append(box);
    if (trSel && !sel.length) { this.renderTransition(box, trSel.clip, trSel.side); el.scrollTop = scroll; return; }
    if (!sel.length) { this.renderSequence(box, p); el.scrollTop = scroll; return; }
    if (sel.length > 1) {
      const vids = sel.filter((s) => isVideoKind(s.track.kind));
      if (vids.length) box.append(P.section("multi-speed", t("speed"), { fx: false }, P.buttons(...[1, 0.5, 0.25].map((sp) => h("button", { class: "small", onclick: () => this.store.change(() => {
        for (const s of vids) { const f = this.store.findClip(s.clip.id); if (f) f.clip.speed = sp; }
      }, { label: t("speed") }) }, Math.round(sp * 100) + "%")))));
      box.append(P.buttons(h("button", { class: "small danger", onclick: () => this.onDelete?.() }, t("delete"))));
      return;
    }
    const { clip: c, track } = sel[0];
    const media = p.media[c.media];
    const upd = (fn) => (pp, v) => { const f = this.store.findClip(c.id); if (f) fn(f.clip, v, pp); };
    const ctx = {
      id: c.id, getTime: this.getTime, seek: this.seek, rows: this.rows,
      lane: (cv, prop) => this.lane(cv, c.id, prop),
      graph: (cv, prop, range) => this.graph(cv, c.id, prop, range),
      graphOpen: (prop) => this.graphs.has(prop),
      toggleGraph: (prop) => { if (this.graphs.has(prop)) this.graphs.delete(prop); else this.graphs.add(prop); this.render(); },
    };
    this.ctx = ctx;
    const sum = (sec, props) => this.summary(sec, c, props);
    // the fx badge of Motion / Opacity: clip.off = {motion, opacity}
    const setOff = (cl, k, off) => { cl.off = { ...(cl.off || {}) }; if (off) cl.off[k] = true; else delete cl.off[k]; if (!Object.keys(cl.off).length) delete cl.off; };
    const dropKeys = (cl, props) => { if (!cl.keys) return; for (const k of props) delete cl.keys[k]; if (!Object.keys(cl.keys).length) delete cl.keys; };
    const adj = c.type === "adjust";       // an adjustment layer: what it changes is everything below it
    // (the clip's time shows on the clip bar of the keyframe timeline, like the big editors)
    box.append(h("div", { class: "prop-cat", title: `${fmtTC(c.start, p.settings.fps)} → ${fmtTC(c.start + c.dur, p.settings.fps)} · ${c.dur.toFixed(2)} s` }, adj ? t("adjustLayer") : isVideoKind(track.kind) ? t("video") : track.kind === "overlay" ? t("graphics") : t("audio")));

    if (isVideoKind(track.kind)) {
      box.append(this.laneHead(c));
      // Motion like the big editors: Position (X Y), Scale (and Scale Width when Uniform Scale is off),
      // Rotation, Anchor Point (X Y), Crop; shown in pixels from the frame's corner as they do
      const MP = ["x", "y", "scale", "sw", "rot", "ax", "ay", "cl", "ct", "cr", "cb"];
      const half = [p.settings.width / 2, p.settings.height / 2], uni = c.motion?.uni !== false;
      const uniBox = h("input", { type: "checkbox", checked: uni });
      uniBox.onchange = () => this.store.change(() => {
        const f = this.store.findClip(c.id); if (!f) return;
        const m = { ...(f.clip.motion || {}) };
        if (uniBox.checked) delete m.uni; else { m.uni = false; m.sw = m.scale ?? 100; }
        f.clip.motion = m;
      }, { label: t("uniformScale") });
      const pct = (v) => v + " %";
      box.append(sum(P.section("motion", t("motion"), { defaultOpen: false, fxOn: !c.off?.motion, onFx: upd((cl, v) => setOff(cl, "motion", !v)), onReset: () => { const f = this.store.findClip(c.id); if (f) { delete f.clip.motion; f.clip.push = false; delete f.clip.fit; dropKeys(f.clip, MP); } } },
        adj ? h("div", { class: "hint small pad-x" }, t("adjustHint")) : null,
        P.keyed(t("position"), ctx, ["x", "y"], [-20000, 20000, 0.1], { def: [0, 0], off: half }),
        P.keyed(uni ? t("scale") : t("scaleHeight"), ctx, "scale", [0, 10000, 0.1], { def: 100 }),
        P.keyed(t("scaleWidth"), ctx, "sw", [0, 10000, 0.1], { def: 100, disabled: uni }),
        h("div", { class: "prop" }, h("span"), h("span"), h("span", { class: "ctl" }, h("label", { class: "ec-check" }, uniBox, h("span", {}, t("uniformScale"))))),
        P.keyed(t("rotation"), ctx, "rot", [-36000, 36000, 0.1], { def: 0, fmt: (v) => v + "°" }),
        P.keyed(t("anchorPoint"), ctx, ["ax", "ay"], [-20000, 20000, 0.1], { def: [0, 0], off: half }),
        P.keyed(t("cropLeft"), ctx, "cl", [0, 100, 0.1], { def: 0, fmt: pct }),
        P.keyed(t("cropTop"), ctx, "ct", [0, 100, 0.1], { def: 0, fmt: pct }),
        P.keyed(t("cropRight"), ctx, "cr", [0, 100, 0.1], { def: 0, fmt: pct }),
        P.keyed(t("cropBottom"), ctx, "cb", [0, 100, 0.1], { def: 0, fmt: pct }),
        adj ? null : P.select(t("frameFit"), fitOf(c, track), [["fill", t("fitFill")], ["fit", t("fitWhole")]], upd((cl, v) => { cl.fit = v; })),
        P.toggle(t("pushIn"), c.push, upd((cl, v) => { cl.push = v; })),
        P.toggle(t("motionBlur"), c.mblur?.on, upd((cl, v) => { cl.mblur = { angle: 180, samples: 8, ...(cl.mblur || {}), on: v }; })),
        c.mblur?.on ? P.num(t("shutterAngle"), c.mblur.angle ?? 180, [0, 720, 1], upd((cl, v) => { cl.mblur = { ...cl.mblur, angle: v }; }), { def: 180, fmt: (v) => v + "°" }) : null,
        c.mblur?.on ? P.select(t("blurSamples"), String(c.mblur.samples || 8), [["4", "4"], ["8", "8"], ["16", "16"]], upd((cl, v) => { cl.mblur = { ...cl.mblur, samples: Number(v) }; })) : null,
        c.mblur?.on && !motionKeyed(c) ? h("div", { class: "hint small pad-x" }, t("motionBlurHint")) : null), MP));
      const blendOpts = BLEND_GROUPS.map((grp) => ({ group: true, items: grp.map((k) => [k, t("bm_" + k)]) }));
      box.append(sum(P.section("opacity", t("opacity"), { defaultOpen: false, fxOn: !c.off?.opacity, onFx: upd((cl, v) => setOff(cl, "opacity", !v)), onReset: () => { const f = this.store.findClip(c.id); if (f) { delete f.clip.opacity; delete f.clip.blend; dropKeys(f.clip, ["opacity"]); } } },
        P.keyed(t("opacity"), ctx, "opacity", [0, 100, 1], { def: 100, fmt: (v) => v + "%" }),
        track.kind === "layer" ? P.select(t("blendMode"), c.blend || "normal", blendOpts, upd((cl, v) => { if (v === "normal") delete cl.blend; else cl.blend = v; }))
          : h("div", { class: "hint small pad-x" }, t("blendOnUpper")),
        ...maskRows(P, ctx, c, this.store)), ["opacity", ...(c.masks || []).flatMap((m) => maskProps(m.id))]));
      // Speed (Time Remapping) is a keyframe row like Position: keys make a speed ramp (keyframes.js
      // time map). A new speed switches Time Remapping on; without keys it also shortens the clip when
      // the footage would run out (with keys the clip keeps its length and the last frame holds).
      const fitSrc = (cl, pp) => {
        delete cl.speedOff; delete cl.speedOffKeys;
        if (keysOf(cl, "speed")) return;
        const lim = media?.duration || Infinity, sp = cl.speed || 1;
        if (cl.in + cl.dur * sp > lim) cl.dur = Math.max(1 / pp.settings.fps, (lim - cl.in) / sp);
      };
      const speedRow = P.keyed(t("speed"), ctx, "speed", [10, 1000, 1], { def: 100, fmt: (v) => v + "%", after: fitSrc });
      const ramped = !!keysOf(c, "speed");
      const speedBtns = P.buttons(...[1, 0.5, 0.25].map((sp) => h("button", { class: "small" + (!ramped && (c.speed || 1) === sp ? " on" : ""), onclick: () => this.store.change((pp) => {
        const f = this.store.findClip(c.id); if (!f) return;
        const tl = Math.max(f.clip.start, Math.min(f.clip.start + f.clip.dur - 1 / p.settings.fps, this.getTime()));
        setValue(f.clip, "speed", tl, sp * 100, p.settings.fps);       // with keys: a key at the playhead
        fitSrc(f.clip, pp);
      }, { label: t("speed") }) }, Math.round(sp * 100) + "%")));
      const slow = ramped ? keysOf(c, "speed").some((k) => k.v < 100) : (c.speed || 1) < 1;
      const warn = media?.fps && media.fps < 47 && slow ? h("div", { class: "warn small pad-x" }, t("slowmoWarn", { fps: Math.round(media.fps) })) : null;
      // Time Remapping's fx: off plays the clip at 100% (its speed is kept in speedOff and comes back
      // when switched on); the clip keeps its place and length on the timeline
      const remap = upd((cl, v, pp) => {
        if (!v) {
          if (cl.speedOff !== undefined) return;
          cl.speedOff = cl.speed || 1; cl.speed = 1;
          if (cl.keys?.speed) { cl.speedOffKeys = cl.keys.speed; dropKeys(cl, ["speed"]); }   // the ramp waits too
          return;
        }
        if (cl.speedOff === undefined) return;
        cl.speed = cl.speedOff; delete cl.speedOff;
        if (cl.speedOffKeys) { cl.keys = { ...(cl.keys || {}), speed: cl.speedOffKeys }; delete cl.speedOffKeys; return; }
        const lim = media?.duration || Infinity;
        if (cl.in + cl.dur * cl.speed > lim) cl.dur = Math.max(1 / pp.settings.fps, (lim - cl.in) / cl.speed);
      });
      if (!adj) box.append(sum(P.section("timeremap", t("timeRemap"), { defaultOpen: false, fxOn: c.speedOff === undefined, onFx: remap,
        onReset: () => { const f = this.store.findClip(c.id); if (f) { f.clip.speed = 1; delete f.clip.speedOff; delete f.clip.speedOffKeys; dropKeys(f.clip, ["speed"]); } } }, speedRow, speedBtns, warn), ["speed"]));
      if (c.stab) box.append(this.selectable(this.stabSection(c, upd), c.id, "stab"));
      if (c.matte) box.append(this.selectable(this.matteSection(c, upd), c.id, "matte"));
      if (c.erase) box.append(this.selectable(this.eraseSection(c, upd), c.id, "erase"));
      if (c.sky && media?.kind === "video") box.append(this.selectable(this.skySection(c, upd), c.id, "sky"));
      if (c.relight && media?.kind === "video") box.append(this.selectable(this.lightSection(c, upd), c.id, "relight"));
      // Color's fx switches the clip's whole colour work (sliders and Color page nodes) off and on
      // (an older "all off" made by the switch that was here before counts as off too)
      const SECS = ["basic", "creative", "curves", "wheels", "hsl", "vig", "all"];
      const lumSec = P.section("lumetri-link", t("lumetri"), { defaultOpen: false,
        fxOn: !c.off?.color && !c.grade?.off?.all,
        onFx: upd((cl, v) => {
          setOff(cl, "color", !v);
          if (v && cl.grade?.off?.all) { const o = { ...cl.grade.off }; for (const k of SECS) delete o[k]; cl.grade = { ...cl.grade, off: Object.keys(o).length ? o : null }; }
        }),
        onReset: () => { const f = this.store.findClip(c.id); if (f) delete f.clip.grade; },
      }, P.buttons(h("button", { class: "small", onclick: () => this.onOpenLumetri?.() }, t("editInLumetri"))));
      box.append(c.grade || c.cnodes ? this.selectable(lumSec, c.id, "grade") : lumSec);
      for (const e of c.fx || []) if (FX[e.type]) box.append(this.selectable(sum(this.effectSection(c, e), fxKeyProps(c, e.id)), c.id, "fx:" + e.id));
      box.append(this.addEffectRow(c));
      if (c.trans) box.append(this.selectable(P.section("trans-in", t("transitionIn") + " · " + t("tr_" + c.trans.type), { fx: false }, ...this.transitionRows(c, "in")), c.id, "trans-in"));
      if (c.transOut) box.append(this.selectable(P.section("trans-out", t("transitionOut") + " · " + t("tr_" + c.transOut.type), { fx: false }, ...this.transitionRows(c, "out")), c.id, "trans-out"));
      if (media?.audio) {
        box.append(h("div", { class: "prop-cat" }, t("audio")));
        box.append(sum(P.section("volume", t("volumeSec"), { defaultOpen: false, on: c.sound, onToggle: upd((cl, v) => { cl.sound = v; }) },
          (c.speed || 1) !== 1 && c.sound ? h("div", { class: "warn small pad-x" }, t("soundNeedsRealSpeed")) : null,
          P.keyed(t("level"), ctx, "vol", [-60, 12, 0.5], { def: 0, fmt: (v) => sign(v) + " dB" })), ["vol"]));
      }
    }
    if (track.kind === "music" || track.kind === "audio") {
      box.append(this.laneHead(c));
      box.append(sum(P.section("volume", t("volumeSec"), { defaultOpen: false, on: !c.mute, onToggle: upd((cl, v) => { cl.mute = !v; }), onReset: () => { const f = this.store.findClip(c.id); if (f) { f.clip.vol = 0; f.clip.fadeIn = 0; f.clip.fadeOut = 0; dropKeys(f.clip, ["vol"]); } } },
        P.keyed(t("level"), ctx, "vol", [-60, 12, 0.5], { def: 0, fmt: (v) => sign(v) + " dB" }),
        P.num(t("fadeIn"), c.fadeIn || 0, [0, 10, 0.1], upd((cl, v) => { cl.fadeIn = v; }), { def: 0, fmt: (v) => v + " s" }),
        P.num(t("fadeOut"), c.fadeOut || 0, [0, 15, 0.1], upd((cl, v) => { cl.fadeOut = v; }), { def: 0, fmt: (v) => v + " s" })), ["vol"]));
    }
    if (track.kind === "overlay" && c.type === "light") {
      box.append(P.section("light", t("light"), {},
        P.select(t("effect"), c.preset, Object.keys(LIGHTS).map((k) => [k, k.replace(/_/g, " ")]), upd((cl, v) => { cl.preset = v; delete cl.light; })),
        P.select(t("colours"), c.light?.pal || LIGHTS[c.preset]?.pal, Object.keys(PALETTES).map((k) => [k, t("pal_" + k)]), upd((cl, v) => { cl.light = { ...(cl.light || {}), pal: v }; })),
        P.num(t("variation"), c.light?.seed ?? LIGHTS[c.preset]?.seed ?? 1, [1, 99, 1], upd((cl, v) => { cl.light = { ...(cl.light || {}), seed: v }; })),
        P.num(t("lengthFrames"), Math.round(c.dur * p.settings.fps), [2, 60, 1], upd((cl, v, pp) => { const mid = cl.start + cl.dur / 2; cl.dur = v / pp.settings.fps; cl.start = Math.max(0, mid - cl.dur / 2); }))));
    }
    if (track.kind === "overlay" && c.type === "title") {
      const rows = [
        P.select(t("style"), c.style, Object.keys(TITLE_STYLES).map((k) => [k, t("ts_" + k)]), upd((cl, v) => { cl.style = v; })),
        P.text(t("text1"), c.text1, upd((cl, v) => { cl.text1 = v; })),
        P.text(t("text2"), c.text2, upd((cl, v) => { cl.text2 = v; })),
      ];
      if (c.style === "end") rows.push(
        P.text(t("text3"), c.text3, upd((cl, v) => { cl.text3 = v; })),
        P.select(t("position"), c.pos || "left", Object.keys(END_POS).map((k) => [k, t("pos_" + k)]), upd((cl, v) => { cl.pos = v; })),
        P.num(t("height"), c.y ?? 175, [120, 760, 5], upd((cl, v) => { cl.y = v; })));
      if (c.style === "text") rows.push(
        P.select(t("font"), c.font || "sans", [["sans", "Oswald"], ["serif", "Cormorant"], ["script", "Great Vibes"], ["uyghur", "ئۇيغۇرچە"]], upd((cl, v) => { cl.font = v; })),
        P.num(t("size"), c.size || 90, [10, 400, 1], upd((cl, v) => { cl.size = v; }), { def: 90 }),
        P.num(t("positionX"), c.x ?? 50, [0, 100, 0.5], upd((cl, v) => { cl.x = v; }), { def: 50, fmt: (v) => v + "%" }),
        P.num(t("positionY"), c.y ?? 50, [0, 100, 0.5], upd((cl, v) => { cl.y = v; }), { def: 50, fmt: (v) => v + "%" }),
        c.path ? h("div", { class: "prop" }, h("span"), h("span", { class: "name dim" }, t("followsTrack")), h("span", { class: "ctl" }, h("button", { class: "small", onclick: () => this.store.change(() => { const f = this.store.findClip(c.id); if (f) delete f.clip.path; }, { label: t("stopFollowing") }) }, t("stopFollowing")))) : null);
      rows.push(P.num(t("lengthSeconds"), Math.round(c.dur * 10) / 10, [0.2, 60, 0.1], upd((cl, v) => { cl.dur = v; }), { fmt: (v) => v + " s" }));
      box.append(P.section("text", t("textSec"), {}, ...rows));
    }
    if (track.kind === "overlay" && c.type === "3d") sections3d(this, P, c, ctx, upd, box, p);
    if (track.kind === "overlay" && c.type === "shape") sectionsShape(this, P, c, ctx, upd, box);
    const nest = p.nests?.[c.nest || p.media[c.media]?.nest];
    if (nest) {
      const rows = [h("div", { class: "dim small pad-x" }, t(nest.kind === "graphics" ? "nestGraphicsInfo" : "nestFileInfo"))];
      if (c.type === "nest") rows.push(
        P.num(t("opacity"), c.opacity ?? 100, [0, 100, 1], upd((cl, v) => { cl.opacity = v; }), { def: 100, fmt: (v) => v + "%" }),
        P.num(t("level"), c.vol || 0, [-60, 12, 0.5], upd((cl, v) => { cl.vol = v; }), { def: 0, fmt: (v) => sign(v) + " dB" }));
      rows.push(P.buttons(h("button", { class: "small", onclick: () => this.onOpenNest?.(c) }, t("openNest"))));
      box.append(P.section("nest", "⧉ " + nest.name, { fx: false }, ...rows));
    }
    for (const fn of this.sections) { try { fn(c, track, box); } catch (e) { console.error(e); } }
    box.append(P.buttons(h("button", { class: "small danger", onclick: () => this.onDelete?.() }, t("delete"))));
    // the playhead's time at the bottom (like the big editors)
    const now = h("span", { class: "ec-time", dir: "ltr" }, fmtTC(this.getTime(), p.settings.fps));
    el.append(h("div", { class: "ec-foot" }, now));
    this.rows.push({ update: () => { now.textContent = fmtTC(this.getTime(), p.settings.fps); } });
    el.scrollTop = scroll;
  }

  // The top of the key lanes: the clip's time with the playhead (click or drag to move it).
  laneHead(c) {
    const cv = h("canvas", { class: "kf-lane kf-ruler" });
    const fps = this.store.fps;
    const draw = () => {
      if (!cv.isConnected) return;
      const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth, hh = cv.clientHeight;
      if (!w) return;
      if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr); }
      const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hh);
      g.fillStyle = "#2a2a2a"; g.fillRect(0, 0, w, hh);
      // the clip bar under the ruler (like the big editors): the clip's name over its length
      const bar = 15, ry = hh - bar;
      g.fillStyle = "#1f5f8b"; g.fillRect(0, ry, w, bar);
      g.fillStyle = "#e9f2fb"; g.font = cf("600 10px 'Segoe UI', sans-serif"); g.textBaseline = "middle";
      const media = this.store.project?.media[c.media];
      g.fillText(media?.name || this.clipName?.(c) || "", 5, ry + bar / 2 + 0.5, w - 10);
      const step = [1 / fps, 5 / fps, 0.5, 1, 2, 5, 10, 30, 60].find((s) => (s / c.dur) * w >= 40) || 120;
      g.fillStyle = "#777"; g.font = cf("9px 'Segoe UI', sans-serif"); g.textBaseline = "top";
      for (let s = 0; s <= c.dur + 1e-6; s += step) { const x = Math.round((s / c.dur) * w); g.fillRect(x, ry - 5, 1, 5); if (x < w - 30) g.fillText(fmtTC(c.start + s, fps).slice(3), x + 2, 1); }
      const px = ((this.getTime() - c.start) / c.dur) * w;
      if (px >= 0 && px <= w) { g.fillStyle = "#4f97f2"; g.fillRect(Math.round(px) - 1, 0, 3, hh); }
    };
    const at = (e) => { const r = cv.getBoundingClientRect(); return Math.max(c.start, Math.min(c.start + c.dur, c.start + ((e.clientX - r.left) / r.width) * c.dur)); };
    cv.addEventListener("pointerdown", (e) => {
      cv.setPointerCapture(e.pointerId); this.seek(at(e));
      const mv = (ev) => this.seek(at(ev));
      const up = () => { cv.removeEventListener("pointermove", mv); cv.removeEventListener("pointerup", up); };
      cv.addEventListener("pointermove", mv); cv.addEventListener("pointerup", up);
    });
    this.rows.push({ update: draw });
    requestAnimationFrame(draw);
    // the line between the settings and the keyframe timeline: drag it to make the timeline wider
    const split = h("div", { class: "kf-split", title: t("kfSplit") });
    split.addEventListener("pointerdown", (e) => {
      e.preventDefault(); split.setPointerCapture(e.pointerId);
      const rtl = getComputedStyle(this.el).direction === "rtl";
      const mv = (ev) => {
        const r = this.el.getBoundingClientRect(), left = r.left + this.el.clientLeft, w = this.el.clientWidth;
        const px = rtl ? ev.clientX - left - 10 : left + w - 8 - ev.clientX;
        this.kfw = Math.max(15, Math.min(80, (px / w) * 100));
        this.fitWide();
      };
      const up = () => { split.removeEventListener("pointermove", mv); split.removeEventListener("pointerup", up); localStorage.setItem("etm.ecKfw", String(Math.round(this.kfw))); };
      split.addEventListener("pointermove", mv); split.addEventListener("pointerup", up);
    });
    return h("div", { class: "prop kf-head" }, h("span"), h("span", { class: "name dim" }, t("keyframes")), h("span"), h("span"), h("div", { class: "kf-rwrap" }, split, cv));
  }

  // A section's head shows the keys of its settings together (summary keys) on the keyframe timeline.
  summary(sec, c, props) {
    if (!props.some((p) => keysOf(c, p))) return sec;
    const cv = h("canvas", { class: "kf-lane kf-sum", title: t("keyframes") });
    sec.firstChild.append(cv);
    this.rows.push({ update: this.lane(cv, c.id, props, { summary: true }) });
    return sec;
  }

  // side "in": clip.trans (the cut before the clip, or a fade in from nothing); "out": clip.transOut.
  transitionRows(clip, side = "in") {
    const P = this.props, key = transKey(side), tr0 = clip[key];
    const upd = (fn) => (pp, v) => { const f = this.store.findClip(clip.id); if (f && f.clip[key]) fn(f.clip[key], v); };
    const opts = Object.values(TRANSITION_GROUPS).flat().map((k) => [k, t("tr_" + k)]);
    return [
      P.select(t("type"), tr0.type, opts, upd((tr, v) => { tr.type = v; })),
      P.num(t("duration"), tr0.dur || 1, [0.08, 10, 0.04], upd((tr, v) => { tr.dur = v; }), { def: 1, fmt: (v) => v.toFixed(2) + " s" }),
      P.buttons(h("button", { class: "small danger", onclick: () => this.store.change(() => { const f = this.store.findClip(clip.id); if (f) delete f.clip[key]; }, { label: t("removeTransition") }) }, t("removeTransition"))),
    ];
  }

  renderTransition(box, clip, side = "in") {
    const tr0 = clip[transKey(side)];
    box.append(this.props.section("transition", t("transition") + " · " + t("tr_" + tr0?.type), { fx: false }, ...(tr0 ? this.transitionRows(clip, side) : [])));
    void TRANSITIONS;
  }

  // ---------- video effects (effects.js) ----------
  effectSection(c, e) {
    const P = this.props, def = FX[e.type], p = fxParams(e);
    const name = t("fx_" + e.type);
    const set = (k) => (pp, v) => { const f = this.store.findClip(c.id); const x = f?.clip.fx?.find((q) => q.id === e.id); if (x) x.p = { ...(x.p || {}), [k]: v }; };
    const rows = def.params.map((d) => {
      const label = t("fp_" + d.k);
      if (d.type === "num" && this.ctx?.id === c.id) return P.keyed(label, this.ctx, `fx:${e.id}:${d.k}`, [d.min, d.max, d.step], { def: d.def });
      if (d.type === "num") return P.num(label, p[d.k], [d.min, d.max, d.step], set(d.k), { def: d.def });
      if (d.type === "color") return P.color(label, p[d.k], set(d.k));
      if (d.type === "bool") return P.toggle(label, p[d.k], set(d.k));
      return P.select(label, p[d.k], d.opts.map((o) => [o, t("fo_" + o)]), set(d.k));
    });
    if (def.kind === "color" && !rows.length) rows.push(h("div", { class: "hint small pad-x" }, t("noSettings")));
    const sec = P.section("fx-" + e.id, name, {
      on: e.on !== false,
      onToggle: () => { const f = this.store.findClip(c.id); const x = f?.clip.fx?.find((q) => q.id === e.id); if (x) x.on = x.on === false; },
      onReset: () => { const f = this.store.findClip(c.id); const x = f?.clip.fx?.find((q) => q.id === e.id); if (x) { x.p = fxDefaults(x.type); dropFxKeys(f.clip, e.id); } },
    }, ...rows);
    const move = (d) => this.store.change(() => {
      const f = this.store.findClip(c.id); const list = f?.clip.fx; if (!list) return;
      const i = list.findIndex((q) => q.id === e.id), j = i + d;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
    }, { label: t("moveEffect") });
    const remove = () => this.store.change(() => {
      const f = this.store.findClip(c.id); if (!f?.clip.fx) return;
      f.clip.fx = f.clip.fx.filter((q) => q.id !== e.id);
      if (!f.clip.fx.length) delete f.clip.fx;
      dropFxKeys(f.clip, e.id);
    }, { label: t("removeEffect") + " " + name });
    const head = sec.firstChild, stop = (fn) => (ev) => { ev.stopPropagation(); fn(); };
    const reset = head.querySelector(".reset");
    for (const b of [
      h("button", { class: "icon-btn", title: t("moveUp"), onclick: stop(() => move(-1)) }, "▲"),
      h("button", { class: "icon-btn", title: t("moveDown"), onclick: stop(() => move(1)) }, "▼"),
      h("button", { class: "icon-btn", title: t("removeEffect"), onclick: stop(remove) }, "✕"),
    ]) head.insertBefore(b, reset);
    return sec;
  }

  addEffectRow(c) {
    const s = h("select", { class: "add-fx" }, h("option", { value: "" }, "＋ " + t("addEffect")),
      ...FX_GROUPS.map((g) => h("optgroup", { label: t("fxg_" + g) }, ...FX_IDS.filter((k) => FX[k].group === g).map((k) => h("option", { value: k }, t("fx_" + k))))));
    s.onchange = () => {
      const type = s.value; if (!type) return;
      this.store.change(() => { const f = this.store.findClip(c.id); if (f) f.clip.fx = [...(f.clip.fx || []), newFx(type)]; }, { label: t("addEffect") + " " + t("fx_" + type) });
    };
    return h("div", { class: "prop add-fx-row" }, h("span"), s);
  }

  // Cinema bars: a picture shape (or a size), where the opening sits, colour and opacity. The bars'
  // edges can also be dragged on the Program monitor while these settings are shown.
  barRows(s) {
    const P = this.props, b = { ...BARS_DEFAULT, ...s.bars };
    const setB = (k) => (pp, v) => { pp.settings.bars = { ...BARS_DEFAULT, ...(pp.settings.bars || {}), [k]: v }; };
    const pct = barsPctOf(b, s.width, s.height);
    return [
      P.select(t("barsShape"), b.ratio, [["", t("barsCustom")], ...BAR_RATIOS.map((r) => [r, `${Number(r).toFixed(2)} : 1`])], (pp, v) => {
        const cur = barsPctOf({ ...BARS_DEFAULT, ...pp.settings.bars }, pp.settings.width, pp.settings.height);
        pp.settings.bars = { ...BARS_DEFAULT, ...(pp.settings.bars || {}), ratio: v, ...(v ? {} : { pct: Math.round(cur * 10) / 10 }) };
      }),
      b.ratio ? h("div", { class: "prop" }, h("span"), h("span", { class: "name dim" }, t("barsSize")), h("span", { class: "ctl dim" }, pct.toFixed(1) + "%"))
        : P.num(t("barsSize"), b.pct, [0, 40, 0.5], setB("pct"), { def: 9, slider: true, fmt: (v) => v + "%" }),
      P.num(t("barsPos"), b.y, [-20, 20, 0.5], setB("y"), { def: 0, slider: true, fmt: (v) => (v > 0 ? "+" : "") + v + "%" }),
      P.color(t("color"), b.color, setB("color")),
      P.num(t("opacity"), b.opacity, [0, 100, 1], setB("opacity"), { def: 100, slider: true, fmt: (v) => v + "%" }),
      h("div", { class: "hint pad-s" }, t("barsHelp")),
    ];
  }

  renderSequence(box, p) {
    const P = this.props, s = p.settings;
    const set = (fn) => (pp, v) => fn(pp.settings, v);
    box.append(h("div", { class: "empty-props" }, t("selectClipHint")));
    const sizes = [["3840x2160", "4K UHD 3840×2160"], ["1920x1080", "HD 1920×1080"], ["2160x3840", "4K 9:16 2160×3840"], ["1080x1920", "HD 9:16 1080×1920"], ["2160x2160", "1:1 2160×2160"]];
    box.append(P.section("sequence", t("sequenceSettings"), { fx: false },
      P.text(t("name"), p.name, (pp, v) => { pp.name = v.slice(0, 80) || pp.name; }),
      P.select(t("frameSize"), `${s.width}x${s.height}`, sizes, set((st, v) => { const [w, hh] = v.split("x").map(Number); st.width = w; st.height = hh; })),
      P.select(t("frameRate"), s.fps, [[24, "24"], [25, "25"], [30, "30"], [50, "50"], [60, "60"]], set((st, v) => { st.fps = Number(v); })),
      P.num(t("musicUnderSound"), s.duckDb ?? -10, [-30, 0, 1], set((st, v) => { st.duckDb = v; }), { def: -10, fmt: (v) => v + " dB" }),
      P.num(t("duckRamp"), s.ramp ?? 0.8, [0.1, 3, 0.1], set((st, v) => { st.ramp = v; }), { def: 0.8, fmt: (v) => v.toFixed(1) + " s" })));
    // Cinema bars: added from Effects → Video effects → Stylize; here they are set or taken off again
    if (s.bars?.on) {
      const off = h("button", { class: "icon-btn small", title: t("removeBars"), html: icon("trash", 13),
        onclick: (e) => { e.stopPropagation(); this.store.change((pp) => { pp.settings.bars = { ...BARS_DEFAULT, ...(pp.settings.bars || {}), on: false }; }, { label: t("removeBars") }); } });
      const sec = P.section("bars", t("cinemaBarsFx"), { fx: false }, ...this.barRows(s));
      sec.querySelector(".fx-head")?.append(off);
      box.append(sec);
    }
    for (const fn of this.sections) { try { fn(null, null, box); } catch (e) { console.error(e); } }
  }
}

// The shape of a key by how the value moves on: linear ◆, hold ■, auto bezier ●, bezier ⧗.
function keyShape(g, x, y, e, r) {
  if (e === "hold") g.rect(x - r + 1, y - r + 1, 2 * r - 2, 2 * r - 2);
  else if (e === "auto") g.arc(x, y, r - 0.5, 0, Math.PI * 2);
  else if (e && e !== "linear") { g.moveTo(x - r + 1, y - r); g.lineTo(x + r - 1, y - r); g.lineTo(x - r + 1, y + r); g.lineTo(x + r - 1, y + r); g.closePath(); }
  else { g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath(); }
}

// The keys of one effect's settings ({setting: keys}), to copy them with it; put them on a new effect.
function fxKeysOf(c, id) {
  const out = {};
  for (const p of fxKeyProps(c, id)) out[p.slice(4 + id.length)] = structuredClone(c.keys[p]);
  return Object.keys(out).length ? out : undefined;
}
function putFxKeys(c, id, keys) {
  if (!keys) return;
  c.keys ||= {};
  for (const [k, list] of Object.entries(keys)) c.keys[`fx:${id}:${k}`] = structuredClone(list);
}
function dropFxKeys(c, id) {
  for (const p of fxKeyProps(c, id)) delete c.keys[p];
  if (c.keys && !Object.keys(c.keys).length) delete c.keys;
}
