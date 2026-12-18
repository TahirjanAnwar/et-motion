// Motion from pictures (server side): camera shake for Stabilize, and point tracking for the Tracker.
// Frames are read by FFmpeg as small grey pictures; patches are followed from frame to frame by
// normalised cross-correlation (coarse on a half-size picture, then fine, then to a fraction of a pixel).
import path from "node:path";
import { run, ffmpegPath, hasNvenc, hash, readJson, writeJson } from "./util.js";
import { cacheDir } from "./media.js";

export const STAB_VERSION = 3;

// ---------- frames ----------
// Reads frames [ss, ss + dur) of a file as grey pictures `w` wide; onFrame(gray, w, h, index) for each.
async function readFrames(media, ss, dur, w, onFrame, signal) {
  const ar = (media.width || 16) / (media.height || 9);
  const W = Math.max(64, Math.min(w, media.width || w) & ~1), H = Math.round(W / ar / 2) * 2;
  const size = W * H;
  let buf = Buffer.alloc(size), fill = 0, n = 0;
  const args = ["-hide_banner", "-v", "error", "-nostdin"];
  if (hasNvenc()) args.push("-hwaccel", "cuda");
  args.push("-ss", Math.max(0, ss).toFixed(4), "-t", dur.toFixed(4), "-i", media.path, "-an",
    "-vf", `scale=${W}:${H}:flags=area,format=gray`, "-fps_mode", "passthrough", "-f", "rawvideo", "-");   // each frame once
  await run(ffmpegPath(), args, {
    signal,
    onStdout: (d) => {
      let off = 0;
      while (off < d.length) {
        const k = Math.min(size - fill, d.length - off);
        d.copy(buf, fill, off, off + k);
        fill += k; off += k;
        if (fill === size) { onFrame(new Uint8Array(buf.buffer, buf.byteOffset, size), W, H, n++); buf = Buffer.alloc(size); fill = 0; }
      }
    },
  });
  return { W, H, n };
}

// The time of the first frame FFmpeg gives when it starts reading at ss (the first frame at or after ss).
const firstFrame = (ss, fps) => Math.ceil(Math.max(0, ss) * fps - 1e-3) / fps;

// A half-size copy (2×2 average).
function half(g, w, h) {
  const w2 = w >> 1, h2 = h >> 1, o = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const i = 2 * y * w + 2 * x;
    o[y * w2 + x] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1] + 2) >> 2;
  }
  return o;
}

// The patch (2r+1)² around (x, y) of picture g (w wide), as zero-mean values with their norm.
function patch(g, w, h, x, y, rx, ry = rx) {
  const pw = 2 * rx + 1, ph = 2 * ry + 1, v = new Float32Array(pw * ph);
  let s = 0;
  const x0 = Math.round(x) - rx, y0 = Math.round(y) - ry;
  for (let j = 0; j < ph; j++) {
    const yy = Math.min(h - 1, Math.max(0, y0 + j));
    for (let i = 0; i < pw; i++) { const val = g[yy * w + Math.min(w - 1, Math.max(0, x0 + i))]; v[j * pw + i] = val; s += val; }
  }
  const mean = s / v.length;
  let n2 = 0;
  for (let i = 0; i < v.length; i++) { v[i] -= mean; n2 += v[i] * v[i]; }
  return { v, rx, ry, pw, ph, norm: Math.sqrt(n2) };
}

