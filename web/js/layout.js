// Window layout: panel tabs, the blue outline on the panel in use, draggable dividers, workspaces
// (Editing, Assembly, Color, Effects, Audio) and the hint line in the status bar.
import { t } from "./i18n.js";

const VARS = { ec: "--ecw", lower: "--bh", proj: "--pw", right: "--rw" };
export const WORKSPACES = {
  editing: { vars: { "--ecw": "40%", "--bh": "300px", "--pw": "290px", "--rw": "330px" }, tabs: { "pane-ec": "ec", "pane-right": "color" } },
  assembly: { vars: { "--ecw": "46%", "--bh": "42vh", "--pw": "46%", "--rw": "0px" }, tabs: { "pane-ec": "source", "pane-right": "color" } },
  color: { vars: { "--ecw": "34%", "--bh": "230px", "--pw": "250px", "--rw": "360px" }, tabs: { "pane-ec": "scopes", "pane-right": "color" } },
  effects: { vars: { "--ecw": "36%", "--bh": "280px", "--pw": "270px", "--rw": "300px" }, tabs: { "pane-ec": "ec", "pane-right": "effects" } },
  audio: { vars: { "--ecw": "40%", "--bh": "330px", "--pw": "260px", "--rw": "300px" }, tabs: { "pane-ec": "mixer", "pane-right": "effects" } },
};

export class Layout {
  constructor() {
    this.ws = localStorage.getItem("etm-ws") || "editing";
    this.tabListeners = new Set();
    // tabs inside panels (not the Project panel's, which app.js handles with plugin panels)
    document.querySelectorAll(".pane-tabs").forEach((nav) => {
      if (nav.id === "left-tabs") return;
      nav.querySelectorAll("button[data-tab]").forEach((b) => (b.onclick = () => this.showTab(nav.closest(".pane").id, b.dataset.tab)));
    });
    // the blue outline on the panel in use
    document.addEventListener("pointerdown", (e) => {
      const pane = e.target.closest(".pane");
      if (!pane) return;
      document.querySelectorAll(".pane.focus").forEach((p) => p !== pane && p.classList.remove("focus"));
      pane.classList.add("focus");
      this.focused = pane.id;
    }, true);
    // dividers
    document.querySelectorAll(".split").forEach((sp) => this.splitter(sp));
    // hints in the status bar
    const hint = document.getElementById("status-hint");
    this.baseHint = "";
    document.addEventListener("mouseover", (e) => {
      const el = e.target.closest("[title]");
      if (el && el.title) { hint.textContent = el.title; return; }
      hint.textContent = this.baseHint;
    });
    this.apply(this.ws, false);
  }

  setHint(text) { this.baseHint = text; document.getElementById("status-hint").textContent = text; }

  onTab(fn) { this.tabListeners.add(fn); }

  showTab(paneId, tab) {
    const pane = document.getElementById(paneId);
    if (!pane) return;
    pane.querySelectorAll(".pane-tabs > button[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    pane.querySelectorAll(".tab-page").forEach((p) => p.classList.toggle("on", p.dataset.page === tab));
    for (const fn of this.tabListeners) fn(paneId, tab);
  }
  activeTab(paneId) { return document.querySelector(`#${paneId} .pane-tabs > button[data-tab].on`)?.dataset.tab; }

  apply(name, save = true) {
    const ws = WORKSPACES[name] || WORKSPACES.editing;
    this.ws = WORKSPACES[name] ? name : "editing";
    const saved = JSON.parse(localStorage.getItem("etm-ws-vars-" + this.ws) || "{}");
    const root = document.documentElement.style;
    for (const [k, v] of Object.entries({ ...ws.vars, ...saved })) root.setProperty(k, v);
    document.body.dataset.ws = this.ws;
    for (const [pane, tab] of Object.entries(ws.tabs)) this.showTab(pane, tab);
    if (save) localStorage.setItem("etm-ws", this.ws);
    window.dispatchEvent(new Event("resize"));
  }
  resetWorkspace() { localStorage.removeItem("etm-ws-vars-" + this.ws); this.apply(this.ws); }

  splitter(sp) {
    const key = sp.dataset.split, v = VARS[key];
    sp.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      sp.setPointerCapture(e.pointerId);
      sp.classList.add("drag");
      const rtl = document.documentElement.dir === "rtl";
      const prev = sp.previousElementSibling, next = sp.nextElementSibling;
      const startRect = (key === "right" ? next : key === "lower" ? next : prev).getBoundingClientRect();
      const x0 = e.clientX, y0 = e.clientY;
      const parent = sp.parentElement.getBoundingClientRect();
      const mv = (ev) => {
        let val;
        const dx = (ev.clientX - x0) * (rtl ? -1 : 1);
        if (key === "lower") val = Math.max(140, Math.min(window.innerHeight * 0.75, startRect.height - (ev.clientY - y0))) + "px";
        else if (key === "right") val = Math.max(0, Math.min(window.innerWidth * 0.5, startRect.width - dx)) + "px";
        else if (key === "ec") val = Math.max(0, Math.min(80, ((startRect.width + dx) / parent.width) * 100)).toFixed(2) + "%";
        else val = Math.max(150, Math.min(parent.width * 0.7, startRect.width + dx)) + "px";
        document.documentElement.style.setProperty(v, val);
        window.dispatchEvent(new Event("resize"));
      };
      const up = () => {
        sp.classList.remove("drag");
        sp.removeEventListener("pointermove", mv); sp.removeEventListener("pointerup", up);
        const saved = JSON.parse(localStorage.getItem("etm-ws-vars-" + this.ws) || "{}");
        saved[v] = document.documentElement.style.getPropertyValue(v);
        localStorage.setItem("etm-ws-vars-" + this.ws, JSON.stringify(saved));
      };
      sp.addEventListener("pointermove", mv); sp.addEventListener("pointerup", up);
    });
    void t;
  }
}
