// ET-MOTION page: wires the panels, monitors, timeline, keyboard and plugins together.
import { get, post, listen, jobUpdate, waitJob } from "./api.js";
import { setLang, t, apply, pick, LANG_NAMES, getLang } from "./i18n.js";
import { Store, newClipId, overwrite, removeClips } from "./store.js";
import { Viewer } from "./viewer.js";
import { Timeline, fmtTC } from "./timeline.js";
import { JobsBar, exportDialog, projectsDialog, phoneDialog, checkUpdate, startRender, uploadOverlays } from "./panels.js";
import { h, modal, toast, browse, confirmBox, promptBox } from "./dialogs.js";
import { lightDuration, TITLE_STYLES, overlayTrack } from "./fx.js";
import { icon, fillIcons } from "./icons.js";
import { Layout, WORKSPACES } from "./layout.js";
import { EffectControls } from "./effectcontrols.js";
import { Lumetri } from "./lumetri.js";
import { EffectsBrowser } from "./effectsbrowser.js";
import { ProjectPanel, InfoPanel, MarkersPanel, HistoryPanel } from "./projectpanel.js";
import { SourceMonitor, ScrubBar, Scopes, AudioMixer } from "./monitors.js";
import { MeterPanel } from "./meter.js";
import { cutAt, removeRange, rippleDelete, isVideoKind, transKey, videoTracks } from "./edit.js";

const $ = (s) => document.querySelector(s);
const store = new Store();
let info, layout, viewer, timeline, ec, lumetri, effects, bin, infoPanel, markers, historyPanel, source, scopes, mixer, jobsBar, progScrub;
const EPS = 1e-6;

async function openProject(id) {
  try {
    const p = await get(`/api/projects/${id}`);
    store.load(p);
    post("/api/settings", { lastProject: id }).catch(() => {});
    viewer.resize();
    timeline.fit();
  } catch (e) { toast(e.message, "error"); }
}

