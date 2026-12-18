// The built-in skies for Replace Sky: pictures drawn by the app itself (no downloads), each made once
// and kept in <data>/skies/. A sky is a colour gradient from the top (overhead) to the horizon, a sun
// or moon glow, clouds from layered noise seen in perspective (smaller and flatter near the horizon)
// and, at night, stars. Also: a picture's average colour and shape, for skies taken from the project.
import fs from "node:fs";
import path from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { run, ffmpegPath, writeJson, readJson } from "./util.js";

import { SKY_PRESETS } from "../web/js/skylist.js";
export const SKY_IDS = SKY_PRESETS;
const SKIES_VERSION = 2;
const W = 2560, H = 1440;

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// sky colours top → horizon (stops at 0, mid, 1), sun or moon (x, y as parts, glow colour, size),
// clouds (how much sky they leave: higher = fewer; lit and shade colours; scale), stars
const LOOKS = {
  blue: { grad: ["#2d68c8", "#5d97e0", "#c4def5"], sun: [0.82, 0.12, "#fff6e0", 0.10, 0.5], cover: 0.64, lit: "#ffffff", shade: "#b4c4d8", scale: 1.0 },
  clouds: { grad: ["#3a78d2", "#6aa2e4", "#d4e6f6"], sun: [0.25, 0.1, "#fff8ea", 0.12, 0.45], cover: 0.47, lit: "#ffffff", shade: "#9fb0c6", scale: 1.2 },
  golden: { grad: ["#4c78b6", "#d9b086", "#ffd590"], sun: [0.74, 0.93, "#ffd27a", 0.22, 1.0], cover: 0.56, lit: "#ffe0b0", shade: "#a8889a", scale: 1.1 },
  sunset: { grad: ["#28367a", "#c25a72", "#ff9848"], sun: [0.5, 0.98, "#ffb060", 0.3, 1.2], cover: 0.5, lit: "#ffb070", shade: "#5a3a62", scale: 1.0 },
  dusk: { grad: ["#0e1c48", "#47589e", "#e0909a"], sun: [0.35, 1.05, "#ffb0a0", 0.25, 0.6], cover: 0.66, lit: "#f0a0b0", shade: "#3a3a6a", scale: 0.9 },
  storm: { grad: ["#3a4048", "#5c636c", "#8c939c"], sun: [0.6, 0.2, "#c8ccd2", 0.2, 0.25], cover: 0.3, lit: "#8e959e", shade: "#30353c", scale: 0.8, emboss: 2.2, oct: 5 },
  night: { grad: ["#02040c", "#081430", "#1c2c4c"], moon: [0.72, 0.24], cover: 0.62, lit: "#8a98b8", shade: "#0c1222", scale: 1.0, stars: true },
};

// ---------- noise ----------
function hash(ix, iy, s) {
  let h = (ix * 374761393 + iy * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x, y, s) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash(ix, iy, s), b = hash(ix + 1, iy, s), c = hash(ix, iy + 1, s), d = hash(ix + 1, iy + 1, s);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}
function fbm(x, y, oct, s) {
  let v = 0, amp = 0.5, f = 1;
  for (let i = 0; i < oct; i++) { v += amp * noise(x * f, y * f, s + i); f *= 2.03; amp *= 0.5; }
  return v / (1 - Math.pow(0.5, oct));
}

