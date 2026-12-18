// Timelines to and from other editors: EDL (CMX 3600), XML (Final Cut Pro 7 / xmeml), FCPXML and OTIO.
// What goes across: the clips of the picture tracks (V1 and the upper tracks), the sound tracks and the
// camera sound, with their place, source in and length (and speed in EDL). Texts, shapes, 3D, light leaks
// and effects stay in ET-MOTION. On import the files are added to the project and the clips are put after
// the end of the shown sequence.
import { videoTracks } from "./edit.js";
import { realSpeed } from "./keyframes.js";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const urlBody = (p) => encodeURI(String(p).replace(/\\/g, "/").replace(/^\//, "")).replace(/[#?&']/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const fileUrl = (p) => "file://localhost/" + urlBody(p);
const fileUrl3 = (p) => "file:///" + urlBody(p);

// A file:// address back to a path on this computer.
export function urlPath(u) {
  let s = String(u || "").trim();
  if (!/^file:/i.test(s)) return s;
  s = s.replace(/^file:\/\/(localhost)?/i, "");
  try { s = decodeURIComponent(s); } catch { /* keep */ }
  if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1);
  return s;
}

// ---------- what the sequence holds ----------
// Splits a list of clips (sorted by start) into lists without overlaps (whole frames): other editors
// cannot have two clips at once on one track, so an overlapping clip goes on a track of its own.
function noOverlap(list, fps) {
  const F = (s) => Math.round(s * fps);
  const out = [];
  for (const e of list) {
    let tr = out.find((t) => F(t.at(-1).start) + F(t.at(-1).dur) <= F(e.start));
    if (!tr) out.push(tr = []);
    tr.push(e);
  }
  return out.length ? out : [[]];
}

function clipsOf(project) {
  const p = project, media = p.media || {}, fps = p.settings.fps;
  const real = (c) => { const m = media[c.media]; return m && m.path && !m.pending && m.kind !== "model" ? m : null; };
  const entry = (c, m) => ({ c, m, name: m.name, path: m.path, start: c.start, dur: c.dur, in: c.in || 0, speed: c.speed || 1 });
  const video = videoTracks(p).flatMap((tr) => noOverlap(tr.clips.filter((c) => real(c) && real(c).kind !== "audio").sort((a, b) => a.start - b.start).map((c) => entry(c, real(c))), fps));
  const camera = videoTracks(p).flatMap((tr) => tr.clips.filter((c) => c.sound && real(c)?.audio && realSpeed(c)).map((c) => entry(c, real(c)))).sort((a, b) => a.start - b.start);
  const sounds = p.tracks.filter((tr) => tr.kind === "audio" || tr.kind === "music").flatMap((tr) => noOverlap(tr.clips.filter((c) => real(c)).sort((a, b) => a.start - b.start).map((c) => entry(c, real(c))), fps));
  // camera sound overlaps itself where clips of several tracks play at once: one track per layer
  const cam = noOverlap(camera, fps).filter((t) => t.length);
  const audio = [...cam, ...sounds].filter((t) => t.length);
  return { video: video.filter((t, i) => i === 0 || t.length), audio, camTracks: cam.length };
}

const endOf = (tracks) => tracks.flat().reduce((e, x) => Math.max(e, x.start + x.dur), 0);

// ---------- export ----------
export function exportTimeline(project, kind) {
  const base = (project.name || "Sequence").replace(/[\\/:*?"<>|]+/g, "_");
  if (kind === "edl") return { name: base + ".edl", data: toEdl(project) };
  if (kind === "xml") return { name: base + ".xml", data: toXmeml(project) };
  if (kind === "fcpxml") return { name: base + ".fcpxml", data: toFcpxml(project) };
  if (kind === "otio") return { name: base + ".otio", data: toOtio(project) };
  throw new Error("Unknown format " + kind);
}

function tcOf(f, R) {
  const ff = f % R, s = Math.floor(f / R);
  const p2 = (n) => String(n).padStart(2, "0");
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}:${p2(ff)}`;
}

function toEdl(p) {
  const fps = p.settings.fps, R = Math.round(fps);
  const F = (s) => Math.round(s * fps);
  const { video, audio } = clipsOf(p);
  const out = [`TITLE: ${p.name || "Sequence"}`, "FCM: NON-DROP FRAME", ""];
  let n = 1;
  const event = (e, ch) => {
    const srcIn = F(e.in), srcOut = srcIn + F(e.dur * e.speed);
    out.push(`${String(n).padStart(3, "0")}  AX       ${ch.padEnd(5)} C        ${tcOf(srcIn, R)} ${tcOf(srcOut, R)} ${tcOf(F(e.start), R)} ${tcOf(F(e.start + e.dur), R)}`);
    if (e.speed !== 1) out.push(`M2   AX       ${(fps * e.speed).toFixed(1).padStart(5, "0")}                ${tcOf(srcIn, R)}`);
    out.push(`* FROM CLIP NAME: ${e.name}`, `* SOURCE FILE: ${e.path}`, "");
    n++;
  };
  // CMX 3600 has one picture track: V1 (the upper tracks follow as their own events)
  video.forEach((tr) => tr.forEach((e) => event(e, "V")));
  audio.forEach((tr, i) => tr.forEach((e) => event(e, i === 0 ? "A" : "A" + (i + 1))));
  return out.join("\r\n");
}

function rateXml(fps) {
  const R = Math.round(fps), ntsc = Math.abs(fps - R) > 0.001;
  return `<rate><timebase>${R}</timebase><ntsc>${ntsc ? "TRUE" : "FALSE"}</ntsc></rate>`;
}

function toXmeml(p) {
  const fps = p.settings.fps, R = Math.round(fps);
  const F = (s) => Math.round(s * R);
  const { video, audio } = clipsOf(p);
  const rate = rateXml(fps);
  const files = new Map();
  let ci = 1;
  const fileXml = (e) => {
    const m = e.m;
    if (files.has(m.id)) return `<file id="${files.get(m.id)}"/>`;
    const id = `file-${files.size + 1}`;
    files.set(m.id, id);
    const dur = m.kind === "image" ? 1 : F(m.duration || e.dur);
    return `<file id="${id}"><name>${esc(m.name)}</name><pathurl>${esc(fileUrl(m.path))}</pathurl>${rate}<duration>${dur}</duration>` +
      `<media>${m.kind !== "audio" ? `<video><samplecharacteristics>${rate}<width>${m.width || p.settings.width}</width><height>${m.height || p.settings.height}</height></samplecharacteristics></video>` : ""}` +
      `${m.audio || m.kind === "audio" ? `<audio><samplecharacteristics><depth>16</depth><samplerate>${m.audioRate || 48000}</samplerate></samplecharacteristics><channelcount>2</channelcount></audio>` : ""}</media></file>`;
  };
  const item = (e, audioTrack) => {
    const srcIn = F(e.in), srcOut = srcIn + F(e.dur * e.speed);
    return `<clipitem id="clipitem-${ci++}"><name>${esc(e.name)}</name><enabled>TRUE</enabled><duration>${F(e.m.duration || e.dur)}</duration>${rate}` +
      `<start>${F(e.start)}</start><end>${F(e.start + e.dur)}</end><in>${srcIn}</in><out>${srcOut}</out>${fileXml(e)}` +
      (audioTrack ? `<sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>` : "") + `</clipitem>`;
  };
  const total = Math.max(F(endOf(video)), F(endOf(audio)));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5">\n<sequence id="sequence-1"><name>${esc(p.name || "Sequence")}</name><duration>${total}</duration>${rate}` +
    `<timecode>${rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>` +
    `<media><video><format><samplecharacteristics>${rate}<width>${p.settings.width}</width><height>${p.settings.height}</height><pixelaspectratio>square</pixelaspectratio></samplecharacteristics></format>\n` +
    video.map((tr) => `<track>${tr.map((e) => item(e, false)).join("\n")}</track>\n`).join("") +
    `</video><audio>\n` + audio.map((tr) => `<track>${tr.map((e) => item(e, true)).join("\n")}</track>\n`).join("") +
    `</audio></media></sequence>\n</xmeml>\n`;
}

function toFcpxml(p) {
  const fps = p.settings.fps, R = Math.round(fps), ntsc = Math.abs(fps - R) > 0.001;
  const [num, den] = ntsc ? [1001, R * 1000] : [1, R];
  const F = (s) => Math.round(s * fps);
  const T = (f) => (f === 0 ? "0s" : `${f * num}/${den}s`);
  // in FCPXML a picture clip carries its own camera sound, so only the sound tracks go down in lanes
  const { video, audio: allAudio, camTracks } = clipsOf(p);
  const audio = allAudio.slice(camTracks);
  const assets = new Map();
  const assetId = (e) => {
    if (!assets.has(e.m.id)) assets.set(e.m.id, { id: "r" + (assets.size + 2), m: e.m });
    return assets.get(e.m.id).id;
  };
  // the main storyline: V1 with gaps; everything else hangs on it (lanes up for pictures, down for sound)
  const spine = [];
  let at = 0;
  for (const e of video[0] || []) {
    const s = F(e.start), d = F(e.dur);
    if (s > at) spine.push({ gap: true, offset: at, dur: s - at, start: at, kids: [] });
    spine.push({ e, offset: s, dur: d, start: F(e.in), kids: [] });
    at = s + d;
  }
  const end = Math.max(F(endOf(video)), F(endOf(audio)));
  if (end > at) spine.push({ gap: true, offset: at, dur: end - at, start: at, kids: [] });
  const hang = (e, lane) => {
    const s = F(e.start);
    const host = spine.find((x) => s >= x.offset && s < x.offset + x.dur) || spine.at(-1);
    if (host) host.kids.push({ e, lane, offset: host.start + (s - host.offset) });
  };
  video.slice(1).forEach((tr, i) => tr.forEach((e) => hang(e, i + 1)));
  audio.forEach((tr, i) => tr.forEach((e) => hang(e, -(i + 1))));
  const clipXml = (x, extra = "") => {
    const e = x.e, id = assetId(e);
    const still = e.m.kind === "image";
    // a picture clip whose camera sound is off uses only the picture of its file
    const pictureOnly = !extra.includes('lane="-') && e.m.kind !== "audio" && e.m.audio && !e.c.sound;
    return `<asset-clip ref="${id}" name="${esc(e.name)}" offset="${T(x.offset)}" start="${T(F(e.in))}" duration="${T(F(e.dur))}"${extra}${still ? "" : ' tcFormat="NDF"'}${pictureOnly ? ' srcEnable="video"' : ""}`;
  };
  const body = spine.map((x) => {
    const kids = x.kids.map((k) => clipXml(k, ` lane="${k.lane}"`) + (k.lane < 0 ? ' audioRole="dialogue"' : "") + "/>").join("");
    if (x.gap) return `<gap name="Gap" offset="${T(x.offset)}" start="${T(x.start)}" duration="${T(x.dur)}">${kids}</gap>`;
    return clipXml(x) + `>${kids}</asset-clip>`;
  }).join("\n");
  const fmtName = `FFVideoFormat${p.settings.height}p${ntsc ? String(fps.toFixed(2)).replace(".", "") : R}`;
  const res = [...assets.values()].map(({ id, m }) => `<asset id="${id}" name="${esc(m.name)}" start="0s" duration="${T(F(m.duration || 0))}" hasVideo="${m.kind !== "audio" ? 1 : 0}" hasAudio="${m.audio || m.kind === "audio" ? 1 : 0}" format="r1" src="${esc(fileUrl3(m.path))}"/>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n<fcpxml version="1.9">\n<resources>\n<format id="r1" name="${fmtName}" frameDuration="${num}/${den}s" width="${p.settings.width}" height="${p.settings.height}"/>\n${res}\n</resources>\n` +
    `<library><event name="ET-MOTION"><project name="${esc(p.name || "Sequence")}"><sequence format="r1" duration="${T(end)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k"><spine>\n${body}\n</spine></sequence></project></event></library>\n</fcpxml>\n`;
}

function toOtio(p) {
  const fps = p.settings.fps;
  const RT = (s) => ({ OTIO_SCHEMA: "RationalTime.1", rate: fps, value: Math.round(s * fps) });
  const TR = (a, d) => ({ OTIO_SCHEMA: "TimeRange.1", start_time: RT(a), duration: RT(d) });
  const { video, audio } = clipsOf(p);
  const F = (s) => Math.round(s * fps);
  const track = (list, kind, name) => {
    const children = [];
    let at = 0;                                     // frames
    for (const e of list) {
      if (F(e.start) > at) children.push({ OTIO_SCHEMA: "Gap.1", name: "", source_range: TR(0, (F(e.start) - at) / fps), effects: [], markers: [], metadata: {} });
      children.push({
        OTIO_SCHEMA: "Clip.1", name: e.name, source_range: TR(e.in, e.dur), effects: e.speed !== 1 ? [{ OTIO_SCHEMA: "LinearTimeWarp.1", name: "", effect_name: "LinearTimeWarp", time_scalar: e.speed, metadata: {} }] : [], markers: [], metadata: {},
        media_reference: { OTIO_SCHEMA: "ExternalReference.1", name: e.name, target_url: fileUrl3(e.path), available_range: e.m.duration ? TR(0, e.m.duration) : null, metadata: {} },
      });
      at = F(e.start) + F(e.dur);
    }
    return { OTIO_SCHEMA: "Track.1", name, kind, children, source_range: null, effects: [], markers: [], metadata: {} };
  };
  const markers = (p.marks || []).map((m) => ({ OTIO_SCHEMA: "Marker.2", name: m.name || "", marked_range: TR(m.t, 0), color: String(m.color || "green").toUpperCase(), comment: m.note || "", metadata: {} }));
  const tl = {
    OTIO_SCHEMA: "Timeline.1", name: p.name || "Sequence", global_start_time: RT(0), metadata: { "ET-MOTION": { fps, width: p.settings.width, height: p.settings.height } },
    tracks: { OTIO_SCHEMA: "Stack.1", name: "tracks", source_range: null, effects: [], markers, metadata: {},
      children: [...video.map((l, i) => track(l, "Video", "V" + (i + 1))), ...audio.map((l, i) => track(l, "Audio", "A" + (i + 1)))] },
  };
  return JSON.stringify(tl, null, 2);
}

// ---------- import ----------
// Reads a timeline file: { name, fps, video: [[clip]], audio: [[clip]], marks }, clip = { path, name, start, in, dur, speed, sound }
// (seconds; video[0] is the lowest picture track).
export function parseTimeline(text, fileName, fps) {
  const ext = (fileName.split(".").pop() || "").toLowerCase();
  const head = text.slice(0, 400).toLowerCase();
  if (ext === "otio" || (ext === "json" && head.includes("otio_schema"))) return parseOtio(text);
  if (ext === "fcpxml" || head.includes("<fcpxml")) return parseFcpxml(text);
  if (ext === "xml" || head.includes("<xmeml")) return parseXmeml(text);
  if (ext === "edl" || /^\s*title:/im.test(text.slice(0, 200))) return parseEdl(text, fps);
  throw new Error("Unknown timeline file: " + fileName);
}

function parseOtio(text) {
  const tl = JSON.parse(text);
  const rt = (r) => (r ? (Number(r.value) || 0) / (Number(r.rate) || 1) : 0);
  const out = { name: tl.name || "", fps: tl.global_start_time?.rate || null, video: [], audio: [], marks: [] };
  const durOf = (x) => x.source_range ? rt(x.source_range.duration) : (x.children || []).reduce((s, k) => s + (k.OTIO_SCHEMA?.startsWith("Transition") ? 0 : durOf(k)), 0);
  const stack = tl.tracks || {};
  for (const m of stack.markers || []) out.marks.push({ t: rt(m.marked_range?.start_time), name: m.name || "", color: String(m.color || "green").toLowerCase() });
  for (const tr of stack.children || []) {
    if (!String(tr.OTIO_SCHEMA || "").startsWith("Track")) continue;
    const list = [];
    let at = 0;
    for (const x of tr.children || []) {
      const sc = String(x.OTIO_SCHEMA || "");
      if (sc.startsWith("Transition")) continue;
      const d = durOf(x);
      if (sc.startsWith("Clip")) {
        const ref = x.media_reference || x.media_references?.[x.active_media_reference_key || "DEFAULT_MEDIA"];
        const warp = (x.effects || []).find((f) => String(f.OTIO_SCHEMA || "").startsWith("LinearTimeWarp"));
        if (ref?.target_url) list.push({ path: urlPath(ref.target_url), name: x.name || "", start: at, in: rt(x.source_range?.start_time), dur: d, speed: Number(warp?.time_scalar) || 1 });
      }
      at += d;
    }
    (tr.kind === "Audio" ? out.audio : out.video).push(list);
  }
  return out;
}

function xmlDoc(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("This file is not readable XML.");
  return doc;
}
const kid = (el, name) => [...(el?.children || [])].find((c) => c.tagName === name) || null;
const kids = (el, name) => [...(el?.children || [])].filter((c) => c.tagName === name);
const num = (el, name) => Number(kid(el, name)?.textContent);

function parseXmeml(text) {
  const doc = xmlDoc(text);
  const seq = doc.querySelector("sequence");
  if (!seq) throw new Error("No sequence in this XML.");
  const rateOf = (el) => { const r = kid(el, "rate"); const tb = num(r, "timebase") || 25; return kid(r, "ntsc")?.textContent === "TRUE" ? (tb * 1000) / 1001 : tb; };
  const fps = rateOf(seq);
  const files = new Map();
  for (const f of doc.querySelectorAll("file[id]")) { const u = kid(f, "pathurl")?.textContent; if (u) files.set(f.getAttribute("id"), { path: urlPath(u), name: kid(f, "name")?.textContent || "" }); }
  const media = kid(seq, "media");
  const read = (track) => {
    const list = [];
    let prevEnd = 0;
    for (const it of kids(track, "clipitem")) {
      if (kid(it, "enabled")?.textContent === "FALSE") continue;
      const fid = kid(it, "file")?.getAttribute("id");
      const f = files.get(fid);
      if (!f) continue;
      let s = num(it, "start"), e = num(it, "end");
      const a = num(it, "in"), b = num(it, "out");
      if (!(s >= 0)) s = prevEnd;
      if (!(e >= 0)) e = s + (b - a);
      prevEnd = e;
      const span = Math.max(1, e - s);
      list.push({ path: f.path, name: kid(it, "name")?.textContent || f.name, start: s / fps, in: (a || 0) / fps, dur: span / fps, speed: b > a ? Math.round(((b - a) / span) * 100) / 100 : 1 });
    }
    return list;
  };
  return {
    name: kid(seq, "name")?.textContent || "", fps,
    video: kids(kid(media, "video"), "track").map(read),
    audio: kids(kid(media, "audio"), "track").map(read),
    marks: kids(seq, "marker").map((m) => ({ t: num(m, "in") / fps, name: kid(m, "name")?.textContent || "" })),
  };
}

function parseFcpxml(text) {
  const doc = xmlDoc(text);
  const time = (s) => {
    if (!s) return 0;
    const v = String(s).replace(/s$/, "");
    if (v.includes("/")) { const [a, b] = v.split("/").map(Number); return b ? a / b : 0; }
    return Number(v) || 0;
  };
  const assets = new Map();
  for (const a of doc.querySelectorAll("asset")) {
    const src = a.getAttribute("src") || a.querySelector("media-rep")?.getAttribute("src");
    if (src) assets.set(a.getAttribute("id"), { path: urlPath(src), name: a.getAttribute("name") || "", audio: a.getAttribute("hasAudio") === "1", video: a.getAttribute("hasVideo") !== "0" });
  }
  const seq = doc.querySelector("sequence");
  const spine = seq?.querySelector(":scope > spine");
  if (!spine) throw new Error("No sequence in this FCPXML.");
  const tc0 = time(seq.getAttribute("tcStart"));
  const fd = doc.querySelector("format")?.getAttribute("frameDuration");
  const fps = fd ? Math.round((1 / time(fd)) * 1000) / 1000 : null;
  const video = [[]], audio = [];
  const refOf = (el) => el.getAttribute("ref") || el.querySelector("video[ref], audio[ref]")?.getAttribute("ref");
  const put = (el, abs, lane) => {
    const a = assets.get(refOf(el));
    if (!a) return;
    const clip = { path: a.path, name: el.getAttribute("name") || a.name, start: abs, in: time(el.getAttribute("start")), dur: time(el.getAttribute("duration")), speed: 1 };
    const onlySound = !a.video || el.querySelector(":scope > audio") && !el.querySelector(":scope > video");
    if (lane < 0 || onlySound) { const i = lane < 0 ? -lane - 1 : 0; while (audio.length <= i) audio.push([]); audio[i].push(clip); }
    else { while (video.length <= lane) video.push([]); clip.sound = a.audio && lane === 0 && el.getAttribute("srcEnable") !== "video"; video[lane].push(clip); }
  };
  // a clip of the storyline, then the clips connected to it (lane: up = pictures, down = sound)
  const walk = (el, abs, lane) => {
    if (el.tagName === "asset-clip" || el.tagName === "clip") put(el, abs, lane);
    for (const k of el.children) {
      if (!k.hasAttribute("offset") || !k.hasAttribute("lane")) continue;
      walk(k, abs + time(k.getAttribute("offset")) - time(el.getAttribute("start")), Number(k.getAttribute("lane")));
    }
  };
  for (const el of spine.children) {
    if (!el.hasAttribute("offset")) continue;
    walk(el, time(el.getAttribute("offset")) - tc0, 0);
  }
  return { name: seq.closest("project")?.getAttribute("name") || "", fps, video, audio, marks: [] };
}

function parseEdl(text, fps) {
  const R = Math.round(fps);
  const tcF = (s) => { const n = s.split(/[:;.]/).map(Number); return ((n[0] * 60 + n[1]) * 60 + n[2]) * R + n[3]; };
  const events = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^(\d+)\s+(\S+)\s+(\S+)\s+(C|D|W\d+|K\s*B?|K\s*O?)\s*(\d+)?\s+(\d\d[:;]\d\d[:;]\d\d[:;.]\d\d)\s+(\d\d[:;]\d\d[:;]\d\d[:;.]\d\d)\s+(\d\d[:;]\d\d[:;]\d\d[:;.]\d\d)\s+(\d\d[:;]\d\d[:;]\d\d[:;.]\d\d)/.exec(line);
    if (m) {
      cur = { reel: m[2], ch: m[3].toUpperCase(), srcIn: tcF(m[6]), srcOut: tcF(m[7]), recIn: tcF(m[8]), recOut: tcF(m[9]), name: "", path: "", speed: 1 };
      events.push(cur);
      continue;
    }
    if (!cur) continue;
    let c;
    if ((c = /^\*\s*FROM CLIP NAME:\s*(.+)$/i.exec(line))) cur.name = c[1].trim();
    else if ((c = /^\*\s*SOURCE FILE:\s*(.+)$/i.exec(line))) cur.path = c[1].trim();
    else if ((c = /^M2\s+\S+\s+(-?[\d.]+)/i.exec(line))) cur.speed = Math.abs(Number(c[1]) / fps) || 1;
  }
  if (!events.length) throw new Error("No events in this EDL.");
  const zero = Math.min(...events.map((e) => e.recIn));
  const video = [[]], audio = [];
  for (const e of events) {
    if (e.reel === "BL" || e.reel === "BLACK") continue;
    const clip = { path: e.path, name: e.name || e.reel, reel: e.reel, start: (e.recIn - zero) / fps, in: e.srcIn / fps, dur: Math.max(1, e.recOut - e.recIn) / fps, speed: e.speed };
    if (e.ch.includes("V")) video[0].push({ ...clip });
    const a = /A(\d*)/.exec(e.ch);
    if (a) {
      const i = e.ch.includes("AA") ? 0 : Math.max(0, (Number(a[1]) || 1) - 1);
      while (audio.length <= i) audio.push([]);
      audio[i].push({ ...clip });
    }
  }
  return { name: "", fps, video, audio, marks: [] };
}

// The files a parsed timeline needs (paths), and which of its clips only have a name (EDLs without a
// SOURCE FILE line): those are looked up among the project's files by name.
export function neededPaths(parsed) {
  const set = new Set();
  for (const tr of [...parsed.video, ...parsed.audio]) for (const c of tr) if (c.path) set.add(c.path);
  return [...set];
}

// Puts the parsed clips into the shown sequence after its end, inside a store change (pp = the project).
// byPath(path) / byName(name) give a media record or null. Returns how many clips were put and skipped.
export function placeTimeline(pp, parsed, { byPath, byName, newClipId, overwrite, addTrack, at }) {
  let placed = 0, skipped = 0;
  const fps = pp.settings.fps;
  const snap = (s) => Math.round(s * fps) / fps;
  const mediaOf = (c) => (c.path && byPath(c.path)) || byName(c.name) || (c.reel && byName(c.reel)) || null;
  // camera sound: a sound clip of the same file at the same place as a picture clip becomes that clip's sound
  const pics = parsed.video.flat();
  const isCamera = (c) => pics.some((v) => v.path && v.path === c.path && Math.abs(v.start - c.start) < 0.02 && Math.abs(v.in - c.in) < 0.05);
  for (const c of pics) if (!c.sound && parsed.audio.flat().some((a) => a.path === c.path && Math.abs(c.start - a.start) < 0.02 && Math.abs(c.in - a.in) < 0.05)) c.sound = true;
  const vts = videoTracks(pp);
  parsed.video.forEach((list, i) => {
    if (!list.length) return;
    let tr = vts[i];
    if (!tr) { tr = addTrack(pp, "layer"); vts.push(tr); }
    for (const c of list) {
      const m = mediaOf(c);
      if (!m || m.kind === "audio") { skipped++; continue; }
      const dur = snap(c.dur);
      if (dur <= 0) continue;
      overwrite(tr, { id: newClipId(), media: m.id, start: snap(at + c.start), in: Math.max(0, c.in), dur, ...(c.speed && Math.abs(c.speed - 1) > 0.001 ? { speed: c.speed } : {}), ...(c.sound && m.audio ? { sound: true } : {}) });
      placed++;
    }
  });
  const ats = pp.tracks.filter((t) => t.kind === "audio");
  let k = 0;
  for (const list of parsed.audio) {
    const rest = list.filter((c) => !isCamera(c));
    if (!rest.length) continue;
    let tr = ats[k];
    if (!tr) { tr = addTrack(pp, "audio"); ats.push(tr); }
    k++;
    for (const c of rest) {
      const m = mediaOf(c);
      if (!m || !(m.kind === "audio" || m.audio)) { skipped++; continue; }
      const dur = snap(c.dur);
      if (dur <= 0) continue;
      overwrite(tr, { id: newClipId(), media: m.id, start: snap(at + c.start), in: Math.max(0, c.in), dur });
      placed++;
    }
  }
  for (const mk of parsed.marks || []) {
    pp.marks = pp.marks || [];
    pp.marks.push({ id: newClipId(), t: snap(at + mk.t), name: mk.name || "", color: ["green", "red", "blue", "yellow", "purple", "orange"].includes(mk.color) ? mk.color : "green", dur: 0 });
  }
  return { placed, skipped };
}
