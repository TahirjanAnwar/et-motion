// Geometry for the 3D clips: shapes, flat outlines made deep (3D text in any font and language, hearts,
// stars, logos from pictures) and the model files .glb / .gltf / .obj / .stl. See g3d.js for the format.
import { M4 } from "./g3d.js";

const TAU = Math.PI * 2;

export function bboxOf(prims) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const pr of prims) {
    const pos = pr.kind === "cap" ? pr.cover.pos : pr.pos;
    const m = pr.matrix;
    for (let i = 0; i < pos.length; i += 3) {
      let x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (m) { const p = M4.point(m, [x, y, z]); x = p[0]; y = p[1]; z = p[2]; }
      if (x < min[0]) min[0] = x; if (y < min[1]) min[1] = y; if (z < min[2]) min[2] = z;
      if (x > max[0]) max[0] = x; if (y > max[1]) max[1] = y; if (z > max[2]) max[2] = z;
    }
  }
  if (!Number.isFinite(min[0])) return { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };
  return { min, max };
}

function mesh(b, role = "face") {
  return { kind: "mesh", pos: new Float32Array(b.pos), nor: new Float32Array(b.nor), uv: b.uv ? new Float32Array(b.uv) : null, idx: new Uint32Array(b.idx), role };
}
function geoOf(prims, fit = "box") { return { prims, bbox: bboxOf(prims), fit }; }

// A surface from a (u, v) grid: fn(u, v) -> { p: [x,y,z], n: [x,y,z] }. us / vs: sample lists in 0..1.
function grid(us, vs, fn, out = { pos: [], nor: [], uv: [], idx: [] }) {
  const base = out.pos.length / 3, nu = us.length;
  for (const v of vs) for (const u of us) { const r = fn(u, v); out.pos.push(...r.p); out.nor.push(...r.n); out.uv.push(u, v); }
  for (let j = 0; j < vs.length - 1; j++) for (let i = 0; i < nu - 1; i++) {
    const a = base + j * nu + i, b = a + 1, c = a + nu, d = c + 1;
    out.idx.push(a, c, b, b, c, d);
  }
  return out;
}
const steps = (n) => Array.from({ length: n + 1 }, (_, i) => i / n);
const nrm = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };

function sphere() {
  return mesh(grid(steps(96), steps(48), (u, v) => {
    const th = u * TAU, ph = v * Math.PI, s = Math.sin(ph);
    const n = [s * Math.cos(th), Math.cos(ph), s * Math.sin(th)];
    return { p: n.map((x) => x * 0.5), n };
  }));
}

// a ring standing up, facing the camera (in the x-y plane)
function torusInto(out, R, r, xf = null) {
  return grid(steps(128), steps(40), (u, v) => {
    const th = u * TAU, ph = v * TAU;
    let n = [Math.cos(ph) * Math.cos(th), Math.cos(ph) * Math.sin(th), Math.sin(ph)];
    let p = [(R + r * Math.cos(ph)) * Math.cos(th), (R + r * Math.cos(ph)) * Math.sin(th), r * Math.sin(ph)];
    if (xf) { p = xf(p, false); n = xf(n, true); }
    return { p, n };
  }, out);
}

function cylinder(r0 = 0.5, r1 = 0.5) {
  const out = { pos: [], nor: [], uv: [], idx: [] };
  const slope = (r0 - r1) / 1; // radius change per height
  grid(steps(96), steps(1), (u, v) => {
    const th = u * TAU, r = r0 + (r1 - r0) * v;
    return { p: [r * Math.cos(th), v - 0.5, r * Math.sin(th)], n: nrm(Math.cos(th), slope, Math.sin(th)) };
  }, out);
  const cap = (y, r, ny) => {
    if (r <= 0) return;
    const c = out.pos.length / 3;
    out.pos.push(0, y, 0); out.nor.push(0, ny, 0); out.uv.push(0.5, 0.5);
    for (let i = 0; i <= 96; i++) { const th = (i / 96) * TAU; out.pos.push(r * Math.cos(th), y, r * Math.sin(th)); out.nor.push(0, ny, 0); out.uv.push(0.5 + 0.5 * Math.cos(th), 0.5 + 0.5 * Math.sin(th)); }
    for (let i = 0; i < 96; i++) out.idx.push(c, c + 1 + i, c + 2 + i);
  };
  cap(-0.5, r0, -1); cap(0.5, r1, 1);
  return mesh(out);
}

