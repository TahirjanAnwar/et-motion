// The Export page: Render Settings on the left (presets, file name and folder, single clip or one file per
// clip, and the Video / Audio / File tabs), the monitor and timeline in the middle, and the Render Queue on
// the right (jobs, Render All, progress with the time left, Stop).
import { h, toast, browse, contextMenu } from "./dialogs.js";
import { t } from "./i18n.js";
import { get, post, waitJob } from "./api.js";
import { uploadOverlays } from "./panels.js";
import { PRESETS, CODECS, FORMATS, QUALITIES, FPS_LIST, ACODECS, ABITRATES, RATES, deliverOf, presetOf, deliverExt, deliverSummary } from "./deliver.js";

const fmtTime = (s) => {
  s = Math.max(0, Math.round(s));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return (hh ? hh + ":" + String(mm).padStart(2, "0") : String(mm).padStart(2, "0")) + ":" + String(ss).padStart(2, "0");
};
const fpsText = (f, tl) => (f ? String(f) : t("sameAsTimeline") + ` (${tl})`);

export class ExportPage {
  constructor({ store, layout, jobsBar, cmds, info }) {
    this.store = store; this.layout = layout; this.jobsBar = jobsBar; this.info = info;
    this.el = { set: document.getElementById("rsettings"), queue: document.getElementById("rqueue") };
    this.d = deliverOf(JSON.parse(localStorage.getItem("etm-deliver") || "{}"));
    this.dir = localStorage.getItem("etm-deliver-dir") || "";
    this.tab = localStorage.getItem("etm-deliver-tab") || "video";
    this.mode = "single"; this.useIO = false; this.name = "";
    this.jobs = []; this.sel = new Set(); this.run = null;
    this.defDir = ""; this.local = false;
    store.on("load", () => this.load());
    store.on("change", () => { if (this.on()) this.renderSettings(); });
    layout.onPage(() => { if (this.on()) this.render(); });
    cmds.add("rqueue", {
      del: () => { if (!this.sel.size) return false; this.remove([...this.sel]); },
      selectAll: () => { if (!this.jobs.length) return false; this.sel = new Set(this.jobs.map((j) => j.id)); this.renderQueue(); },
    });
    if (store.project) this.load();
  }
  on() { return this.layout.page === "export"; }

  async load() {
    const p = this.store.project; if (!p) return;
    this.name = p.name || "ET-MOTION";
    try { this.jobs = JSON.parse(localStorage.getItem("etm-rq-" + p.id) || "[]"); } catch { this.jobs = []; }
    for (const j of this.jobs) if (j.status === "running") j.status = "stopped";
    try { const r = await get(`/api/projects/${p.id}/export-dir`); this.defDir = r.dir; this.local = r.local; } catch { /* offline */ }
    this.render();
  }
  saveJobs() { const p = this.store.project; if (p) localStorage.setItem("etm-rq-" + p.id, JSON.stringify(this.jobs)); }
  setD(patch) {
    this.d = deliverOf({ ...this.d, ...patch });
    localStorage.setItem("etm-deliver", JSON.stringify(this.d));
    this.renderSettings();
  }
  size(res = this.d.res) {
    const { width, height } = this.store.project.settings;
    const H = Math.min(Number(res) || height, height);
    return { W: Math.round((H * width) / height / 2) * 2, H: Math.round(H / 2) * 2 };
  }
  io() { const io = this.store.project?.io; return io && io.out > io.in ? [io.in, io.out] : null; }

  render() { if (!this.on() || !this.store.project) return; this.renderSettings(); this.renderQueue(); }

