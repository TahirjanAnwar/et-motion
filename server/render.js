// Export: renders the timeline with FFmpeg.
// 1) Every clip (or gap) becomes a segment file with its speed, push-in, grade, overlays and bars,
//    exactly N frames long. Segments are cached by their settings, so after a small change only the
//    changed shots are rendered again.
// 2) The sound (music with ducking, camera sound, extra sounds) is mixed into one WAV and set to -14 LUFS.
// 3) The segments are joined without re-encoding and the sound is added.
// Overlay frames (light leaks, titles) are drawn by the page with the same code as the preview and
// uploaded as PNGs (cache/ov_<key>/000123.png, numbered by timeline frame).
import fs from "node:fs";
import path from "node:path";
import { run, ffmpegPath, hasNvenc, hash, clamp, readJson } from "./util.js";
import { gradeStack, bakeLut, cubeText, spatial, stackLuts, sharpenAmount, parseCube, TRANSITIONS, motionOf, hasMotion, vignetteAt } from "../web/js/grade.js";
import { transitionWindows, trackGain } from "../web/js/edit.js";
import { loadScan, levelAt } from "./media.js";
import { soundRanges, duckGain } from "../web/js/sound.js";
import { overlayClips } from "../web/js/fx.js";

export { soundRanges, duckGain };

export const RENDER_VERSION = 2;
export const PUSH_ZOOM = 0.07;

export function outputSize(project, res) {
  const { width, height } = project.settings;
  const H = Math.min(Number(res) || height, height);
  const W = Math.round((H * width) / height / 2) * 2;
  return { W, H: Math.round(H / 2) * 2 };
}

export function timelineEnd(project) {
  let end = 0;
  for (const tr of project.tracks) for (const c of tr.clips) end = Math.max(end, c.start + c.dur);
  return end;
}

// Overlay clips decide which frames need an overlay picture, and the key of that picture set.
export function overlayPlan(project, res) {
  const fps = project.settings.fps;
  const { W, H } = outputSize(project, res);
  const clips = overlayClips(project);
  const frames = new Set();
  for (const c of clips) {
    const f0 = Math.round(c.start * fps), f1 = Math.round((c.start + c.dur) * fps);
    for (let f = f0; f < f1; f++) frames.add(f);
  }
  const strip = clips.map(({ id, sel, ...rest }) => rest);
  const key = hash({ v: RENDER_VERSION, strip, W, H, fps });
  return { key, W, H, fps, frames: [...frames].sort((a, b) => a - b) };
}

export function overlayDir(projectDir, key) { return path.join(projectDir, "cache", `ov_${key}`); }

export function missingOverlayFrames(projectDir, plan) {
  const dir = overlayDir(projectDir, plan.key);
  const have = new Set(fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(".png")).map((n) => parseInt(n, 10)) : []);
  return plan.frames.filter((f) => !have.has(f));
}

const pad6 = (n) => String(n).padStart(6, "0");

