// Overlays: light leaks / film burns / white flash and animated titles, drawn on a 2D canvas.
// The live preview and the export use this same code (export draws each frame at full size and
// uploads it), so both look the same. Burns follow the teaser skill's make_fx.py + screen_alpha.py:
// procedural blobs and streaks, a soft band moving across the frame, and alpha taken from the light
// itself, so a leak ADDS light instead of covering the shot.

export const PALETTES = {
  warm: ["#fff6d8", "#ffd34d", "#ff9a2e", "#ff6a1a", "#fff1b0"],
  prism: ["#ff2d7a", "#ff4b2b", "#c13bff", "#3b5bff", "#ff9ad5"],
  cyan: ["#e8fbff", "#7fe7ff", "#2bc4ff", "#ffffff", "#9fdcff"],
  rose: ["#ffe2ef", "#ff6fb1", "#ffb36b", "#ff3d6e", "#ffd2a1"],
};

// name: frames (at 25 fps), palette, white core, streak direction, seed
export const LIGHTS = {
  burn_prism_03: { frames: 3, pal: "prism", white: 0.1, dir: "v", seed: 23 },
  burn_warm_04: { frames: 4, pal: "warm", white: 0.3, dir: "h", seed: 13 },
  burn_prism_06: { frames: 6, pal: "prism", white: 0.15, dir: "v", seed: 21 },
  burn_warm_08: { frames: 8, pal: "warm", white: 0.45, dir: "h", seed: 11 },
  burn_prism_10: { frames: 10, pal: "prism", white: 0.3, dir: "v", seed: 22 },
  leak_cyan_10: { frames: 10, pal: "cyan", white: 0.4, dir: "h", seed: 31 },
  leak_rose_12: { frames: 12, pal: "rose", white: 0.3, dir: "d", seed: 41 },
  burn_warm_14: { frames: 14, pal: "warm", white: 0.6, dir: "h", seed: 12 },
  flash_white_07: { frames: 7, pal: "warm", white: 1.6, dir: "h", seed: 51, flash: true },
};

export const TITLE_STYLES = {
  monogram: { dur: 3.4 },
  end: { dur: 5.0 },
  text: { dur: 3.0 },
};

export const FONT_FACES = [
  "600 84px Oswald", "300 34px Oswald", "400 150px 'Great Vibes'", "italic 400 46px 'Cormorant Garamond'",
];

export async function loadFonts() {
  if (!document.fonts) return;
  // captions: Inter for Latin letters, UKIJ Tuz Qara for Uyghur / Arabic letters
  const more = [["500 46px Inter", "Aa"], ["600 46px Inter", "Aa"], ["400 46px 'UKIJ Tuz Qara'", "ئۇيغۇر"], ["700 46px 'UKIJ Tuz Qara'", "ئۇيغۇر"]];
  await Promise.all([...FONT_FACES.map((f) => document.fonts.load(f).catch(() => null)), ...more.map(([f, txt]) => document.fonts.load(f, txt).catch(() => null))]);
}

function rnd(seed) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

const LW = 480, LH = 270;               // lights are drawn small and scaled up (they are soft anyway)
let lightCanvas = null, lightOut = null, canFilter = null;

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas"); c.width = w; c.height = h; return c;
}

function filterWorks(g) {
  if (canFilter === null) { g.filter = "blur(2px)"; canFilter = g.filter === "blur(2px)"; g.filter = "none"; }
  return canFilter;
}

function env(p) { // fast attack, short hold, decay - like a burn passing the gate
  if (p < 0.2) return Math.sin((p / 0.2) * Math.PI / 2);
  if (p < 0.55) return 1;
  return Math.max(0, Math.cos(((p - 0.55) / 0.45) * Math.PI / 2));
}

export function lightParams(clip) {
  const base = LIGHTS[clip.preset] || LIGHTS.burn_warm_08;
  return { ...base, ...(clip.light || {}) };
}

