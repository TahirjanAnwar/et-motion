// Audio meters: every sound the preview plays goes through one Web Audio graph. Peak meters (L/R)
// and loudness (momentary 400 ms, short-term 3 s, integrated) measured with the K-weighting of
// ITU-R BS.1770 (a high shelf and a high pass, made with two biquad filters).
// Routing: a clip's sound → its clip effects → its track's bus (Sound page processing, fader, pan,
// the track's meter) → the master (its processing) → the master volume → the speakers and meters.
// Sound that is already mixed (the exact preview file, the Source monitor) goes straight to the end.
import { cf } from "./ui.js";
import { afxNodes, afxSig } from "./audiofx.js";
import { stripNodes, stripSig, stripOf, panGains } from "./strip.js";
import { trackGain } from "./edit.js";

let ctx = null, bus = null, masterIn = null, peakL, peakR, kL, kR;
let gateReady = false;
const attached = new WeakSet();
const waiting = new Map();

function ensure() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  bus = ctx.createGain();
  bus.gain.value = master;
  bus.connect(ctx.destination);
  masterIn = ctx.createGain();
  masterIn.connect(bus);
  ctx.audioWorklet?.addModule(new URL("./gate-worklet.js", import.meta.url)).then(() => { gateReady = true; rebuildAll(); }).catch((e) => console.warn("gate", e));
  const split = ctx.createChannelSplitter(2);
  bus.connect(split);
  const mk = () => { const a = ctx.createAnalyser(); a.fftSize = 2048; a.smoothingTimeConstant = 0; return a; };
  peakL = mk(); peakR = mk();
  split.connect(peakL, 0); split.connect(peakR, 1);
  const kw = (ch) => {
    const shelf = ctx.createBiquadFilter(); shelf.type = "highshelf"; shelf.frequency.value = 1681; shelf.gain.value = 4;
    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 38; hp.Q.value = 0.5;
    const a = mk();
    split.connect(shelf, ch); shelf.connect(hp); hp.connect(a);
    return a;
  };
  kL = kw(0); kR = kw(1);
  for (const [el, o] of waiting) attach(el, o);
  waiting.clear();
  if (lastProject) updateMix(lastProject);
  return ctx;
}

// Sends a media element's sound through the meters. Before the first click the browser does not
// allow audio, so elements wait until resume() is called. raw: sound that is mixed already.
const sources = new WeakMap();   // element -> {src, fx, sig, track, raw}
export function attach(el, { raw = false } = {}) {
  if (attached.has(el)) return;
  if (!ctx) { waiting.set(el, { raw }); return; }
  try {
    const src = ctx.createMediaElementSource(el);
    attached.add(el);
    const s = { src, fx: null, sig: "[]", track: null, raw };
    sources.set(el, s);
    src.connect(raw ? bus : masterIn);
    if (pendingFx.has(el)) { const [c, tr] = pendingFx.get(el); setClipFx(el, c, tr); pendingFx.delete(el); }
  } catch (e) { console.warn("meter", e); }
}

// The audio clip effects of the clip an element plays (Essential Sound, audio effects) and the track
// it plays on: rebuilt only when they change.
const pendingFx = new Map();
export function setClipFx(el, clip, trackId = null) {
  const s = sources.get(el);
  if (!s) { pendingFx.set(el, [clip, trackId]); return; }
  if (s.raw) return;
  const sig = afxSig(clip);
  if (sig === s.sig && trackId === s.track) return;
  s.sig = sig; s.track = trackId;
  s.src.disconnect();
  if (s.fx) for (const nd of s.fx.nodes) nd.disconnect();
  s.fx = null;
  const to = trackBus(trackId)?.input || masterIn;
  if (sig === "[]") { s.src.connect(to); return; }
  s.fx = afxNodes(ctx, clip);
  s.src.connect(s.fx.input);
  s.fx.output.connect(to);
}

