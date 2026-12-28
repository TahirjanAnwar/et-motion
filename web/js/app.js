// ET-MOTION page: wires the panels, monitors, timeline, keyboard and plugins together.
import { get, post, listen, jobUpdate, waitJob } from "./api.js";
import { setLang, t, apply, pick } from "./i18n.js";
import { Store, newClipId, overwrite, removeClips } from "./store.js";
import { Viewer } from "./viewer.js";
import { Timeline, fmtTC } from "./timeline.js";
import { openHome } from "./home.js";
import { applyUi } from "./ui.js";
import { JobsBar, exportDialog, phoneDialog, checkUpdate, startRender, uploadOverlays, setNestJobs, ensureNests } from "./panels.js";
import { h, modal, toast, browse, confirmBox, promptBox, contextMenu, below } from "./dialogs.js";
import { lightDuration, TITLE_STYLES, overlayTrack, BARS_DEFAULT } from "./fx.js";
import { icon, fillIcons } from "./icons.js";
import { Layout, WORKSPACES } from "./layout.js";
import { EditCommands, clipboard } from "./editcmds.js";
import { ColorPage } from "./colorpage.js";
import { BarsOverlay } from "./barsui.js";
import { SoundPage } from "./soundpage.js";
import { VfxPage } from "./vfxpage.js";
import { ExportPage } from "./exportpage.js";
import { ImportPage } from "./importpage.js";
import { initTopBar } from "./topbar.js";
import { EffectControls } from "./effectcontrols.js";
import { Lumetri } from "./lumetri.js";
import { EffectsBrowser } from "./effectsbrowser.js";
import { ProjectPanel, InfoPanel, MarkersPanel, HistoryPanel } from "./projectpanel.js";
import { SourceMonitor, ScrubBar, Scopes, AudioMixer } from "./monitors.js";
import { MeterPanel } from "./meter.js";
import { PropertiesPanel, GraphicsPanel, SoundPanel } from "./sidepanels.js";
import { CaptionsPanel } from "./captions.js";
import { cutAt, removeRange, rippleDelete, rippleOpen, isVideoKind, transKey, videoTracks, graphicsTrack, addTrack } from "./edit.js";
import { TRANSITIONS } from "./grade.js";
import { bugReport, initBugButton } from "./bugs.js";
import { syncDialog, syncCandidates } from "./syncui.js";
import { stabilizeSelected, stabilizeClip, toggleMotionBlur, videoClips } from "./motion.js";
import { matteSelected, matteClip, eraseStart, eraseClip, EraseOverlay, skySelected, skyClip, skySource, lightSelected, depthClip, LightOverlay } from "./smartui.js";
import { Tracker } from "./tracker.js";
import { use3dProject, on3dReady, O3_DEFAULT, MATERIALS, shapeDefaults } from "./obj3d.js";
import { Obj3dOverlay } from "./obj3dui.js";
import { commandFor, shortcutEditor, keyHint, cmdLabel } from "./keymap.js";
import { versionsDialog } from "./versions.js";
import { TrimMonitor, pointAt } from "./trimmon.js";
import "./shapes.js";
import { ShapeOverlay } from "./shapeui.js";
import { MaskOverlay, maskState } from "./maskui.js";
import { pickClipAt } from "./monitorpick.js";
import { Nesting } from "./nestui.js";
import { exportTimeline as exportTimelineFile, parseTimeline, neededPaths, placeTimeline } from "./interchange.js";
import { srcTimeOf } from "./keyframes.js";
import { flushPanels } from "./lazy.js";

const $ = (s) => document.querySelector(s);
const store = new Store();
let trimMon = null;            // the trim monitor (trimmon.js)
let shapeUi = null;            // drawing and changing shapes on the Program monitor (shapeui.js)
let maskUi = null;             // Opacity masks on the Program monitor (maskui.js)
let nesting = null;            // nested sequences (nestui.js)
let pageKeys = null;           // keys of the Color / Sound / VFX pages (set when they are made)
let cmds;                      // Cut / Copy / Paste / Duplicate / Delete for the panel in use
let colorPage;
let importPage, info, layout, viewer, timeline, ec, tracker, lumetri, effects, bin, infoPanel, markers, historyPanel, source, scopes, mixer, jobsBar, progScrub, props, graphics, captions, sound;
const EPS = 1e-6;

// Home (home.js): new / open project, the Inspiration board and the plans.
const homeOpts = () => ({ openProject, current: () => store.project?.id || null, local: !!info?.local, mustPick: false });

async function openProject(id) {
  try {
    const p = await get(`/api/projects/${id}`);
    store.load(p);
    post("/api/settings", { lastProject: id }).catch(() => {});
    viewer.resize();
    timeline.fit();
  } catch (e) { toast(e.message, "error"); }
}

// File → Save as: the project as it is now under a new name, which is then the open project (the
// original stays as it was last saved).
async function saveAs() {
  const p = store.project;
  if (!p) return;
  const name = (await promptBox(t("saveAs"), t("copyOfName", { name: p.name }), t("k_save")))?.trim();
  if (!name) return;
  try {
    const np = await post(`/api/projects/${p.id}/save-as`, { name, project: p });
    store.load(np);
    viewer.resize();
    timeline.fit();
    toast(t("savedAs", { name: np.name }), "ok", 2500);
  } catch (e) { toast(e.message, "error"); }
}

function showLeft(name) { layout.show(name === "media" ? "project" : name); }

// A panel came to the front of its group: draw what it shows now.
function panelShown(id) {
  if (id === "history") historyPanel?.render();
  if (id === "info") infoPanel?.render();
  if (id === "markers") markers?.render();
  if (id === "mixer") mixer?.render();
  if (id === "scopes") requestAnimationFrame(() => scopes?.update(true));
}

async function saveFile(name, data, base64 = false) {
  try {
    const r = await post(`/api/projects/${store.project.id}/save-file`, { name, data, base64 });
    toast(t("savedTo", { file: r.file }), "ok", 6000);
    return r;
  } catch (e) { toast(e.message, "error"); return null; }
}

// ---------- timecodes ----------
// "01:02:03:04", "1:02:03", "+10" / "-10" (frames from now) or packed digits "1000" (= 00:00:10:00).
function parseTC(str, fps, now) {
  const s = String(str).trim();
  if (!s) return null;
  if (/^[+-]\d+$/.test(s)) return now + Number(s) / fps;
  let parts;
  if (/^\d+$/.test(s)) { const d = s.padStart(8, "0").slice(-8); parts = [d.slice(0, 2), d.slice(2, 4), d.slice(4, 6), d.slice(6, 8)]; }
  else parts = s.split(/[:;.]/);
  const n = parts.map(Number);
  if (n.some((x) => !Number.isFinite(x))) return null;
  while (n.length < 4) n.unshift(0);
  const [hh, mm, ss, ff] = n.slice(-4);
  return hh * 3600 + mm * 60 + ss + ff / fps;
}

function tcEntry(el, onTime) {
  el.title = t("typeTimecode");
  el.addEventListener("click", () => {
    if (!store.project) return;
    const inp = h("input", { class: "tc-edit", value: el.textContent, dir: "ltr" });
    el.replaceWith(inp); inp.focus(); inp.select();
    let finished = false;
    const done = (ok) => {
      // once only: taking the box away blurs it, which would call this again in the middle
      if (finished || !inp.isConnected) return;
      finished = true;
      const v = ok ? parseTC(inp.value, store.fps, viewer.t) : null;
      inp.replaceWith(el);
      if (v !== null) onTime(Math.max(0, v));
    };
    inp.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); });
    inp.addEventListener("blur", () => done(true));
  });
}

// ---------- editing actions ----------
const unlocked = (p) => p.tracks.filter((x) => !x.lock);
const v1 = () => store.project?.tracks.find((x) => x.kind === "video");
const clipAtT = (track, tm) => track?.clips.find((c) => tm >= c.start - EPS && tm < c.start + c.dur - EPS);

