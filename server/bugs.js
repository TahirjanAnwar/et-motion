// Bug Reporter (server side): keeps the server's recent errors, saves reports into
// <data>/bug-reports/<time>/ and sends them as a GitHub issue with the GitHub command line (gh),
// when it is installed and signed in. Paths are cleaned first: the home folder becomes "~".
// Pictures: neither gh nor GitHub's API can put one into an issue, only its web page can. A report with
// pictures therefore opens that page with the text filled in, and the user pastes the picture there.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { run, APP_DIR, readJson } from "./util.js";

export const MAX_PICS = 3, MAX_PIC_MB = 5;     // the same limits as in the window (web/js/bugs.js)
const MAX = 120;
const log = [];
const home = os.homedir();
const user = (() => { try { return os.userInfo().username; } catch { return ""; } })();

// Removes the computer's own names from a text (home folder, user name).
export function scrub(text) {
  let s = String(text ?? "");
  for (const h of new Set([home, home.replace(/\\/g, "/"), home.replace(/\\/g, "\\\\")])) if (h) s = s.split(h).join("~");
  if (user && user.length > 2) s = s.split(user).join("<user>");
  return s;
}

function remember(level, args) {
  const text = args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(" ");
  log.push(`${new Date().toISOString().slice(11, 19)} ${level} ${scrub(text).slice(0, 2000)}`);
  if (log.length > MAX) log.splice(0, log.length - MAX);
}
for (const level of ["error", "warn"]) {
  const orig = console[level].bind(console);
  console[level] = (...args) => { remember(level, args); orig(...args); };
}
process.on("uncaughtException", (e) => { remember("crash", [e]); console.error(e); });

export const recentLog = () => log.slice();