// Pictures of lights drawn ahead (lightworker.js) by what they show: the light's settings and the moment.
const lightPics = new Map(), LIGHT_KEEP = 120;
export const lightKey = (L, p) => JSON.stringify(L) + "@" + p.toFixed(4);
export const hasLight = (key) => lightPics.has(key);
export function putLight(key, pic) {
  lightPics.set(key, pic);
  if (lightPics.size > LIGHT_KEEP) { const [k, old] = lightPics.entries().next().value; old.close?.(); lightPics.delete(k); }
}
// The moments of a light clip on the timeline's frames: [{key, L, p}]
export function lightMoments(clip, fps) {
  const L = lightParams(clip), out = [], n = Math.max(1, Math.round(clip.dur * fps));
  for (let i = 0; i < n; i++) { const p = Math.min(1, i / fps / clip.dur); out.push({ key: lightKey(L, p), L, p }); }
  return out;
}

// Draws one light (p = 0..1 through the effect) into ctx at W x H.
export function drawLight(ctx, W, H, clip, p) {
  const L = lightParams(clip);
  const pic = lightPics.get(lightKey(L, p)) || lightPicture(L, p);
  ctx.save();
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(pic, 0, 0, W, H);
  ctx.restore();
}

// The small picture of a light (LW x LH, straight alpha).
export function lightPicture(L, p) {
  const pal = PALETTES[L.pal] || PALETTES.warm;
  if (!lightCanvas) { lightCanvas = makeCanvas(LW, LH); lightOut = makeCanvas(LW, LH); }
  const g = lightCanvas.getContext("2d", { willReadFrequently: true });
  const blurOk = filterWorks(g);
  g.globalCompositeOperation = "source-over";
  g.globalAlpha = 1; g.filter = "none";
  g.fillStyle = "#000"; g.fillRect(0, 0, LW, LH);
  const r = rnd(L.seed);
  const blobs = [], streaks = [];
  for (let i = 0; i < 18; i++) blobs.push({ x: r(), y: r(), w: 0.15 + r() * 0.5, h: 0.2 + r() * 0.9, v: (r() - 0.5) * 1.6, c: pal[Math.floor(r() * pal.length)], a: 0.35 + r() * 0.65, d: r() });
  for (let j = 0; j < 7; j++) streaks.push({ x: r(), v: (r() - 0.5) * 1.2, w: 0.02 + r() * 0.07, a: 0.25 + r() * 0.5, c: pal[Math.floor(r() * pal.length)] });
  const e = env(p);
  g.globalCompositeOperation = "lighter";
  const blob = (x, y, rx, ry, rot, color, a) => {
    if (blurOk) {
      g.globalAlpha = a; g.fillStyle = color;
      g.beginPath(); g.ellipse(x, y, Math.max(1, rx), Math.max(1, ry), rot, 0, Math.PI * 2); g.fill();
    } else {   // no canvas blur (older Safari): a soft radial gradient instead
      g.save(); g.translate(x, y); g.rotate(rot); g.scale(Math.max(1, rx) * 1.5, Math.max(1, ry) * 1.5);
      const gr = g.createRadialGradient(0, 0, 0, 0, 0, 1);
      gr.addColorStop(0, color); gr.addColorStop(1, "rgba(0,0,0,0)");
      g.globalAlpha = a; g.fillStyle = gr; g.fillRect(-1, -1, 2, 2); g.restore();
    }
  };
  if (blurOk) g.filter = `blur(${Math.round(LW * 0.035)}px)`;
  for (const b of blobs) {
    const t = p + b.d * 0.3;
    let x = (b.x + b.v * t) * LW, y = b.y * LH;
    if (L.dir === "v") y = (b.y + b.v * t * 0.6) * LH;
    if (L.dir === "d") y = (b.y + b.v * t * 0.5) * LH;
    const rw = (L.dir === "v" ? b.w * 0.35 : b.w) * LW, rh = (L.dir === "v" ? b.h * 1.4 : b.h * 0.7) * LH;
    blob(x, y, rw / 2, rh / 2, L.dir === "d" ? 0.6 : 0, b.c, Math.min(1, b.a * e * 0.75));
  }
  if (blurOk) g.filter = `blur(${Math.round(LW * 0.03)}px)`;
  for (const q of streaks) {
    const sx = (q.x + q.v * p) * LW;
    g.globalAlpha = Math.min(1, q.a * e); g.fillStyle = q.c;
    if (L.dir === "h") g.fillRect(sx - (q.w * LW) / 2, 0, q.w * LW, LH);
    else g.fillRect(sx - (q.w * LW) / 2, -LH * 0.1, q.w * LW, LH * 1.2);
  }
  if (L.white > 0) {
    const gr = g.createRadialGradient(LW * 0.45, LH * 0.5, 0, LW * 0.45, LH * 0.5, LW * 0.75);
    const a = Math.min(1, L.white * e);
    gr.addColorStop(0, `rgba(255,252,240,${a})`);
    gr.addColorStop(0.5, `rgba(255,240,210,${a * 0.8})`);
    gr.addColorStop(1, `rgba(255,230,190,${a * Math.min(1, Math.max(0, L.white - 0.4))})`);
    g.filter = "none"; g.globalAlpha = 1; g.fillStyle = gr; g.fillRect(0, 0, LW, LH);
  }
  g.globalCompositeOperation = "source-over"; g.globalAlpha = 1; g.filter = "none";
  // light -> straight alpha (screen-like), with a soft band travelling across the frame
  const img = g.getImageData(0, 0, LW, LH);
  const d = img.data;
  const strength = L.flash ? 1 : 0.85;
  const sweep = L.flash ? "none" : L.dir === "v" ? "v" : "h";
  const flip = rnd(L.seed * 7 + 3)() < 0.5;
  const centre = -0.25 + 1.5 * p;
  for (let y = 0; y < LH; y++) {
    for (let x = 0; x < LW; x++) {
      const i = (y * LW + x) * 4;
      let k = strength;
      if (sweep !== "none") {
        let c = sweep === "h" ? x / LW : y / LH;
        if (flip) c = 1 - c;
        const band = Math.exp(-(((c - centre) / 0.33) ** 2));
        k *= 0.18 + 0.82 * band;
      }
      const rr = d[i] * k, gg = d[i + 1] * k, bb = d[i + 2] * k;
      const m = Math.max(rr, gg, bb);
      if (m < 0.5) { d[i + 3] = 0; continue; }
      const a = Math.min(255, m);
      d[i] = Math.min(255, (rr / a) * 255); d[i + 1] = Math.min(255, (gg / a) * 255); d[i + 2] = Math.min(255, (bb / a) * 255);
      d[i + 3] = a;
    }
  }
  lightOut.getContext("2d").putImageData(img, 0, 0);
  return lightOut;
}

