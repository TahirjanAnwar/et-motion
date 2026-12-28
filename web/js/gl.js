// WebGL2 picture renderer for the live preview.
// Pass 1 draws V1: each clip fills (or fits) the frame and gets its push-in, sharpen, baked colour grade
// (3D LUT from grade.js), vignette, Motion and Opacity; during a transition two clips are mixed the
// way the export's xfade does. Then each clip on the upper video tracks is drawn over it, bottom to
// top, with its own Motion, Opacity (and the picture's transparency) and blend mode (blend.js).
// A clip with picture effects (blur, mosaic ...) is first drawn into its own frame buffer without
// Motion, the effects run over it (fxgl.js), and the result is then drawn like a picture.
// Transitions work on premultiplied colour, so a clip can also fade from or to nothing (one side
// empty): over black on V1, over what is below on the upper tracks.
// Remove Object, Replace Sky and Cinematic Light change the clip's own pixels first, in one pass of
// their own (aigl.js) when the sky or the light is on; then the clip's picture is that pass's result.
// The same maths is used by the export (server/render.js) so both look the same.
import { sharpenAmount } from "./grade.js";
import { blendIndex } from "./blend.js";
import { FxGL } from "./fxgl.js";
import { AiPrep } from "./aigl.js";
import { startProgram } from "./glprog.js";

