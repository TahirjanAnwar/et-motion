// Sound page: the processing of one track (and of the master): a gate, an EQ (high pass, four bands,
// low pass), a compressor, a limiter, the fader and the pan. The preview (Web Audio nodes) and the
// export (FFmpeg filters) are built from the same numbers, in the same order:
//   gate → high pass → bands → low pass → compressor (+ make-up) → limiter → fader → pan
// track.strip = {eq, gate, comp, lim, pan}; the master's is project.settings.master (no pan).

export const BAND_TYPES = ["lowshelf", "peaking", "highshelf"];
export const FREQ_MIN = 20, FREQ_MAX = 20000;

export function stripDefault() {
  return {
    eq: {
      on: true,
      hp: { on: false, f: 80 },
      lp: { on: false, f: 16000 },
      bands: [
        { on: true, type: "lowshelf", f: 100, g: 0, q: 0.707 },
        { on: true, type: "peaking", f: 400, g: 0, q: 1 },
        { on: true, type: "peaking", f: 2500, g: 0, q: 1 },
        { on: true, type: "highshelf", f: 8000, g: 0, q: 0.707 },
      ],
    },
    gate: { on: false, thr: -50, range: -40, att: 2, rel: 150 },
    comp: { on: false, thr: -18, ratio: 3, att: 10, rel: 150, makeup: 0 },
    lim: { on: false, ceil: -1 },
    pan: 0,
  };
}

// The ranges of every number (used by the panels and to keep saved values sane).
export const STRIP_RANGES = {
  f: [FREQ_MIN, FREQ_MAX], g: [-18, 18, 0.1], q: [0.2, 10, 0.01],
  hp: [20, 1000, 1], lp: [1000, 20000, 10],
  gateThr: [-80, 0, 0.5], gateRange: [-80, 0, 1], gateAtt: [0.1, 50, 0.1], gateRel: [5, 1000, 1],
  compThr: [-60, 0, 0.5], ratio: [1, 20, 0.1], compAtt: [0.5, 200, 0.5], compRel: [10, 2000, 5], makeup: [0, 24, 0.5],
  ceil: [-12, 0, 0.1], pan: [-100, 100, 1],
};

const num = (v, d, [a, b]) => { const x = Number(v); return Number.isFinite(x) ? Math.max(a, Math.min(b, x)) : d; };

// A full strip from what is saved (missing parts get their defaults).
export function stripOf(saved) {
  const d = stripDefault(), s = saved || {};
  const e = s.eq || {};
  const bands = d.eq.bands.map((b, i) => {
    const x = (e.bands || [])[i] || {};
    return { on: x.on !== false, type: BAND_TYPES.includes(x.type) ? x.type : b.type, f: num(x.f, b.f, STRIP_RANGES.f), g: num(x.g, b.g, STRIP_RANGES.g), q: num(x.q, b.q, STRIP_RANGES.q) };
  });
  return {
    eq: { on: e.on !== false, hp: { on: !!e.hp?.on, f: num(e.hp?.f, 80, STRIP_RANGES.hp) }, lp: { on: !!e.lp?.on, f: num(e.lp?.f, 16000, STRIP_RANGES.lp) }, bands },
    gate: { on: !!s.gate?.on, thr: num(s.gate?.thr, -50, STRIP_RANGES.gateThr), range: num(s.gate?.range, -40, STRIP_RANGES.gateRange), att: num(s.gate?.att, 2, STRIP_RANGES.gateAtt), rel: num(s.gate?.rel, 150, STRIP_RANGES.gateRel) },
    comp: { on: !!s.comp?.on, thr: num(s.comp?.thr, -18, STRIP_RANGES.compThr), ratio: num(s.comp?.ratio, 3, STRIP_RANGES.ratio), att: num(s.comp?.att, 10, STRIP_RANGES.compAtt), rel: num(s.comp?.rel, 150, STRIP_RANGES.compRel), makeup: num(s.comp?.makeup, 0, STRIP_RANGES.makeup) },
    lim: { on: !!s.lim?.on, ceil: num(s.lim?.ceil, -1, STRIP_RANGES.ceil) },
    pan: num(s.pan, 0, STRIP_RANGES.pan),
  };
}

