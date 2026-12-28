// Lumetri Color: the full colour panel, in the order a colourist works. It grades the selected clip,
// or all clips (the project look, applied on top like an adjustment layer).
import { h, browse } from "./dialogs.js";
import { t } from "./i18n.js";
import { Props } from "./controls.js";
import { GRADE_DEFAULT, GRADE_RANGES, TEASER_LOOK, LOOK_IDS, curveTable, wheelRgb, smoothTable, HUE_CURVES, HSL_DEFAULT, HSL_RANGES } from "./grade.js";
import { hexRgb, rgbHsl } from "./effects.js";
import { lazyPanel } from "./lazy.js";

const CH = [["m", "#e6e6e6"], ["r", "#e5534b"], ["g", "#3fb27f"], ["b", "#4f97f2"]];

export class Lumetri {
  constructor(el, store) {
    this.el = el; this.store = store;
    this.target = "auto"; this.editing = false; this.curveCh = "m"; this.hcKind = "hs";
    this.props = new Props(store, this);
    const ask = lazyPanel(store, el, () => this.render(), { busy: () => this.editing });
    store.on("select", () => ask());
  }

  // The clip being graded (or null for the project look).
  clip() {
    if (this.target === "look") return null;
    const v = this.store.selected().find((s) => s.track.kind === "video" || s.track.kind === "layer");
    return v ? v.clip : null;
  }
  grade(p) {
    const c = this.clip();
    if (c) { const f = this.store.findClip(c.id); return f?.clip.grade || {}; }
    return p.settings.look || {};
  }
  // Writes key k of the grade being edited (inside store.change).
  setter(k) {
    const c = this.clip();
    return (p, v) => {
      if (c) { const f = this.store.findClip(c.id); if (f) f.clip.grade = { ...(f.clip.grade || {}), [k]: v }; }
      else p.settings.look = { ...(p.settings.look || {}), [k]: v };
    };
  }
  resetKeys(keys) {
    const c = this.clip();
    return (p) => {
      const g = c ? { ...(this.store.findClip(c.id)?.clip.grade || {}) } : { ...(p.settings.look || {}) };
      for (const k of keys) delete g[k];
      if (c) { const f = this.store.findClip(c.id); if (f) f.clip.grade = g; } else p.settings.look = g;
    };
  }
  secToggle(sec) {
    const c = this.clip();
    return (p, onn) => {
      const cur = c ? this.store.findClip(c.id)?.clip.grade || {} : p.settings.look || {};
      const off = { ...(cur.off || {}), [sec]: !onn };
      this.setter("off")(p, off);
    };
  }

