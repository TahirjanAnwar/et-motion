// The Export page, laid out like the big editors' export screen: on the left the Destinations (Media
// File) and its Settings (file name, folder, preset, format, then Video / Audio / General), in the
// middle the picture (the Program monitor), and under it the Range, what goes in (Source), what comes
// out (Output, estimated size), the progress and one Export button. (The Render Queue panel still works
// from the Window menu of older layouts.)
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
const OPEN_KEY = "etm-xp-open";

// About how big the file gets (bytes): the bit rate when it is set, else a usual rate for the codec
// and quality at this size and frame rate.
export function estimateBytes(d, { W, H, fps }, seconds) {
  const o = deliverOf(d), f = o.fps || fps, px = W * H * f;
  let vb = 0, ab = 0;
  if (o.video) {
    if (CODECS[o.vcodec].quality) {
      vb = o.quality === "bitrate" ? o.mbps * 1e6 : px * ({ best: 0.2, high: 0.12, medium: 0.07, low: 0.04 }[o.quality] ?? 0.1) * (o.vcodec === "h265" ? 0.6 : 1);
    } else vb = px * ({ prores_hq: 3.54, prores: 2.37, prores_lt: 1.64, dnxhr_hq: 3.5 }[o.vcodec] ?? 2.5);
  }
  if (o.audio) ab = o.acodec === "aac" ? o.abr * 1000 : o.rate * (o.acodec === "pcm24" ? 24 : 16) * o.channels;
  return ((vb + ab) * seconds) / 8;
}
const sizeText = (b) => (b >= 1024 ** 3 ? (b / 1024 ** 3).toFixed(1) + " GB" : Math.max(1, Math.round(b / 1024 ** 2)) + " MB");

