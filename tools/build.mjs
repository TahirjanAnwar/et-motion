// Makes the folder of an installed ET-MOTION: the app, its packages, its own Node.js and FFmpeg 8.0.1.
// The Windows installer (tools/installer/et-motion.iss) and the Mac app (tools/build_mac.sh) are made
// from it. Run it with the Node.js that should go inside (GitHub's setup-node, or the one on this PC).
//
//   node tools/build.mjs [--out dist/stage] [--ffmpeg <folder with ffmpeg and ffprobe>]
//
// Without --ffmpeg it takes tools/ffmpeg-8.0.1/bin (the build this PC uses). node_modules is copied
// from the repository (run `npm ci --omit=dev` first on a fresh checkout); the onnxruntime files of
// other systems are left out.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const OUT = path.resolve(arg("--out", path.join(ROOT, "dist", "stage")));
const FFMPEG = path.resolve(arg("--ffmpeg", path.join(ROOT, "tools", "ffmpeg-8.0.1", "bin")));
const FFMPEG_VERSION = "8.0.1";
const win = process.platform === "win32", exe = win ? ".exe" : "";
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

const say = (...a) => console.log("[build]", ...a);
const copy = (rel, to = rel) => fs.cpSync(path.join(ROOT, rel), path.join(OUT, to), { recursive: true, dereference: true });

say(`ET-MOTION ${pkg.version} for ${process.platform}-${process.arch} -> ${OUT}`);
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// the app
for (const p of ["server", "web", "plugins", "assets", "package.json", "package-lock.json", "README.md", "LICENSE", "THIRD-PARTY-NOTICES.md"]) copy(p);
if (win) for (const p of ["ET-MOTION.cmd", "ET-MOTION.vbs"]) copy(p);

// its packages, without the onnxruntime files of other systems and processors
if (!fs.existsSync(path.join(ROOT, "node_modules"))) throw new Error("node_modules is missing: run npm ci --omit=dev first");
copy("node_modules");
const ortBin = path.join(OUT, "node_modules", "onnxruntime-node", "bin");
for (const napi of fs.existsSync(ortBin) ? fs.readdirSync(ortBin) : []) {
  const dir = path.join(ortBin, napi);
  for (const plat of fs.readdirSync(dir)) {
    if (plat !== process.platform) { fs.rmSync(path.join(dir, plat), { recursive: true, force: true }); continue; }
    for (const arch of fs.readdirSync(path.join(dir, plat))) if (arch !== process.arch) fs.rmSync(path.join(dir, plat, arch), { recursive: true, force: true });
  }
}

// its own Node.js
fs.mkdirSync(path.join(OUT, "runtime"), { recursive: true });
fs.copyFileSync(process.execPath, path.join(OUT, "runtime", "node" + exe));
if (!win) fs.chmodSync(path.join(OUT, "runtime", "node"), 0o755);

// FFmpeg 8.0.1 (GPL): ffmpeg, ffprobe, the licence and where its source is
const ffDir = path.join(OUT, "tools", `ffmpeg-${FFMPEG_VERSION}`, "bin");
fs.mkdirSync(ffDir, { recursive: true });
for (const n of ["ffmpeg", "ffprobe"]) {
  const src = path.join(FFMPEG, n + exe);
  if (!fs.existsSync(src)) throw new Error("Missing " + src);
  fs.copyFileSync(src, path.join(ffDir, n + exe));
  if (!win) fs.chmodSync(path.join(ffDir, n), 0o755);
}
const ffv = execFileSync(path.join(ffDir, "ffmpeg" + exe), ["-hide_banner", "-version"], { encoding: "utf8" }).split("\n")[0];
if (!ffv.includes(`version ${FFMPEG_VERSION}`)) throw new Error("Not FFmpeg " + FFMPEG_VERSION + ": " + ffv);
fs.copyFileSync(path.join(ROOT, "tools", "installer", "FFmpeg-LICENSE.txt"), path.join(OUT, "tools", `ffmpeg-${FFMPEG_VERSION}`, "LICENSE.txt"));
fs.writeFileSync(path.join(OUT, "tools", `ffmpeg-${FFMPEG_VERSION}`, "README.txt"),
  `${ffv.trim()}\n\nFFmpeg is free software under the GNU General Public License version 3 (LICENSE.txt).\n` +
  `Source code: https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz\n` +
  (win ? "Build: https://www.gyan.dev/ffmpeg/builds/ (essentials)\n" : "Build: https://ffmpeg.martin-riedl.de/ (static release)\n"));

// the mark of an installed copy: its data then goes to the user's own folder (server/util.js)
fs.writeFileSync(path.join(OUT, "packaged.json"), JSON.stringify({
  version: pkg.version, platform: process.platform, arch: process.arch, node: process.version, ffmpeg: FFMPEG_VERSION, built: new Date().toISOString(),
}, null, 2) + "\n");

const size = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((s, e) => s + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
say(`done: ${Math.round(size(OUT) / 1048576)} MB, Node ${process.version}, ${ffv.trim()}`);
