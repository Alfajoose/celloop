// Dark and light workspace themes. CSS variables carry the colours; the
// canvas-drawn parts of the UI (timeline, stage, graphs) read them here.

export type Theme = 'dark' | 'light';
const KEY = 'celloop.theme';
let cache = new Map<string, string>();
const listeners: (() => void)[] = [];

export function theme(): Theme {
  return document.documentElement.classList.contains('theme-light') ? 'light' : 'dark';
}

export function setTheme(t: Theme): void {
  document.documentElement.classList.toggle('theme-light', t === 'light');
  cache = new Map();
  try {
    localStorage.setItem(KEY, t);
  } catch {
    // storage may be unavailable
  }
  for (const f of listeners) f();
}

/** Apply the saved theme (call before the UI is built). */
export function initTheme(): void {
  let t: string | null = null;
  try {
    t = localStorage.getItem(KEY);
  } catch {
    // ignore
  }
  if (t === 'light') document.documentElement.classList.add('theme-light');
}

export function onTheme(f: () => void): void {
  listeners.push(f);
}

/** A theme colour for canvas drawing: the CSS variable `--c-<name>`. */
export function tc(name: string): string {
  let v = cache.get(name);
  if (v === undefined) {
    v = getComputedStyle(document.documentElement).getPropertyValue(`--c-${name}`).trim() || '#808080';
    cache.set(name, v);
  }
  return v;
}
