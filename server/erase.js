// Remove Object (like a content-aware fill for video): a soft box or ellipse is painted out of a
// piece of a video file.
//  1. The camera's motion is measured (the same analysis as Stabilize).
//  2. The background behind the shape is gathered from the other frames, lined up through that
//     motion, into one clean picture (the middle value of what the frames show: people passing
//     by do not stay in it).
//  3. What no frame shows is painted by LaMa (on the graphics card through WebGPU, else the CPU).
//  4. Every frame gets that clean picture, moved with the camera and matched to the frame's light
//     (from a ring just outside the shape), inside the soft shape.
// The result is RGBA pictures of one fixed rectangle (meta.rect, in work pixels) in
// <cache>/<media key>/seq/<key>/; the preview and the export lay them over the clip's source.
import fs from "node:fs";
import path from "node:path";
import { session, hasModel } from "./ai.js";
import { frameStream, seqWriter, firstFrame } from "./frames.js";
import { trackPoints, cameraMotion } from "./track.js";
import { seqDir, seqMeta, workSize, ERASE_VERSION } from "./matte.js";

export { ERASE_VERSION };
import { hash, writeJson } from "./util.js";

const ms = (t) => Math.round(t * 1000);
const r4 = (v) => Math.round(v * 1e4) / 1e4;

// The settings, checked and rounded (they also make the cache key).
// shape: centre and size as parts of the picture (0..1) at source time tr; feather 0..100;
// move: "still" (stays on screen) | "scene" (stays in its place in the scene, followed by tracking
// the area around it) | "track" (follows track =
// {t: [source times], p: [[x, y] as parts of the picture]}).
export function eraseSpec(b) {
  const n = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  const s = b.shape || {};
  const spec = {
    kind: s.kind === "box" ? "box" : "ellipse",
    x: r4(n(s.x, -0.5, 1.5, 0.5)), y: r4(n(s.y, -0.5, 1.5, 0.5)), w: r4(n(s.w, 0.004, 2, 0.2)), h: r4(n(s.h, 0.004, 2, 0.2)),
    feather: Math.round(n(b.feather, 0, 100, 25)),
    move: ["still", "scene", "track"].includes(b.move) ? b.move : "still",
    tr: r4(n(b.tr, 0, 1e7, 0)),
    track: null,
  };
  if (spec.move === "track") {
    const t = (b.track?.t || []).slice(0, 50000).map(Number), p = (b.track?.p || []).slice(0, 50000);
    const ok = t.length && t.length === p.length && t.every(Number.isFinite) && p.every((q) => Array.isArray(q) && q.length >= 2 && q.slice(0, 2).every((v) => Number.isFinite(+v)));
    if (!ok) spec.move = "still";
    else spec.track = { t: t.map(r4), p: p.map((q) => [r4(+q[0]), r4(+q[1])]) };
  }
  return spec;
}
export const eraseKey = (media, a, b, spec) => hash({ v: ERASE_VERSION, kind: "erase", k: media.key, a: ms(a), b: ms(b), spec });

// ---------- shape ----------
// Signed distance (pixels; < 0 inside) from p to the shape with centre (cx, cy) and radii (rx, ry).
function sdf(kind, px, py, cx, cy, rx, ry) {
  const dx = px - cx, dy = py - cy;
  if (kind === "box") {
    const qx = Math.abs(dx) - rx, qy = Math.abs(dy) - ry;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
  }
  const ux = dx / rx, uy = dy / ry, d = Math.hypot(ux, uy);
  if (d < 0.3) return -Math.min(rx, ry) * (1 - d);
  const g = Math.hypot(ux / rx, uy / ry) / d;          // the slope of d, to turn it into pixels
  return (d - 1) / Math.max(g, 1e-9);
}
const ramp = (s, fp) => { if (s <= 0) return 1; if (s >= fp) return 0; const a = 1 - s / fp; return a * a * (3 - 2 * a); };

