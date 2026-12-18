// Source monitor (mark In/Out on a file, then insert or overwrite it into the sequence), the Program
// monitor's scrub bar, Lumetri Scopes (waveform, RGB parade, vectorscope, histogram) and the Audio
// Track Mixer.
import { cf } from "./ui.js";
import { h } from "./dialogs.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { fmtTC } from "./timeline.js";
import { overwrite, newClipId } from "./store.js";
import { rippleOpen, MARK_COLORS } from "./edit.js";
import { attach, resume } from "./meter.js";

// ---------- a scrub bar: playhead, In/Out, markers ----------
export class ScrubBar {
  constructor(el, { duration, time, seek, io, marks, fps }) {
    this.el = el; this.o = { duration, time, seek, io, marks, fps };
    this.c = h("canvas"); el.append(this.c);
    this.g = this.c.getContext("2d");
    new ResizeObserver(() => this.draw()).observe(el);
    this.c.addEventListener("pointerdown", (e) => {
      this.c.setPointerCapture(e.pointerId);
      const go = (ev) => { const r = this.c.getBoundingClientRect(); this.o.seek(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * this.o.duration()); };
      go(e);
      const up = () => { this.c.removeEventListener("pointermove", go); this.c.removeEventListener("pointerup", up); };
      this.c.addEventListener("pointermove", go); this.c.addEventListener("pointerup", up);
    });
  }
  draw() {
    const r = this.el.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    const W = Math.max(10, r.width), H = Math.max(8, r.height);
    if (this.c.width !== Math.round(W * d)) { this.c.width = Math.round(W * d); this.c.height = Math.round(H * d); }
    const g = this.g; g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, W, H);
    // FilmCraft's monitor ruler: markers on top, ticks underneath, the playhead as a blue tag
    const pad = 8, U = W - pad * 2;
    const D = Math.max(0.001, this.o.duration());
    const x = (s) => pad + (s / D) * U;
    const fps = this.o.fps?.() || 25;
    const major = [1 / fps, 5 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find((st) => (st / D) * U >= 120) || 3600;
    const minor = major / 4;
    const base = H - 3;
    g.fillStyle = "#6c6c6c";
    for (let s2 = 0; s2 <= D + 1e-9; s2 += minor) { const xx = Math.round(x(s2)); const big = Math.abs(s2 / major - Math.round(s2 / major)) < 1e-6; g.fillRect(xx, base - (big ? 9 : 4), 1, big ? 9 : 4); }
    const io = this.o.io?.();
    if (io && io.out > io.in) { g.fillStyle = "rgba(88,149,236,.4)"; g.fillRect(x(io.in), base - 12, x(io.out) - x(io.in), 12); }
    const tag = (xx, y0, hh, col) => { g.fillStyle = col; g.beginPath(); g.moveTo(xx - 5, y0); g.lineTo(xx + 5, y0); g.lineTo(xx + 5, y0 + hh - 5); g.lineTo(xx, y0 + hh); g.lineTo(xx - 5, y0 + hh - 5); g.closePath(); g.fill(); };
    for (const m of this.o.marks?.() || []) tag(x(m.t), 1, 12, MARK_COLORS[m.color] || MARK_COLORS.green);
    const px = x(this.o.time());
    g.fillStyle = "#5895ec";
    g.fillRect(Math.round(px), 14, 1, H - 14);
    tag(px, 12, 14, "#5895ec");
  }
}

