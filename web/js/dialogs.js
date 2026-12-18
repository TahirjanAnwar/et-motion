// Small UI helpers: element builder, modal dialogs, the folder/file browser, toasts.
import { get } from "./api.js";
import { t, apply } from "./i18n.js";

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "html") el.innerHTML = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export function toast(msg, kind = "info", ms = 3500) {
  let box = document.getElementById("toasts");
  if (!box) { box = h("div", { id: "toasts" }); document.body.append(box); }
  const el = h("div", { class: `toast ${kind}` }, msg);
  if (kind === "error") window.dispatchEvent(new CustomEvent("etm-error", { detail: String(msg) }));   // for the Bug Reporter
  box.append(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 400); }, ms);
}

// A modal. Returns {el, body, close, done (promise)}.
export function modal(title, { wide = false, onClose } = {}) {
  let resolve;
  const done = new Promise((r) => (resolve = r));
  const body = h("div", { class: "modal-body" });
  const closeBtn = h("button", { class: "icon-btn", title: t("close") }, "✕");
  const box = h("div", { class: "modal" + (wide ? " wide" : "") }, h("div", { class: "modal-head" }, h("h3", {}, title), closeBtn), body);
  const back = h("div", { class: "modal-back" }, box);
  const close = (value) => { back.remove(); document.removeEventListener("keydown", key); onClose?.(); resolve(value); };
  const key = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(null); } };
  closeBtn.onclick = () => close(null);
  back.addEventListener("pointerdown", (e) => { if (e.target === back) close(null); });
  document.addEventListener("keydown", key);
  document.body.append(back);
  return { el: box, body, close, done };
}

export function confirmBox(text, okLabel) {
  const m = modal(t("confirm"));
  m.body.append(h("p", {}, text), h("div", { class: "row end" },
    h("button", { onclick: () => m.close(false) }, t("cancel")),
    h("button", { class: "primary", onclick: () => m.close(true) }, okLabel || t("ok"))));
  return m.done;
}

export function promptBox(title, value = "", okLabel) {
  const m = modal(title);
  const input = h("input", { type: "text", value });
  const ok = () => m.close(input.value.trim());
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); });
  m.body.append(input, h("div", { class: "row end" }, h("button", { onclick: () => m.close(null) }, t("cancel")), h("button", { class: "primary", onclick: ok }, okLabel || t("ok"))));
  setTimeout(() => { input.focus(); input.select(); }, 30);
  return m.done;
}

// Folder / file browser (the server lists the computer's folders).
// mode: "files" (pick files), "folder" (pick a folder), "any" (files or folder). kinds: video,audio,image,lut
export function browse({ title, mode = "any", kinds = "video,audio,image", start = "" } = {}) {
  const m = modal(title || t("browse"), { wide: true });
  const pathEl = h("div", { class: "fs-path" });
  const list = h("div", { class: "fs-list" });
  const recent = h("div", { class: "fs-recent" });
  const picked = new Set();
  const okBtn = h("button", { class: "primary" }, mode === "folder" ? t("useThisFolder") : t("add"));
  const folderBtn = h("button", {}, t("addWholeFolder"));
  const info = h("span", { class: "dim" });
  let cur = null;
  const open = async (p) => {
    let data;
    try { data = await get(`/api/fs?path=${encodeURIComponent(p || "")}&kinds=${kinds}`); }
    catch (e) { toast(e.message, "error"); return; }
    cur = data; picked.clear();
    pathEl.replaceChildren(
      h("button", { class: "icon-btn", title: t("up"), disabled: data.parent === null, onclick: () => open(data.parent) }, "⬆"),
      h("span", { class: "fs-cur", dir: "ltr" }, data.path || t("thisComputer")));
    list.replaceChildren(...data.entries.map((e) => {
      const row = h("div", { class: "fs-item" + (e.dir ? " dir" : ""), dir: "ltr" }, h("span", { class: "ico" }, e.dir ? "📁" : e.kind === "audio" ? "🎵" : e.kind === "image" ? "🖼" : e.kind === "lut" ? "🎨" : e.kind === "model" ? "🧊" : e.kind === "timeline" ? "📄" : "🎬"), h("span", {}, e.name));
      row.onclick = () => {
        if (e.dir) return open(e.path);
        if (mode === "folder") return;
        if (picked.has(e.path)) { picked.delete(e.path); row.classList.remove("on"); } else { picked.add(e.path); row.classList.add("on"); }
        update();
      };
      row.ondblclick = () => { if (!e.dir && mode !== "folder") m.close({ files: [e.path], folder: data.path }); };
      return row;
    }));
    if (!data.entries.length) list.append(h("div", { class: "dim pad" }, t("emptyFolder")));
    recent.replaceChildren(...(data.recent || []).map((r) => h("button", { class: "chip", dir: "ltr", onclick: () => open(r) }, r.split(/[\\/]/).filter(Boolean).slice(-2).join(" / "))));
    update();
  };
  const update = () => {
    const files = cur?.entries.filter((e) => !e.dir).length || 0;
    folderBtn.style.display = mode === "any" && cur?.path ? "" : "none";
    folderBtn.disabled = !files && !cur?.entries.some((e) => e.dir);
    okBtn.disabled = mode === "folder" ? !cur?.path : !picked.size;
    info.textContent = mode === "folder" ? "" : picked.size ? t("nSelected", { n: picked.size }) : t("nFiles", { n: files });
  };
  okBtn.onclick = () => m.close(mode === "folder" ? { folder: cur.path } : { files: [...picked], folder: cur.path });
  folderBtn.onclick = () => m.close({ files: [cur.path], folder: cur.path, wholeFolder: true });
  m.body.append(recent, pathEl, list, h("div", { class: "row between" }, info, h("div", { class: "row" }, folderBtn, okBtn)));
  open(start);
  return m.done;
}

