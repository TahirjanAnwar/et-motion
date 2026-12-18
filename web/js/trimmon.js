// The trim monitor: an edit point (a cut between two clips) shown as two pictures over the Program
// monitor, the last frame of the outgoing clip and the first frame of the incoming one. It trims the
// cut a frame or five at a time, by dragging a picture, or with Alt+arrows: ripple one side (the
// clips after it move along) or roll the cut (both sides change, nothing moves).
import { t } from "./i18n.js";
import { h, toast } from "./dialogs.js";
import { fmtTC } from "./timeline.js";
import { sourceLimit } from "./store.js";
import { isVideoKind } from "./edit.js";

const EPS = 1e-4;
export const TRIM_TYPES = ["out", "roll", "in"];   // ripple out, roll, ripple in

// The cut on `track` nearest to time tm: {trackId, a (clip that ends there), b (clip that starts there), t}.
export function editPointNear(project, track, tm) {
  if (!track) return null;
  const clips = track.clips.slice().sort((x, y) => x.start - y.start);
  let best = null;
  for (const c of clips) for (const x of [c.start, c.start + c.dur]) {
    if (x < EPS && c.start < EPS && x === c.start) continue;           // the very start of the sequence is no cut
    if (best === null || Math.abs(x - tm) < Math.abs(best - tm)) best = x;
  }
  if (best === null) return null;
  return pointAt(track, best);
}

export function pointAt(track, x) {
  const a = track.clips.find((c) => Math.abs(c.start + c.dur - x) < EPS) || null;
  const b = track.clips.find((c) => Math.abs(c.start - x) < EPS) || null;
  if (!a && !b) return null;
  return { trackId: track.id, a: a?.id || null, b: b?.id || null, t: a ? a.start + a.dur : b.start };
}

// Trims the edit point by `frames` (+ = later) and returns the frames it really moved (limits: the
// shot's own length, one frame at least, the clips around it). type: "out" | "in" | "roll".
export function trimPoint(project, ep, type, frames, fps) {
  const tr = project.tracks.find((x) => x.id === ep.trackId);
  if (!tr || tr.lock || !frames) return 0;
  const A = ep.a ? tr.clips.find((c) => c.id === ep.a) : null;
  const B = ep.b ? tr.clips.find((c) => c.id === ep.b) : null;
  const f = 1 / fps;
  const fr = (v) => Math.round(v * fps) / fps;
  let d = frames / fps;
  const after = (x) => tr.clips.filter((c) => c !== A && c !== B && c.start >= x - EPS);
  const before = (x) => tr.clips.filter((c) => c !== A && c !== B && c.start + c.dur <= x + EPS);
  const roomA = (c) => (c.in === undefined || sourceLimit(project, c) === Infinity ? Infinity : (sourceLimit(project, c) - c.in) / (c.speed || 1) - c.dur);
  const roomB = (c) => (c.in === undefined ? Infinity : c.in / (c.speed || 1));
  if (type === "out") {
    if (!A) return 0;
    d = Math.max(d, f - A.dur);
    d = Math.min(d, roomA(A));
    if (Math.abs(d) < EPS / 10) return 0;
    const end = A.start + A.dur;
    for (const c of tr.clips) if (c !== A && c.start >= end - EPS) c.start = fr(c.start + d);
    A.dur = fr(A.dur + d);
  } else if (type === "in") {
    if (!B) return 0;
    d = Math.min(d, B.dur - f);
    d = Math.max(d, -roomB(B));
    if (Math.abs(d) < EPS / 10) return 0;
    const end = B.start + B.dur;
    if (B.in !== undefined) B.in = Math.max(0, Math.round((B.in + d * (B.speed || 1)) * 1e4) / 1e4);
    B.dur = fr(B.dur - d);
    for (const c of tr.clips) if (c !== B && c !== A && c.start >= end - EPS) c.start = fr(c.start - d);
  } else {
    const x = ep.t;
    let lo = -Infinity, hi = Infinity;
    if (A) { lo = Math.max(lo, f - A.dur); hi = Math.min(hi, roomA(A)); }
    else { const p = before(x).reduce((m, c) => Math.max(m, c.start + c.dur), 0); lo = Math.max(lo, p - x); }
    if (B) { hi = Math.min(hi, B.dur - f); lo = Math.max(lo, -roomB(B)); }
    else { const n = after(x).reduce((m, c) => Math.min(m, c.start), Infinity); hi = Math.min(hi, n - x); }
    d = Math.max(lo, Math.min(hi, d));
    if (Math.abs(d) < EPS / 10) return 0;
    if (A) A.dur = fr(A.dur + d);
    if (B) {
      if (B.in !== undefined) B.in = Math.max(0, Math.round((B.in + d * (B.speed || 1)) * 1e4) / 1e4);
      B.start = fr(B.start + d); B.dur = fr(B.dur - d);
    }
  }
  return Math.round(d * fps);
}

