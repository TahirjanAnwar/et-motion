// The Tracker panel (like After Effects' tracker): put a box on something in a video clip, track it
// forwards or backwards, then make another clip or a title follow it.
//
// clip.track = {mode: "pos" | "prs", boxes: [{x, y, w, h, sw, sh}], res: {frame: [[x, y, conf], ...]}}
//   boxes: the track points (centre, feature box, search box) in source pixels; res: the tracked
//   centres per source frame (frame = round(source time × the file's fps)), one entry per point.
// The boxes are drawn on the Program monitor while this panel is shown (an SVG over the picture, in
// sequence pixels).
import { h, toast } from "./dialogs.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { post, waitJob } from "./api.js";
import { isVideoKind, fitOf } from "./edit.js";
import { motionAt, srcTimeOf, tlTimeOf, setKey } from "./keyframes.js";

const PUSH_ZOOM = 0.07;
const SVG = "http://www.w3.org/2000/svg";
const s = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const COLORS = ["#f5c518", "#2db7ff"];

// Drops points that a straight line between their neighbours already gives (within tol).
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const u = (pts[i][0] - pts[a][0]) / (pts[b][0] - pts[a][0] || 1);
      const d = Math.abs(pts[i][1] - (pts[a][1] + u * (pts[b][1] - pts[a][1])));
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Source pixels ↔ sequence pixels of clip c at timeline time tl (fill / fit, push-in and Motion;
// Stabilize is left out). {k: sequence pixels per source pixel, to(x, y), from(X, Y)}
export function sourceMapper(project, c, track, m, tl) {
  const ps = project.settings, W = ps.width, H = ps.height;
  const mw = m.width || W, mh = m.height || H;
  const k0 = fitOf(c, track) === "fit" ? Math.min(W / mw, H / mh) : Math.max(W / mw, H / mh);
  const z = c.push ? 1 + PUSH_ZOOM * Math.min(1, Math.max(0, (tl - c.start) / c.dur)) : 1;
  const mo = motionAt(c, tl), sc = mo.scale / 100, r = (mo.rot * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
  const k = k0 * z;
  return {
    k: k * sc,
    to: (x, y) => { const fx = (x - mw / 2) * k * sc, fy = (y - mh / 2) * k * sc; return [W / 2 + mo.x + cs * fx - sn * fy, H / 2 + mo.y + sn * fx + cs * fy]; },
    from: (X, Y) => { const dx = X - W / 2 - mo.x, dy = Y - H / 2 - mo.y; const fx = cs * dx + sn * dy, fy = -sn * dx + cs * dy; return [fx / (k * sc) + mw / 2, fy / (k * sc) + mh / 2]; },
  };
}

export class Tracker {
  constructor(el, store, { viewer, layout }) {
    this.el = el; this.store = store; this.viewer = viewer; this.layout = layout;
    this.run = null;                        // {job, dir, p}
    this.svg = s("svg", { class: "trk-ov" });
    viewer.wrap.append(this.svg);
    store.on("select", () => this.refresh());
    store.on("change", () => this.refresh());
    store.on("load", () => this.refresh());
    viewer.onTime(() => this.draw());
    layout.onTab(() => this.refresh());
    window.addEventListener("resize", () => this.draw());
    this.refresh();
  }

  get shown() { return this.layout.isShown("tracker"); }

  // The selected video clip: {clip, track, media}, or null.
  target() {
    const sel = this.store.selected();
    if (sel.length !== 1) return null;
    const { clip, track } = sel[0];
    const m = this.store.project?.media[clip.media];
    return isVideoKind(track.kind) && m?.kind === "video" ? { clip, track, media: m } : null;
  }

  refresh() { this.render(); this.draw(); }

  // ---------- source pixels ↔ sequence pixels ----------
  mapper(c, track, m, tl) { return sourceMapper(this.store.project, c, track, m, tl); }

  frameOf(m, st) { return Math.round(st * (m.fps || 25)); }

  // The track points at the playhead: the tracked place when there is one, else the box as set.
  pointsNow(c, m) {
    const tr = c.track;
    if (!tr) return [];
    const f = this.frameOf(m, srcTimeOf(c, this.viewer.t));
    const at = tr.res?.[f];
    return tr.boxes.map((b, i) => (at?.[i] ? { ...b, x: at[i][0], y: at[i][1], conf: at[i][2] } : b));
  }

  newTrack(c, m, mode = "pos") {
    const w = m.width || 1920, hh = m.height || 1080, bw = Math.round(hh * 0.06);
    const box = (x, y) => ({ x, y, w: bw, h: bw, sw: bw * 3, sh: bw * 3 });
    return { mode, boxes: mode === "prs" ? [box(w * 0.4, hh / 2), box(w * 0.6, hh / 2)] : [box(w / 2, hh / 2)], res: {} };
  }

  // ---------- the panel ----------
  render() {
    const el = this.el;
    if (this.editing) return;
    el.replaceChildren();
    const sel = this.target();
    el.append(h("div", { class: "pnl-title" }, t("tracker")));
    if (!sel) { el.append(h("p", { class: "hint pad-x" }, t("trackPick"))); return; }
    const { clip: c, media: m } = sel;
    const tr = c.track;
    el.append(h("div", { class: "trk-clip pad-x" }, h("span", { html: icon("track", 14) }), h("b", {}, m.name)));
    if (!tr) {
      el.append(h("p", { class: "hint pad-x" }, t("trackIntro")),
        h("div", { class: "prop-btns" },
          h("button", { class: "primary", onclick: () => this.start("pos") }, t("trackPos")),
          h("button", { onclick: () => this.start("prs") }, t("trackPRS"))));
      return;
    }
    const n = Object.keys(tr.res || {}).length;
    const mode = h("select", {},
      h("option", { value: "pos", selected: tr.mode === "pos" }, t("trackPos")),
      h("option", { value: "prs", selected: tr.mode === "prs" }, t("trackPRS")));
    mode.onchange = () => this.start(mode.value);
    const run = this.run && this.run.clip === c.id ? this.run : null;
    const btn = (ic, title, dir, one) => h("button", { class: "icon-btn", title, disabled: !!run, onclick: () => this.track(dir, one) }, h("span", { html: icon(ic, 16) }));
    el.append(
      h("div", { class: "prop pad-x" }, h("span"), h("span", { class: "name" }, t("trackType")), h("span", { class: "ctl" }, mode)),
      h("div", { class: "trk-btns" },
        btn("stepBack", t("trackBack1"), -1, true), btn("play", t("trackBack"), -1, false),
        btn("play", t("trackFwd"), 1, false), btn("stepFwd", t("trackFwd1"), 1, true),
        run ? h("button", { class: "small", onclick: () => post(`/api/jobs/${run.job}/cancel`).catch(() => {}) }, t("stop")) : null),
      h("div", { class: "hint small pad-x trk-status" }, run ? t("tracking", { p: Math.round(run.p * 100) }) : n ? t("trackedFrames", { n }) : t("trackHow")));
    // the box on top is flipped in RTL by the buttons' icons: the backward ones point left
    el.querySelectorAll(".trk-btns .icon-btn")[1]?.classList.add("flip");
    // apply
    const targets = this.targets(c);
    const pick = h("select", {}, ...targets.map((x, i) => h("option", { value: i }, x.label)));
    const apply = h("button", { class: "primary", disabled: !n || !targets.length, onclick: () => this.apply(c.id, targets[Number(pick.value)]) }, t("trackApply"));
    el.append(
      h("div", { class: "fx-sep" }),
      h("div", { class: "prop pad-x" }, h("span"), h("span", { class: "name" }, t("trackTarget")),
        h("span", { class: "ctl" }, targets.length ? pick : h("span", { class: "dim small" }, t("trackNoTarget")))),
      h("div", { class: "prop-btns" }, apply,
        h("button", { onclick: () => this.store.change(() => { const f = this.store.findClip(c.id); if (f) f.clip.track = { ...f.clip.track, res: {} }; }, { label: t("trackClear") }) }, t("trackClear")),
        h("button", { onclick: () => this.store.change(() => { const f = this.store.findClip(c.id); if (f) delete f.clip.track; }, { label: t("trackRemove") }) }, t("trackRemove"))),
      h("p", { class: "hint small pad-x" }, t("trackApplyHint")));
  }

  start(mode) {
    const sel = this.target();
    if (!sel) return;
    this.store.change(() => { const f = this.store.findClip(sel.clip.id); if (f) f.clip.track = this.newTrack(f.clip, sel.media, mode); }, { label: t("tracker") });
  }

  // Clips and titles that can follow: on other tracks, at the same time as the tracked clip.
  targets(c) {
    const p = this.store.project, out = [];
    const own = this.store.findClip(c.id)?.track;
    for (const tr of p.tracks) {
      if (tr === own) continue;
      for (const x of tr.clips) {
        if (x.start >= c.start + c.dur - 1e-6 || x.start + x.dur <= c.start + 1e-6) continue;
        if (tr.kind === "overlay" && x.type === "title") out.push({ id: x.id, kind: "title", label: `${t("title")}: ${x.text1 || x.style}` });
        else if (isVideoKind(tr.kind)) out.push({ id: x.id, kind: "clip", label: `${tr.name || tr.id}: ${p.media[x.media]?.name || x.type || x.id}` });
      }
    }
    return out;
  }

  // ---------- tracking ----------
  async track(dir, one) {
    const sel = this.target();
    if (!sel || this.run) return;
    const { clip: c, media: m } = sel;
    const fps = m.fps || 25;
    const st = Math.round(srcTimeOf(c, this.viewer.t) * fps) / fps;
    const end = dir > 0 ? Math.min(m.duration, (c.in || 0) + c.dur * (c.speed || 1) - 0.5 / fps) : Math.max(0, c.in || 0);
    const to = one ? st + dir / fps : end;
    if ((to - st) * dir <= 0.25 / fps) { toast(t("trackEnd"), "info"); return; }
    const pts = this.pointsNow(c, m).map(({ x, y, w, h: hh, sw, sh }) => ({ x, y, w, h: hh, sw, sh }));
    this.viewer.pause();
    try {
      const r = await post(`/api/projects/${this.store.project.id}/track`, { media: m.id, points: pts, from: st, to });
      this.run = { clip: c.id, job: r.job, p: 0 };
      this.render();
      const res = await waitJob(r.job, (j) => { if (this.run) { this.run.p = j.progress || 0; const s0 = this.el.querySelector(".trk-status"); if (s0) s0.textContent = t("tracking", { p: Math.round(this.run.p * 100) }); } });
      this.run = null;
      let last = null;
      this.store.change(() => {
        const f = this.store.findClip(c.id);
        if (!f?.clip.track) return;
        const out = { ...(f.clip.track.res || {}) };
        res.t.forEach((tm, i) => {
          if (!res.pts.every((p) => p[i])) return;
          out[Math.round(tm * fps)] = res.pts.map((p) => p[i]);
          last = tm;
        });
        f.clip.track = { ...f.clip.track, res: out };
      }, { label: t("tracker") });
      if (last !== null) this.viewer.seek(Math.round(tlTimeOf(c, last) * this.store.fps) / this.store.fps);
      if (res.pts.some((p) => p.length < res.t.length)) toast(t("trackLost"), "info", 6000);
    } catch (e) {
      this.run = null;
      this.render();
      if (!e.cancelled) toast(t("tracker") + ": " + e.message, "error", 7000);
    }
  }

  // ---------- apply ----------
  // Makes `target` follow the track from now on: it keeps where it is now relative to the tracked spot.
  apply(clipId, target) {
    const f = this.store.findClip(clipId);
    if (!f || !target) return;
    const c = f.clip, m = this.store.project.media[c.media], fps = m.fps || 25, sfps = this.store.fps;
    const frames = Object.keys(c.track.res).map(Number).sort((a, b) => a - b);
    // the tracked spots in sequence pixels, at timeline times
    const seq = frames.map((fr) => {
      const tl = tlTimeOf(c, fr / fps);
      const mp = this.mapper(c, f.track, m, tl);
      return { tl, p: c.track.res[fr].map(([x, y]) => mp.to(x, y)) };
    }).filter((x) => x.tl >= c.start - 1e-6 && x.tl <= c.start + c.dur + 1e-6);
    if (!seq.length) return;
    // the reference moment: the playhead when it is on a tracked frame, else the first tracked frame
    const now = seq.reduce((a, b) => (Math.abs(b.tl - this.viewer.t) < Math.abs(a.tl - this.viewer.t) ? b : a));
    const prs = c.track.mode === "prs" && now.p.length > 1;
    const ang = (p) => Math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0]);
    const dist = (p) => Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]);
    const ps = this.store.project.settings;
    this.store.change(() => {
      const g = this.store.findClip(target.id);
      if (!g) return;
      const x = g.clip;
      const inside = seq.filter((q) => q.tl >= x.start - 1e-6 && q.tl < x.start + x.dur);
      if (!inside.length) return;
      if (target.kind === "title") {
        // titles: a path of positions (% of the picture) over the title's own time
        const x0 = ((x.x ?? 50) / 100) * ps.width, y0 = ((x.y ?? 50) / 100) * ps.height;
        const ox = x0 - now.p[0][0], oy = y0 - now.p[0][1];
        x.path = inside.map((q) => [Math.round((q.tl - x.start) * 1e4) / 1e4, Math.round(((q.p[0][0] + ox) / ps.width) * 1e5) / 1e3, Math.round(((q.p[0][1] + oy) / ps.height) * 1e5) / 1e3]);
        return;
      }
      const m0 = motionAt(x, now.tl);
      const ox = m0.x - (now.p[0][0] - ps.width / 2), oy = m0.y - (now.p[0][1] - ps.height / 2);
      const put = (prop, list, tol) => {
        if (x.keys?.[prop]) delete x.keys[prop];
        for (const [tl, v] of simplify(list, tol)) setKey(x, prop, tl, Math.round(v * 1000) / 1000, sfps);
      };
      put("x", inside.map((q) => [q.tl, q.p[0][0] - ps.width / 2 + ox]), 0.25);
      put("y", inside.map((q) => [q.tl, q.p[0][1] - ps.height / 2 + oy]), 0.25);
      if (prs) {
        const a0 = ang(now.p), d0 = dist(now.p) || 1;
        put("scale", inside.map((q) => [q.tl, (m0.scale * dist(q.p)) / d0]), 0.05);
        put("rot", inside.map((q) => [q.tl, m0.rot + ((ang(q.p) - a0) * 180) / Math.PI]), 0.05);
      }
    }, { label: t("trackApply") });
    toast(t("trackApplied"), "info");
  }

  // ---------- the boxes on the Program monitor ----------
  draw() {
    const svg = this.svg;
    svg.replaceChildren();
    const sel = this.shown && this.target();
    const c = sel?.clip;
    const tl = this.viewer.t;
    if (!sel || !c.track || tl < c.start || tl >= c.start + c.dur) { svg.style.display = "none"; return; }
    const ps = this.store.project.settings;
    svg.style.display = "";
    svg.setAttribute("viewBox", `0 0 ${ps.width} ${ps.height}`);
    const m = sel.media, mp = this.mapper(c, sel.track, m, tl);
    const px = ps.width / Math.max(1, this.viewer.wrap.clientWidth);     // one screen pixel in sequence pixels
    const fps = m.fps || 25;
    // the path of each point (tracked frames near the playhead)
    const f0 = this.frameOf(m, srcTimeOf(c, tl));
    const res = c.track.res || {};
    c.track.boxes.forEach((_, i) => {
      const pts = [];
      for (let fr = f0 - 60; fr <= f0 + 60; fr++) if (res[fr]?.[i]) { const q = this.mapper(c, sel.track, m, tlTimeOf(c, fr / fps)).to(res[fr][i][0], res[fr][i][1]); pts.push(q.map((v) => v.toFixed(1)).join(",")); }
      if (pts.length > 1) svg.append(s("polyline", { points: pts.join(" "), fill: "none", stroke: COLORS[i], "stroke-width": 1.5 * px, opacity: 0.7 }));
    });
    this.pointsNow(c, m).forEach((b, i) => {
      const [cx, cy] = mp.to(b.x, b.y);
      const k = mp.k;
      const g = s("g", { class: "trk-pt" });
      const col = COLORS[i];
      const rect = (w, hh, dash) => s("rect", { x: cx - (w * k) / 2, y: cy - (hh * k) / 2, width: w * k, height: hh * k, fill: "none", stroke: col, "stroke-width": 1.5 * px, ...(dash ? { "stroke-dasharray": `${6 * px} ${4 * px}` } : {}) });
      const search = rect(b.sw, b.sh, true), feat = rect(b.w, b.h, false);
      const hit = s("rect", { x: cx - (b.w * k) / 2, y: cy - (b.h * k) / 2, width: b.w * k, height: b.h * k, fill: "transparent", class: "trk-move" });
      const cross = s("path", { d: `M${cx - 6 * px},${cy}H${cx + 6 * px}M${cx},${cy - 6 * px}V${cy + 6 * px}`, stroke: col, "stroke-width": 1.5 * px });
      const hs = 7 * px;
      const fh = s("rect", { x: cx + (b.w * k) / 2 - hs / 2, y: cy + (b.h * k) / 2 - hs / 2, width: hs, height: hs, fill: col, class: "trk-size" });
      const sh = s("rect", { x: cx + (b.sw * k) / 2 - hs / 2, y: cy + (b.sh * k) / 2 - hs / 2, width: hs, height: hs, fill: "none", stroke: col, "stroke-width": 1.5 * px, class: "trk-size" });
      const label = s("text", { x: cx - (b.sw * k) / 2, y: cy - (b.sh * k) / 2 - 5 * px, fill: col, "font-size": 12 * px }); label.textContent = String(i + 1);
      g.append(search, feat, cross, hit, fh, sh, label);
      svg.append(g);
      this.dragger(hit, c.id, i, "move", mp);
      this.dragger(fh, c.id, i, "feat", mp);
      this.dragger(sh, c.id, i, "search", mp);
    });
  }

  // Dragging a box: move it (the inside), or size the feature or the search box (their corners).
  dragger(el, clipId, i, what, mp) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      this.viewer.pause();
      const svg = this.svg, ctm = () => svg.getScreenCTM().inverse();
      const toSeq = (ev) => { const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const q = pt.matrixTransform(ctm()); return [q.x, q.y]; };
      const f = this.store.findClip(clipId), m = this.store.project.media[f.clip.media];
      const start = this.pointsNow(f.clip, m)[i];
      const [sx, sy] = mp.from(...toSeq(e));
      const snap = this.store.beginEdit();
      this.editing = true;
      const mv = (ev) => {
        const [x, y] = mp.from(...toSeq(ev));
        this.store.change(() => {
          const g = this.store.findClip(clipId);
          if (!g?.clip.track) return;
          const tr = g.clip.track, b = { ...start };
          delete b.conf;
          if (what === "move") { b.x = start.x + x - sx; b.y = start.y + y - sy; }
          else if (what === "feat") { b.w = Math.max(8, 2 * Math.abs(x - start.x)); b.h = Math.max(8, 2 * Math.abs(y - start.y)); b.sw = Math.max(b.sw, b.w + 8); b.sh = Math.max(b.sh, b.h + 8); }
          else { b.sw = Math.max(b.w + 8, 2 * Math.abs(x - start.x)); b.sh = Math.max(b.h + 8, 2 * Math.abs(y - start.y)); }
          const boxes = tr.boxes.map((o, j) => (j === i ? { x: b.x, y: b.y, w: b.w, h: b.h, sw: b.sw, sh: b.sh } : o));
          // a moved box starts the track again from here: this frame keeps the new place
          const res = { ...(tr.res || {}) };
          if (what === "move") {
            const fr = this.frameOf(m, srcTimeOf(g.clip, this.viewer.t));
            if (res[fr]) res[fr] = res[fr].map((p, j) => (j === i ? [Math.round(b.x * 100) / 100, Math.round(b.y * 100) / 100, 1] : p));
          }
          g.clip.track = { ...tr, boxes, res };
        }, { undo: false });
        this.draw();
      };
      const up = () => {
        el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", up);
        this.editing = false;
        this.store.endEdit(snap, t("tracker"));
        this.refresh();
      };
      el.addEventListener("pointermove", mv); el.addEventListener("pointerup", up);
    });
  }
}
