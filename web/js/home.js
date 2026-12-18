// Home: a window over the editor, like the start screen of the big editors. Three parts:
//   Home         new project and the recent projects, each with how far its plan is
//   Inspiration  a board of your ideas: notes, links to videos you like, pictures and colour palettes,
//                and a few ideas to try; any of them can go into a project's plan
//   Plan         a to-do list for each project (with the steps of a wedding film to start from), so you
//                can follow how far each project is
// The plans and ideas are kept by the server in home.json (pictures are copied into "inspiration").
import { h, toast, confirmBox, promptBox, browse } from "./dialogs.js";
import { get, post, api } from "./api.js";
import { t, getLang } from "./i18n.js";
import { icon } from "./icons.js";

const STEPS = ["import", "sync", "select", "rough", "music", "color", "sound", "titles", "effects", "review", "export", "deliver"];
const IDEAS = ["firstLook", "details", "slowWalk", "vows", "sunset", "bigEnd"];
const newId = () => Math.random().toString(16).slice(2, 10);

let el = null;            // the window, while it is open
let o = null;             // {openProject, current, local, mustPick}
let data = { plans: {}, ideas: [] };
let projects = [];
let section = "home";
let planFor = null;       // the project whose plan is shown
let query = "";
let saveTimer = 0;

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api("/api/home", { method: "PUT", body: data }).catch((e) => toast(e.message, "error")), 250);
}
const planOf = (id) => (data.plans[id] ||= []);
const progressOf = (id) => { const p = data.plans[id] || []; return { done: p.filter((x) => x.done).length, n: p.length }; };
const nameOf = (id) => projects.find((p) => p.id === id)?.name || "";

function bar({ done, n }, big = false) {
  const pct = n ? Math.round((done / n) * 100) : 0;
  return h("div", { class: "home-bar" + (big ? " big" : "") },
    h("div", { class: "home-bar-track" }, h("div", { class: "home-bar-fill" + (n && done === n ? " full" : ""), style: { width: pct + "%" } })),
    h("span", { class: "dim small" }, n ? t("planProgress", { done, n }) : "—"));
}

// Opens Home (or brings it to `to`). mustPick: there is no project open yet, so a project has to be picked.
export async function openHome(opts, to = "home") {
  o = opts;
  section = to;
  try { data = await get("/api/home"); } catch { data = { plans: {}, ideas: [] }; }
  data.plans ||= {}; data.ideas ||= [];
  projects = await get("/api/projects").catch(() => []);
  planFor = o.current?.() || planFor || projects[0]?.id || null;
  if (!el) {
    el = h("div", { class: "home", id: "home" });
    document.body.append(el);
    document.addEventListener("keydown", onKey, true);
  }
  render();
}

function onKey(e) {
  if (e.key === "Escape" && el && !document.querySelector(".modal-back") && !o.mustPick && o.current?.()) { e.stopPropagation(); closeHome(); }
}

export function closeHome() {
  if (!el) return;
  el.remove(); el = null;
  document.removeEventListener("keydown", onKey, true);
}

async function openProject(id) {
  await o.openProject(id);
  o.mustPick = false;
  closeHome();
}

async function newProject() {
  const name = await promptBox(t("newProject"), t("untitled"), t("create"));
  if (!name) return;
  const p = await post("/api/projects", { name });
  await openProject(p.id);
}

function render() {
  if (!el) return;
  const nav = (id, ico, label) => h("button", { class: "home-nav" + (section === id ? " on" : ""), onclick: () => { section = id; render(); } },
    h("span", { html: icon(ico, 16) }), h("span", {}, label));
  const canBack = !o.mustPick && !!o.current?.();
  const side = h("aside", { class: "home-side" },
    h("div", { class: "home-brand" }, h("img", { src: "/img/icon.png", alt: "" }), h("b", {}, "ET-MOTION")),
    h("button", { class: "primary home-new", onclick: newProject }, "＋ " + t("newProject")),
    nav("home", "home", t("home")), nav("inspiration", "spark", t("inspiration")), nav("plan", "list", t("plan")),
    h("div", { class: "grow" }),
    canBack ? h("button", { class: "home-back", onclick: closeHome }, "◂ " + t("backToEditing")) : null);
  const main = h("main", { class: "home-main" });
  if (section === "inspiration") renderInspiration(main);
  else if (section === "plan") renderPlan(main);
  else renderHome(main);
  el.replaceChildren(side, main);
}

