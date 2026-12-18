// Stabilize and motion blur (the page side): starts the shake analysis of clips, follows its progress,
// and sets clip.stab / clip.mblur. The maths is in stab.js (shared with the export).
import { t } from "./i18n.js";
import { toast } from "./dialogs.js";
import { post, waitJob } from "./api.js";
import { isVideoKind } from "./edit.js";
import { STAB_DEFAULT, stabRange } from "./stab.js";
import { seqOk } from "./smartui.js";

// clip id → {p (0..1), error}: analyses running now
export const stabRuns = new Map();
const listeners = new Set();
export const onStabRun = (fn) => listeners.add(fn);
const tell = () => { for (const fn of listeners) fn(); };

// Video clips among the selected ones (pictures and titles cannot shake).
export function videoClips(store) {
  const p = store.project;
  return store.selected().filter(({ clip, track }) => isVideoKind(track.kind) && p.media[clip.media]?.kind === "video");
}

// Analyses the clip's used part (again, when keep is set: the settings stay) and turns Stabilize on.
export async function stabilizeClip(app, clipId) {
  const { store, viewer } = app;
  const f = store.findClip(clipId);
  const m = f && store.project.media[f.clip.media];
  if (!m || m.kind !== "video") return;
  const [a, b] = stabRange(f.clip, m);
  stabRuns.set(clipId, { p: 0 }); tell();
  try {
    const r = await post(`/api/projects/${store.project.id}/stabilize`, { media: m.id, a, b });
    store.change(() => {
      const g = store.findClip(clipId);
      if (g) g.clip.stab = { ...STAB_DEFAULT, ...(g.clip.stab || {}), on: true, key: r.key, a, b };
    }, { label: t("stabilize") });
    if (r.job) await waitJob(r.job, (j) => { stabRuns.set(clipId, { p: j.progress || 0 }); tell(); });
    viewer.stabs.delete(r.key);
    seqOk(r.key);
    viewer.requestDraw();
    stabRuns.delete(clipId); tell();
  } catch (e) {
    stabRuns.set(clipId, { p: 0, error: e.cancelled ? t("cancelled") : e.message }); tell();
    if (!e.cancelled) toast(t("stabilize") + ": " + e.message, "error", 7000);
  }
}

export function stabilizeSelected(app) {
  const vids = videoClips(app.store);
  if (!vids.length) { toast(t("selectVideoClip"), "info"); return; }
  app.layout.show("ec");
  for (const v of vids) stabilizeClip(app, v.clip.id);
}

// Motion blur on/off for the selected video clips (it shows where Motion has keyframes).
export function toggleMotionBlur(store, on) {
  const sel = store.selected().filter((s) => isVideoKind(s.track.kind));
  if (!sel.length) { toast(t("selectClipFirst"), "info"); return; }
  const val = on ?? !sel.every((s) => s.clip.mblur?.on);
  store.change(() => {
    for (const s of sel) {
      const f = store.findClip(s.clip.id);
      if (f) f.clip.mblur = { angle: 180, samples: 8, ...(f.clip.mblur || {}), on: val };
    }
  }, { label: t("motionBlur") });
}