  render() {
    const el = this.el, p = this.store.project, P = this.props;
    const scroll = el.scrollTop;
    el.replaceChildren();
    if (!p) return;
    const c = this.clip();
    const g = { ...GRADE_DEFAULT, ...this.grade(p) };
    const off = g.off || {};
    const media = c ? p.media[c.media] : null;
    const tsel = h("select", { class: "mini-select" },
      h("option", { value: "auto", selected: this.target === "auto" }, c ? `${t("selectedClip")}: ${media?.name || ""}` : t("selectedClip")),
      h("option", { value: "look", selected: this.target === "look" }, t("allClipsLook")));
    tsel.onchange = () => { this.target = tsel.value; this.render(); };
    el.append(h("div", { class: "lum-master" }, h("span", {}, t("master") + " *"), tsel, h("div", { class: "spacer" }), h("span", { class: "dim" }, c ? t("clipGrade") : t("lookAll"))));
    const num = (k, name, opts = {}) => P.num(name, g[k] ?? GRADE_DEFAULT[k], GRADE_RANGES[k], this.setter(k), { slider: true, def: GRADE_DEFAULT[k], ...opts });
    const sgn = (v) => (v > 0 ? "+" : "") + v;
    const sec = (key, title, keys, ...rows) => P.section("lum-" + key, title, { on: !off[key], onToggle: this.secToggle(key), onReset: this.resetKeys(keys), fx: false }, ...rows);

    // Basic Correction
    const lutName = (path) => (path ? path.split(/[\\/]/).pop() : t("none"));
    const lutRow = (k, label) => h("div", { class: "lum-row" }, h("span", { class: "name" }, label),
      h("span", { class: "lut-name", dir: "ltr", title: g[k] || "" }, lutName(g[k])),
      h("span", { class: "row" },
        h("button", { class: "small", onclick: async () => { const r = await browse({ title: t("pickLut"), mode: "files", kinds: "lut" }); if (r?.files?.[0]) this.store.change((pp) => this.setter(k)(pp, r.files[0]), { label }); } }, t("choose")),
        g[k] ? h("button", { class: "small", onclick: () => this.store.change((pp) => this.setter(k)(pp, ""), { label }) }, "✕") : null));
    el.append(sec("basic", t("basicCorrection"), ["exp", "con", "hi", "sh", "wh", "bl", "sat", "temp", "tint", "inLut"],
      lutRow("inLut", t("inputLut")),
      h("div", { class: "lum-sub" }, t("whiteBalance")),
      num("temp", t("temperature"), { track: "temp", fmt: sgn }), num("tint", t("tint"), { track: "tint", fmt: sgn }),
      h("div", { class: "lum-sub" }, t("tone")),
      num("exp", t("exposure"), { fmt: (v) => sgn(Number(v.toFixed(2))) }), num("con", t("contrast"), { fmt: sgn }),
      num("hi", t("highlights"), { fmt: sgn }), num("sh", t("shadows"), { fmt: sgn }),
      num("wh", t("whites"), { fmt: sgn }), num("bl", t("blacks"), { fmt: sgn }),
      num("sat", t("saturation"), { track: "sat" }),
      h("div", { class: "prop-btns" },
        h("button", { class: "small", onclick: () => this.store.change((pp) => { for (const [k, v] of Object.entries(TEASER_LOOK)) if (k !== "lut") this.setter(k)(pp, v); }, { label: t("lookWarm") }) }, t("lookWarm")))));

    // Creative
    const lookSel = h("select", {}, h("option", { value: "" }, t("none")), ...LOOK_IDS.map((id) => h("option", { value: id, selected: g.look === id }, t("look_" + id))));
    lookSel.onchange = () => this.store.change((pp) => this.setter("look")(pp, lookSel.value), { label: t("look") });
    el.append(sec("creative", t("creative"), ["look", "lookAmt", "lut", "fade", "sharpen", "vib"],
      h("div", { class: "lum-row" }, h("span", { class: "name" }, t("look")), lookSel, h("span")),
      lutRow("lut", t("customLook")),
      num("lookAmt", t("intensity")),
      h("div", { class: "lum-sub" }, t("adjustments")),
      num("fade", t("fadedFilm")), num("sharpen", t("sharpen")), num("vib", t("vibrance"), { fmt: sgn })));

    // Curves
    el.append(sec("curves", t("curves"), ["curve", "hc"], this.curveEditor(g), h("div", { class: "lum-sub" }, t("hueSatCurves")), this.hueCurveEditor(g)));
    // Color Wheels
    el.append(sec("wheels", t("colorWheels"), ["wS", "wM", "wH"], this.wheels(g)));
    // HSL Secondary: pick a colour range, change only that
    const hs = { ...HSL_DEFAULT, ...(g.hsl || {}) };
    const setH = (k) => (pp, v) => { this.setter("hsl")(pp, { ...HSL_DEFAULT, ...(this.grade(pp).hsl || {}), [k]: v }); };
    const hnum = (k, name, opts = {}) => P.num(name, hs[k], HSL_RANGES[k], setH(k), { slider: true, def: HSL_DEFAULT[k], ...opts });
    const pick = h("input", { type: "color", class: "color-in", title: t("pickHue"), value: "#c87a3c" });
    pick.onchange = () => this.store.change((pp) => {
      const [hh, ss] = rgbHsl(hexRgb(pick.value));
      setH("hue")(pp, Math.round(hh * 360));
      if (ss < 0.15) setH("satLo")(pp, 0);
    }, { label: t("pickHue") });
    el.append(sec("hsl", t("hslSecondary"), ["hsl"],
      h("div", { class: "lum-sub" }, t("hslKey")),
      h("div", { class: "lum-row" }, h("span", { class: "name" }, t("pickHue")), pick, h("span", { class: "hue-chip", style: { background: `hsl(${hs.hue} 80% 50%)` } })),
      hnum("hue", t("hueCenter"), { track: "hue", fmt: (v) => v + "°" }), hnum("hueW", t("hueRange"), { fmt: (v) => "±" + v + "°" }), hnum("hueSoft", t("hueSoft")),
      hnum("satLo", t("satFrom")), hnum("satHi", t("satTo")), hnum("lumLo", t("lumFrom")), hnum("lumHi", t("lumTo")), hnum("soft", t("softness")),
      P.toggle(t("invertKey"), hs.invert, setH("invert")),
      P.toggle(t("showMask"), hs.show, setH("show")),
      h("div", { class: "lum-sub" }, t("correction")),
      hnum("temp", t("temperature"), { track: "temp", fmt: sgn }), hnum("tint", t("tint"), { track: "tint", fmt: sgn }),
      hnum("con", t("contrast"), { fmt: sgn }), hnum("bright", t("brightness"), { fmt: sgn }), hnum("sat", t("saturation"), { track: "sat", fmt: sgn }),
      hnum("hueShift", t("hueShift"), { fmt: (v) => sgn(v) + "°" })));
    // Vignette
    el.append(sec("vig", t("vignette"), ["vAmt", "vMid", "vRound", "vFeather"],
      num("vAmt", t("amount"), { fmt: (v) => sgn(Number(v.toFixed(1))) }), num("vMid", t("midpoint")), num("vRound", t("roundness"), { fmt: sgn }), num("vFeather", t("feather"))));
    el.scrollTop = scroll;
  }