// Bilinear colour of an RGB picture (w × h, 3 or 4 bytes a pixel) at (x, y), into out; false when outside.
function sample(img, w, h, bpp, x, y, out) {
  if (!(x >= 0 && y >= 0 && x <= w - 1 && y <= h - 1)) return false;
  const x0 = Math.min(w - 2, Math.floor(x)), y0 = Math.min(h - 2, Math.floor(y)), fx = x - x0, fy = y - y0;
  const i = (y0 * w + x0) * bpp, j = i + w * bpp;
  for (let c = 0; c < 3; c++) {
    const top = img[i + c] + (img[i + bpp + c] - img[i + c]) * fx;
    const bot = img[j + c] + (img[j + bpp + c] - img[j + c]) * fx;
    out[c] = top + (bot - top) * fy;
  }
  return true;
}

// Fills the pixels without `have` from the ones around them, coarse to fine (push-pull).
function pushPull(plate, have, W, H) {
  const levels = [];
  let w = W, h = H, col = new Float32Array(W * H * 3), wt = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) if (have[i]) { wt[i] = 1; col[i * 3] = plate[i * 3]; col[i * 3 + 1] = plate[i * 3 + 1]; col[i * 3 + 2] = plate[i * 3 + 2]; }
  levels.push({ w, h, col, wt });
  while (w > 1 || h > 1) {
    const nw = Math.max(1, (w + 1) >> 1), nh = Math.max(1, (h + 1) >> 1);
    const nc = new Float32Array(nw * nh * 3), nt = new Float32Array(nw * nh);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, a = wt[i];
      if (!a) continue;
      const j = (y >> 1) * nw + (x >> 1);
      nt[j] += a; nc[j * 3] += col[i * 3] * a; nc[j * 3 + 1] += col[i * 3 + 1] * a; nc[j * 3 + 2] += col[i * 3 + 2] * a;
    }
    for (let j = 0; j < nw * nh; j++) if (nt[j] > 0) { nc[j * 3] /= nt[j]; nc[j * 3 + 1] /= nt[j]; nc[j * 3 + 2] /= nt[j]; nt[j] = Math.min(1, nt[j]); }
    w = nw; h = nh; col = nc; wt = nt;
    levels.push({ w, h, col, wt });
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const f = levels[l], c = levels[l + 1];
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
      const i = y * f.w + x, a = f.wt[i];
      if (a >= 1) continue;
      const cx = Math.max(0, Math.min(c.w - 1, (x + 0.5) / 2 - 0.5)), cy = Math.max(0, Math.min(c.h - 1, (y + 0.5) / 2 - 0.5));
      const x0 = Math.floor(cx), y0 = Math.floor(cy), x1 = Math.min(c.w - 1, x0 + 1), y1 = Math.min(c.h - 1, y0 + 1), fx = cx - x0, fy = cy - y0;
      for (let k = 0; k < 3; k++) {
        const v = (c.col[(y0 * c.w + x0) * 3 + k] * (1 - fx) + c.col[(y0 * c.w + x1) * 3 + k] * fx) * (1 - fy)
                + (c.col[(y1 * c.w + x0) * 3 + k] * (1 - fx) + c.col[(y1 * c.w + x1) * 3 + k] * fx) * fy;
        f.col[i * 3 + k] = f.col[i * 3 + k] * a + v * (1 - a);
      }
      f.wt[i] = 1;
    }
  }
  const top = levels[0];
  for (let i = 0; i < W * H; i++) if (!have[i]) { plate[i * 3] = top.col[i * 3]; plate[i * 3 + 1] = top.col[i * 3 + 1]; plate[i * 3 + 2] = top.col[i * 3 + 2]; have[i] = 3; }
}