export class TrimMonitor {
  constructor(viewerEl, store, { viewer, timeline, mediaUrl, addTransition }) {
    this.host = viewerEl; this.store = store; this.viewer = viewer; this.timeline = timeline;
    this.mediaUrl = mediaUrl; this.addTransition = addTransition;
    this.ep = null; this.type = "roll"; this.shift = { out: 0, in: 0 };
    this.isOpen = false;
    store.on?.("change", () => { if (this.isOpen && !this.busy) this.refresh(); });
  }

  // Opens at the cut nearest the playhead (on the selected clip's track, else V1), or at `at`.
  open(at = null) {
    const p = this.store.project;
    if (!p) return;
    let ep = at;
    if (!ep) {
      const s = (this.store.selected?.() || [])[0];
      const selTrack = s && isVideoKind(s.track.kind) ? s.track : null;
      const track = selTrack || p.tracks.find((x) => x.kind === "video");
      ep = editPointNear(p, track, this.viewer.t);
    }
    if (!ep) { toast(t("noEditPoint")); return; }
    this.ep = ep; this.shift = { out: 0, in: 0 };
    if (!this.isOpen) this.build();
    this.isOpen = true;
    this.viewer.pause();
    this.viewer.seek(ep.t);
    this.refresh();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.stopAround();
    this.el?.remove();
    this.el = null;
    this.timeline.trimPoint = null;
    this.timeline.invalidate?.();
  }

  cycleType() { if (!this.isOpen) { this.open(); return; } this.setType(TRIM_TYPES[(TRIM_TYPES.indexOf(this.type) + 1) % 3]); }
  setType(k) { this.type = k; this.refresh(); }

  trim(frames) {
    if (!this.isOpen) { this.open(); if (!this.isOpen) return; }
    const p = this.store.project, fps = this.store.fps;
    let moved = 0;
    this.busy = true;
    this.store.change((pp) => { moved = trimPoint(pp, this.ep, this.type, frames, fps); }, { label: t("trimEdit") });
    this.busy = false;
    if (!moved) { this.flash(); this.refresh(); return; }
    if (this.type === "roll") { this.ep = { ...this.ep, t: Math.round((this.ep.t + moved / fps) * fps) / fps }; this.shift.out += moved; this.shift.in += moved; }
    else if (this.type === "out") { this.ep = { ...this.ep, t: Math.round((this.ep.t + moved / fps) * fps) / fps }; this.shift.out += moved; }
    else this.shift.in += moved;
    this.viewer.seek(this.ep.t);
    this.refresh();
    void p;
  }

  flash() { this.el?.classList.add("limit"); setTimeout(() => this.el?.classList.remove("limit"), 220); }

  build() {
    const b = (label, title, fn, cls = "") => h("button", { class: "tm-btn " + cls, title, onclick: fn }, label);
    this.picA = h("div", { class: "tm-pic", "data-side": "out" });
    this.picB = h("div", { class: "tm-pic", "data-side": "in" });
    this.nameA = h("div", { class: "tm-name" }); this.nameB = h("div", { class: "tm-name" });
    this.tcA = h("span", { class: "tc", dir: "ltr" }); this.tcB = h("span", { class: "tc", dir: "ltr" });
    this.shA = h("span", { class: "tm-shift", dir: "ltr" }); this.shB = h("span", { class: "tm-shift", dir: "ltr" });
    this.typeBtns = TRIM_TYPES.map((k) => b(t("trim_" + k), t("trim_" + k + "_hint"), () => this.setType(k), "tm-type"));
    const mid = h("div", { class: "tm-mid", title: t("trim_roll_hint"), onclick: () => this.setType("roll") });
    this.el = h("div", { class: "trim-mon" },
      h("div", { class: "tm-head" }, this.nameA, this.nameB),
      h("div", { class: "tm-pics" }, this.picA, mid, this.picB),
      h("div", { class: "tm-info", dir: "ltr" }, h("span", {}, this.tcA, this.shA), h("span", {}, this.shB, this.tcB)),
      h("div", { class: "tm-bar" },
        h("div", { class: "tm-types" }, ...this.typeBtns),
        h("div", { class: "tm-steps", dir: "ltr" },
          b("−5", t("trimBack5"), () => this.trim(-5)), b("−1", t("trimBack1"), () => this.trim(-1)),
          b("▶", t("playAround"), () => this.playAround(), "tm-play"),
          b("+1", t("trimFwd1"), () => this.trim(1)), b("+5", t("trimFwd5"), () => this.trim(5))),
        h("div", { class: "tm-right" },
          b(t("addTransitionHere"), t("k_defaultTrans"), () => this.transitionHere()),
          b("✕", t("close"), () => this.close(), "tm-close"))));
    for (const [pic, side] of [[this.picA, "out"], [this.picB, "in"]]) {
      pic.onpointerdown = (e) => {
        if (e.button !== 0) return;
        this.setType(side);
        pic.setPointerCapture(e.pointerId);
        let x0 = e.clientX, acc = 0;
        pic.onpointermove = (ev) => {
          acc += ev.clientX - x0; x0 = ev.clientX;
          const step = ev.shiftKey ? 2 : 6;      // pixels per frame
          const n = Math.trunc(acc / step);
          if (n) { acc -= n * step; this.trim(n); }
        };
        pic.onpointerup = () => { pic.onpointermove = null; pic.onpointerup = null; };
      };
    }
    this.host.append(this.el);
  }

