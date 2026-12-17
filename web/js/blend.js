// Blend modes for clips on the upper video tracks (V2, V3 ...), like other editors (Opacity → Blend Mode).
// Shared by the preview shader (number = index in BLEND_MODES) and the export (FFmpeg).
export const BLEND_GROUPS = [
  ["normal", "dissolve"],
  ["darken", "multiply", "colorBurn", "linearBurn", "darkerColor"],
  ["lighten", "screen", "colorDodge", "linearDodge", "lighterColor"],
  ["overlay", "softLight", "hardLight", "vividLight", "linearLight", "pinLight", "hardMix"],
  ["difference", "exclusion", "subtract", "divide"],
  ["hue", "saturation", "color", "luminosity"],
];
export const BLEND_MODES = BLEND_GROUPS.flat();
export const blendIndex = (id) => Math.max(0, BLEND_MODES.indexOf(id || "normal"));

// Per-channel formulas (A = the clip, B = what is below it, both 0..1) for FFmpeg's lut2 on RGB.
// The preview shader in gl.js uses the same maths.
export const SEPARABLE = {
  darken: "min(A,B)",
  multiply: "A*B",
  colorBurn: "if(gte(B,1),1,if(lte(A,0),0,max(0,1-(1-B)/A)))",
  linearBurn: "max(0,A+B-1)",
  lighten: "max(A,B)",
  screen: "1-(1-A)*(1-B)",
  colorDodge: "if(lte(B,0),0,if(gte(A,1),1,min(1,B/(1-A))))",
  linearDodge: "min(1,A+B)",
  overlay: "if(lt(B,0.5),2*A*B,1-2*(1-A)*(1-B))",
  softLight: "if(lte(A,0.5),B-(1-2*A)*B*(1-B),B+(2*A-1)*(if(lte(B,0.25),((16*B-12)*B+4)*B,sqrt(B))-B))",
  hardLight: "if(lt(A,0.5),2*A*B,1-2*(1-A)*(1-B))",
  vividLight: "if(lte(A,0.5),if(gte(B,1),1,if(lte(A,0),0,max(0,1-(1-B)/(2*A)))),if(lte(B,0),0,if(gte(A,1),1,min(1,B/(2*(1-A))))))",
  linearLight: "clip(B+2*A-1,0,1)",
  pinLight: "if(lt(A,0.5),min(B,2*A),max(B,2*A-1))",
  hardMix: "if(gte(A+B,1),1,0)",
  difference: "abs(A-B)",
  exclusion: "A+B-2*A*B",
  subtract: "max(0,B-A)",
  divide: "if(lte(A,0),if(lte(B,0),0,1),min(1,B/A))",
};

// lut2 expression for 10-bit inputs (x = the clip, y = below).
export function lut2Expr(mode) {
  const f = SEPARABLE[mode];
  if (!f) return null;
  return `clip(round((${f.replace(/A/g, "(x/1023)").replace(/B/g, "(y/1023)")})*1023),0,1023)`;
}

// How a mode is made in the export: "normal", "dissolve", "rgb" (lut2), "pick" (darker / lighter colour,
// by brightness), "planes" (luminosity / colour: planes copied) or "polar" (hue / saturation).
export function blendKind(mode) {
  if (!mode || mode === "normal") return "normal";
  if (mode === "dissolve") return "dissolve";
  if (SEPARABLE[mode]) return "rgb";
  if (mode === "darkerColor" || mode === "lighterColor") return "pick";
  if (mode === "luminosity" || mode === "color") return "planes";
  return "polar";
}
