// Jobs bar, projects, export/preview rendering, phone and update dialogs.
import { canvasPng } from "./png.js";
import { prepare3d } from "./obj3d.js";
import { h, modal, toast, browse, confirmBox, promptBox } from "./dialogs.js";
import { get, post, api, waitJob } from "./api.js";
import { t } from "./i18n.js";
import { newClipId, overwrite } from "./store.js";
import { drawOverlays, loadFonts, overlayClips } from "./fx.js";
import { nestView, nestsIn, nestSig } from "./nest.js";
import { fmtTime } from "./timeline.js";
import { liveVfx, needsImage, vfxImageKey, drawVfxImage } from "./vfx.js";

// ---------- jobs bar ----------
export class JobsBar {
  constructor(el) { this.el = el; this.items = new Map(); }
  track(id, label) { this.items.set(id, { id, label, progress: 0, message: "" }); this.render(); }
  update(job) {
    const it = this.items.get(job.id);
    if (!it) return;
    Object.assign(it, { progress: job.progress, message: job.message, status: job.status });
    if (job.status !== "running") setTimeout(() => { this.items.delete(job.id); this.render(); }, job.status === "error" ? 6000 : 1200);
    if (job.status === "error") toast(job.error || t("failed"), "error", 8000);
    this.render();
  }
  render() {
    this.el.replaceChildren(...[...this.items.values()].map((it) => h("div", { class: "job" + (it.status === "error" ? " err" : "") },
      h("span", { class: "job-label" }, it.label), h("span", { class: "job-msg dim", dir: "ltr" }, it.message || ""),
      h("div", { class: "bar" }, h("div", { style: { width: Math.round((it.progress || 0) * 100) + "%" } })),
      it.status === "running" || !it.status ? h("button", { class: "icon-btn", title: t("cancel"), onclick: () => post(`/api/jobs/${it.id}/cancel`) }, "✕") : null)));
    this.el.style.display = this.items.size ? "" : "none";
  }
}

// ---------- rendering (export and exact preview) ----------
// Draws the overlay frames the server is missing and uploads them. Returns the overlay key.
// range: [t0, t1] when only part of the timeline is exported (only the pictures it needs are drawn).
export async function uploadOverlays(store, res, onProgress, isCancelled, range = null, still, view = null) {
  if (!view) {
    // the main sequence: nests it shows are made first (only the ones that changed)
    if (store.project.stack?.length) throw new Error(t("nestOpenFirst"));
    await ensureNests(store);
  }
  await store.save();
  const p = view || store.project;
  const prep = await post(`/api/projects/${p.id}/render/prepare`, { res, range, still, tracks: view ? view.tracks : undefined });
  if (prep.missing.length) {
    await loadFonts();
    await prepare3d(p);
    const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(prep.W, prep.H) : Object.assign(document.createElement("canvas"), { width: prep.W, height: prep.H });
    const ctx = canvas.getContext("2d");
    const ov = overlayClips(p);
    const queue = [];
    let done = 0;
    for (const f of prep.missing) {
      if (isCancelled?.()) throw Object.assign(new Error("Cancelled"), { cancelled: true });
      ctx.clearRect(0, 0, prep.W, prep.H);
      drawOverlays(ctx, prep.W, prep.H, ov, f / prep.fps);
      // the picture is taken now; packing and sending it go on while the next frame is drawn
      const up = canvasPng(canvas, ctx)
        .then((blob) => fetch(`/api/projects/${p.id}/render/ov/${prep.key}/${f}`, { method: "PUT", body: blob }))
        .then((r) => { if (!r.ok) throw new Error("Upload failed"); done++; onProgress?.(done / prep.missing.length); });
      queue.push(up);
      if (queue.length >= 4) await queue.shift();
    }
    await Promise.all(queue);
  }
  await uploadVfx(p, prep.W, prep.H);
  return prep.key;
}

// The VFX page's drawn pictures (text, colour, picture, mask nodes) at the export size, the ones the
// server does not have yet.
async function uploadVfx(p, W, H) {
  const want = new Map();
  for (const tr of p.tracks) for (const c of tr.clips || []) for (const n of liveVfx(c)) {
    if (!needsImage(n)) continue;
    const mk = n.p?.src === "picture" ? p.media[n.p.media]?.key || "" : "";
    want.set(vfxImageKey(n, W, H, mk), n);
  }
  if (!want.size) return;
  const { missing } = await post(`/api/projects/${p.id}/render/vfx-missing`, { keys: [...want.keys()] });
  if (!missing.length) return;
  await loadFonts();
  const pics = new Map();
  for (const k of missing) {
    const n = want.get(k);
    if (n.p?.src !== "picture" || pics.has(n.p.media)) continue;
    const im = new Image();
    im.src = `/api/media/${p.id}/${n.p.media}`;
    try { await im.decode(); pics.set(n.p.media, im); } catch { pics.set(n.p.media, null); }
  }
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H });
  const ctx = canvas.getContext("2d");
  for (const k of missing) {
    if (!drawVfxImage(ctx, want.get(k), W, H, (id) => pics.get(id))) continue;
    const blob = await canvasPng(canvas, ctx);
    const r = await fetch(`/api/projects/${p.id}/render/vfx/${k}`, { method: "PUT", body: blob });
    if (!r.ok) throw new Error("Upload failed");
  }
}

