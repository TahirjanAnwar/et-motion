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
import { gradeStack, bakeLut, cubeText, spatial, stackLuts, sharpenAmount, parseCube, TRANSITIONS, motionOf, hasMotion, cropOf, vignetteAt, colorStages, windowAt } from "../web/js/grade.js";
import { transitionWindows, edgeWindows, trackGain, videoTracks, lookFor, fitOf, timelineNodes } from "../web/js/edit.js";
import { colorFx, picFx } from "../web/js/effects.js";
import { picFxGraph } from "./fxrender.js";
import { motionKeyed, propExpr, keysOf, valueAt, fxKeyed, fxAt, liveParts, srcTimeOf, tlTimeOf, speedKeyed, realSpeed } from "../web/js/keyframes.js";
import { blendKind, lut2Expr } from "../web/js/blend.js";
import { loadScan, levelAt } from "./media.js";
import { soundRanges, duckGain } from "../web/js/sound.js";
import { afxFfmpeg } from "../web/js/audiofx.js";
import { stripFfmpeg } from "../web/js/strip.js";
import { hasVfx, vfxGraph, vfxImageKey } from "../web/js/vfx.js";
import { overlayClips, barsBox } from "../web/js/fx.js";
import { nestSounds } from "../web/js/nest.js";
import { stabOf, stabBox, stabAt } from "../web/js/stab.js";
import { deliverOf, deliverPlain, videoArgs, audioArgs, fpsArg } from "../web/js/deliver.js";
import { loadStab } from "./track.js";
import { maskInput } from "./maskrender.js";
import { hasMasks } from "../web/js/masks.js";
import { matteOf, eraseOf, matteLevels, seqIndex, skyOf, skyGains, skyFit, skyCentre, relightOf, lightParams, RAYS_N, RAYS_THR, RAYS_DECAY } from "../web/js/aifx.js";
import { seqMeta, seqDir } from "./matte.js";
import { skyPreset } from "./skies.js";
import { lightMaps, GAIN_SCALE } from "./light.js";
import { firstFrame } from "./frames.js";

export { soundRanges, duckGain };

export const RENDER_VERSION = 8;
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
    const a = Math.max(c.start, c.win?.[0] ?? -1), b = Math.min(c.start + c.dur, c.win?.[1] ?? Infinity);
    const f0 = Math.round(a * fps), f1 = Math.round(b * fps);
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

// Splits V1 into clip, transition and gap segments on the frame grid. Segments outside transitions are
// also cut where clips of the upper video tracks start or end, so a small change there renders little.
// Each segment lists the upper-track clips it shows (bottom first) with the frames they cover.
export function videoSegments(project) {
  const fps = project.settings.fps;
  const end = Math.round(timelineEnd(project) * fps);
  const vt = project.tracks.find((t) => t.kind === "video");
  const v1 = (vt && !vt.hide ? vt.clips : []).slice().sort((a, b) => a.start - b.start);
  const wins = transitionWindows(v1, fps), edges = edgeWindows(v1, fps);
  const base = [];
  let f = 0;
  for (const c of v1) {
    const s0 = Math.max(f, Math.round(c.start * fps));
    let f0 = s0, f1 = Math.round((c.start + c.dur) * fps);
    const tin = wins.find((w) => w.b === c), tout = wins.find((w) => w.a === c);
    const ein = edges.find((w) => w.clip === c && w.side === "in"), eout = edges.find((w) => w.clip === c && w.side === "out");
    if (tin) f0 = Math.max(f0, tin.f1);
    if (s0 > f && !tin) base.push({ f0: f, f1: s0, clip: null });
    if (ein && !tin && ein.f0 >= s0) { base.push({ f0: ein.f0, f1: ein.f1, clip: null, next: c, trans: ein.type }); f0 = Math.max(f0, ein.f1); }
    if (tout) f1 = Math.min(f1, tout.f0);
    else if (eout) f1 = Math.min(f1, eout.f0);
    if (f1 > f0) base.push({ f0, f1, clip: c });
    f = Math.max(f, f1, f0);
    if (tout && tout.f1 > tout.f0) { base.push({ f0: tout.f0, f1: tout.f1, clip: c, next: tout.b, trans: tout.type }); f = tout.f1; }
    else if (eout && eout.f1 > eout.f0 && eout.f0 >= f0) { base.push({ f0: eout.f0, f1: eout.f1, clip: c, next: null, trans: eout.type }); f = eout.f1; }
  }
  if (end > f) base.push({ f0: f, f1: end, clip: null });
  // the upper tracks as pieces: a clip, or a transition window (two clips, or one and nothing)
  const upper = [];
  for (const tr of videoTracks(project).slice(1)) {
    if (tr.hide) continue;
    const clips = tr.clips.slice().sort((a, b) => a.start - b.start);
    const tw = [
      ...transitionWindows(clips, fps).map((w) => ({ f0: w.f0, f1: w.f1, A: w.a, B: w.b, type: w.type })),
      ...edgeWindows(clips, fps).map((w) => ({ f0: w.f0, f1: w.f1, A: w.side === "out" ? w.clip : null, B: w.side === "in" ? w.clip : null, type: w.type })),
    ].filter((w) => w.f1 > w.f0).sort((x, y) => x.f0 - y.f0);
    const own = [];
    for (const w of tw) own.push({ track: tr, a: w.f0, b: w.f1, win: w });
    for (const c of clips) {
      const a = Math.round(c.start * fps), b = Math.round((c.start + c.dur) * fps);
      let s1 = a;
      for (const w of tw.filter((x) => x.f1 > a && x.f0 < b)) { if (w.f0 > s1) own.push({ clip: c, track: tr, a: s1, b: Math.min(w.f0, b) }); s1 = Math.max(s1, w.f1); }
      if (b > s1) own.push({ clip: c, track: tr, a: s1, b });
    }
    upper.push(...own.filter((u) => u.b > u.a).sort((x, y) => x.a - y.a));
  }
  const cuts = [...new Set(upper.flatMap((u) => [u.a, u.b]))].sort((x, y) => x - y);
  const segs = [];
  for (const sg of base) {
    const pts = sg.trans ? [] : cuts.filter((x) => x > sg.f0 && x < sg.f1);
    let s0 = sg.f0;
    for (const x of [...pts, sg.f1]) { segs.push({ ...sg, f0: s0, f1: x }); s0 = x; }
  }
  for (const sg of segs) sg.layers = upper.filter((u) => u.a < sg.f1 && u.b > sg.f0).map((u) => ({ ...u, a: Math.max(u.a, sg.f0), b: Math.min(u.b, sg.f1) }));
  return splitKeyedFx(segs.map(liveSeg), fps);
}

// Motion / Opacity switched off (the fx badge): the clips of a piece as they play.
function liveSeg(sg) {
  const L = (c) => (c ? liveParts(c) : c);
  return {
    ...sg, clip: L(sg.clip), next: L(sg.next),
    layers: (sg.layers || []).map((u) => ({ ...u, clip: L(u.clip), win: u.win ? { ...u.win, A: L(u.win.A), B: L(u.win.B) } : u.win })),
  };
}

// Effects with keys: one piece of the export has still settings, so a piece is cut where a keyed
// effect setting changes (frame by frame while it moves), and its clips get the settings of its first
// frame (fxAt; a transition piece: of its middle).
function splitKeyedFx(segs, fps) {
  const out = [];
  for (const sg of segs) {
    const clips = [sg.clip, sg.next, ...(sg.layers || []).flatMap((u) => [u.clip, u.win?.A, u.win?.B])].filter((c) => c && fxKeyed(c));
    if (!clips.length) { out.push(sg); continue; }
    // (keyed crop counts too: fxAt writes it into motion)
    const sig = (f) => JSON.stringify(clips.map((c) => { const z = fxAt(c, f / fps); return [z.fx, z.motion]; }));
    const cuts = [sg.f0];
    if (!sg.trans) { let prev = sig(sg.f0); for (let f = sg.f0 + 1; f < sg.f1; f++) { const s2 = sig(f); if (s2 !== prev) { cuts.push(f); prev = s2; } } }
    cuts.push(sg.f1);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const a = cuts[i], b = cuts[i + 1], tl = (sg.trans ? (a + b) / 2 : a) / fps;
      const fz = (c) => (c && fxKeyed(c) ? fxAt(c, tl) : c);
      out.push({
        ...sg, f0: a, f1: b, clip: fz(sg.clip), next: fz(sg.next),
        layers: (sg.layers || []).filter((u) => u.a < b && u.b > a).map((u) => ({ ...u, a: Math.max(u.a, a), b: Math.min(u.b, b), clip: fz(u.clip), win: u.win ? { ...u.win, A: fz(u.win.A), B: fz(u.win.B) } : u.win })),
      });
    }
  }
  return out;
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

