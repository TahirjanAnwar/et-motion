// Property rows like a pro editor's panels: collapsible sections with an on/off switch, names on the
// left, blue values you can drag (or click to type), sliders, switches and selects.
// Every change goes through the store: live while dragging, one undo step when let go.
import { h, confirmBox } from "./dialogs.js";
import { icon } from "./icons.js";
import { t } from "./i18n.js";
import { keysOf, valueAt, setValue, toggleKeys, setKey, removeKeyAt, keyIndex, srcTimeOf, tlTimeOf, propDef } from "./keyframes.js";

const OPEN_KEY = "etm-open-sections";
const openState = new Map(Object.entries(JSON.parse(localStorage.getItem(OPEN_KEY) || "{}")));
const saveOpen = () => localStorage.setItem(OPEN_KEY, JSON.stringify(Object.fromEntries(openState)));

export class Props {
  constructor(store, panel) {
    this.store = store; this.panel = panel;   // panel.editing is set while a value is dragged
  }

  begin(label) {
    if (!this.snap) { this.snap = this.store.beginEdit(); this.snapLabel = label; this.panel.editing = true; }
  }
  end() {
    if (this.snap) { this.store.endEdit(this.snap, this.snapLabel); this.snap = null; }
    this.panel.editing = false;
    this.panel.onEditEnd?.();            // the panel draws again (a new key, new values)
  }
  // while dragging: the change, then the panel's keys and values follow (not the dragged number)
  live(fn) { this.store.change(fn, { undo: false }); this.panel.onLive?.(); }

  // A section with a chevron, an optional on/off switch and a reset button.
  // The "fx" badge switches the effect on and off too (onFx, or the same as its switch).
  section(key, title, { on, onToggle, onReset, fx = true, defaultOpen = true, fxOn, onFx } = {}, ...body) {
    const open = openState.has(key) ? openState.get(key) : defaultOpen;
    const fxFn = onFx || onToggle, isOn = (fxOn ?? on) !== false;
    let badge = null;
    if (fx) {
      badge = h("span", { class: "fx" + (fxFn ? " fx-btn" : "") + (isOn ? "" : " off"), title: fxFn ? t("fxOnOff") : "" }, "fx");
      if (fxFn) badge.addEventListener("click", (e) => { e.stopPropagation(); this.store.change((p) => fxFn(p, !isOn), { label: title }); });
    }
    const head = h("div", { class: "fx-head" + (open ? " open" : "") + (isOn ? "" : " fx-off") },
      h("span", { class: "chev", html: icon("chevron", 12) }),
      badge,
      h("span", { class: "fx-title" }, title));
    if (onToggle) {
      const cb = h("input", { type: "checkbox", checked: on !== false });
      cb.addEventListener("click", (e) => e.stopPropagation());
      cb.onchange = () => this.store.change((p) => onToggle(p, cb.checked), { label: title });
      head.append(h("label", { class: "switch", title: t("onOff"), onclick: (e) => e.stopPropagation() }, cb, h("span")));
    }
    if (onReset) head.append(h("button", { class: "icon-btn reset", title: t("reset"), onclick: (e) => { e.stopPropagation(); this.store.change(onReset, { label: t("reset") + " " + title }); } }, "↺"));
    head.onclick = () => { const o = !head.classList.contains("open"); head.classList.toggle("open", o); openState.set(key, o); saveOpen(); };
    return h("div", { class: "fx-sec" }, head, h("div", { class: "fx-body" }, ...body));
  }

