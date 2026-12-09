// Missing-font check: which fonts a document's text uses that this computer
// does not have. The browser silently falls back to another font, so the text
// would look different from the artist's machine.

import type { Doc, Element, Timeline } from './model';

const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace']);
const cache = new Map<string, boolean>();

/** Whether a font family is installed (compares glyph widths against generic fallbacks). */
export function fontAvailable(family: string): boolean {
  if (GENERIC.has(family.toLowerCase())) return true;
  const hit = cache.get(family);
  if (hit !== undefined) return hit;
  const c = document.createElement('canvas').getContext('2d');
  if (!c) return true;
  const sample = 'mmmmmmmmmmlliWW@#0123456789';
  let ok = false;
  for (const base of ['monospace', 'serif', 'sans-serif']) {
    c.font = `72px ${base}`;
    const a = c.measureText(sample).width;
    c.font = `72px ${JSON.stringify(family)}, ${base}`;
    if (Math.abs(c.measureText(sample).width - a) > 0.5) ok = true;
  }
  // Also trust fonts the page loaded itself (web fonts).
  if (!ok && document.fonts?.check?.(`12px ${JSON.stringify(family)}`) && [...document.fonts].some((f) => f.family.replace(/["']/g, '') === family)) ok = true;
  cache.set(family, ok);
  return ok;
}

/** Fonts used by text anywhere in the document. */
export function docFonts(doc: Doc): string[] {
  const out = new Set<string>();
  const walk = (els: Element[]) => {
    for (const e of els) {
      if (e.kind === 'text') out.add(e.font);
      else if (e.kind === 'group') walk(e.children);
    }
  };
  const tls: Timeline[] = [...doc.scenes.map((s) => s.timeline), ...doc.library.flatMap((i) => (i.kind === 'symbol' ? [i.timeline] : []))];
  for (const tl of tls) for (const l of tl.layers) for (const k of l.keyframes) walk(k.elements);
  return [...out];
}

export function missingFonts(doc: Doc): string[] {
  return docFonts(doc).filter((f) => !fontAvailable(f));
}
