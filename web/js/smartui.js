// Remove Background, Remove Object, Replace Sky and Cinematic Light (the page side): starts the
// server's work and follows it, sets clip.matte / erase / sky / relight, offers to download an AI
// model the first time, and shows the Remove Object shape and the lights on the Program monitor
// (drag them) while Effect Controls is open. What the results look like is in aifx.js (shared with
// the export).
import { t } from "./i18n.js";
import { h, toast, modal } from "./dialogs.js";
import { get, post, waitJob } from "./api.js";
import { MATTE_DEFAULT, ERASE_DEFAULT, SKY_DEFAULT, RELIGHT_DEFAULT, LIGHT_LOOKS, aiRange, relightOf } from "./aifx.js";
import { videoClips } from "./motion.js";
import { srcTimeOf } from "./keyframes.js";
import { sourceMapper } from "./tracker.js";

// "clipId:matte" | "clipId:erase" → {p (0..1), msg, error}: work running now
export const aiRuns = new Map();
const listeners = new Set();
export const onAiRun = (fn) => listeners.add(fn);
const tell = (why) => { for (const fn of listeners) fn(why); };

// True when result `key` ("seq": Remove Background / Object, "stab": Stabilize) is not on the server
// (one made by an older version of the app counts as not made). Asked once per result; the answer
// comes later (then onAiRun listeners hear it).
const seqKnown = new Map();
export const seqOk = (key) => seqKnown.set(key, "ok");
export function seqMissing(projectId, mediaId, key, kind = "seq") {
  if (!key) return false;
  const s = seqKnown.get(key);
  if (s) return s === "missing";
  seqKnown.set(key, "asking");
  get(`/api/projects/${projectId}/${kind}/${mediaId}/${key}`).then(() => "ok", () => "missing")
    .then((v) => { if (seqKnown.get(key) !== "asking") return; seqKnown.set(key, v); if (v === "missing") tell("seq"); });
  return false;
}

// Asks to download AI model id when it is not here yet. True when it is ready.
export async function ensureModel(id, onProgress) {
  const info = (await get("/api/ai")).models[id];
  if (!info || info.ready) return !!info;
  const m = modal(t("aiModelTitle"));
  m.body.append(
    h("p", {}, t("aiModelText", { name: info.name, mb: Math.round(info.size / 1048576) })),
    h("p", { class: "hint small", dir: "ltr" }, `${info.source} · ${info.license}`),
    h("div", { class: "row end" },
      h("button", { onclick: () => m.close(false) }, t("cancel")),
      h("button", { class: "primary", onclick: () => m.close(true) }, t("download"))));
  if (!(await m.done)) return false;
  const r = await post("/api/ai/download", { model: id });
  if (r.job) await waitJob(r.job, (j) => onProgress?.(j.progress || 0));
  toast(t("aiModelReady", { name: info.name }), "info");
  return true;
}

const mediaOf = (store, clipId) => {
  const f = store.findClip(clipId);
  const m = f && store.project.media[f.clip.media];
  return m?.kind === "video" ? { f, m } : null;
};

// Remove Background: cuts the people out of the clip's used part (again, keeping the settings).
export async function matteClip(app, clipId) {
  const { store, viewer } = app;
  const x = mediaOf(store, clipId);
  if (!x) return;
  const [a, b] = aiRange(x.f.clip, x.m);
  const k = clipId + ":matte";
  const show = (p, msg) => { aiRuns.set(k, { p, msg }); tell(); };
  show(0);
  try {
    const url = `/api/projects/${store.project.id}/matte`;
    let r = await post(url, { media: x.m.id, a, b });
    if (r.need) {
      if (!(await ensureModel(r.need, (p) => show(p, t("aiDownloading"))))) { aiRuns.delete(k); tell(); return; }
      r = await post(url, { media: x.m.id, a, b });
    }
    store.change(() => {
      const g = store.findClip(clipId);
      if (g) g.clip.matte = { ...MATTE_DEFAULT, ...(g.clip.matte || {}), on: true, key: r.key, a, b };
    }, { label: t("removeBg") });
    seqKnown.set(r.key, "ok");
    if (r.job) await waitJob(r.job, (j) => show(j.progress || 0, j.message));
    viewer.seqs.delete(r.key);
    seqKnown.delete(r.key);
    viewer.requestDraw();
    aiRuns.delete(k); tell();
  } catch (e) {
    aiRuns.set(k, { p: 0, error: e.cancelled ? t("cancelled") : e.message }); tell();
    if (!e.cancelled) toast(t("removeBg") + ": " + e.message, "error", 7000);
  }
}

