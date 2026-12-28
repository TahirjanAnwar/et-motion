// Bakes colour tables (grade.js bakeLut) away from the page's own thread, so a cut or a slider never
// waits for one. In: {key, stack, cubes: {path: cube}} (each .cube file is sent once). Out: {key, cube}.
import { bakeLut } from "./grade.js";
const cubes = new Map();
onmessage = ({ data }) => {
  for (const [k, v] of Object.entries(data.cubes || {})) cubes.set(k, v);
  let cube = null, error = "";
  try { cube = bakeLut(data.stack, (p) => cubes.get(p) || null); } catch (e) { error = String(e?.message || e); }
  postMessage({ key: data.key, cube, error }, cube ? [cube.data.buffer] : []);
};