// ---------- titles ----------
const ease = {
  p2io: (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2),
  p3o: (p) => 1 - Math.pow(1 - p, 3),
  p2o: (p) => 1 - Math.pow(1 - p, 2),
  p2i: (p) => p * p,
  p1i: (p) => p,
};
const prog = (t, start, dur) => Math.min(1, Math.max(0, (t - start) / dur));

// Text with letter spacing (drawn letter by letter, so it works in every browser), centred at cx.
function spacedText(ctx, text, cx, y, spacing) {
  const chars = [...text];
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((s, w) => s + w, 0) + spacing * Math.max(0, chars.length - 1);
  let x = cx - total / 2;
  ctx.textAlign = "left";
  chars.forEach((ch, i) => { ctx.fillText(ch, x, y); x += widths[i] + spacing; });
}

const HEX_O = [[150, 6], [292, 88], [292, 252], [150, 334], [8, 252], [8, 88]];
const HEX_I = [[150, 20], [280, 95], [280, 245], [150, 320], [20, 245], [20, 95]];

function hexPath(ctx, pts, ox, oy, s, progress) {
  const segs = pts.map((p, i) => [p, pts[(i + 1) % pts.length]]);
  const lens = segs.map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]));
  let left = lens.reduce((x, y) => x + y, 0) * progress;
  ctx.beginPath();
  ctx.moveTo(ox + pts[0][0] * s, oy + pts[0][1] * s);
  for (let i = 0; i < segs.length && left > 0; i++) {
    const [a, b] = segs[i];
    const f = Math.min(1, left / lens[i]);
    ctx.lineTo(ox + (a[0] + (b[0] - a[0]) * f) * s, oy + (a[1] + (b[1] - a[1]) * f) * s);
    left -= lens[i];
  }
  ctx.stroke();
}