// Replace Sky / Cinematic Light depth: the server's work over the clip's used part (kind "sky" or
// "depth"), then set(clip, key, a, b) puts the result on the clip.
async function aiWork(app, clipId, kind, label, set) {
  const { store, viewer } = app;
  const x = mediaOf(store, clipId);
  if (!x) return;
  const [a, b] = aiRange(x.f.clip, x.m);
  const k = clipId + ":" + kind;
  const show = (p, msg) => { aiRuns.set(k, { p, msg }); tell(); };
  show(0);
  try {
    const url = `/api/projects/${store.project.id}/${kind}`;
    let r = await post(url, { media: x.m.id, a, b });
    if (r.need) {
      if (!(await ensureModel(r.need, (p) => show(p, t("aiDownloading"))))) { aiRuns.delete(k); tell(); return; }
      r = await post(url, { media: x.m.id, a, b });
    }
    store.change(() => { const g = store.findClip(clipId); if (g) set(g.clip, r.key, a, b); }, { label });
    seqKnown.set(r.key, "ok");
    if (r.job) await waitJob(r.job, (j) => show(j.progress || 0, j.message));
    viewer.seqs.delete(r.key);
    seqKnown.delete(r.key);
    viewer.requestDraw();
    aiRuns.delete(k); tell();
  } catch (e) {
    aiRuns.set(k, { p: 0, error: e.cancelled ? t("cancelled") : e.message }); tell();
    if (!e.cancelled) toast(label + ": " + e.message, "error", 7000);
  }
}

// Replace Sky: finds the sky in the clip's used part (again, keeping the settings).
export async function skyClip(app, clipId) {
  if (!app.store.findClip(clipId)?.clip.sky?.src) await skySource(app, clipId, SKY_DEFAULT.src, { undo: false });
  return aiWork(app, clipId, "sky", t("replaceSky"), (c, key, a, b) => { c.sky = { ...SKY_DEFAULT, ...(c.sky || {}), on: true, key, a, b }; });
}
// The sky picture: "preset:<id>" or "media:<id>" (its average colour and shape come from the server).
export async function skySource(app, clipId, src, { undo = true } = {}) {
  const { store } = app, pid = store.project.id;
  try {
    const info = src.startsWith("media:") ? await get(`/api/projects/${pid}/skyinfo/${src.slice(6)}`) : await get(`/api/skies/${encodeURIComponent(src.slice(7))}`);
    store.change(() => {
      const g = store.findClip(clipId);
      if (g) g.clip.sky = { ...SKY_DEFAULT, ...(g.clip.sky || {}), on: g.clip.sky?.on ?? true, src, mean: info.mean, aspect: info.aspect };
    }, undo ? { label: t("skyPicture") } : { undo: false });
  } catch (e) { toast(t("replaceSky") + ": " + e.message, "error", 7000); }
}
export function skySelected(app) {
  const vids = videoClips(app.store);
  if (!vids.length) { toast(t("selectVideoClip"), "info"); return; }
  app.layout.show("ec");
  for (const v of vids) skyClip(app, v.clip.id);
}

// Cinematic Light: puts the lights on the clip (flat light: works at once); depth makes them follow
// the shapes in the picture (found by the server, once).
export function lightSelected(app) {
  const { store, layout } = app;
  const vids = videoClips(store);
  if (!vids.length) { toast(t("selectVideoClip"), "info"); return; }
  store.change(() => {
    for (const v of vids) {
      const g = store.findClip(v.clip.id);
      if (g && !g.clip.relight) g.clip.relight = structuredClone(RELIGHT_DEFAULT);
      else if (g) g.clip.relight.on = true;
    }
  }, { label: t("relight") });
  layout.show("ec");
}
export const depthClip = (app, clipId) => aiWork(app, clipId, "depth", t("findDepth"), (c, key, a, b) => {
  c.relight = { ...structuredClone(RELIGHT_DEFAULT), ...(c.relight || {}), key, a, b };
});
// A look: the lights, ambient, rays and haze of LIGHT_LOOKS[id] (the depth result stays).
export function lightLook(cl, id) {
  const L = LIGHT_LOOKS[id];
  if (!L) { cl.relight = { ...cl.relight, look: "custom" }; return; }
  cl.relight = { ...cl.relight, ...structuredClone(L), look: id };
}

export function matteSelected(app) {
  const vids = videoClips(app.store);
  if (!vids.length) { toast(t("selectVideoClip"), "info"); return; }
  app.layout.show("ec");
  for (const v of vids) matteClip(app, v.clip.id);
}

