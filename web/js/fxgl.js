// Picture effects for the live preview (effects.js lists them): each effect is one or more WebGL passes
// over the clip's frame (straight RGBA, image space with y going down like FFmpeg's pixels). The export
// runs the same effects with FFmpeg filters (server/fxrender.js); the numbers here follow those filters:
// gblur (gaussian), dblur (exponential smear), pixelize, lenscorrection, rgbashift, noise, sobel,
// convolution (emboss). Sizes come in pixels of this frame (already scaled from 1080 lines).
import { FX, fxParams, cropParams, lensK1, blurSigma } from "./effects.js";

const VS = `#version 300 es
in vec2 pos; out vec2 vt;
void main() { vt = pos * 0.5 + 0.5; gl_Position = vec4(pos, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
in vec2 vt; out vec4 color;
uniform sampler2D uSrc, uOrig;
uniform int uEff; uniform vec4 uP0, uP1; uniform vec2 uRes; uniform float uSeed;

vec4 S(sampler2D t, vec2 p) { return texture(t, vec2(p.x, 1.0 - p.y)); }        // image space
vec4 pm(vec4 c) { return vec4(c.rgb * c.a, c.a); }
vec4 unpm(vec4 c) { return c.a > 1e-4 ? vec4(clamp(c.rgb / c.a, 0.0, 1.0), c.a) : vec4(0.0); }
float rnd(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float inBox(vec2 s) { return step(0.0, s.x) * step(s.x, 1.0) * step(0.0, s.y) * step(s.y, 1.0); }

// one direction of a gaussian blur (premultiplied); bright > -0.5: glow bright pass on every tap
vec4 gauss(sampler2D t, vec2 p, vec2 d, float sigma, float bright) {
  vec2 px = 1.0 / uRes;
  if (sigma < 0.3) { vec4 c = pm(S(t, p)); if (bright > -0.5) c = vec4(max(c.rgb - bright, 0.0) / max(0.001, 1.0 - bright), 1.0); return c; }
  float stp = max(1.0, sigma * 3.0 / 24.0);
  vec4 acc = vec4(0.0); float ws = 0.0;
  for (int i = -24; i <= 24; i++) {
    float x = float(i) * stp, w = exp(-x * x / (2.0 * sigma * sigma));
    vec4 c = pm(S(t, p + d * x * px));
    if (bright > -0.5) c = vec4(max(c.rgb - bright, 0.0) / max(0.001, 1.0 - bright), 1.0);
    acc += c * w; ws += w;
  }
  return acc / ws;
}

void main() {
  vec2 p = vec2(vt.x, 1.0 - vt.y), px = 1.0 / uRes, X = p * uRes;
  vec4 o = S(uSrc, p);
  if (uEff == 1) { o = unpm(gauss(uSrc, p, uP0.xy, uP0.z, -1.0)); }
  else if (uEff == 2) { o = vec4(gauss(uSrc, p, uP0.xy, uP0.z, uP0.w).rgb, 1.0); }          // glow: bright + one way
  else if (uEff == 3) {                                                                      // glow: the other way (rgb)
    if (uP0.z < 0.3) o = vec4(S(uSrc, p).rgb, 1.0);
    else {
      float stp = max(1.0, uP0.z * 3.0 / 24.0); vec3 acc = vec3(0.0); float ws = 0.0;
      for (int i = -24; i <= 24; i++) { float x = float(i) * stp, w = exp(-x * x / (2.0 * uP0.z * uP0.z)); acc += S(uSrc, p + uP0.xy * x * px).rgb * w; ws += w; }
      o = vec4(acc / ws, 1.0);
    }
  }
  else if (uEff == 4) { vec4 b = S(uOrig, p); vec3 g = clamp(S(uSrc, p).rgb * uP0.x, 0.0, 1.0); o = vec4(1.0 - (1.0 - b.rgb) * (1.0 - g), b.a); }
  else if (uEff == 5) {                                                                      // directional blur
    float R = max(0.01, uP0.z);
    if (R < 0.3) o = S(uSrc, p);
    else {
      float stp = max(1.0, R * 5.0 / 32.0); vec4 acc = vec4(0.0); float ws = 0.0;
      for (int i = -32; i <= 32; i++) { float x = float(i) * stp, w = exp(-abs(x) / R); acc += pm(S(uSrc, p + uP0.xy * x * px)) * w; ws += w; }
      o = unpm(acc / ws);
    }
  }
  else if (uEff == 6) {                                                                      // mosaic (block average)
    vec2 bs = max(vec2(1.0), uP0.xy), b0 = floor(X / bs) * bs, b1 = min(b0 + bs, uRes);
    vec4 acc = vec4(0.0);
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) acc += S(uSrc, (b0 + (vec2(float(i), float(j)) + 0.5) / 4.0 * (b1 - b0)) * px);
    o = acc / 16.0;
  }
  else if (uEff == 7) {                                                                      // mirror
    int side = int(uP0.x + 0.5); float P = uP0.y; vec2 q = p;
    if (side == 0 && p.x >= P && 2.0 * P - p.x >= 0.0) q.x = 2.0 * P - p.x;
    if (side == 1 && p.x < P && 2.0 * P - p.x <= 1.0) q.x = 2.0 * P - p.x;
    if (side == 2 && p.y >= P && 2.0 * P - p.y >= 0.0) q.y = 2.0 * P - p.y;
    if (side == 3 && p.y < P && 2.0 * P - p.y <= 1.0) q.y = 2.0 * P - p.y;
    o = S(uSrc, q);
  }
  else if (uEff == 8) { o = S(uSrc, vec2(uP0.x > 0.5 ? 1.0 - p.x : p.x, uP0.y > 0.5 ? 1.0 - p.y : p.y)); }
  else if (uEff == 9) {                                                                      // crop / edge feather
    float f = uP1.x;
    vec4 d = vec4(X.x - uP0.x, X.y - uP0.y, uP0.z - X.x, uP0.w - X.y);
    vec4 r = f > 0.0 ? clamp(d / f, 0.0, 1.0) : step(0.0, d);
    o.a *= r.x * r.y * r.z * r.w;
  }
  else if (uEff == 10) {                                                                     // lens distortion
    vec2 d = X - 0.5 * uRes;
    float r2 = dot(d, d) * 4.0 / dot(uRes, uRes);
    vec2 s = (0.5 * uRes + d * (1.0 + uP0.x * r2)) * px;
    o = inBox(s) > 0.5 ? S(uSrc, s) : vec4(0.0);
  }
  else if (uEff == 11) { o.r = S(uSrc, p + vec2(uP0.x, 0.0) * px).r; o.b = S(uSrc, p - vec2(uP0.x, 0.0) * px).b; }
  else if (uEff == 12) { float nz = (rnd(floor(X) + uSeed) - 0.5) * uP0.x; o.rgb = clamp(o.rgb + nz, 0.0, 1.0); }
  else if (uEff == 13) {                                                                     // find edges (sobel)
    vec3 a = S(uSrc, p + vec2(-1, -1) * px).rgb, b = S(uSrc, p + vec2(0, -1) * px).rgb, c = S(uSrc, p + vec2(1, -1) * px).rgb;
    vec3 d = S(uSrc, p + vec2(-1, 0) * px).rgb, f = S(uSrc, p + vec2(1, 0) * px).rgb;
    vec3 g = S(uSrc, p + vec2(-1, 1) * px).rgb, h = S(uSrc, p + vec2(0, 1) * px).rgb, i = S(uSrc, p + vec2(1, 1) * px).rgb;
    vec3 gx = -a - 2.0 * d - g + c + 2.0 * f + i, gy = -a - 2.0 * b - c + g + 2.0 * h + i;
    vec3 e = clamp(sqrt(gx * gx + gy * gy), 0.0, 1.0);
    o.rgb = uP0.x > 0.5 ? 1.0 - e : e;
  }
  else if (uEff == 14) {                                                                     // emboss
    vec3 s = -2.0 * S(uSrc, p + vec2(-1, -1) * px).rgb - S(uSrc, p + vec2(0, -1) * px).rgb
           - S(uSrc, p + vec2(-1, 0) * px).rgb + S(uSrc, p).rgb + S(uSrc, p + vec2(1, 0) * px).rgb
           + S(uSrc, p + vec2(0, 1) * px).rgb + 2.0 * S(uSrc, p + vec2(1, 1) * px).rgb;
    o.rgb = clamp(s, 0.0, 1.0);
  }
  color = o;
}`;