// ---------- Source monitor ----------
export class SourceMonitor {
  constructor(el, store, { getTime, seekProgram }) {
    this.el = el; this.store = store; this.getTime = getTime; this.seekProgram = seekProgram;
    this.media = null; this.marks = new Map();   // media id -> {in, out}
    this.v = h("video", { playsinline: true, preload: "auto", class: "src-video" });
    this.img = h("img", { class: "src-img", alt: "" });
    attach(this.v, { raw: true });
    this.view = h("div", { class: "src-view" }, this.v, this.img, h("div", { class: "empty-hint" }, t("sourceHint")));
    this.name = h("span", { class: "src-name", dir: "auto" });
    this.tc = h("span", { class: "tc blue big", dir: "ltr" }, "00:00:00:00");
    this.dur = h("span", { class: "tc big", dir: "ltr" }, "00:00:00:00");
    this.inout = h("span", { class: "tc dim", dir: "ltr" });
    const scrubEl = h("div", { class: "scrub" });
    const btn = (ic, title, fn, size = 16) => h("button", { class: "icon-btn", title, onclick: fn, html: icon(ic, size) });
    this.playBtn = btn("play", t("play"), () => this.toggle(), 18);
    this.playBtn.classList.add("play");
    el.append(h("div", { class: "src mon" }, this.view,
      h("div", { class: "mon-bar" }, this.tc, this.name, h("div", { class: "spacer" }), this.inout, this.dur), scrubEl,
      h("div", { class: "transport" }, h("div", { class: "tp-side" }), h("div", { class: "tp-mid" },
        btn("markIn", t("markIn") + " (I)", () => this.markIn()), btn("markOut", t("markOut") + " (O)", () => this.markOut()),
        btn("goIn", t("goToIn"), () => this.seek(this.io()?.in ?? 0)),
        btn("stepBack", t("frameBack"), () => this.step(-1)), this.playBtn, btn("stepFwd", t("frameFwd"), () => this.step(1)),
        btn("goOut", t("goToOut"), () => this.seek(this.io()?.out ?? this.length())),
        btn("insert", t("insertHelp") + " (,)", () => this.edit(true)), btn("overwrite", t("overwriteHelp") + " (.)", () => this.edit(false))),
      h("div", { class: "tp-side end" }))));
    this.scrub = new ScrubBar(scrubEl, { duration: () => this.length(), time: () => this.now(), seek: (s) => this.seek(s), io: () => this.io(), fps: () => this.fps() });
    this.v.addEventListener("timeupdate", () => this.update());
    this.v.addEventListener("seeked", () => this.update());
    this.v.addEventListener("play", () => { this.playBtn.innerHTML = icon("pause", 18); const tick = () => { this.update(); if (!this.v.paused) requestAnimationFrame(tick); }; tick(); });
    this.v.addEventListener("pause", () => { this.playBtn.innerHTML = icon("play", 18); this.update(); });
    this.show();
  }

  fps() { return Math.round(this.media?.fps || this.store.fps); }
  length() { return this.media?.kind === "image" ? 4 : this.media?.duration || 0; }
  now() { return this.media?.kind === "video" || this.media?.kind === "audio" ? this.v.currentTime : 0; }
  io() { return this.media ? this.marks.get(this.media.id) : null; }

  open(m) {
    this.media = m;
    const url = `/api/media/${this.store.project.id}/${m.id}` + (m.nest ? `?k=${m.key}` : "");
    if (m.kind === "image") { this.img.src = url; this.v.removeAttribute("src"); }
    else { this.v.src = url; this.img.removeAttribute("src"); }
    this.name.textContent = m.name;
    this.show();
    this.onOpen?.();
  }
  show() {
    const k = this.media?.kind;
    this.v.style.display = k === "video" || k === "audio" ? "" : "none";
    this.img.style.display = k === "image" ? "" : "none";
    this.view.querySelector(".empty-hint").style.display = this.media ? "none" : "";
    this.update();
  }
  update() {
    const f = this.fps();
    this.tc.textContent = fmtTC(this.now(), f);
    this.dur.textContent = fmtTC(this.length(), f);
    const io = this.io();
    this.inout.textContent = io ? `${fmtTC(io.in ?? 0, f)} – ${fmtTC(io.out ?? this.length(), f)}` : "";
    this.scrub.draw();
  }
  toggle() { if (!this.media || this.media.kind === "image") return; resume(); this.v.paused ? this.v.play().catch(() => {}) : this.v.pause(); }
  shuttle(rate) { if (!this.media || this.media.kind === "image") return; if (!rate) { this.v.pause(); return; } if (rate > 0) { this.v.playbackRate = rate; this.v.play().catch(() => {}); } else { this.v.pause(); this.v.currentTime = Math.max(0, this.v.currentTime - 0.5 * -rate); } }
  step(n) { if (!this.media || this.media.kind === "image") return; this.v.pause(); this.v.currentTime = Math.max(0, Math.min(this.length(), this.v.currentTime + n / this.fps())); }
  seek(s) { if (this.media && this.media.kind !== "image") this.v.currentTime = s; this.update(); }
  markIn() { if (!this.media) return; const io = { ...(this.io() || {}) }; io.in = this.now(); if (io.out !== undefined && io.out <= io.in) delete io.out; this.marks.set(this.media.id, io); this.update(); }
  markOut() { if (!this.media) return; const io = { ...(this.io() || {}) }; io.out = this.now() || this.length(); if (io.in !== undefined && io.in >= io.out) delete io.in; this.marks.set(this.media.id, io); this.update(); }
  clearIO() { if (this.media) this.marks.delete(this.media.id); this.update(); }