const eqLive = (s) => s.eq.on && (s.eq.hp.on || s.eq.lp.on || s.eq.bands.some((b) => b.on && Math.abs(b.g) >= 0.05));
export const stripLive = (saved) => { const s = stripOf(saved); return eqLive(s) || s.gate.on || s.comp.on || s.lim.on || s.pan !== 0; };
// Changes when the preview chain must be built again (the fader and pan are set without a rebuild).
export const stripSig = (saved) => { const s = stripOf(saved); return JSON.stringify([eqLive(s) ? s.eq : 0, s.gate.on ? s.gate : 0, s.comp.on ? s.comp : 0, s.lim.on ? s.lim : 0]); };

const lin = (db) => Math.pow(10, db / 20);
const f4 = (x) => Number(x).toFixed(4);
// The pan of a stereo signal, as the browser's StereoPannerNode does it (equal power).
export function panGains(pan) {
  const p = Math.max(-1, Math.min(1, pan / 100));
  const x = p <= 0 ? p + 1 : p;
  return { p, gl: Math.cos((x * Math.PI) / 2), gr: Math.sin((x * Math.PI) / 2) };
}

// ---------- export: FFmpeg filters ----------
// gainDb: the fader (with mute/solo decided before); withPan false for the master.
export function stripFfmpeg(saved, { gainDb = 0, withPan = true } = {}) {
  const s = stripOf(saved), f = [];
  if (s.gate.on) f.push(`agate=threshold=${f4(lin(s.gate.thr))}:range=${f4(lin(s.gate.range))}:ratio=20:attack=${s.gate.att}:release=${s.gate.rel}:detection=peak`);
  if (eqLive(s)) {
    if (s.eq.hp.on) f.push(`highpass=f=${s.eq.hp.f}:p=2:t=q:w=0.7071`);
    for (const b of s.eq.bands) {
      if (!b.on || Math.abs(b.g) < 0.05) continue;
      if (b.type === "peaking") f.push(`equalizer=f=${b.f}:t=q:w=${b.q}:g=${b.g}`);
      else f.push(`${b.type}=f=${b.f}:g=${b.g}:t=q:w=0.7071`);
    }
    if (s.eq.lp.on) f.push(`lowpass=f=${s.eq.lp.f}:p=2:t=q:w=0.7071`);
  }
  if (s.comp.on) f.push(`acompressor=threshold=${f4(lin(s.comp.thr))}:ratio=${s.comp.ratio}:attack=${s.comp.att}:release=${s.comp.rel}:makeup=${f4(Math.max(1, lin(s.comp.makeup)))}:knee=2:detection=peak`);
  if (s.lim.on) f.push(`alimiter=limit=${f4(lin(s.lim.ceil))}:attack=1:release=50:level=disabled`);
  if (Math.abs(gainDb) > 0.001) f.push(`volume=${gainDb.toFixed(3)}dB`);
  if (withPan && s.pan) {
    const { p, gl, gr } = panGains(s.pan);
    f.push(p <= 0 ? `pan=stereo|c0=c0+${f4(gl)}*c1|c1=${f4(gr)}*c1` : `pan=stereo|c0=${f4(gl)}*c0|c1=c1+${f4(gr)}*c0`);
  }
  return f.join(",");
}