// ---------- track buses and the master (the Sound page) ----------
const buses = new Map();   // track id -> {input, fx, sig, fader, pan, anL, anR, peak}
let masterFx = null, masterSig = "", lastProject = null;
function trackBus(id) {
  if (!id || !ctx) return null;
  let b = buses.get(id);
  if (b) return b;
  const input = ctx.createGain(), fader = ctx.createGain(), pan = ctx.createStereoPanner();
  const split = ctx.createChannelSplitter(2);
  const mk = () => { const a = ctx.createAnalyser(); a.fftSize = 1024; a.smoothingTimeConstant = 0; return a; };
  b = { input, fx: null, sig: "", fader, pan, anL: mk(), anR: mk(), peak: [-90, -90] };
  input.connect(fader); fader.connect(pan); pan.connect(masterIn);
  pan.connect(split); split.connect(b.anL, 0); split.connect(b.anR, 1);
  buses.set(id, b);
  const tr = lastProject?.tracks.find((x) => x.id === id);
  if (tr) setBus(b, tr, lastProject);
  return b;
}
function setBus(b, tr, project) {
  const sig = stripSig(tr.strip) + gateReady;
  if (sig !== b.sig) {
    b.sig = sig;
    b.input.disconnect();
    if (b.fx) for (const nd of b.fx.nodes) nd.disconnect();
    b.fx = stripNodes(ctx, tr.strip, gateReady);
    b.input.connect(b.fx.input === b.fx.output ? b.fader : b.fx.input);
    if (b.fx.input !== b.fx.output) b.fx.output.connect(b.fader);
    else b.fx = null;
  }
  b.fader.gain.value = trackGain(project, tr);
  b.pan.pan.value = panGains(stripOf(tr.strip).pan).p;
}
// Called whenever the project changes or plays: fader, pan, mute/solo and the processing.
export function updateMix(project) {
  lastProject = project;
  if (!ctx || !project) return;
  for (const tr of project.tracks) { const b = buses.get(tr.id); if (b) setBus(b, tr, project); }
  const sig = stripSig(project.settings.master) + gateReady;
  if (sig !== masterSig) {
    masterSig = sig;
    masterIn.disconnect();
    if (masterFx) for (const nd of masterFx.nodes) nd.disconnect();
    masterFx = stripNodes(ctx, project.settings.master, gateReady);
    if (masterFx.input === masterFx.output) { masterFx = null; masterIn.connect(bus); }
    else { masterIn.connect(masterFx.input); masterFx.output.connect(bus); }
  }
}
function rebuildAll() { for (const b of buses.values()) b.sig = ""; masterSig = ""; if (lastProject) updateMix(lastProject); }

// The peak level (dB, falling slowly) of a track's bus: [L, R].
const tbuf = new Float32Array(1024);
export function trackLevel(id, playing) {
  const b = buses.get(id);
  if (!b) return [-90, -90];
  for (let i = 0; i < 2; i++) {
    let p = -90;
    if (playing) {
      (i ? b.anR : b.anL).getFloatTimeDomainData(tbuf);
      let m = 0; for (let k = 0; k < tbuf.length; k++) { const v = Math.abs(tbuf[k]); if (v > m) m = v; }
      p = m > 0 ? 20 * Math.log10(m) : -90;
    }
    b.peak[i] = Math.max(p, b.peak[i] - 1.2);
  }
  return b.peak;
}
// The master's level is what the big meter shows.
export const masterLevel = () => state.peak;

// Master volume (0..1) for what the preview plays; the meters show the level after it.
let master = 1;
export function setMasterVolume(v) { master = Math.max(0, Math.min(1, v)); if (bus) bus.gain.value = master; }
export function masterVolume() { return master; }

export function resume() { const c = ensure(); if (c && c.state === "suspended") c.resume(); }

// ---------- measuring ----------
const buf = new Float32Array(2048);
const blocks = [];          // mean square per 100 ms block (K-weighted, L+R)
let lastBlock = 0, acc = 0, accN = 0;
const state = { peak: [-90, -90], hold: [-90, -90], holdAt: [0, 0], M: null, S: null, I: null, gated: [] };

function peakOf(an) {
  an.getFloatTimeDomainData(buf);
  let p = 0;
  for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > p) p = v; }
  return p > 0 ? 20 * Math.log10(p) : -90;
}
function msOf(an) {
  an.getFloatTimeDomainData(buf);
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return s / buf.length;
}
const lufs = (ms) => (ms > 0 ? -0.691 + 10 * Math.log10(ms) : null);

export function measure(playing) {
  const now = performance.now();
  if (!ctx || !playing) {
    for (let i = 0; i < 2; i++) state.peak[i] = Math.max(-90, state.peak[i] - 1.5);
    return state;
  }
  const p = [peakOf(peakL), peakOf(peakR)];
  for (let i = 0; i < 2; i++) {
    state.peak[i] = Math.max(p[i], state.peak[i] - 1.2);
    if (p[i] >= state.hold[i] || now - state.holdAt[i] > 1500) { state.hold[i] = p[i]; state.holdAt[i] = now; }
  }
  acc += msOf(kL) + msOf(kR); accN++;
  if (now - lastBlock >= 100) {
    blocks.push(accN ? acc / accN : 0); acc = 0; accN = 0; lastBlock = now;
    if (blocks.length > 30) blocks.shift();
    const mean = (n) => { const b = blocks.slice(-n); return b.reduce((s, x) => s + x, 0) / Math.max(1, b.length); };
    state.M = lufs(mean(4)); state.S = lufs(mean(30));
    if (state.M !== null && state.M > -70) state.gated.push(mean(4));
    if (state.gated.length) {
      const abs = state.gated.reduce((s, x) => s + x, 0) / state.gated.length;
      const rel = (lufs(abs) ?? -70) - 10;
      const kept = state.gated.filter((x) => (lufs(x) ?? -99) > rel);
      state.I = kept.length ? lufs(kept.reduce((s, x) => s + x, 0) / kept.length) : null;
    }
  }
  return state;
}
export function resetLoudness() { state.gated = []; state.I = null; blocks.length = 0; }