  // ---------- Render Settings ----------
  renderSettings() {
    const box = this.el.set; if (!box || !this.store.project) return;
    const ae = document.activeElement;
    if (ae && box.contains(ae) && ae.tagName === "INPUT" && ae.type === "text") return;   // typing a name
    const p = this.store.project, d = this.d, fps = p.settings.fps;
    const cur = presetOf(d);
    const presets = h("div", { class: "rs-presets" }, ...PRESETS.map((pr) => h("button", {
      class: "rs-preset" + (cur === pr.id ? " on" : ""), title: t("ps_" + pr.id),
      onclick: () => { if (pr.d) this.setD({ ...pr.d, video: true, audio: true }); else this.setD({}); },
    }, h("span", { class: "rs-pico" }, { custom: "⚙", h264: "H.264", h265: "H.265", prores: "PR", youtube: "▶", vimeo: "V" }[pr.id]), h("span", { class: "rs-pname" }, t("ps_" + pr.id)))));

    const row = (name, ...ctl) => h("div", { class: "prop" }, h("span"), h("span", { class: "name" }, name), h("span", { class: "ctl" }, ...ctl));
    const sel = (value, opts, on) => { const s = h("select", {}, ...opts.map(([v, txt, dis]) => h("option", { value: v, selected: String(v) === String(value), disabled: !!dis }, txt))); s.onchange = () => on(s.value); return s; };
    const tog = (on, set) => { const cb = h("input", { type: "checkbox", checked: !!on }); cb.onchange = () => set(cb.checked); return h("label", { class: "switch" }, cb, h("span")); };

    const nameIn = h("input", { type: "text", value: this.name, dir: "auto", class: "rs-name" });
    nameIn.addEventListener("input", () => { this.name = nameIn.value; });
    nameIn.addEventListener("change", () => { this.name = nameIn.value.trim() || p.name; this.renderSettings(); });
    nameIn.addEventListener("keydown", (e) => e.stopPropagation());
    const dirIn = h("input", { type: "text", value: this.dir || this.defDir, dir: "ltr", readOnly: true, class: "rs-dir", title: this.dir || this.defDir });
    const browseBtn = h("button", { class: "small", disabled: !this.local, title: this.local ? "" : t("onlyOnPc"), onclick: async () => {
      const r = await browse({ title: t("location"), mode: "folder", start: this.dir || this.defDir });
      if (r?.folder) { this.dir = r.folder; localStorage.setItem("etm-deliver-dir", r.folder); this.renderSettings(); }
    } }, t("browseBtn") + "…");

    const seg = (value, opts, on) => h("div", { class: "rs-seg" }, ...opts.map(([v, txt]) => h("button", { class: value === v ? "on" : "", onclick: () => on(v) }, txt)));
    const io = this.io();
    const top = [
      row(t("fileName"), nameIn),
      row(t("location"), dirIn, browseBtn),
      h("div", { class: "rs-mode" }, seg(this.mode, [["single", t("singleClip")], ["clips", t("individualClips")]], (v) => { this.mode = v; this.renderSettings(); })),
      row(t("range"), sel(this.useIO && io ? "io" : "all", [["all", t("entireTimeline")], ["io", t("inOutRange"), !io]], (v) => { this.useIO = v === "io"; this.renderSettings(); })),
    ];
    const tabs = h("div", { class: "rs-tabs" }, ...["video", "audio", "file"].map((k) => h("button", { class: this.tab === k ? "on" : "", onclick: () => { this.tab = k; localStorage.setItem("etm-deliver-tab", k); this.renderSettings(); } }, t("rt_" + k))));
    const rows = [];
    if (this.tab === "video") {
      const heights = [...new Set([p.settings.height, 2160, 1440, 1080, 720, 540])].filter((x) => x <= p.settings.height).sort((a, b) => b - a);
      rows.push(row(t("exportVideo"), tog(d.video, (v) => this.setD({ video: v }))));
      if (d.video) {
        rows.push(
          row(t("format"), sel(d.format, FORMATS.map((f) => [f, f === "mov" ? "QuickTime (MOV)" : "MP4"]), (v) => this.setD({ format: v, vcodec: CODECS[d.vcodec].formats.includes(v) ? d.vcodec : "h264" }))),
          row(t("codec"), sel(d.vcodec, Object.keys(CODECS).filter((k) => CODECS[k].formats.includes(d.format)).map((k) => [k, t("vc_" + k)]), (v) => this.setD({ vcodec: v }))),
          row(t("resolution"), sel(d.res && d.res < p.settings.height ? d.res : 0, heights.map((H) => { const s = this.size(H); return [H === p.settings.height ? 0 : H, `${s.W}×${s.H}` + (H === p.settings.height ? ` (${t("sameAsTimeline")})` : "")]; }), (v) => this.setD({ res: Number(v) }))),
          row(t("frameRate"), sel(d.fps, FPS_LIST.map((f) => [f, fpsText(f, fps)]), (v) => this.setD({ fps: Number(v) }))));
        if (CODECS[d.vcodec].quality) {
          rows.push(row(t("quality"), sel(d.quality, QUALITIES.map((q) => [q, t("q_" + q)]), (v) => this.setD({ quality: v }))));
          if (d.quality === "bitrate") {
            const mb = h("input", { type: "number", min: 1, max: 400, step: 1, value: d.mbps, class: "rs-num" });
            mb.onchange = () => this.setD({ mbps: Number(mb.value) });
            mb.addEventListener("keydown", (e) => e.stopPropagation());
            rows.push(row(t("bitrate"), mb, h("span", { class: "dim small" }, "Mb/s")));
          }
        }
      }
    } else if (this.tab === "audio") {
      rows.push(row(t("exportAudio"), tog(d.audio, (v) => this.setD({ audio: v }))));
      if (d.audio) {
        const fmt = d.video ? d.format : "mov";
        rows.push(row(t("codec"), sel(d.acodec, Object.keys(ACODECS).map((k) => [k, t("ac_" + k), !ACODECS[k].formats.includes(fmt)]), (v) => this.setD({ acodec: v }))));
        if (d.acodec === "aac") rows.push(row(t("bitrate"), sel(d.abr, ABITRATES.map((b) => [b, b + " kb/s"]), (v) => this.setD({ abr: Number(v) }))));
        rows.push(row(t("sampleRate"), sel(d.rate, RATES.map((r) => [r, r + " Hz"]), (v) => this.setD({ rate: Number(v) }))),
          row(t("channels"), sel(d.channels, [[2, t("stereo")], [1, t("mono")]], (v) => this.setD({ channels: Number(v) }))));
        if (!d.video) rows.push(h("div", { class: "hint pad-s" }, t("audioOnlyHelp")));
      }
    } else {
      rows.push(row(t("fileNameUses"), sel(d.naming, [["custom", t("customName")], ["source", t("sourceName")]], (v) => this.setD({ naming: v }))),
        row(t("uniqueNames"), tog(d.unique, (v) => this.setD({ unique: v }))),
        h("div", { class: "hint pad-s" }, t("fileTabHelp")));
    }
    const items = this.items();
    const sz = this.size();
    const len = items.reduce((s, it) => s + ((it.range ? it.range[1] - it.range[0] : this.store.end())), 0);
    const foot = h("div", { class: "rs-foot" },
      h("div", { class: "rs-sum", dir: "ltr" }, deliverSummary(d, { ...sz, fps }, t)),
      h("div", { class: "rs-sum dim" }, (this.mode === "clips" ? t("nFilesOut", { n: items.length }) + " · " : "") + fmtTime(len) + " · " + (items[0] ? items[0].name + deliverExt(d) : "")),
      h("button", { class: "primary rs-add", disabled: !items.length, onclick: () => this.addJob() }, t("addToQueue")));
    box.replaceChildren(h("div", { class: "rs" }, presets, h("div", { class: "rs-body" }, ...top, tabs, h("div", { class: "rs-tab" }, ...rows)), foot));
  }