// Ctrl+K: cut the selected clips at the playhead, else V1 and the audio track. Shift: every track.
function addEdit(all = false) {
  const tm = store.snapFrame(viewer.t);
  const sel = store.selected();
  store.change((p) => {
    if (sel.length && !all) {
      for (const s of sel) { const f = store.findClip(s.clip.id); if (f && !f.track.lock && tm > f.clip.start + EPS && tm < f.clip.start + f.clip.dur - EPS) cutAt(f.track, tm); }
      return;
    }
    for (const tr of unlocked(p)) if (all || isVideoKind(tr.kind) || tr.kind === "audio") cutAt(tr, tm);
  }, { label: t("hAddEdit") });
}

function deleteSelected(ripple = false) {
  const sel = store.selected().filter((s) => !s.track.lock);
  const trSel = store.selectedTransition();
  if (!sel.length && trSel) { store.change(() => { const f = store.findClip(trSel.clip.id); if (f) delete f.clip[transKey(trSel.side)]; }, { label: t("removeTransition") }); store.select([]); return; }
  if (!sel.length) return;
  store.change((p) => { const ids = sel.map((s) => s.clip.id); if (ripple) rippleDelete(p, ids); else removeClips(p, ids); }, { label: ripple ? t("hRippleDelete") : t("hDelete") });
  store.select([]);
}

// ---------- cut, copy, paste, duplicate (editcmds.js) ----------
// The selected clips with where they are, from the first one's start.
function copyClips() {
  const sel = store.selected().filter((x) => !x.track.lock);
  if (!sel.length) return null;
  return {
    t0: Math.min(...sel.map((x) => x.clip.start)), end: Math.max(...sel.map((x) => x.clip.start + x.clip.dur)),
    items: sel.map((x) => ({ track: x.track.id, kind: x.track.kind, clip: structuredClone(x.clip) })),
  };
}
// Puts copies at time `at`, each on its own track (or one of the same kind): over what is there, or
// with insert, after opening room on every unlocked track (nothing is covered, all stays in sync).
function pasteClips(data, at, label, insert = false) {
  const ids = [];
  store.change((p) => {
    if (insert) for (const x of p.tracks) if (!x.lock) rippleOpen(x, at, data.end - data.t0);
    for (const it of data.items) {
      const tr = p.tracks.find((x) => x.id === it.track && !x.lock) || p.tracks.find((x) => x.kind === it.kind && !x.lock);
      if (!tr) continue;
      const c = { ...structuredClone(it.clip), id: newClipId(), start: Math.max(0, at + (it.clip.start - data.t0)) };
      overwrite(tr, c); ids.push(c.id);
    }
  }, { label });
  store.select(ids);
}
const playhead = () => Math.round(viewer.t * store.fps) / store.fps;
const clipCmds = {
  copy: () => { const d = copyClips(); if (!d) return false; clipboard.kind = "clips"; clipboard.data = d; toast(t("copiedN", { n: d.items.length }), "ok", 1200); },
  cut: () => { const d = copyClips(); if (!d) return false; clipboard.kind = "clips"; clipboard.data = d; deleteSelected(false); },
  paste: () => {
    if (clipboard.kind === "clips") { pasteClips(clipboard.data, playhead(), t("paste")); return; }
    if (clipboard.kind === "fx") return ec.pasteFx(store.selected().map((x) => x.clip.id));
    return false;
  },
  pasteInsert: () => {
    if (clipboard.kind === "clips") { pasteClips(clipboard.data, playhead(), t("pasteInsert"), true); return; }
    if (clipboard.kind === "fx") return ec.pasteFx(store.selected().map((x) => x.clip.id));
    return false;
  },
  duplicate: () => { const d = copyClips(); if (!d) return false; pasteClips(d, d.end, t("duplicate"), true); },
  del: (ripple) => { if (!store.selected().length && !store.selectedTransition()) return false; deleteSelected(ripple); },
  selectAll: () => appApi.selectAll(),
};

function ioRange() {
  const p = store.project, io = p?.io;
  if (io && io.out > io.in + EPS) return [io.in, io.out];
  const sel = store.selected();
  if (sel.length) return [Math.min(...sel.map((s) => s.clip.start)), Math.max(...sel.map((s) => s.clip.start + s.clip.dur))];
  return null;
}

// Lift (;) leaves a gap, extract (') closes it. Works on the In/Out range of every unlocked track.
function liftExtract(close) {
  const r = ioRange();
  if (!r) { toast(t("setInOutFirst"), "info"); return; }
  store.change((p) => { for (const tr of unlocked(p)) removeRange(tr, r[0], r[1], close); if (close) delete p.io; }, { label: close ? t("hExtract") : t("hLift") });
  store.select([]);
  viewer.seek(r[0]);
}

// Q / W: ripple trim the clip under the playhead from its start / to its end.
function rippleTrim(toEnd) {
  const tm = store.snapFrame(viewer.t);
  const c = clipAtT(v1(), tm);
  if (!c) return;
  const a = toEnd ? tm : c.start, b = toEnd ? c.start + c.dur : tm;
  if (b - a < EPS) return;
  store.change((p) => { for (const tr of unlocked(p)) removeRange(tr, a, b, true); }, { label: t("h_ripple") });
  viewer.seek(a);
}

function setIO(k, tm = viewer.t) {
  store.change((p) => {
    const io = { in: 0, out: store.end(), ...(p.io || {}) };
    io[k] = store.snapFrame(tm);
    if (io.out <= io.in) { if (k === "in") io.out = store.end(); else io.in = 0; }
    p.io = io;
  }, { label: k === "in" ? t("markIn") : t("markOut") });
}
function markClip() {
  const c = clipAtT(v1(), viewer.t);
  if (c) store.change((p) => { p.io = { in: c.start, out: c.start + c.dur }; }, { label: t("markClip") });
}
function clearIO() { store.change((p) => { delete p.io; }, { label: t("clearInOut") }); }

function addTitle(style = "text", at = viewer.t, preset = null) {
  const id = newClipId();
  const base = { id, type: "title", style, start: store.snapFrame(at), dur: TITLE_STYLES[style]?.dur || 3 };
  if (style === "text") Object.assign(base, { text1: t("yourTitle"), text2: "", font: "sans", size: 90, x: 50, y: 50 });
  if (style === "monogram") Object.assign(base, { text1: "A", text2: "B" });
  if (style === "end") Object.assign(base, { text1: "A & B", text2: "", text3: "", pos: "left", y: 175 });
  if (preset) Object.assign(base, preset, preset.text1 === "Title" ? { text1: t("yourTitle") } : {});
  store.change((p) => overwrite(graphicsTrack(p, base.start, base.start + base.dur), base), { label: t("addTitle") });
  store.select(id);
  layout.show("ec");
}

// A 3D clip at the playhead (3D text unless o3 says otherwise).
function add3d(o3 = {}, at = viewer.t, dur = 5) {
  const id = newClipId();
  const o = { ...O3_DEFAULT, ...o3 };
  if (o.kind === "text" && !o.text) o.text = t("yourTitle");
  if (o.kind === "model" && o3.mat === undefined) Object.assign(o, { mat: "matte", ...MATERIALS.matte });
  if (o.kind === "shape" && o3.mat === undefined) Object.assign(o, shapeDefaults(o.shape), o3);
  const st = store.snapFrame(at);
  store.change((p) => overwrite(graphicsTrack(p, st, st + dur), { id, type: "3d", start: st, dur, o3: o }), { label: t("add3d") });
  store.select(id);
  layout.show("ec");
}

