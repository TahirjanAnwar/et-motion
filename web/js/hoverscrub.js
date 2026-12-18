// Hover scrub, like the big editors: moving the mouse across a clip's picture shows that part of the
// clip (left edge = its start, right edge = its end), without clicking or opening it. A thin line
// shows where. The video is made only while the mouse is over the picture and let go after.
export function hoverScrub(box, url) {
  let v = null, bar = null, frac = 0, busy = false;
  const seek = () => {
    if (!v || busy || !(v.duration > 0)) return;
    const tm = Math.min(v.duration - 0.04, Math.max(0, frac * v.duration));
    if (Math.abs(v.currentTime - tm) < 0.02) return;
    busy = true;
    v.currentTime = tm;
  };
  const stop = () => {
    if (!v) return;
    v.pause(); v.removeAttribute("src"); v.load(); v.remove(); bar.remove();
    v = null; bar = null; busy = false;
    box.classList.remove("hs-on");
  };
  box.addEventListener("pointerenter", () => {
    if (v) return;
    v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.className = "hs-video";
    bar = document.createElement("i"); bar.className = "hs-bar";
    v.addEventListener("loadedmetadata", seek);
    v.addEventListener("seeked", () => { busy = false; seek(); });
    v.addEventListener("loadeddata", () => box.classList.add("hs-on"));
    v.addEventListener("error", stop);            // a kind the browser cannot show: keep the picture
    v.src = url;
    box.append(v, bar);
  });
  box.addEventListener("pointermove", (e) => {
    if (!v) return;
    const r = box.getBoundingClientRect();
    frac = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    bar.style.left = (frac * 100).toFixed(2) + "%";
    seek();
  });
  box.addEventListener("pointerleave", stop);
  return stop;
}
