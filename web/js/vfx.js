// The VFX page: a clip's chain of tool nodes, from the clip's picture (MediaIn) to what the timeline
// gets (MediaOut). It works on the picture before the Color page (as in a pro editor). Shared by the
// preview (web/js/vfxpage.js + fxgl.js) and the export (server/render.js):
//   clip.vfx = [{id, type, on, label, p}]
//   merge: a layer laid over (or under) the picture: text, a colour, a gradient or a picture. The page
//          draws it at the frame's size; the export gets the same drawing as a PNG (cache/vfx/<key>.png)
//   mask:  a shape (ellipse or rectangle, soft edge) that keeps part of the picture; the rest is see-through
//   key:   a chroma key (the maths of FFmpeg's colorkey) with despill
//   fx:    one effect of the Effects list (blur, glow, mosaic ...), p.e = {type, p}
import { FX, fxParams } from "./effects.js";

export const IMG_VERSION = 1;
export const TOOLS = ["text", "background", "picture", "mask", "key", "blur", "glow"];
export const FONTS = ["Inter", "Oswald", "Great Vibes", "Cormorant Garamond", "Georgia", "UKIJ Tuz Qara"];

const rid = () => "x" + Math.random().toString(16).slice(2, 10);
export function newVfx(tool, extra) {
  const id = rid();
  switch (tool) {
    case "text": return { id, type: "merge", on: true, label: "", p: { src: "text", text: "Text", font: "Inter", size: 12, bold: true, color: "#ffffff", shadow: 40, x: 50, y: 50, scale: 100, rot: 0, opacity: 100, under: false } };
    case "background": return { id, type: "merge", on: true, label: "", p: { src: "color", color: "#1d2b45", color2: "#000000", grad: false, angle: 90, opacity: 100, under: true } };
    case "picture": return { id, type: "merge", on: true, label: "", p: { src: "picture", media: extra || "", x: 50, y: 50, scale: 40, rot: 0, opacity: 100, under: false } };
    case "mask": return { id, type: "mask", on: true, label: "", p: { shape: "ellipse", cx: 50, cy: 50, w: 50, h: 70, rot: 0, soft: 4, inv: false } };
    case "key": return { id, type: "key", on: true, label: "", p: { color: "#00b140", sim: 30, blend: 10, despill: true } };
    default: {
      const type = tool === "blur" ? "gaussianBlur" : tool === "glow" ? "glow" : tool;
      return { id, type: "fx", on: true, label: "", p: { e: { type, p: {} } } };
    }
  }
}
// The live nodes of a clip (on, and known).
export const liveVfx = (clip) => (clip?.vfx || []).filter((n) => n.on !== false && (n.type !== "fx" || FX[n.p?.e?.type]) && (n.type !== "merge" || n.p?.src !== "picture" || n.p?.media));
export const hasVfx = (clip) => liveVfx(clip).length > 0;
// Nodes that need a drawn picture (merge and mask).
export const needsImage = (n) => n.type === "merge" || n.type === "mask";

// The name shown on a node.
export function vfxName(n, t) {
  if (n.label) return n.label;
  if (n.type === "merge") return t(n.p.src === "text" ? "vt_text" : n.p.src === "picture" ? "vt_picture" : "vt_background");
  if (n.type === "fx") return FX[n.p?.e?.type] ? t("fx_" + n.p.e.type) : "?";
  return t("vt_" + n.type);
}
export const vfxTool = (n) => (n.type === "merge" ? (n.p.src === "text" ? "text" : n.p.src === "picture" ? "picture" : "background") : n.type === "fx" ? n.p?.e?.type : n.type);

// A key that names a node's drawn picture at W×H (the page and the server compute the same).
export function vfxImageKey(n, W, H, mediaKey = "") {
  const s = JSON.stringify([IMG_VERSION, n.type, n.p, W, H, mediaKey]);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822519); }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

const hex = (c) => { const m = /^#?([0-9a-f]{6})$/i.exec(c || ""); return m ? m[1] : "00b140"; };
export const rgbOf = (c) => { const v = parseInt(hex(c), 16); return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]; };
// The key colour's kind of spill: green or blue (whichever is stronger in it).
export const spillType = (c) => { const [, g, b] = rgbOf(c); return b > g ? "blue" : "green"; };