// a box with rounded edges (corner radius r of a 1 x 1 x 1 box)
function roundedBox(r = 0.07) {
  const out = { pos: [], nor: [], uv: [], idx: [] };
  const s = [0, r / 4, r / 2, (3 * r) / 4, r, 0.5, 1 - r, 1 - (3 * r) / 4, 1 - r / 2, 1 - r / 4, 1];
  const faces = [
    [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  ];
  const lim = 0.5 - r;
  for (const [N, U, V] of faces) grid(s, s, (u, v) => {
    const p = [0, 1, 2].map((k) => N[k] * 0.5 + U[k] * (u - 0.5) + V[k] * (v - 0.5));
    const q = p.map((x) => Math.max(-lim, Math.min(lim, x)));
    const d = [p[0] - q[0], p[1] - q[1], p[2] - q[2]], l = Math.hypot(...d);
    const n = l > 1e-9 ? d.map((x) => x / l) : N;
    return { p: [q[0] + n[0] * r, q[1] + n[1] * r, q[2] + n[2] * r], n };
  }, out);
  return mesh(out);
}

function pyramid() {
  const out = { pos: [], nor: [], uv: [], idx: [] };
  const apex = [0, 0.5, 0], b = [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]];
  const tri = (a, c, d) => {
    const e1 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = nrm(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]);
    const i = out.pos.length / 3;
    for (const p of [a, c, d]) { out.pos.push(...p); out.nor.push(...n); out.uv.push(0, 0); }
    out.idx.push(i, i + 1, i + 2);
  };
  for (let i = 0; i < 4; i++) tri(apex, b[(i + 1) % 4], b[i]);
  tri(b[0], b[1], b[2]); tri(b[0], b[2], b[3]);
  return mesh(out);
}

function rings() {
  const out = { pos: [], nor: [], uv: [], idx: [] };
  const R = 0.32, r = 0.055;
  torusInto(out, R, r, (p, isN) => (isN ? p : [p[0] - 0.2, p[1], p[2]]));
  const a = Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
  // the second ring turned about the x axis, through the first one
  torusInto(out, R, r, (p, isN) => { const y = p[1] * c - p[2] * s, z = p[1] * s + p[2] * c; return isN ? [p[0], y, z] : [p[0] + 0.2, y, z]; });
  return mesh(out);
}

export const SHAPES = ["box", "sphere", "cylinder", "cone", "torus", "pyramid", "heart", "star", "rings"];

// Shapes 1 unit across (flat ones made deep by `depth`, a part of their height)
export function shapeGeo(shape, depth = 0.35, bevel = 0) {
  if (shape === "heart" || shape === "star") return extrude(pathMask(shape), { depth, ref: "box", bevel });
  const pr = shape === "sphere" ? sphere() : shape === "cylinder" ? cylinder() : shape === "cone" ? cylinder(0.5, 0)
    : shape === "torus" ? mesh(torusInto({ pos: [], nor: [], uv: [], idx: [] }, 0.36, 0.14)) : shape === "pyramid" ? pyramid()
      : shape === "rings" ? rings() : roundedBox();
  return geoOf([pr]);
}

// ---------- outlines: masks -> deep shapes ----------
// mask: { a: Float32Array (0..1 per pixel), w, h, ref (pixels per unit), tex? (canvas, same layout) }
function newCanvas(w, h) { return Object.assign(document.createElement("canvas"), { width: w, height: h }); }
function alphaOf(cv) {
  const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data, a = new Float32Array(cv.width * cv.height);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3] / 255;
  return a;
}

function pathMask(shape) {
  const S = 512, P = 6, cv = newCanvas(S + P * 2, S + P * 2), g = cv.getContext("2d");
  g.translate(P, P); g.fillStyle = "#fff"; g.beginPath();
  if (shape === "heart") {
    g.moveTo(256, 130);
    g.bezierCurveTo(256, 96, 210, 28, 136, 28); g.bezierCurveTo(46, 28, 8, 104, 8, 168);
    g.bezierCurveTo(8, 296, 150, 380, 256, 484); g.bezierCurveTo(362, 380, 504, 296, 504, 168);
    g.bezierCurveTo(504, 104, 466, 28, 376, 28); g.bezierCurveTo(302, 28, 256, 96, 256, 130);
  } else {
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 104 : 250;
      g.lineTo(256 + r * Math.cos(a), 266 + r * Math.sin(a));
    }
  }
  g.closePath(); g.fill();
  return { a: alphaOf(cv), w: cv.width, h: cv.height };
}

