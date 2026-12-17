// Video effects of a clip, shared by the page (preview) and the server (export).
// clip.fx = [{id, type, on, p: {param: value}}], in the order they are listed in Effect Controls.
//
// Two kinds:
// - colour effects ("color") change every pixel on its own. They are baked into the clip's 3D LUT,
//   right after the clip's own grade (grade.js), so they cost nothing in the preview or the export.
// - picture effects ("pic": blur, mosaic, mirror, crop ...) need other pixels. They work on the
//   clip's frame (the picture filled or fitted to the sequence frame) after its colour and vignette and
//   before Motion and Opacity, like in other editors. The preview runs them as WebGL passes (fxgl.js),
//   the export as FFmpeg filters (server/fxrender.js), with the same maths.
// Sizes in pixels are given for a 1080-line frame and scale with the frame height.

const n = (k, min, max, step, def) => ({ k, type: "num", min, max, step, def });
const col = (k, def) => ({ k, type: "color", def });
const sel = (k, opts, def) => ({ k, type: "select", opts, def: def ?? opts[0] });
const flag = (k, def) => ({ k, type: "bool", def });

export const FX = {
  // ---- adjust (colour) ----
  brightContrast: { kind: "color", group: "adjust", params: [n("bright", -100, 100, 1, 0), n("contrast", -100, 100, 1, 0)] },
  levels: { kind: "color", group: "adjust", params: [n("inBlack", 0, 254, 1, 0), n("inWhite", 1, 255, 1, 255), n("gamma", 0.1, 5, 0.01, 1), n("outBlack", 0, 255, 1, 0), n("outWhite", 0, 255, 1, 255)] },
  hls: { kind: "color", group: "adjust", params: [n("hue", -180, 180, 1, 0), n("light", -100, 100, 1, 0), n("sat", -100, 100, 1, 0)] },
  colorBalance: { kind: "color", group: "adjust", params: [n("red", -100, 100, 1, 0), n("green", -100, 100, 1, 0), n("blue", -100, 100, 1, 0)] },
  photoFilter: { kind: "color", group: "adjust", params: [col("color", "#ec8a00"), n("density", 0, 100, 1, 25), flag("keepLight", true)] },
  // ---- colour ----
  blackWhite: { kind: "color", group: "colorFx", params: [n("amount", 0, 100, 1, 100)] },
  tint: { kind: "color", group: "colorFx", params: [col("black", "#1a1408"), col("white", "#fff4e0"), n("amount", 0, 100, 1, 100)] },
  sepia: { kind: "color", group: "colorFx", params: [n("amount", 0, 100, 1, 100)] },
  leaveColor: { kind: "color", group: "colorFx", params: [col("color", "#c0303a"), n("tolerance", 0, 100, 1, 15), n("softness", 0, 100, 1, 15), n("amount", 0, 100, 1, 100)] },
  changeColor: { kind: "color", group: "colorFx", params: [col("color", "#c0303a"), n("tolerance", 0, 100, 1, 15), n("softness", 0, 100, 1, 15), n("hue", -180, 180, 1, 40), n("sat", -100, 100, 1, 0), n("light", -100, 100, 1, 0)] },
  // ---- blur ----
  gaussianBlur: { kind: "pic", group: "blur", params: [n("blur", 0, 200, 0.5, 10), sel("dir", ["both", "horizontal", "vertical"])] },
  directionalBlur: { kind: "pic", group: "blur", params: [n("angle", 0, 360, 1, 0), n("length", 0, 200, 0.5, 10)] },
  // ---- distort ----
  lensDistortion: { kind: "pic", group: "distort", params: [n("curvature", -100, 100, 1, 30)] },
  mirror: { kind: "pic", group: "distort", params: [sel("side", ["left", "right", "top", "bottom"]), n("position", 0, 100, 0.5, 50)] },
  rgbSplit: { kind: "pic", group: "distort", params: [n("shift", 0, 60, 0.5, 6)] },
  // ---- stylize ----
  glow: { kind: "pic", group: "stylize", params: [n("threshold", 0, 100, 1, 60), n("radius", 0, 200, 1, 30), n("intensity", 0, 300, 1, 100)] },
  noise: { kind: "pic", group: "stylize", params: [n("amount", 0, 100, 1, 15)] },
  mosaic: { kind: "pic", group: "stylize", params: [n("hBlocks", 1, 400, 1, 48), n("vBlocks", 1, 400, 1, 27)] },
  findEdges: { kind: "pic", group: "stylize", params: [flag("invert", true)] },
  emboss: { kind: "pic", group: "stylize", params: [] },
  posterize: { kind: "color", group: "stylize", params: [n("levels", 2, 32, 1, 6)] },
  threshold: { kind: "color", group: "stylize", params: [n("level", 0, 255, 1, 128)] },
  solarize: { kind: "color", group: "stylize", params: [n("threshold", 0, 100, 1, 50)] },
  invert: { kind: "color", group: "stylize", params: [n("amount", 0, 100, 1, 100)] },
  // ---- transform ----
  flip: { kind: "pic", group: "transform", params: [sel("dir", ["horizontal", "vertical", "both"])] },
  crop: { kind: "pic", group: "transform", params: [n("left", 0, 100, 0.5, 0), n("top", 0, 100, 0.5, 0), n("right", 0, 100, 0.5, 0), n("bottom", 0, 100, 0.5, 0), n("feather", 0, 300, 1, 0)] },
  edgeFeather: { kind: "pic", group: "transform", params: [n("amount", 0, 300, 1, 40)] },
};
export const FX_GROUPS = ["adjust", "colorFx", "blur", "distort", "stylize", "transform"];
export const FX_IDS = Object.keys(FX);

