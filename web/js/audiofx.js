// Audio clip effects, shared by the preview (Web Audio nodes) and the export (FFmpeg filters), built
// the same way on both sides so they sound alike: EQ (low shelf, presence peak, high shelf),
// compressor, reverb (a few echoes, aecho on the export), stereo balance, and noise reduction (the
// export only: browsers have no noise remover).
// clip.afx = [{id, type, on, p: {...}, tag?}]; tag marks effects that Essential Sound made.

const n = (k, min, max, step, def) => ({ k, min, max, step, def });
export const AFX = {
  eq: { params: [n("low", -24, 12, 0.5, 0), n("presence", -12, 12, 0.5, 0), n("high", -12, 12, 0.5, 0)] },
  compressor: { params: [n("amount", 0, 100, 1, 50)] },
  reverb: { params: [n("mix", 0, 100, 1, 30)] },
  pan: { params: [n("pan", -100, 100, 1, 0)] },
  denoise: { params: [n("amount", 0, 100, 1, 50)], exportOnly: true },
  gain: { params: [n("db", -30, 30, 0.1, 0)] },
};
export const AFX_IDS = Object.keys(AFX);

export function afxDefaults(type) { const p = {}; for (const d of AFX[type]?.params || []) p[d.k] = d.def; return p; }
export function newAfx(type) { return { id: "a" + Math.random().toString(36).slice(2, 9), type, on: true, p: afxDefaults(type) }; }
export function afxParams(e) { return { ...afxDefaults(e.type), ...(e.p || {}) }; }
export const liveAfx = (clip) => (clip?.afx || []).filter((e) => e.on !== false && AFX[e.type]);

const EQ = { low: 150, presence: 3000, high: 8000 };
const ECHO = { delays: [43, 79, 131, 197], decays: [0.55, 0.42, 0.3, 0.2] };
// compressor amount 0..100 -> threshold (dB) and ratio
const comp = (a) => ({ thr: -10 - a * 0.25, ratio: 1.5 + a * 0.065 });

// ---------- export: an FFmpeg filter chain ----------
export function afxFfmpeg(clip) {
  const f = [];
  for (const e of liveAfx(clip)) {
    const p = afxParams(e);
    if (e.type === "eq") {
      if (p.low) f.push(`lowshelf=f=${EQ.low}:g=${p.low}:t=q:w=0.707`);
      if (p.presence) f.push(`equalizer=f=${EQ.presence}:t=q:w=1:g=${p.presence}`);
      if (p.high) f.push(`highshelf=f=${EQ.high}:g=${p.high}:t=q:w=0.707`);
    } else if (e.type === "compressor" && p.amount > 0) {
      const c = comp(p.amount);
      f.push(`acompressor=threshold=${Math.pow(10, c.thr / 20).toFixed(5)}:ratio=${c.ratio.toFixed(2)}:attack=5:release=120:makeup=${(1 + p.amount / 100).toFixed(2)}`);
    } else if (e.type === "reverb" && p.mix > 0) {
      const m = p.mix / 100;
      f.push(`aecho=1:${(1 / (1 + m)).toFixed(4)}:${ECHO.delays.join("|")}:${ECHO.decays.map((d) => (d * m).toFixed(4)).join("|")}`);
    } else if (e.type === "pan" && p.pan) {
      const l = Math.min(1, 1 - p.pan / 100), r = Math.min(1, 1 + p.pan / 100);
      f.push(`pan=stereo|c0=${l.toFixed(4)}*c0|c1=${r.toFixed(4)}*c1`);
    } else if (e.type === "denoise" && p.amount > 0) {
      f.push(`afftdn=nr=${(6 + p.amount * 0.24).toFixed(1)}:nf=-40`);
    } else if (e.type === "gain" && p.db) {
      f.push(`volume=${p.db}dB`);
    }
  }
  return f.join(",");
}

// ---------- preview: Web Audio nodes between input and output ----------
// Returns {input, output, nodes}; output connects to the mix bus.
export function afxNodes(ctx, clip) {
  const input = ctx.createGain();
  let last = input;
  const nodes = [input];
  const chain = (node) => { last.connect(node); last = node; nodes.push(node); return node; };
  for (const e of liveAfx(clip)) {
    const p = afxParams(e);
    if (e.type === "eq") {
      if (p.low) { const b = ctx.createBiquadFilter(); b.type = "lowshelf"; b.frequency.value = EQ.low; b.gain.value = p.low; chain(b); }
      if (p.presence) { const b = ctx.createBiquadFilter(); b.type = "peaking"; b.frequency.value = EQ.presence; b.Q.value = 1; b.gain.value = p.presence; chain(b); }
      if (p.high) { const b = ctx.createBiquadFilter(); b.type = "highshelf"; b.frequency.value = EQ.high; b.gain.value = p.high; chain(b); }
    } else if (e.type === "compressor" && p.amount > 0) {
      const c = comp(p.amount), k = ctx.createDynamicsCompressor();
      k.threshold.value = c.thr; k.ratio.value = Math.min(20, c.ratio); k.knee.value = 0; k.attack.value = 0.005; k.release.value = 0.12;
      chain(k);
      const mk = ctx.createGain(); mk.gain.value = 1 + p.amount / 100; chain(mk);
    } else if (e.type === "reverb" && p.mix > 0) {
      const m = p.mix / 100, out = ctx.createGain();
      out.gain.value = 1 / (1 + m);
      last.connect(out);
      ECHO.delays.forEach((ms, i) => {
        const d = ctx.createDelay(1); d.delayTime.value = ms / 1000;
        const g = ctx.createGain(); g.gain.value = ECHO.decays[i] * m;
        last.connect(d); d.connect(g); g.connect(out); nodes.push(d, g);
      });
      last = out; nodes.push(out);
    } else if (e.type === "pan" && p.pan) {
      const sp = ctx.createChannelSplitter(2), mg = ctx.createChannelMerger(2);
      const l = ctx.createGain(), r = ctx.createGain();
      l.gain.value = Math.min(1, 1 - p.pan / 100); r.gain.value = Math.min(1, 1 + p.pan / 100);
      last.connect(sp); sp.connect(l, 0); sp.connect(r, 1); l.connect(mg, 0, 0); r.connect(mg, 0, 1);
      last = mg; nodes.push(sp, mg, l, r);
    } else if (e.type === "gain" && p.db) {
      const g = ctx.createGain(); g.gain.value = Math.pow(10, p.db / 20); chain(g);
    }
  }
  return { input, output: last, nodes };
}

// A key that changes when the preview chain must be built again.
export const afxSig = (clip) => JSON.stringify(liveAfx(clip).map((e) => [e.type, afxParams(e)]));