  // Insert (later clips move right) or overwrite at the playhead, on V1 (pictures) or A1 (sound).
  edit(insert) {
    const m = this.media;
    if (!m) return;
    const fps = this.store.fps, io = this.io() || {};
    const a = io.in ?? 0, b = io.out ?? this.length();
    const dur = Math.max(1 / fps, Math.floor((b - a) * fps) / fps);
    const at = this.store.snapFrame(this.getTime());
    this.store.change((p) => {
      const tr = p.tracks.find((x) => x.kind === (m.kind === "audio" ? "audio" : "video"));
      if (!tr || tr.lock) return;
      if (insert) for (const x of p.tracks) if (!x.lock) rippleOpen(x, at, dur);
      const clip = { id: newClipId(), media: m.id, start: at, dur, in: m.kind === "image" ? undefined : a };
      if (tr.kind === "video") { clip.speed = 1; if (m.audio) clip.sound = true; }
      overwrite(tr, clip);
    }, { label: insert ? t("insert") : t("overwrite") });
    this.seekProgram?.(at + dur);
  }
}

// ---------- Lumetri Scopes ----------
export class Scopes {
  constructor(el, { source, visible }) {
    this.el = el; this.source = source; this.visible = visible;
    this.cvs = ["waveform", "parade", "vector", "histogram"].map((k) => h("canvas", { class: "scope", "data-k": k, width: 512, height: 256 }));
    this.mode = "all";
    el.append(h("div", { class: "scopes" },
      h("div", { class: "scope-bar" }, h("span", { class: "dim" }, t("scopesHelp"))),
      h("div", { class: "scope-grid" }, ...this.cvs.map((c, i) => h("div", { class: "scope-cell" }, h("span", { class: "scope-name" }, t(["sWaveform", "sParade", "sVector", "sHisto"][i])), c)))));
    this.small = document.createElement("canvas"); this.small.width = 256; this.small.height = 144;
    this.last = 0;
  }
  update(force = false) {
    if (!this.visible()) return;
    const now = performance.now();
    if (!force && now - this.last < 120) return;
    this.last = now;
    const src = this.source();
    if (!src || !src.width) return;
    const sg = this.small.getContext("2d", { willReadFrequently: true });
    sg.drawImage(src, 0, 0, 256, 144);
    const d = sg.getImageData(0, 0, 256, 144).data;
    this.waveform(d, false); this.waveform(d, true); this.vector(d); this.histo(d);
  }
  grid(g, W, H, lines) {
    g.fillStyle = "#0b0b0b"; g.fillRect(0, 0, W, H);
    g.strokeStyle = "#262626"; g.lineWidth = 1; g.font = cf("9px 'Segoe UI', sans-serif"); g.fillStyle = "#555";
    for (const v of lines) { const y = H - (v / 100) * H; g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(W, y + 0.5); g.stroke(); g.fillText(String(v), 2, Math.max(9, y - 2)); }
  }
  waveform(d, parade) {
    const c = this.cvs[parade ? 1 : 0], g = c.getContext("2d"), W = c.width, H = c.height;
    this.grid(g, W, H, [0, 25, 50, 75, 100]);
    const img = g.getImageData(0, 0, W, H), o = img.data;
    const plot = (x, v, rgb) => { const y = H - 1 - Math.round(v * (H - 1)); const i = (y * W + x) * 4; o[i] = Math.min(255, o[i] + rgb[0]); o[i + 1] = Math.min(255, o[i + 1] + rgb[1]); o[i + 2] = Math.min(255, o[i + 2] + rgb[2]); };
    for (let y = 0; y < 144; y++) for (let x = 0; x < 256; x++) {
      const i = (y * 256 + x) * 4, r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
      if (!parade) plot(Math.floor((x / 256) * W), 0.2126 * r + 0.7152 * gg + 0.0722 * b, [40, 70, 40]);
      else { const third = W / 3, px = Math.floor((x / 256) * third); plot(px, r, [70, 18, 18]); plot(Math.floor(px + third), gg, [18, 70, 18]); plot(Math.floor(px + 2 * third), b, [25, 35, 90]); }
    }
    g.putImageData(img, 0, 0);
  }
  vector(d) {
    const c = this.cvs[2], g = c.getContext("2d"), W = c.width, H = c.height, R = H / 2 - 8, cx = W / 2, cy = H / 2;
    g.fillStyle = "#0b0b0b"; g.fillRect(0, 0, W, H);
    g.strokeStyle = "#2a2a2a"; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
    // targets for the 75% colour bars, and the skin tone line
    const uv = (r, gg, b) => [-0.1146 * r - 0.3854 * gg + 0.5 * b, 0.5 * r - 0.4542 * gg - 0.0458 * b];
    g.font = cf("9px 'Segoe UI', sans-serif"); g.fillStyle = "#666";
    for (const [n, col] of [["R", [0.75, 0, 0]], ["Mg", [0.75, 0, 0.75]], ["B", [0, 0, 0.75]], ["Cy", [0, 0.75, 0.75]], ["G", [0, 0.75, 0]], ["Yl", [0.75, 0.75, 0]]]) {
      const [u, v] = uv(...col); const x = cx + u * 2 * R, y = cy - v * 2 * R; g.strokeStyle = "#555"; g.strokeRect(x - 4, y - 4, 8, 8); g.fillText(n, x + 6, y + 3);
    }
    g.strokeStyle = "#4a3a2a"; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(-2.15) * R, cy + Math.sin(-2.15) * R); g.stroke();
    const img = g.getImageData(0, 0, W, H), o = img.data;
    for (let i = 0; i < d.length; i += 8) {
      const r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
      const [u, v] = uv(r, gg, b);
      const x = Math.round(cx + u * 2 * R), y = Math.round(cy - v * 2 * R);
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const k = (y * W + x) * 4;
      o[k] = Math.min(255, o[k] + 30 + r * 40); o[k + 1] = Math.min(255, o[k + 1] + 30 + gg * 40); o[k + 2] = Math.min(255, o[k + 2] + 30 + b * 40);
    }
    g.putImageData(img, 0, 0);
  }
  histo(d) {
    const c = this.cvs[3], g = c.getContext("2d"), W = c.width, H = c.height;
    g.fillStyle = "#0b0b0b"; g.fillRect(0, 0, W, H);
    const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    for (let i = 0; i < d.length; i += 4) { bins[0][d[i]]++; bins[1][d[i + 1]]++; bins[2][d[i + 2]]++; }
    const max = Math.max(1, ...bins.map((b) => Math.max(...b.slice(2, 254))));
    g.globalCompositeOperation = "lighter";
    ["#c0392b", "#27ae60", "#2f6fd6"].forEach((col, ch) => {
      g.fillStyle = col; g.beginPath(); g.moveTo(0, H);
      for (let i = 0; i < 256; i++) g.lineTo((i / 255) * W, H - Math.min(1, bins[ch][i] / max) * (H - 6));
      g.lineTo(W, H); g.closePath(); g.globalAlpha = 0.65; g.fill(); g.globalAlpha = 1;
    });
    g.globalCompositeOperation = "source-over";
  }
}

