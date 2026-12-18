// Bug Reporter (server side): keeps the server's recent errors, saves reports into
// <data>/bug-reports/<time>/ and sends them as a GitHub issue with the GitHub command line (gh),
// when it is installed and signed in. Paths are cleaned first: the home folder becomes "~".
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { run, APP_DIR, readJson } from "./util.js";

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
  if (b.image) lines.push("_A picture of the Program monitor was saved with this report on the computer._", "");
  lines.push(`_Sent from the ET-MOTION Bug Reporter_`);
  return scrub(lines.join("\n"));
}

// Saves a report. b: {title, what, steps, details, errors, serverLog, image (PNG data URL)}.
export function saveBugReport(dataDir, b) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const dir = path.join(dataDir, "bug-reports", stamp);
  fs.mkdirSync(dir, { recursive: true });
  const title = scrub(String(b.title || "").trim().slice(0, 120)) || "Bug report";
  const body = markdown(b);
  const file = path.join(dir, "report.md");
  fs.writeFileSync(file, `# ${title}\n\n${body}\n`);
  if (typeof b.image === "string" && b.image.startsWith("data:image/png;base64,")) {
    fs.writeFileSync(path.join(dir, "monitor.png"), Buffer.from(b.image.slice(22), "base64"));
  }
  return { saved: true, id: stamp, title, body, file: scrub(file), _file: file };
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

// Sends a saved report as a GitHub issue. Without gh (or when it fails) the page opens GitHub's
// "new issue" page instead, with the title filled in and the text copied.
export async function sendBugReport(saved) {
  const repo = repoName();
  if (!repo) return { sent: false, reason: "noRepo" };
  const fallback = { sent: false, newIssueUrl: `https://github.com/${repo}/issues/new?title=${encodeURIComponent(saved.title)}` };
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
