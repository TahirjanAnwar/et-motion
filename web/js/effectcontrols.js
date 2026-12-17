// Effect Controls: the settings of the selected clip (Motion, Opacity and blend mode, Time Remapping,
// Volume, the title or light leak), of the selected transition, or of the sequence when nothing is
// selected. Motion, Opacity and Volume can change over time: keyframes, shown on lanes at the right.
import { h, contextMenu } from "./dialogs.js";
import { t } from "./i18n.js";
import { Props } from "./controls.js";
import { keysOf, tlTimeOf, srcTimeOf, EASES } from "./keyframes.js";
import { BLEND_GROUPS } from "./blend.js";
import { isVideoKind, fitOf } from "./edit.js";
import { LIGHTS, PALETTES, TITLE_STYLES, END_POS } from "./fx.js";
import { TRANSITIONS, TRANSITION_GROUPS } from "./grade.js";
import { fmtTC } from "./timeline.js";

const sign = (v) => (v > 0 ? "+" : "") + v;

export class EffectControls {
  constructor(el, store, { getTime = () => 0, seek = () => {} } = {}) {
    this.el = el; this.store = store;
    this.getTime = getTime; this.seek = seek;
    this.sections = [];
    this.editing = false;
    this.rows = [];
    this.kfSel = null;                       // the selected key: {id, prop, t}
    this.props = new Props(store, this);
    store.on("select", () => { this.kfSel = null; this.render(); });
    store.on("change", () => { if (!this.editing) this.render(); });
    new ResizeObserver(() => { const w = this.el.clientWidth; this.el.classList.toggle("wide", w >= 470); this.onTime(); }).observe(el);
  }

  // The playhead moved: values, ◆ and lanes follow.
  onTime() { for (const r of this.rows) r.update(); }

  // Delete pressed while a key is selected. True when a key was removed.
  deleteSelectedKey() {
    const k = this.kfSel;
    if (!k) return false;
    this.store.change(() => {
      const f = this.store.findClip(k.id);
      const list = f?.clip.keys?.[k.prop];
      if (!list) return;
      const i = list.findIndex((x) => Math.abs(x.t - k.t) < 1e-6);
      if (i >= 0) list.splice(i, 1);
      if (!list.length) delete f.clip.keys[k.prop];
      if (!Object.keys(f.clip.keys).length) delete f.clip.keys;
    }, { label: t("deleteKey") });
    this.kfSel = null;
    return true;
  }