export async function makeErase(dataDir, media, a, b, spec, job) {
  const key = eraseKey(media, a, b, spec);
  const done = seqMeta(dataDir, media, key);
  if (done) return { key, ...done };
  const dir = seqDir(dataDir, media, key);
  fs.rmSync(dir, { recursive: true, force: true });
  const started = Date.now();
  const fps = media.fps || 25;
  const { W, H } = workSize(media);
  const cxF = W / 2, cyF = H / 2;
  const step = (p0, p1) => ({ signal: job.signal, progress: (p, m) => job.progress(p0 + (p1 - p0) * Math.min(1, p || 0), m) });

  // 1. how the picture moves: for "scene", the area around the shape is tracked (like the Tracker)
  //    from the frame it was drawn on, forwards and backwards; for "still" and "track", the camera's
  //    motion is measured from the whole picture without the object (a camera that stands still
  //    measures as nearly none). → th, (tx, ty): the turn and shift of every frame (work pixels).
  const N = Math.max(1, Math.round((b - a) * fps));
  const th = new Float64Array(N), tx = new Float64Array(N), ty = new Float64Array(N);
  const t0 = firstFrame(a, fps);
  const idx = (t) => Math.max(0, Math.min(N - 1, Math.round((t - t0) * fps)));
  const R = idx(spec.tr);                                        // the frame the shape was drawn on
  if (spec.move === "scene") {
    job.progress(0, "motion|");
    const mw = media.width || W, mh = media.height || H, k = W / mw;
    const bw = Math.min(mw * 0.45, spec.w * mw * 1.6 + 0.05 * mh), bh = Math.min(mh * 0.45, spec.h * mh * 1.6 + 0.05 * mh);
    const pt = {
      x: Math.min(mw - bw / 2 - 2, Math.max(bw / 2 + 2, spec.x * mw)), y: Math.min(mh - bh / 2 - 2, Math.max(bh / 2 + 2, spec.y * mh)),
      w: bw, h: bh, sw: bw + 0.12 * mh, sh: bh + 0.12 * mh,
    };
    const tR = t0 + R / fps, pos = new Array(N).fill(null);
    const runs = [await trackPoints(media, [pt], tR, t0 + (N - 1) / fps, step(0, 0.07))];
    if (R > 0) runs.push(await trackPoints(media, [pt], tR, t0, step(0.07, 0.12)));
    for (const r of runs) r.pts[0].forEach((q, i) => { if (i < r.t.length) pos[idx(r.t[i])] = q; });
    if (!pos[R]) pos[R] = [pt.x, pt.y];
    for (let j = R + 1; j < N; j++) if (!pos[j]) pos[j] = pos[j - 1];     // lost: it stays where it was last seen
    for (let j = R - 1; j >= 0; j--) if (!pos[j]) pos[j] = pos[j + 1];
    for (let j = 0; j < N; j++) { tx[j] = (pos[j][0] - pos[R][0]) * k; ty[j] = (pos[j][1] - pos[R][1]) * k; }
  }
  // the shape's centre on frame j as parts of the picture, before the camera is taken into account
  const trackAt = (t) => {
    const T = spec.track.t, P = spec.track.p;
    if (t <= T[0]) return P[0];
    if (t >= T[T.length - 1]) return P[P.length - 1];
    let lo = 0, hi = T.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (T[mid] <= t) lo = mid; else hi = mid; }
    const u = (t - T[lo]) / (T[hi] - T[lo] || 1);
    return [P[lo][0] + (P[hi][0] - P[lo][0]) * u, P[lo][1] + (P[hi][1] - P[lo][1]) * u];
  };
  if (spec.move !== "scene") {
    job.progress(0, "motion|");
    const pR = spec.move === "track" ? trackAt(t0 + R / fps) : null, hw = spec.w * 0.75 + 0.04, hh = spec.h * 0.75 + 0.04;
    const cm = await cameraMotion(media, a, b, (j, x, y) => {
      let cx = spec.x, cy = spec.y;
      if (pR) { const p = trackAt(t0 + j / fps); cx += p[0] - pR[0]; cy += p[1] - pR[1]; }
      return Math.abs(x - cx) < hw && Math.abs(y - cy) < hh;
    }, step(0, 0.12));
    for (let i = 1; i < N; i++) {
      const q = Math.min(i, cm.n - 1), d = q > 0 ? cm.da[q] : 0, c = Math.cos(d), sn = Math.sin(d);
      th[i] = th[i - 1] + d;
      tx[i] = c * tx[i - 1] - sn * ty[i - 1] + (q > 0 ? cm.dx[q] * H : 0);
      ty[i] = sn * tx[i - 1] + c * ty[i - 1] + (q > 0 ? cm.dy[q] * H : 0);
    }
  }
  // affine from frame i to frame j: p_j = A (p_i - c) + b + c
  const map = (i, j) => {
    const ang = th[j] - th[i], c = Math.cos(ang), s = Math.sin(ang);
    return { c, s, bx: tx[j] - (c * tx[i] - s * ty[i]), by: ty[j] - (s * tx[i] + c * ty[i]) };
  };
  const apply = (m, x, y) => { const u = x - cxF, v = y - cyF; return [m.c * u - m.s * v + m.bx + cxF, m.s * u + m.c * v + m.by + cyF]; };

  // the shape on frame j: centre (pixels), radii, feather
  const rx = (spec.w / 2) * W, ry = (spec.h / 2) * H;
  const fp = Math.max(1.5, (spec.feather / 100) * 0.06 * H);
  const c0 = [spec.x * W, spec.y * H];
  const centres = [];
  const tR = t0 + R / fps, pR = spec.move === "track" ? trackAt(tR) : null;
  for (let j = 0; j < N; j++) {
    if (spec.move === "scene") centres.push(apply(map(R, j), c0[0], c0[1]));
    else if (spec.move === "track") { const p = trackAt(t0 + j / fps); centres.push([c0[0] + (p[0] - pR[0]) * W, c0[1] + (p[1] - pR[1]) * H]); }
    else centres.push(c0);
  }
  const shapeD = (j, x, y) => sdf(spec.kind, x, y, centres[j][0], centres[j][1], rx, ry);
  const KEEP = fp + 4;                                           // pixels closer than this are the object

  // the clean picture's area, in frame R's pixels (with room around it for LaMa to look at)
  const ex = rx + fp + 6, ey = ry + fp + 6, ctx = 0.5 * Math.max(rx, ry) + 24;
  let ux0 = Infinity, uy0 = Infinity, ux1 = -Infinity, uy1 = -Infinity;
  for (let j = 0; j < N; j++) {
    const m = map(j, R), [cx, cy] = centres[j];
    for (const [x, y] of [[cx - ex, cy - ey], [cx + ex, cy - ey], [cx - ex, cy + ey], [cx + ex, cy + ey]]) {
      const [u, v] = apply(m, x, y);
      ux0 = Math.min(ux0, u); uy0 = Math.min(uy0, v); ux1 = Math.max(ux1, u); uy1 = Math.max(uy1, v);
    }
  }
  ux0 = Math.floor(ux0 - ctx); uy0 = Math.floor(uy0 - ctx); ux1 = Math.ceil(ux1 + ctx); uy1 = Math.ceil(uy1 + ctx);
  const ps = Math.min(1, Math.sqrt(2.2e6 / ((ux1 - ux0) * (uy1 - uy0))));  // plate pixels per work pixel
  const PW = Math.max(8, Math.ceil((ux1 - ux0) * ps)), PH = Math.max(8, Math.ceil((uy1 - uy0) * ps)), PN = PW * PH;

  // 2. gather: up to S samples a pixel from up to 96 frames spread over the piece
  const S = 24, stride = Math.max(1, Math.ceil(N / 96));
  const samples = new Uint8Array(PN * S * 3), cnt = new Uint8Array(PN), seen = new Uint16Array(PN);
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const col = [0, 0, 0];
  let j = 0;
  const g = step(0.12, 0.5);
  for await (const f of frameStream(media, a, b - a, { w: W, h: H, pixfmt: "rgb24", signal: job.signal })) {
    if (j < N && j % stride === 0) {
      const m = map(R, j);
      for (let gy = 0; gy < PH; gy++) {
        const v0 = uy0 + gy / ps;
        for (let gx = 0; gx < PW; gx++) {
          const [x, y] = apply(m, ux0 + gx / ps, v0);
          if (shapeD(j, x, y) < KEEP || !sample(f, W, H, 3, x, y, col)) continue;
          const pi = gy * PW + gx, seenN = ++seen[pi];
          let slot = cnt[pi];
          if (slot < S) cnt[pi]++;
          else { slot = rnd(seenN); if (slot >= S) continue; }
          const o = (pi * S + slot) * 3;
          samples[o] = col[0]; samples[o + 1] = col[1]; samples[o + 2] = col[2];
        }
      }
    }
    j++;
    if (j % 10 === 0) g.progress(j / N, `gather|${j}/${N}`);
  }
  // the middle value (by brightness) of each pixel's samples
  const plate = new Uint8Array(PN * 3), have = new Uint8Array(PN);
  const lum = new Float32Array(S), ord = new Int8Array(S);
  let holes = 0;
  for (let pi = 0; pi < PN; pi++) {
    const k = cnt[pi];
    if (!k) { holes++; continue; }
    for (let i = 0; i < k; i++) { const o = (pi * S + i) * 3; lum[i] = samples[o] * 0.3 + samples[o + 1] * 0.59 + samples[o + 2] * 0.11; ord[i] = i; }
    for (let i = 1; i < k; i++) { const v = ord[i]; let q = i - 1; while (q >= 0 && lum[ord[q]] > lum[v]) { ord[q + 1] = ord[q]; q--; } ord[q + 1] = v; }
    const o = (pi * S + ord[k >> 1]) * 3;
    plate[pi * 3] = samples[o]; plate[pi * 3 + 1] = samples[o + 1]; plate[pi * 3 + 2] = samples[o + 2];
    have[pi] = 1;
  }

  // how much of the shape (on frame R, inside the picture) no frame showed
  let inShape = 0, unseen = 0;
  for (let gy = 0; gy < PH; gy += 2) for (let gx = 0; gx < PW; gx += 2) {
    const u = ux0 + gx / ps, v = uy0 + gy / ps;
    if (u < 0 || v < 0 || u >= W || v >= H || shapeD(R, u, v) > 0) continue;
    inShape++;
    if (!have[gy * PW + gx]) unseen++;
  }
  const painted = inShape ? unseen / inShape : 0;

  // 3. what no frame shows: LaMa, once, on a square around the holes (without the model, or if it
  //    fails: smoothed in from the edges)
  let device = "none";
  if (holes > 0 && hasModel(dataDir, "lama")) {
    try { device = await paint(); } catch (e) { console.warn("LaMa:", e.message); }
  }
  if (holes > 0 && have.includes(0)) pushPull(plate, have, PW, PH);   // what LaMa did not reach
  async function paint() {
    job.progress(0.5, "paint|");
    // only inside frame R's picture (outside it LaMa would have nothing to go on)
    const fx0 = Math.max(0, Math.ceil(-ux0 * ps)), fy0 = Math.max(0, Math.ceil(-uy0 * ps));
    const fx1 = Math.min(PW, Math.floor((W - ux0) * ps)), fy1 = Math.min(PH, Math.floor((H - uy0) * ps));
    let hx0 = PW, hy0 = PH, hx1 = -1, hy1 = -1;
    for (let gy = fy0; gy < fy1; gy++) for (let gx = fx0; gx < fx1; gx++) if (!have[gy * PW + gx]) { hx0 = Math.min(hx0, gx); hy0 = Math.min(hy0, gy); hx1 = Math.max(hx1, gx); hy1 = Math.max(hy1, gy); }
    if (hx1 < 0) return "none";
    const side = Math.max(hx1 - hx0, hy1 - hy0) * 1.4 + 64;
    const mx = (hx0 + hx1) / 2, my = (hy0 + hy1) / 2;
    const bx0 = Math.max(fx0, Math.floor(mx - side / 2)), by0 = Math.max(fy0, Math.floor(my - side / 2));
    const bx1 = Math.min(fx1, Math.ceil(mx + side / 2)), by1 = Math.min(fy1, Math.ceil(my + side / 2));
    const bw = bx1 - bx0, bh = by1 - by0, L = 512, LP = L * L;
    const { session: s, ort, device: dev } = await session(dataDir, "lama");
    const img = new Float32Array(3 * LP), mask = new Float32Array(LP);
    for (let y = 0; y < L; y++) for (let x = 0; x < L; x++) {
      const px = bx0 + ((x + 0.5) * bw) / L - 0.5, py = by0 + ((y + 0.5) * bh) / L - 0.5;
      const i = y * L + x;
      // a hole, or next to one (2 LaMa pixels), is painted
      let hole = false;
      for (let dy = -2; dy <= 2 && !hole; dy++) for (let dx = -2; dx <= 2 && !hole; dx++) {
        const qx = Math.max(bx0, Math.min(bx1 - 1, Math.round(px + (dx * bw) / L))), qy = Math.max(by0, Math.min(by1 - 1, Math.round(py + (dy * bh) / L)));
        if (!have[qy * PW + qx]) hole = true;
      }
      mask[i] = hole ? 1 : 0;
      if (!hole && sample(plate, PW, PH, 3, Math.max(bx0, Math.min(bx1 - 1, px)), Math.max(by0, Math.min(by1 - 1, py)), col)) {
        img[i] = col[0] / 255; img[i + LP] = col[1] / 255; img[i + 2 * LP] = col[2] / 255;
      }
    }
    const r = await s.run({ image: new ort.Tensor("float32", img, [1, 3, L, L]), mask: new ort.Tensor("float32", mask, [1, 1, L, L]) });
    const o = r.output.data, scale = 1;                          // this model gives 0..255
    for (let gy = by0; gy < by1; gy++) for (let gx = bx0; gx < bx1; gx++) {
      const pi = gy * PW + gx;
      if (have[pi]) continue;
      const lx = Math.max(0, Math.min(L - 1, ((gx - bx0 + 0.5) * L) / bw - 0.5)), ly = Math.max(0, Math.min(L - 1, ((gy - by0 + 0.5) * L) / bh - 0.5));
      const x0 = Math.min(L - 2, Math.floor(lx)), y0 = Math.min(L - 2, Math.floor(ly)), fx = lx - x0, fy = ly - y0;
      for (let c = 0; c < 3; c++) {
        const q = c * LP + y0 * L + x0;
        const v = (o[q] * (1 - fx) + o[q + 1] * fx) * (1 - fy) + (o[q + L] * (1 - fx) + o[q + L + 1] * fx) * fy;
        plate[pi * 3 + c] = Math.max(0, Math.min(255, v * scale));
      }
      have[pi] = 2;
    }
    return dev;
  }

  // the rectangle the result covers, in frame pixels (the same for every frame)
  let rx0 = W, ry0 = H, rx1 = 0, ry1 = 0;
  const reachX = rx + fp + 2, reachY = ry + fp + 2;
  for (const [cx, cy] of centres) {
    rx0 = Math.min(rx0, cx - reachX); ry0 = Math.min(ry0, cy - reachY); rx1 = Math.max(rx1, cx + reachX); ry1 = Math.max(ry1, cy + reachY);
  }
  rx0 = Math.max(0, Math.floor(rx0)) & ~1; ry0 = Math.max(0, Math.floor(ry0)) & ~1;
  rx1 = Math.min(W, Math.ceil(rx1)); ry1 = Math.min(H, Math.ceil(ry1));
  if (rx1 - rx0 < 2 || ry1 - ry0 < 2) throw new Error("The shape is outside the picture.");
  const RW = (rx1 - rx0 + 1) & ~1, RH = (ry1 - ry0 + 1) & ~1;
  const plateAt = (m, x, y, out) => {                            // the clean picture seen from frame j
    const [u, v] = apply(m, x, y);
    return sample(plate, PW, PH, 3, (u - ux0) * ps, (v - uy0) * ps, out);
  };

  // 4a. light: the frame against the clean picture in a ring just outside the shape. Per pixel of the
  //     ring: frame / clean picture, and the middle value (median) decides, so something passing
  //     through the ring hardly counts. The whole ring gives the overall light (a flash moves all of
  //     it); SEC sectors around the shape say how the light differs from side to side.
  const SEC = 24, gain = new Float32Array(N * 3).fill(1), rel = new Float32Array(N * SEC * 3).fill(1);
  const spos = new Float32Array(N * SEC * 2), sok = new Uint8Array(N * SEC);
  const ring = 8 + 0.15 * Math.min(rx, ry);
  j = 0;
  const g2 = step(0.55, 0.8);
  const pc = [0, 0, 0];
  const mid = (v) => { v.sort((p, q) => p - q); return v[v.length >> 1]; };
  const all = [[], [], []], sr = Array.from({ length: SEC }, () => [[], [], []]), sxy = new Float64Array(SEC * 3);
  for await (const f of frameStream(media, a, b - a, { w: W, h: H, pixfmt: "rgb24", signal: job.signal })) {
    if (j >= N) break;
    const m = map(j, R), [cx, cy] = centres[j], e = Math.max(rx, ry) + KEEP + ring;
    for (const v of all) v.length = 0;
    for (const q of sr) for (const v of q) v.length = 0;
    sxy.fill(0);
    for (let y = Math.max(0, Math.floor(cy - e)); y < Math.min(H, cy + e); y += 2) {
      for (let x = Math.max(0, Math.floor(cx - e)); x < Math.min(W, cx + e); x += 2) {
        const d = shapeD(j, x, y);
        if (d < KEEP || d > KEEP + ring || !plateAt(m, x, y, pc)) continue;
        const i = (y * W + x) * 3;
        const s = Math.min(SEC - 1, Math.floor(((Math.atan2(y - cy, x - cx) + Math.PI) / (2 * Math.PI)) * SEC));
        for (let c = 0; c < 3; c++) { const r = (f[i + c] + 3) / (pc[c] + 3); all[c].push(r); sr[s][c].push(r); }
        sxy[s * 3] += x; sxy[s * 3 + 1] += y; sxy[s * 3 + 2]++;
      }
    }
    if (all[0].length > 30) {
      for (let c = 0; c < 3; c++) gain[j * 3 + c] = Math.max(0.25, Math.min(6, mid(all[c])));
      for (let s = 0; s < SEC; s++) {
        const n = sxy[s * 3 + 2];
        if (n < 8) continue;
        sok[j * SEC + s] = 1;
        spos[(j * SEC + s) * 2] = sxy[s * 3] / n; spos[(j * SEC + s) * 2 + 1] = sxy[s * 3 + 1] / n;
        for (let c = 0; c < 3; c++) rel[(j * SEC + s) * 3 + c] = Math.max(0.5, Math.min(2, mid(sr[s][c]) / gain[j * 3 + c]));
      }
    }
    j++;
    if (j % 10 === 0) g2.progress(j / N, `light|${j}/${N}`);
  }
  // over time: the overall light is smoothed so it does not flicker, but a real jump (a flash, a lamp
  // switched on) is kept (frames whose light differs by more than a few percent hardly count for
  // each other); the side-to-side part changes slowly, so it is simply smoothed
  const sig = Math.max(1, 0.12 * fps), rad = Math.ceil(sig * 3), sm = new Float32Array(N * 3), srel = new Float32Array(N * SEC * 3);
  const gl = (k) => (gain[k * 3] + gain[k * 3 + 1] + gain[k * 3 + 2]) / 3, SR = 0.035;
  for (let i = 0; i < N; i++) {
    const li = gl(i);
    for (let c = 0; c < 3; c++) {
      let acc = 0, wsum = 0;
      for (let q = -rad; q <= rad; q++) {
        const k = Math.max(0, Math.min(N - 1, i + q)), dl = Math.log(gl(k) / li) / SR;
        const w = Math.exp(-(q * q) / (2 * sig * sig) - (dl * dl) / 2);
        acc += gain[k * 3 + c] * w; wsum += w;
      }
      sm[i * 3 + c] = acc / wsum;
    }
    for (let s = 0; s < SEC; s++) for (let c = 0; c < 3; c++) {
      let acc = 0, wsum = 0;
      for (let q = -rad; q <= rad; q++) {
        const k = i + q;
        if (k < 0 || k >= N || !sok[k * SEC + s]) continue;
        const w = Math.exp(-(q * q) / (2 * sig * sig));
        acc += rel[(k * SEC + s) * 3 + c] * w; wsum += w;
      }
      srel[(i * SEC + s) * 3 + c] = wsum > 0.3 ? acc / wsum : 1;
    }
  }
  // the light at a point of the patch on frame i: the sectors' light, nearer ones counting more
  const near2 = (0.35 * Math.max(rx, ry)) ** 2, lw = new Float64Array(SEC), lg = [0, 0, 0];
  const lightAt = (i, x, y) => {
    let wsum = 0;
    for (let s = 0; s < SEC; s++) {
      if (!sok[i * SEC + s]) { lw[s] = 0; continue; }
      const dx = x - spos[(i * SEC + s) * 2], dy = y - spos[(i * SEC + s) * 2 + 1];
      lw[s] = 1 / (dx * dx + dy * dy + near2); wsum += lw[s];
    }
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      if (wsum > 0) for (let s = 0; s < SEC; s++) if (lw[s]) acc += lw[s] * srel[(i * SEC + s) * 3 + c];
      lg[c] = sm[i * 3 + c] * (wsum > 0 ? acc / wsum : 1);
    }
    return lg;
  };

  // 4b. the pictures
  const out = seqWriter(dir, RW, RH, "rgba", job.signal);
  const buf = Buffer.alloc(RW * RH * 4);
  const g3 = step(0.8, 1);
  try {
    // the light changes slowly across the patch: worked out on a grid every G pixels, then blended
    const G = 12, GX = Math.ceil(RW / G) + 1, GY = Math.ceil(RH / G) + 1, grid = new Float32Array(GX * GY * 3);
    for (let i = 0; i < N; i++) {
      buf.fill(0);
      const m = map(i, R);
      for (let gy = 0; gy < GY; gy++) for (let gx = 0; gx < GX; gx++) {
        const lg = lightAt(i, rx0 + gx * G, ry0 + gy * G), o = (gy * GX + gx) * 3;
        grid[o] = lg[0]; grid[o + 1] = lg[1]; grid[o + 2] = lg[2];
      }
      for (let y = 0; y < RH; y++) {
        const fy = y / G, y0 = Math.min(GY - 2, Math.floor(fy)), wy = fy - y0;
        for (let x = 0; x < RW; x++) {
          const px = rx0 + x + 0.5, py = ry0 + y + 0.5;
          const al = ramp(shapeD(i, px, py), fp);
          if (al <= 0 || !plateAt(m, px, py, pc)) continue;
          const o = (y * RW + x) * 4;
          const fx = x / G, x0 = Math.min(GX - 2, Math.floor(fx)), wx = fx - x0;
          const q00 = (y0 * GX + x0) * 3, q10 = q00 + 3, q01 = q00 + GX * 3, q11 = q01 + 3;
          for (let c = 0; c < 3; c++) {
            const lg = (grid[q00 + c] * (1 - wx) + grid[q10 + c] * wx) * (1 - wy) + (grid[q01 + c] * (1 - wx) + grid[q11 + c] * wx) * wy;
            buf[o + c] = Math.max(0, Math.min(255, pc[c] * lg));
          }
          buf[o + 3] = Math.round(al * 255);
        }
      }
      await out.write(buf);
      if (i % 10 === 0) g3.progress(i / N, `write|${i}/${N}`);
    }
    await out.end();
  } catch (e) { out.kill(); throw e; }
  const meta = {
    v: ERASE_VERSION, kind: "erase", fps, t0, first: Math.round(t0 * fps), n: N, w: W, h: H, rect: [rx0, ry0, RW, RH],
    painted: Math.round(painted * 1000) / 1000, device, secs: Math.round((Date.now() - started) / 100) / 10, done: true,
  };
  writeJson(path.join(dir, "meta.json"), meta);
  return { key, ...meta };
}
