// The interface text size and font (View menu → Text size / Interface font), kept in this browser, so
// the computer and the phone can each have their own. The CSS takes --fs (a factor for every text
// size), --font and --ug-font (Uyghur letters); the canvases (timeline, meters, monitors, graphs) take
// cf("11px …"), which scales the size and uses the chosen font. Titles in the video never change.
const KEY = "etm-ui";
export const UI_SIZES = [80, 90, 100, 110, 120, 130, 140];
export const UI_FONTS = {
  default: `"Inter", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif`,
  system: `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif`,
  arial: `Arial, Helvetica, sans-serif`,
  verdana: `Verdana, Geneva, sans-serif`,
  tahoma: `Tahoma, Verdana, sans-serif`,
  trebuchet: `"Trebuchet MS", "Lucida Grande", sans-serif`,
  georgia: `Georgia, "Times New Roman", serif`,
  mono: `"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace`,
};
// The font names shown in the menu (the first two are words, see i18n uiFontDefault / uiFontSystem).
export const UI_FONT_NAMES = { arial: "Arial", verdana: "Verdana", tahoma: "Tahoma", trebuchet: "Trebuchet MS", georgia: "Georgia", mono: "JetBrains Mono" };
// Uyghur letters: one of these first, then the interface font.
export const UG_FONTS = { msuighur: `"Microsoft Uighur", "UKIJ Tuz Qara"`, ukij: `"UKIJ Tuz Qara", "Microsoft Uighur"`, same: "" };

let st = { size: 100, font: "default", ug: "msuighur" };
try { st = { ...st, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* the defaults */ }

export const uiState = () => ({ ...st });

// Sets the CSS variables (patch: a new size / font / ug, which is kept).
export function applyUi(patch) {
  if (patch) st = { ...st, ...patch };
  if (!UI_SIZES.includes(st.size)) st.size = 100;
  if (!UI_FONTS[st.font]) st.font = "default";
  if (!(st.ug in UG_FONTS)) st.ug = "msuighur";
  if (patch) localStorage.setItem(KEY, JSON.stringify(st));
  const r = document.documentElement.style;
  r.setProperty("--fs", String(st.size / 100));
  r.setProperty("--font", UI_FONTS[st.font]);
  r.setProperty("--ug-font", (UG_FONTS[st.ug] ? UG_FONTS[st.ug] + ", " : "") + UI_FONTS[st.font]);
  if (patch) { window.dispatchEvent(new Event("resize")); window.dispatchEvent(new Event("etm-ui")); }   // the canvases draw again
}

// A canvas font in the interface size and font: "600 11px Inter, sans-serif" → "600 13.2px Verdana, …".
// Monospaced fonts (timecodes, numbers) keep their font and only change size.
export function cf(spec) {
  const m = /^(.*?)(\d+(?:\.\d+)?)px\s+(.*)$/.exec(spec);
  if (!m) return spec;
  const size = ((Number(m[2]) * st.size) / 100).toFixed(1);
  if (/mono|consolas/i.test(m[3])) return `${m[1]}${size}px ${m[3]}`;
  const ug = document.documentElement.classList.contains("lang-ug") && UG_FONTS[st.ug] ? UG_FONTS[st.ug] + ", " : "";
  return `${m[1]}${size}px ${ug}${UI_FONTS[st.font]}`;
}