  // ---------- RGB curves ----------
  curveEditor(g) {
    const box = h("div", { class: "curve-box" });
    const btns = h("div", { class: "row curve-ch" }, ...CH.map(([k, col]) => {
      const b = h("button", { class: "ch-dot" + (this.curveCh === k ? " on" : ""), style: { background: col }, title: t("ch_" + k) });
      b.onclick = () => { this.curveCh = k; this.render(); };
      return b;
    }));
    const cv = h("canvas", { class: "curve-canvas", width: 240, height: 240 });
    box.append(btns, cv, h("div", { class: "hint" }, t("curveHelp")));
    const pts = () => (g.curve?.[this.curveCh] || [[0, 0], [1, 1]]).map((q) => q.slice());
    let cur = pts();
    const draw = () => {
      const c = cv.getContext("2d"), S = 240;
      c.fillStyle = "#151515"; c.fillRect(0, 0, S, S);
      c.strokeStyle = "#2c2c2c"; c.lineWidth = 1;
      for (let i = 1; i < 4; i++) { c.beginPath(); c.moveTo((S * i) / 4, 0); c.lineTo((S * i) / 4, S); c.moveTo(0, (S * i) / 4); c.lineTo(S, (S * i) / 4); c.stroke(); }
      c.strokeStyle = "#3a3a3a"; c.beginPath(); c.moveTo(0, S); c.lineTo(S, 0); c.stroke();
      // the other channels, faint
      for (const [k, col] of CH) {
        if (k === this.curveCh || !g.curve?.[k]) continue;
        const tb = curveTable(g.curve[k]); if (!tb) continue;
        c.strokeStyle = col + "55"; c.beginPath();
        for (let x = 0; x <= S; x += 2) { const y = S - tb[Math.round((x / S) * 1023)] * S; x ? c.lineTo(x, y) : c.moveTo(x, y); }
        c.stroke();
      }
      const col = CH.find(([k]) => k === this.curveCh)[1];
      const tb = curveTable(cur);
      c.strokeStyle = col; c.lineWidth = 1.6; c.beginPath();
      for (let x = 0; x <= S; x++) { const v = tb ? tb[Math.round((x / S) * 1023)] : x / S; const y = S - v * S; x ? c.lineTo(x, y) : c.moveTo(x, y); }
      c.stroke();
      for (const [x, y] of cur) { c.fillStyle = "#151515"; c.strokeStyle = col; c.lineWidth = 1.5; c.beginPath(); c.arc(x * S, S - y * S, 4, 0, Math.PI * 2); c.fill(); c.stroke(); }
    };
    draw();
    const P = this.props;
    const write = (live) => {
      const sorted = cur.slice().sort((a, b) => a[0] - b[0]).map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
      const fn = (pp) => { const cv0 = { ...(this.grade(pp).curve || {}) }; cv0[this.curveCh] = sorted; this.setter("curve")(pp, cv0); };
      if (live) P.live(fn); else this.store.change(fn, { label: t("curves") });
    };
    const pos = (e) => { const r = cv.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))]; };
    cv.addEventListener("pointerdown", (e) => {
      cv.setPointerCapture(e.pointerId);
      const [x, y] = pos(e);
      let i = cur.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 0.04);
      if (i < 0) { cur.push([x, y]); cur.sort((a, b) => a[0] - b[0]); i = cur.findIndex((q) => q[0] === x && q[1] === y); }
      P.begin(t("curves"));
      const mv = (ev) => {
        const [nx, ny] = pos(ev);
        const lo = i > 0 ? cur[i - 1][0] + 0.01 : 0, hi = i < cur.length - 1 ? cur[i + 1][0] - 0.01 : 1;
        cur[i] = [i === 0 && cur[i][0] === 0 ? 0 : i === cur.length - 1 && cur[i][0] === 1 ? 1 : Math.min(hi, Math.max(lo, nx)), ny];
        draw(); write(true);
      };
      const upf = () => { cv.removeEventListener("pointermove", mv); cv.removeEventListener("pointerup", upf); write(true); P.end(); };
      cv.addEventListener("pointermove", mv); cv.addEventListener("pointerup", upf);
    });
    cv.addEventListener("dblclick", (e) => {
      const [x, y] = pos(e);
      const i = cur.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 0.05);
      if (i > 0 && i < cur.length - 1) cur.splice(i, 1);
      else if (i < 0) cur = [[0, 0], [1, 1]];
      draw(); write(false);
    });
    return box;
  }

  // ---------- hue / saturation curves ----------
  // Hue vs Sat, Hue vs Hue, Hue vs Luma (the hue wraps around), Luma vs Sat (flat line = no change) and
  // Sat vs Sat (the diagonal = no change). A click on a hue curve adds a point with two quiet points
  // beside it, so only the hues near it change.
  hueCurveEditor(g) {
    const P = this.props, kind = this.hcKind;
    const periodic = kind === "hs" || kind === "hh" || kind === "hl";
    const ident = kind === "ss";
    const tabs = h("div", { class: "row hc-tabs" }, ...HUE_CURVES.map((k) => h("button", { class: "small" + (k === kind ? " on" : ""), onclick: () => { this.hcKind = k; this.render(); } }, t("hc_" + k))));
    const W = 240, H = 120;
    const cv = h("canvas", { class: "curve-canvas hc-canvas", width: W, height: H });
    const base = () => (ident ? [[0, 0], [1, 1]] : periodic ? [] : [[0, 0.5], [1, 0.5]]);
    let cur = (g.hc?.[kind] || base()).map((q) => q.slice());
    const table = () => (ident ? curveTable(cur) : smoothTable(cur, periodic));
    const valAt = (x) => { const tb = table(); return tb ? tb[Math.round(Math.min(1, Math.max(0, x)) * 1023)] : ident ? x : 0.5; };
    const draw = () => {
      const c = cv.getContext("2d");
      // background: what the x axis is (hues, or grey for luma / saturation)
      const grd = c.createLinearGradient(0, 0, W, 0);
      if (periodic) for (let i = 0; i <= 6; i++) grd.addColorStop(i / 6, `hsl(${i * 60} 70% 45%)`);
      else if (kind === "ls") { grd.addColorStop(0, "#000"); grd.addColorStop(1, "#fff"); }
      else { grd.addColorStop(0, "#777"); grd.addColorStop(1, "#d23"); }
      c.fillStyle = grd; c.fillRect(0, 0, W, H);
      c.fillStyle = "rgba(15,15,15,.55)"; c.fillRect(0, 0, W, H);
      c.strokeStyle = "rgba(255,255,255,.18)"; c.lineWidth = 1;
      c.beginPath(); if (ident) { c.moveTo(0, H); c.lineTo(W, 0); } else { c.moveTo(0, H / 2); c.lineTo(W, H / 2); } c.stroke();
      c.strokeStyle = "#f0f0f0"; c.lineWidth = 1.6; c.beginPath();
      for (let x = 0; x <= W; x++) { const y = H - valAt(x / W) * H; x ? c.lineTo(x, y) : c.moveTo(x, y); }
      c.stroke();
      for (const [x, y] of cur) { c.fillStyle = "#151515"; c.strokeStyle = "#f0f0f0"; c.lineWidth = 1.5; c.beginPath(); c.arc(x * W, H - y * H, 4, 0, Math.PI * 2); c.fill(); c.stroke(); }
    };
    draw();
    const write = (live) => {
      const sorted = cur.slice().sort((a, b) => a[0] - b[0]).map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
      const fn = (pp) => {
        const hc = { ...(this.grade(pp).hc || {}) };
        if (sorted.every(([x, y]) => (ident ? Math.abs(x - y) < 1e-3 : Math.abs(y - 0.5) < 1e-3))) delete hc[kind]; else hc[kind] = sorted;
        this.setter("hc")(pp, Object.keys(hc).length ? hc : null);
      };
      if (live) P.live(fn); else this.store.change(fn, { label: t("hc_" + kind) });
    };
    const pos = (e) => { const r = cv.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))]; };
    const near = (x, y) => cur.findIndex(([px, py]) => Math.hypot((px - x) * 2, py - y) < 0.08);
    cv.addEventListener("pointerdown", (e) => {
      cv.setPointerCapture(e.pointerId);
      const [x, y] = pos(e);
      let i = near(x, y);
      if (i < 0) {
        const v = valAt(x);
        if (periodic) {
          // two quiet points beside the new one keep the other hues as they are
          for (const d of [-0.12, 0.12]) { const ax = (((x + d) % 1) + 1) % 1; if (!cur.some(([px]) => Math.abs(px - ax) < 0.03)) cur.push([ax, valAt(ax)]); }
        }
        cur.push([x, v]);
        cur.sort((a, b) => a[0] - b[0]);
        i = cur.findIndex((q) => q[0] === x);
      }
      P.begin(t("hc_" + kind));
      const fixedX = !periodic && (cur[i][0] === 0 || cur[i][0] === 1);
      const mv = (ev) => {
        const [nx, ny] = pos(ev);
        const lo = i > 0 ? cur[i - 1][0] + 0.01 : 0, hi = i < cur.length - 1 ? cur[i + 1][0] - 0.01 : 1;
        cur[i] = [fixedX ? cur[i][0] : Math.min(hi, Math.max(lo, nx)), ny];
        draw(); write(true);
      };
      const upf = () => { cv.removeEventListener("pointermove", mv); cv.removeEventListener("pointerup", upf); write(true); P.end(); };
      cv.addEventListener("pointermove", mv); cv.addEventListener("pointerup", upf);
    });
    cv.addEventListener("dblclick", (e) => {
      const [x, y] = pos(e);
      const i = near(x, y);
      const end = !periodic && i >= 0 && (cur[i][0] === 0 || cur[i][0] === 1);
      if (i >= 0 && !end) cur.splice(i, 1); else if (i < 0) cur = base();
      draw(); write(false);
    });
    return h("div", { class: "curve-box" }, tabs, cv, h("div", { class: "hint" }, t("hueCurveHelp")));
  }

  // ---------- colour wheels ----------
  wheels(g, list = [["wS", t("shadows")], ["wM", t("midtones")], ["wH", t("highlights")]]) {
    const P = this.props;
    const row = h("div", { class: "wheels" });
    for (const [k, name] of list) {
      const w = { x: 0, y: 0, l: 0, ...(g[k] || {}) };
      const cv = h("canvas", { width: 120, height: 120, class: "wheel" });
      const draw = () => {
        const c = cv.getContext("2d"), S = 120, R = 54, cx = 60, cy = 60;
        c.clearRect(0, 0, S, S);
        for (let a = 0; a < 360; a += 2) {
          const th = (-a * Math.PI) / 180;
          const col = wheelRgb({ x: Math.cos(th), y: Math.sin(th) }).map((v) => Math.round(Math.min(1, Math.max(0, 0.5 + v * 0.75)) * 255));
          c.strokeStyle = `rgb(${col})`; c.lineWidth = 7;
          c.beginPath(); c.arc(cx, cy, R, (a * Math.PI) / 180, ((a + 2.5) * Math.PI) / 180); c.stroke();
        }
        const grd = c.createRadialGradient(cx, cy, 0, cx, cy, R - 4);
        grd.addColorStop(0, "#3a3a3a"); grd.addColorStop(1, "#202020");
        c.fillStyle = grd; c.beginPath(); c.arc(cx, cy, R - 4, 0, Math.PI * 2); c.fill();
        c.strokeStyle = "#555"; c.lineWidth = 1; c.beginPath(); c.moveTo(cx - 6, cy); c.lineTo(cx + 6, cy); c.moveTo(cx, cy - 6); c.lineTo(cx, cy + 6); c.stroke();
        const px = cx + w.x * (R - 6), py = cy - w.y * (R - 6);
        c.strokeStyle = "#fff"; c.lineWidth = 1.5; c.beginPath(); c.arc(px, py, 5, 0, Math.PI * 2); c.stroke();
      };
      draw();
      const write = (live) => { const v = { x: Math.round(w.x * 1000) / 1000, y: Math.round(w.y * 1000) / 1000, l: w.l }; if (live) P.live((pp) => this.setter(k)(pp, v)); else this.store.change((pp) => this.setter(k)(pp, v), { label: name }); };
      cv.addEventListener("pointerdown", (e) => {
        cv.setPointerCapture(e.pointerId);
        P.begin(name);
        const mv = (ev) => {
          const r = cv.getBoundingClientRect(), s = 120 / r.width;
          let x = ((ev.clientX - r.left) * s - 60) / 48, y = -((ev.clientY - r.top) * s - 60) / 48;
          const d = Math.hypot(x, y); if (d > 1) { x /= d; y /= d; }
          w.x = x; w.y = y; draw(); write(true);
        };
        mv(e);
        const upf = () => { cv.removeEventListener("pointermove", mv); cv.removeEventListener("pointerup", upf); P.end(); };
        cv.addEventListener("pointermove", mv); cv.addEventListener("pointerup", upf);
      });
      cv.addEventListener("dblclick", () => { w.x = 0; w.y = 0; draw(); write(false); });
      const light = h("input", { type: "range", min: -100, max: 100, step: 1, value: w.l, class: "wheel-l", title: t("lightness") });
      light.addEventListener("pointerdown", () => P.begin(name));
      light.addEventListener("input", () => { P.begin(name); w.l = Number(light.value); write(true); });
      light.addEventListener("change", () => P.end());
      light.addEventListener("dblclick", () => { w.l = 0; light.value = 0; write(false); });
      row.append(h("div", { class: "wheel-box" }, h("div", { class: "wheel-name" }, name), cv, light));
    }
    return row;
  }
}