// Text in any font (the browser shapes Uyghur and Arabic letters). lines: [{ text, scale }].
// font: CSS font with {s} for the size. Returns a mask with ref = the font size in pixels.
export function textMask(lines, font, rtl = false) {
  let S = 200;
  const P = 6;
  for (let tries = 0; tries < 3; tries++) {
    const g0 = newCanvas(8, 8).getContext("2d");
    const ms = lines.map((ln) => {
      g0.font = font.replace("{s}", (S * ln.scale).toFixed(1)); g0.direction = rtl ? "rtl" : "ltr"; g0.textAlign = "left";
      const m = g0.measureText(ln.text || " ");
      return { ...ln, left: m.actualBoundingBoxLeft, w: m.actualBoundingBoxLeft + m.actualBoundingBoxRight, asc: m.actualBoundingBoxAscent, desc: m.actualBoundingBoxDescent };
    });
    const maxW = Math.max(1, ...ms.map((m) => m.w));
    let y = 0;
    const base = ms.map((m, i) => { y += i === 0 ? Math.max(m.asc, S * m.scale * 0.72) : S * 1.15 * m.scale; return y; });
    const last = ms[ms.length - 1];
    const H = Math.ceil(y + Math.max(last.desc, S * last.scale * 0.22));
    const W = Math.ceil(maxW);
    if (W + P * 2 > 8000 && tries < 2) { S = Math.floor(S * 7600 / W); continue; }
    const cv = newCanvas(W + P * 2, H + P * 2), g = cv.getContext("2d");
    g.fillStyle = "#fff"; g.direction = rtl ? "rtl" : "ltr"; g.textAlign = "left"; g.textBaseline = "alphabetic";
    ms.forEach((m, i) => {
      g.font = font.replace("{s}", (S * m.scale).toFixed(1));
      g.fillText(m.text, P + (W - m.w) / 2 + m.left, P + base[i]);
    });
    return { a: alphaOf(cv), w: cv.width, h: cv.height, ref: S };
  }
  return null;
}

// A picture as a deep shape: its see-through parts are cut away (a logo), a photo becomes a card.
export function pictureMask(img) {
  const iw = img.width || img.naturalWidth, ih = img.height || img.naturalHeight;
  const k = Math.min(1, 1000 / Math.max(iw, ih)), w = Math.max(2, Math.round(iw * k)), h = Math.max(2, Math.round(ih * k)), P = 4;
  const cv = newCanvas(w + P * 2, h + P * 2);
  cv.getContext("2d").drawImage(img, P, P, w, h);
  // the colours at twice the size, same layout
  const k2 = Math.min(2, 2048 / Math.max(w, h));
  const tex = newCanvas(Math.round(cv.width * k2), Math.round(cv.height * k2));
  tex.getContext("2d").drawImage(img, P * k2, P * k2, w * k2, h * k2);
  return { a: alphaOf(cv), w: cv.width, h: cv.height, tex };
}

// Outlines of the mask at 0.5 (marching squares), each a closed list of [x, y] pixel points with the
// inside on the right (y down).
function outlines(a, w, h, th = 0.5) {
  const pts = new Map(), next = new Map();
  const val = (x, y) => a[y * w + x];
  const pt = (id) => {
    let p = pts.get(id);
    if (p) return p;
    const cell = id >> 1, x = cell % w, y = (cell - x) / w;
    if (id & 1) { const v0 = val(x, y), v1 = val(x, y + 1); p = [x, y + (th - v0) / (v1 - v0)]; }
    else { const v0 = val(x, y), v1 = val(x + 1, y); p = [x + (th - v0) / (v1 - v0), y]; }
    pts.set(id, p);
    return p;
  };
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const tl = val(x, y) > th, tr = val(x + 1, y) > th, br = val(x + 1, y + 1) > th, bl = val(x, y + 1) > th;
    const c = (tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0);
    if (c === 0 || c === 15) continue;
    const T = (y * w + x) * 2, B = ((y + 1) * w + x) * 2, L = (y * w + x) * 2 + 1, R = (y * w + x + 1) * 2 + 1;
    let segs;
    switch (c) {
      case 1: case 14: segs = [[L, B]]; break;
      case 2: case 13: segs = [[B, R]]; break;
      case 3: case 12: segs = [[L, R]]; break;
      case 4: case 11: segs = [[T, R]]; break;
      case 6: case 9: segs = [[T, B]]; break;
      case 7: case 8: segs = [[L, T]]; break;
      case 5: segs = (val(x, y) + val(x + 1, y) + val(x + 1, y + 1) + val(x, y + 1)) / 4 > th ? [[L, T], [B, R]] : [[T, R], [L, B]]; break;
      case 10: segs = (val(x, y) + val(x + 1, y) + val(x + 1, y + 1) + val(x, y + 1)) / 4 > th ? [[T, R], [L, B]] : [[L, T], [B, R]]; break;
      default: segs = [];
    }
    const corners = [[x, y, tl], [x + 1, y, tr], [x + 1, y + 1, br], [x, y + 1, bl]];
    for (const [e1, e2] of segs) {
      const p1 = pt(e1), p2 = pt(e2);
      const dx = p2[0] - p1[0], dy = p2[1] - p1[1], mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
      let vote = 0;
      for (const [cx, cy, inside] of corners) vote += (inside ? 1 : -1) * Math.sign((cx - mx) * -dy + (cy - my) * dx);
      if (vote >= 0) next.set(e1, e2); else next.set(e2, e1);
    }
  }
  const loops = [], seen = new Set();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let cur = start;
    while (cur !== undefined && !seen.has(cur)) { seen.add(cur); loop.push(pt(cur)); cur = next.get(cur); }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