export class ExportPage {
  constructor({ store, layout, jobsBar, cmds, info }) {
    this.store = store; this.layout = layout; this.jobsBar = jobsBar; this.info = info;
    this.el = { set: document.getElementById("rsettings"), queue: document.getElementById("rqueue"), sum: document.getElementById("rsummary") };
    this.d = deliverOf(JSON.parse(localStorage.getItem("etm-deliver") || "{}"));
    this.dir = localStorage.getItem("etm-deliver-dir") || "";
    try { this.open = new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '["video","audio"]')); } catch { this.open = new Set(["video", "audio"]); }
    this.mode = "single"; this.useIO = false; this.name = "";
    this.jobs = []; this.sel = new Set(); this.run = null; this.last = null;
    this.defDir = ""; this.local = false;
    store.on("load", () => this.load());
    store.on("change", () => { if (this.on()) { this.renderSettings(); this.renderSummary(); } });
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
    this.name = p.name || "ET-MOTION"; this.last = null;
    try { this.jobs = JSON.parse(localStorage.getItem("etm-rq-" + p.id) || "[]"); } catch { this.jobs = []; }
    for (const j of this.jobs) if (j.status === "running") j.status = "stopped";
    try { const r = await get(`/api/projects/${p.id}/export-dir`); this.defDir = r.dir; this.local = r.local; } catch { /* offline */ }
    this.render();
  }
  saveJobs() { const p = this.store.project; if (p) localStorage.setItem("etm-rq-" + p.id, JSON.stringify(this.jobs)); }
  setD(patch) {
    this.d = deliverOf({ ...this.d, ...patch });
    localStorage.setItem("etm-deliver", JSON.stringify(this.d));
    this.renderSettings(); this.renderSummary();
  }
  size(res = this.d.res) {
    const { width, height } = this.store.project.settings;
    const H = Math.min(Number(res) || height, height);
    return { W: Math.round((H * width) / height / 2) * 2, H: Math.round(H / 2) * 2 };
  }
  io() { const io = this.store.project?.io; return io && io.out > io.in ? [io.in, io.out] : null; }

  render() { if (!this.on() || !this.store.project) return; this.renderSettings(); this.renderSummary(); this.renderQueue(); }

  // ---------- Destinations and Settings ----------
  renderSettings() {
    const box = this.el.set; if (!box || !this.store.project) return;
    const ae = document.activeElement;
    if (ae && box.contains(ae) && ae.tagName === "INPUT" && ae.type === "text") return;   // typing a name
    const p = this.store.project, d = this.d, fps = p.settings.fps;
    const row = (name, ...ctl) => h("div", { class: "xp-row" }, h("span", { class: "xp-lbl" }, name), h("span", { class: "xp-ctl" }, ...ctl));
    const sel = (value, opts, on) => { const s = h("select", {}, ...opts.map(([v, txt, dis]) => h("option", { value: v, selected: String(v) === String(value), disabled: !!dis }, txt))); s.onchange = () => on(s.value); return s; };
    const tog = (on, set, title = "") => { const cb = h("input", { type: "checkbox", checked: !!on }); cb.onchange = () => set(cb.checked); return h("label", { class: "switch", title, onclick: (e) => e.stopPropagation() }, cb, h("span")); };
    // a section like VIDEO / AUDIO: a line that opens and closes, with its own switch
    const section = (key, title, on, setOn, rows) => {
      const open = this.open.has(key);
      const head = h("div", { class: "xp-sec" + (open ? " open" : ""), onclick: () => {
        if (this.open.has(key)) this.open.delete(key); else this.open.add(key);
        localStorage.setItem(OPEN_KEY, JSON.stringify([...this.open])); this.renderSettings();
      } }, h("span", { class: "xp-chev" }, "›"), h("span", { class: "xp-sec-t" }, title), setOn ? tog(on, setOn) : null);
      return h("div", { class: "xp-sec-w" }, head, open ? h("div", { class: "xp-sec-b" + (on === false ? " off" : "") }, ...rows) : null);
    };

    // the destinations: the media file (the only one here)
    const dest = h("div", { class: "xp-dest" },
      h("div", { class: "xp-dhead" }, t("destinations")),
      h("div", { class: "xp-ditem on" }, h("span", { class: "xp-dico" }, "⤓"), h("span", { class: "xp-dname" }, t("mediaFile")), h("span", { class: "xp-dcheck" }, "✓")));

    const nameIn = h("input", { type: "text", value: this.name, dir: "auto", class: "xp-name" });
    nameIn.addEventListener("input", () => { this.name = nameIn.value; this.renderSummary(); });
    nameIn.addEventListener("change", () => { this.name = nameIn.value.trim() || p.name; this.renderSettings(); this.renderSummary(); });
    nameIn.addEventListener("keydown", (e) => e.stopPropagation());
    const where = this.dir || this.defDir;
    const dirBtn = h("button", { class: "xp-link", dir: "ltr", title: this.local ? t("browseBtn") + "…" : t("onlyOnPc"), disabled: !this.local, onclick: async () => {
      const r = await browse({ title: t("location"), mode: "folder", start: where });
      if (r?.folder) { this.dir = r.folder; localStorage.setItem("etm-deliver-dir", r.folder); this.renderSettings(); }
    } }, where || "…");
    const cur = presetOf(d);
    const presetSel = sel(cur, PRESETS.map((pr) => [pr.id, t("ps_" + pr.id)]), (v) => { const pr = PRESETS.find((x) => x.id === v); if (pr?.d) this.setD({ ...pr.d, video: true, audio: true }); else this.setD({}); });

    const heights = [...new Set([p.settings.height, 2160, 1440, 1080, 720, 540])].filter((x) => x <= p.settings.height).sort((a, b) => b - a);
    const vrows = [
      row(t("codec"), sel(d.vcodec, Object.keys(CODECS).filter((k) => CODECS[k].formats.includes(d.format)).map((k) => [k, t("vc_" + k)]), (v) => this.setD({ vcodec: v }))),
      row(t("resolution"), sel(d.res && d.res < p.settings.height ? d.res : 0, heights.map((H) => { const s = this.size(H); return [H === p.settings.height ? 0 : H, `${s.W}×${s.H}` + (H === p.settings.height ? ` (${t("sameAsTimeline")})` : "")]; }), (v) => this.setD({ res: Number(v) }))),
      row(t("frameRate"), sel(d.fps, FPS_LIST.map((f) => [f, fpsText(f, fps)]), (v) => this.setD({ fps: Number(v) }))),
    ];
    if (CODECS[d.vcodec].quality) {
      vrows.push(row(t("quality"), sel(d.quality, QUALITIES.map((q) => [q, t("q_" + q)]), (v) => this.setD({ quality: v }))));
      if (d.quality === "bitrate") {
        const mb = h("input", { type: "number", min: 1, max: 400, step: 1, value: d.mbps, class: "xp-num" });
        mb.onchange = () => this.setD({ mbps: Number(mb.value) });
        mb.addEventListener("keydown", (e) => e.stopPropagation());
        vrows.push(row(t("bitrate"), mb, h("span", { class: "dim small" }, "Mb/s")));
      }
    }
    const fmt = d.video ? d.format : "mov";
    const arows = [row(t("codec"), sel(d.acodec, Object.keys(ACODECS).map((k) => [k, t("ac_" + k), !ACODECS[k].formats.includes(fmt)]), (v) => this.setD({ acodec: v })))];
    if (d.acodec === "aac") arows.push(row(t("bitrate"), sel(d.abr, ABITRATES.map((b) => [b, b + " kb/s"]), (v) => this.setD({ abr: Number(v) }))));
    arows.push(row(t("sampleRate"), sel(d.rate, RATES.map((r) => [r, r + " Hz"]), (v) => this.setD({ rate: Number(v) }))),
      row(t("channels"), sel(d.channels, [[2, t("stereo")], [1, t("mono")]], (v) => this.setD({ channels: Number(v) }))));
    if (!d.video) arows.push(h("div", { class: "hint xp-hint" }, t("audioOnlyHelp")));
    const grows = [
      row(t("onePerClip"), tog(this.mode === "clips", (v) => { this.mode = v ? "clips" : "single"; this.renderSettings(); this.renderSummary(); }, t("individualClips"))),
      this.mode === "clips" ? row(t("fileNameUses"), sel(d.naming, [["custom", t("customName")], ["source", t("sourceName")]], (v) => this.setD({ naming: v }))) : null,
      row(t("uniqueNames"), tog(d.unique, (v) => this.setD({ unique: v }))),
    ];

    const settings = h("div", { class: "xp-set" },
      h("div", { class: "xp-shead" }, h("span", { class: "dim" }, t("settingsWord") + ":"), h("b", {}, t("mediaFile"))),
      h("div", { class: "xp-top" },
        row(t("fileName"), nameIn),
        row(t("location"), dirBtn),
        row(t("preset"), presetSel),
        row(t("format"), sel(d.format, FORMATS.map((f) => [f, f === "mov" ? "QuickTime (MOV)" : "MP4"]), (v) => this.setD({ format: v, vcodec: CODECS[d.vcodec].formats.includes(v) ? d.vcodec : "h264" })))),
      section("video", t("video"), d.video, (v) => this.setD({ video: v }), vrows),
      section("audio", t("audio"), d.audio, (v) => this.setD({ audio: v }), arows),
      section("general", t("generalWord"), null, null, grows));
    box.replaceChildren(h("div", { class: "xp" },
      h("div", { class: "xp-srcline" }, h("span", { class: "dim" }, t("source") + ":"), h("span", { class: "xp-srcname", dir: "auto" }, "▦ " + p.name)),
      h("div", { class: "xp-cols" }, dest, settings)));
  }

  // ---------- Range, Source / Output, Export ----------
  renderSummary() {
    const box = this.el.sum; if (!box || !this.store.project) return;
    const p = this.store.project, d = this.d, fps = p.settings.fps, io = this.io();
    const items = this.items(), sz = this.size();
    const len = items.reduce((s, it) => s + (it.range ? it.range[1] - it.range[0] : this.store.end()), 0);
    const rangeSel = h("select", {}, h("option", { value: "all", selected: !(this.useIO && io) }, t("entireTimeline")), h("option", { value: "io", selected: !!(this.useIO && io), disabled: !io }, t("inOutRange")));
    rangeSel.onchange = () => { this.useIO = rangeSel.value === "io"; this.renderSummary(); };
    const audioIn = `48000 Hz · ${t("stereo")}`;
    const src = h("div", { class: "xp-info" },
      h("div", { class: "xp-ih" }, t("source") + ": ", h("span", { dir: "auto" }, p.name)),
      h("div", {}, h("span", { class: "xp-k" }, t("video") + ":"), h("span", { dir: "ltr" }, `${p.settings.width}×${p.settings.height} · ${fps} fps · ${fmtTime(this.store.end())}`)),
      h("div", {}, h("span", { class: "xp-k" }, t("audio") + ":"), h("span", { dir: "ltr" }, audioIn)));
    const vOut = d.video ? `${t("vc_" + d.vcodec)} · ${sz.W}×${sz.H} · ${d.fps || fps} fps` + (CODECS[d.vcodec].quality ? " · " + (d.quality === "bitrate" ? `${d.mbps} Mb/s` : t("q_" + d.quality)) : "") + (this.local ? "" : "") : "—";
    const aOut = d.audio ? (d.acodec === "aac" ? `AAC · ${d.abr} kb/s` : d.acodec === "pcm24" ? "PCM 24-bit" : "PCM 16-bit") + ` · ${d.rate} Hz · ${d.channels === 1 ? t("mono") : t("stereo")}` : "—";
    const out = h("div", { class: "xp-info" },
      h("div", { class: "xp-ih" }, t("outputWord")),
      h("div", {}, h("span", { class: "xp-k" }, t("video") + ":"), h("span", { dir: "ltr" }, vOut)),
      h("div", {}, h("span", { class: "xp-k" }, t("audio") + ":"), h("span", { dir: "ltr" }, aOut)),
      h("div", {}, h("span", { class: "xp-k" }, t("estSize") + ":"), h("span", { dir: "ltr" }, "≈ " + sizeText(estimateBytes(d, { ...sz, fps }, len)))),
      h("div", { class: "dim small", dir: "auto" }, (this.mode === "clips" ? t("nFilesOut", { n: items.length }) + " · " : "") + fmtTime(len) + " · " + (items[0] ? items[0].name + deliverExt(d) : "")));
    // progress, or how the last export went
    const status = h("div", { class: "xp-status" });
    if (this.run) {
      status.append(h("div", { class: "xp-bar" }, h("i")), h("div", { class: "xp-ptext small" }, t("renderingNow")),
        h("button", { class: "danger small", onclick: () => this.stop() }, "■ " + t("stop")));
    } else if (this.last) {
      const L = this.last;
      status.append(h("div", { class: L.ok ? "xp-ok" : "xp-err" }, L.ok ? "✓ " + t("exportDone") : (L.stopped ? t("renderStopped") : t("exportFailed") + (L.error ? ": " + L.error : ""))));
      if (L.ok && L.files?.length && this.local) status.append(h("button", { class: "small", onclick: () => post(`/api/projects/${p.id}/reveal-file`, { file: L.files[L.files.length - 1] }).catch((e) => toast(e.message, "error")) }, t("openInFolder")));
    }
    const canGo = !this.run && items.length && (d.video || d.audio);
    box.replaceChildren(h("div", { class: "xp-sum" },
      h("div", { class: "xp-range" }, h("span", { class: "xp-k" }, t("range")), rangeSel),
      h("div", { class: "xp-infos" }, src, out),
      h("div", { class: "xp-foot" }, status, h("button", { class: "primary xp-go", disabled: !canGo, onclick: () => this.exportNow() }, t("export")))));
    this.drawProgress();
  }

  // The files one export makes: the whole range, or one per clip of the lowest video track.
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

  makeJob() {
    const items = this.items();
    if (!items.length) { toast(t("nothingToRender"), "error"); return null; }
    const p = this.store.project;
    const n = this.jobs.reduce((m, j) => Math.max(m, j.n || 0), 0) + 1;
    return {
      id: "rj" + Date.now().toString(36), n, project: p.name, preset: presetOf(this.d), d: this.d, res: this.d.res || p.settings.height, dir: this.dir || "",
      summary: deliverSummary(this.d, { ...this.size(), fps: p.settings.fps }, t), items, status: "queued", done: 0, files: [],
    };
  }
  // The Export button: this export, now.
  async exportNow() {
    if (this.run) return;
    const job = this.makeJob(); if (!job) return;
    this.last = null;
    await this.runJobs([job]);
    this.last = { ok: job.status === "done", stopped: job.status === "stopped", error: job.error, files: job.files };
    this.renderSummary();
  }
  addJob() {
    const job = this.makeJob(); if (!job) return;
    this.jobs.push(job);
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
    const spent0 = (Date.now() - r.t0) / 1000;
    const left0 = p > 0.01 && spent0 > 3 ? fmtTime((spent0 / p) * (1 - p)) : "--:--";
    const sum = this.el.sum;
    if (sum) {
      sum.querySelectorAll(".xp-bar i").forEach((i) => { i.style.width = (p * 100).toFixed(1) + "%"; });
      const pt = sum.querySelector(".xp-ptext");
      if (pt) pt.textContent = `${t("renderingNow")} ${Math.round(p * 100)}% · ${t("timeLeft", { t: left0 })}` + (r.step ? ` · ${r.step}` : "");
    }
    const el = this.el.queue; if (!el) return;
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
    await this.runJobs(list);
  }

  // Renders the jobs one by one (progress under the picture and in the queue); Stop stops them.
  async runJobs(list) {
    if (this.run) return;
    const pid = this.store.project.id;
    this.run = { stop: false, cur: null, job: null, t0: Date.now(), total: list.reduce((n, j) => n + j.items.length - (j.done || 0), 0), doneItems: 0, itemP: 0, step: "" };
    const tick = setInterval(() => this.drawProgress(), 1000);
    try {
      for (const job of list) {
        if (this.run.stop) break;
        this.run.job = job.id; this.run.itemP = 0;
        job.status = "running"; job.error = null; job.files = job.files || []; job.done = job.done || 0;
        this.saveJobs(); this.renderQueue(); this.renderSummary();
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
        this.saveJobs(); this.renderQueue(); this.renderSummary();
      }
    } finally {
      clearInterval(tick);
      const stopped = this.run.stop, n = list.filter((j) => j.status === "done").length;
      this.run = null;
      this.renderQueue(); this.renderSummary();
      if (list.length === 1 && !stopped) toast(list[0].status === "done" ? t("exportDone") : t("exportFailed"), list[0].status === "done" ? "ok" : "error");
      else toast(stopped ? t("renderStopped") : t("renderAllDone", { n }), stopped ? "info" : "ok");
    }
  }
  stop() {
    if (!this.run) return;
    this.run.stop = true;
    if (this.run.cur) post(`/api/jobs/${this.run.cur}/cancel`).catch(() => {});
    this.drawProgress();
  }
}
