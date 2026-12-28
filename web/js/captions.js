// Captions, like FilmCraft's Text panel: the C1 track's captions as a list (time in → out and the
// text, edited in place; the one under the playhead is lit), a Style page (font, size, colour, box,
// height), and SRT / VTT import and export. Captions shown on the timeline are burned into the export.
import { h, toast } from "./dialogs.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { fmtTC } from "./timeline.js";
import { newClipId } from "./store.js";
import { CAPTION_STYLE } from "./fx.js";
import { Props } from "./controls.js";
import { lazyPanel } from "./lazy.js";

// ---------- SRT / VTT ----------
const tcSec = (s) => {
  const m = String(s).trim().replace(",", ".").match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) + Number((m[4] || "0").padEnd(3, "0")) / 1000;
};
export function parseCaptions(text) {
  const out = [];
  const blocks = String(text).replace(/\r/g, "").replace(/^\uFEFF/, "").split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split("\n").filter((l) => l.trim() !== "");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, z] = lines[i].split("-->").map((x) => x.trim().split(/\s+/)[0]);
    const start = tcSec(a), end = tcSec(z);
    if (start === null || end === null || end <= start) continue;
    const body = lines.slice(i + 1).join("\n").replace(/<[^>]+>/g, "").trim();
    if (body) out.push({ start, end, text: body });
  }
  return out;
}
const stamp = (s, sep) => {
  const ms = Math.round(s * 1000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${sep}${p(ms % 1000, 3)}`;
};
export function toSrt(clips) {
  return clips.map((c, i) => `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.start + c.dur, ",")}\n${c.text}\n`).join("\n");
}
export function toVtt(clips) {
  return "WEBVTT\n\n" + clips.map((c) => `${stamp(c.start, ".")} --> ${stamp(c.start + c.dur, ".")}\n${c.text}\n`).join("\n");
}

export function captionTrack(p, make = false) {
  let tr = p.tracks.find((x) => x.kind === "caption");
  if (!tr && make) { tr = { id: "c1", kind: "caption", name: "", clips: [] }; p.tracks.unshift(tr); }
  return tr;
}

export class CaptionsPanel {
  constructor(el, store, { getTime, seek, saveFile }) {
    this.el = el; this.store = store; this.getTime = getTime; this.seek = seek; this.saveFile = saveFile;
    this.tab = "captions"; this.query = ""; this.editing = false;
    this.P = new Props(store, this);
    el.classList.add("side-panel", "cap-panel");
    lazyPanel(store, el, () => this.render(), { busy: () => this.editing });
    store.on("select", () => this.mark());
    this.render();
  }

  clips() { const tr = this.store.project && captionTrack(this.store.project); return tr ? tr.clips.slice().sort((a, b) => a.start - b.start) : []; }

  // A caption at the playhead (or after the last one): 2 seconds, or up to the next caption.
  add(text = "") {
    const p = this.store.project; if (!p) return;
    const fps = this.store.fps, at = this.store.snapFrame(this.getTime());
    const list = this.clips();
    if (list.some((c) => at >= c.start - 1e-6 && at < c.start + c.dur - 1e-6)) { toast(t("captionHere"), "info"); return; }
    const next = list.find((c) => c.start > at + 1e-6);
    const dur = Math.max(1 / fps, Math.min(2, next ? next.start - at : 2));
    const id = newClipId();
    this.store.change((pp) => { captionTrack(pp, true).clips.push({ id, type: "caption", start: at, dur, text: text || t("newCaption") }); }, { label: t("addCaption") });
    this.store.select(id);
    this.focusId = id;
  }

  toggleTrack() {
    const p = this.store.project; if (!p) return;
    const tr = captionTrack(p);
    if (!tr) { this.store.change((pp) => { captionTrack(pp, true); }, { label: t("captionsTrack") }); return; }
    this.store.change((pp) => { const x = captionTrack(pp); x.hide = !x.hide; }, { label: t("captionsTrack") });
  }

  importFile() {
    const inp = h("input", { type: "file", accept: ".srt,.vtt,text/vtt,application/x-subrip" });
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      const list = parseCaptions(await f.text());
      if (!list.length) { toast(t("captionsEmpty"), "error"); return; }
      const fps = this.store.fps, snap = (x) => Math.round(x * fps) / fps;
      this.store.change((pp) => {
        const tr = captionTrack(pp, true);
        tr.clips = tr.clips.filter((c) => !list.some((n) => c.start < n.end && c.start + c.dur > n.start));
        for (const n of list) tr.clips.push({ id: newClipId(), type: "caption", start: snap(n.start), dur: Math.max(1 / fps, snap(n.end) - snap(n.start)), text: n.text });
      }, { label: t("importCaptions") });
      toast(t("captionsImported", { n: list.length }), "ok");
    };
    inp.click();
  }

  async exportFile(kind = "srt") {
    const list = this.clips();
    if (!list.length) { toast(t("captionsNone"), "info"); return; }
    await this.saveFile(`${this.store.project.name}.${kind}`, kind === "vtt" ? toVtt(list) : toSrt(list));
  }

  // The playhead moved: light the caption under it.
  onTime(tm) {
    if (!this.items) return;
    for (const [row, c] of this.items) row.classList.toggle("now", tm >= c.start - 1e-6 && tm < c.start + c.dur - 1e-6);
  }
  mark() { if (this.items) { const sel = this.store.selection; for (const [row, c] of this.items) row.classList.toggle("sel", sel.has(c.id)); } }

  render() {
    const { store } = this;
    this.el.replaceChildren();
    this.items = null;
    const p = store.project;
    if (!p) return;
    const tabs = h("div", { class: "seg-tabs" }, ...["captions", "style"].map((k) => h("button", { class: this.tab === k ? "on" : "", onclick: () => { this.tab = k; this.render(); } }, t("cap_" + k))));
    this.el.append(tabs);
    if (this.tab === "style") { this.renderStyle(); return; }
    const search = h("input", { type: "search", class: "round-search", placeholder: t("search"), value: this.query });
    search.oninput = () => { this.query = search.value; this.filter(); };
    const btn = (ic, title, fn) => h("button", { class: "icon-btn", title, onclick: fn, html: icon(ic, 16) });
    this.el.append(h("div", { class: "cap-bar" }, h("div", { class: "search-wrap" }, h("span", { class: "search-ico", html: icon("search", 14) }), search),
      btn("plus", t("addCaption"), () => this.add()),
      btn("newItem", t("importCaptions"), () => this.importFile()),
      btn("share", t("exportCaptions") + " (SRT)", () => this.exportFile("srt"))));
    const list = this.clips();
    const fps = store.fps;
    const box = h("div", { class: "cap-list" });
    this.items = [];
    if (!list.length) box.append(h("div", { class: "empty-hint" }, t("captionsNone")));
    for (const c of list) {
      const ta = h("textarea", { rows: 1, dir: "auto", spellcheck: "false" }, c.text);
      const grow = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };
      let snap = null;
      ta.addEventListener("focus", () => { this.editing = true; snap = store.beginEdit(); store.select(c.id); });
      ta.addEventListener("input", () => { grow(); store.change(() => { const f = store.findClip(c.id); if (f) f.clip.text = ta.value; }, { undo: false }); });
      ta.addEventListener("blur", () => { if (snap) store.endEdit(snap, t("editCaption")); snap = null; this.editing = false; });
      ta.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") ta.blur(); });
      const row = h("div", { class: "cap-row", "data-id": c.id },
        h("button", { class: "cap-tc", dir: "ltr", title: t("goToCaption"), onclick: () => { this.seek(c.start); store.select(c.id); } },
          h("span", { class: "tc blue" }, fmtTC(c.start, fps)), h("span", { class: "tc dim" }, fmtTC(c.start + c.dur, fps))),
        ta,
        h("button", { class: "icon-btn cap-del", title: t("delete"), html: icon("trash", 14), onclick: () => store.change((pp) => { const tr = captionTrack(pp); if (tr) tr.clips = tr.clips.filter((x) => x.id !== c.id); }, { label: t("delete") }) }));
      box.append(row);
      this.items.push([row, c]);
      requestAnimationFrame(grow);
      if (this.focusId === c.id) { this.focusId = null; requestAnimationFrame(() => { ta.focus(); ta.select(); }); }
    }
    this.el.append(box);
    this.filter(); this.mark(); this.onTime(this.getTime());
  }

  filter() {
    const q = this.query.trim().toLocaleLowerCase();
    for (const [row, c] of this.items || []) row.hidden = !!q && !String(c.text).toLocaleLowerCase().includes(q);
  }

  renderStyle() {
    const { P, store } = this;
    const st = { ...CAPTION_STYLE, ...(store.project.captionStyle || {}) };
    const set = (k) => (pp, v) => { pp.captionStyle = { ...CAPTION_STYLE, ...(pp.captionStyle || {}), [k]: v }; };
    const tr = captionTrack(store.project);
    this.el.append(P.section("cap-style", t("cap_style"), { fx: false, onReset: (pp) => { delete pp.captionStyle; } },
      P.select(t("font"), st.font, [["sans", "Inter"], ["bold", "Inter Bold"], ["serif", "Cormorant"], ["uyghur", "ئۇيغۇرچە"]], set("font")),
      P.num(t("size"), st.size, [16, 160, 1], set("size"), { def: CAPTION_STYLE.size, slider: true }),
      P.color(t("color"), st.color, set("color")),
      P.num(t("capBox"), st.box, [0, 100, 1], set("box"), { def: CAPTION_STYLE.box, fmt: (v) => v + "%", slider: true }),
      P.num(t("height"), st.y, [10, 98, 0.5], set("y"), { def: CAPTION_STYLE.y, fmt: (v) => v + "%", slider: true }),
      P.toggle(t("capBurn"), tr ? !tr.hide : true, (pp, v) => { const x = captionTrack(pp, true); x.hide = !v; })));
    this.el.append(P.buttons(
      h("button", { class: "small", onclick: () => this.importFile() }, t("importCaptions") + "…"),
      h("button", { class: "small", onclick: () => this.exportFile("srt") }, "SRT"),
      h("button", { class: "small", onclick: () => this.exportFile("vtt") }, "VTT")));
  }
}
