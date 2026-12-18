// The cinema bars on the Program monitor: while the Sequence settings are shown (nothing selected, Edit
// page), the bars' inner edges can be dragged (their size) and the middle handle moves the opening.
import { t } from "./i18n.js";
import { barsBox, BARS_DEFAULT } from "./fx.js";

const SVG = "http://www.w3.org/2000/svg";
const s = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };

export class BarsOverlay {
  constructor(store, { viewer, layout }) {
    this.store = store; this.viewer = viewer; this.layout = layout;
    this.svg = s("svg", { class: "trk-ov bars-ov" });
    viewer.wrap.append(this.svg);
    for (const ev of ["select", "change", "load"]) store.on(ev, () => this.draw());
    layout.onTab(() => this.draw());
    layout.onPage(() => this.draw());
    window.addEventListener("resize", () => this.draw());
  }

  draw() {
    const svg = this.svg, p = this.store.project;
    svg.replaceChildren();
    const show = p && this.layout.page === "edit" && this.layout.isShown("ec") && !this.store.selected().length && !this.store.selectedTransition() && p.settings.bars?.on;
    if (!show) { svg.style.display = "none"; return; }
    const W = p.settings.width, H = p.settings.height, b = barsBox(p.settings.bars, W, H) || { top: 0, bot: 0 };
    svg.style.display = "";
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const px = W / Math.max(1, this.viewer.wrap.clientWidth);
    const col = "#ffd34d";
    const edge = (y, what) => {
      svg.append(s("line", { x1: 0, y1: y, x2: W, y2: y, stroke: col, "stroke-width": 1.5 * px, "stroke-dasharray": `${8 * px} ${6 * px}` }));
      const hit = s("rect", { x: 0, y: y - 7 * px, width: W, height: 14 * px, fill: "transparent", class: "trk-move", style: "cursor: ns-resize" });
      const knob = s("rect", { x: W / 2 - 22 * px, y: y - 4 * px, width: 44 * px, height: 8 * px, rx: 4 * px, fill: col, class: "trk-move", style: "cursor: ns-resize" });
      svg.append(hit, knob);
      for (const el of [hit, knob]) this.drag(el, what);
    };
    edge(b.top, "top");
    edge(H - b.bot, "bot");
    // the middle: moves the opening up or down
    const mid = (b.top + H - b.bot) / 2;
    const grip = s("circle", { cx: W / 2, cy: mid, r: 9 * px, fill: "rgba(0,0,0,.35)", stroke: col, "stroke-width": 1.5 * px, class: "trk-move", style: "cursor: move" });
    const title = s("title"); title.textContent = t("barsHelp"); grip.append(title);
    svg.append(grip);
    this.drag(grip, "move");
  }

  drag(el, what) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const p = this.store.project, W = p.settings.width, H = p.settings.height;
      const b0 = barsBox(p.settings.bars, W, H) || { top: 0, bot: 0 };
      const at = (ev) => { const pt = this.svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; return pt.matrixTransform(this.svg.getScreenCTM().inverse()).y; };
      const y0 = at(e), snap = this.store.beginEdit();
      const mv = (ev) => {
        const y = at(ev);
        let top = b0.top, bot = b0.bot;
        if (what === "top") top = Math.max(0, Math.min(H / 2 - 1, y));
        else if (what === "bot") bot = Math.max(0, Math.min(H / 2 - 1, H - y));
        else { const d = Math.max(-b0.top, Math.min(b0.bot, y - y0)); top = b0.top + d; bot = b0.bot - d; }
        // one size for both bars and a move of the opening (y: + is up)
        const pct = Math.round((((top + bot) / 2) / H) * 1000) / 10, yy = Math.round((((bot - top) / 2) / H) * 1000) / 10;
        this.store.change((pp) => { pp.settings.bars = { ...BARS_DEFAULT, ...pp.settings.bars, ratio: what === "move" ? pp.settings.bars.ratio || "" : "", pct, y: yy }; }, { undo: false });
      };
      const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); this.store.endEdit(snap, t("cinemaBars")); };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    });
  }
}
