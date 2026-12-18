// A small WebGL2 3D renderer for the 3D clips: meshes with metal / roughness materials, one key light
// with a soft shadow (on the object and on an invisible floor), and a studio sky that metals reflect.
// The picture has a see-through background (premultiplied alpha) and is drawn over the video like a title.
//
// Geometry (CPU side, see mesh3d.js): { prims: [prim], bbox: { min, max } }
//   mesh prim: { kind: "mesh", pos, nor?, uv?, idx?, role: "face" | "side" | "own", mat?, matrix? }
//   cap prim:  { kind: "cap", fan: Float32Array (triangles from a centre point), cover: { pos, nor, uv, idx },
//                role, tex? }   - a flat outline filled with the stencil buffer (no triangulation, any shape)
// mat (role "own", from model files): { color: [r,g,b,a] linear, metal, rough, tex?, blend?, cutoff?, twoSided? }

export const M4 = {
  ident() { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; },
  mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  },
  persp(fovy, aspect, n, f) {
    const t = 1 / Math.tan(fovy / 2), m = new Float32Array(16);
    m[0] = t / aspect; m[5] = t; m[10] = (f + n) / (n - f); m[11] = -1; m[14] = (2 * f * n) / (n - f);
    return m;
  },
  ortho(l, r, b, t, n, f) {
    const m = M4.ident();
    m[0] = 2 / (r - l); m[5] = 2 / (t - b); m[10] = -2 / (f - n);
    m[12] = -(r + l) / (r - l); m[13] = -(t + b) / (t - b); m[14] = -(f + n) / (f - n);
    return m;
  },
  trans(x, y, z) { const m = M4.ident(); m[12] = x; m[13] = y; m[14] = z; return m; },
  scale(x, y = x, z = x) { const m = M4.ident(); m[0] = x; m[5] = y; m[10] = z; return m; },
  rotX(a) { const c = Math.cos(a), s = Math.sin(a), m = M4.ident(); m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m; },
  rotY(a) { const c = Math.cos(a), s = Math.sin(a), m = M4.ident(); m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m; },
  rotZ(a) { const c = Math.cos(a), s = Math.sin(a), m = M4.ident(); m[0] = c; m[1] = s; m[4] = -s; m[5] = c; return m; },
  lookAt(eye, at, up) {
    let z = norm3([eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]]);
    let x = cross3(up, z);
    if (Math.hypot(...x) < 1e-4) x = cross3([0, 0, 1], z);
    x = norm3(x);
    const y = cross3(z, x), m = new Float32Array(16);
    m[0] = x[0]; m[4] = x[1]; m[8] = x[2]; m[12] = -dot3(x, eye);
    m[1] = y[0]; m[5] = y[1]; m[9] = y[2]; m[13] = -dot3(y, eye);
    m[2] = z[0]; m[6] = z[1]; m[10] = z[2]; m[14] = -dot3(z, eye);
    m[15] = 1;
    return m;
  },
  point(m, p) {
    const x = p[0], y = p[1], z = p[2];
    return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
  },
  // inverse transpose of the upper 3x3 (for normals) and the sign of its determinant
  normal(m) {
    const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C || 1e-12;
    const o = new Float32Array(9);
    // inverse transpose = cofactor matrix / det (column-major)
    o[0] = A / det; o[1] = B / det; o[2] = C / det;
    o[3] = -(b * i - c * h) / det; o[4] = (a * i - c * g) / det; o[5] = -(a * h - b * g) / det;
    o[6] = (b * f - c * e) / det; o[7] = -(a * f - c * d) / det; o[8] = (a * e - b * d) / det;
    return { n: o, flip: det < 0 };
  },
};
export function norm3(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
export function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
export function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// sRGB "#rrggbb" -> linear [r, g, b]
export function linColor(hex, mul = 1) {
  const s = String(hex || "#ffffff").replace("#", "");
  const n = parseInt(s.length === 3 ? s.split("").map((x) => x + x).join("") : s.padEnd(6, "f").slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.pow(v / 255, 2.2) * mul);
}

const VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNor;
layout(location=2) in vec2 aUV;
uniform mat4 uModel, uViewProj, uLightVP;
uniform mat3 uNormal;
out vec3 vPos; out vec3 vNor; out vec2 vUV; out vec4 vLight;
void main() {
  vec4 w = uModel * vec4(aPos, 1.0);
  vPos = w.xyz; vNor = uNormal * aNor; vUV = aUV;
  vLight = uLightVP * w;
  gl_Position = uViewProj * w;
}`;

const SHADOW_FN = `
const vec2 PD[12] = vec2[12](vec2(-0.326,-0.406), vec2(-0.840,-0.074), vec2(-0.696,0.457), vec2(-0.203,0.621),
  vec2(0.962,-0.195), vec2(0.473,-0.480), vec2(0.519,0.767), vec2(0.185,-0.893), vec2(0.507,0.064),
  vec2(0.896,0.412), vec2(-0.322,-0.933), vec2(-0.792,-0.598));
uniform highp sampler2DShadow uShadow;
uniform float uShadowSoft, uBias;
float shadowAt(vec4 lp) {
  vec3 p = lp.xyz / lp.w * 0.5 + 0.5;
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  float a = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2832;
  mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
  float s = 0.0;
  for (int i = 0; i < 12; i++) s += texture(uShadow, vec3(p.xy + r * PD[i] * uShadowSoft, p.z - uBias));
  return s / 12.0;
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vNor; in vec2 vUV; in vec4 vLight;
uniform vec3 uColor;
uniform float uMetal, uRough, uAlpha, uCutoff;
uniform sampler2D uTex, uNmap;
uniform int uUseTex, uTwoSided, uUseShadow, uBlend, uUseNmap;
uniform float uMirror, uCapSign;
uniform mat3 uNormal;
uniform vec3 uLightDir, uLightCol, uFill;
${SHADOW_FN}
out vec4 frag;
const float PI = 3.14159265;
vec3 env(vec3 d, float r) {
  float w = 0.04 + r * 0.9;
  vec3 sky = mix(vec3(0.62, 0.64, 0.70), vec3(1.0, 1.0, 1.02), smoothstep(0.0, 0.9, d.y));
  vec3 gnd = mix(vec3(0.27, 0.25, 0.23), vec3(0.10), smoothstep(0.0, -0.7, d.y));
  vec3 c = mix(gnd, sky, smoothstep(-w * 0.6, w * 0.6, d.y));
  float k = 1.0 / (1.0 + r * 6.0);
  c += vec3(2.6) * k * smoothstep(cos(0.34 + w), cos(max(0.34 - w, 0.0)), dot(d, normalize(vec3(-0.55, 0.55, 0.62))));
  c += vec3(1.4) * k * smoothstep(cos(0.20 + w), cos(max(0.20 - w, 0.0)), dot(d, normalize(vec3(0.78, 0.22, 0.45))));
  c += vec3(0.9) * k * smoothstep(cos(0.28 + w), cos(max(0.28 - w, 0.0)), dot(d, normalize(vec3(0.0, 0.40, -0.92))));
  // a big soft panel behind the camera, a little above: flat faces turned to the camera catch its lower edge
  c += vec3(0.75) * (1.0 / (1.0 + r * 2.0)) * smoothstep(cos(0.75 + w), cos(max(0.75 - w, 0.0)), dot(d, normalize(vec3(0.0, 0.55, 1.0))));
  return c * uFill;
}
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec3 base = uColor; float alpha = uAlpha;
  if (uUseTex == 1) { vec4 tx = texture(uTex, vUV); base *= tx.rgb; alpha *= tx.a; }
  if (uCutoff > 0.0 && alpha < uCutoff) discard;
  if (uBlend == 0) alpha = 1.0;
  vec3 N = normalize(vNor);
  if (uUseNmap == 1) {
    vec2 uvn = uMirror > 0.0 ? vec2(uMirror - vUV.x, vUV.y) : vUV;
    vec3 tn = texture(uNmap, uvn).xyz * 2.0 - 1.0;
    N = normalize(uNormal * vec3(tn.x, tn.y, tn.z * uCapSign));
  }
  if (uTwoSided == 1 && !gl_FrontFacing) N = -N;
  vec3 V = normalize(-vPos);
  float NdV = max(dot(N, V), 1e-3);
  vec3 L = uLightDir;
  float NdL = max(dot(N, L), 0.0);
  vec3 H = normalize(L + V);
  float NdH = max(dot(N, H), 0.0), VdH = max(dot(V, H), 0.0);
  float rough = clamp(uRough, 0.03, 1.0);
  float a = rough * rough, a2 = a * a;
  float dd = NdH * NdH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * dd * dd);
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = (NdV / (NdV * (1.0 - k) + k)) * (NdL / (NdL * (1.0 - k) + k));
  vec3 F0 = mix(vec3(0.04), base, uMetal);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdH, 5.0);
  vec3 spec = D * G * F / (4.0 * NdV * max(NdL, 1e-3));
  vec3 kd = (1.0 - F) * (1.0 - uMetal);
  float sh = uUseShadow == 1 ? shadowAt(vLight) : 1.0;
  vec3 col = (kd * base / PI + spec) * uLightCol * NdL * sh * PI;
  vec3 R = reflect(-V, N);
  vec3 Fr = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - NdV, 5.0);
  col += (1.0 - Fr) * (1.0 - uMetal) * base * env(N, 1.0) + Fr * env(R, rough) * mix(0.55, 1.0, sh);
  col = pow(aces(col), vec3(1.0 / 2.2));
  frag = vec4(col * alpha, alpha);
}`;

const FLOOR_FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vNor; in vec2 vUV; in vec4 vLight;
uniform vec3 uCenter;
uniform float uRadius, uDark, uContact;
${SHADOW_FN}
out vec4 frag;
void main() {
  float d = length(vPos.xz - uCenter.xz);
  float fade = 1.0 - smoothstep(uRadius * 2.0, uRadius * 6.0, d);
  float a = (1.0 - shadowAt(vLight)) * uDark * fade;
  a = max(a, uContact * exp(-d * d / (uRadius * uRadius * 0.35)));
  frag = vec4(0.0, 0.0, 0.0, a);
}`;

