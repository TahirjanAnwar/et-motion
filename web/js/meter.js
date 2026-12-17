// Audio meters: every sound the preview plays goes through one Web Audio graph. Peak meters (L/R)
// and loudness (momentary 400 ms, short-term 3 s, integrated) measured with the K-weighting of
// ITU-R BS.1770 (a high shelf and a high pass, made with two biquad filters).
let ctx = null, bus = null, peakL, peakR, kL, kR;
const attached = new WeakSet();
const waiting = new Set();

function ensure() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  bus = ctx.createGain();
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
export function attach(el) {
  if (attached.has(el)) return;
  if (!ctx) { waiting.add(el); return; }
  try {
    const src = ctx.createMediaElementSource(el);
    src.connect(bus);
    attached.add(el);
  } catch (e) { console.warn("meter", e); }
}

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
    const s = measure(this.isPlaying());
    const g = this.g, W = this.W, H = this.H;
    g.clearRect(0, 0, W, H);
    const top = 6, bottom = 44, h = H - top - bottom;
    const y = (db) => top + h * Math.min(1, Math.max(0, -db / 60));
    g.font = "9px 'Segoe UI', sans-serif"; g.textAlign = "right"; g.textBaseline = "middle"; g.fillStyle = "#7d7d7d";
    for (const db of [0, -6, -12, -18, -24, -30, -36, -42, -48, -54]) { g.fillText(String(-db), W - 2, y(db)); }
    const bw = Math.max(5, (W - 22) / 2 - 2);
    for (let i = 0; i < 2; i++) {
      const x = 2 + i * (bw + 2);
      g.fillStyle = "#151515"; g.fillRect(x, top, bw, h);
      const pv = s.peak[i];
      if (pv > -60) {
        const grd = g.createLinearGradient(0, y(0), 0, y(-60));
        grd.addColorStop(0, "#e5534b"); grd.addColorStop(0.1, "#e5c94b"); grd.addColorStop(0.2, "#3fb27f"); grd.addColorStop(1, "#2a7a56");
        g.fillStyle = grd; g.fillRect(x, y(pv), bw, y(-60) - y(pv));
      }
      if (s.hold[i] > -60) { g.fillStyle = s.hold[i] > -0.5 ? "#e5534b" : "#d8d8d8"; g.fillRect(x, y(s.hold[i]), bw, 1); }
    }
    g.textAlign = "left"; g.fillStyle = "#9a9a9a"; g.font = "9px 'Segoe UI', sans-serif";
    const f = (v) => (v === null || v < -69 ? "–" : v.toFixed(1));
    [["M", s.M], ["S", s.S], ["I", s.I]].forEach(([k, v], i) => {
      const yy = H - bottom + 9 + i * 12;
      g.fillStyle = "#7d7d7d"; g.fillText(k, 2, yy);
      g.fillStyle = "#5aa2f5"; g.fillText(f(v), 12, yy);
    });
  }
}