// The shape of a Color page window as a gray picture (raw, W×H): how much of the node shows.
function windowMask(projectDir, win, W, H) {
  const name = hash({ win, W, H }) + ".gray";
  const dst = path.join(projectDir, "cache", "win", name);
  if (!fs.existsSync(dst)) {
    const buf = Buffer.alloc(W * H);
    let seed = 11;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const k = windowAt(win, (x + 0.5) / W, (y + 0.5) / H, W / H);
      buf[y * W + x] = Math.max(0, Math.min(255, Math.floor(k * 255 + (seed / 0x7fffffff))));
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);
  }
  return "cache/win/" + name;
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

// Writes a small text file into the project cache and returns its path for FFmpeg (relative).
function cacheText(projectDir, sub, text, ext) {
  const name = hash(text) + ext;
  const dst = path.join(projectDir, "cache", sub, name);
  if (!fs.existsSync(dst)) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, text); }
  return `cache/${sub}/${name}`;
}

// A noise picture (for the Dissolve blend mode), raw 8-bit grey.
function noiseMask(projectDir, W, H) {
  const name = `noise_${W}x${H}.gray`;
  const dst = path.join(projectDir, "cache", "vig", name);
  if (!fs.existsSync(dst)) {
    const buf = Buffer.alloc(W * H);
    let seed = 99;
    for (let i = 0; i < buf.length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; buf[i] = seed >> 23; }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);
  }
  return "cache/vig/" + name;
}

const inputCount = (args) => args.filter((a) => a === "-i").length;
const fx = (v) => Number(v.toFixed(6));

// Stabilize (web/js/stab.js): per frame a turn (rotate) and a shift (crop of a padded frame), both set
// frame by frame with sendcmd, then one zoom for the whole clip. Returns filters, or null.
function stabChain(o, clip, track, media, f0, N, out, alpha) {
  const st = stabOf(clip);
  if (!st || !o.dataDir) return null;
  const { W, H, fps } = o;
  o.stabs = o.stabs || new Map();
  if (!o.stabs.has(st.key)) o.stabs.set(st.key, loadStab(o.dataDir, media, st.key));
  const an = o.stabs.get(st.key);
  if (!an) return null;
  const box = stabBox(W, H, media.width || W, media.height || H, fitOf(clip, track));
  const cs = [];
  for (let n = 0; n < N; n++) cs.push(stabAt(an, st, box, srcTimeOf(clip, (f0 + n) / fps)));
  const M = Math.ceil(Math.max(2, ...cs.map((c) => Math.max(Math.abs(c.x), Math.abs(c.y)) * H))) + 2;
  const lines = cs.map((c, n) => `${(Math.max(0, n - 0.5) / fps).toFixed(5)} rotate@${out}sr a ${c.rot.toFixed(6)}, crop@${out}sc x ${M - Math.round(c.x * H)}, crop@${out}sc y ${M - Math.round(c.y * H)};`);
  const cmd = cacheText(o.projectDir, "cmd", lines.join("\n") + "\n", ".txt");
  const col = alpha ? "black@0" : "black";
  const f = [alpha ? "format=yuva444p10le" : "format=yuv444p10le", `sendcmd=f=${cmd}`, `rotate@${out}sr=a=0:c=${col}`,
    `pad=${W + 2 * M}:${H + 2 * M}:${M}:${M}:color=${col}`, `crop@${out}sc=w=${W}:h=${H}:x=${M}:y=${M}`];
  const z = cs[0]?.z || 1;
  if (z > 1.0005) f.push(`scale=${Math.round((W * z) / 2) * 2}:${Math.round((H * z) / 2) * 2}:flags=bicubic`, `crop=${W}:${H}`);
  return f;
}

// Speed keys (a speed ramp): the clip's time map (keyframes.js) in small straight steps over the piece,
// so the two directions below match each other and the preview.
function rampSteps(clip, f0, N, fps) {
  const t0 = f0 / fps, D = N / fps, n = Math.max(1, Math.min(240, Math.ceil(N / 2)));
  const dt = D / n, s = [];
  for (let i = 0; i <= n + 1; i++) s.push(srcTimeOf(clip, t0 + i * dt));
  return { dt, s, n };
}
// The source time of output time tau (an expression, seconds from frame f0), as an FFmpeg expression.
function srcExpr(clip, f0, N, fps, tau) {
  if (!speedKeyed(clip)) return `(${srcTimeOf(clip, f0 / fps).toFixed(6)}+(${tau})*${(clip.speed || 1).toFixed(6)})`;
  const { dt, s, n } = rampSteps(clip, f0, N, fps), v0 = (s[1] - s[0]) / dt;
  const terms = [];
  for (let i = 0; i <= n; i++) terms.push(`clip((${tau})-${(i * dt).toFixed(6)},0,${dt.toFixed(6)})*${((s[i + 1] - s[i]) / dt).toFixed(6)}`);
  return `(${s[0].toFixed(6)}+min(${tau},0)*${v0.toFixed(6)}+${terms.join("+")})`;
}
// The source frames' new times: setpts for a source read from ss (T = seconds after ss).
function speedPts(clip, ss, f0, N, fps) {
  if (!speedKeyed(clip)) return `setpts=(PTS-STARTPTS)/${clip.speed || 1}`;
  const { dt, s, n } = rampSteps(clip, f0, N, fps), terms = [];
  for (let i = 0; i <= n; i++) {
    const ds = s[i + 1] - s[i];
    if (ds > 1e-9) terms.push(`clip(T-${(s[i] - ss).toFixed(6)},0,${ds.toFixed(6)})*${(dt / ds).toFixed(6)}`);
  }
  return `setpts=PTS-STARTPTS,setpts='(${terms.join("+")})/TB'`;
}

