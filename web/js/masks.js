// Opacity masks (like the big editors' masks under Opacity): shapes that keep part of a clip; the rest
// becomes see-through. Shared by the page (preview) and the server (export), so no browser code here.
//
// clip.masks = [{ id, kind: "ellipse" | "rect" | "pen", pts, feather, opacity, exp, inv, off }]
//   pts      closed bezier path in the clip's own frame (before Motion), as parts of the frame:
//            [[x, y, ix, iy, ox, oy], ...]: the point and its in / out handles (offsets; 0 = corner)
//   feather  soft edge, pixels at 1080p          opacity  %          exp  grow (+) / shrink (−), px at 1080p
//   inv      keep the outside instead            off      switched off
// Keys (keyframes.js): "mask:<id>:path" (the whole point list), "mask:<id>:feather", ":opacity", ":exp".
import { valueAt } from "./keyframes.js";

export const MASK_DEFAULT = { feather: 10, opacity: 100, exp: 0, inv: false };
export const maskProps = (id) => ["path", "feather", "opacity", "exp"].map((k) => `mask:${id}:${k}`);
export const liveMasks = (clip) => (clip?.masks || []).filter((m) => !m.off && m.pts?.length >= 2);
export const hasMasks = (clip) => liveMasks(clip).length > 0;
// The mask keys of a clip (a mask's path or settings change over time).
export const masksKeyed = (clip) => Object.keys(clip?.keys || {}).some((p) => p.startsWith("mask:") && clip.keys[p]?.length);

let seq = 0;
export const newMaskId = () => "m" + Date.now().toString(36).slice(-4) + (seq++).toString(36);

// A new mask in the middle of the frame (W × H: the frame's shape, so an ellipse looks round).
export function newMask(kind, W = 1920, H = 1080, pts = null) {
  const a = H / W, K = 0.5523;
  if (!pts && kind === "ellipse") {
    const rx = 0.2 * a, ry = 0.2, cx = 0.5, cy = 0.5;
    pts = [
      [cx, cy - ry, -K * rx, 0, K * rx, 0], [cx + rx, cy, 0, -K * ry, 0, K * ry],
      [cx, cy + ry, K * rx, 0, -K * rx, 0], [cx - rx, cy, 0, K * ry, 0, -K * ry],
    ];
  } else if (!pts) {
    const hx = 0.18 * a, hy = 0.18;
    pts = [[0.5 - hx, 0.5 - hy], [0.5 + hx, 0.5 - hy], [0.5 + hx, 0.5 + hy], [0.5 - hx, 0.5 + hy]].map(([x, y]) => [x, y, 0, 0, 0, 0]);
  }
  return { id: newMaskId(), kind, pts: pts.map(fix), ...MASK_DEFAULT };
}
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const fix = (p) => [r5(p[0]), r5(p[1]), r5(p[2] || 0), r5(p[3] || 0), r5(p[4] || 0), r5(p[5] || 0)];
export const fixPts = (pts) => pts.map(fix);

// A mask at timeline time tl: its path and settings with their keys.
export function maskAt(clip, m, tl) {
  const v = (k, d) => { const x = valueAt(clip, `mask:${m.id}:${k}`, tl); return x ?? d; };
  return { ...m, pts: v("path", m.pts), feather: v("feather", m.feather ?? 10), opacity: v("opacity", m.opacity ?? 100), exp: v("exp", m.exp ?? 0) };
}

// The path as a polygon in pixels of a W × H frame (bezier segments cut in steps).
export function pathPolygon(pts, W, H) {
  const out = [], n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const x0 = a[0] * W, y0 = a[1] * H, x3 = b[0] * W, y3 = b[1] * H;
    const x1 = x0 + (a[4] || 0) * W, y1 = y0 + (a[5] || 0) * H, x2 = x3 + (b[2] || 0) * W, y2 = y3 + (b[3] || 0) * H;
    out.push([x0, y0]);
    if (!(a[4] || a[5] || b[2] || b[3])) continue;              // a straight side
    const steps = Math.max(4, Math.min(48, Math.ceil(Math.hypot(x3 - x0, y3 - y0) / 6)));
    for (let k = 1; k < steps; k++) {
      const u = k / steps, w = 1 - u;
      out.push([w * w * w * x0 + 3 * w * w * u * x1 + 3 * w * u * u * x2 + u * u * u * x3, w * w * w * y0 + 3 * w * w * u * y1 + 3 * w * u * u * y2 + u * u * u * y3]);
    }
  }
  return out;
}

