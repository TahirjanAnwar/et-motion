// The top bar like FilmCraft's: Home, the pages, the menus (File, Edit, View, Window, Help), the project
// title in the middle, then the workspace switcher and the quick actions (language, phone, quick export,
// progress, search, volume, full screen). Also the Program monitor's drop-downs and its button editor.
import { keyHint as K } from "./keymap.js";
import { t, LANG_NAMES, getLang } from "./i18n.js";
import { h, contextMenu } from "./dialogs.js";
import { setMasterVolume, masterVolume } from "./meter.js";
import { icon } from "./icons.js";
import { UI_SIZES, UI_FONTS, UI_FONT_NAMES, UG_FONTS, uiState, applyUi } from "./ui.js";

const $ = (s) => document.querySelector(s);
const below = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.bottom + 2]; };
const mod = navigator.platform?.startsWith("Mac") ? "⌘" : "Ctrl+";

// The panels the Window menu lists, in FilmCraft's order.
const WINDOW_PANELS = ["color", "scopes", "mixer", "effectControls:ec", "effects", "essentialGraphics:graphics", "essentialSound:sound", "history", "info",
  "markers", "program", "project", "properties", "source", "textPanel:text", "timeline", "tracker"];

export function initTopBar(app) {
  const { layout, store } = app;

  // ---------- workspaces ----------
  const wsName = $("#ws-name");
  const showWs = () => { wsName.textContent = layout.wsName().toLocaleUpperCase(getLang()); };
  app.setWorkspace = (ws) => { layout.apply(ws); showWs(); };
  layout.onWs = showWs;
  $("#ws-switch").onclick = (e) => {
    e.stopPropagation();
    const [x, y] = below(e.currentTarget);
    contextMenu(x, y, layout.wsItems("", app.setWorkspace));
  };
  showWs();

  // the interface fonts (and, in Uyghur, the font of the Uyghur letters)
  const fontItems = () => {
    const st = uiState();
    return [
      ...Object.keys(UI_FONTS).map((k) => ({ label: k === "default" ? t("uiFontDefault") : k === "system" ? t("uiFontSystem") : UI_FONT_NAMES[k],
        checked: st.font === k, onClick: () => applyUi({ font: k }) })),
      ...(getLang() === "ug" ? [{ sep: true }, { label: t("uiFontUg"), disabled: true },
        ...Object.keys(UG_FONTS).map((k) => ({ label: "   " + t("ugFont_" + k), checked: st.ug === k, onClick: () => applyUi({ ug: k }) }))] : []),
    ];
  };

  // ---------- menus ----------
  const MENUS = {
    file: () => [
      { label: t("projects") + "…", onClick: app.projects },
      { label: t("import") + "…", hint: K("import"), onClick: app.importMedia },
      { label: t("importCaptions") + "…", onClick: app.importCaptions },
      { sep: true },
      { label: t("k_save"), hint: K("save"), onClick: app.save },
      { label: t("saveAs") + "…", hint: K("saveAs"), onClick: app.saveAs },
      { label: t("exportPage"), hint: K("pageExport"), onClick: () => layout.setPage("export") },
      { label: t("quickExport") + "…", hint: K("quickExport"), onClick: app.exportMovie },
      { label: t("exportFrame"), hint: K("exportFrame"), onClick: app.exportFrame },
      { label: t("exportCaptions") + "…", onClick: app.exportCaptions },
      { sep: true },
      { label: t("importTimeline") + "…", onClick: app.importTimeline },
      { label: t("exportTimeline"), sub: [
        { label: "XML (Final Cut Pro 7) …", onClick: () => app.exportTimeline("xml") },
        { label: "FCPXML 1.9 …", onClick: () => app.exportTimeline("fcpxml") },
        { label: "EDL (CMX 3600) …", onClick: () => app.exportTimeline("edl") },
        { label: "OpenTimelineIO (.otio) …", onClick: () => app.exportTimeline("otio") },
      ] },
      { label: t("versions") + "…", hint: K("versions"), onClick: app.versions },
      { sep: true },
      { label: t("sequenceSettings") + "…", onClick: app.sequenceSettings },
    ],
    edit: () => [
      { label: store.history.length ? `${t("undo")} ${store.history.at(-1).label || ""}` : t("undo"), hint: K("undo"), disabled: !store.history.length, onClick: () => store.undo() },
      { label: store.future.length ? `${t("redo")} ${store.future.at(-1).label || ""}` : t("redo"), hint: K("redo"), disabled: !store.future.length, onClick: () => store.redo() },
      { sep: true },
      { label: t("cut"), hint: K("cut"), onClick: () => app.cmd("cut") },
      { label: t("copy"), hint: K("copy"), onClick: () => app.cmd("copy") },
      { label: t("paste"), hint: K("paste"), disabled: !app.canPaste(), onClick: () => app.cmd("paste") },
      { label: t("pasteInsert"), hint: K("pasteInsert"), disabled: !app.canPaste(), onClick: () => app.cmd("pasteInsert") },
      { label: t("duplicate"), hint: K("duplicate"), onClick: () => app.cmd("duplicate") },
      { sep: true },
      { label: t("k_addEdit"), hint: K("addEdit"), onClick: () => app.addEdit(false) },
      { label: t("nest"), hint: K("nest"), onClick: app.nest },
      { label: t("trimEdit"), hint: K("trimEdit"), onClick: app.trimEdit },
      { label: t("delete"), hint: K("delete"), onClick: () => app.deleteSelected(false) },
      { label: t("k_ripple"), hint: K("rippleDelete"), onClick: () => app.deleteSelected(true) },
      { label: t("selectAll"), hint: K("selectAll"), onClick: () => app.cmd("selectAll") },
      { label: t("deselectAll"), hint: K("deselectAll"), onClick: () => store.select([]) },
      { sep: true },
      { label: t("addTitle"), onClick: () => app.addTitle("text") },
      { label: t("add3dText"), onClick: () => app.add3d({ kind: "text" }) },
      { label: t("add3dShape"), onClick: () => app.add3d({ kind: "shape", shape: "heart" }) },
      { label: t("add3dModel") + "…", onClick: () => app.import3d() },
      { label: t("newShape"), sub: [
        { label: t("shk_rect"), hint: K("toolRect"), onClick: () => app.addShape("rect") },
        { label: t("shk_ellipse"), hint: K("toolEllipse"), onClick: () => app.addShape("ellipse") },
        { label: t("shk_polygon"), onClick: () => app.addShape("polygon") },
      ] },
      { label: t("addLight"), onClick: () => app.addLight() },
      { label: t("addCaption"), onClick: () => app.addCaption() },
      { label: t("addTrack") + "…", onClick: () => { const [x, y] = below($("#menubar [data-menu=edit]")); app.timeline.addTrackMenu(x, y); } },
      ...(app.pluginItems?.length ? [{ sep: true }, ...app.pluginItems.map((it) => ({ label: it.label, onClick: it.onClick }))] : []),
      { sep: true },
      { label: t("syncSound") + "…", disabled: !app.local, onClick: app.syncSound },
      { label: t("stabilize"), disabled: !app.local, onClick: app.stabilize },
      { label: t("trackMotion"), onClick: app.trackMotion },
      { label: t("motionBlur"), onClick: () => app.motionBlur() },
      { label: t("removeBg"), disabled: !app.local, onClick: app.removeBg },
      { label: t("removeObj"), disabled: !app.local, onClick: app.removeObj },
      { label: t("replaceSky"), disabled: !app.local, onClick: app.replaceSky },
      { label: t("relight"), onClick: app.relight },
      { sep: true },
      { label: t("shortcutsEdit") + "…", hint: K("shortcuts"), onClick: app.shortcuts },
    ],
    view: () => [
      { label: t("zoomIn"), hint: K("zoomIn"), onClick: () => app.timeline.zoom(1.4) },
      { label: t("zoomOut"), hint: K("zoomOut"), onClick: () => app.timeline.zoom(1 / 1.4) },
      { label: t("fit"), hint: K("fit"), onClick: () => app.timeline.fit() },
      { sep: true },
      { label: t("tlLook"), sub: app.timeline.lookItems() },
      { label: t("uiTextSize"), sub: UI_SIZES.map((n) => ({ label: n + "%", checked: uiState().size === n, onClick: () => applyUi({ size: n }) })) },
      { label: t("uiFont"), sub: fontItems() },
      { label: t("snap"), hint: K("snap"), checked: app.timeline.snapping, onClick: app.toggleSnap },
      { label: t("exactPreview"), checked: app.viewer.useExact, onClick: () => app.toggleExact(!app.viewer.useExact) },
      { label: t("safeMargins"), checked: app.viewer.el.classList.contains("safe"), onClick: app.toggleSafe },
      { sep: true },
      { label: t("k_maximize"), hint: K("maximize"), onClick: () => layout.maximize() },
      { label: t("fullScreen"), onClick: fullScreen },
    ],
    window: () => [
      { label: t("workspace"), disabled: true },
      ...layout.wsItems("   ", app.setWorkspace).filter((x) => !x.sep),
      { sep: true },
      // every panel, with the ones of the open page (Render Settings …): a closed one comes back to its place
      ...[...new Set([...WINDOW_PANELS.map((x) => x.split(":")[1] || x), ...layout.pagePanels()])]
        .map((id) => ({ label: layout.title(id), checked: layout.isShown(id), onClick: () => layout.show(id) }))
        .sort((a, b) => a.label.localeCompare(b.label, getLang())),
      ...layout.extra.map((x) => ({ label: x.title, checked: layout.isShown(x.id), onClick: () => layout.show(x.id) })),
    ],
    help: () => [
      { label: t("shortcutsEdit") + "…", onClick: app.shortcuts },
      { label: t("usePhone") + "…", onClick: app.phone },
      { label: t("checkUpdates"), onClick: app.checkUpdate, disabled: !app.info.local },
      { sep: true },
      { label: t("reportBug") + "…", onClick: app.reportBug, disabled: !app.info.local },
      { sep: true },
      { label: t("about"), onClick: app.about },
    ],
  };
  let openMenu = null;
  const showMenu = (btn) => {
    const m = contextMenu(...below(btn), MENUS[btn.dataset.menu]());
    openMenu = btn; btn.classList.add("open");
    new MutationObserver((_, ob) => { if (!m.isConnected) { btn.classList.remove("open"); if (openMenu === btn) openMenu = null; ob.disconnect(); } }).observe(document.body, { childList: true });
  };
  // A press on the button of the open menu: the menu's own "click outside" closes it before this
  // button hears the click, so it is noted first (window capture runs before that), and the click then
  // leaves the menu closed instead of opening it again.
  let pressedOpen = null;
  window.addEventListener("pointerdown", (e) => {
    const b = e.target.closest?.("#menubar [data-menu]");
    pressedOpen = b && openMenu === b && document.querySelector(".ctx-menu") ? { b, at: performance.now() } : null;
  }, true);
  for (const b of document.querySelectorAll("#menubar [data-menu]")) {
    // a click right after the pointer opened this menu by moving onto it keeps it open
    b.onclick = (e) => {
      e.stopPropagation();
      const wasOpen = pressedOpen?.b === b; pressedOpen = null;
      if (wasOpen) {
        if (performance.now() - (b._hoverAt || 0) < 400 && !document.querySelector(".ctx-menu")) showMenu(b);
        return;
      }
      if (openMenu === b) { if (performance.now() - (b._hoverAt || 0) > 400) document.querySelector(".ctx-menu")?.remove(); return; }
      showMenu(b);
    };
    // moving across the bar while a menu is open opens the next one, like a menu bar
    b.onpointerenter = () => { if (openMenu && openMenu !== b) { showMenu(b); b._hoverAt = performance.now(); } };
  }

  // ---------- quick actions ----------
  $("#btn-lang").onclick = (e) => {
    e.stopPropagation();
    contextMenu(...below(e.currentTarget), app.info.langs.map((l) => ({ label: LANG_NAMES[l] || l, checked: l === getLang(), onClick: () => app.setLang(l) })));
  };
  $("#btn-quick").onclick = app.exportMovie;
  $("#btn-progress").onclick = (e) => {
    e.stopPropagation();
    const jobs = [...app.jobs.items.values()];
    contextMenu(...below(e.currentTarget), jobs.length ? jobs.map((j) => ({ label: `${j.label}  ${Math.round((j.progress || 0) * 100)}%`, disabled: true })) : [{ label: t("noJobs"), disabled: true }]);
  };
  $("#btn-search").onclick = () => { layout.show("effects"); const s = document.querySelector("#effects input[type=search], #effects input"); s?.focus(); s?.select?.(); };
  $("#btn-volume").onclick = (e) => {
    e.stopPropagation();
    const [x, y] = below(e.currentTarget);
    document.querySelectorAll(".ctx-menu").forEach((m) => m.remove());
    const val = h("span", { class: "tc blue", dir: "ltr" });
    const range = h("input", { type: "range", min: 0, max: 100, step: 1, value: Math.round(masterVolume() * 100) });
    const show = () => { val.textContent = range.value + "%"; $("#btn-volume").innerHTML = icon(Number(range.value) ? "volume" : "mute", 18); };
    range.oninput = () => { setMasterVolume(Number(range.value) / 100); localStorage.setItem("etm-volume", range.value); show(); };
    const pop = h("div", { class: "menu ctx-menu pop-volume" }, h("div", { class: "pop-row" }, h("span", {}, t("masterVolume")), val), range);
    document.body.append(pop);
    const r = pop.getBoundingClientRect();
    pop.style.top = y + "px"; pop.style.left = Math.max(4, Math.min(x - r.width / 2, innerWidth - r.width - 4)) + "px"; pop.style.insetInlineEnd = "auto";
    const close = (ev) => { if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener("pointerdown", close, true); } };
    setTimeout(() => document.addEventListener("pointerdown", close, true));
    show();
  };
  const saved = localStorage.getItem("etm-volume");
  if (saved !== null) setMasterVolume(Number(saved) / 100);
  $("#btn-full").onclick = fullScreen;
  $("#btn-update").onclick = app.checkUpdate;
  $("#btn-phone").onclick = app.phone;
  $("#btn-home").onclick = app.projects;
  $("#btn-project").onclick = app.projects;
  // Import: its own page (like the big editors'); a page button closes it again
  $("#page-import").onclick = () => app.importMedia();
  const leaveImport = () => { if (app.importPage?.isOpen()) app.importPage.close(); };
  $("#page-edit").onclick = () => { leaveImport(); if (layout.page !== "edit") layout.setPage("edit"); else if (layout.ws === "assembly") app.setWorkspace("editing"); };
  for (const pg of ["color", "sound", "vfx", "export"]) $("#page-" + pg).onclick = () => { leaveImport(); layout.setPage(pg); };
  const showPage = () => { document.querySelectorAll("#pages [data-page]").forEach((b) => b.classList.toggle("on", b.dataset.page === layout.page)); showWs(); };
  layout.onPage(showPage);
  showPage();
  // keep the progress dot in step with the jobs
  const dot = $("#progress-dot");
  new MutationObserver(() => { dot.hidden = !app.jobs.items.size; }).observe($("#jobs"), { childList: true });

  // ---------- Program monitor: zoom, playback resolution, settings, button editor ----------
  const zoomBtn = $("#prog-zoom"), resBtn = $("#prog-res");
  const ZOOMS = [[0, t("fit")], [0.25, "25%"], [0.5, "50%"], [0.75, "75%"], [1, "100%"], [1.5, "150%"], [2, "200%"]];
  const RES = [[1, t("resFull")], [0.5, "1/2"], [0.25, "1/4"]];
  const label = (btn, text) => { btn.querySelector("span").textContent = text; };
  zoomBtn.onclick = (e) => { e.stopPropagation(); contextMenu(...below(zoomBtn), ZOOMS.map(([v, l]) => ({ label: l, checked: app.viewer.zoomLevel === v, onClick: () => { app.viewer.pan = { x: 0, y: 0 }; app.viewer.setZoom(v); label(zoomBtn, l); } }))); };
  resBtn.onclick = (e) => { e.stopPropagation(); contextMenu(...below(resBtn), RES.map(([v, l]) => ({ label: l, checked: app.viewer.resScale === v, onClick: () => { app.viewer.setResolution(v); label(resBtn, l); localStorage.setItem("etm-res", v); } }))); };
  label(zoomBtn, t("fit"));
  // the wheel over the monitor zooms: the button shows the size (17%)
  app.viewer.onZoom((z) => label(zoomBtn, z ? Math.round(z * 100) + "%" : t("fit")));
  const res = Number(localStorage.getItem("etm-res")) || 1;
  app.viewer.setResolution(res); label(resBtn, (RES.find(([v]) => v === res) || RES[0])[1]);
  $("#prog-set").onclick = (e) => {
    e.stopPropagation();
    contextMenu(...below(e.currentTarget), [
      { label: t("exactPreview"), checked: app.viewer.useExact, onClick: () => app.toggleExact(!app.viewer.useExact) },
      { label: t("safeMargins"), checked: app.viewer.el.classList.contains("safe"), onClick: app.toggleSafe },
      { label: t("loop"), checked: app.viewer.loopOn, onClick: () => app.toggleLoop() },
    ]);
  };
  // "+": which optional buttons the transport shows (saved)
  const opts = new Set(JSON.parse(localStorage.getItem("etm-transport") || "[]"));
  const showOpts = () => { for (const b of document.querySelectorAll("#transport .opt")) b.hidden = !opts.has(b.dataset.opt); };
  $("#t-more").onclick = (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    contextMenu(r.left - 160, r.top - 100, [["prev", "prevCut"], ["next", "nextCut"], ["loop", "loop"]].map(([k, key]) => ({
      label: t(key), checked: opts.has(k), onClick: () => { opts.has(k) ? opts.delete(k) : opts.add(k); localStorage.setItem("etm-transport", JSON.stringify([...opts])); showOpts(); },
    })));
  };
  showOpts();
}

function fullScreen() { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}); }
