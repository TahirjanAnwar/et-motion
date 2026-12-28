// The colour scopes away from the page's own thread: reading a picture back and drawing them takes
// 30 ms and more, which made playback stutter while they were shown.
// First {cvs} (the four canvases, OffscreenCanvas), then {pic: ImageBitmap, font} per picture; answers "done".
import { drawScopes, SCOPE_W, SCOPE_H } from "./scopedraw.js";
let cvs = null;
const small = new OffscreenCanvas(SCOPE_W, SCOPE_H), g = small.getContext("2d", { willReadFrequently: true });
onmessage = ({ data }) => {
  if (data.cvs) { cvs = data.cvs; return; }
  g.drawImage(data.pic, 0, 0, SCOPE_W, SCOPE_H);
  data.pic.close();
  try { drawScopes(cvs, g.getImageData(0, 0, SCOPE_W, SCOPE_H).data, data.font); } catch (e) { console.warn("scopes", e); }
  postMessage("done");
};