// A shape clip (shapes.js) at the playhead: from the Rectangle / Ellipse / Pen tools or the Edit menu.
function addShape(kind = "rect", sh = {}, at = viewer.t, dur = 5) {
  const id = newClipId();
  const st = store.snapFrame(at);
  store.change((p) => overwrite(graphicsTrack(p, st, st + dur), { id, type: "shape", start: st, dur, sh: { kind, ...sh } }), { label: t("addShape") });
  store.select(id);
  layout.show("ec");
}

// Picks 3D model files, adds them to the project, and puts the first one on the timeline (or in clip clipId).
async function import3dModel(clipId = null) {
  const r = await browse({ title: t("importModel"), mode: "files", kinds: "model" });
  if (!r?.files?.length) return;
  try {
    await store.save();
    const { job } = await post(`/api/projects/${store.project.id}/import`, { paths: r.files });
    jobsBar.track(job, t("importing"));
    const res = await waitJob(job);
    const id = res?.media?.[0];
    if (!id) return;
    if (clipId && store.findClip(clipId)) store.change(() => { const f = store.findClip(clipId); if (f) f.clip.o3 = { ...(f.clip.o3 || {}), kind: "model", media: id }; }, { label: t("model3d") });
    else add3d({ kind: "model", media: id });
  } catch (e) { if (!e.cancelled) toast(e.message, "error"); }
}

// Effects → Stylize → Cinema bars: bars on the whole sequence (9% the first time), set in Effect
// Controls with no clip selected.
function addBars() {
  if (!store.project.settings.bars?.on) {
    store.change((p) => { const b = { ...BARS_DEFAULT, ...(p.settings.bars || {}) }; p.settings.bars = { ...b, on: true, pct: b.pct > 0 ? b.pct : 9 }; }, { label: t("cinemaBarsFx") });
  }
  store.select([]);
  layout.show("ec");
}

// New item → Adjustment layer: an empty clip on an upper video track (the In/Out range, else 5 s at
// the playhead). Its colour, effects, Motion and Opacity work on everything below it.
function addAdjustment() {
  const p = store.project, io = p.io && p.io.out > p.io.in ? p.io : null;
  const a = io ? io.in : store.snapFrame(viewer.t), dur = io ? io.out - io.in : 5;
  const id = newClipId();
  store.change((pp) => {
    const free = (tr) => !tr.lock && !tr.clips.some((c) => c.start < a + dur - 1e-6 && c.start + c.dur > a + 1e-6);
    const tr = pp.tracks.filter((x) => x.kind === "layer").find(free) || addTrack(pp, "layer");
    overwrite(tr, { id, type: "adjust", start: a, dur, in: 0 });
  }, { label: t("adjustLayer") });
  store.select(id);
}

// A light leak around the playhead, or from time `at` (dropped on the timeline).
function addLight(preset = "burn_warm_08", at = null) {
  const id = newClipId();
  const dur = lightDuration(preset, store.fps);
  const start = at != null ? at : viewer.t - dur / 2;
  store.change((p) => overwrite(overlayTrack(p, "light"), { id, type: "light", preset, start: Math.max(0, store.snapFrame(start)), dur }), { label: t("addLight") });
  store.select(id);
}

// A transition on the selected transition, or at the edit point nearest the playhead: of the selected
// clips, else of all video tracks (V1 first). A clip edge with no clip next to it gets a fade from or
// to nothing (black on V1, what is below on the upper tracks). `near`: the time to look from (the
// playhead, or where a transition was dropped).
// The default transition: Cross Dissolve, or the one set with right-click → Set as default transition
// in the Effects panel.
const defaultTrans = () => { const k = localStorage.getItem("etm.defaultTrans"); return k && TRANSITIONS[k] ? k : "crossDissolve"; };

// A transition on one cut: side "in" is clip.trans (the cut before the clip), "out" clip.transOut.
function putTransition(id, side, type) {
  const k = transKey(side);
  store.change(() => { const f = store.findClip(id); if (f) f.clip[k] = { type, dur: f.clip[k]?.dur || 1 }; }, { label: t("tr_" + type) });
  store.select((side === "out" ? "to:" : "tr:") + id);
  layout.show("ec");
}

function addTransition(type = "crossDissolve", near = viewer.t) {
  const fps = store.fps, label = t("tr_" + type), p = store.project;
  const trSel = store.selectedTransition();
  if (trSel) {
    const k = transKey(trSel.side);
    store.change(() => { const f = store.findClip(trSel.clip.id); if (f) f.clip[k] = { ...(f.clip[k] || { dur: 1 }), type }; }, { label });
    return;
  }
  const sel = store.selected().filter((s) => isVideoKind(s.track.kind) && !s.track.lock);
  const selIds = new Set(sel.map((s) => s.clip.id));
  const tracks = sel.length ? [...new Set(sel.map((s) => s.track))] : videoTracks(p).filter((tr) => !tr.hide && !tr.lock);
  const points = new Map();
  for (const tr of tracks) {
    const list = tr.clips.slice().sort((a, b) => a.start - b.start);
    list.forEach((c, i) => {
      if (sel.length && !selIds.has(c.id)) return;
      const next = list[i + 1];
      const touchNext = next && Math.round(next.start * fps) === Math.round((c.start + c.dur) * fps);
      const add = (id, side, tm) => { if (!points.has(id + side)) points.set(id + side, { id, side, t: tm }); };
      add(c.id, "in", c.start);
      if (touchNext) add(next.id, "in", c.start + c.dur); else add(c.id, "out", c.start + c.dur);
    });
  }
  if (!points.size) { toast(t("noCutHere"), "info"); return; }
  const target = [...points.values()].reduce((best, q) => (Math.abs(q.t - near) < Math.abs(best.t - near) - 1e-6 ? q : best));
  putTransition(target.id, target.side, type);
  void label;
}

function editPoints() {
  const pts = new Set([0, store.end()]);
  for (const tr of store.project?.tracks || []) for (const c of tr.clips) { pts.add(c.start); pts.add(c.start + c.dur); }
  return [...pts].sort((a, b) => a - b);
}
function jumpPoint(list, dir) {
  const now = viewer.t;
  const target = dir > 0 ? list.find((p) => p > now + 1e-3) : [...list].reverse().find((p) => p < now - 1e-3);
  if (target !== undefined) { viewer.pause(); viewer.seek(target); }
}

// F: open the clip under the playhead in the Source monitor at the same frame.
function matchFrame() {
  const c = clipAtT(v1(), viewer.t);
  const m = c && store.project.media[c.media];
  if (!m) return;
  source.open(m);
  layout.show("source");
  const at = srcTimeOf(c, viewer.t);
  source.v.addEventListener("loadedmetadata", () => source.seek(at), { once: true });
  if (source.v.readyState >= 1) source.seek(at);
}