// Studio monogram: double hexagon draws on, initials and name fade in, then wipes off left to right.
function drawMonogram(ctx, W, H, c, t) {
  const s = W / 1920, dur = c.dur;
  const bx = (960 - 150) * s, by = (540 - 170) * s;
  const wipe = ease.p2i(prog(t, dur - 0.75, 0.7));
  ctx.save();
  if (wipe > 0) {
    const x0 = bx - 20 * s, w = 340 * s;
    ctx.beginPath(); ctx.rect(x0 + w * wipe, by - 20 * s, w * (1 - wipe), 380 * s); ctx.clip();
  }
  ctx.strokeStyle = "#fff"; ctx.lineJoin = "round";
  ctx.lineWidth = 2.4 * s; hexPath(ctx, HEX_O, bx, by, s, ease.p2io(prog(t, 0, 0.55)));
  ctx.globalAlpha = 0.85; ctx.lineWidth = 1.6 * s; hexPath(ctx, HEX_I, bx, by, s, ease.p2io(prog(t, 0.12, 0.55)));
  ctx.fillStyle = "#fff"; ctx.textBaseline = "top";
  const pi = ease.p3o(prog(t, 0.4, 0.45));
  ctx.globalAlpha = pi;
  ctx.font = `600 ${84 * s}px Oswald, 'Arial Narrow', sans-serif`;
  spacedText(ctx, (c.text1 || "").toUpperCase(), bx + 150 * s, by + (98 + 10 * (1 - pi)) * s, 2 * s);
  const ps = ease.p3o(prog(t, 0.5, 0.6));
  ctx.globalAlpha = ps;
  ctx.font = `300 ${34 * s}px Oswald, 'Arial Narrow', sans-serif`;
  spacedText(ctx, (c.text2 || "").toUpperCase(), bx + 150 * s, by + 192 * s, (12 - 11 * ps) * s);
  ctx.restore();
}

export const END_POS = { left: 80, center: 580, right: 1080 };

// End card: script names with a soft blur-in, the date under it, the studio line at the bottom.
function drawEnd(ctx, W, H, c, t) {
  const s = W / 1920, dur = c.dur;
  const out = 1 - ease.p1i(prog(t, dur - 0.75, 0.7));
  const cx = ((END_POS[c.pos] ?? END_POS.left) + 380) * s;
  const top = (c.y ?? 175) * s;
  ctx.save();
  ctx.fillStyle = "#fff"; ctx.textBaseline = "top"; ctx.textAlign = "center";
  ctx.shadowColor = "rgba(0,0,0,.45)"; ctx.shadowBlur = 18 * s; ctx.shadowOffsetY = 2 * s;
  const pn = ease.p2o(prog(t, 0.15, 1.1));
  ctx.globalAlpha = pn * out;
  const sc = 1.04 - 0.04 * pn;
  ctx.save();
  ctx.translate(cx, top + 75 * s); ctx.scale(sc, sc);
  if (filterWorks(ctx) && pn < 1) ctx.filter = `blur(${(12 * (1 - pn) * s).toFixed(2)}px)`;
  ctx.font = `400 ${150 * s}px 'Great Vibes', cursive`;
  ctx.fillText(c.text1 || "", 0, -75 * s);
  ctx.restore();
  const pd = ease.p2o(prog(t, 0.7, 0.8));
  ctx.globalAlpha = pd * out;
  ctx.font = `italic 400 ${46 * s}px 'Cormorant Garamond', serif`;
  spacedText(ctx, c.text2 || "", cx, top + (144 + 10 * (1 - pd)) * s, 3 * s);
  const pst = prog(t, 1.3, 0.8);
  ctx.globalAlpha = 0.7 * pst * out;
  ctx.shadowBlur = 8 * s;
  ctx.font = `300 ${15 * s}px Oswald, sans-serif`;
  spacedText(ctx, (c.text3 || "").toUpperCase(), 960 * s, 1000 * s * (H / W) * (1920 / 1080), 8 * s);
  ctx.restore();
}