// Draws sky `id` as rgb24 bytes W × H; returns {buf, mean}.
function draw(id) {
  const L = LOOKS[id], g = L.grad.map(hex), lit = hex(L.lit), shade = hex(L.shade);
  const buf = Buffer.alloc(W * H * 3), sum = [0, 0, 0];
  const sun = L.sun, sunC = sun ? hex(sun[2]) : null;
  let seed = 7 + SKY_IDS.indexOf(id) * 31;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  // stars: a sparse field (brightness per pixel)
  const stars = L.stars ? new Float32Array(W * H) : null;
  if (stars) for (let k = 0; k < 2600; k++) {
    const x = Math.floor(rnd() * W), y = Math.floor(rnd() * H * 0.92), b = Math.pow(rnd(), 3) * 0.9 + 0.1;
    stars[y * W + x] = b;
    if (b > 0.6) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const i = (y + dy) * W + x + dx; if (i >= 0 && i < stars.length) stars[i] = Math.max(stars[i], b * 0.35); }
  }
  for (let y = 0; y < H; y++) {
    const v = y / (H - 1);
    // the cloud layer in perspective: far (small, flat) towards the horizon
    const phi = (1 - v) * 0.62 + 0.035, dist = 1 / Math.sin(phi);
    const depthY = dist * Math.cos(phi);
    const base = v < 0.5 ? mix3(g[0], g[1], smooth(0, 0.5, v) ** 0.9) : mix3(g[1], g[2], smooth(0.5, 1, v) ** 0.8);
    for (let x = 0; x < W; x++) {
      const u = x / (W - 1);
      let c = base.slice();
      // sun / moon glow
      if (sun) {
        const dx = (u - sun[0]) * (W / H), dy = v - sun[1], d2 = dx * dx + dy * dy;
        const glow = Math.exp(-d2 / (sun[3] * sun[3])) * sun[4] + Math.exp(-d2 / (sun[3] * sun[3] * 0.04)) * sun[4] * 0.8;
        c = [c[0] + sunC[0] * glow * 0.6, c[1] + sunC[1] * glow * 0.6, c[2] + sunC[2] * glow * 0.6];
      }
      if (L.moon) {
        const dx = (u - L.moon[0]) * (W / H), dy = v - L.moon[1], d = Math.sqrt(dx * dx + dy * dy);
        const disc = smooth(0.031, 0.028, d), glow = Math.exp(-(d * d) / 0.012) * 0.22;
        const spots = 0.88 + 0.12 * fbm(dx * 40, dy * 40, 3, 91);
        c = [c[0] + glow * 0.6 + disc * (0.92 * spots - c[0]), c[1] + glow * 0.65 + disc * (0.92 * spots - c[1]), c[2] + glow * 0.8 + disc * (0.88 * spots - c[2])];
      }
      if (stars) { const s = stars[y * W + x] * (1 - smooth(0.6, 0.95, v)); c = [c[0] + s, c[1] + s, c[2] + s * 1.05]; }
      // clouds (warped noise), lit on the side facing the light
      const sc = 1.6 * L.scale;
      const px = (u - 0.5) * 2.6 * dist * sc, py = depthY * sc * 2.2;
      const wx = fbm(px * 0.5, py * 0.5, 3, 11) - 0.5, wy = fbm(px * 0.5 + 9, py * 0.5, 3, 12) - 0.5;
      const qx = px + wx * 1.4, qy = py + wy * 1.4;
      const n = fbm(qx, qy, L.oct || 6, 21);
      const dens = smooth(L.cover, L.cover + 0.24, n) * (0.2 + 0.8 * smooth(1.0, 0.72, v));
      if (dens > 0.002) {
        const n2 = fbm(qx + 0.06, qy - 0.09, L.oct || 6, 21);
        const light = clamp01(0.6 + (n - n2) * (L.emboss || 4.5));
        const thick = smooth(L.cover + 0.05, L.cover + 0.45, n);
        let cc = mix3(shade, lit, clamp01(light * (1 - 0.55 * thick) + 0.15));
        if (sun) { const dx = (u - sun[0]) * (W / H), dy = v - sun[1]; const near = Math.exp(-(dx * dx + dy * dy) / (sun[3] * sun[3] * 4)) * sun[4]; cc = [cc[0] + sunC[0] * near * 0.35, cc[1] + sunC[1] * near * 0.35, cc[2] + sunC[2] * near * 0.35]; }
        const a = clamp01(dens * 1.05);
        c = mix3(c, cc, a);
      }
      const o = (y * W + x) * 3;
      for (let k = 0; k < 3; k++) {
        const val = clamp01(c[k]) * 255 + (hash(x, y, 5 + k) - 0.5);       // a little dither: no bands
        buf[o + k] = val < 0 ? 0 : val > 255 ? 255 : val + 0.5;
        sum[k] += buf[o + k];
      }
    }
  }
  return { buf, mean: sum.map((s) => Math.round((s / (W * H * 255)) * 1e4) / 1e4) };
}

// Drawing takes a few seconds: it runs in a thread of its own so the app keeps answering.
function drawApart(id) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { skyId: id } });
    w.once("message", (r) => resolve({ buf: Buffer.from(r.buf), mean: r.mean }));
    w.once("error", reject);
    w.once("exit", (code) => code && reject(new Error("Sky drawing stopped")));
  });
}
if (!isMainThread && workerData?.skyId) {
  const { buf, mean } = draw(workerData.skyId);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
  parentPort.postMessage({ buf: ab, mean }, [ab]);
}

const dirOf = (dataDir) => path.join(dataDir, "skies");
const fileOf = (dataDir, id, kind = "jpg") => path.join(dirOf(dataDir), `${id}-v${SKIES_VERSION}${kind === "thumb" ? "-thumb.jpg" : "." + kind}`);
const making = new Map();

// Makes sky `id` once (picture, small picture, info). Returns {file, thumb, mean, w, h}.
export async function skyPreset(dataDir, id) {
  if (!SKY_IDS.includes(id)) throw Object.assign(new Error("Unknown sky"), { status: 404 });
  const info = readJson(fileOf(dataDir, id, "json"));
  if (info && fs.existsSync(fileOf(dataDir, id))) return { file: fileOf(dataDir, id), thumb: fileOf(dataDir, id, "thumb"), ...info };
  if (!making.has(id)) making.set(id, (async () => {
    fs.mkdirSync(dirOf(dataDir), { recursive: true });
    const { buf, mean } = await drawApart(id);
    const raw = ["-hide_banner", "-v", "error", "-nostdin", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", "-"];
    await run(ffmpegPath(), [...raw, "-q:v", "2", fileOf(dataDir, id)], { input: buf });
    await run(ffmpegPath(), [...raw, "-vf", "scale=192:108:flags=area", "-q:v", "4", fileOf(dataDir, id, "thumb")], { input: buf });
    const out = { mean, w: W, h: H };
    writeJson(fileOf(dataDir, id, "json"), out);
    return out;
  })().finally(() => making.delete(id)));
  const out = await making.get(id);
  return { file: fileOf(dataDir, id), thumb: fileOf(dataDir, id, "thumb"), ...out };
}

// A picture file's average colour (0..1) and size, for a sky taken from the project.
export async function pictureInfo(file) {
  const { stdout } = await run(ffmpegPath(), ["-hide_banner", "-v", "error", "-nostdin", "-i", file, "-frames:v", "1", "-vf", "scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", "-"], { binary: true });
  const b = Buffer.from(stdout);
  return { mean: [0, 1, 2].map((k) => Math.round(((b[k] ?? 128) / 255) * 1e4) / 1e4) };
}
