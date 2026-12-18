// The Effects panel: presets, Lumetri looks, video effects, video transitions, light leaks and titles.
// Click an item to apply it: to the selected clips, at the cut nearest the playhead (transitions),
// or at the playhead (light leaks and titles). Effects, looks and the smart tools can also be dragged
// onto Effect Controls or onto a clip on the timeline (fxdrag.js).
import { TEMPLATES_3D } from "./obj3d.js";
import { SHAPES } from "./mesh3d.js";
import { h, toast, contextMenu } from "./dialogs.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { LOOK_IDS, LOOKS, TEASER_LOOK, GRADE_DEFAULT, TRANSITION_GROUPS } from "./grade.js";
import { LIGHTS, PALETTES, TITLE_STYLES } from "./fx.js";
import { FX, FX_GROUPS, FX_IDS, newFx } from "./effects.js";
import { startFxDrag, endFxDrag } from "./fxdrag.js";

export class EffectsBrowser {
  constructor(el, store, actions) {
    this.el = el; this.store = store; this.a = actions;   // {getTime, addTransition, addLight, addTitle}
    this.query = "";
    this.open = new Set(JSON.parse(localStorage.getItem("etm-fx-open") || '["transitions","dissolve"]'));
    this.render();
  }

  // Applies fn(clip) to each selected V1 clip, or to the project look when none is selected.
  toClips(label, fnClip, fnLook) {
    const sel = this.store.selected().filter((s) => s.track.kind === "video" || s.track.kind === "layer");
    if (!sel.length && !fnLook) { toast(t("selectClipFirst"), "info"); return; }
    this.store.change((p) => {
      if (sel.length) for (const s of sel) { const f = this.store.findClip(s.clip.id); if (f) fnClip(f.clip); }
      else fnLook(p);
    }, { label });
  }

  // An item that changes clips: clicked, it works on the selected clips (or the project look); dragged,
  // on the clip it is dropped on.
  act(label, fnClip, fnLook) { return { label, clip: fnClip, run: () => this.toClips(label, fnClip, fnLook) }; }

