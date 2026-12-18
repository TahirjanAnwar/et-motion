// Window layout like FilmCraft's dock: each workspace is a tree of splits with tab groups at the leaves.
// Panels are kept DOM nodes (in #panels while not shown) moved into the groups of the current workspace.
// Dividers drag (sizes saved per workspace), the active tab is underlined with its ≡ menu, the panel in
// use has a blue outline, ` maximizes it, and the status bar shows hints.
// Every tab can be dragged: onto another tab bar (it joins that group), into the middle of a panel, or to
// one of its edges (the panel is split in two). The changed tree is kept per workspace, and the layout
// can be saved as a workspace of your own (Window menu), to load, rename, update or delete later.
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { contextMenu, promptBox, confirmBox } from "./dialogs.js";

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
  // like the big editors' export screen: settings at the left, the picture, and under it what comes out
  export: () => H(0.34, T(["rsettings"]), V(0.72, T(["program"]), T(["rsummary"]))),
};
export const PAGE_IDS = ["edit", "color", "sound", "vfx", "export"];

// The tab names (i18n keys).
const TITLES = {
  source: "source", ec: "effectControls", mixer: "audioMixer", scopes: "scopes", program: "program", project: "project", info: "info",
  markers: "markers", history: "history", effects: "effects", color: "lumetri", properties: "properties", graphics: "essentialGraphics",
  text: "textPanel", sound: "essentialSound", timeline: "timeline", tools: "tools", meters: "meters", tracker: "tracker",
  gallery: "gallery", cnodes: "nodes", cstrip: "clipsStrip", ctools: "colorTools", console: "soundConsole", trackfx: "trackFx",
  vfxnodes: "nodes", vfxinspector: "inspector", rsettings: "exportSettings", rqueue: "renderQueue", rsummary: "exportSummary",
};
const RAILS = new Set(["tools", "meters"]);   // groups drawn without tabs, only a grip
const RAIL_W = { tools: TOOLS_W, meters: METERS_W };
const CUSTOM_KEY = "etm-ws-custom";            // [{id, name}] of the user's own workspaces
const DEF_KEY = "etm-wsdef-";                  // + id: {tree, closed} as the user saved it
const clone = (x) => JSON.parse(JSON.stringify(x));
const goodTree = (n) => !!n && (Array.isArray(n.tabs) || ((n.dir === "row" || n.dir === "col") && goodTree(n.a) && goodTree(n.b)));
const treeTabs = (n, out = new Set()) => { if (n.tabs) n.tabs.forEach((x) => out.add(x)); else { treeTabs(n.a, out); treeTabs(n.b, out); } return out; };