function encoderArgs(H, master) {
  const gpu = hasNvenc();
  if (master && H >= 1440) {
    return gpu
      ? ["-c:v", "hevc_nvenc", "-preset", "p6", "-tune", "hq", "-rc", "vbr", "-cq", "16", "-b:v", "0", "-maxrate", "180M", "-bufsize", "360M", "-profile:v", "main10", "-pix_fmt", "p010le", "-tag:v", "hvc1"]
      : ["-c:v", "libx265", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1"];
  }
  const cq = master ? "17" : "23";
  return gpu
    ? ["-c:v", "h264_nvenc", "-preset", master ? "p6" : "p4", "-rc", "vbr", "-cq", cq, "-b:v", "0", "-pix_fmt", "yuv420p"]
    : ["-c:v", "libx264", "-preset", master ? "medium" : "veryfast", "-crf", master ? "16" : "22", "-pix_fmt", "yuv420p"];
}

// Splits V1 into clip, transition and gap segments on the frame grid.
export function videoSegments(project) {
  const fps = project.settings.fps;
  const end = Math.round(timelineEnd(project) * fps);
  const vt = project.tracks.find((t) => t.kind === "video");
  const v1 = (vt && !vt.hide ? vt.clips : []).slice().sort((a, b) => a.start - b.start);
  const wins = transitionWindows(v1, fps);
  const segs = [];
  let f = 0;
  for (const c of v1) {
    let f0 = Math.max(f, Math.round(c.start * fps)), f1 = Math.round((c.start + c.dur) * fps);
    const tin = wins.find((w) => w.b === c), tout = wins.find((w) => w.a === c);
    if (tin) f0 = Math.max(f0, tin.f1);
    if (tout) f1 = Math.min(f1, tout.f0);
    if (f0 > f && !tin) segs.push({ f0: f, f1: f0, clip: null });
    if (f1 > f0) segs.push({ f0, f1, clip: c });
    f = Math.max(f, f1);
    if (tout && tout.f1 > tout.f0) { segs.push({ f0: tout.f0, f1: tout.f1, clip: c, next: tout.b, trans: tout.type }); f = tout.f1; }
  }
  if (end > f) segs.push({ f0: f, f1: end, clip: null });
  return segs;
}

// Bakes the colour of a grade stack into <project>/cache/grades/<hash>.cube (relative path for FFmpeg).
function gradeCube(projectDir, stack) {
  const fns = stack.length ? bakeLut(stack, (p) => {
    if (!fs.existsSync(p)) throw new Error("LUT file not found: " + p);
    return parseCube(fs.readFileSync(p, "utf8"));
  }) : null;
  if (!fns) return "";
  const text = cubeText(fns);
  const name = hash(text) + ".cube";
  const dst = path.join(projectDir, "cache", "grades", name);
  if (!fs.existsSync(dst)) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, text); }
  return "cache/grades/" + name;
}

// A vignette mask (8-bit, dithered) as a raw grey picture; returns its relative path.
function vignetteMask(projectDir, vig, W, H) {
  const name = hash({ vig, W, H }) + ".gray";
  const dst = path.join(projectDir, "cache", "vig", name);
  if (!fs.existsSync(dst)) {
    const buf = Buffer.alloc(W * H);
    let seed = 7;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const k = vignetteAt(vig, (x + 0.5) / W, (y + 0.5) / H, W / H);
      buf[y * W + x] = Math.max(0, Math.min(255, Math.floor(k * 255 + (seed / 0x7fffffff))));
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);
  }
  return "cache/vig/" + name;
}

// Runs of consecutive overlay frames inside [f0, f1).
function overlayRuns(have, f0, f1) {
  const runs = [];
  let s = -1;
  for (let f = f0; f <= f1; f++) {
    const on = f < f1 && have.has(f);
    if (on && s < 0) s = f;
    if (!on && s >= 0) { runs.push([s, f]); s = -1; }
  }
  return runs;
}

