// Cut, Copy, Paste, Duplicate, Delete and Select all work on what is selected in the panel in use, and
// only on that: clips on the timeline (titles too, also when picked on the monitor), files in the
// Project panel, an effect in Effect Controls, nodes on the Color and VFX pages. Each of these panels
// gives a handler {copy, cut, paste, duplicate, del(ripple), selectAll}; a handler returns false when
// it has nothing to do. Panels without a selection of their own pass the keys to the timeline.
export const clipboard = { kind: "", data: null };

export class EditCommands {
  constructor(layout) { this.layout = layout; this.handlers = new Map(); this.alias = { program: "timeline" }; }
  add(panelId, handler) { this.handlers.set(panelId, handler); }
  target() {
    const f = this.layout.focusedPanel;
    return this.handlers.get(this.alias[f] || f) || this.handlers.get("timeline");
  }
  // Runs a command; true when it did something.
  run(cmd, ...a) {
    let h = this.target();
    if (!h?.[cmd]) h = this.handlers.get("timeline");     // e.g. Select all in Effect Controls
    if (!h?.[cmd]) return false;
    return h[cmd](...a) !== false;
  }
  has(cmd) { const h = this.target(); return !!(h?.[cmd] && (!h.can || h.can(cmd))); }
}