function showLeft(name) {
  document.querySelectorAll("#left-tabs > button[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("#left > .panel").forEach((p) => p.classList.toggle("on", p.id === "panel-" + name));
  if (name === "history") historyPanel.render();
  if (name === "info") infoPanel.render();
  if (name === "markers") markers.render();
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
    const done = (ok) => {
      if (!inp.isConnected) return;
      if (ok) { const v = parseTC(inp.value, store.fps, viewer.t); if (v !== null) onTime(Math.max(0, v)); }
      inp.replaceWith(el);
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

function addTitle(style = "text", at = viewer.t) {
  const id = newClipId();
  const base = { id, type: "title", style, start: store.snapFrame(at), dur: TITLE_STYLES[style]?.dur || 3 };
  if (style === "text") Object.assign(base, { text1: t("yourTitle"), text2: "", font: "sans", size: 90, x: 50, y: 50 });
  if (style === "monogram") Object.assign(base, { text1: "A", text2: "B" });
  if (style === "end") Object.assign(base, { text1: "A & B", text2: "", text3: "", pos: "left", y: 175 });
  store.change((p) => overwrite(overlayTrack(p, "title"), base), { label: t("addTitle") });
  store.select(id);
  layout.showTab("pane-ec", "ec");
}

function addLight(preset = "burn_warm_08") {
  const id = newClipId();
  const dur = lightDuration(preset, store.fps);
  store.change((p) => overwrite(overlayTrack(p, "light"), { id, type: "light", preset, start: Math.max(0, store.snapFrame(viewer.t - dur / 2)), dur }), { label: t("addLight") });
  store.select(id);
}

// A transition on the selected transition, or at the edit point nearest the playhead: of the selected
// clips, else of all video tracks (V1 first). A clip edge with no clip next to it gets a fade from or
// to nothing (black on V1, what is below on the upper tracks).
function addTransition(type = "crossDissolve") {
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
  const target = [...points.values()].reduce((best, q) => (Math.abs(q.t - viewer.t) < Math.abs(best.t - viewer.t) - 1e-6 ? q : best));
  const k = transKey(target.side);
  store.change(() => { const f = store.findClip(target.id); if (f) f.clip[k] = { type, dur: f.clip[k]?.dur || 1 }; }, { label });
  store.select((target.side === "out" ? "to:" : "tr:") + target.id);
  layout.showTab("pane-ec", "ec");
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
  layout.showTab("pane-ec", "source");
  const at = c.in + (viewer.t - c.start) * (c.speed || 1);
  source.v.addEventListener("loadedmetadata", () => source.seek(at), { once: true });
  if (source.v.readyState >= 1) source.seek(at);
}

async function exportFrame() {
  if (!store.project) return;
  const tc = fmtTC(viewer.t, store.fps).replace(/:/g, "-");
  await saveFile(`${store.project.name} ${tc}.png`, viewer.snapshot(), true);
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
const TOOL_KEYS = { v: "select", b: "ripple", n: "roll", r: "rate", c: "razor", y: "slip", u: "slide", h: "hand", t: "type" };

function setTool(name) {
  timeline.setTool(name);
  document.querySelectorAll("#tools button[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === name));
  layout.setHint(t("hint_" + name));
}

function keys(e) {
  if (e.target.closest?.("input, select, textarea") || document.querySelector(".modal-back")) return;
  if (!store.project) return;
  const k = e.key, lk = k.length === 1 ? k.toLowerCase() : k, ctrl = e.ctrlKey || e.metaKey, sh = e.shiftKey, alt = e.altKey;
  const srcMon = layout.focused === "pane-ec" && layout.activeTab("pane-ec") === "source" && source.media;
  const did = () => e.preventDefault();
  // workspaces: Alt+Shift+1..5
  if (alt && sh && /^Digit[1-5]$/.test(e.code)) { did(); const ws = Object.keys(WORKSPACES)[Number(e.code.slice(5)) - 1]; layout.apply(ws); $("#workspace").value = ws; return; }
  if (ctrl) {
    if (lk === "z" && !sh) { did(); store.undo(); }
    else if (lk === "y" || (lk === "z" && sh)) { did(); store.redo(); }
    else if (lk === "a" && sh) { did(); store.select([]); }
    else if (lk === "a") { did(); store.select(store.project.tracks.filter((x) => !x.lock).flatMap((x) => x.clips.map((c) => c.id))); }
    else if (lk === "s") { did(); store.save().then(() => toast(t("saved"), "ok", 1200)); }
    else if (lk === "e" && sh) { did(); exportFrame(); }
    else if (lk === "e") { did(); exportDialog(store, jobsBar, info); }
    else if (lk === "i") { did(); bin.importDialog(); }
    else if (lk === "k") { did(); addEdit(sh); }
    else if (lk === "d") { did(); addTransition("crossDissolve"); }
    else if (lk === "x" && sh) { did(); srcMon ? source.clearIO() : clearIO(); }
    else if (lk === "m" && sh) { did(); jumpPoint((store.project.marks || []).map((m) => m.t).sort((a, b) => a - b), -1); }
    return;
  }
  if (k === " ") { did(); srcMon ? source.toggle() : viewer.toggle(); }
  else if (lk === "j" || lk === "k" || lk === "l") { did(); shuttleKey(lk, srcMon ? "source" : "program"); }
  else if (k === "ArrowLeft" || k === "ArrowRight") { did(); const n = (k === "ArrowLeft" ? -1 : 1) * (sh ? 10 : 1); srcMon ? source.step(n) : viewer.step(n); }
  else if (k === "ArrowUp") { did(); jumpPoint(editPoints(), -1); }
  else if (k === "ArrowDown") { did(); jumpPoint(editPoints(), 1); }
  else if (k === "Home") { did(); srcMon ? source.seek(0) : viewer.seek(0); }
  else if (k === "End") { did(); srcMon ? source.seek(source.length()) : viewer.seek(store.end()); }
  else if (lk === "i" && sh) { if (store.project.io) viewer.seek(store.project.io.in); }
  else if (lk === "o" && sh) { if (store.project.io) viewer.seek(store.project.io.out); }
  else if (lk === "i") srcMon ? source.markIn() : setIO("in");
  else if (lk === "o") srcMon ? source.markOut() : setIO("out");
  else if (lk === "x" && alt) { did(); srcMon ? source.clearIO() : clearIO(); }
  else if (lk === "x") markClip();
  else if (k === ",") source.edit(true);
  else if (k === ".") source.edit(false);
  else if (k === ";") liftExtract(false);
  else if (k === "'") liftExtract(true);
  else if (lk === "m" && sh) jumpPoint((store.project.marks || []).map((m) => m.t).sort((a, b) => a - b), 1);
  else if (lk === "m") markers.add();
  else if (lk === "q") rippleTrim(false);
  else if (lk === "w") rippleTrim(true);
  else if (lk === "f") matchFrame();
  else if (lk === "s") toggleSnap();
  else if (k === "Delete" || k === "Backspace") { did(); if (!(ec.kfSel && layout.focused === "pane-ec" && ec.deleteSelectedKey())) deleteSelected(sh); }
  else if (k === "+" || k === "=") timeline.zoom(1.4);
  else if (k === "-") timeline.zoom(1 / 1.4);
  else if (k === "\\") timeline.fit();
  else if (k === "`") maximizePane();
  else if (k === "Escape") { if (document.querySelector(".pane.maxed")) maximizePane(); else store.select([]); }
  else if (TOOL_KEYS[lk] && !alt) setTool(TOOL_KEYS[lk]);
}

function toggleSnap() {
  timeline.snapping = !timeline.snapping;
  $("#tl-snap").classList.toggle("on", timeline.snapping);
  layout.setHint(timeline.snapping ? t("snapOn") : t("snapOff"));
}

function maximizePane() {
  const open = document.querySelector(".pane.maxed");
  if (open) { open.classList.remove("maxed"); window.dispatchEvent(new Event("resize")); return; }
  const pane = document.getElementById(layout.focused || "pane-prog");
  if (!pane || pane.id === "tools") return;
  pane.classList.add("maxed");
  window.dispatchEvent(new Event("resize"));
}

function shortcutsDialog() {
  const m = modal(t("shortcuts"), { wide: true });
  const groups = [
    [t("k_playback"), [["Space", t("k_play")], ["J / K / L", t("k_shuttle")], ["← / →", t("k_frame")], ["Shift + ← / →", t("k_frame10")], ["↑ / ↓", t("k_cut")], ["Home / End", t("k_startEnd")], ["Shift + M / Ctrl + Shift + M", t("k_nextMarker")]]],
    [t("k_marking"), [["I / O", t("markIn") + " / " + t("markOut")], ["X", t("markClip")], ["Alt + X", t("clearInOut")], ["Shift + I / O", t("k_goInOut")], ["M", t("addMarker")], ["F", t("k_matchFrame")]]],
    [t("k_editing"), [[",", t("insert")], [".", t("overwrite")], [";", t("k_lift")], ["'", t("k_extract")], ["Ctrl + K", t("k_addEdit")], ["Ctrl + Shift + K", t("k_addEditAll")], ["Q / W", t("k_rippleTrim")],
      ["Delete", t("delete")], ["Shift + Delete", t("k_ripple")], ["Ctrl + D", t("k_defaultTrans")], ["Ctrl + Z / Ctrl + Y", t("undo") + " / " + t("redo")]]],
    [t("k_tools"), [["V", t("toolSelect")], ["B", t("toolRipple")], ["N", t("toolRoll")], ["R", t("toolRate")], ["C", t("toolRazor")], ["Y", t("toolSlip")], ["U", t("toolSlide")], ["H", t("toolHand")], ["T", t("toolType")]]],
    [t("k_view"), [["S", t("snap")], ["+ / −", t("k_zoom")], ["\\", t("fit")], ["`", t("k_maximize")], ["Alt + Shift + 1…5", t("workspace")], ["Ctrl + " + t("k_wheel"), t("k_zoom")], ["Alt", t("k_nosnap")]]],
    [t("k_file"), [["Ctrl + I", t("import")], ["Ctrl + S", t("k_save")], ["Ctrl + E", t("export")], ["Ctrl + Shift + E", t("exportFrame")]]],
  ];
  m.body.append(h("div", { class: "keys-grid" }, ...groups.map(([title, rows]) => h("div", {}, h("h4", {}, title),
    h("table", { class: "keys" }, ...rows.map(([a, b]) => h("tr", {}, h("td", { dir: "ltr" }, h("kbd", {}, a)), h("td", {}, b))))))));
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
    // A tab in the Project panel, and a button for it in the top bar.
    addPanel({ id, title, icon: ic = "" }) {
      const name = `${pl.id}-${id || "main"}`;
      const tab = h("button", { "data-tab": name }, `${ic} ${title}`.trim());
      tab.onclick = () => showLeft(name);
      $("#left-tabs").append(tab);
      const panel = h("section", { id: "panel-" + name, class: "panel" });
      $("#left").append(panel);
      const show = () => { showLeft(name); };
      $("#plugin-buttons").append(h("button", { class: "page", title, onclick: show }, `${ic} ${title}`.trim()));
      return { el: panel, show, tab };
    },
    addToolbarButton({ label, icon: ic = "", onClick, title }) {
      const b = h("button", { class: "page", title: title || label, onclick: onClick }, `${ic} ${label}`.trim());
      $("#plugin-buttons").append(b);
      return b;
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
async function main() {
  info = await get("/api/info");
  document.body.classList.toggle("phone", !info.local);
  await setLang(info.settings.lang || "en", info.plugins);
  fillIcons();
  const langSel = $("#lang");
  for (const l of info.langs) langSel.append(h("option", { value: l, selected: l === getLang() }, LANG_NAMES[l] || l));
  langSel.onchange = async () => { await post("/api/settings", { lang: langSel.value }); location.reload(); };

  layout = new Layout();
  const wsSel = $("#workspace");
  for (const k of Object.keys(WORKSPACES)) wsSel.append(h("option", { value: k, selected: k === layout.ws }, t("ws_" + k)));
  wsSel.onchange = () => layout.apply(wsSel.value);

  viewer = new Viewer($("#viewer"), store);
  timeline = new Timeline($("#timeline"), store, { onSeek: (tm) => viewer.seek(tm), getTime: () => viewer.t });
  jobsBar = new JobsBar($("#jobs"));
  jobsBar.render();
  ec = new EffectControls($("#effect-controls"), store, { getTime: () => viewer.t, seek: (tm) => { viewer.pause(); viewer.seek(Math.round(tm * store.fps) / store.fps); } });
  ec.onDelete = () => deleteSelected(false);
  ec.onOpenLumetri = () => layout.showTab("pane-right", "color");
  lumetri = new Lumetri($("#lumetri"), store);
  effects = new EffectsBrowser($("#effects"), store, { getTime: () => viewer.t, addTransition, addLight, addTitle: (s) => addTitle(s), openLumetri: () => layout.showTab("pane-right", "color") });
  source = new SourceMonitor($("#source"), store, { getTime: () => viewer.t, seekProgram: (tm) => viewer.seek(tm) });
  source.onOpen = () => layout.showTab("pane-ec", "source");
  bin = new ProjectPanel($("#panel-media"), store, { getTime: () => viewer.t, jobs: jobsBar, onOpenSource: (m) => source.open(m) });
  infoPanel = new InfoPanel($("#panel-info"), store, { getBinSel: () => bin.sel });
  bin.onSelect = () => infoPanel.render();
  markers = new MarkersPanel($("#panel-markers"), store, { getTime: () => viewer.t, seek: (tm) => viewer.seek(tm), saveFile });
  historyPanel = new HistoryPanel($("#panel-history"), store);
  mixer = new AudioMixer($("#mixer"), store);
  scopes = new Scopes($("#scopes"), { source: () => (viewer.useExact ? viewer.exact : viewer.glCanvas), visible: () => layout.activeTab("pane-ec") === "scopes" && !document.hidden });
  new MeterPanel($("#meter"), () => viewer.playing || (source.v && !source.v.paused));
  progScrub = new ScrubBar($("#prog-scrub"), { duration: () => Math.max(1, store.end()), time: () => viewer.t, seek: (tm) => { viewer.pause(); viewer.seek(tm); }, io: () => store.project?.io, marks: () => store.project?.marks });
  layout.onTab((pane, tab) => { if (tab === "scopes") requestAnimationFrame(() => scopes.update(true)); if (pane === "pane-ec" && tab === "mixer") mixer.render(); });
  layout.apply(layout.ws, false);

  // timeline callbacks
  timeline.on((text) => layout.setHint(text));
  timeline.onOpen = (c) => {
    const m = store.project.media[c.media];
    if (m && c.type !== "title" && c.type !== "light") { source.open(m); const at = c.in || 0; source.v.addEventListener("loadedmetadata", () => source.seek(at), { once: true }); }
    else layout.showTab("pane-ec", "ec");
  };
  timeline.onMarkOpen = () => showLeft("markers");
  timeline.onTransition = () => layout.showTab("pane-ec", "ec");
  timeline.onTypeAt = (tm) => addTitle("text", tm);
  store.on("select", () => { if (store.selected().length || store.selectedTransition()) { const tab = layout.activeTab("pane-ec"); if (tab !== "ec" && tab !== "source" && layout.ws !== "color") layout.showTab("pane-ec", "ec"); } });

  // program monitor
  let wasPlaying = null;
  const durText = () => { const io = store.project?.io; return fmtTC(io && io.out > io.in ? io.out - io.in : store.end(), store.fps); };
  viewer.onTime((tm, playing) => {
    if (playing) timeline.follow_(tm);
    timeline.invalidate();
    ec.onTime();
    const tc = fmtTC(tm, store.fps);
    $("#t-time").textContent = tc; $("#tl-time").textContent = tc;
    if (playing !== wasPlaying) { wasPlaying = playing; $("#t-play").innerHTML = icon(playing ? "pause" : "play", 18); $("#t-play").title = playing ? t("pause") : t("play"); }
    progScrub.draw();
  });
  viewer.onDraw(() => scopes.update());
  const zoomSel = $("#prog-zoom");
  for (const [v, label] of [[0, t("fit")], [0.25, "25%"], [0.5, "50%"], [0.75, "75%"], [1, "100%"], [1.5, "150%"], [2, "200%"]]) zoomSel.append(h("option", { value: v }, label));
  zoomSel.onchange = () => viewer.setZoom(Number(zoomSel.value));
  tcEntry($("#t-time"), (tm) => viewer.seek(tm));
  tcEntry($("#tl-time"), (tm) => viewer.seek(tm));

  store.on("change", (ev) => {
    const p = store.project;
    $("#proj-name").textContent = p?.name || "";
    $("#prog-seq").textContent = p ? p.name : "";
    $("#btn-undo").disabled = !store.history.length;
    $("#btn-redo").disabled = !store.future.length;
    $("#save-state").textContent = store.dirty ? " •" : "";
    $("#t-dur").textContent = durText();
    if (ev.load || ev.remote) viewer.resize();
    if (ev.reloaded) toast(t("changedElsewhere"), "info", 5000);
    $("#t-exact").checked = viewer.useExact;
    progScrub.draw();
  });
  store.on("history", () => { $("#btn-undo").disabled = !store.history.length; $("#btn-redo").disabled = !store.future.length; $("#btn-undo").title = store.history.length ? `${t("undo")}: ${store.history.at(-1).label || ""}` : t("undo"); });
  store.on("saved", () => { $("#save-state").textContent = ""; });
  store.on("error", (e) => toast(t("saveFailed") + ": " + e.message, "error"));

  listen({
    job: (j) => { jobUpdate(j); jobsBar.update(j); },
    project: (ev) => store.remoteChanged(ev),
    open: () => {},
  });

  // buttons
  document.querySelectorAll("#left-tabs > button[data-tab]").forEach((b) => (b.onclick = () => showLeft(b.dataset.tab)));
  document.querySelectorAll("#tools button[data-tool]").forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  $("#t-play").onclick = () => viewer.toggle();
  $("#t-back").onclick = () => viewer.step(-1);
  $("#t-fwd").onclick = () => viewer.step(1);
  $("#t-prev").onclick = () => jumpPoint(editPoints(), -1);
  $("#t-next").onclick = () => jumpPoint(editPoints(), 1);
  $("#t-in").onclick = () => setIO("in");
  $("#t-out").onclick = () => setIO("out");
  $("#t-marker").onclick = () => markers.add();
  $("#t-still").onclick = exportFrame;
  $("#t-exact").onchange = async (e) => {
    if (!e.target.checked) { viewer.setExact(null); return; }
    e.target.checked = false;
    try {
      const rev = store.project.rev;
      const r = await startRender(store, jobsBar, { res: 720, kind: "preview" });
      viewer.setExact({ url: r.url, rev: store.project.rev === rev ? rev : -1 });
      e.target.checked = viewer.useExact;
    } catch (err) { if (!err.cancelled) toast(err.message, "error"); }
  };
  $("#tl-snap").onclick = toggleSnap;
  $("#tool-split").onclick = () => addEdit(false);
  $("#tool-delete").onclick = () => deleteSelected(false);
  $("#tl-addtrack").onclick = (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); timeline.addTrackMenu(r.left, r.bottom + 2); };
  $("#tool-title").onclick = () => addTitle("text");
  $("#tool-light").onclick = () => addLight();
  $("#zoom-in").onclick = () => timeline.zoom(1.4);
  $("#zoom-out").onclick = () => timeline.zoom(1 / 1.4);
  $("#zoom-fit").onclick = () => timeline.fit();
  $("#btn-undo").onclick = () => store.undo();
  $("#btn-redo").onclick = () => store.redo();
  $("#btn-export").onclick = () => exportDialog(store, jobsBar, info);
  $("#page-import").onclick = () => { layout.apply("assembly"); wsSel.value = "assembly"; showLeft("media"); bin.importDialog(); };
  $("#page-edit").onclick = () => { layout.apply("editing"); wsSel.value = "editing"; };
  $("#btn-phone").onclick = () => phoneDialog();
  $("#btn-project").onclick = () => projectsDialog(openProject);
  $("#btn-home").onclick = () => projectsDialog(openProject);
  $("#btn-full").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}));
  const menu = $("#menu");
  $("#btn-menu").onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  document.addEventListener("click", () => { menu.hidden = true; });
  menu.onclick = (e) => {
    const act = e.target.closest("button")?.dataset.act;
    if (act === "projects") projectsDialog(openProject);
    if (act === "seq") { store.select([]); layout.showTab("pane-ec", "ec"); }
    if (act === "resetws") layout.resetWorkspace();
    if (act === "update") checkUpdate();
    if (act === "keys") shortcutsDialog();
    if (act === "about") toast(`ET-MOTION ${info.version} · FFmpeg ${info.tools.ffmpeg ? "✓" : "✗"} · GPU ${info.tools.nvenc ? "✓" : "✗"}`, "info", 6000);
  };
  document.addEventListener("keydown", keys);
  window.addEventListener("beforeunload", () => { if (store.dirty) store.save(); });
  if (!info.tools.ffmpeg) toast(t("noFfmpeg"), "error", 15000);
  apply();
  setTool("select");

  await loadPlugins();
  const last = info.settings.lastProject;
  const list = await get("/api/projects");
  if (last && list.some((p) => p.id === last)) await openProject(last);
  else await projectsDialog(openProject, { mustPick: true });
}

main().catch((e) => { console.error(e); document.body.append(h("pre", { class: "error pad" }, String(e.stack || e))); });

window.__etm = { store, get viewer() { return viewer; }, get timeline() { return timeline; }, get layout() { return layout; }, get source() { return source; } };