// Filters for one clip from timeline frame f0, N frames long. Adds its inputs to args and returns
// the filter text ending in [out].
function clipChain(o, clip, f0, N, args, out) {
  const { project, projectDir, W, H, fps, look } = o;
  const media = project.media[clip.media];
  const D = N / fps;
  const idx = args.filter((a) => a === "-i").length;
  const speed = clip.speed || 1;
  const parts = [];
  if (!media || media.kind === "audio") {
    return `color=c=black:s=${W}x${H}:r=${fps}:d=${D.toFixed(4)},format=yuv444p10le[${out}]`;
  }
  if (!fs.existsSync(media.path)) throw new Error("Missing file: " + media.path);
  if (media.kind === "image") {
    args.push("-loop", "1", "-framerate", String(fps), "-t", (D + 0.5).toFixed(4), "-i", media.path);
    parts.push(`[${idx}:v]setpts=PTS-STARTPTS`);
  } else {
    let ss = clip.in + (f0 / fps - clip.start) * speed;
    const pre = ss < 0 ? -ss / speed : 0;               // a transition that starts before the source
    ss = Math.max(0, ss);
    if (hasNvenc()) args.push("-hwaccel", "cuda");
    args.push("-ss", ss.toFixed(4), "-t", ((D - pre) * speed + 2 / (media.fps || fps)).toFixed(4), "-i", media.path);
    parts.push(`[${idx}:v]setpts=(PTS-STARTPTS)/${speed}`);
    if (pre > 0) parts.push(`tpad=start_mode=clone:start_duration=${pre.toFixed(4)}`);
  }
  parts.push(`fps=${fps}`, `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic`, `crop=${W}:${H}`);
  if (clip.push) {
    const t0 = (f0 / fps - clip.start).toFixed(4);
    parts.push(`scale=w='2*trunc(${W}*(1+${PUSH_ZOOM}*clip((t+${t0})/${clip.dur.toFixed(4)},0,1))/2)':h=-2:eval=frame:flags=bicubic`, `crop=${W}:${H}`);
  }
  const stack = gradeStack(look, clip.grade);
  const sp = spatial(stack);
  if (sp.sharpen) parts.push(`unsharp=5:5:${sharpenAmount(sp.sharpen).toFixed(3)}:5:5:0`);
  const cube = gradeCube(projectDir, stack);
  const opacity = (clip.opacity ?? 100) / 100;
  if (cube || opacity < 1) {
    parts.push("format=gbrp16le");
    if (cube) parts.push(`lut3d=file=${cube}:interp=tetrahedral`);
    if (opacity < 1) parts.push(`colorchannelmixer=rr=${opacity}:gg=${opacity}:bb=${opacity}`);
  }
  parts.push(`tpad=stop_mode=clone:stop_duration=${(D + 1).toFixed(3)}`, `trim=end_frame=${N}`, "setpts=PTS-STARTPTS");
  let graph = parts.join(",");
  let last;
  if (hasMotion(clip)) {
    const m = motionOf(clip), k = H / project.settings.height;
    const sw = Math.max(2, Math.round((W * m.scale) / 100 / 2) * 2), sh = Math.max(2, Math.round((H * m.scale) / 100 / 2) * 2);
    graph += `,format=yuva444p10le,scale=${sw}:${sh}:flags=bicubic`;
    if (m.rot) graph += `,rotate=a=${((m.rot * Math.PI) / 180).toFixed(6)}:ow='rotw(${((m.rot * Math.PI) / 180).toFixed(6)})':oh='roth(${((m.rot * Math.PI) / 180).toFixed(6)})':c=none`;
    graph += `[${out}m];color=c=black:s=${W}x${H}:r=${fps}:d=${D.toFixed(4)},format=yuv444p10le[${out}k];`;
    graph += `[${out}k][${out}m]overlay=x='(W-w)/2+${(m.x * k).toFixed(2)}':y='(H-h)/2+${(m.y * k).toFixed(2)}':format=yuv444p10:eof_action=pass,format=yuv444p10le`;
    last = true;
  } else graph += ",format=yuv444p10le";
  if (sp.vig) {
    const mask = vignetteMask(projectDir, sp.vig, W, H);
    const mi = args.filter((a) => a === "-i").length;
    args.push("-f", "rawvideo", "-pix_fmt", "gray", "-s", `${W}x${H}`, "-i", mask);
    graph += `[${out}v];[${mi}:v]loop=loop=${N}:size=1:start=0,setpts=N/(${fps}*TB),trim=end_frame=${N}[${out}a];` +
      `color=c=${sp.vig.amt < 0 ? "black" : "white"}:s=${W}x${H}:r=${fps}:d=${D.toFixed(4)},format=yuva444p[${out}c];` +
      `[${out}c][${out}a]alphamerge[${out}w];[${out}v][${out}w]overlay=format=yuv444p10:eof_action=pass,format=yuv444p10le`;
  }
  void last;
  return graph + `[${out}]`;
}

