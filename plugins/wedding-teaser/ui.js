// Wedding Teaser plugin, page side: a panel to make a teaser in one go, and "other moments"
// in the inspector to swap any shot of the teaser for another moment of the same part of the day.
export default function (ui) {
  const { h, t, store } = ui;
  const KEY = "etm-wedding-teaser";
  const panel = ui.addPanel({ id: "main", title: t("name"), icon: "💍" });
  const saved = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  let form = { folders: [], music: "", names: "", date: "", studio: "", mono1: "", mono2: "", target: 90, bars: true, look: true, ...saved() };
  const keep = () => localStorage.setItem(KEY, JSON.stringify(form));
  let formProject = null;
  const base = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || p;

  function field(label, key, ph) {
    const input = h("input", { type: "text", value: form[key] || "", placeholder: ph || "", dir: "auto" });
    input.oninput = () => { form[key] = input.value; keep(); };
    return h("label", { class: "field" }, h("span", {}, label), input);
  }

  function render() {
    const p = store.project;
    const mine = p?.plugins?.["wedding-teaser"];
    if (p && formProject !== p.id) {
      formProject = p.id;
      if (mine) form = { ...form, folders: mine.folders || form.folders, music: mine.music || form.music, names: mine.names ?? form.names,
        date: mine.date ?? form.date, studio: mine.studio ?? form.studio, mono1: mine.mono1 ?? form.mono1, mono2: mine.mono2 ?? form.mono2,
        target: mine.target || form.target, bars: mine.bars ?? form.bars, look: mine.look ?? form.look };
    }
    panel.el.replaceChildren();
    panel.el.append(h("h3", {}, `💍 ${t("name")}`), h("p", { class: "hint" }, t("help")));

    // footage folders
    const list = h("div", { class: "tz-list" });
    for (const f of form.folders) {
      list.append(h("div", { class: "tz-item", title: f },
        h("span", { class: "tz-name", dir: "ltr" }, `📁 ${base(f)}`),
        h("button", { class: "small", title: ui.appT("delete"), onclick: () => { form.folders = form.folders.filter((x) => x !== f); keep(); render(); } }, "✕")));
    }
    if (!form.folders.length) list.append(h("div", { class: "hint" }, t("noFolders")));
    panel.el.append(h("h4", {}, t("footage")), list,
      h("button", { class: "small", onclick: async () => {
        const r = await ui.browse({ title: t("addFolder"), mode: "folder", kinds: "video" });
        if (r?.folder && !form.folders.includes(r.folder)) { form.folders.push(r.folder); keep(); render(); }
      } }, `＋ ${t("addFolder")}`));

    // music
    panel.el.append(h("h4", {}, t("music")),
      h("div", { class: "tz-item", title: form.music || "" },
        h("span", { class: "tz-name", dir: "ltr" }, form.music ? `♪ ${base(form.music)}` : t("noMusic")),
        h("button", { class: "small", onclick: async () => {
          const r = await ui.browse({ title: t("music"), mode: "files", kinds: "audio" });
          if (r?.files?.[0]) { form.music = r.files[0]; keep(); render(); }
        } }, ui.appT("choose"))));

    // texts
    panel.el.append(h("h4", {}, t("texts")),
      field(t("names"), "names", "U & E"), field(t("date"), "date", "04.10.2026"), field(t("studio"), "studio", "T PRODUCTION"),
      field(t("mono1"), "mono1", "T"), field(t("mono2"), "mono2", "PRODUCTION"));

    // length + options
    const lenVal = h("span", { class: "val" }, `${form.target} s`);
    const len = h("input", { type: "range", min: 45, max: 150, step: 5, value: form.target });
    len.oninput = () => { form.target = Number(len.value); lenVal.textContent = `${form.target} s`; keep(); };
    const check = (key, label) => {
      const c = h("input", { type: "checkbox" });
      c.checked = !!form[key];
      c.onchange = () => { form[key] = c.checked; keep(); };
      return h("label", { class: "check" }, c, h("span", {}, label));
    };
    panel.el.append(h("label", { class: "slider" }, h("span", {}, t("length")), len, lenVal),
      check("bars", t("bars")), check("look", t("look")));

    const go = h("button", { class: "primary big", onclick: make }, `✨ ${t("make")}`);
    go.disabled = !form.folders.length || !form.music || !p;
    panel.el.append(h("div", { class: "row" }, go), status);
    if (mine) panel.el.append(h("p", { class: "hint" }, t("madeBefore")));
  }
  const status = h("div", { class: "hint tz-status" });

  async function make() {
    const p = store.project;
    if (!p) return;
    const hasClips = p.tracks.some((tr) => tr.clips.length);
    if (hasClips && !(await ui.confirmBox(t("replaceQ"), t("make")))) return;
    await store.save();
    status.textContent = t("working");
    const before = JSON.stringify(store.project);
    try {
      const made0 = p.plugins?.["wedding-teaser"]?.made;
      const { job } = await ui.api.post(`/api/plugins/${ui.id}/make`, { project: p.id, ...form });
      const r = await ui.waitJob(job);
      if (r.status !== "done") { status.textContent = r.status === "cancelled" ? ui.appT("cancelled") : `${ui.appT("failed")}: ${r.error || ""}`; return; }
      // the new timeline comes as a change event; fetch it if it has not arrived yet
      const arrived = () => store.project.plugins?.["wedding-teaser"]?.made !== made0;
      for (let i = 0; i < 30 && !arrived(); i++) await new Promise((res) => setTimeout(res, 100));
      if (!arrived()) await store.remoteChanged({ id: p.id, rev: Infinity });
      // the whole teaser is one undo step
      store.pushHistory(before, ui.t("name"));
      moments = null;
      ui.timeline?.fit?.();
      ui.viewer?.seek?.(0);
      const res = r.result || {};
      status.textContent = t("done", { n: res.shots, s: Math.round(res.seconds || 0), k: res.sections });
      ui.toast(status.textContent);
    } catch (e) {
      status.textContent = `${ui.appT("failed")}: ${e.message || e}`;
    }
  }

  // ---- other moments for the selected shot
  let moments = null;
  async function loadMoments() {
    if (moments && moments.project === store.project?.id) return moments;
    const all = (await ui.api.get(`/api/plugins/${ui.id}/moments?project=${store.project.id}`)).moments;
    const bySec = new Map();
    for (const m of all) { if (!bySec.has(m.sec)) bySec.set(m.sec, []); bySec.get(m.sec).push(m); }
    const best = all.slice().sort((a, b) => b.score - a.score).slice(0, 60).sort((a, b) => a.tod - b.tod);
    moments = { project: store.project.id, best, bySec };
    return moments;
  }

  ui.addInspectorSection((clip, track, el) => {
    if (!clip || track?.kind !== "video" || !clip.teaser) return;
    const box = h("div", { class: "tz-moments" }, h("h4", {}, t("otherMoments")), h("div", { class: "hint" }, "…"));
    el.append(box);
    loadMoments().then((M) => {
      const list = clip.teaser.sec >= 0 ? (M.bySec.get(clip.teaser.sec) || []) : M.best;
      const grid = h("div", { class: "tz-grid" });
      for (const m of list) {
        const media = store.project.media[m.media];
        if (!media) continue;
        const cur = m.media === clip.media && m.n === clip.teaser.n;
        const img = h("img", { src: `/api/thumb/${m.key}/${m.n}`, loading: "lazy", alt: "" });
        const b = h("button", { class: "tz-thumb" + (cur ? " on" : "") + (m.used && !cur ? " used" : ""), title: `${media.name} · ${m.t.toFixed(1)} s` }, img);
        b.onclick = () => swap(clip.id, m);
        grid.append(b);
      }
      box.replaceChildren(h("h4", {}, t("otherMoments")), h("div", { class: "hint" }, t("otherHelp")), grid);
    }).catch(() => box.remove());
  });

  function swap(clipId, m) {
    store.change((p) => {
      const found = p.tracks.flatMap((tr) => tr.clips).find((c) => c.id === clipId);
      if (!found) return;
      const media = p.media[m.media];
      const speed = found.speed && media.fps >= 47 ? found.speed : (media.fps >= 47 ? found.speed || 1 : 1);
      const need = found.dur * speed;
      found.media = m.media;
      found.speed = speed;
      found.in = Math.max(0.05, Math.min(m.t - need / 2, media.duration - need - 0.05));
      if (found.in < 0) found.in = 0;
      found.teaser = { ...found.teaser, n: m.n };
    });
    if (moments) for (const list of [moments.best, ...moments.bySec.values()]) for (const x of list) if (x.media === m.media && x.n === m.n) x.used = true;
  }

  store.on("change", (e) => { if (e?.remote || e?.reloaded) { if (store.project?.id !== moments?.project) moments = null; } });
  store.on("change", () => { if (!panel.el.contains(document.activeElement)) render(); });
  render();
}
