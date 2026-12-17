// Thin line icons (24x24, stroke = currentColor). <i data-icon="name"></i> in the page is replaced by fillIcons().
const P = {
  home: '<path d="M4 11 12 4l8 7"/><path d="M6 10v10h4v-6h4v6h4V10"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12h-2" transform="translate(0 -6)"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H10a6 6 0 0 0 0 12h2" transform="translate(0 -6)"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  dots: '<circle cx="12" cy="5" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="12" cy="19" r="1.2"/>',
  play: '<path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" stroke="none"/>',
  stepBack: '<path d="M18 6v12L10 12z" fill="currentColor" stroke="none"/><path d="M7 6v12"/>',
  stepFwd: '<path d="M6 6v12l8-6z" fill="currentColor" stroke="none"/><path d="M17 6v12"/>',
  prevCut: '<path d="M6 5v14"/><path d="M19 5v14l-9-7z" fill="currentColor" stroke="none"/>',
  nextCut: '<path d="M18 5v14"/><path d="M5 5v14l9-7z" fill="currentColor" stroke="none"/>',
  select: '<path d="M6 3v15l4-4 3 7 2-1-3-7h6z" fill="currentColor" stroke="none"/>',
  razor: '<circle cx="6" cy="7" r="2.5"/><circle cx="6" cy="17" r="2.5"/><path d="m8 8.5 12 9M8 15.5l12-9"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  spark: '<path d="M12 3c.8 4.6 2.4 6.2 7 7-4.6.8-6.2 2.4-7 7-.8-4.6-2.4-6.2-7-7 4.6-.8 6.2-2.4 7-7z"/><path d="M19 3v3M17.5 4.5h3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  zoomIn: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M8 11h6M11 8v6"/>',
  zoomOut: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M8 11h6"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  magnet: '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z"/><path d="M6 8h4M14 8h4"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  hamb: '<path d="M5 8h14M5 12h14M5 16h14"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  audio: '<path d="M4 12h2l2-5 3 11 3-14 2 8h4"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 6-5 4 3 3-2 4 3"/>',
  folder: '<path d="M3 7h6l2 2h10v10H3z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
  exact: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="m9 12 2 2 4-4"/>',
  ripple: '<path d="M8 4v16M4 8l4-4 4 4M16 9l4 3-4 3M20 12h-8"/>',
  roll: '<path d="M12 4v16M8 9l-4 3 4 3M16 9l4 3-4 3"/>',
  rate: '<path d="M4 6v12M20 6v12M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3"/>',
  slip: '<path d="M5 6v12M19 6v12M9 12h6M11 9l-3 3 3 3M13 9l3 3-3 3"/><path d="M8 4h8M8 20h8"/>',
  slide: '<path d="M3 8h18v8H3z"/><path d="M9 8v8M15 8v8M6 4l-2 2 2 2M18 4l2 2-2 2"/>',
  hand: '<path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11V5a1.5 1.5 0 0 1 3 0v6M14 11V6.5a1.5 1.5 0 0 1 3 0V14c0 3.5-2.5 6-6 6-2.5 0-4-1.2-5.2-3L4 13.5a1.4 1.4 0 0 1 2.2-1.7L8 14"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  scope: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M5 16c2-6 3-8 5-3s3 2 4-2 3-3 5 1"/>',
};

export function icon(name, size = 16) {
  return `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ""}</svg>`;
}

export function fillIcons(root = document) {
  for (const el of root.querySelectorAll("i[data-icon]")) {
    el.outerHTML = icon(el.dataset.icon, Number(el.dataset.size) || 16);
  }
}
