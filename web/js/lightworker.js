// Draws the pictures of light leaks (fx.js) ahead, away from the page's own thread: one takes 20-80 ms,
// too long for a frame while playing. In: {key, L, p}. Out: {key, pic: ImageBitmap | null}.
import { lightPicture } from "./fx.js";
onmessage = ({ data }) => {
  let pic = null;
  try { pic = lightPicture(data.L, data.p).transferToImageBitmap(); } catch { /* the page draws it itself */ }
  postMessage({ key: data.key, pic }, pic ? [pic] : []);
};
