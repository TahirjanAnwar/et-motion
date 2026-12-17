// WebGL2 picture renderer for the live preview. Each layer (a clip) fills the frame (cover), gets its
// push-in, sharpen, baked colour grade (3D LUT from grade.js), motion (position, scale, rotation),
// vignette and opacity. During a transition two layers are mixed the way the export's xfade does.
import { sharpenAmount } from "./grade.js";

const VS = `#version 300 es
in vec2 pos; out vec2 uv;
void main() { uv = vec2(pos.x, -pos.y) * 0.5 + 0.5; gl_Position = vec4(pos, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 uv; out vec4 color;
uniform float aspect, tProg; uniform int tType, nLayers;
uniform sampler2D texA, texB; uniform sampler3D lutA, lutB;
uniform vec4 coverA, coverB;      // xy = cover scale, z = push zoom, w = lut on
uniform vec4 motA, motB;          // x, y (in frame heights), scale, rotation (radians)
uniform vec4 fxA, fxB;            // sharpen, opacity, lut size, unused
uniform vec4 vigA, vigB;          // amount, mid, roundness, feather (as in grade.js)
uniform vec2 texelA, texelB;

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

// One clip at frame point p (0..1). Returns colour and coverage.
vec4 layer(sampler2D tex, sampler3D lut, vec4 cover, vec4 mot, vec4 fx, vec4 vig, vec2 texel, vec2 p) {
  vec2 q = vec2((p.x - 0.5) * aspect, p.y - 0.5) - mot.xy;
  float c = cos(-mot.w), s = sin(-mot.w);
  q = vec2(c * q.x - s * q.y, s * q.x + c * q.y) / max(0.001, mot.z);
  vec2 st = 0.5 + vec2(q.x / aspect, q.y) * cover.xy / cover.z;
  float inside = step(0.0, st.x) * step(st.x, 1.0) * step(0.0, st.y) * step(st.y, 1.0);
  vec3 col = texture(tex, st).rgb;
  if (fx.x > 0.0) {
    vec3 n = texture(tex, st + vec2(texel.x, 0.0)).rgb + texture(tex, st - vec2(texel.x, 0.0)).rgb
           + texture(tex, st + vec2(0.0, texel.y)).rgb + texture(tex, st - vec2(0.0, texel.y)).rgb;
    col = clamp(col + fx.x * (col - n * 0.25), 0.0, 1.0);
  }
  if (cover.w > 0.5) col = texture(lut, (col * (fx.z - 1.0) + 0.5) / fx.z).rgb;
  col *= inside * fx.y;                                   // outside the moved picture: black
  float k = vignette(vig, p);
  col = vig.x < 0.0 ? col * (1.0 - k) : col + (1.0 - col) * k;
  return vec4(col, inside);
}

vec3 A(vec2 p) { return layer(texA, lutA, coverA, motA, fxA, vigA, texelA, p).rgb; }
vec3 B(vec2 p) { return layer(texB, lutB, coverB, motB, fxB, vigB, texelB, p).rgb; }
vec3 gray(vec3 c) { return vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))); }

void main() {
  if (nLayers < 2) { color = vec4(A(uv), 1.0); return; }
  float t = clamp(tProg, 0.0, 1.0);
  vec2 p = uv; vec3 o;
  vec2 ac = vec2((p.x - 0.5) * aspect, p.y - 0.5);
  float R = length(vec2(aspect, 1.0)) * 0.5;
  if (tType == 0) o = mix(A(p), B(p), t);
  else if (tType == 1) o = t < 0.5 ? A(p) * (1.0 - t * 2.0) : B(p) * (t * 2.0 - 1.0);
  else if (tType == 2) o = t < 0.5 ? mix(A(p), vec3(1.0), t * 2.0) : mix(vec3(1.0), B(p), t * 2.0 - 1.0);
  else if (tType == 3) { vec3 a = A(p), b = B(p); o = t < 0.5 ? mix(a, mix(gray(a), gray(b), t), t * 2.0) : mix(mix(gray(a), gray(b), t), b, t * 2.0 - 1.0); }
  else if (tType == 4) o = rnd(floor(p * vec2(aspect * 540.0, 540.0))) < t ? B(p) : A(p);
  else if (tType == 5) o = p.x > 1.0 - t ? B(p) : A(p);
  else if (tType == 6) o = p.x < t ? B(p) : A(p);
  else if (tType == 7) o = p.y > 1.0 - t ? B(p) : A(p);
  else if (tType == 8) o = p.y < t ? B(p) : A(p);
  else if (tType == 9) o = p.x < 1.0 - t ? A(p + vec2(t, 0.0)) : B(p - vec2(1.0 - t, 0.0));
  else if (tType == 10) o = p.x > t ? A(p - vec2(t, 0.0)) : B(p + vec2(1.0 - t, 0.0));
  else if (tType == 11) o = p.y < 1.0 - t ? A(p + vec2(0.0, t)) : B(p - vec2(0.0, 1.0 - t));
  else if (tType == 12) o = p.y > t ? A(p - vec2(0.0, t)) : B(p + vec2(0.0, 1.0 - t));
  else if (tType == 13) o = length(ac) < t * R ? B(p) : A(p);
  else if (tType == 14) o = length(ac) > (1.0 - t) * R ? B(p) : A(p);
  else if (tType == 15) o = abs(p.y - 0.5) < t * 0.5 ? B(p) : A(p);
  else if (tType == 16) o = abs(p.x - 0.5) < t * 0.5 ? B(p) : A(p);
  else if (tType == 17) { float a = atan(ac.x, -ac.y) / 6.28318 + 0.5; o = a < t ? B(p) : A(p); }
  else if (tType == 18) { vec2 z = 0.5 + (p - 0.5) / (1.0 + t); o = mix(A(z), B(p), smoothstep(0.35, 1.0, t)); }
  else if (tType == 19) { float bs = max(1.0, 60.0 * (1.0 - abs(t * 2.0 - 1.0))); vec2 g = vec2(aspect * 540.0, 540.0) / bs; vec2 pq = (floor(p * g) + 0.5) / g; o = mix(A(pq), B(pq), t); }
  else if (tType == 20) o = mix(A(p), B(p), smoothstep(-0.12, 0.12, p.x - (1.12 - t * 1.24)));
  else if (tType == 21) o = mix(A(p), B(p), smoothstep(-0.12, 0.12, (t * 1.24 - 0.12) - p.x));
  else o = mix(A(p), B(p), t);
  color = vec4(o, 1.0);
}`;