// A plain title: one or two lines, fades in and out.
function drawText(ctx, W, H, c, t) {
  const s = W / 1920;
  const a = Math.min(ease.p2o(prog(t, 0, 0.5)), 1 - ease.p2i(prog(t, c.dur - 0.5, 0.5)));
  const fonts = {
    sans: "600 {s}px Oswald, sans-serif", script: "400 {s}px 'Great Vibes', cursive",
    serif: "italic 400 {s}px 'Cormorant Garamond', serif", uyghur: "700 {s}px 'Microsoft Uighur', 'UKIJ Tuz Qara', sans-serif",
  };
  const size = (c.size || 90) * s;
  ctx.save();
  ctx.globalAlpha = Math.max(0, a);
  ctx.fillStyle = c.color || "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0,0,0,.5)"; ctx.shadowBlur = 16 * s; ctx.shadowOffsetY = 2 * s;
  const fx = (fonts[c.font] || fonts.sans);
  const pa = pathAt(c.path, t);                      // a title that follows a track (Tracker)
  const x = ((pa ? pa[0] : c.x ?? 50) / 100) * W, y = ((pa ? pa[1] : c.y ?? 50) / 100) * H;
  ctx.font = fx.replace("{s}", size.toFixed(1));
  if (c.font === "uyghur") ctx.direction = "rtl";
  ctx.fillText(c.text1 || "", x, c.text2 ? y - size * 0.45 : y);
  if (c.text2) { ctx.font = fx.replace("{s}", (size * 0.5).toFixed(1)); ctx.fillText(c.text2, x, y + size * 0.45); }
  ctx.restore();
}

// A title's place at time lt (seconds into the title) when it follows a track: [x %, y %].
// path: [[lt, x %, y %], ...] made by the Tracker.
export function pathAt(path, lt) {
  if (!path?.length) return null;
  if (lt <= path[0][0]) return [path[0][1], path[0][2]];
  const last = path[path.length - 1];
  if (lt >= last[0]) return [last[1], last[2]];
  let lo = 0, hi = path.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (path[mid][0] <= lt) lo = mid; else hi = mid; }
  const a = path[lo], b = path[hi], u = (lt - a[0]) / (b[0] - a[0] || 1);
  return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

export function drawTitle(ctx, W, H, clip, t) {
  if (clip.style === "monogram") drawMonogram(ctx, W, H, clip, t);
  else if (clip.style === "end") drawEnd(ctx, W, H, clip, t);
  else drawText(ctx, W, H, clip, t);
}

// Drawers for more overlay clip types, added by page modules (3D clips: obj3d.js). The server never draws.
export const OVERLAY_DRAW = {};