function repoName() {
  const pkg = readJson(path.join(APP_DIR, "package.json"), {});
  const m = /github\.com[/:]([^/]+\/[^/#?]+?)(?:\.git)?(?:\/issues)?\/?$/.exec(pkg.bugs?.url || pkg.repository?.url || pkg.repository || "");
  return m ? m[1] : null;
}

function markdown(b) {
  const lines = [];
  const sec = (title, body) => { if (body && String(body).trim()) lines.push(`### ${title}`, "", String(body).trim(), ""); };
  sec("What happened", b.what);
  sec("Steps before it", b.steps);
  if (b.details && Object.keys(b.details).length) {
    lines.push("### App details", "", "| | |", "|---|---|");
    for (const [k, v] of Object.entries(b.details)) lines.push(`| ${k} | ${String(v).replace(/\|/g, "/")} |`);
    lines.push("");
  }
  if (b.errors?.length) lines.push("### Errors in the window", "", "```", ...b.errors.slice(-30), "```", "");
  if (b.serverLog) { const l = recentLog().slice(-40); if (l.length) lines.push("### Server log", "", "```", ...l, "```", ""); }
  if (b.nPics) lines.push("### Pictures", "", `${b.nPics} picture${b.nPics > 1 ? "s" : ""}:`, "");
  lines.push(`_Sent from the ET-MOTION Bug Reporter_`);
  return scrub(lines.join("\n"));
}

// The report's pictures from their data URLs: only real PNG, JPEG or WebP files within the limits.
const PIC = /^data:image\/(png|jpeg|webp);base64,/;
const isPic = { png: (d) => d.subarray(0, 8).toString("hex") === "89504e470d0a1a0a", jpeg: (d) => d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff, webp: (d) => d.toString("latin1", 0, 4) === "RIFF" && d.toString("latin1", 8, 12) === "WEBP" };
function picturesOf(b) {
  const bad = (status, msg) => Object.assign(new Error(msg), { status });
  const read = (url, name) => {
    const m = typeof url === "string" && PIC.exec(url.slice(0, 40));
    if (!m) throw bad(400, "Not a picture");
    const data = Buffer.from(url.slice(m[0].length), "base64");
    if (data.length > MAX_PIC_MB * 1024 * 1024) throw bad(413, `A picture is larger than ${MAX_PIC_MB} MB`);
    if (!isPic[m[1]](data)) throw bad(400, "Not a picture");
    return { name: `${name}.${m[1] === "jpeg" ? "jpg" : m[1]}`, data };
  };
  const shots = Array.isArray(b.shots) ? b.shots : [];
  if (shots.length > MAX_PICS) throw bad(413, `At most ${MAX_PICS} pictures`);
  return [...shots.map((u, i) => read(u, "screenshot-" + (i + 1))), ...(b.image ? [read(b.image, "monitor")] : [])];
}

// Saves a report. b: {title, what, steps, details, errors, serverLog, shots: [data URL], image (the
// Program monitor, data URL)}.
export function saveBugReport(dataDir, b) {
  const pics = picturesOf(b);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const dir = path.join(dataDir, "bug-reports", stamp);
  fs.mkdirSync(dir, { recursive: true });
  const title = scrub(String(b.title || "").trim().slice(0, 120)) || "Bug report";
  const body = markdown({ ...b, nPics: pics.length });
  const file = path.join(dir, "report.md");
  fs.writeFileSync(file, `# ${title}\n\n${body}\n`);
  for (const x of pics) fs.writeFileSync(path.join(dir, x.name), x.data);
  return { saved: true, id: stamp, title, body, pics: pics.length, file: scrub(file), _file: file };
}

function findGh() {
  const exe = process.platform === "win32" ? "gh.exe" : "gh";
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const p = dir && path.join(dir, exe);
    if (p && fs.existsSync(p)) return p;
  }
  const more = process.platform === "win32" ? [path.join(process.env.ProgramFiles || "C:\\Program Files", "GitHub CLI", exe)] : ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"];
  return more.find((p) => fs.existsSync(p)) || null;
}

// GitHub's "new issue" page with the report filled in. GitHub refuses long addresses (5000 letters fail
// when one still has to sign in), so the end of a long report (the log) is left out: short is then true.
const pages = new Map();       // report id -> address (the page asks for it by id: /api/bugs/<id>/open)
export const issuePage = (id) => pages.get(id) || null;
const ROOM = 3200;
function makePage(repo, saved) {
  const base = `https://github.com/${repo}/issues/new?title=${encodeURIComponent(saved.title)}&body=`;
  const more = "\n\n_(shortened)_", room = ROOM - base.length;
  let text = saved.body, short = false;
  if (encodeURIComponent(text).length > room) {
    short = true;
    const chars = [...text];                       // whole letters, never half of one
    let lo = 0, hi = chars.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (encodeURIComponent(chars.slice(0, mid).join("") + more).length <= room) lo = mid; else hi = mid - 1; }
    text = chars.slice(0, lo).join("");
    if ((text.match(/```/g) || []).length % 2) text += "\n```";      // a log cut in the middle is closed again
    text += more;
  }
  pages.set(saved.id, base + encodeURIComponent(text));
  return { page: true, short };
}

// Sends a saved report as a GitHub issue. With pictures, without gh or when it fails: on GitHub's page.
export async function sendBugReport(saved) {
  const repo = repoName();
  if (!repo) return { sent: false, reason: "noRepo" };
  const fallback = { sent: false, ...makePage(repo, saved) };
  if (saved.pics) return { ...fallback, reason: "pictures" };
  const gh = findGh();
  if (!gh) return { ...fallback, reason: "noGh" };
  try {
    const { stdout } = await run(gh, ["issue", "create", "--repo", repo, "--title", saved.title, "--body-file", saved._file]);
    const url = (stdout.match(/https:\/\/github\.com\/\S+/) || [])[0] || "";
    return { sent: true, url };
  } catch (e) {
    console.warn("bug report: gh failed", e.message);
    return { ...fallback, reason: "ghFailed" };
  }
}
