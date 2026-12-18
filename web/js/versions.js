// File → Project versions: copies of the project the server keeps (every few minutes while it
// changes, and when the user saves one). A version can be brought back (Undo goes back again).
import { t, getLang } from "./i18n.js";
import { get, post, api } from "./api.js";
import { h, modal, toast, confirmBox, promptBox } from "./dialogs.js";

const fmtLen = (s) => { s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

export async function versionsDialog(store) {
  if (!store.project) return;
  await store.save();
  const pid = store.project.id;
  const m = modal(t("versions"), { wide: true });
  const list = h("div", { class: "ver-list" });
  const on = h("input", { type: "checkbox" });
  const every = h("input", { type: "number", min: 1, max: 120, step: 1, class: "num-sm" });
  const keep = h("input", { type: "number", min: 1, max: 200, step: 1, class: "num-sm" });
  const saveOpts = () => post("/api/settings", { autosave: { on: on.checked, minutes: +every.value, keep: +keep.value } }).catch((e) => toast(e.message, "error"));
  on.onchange = saveOpts; every.onchange = saveOpts; keep.onchange = saveOpts;
  const saveNow = h("button", { class: "primary" }, t("saveVersionNow"));
  saveNow.onclick = async () => {
    const label = await promptBox(t("versionName"), "");
    if (label === null) return;
    await store.save();
    await post(`/api/projects/${pid}/versions`, { label });
    toast(t("versionSaved"), "ok", 1500);
    load();
  };
  m.body.append(
    h("div", { class: "row ver-opts" }, h("label", { class: "row" }, on, h("span", {}, t("autoVersions"))),
      h("span", {}, t("everyMinutes")), every, h("span", {}, t("keepVersions")), keep, h("span", { class: "grow" }), saveNow),
    h("p", { class: "dim small" }, t("versionsHint")),
    list);

  async function load() {
    const r = await get(`/api/projects/${pid}/versions`);
    on.checked = r.autosave.on; every.value = r.autosave.minutes; keep.value = r.autosave.keep;
    if (!r.versions.length) { list.replaceChildren(h("p", { class: "dim" }, t("noVersions"))); return; }
    const fmt = new Intl.DateTimeFormat(getLang(), { dateStyle: "medium", timeStyle: "medium" });
    list.replaceChildren(h("table", { class: "ver-table" },
      h("tr", {}, h("th", {}, t("when")), h("th", {}, t("kind")), h("th", {}, t("clipsCount")), h("th", {}, t("length")), h("th", {})),
      ...r.versions.map((v) => h("tr", {},
        h("td", {}, fmt.format(new Date(v.at))),
        h("td", {}, v.auto ? t("versionAuto") : t("versionMine") + (v.label ? ` · ${v.label}` : "")),
        h("td", {}, String(v.clips)),
        h("td", { dir: "ltr" }, fmtLen(v.seconds)),
        h("td", { class: "ver-act" },
          h("button", { onclick: () => restore(v) }, t("restore")),
          h("button", { class: "icon-btn", title: t("delete"), onclick: () => remove(v) }, "✕"))))));
  }

  async function restore(v) {
    if (!(await confirmBox(t("restoreAsk"), t("restore")))) return;
    try {
      const j = await get(`/api/projects/${pid}/versions/${v.file}`);
      await store.save();
      await post(`/api/projects/${pid}/versions`, { label: t("beforeRestore") });
      const old = j.project;
      store.change((p) => {
        for (const k of Object.keys(p)) if (!["id", "rev", "media", "created", "app", "version"].includes(k)) delete p[k];
        for (const [k, val] of Object.entries(old)) if (!["id", "rev", "media", "created", "modified", "app", "version"].includes(k)) p[k] = val;
        p.media = { ...(old.media || {}), ...p.media };
      }, { label: t("restoreVersion") });
      store.select([]);
      m.close(true);
      toast(t("versionRestored"), "ok");
    } catch (e) { toast(e.message, "error"); }
  }

  async function remove(v) {
    if (!(await confirmBox(t("deleteVersionAsk"), t("delete")))) return;
    await api(`/api/projects/${pid}/versions/${v.file}`, { method: "DELETE" });
    load();
  }
  load().catch((e) => toast(e.message, "error"));
  return m.done;
}