// The passes of one effect: [{eff, p0, p1, orig}] (orig: also reads the effect's input).
// k = frame height / 1080 (pixel sizes), W, H the frame in pixels.
export function passesOf(e, W, H, k) {
  const p = fxParams(e);
  switch (e.type) {
    case "gaussianBlur": {
      const s = blurSigma(p.blur) * k, out = [];
      if (p.dir !== "vertical") out.push({ eff: 1, p0: [1, 0, s, 0] });
      if (p.dir !== "horizontal") out.push({ eff: 1, p0: [0, 1, s, 0] });
      return out;
    }
    case "directionalBlur": { const a = (p.angle * Math.PI) / 180; return [{ eff: 5, p0: [Math.cos(a), Math.sin(a), p.length * k, 0] }]; }
    case "glow": {
      const s = blurSigma(p.radius) * k, th = p.threshold / 100;
      return [{ eff: 2, p0: [1, 0, s, th] }, { eff: 3, p0: [0, 1, s, 0] }, { eff: 4, p0: [p.intensity / 100, 0, 0, 0], orig: true }];
    }
    case "mosaic": return [{ eff: 6, p0: [W / Math.max(1, p.hBlocks), H / Math.max(1, p.vBlocks), 0, 0] }];
    case "mirror": return [{ eff: 7, p0: [["left", "right", "top", "bottom"].indexOf(p.side), p.position / 100, 0, 0] }];
    case "flip": return [{ eff: 8, p0: [p.dir !== "vertical" ? 1 : 0, p.dir !== "horizontal" ? 1 : 0, 0, 0] }];
    case "crop": case "edgeFeather": {
      const c = cropParams(e);
      return [{ eff: 9, p0: [(c.left / 100) * W, (c.top / 100) * H, W - (c.right / 100) * W, H - (c.bottom / 100) * H], p1: [(c.feather || 0) * k, 0, 0, 0] }];
    }
    case "lensDistortion": return [{ eff: 10, p0: [lensK1(p.curvature), 0, 0, 0] }];
    case "rgbSplit": return [{ eff: 11, p0: [p.shift * k, 0, 0, 0] }];
    case "noise": return [{ eff: 12, p0: [p.amount / 255, 0, 0, 0] }];
    case "findEdges": return [{ eff: 13, p0: [p.invert ? 1 : 0, 0, 0, 0] }];
    case "emboss": return [{ eff: 14, p0: [0, 0, 0, 0] }];
    default: return [];
  }
}

