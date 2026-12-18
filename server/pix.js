// Small picture helpers for the smart tools (server side): float planes, resizing, box means and the
// colour guided filter (He et al.), which makes a rough AI mask follow the picture's own edges.
// A plane is a Float32Array of w × h values; colour pictures are three planes (r, g, b) of 0..1.

// rgb24 bytes → three planes of 0..1.
export function planesOf(buf, w, h) {
  const P = w * h, r = new Float32Array(P), g = new Float32Array(P), b = new Float32Array(P);
  for (let i = 0, j = 0; i < P; i++, j += 3) { r[i] = buf[j] / 255; g[i] = buf[j + 1] / 255; b[i] = buf[j + 2] / 255; }
  return [r, g, b];
}

// Smaller copy by averaging each target pixel's footprint (no aliasing). W2 ≤ w, H2 ≤ h.
export function shrink(src, w, h, W2, H2) {
  const out = new Float32Array(W2 * H2);
  const fx = w / W2, fy = h / H2;
  // column weights once
  const xs = [];
  for (let X = 0; X < W2; X++) {
    const a = X * fx, b = a + fx, list = [];
    for (let x = Math.floor(a); x < Math.min(w, Math.ceil(b)); x++) list.push(x, Math.min(b, x + 1) - Math.max(a, x));
    xs.push(list);
  }
  const row = new Float32Array(W2);
  for (let Y = 0; Y < H2; Y++) {
    const a = Y * fy, b = a + fy;
    row.fill(0);
    let ws = 0;
    for (let y = Math.floor(a); y < Math.min(h, Math.ceil(b)); y++) {
      const wy = Math.min(b, y + 1) - Math.max(a, y), o = y * w;
      ws += wy;
      for (let X = 0; X < W2; X++) {
        const l = xs[X];
        let s = 0;
        for (let k = 0; k < l.length; k += 2) s += src[o + l[k]] * l[k + 1];
        row[X] += s * wy;
      }
    }
    const o = Y * W2;
    for (let X = 0; X < W2; X++) out[o + X] = row[X] / (ws * fx);
  }
  return out;
}

// Bigger (or any) copy by bilinear sampling, pixel centres lined up.
export function stretch(src, w, h, W2, H2, out = new Float32Array(W2 * H2)) {
  const sx = w / W2, sy = h / H2;
  const x0 = new Int32Array(W2), x1 = new Int32Array(W2), fx = new Float32Array(W2);
  for (let X = 0; X < W2; X++) {
    const u = Math.min(w - 1, Math.max(0, (X + 0.5) * sx - 0.5));
    x0[X] = Math.floor(u); x1[X] = Math.min(w - 1, x0[X] + 1); fx[X] = u - x0[X];
  }
  for (let Y = 0; Y < H2; Y++) {
    const v = Math.min(h - 1, Math.max(0, (Y + 0.5) * sy - 0.5));
    const y0 = Math.floor(v), y1 = Math.min(h - 1, y0 + 1), fy = v - y0;
    const r0 = y0 * w, r1 = y1 * w, o = Y * W2;
    for (let X = 0; X < W2; X++) {
      const a = src[r0 + x0[X]] + (src[r0 + x1[X]] - src[r0 + x0[X]]) * fx[X];
      const b = src[r1 + x0[X]] + (src[r1 + x1[X]] - src[r1 + x0[X]]) * fx[X];
      out[o + X] = a + (b - a) * fy;
    }
  }
  return out;
}

// Mean over the (2r+1)² square around each pixel (the square cut at the picture's edges).
export function boxMean(src, w, h, r, out = new Float32Array(w * h)) {
  const tmp = new Float32Array(w * h), pre = new Float64Array(Math.max(w, h) + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) pre[x + 1] = pre[x] + src[o + x];
    for (let x = 0; x < w; x++) { const a = Math.max(0, x - r), b = Math.min(w, x + r + 1); tmp[o + x] = (pre[b] - pre[a]) / (b - a); }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) pre[y + 1] = pre[y] + tmp[y * w + x];
    for (let y = 0; y < h; y++) { const a = Math.max(0, y - r), b = Math.min(h, y + r + 1); out[y * w + x] = (pre[b] - pre[a]) / (b - a); }
  }
  return out;
}

const mul = (a, b) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] * b[i]; return o; };

