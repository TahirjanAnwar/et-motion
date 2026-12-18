// Window layout like FilmCraft's dock: each workspace is a tree of splits with tab groups at the leaves.
// Panels are kept DOM nodes (in #panels while not shown) moved into the groups of the current workspace.
// Dividers drag (sizes saved per workspace), the active tab is underlined with its ≡ menu, the panel in
// use has a blue outline, ` maximizes it, and the status bar shows hints.
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { contextMenu } from "./dialogs.js";

const T = (tabs, active = 0) => ({ tabs, active });
const H = (size, a, b) => ({ dir: "row", size, a, b });   // side by side
const V = (size, a, b) => ({ dir: "col", size, a, b });   // one above the other
const TOOLS_W = 40, METERS_W = 116;
// Tools | Timeline | Audio Meters: tools and meters keep their widths, the timeline takes the rest.
const bottom = () => H({ first: TOOLS_W }, T(["tools"]), H({ second: METERS_W }, T(["timeline"]), T(["meters"])));

// FilmCraft's built-in workspaces, with the panels ET-MOTION has.
export const WORKSPACES = {
  editing: () => V(0.54, H(0.72, H(0.5, T(["source", "ec", "mixer"], 1), T(["program"])), T(["properties", "graphics", "text"])),
    H(0.29, T(["project", "info", "effects", "markers", "history"]), bottom())),
  assembly: () => V(0.52, H(0.46, T(["project", "info", "effects", "markers", "history"]), H(0.5, T(["source", "ec", "mixer"]), T(["program"]))), bottom()),
  color: () => H(0.79, V(0.58, H(0.42, T(["scopes", "source", "ec"]), T(["program"])), H(0.3, T(["project", "info", "markers", "history"]), bottom())),
    T(["color", "effects"])),
  effects: () => H(0.8, V(0.5, H(0.5, T(["source", "ec", "tracker", "mixer"], 1), T(["program"])), H(0.3, T(["project", "info", "markers", "history"]), bottom())),
    V(0.5, T(["effects"]), T(["graphics"]))),
  audio: () => H(0.8, V(0.5, H(0.5, T(["mixer", "source", "ec"]), T(["program"])), H(0.3, T(["project", "effects", "markers", "history"]), bottom())),
    T(["sound"])),
  captions: () => H(0.79, V(0.5, H(0.4, T(["text", "source", "ec"]), T(["program"])), H(0.3, T(["project", "info", "markers", "history"]), bottom())),
    T(["graphics", "properties"])),
};

// The pages beside Edit (like a colour suite, a sound suite and a compositor), each with its own tools.
export const PAGES = {
  color: () => V(0.56, H(0.17, T(["gallery"]), H(0.7, T(["program"]), T(["cnodes"]))),
    V({ first: 118 }, T(["cstrip"]), H(0.66, T(["ctools"]), T(["scopes"])))),
  sound: () => V(0.56, H(0.27, T(["program", "project"]), bottom()), H(0.64, T(["console"]), T(["trackfx"]))),
  vfx: () => H(0.75, V(0.56, T(["program"]), V({ first: 118 }, T(["cstrip"]), T(["vfxnodes"]))), T(["vfxinspector"])),
  export: () => H(0.24, T(["rsettings"]), H(0.7, V(0.58, T(["program"]), bottom()), T(["rqueue"]))),
};
export const PAGE_IDS = ["edit", "color", "sound", "vfx", "export"];

// The tab names (i18n keys).
const TITLES = {
  source: "source", ec: "effectControls", mixer: "audioMixer", scopes: "scopes", program: "program", project: "project", info: "info",
  markers: "markers", history: "history", effects: "effects", color: "lumetri", properties: "properties", graphics: "essentialGraphics",
  text: "textPanel", sound: "essentialSound", timeline: "timeline", tools: "tools", meters: "meters", tracker: "tracker",
  gallery: "gallery", cnodes: "nodes", cstrip: "clipsStrip", ctools: "colorTools", console: "soundConsole", trackfx: "trackFx",
  vfxnodes: "nodes", vfxinspector: "inspector", rsettings: "renderSettings", rqueue: "renderQueue",
};
const RAILS = new Set(["tools", "meters"]);   // groups drawn without tabs, only a grip