// Filters for one clip from timeline frame f0, N frames long. Adds its inputs to args and returns the
// filter text ending in [out]. flat (V1): the picture over black, yuv444p10le. Otherwise (upper tracks):
// yuva444p10le with the picture's cover in the alpha.
// Order like other editors: speed, fill/fit, push-in, sharpen, colour, vignette, then Motion, Opacity.
// Remove Object (its pictures laid over the source), Replace Sky, Cinematic Light and Remove Background
// (its matte as the alpha), in this order as in the preview (web/js/aigl.js), timed like the clip:
// from the same source frame, slowed by the clip's speed. {graph, alpha} or null.
function aiChain(o, clip, media, ss, pre, D, args, out, f0 = 0) {
  const er = eraseOf(clip), mt = matteOf(clip), sk = skyOf(clip);
  const erM = er && o.dataDir && seqMeta(o.dataDir, media, er.key), mtM = mt && o.dataDir && seqMeta(o.dataDir, media, mt.key);
  const skM = sk && o.dataDir && o.skyFiles?.get(clip) && seqMeta(o.dataDir, media, sk.key);
  const lm = o.lights?.get(clip);
  if (!erM && !mtM && !skM && !lm) return null;
  const speed = clip.speed || 1, fps = o.fps, mw = media.width, mh = media.height, ramp = speedKeyed(clip);
  const N = Math.round(D * fps);
  const ss0 = ramp ? srcTimeOf(clip, f0 / fps) : ss - pre * speed;   // the source time of the first frame
  const srcLen = ramp ? srcTimeOf(clip, (f0 + N) / fps) - ss : (D - pre) * speed;
  const seq = (meta, key, dir = seqDir(o.dataDir, media, key)) => {
    const mi = inputCount(args);
    const start = seqIndex(meta, firstFrame(ss, media.fps || meta.fps));
    args.push("-framerate", String(meta.fps), "-start_number", String(start), "-t", (srcLen + 2 / meta.fps).toFixed(4),
      "-i", path.join(dir, "%06d.png"));
    let ch = `[${mi}:v]${speedPts(clip, ss, f0, N, fps)}`;
    if (pre > 0 && !ramp) ch += `,tpad=start_mode=clone:start_duration=${pre.toFixed(4)}`;
    return ch + `,fps=${fps}${ramp ? ":start_time=0" : ""},tpad=stop_mode=clone:stop_duration=${(D + 1).toFixed(3)}`;
  };
  let g = "format=yuv444p10le";
  if (erM) {
    const k = mw / erM.w, [rx, ry, rw, rh] = erM.rect;
    const w2 = Math.max(2, Math.round((rw * k) / 2) * 2), h2 = Math.max(2, Math.round((rh * k) / 2) * 2);
    g += `[${out}e0];${seq(erM, er.key)},format=rgba,scale=${w2}:${h2}:flags=bicubic[${out}e1];` +
      `[${out}e0][${out}e1]overlay=${Math.round(rx * k)}:${Math.round(ry * k)}:format=yuv444p10:eof_action=repeat,format=yuv444p10le`;
  }
  if (skM) {
    // the sky picture, sized and coloured once, then the part over the frame taken frame by frame
    const fit = skyFit(skM, sk, mw, mh), gn = skyGains(sk, skM.mean), lv = matteLevels(sk);
    const SW = Math.round(fit.sw), SH = Math.round(fit.sh);
    const pos = [];
    for (let k = 0; k < N; k++) {
      const c = skyCentre(skM, sk, fit, seqIndex(skM, ramp ? srcTimeOf(clip, (f0 + k) / fps) : ss0 + (k / fps) * speed), mw, mh);
      pos.push([SW / 2 - mw / 2 - c.x, SH / 2 - mh / 2 - c.y]);
    }
    // margins (smeared edges) only where the frame goes past the picture
    const side = (f) => Math.max(0, Math.ceil(Math.max(...pos.map(f)))) + (pos.length ? 1 : 0);
    const mL = side(([x]) => -x), mR = side(([x]) => x + mw - SW), mT = side(([, y]) => -y), mB = side(([, y]) => y + mh - SH);
    const lines = pos.map(([x, y], k) => `${(Math.max(0, k - 0.5) / fps).toFixed(5)} crop@${out}kc x ${mL + Math.round(x)}, crop@${out}kc y ${mT + Math.round(y)};`);
    const cmd = cacheText(o.projectDir, "cmd", lines.join("\n") + "\n", ".txt");
    const si = inputCount(args);
    args.push("-i", o.skyFiles.get(clip));
    const cm = (k) => `colorchannelmixer=rr=${fx(k[0])}:gg=${fx(k[1])}:bb=${fx(k[2])}`;
    const am = Math.max(0, Math.min(100, sk.amount ?? 100)) / 100;
    const lin = `clip((val-${(lv.lo * 255).toFixed(3)})*${(1 / (lv.hi - lv.lo)).toFixed(5)}\\,0\\,255)*${fx(am)}`;
    // (the picture is made once and repeated: loop keeps that one frame)
    g += `[${out}k0];[${si}:v]format=gbrp16le,scale=${SW}:${SH}:flags=bicubic${sk.flip ? ",hflip" : ""},${cm(gn.sky)},` +
      `pad=${SW + mL + mR}:${SH + mT + mB}:${mL}:${mT},fillborders=left=${mL}:right=${mR}:top=${mT}:bottom=${mB}:mode=smear,` +
      `loop=loop=${N + 1}:size=1:start=0,setpts=N/${fps}/TB,sendcmd=f=${cmd},crop@${out}kc=w=${mw}:h=${mh}:x=${mL}:y=${mT}[${out}k1];` +
      `${seq(skM, sk.key)},format=gray,scale=${mw}:${mh}:flags=bilinear,format=gray,lut=c0=${lin},format=gbrp16le[${out}k2];` +
      `[${out}k0]format=gbrp16le,${cm(gn.fg)}[${out}k3];[${out}k3][${out}k1][${out}k2]maskedmerge,format=yuv444p10le`;
  }
  if (lm) {
    // the light: picture × gain (stored ÷ 8) + haze and light rays (made at the depth's size)
    const P = lightParams(relightOf(clip), mw / mh, !lm.flat), { w: dw, h: dh } = lm.meta;
    const maps = (sub) => {
      if (!lm.flat) return seq(lm.meta, null, path.join(lm.dir, sub));
      const mi = inputCount(args);
      args.push("-loop", "1", "-framerate", String(fps), "-t", (D + 0.5).toFixed(4), "-i", path.join(lm.dir, sub, "000000.png"));
      return `[${mi}:v]setpts=PTS-STARTPTS`;
    };
    g += `,split[${out}l1][${out}l2];${maps("g")},format=gbrp16le,scale=${mw}:${mh}:flags=bicubic[${out}lg];${maps("a")},format=gbrp16le`;
    if (P.rays > 0) {
      const [lu, lv2] = P.glowAt, k = P.rays * 2.2;
      const y = "0.2126:0.7152:0.0722".split(":");
      const gray = `colorchannelmixer=rr=${y[0]}:rg=${y[1]}:rb=${y[2]}:gr=${y[0]}:gg=${y[1]}:gb=${y[2]}:br=${y[0]}:bg=${y[1]}:bb=${y[2]}`;
      const thr = `max(0\\,val-${Math.round(RAYS_THR * 65535)})*${fx(1 / (1 - RAYS_THR))}`;
      const taps = [], ws = [];
      for (let i = 1; i <= RAYS_N; i++) {
        const t = (i / RAYS_N) * 0.85, cw = Math.max(2, Math.round(dw * (1 - t))), ch = Math.max(2, Math.round(dh * (1 - t)));
        taps.push(`[${out}r${i}]crop=${cw}:${ch}:${Math.round(lu * dw * t)}:${Math.round(lv2 * dh * t)},scale=${dw}:${dh}:flags=bilinear[${out}s${i}]`);
        ws.push(fx(Math.pow(RAYS_DECAY, i - 1)));
      }
      g += `[${out}la];[${out}l2]scale=${dw}:${dh}:flags=area,format=gbrp16le,${gray},lut=c0=${thr}:c1=${thr}:c2=${thr},` +
        `split=${RAYS_N}${taps.map((_, i) => `[${out}r${i + 1}]`).join("")};${taps.join(";")};` +
        `${taps.map((_, i) => `[${out}s${i + 1}]`).join("")}mix=inputs=${RAYS_N}:weights='${ws.join(" ")}',` +
        `colorchannelmixer=rr=${fx(P.glow[0] * k)}:gg=${fx(P.glow[1] * k)}:bb=${fx(P.glow[2] * k)}[${out}ry];` +
        `[${out}la][${out}ry]blend=all_mode=addition`;
    } else g += `[${out}la];[${out}l2]nullsink;[${out}la]null`;
    g += `,scale=${mw}:${mh}:flags=bicubic[${out}ld];[${out}l1]format=gbrp16le[${out}lp];[${out}lp][${out}lg]blend=all_mode=multiply,` +
      `colorlevels=rimax=${fx(1 / GAIN_SCALE)}:gimax=${fx(1 / GAIN_SCALE)}:bimax=${fx(1 / GAIN_SCALE)}[${out}lt];[${out}lt][${out}ld]blend=all_mode=addition,format=yuv444p10le`;
  }
  if (mtM) {
    const { lo, hi } = matteLevels(mt);
    const lin = `clip((val-${(lo * 255).toFixed(3)})*${(1 / (hi - lo)).toFixed(5)}\\,0\\,255)`;
    g += `,format=yuva444p10le[${out}m0];${seq(mtM, mt.key)},format=gray,lut=c0=${mt.inv ? `255-${lin}` : lin},` +
      `scale=${mw}:${mh}:flags=bicubic,format=gray10le[${out}m1];[${out}m0][${out}m1]alphamerge`;
  }
  return { graph: g, alpha: !!mtM };
}

// Before a segment's graph is made: the sky pictures and the light maps its clips need.
async function aiPrep(o, clips, signal) {
  o.skyFiles = o.skyFiles || new Map();
  o.lights = o.lights || new Map();
  for (const c of clips) {
    const m = c && o.project.media[c.media];
    if (!m || m.kind !== "video" || !o.dataDir) continue;
    const sk = skyOf(c);
    if (sk && !o.skyFiles.has(c) && seqMeta(o.dataDir, m, sk.key)) {
      const src = String(sk.src || "");
      if (src.startsWith("media:")) { const pm = o.project.media[src.slice(6)]; if (pm?.kind === "image" && fs.existsSync(pm.path)) o.skyFiles.set(c, pm.path); }
      else o.skyFiles.set(c, (await skyPreset(o.dataDir, src.replace(/^preset:/, "") || "clouds")).file);
    }
    const rl = relightOf(c);
    if (rl && !o.lights.has(c)) o.lights.set(c, await lightMaps(o.dataDir, m, rl, signal));
  }
}