export class Layout {
  constructor() {
    try { this.custom = JSON.parse(localStorage.getItem(CUSTOM_KEY) || "[]").filter((x) => x && x.id && x.name); } catch { this.custom = []; }
    this.ws = this.isWs(localStorage.getItem("etm-ws")) ? localStorage.getItem("etm-ws") : "editing";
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
      // a title, or a data-hint (shown only here, not as a tooltip: the tabs)
      const el = e.target.closest("[title], [data-hint]");
      hint.textContent = el && (el.title || el.dataset.hint) ? el.title || el.dataset.hint : this.baseHint;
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
  // (the Export page got a new layout in 0.14.2: a new key, so an older saved one does not stay)
  key() { return this.page === "edit" ? "etm-dock-" + this.ws : "etm-dock-page-" + this.page + (this.page === "export" ? "-2" : ""); }
  saved() { try { return JSON.parse(localStorage.getItem(this.key()) || "{}"); } catch { return {}; } }
  save(patch) { localStorage.setItem(this.key(), JSON.stringify({ ...this.saved(), ...patch })); }
  onPage(fn) { this.pageListeners.add(fn); }

  // ---------- the user's own workspaces ----------
  isWs(id) { return !!id && (!!WORKSPACES[id] || this.custom.some((x) => x.id === id)); }
  isCustom(id = this.ws) { return this.custom.some((x) => x.id === id); }
  wsName(id = this.ws) { return this.custom.find((x) => x.id === id)?.name || t("ws_" + id); }
  saveCustomList() { localStorage.setItem(CUSTOM_KEY, JSON.stringify(this.custom)); }
  // The tree and closed panels a workspace starts from (before the changes kept for it).
  def() {
    if (this.page !== "edit") return { tree: PAGES[this.page]() };
    if (WORKSPACES[this.ws]) return { tree: WORKSPACES[this.ws]() };
    try { const d = JSON.parse(localStorage.getItem(DEF_KEY + this.ws) || "null"); if (d && goodTree(d.tree)) return d; } catch { /* broken: the default */ }
    return { tree: WORKSPACES.editing() };
  }
  // The layout as it is now, sizes and front tabs inside the tree.
  snapshot() { this.bake(); return { tree: clone(this.tree), closed: [...this.closed] }; }
  async saveAs() {
    const name = await promptBox(t("wsSaveAs"), t("wsMine") + " " + (this.custom.length + 1));
    if (!name) return;
    const id = "u" + Math.random().toString(16).slice(2, 10);
    localStorage.setItem(DEF_KEY + id, JSON.stringify(this.snapshot()));
    this.custom.push({ id, name });
    this.saveCustomList();
    this.apply(id);
    this.onWs?.();
  }
  // Keeps the changes made to one of your workspaces as its saved layout (Reset comes back to it).
  saveChanges() {
    if (!this.isCustom()) return;
    localStorage.setItem(DEF_KEY + this.ws, JSON.stringify(this.snapshot()));
    localStorage.removeItem(this.key());
    this.build_();
  }
  async renameWs(id = this.ws) {
    const w = this.custom.find((x) => x.id === id);
    if (!w) return;
    const name = await promptBox(t("wsRename"), w.name);
    if (!name) return;
    w.name = name;
    this.saveCustomList();
    this.onWs?.();
  }
  async deleteWs(id = this.ws) {
    const w = this.custom.find((x) => x.id === id);
    if (!w || !(await confirmBox(t("wsDeleteAsk", { name: w.name }), t("wsDelete")))) return;
    this.custom = this.custom.filter((x) => x.id !== id);
    this.saveCustomList();
    localStorage.removeItem(DEF_KEY + id);
    localStorage.removeItem("etm-dock-" + id);
    if (this.ws === id) this.apply("editing");
    this.onWs?.();
  }
  // Menu items for the workspaces (the Window menu and the workspace switch).
  wsItems(indent = "", setWs) {
    const pick = (k) => (setWs ? setWs(k) : this.apply(k));
    return [
      ...Object.keys(WORKSPACES).map((k, i) => ({ label: indent + t("ws_" + k), checked: k === this.ws, hint: indent ? undefined : `Alt+Shift+${i + 1}`, onClick: () => pick(k) })),
      ...this.custom.map((x) => ({ label: indent + x.name, checked: x.id === this.ws, onClick: () => pick(x.id) })),
      { sep: true },
      { label: indent + t("wsSaveAs"), disabled: this.page !== "edit", onClick: () => this.saveAs() },
      ...(this.isCustom() ? [
        { label: indent + t("wsSaveChanges"), disabled: this.page !== "edit", onClick: () => this.saveChanges() },
        { label: indent + t("wsRename"), onClick: () => this.renameWs() },
        { label: indent + t("wsDelete"), onClick: () => this.deleteWs() },
      ] : []),
      { label: indent + t("resetWorkspace"), onClick: () => this.resetWorkspace() },
    ];
  }

  // A workspace of the Edit page (choosing one goes to the Edit page).
  apply(name, save = true) {
    this.ws = this.isWs(name) ? name : "editing";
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
    const st = this.saved(), def = this.def();
    this.sizes = st.sizes || {};
    this.actives = st.actives || {};
    this.closed = new Set(st.closed || def.closed || []);   // panels closed with their tab's ✕ (Window menu brings them back)
    // park every panel, then build the tree (the one changed by dragging tabs, else the workspace's own)
    for (const el of this.root.querySelectorAll(".panel-c")) this.store.append(el);
    this.root.replaceChildren();
    this.groups = [];
    this.focused = null;
    this.tree = goodTree(st.tree) ? st.tree : clone(def.tree);
    // a group whose panels were all closed (kept by older versions) goes away
    const empty = (n) => (n.tabs ? (n.tabs.length && n.tabs.every((x) => this.closed.has(x)) && !this.extra.some((e) => n.tabs.includes(e.near) && !this.closed.has(e.id)) ? n : null) : empty(n.a) || empty(n.b));
    let pruned = false;
    for (let e; !this.tree.tabs && (e = empty(this.tree)); ) { this.prune(e); pruned = true; }
    if (pruned) { this.sizes = {}; this.actives = {}; this.save({ tree: this.tree, sizes: {}, actives: {} }); }
    this.placed = treeTabs(this.tree);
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
    for (const x of this.extra) if (node.tabs.includes(x.near) && !this.placed.has(x.id) && !tabs.includes(x.id) && !this.closed.has(x.id)) tabs.push(x.id);
    const rail = tabs.length === 1 && RAILS.has(tabs[0]);
    const el = document.createElement("section");
    el.className = "pane" + (rail ? " rail" : "");
    el.dataset.panels = tabs.join(" ");
    const nav = document.createElement("nav");
    nav.className = "pane-tabs";
    // tabs that don't fit: the mouse wheel slides them sideways
    nav.addEventListener("wheel", (e) => {
      if (nav.scrollWidth <= nav.clientWidth + 1) return;
      e.preventDefault();
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const rtl = getComputedStyle(nav).direction === "rtl";
      nav.scrollLeft += (rtl ? -1 : 1) * (e.deltaMode === 1 ? d * 30 : d);
    }, { passive: false });
    const body = document.createElement("div");
    body.className = "pane-body";
    el.append(nav, body);
    const want = this.actives[path] ?? node.tabs[node.active || 0];
    const g = { el, nav, body, node, path, tabs, rail, active: tabs.includes(want) ? want : tabs[0] };
    for (const id of tabs) { const p = this.panel(id); if (p) body.append(p); }
    this.groups.push(g);
    return el;
  }

  panel(id) { return document.querySelector(`.panel-c[data-panel="${id}"]`); }
  // Draws the tabs of the group that holds panel id again.
  refreshTabs(id) { const g = this.groupOf(id); if (g) this.renderTabs(g); }
  // The panels of the open page (Color, Sound, VFX, Export: Render Settings, Render Queue …), for the
  // Window menu, so a panel closed with its ✕ can be brought back.
  pagePanels() { return this.page === "edit" ? [] : [...treeTabs(PAGES[this.page]())].filter((id) => !RAILS.has(id)); }

  title(id) { const x = this.extra.find((e) => e.id === id); return x ? x.title : t(TITLES[id] || id); }

  renderTabs(g) {
    g.nav.replaceChildren();
    if (g.rail) {
      const grip = Object.assign(document.createElement("span"), { className: "grip", textContent: "⋯" });
      grip.dataset.hint = t("dragTabHint");
      grip.addEventListener("pointerdown", (e) => this.tabDrag(e, g, g.tabs[0]));
      g.nav.append(grip);
    } else {
      for (const id of g.tabs) {
        const b = document.createElement("button");
        b.dataset.tab = id;
        b.dataset.hint = t("dragTabHint");
        b.addEventListener("pointerdown", (e) => this.tabDrag(e, g, id));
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
    // the front tab is always in sight
    const on = g.nav.querySelector("button.on");
    if (on && g.nav.scrollWidth > g.nav.clientWidth) {
      const n = g.nav.getBoundingClientRect(), b = on.getBoundingClientRect();
      if (b.left < n.left) g.nav.scrollLeft -= n.left - b.left + 8;
      else if (b.right > n.right) g.nav.scrollLeft += b.right - n.right + 8;
    }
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
    // the group's last panel: the group goes away (like the big editors), its neighbours take the room;
    // the Window menu brings the panel back
    if (!g.tabs.length && g.node && this.tree !== g.node && !g.node.tabs.some((x) => !this.closed.has(x))) {
      this.prune(g.node);
      this.save({ tree: this.tree, sizes: {}, actives: {}, closed: [...this.closed] });
      this.build_();
      window.dispatchEvent(new Event("resize"));
      return;
    }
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

  // A plugin's panel: a tab in the group of `near` (the Project panel), or where it was dragged to.
  addPanel(id, title, el, near = "project") {
    el.classList.add("panel-c");
    el.dataset.panel = id;
    this.store.append(el);
    this.extra.push({ id, title, near });
    if (this.closed.has(id)) return;
    const g = this.groupOf(id) || this.groupOf(near);
    if (!g) return;
    if (!g.tabs.includes(id)) g.tabs.push(id);
    g.body.append(el);
    this.renderTabs(g);
  }

  // ---------- moving panels by dragging their tabs ----------
  // Puts the sizes and front tabs into the tree itself (they are kept by place, which a move changes).
  bake() {
    const walk = (n, path) => {
      if (n.tabs) return;
      if (this.sizes[path] !== undefined) n.size = this.sizes[path];
      walk(n.a, path + "a"); walk(n.b, path + "b");
    };
    walk(this.tree, "r");
    for (const g of this.groups) { const i = g.node.tabs.indexOf(g.active); if (i >= 0) g.node.active = i; }
    this.sizes = {}; this.actives = {};
  }

  tabDrag(e, g, id) {
    if (e.button !== 0 || !id || e.target.closest(".tab-close, .tab-menu")) return;
    const x0 = e.clientX, y0 = e.clientY;
    let on = false, zone = null, ghost = null;
    const box = Object.assign(document.createElement("div"), { className: "dock-drop" });
    const mv = (ev) => {
      if (!on) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) return;
        on = true;
        ghost = Object.assign(document.createElement("div"), { className: "dock-ghost", textContent: this.title(id) });
        document.body.append(box, ghost);
        document.body.classList.add("dock-dragging");
      }
      ghost.style.left = ev.clientX + 14 + "px"; ghost.style.top = ev.clientY + 10 + "px";
      zone = this.dropZone(ev.clientX, ev.clientY, g, id);
      box.style.display = zone ? "block" : "none";
      if (zone) Object.assign(box.style, { left: zone.r.left + "px", top: zone.r.top + "px", width: zone.r.width + "px", height: zone.r.height + "px" });
    };
    const end = (drop) => {
      window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); window.removeEventListener("keydown", key, true);
      box.remove(); ghost?.remove(); document.body.classList.remove("dock-dragging");
      if (on && drop && zone) this.moveTab(id, g, zone);
    };
    const up = () => end(true);
    const key = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); end(false); } };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up); window.addEventListener("keydown", key, true);
  }

  // Where a dragged tab would go: {g, where: "tabs" | "center" | "left" | "right" | "top" | "bottom", before, r}
  dropZone(x, y, src, id) {
    const pane = document.elementFromPoint(x, y)?.closest(".pane");
    const g = pane && this.groups.find((q) => q.el === pane);
    if (!g || pane.classList.contains("maxed")) return null;
    const alone = src === g && src.tabs.length <= 1;
    const nr = g.nav.getBoundingClientRect();
    if (!g.rail && y <= nr.bottom) {
      if (alone) return null;
      const btn = [...g.nav.querySelectorAll("button[data-tab]")].find((b) => { const r = b.getBoundingClientRect(); return x < r.left + r.width / 2; });
      const before = btn?.dataset.tab || null;
      if (before === id) return null;
      return { g, where: "tabs", before, r: btn ? { left: btn.getBoundingClientRect().left - 2, top: nr.top, width: 4, height: nr.height } : nr };
    }
    const r = pane.getBoundingClientRect();
    const fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
    const d = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
    const side = Object.keys(d).reduce((a, b) => (d[b] < d[a] ? b : a));
    if (d[side] > 0.28) {
      if (src === g) return null;
      return { g, where: "center", r };
    }
    if (alone) return null;
    const half = { left: { left: r.left, top: r.top, width: r.width / 2, height: r.height }, right: { left: r.left + r.width / 2, top: r.top, width: r.width / 2, height: r.height },
      top: { left: r.left, top: r.top, width: r.width, height: r.height / 2 }, bottom: { left: r.left, top: r.top + r.height / 2, width: r.width, height: r.height / 2 } }[side];
    return { g, where: side, r: half };
  }

  moveTab(id, src, zone) {
    this.bake();
    const sn = src.node, tn = zone.g.node;
    const i0 = sn.tabs.indexOf(id);
    if (i0 >= 0) sn.tabs.splice(i0, 1);
    if (zone.where === "tabs" || zone.where === "center") {
      const i = zone.before ? tn.tabs.indexOf(zone.before) : -1;
      if (i >= 0) tn.tabs.splice(i, 0, id); else tn.tabs.push(id);
      tn.active = tn.tabs.indexOf(id);
    } else {
      // the target group becomes a split: the moved panel on the side it was dropped, the group on the other
      const row = zone.where === "left" || zone.where === "right";
      const rtl = getComputedStyle(this.root).direction === "rtl";
      const first = zone.where === "top" || (zone.where === "left") !== rtl;
      const leaf = { tabs: [id], active: 0 };
      const old = { ...tn };
      for (const k of Object.keys(tn)) delete tn[k];
      const w = RAIL_W[id];
      const size = w && row ? (first ? { first: w } : { second: w }) : 0.5;
      Object.assign(tn, { dir: row ? "row" : "col", size, a: first ? leaf : old, b: first ? old : leaf });
    }
    // a group left with no open panel goes away: the split that held it becomes its other side
    if (sn !== tn && !sn.tabs.some((x) => !this.closed.has(x))) this.prune(sn);
    this.closed.delete(id);
    this.save({ tree: this.tree, sizes: {}, actives: {}, closed: [...this.closed] });
    this.build_();
  }

  prune(node) {
    const find = (n) => (n.tabs ? null : n.a === node || n.b === node ? n : find(n.a) || find(n.b));
    const parent = find(this.tree);
    if (!parent) return;
    const other = parent.a === node ? parent.b : parent.a;
    for (const k of Object.keys(parent)) delete parent[k];
    Object.assign(parent, other);
  }
}
