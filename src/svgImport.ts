// SVG import: turns an SVG file into editable CelLoop shapes. Paper.js reads
// the SVG (paths, basic shapes, groups, transforms, styles, gradients, clip
// paths); each painted item becomes a Bézier shape in SVG user space. Text
// becomes text and embedded images become bitmaps.

import Paper from 'paper/dist/paper-core';
import { setMatrix } from './evaluate';
import { mul, type Mat } from './geometry';
import { normBlend, type BlendMode, type Filter } from './effects';
import { createLayer, createTimeline, defaultFx, etf, fillColor, uid, type BezierEl, type BezierNode, type BitmapItem, type Element, type Fill, type Gradient, type InstanceEl, type StrokeStyle, type SymbolItem, type TextEl } from './model';

export interface SvgImport {
  elements: Element[];
  bitmaps: BitmapItem[];
  /** Nested graphic symbols made for SVG filters, blend modes and group opacity. */
  symbols: SymbolItem[];
  width: number;
  height: number;
  /** SVG features that were left out or simplified. */
  notes: string[];
}

let ready = false;
function scope(): typeof Paper {
  if (!ready) {
    Paper.setup(new Paper.Size(1, 1));
    ready = true;
  }
  return Paper;
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const hex2 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');

function css(c: paper.Color, alpha: number): string {
  const a = c.alpha * alpha;
  const base = `#${hex2(c.red)}${hex2(c.green)}${hex2(c.blue)}`;
  return a >= 0.999 ? base : `${base}${hex2(a)}`;
}

const toMat = (m: paper.Matrix): Mat => [m.a, m.b, m.c, m.d, m.tx, m.ty];

/** Paint for a Paper colour; gradients keep their stops and direction. */
function paint(c: paper.Color | null, alpha: number, m: Mat): Fill {
  if (!c) return null;
  if (c.type !== 'gradient') return alpha * c.alpha < 0.002 ? null : css(c, alpha);
  const g = c.gradient;
  const gc = c as unknown as { origin: paper.Point; destination: paper.Point };
  const o = gc.origin;
  const d = gc.destination;
  const dx = m[0] * (d.x - o.x) + m[2] * (d.y - o.y);
  const dy = m[1] * (d.x - o.x) + m[3] * (d.y - o.y);
  const out: Gradient = {
    type: g.radial ? 'radial' : 'linear',
    angle: r4((Math.atan2(dy, dx) * 180) / Math.PI),
    stops: g.stops.map((s, i) => ({ offset: r4(s.offset ?? i / Math.max(1, g.stops.length - 1)), color: css(s.color, alpha) })),
  };
  return out;
}

function nodesOf(p: paper.Path): BezierNode[] {
  return p.segments.map((s) => {
    const { x, y } = s.point;
    return { x: r4(x), y: r4(y), ix: r4(x + s.handleIn.x), iy: r4(y + s.handleIn.y), ox: r4(x + s.handleOut.x), oy: r4(y + s.handleOut.y) };
  });
}

/** A copy of a path item with its full transform applied to the geometry. */
function globalCopy(item: paper.PathItem): paper.PathItem {
  const P = scope();
  if (item instanceof P.CompoundPath)
    return new P.CompoundPath({ children: (item.children as paper.PathItem[]).map(globalCopy), insert: false, fillRule: item.fillRule });
  const p = item as paper.Path;
  const c = new P.Path({ segments: p.segments.map((s) => s.clone()), closed: p.closed, insert: false });
  c.transform(p.globalMatrix);
  return c;
}

/**
 * Parse SVG text. Throws if it is not an SVG document. Coordinates stay in the
 * SVG's user space (after the viewBox), so an SVG exported from CelLoop comes
 * back where it was drawn.
 */

// ---------------------------------------------------------------------------
// SVG filters, mix-blend-mode and group opacity become instance effects: the
// affected artwork goes into its own graphic symbol, placed with the filter.

interface SvgFx {
  filters: Filter[];
  blend?: BlendMode;
  alpha: number;
}

const num = (v: string | null | undefined, d = 0) => {
  const x = parseFloat(v ?? '');
  return Number.isFinite(x) ? x : d;
};

/** "red", "#f00", "rgb(…)" → #rrggbb plus alpha, via the canvas parser. */
function colour(v: string | null | undefined, alpha = 1): { color: string; alpha: number } {
  const c = String(v ?? '#000000').trim();
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(c);
  const h2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  if (m) {
    const a = m[4] ? (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])) : 1;
    return { color: `#${h2(+m[1])}${h2(+m[2])}${h2(+m[3])}`, alpha: alpha * a };
  }
  if (/^#[0-9a-f]{3}$/i.test(c)) return { color: `#${[...c.slice(1)].map((x) => x + x).join('')}`.toLowerCase(), alpha };
  if (/^#[0-9a-f]{6}$/i.test(c)) return { color: c.toLowerCase(), alpha };
  const named: Record<string, string> = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', gray: '#808080', grey: '#808080', orange: '#ffa500', purple: '#800080' };
  return { color: named[c.toLowerCase()] ?? '#000000', alpha };
}

const SVGNS = 'http://www.w3.org/2000/svg';

function styleProp(el: globalThis.Element, name: string): string | null {
  const st = el.getAttribute('style') ?? '';
  const m = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(st);
  return (m?.[1] ?? el.getAttribute(name))?.trim() ?? null;
}

/** An SVG <filter> as CelLoop filters, or null when it uses primitives CelLoop can't match. */
function svgFilter(f: globalThis.Element): Filter[] | null {
  const prims = [...f.children].filter((c) => c.nodeName.startsWith('fe'));
  const by = (n: string) => prims.filter((p) => p.nodeName === n);
  const names = new Set(prims.map((p) => p.nodeName));
  const allowed = ['feGaussianBlur', 'feOffset', 'feFlood', 'feComposite', 'feMerge', 'feColorMatrix', 'feDropShadow', 'feBlend', 'feComponentTransfer', 'feFuncA'];
  if (![...names].every((n) => allowed.includes(n))) return null;
  const std = (el: globalThis.Element | undefined) => {
    const v = (el?.getAttribute('stdDeviation') ?? '0').split(/[\s,]+/).map(Number);
    return Math.max(v[0] || 0, v[1] ?? v[0] ?? 0);
  };
  const out: Filter[] = [];
  const shadow = (dx: number, dy: number, blur: number, c: { color: string; alpha: number }) => {
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-6) out.push({ kind: 'glow', on: true, blur: blur * 2, color: c.color, alpha: c.alpha, strength: 1 });
    else out.push({ kind: 'shadow', on: true, angle: Math.round((Math.atan2(dy, dx) * 180) / Math.PI * 100) / 100, distance: r4(dist), blur: r4(blur * 2), color: c.color, alpha: r4(c.alpha) });
  };
  for (const d of by('feDropShadow')) shadow(num(d.getAttribute('dx'), 2), num(d.getAttribute('dy'), 2), std(d) || 2, colour(d.getAttribute('flood-color') ?? 'black', num(d.getAttribute('flood-opacity'), 1)));
  const blurs = by('feGaussianBlur');
  const usesAlpha = blurs.some((b) => b.getAttribute('in') === 'SourceAlpha') || names.has('feOffset') || names.has('feFlood');
  if (!names.has('feDropShadow') && usesAlpha && blurs.length) {
    // The classic shadow recipe: blur SourceAlpha, offset, colour it, merge under SourceGraphic.
    const off = by('feOffset')[0];
    const flood = by('feFlood')[0];
    let c = colour(flood?.getAttribute('flood-color') ?? 'black', num(flood?.getAttribute('flood-opacity'), flood ? 1 : 0.5));
    const cm = by('feColorMatrix').find((m) => (m.getAttribute('type') ?? 'matrix') === 'matrix');
    if (!flood && cm) {
      const v = (cm.getAttribute('values') ?? '').trim().split(/[\s,]+/).map(Number);
      if (v.length === 20) c = { color: `#${[v[4], v[9], v[14]].map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('')}`, alpha: Math.max(0, Math.min(1, v[18] || v[19] || 0.5)) };
    }
    const fa = prims.flatMap((p) => [...p.children]).find((x) => x.nodeName === 'feFuncA');
    if (fa?.getAttribute('type') === 'linear') c.alpha *= num(fa.getAttribute('slope'), 1);
    shadow(num(off?.getAttribute('dx')), num(off?.getAttribute('dy')), std(blurs[0]), c);
    if (!names.has('feMerge') && !names.has('feComposite') && !names.has('feBlend')) return null; // a bare shadow with no artwork on top
  } else if (blurs.length) out.push({ kind: 'blur', on: true, amount: r4(std(blurs[0])) });
  for (const m of by('feColorMatrix')) {
    const type = m.getAttribute('type') ?? 'matrix';
    const v = num(m.getAttribute('values'), type === 'saturate' ? 1 : 0);
    if (type === 'saturate') out.push({ kind: 'adjust', on: true, brightness: 0, contrast: 0, saturation: Math.max(-100, Math.min(100, Math.round((v - 1) * 100))), hue: 0 });
    else if (type === 'hueRotate') out.push({ kind: 'adjust', on: true, brightness: 0, contrast: 0, saturation: 0, hue: ((Math.round(v) + 540) % 360) - 180 });
    else if (type === 'matrix' && !usesAlpha) return null;
  }
  return out;
}

