// SVG import: turns an SVG file into editable CelLoop shapes. Paper.js reads
// the SVG (paths, basic shapes, groups, transforms, styles, gradients, clip
// paths); each painted item becomes a Bézier shape in SVG user space. Text
// becomes text and embedded images become bitmaps.

import Paper from 'paper/dist/paper-core';
import { setMatrix } from './evaluate';
import { mul, type Mat } from './geometry';
import { etf, uid, type BezierEl, type BezierNode, type BitmapItem, type Element, type Fill, type Gradient, type StrokeStyle, type TextEl } from './model';

export interface SvgImport {
  elements: Element[];
  bitmaps: BitmapItem[];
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
  for (const tag of ['filter', 'mask', 'pattern', 'foreignObject']) if (root.getElementsByTagName(tag).length) notes.add(`SVG ${tag} elements`);
  if (/mix-blend-mode/.test(text)) notes.add('Blend modes');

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
  const bitmapFor = new Map<number, BitmapItem>();

  const opacityOf = (it: paper.Item) => {
    let a = 1;
    for (let p: paper.Item | null = it; p; p = p.parent) a *= p.opacity;
    return a;
  };

  // A rectangular clip around the whole item (such as a stage clip) cuts nothing.
  const cutsNothing = (clip: paper.PathItem, b: paper.Rectangle) =>
    Math.abs(Math.abs((clip as paper.Path).area) - clip.bounds.area) < 1e-6 * Math.max(1, clip.bounds.area) && clip.bounds.contains(b);

  const walk = (it: paper.Item, clip: paper.PathItem | null) => {
    if (!it.visible) return;
    if (it instanceof P.Group) {
      let mask = clip;
      const kids = [...it.children];
      if (it.clipped && kids[0] instanceof P.PathItem) {
        const src = kids.shift() as paper.PathItem;
        const m = globalCopy(src);
        if (src.fillRule === 'evenodd' && m instanceof P.CompoundPath) m.reorient(false, true);
        mask = clip ? clip.intersect(m, { insert: false }) : m;
      }
      for (const k of kids) walk(k, mask);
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
      elements.push({ id: uid('e'), kind: 'bitmap', assetId: bmp.id, w: img.w, h: img.h, tf, object: true });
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
      elements.push(t);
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
    const style = { fill, stroke: typeof stroke === 'string' ? stroke : stroke ? stroke.stops[0]?.color ?? '#000000' : '#000000', strokeWidth: stroke ? r4(strokeW) : 0, dash: undefined as StrokeStyle | undefined };
    if (stroke && typeof stroke !== 'string') notes.add('Gradient strokes (first colour used)');
    if (path.dashArray?.length) style.dash = path.dashArray[0] < 0.5 ? 'dotted' : 'dashed';
    const push = (g: paper.PathItem, st: typeof style) => {
      const paths = (g instanceof P.CompoundPath ? (g.children as paper.Path[]) : [g as paper.Path]).filter((p) => p.segments.length > 1);
      if (!paths.length) return;
      const out: BezierEl = { id: uid('e'), kind: 'bezier', nodes: nodesOf(paths[0]), closed: paths[0].closed || paths.length > 1, style: { ...st }, object: true };
      if (!out.style.dash) delete out.style.dash;
      if (paths.length > 1) out.contours = paths.slice(1).map(nodesOf);
      elements.push(out);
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
  return { elements, bitmaps, width, height, notes: [...notes] };
}