async function renderSegment(ctx, seg, o, signal) {
  const { project, projectDir, W, H, fps, master, ovDir, ovHave, look, bars } = o;
  const N = seg.f1 - seg.f0;
  const D = N / fps;
  const runs = ovDir ? overlayRuns(ovHave, seg.f0, seg.f1) : [];
  const desc = (c) => c ? { in: c.in, start: c.start, dur: c.dur, speed: c.speed, push: c.push, key: project.media[c.media]?.key, grade: c.grade, motion: c.motion, opacity: c.opacity } : null;
  const key = hash({
    v: RENDER_VERSION, W, H, fps, master, f0: seg.f0, N, bars, runs, ov: runs.length ? path.basename(ovDir) : "", look,
    clip: desc(seg.clip), next: desc(seg.next), trans: seg.trans || null,
  });
  const out = path.join(projectDir, "cache", "seg", `${key}.mp4`);
  if (fs.existsSync(out)) return out;
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const args = ["-hide_banner", "-v", "error", "-nostdin", "-y"];
  let graph;
  if (!seg.clip) graph = `color=c=black:s=${W}x${H}:r=${fps}:d=${D.toFixed(4)},format=yuv444p10le[base]`;
  else if (seg.next) {
    graph = clipChain(o, seg.clip, seg.f0, N, args, "la") + ";" + clipChain(o, seg.next, seg.f0, N, args, "lb") + ";" +
      `[la][lb]xfade=transition=${TRANSITIONS[seg.trans]?.[0] || "fade"}:duration=${D.toFixed(4)}:offset=0,format=yuv444p10le[base]`;
  } else graph = clipChain(o, seg.clip, seg.f0, N, args, "base");
  let last = "base";
  const firstOv = args.filter((a) => a === "-i").length;
  runs.forEach(([s, e], i) => {
    const idx = firstOv + i;
    args.push("-framerate", String(fps), "-start_number", String(s), "-i", path.join(ovDir, "%06d.png"));
    graph += `;[${idx}:v]trim=end_frame=${e - s},setpts=PTS-STARTPTS+${((s - seg.f0) / fps).toFixed(5)}/TB,format=rgba[o${i}]`;
    graph += `;[${last}][o${i}]overlay=eof_action=pass:repeatlast=0:format=yuv444p10[b${i}]`;
    last = `b${i}`;
  });
  const tail = [];
  if (bars?.on && bars.pct > 0) {
    const bh = Math.round((H * bars.pct) / 100);
    tail.push(`drawbox=x=0:y=0:w=iw:h=${bh}:color=black:t=fill`, `drawbox=x=0:y=ih-${bh}:w=iw:h=${bh}:color=black:t=fill`);
  }
  tail.push(master && H >= 1440 ? "format=yuv420p10le" : "format=yuv420p");
  graph += `;[${last}]${tail.join(",")}[v]`;
  const script = out + ".filter.txt";
  fs.writeFileSync(script, graph);
  args.push("-/filter_complex", script, "-map", "[v]", "-frames:v", String(N), "-an", "-r", String(fps),
    ...encoderArgs(H, master), "-g", String(fps * 2), "-video_track_timescale", String(fps * 1000), out + ".part.mp4");
  try {
    await run(ffmpegPath(), args, { cwd: projectDir, signal });
  } catch (e) {
    if (!args.includes("-hwaccel") || e.cancelled) throw e;
    while (args.includes("-hwaccel")) args.splice(args.indexOf("-hwaccel"), 2);   // the GPU could not decode: try on the CPU
    await run(ffmpegPath(), args, { cwd: projectDir, signal });
  }
  fs.renameSync(out + ".part.mp4", out);
  fs.rmSync(script, { force: true });
  return out;
}

function duckExpr(ranges, duckDb, ramp) {
  if (!ranges.length) return "";
  const g = Math.pow(10, duckDb / 20);
  const parts = ranges.map(([a, b]) => `clip(min((t-${(a - ramp / 2).toFixed(4)})/${ramp},(${(b + ramp / 2).toFixed(4)}-t)/${ramp}),0,1)`);
  const d = parts.reduce((acc, p) => (acc ? `max(${acc},${p})` : p), "");
  return `volume='1-${(1 - g).toFixed(5)}*${d}':eval=frame`;
}

const dbGain = (db) => `volume=${(db || 0).toFixed(2)}dB`;