// Colour guided filter, the fast way: worked out on small copies (guide I: three planes, mask p, both
// w × h) and laid onto the full-size guide F (three planes, W × H). r: radius on the small copies;
// eps: how much an edge must stand out to be kept (0..1 colour units squared); gate: {plane (w × h),
// lo, hi}: the result is multiplied by smoothstep(lo, hi, gate). Returns the mask W × H.
export function guidedColor(I, p, w, h, r, eps, F, W, H, gate = null) {
  const [R, G, B] = I;
  const mR = boxMean(R, w, h, r), mG = boxMean(G, w, h, r), mB = boxMean(B, w, h, r), mP = boxMean(p, w, h, r);
  const vRR = boxMean(mul(R, R), w, h, r), vRG = boxMean(mul(R, G), w, h, r), vRB = boxMean(mul(R, B), w, h, r);
  const vGG = boxMean(mul(G, G), w, h, r), vGB = boxMean(mul(G, B), w, h, r), vBB = boxMean(mul(B, B), w, h, r);
  const pR = boxMean(mul(R, p), w, h, r), pG = boxMean(mul(G, p), w, h, r), pB = boxMean(mul(B, p), w, h, r);
  const n = w * h, aR = new Float32Array(n), aG = new Float32Array(n), aB = new Float32Array(n), bb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const rr = vRR[i] - mR[i] * mR[i] + eps, rg = vRG[i] - mR[i] * mG[i], rb = vRB[i] - mR[i] * mB[i];
    const gg = vGG[i] - mG[i] * mG[i] + eps, gb = vGB[i] - mG[i] * mB[i], b2 = vBB[i] - mB[i] * mB[i] + eps;
    const cr = pR[i] - mR[i] * mP[i], cg = pG[i] - mG[i] * mP[i], cb = pB[i] - mB[i] * mP[i];
    // inverse of the symmetric 3×3 [rr rg rb; rg gg gb; rb gb b2]
    const i00 = gg * b2 - gb * gb, i01 = rb * gb - rg * b2, i02 = rg * gb - rb * gg;
    const i11 = rr * b2 - rb * rb, i12 = rb * rg - rr * gb, i22 = rr * gg - rg * rg;
    const det = rr * i00 + rg * i01 + rb * i02;
    const k = Math.abs(det) > 1e-12 ? 1 / det : 0;
    aR[i] = (i00 * cr + i01 * cg + i02 * cb) * k;
    aG[i] = (i01 * cr + i11 * cg + i12 * cb) * k;
    aB[i] = (i02 * cr + i12 * cg + i22 * cb) * k;
    bb[i] = mP[i] - aR[i] * mR[i] - aG[i] * mG[i] - aB[i] * mB[i];
  }
  // the small a, b laid onto the full picture (bilinear) in one pass; gate (w × h, optional) is
  // multiplied in through smoothstep(g0, g1)
  const A0 = boxMean(aR, w, h, r), A1 = boxMean(aG, w, h, r), A2 = boxMean(aB, w, h, r), A3 = boxMean(bb, w, h, r);
  const [FR, FG, FB] = F, q = new Float32Array(W * H);
  const sx = w / W, sy = h / H;
  const x0 = new Int32Array(W), x1 = new Int32Array(W), fx = new Float32Array(W);
  for (let X = 0; X < W; X++) {
    const u = Math.min(w - 1, Math.max(0, (X + 0.5) * sx - 0.5));
    x0[X] = Math.floor(u); x1[X] = Math.min(w - 1, x0[X] + 1); fx[X] = u - x0[X];
  }
  const g = gate?.plane, g0 = gate?.lo ?? 0, gd = Math.max(1e-6, (gate?.hi ?? 1) - g0);
  const planes = g ? [A0, A1, A2, A3, g] : [A0, A1, A2, A3], np = planes.length;
  // each small row stretched across once (kept for the two output rows that need it)
  const rows = new Map();
  const rowOf = (y) => {
    let r = rows.get(y);
    if (r) return r;
    r = planes.map((pl) => {
      const o = y * w, out = new Float32Array(W);
      for (let X = 0; X < W; X++) out[X] = pl[o + x0[X]] + (pl[o + x1[X]] - pl[o + x0[X]]) * fx[X];
      return out;
    });
    rows.set(y, r);
    if (rows.size > 3) rows.delete(rows.keys().next().value);
    return r;
  };
  const cur = new Array(np);
  for (let Y = 0; Y < H; Y++) {
    const v = Math.min(h - 1, Math.max(0, (Y + 0.5) * sy - 0.5));
    const y0 = Math.floor(v), fy = v - y0, o = Y * W;
    const ra = rowOf(y0), rb = rowOf(Math.min(h - 1, y0 + 1));
    for (let k = 0; k < np; k++) {
      const a = ra[k], b = rb[k], c = cur[k] || (cur[k] = new Float32Array(W));
      for (let X = 0; X < W; X++) c[X] = a[X] + (b[X] - a[X]) * fy;
    }
    const [c0, c1, c2, c3, cg] = cur;
    for (let X = 0; X < W; X++) {
      const i = o + X;
      let val = c0[X] * FR[i] + c1[X] * FG[i] + c2[X] * FB[i] + c3[X];
      if (cg) {
        let t = (cg[X] - g0) / gd;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        val *= t * t * (3 - 2 * t);
      }
      q[i] = val;
    }
  }
  return q;
}

// Half-size copy of a plane (2 × 2 average; an odd last row or column is dropped).
export function halve(src, w, h) {
  const w2 = w >> 1, h2 = h >> 1, out = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    const a = 2 * y * w, b = a + w, o = y * w2;
    for (let x = 0; x < w2; x++) out[o + x] = 0.25 * (src[a + 2 * x] + src[a + 2 * x + 1] + src[b + 2 * x] + src[b + 2 * x + 1]);
  }
  return out;
}
