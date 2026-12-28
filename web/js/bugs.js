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

// ---------- pictures for a report ----------
// The same limits as on the server (server/bugs.js).
const MAX_PICS = 3, MAX_MB = 5, MAX_BYTES = MAX_MB * 1024 * 1024;
const PIC_TYPES = ["image/png", "image/jpeg", "image/webp"];
// A sentence that may mix Uyghur or Arabic with English words (file names, GitHub, Ctrl+V): read from the
// right as a whole, though it stands on the left like everything else.
const tx = (key, vars) => h("bdi", { class: "tx" }, t(key, vars));
const sizeText = (n) => (n < 104858 ? Math.max(1, Math.round(n / 1024)) + " KB" : mb(n) + " MB");
const mb = (n) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
const dataUrl = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
async function redraw(blob, type, q, most = Infinity) {
  const im = await createImageBitmap(blob), k = Math.min(1, most / Math.max(im.width, im.height));
  const c = h("canvas", { width: Math.round(im.width * k), height: Math.round(im.height * k) });
  c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
  im.close();
  return new Promise((ok) => c.toBlob(ok, type, q));
}

// The Screenshots part of the window: choose files, paste (Ctrl+V) or drop them. list: [{blob, name, url}]
function pictureBox(m) {
  const list = [], row = h("div", { class: "bug-shots" });
  const pick = h("input", { type: "file", accept: PIC_TYPES.join(), multiple: true, hidden: true });
  const say = h("div", { class: "bug-shot-msg", role: "alert" });
  const add = h("button", { class: "bug-shot-add", type: "button", onclick: () => pick.click() }, "＋ " + t("bugShotAdd"));
  const draw = () => {
    row.replaceChildren(...list.map((x) => h("div", { class: "bug-shot", title: x.name },
      h("img", { src: x.url, alt: x.name }), h("span", {}, sizeText(x.blob.size)),
      h("button", { class: "bug-shot-x", type: "button", title: t("remove"), onclick: () => { URL.revokeObjectURL(x.url); list.splice(list.indexOf(x), 1); say.textContent = ""; draw(); } }, "✕"))), add);
    add.hidden = list.length >= MAX_PICS;
  };
  // pasted: a picture from the clipboard has no file the user could make smaller, so that is done here
  const take = async (files, pasted = false) => {
    say.textContent = "";
    for (let f of files) {
      if (!PIC_TYPES.includes(f.type)) { say.replaceChildren(tx("bugShotType")); continue; }
      if (list.length >= MAX_PICS) { say.replaceChildren(tx("bugShotMany", { n: MAX_PICS })); break; }
      const name = f.name || "screenshot.png";
      if (f.size > MAX_BYTES && pasted) {
        for (const [most, q] of [[Infinity, 0.9], [2560, 0.85], [1920, 0.8]]) { const s = await redraw(f, "image/jpeg", q, most).catch(() => null); if (s) f = s; if (f.size <= MAX_BYTES) break; }
        if (f.size <= MAX_BYTES) say.replaceChildren(tx("bugShotSmaller", { mb: MAX_MB }));
      }
      if (f.size > MAX_BYTES) { say.replaceChildren(tx("bugShotBig", { name, size: mb(f.size), mb: MAX_MB })); continue; }
      const url = URL.createObjectURL(f);
      if (!(await createImageBitmap(f).then((i) => { i.close(); return true; }, () => false))) { URL.revokeObjectURL(url); say.replaceChildren(tx("bugShotType")); continue; }
      list.push({ blob: f, name, url });
    }
    draw();
  };
  pick.onchange = () => { take([...pick.files]); pick.value = ""; };
  const onPaste = (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (files.length) { e.preventDefault(); take(files, true); }
  };
  const box = h("div", { class: "field bug-shot-box" }, h("span", {}, t("bugShots")), row, say,
    h("div", { class: "hint small" }, tx("bugShotHint", { n: MAX_PICS, mb: MAX_MB })), h("div", { class: "hint small bug-public" }, "⚠ ", tx("bugShotPublic")), pick);
  const files = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  const over = (e) => { if (files(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; box.classList.add("drop-on"); } };
  const leave = (e) => { if (!m.body.contains(e.relatedTarget)) box.classList.remove("drop-on"); };
  const drop = (e) => { if (files(e)) { e.preventDefault(); box.classList.remove("drop-on"); take([...e.dataTransfer.files]); } };
  document.addEventListener("paste", onPaste);
  m.body.addEventListener("dragover", over); m.body.addEventListener("dragleave", leave); m.body.addEventListener("drop", drop);
  m.done.finally(() => { document.removeEventListener("paste", onPaste); for (const x of list) URL.revokeObjectURL(x.url); });
  draw();
  return { box, list };
}

// After Send, when GitHub's page has to finish the job: what to do there, and the pictures to paste.
async function finishOnGitHub(m, r, pics) {
  const copyPic = async (x) => { await navigator.clipboard.write([new ClipboardItem({ "image/png": x.blob.type === "image/png" ? x.blob : redraw(x.blob, "image/png") })]); };
  const openPage = () => post(`/api/bugs/${r.id}/open`).catch((e) => toast(e.message, "error"));
  const copyBtn = (label, fn) => { const b = h("button", { class: "small", type: "button" }, label); b.onclick = async () => { try { await fn(); b.textContent = "✓ " + t("copied"); setTimeout(() => { b.textContent = label; }, 1600); } catch (e) { toast(e.message, "error"); } }; return b; };
  let copied = false;
  if (pics.length) copied = await copyPic(pics[0]).then(() => true, () => false);        // before the browser comes to the front
  const urls = pics.map((x) => URL.createObjectURL(x.blob));
  m.done.finally(() => urls.forEach((u) => URL.revokeObjectURL(u)));
  m.body.replaceChildren(...[
    h("h3", { class: "bug-finish" }, tx("bugFinish")),
    h("ol", { class: "bug-steps" }, h("li", {}, tx("bugStepOpen")),
      pics.length ? h("li", {}, copied ? tx("bugStepPaste") : tx("bugStepCopy")) : null,
      pics.length > 1 ? h("li", {}, tx("bugStepMore")) : null,
      h("li", {}, tx("bugStepSend"))),
    pics.length ? h("div", { class: "bug-shots" }, ...pics.map((x, i) => h("div", { class: "bug-shot big" }, h("img", { src: urls[i], alt: x.name }), copyBtn(t("bugCopyPic"), () => copyPic(x))))) : null,
    r.short ? h("p", { class: "hint" }, tx("bugShortened"), " ", copyBtn(t("bugCopyText"), () => navigator.clipboard.writeText(r.body))) : null,
    h("div", { class: "row between" },
      h("button", { class: "link", onclick: () => post("/api/bugs/reveal").catch(() => {}) }, t("bugFolder")),
      h("div", { class: "row" }, h("button", { onclick: openPage }, tx("bugOpenAgain")), h("button", { class: "primary", onclick: () => m.close(r) }, t("close")))),
  ].filter(Boolean));
  openPage();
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
  const shots = pictureBox(m);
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
  const allPics = async (b) => [...shots.list, ...(b.image ? [{ name: "monitor.png", blob: await (await fetch(b.image)).blob() }] : [])];
  const go = async (send) => {
    if (!what.value.trim() && !title.value.trim() && !errs.length) { toast(t("bugEmpty"), "info"); what.focus(); return; }
    saveBtn.disabled = sendBtn.disabled = true;
    status.textContent = send ? t("bugSending") : "";
    try {
      const b = body(send);
      b.shots = await Promise.all(shots.list.map((x) => dataUrl(x.blob)));
      const r = await post("/api/bugs", b);
      if (!send) { toast(t("bugSaved"), "ok", 5000); m.close(r); return; }
      if (r.sent) { toast(t("bugSent"), "ok", 6000); m.close(r); return; }
      if (r.page) { await finishOnGitHub(m, r, await allPics(b)); return; }
      toast(t("bugSaved"), "ok", 5000);                       // (no repository to send it to)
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
    shots.box,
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
