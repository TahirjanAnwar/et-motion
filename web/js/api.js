// Talking to the ET-MOTION server.
export async function api(path, { method = "GET", body, raw } = {}) {
  const opts = { method, headers: {} };
  if (raw !== undefined) { opts.body = raw; opts.headers["Content-Type"] = "application/octet-stream"; }
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers["Content-Type"] = "application/json"; }
  const r = await fetch(path, opts);
  let data = null;
  try { data = await r.json(); } catch { /* empty */ }
  if (!r.ok) throw Object.assign(new Error(data?.error || `${r.status} ${r.statusText}`), { status: r.status, data });
  return data;
}

export const get = (p) => api(p);
export const post = (p, body) => api(p, { method: "POST", body: body ?? {} });
export const put = (p, body) => api(p, { method: "PUT", body });

// Server events (jobs, project changes). Reconnects by itself.
export function listen(handlers) {
  let es = null, closed = false;
  const open = () => {
    if (closed) return;
    es = new EventSource("/api/events");
    for (const [type, fn] of Object.entries(handlers)) {
      if (type === "open" || type === "error") continue;
      es.addEventListener(type, (e) => { try { fn(JSON.parse(e.data)); } catch (err) { console.error(err); } });
    }
    es.onopen = () => handlers.open?.();
    es.onerror = () => { handlers.error?.(); };
  };
  open();
  return () => { closed = true; es?.close(); };
}

// Waits for a job to finish; onProgress(job) on each update.
const waiters = new Map();
export function jobUpdate(job) {
  const w = waiters.get(job.id);
  if (!w) return;
  w.onProgress?.(job);
  if (job.status === "done") { waiters.delete(job.id); w.resolve(job.result); }
  else if (job.status === "error") { waiters.delete(job.id); w.reject(new Error(job.error || "Failed")); }
  else if (job.status === "cancelled") { waiters.delete(job.id); w.reject(Object.assign(new Error("Cancelled"), { cancelled: true })); }
}
export function waitJob(id, onProgress) {
  return new Promise((resolve, reject) => {
    waiters.set(id, { resolve, reject, onProgress });
    get("/api/jobs").then((list) => { const j = list.find((x) => x.id === id); if (j && j.status !== "running") jobUpdate(j); }).catch(() => {});
  });
}
