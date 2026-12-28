// Builds WebGL programs without making the page wait: all of them are handed to the graphics driver at
// once (it builds them side by side), and the result is asked for only when it is needed or ready.
export function startProgram(gl, vs, fs) {
  const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram(), a = mk(gl.VERTEX_SHADER, vs), b = mk(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(prog, a); gl.attachShader(prog, b);
  gl.bindAttribLocation(prog, 0, "pos");
  gl.linkProgram(prog);
  const ext = gl.getExtension("KHR_parallel_shader_compile");
  return {
    prog,
    // false while the driver is still building it (a browser that cannot say: true, finish() waits then)
    done: () => !ext || !!gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR),
    finish() {
      if (gl.getProgramParameter(prog, gl.LINK_STATUS) || gl.isContextLost()) return prog;
      throw new Error(gl.getShaderInfoLog(a) || gl.getShaderInfoLog(b) || gl.getProgramInfoLog(prog) || "shader");
    },
  };
}
