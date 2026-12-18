// Stabilize, shared by the preview (gl.js) and the export (server/render.js).
// The server measures how the picture moves from frame to frame (server/track.js → an analysis
// {fps, t0, n, dx, dy, da}). Here that shaky path is smoothed (or held still) and every frame gets a
// correction: turn, shift and one zoom for the whole clip that hides the moving edges.
//
// clip.stab = {on, key, a, b, smooth (0-100), method "rot" | "pos", result "smooth" | "still",
//              framing "crop" | "none", max (largest auto zoom, %)}
// The correction works on the clip's frame (the picture filled or fitted to the sequence frame), after
// the push-in and before Motion: point v of the frame goes to z·(R(rot)·v + (x, y)), in frame heights.

export const STAB_DEFAULT = { on: true, smooth: 50, method: "rot", result: "smooth", framing: "crop", max: 150 };
export const stabOf = (clip) => (clip?.stab?.on && clip.stab.key ? { ...STAB_DEFAULT, ...clip.stab } : null);

// The source picture inside the clip's frame: half width / half height in frame heights.
// fit: "fill" or "fit"; W, H: the frame; sw, sh: the source picture.
export function stabBox(W, H, sw, sh, fit) {
  const s = fit === "fit" ? Math.min(W / sw, H / sh) : Math.max(W / sw, H / sh);
  return { A: W / H, hx: (sw * s) / H / 2, hy: (sh * s) / H / 2 };
}

const gauss = (arr, sigma) => {
  const n = arr.length, out = new Float64Array(n);
  if (sigma < 0.5) { out.set(arr); return out; }
  const R = Math.ceil(sigma * 3), w = new Float64Array(2 * R + 1);
  for (let k = -R; k <= R; k++) w[k + R] = Math.exp(-(k * k) / (2 * sigma * sigma));
  // past the ends the path goes on in the same direction (point reflection), so a steady pan stays
  const at = (j) => (j < 0 ? 2 * arr[0] - arr[Math.min(n - 1, -j)] : j >= n ? 2 * arr[n - 1] - arr[Math.max(0, 2 * (n - 1) - j)] : arr[j]);
  for (let i = 0; i < n; i++) {
    let s = 0, ws = 0;
    for (let k = -R; k <= R; k++) { s += at(i + k) * w[k + R]; ws += w[k + R]; }
    out[i] = s / ws;
  }
  return out;
};

// The zoom a frame needs so its corrected picture covers the whole frame.
function needZoom(x, y, rot, box, zmax) {
  const c = Math.cos(-rot), s = Math.sin(-rot);
  const ok = (z) => {
    for (const [px, py] of [[-box.A / 2, -0.5], [box.A / 2, -0.5], [-box.A / 2, 0.5], [box.A / 2, 0.5]]) {
      const ux = px / z - x, uy = py / z - y;
      const qx = c * ux - s * uy, qy = s * ux + c * uy;
      if (Math.abs(qx) > box.hx + 1e-6 || Math.abs(qy) > box.hy + 1e-6) return false;
    }
    return true;
  };
  if (ok(1)) return 1;
  if (!ok(zmax)) return zmax;
  let lo = 1, hi = zmax;
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; }
  return hi;
}

// Corrections for every analysed frame (cached on the analysis object).
export function stabSolve(an, st, box) {
  const key = [st.smooth, st.method, st.result, st.framing, st.max, box.A.toFixed(4), box.hx.toFixed(4), box.hy.toFixed(4)].join("|");
  an._solved = an._solved || new Map();
  if (an._solved.has(key)) return an._solved.get(key);
  const n = an.n, X = new Float64Array(n), Y = new Float64Array(n), Ang = new Float64Array(n);
  for (let i = 1; i < n; i++) { X[i] = X[i - 1] + an.dx[i]; Y[i] = Y[i - 1] + an.dy[i]; Ang[i] = Ang[i - 1] + an.da[i]; }
  let SX, SY, SA;
  if (st.result === "still") {
    const mean = (a) => { let s = 0; for (const v of a) s += v; return s / n; };
    SX = new Float64Array(n).fill(mean(X)); SY = new Float64Array(n).fill(mean(Y)); SA = new Float64Array(n).fill(mean(Ang));
  } else {
    const sigma = (0.03 + Math.pow(Math.max(0, Math.min(100, st.smooth)) / 100, 1.5) * 1.5) * an.fps;   // 50% ≈ half a second
    SX = gauss(X, sigma); SY = gauss(Y, sigma); SA = gauss(Ang, sigma);
  }
  const k = 2 * box.hy;                       // source heights → frame heights
  const cx = new Float32Array(n), cy = new Float32Array(n), ca = new Float32Array(n);
  for (let i = 0; i < n; i++) { cx[i] = (SX[i] - X[i]) * k; cy[i] = (SY[i] - Y[i]) * k; ca[i] = st.method === "pos" ? 0 : SA[i] - Ang[i]; }
  let z = 1;
  if (st.framing !== "none") {
    const zmax = Math.max(1, (st.max || 150) / 100);
    for (let i = 0; i < n; i++) z = Math.max(z, needZoom(cx[i], cy[i], ca[i], box, zmax));
  }
  const out = { cx, cy, ca, z };
  an._solved.set(key, out);
  if (an._solved.size > 12) an._solved.delete(an._solved.keys().next().value);
  return out;
}

// The correction at source time `srcTime`: {x, y, rot, z, outside} (outside: the clip runs past what
// was analysed, the nearest frame is used).
export function stabAt(an, st, box, srcTime) {
  const s = stabSolve(an, st, box);
  const f = (srcTime - an.t0) * an.fps;
  const i = Math.max(0, Math.min(an.n - 1, Math.round(f)));
  return { x: s.cx[i], y: s.cy[i], rot: s.ca[i], z: s.z, outside: f < -1 || f > an.n };
}

// The analysed source range for a clip: its used part with half a second either side.
export function stabRange(clip, media) {
  const a = Math.max(0, (clip.in || 0) - 0.5);
  const b = Math.min(media.duration || Infinity, (clip.in || 0) + clip.dur * (clip.speed || 1) + 0.5);
  return [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000];
}
// True when the clip now uses more than was analysed (trimmed longer since).
export const stabStale = (clip) => !!clip.stab?.key && ((clip.in || 0) < clip.stab.a - 0.02 || (clip.in || 0) + clip.dur * (clip.speed || 1) > clip.stab.b + 0.02);