// Remove Object, step 1: puts the shape on the clip (in the middle of the picture, at the playhead)
// and opens Effect Controls, where Remove starts the work.
export function eraseStart(app) {
  const { store, viewer, layout } = app;
  const vids = videoClips(store);
  if (vids.length !== 1) { toast(t("selectOneVideoClip"), "info"); return; }
  const c = vids[0].clip;
  const tl = Math.min(c.start + c.dur - 1e-3, Math.max(c.start, viewer.t));
  if (viewer.t !== tl) viewer.seek(tl);
  if (!c.erase) {
    store.change(() => {
      const g = store.findClip(c.id);
      if (g) g.clip.erase = { ...structuredClone(ERASE_DEFAULT), tr: Math.round(srcTimeOf(g.clip, tl) * 1e4) / 1e4, key: null };
    }, { label: t("removeObj") });
  }
  layout.show("ec");
}

// The clip's track point 1 as {t: [source times], p: [[x, y] as parts of the picture]}, or null.
export function trackPath(c, m) {
  const res = c.track?.res || {}, fps = m.fps || 25;
  const frames = Object.keys(res).map(Number).filter((f) => res[f]?.[0]).sort((a, b) => a - b);
  if (frames.length < 2) return null;
  return { t: frames.map((f) => f / fps), p: frames.map((f) => [res[f][0][0] / (m.width || 1920), res[f][0][1] / (m.height || 1080)]) };
}

// Remove Object, step 2: paints the shape out of the clip's used part.
export async function eraseClip(app, clipId) {
  const { store, viewer } = app;
  const x = mediaOf(store, clipId);
  const er = x?.f.clip.erase;
  if (!er) return;
  const [a, b] = aiRange(x.f.clip, x.m);
  const k = clipId + ":erase";
  const show = (p, msg) => { aiRuns.set(k, { p, msg }); tell(); };
  show(0);
  try {
    const track = er.move === "track" ? trackPath(x.f.clip, x.m) : null;
    if (er.move === "track" && !track) throw new Error(t("eraseNoTrack"));
    // painting what no frame shows needs LaMa: offered once (without it, a plain fill is used)
    const info = (await get("/api/ai")).models.lama;
    if (info && !info.ready && !localStorage.getItem("etm-lama-no")) {
      const ok = await ensureModel("lama", (p) => show(p, t("aiDownloading")));
      if (!ok) localStorage.setItem("etm-lama-no", "1");
    }
    const r = await post(`/api/projects/${store.project.id}/erase`, { media: x.m.id, a, b, shape: er.shape, feather: er.feather, move: er.move, tr: er.tr, track });
    store.change(() => {
      const g = store.findClip(clipId);
      if (g?.clip.erase) g.clip.erase = { ...g.clip.erase, on: true, key: r.key, a, b };
    }, { label: t("removeObj") });
    seqKnown.set(r.key, "ok");
    if (r.job) await waitJob(r.job, (j) => show(j.progress || 0, j.message));
    viewer.seqs.delete(r.key);
    seqKnown.delete(r.key);
    const meta = await get(`/api/projects/${store.project.id}/seq/${x.m.id}/${r.key}`).catch(() => null);
    viewer.requestDraw();
    aiRuns.set(k, { done: true, painted: meta?.painted || 0, ai: meta?.device !== "none" }); tell();
    setTimeout(() => { if (aiRuns.get(k)?.done) { aiRuns.delete(k); tell(); } }, 8000);
  } catch (e) {
    aiRuns.set(k, { p: 0, error: e.cancelled ? t("cancelled") : e.message }); tell();
    if (!e.cancelled) toast(t("removeObj") + ": " + e.message, "error", 7000);
  }
}

// ---------- the shape on the Program monitor ----------
const SVG = "http://www.w3.org/2000/svg";
const s = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };

export class EraseOverlay {
  constructor(store, { viewer, layout }) {
    this.store = store; this.viewer = viewer; this.layout = layout;
    this.svg = s("svg", { class: "trk-ov ers-ov" });
    viewer.wrap.append(this.svg);
    for (const ev of ["select", "change", "load"]) store.on(ev, () => this.draw());
    viewer.onTime(() => this.draw());
    layout.onTab(() => this.draw());
    window.addEventListener("resize", () => this.draw());
  }

  target() {
    const sel = this.store.selected();
    if (sel.length !== 1) return null;
    const { clip, track } = sel[0];
    const m = this.store.project?.media[clip.media];
    return clip.erase && m?.kind === "video" ? { clip, track, media: m } : null;
  }

