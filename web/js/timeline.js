// The timeline, drawn on a canvas. Tracks (top to bottom): titles, light leaks, the upper video tracks,
// V1 video, A1 sound (and more audio tracks), the music. Clips can be dragged between video tracks. Track headers have lock, show/mute and solo. Tools: select, ripple, roll, rate stretch,
// razor, slip, slide, hand and type. Markers, In/Out range, transitions and drops from the Project panel.
import { overwrite, sourceLimit, splitClip, newClipId } from "./store.js";
import { PALETTES, lightParams } from "./fx.js";
import { transitionWindows, edgeWindows, MARK_COLORS, isVideoKind, isSoundKind, addTrack, deleteTrack, canDeleteTrack } from "./edit.js";
import { keyTimes } from "./keyframes.js";
import { contextMenu } from "./dialogs.js";
import { t } from "./i18n.js";

const ROW_H = { overlay: 30, layer: 50, video: 62, audio: 40, music: 46 };
const ORDER = ["overlay", "layer", "video", "audio", "music"];
const HEAD = 150, RULER = 28, EDGE = 7;
const COL = {
  bg: "#1d1d1d", row: "#1f1f1f", rowAlt: "#1d1d1d", head: "#232323", headLine: "#161616", text: "#d4d4d4", dim: "#8a8a8a",
  video: "#2e5d82", layer: "#2e5d82", audio: "#2c5f88", music: "#4d6e2e", title: "#8d1f45", light: "#9a5b17", sel: "#ffffff",
  accent: "#2f7fe8", playhead: "#4f97f2", beat: "rgba(255,255,255,.05)", bar: "rgba(255,255,255,.1)", patch: "#2f6fc4",
};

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
    this.listeners = new Set();
    new ResizeObserver(() => this.resize()).observe(el);
    this.canvas.addEventListener("pointerdown", (e) => this.down(e));
    this.canvas.addEventListener("pointermove", (e) => this.move(e));
    this.canvas.addEventListener("pointerup", (e) => this.up(e));
    this.canvas.addEventListener("pointercancel", () => { this.drag = null; this.preview = null; this.invalidate(); });
    this.canvas.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    this.canvas.addEventListener("contextmenu", (e) => { e.preventDefault(); this.trackMenu(e); });
    this.canvas.addEventListener("dblclick", (e) => { const h = this.hit(e); if (h?.clip) this.onOpen?.(h.clip); else if (h?.mark) this.onMarkOpen?.(h.mark); });
    this.canvas.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("etm/media")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; this.dropAt = this.hit(e); this.invalidate(); } });
    this.canvas.addEventListener("dragleave", () => { this.dropAt = null; this.invalidate(); });
    this.canvas.addEventListener("drop", (e) => this.drop(e));
    store.on("change", () => { this.layoutRows(); this.invalidate(); });
    store.on("select", () => this.invalidate());
    store.on("load", () => { this.fit(); });
    this.resize();
  }

  on(fn) { this.listeners.add(fn); }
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
    const p = this.store.project, out = new Map();
    const vids = p.tracks.filter((t) => t.kind === "overlay" || isVideoKind(t.kind));
    const ord = ORDER.flatMap((k) => p.tracks.filter((t) => t.kind === k));
    let v = 1;
    for (const tr of ord.filter((t) => vids.includes(t)).reverse()) out.set(tr.id, "V" + v++);
    let a = 1;
    for (const tr of ord.filter((t) => t.kind === "audio" || t.kind === "music")) out.set(tr.id, "A" + a++);
    return out;
  }

  layoutRows() {
    const p = this.store.project;
    this.rows = [];
    if (!p) return;
    this.names = this.labels();
    let y = RULER;
    const total = p.tracks.reduce((s, t) => s + (ROW_H[t.kind] || 40), 0);
    const scale = Math.max(1, (this.H - RULER - 6) / total);
    for (const kind of ORDER) {
      for (const tr of p.tracks.filter((t) => t.kind === kind)) {
        const h = Math.round(ROW_H[kind] * Math.min(scale, 1.7));
        this.rows.push({ track: tr, y, h });
        y += h + 1;
      }
    }
  }

  x(tm) { return HEAD + (tm - this.scroll) * this.pps; }
  time(x) { return this.scroll + (x - HEAD) / this.pps; }

  fit() {
    const end = Math.max(10, this.store.end());
    this.pps = Math.max(1, (this.W - HEAD - 30) / end);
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

  // ---------- drawing ----------
  draw() {
    const g = this.ctx, p = this.store.project;
    g.fillStyle = COL.bg; g.fillRect(0, 0, this.W, this.H);
    if (!p) return;
    const fps = this.store.fps;
    const t0 = this.time(HEAD), t1 = this.time(this.W);
    // rows
    this.rows.forEach((r, i) => { g.fillStyle = i % 2 ? COL.rowAlt : COL.row; g.fillRect(HEAD, r.y, this.W - HEAD, r.h); });
    // In/Out range
    const io = p.io;
    if (io && io.out > io.in) { g.fillStyle = "rgba(255,255,255,.06)"; g.fillRect(this.x(io.in), RULER, (io.out - io.in) * this.pps, this.H - RULER); }
    // beats (from the music)
    const beats = p.markers || [];
    if (beats.length > 1 && this.pps * (beats[1] - beats[0]) > 6) {
      beats.forEach((m, i) => { if (m < t0 || m > t1) return; g.fillStyle = i % 4 === 0 ? COL.bar : COL.beat; g.fillRect(Math.round(this.x(m)), RULER, 1, this.H - RULER); });
    }
    // clips
    const pv = this.preview, moving = pv?.toTrack ? new Set([pv.id, ...Object.keys(pv.others || {})]) : null;
    const movedClips = moving ? (this.store.trackById(this.drag?.track)?.clips || []).filter((c) => moving.has(c.id)) : [];
    for (const r of this.rows) {
      g.save();
      g.beginPath(); g.rect(HEAD, r.y, this.W - HEAD, r.h); g.clip();
      let list = r.track.clips;
      if (moving) { list = list.filter((c) => !moving.has(c.id)); if (r.track.id === pv.toTrack) list = list.concat(movedClips); }
      for (const c0 of list) {
        const c = this.clipView(c0);
        if (c.start + c.dur < t0 || c.start > t1) continue;
        this.drawClip(g, r, c, this.store.selection.has(c.id));
      }
      if (isVideoKind(r.track.kind)) this.drawTransitions(g, r);
      if (r.track.hide || r.track.mute) { g.fillStyle = "rgba(0,0,0,.35)"; g.fillRect(HEAD, r.y, this.W - HEAD, r.h); }
      g.restore();
    }
    // drop preview
    if (this.dropAt?.row) { g.fillStyle = "rgba(47,127,232,.35)"; g.fillRect(Math.round(this.x(this.snapT(this.dropAt.t))), this.dropAt.row.y, 2, this.dropAt.row.h); }
    this.drawRuler(g, p, fps, t0, t1);
    this.drawHeads(g, p);
    // end of the sequence
    const end = this.store.end();
    if (end > 0) { g.fillStyle = "rgba(255,255,255,.18)"; g.fillRect(Math.round(this.x(end)), RULER, 1, this.H - RULER); }
    // marker lines
    for (const m of p.marks || []) { if (m.t < t0 || m.t > t1) continue; g.fillStyle = (MARK_COLORS[m.color] || MARK_COLORS.green) + "55"; g.fillRect(Math.round(this.x(m.t)), RULER, 1, this.H - RULER); }
    // playhead
    const ph = this.x(this.getTime());
    if (ph >= HEAD - 1) {
      g.fillStyle = COL.playhead;
      g.fillRect(Math.round(ph), RULER - 6, 1, this.H - RULER + 6);
      g.beginPath(); g.moveTo(ph - 6, 2); g.lineTo(ph + 7, 2); g.lineTo(ph + 7, RULER - 12); g.lineTo(ph + 0.5, RULER - 5); g.lineTo(ph - 6, RULER - 12); g.closePath(); g.fill();
    }
    if (this.snapX !== undefined && this.drag) { g.fillStyle = "#e5c94b"; g.fillRect(Math.round(this.snapX), RULER, 1, this.H - RULER); }
    if (this.razorX !== undefined && this.tool === "razor") { g.fillStyle = "#e5534b"; g.fillRect(Math.round(this.razorX), RULER, 1, this.H - RULER); }
  }

  drawRuler(g, p, fps, t0, t1) {
    g.fillStyle = COL.head; g.fillRect(HEAD, 0, this.W - HEAD, RULER);
    g.fillStyle = COL.headLine; g.fillRect(HEAD, RULER - 1, this.W - HEAD, 1);
    const step = [1 / fps, 2 / fps, 5 / fps, 10 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => s * this.pps >= 90) || 1200;
    const minor = step / 5;
    g.fillStyle = "#6d6d6d";
    for (let s = Math.floor(t0 / minor) * minor; s <= t1; s += minor) { const x = Math.round(this.x(s)); if (x >= HEAD) g.fillRect(x, RULER - 5, 1, 4); }
    g.font = "10px 'Segoe UI', system-ui, sans-serif"; g.textBaseline = "middle"; g.textAlign = "left";
    for (let s = Math.floor(t0 / step) * step; s <= t1; s += step) {
      const x = Math.round(this.x(s));
      if (x < HEAD) continue;
      g.fillStyle = "#8a8a8a"; g.fillRect(x, RULER - 11, 1, 10);
      g.fillStyle = "#a8a8a8"; g.fillText(fmtTC(s, fps), x + 3, 9);
    }
    // In/Out on the ruler
    const io = p.io;
    if (io && io.out > io.in) { g.fillStyle = "rgba(90,162,245,.35)"; g.fillRect(this.x(io.in), 15, (io.out - io.in) * this.pps, 5); }
    // render bar: green when the exact preview is up to date, else yellow
    const end = this.store.end();
    if (end > 0) {
      g.fillStyle = this.renderedRev === p.rev ? "#3fb27f" : "#c9a227";
      g.fillRect(Math.max(HEAD, this.x(0)), RULER - 3, Math.max(0, this.x(end) - Math.max(HEAD, this.x(0))), 2);
    }
    // markers
    for (const m0 of p.marks || []) {
      const m = this.markPreview?.id === m0.id ? { ...m0, t: this.markPreview.t } : m0;
      if (m.t + (m.dur || 0) < t0 || m.t > t1) continue;
      const x = this.x(m.t), col = MARK_COLORS[m.color] || MARK_COLORS.green;
      g.fillStyle = col;
      if (m.dur) { g.globalAlpha = 0.45; g.fillRect(x, 14, m.dur * this.pps, 7); g.globalAlpha = 1; }
      g.beginPath(); g.moveTo(x - 5, 13); g.lineTo(x + 5, 13); g.lineTo(x + 5, 19); g.lineTo(x, 23); g.lineTo(x - 5, 19); g.closePath(); g.fill();
    }
  }

  drawHeads(g, p) {
    g.fillStyle = "#1a1a1a"; g.fillRect(0, 0, HEAD, this.H);
    g.fillStyle = COL.head; g.fillRect(0, 0, HEAD, RULER);
    g.fillStyle = COL.headLine; g.fillRect(HEAD - 1, 0, 1, this.H);
    for (const r of this.rows) {
      const tr = r.track, y = r.y, h = r.h, cy = y + Math.min(h / 2, 14);
      g.fillStyle = COL.head; g.fillRect(0, y, HEAD - 1, h);
      g.fillStyle = COL.headLine; g.fillRect(0, y + h, HEAD, 1);
      const name = this.names?.get(tr.id) || tr.id;
      // source patch (V1 / A1)
      if (tr.kind === "video" || tr.id === "a1") {
        g.fillStyle = COL.patch; rr(g, 4, cy - 8, 20, 16, 3); g.fill();
        g.fillStyle = "#fff"; g.font = "600 9px 'Segoe UI', sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(tr.kind === "video" ? "V1" : "A1", 14, cy);
      }
      // lock
      this.iconLock(g, 36, cy, tr.lock);
      // eye (pictures) or M (sound)
      if (tr.kind === "overlay" || isVideoKind(tr.kind)) this.iconEye(g, 58, cy, !tr.hide);
      if (tr.kind !== "overlay") {
        const mx = isVideoKind(tr.kind) ? 78 : 58;
        this.iconBox(g, mx, cy, "M", tr.mute, "#3fb27f");
        this.iconBox(g, mx + 20, cy, "S", tr.solo, "#e5c94b");
      }
      // name: a blue target box like other editors, then the track's purpose
      const nx = isVideoKind(tr.kind) ? 112 : tr.kind === "overlay" ? 78 : 100;
      g.fillStyle = "#3a3a3a"; rr(g, nx, cy - 8, 24, 16, 3); g.fill();
      g.fillStyle = "#e6e6e6"; g.font = "600 10px 'Segoe UI', sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(name, nx + 12, cy);
      if (h >= 36) {
        g.fillStyle = COL.dim; g.font = "10px 'Segoe UI', sans-serif"; g.textAlign = "left";
        const desc = { t1: t("tTitles"), fx: t("tLights"), v1: t("tVideo"), a1: t("tSound"), m1: t("tMusic") }[tr.id] || tr.name || (tr.kind === "layer" ? t("tVideo") : tr.kind === "audio" ? t("tSound") : "");
        g.fillText(desc, 8, y + h - 10, HEAD - 14);
        if (tr.vol) { g.textAlign = "right"; g.fillStyle = "#5aa2f5"; g.fillText(`${tr.vol > 0 ? "+" : ""}${tr.vol} dB`, HEAD - 8, y + h - 10); }
      }
    }
    // the corner: timecode of the playhead
    g.fillStyle = "#5aa2f5"; g.font = "500 12px 'Segoe UI', sans-serif"; g.textAlign = "left"; g.textBaseline = "middle";
    g.fillText(fmtTC(this.getTime(), this.store.fps), 8, RULER / 2);
  }

  iconLock(g, x, y, onn) {
    g.strokeStyle = onn ? "#e5c94b" : "#8a8a8a"; g.lineWidth = 1.3;
    g.strokeRect(x - 4.5, y - 1, 9, 7);
    g.beginPath(); g.arc(x, y - 2, 3, Math.PI, onn ? 0 : -0.4 * Math.PI); g.stroke();
  }
  iconEye(g, x, y, visible) {
    g.strokeStyle = visible ? "#bdbdbd" : "#5f5f5f"; g.lineWidth = 1.3;
    g.beginPath(); g.ellipse(x, y, 7, 4.2, 0, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(x, y, 1.8, 0, Math.PI * 2); g.fillStyle = g.strokeStyle; g.fill();
    if (!visible) { g.beginPath(); g.moveTo(x - 7, y + 5); g.lineTo(x + 7, y - 5); g.stroke(); }
  }
  iconBox(g, x, y, letter, onn, col) {
    g.fillStyle = onn ? col : "#333"; rr(g, x - 8, y - 8, 16, 16, 3); g.fill();
    g.fillStyle = onn ? "#111" : "#bdbdbd"; g.font = "600 9px 'Segoe UI', sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(letter, x, y + 0.5);
  }

  drawClip(g, r, c, sel) {
    const p = this.store.project;
    const x0 = this.x(c.start), x1 = this.x(c.start + c.dur);
    const y = r.y + 1, h = r.h - 2, w = Math.max(2, x1 - x0);
    const kind = r.track.kind;
    const media = p.media[c.media];
    let color = COL[kind] || COL.video;
    if (kind === "overlay") color = c.type === "title" ? COL.title : COL.light;
    g.fillStyle = color;
    g.fillRect(x0, y, w, h);
    g.save();
    g.beginPath(); g.rect(x0, y, w, h); g.clip();
    const bodyY = y + 15, bodyH = h - 15;
    if (isVideoKind(kind) && media && bodyH > 10) this.drawThumbs(g, c, media, x0, bodyY, w, bodyH);
    if ((kind === "music" || kind === "audio") && media) this.drawWave(g, c, media, x0, y + 13, w, h - 14, "rgba(205,230,255,.55)");
    if (kind === "overlay" && c.type === "light") {
      const pal = PALETTES[lightParams(c).pal] || PALETTES.warm;
      const gr = g.createLinearGradient(x0, 0, x0 + w, 0);
      pal.forEach((col, i) => gr.addColorStop(i / (pal.length - 1), col));
      g.globalAlpha = 0.45; g.fillStyle = gr; g.fillRect(x0, y + 13, w, h - 13); g.globalAlpha = 1;
    }
    // name bar
    g.fillStyle = "rgba(0,0,0,.18)"; g.fillRect(x0, y, w, 14);
    if (w > 18) {
      const tags = [];
      if (c.grade || c.motion || c.keys || (c.blend && c.blend !== "normal") || (c.opacity !== undefined && c.opacity !== 100)) tags.push("fx");
      if (c.speed && c.speed !== 1) tags.push(Math.round(c.speed * 100) + "%");
      if (c.push) tags.push("⤢");
      if (c.sound) tags.push("♪");
      let label = media?.name || "";
      if (kind === "overlay") label = c.type === "title" ? (c.text1 || t("title")) : (c.preset || t("light")).replace(/_/g, " ");
      let x = x0 + 4;
      g.font = "10px 'Segoe UI', system-ui, sans-serif"; g.textBaseline = "middle"; g.textAlign = "left";
      if (tags.includes("fx")) { g.fillStyle = c.grade ? "#c9a227" : "#a371f7"; g.fillRect(x, y + 3, 13, 9); g.fillStyle = "#111"; g.font = "bold 8px 'Segoe UI', sans-serif"; g.fillText("fx", x + 2, y + 8); x += 16; g.font = "10px 'Segoe UI', system-ui, sans-serif"; }
      const rest = tags.filter((s) => s !== "fx");
      g.fillStyle = "#f2f2f2";
      g.fillText((rest.length ? rest.join(" ") + "  " : "") + label, x, y + 7.5, Math.max(0, x0 + w - x - 4));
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
    if (sel) { g.strokeStyle = COL.sel; g.lineWidth = 1.5; g.strokeRect(x0 + 0.75, y + 0.75, w - 1.5, h - 1.5); }
    else { g.fillStyle = "rgba(0,0,0,.55)"; g.fillRect(x0 + w - 1, y, 1, h); }
  }

  // Transitions on cuts (two clips) and at clip edges (from or to nothing, drawn with half the box).
  transWindows(clips) {
    const fps = this.store.fps;
    return [...transitionWindows(clips, fps), ...edgeWindows(clips, fps)];
  }

  drawTransitions(g, r) {
    for (const wdw of this.transWindows(r.track.clips.map((c) => this.clipView(c)))) {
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
      if (xb - xa > 40) { g.fillStyle = "#111"; g.font = "9px 'Segoe UI', sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(t("tr_" + wdw.type), (xa + xb) / 2, y + h / 2, xb - xa - 4); }
    }
  }

  drawThumbs(g, c, media, x0, y, w, h) {
    const scan = this.store.scanNow(media);
    if (!scan) { this.store.scan(media).then((s) => s && this.invalidate()); return; }
    if (!scan.thumbs?.length) return;
    const th = h, tw = Math.max(16, (th * 16) / 9);
    const left = Math.max(x0, HEAD - tw), right = Math.min(x0 + w, this.W);
    const first = Math.max(0, Math.floor((left - x0) / tw));
    for (let i = first; x0 + i * tw < right; i++) {
      const xx = x0 + i * tw;
      const st = c.in + ((xx - x0 + tw / 2) / this.pps) * (c.speed || 1);
      const near = nearest(scan.thumbs, st);
      const im = this.image(`/api/thumb/${media.key}/${near.n}`);
      if (im) g.drawImage(im, xx, y, tw, th);
    }
    if (c.sound && scan.rms?.length) { g.globalAlpha = 0.9; this.drawWave(g, c, media, x0, y + h * 0.55, w, h * 0.45, "rgba(120,255,190,.8)"); g.globalAlpha = 1; }
  }

  drawWave(g, c, media, x0, y, w, h, color) {
    const scan = this.store.scanNow(media);
    if (!scan) { this.store.scan(media).then((s) => s && this.invalidate()); return; }
    if (!scan.rms?.length) return;
    g.fillStyle = color;
    const a = Math.max(x0, HEAD), b = Math.min(x0 + w, this.W);
    const mid = y + h / 2;
    for (let x = Math.floor(a); x < b; x += 2) {
      const st = c.in + ((x - x0) / this.pps) * (c.speed || 1);
      const db = scan.rms[Math.floor(st / scan.rmsStep)] ?? -90;
      const v = Math.max(0, Math.min(1, (db + 54) / 54));
      const hh = Math.max(1, v * h * 0.92);
      g.fillRect(x, mid - hh / 2, 1.5, hh);
    }
  }

  // ---------- hit testing ----------
  rowAt(y) { return this.rows.find((r) => y >= r.y && y < r.y + r.h) || null; }

  hit(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const tm = this.time(x);
    if (y < RULER) {
      const p = this.store.project;
      const mark = x >= HEAD ? (p?.marks || []).find((m) => Math.abs(this.x(m.t) - x) < 6 && y > 10) : null;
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
  snapT(tm) { const fps = this.store.fps; return Math.max(0, Math.round((tm + this.snap([tm], new Set(), false)) * fps) / fps); }

  // ---------- header clicks ----------
  headClick(h) {
    const r = h.row; if (!r) return;
    const tr = r.track, x = h.x;
    const cy = r.y + Math.min(r.h / 2, 14);
    if (Math.abs(h.y - cy) > 10) return;
    const flip = (k, label) => this.store.change((p) => { const tt = p.tracks.find((q) => q.id === tr.id); tt[k] = !tt[k]; }, { label });
    if (Math.abs(x - 36) < 9) return flip("lock", t("hLock"));
    if ((tr.kind === "overlay" || isVideoKind(tr.kind)) && Math.abs(x - 58) < 10) return flip("hide", t("hShow"));
    if (tr.kind !== "overlay") {
      const mx = isVideoKind(tr.kind) ? 78 : 58;
      if (Math.abs(x - mx) < 9) return flip("mute", t("hMute"));
      if (Math.abs(x - (mx + 20)) < 9) return flip("solo", t("hSolo"));
    }
  }

  // Right-click: add or remove tracks.
  trackMenu(e) {
    const h = this.hit(e);
    const tr = h.row?.track;
    this.addTrackMenu(e.clientX, e.clientY, tr);
  }

  addTrackMenu(x, y, tr = null) {
    const add = (kind) => this.store.change((p) => addTrack(p, kind), { label: t("addTrack") });
    const items = [{ label: t("addVideoTrack"), onClick: () => add("layer") }, { label: t("addAudioTrack"), onClick: () => add("audio") }];
    if (tr) {
      const name = this.names?.get(tr.id) || tr.id;
      items.push({ sep: true }, {
        label: t("deleteTrack", { name }), disabled: !canDeleteTrack(tr),
        onClick: () => this.store.change((p) => deleteTrack(p, tr.id), { label: t("deleteTrack", { name }) }),
      });
    }
    contextMenu(x, y, items);
  }

  // ---------- pointer ----------
  down(e) {
    if (e.button === 2) return;
    this.canvas.focus();
    const h = this.hit(e);
    this.canvas.setPointerCapture(e.pointerId);
    const touch = e.pointerType === "touch";
    const tool = this.tool;
    if (h.head) { if (h.y < RULER) this.drag = { mode: "seek" }; else this.headClick(h); return; }
    if (h.ruler) {
      if (h.mark) { this.drag = { mode: "mark", id: h.mark.id, x0: h.x, t0: h.mark.t, moved: false }; this.onSeek(h.mark.t); return; }
      this.drag = { mode: "seek" }; this.onSeek(Math.max(0, this.time(Math.max(HEAD, h.x)))); return;
    }
    if (tool === "hand" || (touch && !h.clip)) { this.drag = { mode: "pan", x0: h.x, s0: this.scroll, moved: false }; return; }
    if (tool === "type") { this.onTypeAt?.(this.snapT(h.t)); return; }
    if (h.trans) { this.store.select(h.trans.selId, e.shiftKey); this.onTransition?.(h.trans); return; }
    if (!h.clip) {
      if (!e.shiftKey) this.store.select([]);
      this.drag = { mode: "seek" };
      this.onSeek(Math.max(0, this.time(h.x)));
      return;
    }
    if (h.row.track.lock) { this.store.select(h.clip.id); this.tellHint(t("trackLocked")); return; }
    if (tool === "razor") {
      const at = this.snapT(h.t);
      this.store.change((p) => {
        const tracks = e.shiftKey ? p.tracks.filter((x) => !x.lock) : [p.tracks.find((x) => x.id === h.row.track.id)];
        for (const tr of tracks) { const c = tr.clips.find((q) => at > q.start && at < q.start + q.dur); if (c) splitClip(tr, c, at); }
      }, { label: t("hRazor") });
      return;
    }
    const id = h.clip.id;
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
    if (!this.drag) {
      let cur = TOOL_CURSOR[this.tool] || "default";
      if (this.tool === "select") cur = h?.edge ? "ew-resize" : h?.clip ? "grab" : h?.ruler ? "col-resize" : "default";
      if (["ripple", "roll", "rate"].includes(this.tool) && !h?.edge) cur = "default";
      this.canvas.style.cursor = cur;
      if (this.tool === "razor" && h?.clip) { this.razorX = this.x(this.snapT(h.t)); this.invalidate(); } else if (this.razorX !== undefined) { this.razorX = undefined; this.invalidate(); }
      return;
    }
    const d = this.drag;
    if (d.mode === "seek") { this.onSeek(Math.max(0, this.time(Math.max(HEAD, h.x)))); return; }
    if (d.mode === "pan") { this.scroll = Math.max(0, d.s0 - (h.x - d.x0) / this.pps); if (Math.abs(h.x - d.x0) > 4) d.moved = true; this.invalidate(); return; }
    let dt = (h.x - d.x0) / this.pps;
    if (Math.abs(h.x - d.x0) > 3 || (d.mode === "move" && Math.abs(h.y - d.y0) > 6)) d.moved = true;
    if (!d.moved) return;
    const p = this.store.project, fps = this.store.fps;
    const fr = (v) => Math.round(v * fps) / fps;
    if (d.mode === "mark") { this.preview = null; this.markPreview = { id: d.id, t: Math.max(0, fr(d.t0 + dt)) }; this.invalidate(); return; }
    const o = d.orig[d.id];
    const exclude = new Set(Object.keys(d.orig));
    const speed = o.speed || 1;
    const lim = sourceLimit(p, o);
    const sorted = Object.values(d.orig).filter((c) => c.trackId === d.track).sort((a, b) => a.start - b.start);
    const prev = sorted.filter((c) => c.start + c.dur <= o.start + 1e-6).pop();
    const next = sorted.find((c) => c.start >= o.start + o.dur - 1e-6);
    if (d.mode === "move") {
      const minStart = Math.min(...Object.values(d.orig).map((c) => c.start));
      dt = Math.max(-minStart, dt);
      if (Math.abs(h.x - d.x0) <= 3) dt = 0;        // straight up or down: keep the time
      else {
        dt += this.snap([o.start + dt, o.start + o.dur + dt], exclude, e.altKey);
        dt = Math.max(-minStart, fr(dt));
      }
      const others = {};
      for (const [cid, c] of Object.entries(d.orig)) others[cid] = { start: c.start + dt };
      this.preview = { id: d.id, start: o.start + dt, others };
      // up or down onto another track of the same kind (video tracks, or sound tracks)
      const to = h.row?.track, from = this.store.trackById(d.track);
      const one = Object.values(d.orig).every((c) => c.trackId === d.track);
      if (to && from && one && to.id !== from.id && !to.lock &&
        ((isVideoKind(to.kind) && isVideoKind(from.kind)) || (isSoundKind(to.kind) && isSoundKind(from.kind)))) this.preview.toTrack = to.id;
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
          const ch = { dur: o.dur - delta, ...(o.in !== undefined ? { in: o.in + delta * speed } : {}) };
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
        const others = { [left.id]: { dur: left.dur + delta }, [right.id]: { start: cut, dur: right.dur - delta, ...(right.in !== undefined ? { in: right.in + delta * (right.speed || 1) } : {}) } };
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

  up(e) {
    const d = this.drag;
    this.drag = null; this.snapX = undefined;
    if (!d) return;
    if (d.mode === "pan" && !d.moved && e.pointerType === "touch") { const h = this.hit(e); this.onSeek(Math.max(0, this.time(h.x))); }
    if (d.mode === "mark") {
      const mp = this.markPreview; this.markPreview = null;
      if (mp && d.moved) this.store.change((p) => { const m = (p.marks || []).find((x) => x.id === mp.id); if (m) m.t = mp.t; }, { label: t("hMarker") });
      this.invalidate();
      return;
    }
    const pv = this.preview;
    this.preview = null;
    if (pv && d.moved) {
      const overwriteAfter = d.mode === "move" || d.mode.startsWith("trim");
      this.store.change((p) => {
        const changed = [];
        if (pv.toTrack) {
          const from = p.tracks.find((x) => x.id === d.track), to = p.tracks.find((x) => x.id === pv.toTrack);
          const ids = new Set([pv.id, ...Object.keys(pv.others || {})]);
          if (from && to) { to.clips.push(...from.clips.filter((c) => ids.has(c.id))); from.clips = from.clips.filter((c) => !ids.has(c.id)); }
        }
        for (const tr of p.tracks) {
          for (const c of tr.clips) {
            if (c.id === pv.id) { Object.assign(c, (({ others, id, ...rest }) => rest)(pv)); changed.push([tr, c]); }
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
    const id = e.dataTransfer.getData("etm/media");
    const h = this.hit(e);
    this.dropAt = null;
    const p = this.store.project;
    const m = p?.media[id];
    if (!m || !h.row) { this.invalidate(); return; }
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
