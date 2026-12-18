// Keyboard shortcuts: every command with its default keys, the user's own keys (kept in this
// browser), and the Keyboard Shortcuts window (a drawn keyboard, a searchable list, record a key,
// conflicts, import / export, reset).
import { t } from "./i18n.js";
import { h, modal, toast } from "./dialogs.js";
import { WORKSPACES } from "./layout.js";

// [id, group, label key, default keys]
export const COMMANDS = [
  ["play", "playback", "k_play", ["Space"]],
  ["shuttleBack", "playback", "k_shuttleBack", ["J"]],
  ["stop", "playback", "k_stop", ["K"]],
  ["shuttleFwd", "playback", "k_shuttleFwd", ["L"]],
  ["frameBack", "playback", "k_frameBack", ["ArrowLeft"]],
  ["frameFwd", "playback", "k_frameFwd", ["ArrowRight"]],
  ["back10", "playback", "k_back10", ["Shift+ArrowLeft"]],
  ["fwd10", "playback", "k_fwd10", ["Shift+ArrowRight"]],
  ["prevEdit", "playback", "k_prevEdit", ["ArrowUp"]],
  ["nextEdit", "playback", "k_nextEdit", ["ArrowDown"]],
  ["goStart", "playback", "k_goStart", ["Home"]],
  ["goEnd", "playback", "k_goEnd", ["End"]],
  ["nextMarker", "playback", "k_nextMarkerOne", ["Shift+M"]],
  ["prevMarker", "playback", "k_prevMarker", ["Ctrl+Shift+M"]],

  ["markIn", "marking", "markIn", ["I"]],
  ["markOut", "marking", "markOut", ["O"]],
  ["markClip", "marking", "markClip", ["X"]],
  ["clearInOut", "marking", "clearInOut", ["Alt+X", "Ctrl+Shift+X"]],
  ["goIn", "marking", "k_goIn", ["Shift+I"]],
  ["goOut", "marking", "k_goOut", ["Shift+O"]],
  ["addMarker", "marking", "addMarker", ["M"]],
  ["matchFrame", "marking", "k_matchFrame", ["F"]],

  ["insert", "editing", "insert", [","]],
  ["overwrite", "editing", "overwrite", ["."]],
  ["lift", "editing", "k_lift", [";"]],
  ["extract", "editing", "k_extract", ["'"]],
  ["addEdit", "editing", "k_addEdit", ["Ctrl+K"]],
  ["addEditAll", "editing", "k_addEditAll", ["Ctrl+Shift+K"]],
  ["rippleTrimPrev", "editing", "k_rippleTrimPrev", ["Q"]],
  ["rippleTrimNext", "editing", "k_rippleTrimNext", ["W"]],
  ["delete", "editing", "delete", ["Delete", "Backspace"]],
  ["rippleDelete", "editing", "k_ripple", ["Shift+Delete", "Shift+Backspace"]],
  ["defaultTransition", "editing", "k_defaultTrans", ["Ctrl+D"]],
  ["undo", "editing", "undo", ["Ctrl+Z"]],
  ["redo", "editing", "redo", ["Ctrl+Y", "Ctrl+Shift+Z"]],
  ["cut", "editing", "cut", ["Ctrl+X"]],
  ["copy", "editing", "copy", ["Ctrl+C"]],
  ["paste", "editing", "paste", ["Ctrl+V"]],
  ["pasteInsert", "editing", "pasteInsert", ["Ctrl+Shift+V"]],
  ["duplicate", "editing", "duplicate", ["Ctrl+Shift+D"]],
  ["selectAll", "editing", "selectAll", ["Ctrl+A"]],
  ["deselectAll", "editing", "deselectAll", ["Ctrl+Shift+A"]],
  ["nest", "editing", "nest", ["Alt+N"]],
  ["trimEdit", "editing", "trimEdit", ["Shift+T"]],
  ["trimType", "editing", "trimType", ["Ctrl+T"]],
  ["trimBack1", "editing", "trimBack1", ["Alt+ArrowLeft"]],
  ["trimFwd1", "editing", "trimFwd1", ["Alt+ArrowRight"]],
  ["trimBack5", "editing", "trimBack5", ["Alt+Shift+ArrowLeft"]],
  ["trimFwd5", "editing", "trimFwd5", ["Alt+Shift+ArrowRight"]],
  ["playAround", "editing", "k_playAround", ["Shift+K"]],

  ["toolSelect", "tools", "toolSelect", ["V"]],
  ["toolRipple", "tools", "toolRipple", ["B"]],
  ["toolRoll", "tools", "toolRoll", ["N"]],
  ["toolRate", "tools", "toolRate", ["R"]],
  ["toolRazor", "tools", "toolRazor", ["C"]],
  ["toolSlip", "tools", "toolSlip", ["Y"]],
  ["toolSlide", "tools", "toolSlide", ["U"]],
  ["toolPen", "tools", "toolPen", ["P"]],
  ["toolRect", "tools", "toolRect", ["Ctrl+Alt+R"]],
  ["toolEllipse", "tools", "toolEllipse", ["Ctrl+Alt+E"]],
  ["toolHand", "tools", "toolHand", ["H"]],
  ["toolType", "tools", "toolType", ["T"]],

  ["snap", "view", "snap", ["S"]],
  ["zoomIn", "view", "zoomIn", ["=", "Shift+=", "NumpadAdd"]],
  ["zoomOut", "view", "zoomOut", ["-", "NumpadSubtract"]],
  ["fit", "view", "fit", ["\\"]],
  ["maximize", "view", "k_maximize", ["`"]],
  ["escape", "view", "k_escape", ["Escape"]],
  ["pageEdit", "view", () => t("goToPage") + ": " + t("edit"), ["Shift+4"]],
  ["pageVfx", "view", () => t("goToPage") + ": " + t("pg_vfx"), ["Shift+5"]],
  ["pageColor", "view", () => t("goToPage") + ": " + t("pg_color"), ["Shift+6"]],
  ["pageSound", "view", () => t("goToPage") + ": " + t("pg_sound"), ["Shift+7"]],
  ["pageExport", "view", () => t("goToPage") + ": " + t("export"), ["Shift+8"]],
  ...[1, 2, 3, 4, 5, 6].map((n) => ["ws" + n, "view", () => t("workspace") + ": " + t("ws_" + (Object.keys(WORKSPACES)[n - 1] || "")), ["Alt+Shift+" + n]]),

  ["import", "file", "import", ["Ctrl+I"]],
  ["save", "file", "k_save", ["Ctrl+S"]],
  ["saveAs", "file", "saveAs", ["Ctrl+Shift+S"]],
  ["quickExport", "file", "quickExport", ["Ctrl+E"]],
  ["exportFrame", "file", "exportFrame", ["Ctrl+Shift+E"]],
  ["versions", "file", "versions", []],
  ["shortcuts", "file", "shortcutsEdit", ["Ctrl+Alt+K"]],
];
export const GROUPS = ["playback", "marking", "editing", "tools", "view", "file"];
const BY_ID = new Map(COMMANDS.map((c) => [c[0], c]));
const STORE_KEY = "etm-keys";