export { apply };

// A small right-click menu at (x, y). items: [{label, onClick, disabled, sep, checked, hint, sub}];
// an item with `sub` (a list of items) opens a second menu beside it.
// The point under a button where its menu opens: in right-to-left the menu's right edge lines up with
// the button's right edge (contextMenu opens leftwards there).
export function below(el) {
  const r = el.getBoundingClientRect();
  return [document.documentElement.dir === "rtl" ? r.right : r.left, r.bottom + 2];
}
export function contextMenu(x, y, items, opts = {}) {
  document.querySelectorAll(".ctx-menu").forEach((m) => m.remove());
  const closeAll = () => { document.querySelectorAll(".ctx-menu").forEach((m) => m.remove()); document.removeEventListener("pointerdown", close, true); };
  // right-to-left (Uyghur, Arabic): a menu opens to the left of x, its right edge at x
  // (left/right are set as such: inset-inline-end is the LEFT side there, and "auto" on it lost the place)
  const rtl = document.documentElement.dir === "rtl";
  const place = (menu, px, py, up) => {
    document.body.append(menu);
    const r = menu.getBoundingClientRect();
    menu.style.top = Math.max(4, Math.min(up ? py - r.height : py, innerHeight - r.height - 4)) + "px";
    menu.style.left = Math.max(4, Math.min(rtl ? px - r.width : px, innerWidth - r.width - 4)) + "px";
    menu.style.right = "auto";
  };
  const build = (list, sub) => {
    const menu = h("div", { class: "menu ctx-menu" + (sub ? " ctx-sub" : "") });
    for (const it of list) {
      if (it.sep) { menu.append(h("div", { class: "menu-sep" })); continue; }
      const b = h("button", { disabled: !!it.disabled, class: (it.checked ? "checked" : "") + (it.hint || it.sub ? " has-hint" : ""),
        onclick: (e) => { e.stopPropagation(); if (it.sub) { openSub(b, it.sub); return; } closeAll(); it.onClick?.(); } },
      h("span", { class: "mi-label" }, it.label), it.sub ? h("span", { class: "mi-hint mi-sub" }, rtl ? "\u2039" : "\u203A") : it.hint ? h("span", { class: "mi-hint", dir: "ltr" }, it.hint) : null);
      b.onpointerenter = () => { if (it.sub) openSub(b, it.sub); else if (!sub) document.querySelectorAll(".ctx-sub").forEach((m) => m.remove()); };
      menu.append(b);
    }
    return menu;
  };
  const openSub = (btn, list) => {
    document.querySelectorAll(".ctx-sub").forEach((m) => m.remove());
    const r = btn.getBoundingClientRect();
    const sm = build(list, true);
    if (rtl) {
      place(sm, r.left + 2, r.top - 4);
      if (sm.getBoundingClientRect().right > r.left + 10) sm.style.left = Math.min(innerWidth - sm.getBoundingClientRect().width - 4, r.right - 2) + "px";
    } else {
      place(sm, r.right - 2, r.top - 4);
      if (sm.getBoundingClientRect().left < r.right - 10) sm.style.left = Math.max(4, r.left - sm.getBoundingClientRect().width + 2) + "px";
    }
  };
  const menu = build(items, false);
  place(menu, x, y, opts.up);
  const close = (e) => { if (!e.target.closest?.(".ctx-menu")) closeAll(); };
  setTimeout(() => document.addEventListener("pointerdown", close, true));
  return menu;
}