// ---------- drawing (the page: the preview and the PNGs for the export) ----------
// getImage(mediaId) gives a loaded picture or null (then the caller draws again later).
// Returns false when something it needs is not loaded yet.
export function drawVfxImage(ctx, n, W, H, getImage) {
  const p = n.p || {};
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  let ok = true;
  if (n.type === "mask") {
    const inv = !!p.inv;
    ctx.fillStyle = inv ? "#fff" : "#000"; ctx.fillRect(0, 0, W, H);
    const soft = Math.max(0, (p.soft || 0) * H / 100);
    if (soft > 0.3) ctx.filter = `blur(${soft.toFixed(2)}px)`;
    ctx.fillStyle = inv ? "#000" : "#fff";
    ctx.translate((p.cx / 100) * W, (p.cy / 100) * H);
    ctx.rotate(((p.rot || 0) * Math.PI) / 180);
    const w = (p.w / 100) * W, hh = (p.h / 100) * H;
    ctx.beginPath();
    if (p.shape === "rect") ctx.rect(-w / 2, -hh / 2, w, hh);
    else ctx.ellipse(0, 0, Math.max(0.5, w / 2), Math.max(0.5, hh / 2), 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (p.src === "color") {
    if (p.grad) {
      const a = ((p.angle || 0) * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a);
      const L = (Math.abs(dx) * W + Math.abs(dy) * H) / 2;
      const g = ctx.createLinearGradient(W / 2 - dx * L, H / 2 - dy * L, W / 2 + dx * L, H / 2 + dy * L);
      g.addColorStop(0, p.color); g.addColorStop(1, p.color2 || "#000000");
      ctx.fillStyle = g;
    } else ctx.fillStyle = p.color || "#000000";
    ctx.fillRect(0, 0, W, H);
  } else if (p.src === "text") {
    const px = (p.size / 100) * H;
    ctx.translate((p.x / 100) * W, (p.y / 100) * H);
    ctx.rotate(((p.rot || 0) * Math.PI) / 180);
    ctx.scale((p.scale || 100) / 100, (p.scale || 100) / 100);
    ctx.font = `${p.bold ? "700 " : ""}${px.toFixed(2)}px "${p.font || "Inter"}", sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = p.color || "#ffffff";
    if (p.shadow > 0) { ctx.shadowColor = `rgba(0,0,0,${(p.shadow / 100).toFixed(3)})`; ctx.shadowBlur = px * 0.12; ctx.shadowOffsetY = px * 0.04; }
    const lines = String(p.text ?? "").split("\n");
    lines.forEach((ln, i) => ctx.fillText(ln, 0, (i - (lines.length - 1) / 2) * px * 1.2));
  } else if (p.src === "picture") {
    const im = getImage?.(p.media);
    if (!im) ok = false;
    else {
      const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
      const w = ((p.scale || 100) / 100) * W, hh = (w * ih) / Math.max(1, iw);
      ctx.translate((p.x / 100) * W, (p.y / 100) * H);
      ctx.rotate(((p.rot || 0) * Math.PI) / 180);
      ctx.drawImage(im, -w / 2, -hh / 2, w, hh);
    }
  }
  ctx.restore();
  return ok;
}

// ---------- preview passes (fxgl.js) ----------
// img: the GL texture of the node's drawing (merge, mask). Returns the passes of one node.
export function vfxPasses(n, img) {
  const p = n.p || {};
  if (n.type === "merge") return img ? [{ pass: { eff: 18, img, p0: [p.under ? 1 : 0, (p.opacity ?? 100) / 100, 0, 0] } }] : [];
  if (n.type === "mask") return img ? [{ pass: { eff: 19, img, p0: [0, 0, 0, 0] } }] : [];
  if (n.type === "key") {
    const [r, g, b] = rgbOf(p.color);
    return [{ pass: { eff: 17, p0: [r, g, b, Math.max(0.00001, (p.sim ?? 30) / 100)], p1: [(p.blend ?? 0) / 100, p.despill ? (spillType(p.color) === "blue" ? 2 : 1) : 0, 0.5, 0] } }];
  }
  if (n.type === "fx") return [{ ...n.p.e, on: true }];   // an effect: fxgl runs its own passes
  return [];
}

// ---------- export (server/render.js) ----------
// The filters of a clip's VFX nodes, appended to its open chain (yuva444p10le). img(n) gives the path
// of a node's PNG (relative to the project folder) or null; fxGraph runs Effects list effects.
export function vfxGraph(clip, { N, fps, D, args, out, inputCount, img, fxGraph }) {
  let g = "";
  liveVfx(clip).forEach((n, k) => {
    const p = n.p || {}, L = `${out}x${k}`;
    if (n.type === "merge" || n.type === "mask") {
      const file = img(n);
      if (!file) return;
      const mi = inputCount(args);
      args.push("-loop", "1", "-framerate", String(fps), "-t", (D + 0.5).toFixed(4), "-i", file);
      const pic = `[${mi}:v]trim=end_frame=${N},setpts=PTS-STARTPTS`;
      if (n.type === "merge") {
        const op = Math.max(0, Math.min(100, p.opacity ?? 100)) / 100;
        g += `,format=rgba[${L}a];${pic},format=rgba${op < 1 ? `,colorchannelmixer=aa=${op.toFixed(4)}` : ""}[${L}f];` +
          (p.under ? `[${L}f][${L}a]` : `[${L}a][${L}f]`) + `overlay=format=rgb:eof_action=repeat:shortest=0,format=yuva444p10le`;
      } else {
        g += `,format=yuva444p10le,split[${L}a][${L}b];[${L}b]alphaextract,format=gray10le[${L}k];${pic},format=gray10le[${L}m];` +
          `[${L}k][${L}m]blend=all_mode=multiply[${L}n];[${L}a][${L}n]alphamerge,format=yuva444p10le`;
      }
    } else if (n.type === "key") {
      const sim = Math.max(0.00001, Math.min(1, (p.sim ?? 30) / 100)), bl = Math.max(0, Math.min(1, (p.blend ?? 0) / 100));
      const sp = spillType(p.color);
      g += `,format=rgba,colorkey=color=0x${hex(p.color)}:similarity=${sim.toFixed(5)}:blend=${bl.toFixed(5)}` +
        (p.despill ? `,despill=type=${sp}:mix=0.5:expand=0:red=0:green=${sp === "green" ? -1 : 0}:blue=${sp === "blue" ? -1 : 0}:brightness=0:alpha=0` : "") + ",format=yuva444p10le";
    } else if (n.type === "fx") {
      const fg = fxGraph([{ ...n.p.e, on: true }], `${L}e`);
      if (fg) g += fg;
    }
  });
  return g;
}
export { fxParams };