// Export Frame: the frame under the playhead at full size (everything the export shows), drawn by the
// server like the export itself, saved as PNG or JPEG, and if wanted put in the project.
let frameOpts = JSON.parse(localStorage.getItem("etm-frame") || "{}");
async function exportFrame() {
  if (!store.project) return;
  const p = store.project;
  const at = viewer.t;
  const tc = fmtTC(at, store.fps).replace(/:/g, "-");
  const m = modal(t("exportFrame"));
  const name = h("input", { type: "text", value: `${p.name} ${tc}` });
  const fmt = h("select", {}, h("option", { value: "png" }, "PNG"), h("option", { value: "jpg" }, "JPEG"));
  fmt.value = frameOpts.format || "png";
  const sizes = [[p.settings.height, `${p.settings.width} × ${p.settings.height} (${t("fullSize")})`]];
  if (p.settings.height > 1080) sizes.push([1080, `${Math.round(p.settings.width * 1080 / p.settings.height / 2) * 2} × 1080`]);
  const size = h("select", {}, ...sizes.map(([r, l]) => h("option", { value: r }, l)));
  let dir = info.local ? frameOpts.dir || "" : "";
  const dirText = h("span", { class: "dim small grow ellipsis", dir: "ltr" });
  const showDir = async () => { dirText.textContent = dir || (await get(`/api/projects/${p.id}/export-dir`)).dir; };
  showDir();
  const addIt = h("input", { type: "checkbox" });
  addIt.checked = !!frameOpts.add;
  const go = h("button", { class: "primary" }, t("ok"));
  const status = h("div", { class: "export-status" });
  m.body.append(
    h("div", { class: "form-grid" },
      h("label", {}, t("fileName")), name,
      h("label", {}, t("format")), fmt,
      h("label", {}, t("size")), size,
      ...(info.local ? [h("label", {}, t("location")), h("div", { class: "row" }, dirText,
        h("button", { onclick: async () => { const r = await browse({ title: t("location"), mode: "folder", start: dir || undefined }); if (r?.folder) { dir = r.folder; showDir(); } } }, t("chooseFolder") + "…"))] : []),
    ),
    h("label", { class: "row" }, addIt, h("span", {}, t("importIntoProject"))),
    h("div", { class: "row end" }, h("button", { onclick: () => m.close() }, t("cancel")), go), status);
  name.select();
  go.onclick = async () => {
    go.disabled = true;
    frameOpts = { format: fmt.value, dir, add: addIt.checked };
    localStorage.setItem("etm-frame", JSON.stringify(frameOpts));
    status.replaceChildren(h("div", { class: "dim" }, t("drawingFrame")));
    try {
      const res = Number(size.value);
      const key = await uploadOverlays(store, res, null, null, null, at);
      const r = await post(`/api/projects/${p.id}/render/still`, { res, ovKey: key, t: at, format: fmt.value, name: name.value, dir: dir || undefined });
      jobsBar.track(r.job, t("exportFrame"));
      const done = await waitJob(r.job);
      if (addIt.checked) {
        const { job } = await post(`/api/projects/${p.id}/import`, { paths: [done.file] });
        await waitJob(job);
      }
      m.close();
      toast(t("savedTo", { file: done.file }), "ok", 6000);
    } catch (e) {
      go.disabled = false;
      status.replaceChildren(h("div", { class: "error" }, e.cancelled ? t("cancelled") : e.message));
    }
  };
  name.onkeydown = (e) => { if (e.key === "Enter") go.click(); };
}

// ---------- J / K / L shuttle ----------
let shuttle = 0;
function shuttleKey(k, mon) {
  if (k === "k") shuttle = 0;
  else if (k === "l") shuttle = shuttle <= 0 ? 1 : Math.min(8, shuttle * 2);
  else shuttle = shuttle >= 0 ? -1 : Math.max(-8, shuttle * 2);
  if (mon === "source") { source.shuttle(shuttle); return; }
  if (!shuttle) viewer.pause(); else viewer.play(shuttle);
}

// ---------- keyboard ----------

function setTool(name) {
  timeline.setTool(name);
  const gi = TOOL_GROUPS.findIndex((g) => g.includes(name));
  if (toolSlots[gi] !== name && TOOL_GROUPS[gi].length > 1) { toolSlots[gi] = name; localStorage.setItem("etm-tool-slots", JSON.stringify(toolSlots)); buildTools(); }
  document.querySelectorAll("#tools button[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === name));
  layout.setHint(t("hint_" + name));
  shapeUi?.toolChanged();
}

// Every key goes through the keymap (keymap.js): the user can change them in Edit → Keyboard Shortcuts.
const RUN = {
  play: ({ srcMon }) => (srcMon ? source.toggle() : viewer.toggle()),
  shuttleBack: ({ srcMon }) => shuttleKey("j", srcMon ? "source" : "program"),
  stop: ({ srcMon }) => shuttleKey("k", srcMon ? "source" : "program"),
  shuttleFwd: ({ srcMon }) => shuttleKey("l", srcMon ? "source" : "program"),
  frameBack: ({ srcMon }) => (srcMon ? source.step(-1) : viewer.step(-1)),
  frameFwd: ({ srcMon }) => (srcMon ? source.step(1) : viewer.step(1)),
  back10: ({ srcMon }) => (srcMon ? source.step(-10) : viewer.step(-10)),
  fwd10: ({ srcMon }) => (srcMon ? source.step(10) : viewer.step(10)),
  prevEdit: () => jumpPoint(editPoints(), -1),
  nextEdit: () => jumpPoint(editPoints(), 1),
  goStart: ({ srcMon }) => (srcMon ? source.seek(0) : viewer.seek(0)),
  goEnd: ({ srcMon }) => (srcMon ? source.seek(source.length()) : viewer.seek(store.end())),
  nextMarker: () => jumpPoint(markTimes(), 1),
  prevMarker: () => jumpPoint(markTimes(), -1),
  markIn: ({ srcMon }) => (srcMon ? source.markIn() : setIO("in")),
  markOut: ({ srcMon }) => (srcMon ? source.markOut() : setIO("out")),
  markClip: () => markClip(),
  clearInOut: ({ srcMon }) => (srcMon ? source.clearIO() : clearIO()),
  goIn: () => { if (store.project.io) viewer.seek(store.project.io.in); },
  goOut: () => { if (store.project.io) viewer.seek(store.project.io.out); },
  addMarker: () => markers.add(),
  matchFrame: () => matchFrame(),
  insert: () => source.edit(true),
  overwrite: () => source.edit(false),
  lift: () => liftExtract(false),
  extract: () => liftExtract(true),
  addEdit: () => addEdit(false),
  addEditAll: () => addEdit(true),
  rippleTrimPrev: () => rippleTrim(false),
  rippleTrimNext: () => rippleTrim(true),
  delete: () => cmds.run("del", false),
  rippleDelete: () => cmds.run("del", true),
  defaultTransition: () => addTransition(defaultTrans()),
  undo: () => store.undo(),
  redo: () => store.redo(),
  cut: () => cmds.run("cut"),
  copy: () => cmds.run("copy"),
  paste: () => cmds.run("paste"),
  pasteInsert: () => cmds.run("pasteInsert"),
  duplicate: () => cmds.run("duplicate"),
  selectAll: () => cmds.run("selectAll"),
  deselectAll: () => store.select([]),
  nest: () => nestSelected(),
  trimEdit: () => trimMon?.open(),
  trimType: () => trimMon?.cycleType(),
  trimBack1: () => trimMon?.trim(-1),
  trimFwd1: () => trimMon?.trim(1),
  trimBack5: () => trimMon?.trim(-5),
  trimFwd5: () => trimMon?.trim(5),
  playAround: () => trimMon?.isOpen ? trimMon.playAround() : (viewer.seek(Math.max(0, viewer.t - 2)), viewer.play()),
  toolSelect: () => setTool("select"),
  toolRipple: () => setTool("ripple"),
  toolRoll: () => setTool("roll"),
  toolRate: () => setTool("rate"),
  toolRazor: () => setTool("razor"),
  toolSlip: () => setTool("slip"),
  toolSlide: () => setTool("slide"),
  toolPen: () => setTool("pen"),
  toolRect: () => setTool("rect"),
  toolEllipse: () => setTool("ellipse"),
  toolHand: () => setTool("hand"),
  toolType: () => setTool("type"),
  snap: () => toggleSnap(),
  zoomIn: () => timeline.zoom(1.4),
  zoomOut: () => timeline.zoom(1 / 1.4),
  fit: () => timeline.fit(),
  maximize: () => layout.maximize(),
  escape: () => {
    if (maskUi?.cancel()) return;
    if (shapeUi?.cancel()) return;
    if (trimMon?.isOpen) trimMon.close();
    else if (document.querySelector(".pane.maxed")) layout.maximize();
    else store.select([]);
  },
  pageEdit: () => layout.setPage("edit"),
  pageVfx: () => layout.setPage("vfx"),
  pageColor: () => layout.setPage("color"),
  pageSound: () => layout.setPage("sound"),
  pageExport: () => layout.setPage("export"),
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => ["ws" + n, () => { const ws = Object.keys(WORKSPACES)[n - 1]; if (ws) appApi.setWorkspace(ws); }])),
  import: () => importPage.open(),
  save: () => store.save().then(() => toast(t("saved"), "ok", 1200)),
  saveAs: () => saveAs(),
  quickExport: () => exportDialog(store, jobsBar, info),
  exportFrame: () => exportFrame(),
  versions: () => versionsDialog(store),
  shortcuts: () => shortcutEditor(),
};
const markTimes = () => (store.project.marks || []).map((m) => m.t).sort((a, b) => a - b);

