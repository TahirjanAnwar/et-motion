// Shapes on the Program monitor: the Rectangle and Ellipse tools (drag a box), the Pen tool (click
// points; click the first point again or press Enter to finish, Esc stops, Backspace takes the last
// point back), and handles on the selected shape to move, size and turn it (keyframes when the clip
// has them). Effect Controls sections for a shape clip are here too.
import { t } from "./i18n.js";
import { h } from "./dialogs.js";
import { setValue, keysOf } from "./keyframes.js";
import { shOf, shapeBox, SHAPE_KINDS, SH_DEFAULT } from "./shapes.js";

const SVG = "http://www.w3.org/2000/svg";
const s = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const COL = "#4da3ff";
const DRAW_TOOLS = new Set(["rect", "ellipse", "pen"]);
const POS_KEYS = ["shx", "shy", "shw", "shh", "shr"];
const r2 = (v) => Math.round(v * 100) / 100;

export class ShapeOverlay {
  // add(kind, sh) makes the clip; getTool / setTool reach the tool rail
  constructor(store, { viewer, layout, getTool, setTool, add }) {
    Object.assign(this, { store, viewer, layout, getTool, setTool, add });
    this.svg = s("svg", { class: "trk-ov sh-ov" });
    viewer.wrap.append(this.svg);
    this.pen = null;          // points of a pen path being drawn (picture pixels)
    for (const ev of ["select", "change", "load"]) store.on(ev, () => this.draw());
    viewer.onDraw(() => { if (!this.dragging) this.draw(); });
    layout.onPage(() => this.draw());
    window.addEventListener("resize", () => this.draw());
  }

  size() { const p = this.store.project; return { W: p.settings.width, H: p.settings.height }; }
  pt(ev) { const q = this.svg.createSVGPoint(); q.x = ev.clientX; q.y = ev.clientY; return q.matrixTransform(this.svg.getScreenCTM().inverse()); }
  px() { return this.size().W / Math.max(1, this.viewer.wrap.clientWidth); }

  clip() {
    const sel = this.store.selected();
    if (sel.length !== 1 || sel[0].clip.type !== "shape" || sel[0].track.lock) return null;
    const c = sel[0].clip, tl = this.viewer.t;
    return tl >= c.start - 1e-4 && tl < c.start + c.dur - 1e-4 ? c : null;
  }

  // the tool changed (from app.js)
  toolChanged() { if (!DRAW_TOOLS.has(this.getTool())) this.pen = null; this.draw(); }

  // Esc: stops a pen path; true when there was one
  cancel() { if (!this.pen) return false; this.pen = null; this.draw(); return true; }

  keys(e) {
    if (!this.pen) return false;
    if (e.key === "Enter") { this.finishPen(this.pen.length >= 3); return true; }
    if (e.key === "Backspace" || e.key === "Delete") { this.pen.pop(); if (!this.pen.length) this.pen = null; this.draw(); return true; }
    return false;
  }

  draw() {
    const svg = this.svg, p = this.store.project;
    svg.replaceChildren();
    if (!p || this.layout.page !== "edit") { svg.style.display = "none"; return; }
    const { W, H } = this.size();
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.style.display = "";
    const tool = this.getTool(), c0 = DRAW_TOOLS.has(tool) ? null : this.clip();
    if (!DRAW_TOOLS.has(tool) && !c0) { svg.classList.remove("drawing"); return; }    // nothing to draw (px() asks for a layout)
    const px = this.px();
    if (DRAW_TOOLS.has(tool)) {
      // the whole picture catches the pointer: drag a box, or click pen points
      const catcher = s("rect", { x: -W, y: -H, width: W * 3, height: H * 3, fill: "transparent", class: "sh-catch" });
      svg.append(catcher);
      catcher.addEventListener("pointerdown", (e) => this.downDraw(e, tool));
      if (this.pen?.length) this.drawPen(px);
      svg.classList.add("drawing");
      return;
    }
    svg.classList.remove("drawing");
    const c = this.clip();
    if (c) this.drawHandles(c, px);
  }

