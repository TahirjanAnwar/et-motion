// Shape clips (overlay clips of type "shape"): rectangles, ellipses, polygons and pen paths, drawn
// by the page on the picture (the monitor and the export pictures). clip.sh holds the look; place,
// size and turn can have keyframes (shx, shy, shw, shh, shr in keyframes.js).
//   cx, cy  centre, % of the picture          w, h  size, % of the picture's width / height
//   rot     turn in degrees                    pts   pen points [[u, v]] in the box (-0.5 … 0.5)
import { OVERLAY_DRAW } from "./fx.js";
import { valueAt } from "./keyframes.js";

export const SHAPE_KINDS = ["rect", "ellipse", "polygon", "path"];
export const SH_DEFAULT = {
  kind: "rect", cx: 50, cy: 50, w: 30, h: 30, rot: 0, pts: null, closed: true,
  fillOn: true, fill: "#ffffff", grad: false, fill2: "#2f6bdf", gradAngle: 90,
  strokeOn: false, stroke: "#000000", strokeW: 6,
  radius: 0, sides: 6,
  shadow: false, shColor: "#000000", shOpacity: 60, shBlur: 24, shDist: 10, shAngle: 135,
};
export const shOf = (c) => ({ ...SH_DEFAULT, ...(c?.sh || {}) });

// place and size of a shape at timeline time tl, in picture pixels
export function shapeBox(c, tl, W, H) {
  return {
    x: (valueAt(c, "shx", tl) / 100) * W, y: (valueAt(c, "shy", tl) / 100) * H,
    w: Math.max(0.5, (valueAt(c, "shw", tl) / 100) * W), h: Math.max(0.5, (valueAt(c, "shh", tl) / 100) * H),
    rot: valueAt(c, "shr", tl),
  };
}

// The outline around the box centre (0, 0); k = picture height / 1080 (corner radius is in 1080p pixels).
export function shapePath(s, w, h, k = 1) {
  const p = new Path2D();
  if (s.kind === "ellipse") p.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (s.kind === "polygon") {
    const n = Math.max(3, Math.min(64, Math.round(s.sides || 6)));
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
      const x = Math.cos(a) * w / 2, y = Math.sin(a) * h / 2;
      if (i) p.lineTo(x, y); else p.moveTo(x, y);
    }
    p.closePath();
  } else if (s.kind === "path" && s.pts?.length) {
    s.pts.forEach(([u, v], i) => { if (i) p.lineTo(u * w, v * h); else p.moveTo(u * w, v * h); });
    if (s.closed !== false) p.closePath();
  } else {
    const r = Math.max(0, Math.min((s.radius || 0) * k, w / 2, h / 2));
    if (r > 0 && p.roundRect) p.roundRect(-w / 2, -h / 2, w, h, r);
    else p.rect(-w / 2, -h / 2, w, h);
  }
  return p;
}

const rgba = (hex, a) => {
  const n = parseInt(String(hex || "#000000").slice(1), 16) || 0;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

export function drawShape(ctx, W, H, c, lt) {
  const s = shOf(c), tl = c.start + lt;
  const b = shapeBox(c, tl, W, H);
  const alpha = Math.max(0, Math.min(1, valueAt(c, "opacity", tl) / 100));
  if (alpha <= 0) return;
  const k = H / 1080;
  const path = shapePath(s, b.w, b.h, k);
  const filled = s.fillOn && (s.kind !== "path" || s.closed !== false);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(b.x, b.y);
  ctx.rotate((b.rot * Math.PI) / 180);
  if (s.shadow) {
    // canvas shadows are not turned with the drawing: the angle is on the picture, whatever the turn
    const ga = ((s.shAngle ?? 135) * Math.PI) / 180, d = (s.shDist || 0) * k;
    ctx.shadowColor = rgba(s.shColor, (s.shOpacity ?? 60) / 100);
    ctx.shadowBlur = (s.shBlur || 0) * k;
    ctx.shadowOffsetX = Math.cos(ga) * d; ctx.shadowOffsetY = Math.sin(ga) * d;
  }
  if (filled) {
    if (s.grad) {
      const ga = ((s.gradAngle ?? 90) * Math.PI) / 180, r = Math.hypot(b.w, b.h) / 2;
      const g = ctx.createLinearGradient(-Math.cos(ga) * r, -Math.sin(ga) * r, Math.cos(ga) * r, Math.sin(ga) * r);
      g.addColorStop(0, s.fill); g.addColorStop(1, s.fill2);
      ctx.fillStyle = g;
    } else ctx.fillStyle = s.fill;
    ctx.fill(path);
    ctx.shadowColor = "transparent";
  }
  if (s.strokeOn && s.strokeW > 0) {
    ctx.strokeStyle = s.stroke;
    ctx.lineWidth = s.strokeW * k;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.stroke(path);
  }
  ctx.restore();
}
OVERLAY_DRAW.shape = drawShape;

// A small picture of a shape for menus and lists.
export function shapeLabel(c, t) {
  const s = shOf(c);
  return t("shk_" + s.kind);
}