// ---------- nested sequences ----------
let nestBar = null;
export function setNestJobs(bar) { nestBar = bar; }

// Makes the video file of a nest (picture and sound nests), and of the nests inside it first, when what
// it shows changed since it was last made. Graphics nests are drawn live and need nothing.
export async function renderNest(store, nid, seen = new Set()) {
  if (seen.has(nid)) return;
  seen.add(nid);
  const n0 = store.project.nests?.[nid];
  if (!n0?.tracks) return;                       // open right now: made when it is closed
  for (const inner of nestsIn(store.project, n0.tracks)) await renderNest(store, inner, seen);
  const p = store.project, n = p.nests[nid];
  if (n.kind === "graphics" || !n.tracks) return;
  const sig = nestSig(p, n.tracks);
  if (n.sig === sig && p.media[n.media] && !p.media[n.media].pending) return;
  // a copy: the nest may be opened (its tracks moved to the timeline) while it is being made
  const tracks = JSON.parse(JSON.stringify(n.tracks)), name = n.name, mid = n.media;
  await store.save();
  const label = t("makingNest", { name });
  const tmpId = "nest-" + nid;
  nestBar?.track(tmpId, label);
  let key;
  try { key = await uploadOverlays(store, p.settings.height, (q) => nestBar?.update({ id: tmpId, progress: q, message: t("drawingEffects"), status: "running" }), null, null, undefined, nestView(store.project, tracks)); }
  finally { nestBar?.update({ id: tmpId, progress: 1, status: "done" }); }
  const r = await whenFree(p.id, () => post(`/api/projects/${p.id}/nest/render`, { nid, media: mid, name, tracks, ovKey: key }));
  nestBar?.track(r.job, label);
  const done = await waitJob(r.job);
  store.change((pp) => {
    pp.media[mid] = done.media;
    if (pp.nests?.[nid]) pp.nests[nid].sig = done.sig;
  }, { undo: false });
  await store.save();
}

// Runs start(); while another render of the project is running (409), waits for it and tries again.
async function whenFree(pid, start) {
  for (let i = 0; ; i++) {
    try { return await start(); } catch (e) {
      if (e.status !== 409 || i > 20) throw e;
      const busy = (await get("/api/jobs")).find((j) => j.kind === "render" && j.project === pid && j.status === "running");
      if (busy) await waitJob(busy.id).catch(() => {}); else await new Promise((ok) => setTimeout(ok, 1000));
    }
  }
}

let nestRun = Promise.resolve();
// Makes every nest the shown sequence uses up to date (one at a time, in order).
export function ensureNests(store) {
  const run = nestRun.then(async () => {
    const p = store.project;
    if (!p?.nests) return;
    const seen = new Set();
    for (const nid of nestsIn(p, p.tracks)) await renderNest(store, nid, seen);
  });
  nestRun = run.catch(() => {});
  return run;
}

export async function startRender(store, jobsBar, { res, kind }) {
  const label = kind === "preview" ? t("makingPreview") : t("exporting");
  const tmpId = "ov-" + Date.now();
  jobsBar.track(tmpId, label);
  let key;
  try {
    key = await uploadOverlays(store, res, (q) => jobsBar.update({ id: tmpId, progress: q, message: t("drawingEffects"), status: "running" }));
  } finally { jobsBar.update({ id: tmpId, progress: 1, status: "done" }); }
  const r = await post(`/api/projects/${store.project.id}/render/start`, { res, kind, ovKey: key });
  jobsBar.track(r.job, label);
  return waitJob(r.job);
}