// ---------- Home: the recent projects ----------
function renderHome(main) {
  const search = h("input", { type: "search", placeholder: t("search"), value: query });
  search.oninput = () => { query = search.value; fill(); };
  const body = h("tbody");
  const fill = () => {
    const q = query.toLowerCase();
    const list = projects.filter((p) => !q || p.name.toLowerCase().includes(q));
    body.replaceChildren(...list.map((p) => {
      const tr = h("tr", { class: p.id === o.current?.() ? "on" : "" },
        h("td", {}, h("div", { class: "home-pname" }, h("span", { html: icon("film", 15) }), h("b", { dir: "auto" }, p.name))),
        h("td", { class: "dim" }, new Date(p.modified).toLocaleString(getLang())),
        h("td", { class: "dim" }, String(p.clips ?? "")),
        h("td", {}, h("button", { class: "home-prog", title: t("plan"), onclick: (e) => { e.stopPropagation(); planFor = p.id; section = "plan"; render(); } }, bar(progressOf(p.id)))),
        h("td", {}, o.local ? h("button", { class: "icon-btn small", title: t("delete"), html: icon("trash", 14), onclick: async (e) => {
          e.stopPropagation();
          if (!(await confirmBox(t("deleteProjectQ", { name: p.name }), t("delete")))) return;
          await api(`/api/projects/${p.id}`, { method: "DELETE" });
          projects = projects.filter((x) => x.id !== p.id);
          if (p.id === o.current?.()) o.mustPick = true;
          render();
        } }) : null));
      tr.onclick = () => openProject(p.id);
      return tr;
    }));
    if (!list.length) body.append(h("tr", {}, h("td", { colspan: "5", class: "dim" }, t("noProjects"))));
  };
  fill();
  main.append(
    h("h1", {}, t("homeWelcome")),
    h("div", { class: "home-row" }, h("h2", {}, t("recentProjects")), h("div", { class: "grow" }), search),
    h("table", { class: "home-table" },
      h("thead", {}, h("tr", {}, h("th", {}, t("name")), h("th", {}, t("modified")), h("th", {}, t("clipsCol")), h("th", {}, t("progress")), h("th", {}))),
      body));
}

// ---------- Plan: a to-do list per project ----------
function addTask(pid, text, due = "") {
  if (!pid || !text.trim()) return false;
  planOf(pid).push({ id: newId(), text: text.trim(), done: false, due });
  save();
  return true;
}

function renderPlan(main) {
  main.append(h("h1", {}, t("plan")));
  if (!projects.length) { main.append(h("p", { class: "dim" }, t("noProjects"))); return; }
  if (!projects.some((p) => p.id === planFor)) planFor = projects[0].id;
  const sel = h("select", {}, ...projects.map((p) => h("option", { value: p.id, selected: p.id === planFor }, p.name)));
  sel.onchange = () => { planFor = sel.value; render(); };
  const plan = planOf(planFor);
  main.append(h("div", { class: "home-row" }, h("label", { class: "dim" }, t("planFor")), sel, bar(progressOf(planFor), true)));
  const list = h("div", { class: "home-tasks" });
  plan.forEach((task, i) => {
    const box = h("input", { type: "checkbox", checked: task.done, "aria-label": task.text });
    box.onchange = () => { task.done = box.checked; save(); render(); };
    const text = h("input", { type: "text", class: "home-task-text" + (task.done ? " done" : ""), value: task.text, dir: "auto" });
    text.onchange = () => { if (text.value.trim()) { task.text = text.value.trim(); save(); } else text.value = task.text; };
    const due = h("input", { type: "date", value: task.due || "", title: t("dueDate") });
    due.onchange = () => { task.due = due.value; save(); render(); };
    const late = task.due && !task.done && task.due < new Date().toISOString().slice(0, 10);
    const up = h("button", { class: "icon-btn small", title: t("moveUp"), disabled: i === 0, onclick: () => { plan.splice(i - 1, 0, plan.splice(i, 1)[0]); save(); render(); } }, "▲");
    const del = h("button", { class: "icon-btn small", title: t("delete"), html: icon("trash", 13), onclick: () => { plan.splice(i, 1); save(); render(); } });
    list.append(h("div", { class: "home-task" + (task.done ? " done" : "") + (late ? " late" : "") }, box, text, due, up, del));
  });
  if (!plan.length) list.append(h("p", { class: "dim" }, t("noTasks")));
  const input = h("input", { type: "text", placeholder: t("addTask"), dir: "auto" });
  const date = h("input", { type: "date", title: t("dueDate") });
  const add = () => { if (addTask(planFor, input.value, date.value)) render(); };
  input.onkeydown = (e) => { if (e.key === "Enter") add(); };
  main.append(list,
    h("div", { class: "home-row home-add" }, input, date, h("button", { class: "primary", onclick: add }, t("add"))),
    h("div", { class: "home-row" },
      h("button", { onclick: () => {
        const have = new Set(plan.map((x) => x.text));
        for (const s of STEPS) if (!have.has(t("step_" + s))) plan.push({ id: newId(), text: t("step_" + s), done: false, due: "" });
        save(); render();
      } }, t("weddingSteps")),
      plan.some((x) => x.done) ? h("button", { onclick: () => { data.plans[planFor] = plan.filter((x) => !x.done); save(); render(); } }, t("clearDone")) : null));
  setTimeout(() => input.focus(), 30);
}