// ---------- keys as text ----------
const CODE_NAMES = {
  Comma: ",", Period: ".", Semicolon: ";", Quote: "'", Backslash: "\\", Backquote: "`", Equal: "=", Minus: "-",
  BracketLeft: "[", BracketRight: "]", Slash: "/", Space: "Space", NumpadAdd: "NumpadAdd", NumpadSubtract: "NumpadSubtract",
  IntlBackslash: "\\",
};
// The key of a keyboard event as text, like "Ctrl+Shift+E" (letters and digits by their place on the
// keyboard, so Shift+4 is "Shift+4" whatever the layout prints).
export function comboOf(e) {
  let k;
  if (/^Key[A-Z]$/.test(e.code)) k = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  else if (/^Numpad\d$/.test(e.code)) k = e.code.slice(6);
  else if (CODE_NAMES[e.code]) k = CODE_NAMES[e.code];
  else if (["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "OS"].includes(e.key)) return null;
  else k = e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return [(e.ctrlKey || e.metaKey) && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", k].filter(Boolean).join("+");
}

const PRETTY = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Delete: "Del", Backspace: "⌫", Escape: "Esc", NumpadAdd: "Num +", NumpadSubtract: "Num −" };
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
export function prettyCombo(c) {
  return c.split("+").map((p, i, a) => (i === a.length - 1 ? PRETTY[p] || p : p === "Ctrl" && MAC ? "⌘" : p)).join("+").replace(/\+\+$/, "++");
}

// ---------- the user's map ----------
let custom = null;
function loadCustom() {
  if (custom) return custom;
  try { custom = JSON.parse(localStorage.getItem(STORE_KEY) || "null") || {}; } catch { custom = {}; }
  return custom;
}
function saveCustom(map) {
  custom = map;
  localStorage.setItem(STORE_KEY, JSON.stringify(map));
  rebuild();
}
export function keysOf(id) {
  const c = loadCustom();
  if (c[id]) return c[id];
  return BY_ID.get(id)?.[3] || [];
}
// A command's name (without a "(V)" key note: keys can be changed).
export function cmdLabel(id) {
  const c = BY_ID.get(id);
  if (!c) return id;
  const s = typeof c[2] === "function" ? c[2]() : t(c[2]);
  return s.replace(/\s*\([A-Za-z]\)/g, "");
}

// The first key of a command, for menus ("" when it has none).
export function keyHint(id) { const k = keysOf(id)[0]; return k ? prettyCombo(k) : ""; }

let lookup = null;
function rebuild() {
  lookup = new Map();
  for (const [id] of COMMANDS) for (const k of keysOf(id)) if (!lookup.has(k)) lookup.set(k, id);
}
// The command a keyboard event asks for, or null.
export function commandFor(e) {
  if (!lookup) rebuild();
  const c = comboOf(e);
  return c ? lookup.get(c) || null : null;
}

// ---------- the Keyboard Shortcuts window ----------
const ROWS = [
  ["Escape", "", "F1", "F2", "F3", "F4", "", "F5", "F6", "F7", "F8", "", "F9", "F10", "F11", "F12"],
  ["`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "Backspace:2"],
  ["Tab:1.5", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\:1.5"],
  ["CapsLock:1.8", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", "Enter:2.2"],
  ["Shift:2.3", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", "Shift:2.7"],
  ["Ctrl:1.4", "", "Alt:1.4", "Space:6.2", "Alt:1.4", "", "Ctrl:1.4"],
];
const NAV = [["Home", "End", "Delete"], ["", "ArrowUp", ""], ["ArrowLeft", "ArrowDown", "ArrowRight"]];
const MOD_KEYS = new Set(["Shift", "Ctrl", "Alt", "CapsLock", "Tab", "Enter"]);

export function shortcutEditor({ onDone } = {}) {
  const before = JSON.stringify(loadCustom());
  let work = JSON.parse(before);
  const map = () => { const m = {}; for (const [id, , , def] of COMMANDS) m[id] = work[id] || def; return m; };
  const mods = { Ctrl: false, Alt: false, Shift: false };
  let query = "", recording = null, note = "";

  const m = modal(t("shortcutsEdit"), { wide: true, onClose: () => { stopRec(); document.removeEventListener("keydown", capture, true); } });
  m.el.classList.add("keys-editor");
  const kb = h("div", { class: "kb" });
  const modBar = h("div", { class: "kb-mods" });
  const search = h("input", { type: "search", placeholder: t("searchCommands"), class: "kb-search" });
  const list = h("div", { class: "kb-list" });
  const noteEl = h("div", { class: "kb-note" });
  const imp = h("input", { type: "file", accept: ".json,application/json", style: "display:none" });
  const foot = h("div", { class: "row kb-foot" },
    h("button", { onclick: () => imp.click() }, t("importKeys") + "…"),
    h("button", { onclick: exportKeys }, t("exportKeys") + "…"),
    h("button", { onclick: () => { work = {}; note = t("keysReset"); draw(); } }, t("resetAll")),
    h("span", { class: "grow" }),
    h("button", { onclick: () => m.close(false) }, t("cancel")),
    h("button", { class: "primary", onclick: () => { saveCustom(clean(work)); m.close(true); onDone?.(); } }, t("ok")));
  m.body.append(modBar, kb, h("div", { class: "kb-tools" }, search), list, noteEl, foot, imp);
  search.oninput = () => { query = search.value.trim().toLowerCase(); drawList(); };
  imp.onchange = async () => {
    const f = imp.files[0]; imp.value = "";
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      const keys = j.keys || j;
      if (typeof keys !== "object") throw new Error();
      work = {};
      for (const [id, v] of Object.entries(keys)) if (BY_ID.has(id) && Array.isArray(v)) work[id] = v.filter((x) => typeof x === "string").slice(0, 4);
      note = t("keysImported"); draw();
    } catch { toast(t("keysBadFile"), "error"); }
  };

  function clean(w) { const out = {}; for (const [id, v] of Object.entries(w)) if (JSON.stringify(v) !== JSON.stringify(BY_ID.get(id)?.[3] || [])) out[id] = v; return out; }
  function exportKeys() {
    const blob = new Blob([JSON.stringify({ app: "ET-MOTION shortcuts", version: 1, keys: map() }, null, 1)], { type: "application/json" });
    const a = h("a", { href: URL.createObjectURL(blob), download: "ET-MOTION shortcuts.json" });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // which command has this key now
  const owner = (combo) => { const mm = map(); for (const [id] of COMMANDS) if (mm[id].includes(combo)) return id; return null; };
  const label = cmdLabel;

  function assign(id, combo) {
    const mm = map();
    const prev = owner(combo);
    if (prev === id) return;
    if (prev) { work[prev] = mm[prev].filter((k) => k !== combo); note = t("keyMoved", { key: prettyCombo(combo), cmd: label(prev) }); }
    else note = "";
    work[id] = [...mm[id], combo];
  }
  function remove(id, combo) { work[id] = map()[id].filter((k) => k !== combo); note = ""; draw(); }

  const capture = (e) => {
    if (!recording) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.shiftKey) { stopRec(); draw(); return; }
    const c = comboOf(e);
    if (!c) return;
    assign(recording, c);
    stopRec(); draw();
  };
  function startRec(id) { recording = id; note = t("pressKey"); draw(); }
  function stopRec() { recording = null; }
  document.addEventListener("keydown", capture, true);

  function drawMods() {
    modBar.replaceChildren(h("span", { class: "dim" }, t("keysShowWith")),
      ...["Ctrl", "Alt", "Shift"].map((k) => h("button", { class: "chip" + (mods[k] ? " on" : ""), onclick: () => { mods[k] = !mods[k]; draw(); } }, MAC && k === "Ctrl" ? "⌘" : k)));
  }
  function keyCap(name, w = 1) {
    if (!name) return h("div", { class: "kc gap", style: `flex:${w}` });
    const combo = [mods.Ctrl && "Ctrl", mods.Alt && "Alt", mods.Shift && "Shift", name].filter(Boolean).join("+");
    const isMod = MOD_KEYS.has(name);
    const id = isMod ? null : owner(combo);
    const on = (name === "Ctrl" && mods.Ctrl) || (name === "Alt" && mods.Alt) || (name === "Shift" && mods.Shift);
    const el = h("div", { class: "kc" + (id ? " used" : "") + (isMod ? " mod" : "") + (on ? " on" : ""), style: `flex:${w}`, title: id ? `${prettyCombo(combo)} — ${label(id)}` : prettyCombo(combo) },
      h("b", {}, PRETTY[name] || name), id ? h("span", {}, label(id)) : null);
    if (name in mods) el.onclick = () => { mods[name] = !mods[name]; draw(); };
    else if (id) el.onclick = () => { search.value = label(id); query = search.value.toLowerCase(); drawList(); };
    return el;
  }
  function drawKeyboard() {
    kb.replaceChildren(
      h("div", { class: "kb-main" }, ...ROWS.map((r) => h("div", { class: "kb-row" }, ...r.map((x) => { const [n, w] = x.split(":"); return keyCap(n, Number(w) || 1); })))),
      h("div", { class: "kb-nav" }, ...NAV.map((r) => h("div", { class: "kb-row" }, ...r.map((n) => keyCap(n))))));
  }
  function drawList() {
    const mm = map();
    const rows = [];
    for (const g of GROUPS) {
      const cmds = COMMANDS.filter((c) => c[1] === g && (!query || label(c[0]).toLowerCase().includes(query) || mm[c[0]].some((k) => prettyCombo(k).toLowerCase().includes(query))));
      if (!cmds.length) continue;
      rows.push(h("div", { class: "kb-group" }, t("k_" + g)));
      for (const [id] of cmds) {
        rows.push(h("div", { class: "kb-cmd" + (recording === id ? " rec" : "") },
          h("span", { class: "kb-name" }, label(id)),
          h("span", { class: "kb-keys", dir: "ltr" },
            ...mm[id].map((k) => h("span", { class: "kb-chip" }, prettyCombo(k), h("button", { class: "x", title: t("remove"), onclick: () => remove(id, k) }, "✕"))),
            recording === id ? h("span", { class: "kb-chip rec" }, t("pressKey")) : h("button", { class: "kb-add", title: t("addKey"), onclick: () => startRec(id) }, "+"))));
      }
    }
    list.replaceChildren(...rows);
  }
  function draw() { drawMods(); drawKeyboard(); drawList(); noteEl.textContent = note; }
  draw();
  setTimeout(() => search.focus(), 30);
  return m.done;
}
