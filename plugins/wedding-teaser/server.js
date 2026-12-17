// Wedding Teaser plugin, server side: one job that imports and scans the footage, shortens the
// song on the beat, plans the edit (plan.js) and writes it into the project's timeline.
import fs from "node:fs";
import path from "node:path";
import { planTeaser } from "./plan.js";
import { TEASER_LOOK } from "../../web/js/grade.js";

export function register(api) {
  const { projects, jobs, media, music, util } = api;
  const teaserDir = (pid) => path.join(api.projectDir(pid), "teaser");

  api.route("POST", "make", async ({ body }) => {
    const b = body || {};
    const pid = String(b.project || "");
    const proj = projects.load(pid);                      // throws 404 for an unknown project
    const folders = (b.folders || []).map(String).filter(Boolean);
    const musicFile = String(b.music || "");
    if (!folders.length) throw Object.assign(new Error("Choose at least one footage folder."), { status: 400 });
    if (!musicFile || !fs.existsSync(musicFile)) throw Object.assign(new Error("Choose the music."), { status: 400 });
    const opts = {
      target: util.clamp(Number(b.target) || 90, 30, 240),
      names: String(b.names ?? "").slice(0, 60), date: String(b.date ?? "").slice(0, 40), studio: String(b.studio ?? "").slice(0, 60),
      mono1: String(b.mono1 ?? "").slice(0, 8), mono2: String(b.mono2 ?? "").slice(0, 30),
      bars: b.bars !== false, look: b.look !== false, // 25 fps: 50p footage at 50% speed is real slow motion (every frame used once)
      fps: [24, 25, 30].includes(Number(b.fps)) ? Number(b.fps) : 25,
    };

    const job = jobs.start("teaser", "Wedding teaser", async (job) => {
      // 1. footage: every video below the chosen folders
      job.progress(0, "…");
      const files = [];
      for (const f of folders) {
        try {
          if (fs.statSync(f).isDirectory()) files.push(...media.listMediaFiles(f, ["video"]));
          else files.push(f);
        } catch { /* gone */ }
      }
      if (!files.length) throw new Error("No video files in the chosen folders.");
      const vids = await api.importFiles(pid, files, job, { from: 0.02, to: 0.85 });

      // 2. music: beats, then one jump on the beat to the wanted length
      job.progress(0.86, path.basename(musicFile));
      const analysis = await music.analyzeMusic(musicFile, { signal: job.signal });
      const key = util.hash([musicFile, fs.statSync(musicFile).mtimeMs, opts.target]);
      const out = path.join(teaserDir(pid), `teaser_music_${opts.target}s_${key.slice(0, 6)}.wav`);
      const fit = fs.existsSync(out) && util.readJson(out + ".json")
        ? util.readJson(out + ".json")
        : await music.fitMusic(musicFile, analysis, opts.target, out, { signal: job.signal });
      util.writeJson(out + ".json", fit);
      job.progress(0.9, "♪");
      const [musicMedia] = await api.importFiles(pid, [out], job, { from: 0.9, to: 0.93 });

      // 3. the edit
      job.progress(0.94, "✂");
      const videos = vids.filter((m) => m.kind === "video").map((m) => ({ media: m, scan: media.loadScan(api.dataDir, m.key) }));
      let plan;
      try {
        plan = planTeaser({ videos, fit, analysis, levelAt: media.levelAt, opts });
      } catch (e) {
        if (e.code === "few_moments") throw new Error(`Only ${e.count} usable moments were found. Add more footage.`);
        throw e;
      }
      util.writeJson(path.join(teaserDir(pid), "moments.json"), { made: Date.now(), sections: plan.sections, moments: plan.moments });

      // 4. into the project
      let before = null;
      await projects.update(pid, (p) => {
        before = JSON.parse(JSON.stringify(p));
        const track = (id, kind, name) => {
          let t = p.tracks.find((x) => x.id === id);
          if (!t) { t = { id, kind, name, clips: [] }; p.tracks.push(t); }
          return t;
        };
        const id = () => util.newId("c");
        track("v1", "video", "V1").clips = plan.v1.map((c) => ({ id: id(), ...c, sound: false }));
        track("fx", "overlay", "FX").clips = plan.lights.map((l) => ({ id: id(), type: "light", ...l }));
        track("t1", "overlay", "T").clips = plan.titles.map((t) => (t.style === "monogram"
          ? { id: id(), type: "title", style: "monogram", text1: opts.mono1, text2: opts.mono2, start: t.start, dur: t.dur }
          : { id: id(), type: "title", style: "end", text1: opts.names, text2: opts.date, text3: opts.studio, start: t.start, dur: t.dur }));
        track("m1", "music", "M").clips = musicMedia ? [{ id: id(), media: musicMedia.id, start: 0, dur: plan.end, in: 0, vol: 0 }] : [];
        p.markers = fit.beats.filter((t) => t <= plan.end);
        p.settings.fps = plan.fps;
        p.settings.bars = { on: opts.bars, pct: 9 };
        if (opts.look) p.settings.look = { ...TEASER_LOOK, lut: p.settings.look?.lut || "" };
        p.plugins = p.plugins || {};
        p.plugins["wedding-teaser"] = { ...opts, folders, music: musicFile, made: Date.now(), bpm: fit.bpm, jump: fit.jump, sections: plan.sections.length };
      });
      util.writeJson(path.join(teaserDir(pid), "before.json"), before);
      return {
        shots: plan.v1.length, seconds: plan.end, sections: plan.sections.length, bpm: fit.bpm, problems: plan.problems,
        moments: plan.moments.length,
      };
    }, { project: pid });
    return { job: job.id };
  });

  // Every usable moment of the footage (with its story section), for swapping a shot.
  api.route("GET", "moments", ({ query }) => {
    const pid = query.get("project") || "";
    projects.load(pid);
    const data = util.readJson(path.join(teaserDir(pid), "moments.json"));
    if (!data) return { moments: [], sections: [] };
    return { sections: data.sections, moments: data.moments };
  });

  // The timeline as it was before the last teaser was made (to undo a whole teaser).
  api.route("GET", "before", ({ query }) => {
    const pid = query.get("project") || "";
    projects.load(pid);
    return util.readJson(path.join(teaserDir(pid), "before.json")) || null;
  });
}