const LAYER_UNIFORMS = ["tex", "lut", "cover", "mot", "fx", "vig", "texel"];

export class PictureGL {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true });
    this.gl = gl;
    if (!gl) return;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    this.prog = prog;
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "pos");
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = {};
    for (const n of ["aspect", "tProg", "tType", "nLayers"]) this.u[n] = gl.getUniformLocation(prog, n);
    for (const L of ["A", "B"]) for (const n of LAYER_UNIFORMS) this.u[n + L] = gl.getUniformLocation(prog, n + L);
    this.tex = [gl.createTexture(), gl.createTexture()];
    this.tex.forEach((t, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    });
    // a 2x2x2 identity LUT, bound when a layer has no grade (the sampler needs a texture)
    this.identity = this.makeLut({ size: 2, data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1]) });
    this.luts = new Map();
    gl.uniform1i(this.u.texA, 0); gl.uniform1i(this.u.texB, 1); gl.uniform1i(this.u.lutA, 2); gl.uniform1i(this.u.lutB, 3);
  }

  get ok() { return !!this.gl; }

  makeLut(cube) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, cube.size, cube.size, cube.size, 0, gl.RGB, gl.FLOAT, cube.data);
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, p, v);
    return { tex: t, size: cube.size };
  }

  // A baked grade by key (keeps the 48 most recent).
  lut(key, bake) {
    if (!this.gl || !key) return null;
    let l = this.luts.get(key);
    if (l) { this.luts.delete(key); this.luts.set(key, l); return l; }
    const cube = bake();
    if (!cube) return null;
    l = this.makeLut(cube);
    this.luts.set(key, l);
    if (this.luts.size > 48) { const [k, old] = this.luts.entries().next().value; this.gl.deleteTexture(old.tex); this.luts.delete(k); }
    return l;
  }

  resize(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  clear() {
    const gl = this.gl; if (!gl) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  }

  // layers: [{source, sw, sh, lut, sharpen, vig, zoom, motion, opacity, frameH}] (1 or 2),
  // trans: {type (shader number), t (0..1)} when two layers are mixed.
  draw(layers, trans = null) {
    const gl = this.gl; if (!gl || !layers.length) return false;
    const W = this.canvas.width, H = this.canvas.height;
    gl.viewport(0, 0, W, H);
    gl.useProgram(this.prog);
    gl.uniform1f(this.u.aspect, W / H);
    const n = Math.min(2, layers.length);
    for (let i = 0; i < n; i++) {
      const L = layers[i], s = i ? "B" : "A";
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.tex[i]);
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, L.source); } catch { return false; }
      const sa = L.sw / L.sh, ta = W / H;
      let sx = 1, sy = 1;
      if (sa > ta) sx = ta / sa; else sy = sa / ta;
      const lut = L.lut || this.identity;
      gl.activeTexture(gl.TEXTURE2 + i); gl.bindTexture(gl.TEXTURE_3D, lut.tex);
      gl.uniform4f(this.u["cover" + s], sx, sy, L.zoom || 1, L.lut ? 1 : 0);
      const m = L.motion || { x: 0, y: 0, scale: 100, rot: 0 }, fh = L.frameH || 1080;
      gl.uniform4f(this.u["mot" + s], m.x / fh, m.y / fh, m.scale / 100, (m.rot * Math.PI) / 180);
      gl.uniform4f(this.u["fx" + s], sharpenAmount(L.sharpen || 0), (L.opacity ?? 100) / 100, lut.size, 0);
      const v = L.vig || { amt: 0, mid: 50, round: 0, feather: 50 };
      gl.uniform4f(this.u["vig" + s], v.amt, v.mid, v.round, v.feather);
      const ts = Math.max(1, Math.min(L.sw, L.sh) / 1080) * 1.25;   // about one 1080p pixel
      gl.uniform2f(this.u["texel" + s], ts / L.sw, ts / L.sh);
    }
    if (n < 2) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tex[1]); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_3D, this.identity.tex); }
    gl.uniform1i(this.u.nLayers, n);
    gl.uniform1i(this.u.tType, trans?.type ?? 0);
    gl.uniform1f(this.u.tProg, trans?.t ?? 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }
}