export function exportDialog(store, jobsBar, info) {
  const p = store.project;
  const m = modal(t("export"));
  let res = p.settings.height >= 2160 ? 2160 : p.settings.height;
  const opts = [[2160, "4K (2160p)"], [1080, "Full HD (1080p)"], [720, "720p"]].filter(([r]) => r <= Math.max(p.settings.height, p.settings.width));
  const status = h("div", { class: "export-status" });
  const sel = h("div", { class: "row wrap" }, ...opts.map(([r, label]) => {
    const b = h("button", { class: "choice" + (r === res ? " on" : ""), onclick: () => { res = r; sel.querySelectorAll(".choice").forEach((x) => x.classList.toggle("on", x === b)); } }, label);
    return b;
  }));
  const go = h("button", { class: "primary" }, t("startExport"));
  go.onclick = async () => {
    go.disabled = true;
    status.replaceChildren(h("div", { class: "dim" }, t("exportRunning")));
    try {
      const r = await startRender(store, jobsBar, { res, kind: "export" });
      status.replaceChildren(h("div", { class: "ok" }, t("exportDone", { s: r.seconds, w: r.width, h: r.height })),
        h("div", { class: "dim small", dir: "ltr" }, r.file),
        h("div", { class: "row" },
          r.url ? h("a", { class: "button", href: r.url, download: "" }, t("download")) : null,
          info.local ? h("button", { onclick: () => post(`/api/projects/${p.id}/reveal`) }, t("openFolder")) : null));
    } catch (e) {
      status.replaceChildren(h("div", { class: "error" }, e.cancelled ? t("cancelled") : e.message));
    } finally { go.disabled = false; }
  };
  m.body.append(h("p", { class: "dim" }, t("exportHelp")), sel, h("div", { class: "row end" }, go), status);
}

// ---------- phone ----------
export async function phoneDialog() {
  const m = modal(t("usePhone"));
  const body = h("div");
  m.body.append(h("p", { class: "dim" }, t("phoneHelp")), body);
  const draw = async () => {
    const info = await get("/api/phone");
    const sw = h("input", { type: "checkbox", checked: info.enabled });
    sw.onchange = async () => { await post("/api/phone", { enabled: sw.checked }); setTimeout(draw, 900); };
    body.replaceChildren(h("label", { class: "check" }, sw, h("span", {}, t("phoneOn"))));
    if (info.enabled && info.svg) {
      body.append(h("div", { class: "qr", html: info.svg }), h("div", { class: "dim small", dir: "ltr" }, info.url),
        h("p", { class: "small" }, t("phoneWifi")),
        h("button", { class: "small", onclick: async () => { if (await confirmBox(t("newLinkQ"))) { await post("/api/phone", { enabled: true, newKey: true }); setTimeout(draw, 900); } } }, t("newLink")));
    } else if (info.enabled && !info.ip) body.append(h("p", { class: "error" }, t("noWifi")));
  };
  draw();
}

// ---------- update ----------
// An installed copy (Windows installer / Mac app): the newest version from GitHub is downloaded (with
// a progress bar); Windows installs it and starts again (this window reloads), a Mac opens the dmg.
async function updateInstalled(r) {
  const mac = /Mac/.test(navigator.platform);
  if (r.error) { if (await confirmBox(t("updateCheckFailed"), t("openDownloadPage"))) await post("/api/open-releases"); return; }
  if (!r.available) { toast(t("upToDateV", { v: r.current }), "ok"); return; }
  if (!(await confirmBox(t(mac ? "updateMacQ" : "updateWinQ", { v: r.version, cur: r.current, mb: Math.round(r.size / 1048576) }), t("update")))) return;
  const m = modal(t("update") + " · " + r.version);
  const bar = h("div", { class: "upd-bar" }, h("div", { class: "upd-fill" })), msg = h("p", {}, t("downloadingUpdate"));
  m.body.append(msg, bar);
  const fill = bar.firstChild;
  try {
    const { job } = await post("/api/update");
    const res = await waitJob(job, (j) => { fill.style.width = Math.round((j.progress || 0) * 100) + "%"; });
    fill.style.width = "100%";
    if (res?.opened) {
      msg.textContent = t("macUpdateOpened");
      m.body.append(h("div", { class: "row end" }, h("button", { class: "primary", onclick: () => m.close() }, t("ok"))));
      return;
    }
    // Windows: the installer runs and starts the new version; this window reloads when it answers
    msg.textContent = t("installingUpdate");
    bar.classList.add("busy");
    const until = Date.now() + 5 * 60 * 1000;
    const look = async () => {
      try { const i = await get("/api/info"); if (i.version === r.version) { location.reload(); return; } } catch { /* not back yet */ }
      if (Date.now() < until) setTimeout(look, 2000);
      else msg.textContent = t("updateSlow");
    };
    setTimeout(look, 4000);
  } catch (e) { m.close(); toast(e.message, "error", 8000); }
}

export async function checkUpdate(button) {
  try {
    const r = await get("/api/update?force=1");
    if (r.packaged) { await updateInstalled(r); return; }
    if (!r.available) { toast(t("upToDate"), "ok"); return; }
    if (!(await confirmBox(t("updateQ", { n: r.behind }), t("update")))) return;
    await post("/api/update");
    toast(t("restarting"), "info", 8000);
    setTimeout(() => location.reload(), 6000);
  } catch (e) { toast(e.message, "error"); }
  void button;
}
