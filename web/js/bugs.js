// Bug Reporter: notices errors in the window (script errors, failed actions, failed jobs) and lets the
// user send a report with the app's details filled in. A red bug button on the top bar shows how many
// errors were caught; Help → Report a bug opens the same window.
import { t } from "./i18n.js";
import { h, modal, toast } from "./dialogs.js";
import { post } from "./api.js";
import { icon } from "./icons.js";

const errors = [];
let badge = null;
const listeners = new Set();

const clean = (s) => String(s ?? "").replace(/https?:\/\/(127\.0\.0\.1|localhost|[\d.]+):\d+/g, "").slice(0, 600);
export function noteError(kind, msg) {
  if (!msg) return;
  const line = `${new Date().toTimeString().slice(0, 8)} ${kind}: ${clean(msg)}`;
  if (errors.length && errors[errors.length - 1].endsWith(clean(msg))) return;   // the same error again
  errors.push(line);
  if (errors.length > 60) errors.shift();
  for (const fn of listeners) fn();
}
export const caughtErrors = () => errors.slice();

window.addEventListener("error", (e) => {
  if (!e.message || /ResizeObserver loop/.test(e.message)) return;
  noteError("error", `${e.message}${e.filename ? ` (${clean(e.filename)}:${e.lineno})` : ""}`);
});
window.addEventListener("unhandledrejection", (e) => {
  const r = e.reason;
  if (r?.cancelled) return;
  noteError("promise", r?.stack?.split("\n").slice(0, 3).join(" | ") || r?.message || String(r));
});

window.addEventListener("etm-error", (e) => noteError("message", e.detail));

// The top-bar button (hidden until something goes wrong).
export function initBugButton(btn, openReport) {
  badge = btn;
  const show = () => {
    btn.hidden = !errors.length;
    btn.querySelector(".bug-count").textContent = errors.length > 9 ? "9+" : String(errors.length);
    btn.title = t("bugsCaught", { n: errors.length });
  };
  listeners.add(show);
  btn.onclick = openReport;
  show();
}

// The report window. app: {info, store, viewer, layout, jobs}.
export async function bugReport(app) {
  const m = modal(t("reportBug"), { wide: true });
  const title = h("input", { type: "text", maxlength: 120, placeholder: t("bugTitlePh") });
  const what = h("textarea", { rows: 4, placeholder: t("bugWhatPh") });
  const steps = h("textarea", { rows: 3, placeholder: t("bugStepsPh") });
  const p = app.store.project;
  const details = {
    "ET-MOTION": app.info.version,
    [t("bugSystem")]: `${app.info.system?.os || "?"} ${app.info.system?.arch || ""} · ${app.info.system?.cpus || "?"} CPU · ${app.info.system?.memGB || "?"} GB`,
    Node: app.info.system?.node || "?",
    FFmpeg: app.info.tools.ffmpeg ? "✓" : "✗",
    NVENC: app.info.tools.nvenc ? "✓" : "✗",
    [t("bugBrowser")]: (navigator.userAgent.match(/(Chrome|Edg|Firefox|Safari)\/[\d.]+/g) || []).join(" ") || navigator.userAgent.slice(0, 80),
    [t("bugScreen")]: `${screen.width}×${screen.height} @${devicePixelRatio} · ${innerWidth}×${innerHeight}`,
    [t("language")]: document.documentElement.lang,
    [t("workspace")]: app.layout.ws,
  };
  if (p) {
    const clips = p.tracks.reduce((s, tr) => s + tr.clips.length, 0);
    details[t("bugProject")] = `${p.settings.width}×${p.settings.height} ${p.settings.fps} fps · ${p.tracks.length} ${t("bugTracks")} · ${clips} ${t("bugClips")} · ${Object.keys(p.media).length} ${t("bugFiles")}`;
  }
  const jobs = [...(app.jobs?.items?.values() || [])].map((j) => `${j.label}: ${j.status}`).join(", ");
  if (jobs) details[t("bugJobs")] = jobs;

  const errs = caughtErrors();
  const addDetails = h("input", { type: "checkbox", checked: true });
  const addErrors = h("input", { type: "checkbox", checked: errs.length > 0, disabled: !errs.length });
  const addLog = h("input", { type: "checkbox", checked: true });
  const addPic = h("input", { type: "checkbox", checked: false });
  const preview = h("pre", { class: "bug-preview", dir: "ltr" });
  const showPreview = () => {
    const parts = [];
    if (addDetails.checked) parts.push(Object.entries(details).map(([k, v]) => `${k}: ${v}`).join("\n"));
    if (addErrors.checked && errs.length) parts.push(errs.join("\n"));
    preview.textContent = parts.join("\n\n") || "—";
  };
  for (const c of [addDetails, addErrors, addLog, addPic]) c.onchange = showPreview;
  showPreview();
  const check = (box, label) => h("label", { class: "check" }, box, h("span", {}, label));
  const status = h("div", { class: "hint small" });
  const saveBtn = h("button", {}, t("bugSave"));
  const sendBtn = h("button", { class: "primary" }, h("span", { html: icon("send", 14) }), " " + t("bugSend"));
  const body = (send) => ({
    send, title: title.value.trim() || (errs.length ? errs[errs.length - 1].replace(/^\S+ /, "").slice(0, 90) : t("reportBug")),
    what: what.value, steps: steps.value,
    details: addDetails.checked ? details : {},
    errors: addErrors.checked ? errs : [],
    serverLog: addLog.checked,
    image: addPic.checked ? app.viewer.snapshot() : null,
  });
  const go = async (send) => {
    if (!what.value.trim() && !title.value.trim() && !errs.length) { toast(t("bugEmpty"), "info"); what.focus(); return; }
    saveBtn.disabled = sendBtn.disabled = true;
    status.textContent = send ? t("bugSending") : "";
    try {
      const r = await post("/api/bugs", body(send));
      if (!send) { toast(t("bugSaved"), "ok", 5000); m.close(r); return; }
      if (r.sent) { toast(t("bugSent"), "ok", 6000); m.close(r); return; }
      // no GitHub command line: open GitHub's page with the title, and copy the text to paste
      try { await navigator.clipboard.writeText(r.body); } catch { /* not allowed */ }
      if (r.newIssueUrl) window.open(r.newIssueUrl, "_blank");
      toast(t("bugPaste"), "info", 12000);
      m.close(r);
    } catch (e) { status.textContent = e.message; saveBtn.disabled = sendBtn.disabled = false; }
  };
  saveBtn.onclick = () => go(false);
  sendBtn.onclick = () => go(true);
  m.body.append(
    h("p", { class: "hint" }, t("bugIntro")),
    h("label", { class: "field" }, h("span", {}, t("bugTitle")), title),
    h("label", { class: "field" }, h("span", {}, t("bugWhat")), what),
    h("label", { class: "field" }, h("span", {}, t("bugSteps")), steps),
    h("div", { class: "bug-checks" },
      check(addDetails, t("bugAddDetails")),
      check(addErrors, t("bugAddErrors", { n: errs.length })),
      check(addLog, t("bugAddLog")),
      check(addPic, t("bugAddPic"))),
    h("details", { class: "bug-details" }, h("summary", {}, t("bugWhatSent")), preview),
    h("div", { class: "row between" },
      h("button", { class: "link", onclick: () => post("/api/bugs/reveal").catch(() => {}) }, t("bugFolder")),
      h("div", { class: "row" }, status, saveBtn, sendBtn)));
  setTimeout(() => (errs.length ? what : title).focus(), 30);
  return m.done;
}
