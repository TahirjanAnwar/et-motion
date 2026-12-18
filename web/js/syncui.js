// Sync by sound (the page side): the window that picks the reference clip, and moving the clips so their
// sound lines up with it. The server finds the offsets (server/sync.js).
import { t } from "./i18n.js";
import { h, modal, toast } from "./dialogs.js";
import { post, waitJob } from "./api.js";
import { addTrack, isVideoKind } from "./edit.js";
import { realSpeed } from "./keyframes.js";

const EPS = 1e-6;
const family = (kind) => (isVideoKind(kind) ? "video" : kind === "audio" || kind === "music" ? "audio" : null);

// The selected clips that can be synced: video or sound files with sound, at normal speed.
export function syncCandidates(store) {
  const p = store.project;
  return store.selected().filter(({ clip, track }) => {
    const m = p.media[clip.media];
    return m && (m.kind === "video" || m.kind === "audio") && family(track.kind);
  });
}

export async function syncDialog(store) {
  const p = store.project;
  const sel = syncCandidates(store);
  const mediaIds = [...new Set(sel.map((s) => s.clip.media))];
  if (mediaIds.length < 2) { toast(t("syncPick"), "info", 5000); return; }
  const noSound = sel.filter((s) => !p.media[s.clip.media].audio);
  if (noSound.length) { toast(t("syncNoSound", { name: p.media[noSound[0].clip.media].name }), "error", 6000); return; }
  const fast = sel.filter((s) => !realSpeed(s.clip));
  if (fast.length) { toast(t("syncSpeed"), "error", 6000); return; }

  // default reference: the longest sound recording, else the longest clip
  const byLen = sel.slice().sort((a, b) => (p.media[b.clip.media].duration || 0) - (p.media[a.clip.media].duration || 0));
  const ref0 = byLen.find((s) => p.media[s.clip.media].kind === "audio") || byLen[0];
  const hasRecorder = sel.some((s) => p.media[s.clip.media].kind === "audio");
  const m = modal(t("syncTitle"), { wide: true });
  let refId = ref0.clip.id;
  const rows = sel.map(({ clip, track }) => {
    const md = p.media[clip.media];
    const r = h("input", { type: "radio", name: "sync-ref", checked: clip.id === refId });
    r.onchange = () => { refId = clip.id; };
    return h("label", { class: "sync-row" }, r,
      h("span", { class: "sync-kind" }, md.kind === "audio" ? "♫" : "▶"),
      h("span", { class: "sync-name", dir: "auto" }, md.name),
      h("span", { class: "sync-track" }, (track.name || track.id).toUpperCase()),
      h("span", { class: "sync-res", "data-clip": clip.id }));
  });
  const mute = h("input", { type: "checkbox", checked: hasRecorder });
  const bar = h("div", { class: "sync-bar" }, h("div", {}));
  const status = h("div", { class: "hint small" });
  const go = h("button", { class: "primary" }, t("syncGo"));
  m.body.append(...[
    h("p", { class: "hint" }, t("syncIntro")),
    h("div", { class: "sync-head hint small" }, h("span", {}, t("syncRef")), h("span", {}, t("clip"))),
    h("div", { class: "sync-list" }, ...rows),
    hasRecorder ? h("label", { class: "check pad-y" }, mute, h("span", {}, t("syncMute"))) : null,
    bar, status,
    h("div", { class: "row end" }, h("button", { onclick: () => m.close(null) }, t("cancel")), go)].filter(Boolean));
  go.onclick = async () => {
    go.disabled = true;
    bar.classList.add("on");
    const ref = sel.find((s) => s.clip.id === refId);
    try {
      const { job } = await post(`/api/projects/${p.id}/sync`, { ref: ref.clip.media, media: mediaIds.filter((x) => x !== ref.clip.media) });
      const r = await waitJob(job, (j) => { bar.firstChild.style.width = Math.round((j.progress || 0) * 100) + "%"; status.textContent = j.message || ""; });
      const res = applySync(store, sel.map((s) => s.clip.id), refId, r.offsets, hasRecorder && mute.checked);
      const failed = r.failed.map((id) => p.media[id]?.name).filter(Boolean);
      const bad = failed.length || res.before;
      toast(t("syncDone", { n: res.moved }) + (failed.length ? " · " + t("syncFailed", { names: failed.join(", ") }) : "") +
        (res.before ? " · " + t("syncBefore", { n: res.before }) : ""), bad ? "info" : "ok", bad ? 9000 : 4000);
      m.close(r);
    } catch (e) {
      if (!e.cancelled) status.textContent = e.message;
      go.disabled = false;
    }
  };
  return m.done;
}

// Moves the clips: a file that starts `off` seconds into the reference file's clock starts that much after
// the reference file's own start on the timeline. A clip that would land on another clip goes to a free
// track (a new one when none is free). Returns {moved}.
export function applySync(store, clipIds, refId, offsets, muteCameras) {
  let moved = 0, before = 0;
  store.change((p) => {
    const ref = store.findClip(refId)?.clip;
    if (!ref) return;
    const base = ref.start - (ref.in || 0);          // where the reference file's time 0 is on the timeline
    const fps = p.settings.fps;
    const done = [];
    for (const id of clipIds) {
      if (id === refId) continue;
      const f = store.findClip(id);
      const o = f && offsets[f.clip.media];
      if (!o) continue;
      const c = f.clip;
      let start = base + o.off + (c.in || 0);
      if (start < 0) {                                // starts before the timeline: cut its head
        const cut = -start;
        if (c.dur - cut < 1 / fps) { before++; continue; }
        c.in = (c.in || 0) + cut; c.dur -= cut; start = 0;
      }
      c.start = start;
      done.push(f);
      moved++;
    }
    // clips that now cover other clips move to a free track of their kind
    const free = (tr, c) => tr.clips.every((x) => x === c || x.start >= c.start + c.dur - EPS || x.start + x.dur <= c.start + EPS);
    for (const f of done.sort((a, b) => a.clip.start - b.clip.start)) {
      const tr = p.tracks.find((x) => x.clips.includes(f.clip));
      if (!tr || free(tr, f.clip)) continue;
      const fam = family(tr.kind);
      let to = p.tracks.find((x) => x !== tr && !x.lock && family(x.kind) === fam && x.kind !== "music" && free(x, f.clip));
      if (!to) to = addTrack(p, fam === "video" ? "layer" : "audio");
      tr.clips = tr.clips.filter((x) => x !== f.clip);
      to.clips.push(f.clip);
      to.clips.sort((a, b) => a.start - b.start);
    }
    if (muteCameras) {
      for (const id of clipIds) {
        const f = store.findClip(id);
        if (f && isVideoKind(f.track.kind) && p.media[f.clip.media]?.kind === "video") f.clip.sound = false;
      }
    }
  }, { label: t("syncTitle") });
  return { moved, before };
}