// Fewer points on a closed outline (Ramer-Douglas-Peucker).
function simplify(pts, eps) {
  const n = pts.length;
  if (n < 8) return pts;
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) { const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2; if (d > fd) { fd = d; far = i; } }
  const ring = [...pts, pts[0]];
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[far] = keep[ring.length - 1] = 1;
  const stack = [[0, far], [far, ring.length - 1]];
  const e2 = eps * eps;
  while (stack.length) {
    const [i0, i1] = stack.pop();
    const [ax, ay] = ring[i0], [bx, by] = ring[i1], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-12;
    let best = -1, bd = e2;
    for (let i = i0 + 1; i < i1; i++) {
      const [px, py] = ring[i];
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
      const d = (ax + t * dx - px) ** 2 + (ay + t * dy - py) ** 2;
      if (d > bd) { bd = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([i0, best], [best, i1]); }
  }
  const out = [];
  for (let i = 0; i < ring.length - 1; i++) if (keep[i]) out.push(ring[i]);
  return out;
}

// Takes out the stair steps of hard-edged pictures (moves each point a little towards its neighbours).
const relax = (l) => l.length < 8 ? l : l.map((p, i) => {
  const q = l[(i + l.length - 1) % l.length], r = l[(i + 1) % l.length];
  return [p[0] * 0.5 + (q[0] + r[0]) * 0.25, p[1] * 0.5 + (q[1] + r[1]) * 0.25];
});
const areaOf = (pts) => { let s = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; s += p[0] * q[1] - q[0] * p[1]; } return s / 2; };

// The mask made deep: side walls (role "side") and flat front and back faces (role "face").
// depth: the thickness as a part of `ref` (pixels per unit: the font size, else the larger side).
export function extrude(mask, { depth = 0.3, ref = null, smoothDeg = 38, bevel = 0 } = {}) {
  const { a, w, h } = mask;
  let loops = outlines(a, w, h).map((l) => simplify(relax(relax(l)), 0.22)).filter((l) => l.length >= 3 && Math.abs(areaOf(l)) > 3);
  if (!loops.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of loops) for (const [x, y] of l) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  const refPx = typeof ref === "number" ? ref : mask.ref || Math.max(x1 - x0, y1 - y0);
  const k = 1 / refPx, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hz = (depth / 2);
  const X = (x) => (x - cx) * k, Y = (y) => -(y - cy) * k;
  const sample = (x, y) => {
    const ix = Math.max(0, Math.min(w - 2, Math.floor(x))), iy = Math.max(0, Math.min(h - 2, Math.floor(y))), fx = x - ix, fy = y - iy;
    const v = (xx, yy) => a[yy * w + xx];
    return (v(ix, iy) * (1 - fx) + v(ix + 1, iy) * fx) * (1 - fy) + (v(ix, iy + 1) * (1 - fx) + v(ix + 1, iy + 1) * fx) * fy;
  };
  const cosT = Math.cos((smoothDeg * Math.PI) / 180);
  const wall = { pos: [], nor: [], idx: [] };
  const fanF = [], fanB = [];
  const pvx = X(cx), pvy = Y(cy);
  for (const l of loops) {
    const n = l.length;
    // outward normals (pixel space -> object space); checked once against the mask
    let li = 0, ll = -1;
    for (let i = 0; i < n; i++) { const p = l[i], q = l[(i + 1) % n], d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d > ll) { ll = d; li = i; } }
    const p0 = l[li], p1 = l[(li + 1) % n], dl = ll || 1;
    const rx = -(p1[1] - p0[1]) / dl, ry = (p1[0] - p0[0]) / dl;
    const sgn = sample((p0[0] + p1[0]) / 2 + rx * 1.3, (p0[1] + p1[1]) / 2 + ry * 1.3) > 0.5 ? -1 : 1;
    const en = [];
    for (let i = 0; i < n; i++) {
      const p = l[i], q = l[(i + 1) % n], d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      en.push([sgn * -(q[1] - p[1]) / d, -sgn * (q[0] - p[0]) / d]);   // pixel right-normal, y flipped
    }
    for (let i = 0; i < n; i++) {
      const p = l[i], q = l[(i + 1) % n], e = en[i], ep = en[(i - 1 + n) % n], enx = en[(i + 1) % n];
      const ns = e[0] * ep[0] + e[1] * ep[1] > cosT ? nrm(e[0] + ep[0], e[1] + ep[1], 0) : [e[0], e[1], 0];
      const ne = e[0] * enx[0] + e[1] * enx[1] > cosT ? nrm(e[0] + enx[0], e[1] + enx[1], 0) : [e[0], e[1], 0];
      const ax = X(p[0]), ay = Y(p[1]), bx = X(q[0]), by = Y(q[1]);
      const b = wall.pos.length / 3;
      wall.pos.push(ax, ay, hz, bx, by, hz, bx, by, -hz, ax, ay, -hz);
      wall.nor.push(...ns, ...ne, ...ne, ...ns);
      wall.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
      fanF.push(pvx, pvy, hz, ax, ay, hz, bx, by, hz);
      fanB.push(pvx, pvy, -hz, ax, ay, -hz, bx, by, -hz);
    }
  }
  const ex = (x1 - x0) * k * 0.01 + 0.002;
  const minX = X(x0) - ex, maxX = X(x1) + ex, minY = Y(y1) - ex, maxY = Y(y0) + ex;
  const uvOf = (x, y) => [(x / k + cx) / w, (-y / k + cy) / h];
  const cover = (z, back) => {
    const c = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
    const pos = [], nor = [], uv = [];
    for (const [x, y] of c) { pos.push(x, y, z); nor.push(0, 0, back ? -1 : 1); uv.push(...uvOf(back ? minX + maxX - x : x, y)); }
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), uv: new Float32Array(uv), idx: new Uint32Array([0, 1, 2, 0, 2, 3]) };
  };
  // the back face's picture reads the right way round when the shape is turned round (mirrored in x)
  const backCover = cover(-hz, true);
  // rounded edges on the flat faces: a normal map from the distance to the outline
  const nmap = bevel > 0 ? bevelMap(a, w, h, bevel * refPx) : null;
  const prims = [
    { kind: "mesh", pos: new Float32Array(wall.pos), nor: new Float32Array(wall.nor), uv: null, idx: new Uint32Array(wall.idx), role: "side" },
    { kind: "cap", fan: new Float32Array(fanF), cover: cover(hz, false), role: "face", tex: mask.tex || null, nmap, capSign: 1 },
    { kind: "cap", fan: new Float32Array(fanB), cover: backCover, role: "face", tex: mask.tex || null, nmap, capSign: -1, mirrorU: (2 * cx) / w },
  ];
  return { prims, bbox: { min: [minX + ex, minY + ex, -hz], max: [maxX - ex, maxY - ex, hz] }, fit: mask.ref ? "font" : "box" };
}