  // The files one job makes: the whole range, or one per clip of the lowest video track.
  items() {
    const p = this.store.project, io = this.useIO ? this.io() : null;
    const name = (this.name || p.name || "ET-MOTION").trim();
    if (this.mode === "single") return [{ name, range: io }];
    const tr = p.tracks.find((x) => x.kind === "video" && !x.hide && x.clips.length) || p.tracks.find((x) => x.kind === "layer" && !x.hide && x.clips.length);
    const clips = (tr?.clips || []).slice().sort((a, b) => a.start - b.start);
    const out = [];
    clips.forEach((c) => {
      let a = c.start, b = c.start + c.dur;
      if (io) { a = Math.max(a, io[0]); b = Math.min(b, io[1]); }
      if (b - a < 1 / p.settings.fps) return;
      const src = (p.media[c.media]?.name || "clip").replace(/\.[^.]+$/, "");
      out.push({ name: this.d.naming === "source" ? src : `${name}_${String(out.length + 1).padStart(3, "0")}`, range: [a, b] });
    });
    return out;
  }

  addJob() {
    const items = this.items();
    if (!items.length) { toast(t("nothingToRender"), "error"); return; }
    const p = this.store.project;
    const n = this.jobs.reduce((m, j) => Math.max(m, j.n || 0), 0) + 1;
    const pr = presetOf(this.d);
    this.jobs.push({
      id: "rj" + Date.now().toString(36), n, project: p.name, preset: pr, d: this.d, res: this.d.res || p.settings.height, dir: this.dir || "",
      summary: deliverSummary(this.d, { ...this.size(), fps: p.settings.fps }, t), items, status: "queued", done: 0, files: [],
    });
    this.saveJobs(); this.renderQueue();
    this.layout.show("rqueue");
    toast(t("addedToQueue"), "ok", 1400);
  }
  remove(ids) {
    const busy = this.run?.job;
    this.jobs = this.jobs.filter((j) => !ids.includes(j.id) || j.id === busy);
    this.sel.clear(); this.saveJobs(); this.renderQueue();
  }