// ---------- drawing (the meter panel next to the timeline) ----------
export class MeterPanel {
  constructor(canvas, isPlaying) {
    this.c = canvas; this.g = canvas.getContext("2d"); this.isPlaying = isPlaying;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    // about 30 times a second while playing; when stopped until the bars are down, then it rests
    let at = 0, rest = 0;
    const tick = (now) => {
      const on = this.isPlaying();
      if (on) rest = 0;
      if (now - at >= 30 && rest < 90) { at = now; if (!on) rest++; this.draw(); }
      requestAnimationFrame(tick);
    };
    this.wake = () => { rest = 0; };
    requestAnimationFrame(tick);
    canvas.title = "M / S / I: LUFS";
    canvas.addEventListener("dblclick", () => { resetLoudness(); this.wake(); });
    window.addEventListener("etm-ui", () => this.wake());
  }
  resize() {
    const r = this.c.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    this.W = Math.max(20, r.width); this.H = Math.max(40, r.height);
    this.c.width = Math.round(this.W * d); this.c.height = Math.round(this.H * d);
    this.g.setTransform(d, 0, 0, d, 0, 0);
    this.wake?.();
  }
  draw() {
    // FilmCraft's meter: two wide bars, a dB scale on the right (0 to -57), loudness read-outs below
    const s = measure(this.isPlaying());
    const g = this.g, W = this.W, H = this.H;
    g.clearRect(0, 0, W, H);
    const rows = [["M", s.M, "#e0e0e0"], ["S", s.S, "#e0e0e0"], ["I", s.I, "#5d9fff"], ["TP", Math.max(s.hold[0], s.hold[1]), "#ff5947"]];
    const foot = 30 + rows.length * 15;
    const top = 10, h = Math.max(30, H - top - foot);
    const y = (db) => top + h * Math.min(1, Math.max(0, -db / 60));
    const bx = 12, bw = Math.max(8, Math.min(26, (W - 52) / 2)), gap = 4;
    const sx = bx + bw * 2 + gap + 8;
    const step = h > 300 ? 3 : h > 150 ? 6 : 12;
    g.font = cf("10px Inter, 'Segoe UI', sans-serif"); g.textAlign = "left"; g.textBaseline = "middle";
    for (let db = 0; db >= -57; db -= step) {
      g.fillStyle = "#5a5a5a"; g.fillRect(sx - 5, Math.round(y(db)), 3, 1);
      g.fillStyle = "#a8a8a8"; g.fillText(String(db), sx, y(db));
    }
    for (let i = 0; i < 2; i++) {
      const x = bx + i * (bw + gap);
      g.fillStyle = "#0e0e0e"; g.fillRect(x, top, bw, h);
      const pv = s.peak[i];
      if (pv > -60) {
        const grd = g.createLinearGradient(0, y(0), 0, y(-60));
        grd.addColorStop(0, "#ff5947"); grd.addColorStop(0.05, "#ff5947"); grd.addColorStop(0.051, "#e5c94b"); grd.addColorStop(0.15, "#e5c94b"); grd.addColorStop(0.151, "#60b555"); grd.addColorStop(1, "#60b555");
        g.fillStyle = grd; g.fillRect(x, y(pv), bw, y(-60) - y(pv));
      }
      if (s.hold[i] > -60) { g.fillStyle = s.hold[i] > -0.5 ? "#ff5947" : "#e0e0e0"; g.fillRect(x, Math.round(y(s.hold[i])), bw, 1); }
    }
    // the channel labels (FilmCraft has solo buttons there) and the unit
    let yy = top + h + 12;
    g.textAlign = "center"; g.fillStyle = "#c8c8c8"; g.font = cf("10px Inter, 'Segoe UI', sans-serif");
    g.fillText("L", bx + bw / 2, yy); g.fillText("R", bx + bw + gap + bw / 2, yy);
    g.textAlign = "left"; g.fillStyle = "#a8a8a8"; g.fillText("dB", sx, yy);
    const f = (v) => (v === null || v === undefined || v < -69 ? "–" : v.toFixed(1));
    yy += 18;
    g.font = cf("11px Inter, 'Segoe UI', sans-serif");
    for (const [k, v, col] of rows) {
      g.textAlign = "left"; g.fillStyle = "#a8a8a8"; g.fillText(k, 8, yy);
      g.textAlign = "right"; g.fillStyle = col; g.font = cf("11px 'JetBrains Mono', Consolas, monospace"); g.fillText(f(v), W - 8, yy);
      g.font = cf("11px Inter, 'Segoe UI', sans-serif");
      yy += 15;
    }
  }
}
