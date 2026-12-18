// The 3D clips' settings in Effect Controls, and the handles on the Program monitor that move and turn them.
import { t } from "./i18n.js";
import { h } from "./dialogs.js";
import { setValue, keysOf } from "./keyframes.js";
import { SHAPES } from "./mesh3d.js";
import { o3Of, MATERIALS, ANIMS, FONTS3D, KINDS3D, geoError, place3dAt } from "./obj3d.js";

const pct = (v) => v + "%", deg = (v) => v + "°";
const POS_KEYS = ["o3x", "o3y", "o3z", "o3rx", "o3ry", "o3rz", "o3s"];

// ec: the Effect Controls panel, P: its Props, c: the clip, ctx: the key lanes, upd: (fn) => edit of the clip
export function sections3d(ec, P, c, ctx, upd, box, project) {
  const o = o3Of(c);
  const set = (k) => upd((cl, v) => { cl.o3 = { ...(cl.o3 || {}), [k]: v }; });
  const setMat = (k) => upd((cl, v) => { cl.o3 = { ...(cl.o3 || {}), [k]: v, mat: "custom" }; });
  const deep = o.kind === "text" || o.kind === "picture" || (o.kind === "shape" && (o.shape === "heart" || o.shape === "star"));
  box.append(ec.laneHead(c));

  // what it is
  const rows = [P.select(t("kind3d"), o.kind, KINDS3D.map((k) => [k, t("k3_" + k)]), set("kind"))];
  if (o.kind === "text") rows.push(
    P.text(t("text1"), o.text, set("text")),
    P.text(t("text2"), o.text2, set("text2")),
    P.select(t("font"), o.font, Object.entries(FONTS3D).map(([k, [name]]) => [k, name]), set("font")));
  if (o.kind === "shape") rows.push(P.select(t("shape3d"), o.shape, SHAPES.map((s) => [s, t("sh_" + s)]), set("shape")));
  if (o.kind === "model" || o.kind === "picture") {
    const want = o.kind === "model" ? "model" : "image";
    const list = Object.values(project.media).filter((m) => m.kind === want).sort((a, b) => a.name.localeCompare(b.name));
    rows.push(P.select(t(o.kind === "model" ? "model3d" : "picture3d"), o.media, [["", "—"], ...list.map((m) => [m.id, m.name])], set("media")));
    if (o.kind === "model") rows.push(P.buttons(h("button", { class: "small", onclick: () => ec.onImport3d?.(c.id) }, t("importModel") + "…")));
    rows.push(P.toggle(t(o.kind === "model" ? "ownColors" : "pictureColors"), o.own !== false, set("own")));
    if (!list.length) rows.push(h("div", { class: "hint small pad-x" }, t(o.kind === "model" ? "noModels" : "noPictures")));
    const err = geoError(o);
    if (err) rows.push(h("div", { class: "warn small pad-x" }, err === "compressed" ? t("model3dCompressed") : t("model3dError") + " " + err));
  }
  if (deep) rows.push(
    P.num(t("depth3d"), o.depth, [1, 300, 1], set("depth"), { def: 25, fmt: pct, hint: t("depth3dHint") }),
    P.num(t("bevel3d"), o.bevel ?? 30, [0, 100, 1], set("bevel"), { def: 30, fmt: pct, hint: t("bevel3dHint") }));
  box.append(P.section("o3obj", t("object3d"), { fx: false }, ...rows));

  // where it is (keyframes)
  box.append(P.section("o3pos", t("transform3d"), {
    onReset: () => {
      const f = ec.store.findClip(c.id); if (!f) return;
      f.clip.o3 = { ...(f.clip.o3 || {}), px: 50, py: 50, pz: 0, rx: 0, ry: 0, rz: 0, scale: 100, spin: 0 };
      if (f.clip.keys) { for (const k of POS_KEYS) delete f.clip.keys[k]; if (!Object.keys(f.clip.keys).length) delete f.clip.keys; }
    },
  },
  P.keyed(t("positionX"), ctx, "o3x", [-100, 200, 0.1], { def: 50, fmt: pct }),
  P.keyed(t("positionY"), ctx, "o3y", [-100, 200, 0.1], { def: 50, fmt: pct }),
  P.keyed(t("positionZ"), ctx, "o3z", [-300, 5.5, 0.05], { def: 0, hint: t("positionZHint") }),
  P.keyed(t("rotX"), ctx, "o3rx", [-3600, 3600, 0.5], { def: 0, fmt: deg }),
  P.keyed(t("rotY"), ctx, "o3ry", [-3600, 3600, 0.5], { def: 0, fmt: deg }),
  P.keyed(t("rotZ"), ctx, "o3rz", [-3600, 3600, 0.5], { def: 0, fmt: deg }),
  P.keyed(t("scale"), ctx, "o3s", [1, 3000, 0.5], { def: 100, fmt: pct }),
  P.num(t("spin3d"), o.spin, [-1080, 1080, 1], set("spin"), { def: 0, fmt: (v) => v + "°/s", hint: t("spin3dHint") }),
  P.keyed(t("opacity"), ctx, "opacity", [0, 100, 1], { def: 100, fmt: pct })));

  // how it looks
  const look = MATERIALS[o.mat] ? o.mat : "custom";
  box.append(P.section("o3mat", t("material3d"), { fx: false },
    P.select(t("look3d"), look, [...Object.keys(MATERIALS).map((k) => [k, t("mt_" + k)]), ["custom", t("mt_custom")]],
      upd((cl, v) => { cl.o3 = MATERIALS[v] ? { ...(cl.o3 || {}), mat: v, ...MATERIALS[v] } : { ...(cl.o3 || {}), mat: "custom" }; })),
    P.color(t("colour"), o.color, setMat("color")),
    deep ? P.toggle(t("sideOwn"), !!o.side, upd((cl, v) => { cl.o3 = { ...(cl.o3 || {}), side: v ? cl.o3?.side || shade(o.color) : "" }; })) : null,
    deep && o.side ? P.color(t("sideColour"), o.side, set("side")) : null,
    P.num(t("metal3d"), o.metal, [0, 100, 1], setMat("metal"), { def: 100, fmt: pct, slider: true }),
    P.num(t("rough3d"), o.rough, [0, 100, 1], setMat("rough"), { def: 22, fmt: pct, slider: true }),
    (o.kind === "model" || o.kind === "picture") && o.own !== false ? h("div", { class: "hint small pad-x" }, t("ownColorsHint")) : null));

  box.append(P.section("o3light", t("light3d"), { fx: false },
    P.num(t("lightAngle"), o.az, [-180, 180, 1], set("az"), { def: -35, fmt: deg, slider: true }),
    P.num(t("lightHeight"), o.el, [2, 90, 1], set("el"), { def: 40, fmt: deg, slider: true }),
    P.num(t("lightPower"), o.power, [0, 400, 1], set("power"), { def: 100, fmt: pct, slider: true }),
    P.color(t("lightColour"), o.lightColor, set("lightColor")),
    P.num(t("fillLight"), o.fill, [0, 200, 1], set("fill"), { def: 60, fmt: pct, slider: true, hint: t("fillLightHint") })));

  box.append(P.section("o3cam", t("camera3d"), { fx: false },
    P.num(t("lens3d"), o.lens, [10, 200, 1], set("lens"), { def: 50, fmt: (v) => v + " mm", hint: t("lens3dHint") }),
    P.num(t("tilt3d"), o.tilt, [-60, 80, 0.5], set("tilt"), { def: 0, fmt: deg, hint: t("tilt3dHint") })));

  box.append(P.section("o3shadow", t("shadow3d"), { fx: false, on: !!o.shadow, onToggle: set("shadow") },
    h("div", { class: "hint small pad-x" }, t("shadow3dHint")),
    P.num(t("darkness"), o.dark, [0, 100, 1], set("dark"), { def: 55, fmt: pct, slider: true }),
    P.num(t("softness"), o.soft, [0, 100, 1], set("soft"), { def: 40, fmt: pct, slider: true }),
    P.num(t("floorGap"), o.gap, [-100, 300, 1], set("gap"), { def: 0, fmt: pct, hint: t("floorGapHint") })));

  box.append(P.section("o3anim", t("anim3d"), { fx: false },
    P.select(t("animIn"), o.animIn, ANIMS.map((a) => [a, t("an_" + a)]), set("animIn")),
    P.select(t("animOut"), o.animOut, ANIMS.map((a) => [a, t("an_" + a)]), set("animOut")),
    P.num(t("animLength"), o.animDur, [0.1, 5, 0.05], set("animDur"), { def: 0.8, fmt: (v) => v + " s" }),
    P.num(t("lengthSeconds"), Math.round(c.dur * 10) / 10, [0.2, 600, 0.1], upd((cl, v) => { cl.dur = v; }), { fmt: (v) => v + " s" })));
}

