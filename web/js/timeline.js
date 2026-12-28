// The timeline, drawn on a canvas. Tracks (top to bottom): titles, light leaks, the upper video tracks,
// V1 video, A1 sound (and more audio tracks), the music. Clips can be dragged between video tracks. Track headers have lock, show/mute and solo. Tools: select, ripple, roll, rate stretch,
// razor, slip, slide, hand and type. Markers, In/Out range, transitions and drops from the Project panel.
import { cf } from "./ui.js";
import { label3d } from "./obj3d.js";
import { overwrite, sourceLimit, splitClip, newClipId } from "./store.js";
import { PALETTES, lightParams } from "./fx.js";
import { transitionWindows, edgeWindows, MARK_COLORS, isVideoKind, isSoundKind, addTrack, deleteTrack, canDeleteTrack } from "./edit.js";
import { isFxDrag, dropFx, draggedFx, needsClip } from "./fxdrag.js";
import { keyTimes, keysOf, valueAt, setKey, propDef, tlTimeOf, srcTimeOf, srcEndOf } from "./keyframes.js";
import { contextMenu } from "./dialogs.js";
import { t } from "./i18n.js";
import { familyOf, planMove, newTracksOf, applyMove } from "./clipmove.js";

// Sizes and colours as FilmCraft's timeline: header column, ruler band (the timecode and the toolbar
// are page elements over its left corner), the Mix row and the zoom scroll bar at the bottom.
const ROW_H = { caption: 30, overlay: 34, layer: 58, video: 60, audio: 56, music: 56 };
const ORDER = ["caption", "overlay", "layer", "video", "audio", "music"];
const HEAD = 204, RULER = 64, EDGE = 7, MIX = 30, SB = 18, DIV = 4;
const COL = {
  bg: "#1d1d1d", row: "#1d1d1d", head: "#1d1d1d", line: "#343434", text: "#e6e6e6", name: "#cacaca", dim: "#8a8a8a",
  video: "#1d4a64", layer: "#1d4a64", audio: "#1d4a64", music: "#355418", title: "#7d2348", light: "#8a5418", obj3d: "#1f6b62", shape: "#6b5a1f", nest: "#5e3f7e", caption: "#5b3f99", adjust: "#4d4566", sel: "#ffffff",
  wave: "#79c0f9", accent: "#2f6bdf", playhead: "#5895ec", beat: "rgba(255,255,255,.05)", bar: "rgba(255,255,255,.1)", patch: "#265bc1", ruler: "#d3d3d3",
};
const FONT = "Inter, 'Segoe UI', system-ui, sans-serif";
const DISP_KEY = "etm-tl-display";

// The Classic look (View → Timeline look): clips in deep label colours with rounded corners, a name
// strip on top with light names and the fx badge at its right (grey: nothing, yellow: motion / opacity
// changed, purple: effects, green: both), a thin level line (opacity / volume) under it, a picture at
// the head of video clips, sound clips with a light blue level per channel drawn from the bottom up and
// fade handles on top, a white outline on the selected clips, a pointed blue playhead.
const ROW_H_CLASSIC = { caption: 26, overlay: 30, layer: 48, video: 58, audio: 58, music: 50 };
const LABEL = {
  video: "#055474", still: "#4a3a8c", graphic: "#7a2a63", shape: "#6b5a1f", obj3d: "#1c6761", light: "#7d4b16",
  nest: "#3d6427", caption: "#6b5627", audio: "#055474", music: "#1f5e3c", adjust: "#4d4566",
};
const WAVE_CL = { audio: "#8ed4fa", music: "#a8e9bb" };
const CL = { bg: "#1d1d1d", lane: "#1d1d1d", line: "#2a2a2a", div: "#2f2f2f", head: "#1f1f1f", patch: "#2f6fd1", playhead: "#4a95f0", text: "#dbe8ef", band: "rgba(255,255,255,.62)", ruler: "#a8a8a8" };
const FX_BADGE = { none: "rgba(255,255,255,.3)", intr: "#e8c84a", fx: "#bda2f5", both: "#7fd36f" };
const STRIP = 16;   // the name strip of a Classic clip
// A darker shade of a #rrggbb colour (k = how much of it is left).
function shade(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.round(v * k).toString(16).padStart(2, "0");
  return "#" + f(n >> 16) + f((n >> 8) & 255) + f(n & 255);
}

const pad2 = (n) => String(n).padStart(2, "0");
// Timecode HH:MM:SS:FF (or short M:SS when frames=false, for old callers).
export function fmtTime(s, fps = 25, frames = false) {
  const neg = s < 0; s = Math.abs(s);
  if (!frames) { const m = Math.floor(s / 60), sec = Math.floor(s % 60); return `${neg ? "-" : ""}${m}:${pad2(sec)}`; }
  return fmtTC(s, fps, neg);
}
export function fmtTC(s, fps = 25, neg = false) {
  const total = Math.round(Math.abs(s) * fps);
  const f = total % fps, sec = Math.floor(total / fps);
  return `${neg ? "-" : ""}${pad2(Math.floor(sec / 3600))}:${pad2(Math.floor(sec / 60) % 60)}:${pad2(sec % 60)}:${pad2(f)}`;
}

// Pointers like the big editors': the normal arrow with a small sign of what a drag does there.
const svgCur = (body, hx = 1, hy = 1) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>${body}</svg>`)}") ${hx} ${hy}, default`;
const ARROW = "<path d='M1.5 1.5v14.5l3.6-3.4 2.4 5.6 2.3-1-2.4-5.4h5z' fill='#111' stroke='#fff' stroke-width='1.2' stroke-linejoin='round'/>";
const BADGE = (d) => `<path d='${d}' fill='#111' stroke='#fff' stroke-width='1' stroke-linejoin='round'/>`;
const CUR = {
  // the level line: up / down
  line: svgCur(ARROW + BADGE("M17.5 11.5l3 3.4h-2v4.2h2l-3 3.4-3-3.4h2v-4.2h-2z")),
  // a keyframe on it: move it
  key: svgCur(ARROW + BADGE("M17.5 11l2.3 2.4h-1.5v2.8h2.8v-1.5l2.4 2.3-2.4 2.3v-1.5h-2.8v2.8h1.5l-2.3 2.4-2.3-2.4h1.5v-2.8h-2.8v1.5l-2.4-2.3 2.4-2.3v1.5h2.8v-2.8h-1.5z")),
  // Ctrl over the line: add a keyframe
  add: svgCur(ARROW + BADGE("M16.5 12.5h2v3.5h3.5v2h-3.5v3.5h-2v-3.5h-3.5v-2h3.5z")),
  // a fade handle
  fade: svgCur(ARROW + "<rect x='13' y='13' width='9' height='9' fill='#ddd' stroke='#111' stroke-width='1'/><path d='M14 14h7v7z' fill='#555'/>"),
  // a clip edge: the red trim brackets
  trimL: svgCur("<path d='M10 4h-3.5v16h3.5' fill='none' stroke='#fff' stroke-width='3.4'/><path d='M10 4h-3.5v16h3.5' fill='none' stroke='#e03a3a' stroke-width='1.8'/><path d='M12 12h8m-2.6-2.8 2.8 2.8-2.8 2.8' fill='none' stroke='#fff' stroke-width='3'/><path d='M12 12h8m-2.6-2.8 2.8 2.8-2.8 2.8' fill='none' stroke='#e03a3a' stroke-width='1.6'/>", 7, 12),
  trimR: svgCur("<path d='M14 4h3.5v16h-3.5' fill='none' stroke='#fff' stroke-width='3.4'/><path d='M14 4h3.5v16h-3.5' fill='none' stroke='#e03a3a' stroke-width='1.8'/><path d='M12 12h-8m2.6-2.8-2.8 2.8 2.8 2.8' fill='none' stroke='#fff' stroke-width='3'/><path d='M12 12h-8m2.6-2.8-2.8 2.8 2.8 2.8' fill='none' stroke='#e03a3a' stroke-width='1.6'/>", 17, 12),
};

const TOOL_CURSOR = { select: "default", ripple: "ew-resize", roll: "col-resize", rate: "ew-resize", razor: "crosshair", slip: "ew-resize", slide: "ew-resize", hand: "grab", type: "text" };