// Squared distance of each pixel to the nearest pixel outside the mask (Felzenszwalb & Huttenlocher).
function distanceIn(a, w, h) {
  const INF = 1e20, d = new Float64Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = a[i] > 0.5 ? INF : 0;
  const n = Math.max(w, h), f = new Float64Array(n), out = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (len) => {
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; out[q] = (q - v[k]) ** 2 + f[v[k]]; }
  };
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = d[y * w + x]; pass(h); for (let y = 0; y < h; y++) d[y * w + x] = out[y]; }
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = d[y * w + x]; pass(w); for (let x = 0; x < w; x++) d[y * w + x] = out[x]; }
  return d;
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0; const row = y * w;
    for (let i = -r; i <= r; i++) acc += src[row + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += tmp[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

// A normal map (object space, rgb = xyz * 0.5 + 0.5) of a rounded edge bw pixels wide.
function bevelMap(a, w, h, bw) {
  bw = Math.max(1.5, bw);
  const d2 = distanceIn(a, w, h), hh = new Float32Array(w * h);
  for (let i = 0; i < hh.length; i++) {
    if (a[i] <= 0.5) continue;
    const d = Math.max(0, Math.sqrt(d2[i]) - 0.5 + (a[i] - 0.5));
    const u = Math.min(1, d / bw);
    hh[i] = bw * Math.sqrt(1 - (1 - u) * (1 - u));
  }
  // soften the steps of the pixel grid (two box blurs = a soft tent)
  const r = Math.max(1, Math.round(bw * 0.22));
  let sm = boxBlur(boxBlur(hh, w, h, r), w, h, r);
  for (let i = 0; i < sm.length; i++) if (a[i] <= 0.02) sm[i] = 0;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const dx = x > 0 && x < w - 1 ? (sm[i + 1] - sm[i - 1]) / 2 : 0, dy = y > 0 && y < h - 1 ? (sm[i + w] - sm[i - w]) / 2 : 0;
    const n = nrm(-dx, dy, 1);
    data[i * 4] = Math.round((n[0] * 0.5 + 0.5) * 255); data[i * 4 + 1] = Math.round((n[1] * 0.5 + 0.5) * 255);
    data[i * 4 + 2] = Math.round((n[2] * 0.5 + 0.5) * 255); data[i * 4 + 3] = 255;
  }
  return { raw: data, width: w, height: h };
}

// ---------- normals for meshes that have none ----------
// pos: triangles (9 numbers each). Corners share a normal with neighbours that bend less than angleDeg.
export function smoothNormals(pos, angleDeg = 40) {
  const nt = pos.length / 9, fn = new Float32Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const o = t * 9;
    const e1 = [pos[o + 3] - pos[o], pos[o + 4] - pos[o + 1], pos[o + 5] - pos[o + 2]];
    const e2 = [pos[o + 6] - pos[o], pos[o + 7] - pos[o + 1], pos[o + 8] - pos[o + 2]];
    const n = nrm(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]);
    fn[t * 3] = n[0]; fn[t * 3 + 1] = n[1]; fn[t * 3 + 2] = n[2];
  }
  // corners at the same place
  let ext = 0;
  for (let i = 0; i < pos.length; i++) ext = Math.max(ext, Math.abs(pos[i]));
  const q = 1e5 / (ext || 1);
  const groups = new Map();
  const key = (i) => `${Math.round(pos[i] * q)},${Math.round(pos[i + 1] * q)},${Math.round(pos[i + 2] * q)}`;
  for (let c = 0; c < nt * 3; c++) { const k = key(c * 3); let g = groups.get(k); if (!g) groups.set(k, (g = [])); g.push(c); }
  const cosT = Math.cos((angleDeg * Math.PI) / 180), out = new Float32Array(pos.length);
  for (const g of groups.values()) for (const c of g) {
    const t = (c / 3) | 0;
    let x = 0, y = 0, z = 0;
    for (const c2 of g) {
      const t2 = (c2 / 3) | 0;
      if (fn[t * 3] * fn[t2 * 3] + fn[t * 3 + 1] * fn[t2 * 3 + 1] + fn[t * 3 + 2] * fn[t2 * 3 + 2] >= cosT) { x += fn[t2 * 3]; y += fn[t2 * 3 + 1]; z += fn[t2 * 3 + 2]; }
    }
    const n = nrm(x, y, z);
    out[c * 3] = n[0]; out[c * 3 + 1] = n[1]; out[c * 3 + 2] = n[2];
  }
  return out;
}

