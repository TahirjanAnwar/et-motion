// Panels that show the project are drawn again when it changes. Drawing all of them for every step of a
// drag made editing lag, so:
//   - a panel that is not on screen only remembers that it is out of date and draws when it shows again;
//   - while something is dragged (store.change with undo: false) a panel draws at most every 100 ms,
//     and once more after the last step.
const STEP = 100;
const panels = new Set();
const onScreen = (el) => el.isConnected && el.offsetParent !== null;

// el: the panel's element; render: draws it; busy: true while the panel itself is being dragged in (it
// draws itself at the end). Gives ask(): draw now, or later when it is hidden.
export function lazyPanel(store, el, render, { busy = () => false, change = true } = {}) {
  const p = { el, dirty: false, shown: null, last: 0, timer: 0 };
  p.run = () => {
    clearTimeout(p.timer); p.timer = 0;
    if (busy()) return;
    p.dirty = false; p.last = performance.now();
    render();
  };
  p.ask = (live = false) => {
    if (busy()) return;
    if (p.shown === null) p.shown = onScreen(el);
    if (!p.shown) { p.dirty = true; return; }
    const wait = live ? STEP - (performance.now() - p.last) : 0;
    if (wait > 0) { p.timer ||= setTimeout(p.run, wait); return; }
    p.run();
  };
  // shown or hidden (its tab, its page, its group): known without asking the browser to lay out the page
  new ResizeObserver((es) => {
    const r = es[es.length - 1].contentRect;
    p.shown = r.width > 0 || r.height > 0;
    if (p.shown && p.dirty) p.run();
  }).observe(el);
  panels.add(p);
  if (change) store.on("change", (ev) => p.ask(!!ev?.live));
  return p.ask;
}

// Draws the out-of-date panels that are on screen now (a tab was opened, the page changed).
export function flushPanels() {
  for (const p of panels) if (p.dirty || p.shown === false) { p.shown = onScreen(p.el); if (p.shown && p.dirty) p.run(); }
}