  items() {
    const swatch = (fn) => { const c = [0.15, 0.45, 0.8].map((v) => fn([v * 1.05, v, v * 0.92]).map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255))); return `linear-gradient(90deg, rgb(${c[0]}), rgb(${c[1]}), rgb(${c[2]}))`; };
    const look = (id) => ({ name: t("look_" + id), sw: swatch(LOOKS[id]), ...this.act(t("look_" + id), (c) => { c.grade = { ...(c.grade || {}), look: id, lookAmt: c.grade?.lookAmt ?? 100 }; }, (p) => { p.settings.look = { ...(p.settings.look || {}), look: id }; }) });
    // the older one-click items, shown first in their group
    const extra = {
      colorFx: [{ name: t("lumetri"), sel: true, run: () => this.a.openLumetri() }, look("blackWhite")],
      blur: [{ name: t("sharpen"), ...this.act(t("sharpen"), (c) => { c.grade = { ...(c.grade || {}), sharpen: 40 }; }, (p) => { p.settings.look = { ...(p.settings.look || {}), sharpen: 40 }; }) }],
      stylize: [
        { name: t("cinemaBarsFx"), run: () => this.a.addBars?.() },
        { name: t("vignette"), ...this.act(t("vignette"), (c) => { c.grade = { ...(c.grade || {}), vAmt: -2.5, vMid: 50, vFeather: 60 }; }, (p) => { p.settings.look = { ...(p.settings.look || {}), vAmt: -2.5, vMid: 50, vFeather: 60 }; }) },
        { name: t("fadedFilm"), ...this.act(t("fadedFilm"), (c) => { c.grade = { ...(c.grade || {}), fade: 35 }; }, (p) => { p.settings.look = { ...(p.settings.look || {}), fade: 35 }; }) },
      ],
      transform: [{ name: t("pushIn"), ...this.act(t("pushIn"), (c) => { c.push = true; }) },
        { name: t("stabilize"), sel: true, run: () => this.a.stabilize?.() },
        { name: t("motionBlur"), sel: true, run: () => this.a.motionBlur?.(true) },
        { name: t("tracker"), sel: true, run: () => this.a.trackMotion?.() }],
    };
    return [
      { id: "presets", name: t("fxPresets"), items: [
        { name: t("lookWarm") + " · " + t("allClipsLook"), sw: "linear-gradient(90deg,#3a2a1e,#c99a6a,#f4dcc0)", run: () => this.store.change((p) => { p.settings.look = { ...(p.settings.look || {}), ...TEASER_LOOK, lut: p.settings.look?.lut || "" }; }, { label: t("lookWarm") }) },
        { name: t("lookNone") + " · " + t("allClipsLook"), sw: "linear-gradient(90deg,#222,#888,#ddd)", run: () => this.store.change((p) => { p.settings.look = { ...GRADE_DEFAULT }; }, { label: t("lookNone") }) },
      ] },
      { id: "looks", name: t("fxLooks"), items: LOOK_IDS.map(look) },
      { id: "video", name: t("fxVideo"), groups: [
        ...FX_GROUPS.map((g) => ({ id: "v-" + g, name: t("fxg_" + g), items: [
          ...(extra[g] || []),
          ...FX_IDS.filter((k) => FX[k].group === g).map((k) => ({ name: t("fx_" + k), ...this.act(t("addEffect") + " " + t("fx_" + k), (c) => { c.fx = [...(c.fx || []), newFx(k)]; }) })),
        ] })),
        { id: "v-time", name: t("fxTime"), items: [
          { name: t("slowMo50"), ...this.act(t("speed"), (c) => { c.speed = 0.5; delete c.speedOff; }) },
          { name: t("slowMo25"), ...this.act(t("speed"), (c) => { c.speed = 0.25; delete c.speedOff; }) },
          { name: t("realSpeed"), ...this.act(t("speed"), (c) => { c.speed = 1; delete c.speedOff; }) },
        ] },
        { id: "v-smart", name: t("fxSmart"), items: [
          { name: t("removeBg"), sel: true, run: () => this.a.removeBg?.() },
          { name: t("removeObj"), sel: true, run: () => this.a.removeObj?.() },
          { name: t("replaceSky"), sel: true, run: () => this.a.replaceSky?.() },
          { name: t("relight"), sel: true, run: () => this.a.relight?.() },
        ] },
      ] },
      { id: "transitions", name: t("fxTransitions"), groups: Object.entries(TRANSITION_GROUPS).map(([g, ids]) => ({
        id: g, name: t("tg_" + g), items: ids.map((id) => ({ name: t("tr_" + id), tr: id, run: () => this.a.addTransition(id), drop: (tm) => this.a.addTransition(id, tm) })),
      })) },
      { id: "lights", name: t("fxLights"), items: Object.keys(LIGHTS).map((k) => ({ name: k.replace(/_/g, " "), sw: `linear-gradient(90deg, ${PALETTES[LIGHTS[k].pal].join(",")})`, run: () => this.a.addLight(k), at: (tm) => this.a.addLight(k, tm) })) },
      { id: "titles", name: t("fxTitles"), items: Object.keys(TITLE_STYLES).map((k) => ({ name: t("ts_" + k), run: () => this.a.addTitle(k), at: (tm) => this.a.addTitle(k, tm) })) },
      { id: "obj3d", name: t("fx3d"), items: [
        { name: t("text3d"), run: () => this.a.add3d?.({ kind: "text" }), at: (tm) => this.a.add3d?.({ kind: "text" }, undefined, tm) },
        ...TEMPLATES_3D.map((tp) => ({ name: t("tpl_" + tp.id), run: () => this.a.add3d?.(tp.o3, tp.dur), at: (tm) => this.a.add3d?.(tp.o3, tp.dur, tm) })),
        ...SHAPES.map((sh) => ({ name: t("sh_" + sh), run: () => this.a.add3d?.({ kind: "shape", shape: sh }), at: (tm) => this.a.add3d?.({ kind: "shape", shape: sh }, undefined, tm) })),
        { name: t("add3dModel") + "…", run: () => this.a.import3d?.() },
      ] },
    ];
  }

  render() {
    const el = this.el;
    el.replaceChildren();
    const search = h("input", { type: "search", value: this.query, placeholder: t("search") });
    search.oninput = () => { this.query = search.value; this.render(); const s = el.querySelector("input[type=search]"); s.focus(); s.setSelectionRange(s.value.length, s.value.length); };
    el.append(h("div", { class: "fxb-search" }, search));
    const q = this.query.toLowerCase();
    const save = () => localStorage.setItem("etm-fx-open", JSON.stringify([...this.open]));
    const folder = (f, depth) => {
      const items = (f.items || []).filter((it) => !q || it.name.toLowerCase().includes(q));
      const groups = (f.groups || []).map((g) => [g, folder(g, depth + 1)]).filter(([, n]) => n);
      if (q && !items.length && !groups.length) return null;
      const isOpen = q ? true : this.open.has(f.id);
      const head = h("div", { class: "fxb-folder" + (isOpen ? " open" : ""), style: { paddingInlineStart: 10 + depth * 16 + "px" } },
        h("span", { class: "chev", html: icon("chevron", 12) }), h("span", { html: icon("folder", 14), class: "fold-ico" }), h("span", {}, f.name));
      head.onclick = () => { this.open.has(f.id) ? this.open.delete(f.id) : this.open.add(f.id); save(); this.render(); };
      const body = h("div", { class: "fxb-items" });
      for (const [, node] of groups) body.append(node);
      for (const it of items) {
        // every item can be clicked or dragged (onto a clip, Effect Controls or the timeline)
        const row = h("div", { class: "fxb-item", style: { paddingInlineStart: 34 + depth * 16 + "px" }, title: t("clickOrDrag"), onclick: () => it.run(), draggable: "true" },
          it.sw ? h("span", { class: "sw", style: { background: it.sw } }) : h("span", { class: "sw fxi", html: icon(it.tr ? "film" : "spark", 12) }), h("span", {}, it.name));
        row.addEventListener("dragstart", (e) => startFxDrag(e, it)); row.addEventListener("dragend", endFxDrag);
        // transitions: right-click → set as the default one (Ctrl+D and the cut menu use it; marked blue)
        if (it.tr) {
          const def = (localStorage.getItem("etm.defaultTrans") || "crossDissolve") === it.tr;
          if (def) { row.classList.add("def"); row.title = t("defaultTransition") + " · " + t("clickOrDrag"); }
          row.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            contextMenu(e.clientX, e.clientY, [
              { label: t("setDefaultTrans"), checked: def, onClick: () => { localStorage.setItem("etm.defaultTrans", it.tr); toast(t("defaultTransition") + ": " + it.name, "ok", 1500); this.render(); } },
              { label: t("applyDefaultTrans") + " (Ctrl+D)", onClick: () => it.run() },
            ]);
          });
        }
        body.append(row);
      }
      return h("div", {}, head, body);
    };
    for (const f of this.items()) { const n = folder(f, 0); if (n) el.append(n); }
  }
}