// Effects that make hard steps in colour: their LUT needs more points.
const HARD = new Set(["posterize", "threshold", "solarize"]);

export function fxDefaults(type) {
  const p = {};
  for (const d of FX[type]?.params || []) p[d.k] = d.def;
  return p;
}
export function newFx(type) {
  return { id: "e" + Math.random().toString(36).slice(2, 9), type, on: true, p: fxDefaults(type) };
}
// An effect's parameters with the defaults filled in.
export function fxParams(e) { return { ...fxDefaults(e.type), ...(e.p || {}) }; }

const live = (clip) => (clip?.fx || []).filter((e) => e.on !== false && FX[e.type]);
export const colorFx = (clip) => live(clip).filter((e) => FX[e.type].kind === "color");
export const picFx = (clip) => live(clip).filter((e) => FX[e.type].kind === "pic");
export const lutSizeFor = (list) => (list.some((e) => HARD.has(e.type)) ? 65 : 33);

// ---------- colour helpers (0..1) ----------
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const smooth = (a, b, x) => { const t = clamp01((x - a) / Math.max(1e-6, b - a)); return t * t * (3 - 2 * t); };
export function hexRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  const v = m ? parseInt(m[1], 16) : 0;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
export function rgbHsl([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (d < 1e-6) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
export function hslRgb([h, s, l]) {
  if (s <= 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { t = ((t % 1) + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}
// Hue, saturation and lightness changes (hue in turns, sat and light -1..1).
export function hlsAdjust(c, dh, ds, dl) {
  let [h, s, l] = rgbHsl(c);
  h += dh;
  s = clamp01(ds >= 0 ? s + (1 - s) * ds * s : s * (1 + ds));
  l = clamp01(dl >= 0 ? l + (1 - l) * dl : l * (1 + dl));
  return hslRgb([h, s, l]);
}
// How much a colour matches a key colour by hue (1 = the same), for Leave Color / Change Color.
function hueKey(c, key, tol, soft) {
  const [h, s] = rgbHsl(c), kh = rgbHsl(key)[0];
  let d = Math.abs(h - kh); d = Math.min(d, 1 - d);                 // 0 .. 0.5
  const t = tol * 0.25, w = Math.max(0.005, soft * 0.25);
  return (1 - smooth(t, t + w, d)) * smooth(0.04, 0.14, s);          // greys have no hue
}

// The colour function of one colour effect: (c) => c, or null when it changes nothing.
export function colorFn(e) {
  const p = fxParams(e);
  switch (e.type) {
    case "brightContrast": {
      if (!p.bright && !p.contrast) return null;
      const b = (p.bright / 100) * 0.4, k = p.contrast >= 0 ? 1 + (p.contrast / 100) * 2 : 1 + p.contrast / 100;
      return (c) => c.map((v) => clamp01((v + b - 0.5) * k + 0.5));
    }
    case "levels": {
      const ib = p.inBlack / 255, iw = Math.max(ib + 1 / 255, p.inWhite / 255), g = 1 / Math.max(0.01, p.gamma), ob = p.outBlack / 255, ow = p.outWhite / 255;
      return (c) => c.map((v) => clamp01(ob + Math.pow(clamp01((v - ib) / (iw - ib)), g) * (ow - ob)));
    }
    case "hls":
      if (!p.hue && !p.light && !p.sat) return null;
      return (c) => hlsAdjust(c, p.hue / 360, p.sat / 100, p.light / 100).map(clamp01);
    case "colorBalance": {
      const k = [p.red, p.green, p.blue].map((v) => 1 + v / 100);
      return (c) => c.map((v, i) => clamp01(v * k[i]));
    }
    case "photoFilter": {
      const f = hexRgb(p.color), d = p.density / 100;
      return (c) => {
        let o = c.map((v, i) => mix(v, v * f[i], d));
        if (p.keepLight) { const l0 = luma(c), l1 = luma(o); o = l1 > 1e-4 ? o.map((v) => v * (l0 / l1)) : o; }
        return o.map(clamp01);
      };
    }
    case "blackWhite": { const a = p.amount / 100; return (c) => { const l = luma(c); return c.map((v) => mix(v, l, a)); }; }
    case "tint": {
      const k0 = hexRgb(p.black), k1 = hexRgb(p.white), a = p.amount / 100;
      return (c) => { const l = luma(c); return c.map((v, i) => clamp01(mix(v, mix(k0[i], k1[i], l), a))); };
    }
    case "sepia": {
      const a = p.amount / 100;
      return (c) => {
        const s = [0.393 * c[0] + 0.769 * c[1] + 0.189 * c[2], 0.349 * c[0] + 0.686 * c[1] + 0.168 * c[2], 0.272 * c[0] + 0.534 * c[1] + 0.131 * c[2]];
        return c.map((v, i) => clamp01(mix(v, s[i], a)));
      };
    }
    case "leaveColor": {
      const key = hexRgb(p.color), a = p.amount / 100;
      return (c) => { const k = hueKey(c, key, p.tolerance / 100, p.softness / 100), l = luma(c); return c.map((v) => mix(v, l, a * (1 - k))); };
    }
    case "changeColor": {
      const key = hexRgb(p.color);
      return (c) => {
        const k = hueKey(c, key, p.tolerance / 100, p.softness / 100);
        if (k <= 0) return c;
        const o = hlsAdjust(c, p.hue / 360, p.sat / 100, p.light / 100);
        return c.map((v, i) => clamp01(mix(v, o[i], k)));
      };
    }
    case "posterize": { const L = Math.max(2, Math.round(p.levels)) - 1; return (c) => c.map((v) => Math.round(clamp01(v) * L) / L); }
    case "threshold": { const th = p.level / 255; return (c) => { const v = luma(c) >= th ? 1 : 0; return [v, v, v]; }; }
    case "solarize": { const th = p.threshold / 100; return (c) => c.map((v) => (v > th ? 1 - v : v)); }
    case "invert": { const a = p.amount / 100; return (c) => c.map((v) => mix(v, 1 - v, a)); }
    default: return null;
  }
}

// ---------- picture effects: shared numbers ----------
// The alpha of Crop / Edge Feather at pixel centre (x, y) of a W×H frame; k = H / 1080.
export function cropMaskAt(p, x, y, W, H, k) {
  const L = (p.left / 100) * W, R = W - (p.right / 100) * W, T = (p.top / 100) * H, B = H - (p.bottom / 100) * H;
  const f = (p.feather || 0) * k;
  const ramp = (d) => (f > 0 ? clamp01(d / f) : d >= 0 ? 1 : 0);
  return ramp(x - L) * ramp(R - x) * ramp(y - T) * ramp(B - y);
}
export function cropParams(e) {
  const p = fxParams(e);
  return e.type === "edgeFeather" ? { left: 0, top: 0, right: 0, bottom: 0, feather: p.amount } : p;
}
// Lens distortion: FFmpeg lenscorrection's k1 (the preview uses the same formula).
export const lensK1 = (curvature) => -(curvature / 100) * 0.6;
// Gaussian blur: sigma in pixels of a 1080-line frame.
export const blurSigma = (blur) => blur / 2;