function unindex(arr, idx, n) {
  const out = new Float32Array(idx.length * n);
  for (let i = 0; i < idx.length; i++) for (let k = 0; k < n; k++) out[i * n + k] = arr[idx[i] * n + k];
  return out;
}

// ---------- model files ----------
// url: where the file is; rel(path) -> Promise<ArrayBuffer> for the files next to it (.bin, textures, .mtl).
export async function loadModel(url, name, rel) {
  const ext = (name.match(/\.[^.]+$/)?.[0] || "").toLowerCase();
  const r = await fetch(url);
  if (!r.ok) throw new Error("Cannot read the model file");
  const buf = await r.arrayBuffer();
  let geo;
  if (ext === ".glb") geo = await glb(buf, rel);
  else if (ext === ".gltf") geo = await gltf(JSON.parse(new TextDecoder().decode(buf)), null, rel);
  else if (ext === ".obj") geo = await obj(new TextDecoder().decode(buf), rel);
  else if (ext === ".stl") geo = stl(buf);
  else throw new Error("Unknown model file");
  if (!geo.prims.length) throw new Error("The model has no surfaces");
  geo.bbox = bboxOf(geo.prims);
  geo.fit = "box";
  return geo;
}

async function glb(buf, rel) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("Not a .glb file");
  let off = 12, json = null, bin = null;
  while (off + 8 <= buf.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const chunk = new Uint8Array(buf, off + 8, len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (type === 0x004e4942) bin = chunk;
    off += 8 + len;
  }
  if (!json) throw new Error("Not a .glb file");
  return gltf(json, bin, rel);
}

