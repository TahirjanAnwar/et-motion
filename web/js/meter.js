// Audio meters: every sound the preview plays goes through one Web Audio graph. Peak meters (L/R)
// and loudness (momentary 400 ms, short-term 3 s, integrated) measured with the K-weighting of
// ITU-R BS.1770 (a high shelf and a high pass, made with two biquad filters).
import { afxNodes, afxSig } from "./audiofx.js";

let ctx = null, bus = null, peakL, peakR, kL, kR;
const attached = new WeakSet();
const waiting = new Set();

function ensure() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  bus = ctx.createGain();
  bus.gain.value = master;
  bus.connect(ctx.destination);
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
  for (const el of waiting) attach(el);
  waiting.clear();
  return ctx;
}

// Sends a media element's sound through the meters. Before the first click the browser does not
// allow audio, so elements wait until resume() is called.
const sources = new WeakMap();   // element -> {src, fx, sig}
export function attach(el) {
  if (attached.has(el)) return;
  if (!ctx) { waiting.add(el); return; }
  try {
    const src = ctx.createMediaElementSource(el);
    src.connect(bus);
    attached.add(el);
    sources.set(el, { src, fx: null, sig: "[]" });
    if (pendingFx.has(el)) { setClipFx(el, pendingFx.get(el)); pendingFx.delete(el); }
  } catch (e) { console.warn("meter", e); }
}

// The audio clip effects of the clip an element plays (Essential Sound, audio effects): rebuilt only
// when they change.
const pendingFx = new Map();
export function setClipFx(el, clip) {
  const s = sources.get(el);
  if (!s) { if (clip?.afx?.length) pendingFx.set(el, clip); return; }
  const sig = afxSig(clip);
  if (sig === s.sig) return;
  s.sig = sig;
  s.src.disconnect();
  if (s.fx) for (const nd of s.fx.nodes) nd.disconnect();
  s.fx = null;
  if (sig === "[]") { s.src.connect(bus); return; }
  s.fx = afxNodes(ctx, clip);
  s.src.connect(s.fx.input);
  s.fx.output.connect(bus);
}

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
    const tick = () => { this.draw(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    canvas.title = "M / S / I: LUFS";
    canvas.addEventListener("dblclick", resetLoudness);
  }
  resize() {
    const r = this.c.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    this.W = Math.max(20, r.width); this.H = Math.max(40, r.height);
    this.c.width = Math.round(this.W * d); this.c.height = Math.round(this.H * d);
    this.g.setTransform(d, 0, 0, d, 0, 0);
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
    g.font = "10px Inter, 'Segoe UI', sans-serif"; g.textAlign = "left"; g.textBaseline = "middle";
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
    g.textAlign = "center"; g.fillStyle = "#c8c8c8"; g.font = "10px Inter, 'Segoe UI', sans-serif";
    g.fillText("L", bx + bw / 2, yy); g.fillText("R", bx + bw + gap + bw / 2, yy);
    g.textAlign = "left"; g.fillStyle = "#a8a8a8"; g.fillText("dB", sx, yy);
    const f = (v) => (v === null || v === undefined || v < -69 ? "–" : v.toFixed(1));
    yy += 18;
    g.font = "11px Inter, 'Segoe UI', sans-serif";
    for (const [k, v, col] of rows) {
      g.textAlign = "left"; g.fillStyle = "#a8a8a8"; g.fillText(k, 8, yy);
      g.textAlign = "right"; g.fillStyle = col; g.font = "11px 'JetBrains Mono', Consolas, monospace"; g.fillText(f(v), W - 8, yy);
      g.font = "11px Inter, 'Segoe UI', sans-serif";
      yy += 15;
    }
  }
}