  // shows a frame of a clip in a picture box (video seeks, a still shows itself, nothing = black)
  show(box, clip, srcT) {
    const p = this.store.project;
    const m = clip ? p.media[clip.media] : null;
    let v = box.firstElementChild;
    if (!m || (m.kind !== "video" && m.kind !== "image")) {
      box.replaceChildren(h("div", { class: "tm-empty" }, clip ? clip.text1 || t("title") : t("gap")));
      return;
    }
    const url = this.mediaUrl(m);
    if (m.kind === "image") {
      if (!(v instanceof HTMLImageElement) || v.dataset.src !== url) { v = h("img", { src: url, "data-src": url }); box.replaceChildren(v); }
      return;
    }
    if (!(v instanceof HTMLVideoElement) || v.dataset.src !== url) {
      v = h("video", { muted: true, preload: "auto", playsinline: true, "data-src": url });
      v.src = url; box.replaceChildren(v);
    }
    const go = () => { try { v.currentTime = Math.max(0, srcT); } catch { /* not ready */ } };
    if (v.readyState >= 1) go(); else v.addEventListener("loadedmetadata", go, { once: true });
  }

  refresh() {
    if (!this.isOpen || !this.el) return;
    const p = this.store.project, fps = this.store.fps;
    const tr = p.tracks.find((x) => x.id === this.ep.trackId);
    if (!tr) { this.close(); return; }
    const A = this.ep.a ? tr.clips.find((c) => c.id === this.ep.a) : null;
    const B = this.ep.b ? tr.clips.find((c) => c.id === this.ep.b) : null;
    if (!A && !B) { this.close(); return; }
    // the cut may have moved (undo / redo): follow the clips
    this.ep.t = A ? A.start + A.dur : B.start;
    const name = (c) => (c ? (p.media[c.media]?.name || c.text1 || t("title")) : t("gap"));
    const label = tr.name || tr.id.toUpperCase();
    this.nameA.textContent = `${t("trimOut")}: ${name(A)} (${label})`;
    this.nameB.textContent = `${t("trimIn")}: ${name(B)} (${label})`;
    const sp = (c) => c.speed || 1;
    this.show(this.picA, A, A ? (A.in || 0) + (A.dur - 1 / fps) * sp(A) : 0);
    this.show(this.picB, B, B ? B.in || 0 : 0);
    this.tcA.textContent = A ? fmtTC(A.start + A.dur, fps) : "—";
    this.tcB.textContent = B ? fmtTC(B.start, fps) : "—";
    const sh = (n) => (n > 0 ? "+" + n : String(n));
    this.shA.textContent = sh(this.shift.out); this.shB.textContent = sh(this.shift.in);
    this.picA.classList.toggle("on", this.type === "out" || this.type === "roll");
    this.picB.classList.toggle("on", this.type === "in" || this.type === "roll");
    this.typeBtns.forEach((btn, i) => btn.classList.toggle("on", TRIM_TYPES[i] === this.type));
    this.timeline.trimPoint = { trackId: this.ep.trackId, t: this.ep.t, type: this.type };
    this.timeline.invalidate?.();
  }

  // plays two seconds before and after the cut, then goes back to it
  playAround(pre = 2, post = 2) {
    if (!this.isOpen) return;
    this.stopAround();
    const cut = this.ep.t;
    this.el.classList.add("playing");
    this.viewer.seek(Math.max(0, cut - pre));
    this.viewer.play();
    const tick = () => {
      if (!this.isOpen) return;
      if (!this.viewer.playing || this.viewer.t >= cut + post) { this.stopAround(); this.viewer.pause(); this.viewer.seek(this.ep.t); return; }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  stopAround() { cancelAnimationFrame(this.raf); this.el?.classList.remove("playing"); }

  transitionHere() {
    if (!this.ep.a || !this.ep.b) { toast(t("needTwoClips")); return; }
    this.addTransition(this.ep);
    this.refresh();
  }
}