function dataUri(uri) {
  const b64 = uri.slice(uri.indexOf(",") + 1), s = atob(b64), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const CT = { 5120: [1, "getInt8", 127], 5121: [1, "getUint8", 255], 5122: [2, "getInt16", 32767], 5123: [2, "getUint16", 65535], 5125: [4, "getUint32", 0], 5126: [4, "getFloat32", 0] };
const COMPRESSED = ["KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_meshopt_compression"];

async function gltf(json, bin, rel) {
  const used = [...(json.extensionsRequired || []), ...(json.extensionsUsed || [])];
  if (used.some((e) => COMPRESSED.includes(e))) throw new Error("COMPRESSED");
  const buffers = await Promise.all((json.buffers || []).map(async (b, i) => {
    if (b.uri) return b.uri.startsWith("data:") ? dataUri(b.uri) : new Uint8Array(await rel(decodeURIComponent(b.uri)));
    if (i === 0 && bin) return bin;
    throw new Error("A part of the model is missing");
  }));
  const read = (i, asIndex = false) => {
    const a = json.accessors[i], nc = NC[a.type], [size, getter, norm] = CT[a.componentType];
    const out = asIndex ? new Uint32Array(a.count * nc) : new Float32Array(a.count * nc);
    if (a.bufferView === undefined) return out;
    const bv = json.bufferViews[a.bufferView], b = buffers[bv.buffer];
    const base = b.byteOffset + (bv.byteOffset || 0) + (a.byteOffset || 0);
    const stride = bv.byteStride || size * nc;
    if (!asIndex && a.componentType === 5126 && stride === 4 * nc && base % 4 === 0) { out.set(new Float32Array(b.buffer, base, a.count * nc)); return out; }
    const dv = new DataView(b.buffer);
    const scale = !asIndex && a.normalized && norm ? 1 / norm : 1;
    for (let k = 0; k < a.count; k++) for (let c = 0; c < nc; c++) {
      let v = dv[getter](base + k * stride + c * size, true) * scale;
      if (scale !== 1 && v < -1) v = -1;
      out[k * nc + c] = v;
    }
    return out;
  };
  const images = await Promise.all((json.images || []).map(async (im) => {
    try {
      let bytes, type = im.mimeType || "image/png";
      if (im.bufferView !== undefined) { const bv = json.bufferViews[im.bufferView], b = buffers[bv.buffer]; bytes = new Uint8Array(b.buffer, b.byteOffset + (bv.byteOffset || 0), bv.byteLength); }
      else if (im.uri?.startsWith("data:")) { bytes = dataUri(im.uri); type = im.uri.slice(5, im.uri.indexOf(";")) || type; }
      else if (im.uri) bytes = new Uint8Array(await rel(decodeURIComponent(im.uri)));
      if (!bytes) return null;
      return await createImageBitmap(new Blob([bytes], { type }), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    } catch { return null; }
  }));
  const texImage = (ti) => (ti && json.textures?.[ti.index] ? images[json.textures[ti.index].source] || null : null);
  const mats = (json.materials || []).map((m) => {
    const pbr = m.pbrMetallicRoughness || {};
    return {
      color: pbr.baseColorFactor || [1, 1, 1, 1], metal: pbr.metallicFactor ?? 1, rough: pbr.roughnessFactor ?? 1,
      tex: texImage(pbr.baseColorTexture), blend: m.alphaMode === "BLEND", cutoff: m.alphaMode === "MASK" ? m.alphaCutoff ?? 0.5 : 0, twoSided: !!m.doubleSided,
    };
  });
  const defMat = { color: [1, 1, 1, 1], metal: 0, rough: 0.6, tex: null, twoSided: true };
  const prims = [];
  const nodeMatrix = (n) => {
    if (n.matrix) return new Float32Array(n.matrix);
    const [x, y, z, w] = n.rotation || [0, 0, 0, 1], s = n.scale || [1, 1, 1], t = n.translation || [0, 0, 0];
    const r = new Float32Array([1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y), 0, 2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x), 0, 2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y), 0, 0, 0, 0, 1]);
    return M4.mul(M4.trans(t[0], t[1], t[2]), M4.mul(r, M4.scale(s[0], s[1], s[2])));
  };
  const visit = (ni, parent, depth) => {
    const n = json.nodes[ni];
    if (!n || depth > 64) return;
    const m = M4.mul(parent, nodeMatrix(n));
    if (n.mesh !== undefined) for (const p of json.meshes[n.mesh]?.primitives || []) {
      if ((p.mode ?? 4) !== 4 || p.attributes?.POSITION === undefined) continue;
      let pos = read(p.attributes.POSITION);
      let nor = p.attributes.NORMAL !== undefined ? read(p.attributes.NORMAL) : null;
      let uv = p.attributes.TEXCOORD_0 !== undefined ? read(p.attributes.TEXCOORD_0) : null;
      let idx = p.indices !== undefined ? read(p.indices, true) : null;
      if (!nor) {
        if (idx) { pos = unindex(pos, idx, 3); if (uv) uv = unindex(uv, idx, 2); idx = null; }
        nor = smoothNormals(pos);
      }
      const mat = mats[p.material] || defMat;
      prims.push({ kind: "mesh", pos, nor, uv, idx, role: "own", mat, matrix: m, cull: !mat.twoSided });
    }
    for (const c of n.children || []) visit(c, m, depth + 1);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  const roots = scene?.nodes || (json.nodes || []).map((_, i) => i);
  for (const r of roots) visit(r, M4.ident(), 0);
  return { prims };
}