  // ---------- making shapes ----------
  downDraw(e, tool) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const { W, H } = this.size();
    const p0 = this.pt(e);
    if (tool === "pen") {
      const px = this.px();
      if (this.pen?.length >= 3 && Math.hypot(p0.x - this.pen[0][0], p0.y - this.pen[0][1]) < 10 * px) { this.finishPen(true); return; }
      (this.pen ||= []).push([p0.x, p0.y]);
      this.draw();
      return;
    }
    const box = s(tool === "ellipse" ? "ellipse" : "rect", { fill: "rgba(77,163,255,.12)", stroke: COL, "stroke-width": 1.5 * this.px(), "pointer-events": "none" });
    this.svg.append(box);
    let last = null;
    const geo = (ev) => {
      const q = this.pt(ev);
      let dx = q.x - p0.x, dy = q.y - p0.y;
      if (ev.shiftKey) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
      return ev.altKey ? { x: p0.x - dx, y: p0.y - dy, w: dx * 2, h: dy * 2 } : { x: p0.x, y: p0.y, w: dx, h: dy };
    };
    const mv = (ev) => {
      const g = geo(ev); last = g;
      const x = Math.min(g.x, g.x + g.w), y = Math.min(g.y, g.y + g.h), w = Math.abs(g.w), hh = Math.abs(g.h);
      if (tool === "ellipse") { box.setAttribute("cx", x + w / 2); box.setAttribute("cy", y + hh / 2); box.setAttribute("rx", w / 2); box.setAttribute("ry", hh / 2); }
      else { box.setAttribute("x", x); box.setAttribute("y", y); box.setAttribute("width", w); box.setAttribute("height", hh); }
    };
    const up = () => {
      window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up);
      let g = last;
      // a click without a drag: a box of a fair size around the click
      if (!g || (Math.abs(g.w) < 6 * this.px() && Math.abs(g.h) < 6 * this.px())) g = { x: p0.x - H * 0.15, y: p0.y - H * 0.15, w: H * 0.3, h: H * 0.3 };
      const x = Math.min(g.x, g.x + g.w), y = Math.min(g.y, g.y + g.h), w = Math.abs(g.w), hh = Math.abs(g.h);
      this.add(tool, { kind: tool, cx: r2(((x + w / 2) / W) * 100), cy: r2(((y + hh / 2) / H) * 100), w: r2((w / W) * 100), h: r2((hh / H) * 100) });
      this.setTool("select");
    };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
  }

  drawPen(px) {
    const pts = this.pen;
    const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join("");
    this.svg.append(s("path", { d, fill: "none", stroke: COL, "stroke-width": 2 * px, "pointer-events": "none" }));
    pts.forEach(([x, y], i) => this.svg.append(s(i ? "rect" : "circle", i
      ? { x: x - 4 * px, y: y - 4 * px, width: 8 * px, height: 8 * px, fill: "#fff", stroke: COL, "stroke-width": 1.5 * px, "pointer-events": "none" }
      : { cx: x, cy: y, r: (pts.length >= 3 ? 8 : 5) * px, fill: pts.length >= 3 ? "rgba(77,163,255,.35)" : "#fff", stroke: COL, "stroke-width": 1.5 * px, "pointer-events": "none" })));
  }

  finishPen(closed) {
    const pts = this.pen;
    this.pen = null;
    if (!pts || pts.length < 2) { this.draw(); return; }
    const { W, H } = this.size();
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const w = Math.max(1, x1 - x0), hh = Math.max(1, y1 - y0), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const rel = pts.map(([x, y]) => [Math.round(((x - cx) / w) * 1e4) / 1e4, Math.round(((y - cy) / hh) * 1e4) / 1e4]);
    this.add("path", { kind: "path", pts: rel, closed, fillOn: closed, strokeOn: !closed, cx: r2((cx / W) * 100), cy: r2((cy / H) * 100), w: r2((w / W) * 100), h: r2((hh / H) * 100) });
    this.setTool("select");
  }

  // ---------- changing the selected shape ----------
  drawHandles(c, px) {
    const { W, H } = this.size();
    const tl = this.viewer.t;
    const b = shapeBox(c, tl, W, H);
    const g = s("g", { transform: `translate(${b.x} ${b.y}) rotate(${b.rot})` });
    const sw = 1.5 * px, hs = 9 * px;
    const frame = s("rect", { x: -b.w / 2, y: -b.h / 2, width: b.w, height: b.h, fill: "transparent", stroke: COL, "stroke-width": sw, class: "trk-move", style: "cursor: move" });
    g.append(frame);
    this.dragOn(frame, c.id, { what: "move" });
    // the turn handle above the top edge
    const ry = -b.h / 2 - 34 * px;
    g.append(s("line", { x1: 0, y1: -b.h / 2, x2: 0, y2: ry, stroke: COL, "stroke-width": sw, "pointer-events": "none" }));
    const rot = s("circle", { cx: 0, cy: ry, r: 6 * px, fill: "#fff", stroke: COL, "stroke-width": sw, class: "trk-move", style: "cursor: grab" });
    const tip = s("title"); tip.textContent = t("shapeTurn"); rot.append(tip);
    g.append(rot);
    this.dragOn(rot, c.id, { what: "turn" });
    for (const hx of [-1, 0, 1]) for (const hy of [-1, 0, 1]) {
      if (!hx && !hy) continue;
      const cur = hx && hy ? (hx === hy ? "nwse-resize" : "nesw-resize") : hx ? "ew-resize" : "ns-resize";
      const hd = s("rect", { x: (hx * b.w) / 2 - hs / 2, y: (hy * b.h) / 2 - hs / 2, width: hs, height: hs, fill: "#fff", stroke: COL, "stroke-width": sw, class: "trk-move", style: `cursor: ${cur}` });
      g.append(hd);
      this.dragOn(hd, c.id, { what: "size", hx, hy });
    }
    // pen points can be moved one by one
    const sh = shOf(c);
    if (sh.kind === "path" && sh.pts) sh.pts.forEach(([u, v], i) => {
      const dot = s("circle", { cx: u * b.w, cy: v * b.h, r: 4.5 * px, fill: COL, stroke: "#fff", "stroke-width": sw, class: "trk-move", style: "cursor: crosshair" });
      g.append(dot);
      this.dragOn(dot, c.id, { what: "point", i });
    });
    this.svg.append(g);
  }

  dragOn(el, id, how) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const { W, H } = this.size(), fps = this.store.fps;
      const f0 = this.store.findClip(id); if (!f0) return;
      const tl = Math.max(f0.clip.start, Math.min(f0.clip.start + f0.clip.dur - 1 / fps, this.viewer.t));
      const b0 = shapeBox(f0.clip, tl, W, H), pts0 = shOf(f0.clip).pts;
      const p0 = this.pt(e), snap = this.store.beginEdit();
      const rad = (b0.rot * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
      const toLocal = (x, y) => [(x - b0.x) * cos + (y - b0.y) * sin, -(x - b0.x) * sin + (y - b0.y) * cos];
      this.dragging = true;
      const mv = (ev) => {
        const q = this.pt(ev);
        this.store.change(() => {
          const f = this.store.findClip(id); if (!f) return;
          const cl = f.clip;
          const put = (k, v) => setValue(cl, k, tl, r2(v), fps);
          if (how.what === "move") {
            put("shx", ((b0.x + q.x - p0.x) / W) * 100);
            put("shy", ((b0.y + q.y - p0.y) / H) * 100);
          } else if (how.what === "turn") {
            let a = (Math.atan2(q.y - b0.y, q.x - b0.x) * 180) / Math.PI + 90;
            if (ev.shiftKey) a = Math.round(a / 15) * 15;
            // keep counting whole turns from where it was
            const base = b0.rot - (((b0.rot % 360) + 360) % 360);
            let v = base + ((a % 360) + 360) % 360;
            if (v - b0.rot > 180) v -= 360; else if (b0.rot - v > 180) v += 360;
            put("shr", v);
          } else if (how.what === "size") {
            const [mx, my] = toLocal(q.x, q.y);
            let w = b0.w, hh = b0.h, ox = 0, oy = 0;
            if (how.hx) { const fixed = -how.hx * b0.w / 2; w = Math.max(2, Math.abs(mx - fixed)); ox = (how.hx * w) / 2 + fixed; }
            if (how.hy) { const fixed = -how.hy * b0.h / 2; hh = Math.max(2, Math.abs(my - fixed)); oy = (how.hy * hh) / 2 + fixed; }
            if (ev.shiftKey && how.hx && how.hy) {
              // keep the shape's proportions
              const k = Math.max(w / b0.w, hh / b0.h);
              w = b0.w * k; hh = b0.h * k;
              ox = (how.hx * w) / 2 - (how.hx * b0.w) / 2; oy = (how.hy * hh) / 2 - (how.hy * b0.h) / 2;
            }
            if (ev.altKey) { ox = 0; oy = 0; if (how.hx) w = Math.max(2, Math.abs(mx) * 2); if (how.hy) hh = Math.max(2, Math.abs(my) * 2); }
            put("shx", ((b0.x + ox * cos - oy * sin) / W) * 100);
            put("shy", ((b0.y + ox * sin + oy * cos) / H) * 100);
            put("shw", (w / W) * 100);
            put("shh", (hh / H) * 100);
          } else if (how.what === "point" && pts0) {
            const [mx, my] = toLocal(q.x, q.y);
            const pts = pts0.map((x) => x.slice());
            pts[how.i] = [Math.round((mx / b0.w) * 1e4) / 1e4, Math.round((my / b0.h) * 1e4) / 1e4];
            cl.sh = { ...(cl.sh || {}), pts };
          }
        }, { undo: false });
        this.draw();
      };
      const up = () => {
        window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up);
        this.dragging = false;
        this.store.endEdit(snap, t("shapeChange"));
        this.draw();
      };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    });
  }
}