const DEPTH_VS = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uMVP;
void main() { gl_Position = uMVP * vec4(aPos, 1.0); }`;
const DEPTH_FS = `#version 300 es
precision mediump float;
out vec4 o;
void main() { o = vec4(1.0); }`;

const SHADOW_SIZE = 2048;

export class Renderer3D {
  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = 2; this.canvas.height = 2;
    const gl = this.canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true, stencil: true, depth: true, preserveDrawingBuffer: true });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.lost = false;
    this.canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.lost = true; });
    this.main = this.program(VS, FS);
    this.floor = this.program(VS, FLOOR_FS);
    this.depth = this.program(DEPTH_VS, DEPTH_FS);
    this.gpu = new WeakMap();
    this.texs = new WeakMap();
    // the shadow map: depth + stencil (outlines are filled with the stencil there too)
    this.shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH24_STENCIL8, SHADOW_SIZE, SHADOW_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    this.shadowFb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // a 1x1 white texture for materials without a picture
    this.white = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
  }

  program(vs, fs) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error("3D shader: " + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("3D program: " + gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace(/\[0\]$/, "")] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }

  buffers(d) {
    let g = this.gpu.get(d);
    if (g) return g;
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const attr = (data, loc, size) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    attr(d.pos, 0, 3);
    if (d.nor) attr(d.nor, 1, 3); else gl.disableVertexAttribArray(1);
    if (d.uv) attr(d.uv, 2, 2); else gl.disableVertexAttribArray(2);
    if (d.idx) { const b = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, d.idx, gl.STATIC_DRAW); }
    gl.bindVertexArray(null);
    g = { vao, count: d.idx ? d.idx.length : d.pos.length / 3, indexed: !!d.idx, nor: !!d.nor, uv: !!d.uv };
    this.gpu.set(d, g);
    return g;
  }

  // src: an image / canvas (colours, sRGB) or { raw: Uint8Array, width, height } (a normal map, linear)
  texture(src) {
    let t = this.texs.get(src);
    if (t) return t;
    const gl = this.gl;
    t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (src.raw) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, src.width, src.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, src.raw);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    const af = gl.getExtension("EXT_texture_filter_anisotropic");
    if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    this.texs.set(src, t);
    return t;
  }

  drawArrays(d) {
    const gl = this.gl, g = this.buffers(d);
    gl.bindVertexArray(g.vao);
    if (!g.nor) gl.vertexAttrib3f(1, 0, 0, 1);
    if (!g.uv) gl.vertexAttrib2f(2, 0, 0);
    if (g.indexed) gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_INT, 0);
    else gl.drawArrays(gl.TRIANGLES, 0, g.count);
  }

  // A flat outline: the fan flips the stencil (odd = inside), then the cover draws where it is set and clears it.
  drawCap(cap, setMvp, cover) {
    const gl = this.gl;
    gl.enable(gl.STENCIL_TEST);
    gl.colorMask(false, false, false, false); gl.depthMask(false); gl.disable(gl.DEPTH_TEST);
    gl.stencilFunc(gl.ALWAYS, 0, 0xff); gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
    setMvp(true);
    this.drawArrays(cap.fanData || (cap.fanData = { pos: cap.fan }));
    gl.colorMask(!!cover, !!cover, !!cover, !!cover); gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
    gl.stencilFunc(gl.NOTEQUAL, 0, 0xff); gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
    setMvp(false);
    this.drawArrays(cap.cover);
    gl.disable(gl.STENCIL_TEST);
    gl.colorMask(true, true, true, true);
  }

  // scene: { items: [{ geo, model, own, face, side }], fovY, view, light: { dir, color }, fill,
  //          shadow: null | { dark, soft, floorY, center, radius, contact } }
  // face / side: { color: [r,g,b] linear, metal 0..1, rough 0..1, tex? }
  render(scene, W, H) {
    const gl = this.gl;
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    const proj = M4.persp(scene.fovY, W / H, 0.05, 600);
    const viewProj = M4.mul(proj, scene.view);
    // what each item draws, with its full model matrix
    const draws = [];
    for (const it of scene.items) for (const pr of it.geo.prims) {
      const model = pr.matrix ? M4.mul(it.model, pr.matrix) : it.model;
      draws.push({ it, pr, model, nm: M4.normal(model) });
    }
    // light camera around the objects
    let lightVP = M4.ident(), depthRange = 1;
    const sh = scene.shadow;
    if (sh) {
      const L = scene.light.dir, c = sh.center, R = sh.radius * 1.15;
      const eye = [c[0] + L[0] * (R + 4), c[1] + L[1] * (R + 4), c[2] + L[2] * (R + 4)];
      const far = R * 2 + 4 + 40;
      depthRange = far - 0.1;
      lightVP = M4.mul(M4.ortho(-R, R, -R, R, 0.1, far), M4.lookAt(eye, c, [0, 1, 0]));
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFb);
      gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
      gl.clearDepth(1); gl.clearStencil(0); gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2.0, 4.0);
      gl.useProgram(this.depth.p);
      for (const d of draws) {
        const mvp = M4.mul(lightVP, d.model);
        if (d.pr.kind === "cap") this.drawCap(d.pr, () => gl.uniformMatrix4fv(this.depth.u.uMVP, false, mvp), false);
        else { gl.uniformMatrix4fv(this.depth.u.uMVP, false, mvp); this.drawArrays(d.pr); }
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    const shadowSoft = sh ? 0.0015 + (sh.soft || 0) * 0.00045 : 0;

    // the floor's shadow first (it writes no depth, so the object covers it)
    if (sh) {
      const f = this.floor, size = sh.radius * 14, c = sh.center, y = sh.floorY;
      this.floorQuad = this.floorQuad || { pos: new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, -1, 1, 0, 1, -1, 0, 1]) };
      gl.useProgram(f.p);
      const model = M4.mul(M4.trans(c[0], y, c[2]), M4.scale(size, 1, size));
      gl.uniformMatrix4fv(f.u.uModel, false, model);
      gl.uniformMatrix4fv(f.u.uViewProj, false, viewProj);
      gl.uniformMatrix4fv(f.u.uLightVP, false, lightVP);
      gl.uniformMatrix3fv(f.u.uNormal, false, M4.normal(model).n);
      gl.uniform1i(f.u.uShadow, 1);
      gl.uniform1f(f.u.uShadowSoft, shadowSoft * 1.6);
      gl.uniform1f(f.u.uBias, (sh.radius * 0.004) / depthRange);
      gl.uniform3fv(f.u.uCenter, c);
      gl.uniform1f(f.u.uRadius, sh.foot || sh.radius);
      gl.uniform1f(f.u.uDark, sh.dark);
      gl.uniform1f(f.u.uContact, sh.contact || 0);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false); gl.disable(gl.CULL_FACE);
      this.drawArrays(this.floorQuad);
      gl.depthMask(true);
    }

    const m = this.main;
    gl.useProgram(m.p);
    gl.uniformMatrix4fv(m.u.uViewProj, false, viewProj);
    gl.uniformMatrix4fv(m.u.uLightVP, false, lightVP);
    gl.uniform3fv(m.u.uLightDir, scene.light.dir);
    gl.uniform3fv(m.u.uLightCol, scene.light.color);
    gl.uniform3fv(m.u.uFill, scene.fill);
    gl.uniform1i(m.u.uShadow, 1);
    gl.uniform1i(m.u.uTex, 0);
    gl.uniform1i(m.u.uNmap, 2);
    gl.uniform1i(m.u.uUseShadow, sh ? 1 : 0);
    gl.uniform1f(m.u.uShadowSoft, shadowSoft);
    gl.uniform1f(m.u.uBias, sh ? (sh.radius * 0.012) / depthRange : 0);
    const setMat = (d) => {
      const { it, pr } = d;
      let mt;
      if (pr.role === "own" && it.own && pr.mat) mt = pr.mat;
      else if (pr.role === "side") mt = it.side || it.face;
      else mt = it.face;
      const tex = pr.role === "own" ? (it.own ? pr.mat?.tex : null) : pr.tex && it.own ? pr.tex : null;
      gl.uniform3fv(m.u.uColor, (mt.color || [1, 1, 1]).slice(0, 3));
      gl.uniform1f(m.u.uMetal, mt.metal ?? 0);
      gl.uniform1f(m.u.uRough, mt.rough ?? 0.5);
      gl.uniform1f(m.u.uAlpha, pr.role === "own" && it.own ? (pr.mat?.color?.[3] ?? 1) : 1);
      gl.uniform1f(m.u.uCutoff, pr.role === "own" && it.own && pr.mat?.cutoff ? pr.mat.cutoff : 0);
      const blend = pr.role === "own" && it.own && pr.mat?.blend;
      gl.uniform1i(m.u.uBlend, blend ? 1 : 0);
      const two = pr.role === "own" && pr.mat?.twoSided;
      gl.uniform1i(m.u.uTwoSided, two ? 1 : 0);
      if (pr.role === "own" && pr.mat && !pr.mat.twoSided && pr.cull) { gl.enable(gl.CULL_FACE); gl.frontFace(d.nm.flip ? gl.CW : gl.CCW); }
      else { gl.disable(gl.CULL_FACE); gl.frontFace(d.nm.flip ? gl.CW : gl.CCW); }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex ? this.texture(tex) : this.white);
      gl.uniform1i(m.u.uUseTex, tex ? 1 : 0);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, pr.nmap ? this.texture(pr.nmap) : this.white);
      gl.uniform1i(m.u.uUseNmap, pr.nmap ? 1 : 0);
      gl.uniform1f(m.u.uMirror, pr.mirrorU || -1);
      gl.uniform1f(m.u.uCapSign, pr.capSign || 1);
      return blend;
    };
    const setModel = (d) => {
      gl.uniformMatrix4fv(m.u.uModel, false, d.model);
      gl.uniformMatrix3fv(m.u.uNormal, false, d.nm.n);
    };
    const later = [];
    gl.disable(gl.BLEND);
    for (const d of draws) {
      if (d.pr.role === "own" && d.it.own && d.pr.mat?.blend) { later.push(d); continue; }
      setMat(d); setModel(d);
      if (d.pr.kind === "cap") this.drawCap(d.pr, () => {}, true);
      else this.drawArrays(d.pr);
    }
    if (later.length) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      for (const d of later) { setMat(d); setModel(d); this.drawArrays(d.pr); }
      gl.depthMask(true); gl.disable(gl.BLEND);
    }
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(null);
    return this.canvas;
  }
}

let shared = null, failed = false;
// The one renderer of the page (null when the browser has no WebGL2).
export function renderer3d() {
  if (shared && !shared.lost) return shared;
  if (failed) return null;
  try { shared = new Renderer3D(); } catch (e) { console.warn(e.message); failed = true; shared = null; }
  return shared;
}