  // ---------- Render Queue ----------
  renderQueue() {
    const box = this.el.queue; if (!box) return;
    const list = h("div", { class: "rq-list" });
    if (!this.jobs.length) list.append(h("div", { class: "hint pad-x rq-empty" }, t("queueEmpty")));
    for (const j of this.jobs) {
      const st = j.status;
      const files = j.items.length > 1 ? t("nFilesOut", { n: j.items.length }) : j.items[0]?.name + deliverExt(j.d);
      const card = h("div", { class: "rq-job" + (this.sel.has(j.id) ? " sel" : "") + " st-" + st },
        h("div", { class: "rq-top" }, h("b", {}, t("job") + " " + j.n), h("span", { class: "rq-proj", dir: "auto" }, j.project),
          h("button", { class: "icon-btn rq-x", title: t("delete"), disabled: this.run?.job === j.id, onclick: (e) => { e.stopPropagation(); this.remove([j.id]); } }, "✕")),
        h("div", { class: "rq-line dim small", dir: "ltr" }, j.summary),
        h("div", { class: "rq-line small", dir: "auto" }, files),
        h("div", { class: "rq-status small" }, st === "running" ? h("span", { class: "rq-pct" }, "") : t("js_" + st) + (st === "failed" && j.error ? ": " + j.error : "")));
      if (st === "running") { const bar = h("div", { class: "rq-bar" }, h("i")); card.append(bar); }
      if (st === "done" && j.files?.length && this.local) card.append(h("div", { class: "row" }, h("button", { class: "small", onclick: (e) => { e.stopPropagation(); post(`/api/projects/${this.store.project.id}/reveal-file`, { file: j.files[j.files.length - 1] }).catch((err) => toast(err.message, "error")); } }, t("openInFolder"))));
      card.addEventListener("click", (e) => {
        if (e.ctrlKey || e.metaKey) { if (this.sel.has(j.id)) this.sel.delete(j.id); else this.sel.add(j.id); }
        else this.sel = new Set([j.id]);
        this.renderQueue();
      });
      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (!this.sel.has(j.id)) { this.sel = new Set([j.id]); this.renderQueue(); }
        contextMenu(e.clientX, e.clientY, [
          { label: t("renderAgain"), disabled: !!this.run || st === "queued", onClick: () => { j.status = "queued"; j.done = 0; j.files = []; j.error = null; this.saveJobs(); this.renderQueue(); } },
          { label: t("openInFolder"), disabled: !(st === "done" && j.files?.length && this.local), onClick: () => post(`/api/projects/${this.store.project.id}/reveal-file`, { file: j.files[j.files.length - 1] }) },
          { sep: true },
          { label: t("delete"), hint: "Del", disabled: this.run?.job === j.id, onClick: () => this.remove([...this.sel]) },
        ]);
      });
      list.append(card);
    }
    const waiting = this.jobs.filter((j) => j.status !== "done").length;
    const foot = h("div", { class: "rq-foot" });
    if (this.run) {
      foot.append(h("div", { class: "rq-prog" }, h("div", { class: "rq-bar big" }, h("i")), h("div", { class: "rq-ptext small" }, t("renderingNow"))),
        h("button", { class: "danger", onclick: () => this.stop() }, "■ " + t("stop")));
    } else {
      foot.append(h("button", { class: "small", disabled: !this.jobs.some((j) => j.status === "done"), onclick: () => { this.jobs = this.jobs.filter((j) => j.status !== "done"); this.saveJobs(); this.renderQueue(); } }, t("clearFinished")),
        h("button", { class: "primary", disabled: !waiting, onclick: () => this.renderAll() }, t("renderAll") + (waiting ? ` (${waiting})` : "")));
    }
    box.replaceChildren(h("div", { class: "rq" }, list, foot));
    this.drawProgress();
  }
  drawProgress() {
    const r = this.run; if (!r) return;
    const p = r.total ? Math.min(1, (r.doneItems + (r.itemP || 0)) / r.total) : 0;
    const el = this.el.queue;
    el.querySelectorAll(".rq-foot .rq-bar i").forEach((i) => { i.style.width = (p * 100).toFixed(1) + "%"; });
    const job = this.jobs.find((j) => j.id === r.job);
    if (job) {
      const jp = (job.done + (r.itemP || 0)) / job.items.length;
      el.querySelectorAll(".st-running .rq-bar i").forEach((i) => { i.style.width = (jp * 100).toFixed(1) + "%"; });
      el.querySelectorAll(".st-running .rq-pct").forEach((x) => { x.textContent = `${t("js_running")} ${Math.round(jp * 100)}%` + (job.items.length > 1 ? ` · ${Math.min(job.done + 1, job.items.length)}/${job.items.length}` : ""); });
    }
    const el2 = el.querySelector(".rq-ptext");
    if (el2) {
      const spent = (Date.now() - r.t0) / 1000;
      const left = p > 0.01 && spent > 3 ? fmtTime((spent / p) * (1 - p)) : "--:--";
      el2.textContent = `${t("renderingNow")} ${Math.round(p * 100)}% · ${t("timeLeft", { t: left })}` + (r.step ? ` · ${r.step}` : "");
    }
  }

  async renderAll() {
    if (this.run) return;
    const list = this.jobs.filter((j) => j.status !== "done");
    if (!list.length) { toast(t("queueEmpty")); return; }
    const pid = this.store.project.id;
    this.run = { stop: false, cur: null, job: null, t0: Date.now(), total: list.reduce((n, j) => n + j.items.length - (j.done || 0), 0), doneItems: 0, itemP: 0, step: "" };
    const tick = setInterval(() => this.drawProgress(), 1000);
    try {
      for (const job of list) {
        if (this.run.stop) break;
        this.run.job = job.id; this.run.itemP = 0;
        job.status = "running"; job.error = null; job.files = job.files || []; job.done = job.done || 0;
        this.saveJobs(); this.renderQueue();
        try {
          let key = null;
          if (job.d.video) {
            // only the pictures of the part being exported
            const rs = job.items.map((it) => it.range);
            const span = rs.some((r) => !r) ? null : [Math.min(...rs.map((r) => r[0])), Math.max(...rs.map((r) => r[1]))];
            this.run.step = t("drawingEffects");
            key = await uploadOverlays(this.store, job.res, (q) => { if (!this.run) return; this.run.step = `${t("drawingEffects")} ${Math.round(q * 100)}%`; this.drawProgress(); }, () => !this.run || this.run.stop, span);
          }
          for (let i = job.done; i < job.items.length; i++) {
            if (this.run.stop) throw Object.assign(new Error("Cancelled"), { cancelled: true });
            const it = job.items[i];
            this.run.step = "";
            const r = await post(`/api/projects/${pid}/render/start`, { res: job.res, kind: "export", ovKey: key, deliver: job.d, range: it.range, dir: job.dir || undefined, name: it.name, unique: job.d.unique });
            this.run.cur = r.job;
            this.jobsBar.track(r.job, t("exporting"));
            const res = await waitJob(r.job, (jj) => { if (!this.run) return; this.run.itemP = jj.progress || 0; this.run.step = jj.message || ""; this.drawProgress(); });
            this.run.cur = null;
            job.files.push(res.file); job.done = i + 1;
            this.run.doneItems++; this.run.itemP = 0;
            this.saveJobs();
          }
          job.status = "done";
        } catch (e) {
          job.status = e.cancelled ? "stopped" : "failed";
          job.error = e.cancelled ? null : e.message;
          if (e.cancelled) this.run.stop = true;
        }
        this.saveJobs(); this.renderQueue();
      }
    } finally {
      clearInterval(tick);
      const stopped = this.run.stop, n = list.filter((j) => j.status === "done").length;
      this.run = null;
      this.renderQueue();
      toast(stopped ? t("renderStopped") : t("renderAllDone", { n }), stopped ? "info" : "ok");
    }
  }
  stop() {
    if (!this.run) return;
    this.run.stop = true;
    if (this.run.cur) post(`/api/jobs/${this.run.cur}/cancel`).catch(() => {});
    this.drawProgress();
  }
}