// Does the field with the keyboard need this key itself? A text field takes them all. A dropdown, slider or
// check box only takes the keys that change it: the rest are the app's shortcuts (Ctrl+A there marked
// every word of the window, and Space did not play).
const TEXT_FIELD = "textarea, [contenteditable], input:not([type=range], [type=checkbox], [type=radio], [type=color], [type=button])";
function fieldTakes(e) {
  const el = e.target.closest?.("input, select, textarea, [contenteditable]");
  if (!el) return false;
  if (el.matches(TEXT_FIELD)) return true;
  if (e.ctrlKey || e.metaKey) return false;
  const move = /^(Arrow|Home|End|Page)/.test(e.key);
  return el.matches("select") ? move || e.key.length === 1 || e.key === "Enter" || e.key === "Escape" : el.type === "range" ? move : e.key === " " || (el.type === "radio" && move);
}
// ... and used with the mouse, they give the keyboard back at once
let byMouse = false;
window.addEventListener("pointerdown", () => { byMouse = true; }, true);
window.addEventListener("keydown", () => { byMouse = false; }, true);
document.addEventListener("change", (e) => { if (byMouse && e.target.matches?.("select, input[type=range], input[type=checkbox], input[type=radio], input[type=color]")) e.target.blur(); });

function keys(e) {
  if (fieldTakes(e) || document.querySelector(".modal-back")) return;
  if (!store.project) return;
  if (pageKeys?.(e)) { e.preventDefault(); return; }
  if (maskUi?.keys(e)) { e.preventDefault(); return; }
  if (shapeUi?.keys(e)) { e.preventDefault(); return; }
  const id = commandFor(e);
  if (!id || !RUN[id]) return;
  e.preventDefault();
  RUN[id]({ e, srcMon: layout.focusedPanel === "source" && source.media });
}

function toggleSnap() {
  timeline.snapping = !timeline.snapping;
  $("#tl-snap").classList.toggle("on", timeline.snapping);
  layout.setHint(timeline.snapping ? t("snapOn") : t("snapOff"));
}

// ---------- nesting ----------
function nestSelected() { nesting?.nestSelected(); }
// ---------- timelines from and to other editors (interchange.js) ----------
// The shown sequence as EDL / XML / FCPXML / OTIO, saved in the project's exports folder.
async function exportTimeline(kind) {
  const p = store.project;
  const name = p.stack?.length ? p.stack.at(-1).name : p.name;
  try {
    const f = exportTimelineFile({ ...p, name }, kind);
    await saveFile(f.name, f.data);
  } catch (e) { toast(e.message, "error"); }
}

// Reads a timeline file, adds its files to the project and puts its clips after the end of the shown sequence.
async function importTimeline() {
  let text, name;
  try {
    if (info.local) {
      // starts in the folder used last time (first time: the project's exports folder)
      const start = localStorage.getItem("etm-tl-dir") || (await get(`/api/projects/${store.project.id}/export-dir`)).dir;
      const r = await browse({ title: t("importTimeline"), mode: "file", kinds: "timeline", start });
      const f = r?.files?.[0];
      if (!f) return;
      if (r.folder) localStorage.setItem("etm-tl-dir", r.folder);
      ({ text, name } = await post("/api/read-timeline", { path: f }));
    } else {
      const file = await new Promise((ok) => {
        const inp = h("input", { type: "file", accept: ".xml,.fcpxml,.edl,.otio,.json" });
        inp.onchange = () => ok(inp.files[0] || null);
        inp.click();
      });
      if (!file) return;
      text = await file.text(); name = file.name;
    }
    const parsed = parseTimeline(text, name, store.fps);
    if (![...parsed.video, ...parsed.audio].flat().length) { toast(t("timelineEmpty"), "error"); return; }
    const paths = neededPaths(parsed);
    if (paths.length) {
      const { job } = await post(`/api/projects/${store.project.id}/import`, { paths });
      jobsBar.track(job, t("importing"));
      await waitJob(job);
      const fresh = await get(`/api/projects/${store.project.id}`);
      store.change((pp) => { pp.media = { ...fresh.media, ...pp.media }; }, { undo: false });
    }
    const media = Object.values(store.project.media);
    const norm = (x) => String(x).replace(/\\/g, "/").toLowerCase();
    const byPath = (f) => media.find((m) => m.path && norm(m.path) === norm(f)) || null;
    const byName = (n) => (n ? media.find((m) => m.name.toLowerCase() === String(n).toLowerCase()) || null : null);
    const at = store.snapFrame(store.end());
    let res = { placed: 0, skipped: 0 };
    store.change((pp) => { res = placeTimeline(pp, parsed, { byPath, byName, newClipId, overwrite, addTrack, at }); }, { label: t("importTimeline") });
    if (res.placed) { viewer.seek(at); timeline.fit(); }
    toast(t("timelineImported", { n: res.placed }) + (res.skipped ? " " + t("timelineSkipped", { n: res.skipped }) : ""), res.placed ? "ok" : "error", 8000);
  } catch (e) { toast(e.message, "error", 8000); }
}

// ---------- plugins ----------
function pluginUi(pl) {
  return {
    id: pl.id, info: pl,
    t: (k, vars) => t(`${pl.id}.${k}`, vars), appT: t, pick,
    h, toast, modal, browse, confirmBox, promptBox,
    store, get viewer() { return viewer; }, get timeline() { return timeline; }, get jobs() { return jobsBar; },
    api: { get, post }, waitJob, startRender: (o) => startRender(store, jobsBar, o), uploadOverlays: (res, cb) => uploadOverlays(store, res, cb),
    local: info.local,
    // A tab in the Project panel's group, and an item for it in the Edit menu (plain names, no icons).
    addPanel({ id, title }) {
      const name = `${pl.id}-${id || "main"}`;
      const panel = h("section", { id: "panel-" + name, class: "panel on" });
      layout.addPanel(name, title, h("div", {}, panel), "project");
      const show = () => { if (layout.page !== "edit") layout.setPage("edit"); layout.show(name); };
      appApi.pluginItems.push({ label: title, onClick: show });
      return { el: panel, show };
    },
    addToolbarButton({ label, onClick }) {
      const it = { label, onClick };
      appApi.pluginItems.push(it);
      return { set hidden(v) { const i = appApi.pluginItems.indexOf(it); if (v && i >= 0) appApi.pluginItems.splice(i, 1); else if (!v && i < 0) appApi.pluginItems.push(it); } };
    },
    addInspectorSection(fn) { ec.addSection(fn); },
    openProject,
  };
}

async function loadPlugins() {
  for (const pl of info.plugins) {
    if (pl.error) { console.warn("plugin", pl.id, pl.error); continue; }
    if (!pl.ui) continue;
    try {
      const mod = await import(pl.ui);
      await mod.default?.(pluginUi(pl));
    } catch (e) { console.error("plugin", pl.id, e); toast(`${pick(pl.name)}: ${e.message}`, "error"); }
  }
}