const VS = `#version 300 es
in vec2 pos; out vec2 uv;
void main() { uv = vec2(pos.x, -pos.y) * 0.5 + 0.5; gl_Position = vec4(pos, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 uv; out vec4 color;
uniform float aspect, tProg; uniform int tType, nLayers, uMode, uBlend, uSlot, emptyA, emptyB; uniform vec2 res;
uniform sampler2D texA, texB, texBase; uniform sampler3D lutA, lutB;
uniform vec4 coverA, coverB;      // xy = picture scale (fill or fit), z = push zoom, w = lut on
uniform vec4 motA, motB;          // x, y (in frame heights), scale, rotation (radians)
uniform vec4 mo2A, mo2B;          // scale width / scale (1 = uniform), anchor point x, y (frame heights)
uniform vec4 cropA, cropB;        // crop left, top, right, bottom (parts of the picture)
uniform vec4 fxA, fxB;            // sharpen, opacity, lut size, 1 = the picture is a frame buffer (upside down)
uniform vec4 vigA, vigB;          // amount, mid, roundness, feather (as in grade.js)
uniform vec2 texelA, texelB;
uniform vec4 stabA, stabB;        // Stabilize: shift x, y (frame heights), zoom (0 = off), turn (radians)
uniform vec4 mbA, mbB;            // motion blur: change of Motion across the shutter (like mot)
uniform int mbNA, mbNB;           // motion blur samples (1 = off)
uniform sampler2D mtA, mtB, ptA, ptB;
uniform vec4 mtpA, mtpB;          // Remove Background: on, lo, hi, invert (the matte's levels)
uniform vec4 prA, prB;            // Remove Object: where its picture goes (x, y, w, h as parts; w = 0: none)
uniform sampler2D mkA, mkB;       // Opacity masks (masks.js), in the clip's own frame
uniform vec4 mkpA, mkpB;          // x = 1: the mask is on

float rnd(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

float vignette(vec4 v, vec2 p) {
  if (v.x == 0.0) return 0.0;
  float r = v.z / 100.0;
  float sx = r >= 0.0 ? mix(1.0, aspect, r) : 1.0;
  float dx = (p.x - 0.5) * 2.0 * sx, dy = (p.y - 0.5) * 2.0;
  float pw = 2.0 + max(0.0, -r) * 6.0;
  float d = pow(pow(abs(dx), pw) + pow(abs(dy), pw), 1.0 / pw) / pow(pow(sx, pw) + 1.0, 1.0 / pw);
  float mid = 0.25 + (v.y / 100.0) * 0.7, fea = 0.05 + (v.w / 100.0) * 0.9;
  float t = clamp((d - (mid - fea / 2.0)) / fea, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t) * min(1.0, abs(v.x) / 5.0);
}

float inBox(vec2 s) { return step(0.0, s.x) * step(s.x, 1.0) * step(0.0, s.y) * step(s.y, 1.0); }

// One clip at frame point p (0..1): its colour and its cover (picture × transparency × opacity).
// Colour effects and the vignette happen in the clip's own frame, before Motion (like other editors).
vec4 layer(sampler2D tex, sampler3D lut, vec4 cover, vec4 mot, vec4 mo2, vec4 crop, vec4 fx, vec4 vig, vec2 texel, vec4 stab,
           sampler2D mt, vec4 mtp, sampler2D pt, vec4 pr, sampler2D mk, vec4 mkp, vec2 p) {
  // Motion: the frame point p back to the clip: position, rotation, scale (width and height), anchor
  vec2 q = vec2((p.x - 0.5) * aspect, p.y - 0.5) - mot.xy;
  float c = cos(-mot.w), s = sin(-mot.w);
  q = vec2(c * q.x - s * q.y, s * q.x + c * q.y) / vec2(max(0.001, mot.z * mo2.x), max(0.001, mot.z)) + mo2.yz;
  vec2 fp = 0.5 + vec2(q.x / aspect, q.y);              // the point in the clip's own frame
  vec2 sp = fp;                                         // Stabilize: back through z·(R·v + d)
  if (stab.z > 0.0) {
    vec2 u = q / stab.z - stab.xy;
    float sc = cos(-stab.w), ss = sin(-stab.w);
    u = vec2(sc * u.x - ss * u.y, ss * u.x + sc * u.y);
    sp = 0.5 + vec2(u.x / aspect, u.y);
  }
  vec2 st = 0.5 + (sp - 0.5) * cover.xy / cover.z;
  float inside = inBox(st) * inBox(fp)
    * step(crop.x, fp.x) * step(fp.x, 1.0 - crop.z) * step(crop.y, fp.y) * step(fp.y, 1.0 - crop.w);
  vec2 tc = fx.w > 0.5 ? vec2(st.x, 1.0 - st.y) : st;
  vec4 tx = textureLod(tex, tc, 0.0);
  vec3 col = tx.rgb;
  if (fx.x > 0.0) {
    vec3 n = textureLod(tex, tc + vec2(texel.x, 0.0), 0.0).rgb + textureLod(tex, tc - vec2(texel.x, 0.0), 0.0).rgb
           + textureLod(tex, tc + vec2(0.0, texel.y), 0.0).rgb + textureLod(tex, tc - vec2(0.0, texel.y), 0.0).rgb;
    col = clamp(col + fx.x * (col - n * 0.25), 0.0, 1.0);
  }
  if (pr.z > 0.0) {                                     // Remove Object: its picture over the source
    vec2 pq = (st - pr.xy) / pr.zw;
    if (pq.x >= 0.0 && pq.y >= 0.0 && pq.x <= 1.0 && pq.y <= 1.0) { vec4 pc = textureLod(pt, pq, 0.0); col = mix(col, pc.rgb, pc.a); }
  }
  float al = tx.a;
  if (mtp.x > 0.0) {                                    // Remove Background: the matte as alpha
    float m = clamp((textureLod(mt, st, 0.0).r - mtp.y) / max(0.001, mtp.z - mtp.y), 0.0, 1.0);
    al *= mtp.w > 0.5 ? 1.0 - m : m;
  }
  if (mkp.x > 0.5) al *= textureLod(mk, fp, 0.0).r;             // Opacity masks: before Motion, so they move with the clip
  if (cover.w > 0.5) col = textureLod(lut, (col * (fx.z - 1.0) + 0.5) / fx.z, 0.0).rgb;
  float k = vignette(vig, fp);
  col = vig.x < 0.0 ? col * (1.0 - k) : col + (1.0 - col) * k;
  return vec4(col, inside * al * fx.y);
}

// Premultiplied colour of slot A or B at p (nothing when the slot is empty); with motion blur, the
// average of the clip drawn at several moments of the shutter. raw: the last sample, straight colour.
// IMPORTANT: main() calls each of these ONCE. The graphics driver copies a function into every place
// that calls it: with a call per transition type it had ~50 copies to build (the page froze for a
// minute or more when it opened) and much more to run for every pixel.
vec4 A(vec2 p, out vec4 raw) {
  vec4 acc = vec4(0.0); raw = vec4(0.0);
  int n = max(1, mbNA);
  for (int i = 0; i < n; i++) {
    float u = n > 1 ? (float(i) + 0.5) / float(n) - 0.5 : 0.0;
    raw = layer(texA, lutA, coverA, motA + mbA * u, mo2A, cropA, fxA, vigA, texelA, stabA, mtA, mtpA, ptA, prA, mkA, mkpA, p);
    acc += vec4(raw.rgb * raw.a, raw.a);
  }
  return acc / float(n);
}
vec4 B(vec2 p, out vec4 raw) {
  vec4 acc = vec4(0.0); raw = vec4(0.0);
  int n = max(1, mbNB);
  for (int i = 0; i < n; i++) {
    float u = n > 1 ? (float(i) + 0.5) / float(n) - 0.5 : 0.0;
    raw = layer(texB, lutB, coverB, motB + mbB * u, mo2B, cropB, fxB, vigB, texelB, stabB, mtB, mtpB, ptB, prB, mkB, mkpB, p);
    acc += vec4(raw.rgb * raw.a, raw.a);
  }
  return acc / float(n);
}
vec3 gray(vec3 c) { return vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))); }
vec4 gray4(vec4 c) { return vec4(gray(c.rgb), c.a); }

// ---- blend modes (same maths as blend.js / the export) ----
float sep(int m, float a, float b) {
  if (m == 2) return min(a, b);
  if (m == 3) return a * b;
  if (m == 4) return b >= 1.0 ? 1.0 : a <= 0.0 ? 0.0 : max(0.0, 1.0 - (1.0 - b) / a);
  if (m == 5) return max(0.0, a + b - 1.0);
  if (m == 7) return max(a, b);
  if (m == 8) return 1.0 - (1.0 - a) * (1.0 - b);
  if (m == 9) return b <= 0.0 ? 0.0 : a >= 1.0 ? 1.0 : min(1.0, b / (1.0 - a));
  if (m == 10) return min(1.0, a + b);
  if (m == 12) return b < 0.5 ? 2.0 * a * b : 1.0 - 2.0 * (1.0 - a) * (1.0 - b);
  if (m == 13) return a <= 0.5 ? b - (1.0 - 2.0 * a) * b * (1.0 - b) : b + (2.0 * a - 1.0) * ((b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b)) - b);
  if (m == 14) return a < 0.5 ? 2.0 * a * b : 1.0 - 2.0 * (1.0 - a) * (1.0 - b);
  if (m == 15) return a <= 0.5 ? (b >= 1.0 ? 1.0 : a <= 0.0 ? 0.0 : max(0.0, 1.0 - (1.0 - b) / (2.0 * a)))
                               : (b <= 0.0 ? 0.0 : a >= 1.0 ? 1.0 : min(1.0, b / (2.0 * (1.0 - a))));
  if (m == 16) return clamp(b + 2.0 * a - 1.0, 0.0, 1.0);
  if (m == 17) return a < 0.5 ? min(b, 2.0 * a) : max(b, 2.0 * a - 1.0);
  if (m == 18) return a + b >= 1.0 ? 1.0 : 0.0;
  if (m == 19) return abs(a - b);
  if (m == 20) return a + b - 2.0 * a * b;
  if (m == 21) return max(0.0, b - a);
  if (m == 22) return a <= 0.0 ? (b <= 0.0 ? 0.0 : 1.0) : min(1.0, b / a);
  return a;
}
vec3 toYcc(vec3 c) { float y = dot(c, vec3(0.2126, 0.7152, 0.0722)); return vec3(y, (c.b - y) / 1.8556, (c.r - y) / 1.5748); }
vec3 toRgb(vec3 y) { return clamp(vec3(y.x + 1.5748 * y.z, y.x - 0.1873 * y.y - 0.4681 * y.z, y.x + 1.8556 * y.y), 0.0, 1.0); }
vec2 hueDir(vec2 c) { float l = length(c); return l < 0.002 ? vec2(0.0) : c / l; }
vec3 blendColor(int m, vec3 a, vec3 b) {
  if (m <= 1) return a;
  if (m == 6 || m == 11) { float ya = toYcc(a).x, yb = toYcc(b).x; return (m == 6 ? ya < yb : ya > yb) ? a : b; }
  if (m >= 23) {
    vec3 ca = toYcc(a), cb = toYcc(b);
    if (m == 23) return toRgb(vec3(cb.x, hueDir(ca.yz) * length(cb.yz)));    // hue
    if (m == 24) return toRgb(vec3(cb.x, hueDir(cb.yz) * length(ca.yz)));    // saturation
    if (m == 25) return toRgb(vec3(cb.x, ca.yz));                            // colour
    return toRgb(vec3(ca.x, cb.yz));                                         // luminosity
  }
  return vec3(sep(m, a.r, b.r), sep(m, a.g, b.g), sep(m, a.b, b.b));
}

// The transition between A and B at frame point p, in two steps around drawing the two clips:
// where each clip is looked at (pa, pb) and whether it is needed there (needA, needB) ...
void transPlan(vec2 p, float t, out vec2 pa, out vec2 pb, out bool needA, out bool needB) {
  pa = p; pb = p; needA = true; needB = true;
  vec2 ac = vec2((p.x - 0.5) * aspect, p.y - 0.5);
  float R = length(vec2(aspect, 1.0)) * 0.5;
  bool w = false, wipe = true;                      // wipes: w = B shows here, else A
  if (tType == 4) w = rnd(floor(p * vec2(aspect * 540.0, 540.0))) < t;
  else if (tType == 5) w = p.x > 1.0 - t;
  else if (tType == 6) w = p.x < t;
  else if (tType == 7) w = p.y > 1.0 - t;
  else if (tType == 8) w = p.y < t;
  else if (tType == 9) { w = !(p.x < 1.0 - t); pa = p + vec2(t, 0.0); pb = p - vec2(1.0 - t, 0.0); }
  else if (tType == 10) { w = !(p.x > t); pa = p - vec2(t, 0.0); pb = p + vec2(1.0 - t, 0.0); }
  else if (tType == 11) { w = !(p.y < 1.0 - t); pa = p + vec2(0.0, t); pb = p - vec2(0.0, 1.0 - t); }
  else if (tType == 12) { w = !(p.y > t); pa = p - vec2(0.0, t); pb = p + vec2(0.0, 1.0 - t); }
  else if (tType == 13) w = length(ac) < t * R;
  else if (tType == 14) w = length(ac) > (1.0 - t) * R;
  else if (tType == 15) w = abs(p.y - 0.5) < t * 0.5;
  else if (tType == 16) w = abs(p.x - 0.5) < t * 0.5;
  else if (tType == 17) w = atan(ac.x, -ac.y) / 6.28318 + 0.5 < t;
  else wipe = false;
  if (wipe) { needA = !w; needB = w; return; }
  if (tType == 18) pa = 0.5 + (p - 0.5) / (1.0 + t);
  if (tType == 19) { float bs = max(1.0, 60.0 * (1.0 - abs(t * 2.0 - 1.0))); vec2 g = vec2(aspect * 540.0, 540.0) / bs; pa = (floor(p * g) + 0.5) / g; pb = pa; }
}
// ... and how the two are put together (premultiplied).
vec4 transMix(vec2 p, float t, vec4 a, vec4 b, bool needA, bool needB) {
  if (!needB) return a;
  if (!needA) return b;
  // dips: FFmpeg xfade's fadeblack / fadewhite / fadegrays curves (P runs from 1 to 0);
  // like xfade, black has no cover and white is opaque
  if (tType >= 1 && tType <= 3) {
    vec4 K = vec4(0.0), Wh = vec4(1.0);
    vec4 ka = tType == 1 ? K : tType == 2 ? Wh : gray4(a), kb = tType == 1 ? K : tType == 2 ? Wh : gray4(b);
    float P = 1.0 - t;
    return mix(mix(b, kb, smoothstep(0.2, 1.0, P)), mix(ka, a, smoothstep(0.8, 1.0, P)), P);
  }
  if (tType == 18) return mix(a, b, smoothstep(0.35, 1.0, t));
  if (tType == 20) return mix(a, b, smoothstep(-0.12, 0.12, p.x - (1.12 - t * 1.24)));
  if (tType == 21) return mix(a, b, smoothstep(-0.12, 0.12, (t * 1.24 - 0.12) - p.x));
  return mix(a, b, t);
}

void main() {
  vec2 pa = uv, pb = uv;
  bool needA = true, needB = false;
  float t = clamp(tProg, 0.0, 1.0);
  bool pair = uMode != 2 && nLayers > 1;
  if (uMode == 2) { needA = uSlot == 0; needB = !needA; }
  else if (nLayers < 1) needA = false;
  else if (pair) transPlan(uv, t, pa, pb, needA, needB);
  vec4 a = vec4(0.0), b = vec4(0.0), rawA = vec4(0.0), rawB = vec4(0.0);
  if (needA && (uMode == 2 || emptyA == 0)) a = A(pa, rawA);
  if (needB && (uMode == 2 || emptyB == 0)) b = B(pb, rawB);
  if (uMode == 2) { color = needB ? rawB : rawA; return; }   // one clip's frame, straight colour (for its effects)
  vec4 o = pair ? transMix(uv, t, a, b, needA, needB) : a;
  if (uMode == 1) {                                 // a clip of an upper track over what is below
    vec3 b = textureLod(texBase, vec2(uv.x, 1.0 - uv.y), 0.0).rgb;
    float a = o.a;
    vec3 l = a > 1e-5 ? clamp(o.rgb / a, 0.0, 1.0) : vec3(0.0);
    if (uBlend == 1) a = rnd(floor(uv * res)) < a ? 1.0 : 0.0;
    color = vec4(mix(b, blendColor(uBlend, l, b), a), 1.0);
    return;
  }
  color = vec4(o.rgb, 1.0);                         // V1 over black
}`;

