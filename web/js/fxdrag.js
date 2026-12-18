// An item dragged from the Effects panel. Drag data can only hold text, so the item itself (with the
// function that adds it to a clip) waits here until it is dropped on Effect Controls or a clip.
export const FX_MIME = "etm/effect";
let current = null;
export function startFxDrag(e, item) {
  current = item;
  e.dataTransfer.setData(FX_MIME, item.name);
  e.dataTransfer.effectAllowed = "copy";
}
export function endFxDrag() { current = null; }
export const draggedFx = () => current;
export const isFxDrag = (e) => [...(e.dataTransfer?.types || [])].includes(FX_MIME);

// Every item of the Effects panel can be dragged. What a drop needs:
//   clip / sel / tr: a clip (an effect or a look on it; a tool run on it; a transition at its edge)
//   at: a time on the timeline (a light leak, title or 3D object put there)
//   anything else: nothing (cinema bars, the looks of all clips ...), it just runs
export const needsClip = (it) => !!(it && (it.clip || it.sel || it.tr));

// Drops the dragged item on clip `clipId` (or none) at timeline time `time` (or none).
export function dropFx(store, clipId = null, time = null) {
  const it = current;
  current = null;
  if (!it) return false;
  if (it.clip && clipId) {
    store.change(() => { const f = store.findClip(clipId); if (f) it.clip(f.clip); }, { label: it.label || it.name });
    store.select([clipId]);
    return true;
  }
  if (it.tr && clipId && time != null && it.drop) { store.select([clipId]); it.drop(time); return true; }
  if (it.sel && clipId) { store.select([clipId]); it.run(); return true; }
  if (it.at && time != null) { it.at(time); return true; }
  if (needsClip(it) && !it.tr) return false;
  it.run();
  return true;
}