/** CSS filter functions (style="filter: blur(4px) drop-shadow(…)"). */
function cssFilter(v: string): Filter[] | null {
  const out: Filter[] = [];
  const re = /([a-z-]+)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(v))) {
    const fn = m[1].toLowerCase();
    const arg = m[2].trim();
    if (fn === 'blur') out.push({ kind: 'blur', on: true, amount: r4(num(arg)) });
    else if (fn === 'drop-shadow') {
      const col = /(#[0-9a-f]{3,8}|rgba?\([^)]*\)|[a-z]+)\s*$/i.exec(arg);
      const lens = arg.replace(col?.[0] ?? '', '').trim().split(/\s+/).map((x) => num(x));
      const c = colour(col?.[0] ?? 'black');
      const dist = Math.hypot(lens[0] ?? 0, lens[1] ?? 0);
      out.push({ kind: 'shadow', on: true, angle: r4((Math.atan2(lens[1] ?? 0, lens[0] ?? 0) * 180) / Math.PI), distance: r4(dist), blur: r4(lens[2] ?? 0), color: c.color, alpha: r4(c.alpha) });
    } else if (fn === 'saturate') out.push({ kind: 'adjust', on: true, brightness: 0, contrast: 0, saturation: Math.max(-100, Math.min(100, Math.round(((/%$/.test(arg) ? num(arg) / 100 : num(arg, 1)) - 1) * 100))), hue: 0 });
    else if (fn === 'hue-rotate') out.push({ kind: 'adjust', on: true, brightness: 0, contrast: 0, saturation: 0, hue: ((Math.round(num(arg)) + 540) % 360) - 180 });
    else return null;
  }
  return out;
}