// Best place of patch P in picture g near (cx, cy) ± R: {x, y, score (-1..1)}, to a fraction of a pixel.
function search(P, g, w, h, cx, cy, Rx, Ry = Rx) {
  const { v, rx, ry, pw, ph, norm } = P;
  const N = v.length;
  if (norm < 1e-3) return { x: cx, y: cy, score: 0 };
  const sw = 2 * Rx + 1, sh = 2 * Ry + 1, scores = new Float32Array(sw * sh).fill(-2);
  let best = -2, bi = 0, bj = 0;
  const ix = Math.round(cx), iy = Math.round(cy);
  for (let sj = 0; sj < sh; sj++) {
    const y0 = iy - Ry + sj - ry;
    if (y0 < 0 || y0 + ph > h) continue;
    for (let si = 0; si < sw; si++) {
      const x0 = ix - Rx + si - rx;
      if (x0 < 0 || x0 + pw > w) continue;
      let sI = 0, sII = 0, sIT = 0;
      for (let j = 0; j < ph; j++) {
        const row = (y0 + j) * w + x0, pr = j * pw;
        for (let i = 0; i < pw; i++) { const a = g[row + i]; sI += a; sII += a * a; sIT += a * v[pr + i]; }
      }
      const varI = sII - (sI * sI) / N;
      const sc = varI > 1e-6 ? sIT / (Math.sqrt(varI) * norm) : 0;
      scores[sj * sw + si] = sc;
      if (sc > best) { best = sc; bi = si; bj = sj; }
    }
  }
  const at = (i, j) => (i >= 0 && j >= 0 && i < sw && j < sh ? scores[j * sw + i] : -2);
  const sub = (a, b, c) => { const d = a - 2 * b + c; return a > -2 && c > -2 && d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0; };
  return { x: ix - Rx + bi + sub(at(bi - 1, bj), best, at(bi + 1, bj)), y: iy - Ry + bj + sub(at(bi, bj - 1), best, at(bi, bj + 1)), score: best };
}

// Follows patch around (x, y) of frame A into frame B (both with their half-size copies), starting
// the search at (x + px, y + py). Coarse ±R on the half pictures, then ±2 on the full ones.
function follow(A, B, x, y, r, R, px = 0, py = 0, ry = r, Ry = R) {
  const pc = patch(A.h, A.w2, A.h2, x / 2, y / 2, Math.max(3, r >> 1), Math.max(3, ry >> 1));
  const c = search(pc, B.h, B.w2, B.h2, (x + px) / 2, (y + py) / 2, Math.max(2, R >> 1), Math.max(2, Ry >> 1));
  const pf = patch(A.g, A.w, A.hh, x, y, r, ry);
  return search(pf, B.g, B.w, B.hh, c.x * 2, c.y * 2, 2, 2);
}

export const pic = (g, w, hh) => ({ g, w, hh, h: half(g, w, hh), w2: w >> 1, h2: hh >> 1 });

// ---------- camera motion (Stabilize) ----------
// Rotation and shift of the picture from one frame to the next, from many small patches: the most
// agreeing pairs (RANSAC) decide, so people moving in the picture do not count.
// skip(x, y): true for places on A not to use (as parts of the picture, 0..1).
export function frameMotion(A, B, guess, skip = null) {
  const { w, hh } = A;
  const pts = [];
  const cols = 16, rows = 9, mx = w * 0.06, my = hh * 0.08;
  // patches with texture in both directions
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const x = Math.round(mx + ((w - 2 * mx) * (i + 0.5)) / cols), y = Math.round(my + ((hh - 2 * my) * (j + 0.5)) / rows);
    if (skip && skip(x / w, y / hh)) continue;
    let gx = 0, gy = 0;
    for (let dy = -6; dy <= 6; dy += 2) for (let dx = -6; dx <= 6; dx += 2) {
      const k = (y + dy) * w + x + dx;
      gx += Math.abs(A.g[k + 1] - A.g[k - 1]); gy += Math.abs(A.g[k + w] - A.g[k - w]);
    }
    pts.push({ x, y, tex: Math.min(gx, gy) });
  }
  pts.sort((a, b) => b.tex - a.tex);
  const pairs = [];
  for (const p of pts.slice(0, 72)) {
    if (p.tex < 60) break;
    const m = follow(A, B, p.x, p.y, 8, 24, guess.x, guess.y);
    if (m.score > 0.75) pairs.push([p.x - w / 2, p.y - hh / 2, m.x - w / 2, m.y - hh / 2]);
  }
  if (pairs.length < 6) return null;
  // similarity without scale: q = R(a) p + t, from two pairs; best one by agreement, then least squares
  const fit = (list) => {
    let sx = 0, sy = 0, qx = 0, qy = 0;
    for (const [x, y, u, v] of list) { sx += x; sy += y; qx += u; qy += v; }
    const n = list.length; sx /= n; sy /= n; qx /= n; qy /= n;
    let a = 0, b = 0;
    for (const [x, y, u, v] of list) { const px = x - sx, py = y - sy, ux = u - qx, uy = v - qy; a += px * ux + py * uy; b += px * uy - py * ux; }
    const ang = Math.atan2(b, a), c = Math.cos(ang), s = Math.sin(ang);
    return { ang, tx: qx - (c * sx - s * sy), ty: qy - (s * sx + c * sy) };
  };
  const err = (m, [x, y, u, v]) => { const c = Math.cos(m.ang), s = Math.sin(m.ang); return Math.hypot(c * x - s * y + m.tx - u, s * x + c * y + m.ty - v); };
  let best = null, bestIn = [];
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let it = 0; it < 60; it++) {
    const i = rnd(pairs.length); let j = rnd(pairs.length); if (j === i) j = (j + 1) % pairs.length;
    const m = fit([pairs[i], pairs[j]]);
    const inl = pairs.filter((p) => err(m, p) < 1.2);
    if (inl.length > bestIn.length) { best = m; bestIn = inl; }
  }
  if (bestIn.length < 5) return null;
  // also the plain shift of the agreeing patches (their middle value), for a turn-free follow
  const med = (arr) => { const a = [...arr].sort((x, y) => x - y); return a[a.length >> 1]; };
  return { ...fit(bestIn), sx: med(bestIn.map((p) => p[2] - p[0])), sy: med(bestIn.map((p) => p[3] - p[1])) };
}