// Everything on the overlay track at time t (seconds on the timeline).
export function drawOverlays(ctx, W, H, clips, t) {
  for (const c of clips) {
    // (1e-4: a time a hair before a clip's first frame still counts as that frame)
    if (t < c.start - 1e-4 || t >= c.start + c.dur - 1e-4) continue;
    if (c.win && (t < c.win[0] - 1e-4 || t >= c.win[1] - 1e-4)) continue;      // inside a nest: only within the nest clip
    const lt = t - c.start;
    if (c.nestOp !== undefined && c.nestOp < 100) {
      // a faded nest: drawn on its own layer, then laid on with the nest's opacity
      if (c.nestOp <= 0) continue;
      const sc = scratchCanvas(W, H), g = sc.getContext("2d");
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = "source-over"; g.clearRect(0, 0, W, H);
      drawOverlay(g, W, H, c, lt);
      ctx.save(); ctx.globalAlpha = c.nestOp / 100; ctx.drawImage(sc, 0, 0, W, H); ctx.restore();
    } else drawOverlay(ctx, W, H, c, lt);
  }
}

function drawOverlay(ctx, W, H, c, lt) {
  if (c.type === "light") drawLight(ctx, W, H, c, Math.min(1, lt / c.dur));
  else if (c.type === "title") drawTitle(ctx, W, H, c, lt);
  else if (c.type === "caption") drawCaption(ctx, W, H, c);
  else if (OVERLAY_DRAW[c.type]) OVERLAY_DRAW[c.type](ctx, W, H, c, lt);
}

let scratch = null;
function scratchCanvas(W, H) {
  if (!scratch || scratch.width !== W || scratch.height !== H) {
    scratch = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H });
  }
  return scratch;
}

// Caption look (the project's captionStyle): size in px at 1080p, text colour, box opacity, the
// height of the text's bottom line (% of the picture) and the font.
export const CAPTION_STYLE = { size: 46, color: "#ffffff", box: 60, y: 90, font: "sans" };
const CAPTION_FONTS = {
  sans: "500 {s}px Inter, 'UKIJ Tuz Qara', 'Segoe UI', sans-serif", bold: "700 {s}px Inter, 'UKIJ Tuz Qara', 'Segoe UI', sans-serif",
  serif: "italic 400 {s}px 'Cormorant Garamond', 'UKIJ Tuz Qara', serif", uyghur: "700 {s}px 'UKIJ Tuz Qara', 'Microsoft Uighur', sans-serif",
};
// Breaks a caption into lines that fit maxW (its own line breaks kept).
function captionLines(ctx, text, maxW) {
  const out = [];
  for (const para of String(text || "").split(/\r?\n/)) {
    let line = "";
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const tryLine = line ? line + " " + w : w;
      if (ctx.measureText(tryLine).width > maxW && line) { out.push(line); line = w; } else line = tryLine;
    }
    if (line) out.push(line);
  }
  return out;
}
export function drawCaption(ctx, W, H, c) {
  const st = { ...CAPTION_STYLE, ...(c.cs || {}) };
  const s = H / 1080, size = st.size * s;
  ctx.save();
  ctx.font = (CAPTION_FONTS[st.font] || CAPTION_FONTS.sans).replace("{s}", size.toFixed(1));
  const rtl = /[\u0590-\u08ff\ufb1d-\ufefc]/.test(c.text || "");
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const lines = captionLines(ctx, c.text, W * 0.8);
  const lh = size * 1.32, padX = size * 0.45, padY = size * 0.16;
  const bottom = (st.y / 100) * H;
  lines.forEach((ln, i) => {
    const y = bottom - (lines.length - 1 - i) * lh - lh / 2;
    const w = ctx.measureText(ln).width;
    if (st.box > 0) { ctx.fillStyle = `rgba(0,0,0,${st.box / 100})`; ctx.fillRect(W / 2 - w / 2 - padX, y - lh / 2 + padY / 2, w + padX * 2, lh - padY / 2); }
    ctx.fillStyle = st.color;
    if (st.box < 30) { ctx.shadowColor = "rgba(0,0,0,.8)"; ctx.shadowBlur = 6 * s; ctx.shadowOffsetY = 1.5 * s; }
    ctx.fillText(ln, W / 2, y + size * 0.04);
    ctx.shadowColor = "transparent";
  });
  ctx.restore();
}

