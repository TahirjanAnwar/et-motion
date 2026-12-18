// UI texts in five languages (en, ug, tr, ar, nl). Plugins bring their own texts under "<plugin id>.".
const texts = {};
let lang = "en";
const RTL = new Set(["ug", "ar"]);

export const LANG_NAMES = { en: "English", ug: "ئۇيغۇرچە", tr: "Türkçe", ar: "العربية", nl: "Nederlands" };

async function loadFile(url) {
  try { const r = await fetch(url); return r.ok ? await r.json() : {}; } catch { return {}; }
}

export async function setLang(l, plugins = []) {
  lang = l;
  const want = [...new Set(["en", l])];
  for (const L of want) {
    texts[L] = await loadFile(`/locales/${L}.json`);
    for (const p of plugins) {
      if (!p.locales?.includes(L)) continue;
      const pt = await loadFile(`/plugins/${p.id}/locales/${L}.json`);
      for (const [k, v] of Object.entries(pt)) texts[L][`${p.id}.${k}`] = v;
    }
  }
  document.documentElement.lang = l;
  // the layout is the same in every language (as in English); Uyghur / Arabic texts read right-to-left
  // inside their own boxes (css: html.rtl-text)
  document.documentElement.dir = "ltr";
  document.documentElement.classList.toggle("rtl-text", RTL.has(l));
  document.documentElement.classList.toggle("lang-ug", l === "ug");
  apply();
}

export function getLang() { return lang; }

export function t(key, vars) {
  let s = texts[lang]?.[key] ?? texts.en?.[key] ?? key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ""));
  return s;
}

// Fills elements marked with data-i18n (text), data-i18n-title and data-i18n-ph (placeholder).
export function apply(root = document) {
  root.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll("[data-i18n-title]").forEach((el) => { el.title = t(el.dataset.i18nTitle); });
  root.querySelectorAll("[data-i18n-ph]").forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
}

// A plugin's name/description object {en, ug, ...} in the current language.
export function pick(obj) { return obj?.[lang] ?? obj?.en ?? ""; }