// Analyses source time [a, b) of a file. Saved as <cache>/<media key>/stab/<key>.json:
// {v, fps, t0, n, dx, dy, da}: the picture's shift (in picture heights) and turn (radians) from the
// frame before, for every frame.
export function stabKey(media, a, b) { return hash({ v: STAB_VERSION, k: media.key, a: Math.round(a * 1000), b: Math.round(b * 1000) }); }
export const stabFile = (dataDir, media, key) => path.join(cacheDir(dataDir, media.key), "stab", key + ".json");
// (an analysis made by an older version of the app counts as not made: it is made again)
export const loadStab = (dataDir, media, key) => { const s = readJson(stabFile(dataDir, media, key)); return s?.v === STAB_VERSION ? s : null; };

export async function analyzeShake(dataDir, media, a, b, job) {
  const key = stabKey(media, a, b);
  const file = stabFile(dataDir, media, key);
  const have = readJson(file);
  if (have) return { key, ...have };
  const fps = media.fps || 25, total = Math.max(1, Math.round((b - a) * fps));
  const dx = [0], dy = [0], da = [0];
  let prev = null, guess = { x: 0, y: 0 }, hh = 1;
  await readFrames(media, a, b - a, 640, (g, w, h, n) => {
    hh = h;
    const cur = pic(g, w, h);
    if (prev) {
      const m = frameMotion(prev, cur, guess);
      if (m) { dx.push(m.tx / h); dy.push(m.ty / h); da.push(m.ang); guess = { x: m.tx, y: m.ty }; }
      else { dx.push(0); dy.push(0); da.push(0); guess = { x: 0, y: 0 }; }
    }
    prev = cur;
    if (n % 10 === 0) job.progress(Math.min(0.99, n / total));
  }, job.signal);
  const round = (arr) => arr.map((v) => Math.round(v * 1e6) / 1e6);
  const out = { v: STAB_VERSION, fps, t0: firstFrame(a, fps), n: dx.length, h: hh, dx: round(dx), dy: round(dy), da: round(da) };
  writeJson(file, out);
  return { key, ...out };
}

// The camera's motion over source time [a, b) like analyzeShake (not saved), leaving out what
// skip(frame index, x, y) names (x, y as parts of the picture): for Remove Object, the object.
// {n, dx, dy, da}: per frame, from the frame before (dx, dy in picture heights, da in radians).
export async function cameraMotion(media, a, b, skip, job) {
  const fps = media.fps || 25, total = Math.max(1, Math.round((b - a) * fps));
  const dx = [0], dy = [0], da = [0];
  let prev = null, guess = { x: 0, y: 0 }, i = 0;
  await readFrames(media, a, b - a, 640, (g, w, h, n) => {
    const cur = pic(g, w, h);
    if (prev) {
      const m = frameMotion(prev, cur, guess, (x, y) => skip(i - 1, x, y));
      if (m) { dx.push(m.tx / h); dy.push(m.ty / h); da.push(m.ang); guess = { x: m.tx, y: m.ty }; }
      else { dx.push(0); dy.push(0); da.push(0); guess = { x: 0, y: 0 }; }
    }
    prev = cur; i++;
    if (n % 10 === 0) job.progress(Math.min(0.99, n / total));
  }, job.signal);
  return { n: dx.length, dx, dy, da };
}