export function clipChain(o, clip, track, f0, N, args, out, flat, below = null) {
  const { project, projectDir, W, H, fps } = o;
  const media = project.media[clip.media];
  const D = N / fps;
  const idx = inputCount(args);
  const speed = clip.speed || 1;
  const parts = [];
  const adjust = clip.type === "adjust" && !!below;     // an adjustment layer: its picture is [below]
  if (!adjust && (!media || media.kind === "audio")) {
    return flat ? `color=c=black:s=${W}x${H}:r=${fps}:d=${D.toFixed(4)},format=yuv444p10le[${out}]`
      : `color=c=black@0:s=${W}x${H}:r=${fps}:d=${D.toFixed(4)},format=yuva444p10le[${out}]`;
  }
  if (!adjust && !fs.existsSync(media.path)) throw new Error("Missing file: " + media.path);
  const image = adjust || media.kind === "image";
  let ss = 0, pre = 0;
  if (adjust) parts.push(`[${below}]setpts=PTS-STARTPTS`);
  else if (image) {
    args.push("-loop", "1", "-framerate", String(fps), "-t", (D + 0.5).toFixed(4), "-i", media.path);
    parts.push(`[${idx}:v]setpts=PTS-STARTPTS`);
  } else {
    ss = srcTimeOf(clip, f0 / fps);
    pre = ss < 0 ? tlTimeOf(clip, 0) - f0 / fps : 0;   // a transition that starts before the source
    ss = Math.max(0, ss);
    // speed keys: the source the piece needs comes from the time map; its frames get their own times
    const srcLen = speedKeyed(clip) ? srcTimeOf(clip, (f0 + N) / fps) - ss : (D - pre) * speed;
    if (hasNvenc()) args.push("-hwaccel", "cuda");
    args.push("-ss", ss.toFixed(4), "-t", (srcLen + 2 / (media.fps || fps)).toFixed(4), "-i", media.path);
    parts.push(`[${idx}:v]${speedPts(clip, ss, f0, N, fps)}`);
    if (pre > 0 && !speedKeyed(clip)) parts.push(`tpad=start_mode=clone:start_duration=${pre.toFixed(4)}`);
  }
  parts.push(`fps=${fps}${speedKeyed(clip) ? ":start_time=0" : ""}`);
  // Remove Object / Remove Background, on the source's own pixels
  const ai = image ? null : aiChain(o, clip, media, ss, pre, D, args, out, f0);
  if (ai) parts.push(ai.graph);
  const fit = !adjust && fitOf(clip, track) === "fit";
  const keyed = motionKeyed(clip);
  const still = !keyed && hasMotion(clip);
  const opKeys = keysOf(clip, "opacity");
  const op = clip.opacity ?? 100;
  const pfx = picFx(clip);
  const vfxOn = hasVfx(clip);
  const crop = cropOf(clip), masked = hasMasks(clip);
  const alpha = !flat || image || fit || keyed || still || opKeys || op < 100 || pfx.length > 0 || !!ai?.alpha || vfxOn || !!crop || masked;
  if (fit) parts.push(`scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic`, "format=yuva444p10le", `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black@0`);
  else if (!adjust) parts.push(`scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic`, `crop=${W}:${H}`);
  if (clip.push) {
    const t0 = (f0 / fps - clip.start).toFixed(4);
    parts.push(`scale=w='2*trunc(${W}*(1+${PUSH_ZOOM}*clip((t+${t0})/${clip.dur.toFixed(4)},0,1))/2)':h=-2:eval=frame:flags=bicubic`, `crop=${W}:${H}`);
  }
  const stab = !image && !adjust && stabChain(o, clip, track, media, f0, N, out, alpha);
  if (stab) parts.push(...stab);
  if (alpha) parts.push("format=yuva444p10le");
  parts.push(`tpad=stop_mode=clone:stop_duration=${(D + 1).toFixed(3)}`, `trim=end_frame=${N}`, "setpts=PTS-STARTPTS");
  // VFX page nodes, before all colour (their pictures were drawn by the page: cache/vfx/<key>.png)
  if (vfxOn) {
    const img = (n) => {
      const mk = n.p?.src === "picture" ? project.media[n.p.media]?.key || "" : "";
      const f = path.join("cache", "vfx", vfxImageKey(n, W, H, mk) + ".png");
      return fs.existsSync(path.join(projectDir, f)) ? f : null;
    };
    parts.push("format=yuva444p10le" + vfxGraph(clip, { N, fps, D, args, out, inputCount, img, fxGraph: (list, lab) => picFxGraph(o, list, N, args, lab) }));
  }
  // colour (on the picture without its alpha)
  const look = lookFor(project, clip, track);
  const stack = gradeStack(look, clip.grade, colorFx(clip), clip.cnodes, timelineNodes(project, clip, track));
  const stages = colorStages(stack);
  const sp = spatial(stack);
  const col = [];
  if (alpha) col.push("format=yuva444p10le", "format=yuv444p10le");
  if (sp.sharpen) col.push(`unsharp=5:5:${sharpenAmount(sp.sharpen).toFixed(3)}:5:5:0`);
  const cube = gradeCube(projectDir, stages[0].stack);
  if (cube) col.push("format=gbrp16le", `lut3d=file=${cube}:interp=tetrahedral`);
  col.push("format=yuv444p10le");
  let graph;
  if (alpha) graph = parts.join(",") + `,split[${out}c][${out}s];[${out}s]format=yuva444p10le,alphaextract[${out}a];[${out}c]` + col.join(",");
  else graph = parts.join(",") + "," + col.join(",");
  // Color page windows: the node's grade laid over through the window's shape (like the vignette),
  // then the grade after it
  stages.slice(1).forEach((st, j) => {
    const cb = gradeCube(projectDir, st.stack);
    if (!cb) return;
    const lut = `format=gbrp16le,lut3d=file=${cb}:interp=tetrahedral,format=yuv444p10le`;
    if (!st.win) { graph += "," + lut; return; }
    const mask = windowMask(projectDir, st.win, W, H), mi = inputCount(args), n = `${out}w${j}`;
    args.push("-f", "rawvideo", "-pix_fmt", "gray", "-s", `${W}x${H}`, "-i", mask);
    graph += `,split[${n}a][${n}b];[${n}b]${lut},format=yuva444p10le[${n}g];` +
      `[${mi}:v]loop=loop=${N}:size=1:start=0,setpts=N/(${fps}*TB),trim=end_frame=${N}[${n}m];[${n}g][${n}m]alphamerge[${n}k];` +
      `[${n}a][${n}k]overlay=format=yuv444p10:eof_action=pass,format=yuv444p10le`;
  });
  if (sp.vig) {
    const mask = vignetteMask(projectDir, sp.vig, W, H);
    const mi = inputCount(args);
    args.push("-f", "rawvideo", "-pix_fmt", "gray", "-s", `${W}x${H}`, "-i", mask);
    graph += `[${out}v];[${mi}:v]loop=loop=${N}:size=1:start=0,setpts=N/(${fps}*TB),trim=end_frame=${N}[${out}vm];` +
      `color=c=${sp.vig.amt < 0 ? "black" : "white"}:s=${W}x${H}:r=${fps}:d=${D.toFixed(4)},format=yuva444p[${out}vc];` +
      `[${out}vc][${out}vm]alphamerge[${out}vw];[${out}v][${out}vw]overlay=format=yuv444p10:eof_action=pass,format=yuv444p10le`;
  }
  if (!alpha) return graph + `,setsar=1[${out}]`;
  graph += `[${out}g];[${out}g][${out}a]alphamerge,format=yuva444p10le`;
  // picture effects (blur, mosaic, crop ...), on the clip's own frame
  graph += picFxGraph(o, pfx, N, args, out);
  // Crop (Motion, like the big editors): the edges become see-through; the frame keeps its size.
  // (Keyed crop: the export is cut into still pieces, splitKeyedFx.)
  if (crop) {
    const cL = Math.round(W * crop.l), cT = Math.round(H * crop.t), cR = Math.round(W * crop.r), cB = Math.round(H * crop.b);
    graph += `,crop=${Math.max(2, W - cL - cR)}:${Math.max(2, H - cT - cB)}:${cL}:${cT},pad=${W}:${H}:${cL}:${cT}:color=black@0`;
  }
  // Opacity masks (masks.js): their picture multiplies the clip's alpha on its own frame, before Motion
  // (so they move with the clip, as in the preview)
  if (masked) {
    const mi = inputCount(args);
    maskInput(o, clip, f0, N, args);
    graph += `[${out}pm];[${mi}:v]format=gray,scale=${W}:${H}:flags=bilinear,setpts=PTS-STARTPTS,trim=end_frame=${N}[${out}mk];` +
      `[${out}pm]split[${out}p1][${out}p2];[${out}p2]alphaextract,format=gray[${out}pa];` +
      `[${out}pa][${out}mk]blend=all_mode=multiply,format=gray10le[${out}pb];` +
      `[${out}p1][${out}pb]alphamerge,format=yuva444p10le`;
  }
  // Motion
  const k = H / project.settings.height;
  if (still) {
    const m = motionOf(clip);
    const sw = Math.max(2, Math.round((W * m.sx) / 100 / 2) * 2), sh = Math.max(2, Math.round((H * m.scale) / 100 / 2) * 2);
    const r0 = (m.rot * Math.PI) / 180, rad = r0.toFixed(6);
    // the anchor point lands on the position: the picture's centre goes to position − R·(scale·anchor)
    const ax = (m.ax * m.sx) / 100, ay = (m.ay * m.scale) / 100;
    const dX = ax * Math.cos(r0) - ay * Math.sin(r0), dY = ax * Math.sin(r0) + ay * Math.cos(r0);
    graph += `,scale=${sw}:${sh}:flags=bicubic`;
    if (m.rot) graph += `,rotate=a=${rad}:ow='rotw(${rad})':oh='roth(${rad})':c=none`;
    graph += `[${out}m];color=c=black@0:s=${W}x${H}:r=${fps}:d=${D.toFixed(4)},format=yuva444p10le[${out}k];` +
      `[${out}k][${out}m]overlay=x='(W-w)/2+${((m.x - dX) * k).toFixed(2)}':y='(H-h)/2+${((m.y - dY) * k).toFixed(2)}':format=yuv444p10:eof_action=pass,format=yuva444p10le`;
  } else if (keyed) {
    // keyframed Motion: the four corners follow the keys frame by frame (the same maths as the preview).
    // Motion blur: every frame is drawn S times across the shutter and the S pictures are averaged.
    const MB = clip.mblur?.on ? Math.max(2, Math.min(16, clip.mblur.samples || 8)) : 1;
    const shut = (clip.mblur?.angle ?? 180) / 360;
    // the source time of each output frame (and of the shutter's samples), speed keys included
    const tau = MB > 1 ? `((floor(in/${MB})+(mod(in,${MB})+0.5)/${MB}*${fx(shut)}-${fx(shut / 2)})/${fps})` : `(in/${fps})`;
    const st = srcExpr(clip, f0, N, fps, tau);
    const X = propExpr(clip, "x", st), Y = propExpr(clip, "y", st), S = propExpr(clip, "scale", st), R = propExpr(clip, "rot", st);
    const SX = clip.motion?.uni === false ? propExpr(clip, "sw", st) : S;
    const AX = propExpr(clip, "ax", st), AY = propExpr(clip, "ay", st);
    const hw = W / 2 + 1, hh = H / 2 + 1;
    const cs = `cos((${R})*PI/180)`, sn = `sin((${R})*PI/180)`, sxc = `((${SX})/100)`, syc = `((${S})/100)`;
    // a corner of the picture: (corner − anchor) scaled (width, height), turned, moved to the position
    const corner = (dx, dy) => {
      const u = `((${dx})-(${AX})*${fx(k)})*${sxc}`, v = `((${dy})-(${AY})*${fx(k)})*${syc}`;
      return [`${hw}+(${X})*${fx(k)}+${u}*${cs}-${v}*${sn}`, `${hh}+(${Y})*${fx(k)}+${u}*${sn}+${v}*${cs}`];
    };
    const c4 = [corner(-hw, -hh), corner(hw, -hh), corner(-hw, hh), corner(hw, hh)];
    const opts = c4.flatMap(([x, y], i) => [`x${i}='${x}'`, `y${i}='${y}'`]).join(":");
    if (MB > 1) graph += `,fps=${fps * MB}`;
    graph += `,pad=${W + 2}:${H + 2}:1:1:color=black@0,perspective=${opts}:sense=destination:eval=frame:interpolation=${MB > 1 ? "linear" : "cubic"},crop=${W}:${H}:1:1`;
    if (MB > 1) {
      graph += `,format=gbrap10le,premultiply=inplace=1,tmix=frames=${MB}:weights='${Array(MB).fill(1).join(" ")}',unpremultiply=inplace=1` +
        `,select='eq(mod(n,${MB}),${MB - 1})',setpts=N/(${fps}*TB),tpad=stop_mode=clone:stop=2,trim=end_frame=${N},format=yuva444p10le`;
    }
  }
  // Opacity
  if (opKeys) {
    const lines = [];
    for (let n = 0; n < N; n++) {
      const v = Math.max(0, Math.min(100, valueAt(clip, "opacity", (f0 + n) / fps))) / 100;
      lines.push(`${(Math.max(0, n - 0.5) / fps).toFixed(5)} lut@${out}op a val*${v.toFixed(4)};`);
    }
    const cmd = cacheText(projectDir, "cmd", lines.join("\n") + "\n", ".txt");
    graph += `,sendcmd=f=${cmd},lut@${out}op=a=val*1`;
  } else if (op < 100) graph += `,lut=a=val*${(Math.max(0, op) / 100).toFixed(4)}`;
  if (flat) {
    graph += `[${out}p];color=c=black:s=${W}x${H}:r=${fps}:d=${D.toFixed(4)},format=yuv444p10le[${out}b];` +
      `[${out}b][${out}p]overlay=format=yuv444p10:eof_action=pass,format=yuv444p10le`;
  } else graph += ",format=yuva444p10le";
  return graph + `,setsar=1[${out}]`;
}