// The polygon moved out (d > 0) or in (d < 0) by d pixels along its corners' normals.
export function offsetPolygon(poly, d) {
  const n = poly.length;
  if (!d || n < 3) return poly;
  let area = 0;
  for (let i = 0; i < n; i++) { const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % n]; area += x0 * y1 - x1 * y0; }
  const sgn = area > 0 ? 1 : -1;                                // outwards, whichever way the path goes
  const out = [];
  for (let i = 0; i < n; i++) {
    const [px, py] = poly[(i - 1 + n) % n], [cx, cy] = poly[i], [nx, ny] = poly[(i + 1) % n];
    const e1 = norm(cx - px, cy - py), e2 = norm(nx - cx, ny - cy);
    const n1 = [e1[1] * sgn, -e1[0] * sgn], n2 = [e2[1] * sgn, -e2[0] * sgn];
    let mx = n1[0] + n2[0], my = n1[1] + n2[1];
    const ml = Math.hypot(mx, my);
    if (ml < 1e-6) { mx = n1[0]; my = n1[1]; } else { mx /= ml; my /= ml; }
    const cos = mx * n1[0] + my * n1[1], k = Math.min(4, 1 / Math.max(0.25, cos));   // corners: a mitre, at most 4 ×
    out.push([cx + mx * d * k, cy + my * d * k]);
  }
  return out;
}
const norm = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

// How much of every pixel the polygon covers (0..1), 4 sub-lines per row (smooth edges).
function fillPolygon(poly, W, H, out) {
  const n = poly.length, SUB = 4, row = new Float32Array(W + 2);
  let ymin = Infinity, ymax = -Infinity;
  for (const [, y] of poly) { if (y < ymin) ymin = y; if (y > ymax) ymax = y; }
  const y0 = Math.max(0, Math.floor(ymin)), y1 = Math.min(H - 1, Math.ceil(ymax));
  const xs = [], ws = [];
  for (let y = y0; y <= y1; y++) {
    row.fill(0);
    let any = false;
    for (let j = 0; j < SUB; j++) {
      const sy = y + (j + 0.5) / SUB;
      xs.length = 0; ws.length = 0;
      for (let i = 0; i < n; i++) {
        const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % n];
        if ((ay <= sy && by > sy) || (by <= sy && ay > sy)) { xs.push(ax + ((sy - ay) / (by - ay)) * (bx - ax)); ws.push(by > ay ? 1 : -1); }
      }
      if (xs.length < 2) continue;
      const ord = xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b]);
      let wind = 0;
      for (let k = 0; k < ord.length - 1; k++) {
        wind += ws[ord[k]];
        if (!wind) continue;                                    // non-zero rule
        const a = Math.max(0, xs[ord[k]]), b = Math.min(W, xs[ord[k + 1]]);
        if (b <= a) continue;
        any = true;
        const ia = Math.floor(a), ib = Math.floor(b), w = 1 / SUB;
        if (ia === ib) { row[ia] += (b - a) * w; continue; }
        row[ia] += (ia + 1 - a) * w;
        for (let x = ia + 1; x < ib; x++) row[x] += w;
        if (ib < W) row[ib] += (b - ib) * w;
      }
    }
    if (!any) continue;
    const o = y * W;
    for (let x = 0; x < W; x++) out[o + x] = Math.min(1, row[x]);
  }
}

