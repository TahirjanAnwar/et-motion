// Effect Controls: the settings of the selected clip (Motion, Opacity, Time Remapping, Volume, the
// title or light leak), of the selected transition, or of the sequence when nothing is selected.
import { h } from "./dialogs.js";
import { t } from "./i18n.js";
import { Props } from "./controls.js";
import { LIGHTS, PALETTES, TITLE_STYLES, END_POS } from "./fx.js";
import { TRANSITIONS, TRANSITION_GROUPS } from "./grade.js";
import { fmtTC } from "./timeline.js";

const sign = (v) => (v > 0 ? "+" : "") + v;

export class EffectControls {
  constructor(el, store) {
    this.el = el; this.store = store;
    this.sections = [];
    this.editing = false;
    this.props = new Props(store, this);
    store.on("select", () => this.render());
    store.on("change", () => { if (!this.editing) this.render(); });
  }

  addSection(fn) { this.sections.push(fn); this.render(); }

  render() {
    const el = this.el, p = this.store.project, P = this.props;
    const scroll = el.scrollTop;
    el.replaceChildren();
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
      const vids = sel.filter((s) => s.track.kind === "video");
      if (vids.length) box.append(P.section("multi-speed", t("speed"), { fx: false }, P.buttons(...[1, 0.5, 0.25].map((sp) => h("button", { class: "small", onclick: () => this.store.change(() => {
        for (const s of vids) { const f = this.store.findClip(s.clip.id); if (f) f.clip.speed = sp; }
      }, { label: t("speed") }) }, Math.round(sp * 100) + "%")))));
      box.append(P.buttons(h("button", { class: "small danger", onclick: () => this.onDelete?.() }, t("delete"))));
      return;
    }
    const { clip: c, track } = sel[0];
    const media = p.media[c.media];
    const upd = (fn) => (pp, v) => { const f = this.store.findClip(c.id); if (f) fn(f.clip, v, pp); };
    box.append(h("div", { class: "prop-cat" }, track.kind === "video" ? t("video") : track.kind === "overlay" ? t("graphics") : t("audio")),
      h("div", { class: "hint pad-x", dir: "ltr" }, `${fmtTC(c.start, p.settings.fps)} → ${fmtTC(c.start + c.dur, p.settings.fps)}  ·  ${c.dur.toFixed(2)} s`));

    if (track.kind === "video") {
      const m = c.motion || {};
      const setM = (k) => upd((cl, v) => { cl.motion = { ...(cl.motion || {}), [k]: v }; });
      box.append(P.section("motion", t("motion"), { onReset: () => { const f = this.store.findClip(c.id); if (f) { delete f.clip.motion; f.clip.push = false; } } },
        P.num(t("positionX"), m.x || 0, [-8000, 8000, 1], setM("x"), { def: 0 }),
        P.num(t("positionY"), m.y || 0, [-8000, 8000, 1], setM("y"), { def: 0 }),
        P.num(t("scale"), m.scale ?? 100, [1, 1000, 0.5], setM("scale"), { def: 100, fmt: (v) => v + "%" }),
        P.num(t("rotation"), m.rot || 0, [-3600, 3600, 0.5], setM("rot"), { def: 0, fmt: (v) => v + "°" }),
        P.toggle(t("pushIn"), c.push, upd((cl, v) => { cl.push = v; }))));
      box.append(P.section("opacity", t("opacity"), { onReset: () => { const f = this.store.findClip(c.id); if (f) delete f.clip.opacity; } },
        P.num(t("opacity"), c.opacity ?? 100, [0, 100, 1], upd((cl, v) => { cl.opacity = v; }), { def: 100, fmt: (v) => v + "%" }),
        P.select(t("blendMode"), "normal", [["normal", t("normal")]], () => {})));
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
          P.num(t("level"), c.vol || 0, [-60, 12, 0.5], upd((cl, v) => { cl.vol = v; }), { def: 0, fmt: (v) => sign(v) + " dB" })));
      }
    }
    if (track.kind === "music" || track.kind === "audio") {
      box.append(P.section("volume", t("volumeSec"), { on: !c.mute, onToggle: upd((cl, v) => { cl.mute = !v; }), onReset: () => { const f = this.store.findClip(c.id); if (f) { f.clip.vol = 0; f.clip.fadeIn = 0; f.clip.fadeOut = 0; } } },
        P.num(t("level"), c.vol || 0, [-60, 12, 0.5], upd((cl, v) => { cl.vol = v; }), { def: 0, fmt: (v) => sign(v) + " dB" }),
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