// ---------- start ----------
// What the top bar's menus and buttons call.
const appApi = {
  get importPage() { return importPage; },
  get layout() { return layout; }, store, get viewer() { return viewer; }, get timeline() { return timeline; }, get jobs() { return jobsBar; }, get info() { return info; },
  pluginItems: [],                 // the plugins' items in the Edit menu
  projects: () => openHome(homeOpts()),
  home: (to) => openHome(homeOpts(), to),
  importMedia: () => importPage.open(),
  importCaptions: () => captions.importFile(),
  exportCaptions: () => captions.exportFile(),
  save: () => store.save().then(() => toast(t("saved"), "ok", 1200)),
  saveAs: () => saveAs(),
  exportMovie: () => exportDialog(store, jobsBar, info),
  exportFrame: () => exportFrame(),
  sequenceSettings: () => { store.select([]); layout.show("ec"); },
  addEdit: (all) => addEdit(all),
  deleteSelected: (ripple) => cmds.run("del", ripple),
  cmd: (name, ...a) => cmds.run(name, ...a),
  canPaste: () => !!clipboard.kind,
  selectAll: () => store.select(store.project.tracks.filter((x) => !x.lock).flatMap((x) => x.clips.map((c) => c.id))),
  addTitle: (s) => addTitle(s),
  add3d: (o3) => add3d(o3),
  addShape: (kind) => addShape(kind),
  import3d: () => import3dModel(),
  addLight: () => addLight(),
  addCaption: () => captions.add(),
  shortcuts: () => shortcutEditor(),
  versions: () => versionsDialog(store),
  nest: () => nestSelected(),
  trimEdit: () => trimMon?.open(),
  importTimeline: () => importTimeline(),
  exportTimeline: (kind) => exportTimeline(kind),
  phone: () => phoneDialog(),
  checkUpdate: () => checkUpdate(),
  reportBug: () => bugReport({ info, store, viewer, layout, jobs: jobsBar }),
  get local() { return !!info?.local; },
  syncSound: () => syncDialog(store),
  stabilize: () => stabilizeSelected(appApi),
  trackMotion: () => layout.show("tracker"),
  motionBlur: (on) => toggleMotionBlur(store, on),
  removeBg: () => matteSelected(appApi),
  removeObj: () => eraseStart(appApi),
  replaceSky: () => skySelected(appApi),
  relight: () => lightSelected(appApi),
  about: () => toast(`ET-MOTION ${info.version} · FFmpeg ${info.tools.ffmpeg ? "✓" : "✗"} · GPU ${info.tools.nvenc ? "✓" : "✗"}`, "info", 6000),
  setLang: async (l) => { await post("/api/settings", { lang: l }); location.reload(); },
  toggleSnap: () => toggleSnap(),
  toggleExact: (on) => toggleExact(on),
  toggleSafe: () => { viewer.el.classList.toggle("safe"); localStorage.setItem("etm-safe", viewer.el.classList.contains("safe") ? "1" : ""); },
  toggleLoop: () => { viewer.loopOn = !viewer.loopOn; $("#t-loop").classList.toggle("on", viewer.loopOn); },
  setWorkspace: (ws) => layout.apply(ws),
};

// Exact preview: the sequence rendered by FFmpeg (exactly what the export makes) plays in the monitor.
async function toggleExact(on) {
  if (!on) { viewer.setExact(null); return; }
  try {
    const rev = store.project.rev;
    const r = await startRender(store, jobsBar, { res: 720, kind: "preview" });
    viewer.setExact({ url: r.url, rev: store.project.rev === rev ? rev : -1 });
  } catch (err) { if (!err.cancelled) toast(err.message, "error"); }
}

// The Tools panel: one slot per group; a slot shows the group's last used tool. A right click or a long
// press opens the group, like FilmCraft's tool rail.
const TOOL_GROUPS = [["select"], ["ripple", "roll", "rate"], ["razor"], ["slip", "slide"], ["pen", "rect", "ellipse"], ["hand"], ["type"]];
const TOOL_ICON = { select: "select", ripple: "ripple", roll: "roll", rate: "rate", razor: "razor", slip: "slip", slide: "slide", hand: "hand", type: "text", pen: "pen", rect: "rect", ellipse: "ellipse" };
const TOOL_NAME = { select: "toolSelect", ripple: "toolRipple", roll: "toolRoll", rate: "toolRate", razor: "toolRazor", slip: "toolSlip", slide: "toolSlide", hand: "toolHand", type: "toolType", pen: "toolPen", rect: "toolRect", ellipse: "toolEllipse" };
let toolSlots = JSON.parse(localStorage.getItem("etm-tool-slots") || "{}");
function buildTools() {
  const rail = $("#tools");
  rail.replaceChildren();
  TOOL_GROUPS.forEach((group, gi) => {
    const tool = group.includes(toolSlots[gi]) ? toolSlots[gi] : group[0];
    const key = keyHint(TOOL_NAME[tool]);
    const b = h("button", { "data-tool": tool, "data-slot": gi, class: (group.length > 1 ? "grp" : "") + (timeline?.tool === tool ? " on" : ""), title: cmdLabel(TOOL_NAME[tool]) + (key ? ` (${key})` : ""), html: icon(TOOL_ICON[tool], 18) });
    const flyout = () => {
      const r = b.getBoundingClientRect();
      contextMenu(r.right + 2, r.top, group.map((x) => ({ label: cmdLabel(TOOL_NAME[x]), hint: keyHint(TOOL_NAME[x]), checked: x === tool, onClick: () => setTool(x) })));
    };
    let hold = 0;
    b.onpointerdown = (e) => { if (group.length > 1 && e.button === 0) hold = setTimeout(() => { hold = -1; flyout(); }, 420); };
    b.onpointerup = () => { if (hold > 0) clearTimeout(hold); };
    b.onclick = () => { if (hold === -1) { hold = 0; return; } setTool(tool); };
    b.oncontextmenu = (e) => { e.preventDefault(); if (group.length > 1) flyout(); };
    rail.append(b);
  });
}