const LAYER_UNIFORMS = ["tex", "lut", "cover", "mot", "mo2", "crop", "fx", "vig", "texel", "stab", "mb", "mbN", "mt", "mtp", "pt", "pr", "mk", "mkp"];
const PARAMS = (gl) => [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]];

export class PictureGL {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true });
    this.gl = gl;
    if (!gl) return;
    // the driver builds the programs in the background; finish() takes over when the main one is done
    this.start = startProgram(gl, VS, FS);
    this.fx = new FxGL(gl);
    this.ai = new AiPrep(gl);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);     // "pos" is 0 in every program
    this.tex = [gl.createTexture(), gl.createTexture()];
    this.tex.forEach((t, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [p, v] of PARAMS(gl)) gl.texParameteri(gl.TEXTURE_2D, p, v);
    });
    // two frame buffers for the upper tracks (what is below is read from one, drawn into the other)
    this.fbo = [0, 1].map(() => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [p, v] of PARAMS(gl)) gl.texParameteri(gl.TEXTURE_2D, p, v);
      return { tex: t, fb: gl.createFramebuffer(), w: 0, h: 0 };
    });
    this.blank = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.blank);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    // a 2x2x2 identity LUT, bound when a layer has no grade (the sampler needs a texture)
    this.identity = this.makeLut({ size: 2, data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1]) });
    this.luts = new Map();
    // Remove Background mattes (units 8, 9) and Remove Object pictures (10, 11), per slot
    this.mtTex = [0, 1].map(() => this.plainTex());
    this.ptTex = [0, 1].map(() => this.plainTex());
    this.upMt = [null, null]; this.upPt = [null, null];
    // Opacity masks (units 13, 14; 12 is the effects' own picture): one channel, made by masks.js
    this.mkTex = [0, 1].map(() => this.plainTex());
    this.mkVer = [null, null];
  }

  // Is the main program built? fn runs once when it is (the picture can be drawn from then on).
  onReady(fn) {
    if (!this.gl) return;
    const look = () => { if (!this.start.done()) { setTimeout(look, 30); return; } this.finish(); fn(); };
    look();
  }
  finish() {
    if (this.prog || !this.gl) return;
    const gl = this.gl, prog = this.start.finish();
    this.prog = prog;
    gl.useProgram(prog);
    this.u = {};
    for (const n of ["aspect", "tProg", "tType", "nLayers", "uMode", "uBlend", "uSlot", "emptyA", "emptyB", "res", "texBase"]) this.u[n] = gl.getUniformLocation(prog, n);
    for (const L of ["A", "B"]) for (const n of LAYER_UNIFORMS) this.u[n + L] = gl.getUniformLocation(prog, n + L);
    const unit = { texA: 0, texB: 1, lutA: 2, lutB: 3, texBase: 4, mtA: 8, mtB: 9, ptA: 10, ptB: 11, mkA: 13, mkB: 14 };
    for (const [n, i] of Object.entries(unit)) gl.uniform1i(this.u[n], i);
  }
  // Both slots' masks on their units again: a clip's effects, sky or light use those units while they run.
  bindMasks() {
    const gl = this.gl;
    for (const i of [0, 1]) { gl.activeTexture(gl.TEXTURE13 + i); gl.bindTexture(gl.TEXTURE_2D, this.mkTex[i]); }
  }

  // The clip's mask picture (L.mask = {data: Uint8Array, w, h, ver}) on unit 13 / 14; false: none.
  setMask(i, mask) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE13 + i); gl.bindTexture(gl.TEXTURE_2D, this.mkTex[i]);
    if (!mask) return false;
    if (this.mkVer[i] !== mask.ver) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mask.w, mask.h, 0, gl.RED, gl.UNSIGNED_BYTE, mask.data);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      this.mkVer[i] = mask.ver;
    }
    return true;
  }

  get ok() { return !!this.gl; }

  plainTex() {
    const gl = this.gl, t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [p, v] of PARAMS(gl)) gl.texParameteri(gl.TEXTURE_2D, p, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    return t;
  }

  // Puts picture img into texture t on unit u (only when it is not there already: up[i] remembers).
  upload(u, t, img, up, i) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t);
    if (!img || up[i] === img) return;
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); up[i] = img; } catch { up[i] = null; }
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
  }

  makeLut(cube) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, cube.size, cube.size, cube.size, 0, gl.RGB, gl.FLOAT, cube.data);
    for (const [p, v] of [...PARAMS(gl), [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, p, v);
    return { tex: t, size: cube.size };
  }

  // A colour table by key: the one there is (undefined: none yet), and a new one (keeps the 96 most recent).
  getLut(key) { const l = this.luts.get(key); if (l) { this.luts.delete(key); this.luts.set(key, l); } return l; }
  // A baked grade by key, baked now when it is not there.
  lut(key, bake) {
    if (!this.gl || !key) return null;
    let l = this.luts.get(key);
    if (l) { this.luts.delete(key); this.luts.set(key, l); return l; }
    const cube = bake();
    if (!cube) return null;
    return this.putLut(key, cube);
  }
  putLut(key, cube) {
    const l = this.makeLut(cube), was = this.luts.get(key);
    if (was) this.gl.deleteTexture(was.tex);
    this.luts.set(key, l);
    if (this.luts.size > 96) { const [k, old] = this.luts.entries().next().value; this.gl.deleteTexture(old.tex); this.luts.delete(k); }
    return l;
  }

  resize(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  clear() {
    const gl = this.gl; if (!gl) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  }

  // Draws into the canvas (null) or into frame buffer i.
  target(i) {
    const gl = this.gl, W = this.canvas.width, H = this.canvas.height;
    if (i === null) { gl.bindFramebuffer(gl.FRAMEBUFFER, null); return; }
    const f = this.fbo[i];
    if (f.w !== W || f.h !== H) {
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, f.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, f.tex, 0);
      f.w = W; f.h = H;
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.blank);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
  }

  // Sets the uniforms of layer slot i (0 = A, 1 = B). False when the picture cannot be read.
  // L.empty: nothing in this slot (a clip fading from or to nothing). L.pfx: picture effects.
  setLayer(i, L) {
    const gl = this.gl, W = this.canvas.width, H = this.canvas.height, s = i ? "B" : "A";
    gl.uniform1i(this.u["empty" + s], L.empty ? 1 : 0);
    gl.uniform1i(this.u["mbN" + s], 1);
    if (L.empty) return true;
    // Replace Sky / Cinematic Light (and then Remove Object too): the source through aigl.js first
    let flip = 0;
    if (L.sky || L.light) {
      const pw = Math.max(16, Math.min(L.sw, Math.round(Math.max(W, (H * L.sw) / L.sh) * 1.25))), ph = Math.max(16, Math.round((pw * L.sh) / L.sw));
      const t = this.ai.run(i, L, pw, ph);
      if (!t) return false;
      gl.useProgram(this.prog);
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t);
      flip = 1;
    } else if (L.adjust) {
      // an adjustment layer: its picture is what is below it (the frame buffer drawn so far)
      if (!this.below) return false;
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.below.tex);
      flip = 1;
    } else {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.tex[i]);
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, L.source); } catch { return false; }
    }
    const sa = L.sw / L.sh, ta = W / H;
    let sx = 1, sy = 1;
    if (L.fit === "fit") { if (sa > ta) sy = sa / ta; else sx = ta / sa; }
    else if (sa > ta) sx = ta / sa; else sy = sa / ta;
    const lut = L.lut || this.identity;
    gl.activeTexture(gl.TEXTURE2 + i); gl.bindTexture(gl.TEXTURE_3D, lut.tex);
    gl.uniform4f(this.u["cover" + s], sx, sy, L.zoom || 1, L.lut ? 1 : 0);
    const m = L.motion || { x: 0, y: 0, scale: 100, rot: 0 }, fh = L.frameH || 1080;
    const v = L.vig || { amt: 0, mid: 50, round: 0, feather: 50 };
    gl.uniform4f(this.u["vig" + s], v.amt, v.mid, v.round, v.feather);
    const ts = Math.max(1, Math.min(L.sw, L.sh) / 1080) * 1.25;   // about one 1080p pixel
    gl.uniform2f(this.u["texel" + s], ts / L.sw, ts / L.sh);
    const op = Math.max(0, Math.min(100, L.opacity ?? 100)) / 100;
    const sb = L.stab;
    gl.uniform4f(this.u["stab" + s], sb ? sb.x : 0, sb ? sb.y : 0, sb ? sb.z : 0, sb ? sb.rot : 0);
    // L.matte = {img, lo, hi, inv}; L.patch = {img, rect: [x, y, w, h] as parts of the picture}
    const mt = L.matte, pt = flip ? null : L.patch;
    this.upload(8 + i, this.mtTex[i], mt ? mt.img : null, this.upMt, i);
    gl.uniform4f(this.u["mtp" + s], mt ? 1 : 0, mt ? mt.lo : 0, mt ? mt.hi : 1, mt?.inv ? 1 : 0);
    this.upload(10 + i, this.ptTex[i], pt ? pt.img : null, this.upPt, i);
    gl.uniform4f(this.u["pr" + s], pt ? pt.rect[0] : 0, pt ? pt.rect[1] : 0, pt ? pt.rect[2] : 0, pt ? pt.rect[3] : 0);
    gl.uniform4f(this.u["mkp" + s], 0, 0, 0, 0);          // the mask comes in the last pass (below)
    if (L.pfx?.length || L.post?.length || L.vfx) {
      // the clip's frame without Motion into a frame buffer, then its VFX nodes (L.vfx), its Color page
      // windows and vignette (L.post) and its effects, then use the result
      gl.uniform4f(this.u["mot" + s], 0, 0, 1, 0);
      gl.uniform4f(this.u["mo2" + s], 1, 0, 0, 0);
      gl.uniform4f(this.u["crop" + s], 0, 0, 0, 0);
      gl.uniform4f(this.u["fx" + s], sharpenAmount(L.sharpen || 0), 1, lut.size, flip);
      const prep = this.fx.fb("fxprep", W, H);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prep.fb);
      gl.viewport(0, 0, W, H);
      gl.uniform1f(this.u.aspect, W / H);
      gl.uniform1i(this.u.uMode, 2); gl.uniform1i(this.u.uSlot, i);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      const made = L.vfx ? L.vfx(this, prep, W, H, i) : prep;
      if (!made) return false;
      const res = this.fx.run(made, [...(L.post || []), ...(L.pfx || [])], W, H, H / 1080, "fxout" + i);
      gl.useProgram(this.prog);
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, res.tex);
      gl.activeTexture(gl.TEXTURE2 + i); gl.bindTexture(gl.TEXTURE_3D, this.identity.tex);
      gl.uniform4f(this.u["cover" + s], 1, 1, 1, 0);
      gl.uniform4f(this.u["vig" + s], 0, 50, 0, 50);
      gl.uniform4f(this.u["stab" + s], 0, 0, 0, 0);       // already in the effects' frame
      gl.uniform4f(this.u["mtp" + s], 0, 0, 1, 0);         // matte and patch too
      gl.uniform4f(this.u["pr" + s], 0, 0, 0, 0);
      gl.uniform4f(this.u["fx" + s], 0, op, 2, 1);
    } else gl.uniform4f(this.u["fx" + s], sharpenAmount(L.sharpen || 0), op, lut.size, flip);
    gl.uniform4f(this.u["mot" + s], m.x / fh, m.y / fh, m.scale / 100, (m.rot * Math.PI) / 180);
    gl.uniform4f(this.u["mo2" + s], m.scale ? (m.sx ?? m.scale) / m.scale : 1, (m.ax || 0) / fh, (m.ay || 0) / fh, 0);
    const cr = L.crop;
    gl.uniform4f(this.u["crop" + s], cr ? cr.l : 0, cr ? cr.t : 0, cr ? cr.r : 0, cr ? cr.b : 0);
    gl.uniform4f(this.u["mkp" + s], this.setMask(i, L.mask) ? 1 : 0, 0, 0, 0);
    // motion blur: L.mb = {d: Motion at the shutter's end minus its start, n: samples}
    const mb = L.mb;
    if (mb && mb.n > 1) {
      gl.uniform4f(this.u["mb" + s], mb.d.x / fh, mb.d.y / fh, mb.d.scale / 100, (mb.d.rot * Math.PI) / 180);
      gl.uniform1i(this.u["mbN" + s], Math.min(16, mb.n));
    } else gl.uniform4f(this.u["mb" + s], 0, 0, 0, 0);
    return true;
  }

  // layers: V1 [{source, sw, sh, fit, lut, sharpen, vig, zoom, motion, opacity, frameH, pfx} or
  // {empty: true}] (0, 1 or 2); trans: {type (shader number), t (0..1)} when two are mixed;
  // stack: the upper tracks, bottom first: a layer (same fields + blend), or {pair: [a, b], trans}
  // during a transition on that track.
  draw(layers, trans = null, stack = []) {
    const gl = this.gl; if (!gl || !this.prog || (!layers.length && !stack.length)) return false;
    const W = this.canvas.width, H = this.canvas.height;
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.blank);
    const n = Math.min(2, layers.length);
    for (let i = 0; i < n; i++) if (!this.setLayer(i, layers[i])) return false;
    const base = () => {
      gl.uniform1f(this.u.aspect, W / H);
      gl.uniform2f(this.u.res, W, H);
      gl.viewport(0, 0, W, H);
    };
    this.target(stack.length ? 0 : null);
    base();
    if (n < 2) { gl.uniform1i(this.u.emptyB, 1); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tex[1]); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_3D, this.identity.tex); }
    if (n < 1) { gl.uniform1i(this.u.emptyA, 1); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_3D, this.identity.tex); }
    gl.uniform1i(this.u.uMode, 0);
    gl.uniform1i(this.u.nLayers, n);
    gl.uniform1i(this.u.tType, trans?.type ?? 0);
    gl.uniform1f(this.u.tProg, trans?.t ?? 0);
    this.bindMasks();
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    let src = 0;
    stack.forEach((item, k) => {
      const pair = item.pair || [item];
      this.below = this.fbo[src];
      pair.forEach((L, i) => {
        if (!this.setLayer(i, L)) { gl.uniform1i(this.u["empty" + (i ? "B" : "A")], 1); }   // cannot read it: leave it out
      });
      this.target(k === stack.length - 1 ? null : 1 - src);
      base();
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.fbo[src].tex);
      gl.uniform1i(this.u.uMode, 1);
      gl.uniform1i(this.u.nLayers, pair.length);
      gl.uniform1i(this.u.tType, item.trans?.type ?? 0);
      gl.uniform1f(this.u.tProg, item.trans?.t ?? 0);
      const bl = pair.length > 1 ? (pair[1].empty ? pair[0] : pair[1]).blend : item.blend;   // like the export
      gl.uniform1i(this.u.uBlend, blendIndex(bl));
      this.bindMasks();
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      src = 1 - src;
    });
    this.below = null;
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.blank);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }
}
