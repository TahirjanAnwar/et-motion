// Music: tempo, beat grid, accents, quiet stops and loudness (same method as the teaser skill's
// analyze_music.py), and shortening a song to a target length with one jump between two places
// that sound alike, a whole number of bars apart (music_edit.py).
import path from "node:path";
import fs from "node:fs";
import { run, ffmpegPath } from "./util.js";

export async function loadPcm(file, sr = 22050, signal) {
  const { stdout } = await run(ffmpegPath(), ["-v", "error", "-nostdin", "-i", file, "-vn", "-ac", "1", "-ar", String(sr), "-f", "s16le", "pipe:1"],
    { binary: true, signal });
  const n = Math.floor(stdout.length / 2);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = stdout.readInt16LE(i * 2) / 32768;
  return x;
}

// In-place radix-2 FFT.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

// Magnitude spectrogram (scipy.signal.stft scaling: periodic Hann, divided by the window sum).
// startPad: zeros added before the signal (scipy boundary="zeros" adds nperseg/2).
function stft(x, nper, hop, { startPad = 0, endPad = 0, power = false } = {}) {
  const win = new Float64Array(nper);
  let wsum = 0;
  for (let i = 0; i < nper; i++) { win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nper); wsum += win[i]; }
  const total = x.length + startPad + endPad;
  const frames = Math.max(0, Math.floor((total - nper) / hop) + 1);
  const bins = nper / 2 + 1;
  const out = new Array(frames);
  const re = new Float64Array(nper), im = new Float64Array(nper);
  for (let f = 0; f < frames; f++) {
    const s0 = f * hop - startPad;
    for (let i = 0; i < nper; i++) {
      const k = s0 + i;
      re[i] = k >= 0 && k < x.length ? x[k] * win[i] : 0;
      im[i] = 0;
    }
    fft(re, im);
    const mag = new Float32Array(bins);
    for (let b = 0; b < bins; b++) {
      const m2 = (re[b] * re[b] + im[b] * im[b]) / (wsum * wsum);
      mag[b] = power ? m2 : Math.sqrt(m2);
    }
    out[f] = mag;
  }
  return out;
}

function medfilt(a, k) {
  const h = (k - 1) / 2, out = new Float64Array(a.length), w = new Float64Array(k);
  for (let i = 0; i < a.length; i++) {
    for (let j = -h; j <= h; j++) { const t = i + j; w[j + h] = t >= 0 && t < a.length ? a[t] : 0; }
    out[i] = Float64Array.from(w).sort()[h];
  }
  return out;
}