  // The shape's centre now (source pixels): as drawn, or moved along the track.
  centre(c, m) {
    const sh = c.erase.shape, mw = m.width || 1920, mh = m.height || 1080;
    let x = sh.x * mw, y = sh.y * mh;
    if (c.erase.move === "track") {
      const res = c.track?.res || {}, fps = m.fps || 25;
      const a = res[Math.round(c.erase.tr * fps)]?.[0], b = res[Math.round(srcTimeOf(c, this.viewer.t) * fps)]?.[0];
      if (a && b) { x += b[0] - a[0]; y += b[1] - a[1]; }
    }
    return [x, y];
  }

  draw() {
    const svg = this.svg;
    svg.replaceChildren();
    const sel = this.layout.isShown("ec") && this.target();
    const c = sel?.clip, tl = this.viewer.t;
    if (!sel || tl < c.start || tl >= c.start + c.dur || c.erase.on === false) { svg.style.display = "none"; return; }
    const ps = this.store.project.settings, m = sel.media;
    svg.style.display = "";
    svg.setAttribute("viewBox", `0 0 ${ps.width} ${ps.height}`);
    const mp = sourceMapper(this.store.project, c, sel.track, m, tl);
    const px = ps.width / Math.max(1, this.viewer.wrap.clientWidth);
    const er = c.erase, sh = er.shape, mw = m.width || 1920, mh = m.height || 1080;
    const [sx, sy] = this.centre(c, m);
    const [cx, cy] = mp.to(sx, sy);
    const rx = (sh.w / 2) * mw * mp.k, ry = (sh.h / 2) * mh * mp.k;
    const fp = (er.feather / 100) * 0.06 * mh * mp.k;
    const elsewhere = er.move === "scene" && Math.abs(srcTimeOf(c, tl) - er.tr) > 0.5 / (m.fps || 25);
    const col = er.key ? "#7fd1ff" : "#ff5a7a";
    const shape = (grow, attrs) => (sh.kind === "box"
      ? s("rect", { x: cx - rx - grow, y: cy - ry - grow, width: 2 * (rx + grow), height: 2 * (ry + grow), rx: grow, ...attrs })
      : s("ellipse", { cx, cy, rx: rx + grow, ry: ry + grow, ...attrs }));
    const line = { fill: "none", stroke: col, "stroke-width": 1.5 * px, ...(elsewhere ? { "stroke-dasharray": `${6 * px} ${4 * px}` } : {}) };
    const g = s("g", {});
    g.append(shape(fp, { ...line, "stroke-width": px, "stroke-dasharray": `${3 * px} ${4 * px}`, opacity: 0.7 }), shape(0, line));
    const hit = shape(0, { fill: er.key ? "transparent" : "rgba(255,90,122,0.12)", class: "trk-move" });
    g.append(hit);
    const hs = 8 * px;
    const corner = (dx, dy) => { const el = s("rect", { x: cx + dx * rx - hs / 2, y: cy + dy * ry - hs / 2, width: hs, height: hs, fill: col, class: "trk-size" }); g.append(el); return el; };
    svg.append(g);
    this.dragger(hit, c.id, "move", mp);
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) this.dragger(corner(dx, dy), c.id, "size", mp);
  }

  // Moving or sizing the shape (as seen now: the shape's frame becomes this one; the old result goes).
  dragger(el, clipId, what, mp) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      this.viewer.pause();
      const svg = this.svg;
      const toSrc = (ev) => { const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const q = pt.matrixTransform(svg.getScreenCTM().inverse()); return mp.from(q.x, q.y); };
      const f = this.store.findClip(clipId), m = this.store.project.media[f.clip.media];
      const mw = m.width || 1920, mh = m.height || 1080;
      const [cx, cy] = this.centre(f.clip, m);
      const [x0, y0] = toSrc(e);
      const tr = Math.round(srcTimeOf(f.clip, this.viewer.t) * 1e4) / 1e4;
      const snap = this.store.beginEdit();
      const mv = (ev) => {
        const [x, y] = toSrc(ev);
        this.store.change(() => {
          const g = this.store.findClip(clipId);
          if (!g?.clip.erase) return;
          const sh = { ...g.clip.erase.shape };
          if (what === "move") { sh.x = (cx + x - x0) / mw; sh.y = (cy + y - y0) / mh; }
          else { sh.x = cx / mw; sh.y = cy / mh; sh.w = Math.max(0.01, (2 * Math.abs(x - cx)) / mw); sh.h = Math.max(0.01, (2 * Math.abs(y - cy)) / mh); }
          for (const k of ["x", "y", "w", "h"]) sh[k] = Math.round(sh[k] * 1e4) / 1e4;
          g.clip.erase = { ...g.clip.erase, shape: sh, tr, key: null };
        }, { undo: false });
      };
      // on the window: the shape is drawn again (new elements) at every move
      const up = () => {
        window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up);
        this.store.endEdit(snap, t("removeObj"));
      };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    });
  }
}