  // Draws (and handles) the key lane of one property; returns its draw function.
  lane(canvas, id, prop) {
    const store = this.store;
    const clip = () => store.findClip(id)?.clip;
    const X = (c, tl, w) => ((tl - c.start) / c.dur) * w;
    const draw = () => {
      const c = clip(); if (!c || !canvas.isConnected) return;
      const dpr = Math.min(2, devicePixelRatio || 1), w = canvas.clientWidth, hh = canvas.clientHeight;
      if (!w) return;
      if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hh * dpr); }
      const g = canvas.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, hh);
      g.fillStyle = "rgba(255,255,255,.06)"; g.fillRect(0, hh / 2 - 0.5, w, 1);
      const keys = keysOf(c, prop) || [];
      const pts = keys.map((k) => [X(c, tlTimeOf(c, k.t), w), k]);
      if (pts.length > 1) { g.strokeStyle = "rgba(90,162,245,.45)"; g.beginPath(); g.moveTo(pts[0][0], hh / 2); g.lineTo(pts[pts.length - 1][0], hh / 2); g.stroke(); }
      for (const [x, k] of pts) {
        if (x < -6 || x > w + 6) continue;
        const sel = this.kfSel && this.kfSel.id === id && this.kfSel.prop === prop && Math.abs(this.kfSel.t - k.t) < 1e-6;
        g.fillStyle = sel ? "#5aa2f5" : "#d6d6d6";
        g.beginPath();
        const y = hh / 2;
        if (k.e === "hold") g.rect(x - 4, y - 4, 8, 8);
        else if (k.e && k.e !== "linear") g.arc(x, y, 4.5, 0, Math.PI * 2);
        else { g.moveTo(x, y - 5); g.lineTo(x + 5, y); g.lineTo(x, y + 5); g.lineTo(x - 5, y); g.closePath(); }
        g.fill();
      }
      const px = X(c, this.getTime(), w);
      if (px >= 0 && px <= w) { g.fillStyle = "#4f97f2"; g.fillRect(Math.round(px), 0, 1, hh); }
    };
    const keyAt = (c, x) => {
      const w = canvas.clientWidth;
      let best = null;
      for (const k of keysOf(c, prop) || []) { const d = Math.abs(X(c, tlTimeOf(c, k.t), w) - x); if (d < 7 && (!best || d < best.d)) best = { k, d }; }
      return best?.k || null;
    };
    canvas.addEventListener("pointerdown", (e) => {
      const c = clip(); if (!c || e.button !== 0) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, w = r.width;
      const fps = store.fps;
      const k = keyAt(c, x);
      const tOf = (ev) => c.start + ((ev.clientX - r.left) / w) * c.dur;
      if (!k) {
        this.kfSel = null;
        this.seek(Math.max(c.start, Math.min(c.start + c.dur, tOf(e))));
        const mv = (ev) => this.seek(Math.max(c.start, Math.min(c.start + c.dur, tOf(ev))));
        const up = () => { canvas.removeEventListener("pointermove", mv); canvas.removeEventListener("pointerup", up); };
        canvas.addEventListener("pointermove", mv); canvas.addEventListener("pointerup", up);
        draw();
        return;
      }
      this.kfSel = { id, prop, t: k.t };
      this.seek(tlTimeOf(c, k.t));
      const snap = store.beginEdit();
      let moved = false;
      const kt0 = k.t;
      const mv = (ev) => {
        if (!moved && Math.abs(ev.clientX - e.clientX) < 3) return;
        moved = true; this.editing = true;
        const tl = Math.round(Math.max(c.start, Math.min(c.start + c.dur, tOf(ev))) * fps) / fps;
        store.change(() => {
          const f = store.findClip(id); const list = f?.clip.keys?.[prop]; if (!list) return;
          const kk = list.find((x) => Math.abs(x.t - this.kfSel.t) < 1e-6); if (!kk) return;
          kk.t = Math.round(srcTimeOf(f.clip, tl) * fps * 1000) / (fps * 1000);
          this.kfSel.t = kk.t;
          list.sort((a, b) => a.t - b.t);
        }, { undo: false });
        this.seek(tl);
        draw();
      };
      const up = () => {
        canvas.removeEventListener("pointermove", mv); canvas.removeEventListener("pointerup", up);
        this.editing = false;
        if (moved) store.endEdit(snap, t("moveKey"));
        void kt0;
        this.render();
      };
      canvas.addEventListener("pointermove", mv); canvas.addEventListener("pointerup", up);
      draw();
    });
    canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const c = clip(); if (!c) return;
      const r = canvas.getBoundingClientRect();
      const k = keyAt(c, e.clientX - r.left);
      if (!k) return;
      this.kfSel = { id, prop, t: k.t };
      draw();
      const setE = (ease) => store.change(() => {
        const f = store.findClip(id); const kk = f?.clip.keys?.[prop]?.find((x) => Math.abs(x.t - k.t) < 1e-6); if (kk) kk.e = ease;
      }, { label: t("ease_" + ease) });
      contextMenu(e.clientX, e.clientY, [
        ...EASES.map((ea) => ({ label: t("ease_" + ea), checked: (k.e || "linear") === ea, onClick: () => setE(ea) })),
        { sep: true },
        { label: t("deleteKey"), onClick: () => this.deleteSelectedKey() },
      ]);
    });
    requestAnimationFrame(draw);
    return draw;
  }

  addSection(fn) { this.sections.push(fn); this.render(); }

  render() {
    const el = this.el, p = this.store.project, P = this.props;
    const scroll = el.scrollTop;
    el.replaceChildren();
    this.rows = [];
    if (!p) return;
    const sel = this.store.selected();
    const trSel = this.store.selectedTransition();
    const src = sel.length === 1 ? (p.media[sel[0].clip.media]?.name || (sel[0].clip.type === "title" ? t("title") : t("light"))) : trSel ? t("transition") : sel.length ? t("nClipsSelected", { n: sel.length }) : t("noClip");
    el.append(h("div", { class: "prop-src" }, h("span", { class: "chip-sel", dir: "auto" }, t("source") + " · " + src), h("span", { class: "chip-sel", dir: "auto" }, p.name)));
    const box = h("div", { class: "props" });
    el.append(box);
    if (trSel && !sel.length) { this.renderTransition(box, trSel.clip); el.scrollTop = scroll; return; }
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
    const ctx = { id: c.id, getTime: this.getTime, seek: this.seek, rows: this.rows, lane: (cv, prop) => this.lane(cv, c.id, prop) };
    const dropKeys = (cl, props) => { if (!cl.keys) return; for (const k of props) delete cl.keys[k]; if (!Object.keys(cl.keys).length) delete cl.keys; };
    box.append(h("div", { class: "prop-cat" }, isVideoKind(track.kind) ? t("video") : track.kind === "overlay" ? t("graphics") : t("audio")),
      h("div", { class: "hint pad-x", dir: "ltr" }, `${fmtTC(c.start, p.settings.fps)} → ${fmtTC(c.start + c.dur, p.settings.fps)}  ·  ${c.dur.toFixed(2)} s`));

    if (isVideoKind(track.kind)) {
      box.append(this.laneHead(c));
      box.append(P.section("motion", t("motion"), { onReset: () => { const f = this.store.findClip(c.id); if (f) { delete f.clip.motion; f.clip.push = false; delete f.clip.fit; dropKeys(f.clip, ["x", "y", "scale", "rot"]); } } },
        P.select(t("frameFit"), fitOf(c, track), [["fill", t("fitFill")], ["fit", t("fitWhole")]], upd((cl, v) => { cl.fit = v; })),
        P.keyed(t("positionX"), ctx, "x", [-8000, 8000, 1], { def: 0 }),
        P.keyed(t("positionY"), ctx, "y", [-8000, 8000, 1], { def: 0 }),
        P.keyed(t("scale"), ctx, "scale", [1, 1000, 0.5], { def: 100, fmt: (v) => v + "%" }),
        P.keyed(t("rotation"), ctx, "rot", [-3600, 3600, 0.5], { def: 0, fmt: (v) => v + "°" }),
        P.toggle(t("pushIn"), c.push, upd((cl, v) => { cl.push = v; }))));
      const blendOpts = BLEND_GROUPS.map((grp) => ({ group: true, items: grp.map((k) => [k, t("bm_" + k)]) }));
      box.append(P.section("opacity", t("opacity"), { onReset: () => { const f = this.store.findClip(c.id); if (f) { delete f.clip.opacity; delete f.clip.blend; dropKeys(f.clip, ["opacity"]); } } },
        P.keyed(t("opacity"), ctx, "opacity", [0, 100, 1], { def: 100, fmt: (v) => v + "%" }),
        track.kind === "layer" ? P.select(t("blendMode"), c.blend || "normal", blendOpts, upd((cl, v) => { if (v === "normal") delete cl.blend; else cl.blend = v; }))
          : h("div", { class: "hint small pad-x" }, t("blendOnUpper"))));
      const speedRow = P.num(t("speed"), Math.round((c.speed || 1) * 100), [10, 1000, 1], upd((cl, v, pp) => {
        cl.speed = v / 100;
        const lim = media?.duration || Infinity;
        if (cl.in + cl.dur * cl.speed > lim) cl.dur = Math.max(1 / pp.settings.fps, (lim - cl.in) / cl.speed);
      }), { def: 100, fmt: (v) => v + "%" });
      const speedBtns = P.buttons(...[1, 0.5, 0.25].map((sp) => h("button", { class: "small" + ((c.speed || 1) === sp ? " on" : ""), onclick: () => this.store.change(() => {
        const f = this.store.findClip(c.id); if (!f) return;
        f.clip.speed = sp;
        const lim = media?.duration || Infinity;
        if (f.clip.in + f.clip.dur * sp > lim) f.clip.dur = Math.max(1 / p.settings.fps, (lim - f.clip.in) / sp);
      }, { label: t("speed") }) }, Math.round(sp * 100) + "%")));
      const warn = media?.fps && media.fps < 47 && (c.speed || 1) < 1 ? h("div", { class: "warn small pad-x" }, t("slowmoWarn", { fps: Math.round(media.fps) })) : null;
      box.append(P.section("timeremap", t("timeRemap"), { onReset: () => { const f = this.store.findClip(c.id); if (f) f.clip.speed = 1; } }, speedRow, speedBtns, warn));
      box.append(P.section("lumetri-link", t("lumetri"), {
        on: !c.grade?.off?.all, onToggle: c.grade ? upd((cl, v) => { cl.grade = { ...(cl.grade || {}), off: { ...(cl.grade?.off || {}), basic: !v, creative: !v, curves: !v, wheels: !v, vig: !v, all: !v } }; }) : null,
        onReset: () => { const f = this.store.findClip(c.id); if (f) delete f.clip.grade; },
      }, P.buttons(h("button", { class: "small", onclick: () => this.onOpenLumetri?.() }, t("editInLumetri")))));
      if (c.trans) box.append(P.section("trans-in", t("transition") + " · " + t("tr_" + c.trans.type), { fx: false }, ...this.transitionRows(c)));
      if (media?.audio) {
        box.append(h("div", { class: "prop-cat" }, t("audio")));
        box.append(P.section("volume", t("volumeSec"), { on: c.sound, onToggle: upd((cl, v) => { cl.sound = v; }) },
          (c.speed || 1) !== 1 && c.sound ? h("div", { class: "warn small pad-x" }, t("soundNeedsRealSpeed")) : null,
          P.keyed(t("level"), ctx, "vol", [-60, 12, 0.5], { def: 0, fmt: (v) => sign(v) + " dB" })));
      }
    }
    if (track.kind === "music" || track.kind === "audio") {
      box.append(this.laneHead(c));
      box.append(P.section("volume", t("volumeSec"), { on: !c.mute, onToggle: upd((cl, v) => { cl.mute = !v; }), onReset: () => { const f = this.store.findClip(c.id); if (f) { f.clip.vol = 0; f.clip.fadeIn = 0; f.clip.fadeOut = 0; dropKeys(f.clip, ["vol"]); } } },
        P.keyed(t("level"), ctx, "vol", [-60, 12, 0.5], { def: 0, fmt: (v) => sign(v) + " dB" }),
        P.num(t("fadeIn"), c.fadeIn || 0, [0, 10, 0.1], upd((cl, v) => { cl.fadeIn = v; }), { def: 0, fmt: (v) => v + " s" }),
        P.num(t("fadeOut"), c.fadeOut || 0, [0, 15, 0.1], upd((cl, v) => { cl.fadeOut = v; }), { def: 0, fmt: (v) => v + " s" })));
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
        P.num(t("positionY"), c.y ?? 50, [0, 100, 0.5], upd((cl, v) => { cl.y = v; }), { def: 50, fmt: (v) => v + "%" }));
      rows.push(P.num(t("lengthSeconds"), Math.round(c.dur * 10) / 10, [0.2, 60, 0.1], upd((cl, v) => { cl.dur = v; }), { fmt: (v) => v + " s" }));
      box.append(P.section("text", t("textSec"), {}, ...rows));
    }
    for (const fn of this.sections) { try { fn(c, track, box); } catch (e) { console.error(e); } }
    box.append(P.buttons(h("button", { class: "small danger", onclick: () => this.onDelete?.() }, t("delete"))));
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
      const step = [1 / fps, 5 / fps, 0.5, 1, 2, 5, 10, 30, 60].find((s) => (s / c.dur) * w >= 40) || 120;
      g.fillStyle = "#777"; g.font = "9px 'Segoe UI', sans-serif"; g.textBaseline = "top";
      for (let s = 0; s <= c.dur + 1e-6; s += step) { const x = Math.round((s / c.dur) * w); g.fillRect(x, hh - 5, 1, 5); if (x < w - 30) g.fillText(fmtTC(c.start + s, fps).slice(3), x + 2, 1); }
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
    return h("div", { class: "prop kf-head" }, h("span"), h("span", { class: "name dim" }, t("keyframes")), h("span"), h("span"), cv);
  }

  transitionRows(clip) {
    const P = this.props;
    const upd = (fn) => (pp, v) => { const f = this.store.findClip(clip.id); if (f && f.clip.trans) fn(f.clip.trans, v); };
    const opts = Object.values(TRANSITION_GROUPS).flat().map((k) => [k, t("tr_" + k)]);
    return [
      P.select(t("type"), clip.trans.type, opts, upd((tr, v) => { tr.type = v; })),
      P.num(t("duration"), clip.trans.dur || 1, [0.08, 10, 0.04], upd((tr, v) => { tr.dur = v; }), { def: 1, fmt: (v) => v.toFixed(2) + " s" }),
      P.buttons(h("button", { class: "small danger", onclick: () => this.store.change(() => { const f = this.store.findClip(clip.id); if (f) delete f.clip.trans; }, { label: t("removeTransition") }) }, t("removeTransition"))),
    ];
  }

  renderTransition(box, clip) {
    box.append(this.props.section("transition", t("transition") + " · " + t("tr_" + clip.trans?.type), { fx: false }, ...(clip.trans ? this.transitionRows(clip) : [])));
    void TRANSITIONS;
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
      P.toggle(t("cinemaBars"), s.bars?.on, set((st, v) => { st.bars = { ...(st.bars || { pct: 9 }), on: v }; })),
      s.bars?.on ? P.num(t("barsSize"), s.bars.pct, [1, 25, 0.5], set((st, v) => { st.bars = { ...st.bars, pct: v }; }), { def: 9, fmt: (v) => v + "%" }) : null,
      P.num(t("musicUnderSound"), s.duckDb ?? -10, [-30, 0, 1], set((st, v) => { st.duckDb = v; }), { def: -10, fmt: (v) => v + " dB" }),
      P.num(t("duckRamp"), s.ramp ?? 0.8, [0.1, 3, 0.1], set((st, v) => { st.ramp = v; }), { def: 0.8, fmt: (v) => v.toFixed(1) + " s" })));
    for (const fn of this.sections) { try { fn(null, null, box); } catch (e) { console.error(e); } }
  }
}
