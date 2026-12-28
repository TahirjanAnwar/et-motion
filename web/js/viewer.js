// The Program monitor: plays the timeline live (video elements + WebGL grade + overlay canvas + sound),
// or plays the rendered preview file ("exact preview") when it is up to date.
import { PictureGL } from "./gl.js";
import { gradeStack, bakeLut, stackLuts, spatial, parseCube, TRANSITIONS, colorStages } from "./grade.js";
import { windowPass, lutPass, vignettePass } from "./fxgl.js";
import { motionAt, opacityAt, volAt, motionKeyed, fxAt, fxKeyed, liveParts, cropAt, srcTimeOf, speedAt, realSpeed } from "./keyframes.js";
import { stabOf, stabBox, stabAt } from "./stab.js";
import { matteOf, eraseOf, matteLevels, seqIndex, skyOf, skyGains, skyFit, skyCentre, relightOf, lightParams } from "./aifx.js";
import { drawOverlays, drawBars, loadFonts, overlayClips, lightMoments, hasLight, putLight } from "./fx.js";
import { hasMasks, maskAlpha, maskSig } from "./masks.js";
import { nestSounds } from "./nest.js";
import { duckGainJs, soundRanges } from "./sound.js";
import { attach, resume, setClipFx, updateMix } from "./meter.js";
import { transitionWindows, edgeWindows, trackGain, videoTracks, lookFor, fitOf, timelineNodes } from "./edit.js";
import { colorFx, picFx } from "./effects.js";

const POOL = 8;
const PUSH_ZOOM = 0.07;
const PRE = 0.3;            // seconds a clip starts to play (unseen) before its cut, so its first frames are there
const QUICK_LUT = 17;       // the size of the quick colour table shown until the full one is baked
const dbToGain = (db) => Math.pow(10, (db || 0) / 20);

export class Viewer {
  constructor(el, store) {
    this.el = el; this.store = store;
    this.t = 0; this.playing = false; this.zoomLevel = 0;   // 0 = fit
    this.pan = { x: 0, y: 0 };                               // the picture moved in the monitor (pixels)
    this.zoomListeners = new Set();
    this.wrap = document.createElement("div"); this.wrap.className = "viewer-frame";
    this.glCanvas = document.createElement("canvas"); this.glCanvas.className = "viewer-gl";
    this.ovCanvas = document.createElement("canvas"); this.ovCanvas.className = "viewer-ov";
    this.exact = document.createElement("video"); this.exact.className = "viewer-exact"; this.exact.playsInline = true; this.exact.preload = "auto";
    attach(this.exact, { raw: true });
    this.wrap.append(this.glCanvas, this.exact, this.ovCanvas);
    el.appendChild(this.wrap);
    this.zoomPan();
    this.gl = new PictureGL(this.glCanvas);
    this.pool = [];
    for (let i = 0; i < POOL; i++) {
      const v = document.createElement("video");
      v.muted = true; v.playsInline = true; v.preload = "auto"; v.className = "pool-video";
      // A big HEVC frame can reach the GPU a little after "seeked"/"loadeddata": draw again when the
      // frame is really shown, and once more a moment later.
      const again = () => { this.requestDraw(); setTimeout(() => this.requestDraw(), 120); setTimeout(() => this.requestDraw(), 400); };
      v.addEventListener("seeked", again);
      v.addEventListener("loadeddata", again);
      const slot = { v, clip: null, src: "", lag: 0 };
      // a new frame of a clip on screen: while playing the next loop() draws it
      if (v.requestVideoFrameCallback) { const cb = () => { if (!this.playing) this.requestDraw(); else if (this.activeIds?.includes(slot.clip)) this.fresh = true; v.requestVideoFrameCallback(cb); }; v.requestVideoFrameCallback(cb); }
      else this.noFrameInfo = true;
      // how long a jump takes on this element: the next jump while playing aims that much ahead
      v.addEventListener("seeking", () => { slot.jump = performance.now(); });
      v.addEventListener("seeked", () => { if (slot.jump) slot.lag = Math.min(0.6, slot.lag * 0.5 + ((performance.now() - slot.jump) / 1000) * 0.5); slot.jump = 0; });
      el.appendChild(v);
      attach(v);
      this.pool.push(slot);
    }
    this.images = new Map();
    this.stabs = new Map();
    this.seqs = new Map();                 // Remove Background / Object results: key → meta | "loading" | "bad"
    this.skyFits = new Map();              // Replace Sky: the sky picture's size per result and settings
    this.seqImgs = new Map();              // "key/n" → Image (the most recent 400)
    this.audios = new Map();
    this.userLuts = new Map();
    this.exactInfo = null; this.useExact = false;
    this.listeners = new Set(); this.drawListeners = new Set();
    loadFonts().then(() => this.requestDraw());
    new ResizeObserver(() => this.resize()).observe(el);
    this.kept = new Map();                 // things worked out from the project, until it changes (keep())
    this.luts = { asked: new Set(), none: new Set(), now: [], ahead: [], busy: null, sent: new Set() };
    this.gl.onReady(() => this.requestDraw());
    store.on("change", (ev) => { this.exactStale(); this.requestDraw(); updateMix(store.project); if (!ev?.live) this.warmSoon(); });
    store.on("load", () => { this.stopAll(); this.t = 0; this.exactInfo = null; this.useExact = false; this.requestDraw(); });
  }