const BLEND_ALIASES: Record<string, BlendMode> = { 'plus-lighter': 'add' };

export function importSVGText(text: string): SvgImport {
  const P = scope();
  const dom = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = dom.documentElement;
  if (root.nodeName.toLowerCase() !== 'svg' || dom.getElementsByTagName('parsererror').length) throw new Error('not a valid SVG file');
  const notes = new Set<string>();
  const vb = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const size = (attr: string, i: number) => {
    const v = parseFloat(root.getAttribute(attr) ?? '');
    return Number.isFinite(v) && !/%$/.test(root.getAttribute(attr) ?? '') ? v : vb.length === 4 && Number.isFinite(vb[i]) ? vb[i] : 0;
  };
  const width = size('width', 2);
  const height = size('height', 3);

  // <use> becomes a copy of what it points at (Paper skips references).
  for (let pass = 0; pass < 4; pass++) {
    const uses = [...root.getElementsByTagName('use')];
    if (!uses.length) break;
    for (const u of uses) {
      const ref = (u.getAttribute('href') ?? u.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '').replace(/^#/, '');
      const target = ref ? dom.getElementById(ref) : null;
      if (!target || target.contains(u)) {
        u.remove();
        continue;
      }
      const g = dom.createElementNS('http://www.w3.org/2000/svg', 'g');
      const x = parseFloat(u.getAttribute('x') ?? '0') || 0;
      const y = parseFloat(u.getAttribute('y') ?? '0') || 0;
      g.setAttribute('transform', `${u.getAttribute('transform') ?? ''} translate(${x} ${y})`);
      for (const a of [...u.attributes]) if (!['href', 'xlink:href', 'x', 'y', 'width', 'height', 'transform', 'id'].includes(a.name)) g.setAttribute(a.name, a.value);
      if (target.nodeName === 'symbol') for (const c of [...target.childNodes]) g.append(c.cloneNode(true));
      else g.append(target.cloneNode(true));
      for (const c of [g, ...g.querySelectorAll('[id]')]) c.removeAttribute('id');
      u.replaceWith(g);
    }
  }
  // Embedded images become placeholder rectangles that Paper keeps in order and transforms.
  const images: { src: string; x: number; y: number; w: number; h: number }[] = [];
  for (const img of [...root.getElementsByTagName('image')]) {
    const src = img.getAttribute('href') ?? img.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';
    const num = (a: string) => parseFloat(img.getAttribute(a) ?? '0') || 0;
    const ph = dom.createElementNS('http://www.w3.org/2000/svg', 'rect');
    for (const a of ['x', 'y', 'width', 'height', 'transform', 'clip-path', 'opacity', 'id']) {
      const v = img.getAttribute(a);
      if (v !== null) ph.setAttribute(a, v);
    }
    ph.setAttribute('fill', '#000');
    ph.setAttribute('data-paper-data', JSON.stringify({ clImage: images.length }));
    if (img.parentNode?.nodeName.toLowerCase() === 'defs' || !/^data:image\//.test(src)) {
      if (!/^data:image\//.test(src)) notes.add('Linked (non-embedded) images');
      img.remove();
      continue;
    }
    images.push({ src, x: num('x'), y: num('y'), w: num('width'), h: num('height') });
    img.replaceWith(ph);
  }
  // Paper reads fill-rule but not clip-rule.
  for (const cp of [...root.getElementsByTagName('clipPath')])
    for (const el of [cp, ...cp.querySelectorAll('*')]) if (el.getAttribute('clip-rule') === 'evenodd') el.setAttribute('fill-rule', 'evenodd');
  // Text hung from its top (as CelLoop writes it) rather than sitting on its baseline.
  for (const t of [...root.getElementsByTagName('text')])
    t.setAttribute(
      'data-paper-data',
      JSON.stringify({ clTop: /text-before-edge|hanging|text-top/.test(t.getAttribute('dominant-baseline') ?? ''), clItalic: /italic|oblique/.test(t.getAttribute('font-style') ?? '') }),
    );
  // Pattern paints become the pattern's first colour.
  const firstColour = (pat: globalThis.Element): string | null => {
    for (const c of pat.querySelectorAll('*')) {
      const f = styleProp(c, 'fill');
      if (f && f !== 'none' && !/^url\(/.test(f)) return f;
    }
    return null;
  };
  for (const el of [...root.querySelectorAll('*')])
    for (const prop of ['fill', 'stroke']) {
      const v = styleProp(el, prop);
      const ref = v && /^url\(\s*['"]?#([^'")]+)/.exec(v)?.[1];
      const pat = ref ? dom.getElementById(ref) : null;
      if (pat?.nodeName !== 'pattern') continue;
      el.setAttribute(prop, firstColour(pat) ?? 'none');
      if (el.getAttribute('style')) el.setAttribute('style', (el.getAttribute('style') ?? '').replace(new RegExp(`(^|;)\\s*${prop}\\s*:[^;]*`, 'i'), '$1'));
      notes.add('Pattern fills (first colour used)');
    }
  // Masks: the masked element and its mask's artwork go side by side in a tagged group, which the
  // walk turns into a symbol with a soft mask layer (brightness sets opacity, as in SVG).
  for (const el of [...root.querySelectorAll('[mask], [style*="mask"]')]) {
    if (el.closest('defs, clipPath, mask, pattern, symbol')) continue;
    const ref = /^url\(\s*['"]?#([^'")]+)/.exec(styleProp(el, 'mask') ?? el.getAttribute('mask') ?? '')?.[1];
    const def = ref ? dom.getElementById(ref) : null;
    if (def?.nodeName !== 'mask' || def.getAttribute('maskContentUnits') === 'objectBoundingBox') continue;
    const wrap = dom.createElementNS(SVGNS, 'g');
    const t = el.getAttribute('transform');
    if (t) wrap.setAttribute('transform', t);
    wrap.setAttribute('data-paper-data', JSON.stringify({ clMask: 1 }));
    const art = dom.createElementNS(SVGNS, 'g');
    for (const k of [...def.childNodes]) art.appendChild(k.cloneNode(true));
    // An alpha mask keeps only opacity: its artwork turns white so that brightness equals opacity.
    if (/alpha/.test(def.getAttribute('mask-type') ?? styleProp(def, 'mask-type') ?? ''))
      for (const k of [art, ...art.querySelectorAll('*')]) {
        for (const a of ['fill', 'stroke']) if (k.getAttribute(a) && k.getAttribute(a) !== 'none' && !/^url/.test(k.getAttribute(a) ?? '')) k.setAttribute(a, '#ffffff');
        if (k.nodeName === 'stop') k.setAttribute('stop-color', '#ffffff');
      }
    el.parentNode?.replaceChild(wrap, el);
    el.removeAttribute('transform');
    el.removeAttribute('mask');
    if (el.getAttribute('style')) el.setAttribute('style', (el.getAttribute('style') ?? '').replace(/(^|;)\s*mask\s*:[^;]*/i, '$1'));
    wrap.append(art, el);
  }
  // Filters, blend modes and group opacity: tag the element so the walk wraps its artwork in a symbol.
  const fxList: SvgFx[] = [];
  const tag = (el: globalThis.Element, fx: SvgFx) => {
    const data = (() => {
      try {
        return JSON.parse(el.getAttribute('data-paper-data') ?? '{}') as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    data.clFx = fxList.length;
    fxList.push(fx);
    el.setAttribute('data-paper-data', JSON.stringify(data));
  };
  for (const el of [...root.querySelectorAll('g, path, rect, circle, ellipse, polygon, polyline, line, text, image')]) {
    if (el.closest('defs, clipPath, mask, pattern, symbol')) continue;
    const fx: SvgFx = { filters: [], alpha: 1 };
    const f = styleProp(el, 'filter');
    if (f && f !== 'none') {
      const ref = /^url\(\s*['"]?#([^'")]+)/.exec(f)?.[1];
      const def = ref ? dom.getElementById(ref) : null;
      const list = def?.nodeName === 'filter' ? svgFilter(def) : ref ? null : cssFilter(f);
      if (list) fx.filters = list;
      else notes.add('SVG filters CelLoop has no match for');
    }
    const b = styleProp(el, 'mix-blend-mode');
    if (b && b !== 'normal') {
      const mode = BLEND_ALIASES[b] ?? normBlend(b);
      if (mode) fx.blend = mode;
      else notes.add(`Blend mode ${b}`);
    }
    // Group opacity fades the group as one picture (overlaps don't show through each other).
    const op = num(styleProp(el, 'opacity'), 1);
    if (el.nodeName === 'g' && op < 1 && el.children.length > 1) fx.alpha = op;
    if (fx.filters.length || fx.blend || fx.alpha < 1) {
      tag(el, fx);
      if (fx.alpha < 1) el.setAttribute('opacity', '1');
      if (el.getAttribute('style')) el.setAttribute('style', (el.getAttribute('style') ?? '').replace(/(^|;)\s*opacity\s*:[^;]*/i, '$1'));
    }
  }
  if ([...root.querySelectorAll('[mask]')].some((e) => !e.closest('mask'))) notes.add('SVG masks in object-box units');
  if (root.getElementsByTagName('foreignObject').length) notes.add('SVG foreignObject elements');

  const saved = P.settings.applyMatrix;
  P.settings.applyMatrix = false;
  let item: paper.Item;
  try {
    item = P.project.importSVG(new XMLSerializer().serializeToString(root), { expandShapes: true, insert: false, applyMatrix: false });
  } finally {
    P.settings.applyMatrix = saved;
  }

  const elements: Element[] = [];
  const bitmaps: BitmapItem[] = [];
  const symbols: SymbolItem[] = [];
  const bitmapFor = new Map<number, BitmapItem>();

  const opacityOf = (it: paper.Item) => {
    let a = 1;
    for (let p: paper.Item | null = it; p; p = p.parent) a *= p.opacity;
    return a;
  };

  // A rectangular clip around the whole item (such as a stage clip) cuts nothing.
  const cutsNothing = (clip: paper.PathItem, b: paper.Rectangle) =>
    Math.abs(Math.abs((clip as paper.Path).area) - clip.bounds.area) < 1e-6 * Math.max(1, clip.bounds.area) && clip.bounds.contains(b);

  const walk = (it: paper.Item, clip: paper.PathItem | null, out: Element[] = elements, skipFx = false) => {
    if (!it.visible) return;
    const fx = !skipFx && typeof it.data?.clFx === 'number' ? fxList[it.data.clFx as number] : undefined;
    if (fx) {
      const inner: Element[] = [];
      walk(it, clip, inner, true);
      if (!inner.length) return;
      // Filter sizes are in the element's own user space; the artwork is in the root's.
      const gm = toMat(it.globalMatrix);
      const k = Math.sqrt(Math.abs(gm[0] * gm[3] - gm[1] * gm[2])) || 1;
      const filters = fx.filters.map((f): Filter => {
        if (f.kind === 'blur') return { ...f, amount: r4(f.amount * k) };
        if (f.kind === 'glow') return { ...f, blur: r4(f.blur * k) };
        if (f.kind === 'shadow') {
          const a = (f.angle * Math.PI) / 180;
          const dx = Math.cos(a) * f.distance;
          const dy = Math.sin(a) * f.distance;
          const gx = gm[0] * dx + gm[2] * dy;
          const gy = gm[1] * dx + gm[3] * dy;
          return { ...f, angle: r4((Math.atan2(gy, gx) * 180) / Math.PI), distance: r4(Math.hypot(gx, gy)), blur: r4(f.blur * k) };
        }
        return f;
      });
      const tl = createTimeline(1, 'Artwork');
      tl.layers[0].keyframes[0].elements = inner;
      const sym: SymbolItem = { id: uid('sym'), kind: 'symbol', name: `Effect ${symbols.length + 1}`, type: 'graphic', folder: '', timeline: tl };
      symbols.push(sym);
      const inst: InstanceEl = { id: uid('e'), kind: 'instance', symbolId: sym.id, loop: 'single', firstFrame: 0, fx: { ...defaultFx(), alpha: fx.alpha } };
      if (filters.length) inst.filters = filters;
      if (fx.blend) inst.blend = fx.blend;
      out.push(inst);
      return;
    }
    if (it instanceof P.Group && it.data?.clMask && it.children.length === 2) {
      const maskArt: Element[] = [];
      const inner: Element[] = [];
      walk(it.children[0], null, maskArt);
      walk(it.children[1], clip, inner);
      if (!inner.length) return;
      if (!maskArt.length) return; // a mask with nothing in it hides everything
      const tl = createTimeline(1, 'Artwork');
      const ml = createLayer('Opacity mask', 'mask');
      ml.softMask = true;
      ml.keyframes[0].elements = maskArt;
      tl.layers[0].keyframes[0].elements = inner;
      tl.layers[0].maskId = ml.id;
      tl.layers.unshift(ml);
      const sym: SymbolItem = { id: uid('sym'), kind: 'symbol', name: `Masked ${symbols.length + 1}`, type: 'graphic', folder: '', timeline: tl };
      symbols.push(sym);
      out.push({ id: uid('e'), kind: 'instance', symbolId: sym.id, loop: 'single', firstFrame: 0, fx: defaultFx() });
      return;
    }
    if (it instanceof P.Group) {
      let mask = clip;
      const kids = [...it.children];
      if (it.clipped && kids[0] instanceof P.PathItem) {
        const src = kids.shift() as paper.PathItem;
        const m = globalCopy(src);
        if (src.fillRule === 'evenodd' && m instanceof P.CompoundPath) m.reorient(false, true);
        mask = clip ? clip.intersect(m, { insert: false }) : m;
      }
      for (const k of kids) walk(k, mask, out);
      return;
    }
    if (it.data?.clImage !== undefined) {
      const img = images[it.data.clImage as number];
      if (!img) return;
      let bmp = bitmapFor.get(it.data.clImage as number);
      if (!bmp) {
        bmp = { id: uid('bmp'), kind: 'bitmap', name: `SVG image ${bitmaps.length + 1}`, folder: '', src: img.src, width: Math.max(1, Math.round(img.w)), height: Math.max(1, Math.round(img.h)) };
        bitmaps.push(bmp);
        bitmapFor.set(it.data.clImage as number, bmp);
      }
      // The placeholder's own rectangle, in its local space, maps the bitmap's 0..w × 0..h.
      const r = it.internalBounds;
      const tf = etf();
      setMatrix(tf, mul(toMat(it.globalMatrix), [r.width / Math.max(1e-9, img.w), 0, 0, r.height / Math.max(1e-9, img.h), r.x, r.y]));
      const gb = new P.Path.Rectangle({ rectangle: r, insert: false });
      gb.transform(it.globalMatrix);
      if (clip && !cutsNothing(clip, gb.bounds.expand(-0.5))) {
        // A bitmap can't be clipped in CelLoop (Asset Warp exports, for one, are clipped triangles).
        notes.add('Clipped images');
        return;
      }
      if (opacityOf(it) < 1) notes.add('Image opacity');
      out.push({ id: uid('e'), kind: 'bitmap', assetId: bmp.id, w: img.w, h: img.h, tf, object: true });
      return;
    }
    if (it instanceof P.PointText) {
      const m = toMat(it.globalMatrix);
      const fill = it.fillColor ? css(it.fillColor, opacityOf(it)) : '#000000';
      const size = it.fontSize as number;
      const lines = it.content.split('\n');
      const t: TextEl = {
        id: uid('e'),
        kind: 'text',
        // The text's own matrix places it; Paper puts the baseline at y = 0, CelLoop hangs text from its top.
        x: 0,
        y: it.data?.clTop ? 0 : -size * 0.8,
        text: lines.join('\n'),
        font: String(it.fontFamily || 'Arial').split(',')[0].replace(/["']/g, '').trim() || 'Arial',
        size: r4(size),
        color: fill,
        align: it.justification === 'center' ? 'center' : it.justification === 'right' ? 'right' : 'left',
        lineHeight: Math.max(0.5, ((it.leading as number) || size * 1.2) / size),
        bold: /bold|[6-9]00/.test(String(it.fontWeight)),
        italic: !!it.data?.clItalic,
        object: true,
      };
      const tf = etf();
      setMatrix(tf, m);
      if (tf.r || tf.kx || tf.ky || Math.abs(tf.sx - 1) > 1e-9 || Math.abs(tf.sy - 1) > 1e-9) t.tf = tf;
      else {
        t.x = r4(tf.x);
        t.y = r4(tf.y + t.y);
      }
      out.push(t);
      return;
    }
    if (!(it instanceof P.PathItem)) return;
    const path = it as paper.PathItem;
    const alpha = opacityOf(path);
    const m = toMat(path.globalMatrix);
    const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    const fill = paint(path.fillColor, alpha, m);
    const strokeW = path.strokeColor && path.strokeWidth > 0 ? path.strokeWidth * k : 0;
    const stroke = strokeW > 0 ? paint(path.strokeColor, alpha, m) : null;
    if (!fill && !stroke) return;
    const geo = globalCopy(path);
    if (fill && path.fillRule === 'evenodd' && geo instanceof P.CompoundPath) geo.reorient(false, true);
    const style = { fill, stroke: typeof stroke === 'string' ? stroke : stroke ? fillColor(stroke) : '#000000', strokeWidth: stroke ? r4(strokeW) : 0, dash: undefined as StrokeStyle | undefined };
    if (stroke && typeof stroke !== 'string') notes.add('Gradient strokes (first colour used)');
    if (path.dashArray?.length) style.dash = path.dashArray[0] < 0.5 ? 'dotted' : 'dashed';
    const elementsOut = out;
    const push = (g: paper.PathItem, st: typeof style) => {
      const paths = (g instanceof P.CompoundPath ? (g.children as paper.Path[]) : [g as paper.Path]).filter((p) => p.segments.length > 1);
      if (!paths.length) return;
      const out: BezierEl = { id: uid('e'), kind: 'bezier', nodes: nodesOf(paths[0]), closed: paths[0].closed || paths.length > 1, style: { ...st }, object: true };
      if (!out.style.dash) delete out.style.dash;
      if (paths.length > 1) out.contours = paths.slice(1).map(nodesOf);
      elementsOut.push(out);
    };
    const cuts = clip && !cutsNothing(clip, geo.bounds.expand(strokeW + 1));
    if (cuts && clip) {
      // Clip filled areas exactly; strokes are drawn unclipped.
      if (fill) {
        const filled = (geo instanceof P.Path && !geo.closed ? (() => {
          const c = geo.clone({ insert: false }) as paper.Path;
          c.closed = true;
          return c;
        })() : geo).intersect(clip, { insert: false });
        push(filled, { ...style, stroke: '#000000', strokeWidth: 0, dash: undefined });
      }
      if (stroke) {
        notes.add('Clip paths on strokes');
        push(geo, { ...style, fill: null });
      }
      return;
    }
    push(geo, style);
  };
  walk(item, null);
  return { elements, bitmaps, symbols, width, height, notes: [...notes] };
}