export class Layout {
  constructor() {
    this.ws = WORKSPACES[localStorage.getItem("etm-ws")] ? localStorage.getItem("etm-ws") : "editing";
    this.page = PAGES[localStorage.getItem("etm-page")] ? localStorage.getItem("etm-page") : "edit";
    this.pageListeners = new Set();
    this.store = document.getElementById("panels");
    this.root = document.getElementById("work");
    this.extra = [];               // plugin panels: {id, title, near}
    this.listeners = new Set();
    this.groups = [];              // {el, nav, body, node, path, tabs: [ids], active}
    this.tabExtras = {};           // panel id → fn(tab button, active) → elements put right after that tab
    this.focused = null;           // the group element in use
    document.addEventListener("pointerdown", (e) => {
      const pane = e.target.closest(".pane");
      if (pane) this.focus(pane);
    }, true);
    const hint = document.getElementById("status-hint");
    this.baseHint = "";
    document.addEventListener("mouseover", (e) => {
      const el = e.target.closest("[title]");
      hint.textContent = el && el.title ? el.title : this.baseHint;
    });
    this.build_();
  }

  // ---------- the panel in use ----------
  focus(pane) {
    if (this.focused === pane) return;
    this.focused?.classList.remove("focus");
    this.focused = pane;
    pane.classList.add("focus");
  }
  // The shown panel of the group in use ("ec", "source", "timeline"...).
  get focusedPanel() { return this.groups.find((g) => g.el === this.focused)?.active || null; }

  setHint(text) { this.baseHint = text; document.getElementById("status-hint").textContent = text; }
  onTab(fn) { this.listeners.add(fn); }

  // ---------- workspaces and pages ----------
  // The sizes and front tabs are kept per workspace of the Edit page and per other page.
  key() { return this.page === "edit" ? "etm-dock-" + this.ws : "etm-dock-page-" + this.page; }
  saved() { try { return JSON.parse(localStorage.getItem(this.key()) || "{}"); } catch { return {}; } }
  save(patch) { localStorage.setItem(this.key(), JSON.stringify({ ...this.saved(), ...patch })); }
  onPage(fn) { this.pageListeners.add(fn); }

  // A workspace of the Edit page (choosing one goes to the Edit page).
  apply(name, save = true) {
    this.ws = WORKSPACES[name] ? name : "editing";
    if (save) { localStorage.setItem("etm-ws", this.ws); this.setPage("edit", false); }
    this.build_();
  }

  // Edit, Color, Sound, VFX or Export.
  setPage(page, build = true) {
    this.page = PAGES[page] ? page : "edit";
    localStorage.setItem("etm-page", this.page);
    if (build) this.build_();
  }

  build_() {
    document.body.dataset.ws = this.ws;
    document.body.dataset.page = this.page;
    const st = this.saved();
    this.sizes = st.sizes || {};
    this.actives = st.actives || {};
    this.closed = new Set(st.closed || []);   // panels closed with their tab's ✕ (Window menu brings them back)
    // park every panel, then build the tree
    for (const el of this.root.querySelectorAll(".panel-c")) this.store.append(el);
    this.root.replaceChildren();
    this.groups = [];
    this.focused = null;
    this.tree = this.page === "edit" ? WORKSPACES[this.ws]() : PAGES[this.page]();
    this.root.append(this.build(this.tree, "r"));
    for (const g of this.groups) this.renderTabs(g);
    const first = this.groups.find((g) => g.tabs.includes("timeline")) || this.groups[0];
    if (first) this.focus(first.el);
    for (const g of this.groups) for (const fn of this.listeners) fn(g.active, true);
    for (const fn of this.pageListeners) fn(this.page);
    window.dispatchEvent(new Event("resize"));
  }
  resetWorkspace() { localStorage.removeItem(this.key()); this.build_(); }

  build(node, path) {
    if (node.tabs) return this.group(node, path);
    const el = document.createElement("div");
    el.className = "dock d-" + node.dir;
    const sp = document.createElement("div");
    sp.className = "split " + (node.dir === "row" ? "v" : "h");
    el.append(this.build(node.a, path + "a"), sp, this.build(node.b, path + "b"));
    this.sizeSplit(el, node, path);
    this.splitter(sp, el, node, path);
    return el;
  }