async function main() {
  applyUi();   // the interface text size and font (View menu)
  info = await get("/api/info");
  document.body.classList.toggle("phone", !info.local);
  await setLang(info.settings.lang || "en", info.plugins);
  fillIcons();

  layout = new Layout();
  viewer = new Viewer($("#viewer"), store);
  use3dProject(() => store.project);
  on3dReady(() => viewer.requestDraw());
  if (localStorage.getItem("etm-safe")) viewer.el.classList.add("safe");
  timeline = new Timeline($("#timeline"), store, { onSeek: (tm) => viewer.seek(tm), getTime: () => viewer.t });
  jobsBar = new JobsBar($("#jobs"));
  jobsBar.render();
  ec = new EffectControls($("#effect-controls"), store, { getTime: () => viewer.t, seek: (tm) => { viewer.pause(); viewer.seek(Math.round(tm * store.fps) / store.fps); } });
  ec.onDelete = () => deleteSelected(false);
  ec.onOpenLumetri = () => layout.show("color");
  ec.onStabilize = (id) => stabilizeClip(appApi, id);
  ec.onMatte = (id) => matteClip(appApi, id);
  ec.onErase = (id) => eraseClip(appApi, id);
  ec.onSky = (id) => skyClip(appApi, id);
  ec.onSkySource = (id, src) => skySource(appApi, id, src);
  ec.onDepth = (id) => depthClip(appApi, id);
  tracker = new Tracker($("#tracker"), store, { viewer, layout });
  new EraseOverlay(store, { viewer, layout });
  new LightOverlay(store, { viewer, layout });
  lumetri = new Lumetri($("#lumetri"), store);
  effects = new EffectsBrowser($("#effects"), store, { getTime: () => viewer.t, addTransition: (ty, near) => addTransition(ty, near ?? viewer.t), addLight: (k, at) => addLight(k, at ?? null),
    addTitle: (s, at) => addTitle(s, at ?? viewer.t), add3d: (o3, dur, at) => add3d(o3, at ?? viewer.t, dur ?? 5), import3d: () => import3dModel(), openLumetri: () => layout.show("color"),
    stabilize: () => appApi.stabilize(), motionBlur: (on) => appApi.motionBlur(on), trackMotion: () => appApi.trackMotion(), addBars,
    removeBg: () => appApi.removeBg(), removeObj: () => appApi.removeObj(), replaceSky: () => appApi.replaceSky(), relight: () => appApi.relight() });
  source = new SourceMonitor($("#source"), store, { getTime: () => viewer.t, seekProgram: (tm) => viewer.seek(tm) });
  source.onOpen = () => layout.show("source");
  bin = new ProjectPanel($("#panel-media"), store, { getTime: () => viewer.t, jobs: jobsBar, onOpenSource: (m) => source.open(m),
    newItems: [[t("bin"), () => bin.newBin()], [t("adjustLayer"), () => addAdjustment()], [t("title"), () => addTitle()], [t("text3d"), () => add3d({ kind: "text" })], [t("shape3d"), () => add3d({ kind: "shape", shape: "heart" })], [t("light"), () => addLight()], [t("caption"), () => captions.add()]],
    add3d: (o3) => add3d(o3) });
  infoPanel = new InfoPanel($("#panel-info"), store, { getBinSel: () => bin.sel });
  bin.onSelect = () => infoPanel.render();
  // each panel's selection and what the edit keys do with it
  cmds = new EditCommands(layout);
  cmds.add("timeline", clipCmds);
  cmds.add("project", bin.cmd);
  cmds.add("ec", {
    copy: () => (ec.keySel.length ? ec.copyKeys() : ec.copySelectedFx()),
    cut: () => {
      if (ec.keySel.length) { if (!ec.copyKeys()) return false; ec.deleteSelectedKey(); return; }
      if (ec.copySelectedFx() === false) return false; ec.deleteSelectedFx();
    },
    paste: () => clipboard.kind === "keys" ? ec.pasteKeys() : clipboard.kind === "fx" ? ec.pasteFx() : clipCmds.paste(),
    duplicate: () => ec.duplicateSelectedFx(),
    del: () => !!((ec.kfSel && ec.deleteSelectedKey()) || (ec.fxSel && ec.deleteSelectedFx())),
  });
  markers = new MarkersPanel($("#panel-markers"), store, { getTime: () => viewer.t, seek: (tm) => viewer.seek(tm), saveFile });
  historyPanel = new HistoryPanel($("#panel-history"), store);
  mixer = new AudioMixer($("#mixer"), store);
  scopes = new Scopes($("#scopes"), { source: () => (viewer.useExact ? viewer.exact : viewer.glCanvas), visible: () => layout.isShown("scopes") && !document.hidden });
  props = new PropertiesPanel($("#properties"), store, { getTime: () => viewer.t });
  graphics = new GraphicsPanel($("#graphics"), store, { getTime: () => viewer.t, addTitle: (s, at, preset) => addTitle(s, at, preset), add3d: (o3, at, dur) => add3d(o3, at, dur) });
  captions = new CaptionsPanel($("#text-panel"), store, { getTime: () => viewer.t, seek: (tm) => { viewer.pause(); viewer.seek(tm); }, saveFile });
  sound = new SoundPanel($("#sound"), store, { getTime: () => viewer.t });
  new MeterPanel($("#meter"), () => viewer.playing || (source.v && !source.v.paused));
  progScrub = new ScrubBar($("#prog-scrub"), { duration: () => Math.max(1, store.end()), time: () => viewer.t, seek: (tm) => { viewer.pause(); viewer.seek(tm); }, io: () => store.project?.io, marks: () => store.project?.marks, fps: () => store.fps });
  new BarsOverlay(store, { viewer, layout });
  new Obj3dOverlay(store, { viewer, layout });
  setNestJobs(jobsBar);
  nesting = new Nesting(store, { viewer, layout, timeline });
  ec.onOpenNest = (c) => nesting.open(c);
  store.on("load", () => setTimeout(() => nesting.make(), 1500));
  shapeUi = new ShapeOverlay(store, { viewer, layout, getTool: () => timeline.tool, setTool, add: (kind, sh) => addShape(kind, sh) });
  maskUi = new MaskOverlay(store, { viewer, layout });
  maskState.on(() => ec.render());          // the active mask and the pen show in Effect Controls too
  // A click on the Program monitor (Selection tool) selects the clip under it, like the big editors;
  // a shape can be dragged on in the same press. Handles of a selected shape / mask come first.
  viewer.el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.defaultPrevented || layout.page !== "edit" || timeline.tool !== "select" || !store.project) return;
    const r = viewer.wrap.getBoundingClientRect();
    const id = pickClipAt(viewer, store, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    if (!id) { store.select([]); return; }
    store.select(id);
    if (store.findClip(id)?.clip.type === "shape") {
      const frame = shapeUi?.svg.querySelector("rect.trk-move");
      frame?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, button: 0, pointerId: e.pointerId }));
    }
  });
  // the Color page
  colorPage = new ColorPage({ store, viewer, layout, cmds });
  // the Sound and VFX pages
  new SoundPage({ store, viewer, layout, cmds });
  const vfxPage = new VfxPage({ store, viewer, layout, cmds, colorPage });
  new ExportPage({ store, layout, jobsBar, cmds, info });
  // the Import page (top bar → Import, Ctrl+I, File → Import): after importing, the Edit page with
  // the Project panel
  importPage = new ImportPage({ store, layout, jobs: jobsBar, onDone: () => { if (layout.page !== "edit") layout.setPage("edit"); layout.show("project"); } });
  layout.onPage(() => { if (importPage.isOpen()) importPage.close(); });
  pageKeys = (e) => colorPage.keys(e) || vfxPage.keys(e);
  layout.onTab(panelShown);
  layout.apply(layout.ws, false);
  initTopBar(appApi);
  buildTools();

  // timeline callbacks
  timeline.on((text) => layout.setHint(text));
  trimMon = new TrimMonitor($("#viewer"), store, {
    viewer, timeline, mediaUrl: (m) => `/api/media/${store.project.id}/${m.id}` + (m.nest ? `?k=${m.key}` : ""),
    addTransition: (ep) => {
      store.change(() => { const f = store.findClip(ep.b); if (f) f.clip[transKey("in")] = { type: "crossDissolve", dur: f.clip[transKey("in")]?.dur || 1 }; }, { label: t("tr_crossDissolve") });
    },
  });
  timeline.onEdgeOpen = (track, x) => { const ep = pointAt(track, x); if (ep) trimMon.open(ep); };
  store.on("load", () => trimMon.close());
  timeline.onOpen = (c) => {
    if (nesting.isNest(c)) { nesting.open(c); return; }
    const m = store.project.media[c.media];
    if (m && c.type !== "title" && c.type !== "light" && c.type !== "caption") { source.open(m); const at = c.in || 0; source.v.addEventListener("loadedmetadata", () => source.seek(at), { once: true }); }
    else if (c.type === "caption") layout.show("text");
    else layout.show("ec");
  };
  // right-click on a clip: its own items, then the track's
  // right-click on a cut between two clips (or a clip's free start or end, or a transition)
  timeline.onCutMenu = (x, y, cut, trackItems) => {
    const k = transKey(cut.side);
    contextMenu(x, y, [
      { label: t("applyDefaultTrans") + " · " + t("tr_" + defaultTrans()), hint: "Ctrl+D", onClick: () => putTransition(cut.id, cut.side, defaultTrans()) },
      { label: t("removeTransition"), disabled: !cut.has, onClick: () => store.change(() => { const f = store.findClip(cut.id); if (f) delete f.clip[k]; }, { label: t("removeTransition") }) },
      { sep: true }, ...trackItems,
    ]);
  };
  timeline.onClipMenu = (x, y, clip, track, trackItems) => {
    const vids = videoClips(store);
    const isVid = isVideoKind(track.kind);
    contextMenu(x, y, [
      { label: t("syncSound") + "…", disabled: !info.local || syncCandidates(store).length < 2, onClick: appApi.syncSound },
      ...(isVid ? [
        { label: t("stabilize"), disabled: !info.local || !vids.length, onClick: appApi.stabilize },
        { label: t("trackMotion"), disabled: vids.length !== 1, onClick: appApi.trackMotion },
        { label: t("motionBlur"), checked: !!clip.mblur?.on, onClick: () => appApi.motionBlur() },
        { sep: true },
        { label: t("removeBg"), disabled: !info.local || !vids.length, onClick: appApi.removeBg },
        { label: t("removeObj"), disabled: !info.local || vids.length !== 1, onClick: appApi.removeObj },
        { label: t("replaceSky"), disabled: !info.local || !vids.length, onClick: appApi.replaceSky },
        { label: t("relight"), disabled: !vids.length, onClick: appApi.relight },
      ] : []),
      { sep: true },
      { label: t("cut"), hint: "Ctrl+X", onClick: () => clipCmds.cut() },
      { label: t("copy"), hint: "Ctrl+C", onClick: () => clipCmds.copy() },
      { label: t("paste"), hint: "Ctrl+V", disabled: !clipboard.kind, onClick: () => clipCmds.paste() },
      { label: t("pasteInsert"), hint: "Ctrl+Shift+V", disabled: clipboard.kind !== "clips", onClick: () => clipCmds.pasteInsert() },
      { label: t("duplicate"), hint: "Ctrl+Shift+D", onClick: () => clipCmds.duplicate() },
      { label: t("delete"), hint: "Del", onClick: () => deleteSelected(false) },
      { label: t("k_ripple"), hint: "Shift+Del", onClick: () => deleteSelected(true) },
      { sep: true },
      ...trackItems,
    ]);
  };
  timeline.onMarkOpen = () => showLeft("markers");
  timeline.onTransition = () => layout.show("ec");
  timeline.onTypeAt = (tm) => addTitle("text", tm);
  timeline.onTitleDrop = (tp, at) => (tp.o3 ? add3d(tp.o3, at, tp.dur) : addTitle(tp.style, at, tp.clip));
  timeline.onModelDrop = (m, at) => add3d({ kind: "model", media: m.id }, at);
  store.on("select", () => {
    if (!store.selected().length && !store.selectedTransition()) return;
    if (layout.ws !== "audio" && layout.ws !== "color" && layout.groupOf("ec")?.active === "mixer") layout.show("ec");
  });

  // program monitor
  let wasPlaying = null, panelsAt = 0, shownTC = "";
  const durText = () => { const io = store.project?.io; return fmtTC(io && io.out > io.in ? io.out - io.in : store.end(), store.fps); };
  viewer.onTime((tm, playing) => {
    if (playing) timeline.follow_(tm);
    timeline.invalidate();
    // while playing, the numbers and key lanes of the panels follow 10 times a second
    const now = performance.now();
    if (!playing || now - panelsAt > 100) { panelsAt = now; ec.onTime(); props.onTime(); captions.onTime(tm); }
    const tc = fmtTC(tm, store.fps);
    if (tc !== shownTC) { shownTC = tc; $("#t-time").textContent = tc; $("#tl-time").textContent = tc; }
    if (playing !== wasPlaying) { wasPlaying = playing; $("#t-play").innerHTML = icon(playing ? "pause" : "play", 18); $("#t-play").title = playing ? t("pause") : t("play"); }
    progScrub.draw();
  });
  viewer.onDraw(() => scopes.update());
  layout.onTab(() => flushPanels());
  layout.onPage(() => flushPanels());
  tcEntry($("#t-time"), (tm) => viewer.seek(tm));
  tcEntry($("#tl-time"), (tm) => viewer.seek(tm));

  store.on("change", (ev) => {
    const p = store.project;
    $("#proj-name").textContent = p?.name || "ET-MOTION";
    $("#save-state").textContent = store.dirty ? ` - ${t("edited")}` : "";
    document.title = p ? `${p.name} - ET-MOTION` : "ET-MOTION";
    $("#t-dur").textContent = durText();
    if (ev.load || ev.remote) viewer.resize();
    if (ev.reloaded) toast(t("changedElsewhere"), "info", 5000);
    progScrub.draw();
  });
  store.on("saved", () => { $("#save-state").textContent = ""; });
  store.on("error", (e) => toast(t("saveFailed") + ": " + e.message, "error"));

  listen({
    job: (j) => { jobUpdate(j); jobsBar.update(j); },
    project: (ev) => store.remoteChanged(ev),
    open: () => {},
  });

  // transport
  const goIO = (k) => { const io = store.project?.io; if (io && io[k] !== undefined) { viewer.pause(); viewer.seek(io[k]); } else viewer.seek(k === "in" ? 0 : store.end()); };
  $("#t-play").onclick = () => viewer.toggle();
  $("#t-back").onclick = () => viewer.step(-1);
  $("#t-fwd").onclick = () => viewer.step(1);
  $("#t-prev").onclick = () => jumpPoint(editPoints(), -1);
  $("#t-next").onclick = () => jumpPoint(editPoints(), 1);
  $("#t-in").onclick = () => setIO("in");
  $("#t-out").onclick = () => setIO("out");
  $("#t-goin").onclick = () => goIO("in");
  $("#t-goout").onclick = () => goIO("out");
  $("#t-lift").onclick = () => liftExtract(false);
  $("#t-extract").onclick = () => liftExtract(true);
  $("#t-marker").onclick = () => markers.add();
  $("#t-still").onclick = exportFrame;
  $("#t-loop").onclick = () => appApi.toggleLoop();
  // timeline toolbar
  $("#tl-snap").onclick = toggleSnap;
  $("#tl-marker").onclick = () => markers.add();
  $("#tl-caps").onclick = () => captions.toggleTrack();
  $("#tl-set").onclick = (e) => { e.stopPropagation(); timeline.displayMenu(...below(e.currentTarget)); };
  store.on("change", () => $("#tl-caps").classList.toggle("on", !!store.project?.tracks.some((x) => x.kind === "caption")));
  document.addEventListener("keydown", keys);
  window.addEventListener("beforeunload", () => { if (store.dirty) store.save(); });
  if (!info.tools.ffmpeg) toast(t("noFfmpeg"), "error", 15000);
  if (info.local) {
    initBugButton($("#btn-bug"), appApi.reportBug);
    // the Update button shows when a newer version is waiting (checked now and every 6 hours)
    const lookForUpdate = () => get("/api/update").then((r) => { $("#btn-update").hidden = !r.available; }).catch(() => {});
    setTimeout(lookForUpdate, 4000);
    setInterval(lookForUpdate, 6 * 3600 * 1000);
  }
  apply();
  setTool("select");
  // a new text size or font (View menu): the canvases that draw only when asked draw again
  window.addEventListener("etm-ui", () => { timeline.layoutRows(); timeline.invalidate(); ec.render(); });

  await loadPlugins();
  const last = info.settings.lastProject;
  const list = await get("/api/projects");
  if (last && list.some((p) => p.id === last)) await openProject(last);
  else await openHome({ ...homeOpts(), mustPick: true });
}

main().catch((e) => { console.error(e); document.body.append(h("pre", { class: "error pad" }, String(e.stack || e))); });

window.__etm = { store, get viewer() { return viewer; }, get timeline() { return timeline; }, get layout() { return layout; }, get source() { return source; }, get ec() { return ec; }, get importPage() { return importPage; } };
