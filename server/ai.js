// The AI models (ONNX) that the smart tools use: where they come from, downloading them once (with a
// size and SHA-256 check), and running them on the graphics card (DirectML on Windows) or else the CPU.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const MODELS = {
  // RobustVideoMatting (Lin et al.), GPL-3.0: people cut out of video, frame after frame
  rvm: {
    name: "RobustVideoMatting", file: "rvm_mobilenetv3_fp32.onnx", size: 14975696,
    url: "https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx",
    sha256: "88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828", source: "github.com/PeterL1n/RobustVideoMatting", license: "GPL-3.0",
    gpu: ["dml", "webgpu"],
  },
  // LaMa (Suvorov et al.), Apache-2.0: paints what is behind a removed object
  lama: {
    name: "LaMa", file: "lama_fp32.onnx", size: 208044816,
    url: "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
    sha256: "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6", source: "huggingface.co/Carve/LaMa-ONNX", license: "Apache-2.0",
    gpu: ["webgpu"],              // DirectML stops at its Fourier MatMul (onnxruntime 1.31)
  },
};

export const modelDir = (dataDir) => path.join(dataDir, "models");
export const modelPath = (dataDir, id) => path.join(modelDir(dataDir), MODELS[id].file);
export const hasModel = (dataDir, id) => { try { return fs.statSync(modelPath(dataDir, id)).size === MODELS[id].size; } catch { return false; } };

export function modelInfo(dataDir) {
  return Object.fromEntries(Object.entries(MODELS).map(([id, m]) => [id, { name: m.name, size: m.size, source: m.source, license: m.license, ready: hasModel(dataDir, id) }]));
}

// Downloads a model (job: progress and cancel). The file is checked before it is kept.
export async function downloadModel(dataDir, id, job) {
  const m = MODELS[id];
  if (!m) throw new Error("Unknown model");
  if (hasModel(dataDir, id)) return { ready: true };
  fs.mkdirSync(modelDir(dataDir), { recursive: true });
  const part = modelPath(dataDir, id) + ".part";
  const ctl = new AbortController();
  const timer = setInterval(() => { if (job.signal.cancelled) ctl.abort(); }, 300);
  try {
    const r = await fetch(m.url, { signal: ctl.signal, redirect: "follow" });
    if (!r.ok) throw new Error(`Download failed: ${r.status} ${r.statusText}`);
    const out = fs.createWriteStream(part);
    const sha = crypto.createHash("sha256");
    let got = 0;
    for await (const chunk of r.body) {
      sha.update(chunk);
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((res) => out.once("drain", res));
      job.progress(Math.min(0.99, got / m.size), `${Math.round(got / 1048576)} / ${Math.round(m.size / 1048576)} MB`);
    }
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
    const digest = sha.digest("hex");
    if (got !== m.size) throw new Error(`The download is incomplete (${got} of ${m.size} bytes).`);
    if (m.sha256 && digest !== m.sha256) throw new Error("The downloaded file is not the expected one (checksum).");
    fs.renameSync(part, modelPath(dataDir, id));
    return { ready: true, sha256: digest };
  } catch (e) {
    try { fs.rmSync(part, { force: true }); } catch { /* not there */ }
    if (job.signal.cancelled) throw Object.assign(new Error("Cancelled"), { cancelled: true });
    throw e;
  } finally { clearInterval(timer); }
}

// ---------- running ----------
let ort = null;
const sessions = new Map();
async function runtime() {
  if (!ort) {
    const mod = await import("onnxruntime-node");
    ort = mod.default ?? mod;
    ort.env.logLevel = "error";
  }
  return ort;
}

// A loaded model; on the graphics card when it can, else on the CPU. {session, ort, device}
export async function session(dataDir, id, { cpu = false } = {}) {
  const key = id + (cpu ? ":cpu" : "");
  if (sessions.has(key)) return sessions.get(key);
  if (!hasModel(dataDir, id)) throw Object.assign(new Error(`The ${MODELS[id].name} model is not downloaded yet.`), { needModel: id });
  const o = await runtime();
  const file = modelPath(dataDir, id);
  const tries = cpu || process.platform !== "win32" ? ["cpu"] : [...MODELS[id].gpu, "cpu"];
  let last = null;
  for (const ep of tries) {
    try {
      const s = await o.InferenceSession.create(file, { executionProviders: [ep], graphOptimizationLevel: "all", logSeverityLevel: 3, ...(ep === "dml" ? { enableMemPattern: false, executionMode: "sequential" } : {}) });
      const v = { session: s, ort: o, device: ep === "cpu" ? "cpu" : "gpu" };
      sessions.set(key, v);
      return v;
    } catch (e) { last = e; }
  }
  throw last;
}

export function dropSessions() {
  for (const v of sessions.values()) v.session.release?.().catch?.(() => {});
  sessions.clear();
}
