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

// Adds the dragged item to clip `clipId` (an effect, a look ...), or runs it on the selection (the
// smart tools, which work on the selected clips). store.select picks the clip first.
export function dropFx(store, clipId) {
  const it = current;
  current = null;
  if (!it) return false;
  if (it.clip) {
    store.change(() => { const f = store.findClip(clipId); if (f) it.clip(f.clip); }, { label: it.label || it.name });
    return true;
  }
  if (it.sel) { store.select([clipId]); it.run(); return true; }
  return false;
}