export const hasShapeKeys = (c) => POS_KEYS.some((k) => keysOf(c, k));

// Effect Controls: the shape's look, and its place / size / turn (with keyframes).
export function sectionsShape(ec, P, c, ctx, upd, box) {
  const o = shOf(c);
  const set = (k) => upd((cl, v) => { cl.sh = { ...(cl.sh || {}), [k]: v }; });
  const pct = (v) => v + "%", deg = (v) => v + "°", pxs = (v) => v + " px";
  box.append(ec.laneHead(c));
  const kinds = SHAPE_KINDS.filter((k) => k !== "path" || o.pts);
  const look = [
    P.select(t("shapeKind"), o.kind, kinds.map((k) => [k, t("shk_" + k)]), set("kind")),
    o.kind === "polygon" ? P.num(t("shapeSides"), o.sides, [3, 64, 1], set("sides"), { def: 6 }) : null,
    o.kind === "rect" ? P.num(t("cornerRadius"), o.radius, [0, 1000, 1], set("radius"), { def: 0, fmt: pxs }) : null,
    o.kind === "path" ? P.toggle(t("shapeClosed"), o.closed !== false, set("closed")) : null,
    P.toggle(t("fill"), o.fillOn, set("fillOn")),
    o.fillOn ? P.color(t("colour"), o.fill, set("fill")) : null,
    o.fillOn ? P.toggle(t("gradient"), o.grad, set("grad")) : null,
    o.fillOn && o.grad ? P.color(t("colour2"), o.fill2, set("fill2")) : null,
    o.fillOn && o.grad ? P.num(t("gradAngle"), o.gradAngle, [-180, 360, 1], set("gradAngle"), { def: 90, fmt: deg, slider: true }) : null,
    P.toggle(t("stroke"), o.strokeOn, set("strokeOn")),
    o.strokeOn ? P.color(t("strokeColour"), o.stroke, set("stroke")) : null,
    o.strokeOn ? P.num(t("strokeWidth"), o.strokeW, [0.5, 200, 0.5], set("strokeW"), { def: 6, fmt: pxs }) : null,
    P.toggle(t("shadow"), o.shadow, set("shadow")),
    o.shadow ? P.color(t("shadowColour"), o.shColor, set("shColor")) : null,
    o.shadow ? P.num(t("opacity"), o.shOpacity, [0, 100, 1], set("shOpacity"), { def: 60, fmt: pct, slider: true }) : null,
    o.shadow ? P.num(t("shadowSoft"), o.shBlur, [0, 300, 1], set("shBlur"), { def: 24, fmt: pxs, slider: true }) : null,
    o.shadow ? P.num(t("shadowDistance"), o.shDist, [0, 300, 1], set("shDist"), { def: 10, fmt: pxs, slider: true }) : null,
    o.shadow ? P.num(t("shadowAngle"), o.shAngle, [-180, 360, 1], set("shAngle"), { def: 135, fmt: deg, slider: true }) : null,
  ];
  box.append(P.section("shlook", t("shapeSec"), { fx: false }, ...look));
  box.append(P.section("shpos", t("transform"), {
    onReset: () => {
      const f = ec.store.findClip(c.id); if (!f) return;
      f.clip.sh = { ...(f.clip.sh || {}), cx: 50, cy: 50, rot: 0 };
      if (f.clip.keys) { for (const k of ["shx", "shy", "shr"]) delete f.clip.keys[k]; if (!Object.keys(f.clip.keys).length) delete f.clip.keys; }
    },
  },
  P.keyed(t("positionX"), ctx, "shx", [-100, 200, 0.1], { def: SH_DEFAULT.cx, fmt: pct }),
  P.keyed(t("positionY"), ctx, "shy", [-100, 200, 0.1], { def: SH_DEFAULT.cy, fmt: pct }),
  P.keyed(t("width"), ctx, "shw", [0.1, 1000, 0.1], { def: SH_DEFAULT.w, fmt: pct }),
  P.keyed(t("height"), ctx, "shh", [0.1, 1000, 0.1], { def: SH_DEFAULT.h, fmt: pct }),
  P.keyed(t("rotation"), ctx, "shr", [-3600, 3600, 0.5], { def: 0, fmt: deg }),
  P.keyed(t("opacity"), ctx, "opacity", [0, 100, 1], { def: 100, fmt: pct })));
  box.append(h("div", { class: "hint small pad-x" }, t("shapeHint")));
}