export class FxGL {
  constructor(gl) {
    this.gl = gl;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(prog, 0, "pos");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    this.prog = prog;
    this.u = {};
    for (const n of ["uSrc", "uOrig", "uEff", "uP0", "uP1", "uRes", "uSeed"]) this.u[n] = gl.getUniformLocation(prog, n);
    this.fbs = new Map();
  }

  // A frame buffer by name (RGBA, W×H).
  fb(name, W, H) {
    const gl = this.gl;
    let f = this.fbs.get(name);
    if (!f) {
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, tex);
      for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
      f = { tex, fb: gl.createFramebuffer(), w: 0, h: 0 };
      this.fbs.set(name, f);
    }
    if (f.w !== W || f.h !== H) {
      gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, f.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, f.tex, 0);
      f.w = W; f.h = H;
    }
    return f;
  }

  // Runs the effects over frame buffer `input` (already holding the clip's frame) and returns the frame
  // buffer with the result (`out` when there was at least one pass, else `input`).
  run(input, list, W, H, k, out) {
    const gl = this.gl;
    const passes = [];
    for (const e of list) { const ps = passesOf(e, W, H, k); ps.forEach((q, i) => passes.push({ ...q, first: i === 0 })); }
    if (!passes.length) return input;
    gl.useProgram(this.prog);
    gl.viewport(0, 0, W, H);
    gl.uniform2f(this.u.uRes, W, H);
    gl.uniform1f(this.u.uSeed, Math.floor(performance.now() / 40) % 997);
    gl.uniform1i(this.u.uSrc, 6); gl.uniform1i(this.u.uOrig, 7);
    let src = input, effIn = input;
    passes.forEach((q, i) => {
      if (q.first) effIn = src;
      // never draw into what this pass reads
      const dst = i === passes.length - 1 ? this.fb(out, W, H)
        : [0, 1, 2].map((j) => this.fb("fxtmp" + j, W, H)).find((f) => f !== src && f !== effIn);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
      gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, effIn.tex);
      gl.uniform1i(this.u.uEff, q.eff);
      gl.uniform4f(this.u.uP0, ...(q.p0 || [0, 0, 0, 0]));
      gl.uniform4f(this.u.uP1, ...(q.p1 || [0, 0, 0, 0]));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      src = dst;
    });
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, null);
    return src;
  }
}
export { FX };