// Puts an upper-track picture [top] (yuva444p10le) over [below] (yuv444p10le) with its blend mode.
export function compose(o, below, top, mode, out, N, args) {
  const { projectDir, W, H, fps } = o;
  const kind = blendKind(mode);
  const over = (a, b) => `[${a}][${b}]overlay=format=yuv444p10:eof_action=pass,format=yuv444p10le[${out}]`;
  if (kind === "normal") return over(below, top);
  const g = [`[${top}]split[${out}lc][${out}ls]`, `[${out}ls]format=yuva444p10le,alphaextract[${out}al]`, `[${out}lc]format=yuva444p10le,format=yuv444p10le[${out}l]`];
  if (kind === "dissolve") {
    const ni = inputCount(args);
    args.push("-f", "rawvideo", "-pix_fmt", "gray", "-s", `${W}x${H}`, "-i", noiseMask(projectDir, W, H));
    g.push(`[${ni}:v]loop=loop=${N}:size=1:start=0,setpts=N/(${fps}*TB),trim=end_frame=${N},format=gray10le[${out}nz]`,
      `[${out}al][${out}nz]lut2=c0='if(gt(x,y),1023,0)'[${out}am]`,
      `[${out}l][${out}am]alphamerge[${out}la]`, over(below, `${out}la`));
    return g.join(";");
  }
  g.push(`[${below}]split[${out}b0][${out}bb]`, `[${out}b0]format=yuv444p10le[${out}b1]`, `[${out}bb]format=yuv444p10le[${out}b2]`);
  let mix;
  if (kind === "rgb") {
    const e = lut2Expr(mode);
    g.push(`[${out}l]format=gbrp10le[${out}lr]`, `[${out}b1]format=gbrp10le[${out}br]`,
      `[${out}lr][${out}br]lut2=c0='${e}':c1='${e}':c2='${e}',format=yuv444p10le[${out}mx]`);
    mix = `${out}mx`;
  } else if (kind === "pick") {
    const cmp = mode === "darkerColor" ? "lt" : "gt";
    g.push(`[${out}l]split[${out}l1][${out}l2]`, `[${out}b1]split[${out}b3][${out}b4]`,
      `[${out}l1]extractplanes=y[${out}ly]`, `[${out}b3]extractplanes=y[${out}by]`,
      `[${out}ly][${out}by]lut2=c0='if(${cmp}(x,y),1023,0)',mergeplanes=format=yuv444p10le:map0s=0:map0p=0:map1s=0:map1p=0:map2s=0:map2p=0[${out}mk]`,
      `[${out}b4][${out}l2][${out}mk]maskedmerge[${out}mx]`);
    mix = `${out}mx`;
  } else if (kind === "planes") {
    const lum = mode === "luminosity";        // brightness from the clip, colour from below (or the other way)
    g.push(`[${out}l][${out}b1]mergeplanes=format=yuv444p10le:map0s=${lum ? 0 : 1}:map0p=0:map1s=${lum ? 1 : 0}:map1p=1:map2s=${lum ? 1 : 0}:map2p=2[${out}mx]`);
    mix = `${out}mx`;
  } else {
    // hue / saturation: chroma as length and angle; hue = angle of the clip with the length of what is
    // below, saturation = the other way round; brightness from below
    const C = "hypot(x-512,y-512)";
    const Ang = "if(lt(hypot(x-512,y-512),2),0,1+round((atan2(y-512,x-512)+PI)/(2*PI)*1022))";
    const [cs, hs] = mode === "hue" ? ["b", "l"] : ["l", "b"];
    g.push(`[${out}l]extractplanes=u+v[${out}lu][${out}lv]`, `[${out}b1]extractplanes=y+u+v[${out}by][${out}bu][${out}bv]`,
      `[${out}${cs}u][${out}${cs}v]lut2=c0='${C}',split[${out}c1][${out}c2]`,
      `[${out}${hs}u][${out}${hs}v]lut2=c0='${Ang}',split[${out}h1][${out}h2]`,
      `[${out}c1][${out}h1]lut2=c0='if(eq(y,0),512,clip(round(512+x*cos((y-1)/1022*2*PI-PI)),0,1023))'[${out}nu]`,
      `[${out}c2][${out}h2]lut2=c0='if(eq(y,0),512,clip(round(512+x*sin((y-1)/1022*2*PI-PI)),0,1023))'[${out}nv]`,
      `[${out}by][${out}nu][${out}nv]mergeplanes=format=yuv444p10le:map0s=0:map0p=0:map1s=1:map1p=0:map2s=2:map2p=0[${out}mx]`);
    mix = `${out}mx`;
  }
  g.push(`[${mix}][${out}al]alphamerge[${out}ma]`, over(`${out}b2`, `${out}ma`));
  return g.join(";");
}