export class Timeline {
  constructor(el, store, { onSeek, getTime }) {
    this.el = el; this.store = store; this.onSeek = onSeek; this.getTime = getTime;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "tl-canvas";
    this.canvas.tabIndex = 0;
    el.appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d");
    this.pps = 40; this.scroll = 0; this.vscroll = 0;
    this.images = new Map();
    this.drag = null; this.preview = null;
    this.tool = "select"; this.snapping = true;
    this.disp = { look: "etm", thumbs: "continuous", thumbsClassic: "head", wave: true, vnames: true, anames: true, tall: false, ...JSON.parse(localStorage.getItem(DISP_KEY) || "{}") };
    el.classList.toggle("tl-classic", this.classic);
    this.listeners = new Set();
    new ResizeObserver(() => this.resize()).observe(el);
    this.canvas.addEventListener("pointerdown", (e) => this.down(e));
    this.canvas.addEventListener("pointermove", (e) => this.move(e));
    this.canvas.addEventListener("pointerup", (e) => this.up(e));
    this.canvas.addEventListener("pointercancel", () => { this.drag = null; this.preview = null; this.layoutRows(); this.invalidate(); });
    this.canvas.addEventListener("pointerleave", () => { this.setHeadHover(null); this.setHoverX(null); });
    this.canvas.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    this.canvas.addEventListener("contextmenu", (e) => { e.preventDefault(); this.trackMenu(e); });
    this.canvas.addEventListener("dblclick", (e) => {
      const h = this.hit(e);
      if (h?.clip && h.edge && this.onEdgeOpen && isVideoKind(h.row.track.kind)) this.onEdgeOpen(h.row.track, h.edge === "l" ? h.clip.start : h.clip.start + h.clip.dur);
      else if (h?.clip) this.onOpen?.(h.clip); else if (h?.mark) this.onMarkOpen?.(h.mark);
    });
    this.canvas.addEventListener("dragover", (e) => {
      if (isFxDrag(e)) {
        // an effect needs a video clip under the mouse; a light leak, title or the like goes anywhere
        const hh = this.hit(e), onClip = hh.clip && isVideoKind(hh.row.track.kind);
        if (onClip || !needsClip(draggedFx())) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }
        const hov = onClip && needsClip(draggedFx()) ? hh.clip.id : null;
        if (hov !== this.fxHover) { this.fxHover = hov; this.invalidate(); }
        return;
      }
      if ([...e.dataTransfer.types].some((x) => x === "etm/media" || x === "etm/title")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; this.dropAt = this.hit(e); this.invalidate(); }
    });
    this.canvas.addEventListener("dragleave", () => { this.dropAt = null; this.fxHover = null; this.invalidate(); });
    this.canvas.addEventListener("drop", (e) => this.drop(e));
    store.on("change", () => { this.layoutRows(); this.invalidate(); });
    store.on("select", () => this.invalidate());
    store.on("load", () => { this.fit(); });
    this.resize();
  }

  on(fn) { this.listeners.add(fn); }

  // The look: "etm" (ET-MOTION's own) or "classic" (light label colours). Each keeps its own thumbnails.
  get classic() { return this.disp.look === "classic"; }
  thumbMode() { return this.classic ? this.disp.thumbsClassic || "head" : this.disp.thumbs; }
  setDisp(k, v) {
    this.disp[k] = v;
    localStorage.setItem(DISP_KEY, JSON.stringify(this.disp));
    this.el.classList.toggle("tl-classic", this.classic);
    this.layoutRows(); this.invalidate();
  }
  setLook(look) { this.setDisp("look", look === "classic" ? "classic" : "etm"); }
  tellHint(text) { for (const fn of this.listeners) fn(text); }

  setTool(name) {
    this.tool = name;
    this.canvas.className = "tl-canvas t-" + name;
    this.invalidate();
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(200, r.width); this.H = Math.max(80, r.height);
    this.canvas.width = Math.round(this.W * dpr); this.canvas.height = Math.round(this.H * dpr);
    this.canvas.style.width = this.W + "px"; this.canvas.style.height = this.H + "px";
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.layoutRows();
    if (this.fitted) this.fit(); else this.invalidate();
  }

  // Track names as other editors show them: V1, V2... from the bottom video track up, A1, A2... down.
  labels() {
    const tracks = this.shownTracks(), out = new Map();
    const vids = tracks.filter((t) => t.kind === "overlay" || isVideoKind(t.kind));
    const ord = ORDER.flatMap((k) => tracks.filter((t) => t.kind === k));
    let v = 1;
    for (const tr of ord.filter((t) => vids.includes(t)).reverse()) out.set(tr.id, "V" + v++);
    let a = 1;
    for (const tr of ord.filter((t) => t.kind === "audio" || t.kind === "music")) out.set(tr.id, "A" + a++);
    let c = 1;
    for (const tr of tracks.filter((t) => t.kind === "caption")) out.set(tr.id, "C" + c++);
    return out;
  }

  // The project's tracks, and while a clip is dragged above the top video track also the new ones it will
  // get ("+1" the lowest), where addTrack puts them.
  shownTracks() {
    const tracks = this.store.project.tracks, n = this.drag?.fresh || 0;
    if (!n) return tracks;
    const i = tracks.findIndex((x) => isVideoKind(x.kind));
    const fresh = Array.from({ length: n }, (_, k) => ({ id: "+" + (n - k), kind: "layer", name: "", clips: [], fresh: true }));
    return [...tracks.slice(0, i < 0 ? tracks.length : i), ...fresh, ...tracks.slice(i < 0 ? tracks.length : i)];
  }

  // The track area: from the ruler down to the Mix row.
  get top() { return RULER; }
  get bottom() { return this.H - MIX - SB; }

  layoutRows() {
    const p = this.store.project;
    this.rows = [];
    if (!p) return;
    this.names = this.labels();
    const tall = this.disp.tall ? 1.35 : 1, RH = this.classic ? ROW_H_CLASSIC : ROW_H;
    const tracks = this.shownTracks(), kinds = ORDER.flatMap((k) => tracks.filter((t) => t.kind === k));
    const total = kinds.reduce((s, t) => s + (RH[t.kind] || 40) * tall + 1, 0) + DIV;
    const room = this.bottom - this.top;
    this.contentH = total;
    this.vscroll = Math.max(0, Math.min(this.vscroll || 0, total - room));
    let y = this.top - this.vscroll, wasPic = null;
    for (const tr of kinds) {
      const pic = !isSoundKind(tr.kind);
      if (wasPic === true && !pic) { this.divY = y; y += DIV; }
      wasPic = pic;
      const h = Math.round((RH[tr.kind] || 40) * tall);
      this.rows.push({ track: tr, y, h });
      y += h + 1;
    }
  }

  x(tm) { return HEAD + (tm - this.scroll) * this.pps; }
  time(x) { return this.scroll + (x - HEAD) / this.pps; }

  fit() {
    const end = Math.max(10, this.store.end());
    this.pps = Math.max(0.5, (this.W - HEAD - 30) / end);
    this.scroll = 0;
    this.fitted = true;
    this.layoutRows();
    this.invalidate();
  }

  zoom(f, atX = null) {
    const ph = this.x(this.getTime());
    const ax = atX ?? (ph > HEAD && ph < this.W ? ph : HEAD + (this.W - HEAD) / 2);
    const at = this.time(ax);
    this.pps = Math.min(2000, Math.max(0.5, this.pps * f));
    this.fitted = false;
    this.scroll = Math.max(0, at - (ax - HEAD) / this.pps);
    this.invalidate();
  }

  follow_(time) {
    const x = this.x(time);
    if (x > this.W - 40 || x < HEAD) this.scroll = Math.max(0, time - ((this.W - HEAD) * 0.15) / this.pps);
  }

  invalidate() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  image(url) {
    let im = this.images.get(url);
    if (!im) {
      im = new Image(); im.decoding = "async"; im.src = url;
      im.onload = () => this.invalidate();
      this.images.set(url, im);
      if (this.images.size > 1500) this.images.delete(this.images.keys().next().value);
    }
    return im.complete && im.naturalWidth ? im : null;
  }

  clipView(clip) {
    const pv = this.preview;
    if (!pv) return clip;
    if (pv.id === clip.id) return { ...clip, ...(({ others, id, ...rest }) => rest)(pv) };
    if (pv.others?.[clip.id]) return { ...clip, ...pv.others[clip.id] };
    return clip;
  }

  // The clips a row shows now: during a drag the moved clips are on the track they will go to, copies
  // (ghost) beside their originals.
  rowClips(r) {
    const pv = this.preview, mv = pv?.move;
    if (!mv) return r.track.clips.map((c) => this.clipView(c));
    const out = pv.copy ? r.track.clips.slice() : r.track.clips.filter((c) => !mv.has(c.id));
    for (const m of mv.values()) if (m.to === r.track.id && !(pv.copy && m.to === m.from && m.start === m.clip.start)) out.push({ ...m.clip, start: m.start, ghost: pv.copy });
    return out;
  }

  // ---------- drawing ----------
  draw() {
    const g = this.ctx, p = this.store.project, classic = this.classic;
    g.fillStyle = classic ? CL.bg : COL.bg; g.fillRect(0, 0, this.W, this.H);
    if (!p) return;
    const fps = this.store.fps;
    const t0 = this.time(HEAD), t1 = this.time(this.W);
    const top = this.top, bot = this.bottom;
    g.save();
    g.beginPath(); g.rect(0, top, this.W, bot - top); g.clip();
    // rows: thin lines between tracks, the black divider between pictures and sound
    for (const r of this.rows) {
      if (classic) { g.fillStyle = CL.lane; g.fillRect(HEAD, r.y, this.W - HEAD, r.h); }
      g.fillStyle = classic ? CL.line : COL.line; g.fillRect(HEAD, r.y + r.h, this.W - HEAD, 1);
    }
    if (this.divY !== undefined) { g.fillStyle = classic ? CL.div : "#000"; g.fillRect(0, this.divY, this.W, DIV); }
    // In/Out range
    const io = p.io;
    if (io && io.out > io.in) { g.fillStyle = "rgba(255,255,255,.05)"; g.fillRect(this.x(io.in), top, (io.out - io.in) * this.pps, bot - top); }
    // beats (from the music)
    const beats = p.markers || [];
    if (!classic && beats.length > 1 && this.pps * (beats[1] - beats[0]) > 6) {
      beats.forEach((m, i) => { if (m < t0 || m > t1) return; g.fillStyle = i % 4 === 0 ? COL.bar : COL.beat; g.fillRect(Math.round(this.x(m)), top, 1, bot - top); });
    }
    // clips
    const copying = !!this.preview?.copy;
    for (const r of this.rows) {
      if (r.y + r.h < top || r.y > bot) continue;
      g.save();
      g.beginPath(); g.rect(HEAD, r.y, this.W - HEAD, r.h); g.clip();
      if (r.track.fresh) { g.fillStyle = "rgba(47,107,223,.14)"; g.fillRect(HEAD, r.y, this.W - HEAD, r.h); }
      for (const c of this.rowClips(r)) {
        const picked = copying ? !!c.ghost : this.store.selection.has(c.id);
        if (c.start + c.dur < t0 || c.start > t1) continue;
        if (classic) this.drawClipClassic(g, r, c, picked);
        else this.drawClip(g, r, c, picked);
        if (c.id === this.fxHover) {   // an effect is dragged over this clip
          g.save(); g.strokeStyle = "#ffd23c"; g.lineWidth = 2; g.setLineDash([]);
          const x0 = this.x(c.start), x1 = this.x(c.start + c.dur);
          g.strokeRect(x0 + 1, r.y + 2, Math.max(2, x1 - x0 - 2), r.h - 4); g.restore();
        }
      }
      if (isVideoKind(r.track.kind)) this.drawTransitions(g, r);
      if (r.track.hide || r.track.mute) { g.fillStyle = "rgba(0,0,0,.4)"; g.fillRect(HEAD, r.y, this.W - HEAD, r.h); }
      g.restore();
    }
    // drop preview
    if (this.dropAt?.row) { g.fillStyle = "rgba(47,107,223,.6)"; g.fillRect(Math.round(this.x(this.snapT(this.dropAt.t))), this.dropAt.row.y, 2, this.dropAt.row.h); }
    if (this.box) {
      const b = this.box;
      g.fillStyle = "rgba(47,107,223,.16)"; g.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
      g.strokeStyle = "#4d86f0"; g.lineWidth = 1; g.strokeRect(Math.round(b.x0) + 0.5, Math.round(b.y0) + 0.5, Math.round(b.x1 - b.x0), Math.round(b.y1 - b.y0));
    }
    this.drawHeads(g, p);
    // end of the sequence, marker lines
    const end = this.store.end();
    if (end > 0) { g.fillStyle = "rgba(255,255,255,.16)"; g.fillRect(Math.round(this.x(end)), top, 1, bot - top); }
    for (const m of p.marks || []) { if (m.t < t0 || m.t > t1) continue; g.fillStyle = (MARK_COLORS[m.color] || MARK_COLORS.green) + "55"; g.fillRect(Math.round(this.x(m.t)), top, 1, bot - top); }
    if (this.snapX !== undefined && this.drag) { g.fillStyle = "#e5c94b"; g.fillRect(Math.round(this.snapX), top, 1, bot - top); }
    if (this.razorX !== undefined && this.tool === "razor") { g.fillStyle = "#e5534b"; g.fillRect(Math.round(this.razorX), top, 1, bot - top); }
    // the trim monitor's edit point: green brackets on the side(s) it trims
    const tp = this.trimPoint, tpr = tp && this.rows.find((r) => r.track.id === tp.trackId);
    if (tpr) {
      const x = Math.round(this.x(tp.t)), y0 = tpr.y + 1, hh = tpr.h - 2;
      g.fillStyle = "#3fcf6a";
      if (tp.type !== "in") { g.fillRect(x - 3, y0, 3, hh); g.fillRect(x - 9, y0, 6, 2); g.fillRect(x - 9, y0 + hh - 2, 6, 2); }
      if (tp.type !== "out") { g.fillRect(x, y0, 3, hh); g.fillRect(x + 3, y0, 6, 2); g.fillRect(x + 3, y0 + hh - 2, 6, 2); }
    }
    g.restore();
    this.drawRuler(g, p, fps, t0, t1);
    this.drawMix(g, p);
    this.drawScrollbar(g);
    // playhead: a blue pill on the ruler and a line down to the Mix row
    const ph = this.x(this.getTime());
    if (ph >= HEAD - 1 && ph <= this.W) {
      const x = Math.round(ph);
      g.fillStyle = classic ? CL.playhead : COL.playhead;
      g.fillRect(x, RULER - 20, 1, bot - RULER + 20);
      if (classic) {             // a pointed head on the ruler
        g.beginPath(); g.moveTo(x - 6, RULER - 30); g.lineTo(x + 7, RULER - 30); g.lineTo(x + 7, RULER - 17); g.lineTo(x + 0.5, RULER - 10); g.lineTo(x - 6, RULER - 17); g.closePath(); g.fill();
      } else { rr(g, x - 6, RULER - 30, 13, 26, 4); g.fill(); }
    }
  }

  drawRuler(g, p, fps, t0, t1) {
    g.fillStyle = this.classic ? CL.head : COL.head; g.fillRect(0, 0, this.W, RULER);
    const step = [1 / fps, 2 / fps, 5 / fps, 10 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => s * this.pps >= 110) || 1200;
    const minor = step / 10;
    const base = RULER - 16;            // ticks hang from here, the render bar is under them
    g.save();
    g.beginPath(); g.rect(HEAD, 0, this.W - HEAD, RULER); g.clip();
    g.fillStyle = "#7a7a7a";
    if (minor * this.pps >= 5) for (let s = Math.floor(t0 / minor) * minor; s <= t1; s += minor) { const x = Math.round(this.x(s)); if (x >= HEAD) g.fillRect(x, base - 4, 1, 4); }
    g.font = cf(`11px ${FONT}`); g.textBaseline = "middle"; g.textAlign = "left";
    for (let s = Math.floor(t0 / step) * step; s <= t1 + step; s += step) {
      const x = Math.round(this.x(s));
      g.fillStyle = "#9a9a9a"; g.fillRect(x, base - 9, 1, 9);
      g.fillStyle = this.classic ? CL.ruler : COL.ruler; g.fillText(fmtTC(s, fps), x + 4, base - 16);
    }
    // where the mouse is over the timeline: a thin line in the ruler (the playhead stays put)
    if (this.hoverX != null && this.hoverX >= HEAD) { g.fillStyle = "rgba(215,215,215,.75)"; g.fillRect(Math.round(this.hoverX), base - 30, 1, 30); }
    // In/Out on the ruler
    const io = p.io;
    if (io && io.out > io.in) { g.fillStyle = "rgba(88,149,236,.35)"; g.fillRect(this.x(io.in), base - 30, (io.out - io.in) * this.pps, 30); }
    // render bar: green when the exact preview is up to date, else yellow
    const end = this.store.end();
    if (end > 0) {
      g.fillStyle = this.renderedRev === p.rev ? "#5ec26a" : "#fcfc52";
      g.fillRect(Math.max(HEAD, this.x(0)), base + 2, Math.max(0, this.x(end) - Math.max(HEAD, this.x(0))), 3);
    }
    // markers: FilmCraft's tags at the top
    for (const m0 of p.marks || []) {
      const m = this.markPreview?.id === m0.id ? { ...m0, t: this.markPreview.t } : m0;
      if (m.t + (m.dur || 0) < t0 || m.t > t1) continue;
      const x = this.x(m.t), col = MARK_COLORS[m.color] || MARK_COLORS.green;
      g.fillStyle = col;
      if (m.dur) { g.globalAlpha = 0.45; g.fillRect(x, 4, m.dur * this.pps, 9); g.globalAlpha = 1; }
      g.beginPath(); g.moveTo(x - 5, 2); g.lineTo(x + 5, 2); g.lineTo(x + 5, 10); g.lineTo(x, 15); g.lineTo(x - 5, 10); g.closePath(); g.fill();
    }
    g.restore();
  }

  // Track headers like FilmCraft's: source patch, lock, target (the track's name box), then the
  // switches (eye; M S for sound) over the track's name.
  drawHeads(g, p) {
    const classic = this.classic, R = classic ? 2 : 3, patch = classic ? CL.patch : COL.patch;
    g.fillStyle = classic ? CL.head : COL.head; g.fillRect(0, this.top, HEAD, this.bottom - this.top);
    for (const r of this.rows) {
      const tr = r.track, y = r.y, h = r.h;
      if (y + h < this.top || y > this.bottom) continue;
      g.fillStyle = classic ? CL.line : COL.line; g.fillRect(0, y + h, HEAD, 1);
      const name = this.names?.get(tr.id) || tr.id;
      const bh = Math.min(h - 6, classic ? 40 : 54), by = y + (h - bh) / 2;
      // source patch (V1 / A1): where the Source monitor's insert goes
      if (tr.kind === "video" || tr.id === "a1") {
        g.fillStyle = patch; rr(g, 6, by, 26, bh, R); g.fill();
        g.fillStyle = "#fff"; g.font = cf(`600 11px ${FONT}`); g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(tr.kind === "video" ? "V1" : "A1", 19, y + h / 2);
      }
      const hov = this.headHover?.id === tr.id ? this.headHover : null;
      const hoverBox = (key) => { if (hov?.key !== key) return; const b = hov.box; g.fillStyle = "rgba(255,255,255,.13)"; rr(g, b.x, b.y, b.w, b.h, 4); g.fill(); };
      hoverBox("lock");
      this.iconLock(g, 49, y + h / 2, tr.lock);
      // target: the track's name box
      g.fillStyle = tr.kind === "caption" ? "#6b4fb0" : patch; rr(g, 64, by, 26, bh, R); g.fill();
      g.fillStyle = "#fff"; g.font = cf(`600 11px ${FONT}`); g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(name, 77, y + h / 2);
      // switches and name
      const two = h >= 44;
      const iy = two ? y + h / 2 - 10 : y + h / 2;
      let ix = 108;
      if (!isSoundKind(tr.kind)) { hoverBox("hide"); this.iconEye(g, ix, iy, !tr.hide); ix += 26; }
      else {
        hoverBox("mute"); this.iconBox(g, ix, iy, "M", tr.mute, "#60b555", R);
        hoverBox("solo"); this.iconBox(g, ix + 22, iy, "S", tr.solo, "#e5c94b", R); ix += 48;
      }
      g.fillStyle = COL.name; g.font = cf(`13px ${FONT}`); g.textAlign = "left"; g.textBaseline = "middle";
      const label = this.trackName(tr);
      if (two) g.fillText(label, 100, y + h / 2 + 11, HEAD - 106);
      else g.fillText(label, ix - 4, iy, HEAD - ix);
      if (tr.vol && two) { g.textAlign = "right"; g.fillStyle = "#5c9fff"; g.font = cf(`11px ${FONT}`); g.fillText(`${tr.vol > 0 ? "+" : ""}${tr.vol} dB`, HEAD - 8, iy); }
    }
    g.fillStyle = "#000"; g.fillRect(HEAD - 1, this.top, 1, this.bottom - this.top);
  }

  trackName(tr) {
    const n = (this.names?.get(tr.id) || "").replace(/^\D+/, "");
    if (tr.name && tr.name.length > 2) return tr.name;
    if (tr.kind === "caption") return t("tCaptions");
    if (tr.id === "t1") return t("tTitles");
    if (tr.id === "fx") return t("tLights");
    if (tr.kind === "overlay") return `${t("tGraphics")} ${n}`;
    if (tr.kind === "music") return t("tMusic");
    if (isVideoKind(tr.kind)) return `${t("tVideo")} ${n}`;
    return `${t("tSound")} ${n}`;
  }

  // The Mix row: the sequence's master level (dB), dragged like a value.
  drawMix(g, p) {
    const y = this.bottom;
    g.fillStyle = this.classic ? CL.head : COL.head; g.fillRect(0, y, this.W, MIX);
    g.fillStyle = COL.line; g.fillRect(0, y, this.W, 1);
    g.font = cf(`13px ${FONT}`); g.textBaseline = "middle"; g.textAlign = "left"; g.fillStyle = COL.name;
    g.fillText(t("mix"), 62, y + MIX / 2);
    const v = p.settings.mix || 0;
    g.textAlign = "right"; g.fillStyle = "#5c9fff";
    g.fillText((v > 0 ? "+" : "") + v.toFixed(1), HEAD - 12, y + MIX / 2);
    this.mixBox = { x0: HEAD - 60, x1: HEAD - 4, y0: y, y1: y + MIX };
  }

  // The zoom scroll bar: drag the middle to scroll, a round end to zoom.
  scrollGeom() {
    const view = (this.W - HEAD) / this.pps;
    const total = Math.max(this.store.end() * 1.08, this.scroll + view, 1);
    const x0 = HEAD + 10, x1 = this.W - 26, w = x1 - x0;
    const a = x0 + (this.scroll / total) * w, b = a + Math.max(14, (view / total) * w);
    return { x0, x1, w, a, b: Math.min(x1, b), y: this.H - SB / 2, total, view };
  }
  drawScrollbar(g) {
    const s = this.scrollGeom();
    g.fillStyle = this.classic ? CL.head : COL.head; g.fillRect(0, this.H - SB, this.W, SB);
    g.fillStyle = "#4b4b4b"; rr(g, s.a, s.y - 3, s.b - s.a, 6, 3); g.fill();
    for (const x of [s.a, s.b]) {
      g.beginPath(); g.arc(x, s.y, 6, 0, Math.PI * 2); g.fillStyle = "#1d1d1d"; g.fill();
      g.lineWidth = 1.6; g.strokeStyle = "#d9d9d9"; g.stroke();
    }
    this.sb = s;
  }

  iconLock(g, x, y, onn) {
    g.strokeStyle = onn ? "#e5c94b" : "#b4b4b4"; g.lineWidth = 1.3;
    g.strokeRect(x - 4.5, y - 1, 9, 7);
    g.beginPath(); g.arc(x, y - 2, 3, Math.PI, onn ? 0 : -0.4 * Math.PI); g.stroke();
  }
  iconEye(g, x, y, visible) {
    g.strokeStyle = visible ? "#c8c8c8" : "#5f5f5f"; g.lineWidth = 1.3;
    g.beginPath(); g.ellipse(x, y, 7, 4.2, 0, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(x, y, 1.8, 0, Math.PI * 2); g.fillStyle = g.strokeStyle; g.fill();
    if (!visible) { g.beginPath(); g.moveTo(x - 7, y + 5); g.lineTo(x + 7, y - 5); g.stroke(); }
  }
  iconBox(g, x, y, letter, onn, col, R = 3) {
    g.fillStyle = onn ? col : "#2e2e2e"; rr(g, x - 9, y - 9, 18, 18, R); g.fill();
    g.fillStyle = onn ? "#111" : "#d0d0d0"; g.font = cf(`600 11px ${FONT}`); g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(letter, x, y + 0.5);
  }

  // The wrench: what the clips show, and the track height.
  displayMenu(x, y) {
    const d = this.disp, set = (k, v) => this.setDisp(k, v);
    const tk = this.classic ? "thumbsClassic" : "thumbs", th = this.thumbMode();
    contextMenu(x, y, [
      { label: t("tlLook"), disabled: true },
      ...this.lookItems("   "),
      { sep: true },
      { label: t("tdThumbs"), checked: th !== "off", onClick: () => set(tk, th === "off" ? (this.classic ? "head" : "continuous") : "off") },
      ...["head", "headtail", "continuous"].map((k) => ({ label: "   " + t("td_" + k), checked: th === k, disabled: th === "off", onClick: () => set(tk, k) })),
      { label: t("tdWave"), checked: d.wave, onClick: () => set("wave", !d.wave) },
      { label: t("tdVNames"), checked: d.vnames, onClick: () => set("vnames", !d.vnames) },
      { label: t("tdANames"), checked: d.anames, onClick: () => set("anames", !d.anames) },
      { sep: true },
      { label: t("tdExpand"), checked: d.tall, onClick: () => set("tall", true) },
      { label: t("tdMinimize"), checked: !d.tall, onClick: () => set("tall", false) },
    ]);
  }

  // The two looks, as menu items (the wrench menu and View → Timeline look).
  lookItems(indent = "") {
    return [
      { label: indent + "ET-MOTION", checked: !this.classic, onClick: () => this.setLook("etm") },
      { label: indent + t("tlLookClassic"), checked: this.classic, onClick: () => this.setLook("classic") },
    ];
  }

  // What the fx badge shows: "none", "intr" (motion, opacity, blend or keyframes changed), "fx"
  // (effects, colour, sound effects) or "both".
  fxState(c) {
    const intr = !!(c.motion || c.push || c.keys || c.stab?.on || (c.opacity !== undefined && c.opacity !== 100) || (c.blend && c.blend !== "normal"));
    const fx = !!(c.grade || c.fx?.length || c.vfx?.length || c.afx?.length);
    return intr && fx ? "both" : fx ? "fx" : intr ? "intr" : "none";
  }

  // Where a Classic sound clip's fade handles are (null when the clip is too small for them).
  fadeHandles(r, c) {
    if (!this.classic || !isSoundKind(r.track.kind)) return null;
    const x0 = this.x(c.start), x1 = this.x(c.start + c.dur), y = r.y + 2, h = r.h - 4;
    if (x1 - x0 < 40 || h < 40) return null;
    const hy = y + STRIP + 3, s = 9;
    const a = Math.min(x1 - 24, x0 + 3 + (c.fadeIn || 0) * this.pps);
    const b = Math.max(x0 + 24 - s, x1 - 3 - s - (c.fadeOut || 0) * this.pps);
    return { y: hy, s, in: a, out: b, x0, x1 };
  }

  // The level line of a Classic clip, like the big editors' rubber band: volume (dB) on sound, opacity
  // (%) on pictures. toY: value -> y; fromDy: a move of dy pixels -> change of value.
  bandGeo(r, c) {
    if (!this.classic || r.track.kind === "caption") return null;
    const y = r.y + 2, h = r.h - 4;
    if (h <= 26) return null;
    const body = y + STRIP, bodyH = h - STRIP, sound = isSoundKind(r.track.kind);
    const toY = (v) => body + Math.round((sound ? Math.min(0.96, Math.max(0.04, 0.2 - v * 0.02)) : 1 - Math.max(0, Math.min(100, v)) / 100) * (bodyH - 2));
    const fromDy = (dy) => (sound ? -dy / (bodyH - 2) / 0.02 : (-dy / (bodyH - 2)) * 100);
    return { prop: sound ? "vol" : "opacity", sound, body, toY, fromDy, range: sound ? [-60, 6] : [0, 100] };
  }

  // The level line or one of its keys under the pointer: {kind "line" | "key", i (the key), ...bandGeo}.
  bandAt(h) {
    if (!h?.clip || h.edge || h.fade || !h.row) return null;
    const bg = this.bandGeo(h.row, h.clip);
    if (!bg || h.y < bg.body - 3) return null;
    const c = h.clip, keys = keysOf(c, bg.prop) || [];
    for (let i = 0; i < keys.length; i++) {
      const kx = this.x(tlTimeOf(c, keys[i].t)), ky = bg.toY(keys[i].v);
      if (Math.abs(kx - h.x) <= 5 && Math.abs(ky - h.y) <= 5) return { ...bg, kind: "key", i };
    }
    return Math.abs(bg.toY(valueAt(c, bg.prop, h.t)) - h.y) <= 4 ? { ...bg, kind: "line" } : null;
  }

  drawClipClassic(g, r, c, sel) {
    const p = this.store.project;
    const x0 = this.x(c.start), x1 = this.x(c.start + c.dur);
    const y = r.y + 2, h = r.h - 4, w = Math.max(2, x1 - x0);
    const kind = r.track.kind, media = p.media[c.media], sound = isSoundKind(kind);
    const nest = p.nests?.[c.nest || media?.nest];
    let label = LABEL.video;
    if (c.type === "adjust") label = LABEL.adjust;
    else if (nest || c.type === "nest") label = LABEL.nest;
    else if (kind === "music") label = LABEL.music;
    else if (sound) label = LABEL.audio;
    else if (kind === "caption") label = LABEL.caption;
    else if (kind === "overlay") label = c.type === "title" ? LABEL.graphic : c.type === "shape" ? LABEL.shape : c.type === "3d" ? LABEL.obj3d : LABEL.light;
    else if (media?.kind === "image") label = LABEL.still;
    const R = Math.min(3, w / 2);
    g.save();
    rr(g, x0, y, w, h, R); g.fillStyle = label; g.fill(); g.clip();
    const strip = h > 26 ? STRIP : 0, body = y + strip, bodyH = h - strip;
    // the picture at the head (under the name strip), the sound level (one lane per channel)
    const mode = this.thumbMode();
    if (isVideoKind(kind) && media && !nest && mode !== "off" && bodyH > 14) this.drawThumbs(g, c, media, x0, body + 1, w, bodyH - 1, mode, false);
    if (sound && media && this.disp.wave && bodyH > 10) this.drawWaveRect(g, c, media, x0, body + 2, w, bodyH - 3, WAVE_CL[kind] || WAVE_CL.audio);
    // fades: the faded part a little darker
    if (sound && strip) {
      g.fillStyle = "rgba(0,0,0,.35)";
      const fi = (c.fadeIn || 0) * this.pps, fo = (c.fadeOut || 0) * this.pps;
      if (fi > 1) { g.beginPath(); g.moveTo(x0, body); g.lineTo(x0 + fi, body); g.lineTo(x0, y + h); g.closePath(); g.fill(); }
      if (fo > 1) { g.beginPath(); g.moveTo(x1, body); g.lineTo(x1 - fo, body); g.lineTo(x1, y + h); g.closePath(); g.fill(); }
    }
    // the level line (opacity for pictures, volume for sound), with its keys on it
    const bg = this.bandGeo(r, c);
    if (bg) {
      const xa = Math.max(x0, HEAD - 2), xb = Math.min(x1, this.W + 2);
      const line = () => { g.beginPath(); for (let x = xa; x <= xb + 1; x += 2) { const yy = bg.toY(valueAt(c, bg.prop, this.time(Math.min(x, xb)))) + 0.5; x === xa ? g.moveTo(x, yy) : g.lineTo(x, yy); } };
      g.lineWidth = 1;
      g.save(); g.translate(0, 1); line(); g.strokeStyle = "rgba(0,0,0,.45)"; g.stroke(); g.restore();
      line(); g.strokeStyle = CL.band; g.stroke();
      for (const k of keysOf(c, bg.prop) || []) {
        const kx = this.x(tlTimeOf(c, k.t)), ky = bg.toY(k.v) + 0.5;
        if (kx < x0 - 4 || kx > x1 + 4) continue;
        g.beginPath(); g.arc(kx, ky, 3.2, 0, Math.PI * 2); g.fillStyle = "#e8e8e8"; g.fill();
        g.lineWidth = 1; g.strokeStyle = "rgba(0,0,0,.6)"; g.stroke();
      }
    }
    const ty = strip ? y + strip / 2 + 0.5 : y + h / 2;
    if (kind === "caption") {
      g.fillStyle = CL.text; g.font = cf(`11px ${FONT}`); g.textBaseline = "middle"; g.textAlign = "left";
      if (w > 14) g.fillText(String(c.text || "").replace(/\s+/g, " "), x0 + 5, ty, w - 8);
    } else if (w > 14) {
      // the fx badge at the right, a sound icon before it, the name at the left
      let right = x0 + w - 4;
      if (w > 40) {
        g.fillStyle = FX_BADGE[this.fxState(c)]; g.font = cf(`italic 600 11px ${FONT}`); g.textAlign = "right"; g.textBaseline = "middle";
        g.fillText("fx", right, ty); right -= 18;
        if (sound && w > 70) {
          g.fillStyle = "rgba(255,255,255,.55)";
          [3, 7, 11, 7, 4].forEach((bh, i) => g.fillRect(right - 12 + i * 3, ty - bh / 2, 1.5, bh));
          right -= 18;
        }
      }
      if (sound ? this.disp.anames : this.disp.vnames) {
        let name = media?.name || "";
        if (kind === "overlay") name = c.type === "title" ? (c.text1 || t("title")) : c.type === "3d" ? "3D · " + label3d(c, p, t) : c.type === "shape" ? t("shk_" + (c.sh?.kind || "rect")) : c.type === "nest" ? "" : (c.preset || t("light")).replace(/_/g, " ");
        if (nest) name = nest.name + (media?.pending ? " · " + t("making") : "");
        if (c.type === "adjust") name = t("adjustLayer");
        if (c.sound) name = "♪ " + name;
        if (c.speed && c.speed !== 1) name += ` [${Math.round(c.speed * 100)}%]`;
        g.fillStyle = CL.text; g.font = cf(`11px ${FONT}`); g.textAlign = "left"; g.textBaseline = "middle";
        g.fillText(name, x0 + 6, ty, Math.max(0, right - x0 - 8));
      }
    }
    if (kind === "overlay" && c.type === "light" && h > 16) {
      const pal = PALETTES[lightParams(c).pal] || PALETTES.warm;
      const gr = g.createLinearGradient(x0, 0, x0 + w, 0);
      pal.forEach((col, i) => gr.addColorStop(i / (pal.length - 1), col));
      g.fillStyle = gr; g.fillRect(x0, y + h - 4, w, 4);
    }
    if (c.keys) {
      const ky = y + h - 6;
      g.fillStyle = "#f0f0f0";
      // keys of everything but the level line (that one shows its keys on the line)
      for (const kt of keyTimes(c, Object.keys(c.keys).filter((pp) => pp !== bg?.prop))) {
        if (kt < c.start - 1e-6 || kt > c.start + c.dur + 1e-6) continue;
        const kx = this.x(kt);
        g.beginPath(); g.moveTo(kx, ky - 3.5); g.lineTo(kx + 3.5, ky); g.lineTo(kx, ky + 3.5); g.lineTo(kx - 3.5, ky); g.closePath(); g.fill();
      }
    }
    // fade handles: small squares at the top corners of the sound
    const fh = this.fadeHandles(r, c);
    if (fh) {
      for (const [hx, flip] of [[fh.in, false], [fh.out, true]]) {
        g.fillStyle = "#cfcfcf"; g.fillRect(hx, fh.y, fh.s, fh.s);
        g.fillStyle = "#6e6e6e"; g.beginPath();
        if (flip) { g.moveTo(hx + 1, fh.y + 1); g.lineTo(hx + fh.s - 1, fh.y + 1); g.lineTo(hx + 1, fh.y + fh.s - 1); }
        else { g.moveTo(hx + 1, fh.y + 1); g.lineTo(hx + fh.s - 1, fh.y + 1); g.lineTo(hx + fh.s - 1, fh.y + fh.s - 1); }
        g.closePath(); g.fill();
      }
    }
    g.restore();
    // outline: white on the selected clips
    if (sel) { g.lineWidth = 2; g.strokeStyle = "#f2f2f2"; rr(g, x0 + 1, y + 1, Math.max(1, w - 2), h - 2, R); g.stroke(); }
    else { g.lineWidth = 1; g.strokeStyle = "rgba(0,0,0,.6)"; rr(g, x0 + 0.5, y + 0.5, Math.max(1, w - 1), h - 1, R); g.stroke(); }
  }

  drawClip(g, r, c, sel) {
    const p = this.store.project;
    const x0 = this.x(c.start), x1 = this.x(c.start + c.dur);
    const y = r.y + 1, h = r.h - 2, w = Math.max(2, x1 - x0);
    const kind = r.track.kind;
    const media = p.media[c.media];
    let color = COL[kind] || COL.video;
    if (kind === "overlay") color = c.type === "title" ? COL.title : c.type === "3d" ? COL.obj3d : c.type === "shape" ? COL.shape : COL.light;
    const nest = p.nests?.[c.nest || media?.nest];
    if (nest) color = COL.nest;
    if (c.type === "adjust") color = COL.adjust;
    g.fillStyle = color;
    g.fillRect(x0, y, w, h);
    g.save();
    g.beginPath(); g.rect(x0, y, w, h); g.clip();
    const bar = kind === "caption" ? 0 : 18;
    const bodyY = y + bar, bodyH = h - bar;
    if (isVideoKind(kind) && media && bodyH > 10 && this.disp.thumbs !== "off") this.drawThumbs(g, c, media, x0, bodyY, w, bodyH, this.disp.thumbs);
    if ((kind === "music" || kind === "audio") && media && this.disp.wave) this.drawWave(g, c, media, x0, bodyY + 1, w, bodyH - 2, COL.wave);
    if (kind === "overlay" && c.type === "light") {
      const pal = PALETTES[lightParams(c).pal] || PALETTES.warm;
      const gr = g.createLinearGradient(x0, 0, x0 + w, 0);
      pal.forEach((col, i) => gr.addColorStop(i / (pal.length - 1), col));
      g.globalAlpha = 0.45; g.fillStyle = gr; g.fillRect(x0, y + 13, w, h - 13); g.globalAlpha = 1;
    }
    if (kind === "caption") {
      g.fillStyle = "#f2f2f2"; g.font = cf(`12px ${FONT}`); g.textBaseline = "middle"; g.textAlign = "left";
      if (w > 14) g.fillText(String(c.text || "").replace(/\s+/g, " "), x0 + 5, y + h / 2, w - 8);
      g.restore();
      if (sel) { g.strokeStyle = COL.sel; g.lineWidth = 2; g.strokeRect(x0 + 1, y + 1, w - 2, h - 2); }
      else { g.fillStyle = "rgba(0,0,0,.6)"; g.fillRect(x0 + w - 1, y, 1, h); }
      return;
    }
    const showName = isSoundKind(kind) ? this.disp.anames : this.disp.vnames;
    if (w > 18 && showName) {
      const tags = [];
      if (c.grade || c.motion || c.keys || (c.blend && c.blend !== "normal") || (c.opacity !== undefined && c.opacity !== 100)) tags.push("fx");
      if (c.speed && c.speed !== 1) tags.push(Math.round(c.speed * 100) + "%");
      if (c.push) tags.push("⤢");
      if (c.sound) tags.push("♪");
      let label = media?.name || "";
      if (kind === "overlay") label = c.type === "title" ? (c.text1 || t("title")) : c.type === "3d" ? "3D · " + label3d(c, p, t) : c.type === "shape" ? t("shk_" + (c.sh?.kind || "rect")) : (c.preset || t("light")).replace(/_/g, " ");
      if (nest) label = "⧉ " + nest.name + (media?.pending ? " · " + t("making") : "");
      if (c.type === "adjust") label = t("adjustLayer");
      if (c.afx?.length) tags.push("fx");
      let x = x0 + 5;
      g.font = cf(`12px ${FONT}`); g.textBaseline = "middle"; g.textAlign = "left";
      const rest = tags.filter((s) => s !== "fx");
      g.fillStyle = "#f2f2f2";
      g.fillText((rest.length ? rest.join(" ") + "  " : "") + label, x, y + 9, Math.max(0, x0 + w - x - (tags.includes("fx") ? 22 : 4)));
      if (tags.includes("fx") && w > 40) { g.fillStyle = "#e3c43c"; g.font = cf(`italic 600 11px ${FONT}`); g.textAlign = "right"; g.fillText("fx", x0 + w - 5, y + 9); }
    }
    if (c.keys) {
      const ky = y + h - 6;
      g.fillStyle = sel ? "#e5c94b" : "rgba(255,255,255,.75)";
      for (const kt of keyTimes(c)) {
        if (kt < c.start - 1e-6 || kt > c.start + c.dur + 1e-6) continue;
        const kx = this.x(kt);
        g.beginPath(); g.moveTo(kx, ky - 4); g.lineTo(kx + 4, ky); g.lineTo(kx, ky + 4); g.lineTo(kx - 4, ky); g.closePath(); g.fill();
      }
    }
    g.restore();
    if (sel) { g.strokeStyle = COL.sel; g.lineWidth = 2; g.strokeRect(x0 + 1, y + 1, w - 2, h - 2); }
    else { g.fillStyle = "rgba(0,0,0,.6)"; g.fillRect(x0 + w - 1, y, 1, h); }
  }

  // Transitions on cuts (two clips) and at clip edges (from or to nothing, drawn with half the box).
  transWindows(clips) {
    const fps = this.store.fps;
    return [...transitionWindows(clips, fps), ...edgeWindows(clips, fps)];
  }

  drawTransitions(g, r) {
    for (const wdw of this.transWindows(this.rowClips(r))) {
      const xa = this.x(wdw.t0), xb = this.x(wdw.t1), y = r.y + 15, h = Math.max(10, r.h - 17);
      if (xb < HEAD || xa > this.W) continue;
      const grd = g.createLinearGradient(xa, y, xb, y + h);
      grd.addColorStop(0, "rgba(220,220,220,.85)"); grd.addColorStop(1, "rgba(120,120,120,.85)");
      g.fillStyle = grd;
      if (wdw.side) {
        g.beginPath();
        if (wdw.side === "in") { g.moveTo(xa, y); g.lineTo(xb, y); g.lineTo(xb, y + h); g.lineTo(xa, y + h * 0.5); }
        else { g.moveTo(xa, y); g.lineTo(xb, y); g.lineTo(xb, y + h * 0.5); g.lineTo(xa, y + h); }
        g.closePath(); g.fill();
      } else g.fillRect(xa, y, xb - xa, h);
      g.strokeStyle = this.store.selection.has(wdw.selId) ? "#fff" : "rgba(0,0,0,.6)"; g.lineWidth = 1; g.strokeRect(xa + 0.5, y + 0.5, xb - xa - 1, h - 1);
      g.beginPath();
      if (wdw.side === "out") { g.moveTo(xa, y); g.lineTo(xb, y + h); } else { g.moveTo(xa, y + h); g.lineTo(xb, y); }
      g.strokeStyle = "rgba(0,0,0,.35)"; g.stroke();
      if (xb - xa > 40) { g.fillStyle = "#111"; g.font = cf("9px 'Segoe UI', sans-serif"); g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(t("tr_" + wdw.type), (xa + xb) / 2, y + h / 2, xb - xa - 4); }
    }
  }

  // Thumbnails of a video clip (mode: head, headtail or continuous); gives the head picture's width.
  drawThumbs(g, c, media, x0, y, w, h, mode, wave = true) {
    const scan = this.store.scanNow(media);
    if (!scan) { this.store.scan(media).then((s) => s && this.invalidate()); return 0; }
    if (!scan.thumbs?.length) return 0;
    const th = h, tw = Math.max(16, (th * 16) / 9);
    if (mode === "head" || mode === "headtail") {
      const one = (xx, st) => { const im = this.image(`/api/thumb/${media.key}/${nearest(scan.thumbs, st).n}`); if (im) g.drawImage(im, xx, y, tw, th); };
      one(x0, c.in || 0);
      if (mode === "headtail" && w > tw * 2) one(x0 + w - tw, srcEndOf(c) - 0.05);
      return Math.min(tw, w);
    }
    const left = Math.max(x0, HEAD - tw), right = Math.min(x0 + w, this.W);
    const first = Math.max(0, Math.floor((left - x0) / tw));
    for (let i = first; x0 + i * tw < right; i++) {
      const xx = x0 + i * tw;
      const st = srcTimeOf(c, c.start + (xx - x0 + tw / 2) / this.pps);
      const near = nearest(scan.thumbs, st);
      const im = this.image(`/api/thumb/${media.key}/${near.n}`);
      if (im) g.drawImage(im, xx, y, tw, th);
    }
    if (wave && c.sound && scan.rms?.length) { g.globalAlpha = 0.9; this.drawWave(g, c, media, x0, y + h * 0.55, w, h * 0.45, "rgba(120,255,190,.8)"); g.globalAlpha = 1; }
    return 0;
  }

  drawWave(g, c, media, x0, y, w, h, color) {
    const scan = this.store.scanNow(media);
    if (!scan) { this.store.scan(media).then((s) => s && this.invalidate()); return; }
    if (!scan.rms?.length) return;
    g.fillStyle = color;
    const a = Math.max(x0, HEAD), b = Math.min(x0 + w, this.W);
    const mid = y + h / 2;
    for (let x = Math.floor(a); x < b; x += 2) {
      const st = srcTimeOf(c, c.start + (x - x0) / this.pps);
      const db = scan.rms[Math.floor(st / scan.rmsStep)] ?? -90;
      const v = Math.max(0, Math.min(1, (db + 54) / 54));
      const hh = Math.max(1, v * h * 0.92);
      g.fillRect(x, mid - hh / 2, 1.5, hh);
    }
  }

  // The Classic sound level: one lane per channel (two when there is room), each drawn from its bottom up.
  drawWaveRect(g, c, media, x0, y, w, h, color) {
    const scan = this.store.scanNow(media);
    if (!scan) { this.store.scan(media).then((s) => s && this.invalidate()); return; }
    if (!scan.rms?.length) return;
    const lanes = h >= 28 ? 2 : 1, gap = lanes > 1 ? 3 : 0, lh = (h - gap * (lanes - 1)) / lanes;
    const a = Math.max(x0, HEAD), b = Math.min(x0 + w, this.W);
    g.fillStyle = color;
    for (let x = Math.floor(a); x < b; x += 1) {
      const st = srcTimeOf(c, c.start + (x - x0) / this.pps);
      const db = scan.rms[Math.floor(st / scan.rmsStep)] ?? -90;
      const v = Math.max(0, Math.min(1, (db + 54) / 54));
      const hh = Math.max(1, v * lh * 0.95);
      for (let k = 0; k < lanes; k++) { const bot = y + lh * (k + 1) + gap * k; g.fillRect(x, bot - hh, 1, hh); }
    }
  }

  // ---------- hit testing ----------
  rowAt(y) { return this.rows.find((r) => y >= r.y && y < r.y + r.h) || null; }

  // The clips (on tracks that are not locked) a selection box touches.
  clipsInBox(b) {
    const ta = this.time(b.x0), tb = this.time(b.x1), ids = [];
    for (const r of this.rows) {
      if (r.y + r.h <= b.y0 || r.y >= b.y1 || r.track.lock) continue;
      for (const c of r.track.clips || []) if (c.start < tb && c.start + c.dur > ta) ids.push(c.id);
    }
    return ids;
  }

  hit(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const tm = this.time(x);
    if (y >= this.H - SB) return { scrollbar: true, x, y };
    if (y >= this.bottom) return { mix: true, x, y };
    if (y < RULER) {
      const p = this.store.project;
      // a marker's flag sits at the top of the ruler (a marker with a length: its bar too)
      const onMark = (m) => y <= 18 && (Math.abs(this.x(m.t) - x) < 7 || (m.dur > 0 && x >= this.x(m.t) && x <= this.x(m.t + m.dur)));
      const mark = x >= HEAD ? (p?.marks || []).find(onMark) || null : null;
      return { ruler: true, x, y, t: tm, mark };
    }
    const r = this.rowAt(y);
    if (x < HEAD) return { head: true, x, y, row: r };
    if (!r) return { x, y, t: tm };
    const clips = r.track.clips;
    if (isVideoKind(r.track.kind)) {
      for (const w of this.transWindows(clips)) {
        if (x >= this.x(w.t0) && x <= this.x(w.t1) && y > r.y + 14) return { x, y, row: r, t: tm, trans: w };
      }
    }
    for (let i = clips.length - 1; i >= 0; i--) {
      const c = clips[i];
      const a = this.x(c.start), b = this.x(c.start + c.dur);
      if (x >= a - 2 && x <= b + 2) {
        const fh = this.fadeHandles(r, c);
        if (fh && y >= fh.y - 2 && y <= fh.y + fh.s + 2) {
          if (x >= fh.in - 2 && x <= fh.in + fh.s + 2) return { x, y, row: r, clip: c, fade: "in", t: tm };
          if (x >= fh.out - 2 && x <= fh.out + fh.s + 2) return { x, y, row: r, clip: c, fade: "out", t: tm };
        }
        let edge = null;
        if (b - a > 18) { if (x - a < EDGE) edge = "l"; else if (b - x < EDGE) edge = "r"; }
        return { x, y, row: r, clip: c, edge, t: tm };
      }
    }
    return { x, y, row: r, t: tm };
  }

  snapPoints(exclude) {
    const p = this.store.project;
    const pts = [0, this.getTime(), ...(p.markers || []), ...(p.marks || []).map((m) => m.t)];
    if (p.io) pts.push(p.io.in, p.io.out);
    for (const tr of p.tracks) for (const c of tr.clips) if (!exclude.has(c.id)) pts.push(c.start, c.start + c.dur);
    return pts;
  }

  snap(times, exclude, disable) {
    if (disable || !this.snapping) { this.snapX = undefined; return 0; }
    const pts = this.snapPoints(exclude);
    const lim = 8 / this.pps;
    let best = null;
    for (const tm of times) for (const s of pts) { const d = s - tm; if (Math.abs(d) < lim && (best === null || Math.abs(d) < Math.abs(best))) { best = d; this.snapX = this.x(s); } }
    if (best === null) this.snapX = undefined;
    return best ?? 0;
  }
  // The playhead from the ruler. With Shift held it jumps to the nearest clip start or end, marker or
  // In/Out point (like the big editors), shown with the snap line.
  seekTo(x, shift) {
    let tm = Math.max(0, this.time(Math.max(HEAD, x)));
    this.snapX = undefined;
    if (shift) { const s2 = this.snapEdit(x); if (s2 !== null) tm = s2; }
    this.onSeek(tm);
    this.invalidate();
  }

  // Shift snapping (playhead, markers): the nearest clip start or end (visible tracks), marker, In/Out
  // point or the playhead within 16 px of x, shown with the snap line; null when none is that near.
  // Not the music's beat marks: they sit every half second and would crowd out the clip edges.
  snapEdit(x, { skipMark = null, playhead = false } = {}) {
    const p = this.store.project;
    const pts = [0, ...(p.marks || []).filter((m) => m.id !== skipMark).flatMap((m) => (m.dur ? [m.t, m.t + m.dur] : [m.t]))];
    if (p.io && p.io.out > p.io.in) pts.push(p.io.in, p.io.out);
    if (playhead) pts.push(this.getTime());
    for (const tr of p.tracks) if (!tr.hide) for (const c of tr.clips) pts.push(c.start, c.start + c.dur);
    let best = null;
    for (const pt of pts) { const d = Math.abs(this.x(pt) - x); if (d < 16 && (!best || d < best.d)) best = { pt, d }; }
    this.snapX = best ? this.x(best.pt) : undefined;
    return best ? best.pt : null;
  }
  snapT(tm) { const fps = this.store.fps; return Math.max(0, Math.round((tm + this.snap([tm], new Set(), false)) * fps) / fps); }

  // ---------- header clicks ----------
  // The switch of a track header under the pointer: lock, show/hide, mute, solo, with the box drawn
  // behind it while the pointer is over it (like the big editors), or null.
  headBtnAt(h) {
    const r = h?.row; if (!r || !h.head) return null;
    const tr = r.track, x = h.x;
    const mid = r.y + r.h / 2, iy = r.h >= 44 ? mid - 10 : mid;
    const btn = (key, cx, cy, label) => ({ id: tr.id, key, label, box: { x: cx - 11, y: cy - 11, w: 22, h: 22 } });
    if (Math.abs(x - 49) < 9 && Math.abs(h.y - mid) < 12) return btn("lock", 49, mid, t("hLock"));
    if (Math.abs(h.y - iy) > 11) return null;
    if (!isSoundKind(tr.kind)) return Math.abs(x - 108) < 11 ? btn("hide", 108, iy, t("hShow")) : null;
    if (Math.abs(x - 108) < 10) return btn("mute", 108, iy, t("hMute"));
    if (Math.abs(x - 130) < 10) return btn("solo", 130, iy, t("hSolo"));
    return null;
  }

  // The mouse's place along the timeline (the line in the ruler), or null.
  setHoverX(x) {
    if (x === this.hoverX || (x == null && this.hoverX == null)) return;
    this.hoverX = x; this.invalidate();
  }

  setHeadHover(b) {
    const key = b ? b.id + ":" + b.key : "";
    if (key === (this.headHoverKey || "")) return;
    this.headHoverKey = key; this.headHover = b;
    this.canvas.title = b ? b.label : "";
    this.invalidate();
  }

  headClick(h) {
    const b = this.headBtnAt(h); if (!b) return;
    const tr = h.row.track;
    const flip = (k, label) => this.store.change((p) => { const tt = p.tracks.find((q) => q.id === tr.id); tt[k] = !tt[k]; }, { label });
    flip(b.key, b.label);
  }

  // Right-click: on a clip the clip menu (sync, stabilize, track ...), else add or remove tracks.
  trackMenu(e) {
    const h = this.hit(e);
    const tr = h.row?.track;
    const cut = this.cutAt(h);
    if (cut && this.onCutMenu) { this.onCutMenu(e.clientX, e.clientY, cut, this.trackItems(tr)); return; }
    if (h.clip && this.onClipMenu) {
      if (!this.store.selection.has(h.clip.id)) this.store.select([h.clip.id]);
      this.onClipMenu(e.clientX, e.clientY, h.clip, tr, this.trackItems(tr));
      return;
    }
    this.addTrackMenu(e.clientX, e.clientY, tr);
  }

  addTrackMenu(x, y, tr = null) { contextMenu(x, y, this.trackItems(tr)); }

  // The left or right edge of the transition under the pointer (6 px), or null.
  transEdge(h) {
    const w = h.trans; if (!w) return null;
    const a = this.x(w.t0), b = this.x(w.t1);
    if (b - a < 14) return Math.abs(h.x - b) < Math.abs(h.x - a) ? "r" : "l";
    return Math.abs(h.x - a) <= 6 ? "l" : Math.abs(h.x - b) <= 6 ? "r" : null;
  }

  // A right-click on a cut of a video track (where a clip starts or ends), or on a transition: the cut
  // as {id, side} (side "in": clip.trans, the cut before the clip; "out": clip.transOut, the end of a
  // clip with nothing after it), else null.
  cutAt(h) {
    const tr = h.row?.track;
    if (!tr || !isVideoKind(tr.kind) || tr.lock) return null;
    if (h.trans) { const [k, id] = h.trans.selId.split(":"); return { id, side: k === "to" ? "out" : "in", has: true }; }
    if (h.fade || h.clip?.type === "adjust" && !h.edge) return null;
    const fps = this.store.fps, list = tr.clips.slice().sort((a, b) => a.start - b.start);
    let best = null;
    list.forEach((c, i) => {
      const prev = list[i - 1], next = list[i + 1];
      const touch = (a, b) => a && b && Math.round(b.start * fps) === Math.round((a.start + a.dur) * fps);
      const near = (tm) => Math.abs(this.x(tm) - h.x) <= EDGE;
      if (near(c.start) && (!best || Math.abs(this.x(c.start) - h.x) < best.d)) best = { id: c.id, side: "in", d: Math.abs(this.x(c.start) - h.x), has: !!c.trans };
      const end = c.start + c.dur;
      if (!touch(c, next) && near(end) && (!best || Math.abs(this.x(end) - h.x) < best.d)) best = { id: c.id, side: "out", d: Math.abs(this.x(end) - h.x), has: !!c.transOut };
      void prev;
    });
    return best;
  }

  trackItems(tr = null) {
    const add = (kind) => this.store.change((p) => addTrack(p, kind), { label: t("addTrack") });
    const items = [{ label: t("addVideoTrack"), onClick: () => add("layer") }, { label: t("addAudioTrack"), onClick: () => add("audio") }];
    if (tr) {
      const name = this.names?.get(tr.id) || tr.id;
      items.push({ sep: true }, {
        label: t("deleteTrack", { name }), disabled: !canDeleteTrack(tr),
        onClick: () => this.store.change((p) => deleteTrack(p, tr.id), { label: t("deleteTrack", { name }) }),
      });
    }
    return items;
  }

  // ---------- pointer ----------
  down(e) {
    if (e.button === 2) return;
    this.canvas.focus();
    const h = this.hit(e);
    this.canvas.setPointerCapture(e.pointerId);
    const touch = e.pointerType === "touch";
    const tool = this.tool;
    if (h.scrollbar) {
      const s = this.sb || this.scrollGeom();
      const end = Math.abs(h.x - s.a) < 9 ? "a" : Math.abs(h.x - s.b) < 9 ? "b" : null;
      if (end) { this.drag = { mode: "sb-zoom", end, s0: this.scroll, v0: s.view, total: s.total, w: s.w, x0: h.x }; return; }
      if (h.x > s.a && h.x < s.b) { this.drag = { mode: "sb-pan", s0: this.scroll, x0: h.x, k: s.total / s.w }; return; }
      this.scroll = Math.max(0, ((h.x - s.x0) / s.w) * s.total - s.view / 2); this.fitted = false; this.invalidate(); return;
    }
    if (h.mix) {
      const mb = this.mixBox;
      if (mb && h.x >= mb.x0 && h.x <= mb.x1) this.drag = { mode: "mix", x0: h.x, v0: this.store.project.settings.mix || 0, snap: this.store.beginEdit() };
      return;
    }
    if (h.head) { if (h.y < RULER) this.drag = { mode: "seek" }; else this.headClick(h); return; }
    if (h.ruler) {
      if (h.mark) { this.drag = { mode: "mark", id: h.mark.id, x0: h.x, t0: h.mark.t, moved: false }; this.onSeek(h.mark.t); return; }
      this.drag = { mode: "seek" }; this.seekTo(h.x, e.shiftKey); return;
    }
    if (tool === "hand" || (touch && !h.clip)) { this.drag = { mode: "pan", x0: h.x, s0: this.scroll, moved: false }; return; }
    if (tool === "type") { this.onTypeAt?.(this.snapT(h.t)); return; }
    if (h.trans) {
      this.store.select(h.trans.selId, e.shiftKey); this.onTransition?.(h.trans);
      // an edge of the transition: drag it to change how long it is
      const edge = this.transEdge(h);
      if (edge && !h.row.track.lock) this.drag = { mode: "trans-dur", w: h.trans, x0: h.x, snap: this.store.beginEdit(), moved: false };
      return;
    }
    if (!h.clip) {
      // a press on empty track space: a click deselects (the playhead stays); a drag draws a box that
      // selects every clip it touches (Shift or Ctrl adds to the selection)
      const add = e.shiftKey || e.ctrlKey || e.metaKey;
      this.drag = { mode: "box", x0: h.x, y0: h.y, add, base: add ? [...this.store.selection] : [], moved: false };
      return;
    }
    if (h.row.track.lock) { this.store.select(h.clip.id); this.tellHint(t("trackLocked")); return; }
    if (h.fade && tool === "select") {   // a fade handle: drag it to make the fade longer or shorter
      this.store.select(h.clip.id);
      const k = h.fade === "in" ? "fadeIn" : "fadeOut";
      this.drag = { mode: "fade", key: k, id: h.clip.id, x0: h.x, v0: h.clip[k] || 0, max: Math.min(k === "fadeIn" ? 10 : 15, h.clip.dur), snap: this.store.beginEdit() };
      return;
    }
    // the level line: drag it up or down (between two keys: both of them), Ctrl + click adds a key;
    // a key on it: drag it (value and time)
    // Ctrl: a drag makes a copy, a click adds the clip to the selection (on the level line: adds a key)
    const ctrl = (e.ctrlKey || e.metaKey) && !e.shiftKey && !touch;
    const band = tool === "select" ? this.bandAt(h) : null, onLine = ctrl && band?.kind === "line";
    if (band && !onLine) {
      const c = h.clip;
      if (!this.store.selection.has(c.id)) this.store.select(c.id);
      this.drag = { mode: band.kind === "key" ? "bandkey" : "band", id: c.id, prop: band.prop, band, i: band.i, x0: h.x, y0: h.y, t: h.t,
        keys0: (keysOf(c, band.prop) || []).map((k) => ({ ...k })), v0: propDef(band.prop).get(c), snap: this.store.beginEdit(), moved: false };
      return;
    }
    if (tool === "razor") {
      const at = this.snapT(h.t);
      this.store.change((p) => {
        const tracks = e.shiftKey ? p.tracks.filter((x) => !x.lock) : [p.tracks.find((x) => x.id === h.row.track.id)];
        for (const tr of tracks) { const c = tr.clips.find((q) => at > q.start && at < q.start + q.dur); if (c) splitClip(tr, c, at); }
      }, { label: t("hRazor") });
      return;
    }
    const id = h.clip.id;
    if (ctrl && !["slip", "slide"].includes(tool) && !(h.edge && ["ripple", "roll", "rate"].includes(tool))) {
      // decided when the mouse moves (copy what is selected, or just this clip) or is let go (a click)
      const ids = this.store.selection.has(id) ? [...this.store.selection] : [id], orig = {};
      for (const cid of ids) { const f = this.store.findClip(cid); if (f && !f.track.lock) orig[cid] = { ...f.clip, trackId: f.track.id }; }
      this.drag = { mode: "move", copy: true, id, ids, x0: h.x, y0: h.y, orig, track: h.row.track.id, moved: false,
        click: onLine ? () => {
          const fps = this.store.fps, at = Math.round(h.t * fps) / fps;
          if (!this.store.selection.has(id)) this.store.select(id);
          this.store.change(() => { const f = this.store.findClip(id); if (f) setKey(f.clip, band.prop, at, Math.round(valueAt(f.clip, band.prop, at) * 10) / 10, fps); }, { label: t("addRemoveKey") });
        } : () => this.store.select(id, true) };
      return;
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey) this.store.select(id, true);
    else if (!this.store.selection.has(id)) this.store.select(id);
    if (touch && !this.store.selection.has(id)) { this.drag = { mode: "pan", x0: h.x, s0: this.scroll }; return; }
    const tr = h.row.track;
    const orig = {};
    const keep = (c) => { orig[c.id] = { ...c, trackId: tr.id }; };
    let mode;
    if (tool === "slip") { mode = "slip"; keep(h.clip); }
    else if (tool === "slide") { mode = "slide"; keep(h.clip); for (const c of tr.clips) keep(c); }
    else if (h.edge && (tool === "ripple" || tool === "roll" || tool === "rate")) { mode = tool + "-" + h.edge; for (const c of tr.clips) keep(c); }
    else if (h.edge) { mode = "trim-" + h.edge; keep(h.clip); }
    else {
      mode = "move";
      for (const cid of this.store.selection) { const f = this.store.findClip(cid); if (f && !f.track.lock) orig[cid] = { ...f.clip, trackId: f.track.id }; }
    }
    this.drag = { mode, id, x0: h.x, y0: h.y, orig, track: tr.id, moved: false };
  }

  move(e) {
    const h = this.hit(e);
    this.setHoverX(h && !h.scrollbar && !h.mix && h.x >= HEAD ? h.x : null);
    if (!this.drag) {
      this.setHeadHover(this.headBtnAt(h));
      let cur = TOOL_CURSOR[this.tool] || "default";
      // the normal arrow over clips, markers and the ruler; a sign next to it where a drag does
      // something else: trim brackets at a clip's or transition's edge, the level line, its keys, fades
      if (this.tool === "select") {
        const band = this.bandAt(h), te = h?.trans && this.transEdge(h);
        cur = h?.fade ? CUR.fade : h?.edge ? (h.edge === "l" ? CUR.trimL : CUR.trimR) : te ? (te === "l" ? CUR.trimL : CUR.trimR)
          : band ? (band.kind === "key" ? CUR.key : e.ctrlKey || e.metaKey ? CUR.add : CUR.line) : "default";
      }
      if (["ripple", "roll", "rate"].includes(this.tool) && !h?.edge) cur = "default";
      this.canvas.style.cursor = cur;
      if (this.tool === "razor" && h?.clip) { this.razorX = this.x(this.snapT(h.t)); this.invalidate(); } else if (this.razorX !== undefined) { this.razorX = undefined; this.invalidate(); }
      return;
    }
    const d = this.drag;
    if (d.mode === "seek") { this.seekTo(h.x, e.shiftKey); return; }
    if (d.mode === "box") {
      if (!d.moved && Math.hypot(h.x - d.x0, h.y - d.y0) < 4) return;
      d.moved = true;
      const x = Math.max(HEAD, h.x), y = Math.max(this.top, Math.min(this.bottom, h.y));
      this.box = { x0: Math.min(d.x0, x), x1: Math.max(d.x0, x), y0: Math.min(d.y0, y), y1: Math.max(d.y0, y) };
      const ids = [...new Set([...d.base, ...this.clipsInBox(this.box)])], key = ids.join();
      if (key !== d.last) { d.last = key; this.store.select(ids); }
      this.invalidate();
      return;
    }
    if (d.mode === "sb-pan") { this.scroll = Math.max(0, d.s0 + (h.x - d.x0) * d.k); this.fitted = false; this.invalidate(); return; }
    if (d.mode === "sb-zoom") {
      const k = d.total / d.w, dx = (h.x - d.x0) * k;
      const a = d.end === "a" ? Math.max(0, Math.min(d.s0 + d.v0 - 0.2, d.s0 + dx)) : d.s0;
      const b = d.end === "b" ? Math.max(d.s0 + 0.2, d.s0 + d.v0 + dx) : d.s0 + d.v0;
      this.pps = Math.min(2000, Math.max(0.5, (this.W - HEAD) / (b - a)));
      this.scroll = a; this.fitted = false; this.invalidate(); return;
    }
    if (d.mode === "mix") {
      const v = Math.round(Math.max(-20, Math.min(6, d.v0 + (h.x - d.x0) * (e.shiftKey ? 0.5 : 0.1))) * 10) / 10;
      this.store.change((p) => { if (v) p.settings.mix = v; else delete p.settings.mix; }, { undo: false });
      return;
    }
    if (d.mode === "trans-dur") {
      if (!d.moved && Math.abs(h.x - d.x0) < 3) return;
      d.moved = true;
      const fps = this.store.fps, w = d.w, tm = this.time(h.x);
      // a cut transition stays centred on the cut; one at a free clip start or end grows from there
      const span = w.side === "in" ? tm - w.clip.start : w.side === "out" ? w.clip.start + w.clip.dur - tm : 2 * Math.abs(tm - w.b.start);
      let F = Math.round(span * fps);
      const max = w.side ? Math.round(w.clip.dur * fps) : Math.min(Math.round(w.a.dur * fps) - 1, Math.round(w.b.dur * fps) - 1) * 2;
      F = Math.max(2, Math.min(max, F));
      const id = w.side ? w.clip.id : w.b.id, k = w.side === "out" ? "transOut" : "trans";
      this.store.change((p) => { for (const tr of p.tracks) { const c = tr.clips.find((q) => q.id === id); if (c?.[k]) c[k].dur = F / fps; } }, { undo: false });
      this.tellHint(`${t("duration")}: ${(F / fps).toFixed(2)} s`);
      return;
    }
    if (d.mode === "band" || d.mode === "bandkey") {
      const dy = h.y - d.y0, dx = h.x - d.x0;
      if (!d.moved && Math.abs(dy) < 2 && Math.abs(dx) < 3) return;
      d.moved = true;
      // Shift: five times finer (the moment Shift goes down, the drag starts again from there)
      if (e.shiftKey !== !!d.fine) { d.fine = e.shiftKey; d.yBase = h.y; d.dvBase = d.dvLast || 0; }
      const dv = (d.dvBase || 0) + d.band.fromDy(h.y - (d.yBase ?? d.y0)) * (d.fine ? 0.2 : 1);
      d.dvLast = dv;
      const [lo, hi] = d.band.range, fps = this.store.fps;
      const cl = (v) => Math.round(Math.max(lo, Math.min(hi, v)) * 10) / 10;
      let shown = null;
      this.store.change(() => {
        const f = this.store.findClip(d.id); if (!f) return;
        const c = f.clip, ks = d.keys0;
        if (d.mode === "band" && !ks.length) { shown = cl(d.v0 + dv); propDef(d.prop).set(c, shown); return; }
        const list = ks.map((k) => ({ ...k }));
        if (d.mode === "band") {
          // the part between two keys moves both; before the first or after the last key only that one
          const st = srcTimeOf(c, d.t);
          let a = -1;
          for (let i = 0; i < ks.length; i++) if (ks[i].t <= st) a = i;
          const idx = a < 0 ? [0] : a >= ks.length - 1 ? [ks.length - 1] : [a, a + 1];
          for (const i of idx) list[i].v = cl(ks[i].v + dv);
          shown = list[idx[0]].v;
        } else {
          const k = list[d.i];
          k.v = shown = cl(ks[d.i].v + dv);
          // its time: on a frame, between its neighbours, inside the clip
          const tl = Math.round((tlTimeOf(c, ks[d.i].t) + dx / this.pps) * fps) / fps;
          let st = srcTimeOf(c, Math.max(c.start, Math.min(c.start + c.dur, tl)));
          const gap = 0.5 / fps;
          if (d.i > 0) st = Math.max(st, ks[d.i - 1].t + gap);
          if (d.i < ks.length - 1) st = Math.min(st, ks[d.i + 1].t - gap);
          k.t = Math.round(st * fps * 1000) / (fps * 1000);
        }
        (c.keys ||= {})[d.prop] = list;
      }, { undo: false });
      if (shown !== null) this.tellHint(`${t(d.band.sound ? "level" : "opacity")}: ${d.band.sound && shown > 0 ? "+" : ""}${shown}${d.band.sound ? " dB" : " %"}`);
      return;
    }
    if (d.mode === "fade") {
      const dv = ((h.x - d.x0) / this.pps) * (d.key === "fadeIn" ? 1 : -1);
      const v = Math.round(Math.max(0, Math.min(d.max, d.v0 + dv)) * 100) / 100;
      this.store.change((p) => { for (const tr of p.tracks) { const c = tr.clips.find((q) => q.id === d.id); if (c) c[d.key] = v; } }, { undo: false });
      this.tellHint(`${t(d.key)}: ${v} s`);
      return;
    }
    if (d.mode === "pan") { this.scroll = Math.max(0, d.s0 - (h.x - d.x0) / this.pps); if (Math.abs(h.x - d.x0) > 4) d.moved = true; this.invalidate(); return; }
    let dt = (h.x - d.x0) / this.pps;
    if (Math.abs(h.x - d.x0) > 3 || (d.mode === "move" && Math.abs(h.y - d.y0) > 6)) d.moved = true;
    if (!d.moved) return;
    const p = this.store.project, fps = this.store.fps;
    const fr = (v) => Math.round(v * fps) / fps;
    if (d.mode === "mark") {
      this.preview = null;
      // Shift: onto the nearest clip edge, other marker, In/Out or the playhead
      let mt = Math.max(0, fr(d.t0 + dt));
      this.snapX = undefined;
      if (e.shiftKey) { const s2 = this.snapEdit(this.x(d.t0 + dt), { skipMark: d.id, playhead: true }); if (s2 !== null) mt = s2; }
      this.markPreview = { id: d.id, t: mt };
      this.invalidate();
      return;
    }
    const o = d.orig[d.id];
    const exclude = new Set(Object.keys(d.orig));
    const speed = o.speed || 1;
    const lim = sourceLimit(p, o);
    const sorted = Object.values(d.orig).filter((c) => c.trackId === d.track).sort((a, b) => a.start - b.start);
    const prev = sorted.filter((c) => c.start + c.dur <= o.start + 1e-6).pop();
    const next = sorted.find((c) => c.start >= o.start + o.dur - 1e-6);
    if (d.mode === "move") {
      const minStart = Math.min(...Object.values(d.orig).map((c) => c.start));
      const copy = !!(d.copy || e.ctrlKey || e.metaKey);         // Ctrl held at the press or now
      if (d.ids) { this.store.select(d.ids); d.ids = null; }
      dt = Math.max(-minStart, dt);
      if (Math.abs(h.x - d.x0) <= 3) { dt = 0; this.snapX = undefined; }        // straight up or down: keep the time
      else {
        dt += this.snap([o.start + dt, o.start + o.dur + dt], copy ? new Set() : exclude, e.altKey);   // copies also snap to the originals
        dt = Math.max(-minStart, fr(dt));
      }
      // up or down onto another track; above the top video track: a new one appears there
      const plan = planMove(p, d.orig, d.id, dt, (d.step = this.stepAt(h, d)));
      const fresh = newTracksOf(plan);
      if (fresh > (d.fresh || 0)) { d.fresh = fresh; this.layoutRows(); }
      this.preview = { id: d.id, move: plan, copy };
      this.canvas.style.cursor = copy ? CUR.add : "default";
    } else if (d.mode === "slip") {
      let ni = fr(o.in + dt * speed * -1);
      if (o.in !== undefined) ni = Math.max(0, lim === Infinity ? ni : Math.min(ni, lim - o.dur * speed));
      this.preview = { id: d.id, in: ni };
      this.tellHint(`${t("hSlip")}: ${fmtTC(ni, fps)}`);
    } else if (d.mode === "slide") {
      let ns = fr(o.start + dt);
      const lo = prev ? prev.start + 1 / fps : 0, hi = next ? next.start + next.dur - 1 / fps - o.dur : Infinity;
      ns = Math.max(lo, Math.min(hi, ns));
      const delta = ns - o.start, others = {};
      if (prev && Math.abs(prev.start + prev.dur - o.start) < 1e-4) others[prev.id] = { dur: prev.dur + delta };
      if (next && Math.abs(next.start - (o.start + o.dur)) < 1e-4) others[next.id] = { start: next.start + delta, dur: next.dur - delta, ...(next.in !== undefined ? { in: next.in + delta * (next.speed || 1) } : {}) };
      this.preview = { id: d.id, start: ns, others };
    } else {
      const [tool, side] = d.mode.split("-");
      if (tool === "trim" || tool === "ripple") {
        if (side === "l") {
          let ns = fr(o.start + dt + this.snap([o.start + dt], exclude, e.altKey));
          ns = Math.min(ns, o.start + o.dur - 1 / fps);
          if (tool === "trim") ns = Math.max(ns, 0);
          if (o.in !== undefined) ns = Math.max(ns, o.start - o.in / speed);
          const delta = ns - o.start;
          const ch = { dur: o.dur - delta, ...(o.in !== undefined ? { in: srcTimeOf(o, o.start + delta) } : {}) };
          if (tool === "trim") this.preview = { id: d.id, start: ns, ...ch };
          else {                                                   // ripple: the clip keeps its start, later clips move
            const others = {};
            for (const c of sorted) if (c.start > o.start + 1e-6) others[c.id] = { start: c.start - delta };
            this.preview = { id: d.id, ...ch, others };
          }
        } else {
          let ne = fr(o.start + o.dur + dt + this.snap([o.start + o.dur + dt], exclude, e.altKey));
          ne = Math.max(ne, o.start + 1 / fps);
          if (o.in !== undefined && lim !== Infinity) ne = Math.min(ne, o.start + (lim - o.in) / speed);
          if (tool === "trim") this.preview = { id: d.id, dur: ne - o.start };
          else {
            const delta = ne - (o.start + o.dur), others = {};
            for (const c of sorted) if (c.start >= o.start + o.dur - 1e-6) others[c.id] = { start: c.start + delta };
            this.preview = { id: d.id, dur: ne - o.start, others };
          }
        }
      } else if (tool === "roll") {
        const left = side === "l" ? prev : o, right = side === "l" ? o : next;
        if (!left || !right || Math.abs(left.start + left.dur - right.start) > 1e-4) return;
        let cut = fr(right.start + dt + this.snap([right.start + dt], exclude, e.altKey));
        cut = Math.max(left.start + 1 / fps, Math.min(right.start + right.dur - 1 / fps, cut));
        const llim = sourceLimit(p, left);
        if (left.in !== undefined && llim !== Infinity) cut = Math.min(cut, left.start + (llim - left.in) / (left.speed || 1));
        if (right.in !== undefined) cut = Math.max(cut, right.start - right.in / (right.speed || 1));
        const delta = cut - right.start;
        const others = { [left.id]: { dur: left.dur + delta }, [right.id]: { start: cut, dur: right.dur - delta, ...(right.in !== undefined ? { in: srcTimeOf(right, right.start + delta) } : {}) } };
        this.preview = { id: d.id, ...others[d.id], others };
        this.tellHint(`${t("hRoll")}: ${fmtTC(cut, fps)}`);
      } else if (tool === "rate") {
        const srcLen = o.dur * speed;
        let nd = side === "r" ? fr(o.dur + dt) : fr(o.dur - dt);
        nd = Math.max(srcLen / 10, Math.min(srcLen * 10, Math.max(1 / fps, nd)));
        const ns = Math.round((srcLen / nd) * 1000) / 1000;
        this.preview = { id: d.id, dur: nd, speed: ns, ...(side === "l" ? { start: o.start + o.dur - nd } : {}) };
        this.tellHint(`${t("speed")}: ${Math.round(ns * 100)}%`);
      }
    }
    this.invalidate();
  }

  // Which track of the dragged clip's family (clipmove.js) the mouse is at; between rows: the last one.
  stepAt(h, d) {
    const p = this.store.project, main = this.store.trackById(d.track), list = familyOf(p, main), home = list.indexOf(main);
    const tr = h.row?.track;
    if (tr?.fresh) return list.length - 1 + Number(tr.id.slice(1));
    if (tr && list.includes(tr)) return list.indexOf(tr);
    if (isVideoKind(main.kind)) {
      const first = this.rows.find((r) => isVideoKind(r.track.kind));
      if (first && h.y < first.y) return list.length;            // over the titles or higher
    }
    return tr ? home : d.step ?? home;
  }

  up(e) {
    const d = this.drag;
    this.drag = null; this.snapX = undefined;
    if (!d) return;
    if (d.fresh) this.layoutRows();                  // (the new tracks were only shown; applyMove makes the real ones)
    if (d.click && !d.moved) { d.click(); return; }
    if (d.mode === "mix") { this.store.endEdit(d.snap, t("mix")); return; }
    if (d.mode === "fade") { this.store.endEdit(d.snap, t(d.key)); return; }
    if (d.mode === "band" || d.mode === "bandkey") { if (d.moved) this.store.endEdit(d.snap, t(d.band.sound ? "level" : "opacity")); return; }
    if (d.mode === "trans-dur") { if (d.moved) this.store.endEdit(d.snap, t("transition") + " · " + t("duration")); return; }
    if (d.mode === "box") {
      if (this.box) { this.box = null; this.invalidate(); return; }
      // like the big editors: a click there only lets go of the selection; the playhead moves from the
      // time ruler at the top
      if (!d.add) this.store.select([]);
      return;
    }
    if (d.mode === "sb-pan" || d.mode === "sb-zoom") return;
    if (d.mode === "pan" && !d.moved && e.pointerType === "touch") { const h = this.hit(e); this.onSeek(Math.max(0, this.time(h.x))); }
    if (d.mode === "mark") {
      const mp = this.markPreview; this.markPreview = null;
      if (mp && d.moved) this.store.change((p) => { const m = (p.marks || []).find((x) => x.id === mp.id); if (m) m.t = mp.t; }, { label: t("hMarker") });
      this.invalidate();
      return;
    }
    const pv = this.preview;
    this.preview = null;
    if (pv?.move && d.moved) {
      let ids = [];
      this.store.change((p) => { ids = applyMove(p, pv.move, pv.copy); }, { label: t(pv.copy ? "duplicate" : "h_move") });
      if (pv.copy && ids.length) this.store.select(ids);
      this.canvas.style.cursor = "default";
    } else if (pv && d.moved) {
      const overwriteAfter = d.mode.startsWith("trim");
      this.store.change((p) => {
        const changed = [];
        for (const tr of p.tracks) {
          for (const c of tr.clips) {
            if (c.id === pv.id) { Object.assign(c, (({ others, id, ...rest }) => rest)(pv)); if (pv.speed !== undefined) delete c.speedOff; changed.push([tr, c]); }
            if (pv.others?.[c.id] && c.id !== pv.id) { Object.assign(c, pv.others[c.id]); changed.push([tr, c]); }
          }
        }
        if (overwriteAfter) for (const [tr, c] of changed) overwrite(tr, c);
        for (const tr of p.tracks) tr.clips.sort((a, b) => a.start - b.start);
      }, { label: t("h_" + d.mode.split("-")[0]) });
    }
    this.invalidate();
  }

  wheel(e) {
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    if (e.clientX - rect.left < HEAD || e.shiftKey) {       // over the headers (or Shift): up and down
      const room = this.bottom - this.top;
      if (this.contentH > room) { this.vscroll = Math.max(0, Math.min(this.contentH - room, (this.vscroll || 0) + e.deltaY * 0.5)); this.layoutRows(); this.invalidate(); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) {
      const rect = this.canvas.getBoundingClientRect();
      this.zoom(Math.pow(1.0015, -e.deltaY), e.clientX - rect.left);
    } else {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      this.scroll = Math.max(0, this.scroll + d / this.pps);
      this.invalidate();
    }
  }

  // A file dragged from the Project panel: placed on the track under the mouse (overwrite).
  drop(e) {
    e.preventDefault();
    if (isFxDrag(e)) {
      const hh = this.hit(e), onClip = hh.clip && isVideoKind(hh.row.track.kind);
      this.fxHover = null; this.invalidate();
      dropFx(this.store, onClip ? hh.clip.id : null, this.snapT(Math.max(0, hh.t ?? 0)));
      return;
    }
    const tpl = e.dataTransfer.getData("etm/title");
    if (tpl) { const h = this.hit(e); this.dropAt = null; this.invalidate(); try { const x = JSON.parse(tpl); this.onTitleDrop?.(x, this.snapT(h.t ?? 0)); } catch { /* not ours */ } return; }
    const id = e.dataTransfer.getData("etm/media");
    const h = this.hit(e);
    this.dropAt = null;
    const p = this.store.project;
    const m = p?.media[id];
    if (!m || !h.row) { this.invalidate(); return; }
    if (m.kind === "model") { this.onModelDrop?.(m, this.snapT(h.t ?? 0)); return; }
    let tr = h.row.track;
    if (m.kind === "audio" && tr.kind !== "audio" && tr.kind !== "music") tr = p.tracks.find((x) => x.kind === "audio");
    if (m.kind !== "audio" && !isVideoKind(tr.kind)) tr = p.tracks.find((x) => x.kind === "video");
    if (!tr || tr.lock) { this.tellHint(t("trackLocked")); return; }
    const fps = this.store.fps, at = this.snapT(h.t);
    const dur = Math.max(1 / fps, Math.floor((m.kind === "image" ? 4 : m.duration) * fps) / fps);
    this.store.change((pp) => {
      const tt = pp.tracks.find((x) => x.id === tr.id);
      const clip = { id: newClipId(), media: m.id, start: at, dur, in: 0 };
      if (isVideoKind(tt.kind)) clip.speed = 1;
      overwrite(tt, clip);
    }, { label: t("hPlace") });
  }
}

export function nearest(thumbs, tm) {
  let lo = 0, hi = thumbs.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (thumbs[m].t < tm) lo = m + 1; else hi = m; }
  if (lo > 0 && Math.abs(thumbs[lo - 1].t - tm) < Math.abs(thumbs[lo].t - tm)) lo--;
  return thumbs[lo];
}

function rr(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