// Cinema bars: {on, ratio ("" = by size, else the picture's shape such as "2.39"), pct (size of one bar,
// % of the height), y (moves the opening up or down, % of the height), color, opacity}.
export const BAR_RATIOS = ["2.76", "2.39", "2.35", "2.2", "2", "1.85"];
export const BARS_DEFAULT = { on: false, ratio: "", pct: 9, y: 0, color: "#000000", opacity: 100 };
// The bars of a W×H frame in pixels: {top, bot, color, alpha}, or null.
export function barsBox(bars0, W, H) {
  if (!bars0?.on) return null;
  const bars = { ...BARS_DEFAULT, ...bars0 };
  const b = bars.ratio ? Math.max(0, (H - W / Number(bars.ratio)) / 2) : (H * Math.max(0, bars.pct)) / 100;
  const dy = (H * (bars.y || 0)) / 100;
  const top = Math.max(0, Math.min(H, b - dy)), bot = Math.max(0, Math.min(H, b + dy));
  if (top < 0.5 && bot < 0.5) return null;
  return { top, bot, color: /^#[0-9a-f]{6}$/i.test(bars.color) ? bars.color : "#000000", alpha: Math.max(0, Math.min(100, bars.opacity)) / 100 };
}
// The size of one bar (% of the height) for a ratio, to show beside it.
export const barsPctOf = (bars, W, H) => { const b = barsBox({ ...bars, on: true, y: 0 }, W, H); return b ? (b.top / H) * 100 : 0; };

export function drawBars(ctx, W, H, bars) {
  const b = barsBox(bars, W, H);
  if (!b) return;
  ctx.save();
  ctx.globalAlpha = b.alpha;
  ctx.fillStyle = b.color;
  ctx.fillRect(0, 0, W, b.top);
  ctx.fillRect(0, H - b.bot, W, b.bot);
  ctx.restore();
}

export function lightDuration(preset, fps = 25) { return (LIGHTS[preset]?.frames || 8) / fps; }

// All overlay clips of a project, the lowest overlay track first (lights under titles).
export function overlayClips(project, depth = 0) {
  const out = [];
  for (const tr of project.tracks.filter((t) => t.kind === "overlay" && !t.hide).reverse()) {
    for (const c of tr.clips) {
      if (c.type === "nest") out.push(...nestOverlays(project, c, depth));
      else out.push(c);
    }
  }
  // captions on top, with the project's caption style (burned in while the track is shown)
  const cs = project.captionStyle || null;
  for (const tr of project.tracks.filter((t) => t.kind === "caption" && !t.hide)) for (const c of tr.clips) out.push(cs ? { ...c, cs } : c);
  return out;
}

// A graphics nest's own overlays at the outer timeline's time, shown only inside the nest clip (win).
function nestOverlays(project, c, depth) {
  const n = project.nests?.[c.nest];
  if (!n?.tracks || depth > 8) return [];
  const off = c.start - (c.in || 0), a = c.start, b = c.start + c.dur;
  const op = c.opacity ?? 100;
  return overlayClips({ ...project, tracks: n.tracks }, depth + 1)
    .filter((x) => x.start + off < b && x.start + x.dur + off > a)
    .map((x) => ({ ...x, id: c.id + "/" + x.id, start: x.start + off, win: [Math.max(a, x.win?.[0] + off || a), Math.min(b, x.win?.[1] + off || b)], nestOp: (x.nestOp ?? 100) * op / 100 }));
}

export function overlayTrack(project, type) {
  const ovs = project.tracks.filter((t) => t.kind === "overlay");
  if (type === "title") return ovs.find((t) => t.id === "t1") || ovs[0];
  return ovs.find((t) => t.id === "fx") || ovs[ovs.length - 1];
}