async function renderSegment(ctx, seg, o, signal) {
  const { project, projectDir, W, H, fps, master, ovDir, ovHave, look, bars } = o;
  const N = seg.f1 - seg.f0;
  const D = N / fps;
  const runs = ovDir ? overlayRuns(ovHave, seg.f0, seg.f1) : [];
  const desc = (c) => c ? { ...(c.type ? { type: c.type } : {}), in: c.in, start: c.start, dur: c.dur, speed: c.speed, push: c.push, key: project.media[c.media]?.key, kind: project.media[c.media]?.kind, grade: c.grade, motion: c.motion, opacity: c.opacity, keys: c.keys, fit: c.fit, fx: c.fx, blend: c.blend || "", stab: c.stab?.on ? c.stab : null, mblur: c.mblur?.on ? c.mblur : null, matte: matteOf(c), erase: eraseOf(c)?.key || null, sky: skyOf(c), relight: relightOf(c), cnodes: c.cnodes || null, vfx: c.vfx || null, masks: c.masks || null } : null;
  const layers = (seg.layers || []).map((u) => ({
    c: desc(u.clip), a: u.a, b: u.b, track: u.track.id,
    win: u.win ? { A: desc(u.win.A), B: desc(u.win.B), type: u.win.type, f0: u.win.f0, f1: u.win.f1 } : null,
  }));
  const key = hash({
    v: RENDER_VERSION, W, H, fps, master, f0: seg.f0, N, bars, runs, ov: runs.length ? path.basename(ovDir) : "", look, tnodes: project.tnodes || null,
    clip: desc(seg.clip), next: desc(seg.next), trans: seg.trans || null, layers,
  });
  const still = o.still;     // one frame as a picture (Export Frame), not a cached piece
  const out = still ? still.out : path.join(projectDir, "cache", "seg", `${key}.mp4`);
  if (!still && fs.existsSync(out)) return out;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await aiPrep(o, [seg.clip, seg.next, ...(seg.layers || []).flatMap((u) => [u.clip, u.win?.A, u.win?.B])], signal);

  const args = ["-hide_banner", "-v", "error", "-nostdin", "-y"];
  let graph;
  const v1 = project.tracks.find((t) => t.kind === "video");
  const black = (lb, n = N) => `color=c=black:s=${W}x${H}:r=${fps}:d=${(n / fps).toFixed(4)},format=yuv444p10le,setsar=1[${lb}]`;
  const clear = (lb, n) => `color=c=black@0:s=${W}x${H}:r=${fps}:d=${(n / fps).toFixed(4)},format=yuva444p10le,setsar=1[${lb}]`;
  if (seg.trans) {
    // a transition on V1: two clips, or a clip and black (a fade from or to nothing)
    graph = (seg.clip ? clipChain(o, seg.clip, v1, seg.f0, N, args, "la", true) : black("la")) + ";" +
      (seg.next ? clipChain(o, seg.next, v1, seg.f0, N, args, "lb", true) : black("lb")) + ";" +
      `[la][lb]xfade=transition=${TRANSITIONS[seg.trans]?.[0] || "fade"}:duration=${D.toFixed(4)}:offset=0,format=yuv444p10le[base]`;
  } else if (!seg.clip) graph = black("base");
  else graph = clipChain(o, seg.clip, v1, seg.f0, N, args, "base", true);
  let last = "base", below = null;
  // the upper video tracks, bottom first
  (seg.layers || []).forEach((u, i) => {
    const n = u.b - u.a, id = `u${i}`;
    if (u.win) {
      // a transition on an upper track: both sides over the whole window (premultiplied, so a side
      // with nothing fades to transparent), then the part inside this segment
      const w = u.win, nw = w.f1 - w.f0;
      graph += ";" + (w.A ? clipChain(o, w.A, u.track, w.f0, nw, args, id + "A", false) : clear(id + "A", nw));
      graph += ";" + (w.B ? clipChain(o, w.B, u.track, w.f0, nw, args, id + "B", false) : clear(id + "B", nw));
      graph += `;[${id}A]format=gbrap10le,premultiply=inplace=1[${id}pa];[${id}B]format=gbrap10le,premultiply=inplace=1[${id}pb]` +
        `;[${id}pa][${id}pb]xfade=transition=${TRANSITIONS[w.type]?.[0] || "fade"}:duration=${(nw / fps).toFixed(4)}:offset=0` +
        `,unpremultiply=inplace=1,format=yuva444p10le,trim=start_frame=${u.a - w.f0}:end_frame=${u.b - w.f0},setpts=PTS-STARTPTS[${id}x]`;
    } else if (u.clip.type === "adjust") {
      // an adjustment layer: the picture made so far, through the layer's colour, effects, Motion and
      // Opacity, then laid over what it was made from
      const padS0 = u.a - seg.f0;
      graph += `;[${last}]split[${id}keep][${id}s0];[${id}s0]trim=start_frame=${padS0}:end_frame=${padS0 + n},setpts=PTS-STARTPTS[${id}src]`;
      graph += ";" + clipChain(o, u.clip, u.track, u.a, n, args, id + "x", false, id + "src");
      below = `${id}keep`;
    } else graph += ";" + clipChain(o, u.clip, u.track, u.a, n, args, id + "x", false);
    const padS = u.a - seg.f0, padE = seg.f1 - u.b;
    let top = id + "x";
    if (padS > 0 || padE > 0) {
      graph += `;[${top}]tpad=start=${padS}:start_mode=add:stop=${padE}:stop_mode=add:color=black@0[${id}t]`;
      top = id + "t";
    }
    const bl = u.win ? (u.win.B || u.win.A).blend : u.clip.blend;
    graph += ";" + compose(o, below || last, top, bl, id, N, args);
    below = null;
    last = id;
  });
  const firstOv = args.filter((a) => a === "-i").length;
  runs.forEach(([s, e], i) => {
    const idx = firstOv + i;
    args.push("-framerate", String(fps), "-start_number", String(s), "-i", path.join(ovDir, "%06d.png"));
    graph += `;[${idx}:v]trim=end_frame=${e - s},setpts=PTS-STARTPTS+${((s - seg.f0) / fps).toFixed(5)}/TB,format=rgba[o${i}]`;
    graph += `;[${last}][o${i}]overlay=eof_action=pass:repeatlast=0:format=yuv444p10[b${i}]`;
    last = `b${i}`;
  });
  const tail = [];
  const bb = barsBox(bars, W, H);
  if (bb) {
    const col = `0x${bb.color.slice(1)}@${bb.alpha.toFixed(3)}`, top = Math.round(bb.top), bot = Math.round(bb.bot);
    if (top > 0) tail.push(`drawbox=x=0:y=0:w=iw:h=${top}:color=${col}:t=fill`);
    if (bot > 0) tail.push(`drawbox=x=0:y=ih-${bot}:w=iw:h=${bot}:color=${col}:t=fill`);
  }
  if (still) {
    if (still.k) tail.push(`trim=start_frame=${still.k}:end_frame=${still.k + 1},setpts=PTS-STARTPTS`);
    tail.push(still.jpg ? "format=yuvj444p" : "format=rgb24");
  } else tail.push(master && H >= 1440 ? "format=yuv420p10le" : "format=yuv420p");
  graph += `;[${last}]${tail.join(",")}[v]`;
  if (still) fs.mkdirSync(path.join(projectDir, "cache"), { recursive: true });   // a new project has no cache yet
  const script = (still ? path.join(projectDir, "cache", `still_${Date.now()}`) : out) + ".filter.txt";
  fs.writeFileSync(script, graph);
  const part = still ? still.part : out + ".part.mp4";
  if (still) args.push("-/filter_complex", script, "-map", "[v]", "-frames:v", "1", "-an", ...(still.jpg ? ["-c:v", "mjpeg", "-q:v", "1"] : ["-c:v", "png"]), "-update", "1", part);
  else args.push("-/filter_complex", script, "-map", "[v]", "-frames:v", String(N), "-an", "-r", String(fps),
    ...encoderArgs(H, master), "-g", String(fps * 2), "-video_track_timescale", String(fps * 1000), part);
  try {
    await run(ffmpegPath(), args, { cwd: projectDir, signal });
  } catch (e) {
    if (!args.includes("-hwaccel") || e.cancelled) throw e;
    while (args.includes("-hwaccel")) args.splice(args.indexOf("-hwaccel"), 2);   // the GPU could not decode: try on the CPU
    await run(ffmpegPath(), args, { cwd: projectDir, signal });
  }
  fs.rmSync(out, { force: true });
  fs.renameSync(part, out);
  fs.rmSync(script, { force: true });
  return out;
}