// ---------- Inspiration: your ideas board ----------
function toPlan(text) {
  const pid = o.current?.() || planFor;
  if (!pid) { toast(t("noProjects"), "info"); return; }
  if (addTask(pid, text)) toast(t("addedToPlan", { name: nameOf(pid) }), "ok");
}

async function addIdea(kind) {
  if (kind === "note") data.ideas.unshift({ id: newId(), kind, text: "" });
  else if (kind === "colors") data.ideas.unshift({ id: newId(), kind, text: "", colors: ["#1b1b1b", "#5a4636", "#b08a68", "#e8d5bd", "#f6efe6"] });
  else if (kind === "link") {
    const url = await promptBox(t("linkUrl"), "https://");
    if (!url) return;
    if (!/^https?:\/\/\S+\.\S+/i.test(url)) { toast(t("badLink"), "error"); return; }
    let host = url;
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep */ }
    data.ideas.unshift({ id: newId(), kind, url, text: host });
  } else if (kind === "pic") {
    const r = await browse({ title: t("inspPicture"), mode: "files", kinds: "image" });
    if (!r?.files?.length) return;
    for (const f of r.files) {
      try { const { file } = await post("/api/home/picture", { path: f }); data.ideas.unshift({ id: newId(), kind, file, text: f.split(/[\\/]/).pop().replace(/\.\w+$/, "") }); }
      catch (e) { toast(e.message, "error"); }
    }
  }
  save(); render();
}

function ideaCard(it) {
  const del = h("button", { class: "icon-btn small", title: t("delete"), html: icon("trash", 13), onclick: async () => {
    if ((it.text || it.file || it.url) && !(await confirmBox(t("deleteIdeaQ"), t("delete")))) return;
    data.ideas = data.ideas.filter((x) => x !== it); save(); render();
  } });
  const plan = h("button", { class: "small", title: t("toPlan"), onclick: () => toPlan(it.text || it.url || t("inspColors")) }, "＋ " + t("plan"));
  const text = (ph, cls = "") => {
    const x = h(it.kind === "note" ? "textarea" : "input", { class: "home-idea-text " + cls, placeholder: ph, dir: "auto" });
    x.value = it.text || "";
    x.onchange = () => { it.text = x.value; save(); };
    if (it.kind === "note") x.rows = 5;
    return x;
  };
  const head = (ico, label) => h("div", { class: "home-idea-head" }, h("span", { html: icon(ico, 13) }), h("span", { class: "dim small" }, label), h("div", { class: "grow" }), plan, del);
  const card = h("div", { class: "home-idea k-" + it.kind });
  if (it.kind === "note") card.append(head("text", t("inspNote")), text(t("inspNoteHint")));
  else if (it.kind === "link") {
    const a = h("a", { href: it.url, target: "_blank", rel: "noopener noreferrer", class: "home-link", dir: "ltr" }, it.url);
    card.append(head("link", t("inspLink")), text(t("title")), a);
  } else if (it.kind === "pic") {
    card.append(head("image", t("inspPicture")), h("img", { class: "home-pic", src: `/api/home/picture/${encodeURIComponent(it.file)}`, alt: "", draggable: "false" }), text(t("title")));
  } else if (it.kind === "colors") {
    const sw = h("div", { class: "home-swatches" }, ...it.colors.map((c, i) => {
      const x = h("input", { type: "color", value: c, title: c });
      x.onchange = () => { it.colors[i] = x.value; x.title = x.value; save(); };
      return x;
    }));
    card.append(head("palette", t("inspColors")), sw, text(t("title")));
  }
  return card;
}

function renderInspiration(main) {
  main.append(h("h1", {}, t("inspiration")), h("p", { class: "dim" }, t("inspHelp")),
    h("div", { class: "home-row" },
      h("button", { onclick: () => addIdea("note") }, "＋ " + t("inspNote")),
      h("button", { onclick: () => addIdea("link") }, "＋ " + t("inspLink")),
      o.local ? h("button", { onclick: () => addIdea("pic") }, "＋ " + t("inspPicture")) : null,
      h("button", { onclick: () => addIdea("colors") }, "＋ " + t("inspColors"))));
  const board = h("div", { class: "home-board" }, ...data.ideas.map(ideaCard));
  if (!data.ideas.length) board.append(h("p", { class: "dim" }, t("inspEmpty")));
  main.append(board, h("h2", {}, t("ideasToTry")),
    h("div", { class: "home-board" }, ...IDEAS.map((k) => h("div", { class: "home-idea k-try" },
      h("div", { class: "home-idea-head" }, h("span", { html: icon("spark", 13) }), h("b", {}, t("idea_" + k)), h("div", { class: "grow" }),
        h("button", { class: "small", onclick: () => toPlan(t("idea_" + k)) }, "＋ " + t("plan"))),
      h("p", { class: "dim small" }, t("ideaTxt_" + k))))));
}
