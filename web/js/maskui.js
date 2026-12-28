// Opacity masks in the page (masks.js holds the maths): the mask rows under Opacity in Effect Controls
// (create an ellipse, a 4-point rectangle or a pen mask; Mask Path, Feather, Opacity, Expansion with
// keyframes; Inverted) and the mask on the Program monitor: drag its points, its bezier handles, or
// inside it to move it all (Alt-click a point: corner / smooth), and the pen: click points (drag for a
// curve), click the first point or press Enter to close it, Backspace takes a point back, Esc stops.
import { t } from "./i18n.js";
import { h } from "./dialogs.js";
import { setValue, motionAt } from "./keyframes.js";
import { newMask, fixPts, maskAt, maskProps } from "./masks.js";

const SVG = "http://www.w3.org/2000/svg";
const s = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const COL = "#f5c518";                       // masks are yellow on the monitor (shapes are blue)

// Which mask is being changed (its clip and id), and a pen mask being drawn ({clipId, pts}).
export const maskState = {
  clipId: null, maskId: null, pen: null, fns: new Set(),
  set(clipId, maskId) { this.clipId = clipId; this.maskId = maskId; this.tell(); },
  on(fn) { this.fns.add(fn); },
  tell() { for (const fn of this.fns) fn(); },
};

// A new mask on clip id (ellipse / rect in the middle; pen: from points), made the active one.
export function addMask(store, id, kind, pts = null) {
  const { width: W, height: H } = store.project.settings;
  const m = newMask(kind, W, H, pts);
  store.change(() => { const f = store.findClip(id); if (f) f.clip.masks = [...(f.clip.masks || []), m]; }, { label: t("maskAdd") });
  maskState.set(id, m.id);
}
export function removeMask(store, id, maskId) {
  store.change(() => {
    const f = store.findClip(id); if (!f) return;
    const c = f.clip;
    c.masks = (c.masks || []).filter((m) => m.id !== maskId);
    if (!c.masks.length) delete c.masks;
    if (c.keys) { for (const p of maskProps(maskId)) delete c.keys[p]; if (!Object.keys(c.keys).length) delete c.keys; }
  }, { label: t("maskDelete") });
  if (maskState.maskId === maskId) maskState.set(null, null);
}

// Effect Controls: the mask buttons and one group of rows per mask (inside the Opacity section).
export function maskRows(P, ctx, c, store) {
  const go = (kind) => (e) => {
    e.stopPropagation();
    if (kind === "pen") { maskState.pen = { clipId: c.id, pts: [] }; maskState.set(c.id, null); return; }
    addMask(store, c.id, kind);
  };
  const btn = (kind, ico, tip) => h("button", { class: "icon-btn mask-new" + (kind === "pen" && maskState.pen?.clipId === c.id ? " on" : ""), title: tip, onclick: go(kind) }, ico);
  const out = [h("div", { class: "prop mask-tools" }, h("span"), h("span", { class: "name" }, t("masks")),
    h("span", { class: "ctl" }, btn("ellipse", "◯", t("maskEllipse")), btn("rect", "▭", t("maskRect")), btn("pen", "✒", t("maskPen"))))];
  (c.masks || []).forEach((m, i) => {
    const active = maskState.clipId === c.id && maskState.maskId === m.id;
    const pick = () => maskState.set(c.id, active ? null : m.id);
    const head = h("div", { class: "prop mask-head" + (active ? " active" : "") + (m.off ? " off" : ""), "data-mask": m.id, title: t("maskPick"), onclick: pick },
      h("span", { class: "chev" }, active ? "▾" : "▸"), h("span", { class: "name" }, `${t("mask")} (${i + 1})`),
      h("span", { class: "ctl" },
        h("label", { class: "ec-check", onclick: (e) => e.stopPropagation() },
          (() => {
            const cb = h("input", { type: "checkbox", checked: !!m.inv });
            cb.onchange = () => store.change(() => { const f = store.findClip(c.id); if (f) f.clip.masks = f.clip.masks.map((x) => (x.id === m.id ? { ...x, inv: cb.checked } : x)); }, { label: t("maskInverted") });
            return cb;
          })(),
          h("span", {}, t("maskInverted"))),
        h("button", { class: "icon-btn", title: t("maskDelete"), onclick: (e) => { e.stopPropagation(); removeMask(store, c.id, m.id); } }, "✕")));
    out.push(head,
      P.keyed(t("maskPath"), ctx, `mask:${m.id}:path`, [0, 1, 1], { noValue: true, hint: t("maskPathHint") }),
      P.keyed(t("maskFeather"), ctx, `mask:${m.id}:feather`, [0, 2000, 0.5], { def: 10 }),
      P.keyed(t("maskOpacity"), ctx, `mask:${m.id}:opacity`, [0, 100, 1], { def: 100, fmt: (v) => v + " %" }),
      P.keyed(t("maskExpansion"), ctx, `mask:${m.id}:exp`, [-2000, 2000, 0.5], { def: 0 }));
  });
  return out;
}

