// Small signal helpers for the server: an FFT, cross-correlation and peak finding.

// In-place radix-2 complex FFT (re, im: Float64Array of a power-of-two length).
export function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    // twiddles from a table for this pass (more exact than multiplying them up)
    const wr = new Float64Array(half), wi = new Float64Array(half);
    for (let k = 0; k < half; k++) { wr[k] = Math.cos(ang * k); wi[k] = Math.sin(ang * k); }
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * wr[k] - im[b] * wi[k], xi = re[b] * wi[k] + im[b] * wr[k];
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

export const nextPow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

// c(lag) = Σ a[t + lag] · b[t] for lag in [-(b.length - 1), a.length - 1].
// phat: whiten the spectrum first (GCC-PHAT), good for exact timing between two microphones.
// Returns {at(lag), min, max}.
export function xcorr(a, b, { phat = false } = {}) {
  const N = nextPow2(a.length + b.length);
  const ar = new Float64Array(N), ai = new Float64Array(N), br = new Float64Array(N), bi = new Float64Array(N);
  ar.set(a); br.set(b);
  fft(ar, ai); fft(br, bi);
  for (let k = 0; k < N; k++) {
    // A · conj(B)
    let r = ar[k] * br[k] + ai[k] * bi[k], i = ai[k] * br[k] - ar[k] * bi[k];
    if (phat) { const m = Math.hypot(r, i) + 1e-12; r /= m; i /= m; }
    ar[k] = r; ai[k] = i;
  }
  fft(ar, ai, true);
  return { at: (lag) => ar[(lag + N) % N], min: -(b.length - 1), max: a.length - 1 };
}

// The best lag in [lo, hi] with a sub-step position (a parabola through the top three values),
// how far it stands out (z: standard deviations above the mean) and the next best peak away from it.
export function bestLag(c, lo = c.min, hi = c.max, guard = 1) {
  lo = Math.max(lo, c.min); hi = Math.min(hi, c.max);
  let best = lo, bv = -Infinity, sum = 0, sum2 = 0, n = 0;
  for (let k = lo; k <= hi; k++) {
    const v = c.at(k);
    sum += v; sum2 += v * v; n++;
    if (v > bv) { bv = v; best = k; }
  }
  const mean = sum / n, sd = Math.sqrt(Math.max(1e-30, sum2 / n - mean * mean));
  let second = -Infinity;
  for (let k = lo; k <= hi; k++) if (Math.abs(k - best) > guard) second = Math.max(second, c.at(k));
  let frac = 0;
  if (best > lo && best < hi) {
    const y0 = c.at(best - 1), y1 = bv, y2 = c.at(best + 1), d = y0 - 2 * y1 + y2;
    if (d < 0) frac = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / d));
  }
  return { lag: best + frac, value: bv, z: (bv - mean) / sd, ratio: second > 0 ? bv / second : Infinity, secondZ: (second - mean) / sd };
}