async function mixSound(ctx, project, projectDir, T, signal) {
  const { duckDb = -10, ramp = 0.8 } = project.settings;
  const inputs = [];
  const chains = [];
  const ranges = soundRanges(project);
  const add = (file, opts) => { inputs.push({ file, ...opts }); return inputs.length - 1; };
  const fadeEdges = (c, a, b) => {
    const atStart = ranges.some(([x]) => Math.abs(x - a) < 0.02);
    const atEnd = ranges.some(([, y]) => Math.abs(y - b) < 0.02);
    const fi = atStart ? ramp / 2 : 1 / project.settings.fps, fo = atEnd ? ramp / 2 : 1 / project.settings.fps;
    return `afade=t=in:st=0:d=${fi.toFixed(3)},afade=t=out:st=${Math.max(0, c.dur - fo).toFixed(3)}:d=${fo.toFixed(3)}`;
  };
  // music (ducked)
  const tdb = (tr) => { const g = trackGain(project, tr); return g > 0 ? 20 * Math.log10(g) : null; };
  for (const t of project.tracks.filter((t) => t.kind === "music")) {
    const tg = tdb(t);
    for (const c of t.clips) {
      const m = project.media[c.media];
      if (!m || !fs.existsSync(m.path) || c.mute || tg === null) continue;
      const i = add(m.path, {});
      const f = [`atrim=start=${c.in.toFixed(4)}:duration=${c.dur.toFixed(4)}`, "asetpts=PTS-STARTPTS", "aresample=48000", "aformat=channel_layouts=stereo", dbGain((c.vol || 0) + tg)];
      if (c.fadeIn) f.push(`afade=t=in:st=0:d=${c.fadeIn}`);
      if (c.fadeOut) f.push(`afade=t=out:st=${Math.max(0, c.dur - c.fadeOut).toFixed(3)}:d=${c.fadeOut}`);
      f.push(`adelay=${Math.round(c.start * 1000)}:all=1`);
      const dx = duckExpr(ranges, duckDb, ramp);
      if (dx) f.push(dx);
      chains.push(`[${i}:a]${f.join(",")}`);
    }
  }
  // camera sound, level-matched to -20 dBFS (at most +6 dB louder)
  const vt = project.tracks.find((t) => t.kind === "video");
  const vg = tdb(vt);
  for (const c of vt?.clips || []) {
    const m = project.media[c.media];
    if (!c.sound || (c.speed || 1) !== 1 || !m?.audio || !fs.existsSync(m.path) || vg === null) continue;
    const sc = loadScan(ctx.dataDir, m.key);
    const lvl = sc ? levelAt(sc, c.in + c.dur / 2, c.dur / 2 + 0.5) : -20;
    const match = clamp(-20 - lvl, -12, 6);
    const i = add(m.path, { ss: c.in, t: c.dur + 0.1 });
    chains.push(`[${i}:a]atrim=duration=${c.dur.toFixed(4)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,${dbGain(match + (c.vol || 0) + vg)},${fadeEdges(c, c.start, c.start + c.dur)},adelay=${Math.round(c.start * 1000)}:all=1`);
  }
  // extra sounds (voiceover, effects)
  for (const t of project.tracks.filter((t) => t.kind === "audio")) {
    const tg = tdb(t);
    for (const c of t.clips) {
      const m = project.media[c.media];
      if (!m || c.mute || !fs.existsSync(m.path) || tg === null) continue;
      const i = add(m.path, { ss: c.in, t: c.dur + 0.1 });
      const f = [`atrim=duration=${c.dur.toFixed(4)}`, "asetpts=PTS-STARTPTS", "aresample=48000", "aformat=channel_layouts=stereo", dbGain((c.vol || 0) + tg), fadeEdges(c, c.start, c.start + c.dur), `adelay=${Math.round(c.start * 1000)}:all=1`];
      chains.push(`[${i}:a]${f.join(",")}`);
    }
  }
  const key = hash({ v: RENDER_VERSION, T, chains, files: inputs.map((x) => [x.file, x.ss, x.t]) });
  const mix = path.join(projectDir, "cache", `mix_${key}.wav`);
  if (!fs.existsSync(mix)) {
    fs.mkdirSync(path.dirname(mix), { recursive: true });
    const args = ["-hide_banner", "-v", "error", "-nostdin", "-y"];
    for (const x of inputs) {
      if (x.ss !== undefined) args.push("-ss", Math.max(0, x.ss).toFixed(4), "-t", x.t.toFixed(4));
      args.push("-i", x.file);
    }
    let graph;
    if (!chains.length) {
      args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
      graph = `[0:a]atrim=duration=${T.toFixed(4)}[a]`;
    } else {
      graph = chains.map((c, i) => `${c}[s${i}]`).join(";") + ";" +
        chains.map((_, i) => `[s${i}]`).join("") + `amix=inputs=${chains.length}:normalize=0:dropout_transition=0,apad,atrim=duration=${T.toFixed(4)}[a]`;
    }
    const script = mix + ".filter.txt";
    fs.writeFileSync(script, graph);
    args.push("-/filter_complex", script, "-map", "[a]", "-c:a", "pcm_s24le", mix + ".part.wav");
    await run(ffmpegPath(), args, { cwd: projectDir, signal });
    fs.renameSync(mix + ".part.wav", mix);
    fs.rmSync(script, { force: true });
  }
  // loudness: measure, then a fixed gain to -14 LUFS (a limiter catches the peaks)
  let lufs = null;
  if (chains.length) {
    const { stderr } = await run(ffmpegPath(), ["-hide_banner", "-nostdin", "-i", mix, "-af", "ebur128=framelog=quiet", "-f", "null", "-"], { signal });
    const m = /I:\s*(-?[\d.]+) LUFS/.exec(stderr.split("Summary:").pop() || "");
    lufs = m ? Number(m[1]) : null;
  }
  const gain = lufs !== null && lufs > -70 ? clamp(-14 - lufs, -20, 20) : 0;
  return { mix, gain, lufs };
}