// Gaussian blur of a W × H float picture (three box blurs), sigma in pixels.
function blur(src, W, H, sigma) {
  if (sigma < 0.3) return src;
  const n = 3, wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  const sizes = [0, 1, 2].map((i) => (i < m ? wl : wl + 2));
  let a = src, b = new Float32Array(W * H);
  for (const s of sizes) {
    const r = (s - 1) >> 1;
    boxH(a, b, W, H, r); boxV(b, a, W, H, r);
  }
  return a;
}
function boxH(src, dst, W, H, r) {
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < H; y++) {
    const o = y * W;
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[o + Math.min(W - 1, Math.max(0, x))];
    for (let x = 0; x < W; x++) {
      dst[o + x] = acc * k;
      acc += src[o + Math.min(W - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
}
// (row by row, a running sum for every column: the memory is read in order)
function boxV(src, dst, W, H, r) {
  const k = 1 / (2 * r + 1), acc = new Float32Array(W);
  for (let y = -r; y <= r; y++) { const o = Math.min(H - 1, Math.max(0, y)) * W; for (let x = 0; x < W; x++) acc[x] += src[o + x]; }
  for (let y = 0; y < H; y++) {
    const o = y * W, oa = Math.min(H - 1, y + r + 1) * W, os = Math.max(0, y - r) * W;
    for (let x = 0; x < W; x++) { dst[o + x] = acc[x] * k; acc[x] += src[oa + x] - src[os + x]; }
  }
}

// The clip's masks at timeline time tl as a W × H alpha picture (Uint8, 255 = kept), or null when it
// has none. Feather and expansion are in 1080p pixels, so they look the same at every size.
export function maskAlpha(clip, tl, W, H) {
  const list = liveMasks(clip);
  if (!list.length) return null;
  const k = H / 1080, acc = new Float32Array(W * H);
  let first = true;
  for (const m0 of list) {
    const m = maskAt(clip, m0, tl);
    let poly = pathPolygon(m.pts, W, H);
    if (m.exp) poly = offsetPolygon(poly, m.exp * k);
    const cov = new Float32Array(W * H), sigma = Math.max(0, m.feather || 0) * k * 0.5;
    fillPolygon(poly, W, H, cov);
    // the blur works only around the mask (its box and three sigmas more)
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const [x, y] of poly) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
    const mg = Math.ceil(sigma * 3) + 2;
    const rx0 = Math.max(0, Math.floor(bx0) - mg), ry0 = Math.max(0, Math.floor(by0) - mg);
    const rx1 = Math.min(W, Math.ceil(bx1) + mg), ry1 = Math.min(H, Math.ceil(by1) + mg), rw = rx1 - rx0, rh = ry1 - ry0;
    if (sigma >= 0.3 && rw > 0 && rh > 0) {
      const part = new Float32Array(rw * rh);
      for (let y = 0; y < rh; y++) part.set(cov.subarray((ry0 + y) * W + rx0, (ry0 + y) * W + rx1), y * rw);
      const bl = blur(part, rw, rh, sigma);
      for (let y = 0; y < rh; y++) cov.set(bl.subarray(y * rw, (y + 1) * rw), (ry0 + y) * W + rx0);
    }
    const op = Math.max(0, Math.min(100, m.opacity ?? 100)) / 100;
    for (let i = 0; i < acc.length; i++) {
      let v = m.inv ? 1 - cov[i] : cov[i];
      v *= op;
      acc[i] = first ? v : acc[i] + v - acc[i] * v;            // masks add up (soft union)
    }
    first = false;
  }
  const out = new Uint8Array(W * H);
  for (let i = 0; i < acc.length; i++) out[i] = Math.round(Math.max(0, Math.min(1, acc[i])) * 255);
  return out;
}

// A signature of what the masks look like at tl (to keep a drawn mask while nothing changes).
export function maskSig(clip, tl) {
  const keyed = masksKeyed(clip);
  return JSON.stringify(liveMasks(clip)) + (keyed ? "@" + JSON.stringify(liveMasks(clip).map((m) => maskAt(clip, m, tl))) : "");
}