// ---------- Audio Track Mixer ----------
export class AudioMixer {
  constructor(el, store) {
    this.el = el; this.store = store; this.editing = false;
    store.on("change", () => { if (!this.editing) this.render(); });
  }
  render() {
    const p = this.store.project, el = this.el;
    el.replaceChildren();
    if (!p) return;
    // video tracks (their camera sound) from V1 up, then the sound tracks
    const vids = [...p.tracks.filter((x) => x.kind === "video"), ...p.tracks.filter((x) => x.kind === "layer").reverse()];
    const tracks = [...vids, ...p.tracks.filter((x) => x.kind === "audio" || x.kind === "music")];
    const name = { v1: t("tCameraSound"), a1: t("tSound"), m1: t("tMusic") };
    const strips = h("div", { class: "mixer" });
    let n = 1;
    for (const tr of tracks) {
      const vi = vids.indexOf(tr);
      const label = vi >= 0 ? "V" + (vi + 1) : "A" + n++;
      if (vi > 0 && !name[tr.id]) name[tr.id] = t("tCameraSound");
      const fader = h("input", { type: "range", min: -60, max: 6, step: 0.5, value: tr.vol || 0, class: "fader", orient: "vertical" });
      const val = h("span", { class: "val" }, `${(tr.vol || 0) > 0 ? "+" : ""}${tr.vol || 0} dB`);
      let snap = null;
      fader.addEventListener("pointerdown", () => { snap = this.store.beginEdit(); this.editing = true; });
      fader.addEventListener("input", () => { const v = Number(fader.value); val.textContent = `${v > 0 ? "+" : ""}${v} dB`; this.store.change((pp) => { pp.tracks.find((x) => x.id === tr.id).vol = v; }, { undo: false }); });
      fader.addEventListener("change", () => { this.store.endEdit(snap, t("hVolume")); snap = null; this.editing = false; });
      fader.addEventListener("dblclick", () => this.store.change((pp) => { pp.tracks.find((x) => x.id === tr.id).vol = 0; }, { label: t("hVolume") }));
      const tog = (k, letter, cls) => h("button", { class: "ms " + cls + (tr[k] ? " on" : ""), onclick: () => this.store.change((pp) => { const x = pp.tracks.find((q) => q.id === tr.id); x[k] = !x[k]; }, { label: t(k === "mute" ? "hMute" : "hSolo") }) }, letter);
      strips.append(h("div", { class: "strip" }, h("div", { class: "strip-name" }, label), h("div", { class: "dim small strip-desc" }, name[tr.id] || tr.name || ""),
        val, h("div", { class: "fader-wrap" }, fader), h("div", { class: "row" }, tog("mute", "M", "m"), tog("solo", "S", "s"))));
    }
    el.append(h("div", { class: "hint pad-x" }, t("mixerHelp")), strips);
  }
}