// The clip's frame (parts of it, before Motion) ↔ the monitor (picture pixels), through its Motion.
export function motionMap(c, tl, W, H) {
  const m = c.off?.motion ? { x: 0, y: 0, scale: 100, rot: 0, sx: 100, ax: 0, ay: 0 } : motionAt(c, tl);
  const a = W / H, sc = Math.max(0.001, (m.scale ?? 100) / 100), sxr = m.scale ? (m.sx ?? m.scale) / m.scale : 1;
  const r = ((m.rot || 0) * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
  const px = (m.x || 0) / H, py = (m.y || 0) / H, ax = (m.ax || 0) / H, ay = (m.ay || 0) / H;
  return {
    fwd: (fx, fy) => {
      const vx = ((fx - 0.5) * a - ax) * sc * sxr, vy = (fy - 0.5 - ay) * sc;
      return [(cs * vx - sn * vy + px) * H + W / 2, (sn * vx + cs * vy + py) * H + H / 2];
    },
    back: (x, y) => {
      const qx = (x - W / 2) / H - px, qy = (y - H / 2) / H - py;
      const vx = cs * qx + sn * qy, vy = -sn * qx + cs * qy;
      return [(vx / (sc * sxr) + ax) / a + 0.5, vy / sc + ay + 0.5];
    },
  };
}

export class MaskOverlay {
  constructor(store, { viewer, layout }) {
    Object.assign(this, { store, viewer, layout });
    this.svg = s("svg", { class: "trk-ov mask-ov" });
    viewer.wrap.append(this.svg);
    for (const ev of ["select", "change", "load"]) store.on(ev, () => { this.check(); this.draw(); });
    viewer.onDraw(() => { if (!this.dragging) this.draw(); });
    layout.onPage(() => this.draw());
    maskState.on(() => this.draw());
    window.addEventListener("resize", () => this.draw());
  }

  size() { const p = this.store.project; return { W: p.settings.width, H: p.settings.height }; }
  pt(ev) { const q = this.svg.createSVGPoint(); q.x = ev.clientX; q.y = ev.clientY; return q.matrixTransform(this.svg.getScreenCTM().inverse()); }
  px() { return this.size().W / Math.max(1, this.viewer.wrap.clientWidth); }
  // the active mask's clip when it is selected and under the playhead
  clip(id = maskState.clipId) {
    if (!id) return null;
    const sel = this.store.selected();
    if (sel.length !== 1 || sel[0].clip.id !== id || sel[0].track.lock) return null;
    const c = sel[0].clip, tl = this.viewer.t;
    return tl >= c.start - 1e-4 && tl < c.start + c.dur - 1e-4 ? c : null;
  }
  // another clip selected: no active mask, no pen
  check() {
    const sel = this.store.selected(), id = sel.length === 1 ? sel[0].clip.id : null;
    if (maskState.clipId && maskState.clipId !== id) { maskState.pen = null; maskState.clipId = null; maskState.maskId = null; }
    if (maskState.maskId && !this.store.findClip(maskState.clipId)?.clip.masks?.some((m) => m.id === maskState.maskId)) maskState.maskId = null;
  }
  tl(c) { const fps = this.store.fps; return Math.max(c.start, Math.min(c.start + c.dur - 1 / fps, this.viewer.t)); }

  // Esc: stops the pen; true when it was drawing
  cancel() { if (!maskState.pen) return false; maskState.pen = null; maskState.tell(); return true; }
  keys(e) {
    const pen = maskState.pen;
    if (!pen) return false;
    if (e.key === "Enter") { this.finishPen(); return true; }
    if (e.key === "Backspace" || e.key === "Delete") { pen.pts.pop(); this.draw(); return true; }
    return false;
  }

  draw() {
    const svg = this.svg;
    svg.replaceChildren();
    const p = this.store.project;
    if (!p || this.layout.page !== "edit") { svg.style.display = "none"; return; }
    const { W, H } = this.size();
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.style.display = "";
    const pen = maskState.pen, pc = pen && this.clip(pen.clipId);
    svg.classList.toggle("drawing", !!pc);
    if (!pc && !maskState.maskId) return;
    const px = this.px();
    if (pc) { this.drawPen(pc, px); return; }
    const c = this.clip();
    const m0 = c && (c.masks || []).find((m) => m.id === maskState.maskId);
    if (m0) this.drawMask(c, m0, px);
  }

  pathD(pts, map) {
    const P = (x, y) => map.fwd(x, y).map((v) => v.toFixed(2)).join(" ");
    let d = "M" + P(pts[0][0], pts[0][1]);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      d += ` C${P(a[0] + a[4], a[1] + a[5])} ${P(b[0] + b[2], b[1] + b[3])} ${P(b[0], b[1])}`;
    }
    return d + "Z";
  }

  drawMask(c, m0, px) {
    const { W, H } = this.size(), tl = this.tl(c), map = motionMap(c, tl, W, H);
    const pts = maskAt(c, m0, tl).pts;
    const sw = 1.5 * px;
    const body = s("path", { d: this.pathD(pts, map), fill: "rgba(245,197,24,.06)", stroke: COL, "stroke-width": sw, class: "trk-move", style: "cursor: move" });
    const tip = s("title"); tip.textContent = t("maskMoveHint"); body.append(tip);
    this.svg.append(body);
    this.dragOn(body, c.id, m0.id, { what: "all" });
    pts.forEach((p, i) => {
      const [x, y] = map.fwd(p[0], p[1]);
      for (const [k, hx, hy] of [["in", p[2], p[3]], ["out", p[4], p[5]]]) {
        if (!hx && !hy) continue;
        const [qx, qy] = map.fwd(p[0] + hx, p[1] + hy);
        this.svg.append(s("line", { x1: x, y1: y, x2: qx, y2: qy, stroke: COL, "stroke-width": sw, "pointer-events": "none" }));
        const dot = s("circle", { cx: qx, cy: qy, r: 4 * px, fill: COL, stroke: "#000", "stroke-width": sw * 0.6, class: "trk-move", style: "cursor: crosshair" });
        this.svg.append(dot);
        this.dragOn(dot, c.id, m0.id, { what: k, i });
      }
      const hs = 8 * px;
      const v = s("rect", { x: x - hs / 2, y: y - hs / 2, width: hs, height: hs, fill: "#fff", stroke: COL, "stroke-width": sw, class: "trk-move", style: "cursor: crosshair" });
      this.svg.append(v);
      this.dragOn(v, c.id, m0.id, { what: "point", i });
    });
  }

  dragOn(el, id, maskId, how) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const f0 = this.store.findClip(id); if (!f0) return;
      const { W, H } = this.size(), fps = this.store.fps, tl = this.tl(f0.clip), map = motionMap(f0.clip, tl, W, H);
      const m0 = (f0.clip.masks || []).find((m) => m.id === maskId); if (!m0) return;
      const pts0 = maskAt(f0.clip, m0, tl).pts.map((p) => p.slice());
      const prop = `mask:${maskId}:path`;
      const put = (pts) => this.store.change(() => { const f = this.store.findClip(id); if (f) setValue(f.clip, prop, tl, fixPts(pts), fps); }, { undo: false });
      // Alt-click on a point: a corner becomes smooth, a smooth point a corner
      if (how.what === "point" && e.altKey) {
        const pts = pts0.map((p) => p.slice()), p = pts[how.i], n = pts.length;
        if (p[2] || p[3] || p[4] || p[5]) { p[2] = p[3] = p[4] = p[5] = 0; }
        else {
          const a = pts[(how.i - 1 + n) % n], b = pts[(how.i + 1) % n];
          const dx = (b[0] - a[0]) / 6, dy = (b[1] - a[1]) / 6;
          p[2] = -dx; p[3] = -dy; p[4] = dx; p[5] = dy;
        }
        const snap = this.store.beginEdit(); put(pts); this.store.endEdit(snap, t("maskChange")); this.draw();
        return;
      }
      const q0 = this.pt(e), [f0x, f0y] = map.back(q0.x, q0.y);
      const snap = this.store.beginEdit();
      this.dragging = true;
      const mv = (ev) => {
        const q = this.pt(ev), [fx, fy] = map.back(q.x, q.y), dx = fx - f0x, dy = fy - f0y;
        const pts = pts0.map((p) => p.slice());
        if (how.what === "all") for (const p of pts) { p[0] += dx; p[1] += dy; }
        else if (how.what === "point") { pts[how.i][0] += dx; pts[how.i][1] += dy; }
        else {
          // a handle: the other one turns with it (Alt: only this one)
          const p = pts[how.i], ox = fx - p[0], oy = fy - p[1];
          if (how.what === "in") { p[2] = ox; p[3] = oy; if (!ev.altKey) { const l = Math.hypot(p[4], p[5]) || Math.hypot(ox, oy), k = l / (Math.hypot(ox, oy) || 1); p[4] = -ox * k; p[5] = -oy * k; } }
          else { p[4] = ox; p[5] = oy; if (!ev.altKey) { const l = Math.hypot(p[2], p[3]) || Math.hypot(ox, oy), k = l / (Math.hypot(ox, oy) || 1); p[2] = -ox * k; p[3] = -oy * k; } }
        }
        put(pts);
        this.draw();
      };
      const up = () => {
        window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up);
        this.dragging = false;
        this.store.endEdit(snap, t("maskChange"));
        this.draw();
      };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    });
  }

  // ---------- the pen ----------
  drawPen(c, px) {
    const { W, H } = this.size(), map = motionMap(c, this.tl(c), W, H), pen = maskState.pen;
    const catcher = s("rect", { x: -W, y: -H, width: W * 3, height: H * 3, fill: "transparent", class: "sh-catch" });
    this.svg.append(catcher);
    catcher.addEventListener("pointerdown", (e) => this.downPen(e, c));
    const pts = pen.pts, sw = 1.5 * px;
    if (pts.length > 1) {
      let d = "M" + map.fwd(pts[0][0], pts[0][1]).join(" ");
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        d += ` C${map.fwd(a[0] + a[4], a[1] + a[5]).join(" ")} ${map.fwd(b[0] + b[2], b[1] + b[3]).join(" ")} ${map.fwd(b[0], b[1]).join(" ")}`;
      }
      this.svg.append(s("path", { d, fill: "none", stroke: COL, "stroke-width": 2 * px, "pointer-events": "none" }));
    }
    pts.forEach((p, i) => {
      const [x, y] = map.fwd(p[0], p[1]);
      this.svg.append(i ? s("rect", { x: x - 4 * px, y: y - 4 * px, width: 8 * px, height: 8 * px, fill: "#fff", stroke: COL, "stroke-width": sw, "pointer-events": "none" })
        : s("circle", { cx: x, cy: y, r: (pts.length >= 3 ? 8 : 5) * px, fill: pts.length >= 3 ? "rgba(245,197,24,.35)" : "#fff", stroke: COL, "stroke-width": sw, "pointer-events": "none" }));
    });
  }

  downPen(e, c) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const { W, H } = this.size(), map = motionMap(c, this.tl(c), W, H), pen = maskState.pen;
    const q0 = this.pt(e), px = this.px();
    if (pen.pts.length >= 3) {
      const [x, y] = map.fwd(pen.pts[0][0], pen.pts[0][1]);
      if (Math.hypot(q0.x - x, q0.y - y) < 10 * px) { this.finishPen(); return; }
    }
    const [fx, fy] = map.back(q0.x, q0.y);
    const p = [fx, fy, 0, 0, 0, 0];
    pen.pts.push(p);
    this.draw();
    // dragging makes the point smooth: its handles follow the pointer
    const mv = (ev) => {
      const q = this.pt(ev);
      if (Math.hypot(q.x - q0.x, q.y - q0.y) < 4 * px) return;
      const [gx, gy] = map.back(q.x, q.y);
      p[4] = gx - fx; p[5] = gy - fy; p[2] = -p[4]; p[3] = -p[5];
      this.draw();
    };
    const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
  }

  finishPen() {
    const pen = maskState.pen;
    maskState.pen = null;
    if (pen && pen.pts.length >= 3) addMask(this.store, pen.clipId, "pen", pen.pts);
    else maskState.tell();
  }
}