// ---------- the lights on the Program monitor ----------
export class LightOverlay {
  constructor(store, { viewer, layout }) {
    this.store = store; this.viewer = viewer; this.layout = layout;
    this.svg = s("svg", { class: "trk-ov light-ov" });
    viewer.wrap.append(this.svg);
    for (const ev of ["select", "change", "load"]) store.on(ev, () => this.draw());
    viewer.onTime(() => this.draw());
    layout.onTab(() => this.draw());
    window.addEventListener("resize", () => this.draw());
  }

  target() {
    const sel = this.store.selected();
    if (sel.length !== 1) return null;
    const { clip, track } = sel[0];
    const m = this.store.project?.media[clip.media];
    return relightOf(clip) && m?.kind === "video" ? { clip, track, media: m } : null;
  }

  draw() {
    const svg = this.svg;
    svg.replaceChildren();
    const sel = this.layout.isShown("ec") && this.target();
    const c = sel?.clip, tl = this.viewer.t;
    if (!sel || tl < c.start || tl >= c.start + c.dur) { svg.style.display = "none"; return; }
    const ps = this.store.project.settings, m = sel.media, mw = m.width || 1920, mh = m.height || 1080;
    svg.style.display = "";
    svg.setAttribute("viewBox", `0 0 ${ps.width} ${ps.height}`);
    const mp = sourceMapper(this.store.project, c, sel.track, m, tl);
    const px = ps.width / Math.max(1, this.viewer.wrap.clientWidth);
    const r = relightOf(c);
    r.lights.forEach((l, i) => {
      if (l.on === false) return;
      const [cx, cy] = mp.to(l.x * mw, l.y * mh);
      const g = s("g", { class: "trk-move" });
      const rr = 11 * px;
      if (l.kind === "lamp") g.append(s("circle", { cx, cy, r: Math.max(rr * 2, (0.05 + (l.size / 100) * 1.2) * mh * mp.k * 0.5), fill: "none", stroke: l.color, "stroke-width": px, "stroke-dasharray": `${3 * px} ${4 * px}`, opacity: 0.6 }));
      else for (let a = 0; a < 8; a++) {
        const an = (a * Math.PI) / 4;
        g.append(s("line", { x1: cx + Math.cos(an) * rr * 1.3, y1: cy + Math.sin(an) * rr * 1.3, x2: cx + Math.cos(an) * rr * 1.9, y2: cy + Math.sin(an) * rr * 1.9, stroke: l.color, "stroke-width": 2 * px }));
      }
      g.append(s("circle", { cx, cy, r: rr, fill: l.color, stroke: "#000", "stroke-width": px, opacity: 0.95 }));
      const tx = s("text", { x: cx, y: cy + 4 * px, "text-anchor": "middle", "font-size": 11 * px, fill: "#000", "font-weight": "700" });
      tx.textContent = String(i + 1);
      g.append(tx);
      svg.append(g);
      this.dragger(g, c.id, i, mp, mw, mh);
    });
  }

  dragger(el, clipId, i, mp, mw, mh) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      this.viewer.pause();
      const svg = this.svg;
      const toSrc = (ev) => { const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const q = pt.matrixTransform(svg.getScreenCTM().inverse()); return mp.from(q.x, q.y); };
      const snap = this.store.beginEdit();
      const mv = (ev) => {
        const [x, y] = toSrc(ev);
        this.store.change(() => {
          const g = this.store.findClip(clipId);
          if (!g?.clip.relight) return;
          const lights = relightOf(g.clip).lights.map((l) => ({ ...l }));
          lights[i].x = Math.round(Math.min(1.5, Math.max(-0.5, x / mw)) * 1e4) / 1e4;
          lights[i].y = Math.round(Math.min(1.5, Math.max(-0.5, y / mh)) * 1e4) / 1e4;
          g.clip.relight = { ...g.clip.relight, lights, look: "custom" };
        }, { undo: false });
      };
      const up = () => {
        window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up);
        this.store.endEdit(snap, t("moveLight"));
      };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    });
  }
}
