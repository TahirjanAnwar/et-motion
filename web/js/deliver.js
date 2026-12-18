// Export settings shared by the Export page and the server: the presets, the choices of the Video /
// Audio / File tabs, and the FFmpeg arguments of the final encode.

export const FORMATS = ["mp4", "mov"];
export const CODECS = {
  h264: { formats: ["mp4", "mov"], quality: true },
  h265: { formats: ["mp4", "mov"], quality: true },
  prores_hq: { formats: ["mov"] },
  prores: { formats: ["mov"] },
  prores_lt: { formats: ["mov"] },
  dnxhr_hq: { formats: ["mov"] },
};
export const QUALITIES = ["best", "high", "medium", "low", "bitrate"];
export const FPS_LIST = [0, 23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
export const ACODECS = { aac: { formats: ["mp4", "mov"] }, pcm24: { formats: ["mov"] }, pcm16: { formats: ["mov"] } };
export const ABITRATES = [128, 192, 256, 320];
export const RATES = [44100, 48000];

export const DELIVER_DEFAULT = {
  video: true, format: "mp4", vcodec: "h264", res: 0, fps: 0, quality: "best", mbps: 40,
  audio: true, acodec: "aac", abr: 320, rate: 48000, channels: 2,
  naming: "custom", unique: true,
};

// The preset row. res 0 = the timeline's size.
export const PRESETS = [
  { id: "custom" },
  { id: "h264", d: { format: "mp4", vcodec: "h264", res: 0, quality: "best", acodec: "aac", abr: 320 } },
  { id: "h265", d: { format: "mp4", vcodec: "h265", res: 0, quality: "best", acodec: "aac", abr: 320 } },
  { id: "prores", d: { format: "mov", vcodec: "prores_hq", res: 0, acodec: "pcm24" } },
  { id: "youtube", d: { format: "mp4", vcodec: "h264", res: 1080, quality: "bitrate", mbps: 16, acodec: "aac", abr: 320, rate: 48000 } },
  { id: "vimeo", d: { format: "mp4", vcodec: "h264", res: 1080, quality: "bitrate", mbps: 20, acodec: "aac", abr: 320, rate: 48000 } },
];

// Settings made valid: a codec the format can hold, an audio codec the format can hold.
export function deliverOf(d = {}) {
  const o = { ...DELIVER_DEFAULT, ...d };
  if (!FORMATS.includes(o.format)) o.format = "mp4";
  if (!CODECS[o.vcodec]) o.vcodec = "h264";
  if (!CODECS[o.vcodec].formats.includes(o.format)) o.format = CODECS[o.vcodec].formats[0];   // ProRes / DNxHR need MOV
  if (!ACODECS[o.acodec]?.formats.includes(o.format)) o.acodec = "aac";
  if (!QUALITIES.includes(o.quality)) o.quality = "best";
  o.mbps = Math.max(1, Math.min(400, Number(o.mbps) || 40));
  o.fps = FPS_LIST.includes(Number(o.fps)) ? Number(o.fps) : 0;
  o.res = Math.max(0, Number(o.res) || 0);
  if (!ABITRATES.includes(Number(o.abr))) o.abr = 320;
  if (!RATES.includes(Number(o.rate))) o.rate = 48000;
  o.channels = Number(o.channels) === 1 ? 1 : 2;
  o.video = o.video !== false; o.audio = o.audio !== false;
  if (!o.video && !o.audio) o.audio = true;
  return o;
}

// Which preset these settings are (or "custom").
export function presetOf(d) {
  const o = deliverOf(d);
  if (!o.video) return "custom";
  for (const p of PRESETS) {
    if (!p.d) continue;
    const same = Object.entries(p.d).every(([k, v]) => {
      if ((k === "quality" || k === "mbps") && !CODECS[o.vcodec].quality) return true;
      if (k === "mbps" && o.quality !== "bitrate") return true;
      return o[k] === v;
    });
    if (same) return p.id;
  }
  return "custom";
}

export function deliverExt(d) {
  const o = deliverOf(d);
  if (!o.video) return o.acodec === "aac" ? ".m4a" : ".wav";
  return o.format === "mov" ? ".mov" : ".mp4";
}

const RATIONAL = { 23.976: "24000/1001", 29.97: "30000/1001", 59.94: "60000/1001" };
export const fpsArg = (f) => RATIONAL[f] || String(f);

// True when the cached master pieces can be copied as they are (the quick export's own settings).
export function deliverPlain(d, H, timelineFps) {
  const o = deliverOf(d);
  return o.video && o.audio && o.format === "mp4" && o.quality === "best" && (!o.fps || o.fps === timelineFps) &&
    (H >= 1440 ? o.vcodec === "h265" : o.vcodec === "h264") && o.acodec === "aac" && o.abr === 320 && o.rate === 48000 && o.channels === 2;
}

const CQ = { h264: { best: 17, high: 20, medium: 24, low: 28 }, h265: { best: 16, high: 20, medium: 24, low: 28 } };
// FFmpeg output arguments for the video (gpu: NVENC can be used).
export function videoArgs(d, { gpu }) {
  const o = deliverOf(d);
  if (o.vcodec.startsWith("prores")) {
    const profile = { prores_hq: 3, prores: 2, prores_lt: 1 }[o.vcodec];
    return ["-c:v", "prores_ks", "-profile:v", String(profile), "-pix_fmt", "yuv422p10le", "-vendor", "apl0"];
  }
  if (o.vcodec === "dnxhr_hq") return ["-c:v", "dnxhd", "-profile:v", "dnxhr_hq", "-pix_fmt", "yuv422p"];
  const hevc = o.vcodec === "h265";
  const rate = o.quality === "bitrate"
    ? ["-b:v", `${o.mbps}M`, "-maxrate", `${Math.round(o.mbps * 1.5)}M`, "-bufsize", `${o.mbps * 2}M`]
    : null;
  const q = CQ[o.vcodec][o.quality] ?? 17;
  if (gpu) {
    return [...(hevc ? ["-c:v", "hevc_nvenc", "-profile:v", "main10", "-pix_fmt", "p010le", "-tag:v", "hvc1"] : ["-c:v", "h264_nvenc", "-profile:v", "high", "-pix_fmt", "yuv420p"]),
      "-preset", "p6", "-tune", "hq", "-rc", "vbr", ...(rate || ["-cq", String(q), "-b:v", "0"])];
  }
  return [...(hevc ? ["-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1"] : ["-c:v", "libx264", "-pix_fmt", "yuv420p"]),
    "-preset", "medium", ...(rate || ["-crf", String(q - 1)])];
}

export function audioArgs(d) {
  const o = deliverOf(d);
  const codec = o.acodec === "pcm24" ? ["-c:a", "pcm_s24le"] : o.acodec === "pcm16" ? ["-c:a", "pcm_s16le"] : ["-c:a", "aac", "-b:a", `${o.abr}k`];
  return [...codec, "-ar", String(o.rate), "-ac", String(o.channels)];
}

// A short line about the settings: "H.264 · 1920×1080 · 25 fps · AAC 320 kb/s".
export function deliverSummary(d, { W, H, fps }, t) {
  const o = deliverOf(d);
  const parts = [];
  if (o.video) parts.push(t("vc_" + o.vcodec), `${W}×${H}`, `${o.fps || fps} fps`);
  if (o.audio) parts.push(o.acodec === "aac" ? `AAC ${o.abr} kb/s` : o.acodec === "pcm24" ? "PCM 24-bit" : "PCM 16-bit");
  return parts.join(" · ");
}