// Renders the project. kind: "export" (master) or "preview" (small, fast).
export async function renderProject(ctx, project, projectDir, { res, ovKey, out, kind = "export" }, job) {
  const master = kind === "export";
  const { W, H } = outputSize(project, res);
  const fps = project.settings.fps;
  const T = timelineEnd(project);
  if (T <= 0) throw new Error("The timeline is empty.");
  const plan = overlayPlan(project, res);
  if (ovKey && ovKey !== plan.key) throw new Error("The overlays changed while rendering. Please try again.");
  let ovDir = null, ovHave = new Set();
  if (plan.frames.length) {
    const miss = missingOverlayFrames(projectDir, plan);
    if (miss.length) throw new Error(`${miss.length} overlay pictures are missing.`);
    ovDir = overlayDir(projectDir, plan.key);
    ovHave = new Set(plan.frames);
  }
  const segs = videoSegments(project);
  const total = segs.reduce((s, x) => s + x.f1 - x.f0, 0) || 1;
  const o = { project, projectDir, W, H, fps, master, ovDir, ovHave, look: project.settings.look, bars: project.settings.bars };
  const files = [];
  let doneFrames = 0;
  for (const seg of segs) {
    job.progress((doneFrames / total) * 0.9, `video ${Math.round((doneFrames / total) * 100)}%`);
    files.push(await renderSegment(ctx, seg, o, job.signal));
    doneFrames += seg.f1 - seg.f0;
  }
  job.progress(0.9, "sound");
  const { mix, gain, lufs } = await mixSound(ctx, project, projectDir, segs.length ? segs[segs.length - 1].f1 / fps : T, job.signal);
  const list = path.join(projectDir, "cache", `list_${hash(files)}.txt`);
  fs.writeFileSync(list, files.map((f) => `file 'seg/${path.basename(f)}'`).join("\n") + "\n");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const part = out.replace(/\.mp4$/i, "") + ".part.mp4";
  job.progress(0.95, "joining");
  await run(ffmpegPath(), ["-hide_banner", "-v", "error", "-nostdin", "-y", "-f", "concat", "-safe", "0", "-i", list, "-i", mix,
    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", `volume=${gain.toFixed(2)}dB,alimiter=limit=0.891:level=false`,
    "-c:a", "aac", "-b:a", master ? "320k" : "160k", "-movflags", "+faststart", "-t", (total / fps).toFixed(4), part],
  { cwd: projectDir, signal: job.signal });
  fs.renameSync(part, out);
  return { file: out, seconds: Math.round((total / fps) * 100) / 100, width: W, height: H, lufs: lufs === null ? null : Math.round((lufs + gain) * 10) / 10 };
}

// Removes cached segments and mixes not used for a while (keeps the cache from growing forever).
export function pruneCache(projectDir, keepDays = 14) {
  const dir = path.join(projectDir, "cache", "seg");
  if (!fs.existsSync(dir)) return;
  const old = Date.now() - keepDays * 86400000;
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n);
    try { if (fs.statSync(p).atimeMs < old) fs.rmSync(p); } catch { /* in use */ }
  }
}

export { readJson };