function quantile(a, q) {
  const s = Float64Array.from(a).sort();
  const pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

function median(a) { return quantile(a, 0.5); }

export async function analyzeMusic(file, { signal } = {}) {
  const sr = 22050, hop = 256, nper = 1024;
  const x = await loadPcm(file, sr, signal);
  const dur = x.length / sr;
  if (dur < 5) throw new Error("The music is too short.");
  const S = stft(x, nper, hop);
  const fr = sr / hop;
  const n = S.length;
  // spectral flux on log magnitude
  let flux = new Float64Array(n);
  let prev = S[0].map((v) => Math.log1p(30 * v));
  for (let f = 0; f < n; f++) {
    const cur = S[f].map((v) => Math.log1p(30 * v));
    let s = 0;
    for (let b = 0; b < cur.length; b++) { const d = cur[b] - prev[b]; if (d > 0) s += d; }
    flux[f] = s;
    prev = cur;
  }
  const med = medfilt(flux, 31);
  let mx = 0;
  for (let i = 0; i < n; i++) { flux[i] = Math.max(0, flux[i] - med[i]); mx = Math.max(mx, flux[i]); }
  for (let i = 0; i < n; i++) flux[i] /= mx + 1e-9;
  // loudness per frame (moving RMS over one hop, centred)
  const pre = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) pre[i + 1] = pre[i] + x[i] * x[i];
  const db = new Float64Array(n);
  for (let f = 0; f < n; f++) {
    const c = f * hop, a = Math.max(0, c - hop / 2), b = Math.min(x.length, c + hop / 2);
    db[f] = 20 * Math.log10(Math.sqrt((pre[b] - pre[a]) / hop) + 1e-6);
  }
  // tempo: autocorrelation of the onset envelope, 70-180 BPM
  const lagLo = Math.ceil((60 / 180) * fr), lagHi = Math.floor((60 / 70) * fr);
  let bestLag = lagLo, bestAc = -1;
  for (let lag = lagLo; lag <= lagHi; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += flux[i] * flux[i + lag];
    if (s > bestAc) { bestAc = s; bestLag = lag; }
  }
  const period = bestLag / fr;
  const bpm = 60 / period;
  const p = bestLag;
  // phase: the offset whose comb collects the most onset energy
  let phase = 0, bestComb = -1;
  for (let k = 0; k < p; k++) {
    let s = 0;
    for (let i = k; i < n; i += p) s += flux[i];
    if (s > bestComb) { bestComb = s; phase = k; }
  }
  // beats: follow the grid, snapping each beat to the strongest onset within +-60 ms
  const centre = nper / 2 / sr;           // a frame's time is the middle of its window
  const w = Math.round(0.06 * fr);
  const beats = [];
  for (let k = phase; k < n;) {
    const lo = Math.max(0, k - w), hi = Math.min(n, k + w + 1);
    let j = k, m = 0;
    for (let i = lo; i < hi; i++) if (flux[i] > m) { m = flux[i]; j = i; }
    if (m <= 0.05) j = k;
    beats.push(j / fr + centre);
    k = j + p;
  }
  // accents: the strongest onsets (top 4%) that are also loud
  const thr = quantile(flux, 0.96), mdb = median(db);
  const peaks = [];
  for (let i = 1; i < n - 1; i++) if (flux[i] >= thr && flux[i] > flux[i - 1] && flux[i] >= flux[i + 1]) peaks.push(i);
  peaks.sort((a, b) => flux[b] - flux[a]);
  const keep = [], dist = Math.round(0.25 * fr);
  for (const i of peaks) if (!keep.some((k) => Math.abs(k - i) < dist)) keep.push(i);
  const accents = keep.sort((a, b) => a - b).filter((i) => db[i] > mdb - 6).map((i) => r3(i / fr + centre));
  // stops: at least 0.25 s, 20 dB under the median, not at the very start or end
  const stops = [];
  for (let i = 0; i < n;) {
    if (db[i] < mdb - 20) {
      let j = i;
      while (j < n && db[j] < mdb - 20) j++;
      if ((j - i) / fr >= 0.25 && i / fr > 1 && i / fr < dur - 2) stops.push([r3(i / fr), r3(j / fr)]);
      i = j;
    } else i++;
  }
  const step = Math.round(2 * fr), loud = [];
  for (let s = 0; s < n; s += step) {
    let a = 0, c = 0;
    for (let i = s; i < Math.min(n, s + step); i++) { a += db[i]; c++; }
    loud.push(Math.round((a / c) * 10) / 10);
  }
  return {
    file, duration: r3(dur), bpm: Math.round(bpm * 100) / 100, beat_period: Math.round(period * 10000) / 10000,
    beats: beats.map(r3), accents, stops, loudness_db_per_2s: loud, median_db: Math.round(mdb * 10) / 10,
  };
}

function r3(v) { return Math.round(v * 1000) / 1000; }

// 12 pitch classes + loudness per beat, for comparing two places in the song.
async function chromaPerBeat(file, beats, signal) {
  const sr = 22050, nper = 4096, hop = 512;
  const x = await loadPcm(file, sr, signal);
  const P = stft(x, nper, hop, { startPad: nper / 2, endPad: nper / 2 + ((hop - ((x.length) % hop)) % hop), power: true });
  const bins = nper / 2 + 1;
  const cls = new Int8Array(bins).fill(-1);
  for (let b = 0; b < bins; b++) {
    const f = (b * sr) / nper;
    if (f > 60 && f < 5000) cls[b] = ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12;
  }
  const feats = [];
  for (let i = 0; i < beats.length - 1; i++) {
    const v = new Float64Array(12);
    let e = 0, cnt = 0;
    const f0 = Math.ceil((beats[i] * sr) / hop), f1 = Math.ceil((beats[i + 1] * sr) / hop);
    for (let f = f0; f < f1 && f < P.length; f++) {
      const row = P[f];
      for (let b = 0; b < bins; b++) { e += row[b]; if (cls[b] >= 0) v[cls[b]] += row[b]; }
      cnt++;
    }
    let norm = 0;
    for (let k = 0; k < 12; k++) { if (cnt) v[k] /= cnt; norm += v[k] * v[k]; }
    norm = Math.sqrt(norm) + 1e-9;
    const vec = Array.from(v, (a) => a / norm);
    vec.push((cnt ? Math.log10(e + 1e-9) : -9) / 10);
    feats.push(vec);
  }
  return feats;
}

