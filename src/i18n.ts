// Interface languages. English strings are the keys: t('Save As…') looks the
// string up in the chosen language and falls back to English, so anything not
// yet translated still reads correctly. Documents, layer names and user text
// are never translated.

import de from './locales/de';
import es from './locales/es';
import fr from './locales/fr';
import ja from './locales/ja';
import pt from './locales/pt';
import zh from './locales/zh';

export type Lang = 'en' | 'es' | 'fr' | 'de' | 'pt' | 'ja' | 'zh';

/** Each language named in itself. */
export const LANGUAGES: [Lang, string][] = [
  ['en', 'English'],
  ['es', 'Español'],
  ['fr', 'Français'],
  ['de', 'Deutsch'],
  ['pt', 'Português (Brasil)'],
  ['ja', '日本語'],
  ['zh', '简体中文'],
];

const DICTS: Record<Exclude<Lang, 'en'>, Record<string, string>> = { es, fr, de, pt, ja, zh };
const KEY = 'celloop.lang';

function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && LANGUAGES.some(([l]) => l === saved)) return saved as Lang;
  } catch {
    /* no storage (tests) */
  }
  return 'en';
}

let lang: Lang = typeof localStorage === 'undefined' ? 'en' : initial();
const listeners = new Set<() => void>();
/** Strings asked for that the current language doesn't have (for translators). */
export const missing = new Set<string>();

export const language = (): Lang => lang;

export function setLanguage(l: Lang): void {
  if (l === lang) return;
  lang = l;
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* ignore */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = l;
  for (const f of listeners) f();
}

export function onLanguage(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** Translate an interface string. Trailing "…" and ":" are kept around the translation. */
export function t(s: string): string {
  if (lang === 'en' || !s) return s;
  const d = DICTS[lang];
  const hit = d[s];
  if (hit !== undefined) return hit;
  const m = /^(.*?)(…|:)$/.exec(s);
  if (m && d[m[1]] !== undefined) return d[m[1]] + m[2];
  // "Current frame (12)": translate the words, keep the detail in brackets.
  const b = /^(.+?) (\(.*\))$/.exec(s);
  if (b && d[b[1]] !== undefined) return `${d[b[1]]} ${b[2]}`;
  missing.add(s);
  return s;
}