  sizeSplit(el, node, path) {
    const s = this.sizes[path] ?? node.size;
    const tpl = typeof s === "number" ? `minmax(0, ${s}fr) 4px minmax(0, ${1 - s}fr)`
      : s.first !== undefined ? `${s.first}px 4px minmax(0, 1fr)` : `minmax(0, 1fr) 4px ${s.second}px`;
    el.style[node.dir === "row" ? "gridTemplateColumns" : "gridTemplateRows"] = tpl;
  }

  splitter(sp, el, node, path) {
    sp.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      sp.setPointerCapture(e.pointerId);
      sp.classList.add("drag");
      const row = node.dir === "row", rtl = getComputedStyle(el).direction === "rtl";
      const mv = (ev) => {
        const r = el.getBoundingClientRect();
        const total = row ? r.width : r.height;
        const pos = row ? (rtl ? r.right - ev.clientX : ev.clientX - r.left) : ev.clientY - r.top;
        const s0 = this.sizes[path] ?? node.size;
        let s;
        if (typeof s0 === "number") s = Math.max(0.08, Math.min(0.92, pos / total));
        else if (s0.first !== undefined) s = { first: Math.round(Math.max(28, Math.min(total - 80, pos - 2))) };
        else s = { second: Math.round(Math.max(40, Math.min(total - 80, total - pos - 2))) };
        this.sizes[path] = s;
        this.sizeSplit(el, node, path);
        window.dispatchEvent(new Event("resize"));
      };
      const up = () => {
        sp.classList.remove("drag");
        sp.removeEventListener("pointermove", mv); sp.removeEventListener("pointerup", up);
        this.save({ sizes: this.sizes });
      };
      sp.addEventListener("pointermove", mv); sp.addEventListener("pointerup", up);
    });
    sp.addEventListener("dblclick", () => { delete this.sizes[path]; this.sizeSplit(el, node, path); this.save({ sizes: this.sizes }); window.dispatchEvent(new Event("resize")); });
  }

  group(node, path) {
    const tabs = node.tabs.filter((id) => !this.closed.has(id));
    for (const x of this.extra) if (node.tabs.includes(x.near) && !tabs.includes(x.id) && !this.closed.has(x.id)) tabs.push(x.id);
    const rail = tabs.length === 1 && RAILS.has(tabs[0]);
    const el = document.createElement("section");
    el.className = "pane" + (rail ? " rail" : "");
    el.dataset.panels = tabs.join(" ");
    const nav = document.createElement("nav");
    nav.className = "pane-tabs";
    const body = document.createElement("div");
    body.className = "pane-body";
    el.append(nav, body);
    const saved = this.actives[path];
    const g = { el, nav, body, node, path, tabs, rail, active: tabs.includes(saved) ? saved : tabs[node.active] || tabs[0] };
    for (const id of tabs) { const p = this.panel(id); if (p) body.append(p); }
    this.groups.push(g);
    return el;
  }

  panel(id) { return document.querySelector(`.panel-c[data-panel="${id}"]`); }
  // Draws the tabs of the group that holds panel id again.
  refreshTabs(id) { const g = this.groupOf(id); if (g) this.renderTabs(g); }
  title(id) { const x = this.extra.find((e) => e.id === id); return x ? x.title : t(TITLES[id] || id); }

  renderTabs(g) {
    g.nav.replaceChildren();
    if (g.rail) {
      g.nav.append(Object.assign(document.createElement("span"), { className: "grip", textContent: "⋯" }));
    } else {
      for (const id of g.tabs) {
        const b = document.createElement("button");
        b.dataset.tab = id;
        b.className = id === g.active ? "on" : "";
        b.append(Object.assign(document.createElement("span"), { className: "tab-name", textContent: this.title(id) }));
        if (id === g.active) {
          const m = document.createElement("span");
          m.className = "tab-menu";
          m.title = t("panelMenu");
          m.innerHTML = icon("hamb", 15);
          m.onclick = (e) => { e.stopPropagation(); this.panelMenu(g, m); };
          b.append(m);
        }
        const x = document.createElement("span");
        x.className = "tab-close";
        x.title = t("closePanel");
        x.textContent = "✕";
        x.onclick = (e) => { e.stopPropagation(); this.close(id); };
        b.append(x);
        b.onclick = () => this.show(id);
        g.nav.append(b);
        // things that sit right after a tab (the timeline's nested-sequence tabs)
        if (this.tabExtras[id]) g.nav.append(...this.tabExtras[id](b, id === g.active));
      }
    }
    for (const id of g.tabs) this.panel(id)?.classList.toggle("on", id === g.active);
    if (!g.tabs.length && !g.rail) g.nav.append(Object.assign(document.createElement("span"), { className: "tab-empty", textContent: t("panelsClosed") }));
  }

  panelMenu(g, anchor) {
    const r = anchor.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 2, [
      { label: g.el.classList.contains("maxed") ? t("restoreFrame") : t("maximizeFrame"), onClick: () => this.maximize(g.el) },
      { label: t("closePanel"), disabled: !g.active, onClick: () => this.close(g.active) },
      { label: t("resetWorkspace"), onClick: () => this.resetWorkspace() },
    ]);
  }

  maximize(el = this.focused) {
    const open = this.root.querySelector(".pane.maxed");
    if (open) open.classList.remove("maxed");
    else if (el && !el.classList.contains("rail")) el.classList.add("maxed");
    window.dispatchEvent(new Event("resize"));
  }

  // ---------- panels ----------
  groupOf(id) { return this.groups.find((g) => g.tabs.includes(id)); }
  isShown(id) { const g = this.groupOf(id); return !!g && g.active === id; }
  has(id) { return !!this.groupOf(id); }

  // Closes a panel (its tab's ✕): the next tab of its group comes to the front. Remembered for this
  // workspace or page until the panel is shown again (Window menu) or the workspace is reset.
  close(id) {
    const g = this.groupOf(id);
    if (!g || g.rail) return;
    const i = g.tabs.indexOf(id);
    g.tabs.splice(i, 1);
    const el = this.panel(id);
    if (el) { el.classList.remove("on"); this.store.append(el); }
    this.closed.add(id);
    if (g.active === id) g.active = g.tabs[Math.min(i, g.tabs.length - 1)] || null;
    this.actives[g.path] = g.active;
    this.save({ closed: [...this.closed], actives: this.actives });
    this.renderTabs(g);
    if (g.active) for (const fn of this.listeners) fn(g.active, true);
    window.dispatchEvent(new Event("resize"));
  }

  // Bring a panel to the front of its group; a panel the workspace has no place for joins the
  // group of the Effect Controls (else the Project panel) until the workspace changes.
  show(id) {
    let g = this.groupOf(id);
    if (!g && this.closed.has(id)) {
      // a closed panel goes back to its own place
      this.closed.delete(id);
      this.save({ closed: [...this.closed] });
      const near = this.extra.find((x) => x.id === id)?.near;
      g = this.groups.find((x) => x.node.tabs.includes(id) || (near && x.node.tabs.includes(near)));
      if (g && this.panel(id)) {
        const order = g.node.tabs;
        g.tabs.push(id);
        g.tabs.sort((a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b)));
        g.body.append(this.panel(id));
      }
    }
    if (!g) {
      g = this.groupOf("ec") || this.groupOf("project") || this.groups.find((x) => !x.rail);
      if (!g || !this.panel(id)) return;
      g.tabs.push(id);
      g.body.append(this.panel(id));
    }
    if (g.active !== id) {
      g.active = id;
      this.actives[g.path] = id;
      this.save({ actives: this.actives });
    }
    this.renderTabs(g);
    for (const fn of this.listeners) fn(id, true);
    window.dispatchEvent(new Event("resize"));
  }

  // A plugin's panel: a tab in the group of `near` (the Project panel).
  addPanel(id, title, el, near = "project") {
    el.classList.add("panel-c");
    el.dataset.panel = id;
    this.store.append(el);
    this.extra.push({ id, title, near });
    const g = this.groupOf(near);
    if (g && !this.closed.has(id)) { g.tabs.push(id); g.body.append(el); this.renderTabs(g); }
  }
}