// a darker version of a colour (the sides of 3D text when they get their own colour)
function shade(hex) {
  const n = parseInt(String(hex || "#888888").slice(1, 7), 16) || 0;
  return "#" + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * 0.6).toString(16).padStart(2, "0")).join("");
}

// ---------- the handles on the Program monitor ----------
const SVG = "http://www.w3.org/2000/svg";
const s = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };

export class Obj3dOverlay {
  constructor(store, { viewer, layout }) {
    this.store = store; this.viewer = viewer; this.layout = layout;
    this.svg = s("svg", { class: "trk-ov o3-ov" });
    viewer.wrap.append(this.svg);
    for (const ev of ["select", "change", "load"]) store.on(ev, () => this.draw());
    viewer.onDraw(() => { if (!this.dragging) this.draw(); });
    layout.onPage(() => this.draw());
    window.addEventListener("resize", () => this.draw());
  }

  clip() {
    const sel = this.store.selected();
    if (sel.length !== 1 || sel[0].clip.type !== "3d") return null;
    const c = sel[0].clip, tl = this.viewer.t;
    return tl >= c.start - 1e-6 && tl < c.start + c.dur ? c : null;
  }

  draw() {
    const svg = this.svg, p = this.store.project, c = p && this.layout.page === "edit" ? this.clip() : null;
    svg.replaceChildren();
    if (!c) { svg.style.display = "none"; return; }
    const W = p.settings.width, H = p.settings.height;
    svg.style.display = "";
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const px = W / Math.max(1, this.viewer.wrap.clientWidth);
    const at = place3dAt(c, this.viewer.t);
    const x = (at.px / 100) * W, y = (at.py / 100) * H, col = "#ffd34d";
    const ring = s("circle", { cx: x, cy: y, r: 46 * px, fill: "none", stroke: col, "stroke-width": 6 * px, "stroke-opacity": 0.55, class: "trk-move", style: "cursor: grab" });
    const ringLine = s("circle", { cx: x, cy: y, r: 46 * px, fill: "none", stroke: col, "stroke-width": 1.5 * px, "stroke-dasharray": `${6 * px} ${5 * px}`, "pointer-events": "none" });
    const grip = s("circle", { cx: x, cy: y, r: 13 * px, fill: "rgba(255,211,77,.22)", stroke: col, "stroke-width": 1.5 * px, class: "trk-move", style: "cursor: move" });
    const cross = s("path", { d: `M${x - 7 * px} ${y}h${14 * px}M${x} ${y - 7 * px}v${14 * px}`, stroke: col, "stroke-width": 1.5 * px, "pointer-events": "none" });
    const tip1 = s("title"); tip1.textContent = t("move3dHelp"); grip.append(tip1);
    const tip2 = s("title"); tip2.textContent = t("turn3dHelp"); ring.append(tip2);
    svg.append(ring, ringLine, grip, cross);
    this.drag(grip, c.id, "move");
    this.drag(ring, c.id, "turn");
  }