  // A blue number you drag left/right (Shift = faster, Ctrl = finer) or click to type.
  value(v, [min, max, step], onValue, { fmt, label, def } = {}) {
    const show = (x) => (fmt ? fmt(x) : String(Math.round(x / step) * step === x ? x : Number(x.toFixed(4))));
    const el = h("span", { class: "val", title: t("dragOrClick") }, show(v));
    let cur = v;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const x0 = e.clientX, v0 = cur;
      let moved = false;
      const mv = (ev) => {
        const dx = ev.clientX - x0;
        if (!moved && Math.abs(dx) < 3) return;
        moved = true;
        this.begin(label);
        const k = ev.shiftKey ? 10 : ev.ctrlKey ? 0.1 : 1;
        const nv = Math.min(max, Math.max(min, Math.round((v0 + dx * step * k) / step) * step));
        if (nv !== cur) { cur = nv; el.textContent = show(nv); this.live((p) => onValue(p, nv)); }
      };
      const upf = () => {
        el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", upf);
        if (moved) { this.end(); return; }
        const inp = h("input", { type: "number", class: "val-edit", value: String(cur), step: String(step), min: String(min), max: String(max) });
        el.replaceWith(inp); inp.focus(); inp.select();
        const commit = (ok) => {
          if (ok) { const nv = Math.min(max, Math.max(min, Number(inp.value))); if (Number.isFinite(nv)) { cur = nv; this.store.change((p) => onValue(p, nv), { label }); } }
          el.textContent = show(cur); inp.replaceWith(el);
        };
        inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") commit(true); if (ev.key === "Escape") commit(false); ev.stopPropagation(); });
        inp.addEventListener("blur", () => { if (inp.isConnected) commit(true); });
      };
      el.addEventListener("pointermove", mv); el.addEventListener("pointerup", upf);
    });
    if (def !== undefined) el.addEventListener("dblclick", () => this.store.change((p) => onValue(p, def), { label }));
    el.set = (x) => { cur = x; el.textContent = show(x); };
    return el;
  }

  // Name, value (blue) and optionally a slider.
  num(name, v, range, onValue, { fmt, def, slider = false, track = "", hint } = {}) {
    const val = this.value(v, range, onValue, { fmt, label: name, def });
    let sl = null;
    if (slider) {
      sl = h("input", { type: "range", min: range[0], max: range[1], step: range[2], value: v, class: track ? "trk-" + track : "" });
      sl.addEventListener("pointerdown", () => this.begin(name));
      sl.addEventListener("keydown", () => this.begin(name));
      sl.addEventListener("input", () => { this.begin(name); const x = Number(sl.value); val.set(x); this.live((p) => onValue(p, x)); });
      sl.addEventListener("change", () => this.end());
      if (def !== undefined) sl.addEventListener("dblclick", () => this.store.change((p) => onValue(p, def), { label: name }));
    }
    if (slider) return h("div", { class: "lum-row", title: hint || "" }, h("span", { class: "name" }, name), sl, val);
    // a number that can't change over time: no stopwatch (as in the big editors), only its place
    return h("div", { class: "prop", title: hint || "" }, h("span", { class: "sw-space" }), h("span", { class: "name" }, name), h("span", { class: "ctl" }, val));
  }

  toggle(name, on, onChange) {
    const cb = h("input", { type: "checkbox", checked: !!on });
    cb.onchange = () => this.store.change((p) => onChange(p, cb.checked), { label: name });
    return h("div", { class: "prop" }, h("span"), h("span", { class: "name" }, name), h("span", { class: "ctl" }, h("label", { class: "switch" }, cb, h("span"))));
  }

  color(name, value, onChange) {
    const inp = h("input", { type: "color", value: value || "#000000", class: "color-in" });
    inp.addEventListener("input", () => { this.begin(name); this.live((p) => onChange(p, inp.value)); });
    inp.addEventListener("change", () => this.end());
    return h("div", { class: "prop" }, h("span"), h("span", { class: "name" }, name), h("span", { class: "ctl" }, inp, h("span", { class: "dim small", dir: "ltr" }, value)));
  }

  select(name, value, options, onChange) {
    const opt = ([v, txt]) => h("option", { value: v, selected: String(v) === String(value) }, txt);
    // options: [value, text] pairs, or groups {group: true, label, items: [[value, text] ...]} (a line between groups)
    const s = h("select", {}, ...options.map((o) => (o.group ? h("optgroup", { label: o.label || "──────" }, ...o.items.map(opt)) : opt(o))));
    s.onchange = () => this.store.change((p) => onChange(p, s.value), { label: name });
    return h("div", { class: "prop" }, h("span"), h("span", { class: "name" }, name), h("span", { class: "ctl" }, s));
  }

  text(name, value, onChange) {
    const i = h("input", { type: "text", value: value ?? "", dir: "auto" });
    i.addEventListener("focus", () => this.begin(name));
    i.addEventListener("input", () => this.live((p) => onChange(p, i.value)));
    i.addEventListener("blur", () => this.end());
    return h("div", { class: "prop" }, h("span"), h("span", { class: "name" }, name), h("span", { class: "ctl" }, i));
  }

  buttons(...btns) { return h("div", { class: "prop-btns" }, ...btns); }

  // A number that can change over time (keyframes): the stopwatch turns keys on/off, the value is the
  // one at the playhead (changing it sets a key there), ◀ ◆ ▶ go to / add / remove keys, and the lane
  // on the right shows the keys over the clip. ctx = {id, getTime, seek, rows, lane(canvas, prop)}.
  keyed(name, ctx, prop, range, { fmt, def, hint, off = 0, disabled = false, after, noValue = false } = {}) {
    // prop: one property, or two shown on one line (Position X Y, Anchor Point X Y) keyed together;
    // off: what is added for showing (Position shows pixels from the corner, kept from the centre)
    const props = [].concat(prop), pair = props.length > 1;
    const offOf = (i) => [].concat(off)[i] ?? [].concat(off)[0] ?? 0;
    const defOf = (i) => (Array.isArray(def) ? def[i] : def);
    const store = this.store, fps = store.fps;
    const clipNow = () => store.findClip(ctx.id)?.clip;
    const tAt = () => { const c = clipNow(), tl = ctx.getTime(); return c ? Math.max(c.start, Math.min(c.start + c.dur - 1 / fps, tl)) : tl; };
    const c0 = clipNow();
    const anyKeys = (c) => props.some((p) => keysOf(c, p));
    const keyed = anyKeys(c0);
    const edit = (fn, label) => store.change(() => { const f = store.findClip(ctx.id); if (f) fn(f.clip); }, { label });
    const r2 = (x) => Math.round(x * 100) / 100;
    // noValue: keys only (a mask path: changed on the monitor), no number, no graph
    const vals = noValue ? [] : props.map((p, i) => this.value(r2(valueAt(c0, p, tAt()) + offOf(i)), [range[0] + offOf(i), range[1] + offOf(i), range[2]],
      (pp, v) => { const f = store.findClip(ctx.id); if (f) { setValue(f.clip, p, tAt(), v - offOf(i), fps); after?.(f.clip, pp); } },
      { fmt, label: name, def: defOf(i) !== undefined ? defOf(i) + offOf(i) : undefined }));
    // turning the stopwatch off deletes the keys (asked first), keeping the value at the playhead
    const sw = h("button", { class: "stopwatch" + (keyed ? " on" : ""), title: t("toggleAnim"), onclick: async () => {
      const had = anyKeys(clipNow());
      if (had && !(await confirmBox(t("stopwatchOff"), t("delete")))) return;
      edit((c) => { for (const p of props) if (!!keysOf(c, p) === had) toggleKeys(c, p, tAt(), fps); }, t("toggleAnim") + " · " + name);
    } }, "⏱");
    const jump = (dir) => {
      const c = clipNow(); if (!c) return;
      const list = [...new Set(props.flatMap((p) => (keysOf(c, p) || []).map((k) => tlTimeOf(c, k.t))))].filter((x) => x >= c.start - 1e-6 && x <= c.start + c.dur + 1e-6).sort((a, b) => a - b);
      const now = ctx.getTime();
      const target = dir > 0 ? list.find((x) => x > now + 1e-3) : list.reverse().find((x) => x < now - 1e-3);
      if (target !== undefined) ctx.seek(target);
    };
    const onKey = () => { const c = clipNow(); return !!c && props.some((p) => keyIndex(keysOf(c, p), srcTimeOf(c, tAt()), fps) >= 0); };
    const add = h("button", { class: "kf-btn kf-add", title: t("addRemoveKey"), onclick: () => edit((c) => {
      const here = onKey();
      for (const p of props) { if (here) removeKeyAt(c, p, tAt(), fps); else setKey(c, p, tAt(), valueAt(c, p, tAt()), fps); }
    }, t("addRemoveKey") + " · " + name) }, "◆");
    // reset (like the big editors' ↺ on every line): the keys go, the value goes back to its default
    const reset = def === undefined ? h("span", { class: "kf-btn kf-reset" }) : h("button", { class: "kf-btn kf-reset", title: t("reset") + " · " + name, onclick: () => edit((c) => {
      props.forEach((p, i) => { if (c.keys?.[p]) { delete c.keys[p]; if (!Object.keys(c.keys).length) delete c.keys; } propDef(p).set(c, defOf(i)); });
    }, t("reset") + " · " + name) }, "↺");
    const nav = h("span", { class: "kf-btns" },
      h("span", { class: "kf-nav" + (keyed ? "" : " off") },
        h("button", { class: "kf-btn", title: t("prevKey"), onclick: () => jump(-1) }, "◀"), add,
        h("button", { class: "kf-btn", title: t("nextKey"), onclick: () => jump(1) }, "▶")), reset);
    const lane = h("canvas", { class: "kf-lane" });
    // with keys, the name opens the value graph (one value per line only)
    const open = keyed && !pair && !noValue && ctx.graphOpen?.(props[0]);
    const nameEl = keyed && !pair && !noValue && ctx.graph
      ? h("span", { class: "name kf-twirl", title: t("valueGraph"), onclick: () => ctx.toggleGraph(props[0]) }, h("span", { class: "twirl" }, open ? "▾" : "▸"), " " + name)
      : h("span", { class: "name" }, name);
    const row = h("div", { class: "prop kf-row" + (pair ? " kf-pair" : "") + (disabled ? " dis" : ""), title: hint || "" }, sw, nameEl, h("span", { class: "ctl" }, ...vals), nav, lane);
    const drawLane = ctx.lane(lane, pair ? props : props[0]);
    let drawGraph = null, graphRow = null;
    if (open) {
      const gc = h("canvas", { class: "kf-graph" });
      graphRow = h("div", { class: "prop kf-graph-row" }, gc);
      drawGraph = ctx.graph(gc, props[0], range);
    }
    ctx.rows.push({
      update: () => {
        const c = clipNow(); if (!c) return;
        if (!this.panel.editing) vals.forEach((val, i) => val.set(r2(valueAt(c, props[i], tAt()) + offOf(i))));
        add.classList.toggle("on", onKey());
        drawLane();
        drawGraph?.();
      },
    });
    add.classList.toggle("on", onKey());
    return graphRow ? h("div", { class: "kf-wrap" }, row, graphRow) : row;
  }
}