// ---------- point tracking (Tracker) ----------
// Follows boxes from source time `from` towards `to` (backwards when to < from). Each point:
// {x, y, w, h, sw, sh} in source pixels (centre, feature box, search box). Returns
// {fps, t: [source times], pts: [[[x, y, confidence], ...] per point]}; a point that is lost stops.
export async function trackPoints(media, points, from, to, job) {
  const fps = media.fps || 25;
  const back = to < from;
  const span = Math.abs(to - from);
  const total = Math.max(1, Math.round(span * fps));
  const workW = Math.min(960, media.width || 960);
  const k = workW / (media.width || workW);                  // source px → work px
  const st = points.map((p) => ({ x: p.x * k, y: p.y * k, r: Math.max(4, Math.round((p.w * k) / 2)), ry: Math.max(4, Math.round((p.h * k) / 2)),
    R: Math.max(6, Math.round(((p.sw - p.w) * k) / 2)), Ry: Math.max(6, Math.round(((p.sh - p.h) * k) / 2)), vx: 0, vy: 0, lost: false, first: null, list: [] }));
  const times = [];
  let prev = null, lastTm = back ? Infinity : -Infinity;
  const grid = (tm) => Math.round(Math.round(tm * fps) / fps * 1e5) / 1e5;      // on the file's frame grid
  const step = (cur, tm) => {
    tm = grid(tm);
    if (back ? tm >= lastTm - 0.25 / fps : tm <= lastTm + 0.25 / fps) return;   // a frame read twice
    lastTm = tm;
    times.push(tm);
    st.forEach((s) => {
      if (s.lost) return;
      if (!prev) { s.first = patch(cur.g, cur.w, cur.hh, s.x, s.y, s.r, s.ry); s.list.push([s.x / k, s.y / k, 1]); return; }
      const m = follow(prev, cur, s.x, s.y, s.r, Math.max(s.R, s.Ry), s.vx, s.vy, s.ry, s.Ry);
      // check against the first look of the feature, so small errors do not add up
      const f = search(s.first, cur.g, cur.w, cur.hh, m.x, m.y, 2, 2);
      const use = f.score > 0.6 && f.score >= m.score - 0.1 ? f : m;
      if (use.score < 0.35) { s.lost = true; return; }
      s.vx = use.x - s.x; s.vy = use.y - s.y; s.x = use.x; s.y = use.y;
      s.list.push([Math.round((s.x / k) * 100) / 100, Math.round((s.y / k) * 100) / 100, Math.round(use.score * 100) / 100]);
    });
    prev = cur;
  };
  if (!back) {
    let n = 0;
    const ss = from - 0.5 / fps, f0 = firstFrame(ss, fps);
    await readFrames(media, ss, span + 1 / fps, workW, (g, w, h) => {
      if (st.every((s) => s.lost)) return;
      const tm = f0 + n / fps;
      if (tm < from - 0.25 / fps || tm > to + 0.25 / fps) { n++; return; }
      step(pic(g, w, h), tm);
      if (++n % 5 === 0) job.progress(Math.min(0.99, n / total));
    }, job.signal);
  } else {
    // backwards: read short pieces going back, each played in reverse
    let end = from + 0.5 / fps, done = 0;
    const CH = 60 / fps;
    while (end > to + 1e-4 && !st.every((s) => s.lost)) {
      const s0 = Math.max(to - 0.5 / fps, end - CH);
      const frames = [];
      await readFrames(media, s0, end - s0, workW, (g, w, h) => { frames.push(pic(g, w, h)); }, job.signal);
      const f0 = firstFrame(s0, fps);
      for (let i = frames.length - 1; i >= 0; i--) {
        const tm = f0 + i / fps;
        if (tm > from + 1e-4 || tm < to - 1e-4) continue;
        step(frames[i], tm);
        done++;
      }
      job.progress(Math.min(0.99, done / total));
      end = s0;
      if (s0 <= 0) break;
    }
  }
  return { fps, t: times, pts: st.map((s) => s.list) };
}