  drag(el, id, what) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const p = this.store.project, W = p.settings.width, H = p.settings.height, fps = this.store.fps;
      const f0 = this.store.findClip(id); if (!f0) return;
      const tl = Math.max(f0.clip.start, Math.min(f0.clip.start + f0.clip.dur - 1 / fps, this.viewer.t));
      const start = place3dAt(f0.clip, tl);
      const pt = (ev) => { const q = this.svg.createSVGPoint(); q.x = ev.clientX; q.y = ev.clientY; return q.matrixTransform(this.svg.getScreenCTM().inverse()); };
      const p0 = pt(e), snap = this.store.beginEdit();
      this.dragging = true;
      const round = (v, k = 10) => Math.round(v * k) / k;
      const mv = (ev) => {
        const q = pt(ev), dx = q.x - p0.x, dy = q.y - p0.y;
        this.store.change(() => {
          const f = this.store.findClip(id); if (!f) return;
          if (what === "move") {
            setValue(f.clip, "o3x", tl, round(start.px + (dx / W) * 100), fps);
            setValue(f.clip, "o3y", tl, round(start.py + (dy / H) * 100), fps);
          } else {
            // about 0.7 degrees for each pixel on the screen, whatever the monitor's size
            const k = 0.7 * Math.abs(this.svg.getScreenCTM()?.a || 1);
            setValue(f.clip, "o3ry", tl, round(start.ry + dx * k, 2), fps);
            setValue(f.clip, "o3rx", tl, round(start.rx + dy * k, 2), fps);
          }
        }, { undo: false });
        this.drawLive(id, tl);
      };
      const up = () => {
        window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up);
        this.dragging = false;
        this.store.endEdit(snap, what === "move" ? t("move3dHelp") : t("turn3dHelp"));
        this.draw();
      };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    });
  }

  // while dragging only the handles move (the picture is drawn by the viewer)
  drawLive(id, tl) {
    const f = this.store.findClip(id); if (!f) return;
    const p = this.store.project, at = place3dAt(f.clip, tl);
    const x = (at.px / 100) * p.settings.width, y = (at.py / 100) * p.settings.height;
    for (const el of this.svg.querySelectorAll("circle")) { el.setAttribute("cx", x); el.setAttribute("cy", y); }
    const px = p.settings.width / Math.max(1, this.viewer.wrap.clientWidth);
    this.svg.querySelector("path")?.setAttribute("d", `M${x - 7 * px} ${y}h${14 * px}M${x} ${y - 7 * px}v${14 * px}`);
  }
}

export const hasPosKeys = (c) => POS_KEYS.some((k) => keysOf(c, k));