  // A value worked out from the project, kept until the project changes: the loop needs the same ones for
  // every frame.
  keep(key, make) {
    if (this.keptV !== this.store.version || this.keptP !== this.store.project) { this.kept.clear(); this.keptV = this.store.version; this.keptP = this.store.project; }
    if (this.kept.has(key)) return this.kept.get(key);
    const v = make();
    this.kept.set(key, v);
    return v;
  }

  onTime(fn) { this.listeners.add(fn); }
  onDraw(fn) { this.drawListeners.add(fn); }
  tell() { for (const fn of this.listeners) fn(this.t, this.playing); }

  setZoom(z) {
    this.zoomLevel = z; if (!z) this.pan = { x: 0, y: 0 };
    this.el.classList.toggle("zoomed", !!z); this.resize();
    for (const fn of this.zoomListeners) fn(z);
  }
  onZoom(fn) { this.zoomListeners.add(fn); }

  // Like the big editors: the mouse wheel over the monitor zooms in and out around the pointer, and
  // dragging with the wheel pressed (middle button) moves the picture. Fit (zoom menu) puts it back.
  zoomPan() {
    const el = this.el;
    const shown = () => this.wrap.getBoundingClientRect();
    el.addEventListener("wheel", (e) => {
      const p = this.store.project; if (!p || e.ctrlKey) return;
      e.preventDefault();
      const dpr = window.devicePixelRatio || 1, r0 = shown();
      const z0 = this.zoomLevel || (r0.width * dpr) / p.settings.width;          // fit, as a zoom level
      const z = Math.max(0.05, Math.min(4, z0 * Math.pow(1.0015, -e.deltaY)));
      if (Math.abs(z - z0) < 1e-4) return;
      // the point under the pointer stays where it is
      const er = el.getBoundingClientRect();
      const cx = e.clientX - (er.left + er.width / 2), cy = e.clientY - (er.top + er.height / 2);
      const k = z / z0;
      this.pan = { x: cx - (cx - this.pan.x) * k, y: cy - (cy - this.pan.y) * k };
      this.setZoom(Math.round(z * 1000) / 1000);
    }, { passive: false });
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 1) return;
      e.preventDefault();                       // no browser auto-scroll
      try { el.setPointerCapture(e.pointerId); } catch { /* not a live pointer */ }
      el.classList.add("panning");
      const x0 = e.clientX, y0 = e.clientY, p0 = { ...this.pan };
      const mv = (ev) => { this.pan = { x: p0.x + ev.clientX - x0, y: p0.y + ev.clientY - y0 }; this.placePan(); };
      const up = () => { el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", up); el.classList.remove("panning"); };
      el.addEventListener("pointermove", mv); el.addEventListener("pointerup", up);
    });
    el.addEventListener("auxclick", (e) => { if (e.button === 1) e.preventDefault(); });
    el.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
  }

  // Keeps part of the picture in view and moves it there.
  placePan() {
    const er = this.el.getBoundingClientRect(), w = this.wrap.offsetWidth, h = this.wrap.offsetHeight;
    const mx = Math.max(0, (w + er.width) / 2 - 40), my = Math.max(0, (h + er.height) / 2 - 40);
    this.pan = { x: Math.max(-mx, Math.min(mx, this.pan.x)), y: Math.max(-my, Math.min(my, this.pan.y)) };
    this.wrap.style.transform = this.pan.x || this.pan.y ? `translate(${Math.round(this.pan.x)}px, ${Math.round(this.pan.y)}px)` : "";
  }
  // Playback resolution: 1 (full), 0.5 or 0.25 of the monitor's size.
  setResolution(s) { this.resScale = s; this.resize(); }

  resize() {
    const p = this.store.project;
    const aspect = p ? p.settings.width / p.settings.height : 16 / 9;
    const r = this.el.getBoundingClientRect();
    let w, h;
    if (this.zoomLevel && p) { w = (p.settings.width * this.zoomLevel) / (window.devicePixelRatio || 1); h = w / aspect; }
    else { w = r.width; h = w / aspect; if (h > r.height) { h = r.height; w = h * aspect; } }
    this.wrap.style.width = Math.floor(w) + "px"; this.wrap.style.height = Math.floor(h) + "px";
    this.placePan();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.max(16, Math.min(1920, Math.round(w * dpr * (this.resScale || 1)))), ph = Math.round(pw / aspect);
    this.gl.resize(pw, ph);
    this.ovCanvas.width = Math.min(1280, pw); this.ovCanvas.height = Math.round(this.ovCanvas.width / aspect);
    this.requestDraw();
  }

  // ---------- transport ----------
  get duration() { return this.store.end(); }

  seek(t) {
    this.t = Math.max(0, Math.min(t, Math.max(0, this.duration)));
    // a resting playhead is on a whole frame, as in the big editors (a clip made at the playhead,
    // which starts on a frame, is then under it: not a hair after it)
    if (!this.playing) this.t = Math.min(this.store.snapFrame(this.t), Math.max(0, this.duration));
    if (this.playing) { this.startWall = performance.now(); this.startT = this.t; this.syncSound(true); }
    if (this.useExact) this.exact.currentTime = this.t;
    this.requestDraw();
    this.tell();
  }

  toggle() { this.playing ? this.pause() : this.play(); }
  // Loop playback: the In/Out range, else the whole sequence.
  loopSpan() { const io = this.store.project?.io; return io && io.out > io.in ? [io.in, io.out] : [0, this.duration]; }

  // rate: 1 normal; J/K/L shuttle uses 2, 4 or -1, -2 ... (sound only at 1)
  play(rate = 1) {
    resume();
    if (this.playing && rate === this.rate) return;
    if (rate > 0 && this.t >= this.duration - 0.05) this.t = 0;
    this.rate = rate;
    this.playing = true;
    this.startWall = performance.now(); this.startT = this.t; this.drawnFrame = -1;
    if (this.useExact && rate === 1) { this.exact.currentTime = this.t; this.exact.muted = false; this.exact.play().catch(() => {}); }
    else this.syncSound(true);
    if (!this.looping) { this.looping = true; this.loop(); }
    this.tell();
  }

  pause() {
    if (!this.playing) return;
    this.playing = false; this.rate = 1;
    for (const s of this.pool) s.v.pause();
    for (const a of this.audios.values()) a.el.pause();
    this.exact.pause();
    this.t = this.store.snapFrame(this.t);
    this.requestDraw();
    this.tell();
  }

  stopAll() {
    this.playing = false;
    for (const s of this.pool) { s.v.pause(); s.clip = null; }
    for (const a of this.audios.values()) { a.el.pause(); a.el.removeAttribute("src"); a.el.load(); }
    this.audios.clear();
    this.exact.pause();
  }

  step(frames) { this.pause(); this.seek(this.store.snapFrame(this.t) + frames / this.store.fps); }

  loop() {
    if (!this.playing) { this.looping = false; return; }
    const rate = this.rate || 1;
    if (this.useExact && rate === 1) {
      this.t = this.exact.currentTime;
      const span = this.loopOn ? this.loopSpan() : null;
      if (span && (this.t >= span[1] || this.exact.ended)) { this.exact.currentTime = this.t = span[0]; this.exact.play().catch(() => {}); }
      else if (this.exact.ended || this.t >= this.duration) { this.playing = false; this.looping = false; this.t = this.store.snapFrame(Math.min(this.t, this.duration)); this.tell(); return; }
    } else {
      this.t = this.startT + ((performance.now() - this.startWall) / 1000) * rate;
      const span = this.loopOn && rate > 0 ? this.loopSpan() : null;
      if (span && this.t >= span[1]) { this.t = span[0]; this.startT = this.t; this.startWall = performance.now(); this.syncSound(true); }
      if (this.t >= this.duration) { this.t = this.duration; this.pause(); this.looping = false; return; }
      if (this.t <= 0) { this.t = 0; this.pause(); this.looping = false; return; }
    }
    // draw when there is something new to see: the next frame of the timeline, or of a video on screen
    const f = Math.floor(this.t * this.store.fps + 1e-6);
    if (f !== this.drawnFrame || this.fresh || this.noFrameInfo) { this.drawnFrame = f; this.fresh = false; this.draw(); }
    this.tell();
    requestAnimationFrame(() => this.loop());
  }

  requestDraw() {
    if (this.playing || this.drawPending) return;
    this.drawPending = true;
    requestAnimationFrame(() => { this.drawPending = false; this.draw(); });
  }

  // ---------- exact (rendered) preview ----------
  setExact(info) {
    this.exactInfo = info;
    this.useExact = !!info;
    this.exact.style.display = info ? "block" : "none";
    if (info) { this.exact.src = info.url; this.exact.currentTime = this.t; this.stopAllSound(); }
    this.requestDraw();
    this.tell();
  }
  exactStale() {
    if (this.exactInfo && this.store.project && this.exactInfo.rev !== this.store.project.rev && this.useExact) this.setExact(null);
  }
  stopAllSound() { for (const a of this.audios.values()) a.el.pause(); for (const s of this.pool) s.v.pause(); }

  // ---------- live drawing ----------
  clipAt(kind, t) {
    const tr = this.store.track(kind);
    if (!tr) return null;
    for (const c of tr.clips) if (t >= c.start - 1e-6 && t < c.start + c.dur - 1e-6) return c;
    return null;
  }

  // a nest's file is made again when the nest changes (same media id): its key keeps old copies out of the cache
  mediaUrl(m) { return `/api/media/${this.store.project.id}/${m.id}` + (m.nest ? `?k=${m.key}` : ""); }

  srcTime(c, t) {
    const m = this.store.project.media[c.media];
    const v = srcTimeOf(c, t);               // speed keys: from the clip's time map
    return Math.max(0, Math.min(v, (m?.duration || Infinity) - 0.04));
  }

  slotFor(c, assign = true, soon = true) {
    let s = this.pool.find((x) => x.clip === c.id);
    if (s || !assign) return s;
    // opening several 4K files at once holds up the graphics card: the ones not needed yet go one by one
    if (!soon) { if (performance.now() - (this.openedAt || 0) < 120) { this.requestDraw(); return null; } this.openedAt = performance.now(); }
    const m = this.store.project.media[c.media];
    const url = this.mediaUrl(m);
    const keep = new Set([...(this.upcomingIds || []), ...(this.activeIds || [])]);
    const free = this.pool.filter((x) => !x.clip || !keep.has(x.clip));
    s = free.find((x) => x.src === url) || free[0];
    if (!s) return null;
    s.clip = c.id;
    if (s.src !== url) { s.src = url; s.v.src = url; }
    s.v.pause();
    s.v.muted = true;
    try { s.v.currentTime = this.srcTime(c, Math.max(this.t, c.start)); } catch { /* not ready */ }
    return s;
  }

  // What a video track shows at t: one clip, or two during a transition (null = nothing, when a clip
  // fades in from nothing or out to nothing), with the transition's progress.
  trackAt(tr, t) {
    const fps = this.store.fps, inW = (w) => t >= w.t0 - 1e-6 && t < w.t1 - 1e-6;
    const prog = (w) => ({ id: w.type, t: (t - w.t0) / (w.t1 - w.t0) });
    const [cuts, edges] = this.keep("win:" + tr.id, () => [transitionWindows(tr.clips, fps), edgeWindows(tr.clips, fps)]);
    for (const w of cuts) if (inW(w)) return { clips: [w.a, w.b], trans: prog(w) };
    for (const w of edges) if (inW(w)) return { clips: w.side === "in" ? [null, w.clip] : [w.clip, null], trans: prog(w) };
    const c = tr.clips.find((x) => t >= x.start - 1e-6 && t < x.start + x.dur - 1e-6);
    return { clips: c ? [c] : [] };
  }

  // The clips to show now on V1 (with the transition, if any) and on the upper video tracks, bottom first.
  activeLayers() {
    const p = this.store.project, t = this.t;
    const stack = [];
    for (const tr of videoTracks(p).slice(1)) {
      if (tr.hide) continue;
      const s = this.trackAt(tr, t);
      if (s.clips.length) stack.push({ ...s, track: tr });
    }
    const tr = this.store.track("video");
    if (!tr || tr.hide) return { layers: [], stack, v1: tr };
    const s = this.trackAt(tr, t);
    return { layers: s.clips, trans: s.trans, stack, v1: tr };
  }

  syncSlot(slot, c, withSound, track) {
    const p = this.store.project, m = p.media[c.media];
    const v = slot.v, want = this.srcTime(c, this.t), speed = speedAt(c, this.t) * (this.rate || 1);
    const sound = withSound && this.playing && (this.rate || 1) === 1 && c.sound && realSpeed(c) && m.audio;
    // the track's fader, pan and processing are on its bus (meter.js)
    const g = sound && this.gainOf(track) > 0 ? dbToGain(volAt(c, this.t)) : 0;
    v.muted = !sound || g <= 0;
    if (sound) setClipFx(v, c, track?.id);
    if (sound) v.volume = Math.max(0, Math.min(1, g));
    if (this.playing && speed > 0 && speed <= 16) {
      // a little late or early: play a bit faster or slower until it fits (a jump shows as a stutter);
      // sound may only change by 2 %, more can be heard. Far off: jump, aiming at where it will be then.
      const off = want - v.currentTime, far = Math.max(0.35, 0.35 * speed);
      let rate = speed;
      if (Math.abs(off) > far) { if (!v.seeking) v.currentTime = this.srcTime(c, this.t + slot.lag * (this.rate || 1)); }
      else if (Math.abs(off) > 0.02 * Math.max(1, speed)) { const m = sound ? 0.02 : 0.2; rate = speed * (1 + Math.max(-m, Math.min(m, off / speed))); }
      rate = Math.max(0.0625, Math.min(16, Math.round(rate * 50) / 50 || speed));
      if (Math.abs(rate - speed) < 0.015) rate = Math.max(0.0625, speed);
      if (v.playbackRate !== rate) v.playbackRate = rate;
      if (v.paused) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - want) > 0.5 / this.store.fps && !v.seeking) v.currentTime = want;
    }
  }

  gainOf(track) { return this.keep("gain:" + track?.id, () => trackGain(this.store.project, track)); }

  updateVideo() {
    const p = this.store.project;
    const { layers, trans, stack, v1 } = this.activeLayers();
    this.activeIds = [...layers, ...stack.flatMap((s) => s.clips)].filter(Boolean).map((c) => c.id);
    const list = this.keep("videos", () => videoTracks(p).filter((tr) => !tr.hide).flatMap((tr) => tr.clips.filter((c) => p.media[c.media]?.kind === "video").map((c) => ({ c, tr }))).sort((a, b) => a.c.start - b.c.start));
    const ahead = [];
    for (const x of list) { if (x.c.start >= this.t + 3) break; if (x.c.start > this.t && !this.activeIds.includes(x.c.id)) ahead.push(x); }
    ahead.length = Math.min(ahead.length, Math.max(0, POOL - this.activeIds.length - 1));
    this.upcomingIds = ahead.map((x) => x.c.id);
    const cur = this.clipAt("video", this.t);
    const used = new Set();
    const one = (c, track, sound) => {
      if (!c) return { empty: true, track };
      const m = p.media[c.media];
      let slot = null;
      if (m?.kind === "video") { slot = this.slotFor(c); if (slot) { this.syncSlot(slot, c, sound, track); used.add(slot); } }
      return { clip: c, media: m, slot, track };
    };
    const out = layers.map((c) => one(c, v1, c === cur));
    const at = (c) => !!c && this.t >= c.start - 1e-6 && this.t < c.start + c.dur - 1e-6;
    const up = stack.map((s) => ({ items: s.clips.map((c) => one(c, s.track, at(c))), trans: s.trans, track: s.track }));
    for (const { c, tr } of ahead) {
      const slot = this.slotFor(c, true, c.start - this.t < 0.7);
      if (!slot) continue;
      // while playing, the next clips wait a moment before their first frame and start to play, unseen
      // and silent, when that moment comes: at the cut they are already running (when their footage
      // reaches back that far). Stopped, they wait at their first frame, for stepping over the cut.
      const v = slot.v, lead = c.start - this.t, pre = this.playing && (this.rate || 1) === 1 && srcTimeOf(c, c.start - PRE) >= 0;
      if (pre && lead <= PRE) {
        if (!v.paused || Math.abs(v.currentTime - this.srcTime(c, this.t)) < 0.12) { this.syncSlot(slot, c, false, tr); used.add(slot); }
      } else if (v.paused && !v.seeking && (!pre || lead > PRE + 0.15)) {
        const at = this.srcTime(c, pre ? c.start - PRE : c.start);
        if (Math.abs(v.currentTime - at) > 0.02) v.currentTime = at;
      }
    }
    for (const s of this.pool) if (!used.has(s) && !s.v.paused) s.v.pause();
    return { layers: out, trans, stack: up };
  }

  image(m) { return this.picture(this.mediaUrl(m)); }
  picture(url) {
    let im = this.images.get(url);
    if (!im) { im = new Image(); im.src = url; im.onload = () => this.requestDraw(); this.images.set(url, im); }
    return im.complete && im.naturalWidth ? im : null;
  }

  // User .cube files used by grades (loaded once).
  getLut(path) {
    const v = this.userLuts.get(path);
    if (v && v !== "loading" && v !== "bad") return v;
    if (!v) {
      this.userLuts.set(path, "loading");
      fetch(`/api/lut?path=${encodeURIComponent(path)}`).then((r) => r.text()).then((text) => {
        this.userLuts.set(path, parseCube(text));
        this.gl.luts.clear(); this.luts.asked.clear(); this.luts.none.clear();
        this.requestDraw();
      }).catch((e) => { console.warn("LUT", e); this.userLuts.set(path, "bad"); });
    }
    return null;
  }

  // The colour of a clip: its grades in order, what of them is not colour (sharpen, vignette) and the stages
  // between Color page windows, each with the key of its colour table.
  colourOf(c, track) {
    const p = this.store.project, make = () => {
      const stack = this.bypass ? [] : gradeStack(lookFor(p, c, track), c.grade, colorFx(fxAt(c, this.t)), c.cnodes, timelineNodes(p, c, track));
      return { files: stackLuts(stack), sp: spatial(stack), stages: colorStages(stack).map((s) => ({ ...s, key: s.stack.length ? JSON.stringify(s.stack) : "" })) };
    };
    return fxKeyed(c) ? make() : this.keep(`col:${c.id}:${this.bypass ? 1 : 0}`, make);
  }

  // The colour table of a stage. When it is not there yet: a quick small one now (a few ms), and the
  // full one from the worker a moment later.
  tableFor(st, ready) {
    if (!st.key) return null;
    const key = st.key + (ready ? "" : "~"), full = this.gl.getLut(key);
    if (full || this.luts.none.has(key)) return full || null;
    this.askLut(key, st.stack);
    if (this.luts.worker === null) return this.gl.lut(key, () => bakeLut(st.stack, (x) => this.getLut(x)));      // no worker here
    return this.gl.lut("quick|" + key, () => bakeLut(st.stack, (x) => this.getLut(x), QUICK_LUT));
  }
  askLut(key, stack, ahead = false) {
    const q = this.luts;
    if (q.asked.has(key) || q.worker === null) return;
    q.asked.add(key);
    const list = ahead ? q.ahead : q.now;
    list.push({ key, stack });
    // a slider being dragged asks for one per step: only the newest matter
    while (q.now.length > 4) q.asked.delete(q.now.shift().key);
    this.nextLut();
  }
  nextLut() {
    const q = this.luts;
    if (q.busy) return;
    if (q.worker === undefined) {
      try {
        q.worker = new Worker(new URL("./lutworker.js", import.meta.url), { type: "module" });
        q.worker.onmessage = ({ data }) => {
          q.busy = null; q.asked.delete(data.key);
          if (data.cube) { this.gl.putLut(data.key, data.cube); this.fresh = true; this.requestDraw(); }
          else { if (data.error) console.warn("colour table", data.error); q.none.add(data.key); }
          this.nextLut();
        };
        q.worker.onerror = (e) => { console.warn("colour table worker", e.message); q.worker = null; q.busy = null; q.asked.clear(); q.now = []; q.ahead = []; this.requestDraw(); };
      } catch { q.worker = null; }
    }
    if (!q.worker) return;
    const job = q.now.pop() || q.ahead.shift();
    if (!job) return;
    const cubes = {};
    for (const f of stackLuts(job.stack)) if (!q.sent.has(f)) { const c = this.getLut(f); if (c) { cubes[f] = c; q.sent.add(f); } }
    q.busy = job.key;
    q.worker.postMessage({ key: job.key, stack: job.stack, cubes });
  }
  // After a change: the tables of the clips on the timeline, nearest to the playhead first, so playing
  // over a cut finds them ready.
  warmSoon() { clearTimeout(this.warmTimer); this.warmTimer = setTimeout(() => this.warm(), 400); }
  warm() {
    const p = this.store.project;
    if (!p || this.bypass) return;
    const q = this.luts, near = [];
    for (const job of q.ahead.splice(0)) q.asked.delete(job.key);
    for (const tr of videoTracks(p)) if (!tr.hide) for (const c of tr.clips) near.push({ c, tr, d: c.start + c.dur < this.t ? 1e4 + this.t - c.start : Math.max(0, c.start - this.t) });
    near.sort((a, b) => a.d - b.d);
    this.askLights(this.t, 60);
    let n = 0;
    for (const { c, tr } of near) {
      const col = this.colourOf(liveParts(c), tr);
      if (!col.files.every((x) => this.getLut(x))) continue;
      for (const st of col.stages) if (st.key && n < 60 && !this.gl.luts.has(st.key) && !q.none.has(st.key) && !q.asked.has(st.key)) { this.askLut(st.key, st.stack, true); n++; }
    }
  }

  // A clip's Opacity masks as a picture the size of the monitor (masks.js), made again only when
  // they or (with keys) the time change.
  maskFor(c) {
    if (!hasMasks(c)) return null;
    const W = this.gl.canvas.width, H = this.gl.canvas.height;
    this.masks ||= new Map();
    const sig = maskSig(c, this.t) + "|" + W + "x" + H, old = this.masks.get(c.id);
    if (old?.sig === sig) return old.mask;
    const data = maskAlpha(c, this.t, W, H);
    const mask = data ? { data, w: W, h: H, ver: (this.maskVer = (this.maskVer || 0) + 1) } : null;
    this.masks.set(c.id, { sig, mask });
    if (this.masks.size > 24) this.masks.delete(this.masks.keys().next().value);
    return mask;
  }

  layerFor(l) {
    if (l.empty) return { empty: true };
    const { media: m, slot, track } = l;
    const c = liveParts(l.clip);              // Motion / Opacity may be switched off (fx badge)
    let source = null, sw = 0, sh = 0;
    // an adjustment layer: its picture is what the tracks below make (gl.js reads it from the frame buffer)
    if (c.type === "adjust") { if (track.kind === "video") return { empty: true }; source = "below"; sw = this.gl.canvas.width; sh = this.gl.canvas.height; }
    else if (m?.kind === "video" && slot && slot.v.readyState >= 2) { source = slot.v; sw = slot.v.videoWidth; sh = slot.v.videoHeight; }
    else if (m?.kind === "image") { const im = this.image(m); if (im) { source = im; sw = im.naturalWidth; sh = im.naturalHeight; } }
    if (!source) return null;
    const { files, sp, stages } = this.colourOf(c, track);
    const ready = files.every((x) => this.getLut(x));
    const bake = (st) => this.tableFor(st, ready);
    // Color page windows: the first LUT as usual, then each window's node and the LUT after it as passes
    // (the vignette moves after them); VFX nodes come before all colour (so the first LUT is a pass too)
    const vfx = this.vfxFor?.(c, track, m) || null;
    let lut, vig = sp.vig, post = [];
    if (stages.length === 1 && !vfx) lut = bake(stages[0]);
    else {
      lut = vfx ? null : bake(stages[0]);
      if (vfx) { const l0 = bake(stages[0]); if (l0) post.push(lutPass(l0)); }
      for (const st of stages.slice(1)) { const l = bake(st); if (l) post.push(st.win ? windowPass(st.win, l) : lutPass(l)); }
      if (vig) { post.push(vignettePass(vig)); vig = null; }
    }
    const zoom = c.push ? 1 + PUSH_ZOOM * Math.min(1, Math.max(0, (this.t - c.start) / c.dur)) : 1;
    const fit = fitOf(c, track), ps = this.store.project.settings;
    // Stabilize: the correction of this frame (once the analysis is loaded)
    let stab = null;
    const st = stabOf(c);
    if (st && m?.kind === "video") {
      const an = this.stabData(m, st.key);
      if (an) stab = stabAt(an, st, stabBox(ps.width, ps.height, sw, sh, fit), this.srcTime(c, this.t));
    }
    // motion blur: how Motion changes across the shutter (keyframed Motion only)
    let mb = null;
    if (c.mblur?.on && motionKeyed(c)) {
      const half = ((c.mblur.angle ?? 180) / 360 / this.store.fps) / 2;
      const a = motionAt(c, this.t - half), b = motionAt(c, this.t + half);
      const d = { x: b.x - a.x, y: b.y - a.y, scale: b.scale - a.scale, rot: b.rot - a.rot };
      if (Math.abs(d.x) + Math.abs(d.y) + Math.abs(d.scale) * 5 + Math.abs(d.rot) * 5 > 0.3) mb = { d, n: Math.max(2, Math.min(16, c.mblur.samples || 8)) };
    }
    // Remove Background / Remove Object: this frame's pictures (once loaded)
    let matte = null, patch = null;
    if (m?.kind === "video") {
      const mo = matteOf(c), er = eraseOf(c), st = (mo || er) && this.srcTime(c, this.t);
      if (mo) { const f = this.seqFrame(m, mo.key, st); if (f) matte = { img: f.img, ...matteLevels(mo), inv: !!mo.inv }; }
      if (er) {
        const f = this.seqFrame(m, er.key, st);
        if (f) { const [x, y, w, h] = f.meta.rect; patch = { img: f.img, rect: [x / f.meta.w, y / f.meta.h, w / f.meta.w, h / f.meta.h] }; }
      }
    }
    // Replace Sky / Cinematic Light: this frame's sky and depth pictures and the numbers for them
    let sky = null, light = null;
    if (m?.kind === "video") {
      const sk = skyOf(c), rl = relightOf(c), st = (sk || rl) && this.srcTime(c, this.t);
      const mw = m.width || sw, mh = m.height || sh;
      if (sk) {
        const f = this.seqFrame(m, sk.key, st);
        const src = String(sk.src || "");
        const pic = src.startsWith("media:") ? (this.store.project.media[src.slice(6)] ? this.image(this.store.project.media[src.slice(6)]) : null)
          : this.picture(`/api/skies/${encodeURIComponent(src.replace(/^preset:/, "") || "clouds")}/pic`);
        if (f && pic) {
          const fk = JSON.stringify([sk.key, sk.scale, sk.x, sk.y, sk.follow, sk.wind, sk.aspect, mw, mh]);
          let fit = this.skyFits.get(fk);
          if (!fit) { fit = skyFit(f.meta, sk, mw, mh); this.skyFits.set(fk, fit); if (this.skyFits.size > 30) this.skyFits.delete(this.skyFits.keys().next().value); }
          const ctr = skyCentre(f.meta, sk, fit, seqIndex(f.meta, st), mw, mh);
          const g = skyGains(sk, f.meta.mean), lv = matteLevels(sk);
          sky = { matte: f.img, pic, lo: lv.lo, hi: lv.hi, amount: Math.max(0, Math.min(100, sk.amount ?? 100)) / 100,
            rect: [(ctr.x / mw) * sw, (ctr.y / mh) * sh, (fit.sw / mw) * sw, (fit.sh / mh) * sh], skyGain: g.sky, fgGain: g.fg, flip: !!sk.flip };
        }
      }
      if (rl) {
        const f = rl.key ? this.seqFrame(m, rl.key, st) : null;
        light = { P: lightParams(rl, mw / mh, !!f), depth: f ? { img: f.img, w: f.meta.w, h: f.meta.h } : null };
      }
    }
    return { source, adjust: source === "below", sw, sh, fit: source === "below" ? "fill" : fit, lut, sharpen: sp.sharpen, vig, post, vfx, zoom, motion: motionAt(c, this.t), crop: cropAt(c, this.t), opacity: opacityAt(c, this.t), blend: c.blend, frameH: ps.height, pfx: picFx(fxAt(c, this.t)), stab, mb, matte, patch, sky, light, mask: this.maskFor(c) };
  }

  // The picture of result `key` for source time t: {img, meta}, or null while it loads (then the
  // nearest loaded one close by is used). The next ones are fetched ahead for playback.
  seqFrame(m, key, t) {
    let meta = this.seqs.get(key);
    if (!meta) {
      this.seqs.set(key, "loading");
      fetch(`/api/projects/${this.store.project.id}/seq/${m.id}/${key}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
        .then((v) => { this.seqs.set(key, v); this.requestDraw(); })
        .catch(() => { this.seqs.set(key, "bad"); setTimeout(() => this.seqs.delete(key), 3000); });
      return null;
    }
    if (meta === "loading" || meta === "bad") return null;
    const n = seqIndex(meta, t);
    const get = (i, wake) => {
      const id = `${key}/${i}`;
      let im = this.seqImgs.get(id);
      if (!im) {
        im = new Image();
        im.decoding = "async";
        if (wake) im.onload = () => this.requestDraw();
        im.src = `/api/projects/${this.store.project.id}/seq/${m.id}/${key}/${i}`;
        this.seqImgs.set(id, im);
        if (this.seqImgs.size > 400) this.seqImgs.delete(this.seqImgs.keys().next().value);
      }
      return im.complete && im.naturalWidth ? im : null;
    };
    const ahead = this.playing ? 12 : 2;
    for (let i = 1; i <= ahead && n + i < meta.n; i++) get(n + i, false);
    let img = get(n, true);
    for (let d = 1; !img && d <= 8; d++) img = (n - d >= 0 && this.seqImgs.get(`${key}/${n - d}`)?.naturalWidth ? this.seqImgs.get(`${key}/${n - d}`) : null)
      || (n + d < meta.n && this.seqImgs.get(`${key}/${n + d}`)?.naturalWidth ? this.seqImgs.get(`${key}/${n + d}`) : null);
    return img ? { img, meta } : null;
  }

  // A Stabilize analysis (loaded once from the server).
  stabData(m, key) {
    const v = this.stabs.get(key);
    if (v && v !== "loading" && v !== "bad") return v;
    if (!v) {
      this.stabs.set(key, "loading");
      fetch(`/api/projects/${this.store.project.id}/stab/${m.id}/${key}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
        .then((an) => { this.stabs.set(key, an); this.requestDraw(); })
        .catch(() => { this.stabs.set(key, "bad"); setTimeout(() => this.stabs.delete(key), 3000); });
    }
    return null;
  }

  syncSound(force = false) {
    const p = this.store.project;
    if (!p || (this.useExact && (this.rate || 1) === 1)) return;
    const ranges = this.keep("ranges", () => soundRanges(p));
    if (force) updateMix(p);                  // (changes of the project update it too, and a new track's bus sets itself)
    const want = new Set();
    const normal = (this.rate || 1) === 1;
    // the sound tracks' clips, then the sounds inside graphics nests (a stand-in track with their volume)
    const groups = this.keep("sounds", () => [...p.tracks.filter((t) => t.kind === "music" || t.kind === "audio").map((tr) => [tr, tr.clips, trackGain(p, tr)]),
      ...nestSounds(p).map(({ clip, db }) => { const tr = { id: "nest-sounds", kind: "audio", vol: db }; return [tr, [clip], trackGain(p, tr)]; })]);
    for (const [tr, clips, tg] of groups) {
      for (const c of clips) {
        const m = p.media[c.media];
        if (!m || c.mute || !normal || tg <= 0) continue;
        const active = this.t >= c.start && this.t < c.start + c.dur;
        if (!active) continue;
        want.add(c.id);
        let a = this.audios.get(c.id);
        if (!a) { const el = new Audio(); el.preload = "auto"; el.src = this.mediaUrl(m); attach(el); a = { el, clip: c.id }; this.audios.set(c.id, a); }
        const exp = c.in + (this.t - c.start);
        let g = dbToGain(volAt(c, this.t));
        const lt = this.t - c.start;
        if (c.fadeIn && lt < c.fadeIn) g *= lt / c.fadeIn;
        if (c.fadeOut && c.dur - lt < c.fadeOut) g *= Math.max(0, (c.dur - lt) / c.fadeOut);
        if (tr.kind === "music" && c.duck !== false) g *= duckGainJs(ranges, this.t, p.settings.duckDb ?? -10, p.settings.ramp ?? 0.8);
        setClipFx(a.el, c, tr.id);
        a.el.volume = Math.max(0, Math.min(1, g));
        if (this.playing) {
          if (force || Math.abs(a.el.currentTime - exp) > 0.2) { try { a.el.currentTime = exp; } catch { /* loading */ } }
          if (a.el.paused) a.el.play().catch(() => {});
        }
      }
    }
    for (const [id, a] of this.audios) if (!want.has(id) && !a.el.paused) a.el.pause();
  }

  draw() {
    const p = this.store.project;
    if (!p) { this.gl.clear(); return; }
    if (this.useExact && (this.rate || 1) === 1) {
      const o = this.ovCanvas.getContext("2d"); o.clearRect(0, 0, this.ovCanvas.width, this.ovCanvas.height);
      if (!this.playing && Math.abs(this.exact.currentTime - this.t) > 0.02) this.exact.currentTime = this.t;
      for (const fn of this.drawListeners) fn();
      return;
    }
    const { layers, trans, stack } = this.updateVideo();
    if (this.playing) this.syncSound(false);
    const tt = (tr) => (tr ? { type: TRANSITIONS[tr.id]?.[1] ?? 0, t: tr.t } : null);
    const gl = layers.map((l) => this.layerFor(l));
    const up = stack.map((s) => (s.items.length > 1 ? { pair: s.items.map((l) => this.layerFor(l)), trans: tt(s.trans) } : this.layerFor(s.items[0])));
    const all = [...layers, ...stack.flatMap((s) => s.items)].filter((l) => !l.empty);
    let drawn = false;
    if (all.length && gl.every(Boolean) && up.every((u) => u && (!u.pair || u.pair.every(Boolean)))) {
      drawn = this.gl.draw(gl, tt(trans), up);
      this.lastKey = this.activeIds.join();
    } else if (all.length && this.lastKey === this.activeIds.join()) drawn = true;   // keep the last picture while loading
    if (!drawn) { if (!all.length) this.gl.clear(); else if (this.lastKey && !all.some((l) => this.lastKey.includes(l.clip.id))) this.gl.clear(); }
    this.drawTop(p);
    for (const fn of this.drawListeners) fn();
  }

  // The graphics over the picture (titles, leaks, captions, bars), at the timeline's frames as in the
  // export: while playing they are drawn once per frame, however often the video under them changes.
  drawTop(p) {
    const W = this.ovCanvas.width, H = this.ovCanvas.height, fps = this.store.fps;
    const f = Math.floor(this.t * fps + 1e-6), sig = `${f}|${this.store.version}|${W}x${H}`;
    if (this.playing && this.topSig === sig) return;
    this.topSig = this.playing ? sig : "";
    const o = this.ovCanvas.getContext("2d"), list = this.keep("overlays", () => overlayClips(p));
    o.clearRect(0, 0, W, H);
    drawOverlays(o, W, H, list, this.playing ? f / fps : this.t);
    drawBars(o, W, H, p.settings.bars);
    if (this.playing && f % 5 === 0) this.askLights(this.t, 4);
  }

  // Light leaks that start within `ahead` seconds: their pictures are drawn by a worker beforehand.
  askLights(from, ahead) {
    const q = (this.lights ||= { asked: new Set(), jobs: [], busy: false });
    if (q.worker === null || !this.store.project) return;
    const list = this.keep("lights", () => overlayClips(this.store.project).filter((c) => c.type === "light").sort((a, b) => a.start - b.start));
    let n = 0;
    for (const c of list) {
      if (c.start > from + ahead || n > 100) break;
      if (c.start + c.dur < from) continue;
      for (const m of lightMoments(c, this.store.fps)) { n++; if (!hasLight(m.key) && !q.asked.has(m.key)) { q.asked.add(m.key); q.jobs.push(m); } }
    }
    if (!q.worker && q.jobs.length) {
      try {
        q.worker = new Worker(new URL("./lightworker.js", import.meta.url), { type: "module" });
        q.worker.onmessage = ({ data }) => { q.busy = false; q.asked.delete(data.key); if (data.pic) putLight(data.key, data.pic); q.next(); };
        q.worker.onerror = () => { q.worker = null; q.jobs = []; };
        q.next = () => { const m = !q.busy && q.worker && q.jobs.shift(); if (m) { q.busy = true; q.worker.postMessage(m); } };
      } catch { q.worker = null; }
    }
    q.next?.();
  }

  // The current frame as a PNG data URL (picture + titles/lights + bars).
  snapshot() {
    const c = document.createElement("canvas");
    const src = this.useExact ? this.exact : this.glCanvas;
    c.width = this.glCanvas.width; c.height = this.glCanvas.height;
    const g = c.getContext("2d");
    g.drawImage(src, 0, 0, c.width, c.height);
    if (!this.useExact) g.drawImage(this.ovCanvas, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  }
}