async function obj(text, rel) {
  const mats = new Map();
  for (const lib of [...text.matchAll(/^mtllib\s+(.+)$/gm)].map((m) => m[1].trim())) {
    try {
      const src = new TextDecoder().decode(await rel(lib));
      let cur = null;
      for (const raw of src.split(/\r?\n/)) {
        const ln = raw.trim(), parts = ln.split(/\s+/);
        if (parts[0] === "newmtl") { cur = { color: [1, 1, 1, 1], metal: 0, rough: 0.55, tex: null, twoSided: true }; mats.set(ln.slice(7).trim(), cur); }
        else if (!cur) continue;
        else if (parts[0] === "Kd") cur.color = [Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0, cur.color[3]];
        else if (parts[0] === "d") cur.color[3] = Number(parts[1]) ?? 1;
        else if (parts[0] === "Ns") cur.rough = Math.max(0.15, Math.min(0.9, 1 - (Number(parts[1]) || 0) / 1000));
        else if (parts[0] === "map_Kd") {
          const file = parts[parts.length - 1];
          try { cur.tex = await createImageBitmap(new Blob([await rel(file)]), { premultiplyAlpha: "none", colorSpaceConversion: "none" }); } catch { /* no picture */ }
        }
      }
    } catch { /* no .mtl */ }
  }
  const v = [], vt = [], vn = [];
  const groups = new Map();
  let g = null;
  const group = (name) => { let x = groups.get(name); if (!x) groups.set(name, (x = { pos: [], uv: [], nor: [], noNor: false })); return x; };
  g = group("");
  for (const raw of text.split(/\r?\n/)) {
    const ln = raw.trim();
    if (!ln || ln[0] === "#") continue;
    const p = ln.split(/\s+/);
    if (p[0] === "v") v.push(+p[1], +p[2], +p[3]);
    else if (p[0] === "vt") vt.push(+p[1], 1 - (+p[2] || 0));
    else if (p[0] === "vn") vn.push(+p[1], +p[2], +p[3]);
    else if (p[0] === "usemtl") g = group(ln.slice(7).trim());
    else if (p[0] === "f") {
      const corners = p.slice(1).map((tok) => {
        const [a, b, c] = tok.split("/");
        const ix = (s, len) => { const n = parseInt(s, 10); return Number.isNaN(n) ? -1 : n < 0 ? len + n : n - 1; };
        return [ix(a, v.length / 3), ix(b, vt.length / 2), ix(c, vn.length / 3)];
      });
      for (let i = 1; i + 1 < corners.length; i++) for (const c of [corners[0], corners[i], corners[i + 1]]) {
        g.pos.push(v[c[0] * 3], v[c[0] * 3 + 1], v[c[0] * 3 + 2]);
        if (c[1] >= 0) g.uv.push(vt[c[1] * 2], vt[c[1] * 2 + 1]); else g.uv.push(0, 0);
        if (c[2] >= 0) g.nor.push(vn[c[2] * 3], vn[c[2] * 3 + 1], vn[c[2] * 3 + 2]); else { g.nor.push(0, 0, 1); g.noNor = true; }
      }
    }
  }
  const prims = [];
  for (const [name, x] of groups) {
    if (!x.pos.length) continue;
    const pos = new Float32Array(x.pos);
    const mat = mats.get(name) || { color: [0.8, 0.8, 0.8, 1], metal: 0, rough: 0.55, tex: null, twoSided: true };
    prims.push({ kind: "mesh", pos, nor: x.noNor ? smoothNormals(pos) : new Float32Array(x.nor), uv: new Float32Array(x.uv), idx: null, role: "own", mat });
  }
  return { prims };
}

function stl(buf) {
  const dv = new DataView(buf);
  const count = buf.byteLength >= 84 ? dv.getUint32(80, true) : 0;
  let pos;
  if (count && 84 + count * 50 === buf.byteLength) {
    pos = new Float32Array(count * 9);
    for (let t = 0; t < count; t++) for (let k = 0; k < 9; k++) pos[t * 9 + k] = dv.getFloat32(84 + t * 50 + 12 + k * 4, true);
  } else {
    const nums = [...new TextDecoder().decode(buf).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].flatMap((m) => [+m[1], +m[2], +m[3]]);
    pos = new Float32Array(nums.slice(0, nums.length - (nums.length % 9)));
  }
  // .stl files stand on z: turn them so y is up
  for (let i = 0; i < pos.length; i += 3) { const y = pos[i + 1]; pos[i + 1] = pos[i + 2]; pos[i + 2] = -y; }
  return { prims: [{ kind: "mesh", pos, nor: smoothNormals(pos, 35), uv: null, idx: null, role: "own", mat: { color: [0.75, 0.75, 0.75, 1], metal: 0, rough: 0.5, tex: null, twoSided: true } }] };
}