// ---------- preview: Web Audio nodes ----------
// Returns {input, output, nodes} for the gate, EQ, compressor and limiter (the fader and pan are the
// track bus's own nodes). The gate needs the worklet; gateReady says whether it is loaded.
export function stripNodes(ctx, saved, gateReady = false) {
  const s = stripOf(saved);
  const input = ctx.createGain();
  let last = input;
  const nodes = [input];
  const chain = (node) => { last.connect(node); last = node; nodes.push(node); return node; };
  if (s.gate.on && gateReady) {
    const g = new AudioWorkletNode(ctx, "etm-gate", { outputChannelCount: [2], parameterData: { thr: s.gate.thr, range: s.gate.range, att: s.gate.att, rel: s.gate.rel } });
    chain(g);
  }
  if (eqLive(s)) {
    const bq = (type, f, q, g = 0) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = g; return chain(b); };
    // a 2-pole high / low pass with Q 0.7071 (the browser counts their Q in dB: -3.01 dB)
    if (s.eq.hp.on) bq("highpass", s.eq.hp.f, -3.0103);
    for (const b of s.eq.bands) if (b.on && Math.abs(b.g) >= 0.05) bq(b.type, b.f, b.type === "peaking" ? b.q : 0.7071, b.g);
    if (s.eq.lp.on) bq("lowpass", s.eq.lp.f, -3.0103);
  }
  if (s.comp.on) {
    const k = ctx.createDynamicsCompressor();
    k.threshold.value = s.comp.thr; k.ratio.value = s.comp.ratio; k.knee.value = 2; k.attack.value = s.comp.att / 1000; k.release.value = s.comp.rel / 1000;
    chain(k);
    // the browser's compressor adds its own make-up gain; take it off so only ours is left
    const auto = Math.pow(1 / lin(s.comp.thr * (1 - 1 / s.comp.ratio)), 0.6);
    const mk = ctx.createGain(); mk.gain.value = lin(s.comp.makeup) / auto; chain(mk);
  }
  if (s.lim.on) {
    const k = ctx.createDynamicsCompressor();
    k.threshold.value = s.lim.ceil; k.ratio.value = 20; k.knee.value = 0; k.attack.value = 0.001; k.release.value = 0.05;
    chain(k);
    const auto = Math.pow(1 / lin(s.lim.ceil * (1 - 1 / 20)), 0.6);
    const mk = ctx.createGain(); mk.gain.value = 1 / auto; chain(mk);
  }
  return { input, output: last, nodes };
}

// ---------- drawing: the EQ curve ----------
// The response (dB) of the EQ at the frequencies freqs (the same biquads as above, 48 kHz).
export function eqResponse(saved, freqs, fs = 48000) {
  const s = stripOf(saved);
  const out = new Float64Array(freqs.length);
  if (!s.eq.on) return out;
  const parts = [];
  if (s.eq.hp.on) parts.push(rbj("highpass", s.eq.hp.f, 0.7071, 0, fs));
  for (const b of s.eq.bands) if (b.on && Math.abs(b.g) >= 0.05) parts.push(rbj(b.type, b.f, b.type === "peaking" ? b.q : 0.7071, b.g, fs));
  if (s.eq.lp.on) parts.push(rbj("lowpass", s.eq.lp.f, 0.7071, 0, fs));
  freqs.forEach((f, i) => { let db = 0; for (const c of parts) db += magDb(c, f, fs); out[i] = db; });
  return out;
}
// One band alone (to draw its own curve).
export const bandResponse = (b, freqs, fs = 48000) => { const c = rbj(b.type, b.f, b.type === "peaking" ? b.q : 0.7071, b.g, fs); return freqs.map((f) => magDb(c, f, fs)); };

// Biquad coefficients (the Audio EQ Cookbook, as browsers and FFmpeg use them).
function rbj(type, f0, Q, gain, fs) {
  const A = Math.pow(10, gain / 40), w = (2 * Math.PI * f0) / fs, cw = Math.cos(w), sw = Math.sin(w);
  const al = sw / (2 * Q);
  let b0, b1, b2, a0, a1, a2;
  if (type === "peaking") { b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; }
  else if (type === "lowshelf") { const s = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s); a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s; }
  else if (type === "highshelf") { const s = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s); a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s; }
  else if (type === "highpass") { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
  else { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
function magDb([b0, b1, b2, a1, a2], f, fs) {
  const w = (2 * Math.PI * f) / fs, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2);
  const dr = 1 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / Math.max(1e-20, dr * dr + di * di));
}

// The level a compressor gives out for a level in (dB), for its little graph.
export function compCurve(c, x) { return x <= c.thr ? x : c.thr + (x - c.thr) / c.ratio; }
