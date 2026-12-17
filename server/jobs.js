// Background jobs (import, scan, teaser, render) with progress, sent to the page as events.
import { newId, CancelledError } from "./util.js";

export class Jobs {
  constructor(events) {
    this.events = events;
    this.list = new Map();
  }

  // fn(job) does the work. job.progress(p, message) reports; job.signal is passed to run() so cancel kills FFmpeg.
  start(kind, title, fn, { project = null } = {}) {
    const job = {
      id: newId("j"), kind, title, project, status: "running", progress: 0, message: "", result: null, error: null,
      started: Date.now(), signal: { cancelled: false, children: new Set() },
    };
    let last = 0;
    job.progress = (p, message) => {
      if (job.signal.cancelled) throw new CancelledError();
      if (typeof p === "number") job.progress_ = Math.max(0, Math.min(1, p));
      if (message !== undefined) job.message = message;
      const now = Date.now();
      if (now - last > 250 || p === 1) { last = now; this.emit(job); }
    };
    job.progress_ = 0;
    this.list.set(job.id, job);
    this.emit(job);
    Promise.resolve()
      .then(() => fn(job))
      .then((result) => { job.status = "done"; job.result = result ?? null; job.progress_ = 1; })
      .catch((e) => {
        if (e?.cancelled || job.signal.cancelled) { job.status = "cancelled"; }
        else { job.status = "error"; job.error = String(e?.message || e); console.error(`[job ${kind}]`, e); }
      })
      .finally(() => { job.ended = Date.now(); this.emit(job); this.prune(); });
    return job;
  }

  cancel(id) {
    const job = this.list.get(id);
    if (!job || job.status !== "running") return false;
    job.signal.cancelled = true;
    for (const c of job.signal.children) { try { c.kill(); } catch { /* gone */ } }
    return true;
  }

  view(job) {
    return {
      id: job.id, kind: job.kind, title: job.title, project: job.project, status: job.status,
      progress: job.progress_, message: job.message, result: job.result, error: job.error,
    };
  }

  emit(job) { this.events.send("job", this.view(job)); }

  all() { return [...this.list.values()].map((j) => this.view(j)); }

  prune() {
    const done = [...this.list.values()].filter((j) => j.status !== "running");
    for (const j of done.slice(0, Math.max(0, done.length - 30))) this.list.delete(j.id);
  }

  // Waits for a running job of this kind on this project (so two renders never run at once).
  busy(kind, project) {
    return [...this.list.values()].some((j) => j.kind === kind && j.project === project && j.status === "running");
  }
}

// Server-sent events to every open page (PC window and phone).
export class Events {
  constructor() { this.clients = new Set(); }

  add(res, info) {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write("retry: 2000\n\n");
    const client = { res, ...info };
    this.clients.add(client);
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    res.on("close", () => { clearInterval(ping); this.clients.delete(client); this.onChange?.(); });
    this.onChange?.();
  }

  send(type, data) {
    const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.clients) c.res.write(msg);
  }

  localCount() { return [...this.clients].filter((c) => c.local).length; }
}
