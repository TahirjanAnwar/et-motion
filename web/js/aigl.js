// The smart tools that change a clip's own pixels, for the live preview: Remove Object's picture,
// Replace Sky and Cinematic Light. They run as one WebGL pass over the source frame (in the source's
// own picture, before fill/fit, colour and Motion) into a frame buffer, which the main renderer
// (gl.js) then uses as the clip's picture. The export does the same with FFmpeg (server/render.js);
// the light sums are in aifx.js (lightAt, raysAt) and are written out here the same way.
import { RAYS_N, RAYS_THR, RAYS_DECAY, SLOPE_MAX } from "./aifx.js";

const VS = `#version 300 es
in vec2 pos; out vec2 uv;
void main() { uv = vec2(pos.x, -pos.y) * 0.5 + 0.5; gl_Position = vec4(pos, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
in vec2 uv; out vec4 color;
uniform sampler2D uSrc, uPatch, uSkyM, uSkyP, uDepth;
uniform vec2 uSize;                       // the source picture (pixels)
uniform vec4 uPatchR;                     // Remove Object: x, y, w, h (parts; w = 0: none)
uniform int uSky; uniform vec3 uSkyLv;    // sky: on; lo, hi, amount
uniform vec4 uSkyR;                       // the sky picture: centre x, y (from the frame's centre), w, h (pixels)
uniform vec3 uSkyG, uFgG; uniform int uSkyFlip;
uniform int uLight, uHasDepth; uniform vec2 uDSize;
uniform float uAmb, uRelief, uHaze, uRays;
uniform vec3 uLp[2], uLc[2]; uniform vec2 uLrw[2]; uniform int uLon[2], uLsun[2];
uniform vec3 uGlow; uniform vec2 uGlowAt;

float dec(vec4 t) { return (floor(t.r * 255.0 + 0.5) * 256.0 + floor(t.g * 255.0 + 0.5)) / 65535.0; }
// nearness at p (parts of the picture): bilinear over the 16-bit values
float dAt(vec2 p) {
  vec2 x = p * uDSize - 0.5;
  ivec2 i = ivec2(floor(x)), m = ivec2(uDSize) - 1;
  vec2 f = x - floor(x);
  float a = dec(texelFetch(uDepth, clamp(i, ivec2(0), m), 0)), b = dec(texelFetch(uDepth, clamp(i + ivec2(1, 0), ivec2(0), m), 0));
  float c = dec(texelFetch(uDepth, clamp(i + ivec2(0, 1), ivec2(0), m), 0)), d = dec(texelFetch(uDepth, clamp(i + ivec2(1, 1), ivec2(0), m), 0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// the picture at p after Remove Object and Replace Sky
vec3 base(vec2 p) {
  vec3 col = texture(uSrc, p).rgb;
  if (uPatchR.z > 0.0) {                                   // Remove Object
    vec2 pq = (p - uPatchR.xy) / uPatchR.zw;
    if (pq.x >= 0.0 && pq.y >= 0.0 && pq.x <= 1.0 && pq.y <= 1.0) { vec4 pc = texture(uPatch, pq); col = mix(col, pc.rgb, pc.a); }
  }
  if (uSky == 1) {                                         // Replace Sky
    float m = clamp((texture(uSkyM, p).r - uSkyLv.x) / max(0.001, uSkyLv.y - uSkyLv.x), 0.0, 1.0) * uSkyLv.z;
    vec2 q = ((p - 0.5) * uSize - uSkyR.xy) / uSkyR.zw + 0.5;
    if (uSkyFlip == 1) q.x = 1.0 - q.x;
    col = mix(min(col * uFgG, 1.0), min(texture(uSkyP, q).rgb * uSkyG, 1.0), m);
  }
  return col;
}
float lum(vec2 p) { return dot(base(p), vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  vec3 col = base(uv);
  if (uLight == 1) {                                       // Cinematic Light (aifx.js lightAt)
    float A = uSize.x / uSize.y;
    float d = 0.0, nx = 0.0, ny = 0.0;
    if (uHasDepth == 1) {
      d = dAt(uv);
      nx = (dAt(uv + vec2(2.0 / uDSize.x, 0.0)) - dAt(uv - vec2(2.0 / uDSize.x, 0.0))) / (4.0 / uDSize.x * A);
      ny = (dAt(uv + vec2(0.0, 2.0 / uDSize.y)) - dAt(uv - vec2(0.0, 2.0 / uDSize.y))) / (4.0 / uDSize.y);
    }
    float sl = length(vec2(nx, ny));
    if (sl > ${SLOPE_MAX.toFixed(3)}) { nx *= ${SLOPE_MAX.toFixed(3)} / sl; ny *= ${SLOPE_MAX.toFixed(3)} / sl; }
    float h = d * uRelief;
    vec3 N = normalize(vec3(-nx * uRelief, -ny * uRelief, 1.0));
    vec3 S = vec3((uv.x - 0.5) * A, uv.y - 0.5, h);
    vec3 g = vec3(uAmb);
    for (int i = 0; i < 2; i++) {
      if (uLon[i] == 0) continue;
      vec3 l; float fall = 1.0;
      if (uLsun[i] == 1) l = uLp[i];
      else {
        vec3 v = uLp[i] - S; float dist = max(1e-6, length(v));
        l = v / dist; fall = 1.0 / (1.0 + (dist / uLrw[i].x) * (dist / uLrw[i].x));
      }
      float lam = clamp((dot(N, l) + uLrw[i].y) / (1.0 + uLrw[i].y), 0.0, 1.0) * fall * 1.6;
      g += uLc[i] * lam;
    }
    float hz = uHaze * (uHasDepth == 1 ? pow(1.0 - clamp(d, 0.0, 1.0), 1.5) : 0.5);
    vec3 add = uGlow * 0.85 * hz;
    if (uRays > 0.0) {                                     // aifx.js raysAt
      float acc = 0.0, w = 1.0, ws = 0.0;
      for (int i = 1; i <= ${RAYS_N}; i++) {
        float t = float(i) / ${RAYS_N}.0 * 0.85;
        acc += max(0.0, lum(uv + (uGlowAt - uv) * t) - ${RAYS_THR}) / (1.0 - ${RAYS_THR}) * w; ws += w; w *= ${RAYS_DECAY};
      }
      add += uGlow * (acc / ws) * uRays * 2.2;
    }
    col = min(col * g * (1.0 - hz), 1.0) + min(add, 1.0);
  }
  color = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

const UNIFORMS = ["uSrc", "uPatch", "uSkyM", "uSkyP", "uDepth", "uSize", "uPatchR", "uSky", "uSkyLv", "uSkyR", "uSkyG", "uFgG", "uSkyFlip",
  "uLight", "uHasDepth", "uDSize", "uAmb", "uRelief", "uHaze", "uRays", "uGlow", "uGlowAt"];
// texture units (the main renderer leaves 5 and 12..15 free)
const U = { src: 12, patch: 5, skyM: 13, skyP: 14, depth: 15 };

export class AiPrep {
  constructor(gl) {
    this.gl = gl;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(p, 0, "pos");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    this.prog = p;
    this.u = {};
    for (const n of UNIFORMS) this.u[n] = gl.getUniformLocation(p, n);
    for (const n of ["uLp", "uLc", "uLrw", "uLon", "uLsun"]) for (const i of [0, 1]) this.u[`${n}${i}`] = gl.getUniformLocation(p, `${n}[${i}]`);
    gl.useProgram(p);
    gl.uniform1i(this.u.uSrc, U.src); gl.uniform1i(this.u.uPatch, U.patch); gl.uniform1i(this.u.uSkyM, U.skyM);
    gl.uniform1i(this.u.uSkyP, U.skyP); gl.uniform1i(this.u.uDepth, U.depth);
    const lin = [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]];
    const near = [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]];
    const tex = (params) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [k, v] of params) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
      return t;
    };
    // per slot (A, B): the source, the patch, the sky matte, the sky picture, the depth; and the result
    this.slots = [0, 1].map(() => ({ src: tex(lin), patch: tex(lin), skyM: tex(lin), skyP: tex(lin), depth: tex(near), up: {}, fb: null, out: tex(lin), w: 0, h: 0 }));
  }

  // Puts picture img on unit u in texture t (only when it changed; up remembers per name).
  load(s, name, unit, img) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, s[name]);
    if (!img || (name !== "src" && s.up[name] === img)) return;
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); s.up[name] = img; } catch { s.up[name] = null; }
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
  }

  // Draws slot i's source with its smart tools into a frame buffer W × H; returns its texture (upside
  // down, as frame buffers are), or null when the picture cannot be read.
  // L: {source, sw, sh, patch: {img, rect}, sky: {matte, pic, lo, hi, amount, rect, skyGain, fgGain, flip},
  //     light: {P (aifx.js lightParams), depth: {img, w, h} | null}}
  run(i, L, W, H) {
    const gl = this.gl, s = this.slots[i], u = this.u;
    // the frame buffer (first: its texture must not stay bound to a unit this pass reads)
    if (!s.fb || s.w !== W || s.h !== H) {
      gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, s.out);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      s.fb = s.fb || gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, s.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.out, 0);
      s.w = W; s.h = H;
    }
    // the main renderer may have left this slot's last result on unit 0 / 1 (the other slot's stays)
    for (const un of [0, 1]) {
      gl.activeTexture(gl.TEXTURE0 + un);
      if (gl.getParameter(gl.TEXTURE_BINDING_2D) === s.out) gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0 + U.src); gl.bindTexture(gl.TEXTURE_2D, s.src);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, L.source); } catch { return null; }
    gl.uniform2f(u.uSize, L.sw, L.sh);
    const pt = L.patch;
    this.load(s, "patch", U.patch, pt?.img);
    gl.uniform4f(u.uPatchR, pt ? pt.rect[0] : 0, pt ? pt.rect[1] : 0, pt ? pt.rect[2] : 0, pt ? pt.rect[3] : 0);
    const k = L.sky;
    this.load(s, "skyM", U.skyM, k?.matte);
    this.load(s, "skyP", U.skyP, k?.pic);
    gl.uniform1i(u.uSky, k ? 1 : 0);
    if (k) {
      gl.uniform3f(u.uSkyLv, k.lo, k.hi, k.amount);
      gl.uniform4f(u.uSkyR, k.rect[0], k.rect[1], k.rect[2], k.rect[3]);
      gl.uniform3f(u.uSkyG, ...k.skyGain); gl.uniform3f(u.uFgG, ...k.fgGain);
      gl.uniform1i(u.uSkyFlip, k.flip ? 1 : 0);
    }
    const lt = L.light;
    this.load(s, "depth", U.depth, lt?.depth?.img);
    gl.uniform1i(u.uLight, lt ? 1 : 0);
    if (lt) {
      const P = lt.P;
      gl.uniform1i(u.uHasDepth, lt.depth ? 1 : 0);
      gl.uniform2f(u.uDSize, lt.depth?.w || 1, lt.depth?.h || 1);
      gl.uniform1f(u.uAmb, P.ambient); gl.uniform1f(u.uRelief, P.relief); gl.uniform1f(u.uHaze, P.haze); gl.uniform1f(u.uRays, P.rays);
      gl.uniform3f(u.uGlow, ...P.glow); gl.uniform2f(u.uGlowAt, ...P.glowAt);
      P.lights.forEach((l, j) => {
        gl.uniform3f(u["uLp" + j], ...l.p); gl.uniform3f(u["uLc" + j], ...l.c);
        gl.uniform2f(u["uLrw" + j], l.R, l.wrap); gl.uniform1i(u["uLon" + j], l.on ? 1 : 0); gl.uniform1i(u["uLsun" + j], l.sun ? 1 : 0);
      });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fb);
    gl.viewport(0, 0, W, H);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // leave the units clean for the other programs
    for (const un of [U.patch, U.src, U.skyM, U.skyP, U.depth]) { gl.activeTexture(gl.TEXTURE0 + un); gl.bindTexture(gl.TEXTURE_2D, null); }
    return s.out;
  }
}