// Export Frame: the frame at time t at full size (everything the export shows), as a PNG or JPEG.
// Only that frame is drawn (a whole piece only inside a transition, where the mix needs its length).
export async function renderStill(ctx, project, projectDir, { res, ovKey, t, out, jpg = false }, job) {
  const { W, H } = outputSize(project, res);
  const fps = project.settings.fps;
  if (timelineEnd(project) <= 0) throw new Error("The timeline is empty.");
  const endF = rangeFrames(project, null).endF;
  const Ft = clamp(Math.round(Number(t) * fps), 0, Math.max(0, endF - 1));
  const seg = videoSegments(project).find((x) => x.f0 <= Ft && x.f1 > Ft);
  if (!seg) throw new Error("Nothing to show here.");
  const plan = overlayPlan(project, res);
  let ovDir = null, ovHave = new Set();
  if (plan.frames.includes(Ft)) {
    if (ovKey && ovKey !== plan.key) throw new Error("The overlays changed while rendering. Please try again.");
    if (missingOverlayFrames(projectDir, plan).includes(Ft)) throw new Error("1 overlay picture is missing.");
    ovDir = overlayDir(projectDir, plan.key);
    ovHave = new Set([Ft]);
  }
  let one = seg, k = Ft - seg.f0;
  if (!seg.trans) {
    one = { ...seg, f0: Ft, f1: Ft + 1, layers: (seg.layers || []).filter((u) => u.a <= Ft && u.b > Ft).map((u) => ({ ...u, a: Ft, b: Ft + 1 })) };
    k = 0;
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const ext = path.extname(out);
  const part = out.slice(0, out.length - ext.length) + ".part" + ext;
  job.progress(0.1, "frame");
  const o = { project, projectDir, dataDir: ctx.dataDir, W, H, fps, master: true, ovDir, ovHave, look: project.settings.look, bars: project.settings.bars, still: { out, part, k, jpg } };
  await renderSegment(ctx, one, o, job.signal);
  return { file: out, width: W, height: H, frame: Ft };
}

function duckExpr(ranges, duckDb, ramp) {
  if (!ranges.length) return "";
  const g = Math.pow(10, duckDb / 20);
  const parts = ranges.map(([a, b]) => `clip(min((t-${(a - ramp / 2).toFixed(4)})/${ramp},(${(b + ramp / 2).toFixed(4)}-t)/${ramp}),0,1)`);
  const d = parts.reduce((acc, p) => (acc ? `max(${acc},${p})` : p), "");
  return `volume='1-${(1 - g).toFixed(5)}*${d}':eval=frame`;
}

const dbGain = (db) => `volume=${(db || 0).toFixed(2)}dB`;
// The level of a clip: fixed, or following its volume keys (t = seconds from the clip's start).
const clipGain = (c, extraDb) => keysOf(c, "vol")
  ? `volume='pow(10,((${propExpr(c, "vol", `(${(c.in || 0).toFixed(6)}+t*${c.speed || 1})`)})+${extraDb.toFixed(3)})/20)':eval=frame`
  : dbGain((c.vol || 0) + extraDb);

export async function mixSound(ctx, project, projectDir, T, signal) {
  const { duckDb = -10, ramp = 0.8 } = project.settings;
  const inputs = [];
  const chains = [];
  // the sounds of each track are mixed first, then go through the track's processing, fader and pan
  const groups = new Map();
  const push = (tr, chain) => { chains.push(chain); if (!groups.has(tr.id)) groups.set(tr.id, { tr, list: [] }); groups.get(tr.id).list.push(chain); };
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
      const f = [`atrim=start=${c.in.toFixed(4)}:duration=${c.dur.toFixed(4)}`, "asetpts=PTS-STARTPTS", "aresample=48000", "aformat=channel_layouts=stereo", clipGain(c, 0)];
      if (c.fadeIn) f.push(`afade=t=in:st=0:d=${c.fadeIn}`);
      if (c.fadeOut) f.push(`afade=t=out:st=${Math.max(0, c.dur - c.fadeOut).toFixed(3)}:d=${c.fadeOut}`);
      f.push(`adelay=${Math.round(c.start * 1000)}:all=1`);
      const fx = afxFfmpeg(c);
      if (fx) f.splice(5, 0, fx);
      const dx = c.duck === false ? "" : duckExpr(ranges, duckDb, ramp);
      if (dx) f.push(dx);
      push(t, `[${i}:a]${f.join(",")}`);
    }
  }
  // camera sound (V1 and the upper video tracks), level-matched to -20 dBFS (at most +6 dB louder)
  for (const vt of project.tracks.filter((t) => t.kind === "video" || t.kind === "layer")) {
    const vg = tdb(vt);
    for (const c of vt.clips) {
      const m = project.media[c.media];
      if (!c.sound || !realSpeed(c) || !m?.audio || !fs.existsSync(m.path) || vg === null) continue;
      const sc = loadScan(ctx.dataDir, m.key);
      const lvl = sc ? levelAt(sc, c.in + c.dur / 2, c.dur / 2 + 0.5) : -20;
      const match = c.nest ? 0 : clamp(-20 - lvl, -12, 6);     // a nest's sound is already mixed
      const i = add(m.path, { ss: c.in, t: c.dur + 0.1 });
      const fx = afxFfmpeg(c);
      push(vt, `[${i}:a]atrim=duration=${c.dur.toFixed(4)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,${fx ? fx + "," : ""}${clipGain(c, match)},${fadeEdges(c, c.start, c.start + c.dur)},adelay=${Math.round(c.start * 1000)}:all=1`);
    }
  }
  // extra sounds (voiceover, effects)
  for (const t of project.tracks.filter((t) => t.kind === "audio")) {
    const tg = tdb(t);
    for (const c of t.clips) {
      const m = project.media[c.media];
      if (!m || c.mute || !fs.existsSync(m.path) || tg === null) continue;
      const i = add(m.path, { ss: c.in, t: c.dur + 0.1 });
      const f = [`atrim=duration=${c.dur.toFixed(4)}`, "asetpts=PTS-STARTPTS", "aresample=48000", "aformat=channel_layouts=stereo", clipGain(c, 0), fadeEdges(c, c.start, c.start + c.dur), `adelay=${Math.round(c.start * 1000)}:all=1`];
      const fx = afxFfmpeg(c);
      if (fx) f.splice(4, 0, fx);
      push(t, `[${i}:a]${f.join(",")}`);
    }
  }
  // the sounds inside graphics nests (texts and shapes nested with sounds)
  const nestTrack = { id: "nest-sounds", kind: "audio", vol: 0 };
  for (const { clip: c, db } of nestSounds(project)) {
    const m = project.media[c.media];
    if (!m || !fs.existsSync(m.path)) continue;
    const i = add(m.path, { ss: c.in, t: c.dur + 0.1 });
    const f = [`atrim=duration=${c.dur.toFixed(4)}`, "asetpts=PTS-STARTPTS", "aresample=48000", "aformat=channel_layouts=stereo", clipGain(c, db), fadeEdges(c, c.start, c.start + c.dur), `adelay=${Math.round(c.start * 1000)}:all=1`];
    const fx = afxFfmpeg(c);
    if (fx) f.splice(4, 0, fx);
    push(nestTrack, `[${i}:a]${f.join(",")}`);
  }
  let graph = null;
  if (chains.length) {
    const parts = [], outs = [];
    let k = 0;
    for (const { tr, list } of groups.values()) {
      const ins = list.map((ch) => { const l = `s${k++}`; parts.push(`${ch}[${l}]`); return `[${l}]`; });
      const sum = ins.length > 1 ? `${ins.join("")}amix=inputs=${ins.length}:normalize=0:dropout_transition=0` : `${ins[0]}anull`;
      const tf = stripFfmpeg(tr.strip, { gainDb: tdb(tr) });
      parts.push(`${sum}${tf ? "," + tf : ""}[t${outs.length}]`);
      outs.push(`[t${outs.length}]`);
    }
    const mf = stripFfmpeg(project.settings.master, { withPan: false });
    parts.push(`${outs.join("")}amix=inputs=${outs.length}:normalize=0:dropout_transition=0,apad${mf ? "," + mf : ""},atrim=duration=${T.toFixed(4)}[a]`);
    graph = parts.join(";");
  }
  const key = hash({ v: RENDER_VERSION, T, graph, files: inputs.map((x) => [x.file, x.ss, x.t]) });
  const mix = path.join(projectDir, "cache", `mix_${key}.wav`);
  if (!fs.existsSync(mix)) {
    fs.mkdirSync(path.dirname(mix), { recursive: true });
    const args = ["-hide_banner", "-v", "error", "-nostdin", "-y"];
    for (const x of inputs) {
      if (x.ss !== undefined) args.push("-ss", Math.max(0, x.ss).toFixed(4), "-t", x.t.toFixed(4));
      args.push("-i", x.file);
    }
    if (!chains.length) {
      args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
      graph = `[0:a]atrim=duration=${T.toFixed(4)}[a]`;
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
  // the timeline's Mix fader moves the target: -14 LUFS + Mix (dB)
  const target = -14 + clamp(Number(project.settings.mix) || 0, -20, 6);
  const gain = lufs !== null && lufs > -70 ? clamp(target - lufs, -20, 20) : 0;
  return { mix, gain, lufs };
}

// Renders the project. kind: "export" (master) or "preview" (small, fast).
// The frames [F0, F1) of a range and the video segments it needs (all of them without a range).
export function rangeFrames(project, range) {
  const fps = project.settings.fps;
  const all = videoSegments(project);
  const endF = all.length ? all[all.length - 1].f1 : Math.round(timelineEnd(project) * fps);
  let F0 = 0, F1 = endF;
  if (range) {
    F0 = clamp(Math.round(Number(range[0]) * fps), 0, endF);
    F1 = clamp(Math.round(Number(range[1]) * fps), F0, endF);
  }
  const segs = all.filter((x) => x.f1 > F0 && x.f0 < F1);
  const w0 = segs.length ? segs[0].f0 : F0, w1 = segs.length ? segs[segs.length - 1].f1 : F1;
  return { F0, F1, endF, segs, need: (f) => f >= w0 && f < w1 };
}

// range: [t0, t1] seconds of the timeline (In/Out or one clip), else all of it.
// deliver: the Export page's settings; without them (or when they match the master) the cached pieces are
// copied as they are, otherwise they are encoded once more to the chosen format, codec and frame rate.
export async function renderProject(ctx, project, projectDir, { res, ovKey, out, kind = "export", range = null, deliver = null, normalize = true }, job) {
  const master = kind === "export";
  const { W, H } = outputSize(project, res);
  const fps = project.settings.fps;
  const T = timelineEnd(project);
  if (T <= 0) throw new Error("The timeline is empty.");
  const { F0, F1, endF, segs, need } = rangeFrames(project, range);
  if (F1 - F0 < 1) throw new Error("The range is empty.");
  const d = deliver ? deliverOf(deliver) : null;
  const plan = overlayPlan(project, res);
  let ovDir = null, ovHave = new Set();
  if (plan.frames.length && (!d || d.video)) {
    if (ovKey && ovKey !== plan.key) throw new Error("The overlays changed while rendering. Please try again.");
    // only the pictures of the segments this range uses (a segment's cache key holds its own pictures)
    const miss = missingOverlayFrames(projectDir, plan).filter(need);
    if (miss.length) throw new Error(`${miss.length} overlay pictures are missing.`);
    ovDir = overlayDir(projectDir, plan.key);
    ovHave = new Set(plan.frames);
  }
  const plain = !d || (!range && deliverPlain(d, H, fps));
  const total = F1 - F0;
  const segFrames = segs.reduce((n, x) => n + x.f1 - x.f0, 0) || 1;
  const vPart = plain ? 0.9 : 0.72;
  const o = { project, projectDir, dataDir: ctx.dataDir, W, H, fps, master, ovDir, ovHave, look: project.settings.look, bars: project.settings.bars };
  const files = [];
  let doneFrames = 0;
  if (!d || d.video) {
    for (const seg of segs) {
      job.progress((doneFrames / segFrames) * vPart, `video ${Math.round((doneFrames / segFrames) * 100)}%`);
      files.push(await renderSegment(ctx, seg, o, job.signal));
      doneFrames += seg.f1 - seg.f0;
    }
  }
  job.progress(vPart, "sound");
  const { mix, gain, lufs } = await mixSound(ctx, project, projectDir, endF / fps, job.signal);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const list = path.join(projectDir, "cache", `list_${hash(files)}.txt`);
  if (files.length) fs.writeFileSync(list, files.map((f) => `file 'seg/${path.basename(f)}'`).join("\n") + "\n");
  const ext = path.extname(out);
  const part = out.slice(0, out.length - ext.length) + ".part" + (ext || ".mp4");
  // a nested sequence keeps its sound as it is (the main sequence sets the loudness once)
  const af = normalize ? `volume=${gain.toFixed(2)}dB,alimiter=limit=0.891:level=false` : "anull";
  const dur = (total / fps).toFixed(4);
  if (plain) {
    job.progress(0.95, "joining");
    await run(ffmpegPath(), ["-hide_banner", "-v", "error", "-nostdin", "-y", "-f", "concat", "-safe", "0", "-i", list, "-i", mix,
      "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", af,
      "-c:a", "aac", "-b:a", master ? "320k" : "160k", "-movflags", "+faststart", "-t", dur, part],
    { cwd: projectDir, signal: job.signal });
  } else {
    // the final encode: the cached pieces (from the first one's start) and the mix, cut to the range
    const args = ["-hide_banner", "-v", "error", "-stats", "-nostdin", "-y"];
    let n = 0, vIn = -1, aIn = -1;
    if (d.video) { args.push("-ss", ((F0 - segs[0].f0) / fps).toFixed(5), "-t", dur, "-f", "concat", "-safe", "0", "-i", list); vIn = n++; }
    if (d.audio) { args.push("-ss", (F0 / fps).toFixed(5), "-t", dur, "-i", mix); aIn = n++; }
    if (vIn >= 0) {
      args.push("-map", `${vIn}:v`);
      if (d.fps && d.fps !== fps) args.push("-vf", `fps=${fpsArg(d.fps)}`);
      args.push(...videoArgs(d, { gpu: hasNvenc() }), "-g", String(Math.round((d.fps || fps) * 2)));
    }
    if (aIn >= 0) args.push("-map", `${aIn}:a`, "-af", af, ...audioArgs(d));
    if (/\.(mp4|mov|m4a)$/i.test(out)) args.push("-movflags", "+faststart");
    args.push("-t", dur, part);
    const secs = total / fps;
    await run(ffmpegPath(), args, {
      cwd: projectDir, signal: job.signal,
      onStderr: (line) => {
        const m = /time=(\d+):(\d+):([\d.]+)/.exec(line);
        if (m) { const tt = +m[1] * 3600 + +m[2] * 60 + +m[3]; job.progress(vPart + 0.06 + Math.min(1, tt / secs) * (0.99 - vPart - 0.06), `encoding ${Math.round(Math.min(1, tt / secs) * 100)}%`); }
      },
    });
  }
  fs.rmSync(out, { force: true });
  fs.renameSync(part, out);
  const vw = d && !d.video ? 0 : W;
  return { file: out, seconds: Math.round((total / fps) * 100) / 100, width: vw, height: vw ? H : 0, lufs: lufs === null ? null : Math.round((lufs + gain) * 10) / 10 };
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