const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// Shortens (or keeps) the song for a teaser of about `target` seconds and writes outFile (WAV 48 kHz).
// Returns the new beat grid. A song shorter than the target is kept whole.
export async function fitMusic(file, analysis, target, outFile, { keepIntroBeats = 24, xfade = 0.04, signal } = {}) {
  const A = analysis;
  const beats = A.beats, per = A.beat_period;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const remove = A.duration - target;
  let plan = null;
  if (remove > 2 * per) {
    const F = await chromaPerBeat(file, beats, signal);
    const n = F.length;
    let best = null;
    for (let ia = Math.min(keepIntroBeats, Math.max(4, n - 48)); ia < n - 40; ia++) {
      for (let ib = ia + 4; ib < n - 16; ib += 1) {
        if ((ib - ia) % 4) continue;
        const dt = beats[ib] - beats[ia];
        if (Math.abs(dt - remove) > 6 * per) continue;
        const wv = 8;
        const before = [], after = [];
        for (let k = 1; k < wv; k++) if (ia - k >= 0) before.push(dot(F[ia - k], F[ib - k]));
        for (let k = 0; k < wv; k++) if (ib + k < n) after.push(dot(F[ia + k], F[ib + k]));
        const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
        const score = mean(before) + mean(after) - (0.02 * Math.abs(dt - remove)) / per - (ia % 16 ? 0.05 : 0);
        if (!best || score > best.score) best = { score, ia, ib, dt };
      }
    }
    plan = best;
  }
  if (plan) {
    const { ia, ib, dt } = plan;
    const ta = beats[ia], tb = beats[ib];
    const flt = `[0]atrim=0:${(ta + xfade / 2).toFixed(4)},asetpts=PTS-STARTPTS[p1];` +
      `[0]atrim=${(tb - xfade / 2).toFixed(4)},asetpts=PTS-STARTPTS[p2];[p1][p2]acrossfade=d=${xfade}:c1=tri:c2=tri[o]`;
    await run(ffmpegPath(), ["-v", "error", "-nostdin", "-y", "-i", file, "-filter_complex", flt, "-map", "[o]", "-ar", "48000", "-c:a", "pcm_s24le", outFile], { signal });
    const nb = [...beats.slice(0, ia), ...beats.slice(ib).map((b) => b - dt)].map(r3);
    const acc = [...A.accents.filter((t) => t < ta), ...A.accents.filter((t) => t >= tb).map((t) => t - dt)].map(r3);
    const stops = [...A.stops.filter((s) => s[1] < ta), ...A.stops.filter((s) => s[0] >= tb).map((s) => [r3(s[0] - dt), r3(s[1] - dt)])];
    return { file: outFile, source: file, duration: r3(A.duration - dt), bpm: A.bpm, beat_period: per, beats: nb, accents: acc, stops,
      jump: { from_beat: ia, to_beat: ib, from_s: r3(ta), to_s: r3(tb), removed_s: r3(dt), score: Math.round(plan.score * 1000) / 1000 } };
  }
  // No good jump (or nothing to remove): end on a whole bar near the target with a soft fade.
  let endBeat = beats.length - 1;
  if (remove > 0) {
    for (let i = 0; i < beats.length; i += 4) if (beats[i] <= target + per) endBeat = i;
  }
  const end = remove > 0 ? Math.min(A.duration, beats[endBeat] + per * 2) : A.duration;
  const fade = remove > 0 ? Math.min(3, per * 4) : 0;
  const af = fade ? `,afade=t=out:st=${(end - fade).toFixed(3)}:d=${fade.toFixed(3)}` : "";
  await run(ffmpegPath(), ["-v", "error", "-nostdin", "-y", "-i", file, "-af", `atrim=0:${end.toFixed(4)}${af}`, "-ar", "48000", "-c:a", "pcm_s24le", outFile], { signal });
  return { file: outFile, source: file, duration: r3(end), bpm: A.bpm, beat_period: per, beats: beats.filter((b) => b < end - 0.05),
    accents: A.accents.filter((t) => t < end), stops: A.stops.filter((s) => s[1] < end), jump: null };
}
