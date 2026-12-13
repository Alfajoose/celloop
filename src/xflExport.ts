// Save as Animate FLA / XFL. Writes the document as XFL (DOMDocument.xml plus
// one XML file per symbol and the media files) and zips it into an FLA.
//
// Shapes become drawing objects (rectangles and ovals stay primitives), symbol
// instances keep their matrix, colour effect, filters, blend mode and 3D;
// classic tweens on one instance and shape tweens stay tweens. What Animate
// cannot express the same way (eases other than Animate's own, motion paths,
// layer transforms and parenting) is written out frame by frame so it plays
// the same.

import { elementMatrix, instanceElapsed, layerMatrix, resolveLayer } from './evaluate';
import type { Filter } from './effects';
import { mul, translate, type Mat } from './geometry';
import {
  etf,
  fxToAdv,
  gradientFrame,
  isGradient,
  isShape,
  type BitmapItem,
  type ColorFx,
  type Doc,
  type Element,
  type Fill,
  type Keyframe,
  type Layer,
  type ShapeEl,
  type SoundItem,
  type Style,
  type SymbolItem,
  type TextEl,
  type Timeline,
  type Tween,
} from './model';
import { buildShape, normRect, outlinePoints, type PathSink } from './shapes';
import { writeZip } from './zip';

export interface XflExport {
  /** Paths (inside the XFL folder) and bytes. */
  files: Map<string, Uint8Array>;
  /** What could not be carried over exactly. */
  notes: string[];
}

const enc = new TextEncoder();
const NS = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://ns.adobe.com/xfl/2008/"';
const ID: Mat = [1, 0, 0, 1, 0, 0];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r\n?|\n/g, '&#xD;').replace(/\t/g, '&#x9;');
const cdata = (s: string) => `<![CDATA[${s.replace(/\]\]>/g, ']]]]><![CDATA[>')}]]>`;
const n4 = (v: number) => String(Math.round(v * 1e6) / 1e6);
const attrs = (o: Record<string, string | number | boolean | undefined | null>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => ` ${k}="${typeof v === 'number' ? n4(v) : esc(String(v))}"`)
    .join('');
const isIdentity = (m: Mat) => Math.abs(m[0] - 1) < 1e-9 && Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9 && Math.abs(m[3] - 1) < 1e-9 && Math.abs(m[4]) < 1e-9 && Math.abs(m[5]) < 1e-9;
const matrixXml = (m: Mat) =>
  isIdentity(m) ? '' : `<matrix><Matrix${attrs({ a: m[0] === 1 ? undefined : m[0], b: m[1] || undefined, c: m[2] || undefined, d: m[3] === 1 ? undefined : m[3], tx: m[4] || undefined, ty: m[5] || undefined })}/></matrix>`;
const pt = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** CelLoop colour ('#rgb', '#rrggbb', '#rrggbbaa', rgb()/rgba()) as Animate colour and alpha. */
export function rgbaOf(c: string | null | undefined): { color: string; alpha: number } {
  const s = (c ?? '').trim().toLowerCase();
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
  const hx = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    return { color: `#${hx(+m[1])}${hx(+m[2])}${hx(+m[3])}`.toUpperCase(), alpha: Math.max(0, Math.min(1, a)) };
  }
  let h = s.replace('#', '');
  if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join('');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(h)) return { color: '#000000', alpha: s === 'transparent' || s === 'none' || !s ? 0 : 1 };
  return { color: `#${h.slice(0, 6)}`.toUpperCase(), alpha: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 };
}

/** Twips for an edges string: whole numbers in decimal, fractions as Animate's #hex fixed point. */
function tw(v: number): string {
  const t = Math.round(v * 20 * 256) / 256;
  if (Number.isInteger(t)) return String(t);
  const q = Math.round(t * 256);
  const i = Math.floor(q / 256);
  const f = q - i * 256;
  const ih = (i < 0 ? i + 0x1000000 : i).toString(16).toUpperCase();
  return `#${ih}.${f.toString(16).toUpperCase().padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Shapes as edges

interface ESeg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx?: number;
  cy?: number;
}

/** Collects a shape's outline as contours of lines and quadratics (cubics are split), through a matrix. */
class EdgeSink implements PathSink {
  contours: { segs: ESeg[]; closed: boolean }[] = [];
  private x = 0;
  private y = 0;
  private sx = 0;
  private sy = 0;
  constructor(private readonly m: Mat) {}
  private cur() {
    return this.contours[this.contours.length - 1];
  }
  moveTo(x: number, y: number): void {
    [this.x, this.y] = pt(this.m, x, y);
    this.sx = this.x;
    this.sy = this.y;
    this.contours.push({ segs: [], closed: false });
  }
  private push(s: ESeg): void {
    if (!this.contours.length) this.contours.push({ segs: [], closed: false });
    this.cur().segs.push(s);
    this.x = s.x1;
    this.y = s.y1;
  }
  lineTo(x: number, y: number): void {
    const [X, Y] = pt(this.m, x, y);
    if (Math.hypot(X - this.x, Y - this.y) < 1e-6) return;
    this.push({ x0: this.x, y0: this.y, x1: X, y1: Y });
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
    const [CX, CY] = pt(this.m, cx, cy);
    const [X, Y] = pt(this.m, x, y);
    this.push({ x0: this.x, y0: this.y, x1: X, y1: Y, cx: CX, cy: CY });
  }
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
    const p0 = [this.x, this.y];
    const p1 = pt(this.m, c1x, c1y);
    const p2 = pt(this.m, c2x, c2y);
    const p3 = pt(this.m, x, y);
    const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    // Straight when both handles sit on the line.
    const chord = d(p0, p3);
    const off = (p: number[]) => (chord < 1e-9 ? d(p, p0) : Math.abs((p3[0] - p0[0]) * (p0[1] - p[1]) - (p0[0] - p[0]) * (p3[1] - p0[1])) / chord);
    if (off(p1) < 0.01 && off(p2) < 0.01) return this.lineTo(x, y);
    const n = Math.max(2, Math.min(8, Math.ceil((d(p0, p1) + d(p1, p2) + d(p2, p3)) / 30)));
    const at = (t: number): number[] => {
      const u = 1 - t;
      return [0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
    };
    const der = (t: number): number[] => {
      const u = 1 - t;
      return [0, 1].map((k) => 3 * u * u * (p1[k] - p0[k]) + 6 * u * t * (p2[k] - p1[k]) + 3 * t * t * (p3[k] - p2[k]));
    };
    for (let i = 0; i < n; i++) {
      const t0 = i / n,
        t1 = (i + 1) / n;
      const a = at(t0),
        b = at(t1);
      // Quadratic control at the meeting point of the end tangents (midpoint fallback).
      const da = der(t0).map((v) => v * (t1 - t0)),
        db = der(t1).map((v) => v * (t1 - t0));
      const c = [(3 * (a[0] + da[0] / 3) - a[0] + 3 * (b[0] - db[0] / 3) - b[0]) / 4, (3 * (a[1] + da[1] / 3) - a[1] + 3 * (b[1] - db[1] / 3) - b[1]) / 4];
      this.push({ x0: this.x, y0: this.y, x1: b[0], y1: b[1], cx: c[0], cy: c[1] });
    }
  }
  closePath(): void {
    const c = this.cur();
    if (!c) return;
    if (Math.hypot(this.x - this.sx, this.y - this.sy) > 1e-6) this.push({ x0: this.x, y0: this.y, x1: this.sx, y1: this.sy });
    c.closed = true;
    this.x = this.sx;
    this.y = this.sy;
  }
}

/** Sampled polygon of a contour (for winding tests). */
function polygon(segs: ESeg[]): number[][] {
  const out: number[][] = [];
  for (const s of segs) {
    if (s.cx === undefined || s.cy === undefined) out.push([s.x0, s.y0]);
    else
      for (let k = 0; k < 4; k++) {
        const t = k / 4,
          u = 1 - t;
        out.push([u * u * s.x0 + 2 * u * t * s.cx + t * t * s.x1, u * u * s.y0 + 2 * u * t * s.cy + t * t * s.y1]);
      }
  }
  return out;
}

function winding(polys: number[][][], x: number, y: number): number {
  let w = 0;
  for (const p of polys)
    for (let i = 0; i < p.length; i++) {
      const [ax, ay] = p[i];
      const [bx, by] = p[(i + 1) % p.length];
      const cross = (bx - ax) * (y - ay) - (x - ax) * (by - ay);
      if (ay <= y) {
        if (by > y && cross > 0) w++;
      } else if (by <= y && cross < 0) w--;
    }
  return w;
}

const edgeString = (segs: ESeg[]) => {
  let s = '';
  let x = NaN,
    y = NaN;
  for (const g of segs) {
    if (!(Math.abs(g.x0 - x) <= 1e-6 && Math.abs(g.y0 - y) <= 1e-6)) s += `!${tw(g.x0)} ${tw(g.y0)}`;
    s += g.cx === undefined || g.cy === undefined ? `|${tw(g.x1)} ${tw(g.y1)}` : `[${tw(g.cx)} ${tw(g.cy)} ${tw(g.x1)} ${tw(g.y1)}`;
    x = g.x1;
    y = g.y1;
  }
  return s;
};

// ---------------------------------------------------------------------------
// The writer

export async function docToXfl(doc: Doc): Promise<XflExport> {
  const notes = new Set<string>();
  const files = new Map<string, Uint8Array>();
  const used = new Set<string>();
  const fullName = new Map<string, string>();
  const safe = (s: string) => s.replace(/[<>:"|?*\\\u0000-\u001f]/g, '_').trim() || 'item';
  for (const it of doc.library) {
    const folder = it.folder
      .split('/')
      .map((p) => safe(p))
      .filter(Boolean)
      .join('/');
    let name = safe(it.name.replace(/\//g, '_'));
    const base = name;
    for (let i = 2; used.has(`${folder}/${name}`.toLowerCase()); i++) name = `${base} ${i}`;
    used.add(`${folder}/${name}`.toLowerCase());
    fullName.set(it.id, folder ? `${folder}/${name}` : name);
  }
  const item = (id: string) => doc.library.find((i) => i.id === id);

  // ---- Media
  const media: string[] = [];
  let datN = 0;
  for (const it of doc.library) {
    if (it.kind === 'symbol') continue;
    const full = fullName.get(it.id) ?? it.name;
    const data = dataUrl(it.src);
    if (!data) {
      notes.add(`media that is not embedded (${it.name})`);
      continue;
    }
    const ext = EXT[data.mime] ?? (it.kind === 'bitmap' ? 'png' : 'wav');
    const href = /\.[a-z0-9]{2,4}$/i.test(full) ? full : `${full}.${ext}`;
    files.set(`LIBRARY/${href}`, data.bytes);
    if (it.kind === 'bitmap') {
      const b = it as BitmapItem;
      // Animate reads the picture from bin/*.dat; JPEG bytes can be used as they are.
      let dat: Uint8Array | null = data.mime === 'image/jpeg' ? data.bytes : null;
      if (!dat) dat = await losslessDat(data.bytes, data.mime).catch(() => null);
      let datHref: string | undefined;
      if (dat) {
        datHref = `M ${++datN} ${Date.now() % 1e10}.dat`;
        files.set(`bin/${datHref}`, dat);
      }
      media.push(
        `<DOMBitmapItem${attrs({ name: full, href, bitmapDataHRef: datHref, allowSmoothing: 'true', isJPEG: data.mime === 'image/jpeg' ? 'true' : undefined, compressionType: data.mime === 'image/jpeg' ? undefined : 'lossless', frameRight: b.width * 20, frameBottom: b.height * 20, sourceExternalFilepath: `./LIBRARY/${href}` })}/>`,
      );
    } else {
      media.push(`<DOMSoundItem${attrs({ name: full, href, sourceExternalFilepath: `./LIBRARY/${href}` })}/>`);
      if (!['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/aiff', 'audio/x-aiff'].includes(data.mime)) notes.add('sounds in formats other than MP3, WAV or AIFF (Animate may not open them)');
    }
  }

  // ---- Paint
  const paint = (f: Fill, m: Mat, bounds: { x: number; y: number; w: number; h: number }): string => {
    if (!f) return '';
    if (typeof f === 'string') {
      const c = rgbaOf(f);
      return `<SolidColor${attrs({ color: c.color, alpha: c.alpha < 0.999 ? c.alpha : undefined })}/>`;
    }
    if (isGradient(f)) {
      const g = gradientFrame(f, bounds);
      const k = g.r / 819.2;
      const gm: Mat = f.type === 'radial' ? [k, 0, 0, k, g.cx, g.cy] : [k * Math.cos(g.a), k * Math.sin(g.a), -k * Math.sin(g.a), k * Math.cos(g.a), g.cx, g.cy];
      const stops = f.stops
        .map((s) => {
          const c = rgbaOf(s.color);
          return `<GradientEntry${attrs({ color: c.color, alpha: c.alpha < 0.999 ? c.alpha : undefined, ratio: Math.max(0, Math.min(1, s.offset)) })}/>`;
        })
        .join('');
      const tag = f.type === 'radial' ? 'RadialGradient' : 'LinearGradient';
      return `<${tag}>${matrixXml(mul(m, gm))}${stops}</${tag}>`;
    }
    const bm = mul(m, f.m as Mat);
    return `<BitmapFill${attrs({ bitmapPath: fullName.get(f.assetId) })}>${matrixXml([bm[0] * 20, bm[1] * 20, bm[2] * 20, bm[3] * 20, bm[4], bm[5]])}</BitmapFill>`;
  };
  const strokeXml = (st: Style, scale: number): string => {
    const c = rgbaOf(st.stroke);
    const common = attrs({ scaleMode: 'normal', weight: Math.max(0.1, st.strokeWidth * scale), caps: st.cap === 'butt' ? 'none' : st.cap === 'square' ? 'square' : undefined, joints: st.join === 'miter' ? 'miter' : st.join === 'bevel' ? 'bevel' : undefined, miterLimit: st.join === 'miter' ? st.miter ?? 3 : undefined });
    const fill = `<fill><SolidColor${attrs({ color: c.color, alpha: c.alpha < 0.999 ? c.alpha : undefined })}/></fill>`;
    if (st.dash === 'dashed') return `<DashedStroke${common} dash1="${n4(st.strokeWidth * scale * 3)}" dash2="${n4(st.strokeWidth * scale * 2)}">${fill}</DashedStroke>`;
    if (st.dash === 'dotted') return `<DottedStroke${common} dotSpace="${n4(st.strokeWidth * scale)}">${fill}</DottedStroke>`;
    if (st.dash === 'rough') return `<RaggedStroke${common}>${fill}</RaggedStroke>`;
    return `<SolidStroke${common}>${fill}</SolidStroke>`;
  };
  const hasStroke = (st: Style) => st.strokeWidth > 0 && rgbaOf(st.stroke).alpha > 0;

  const shapeXml = (el: ShapeEl, m: Mat): string => {
    if (el.cuts?.length) notes.add('parts cut out of shapes by merged shapes (the shape is saved whole)');
    if (el.pins?.length) notes.add('Asset Warp pins');
    const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
    const local = outlinePoints(el);
    const xs = local.map((p) => p.x),
      ys = local.map((p) => p.y);
    const bounds = xs.length ? { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) } : { x: 0, y: 0, w: 1, h: 1 };
    // Rectangles and ovals stay Animate primitives.
    if ((el.kind === 'rect' || el.kind === 'oval') && !el.cuts?.length) {
      const r = normRect(el.x, el.y, el.w, el.h);
      const fill = el.style.fill ? `<fill>${paint(el.style.fill, ID, bounds)}</fill>` : '';
      const stroke = hasStroke(el.style) ? `<stroke>${strokeXml(el.style, 1)}</stroke>` : '';
      const pr = el.kind === 'rect' ? attrs({ topLeftRadius: el.radius || undefined, topRightRadius: el.radius || undefined, bottomLeftRadius: el.radius || undefined, bottomRightRadius: el.radius || undefined }) : attrs({ startAngle: el.start || undefined, endAngle: el.end < 360 ? el.end : undefined, innerRadius: el.inner ? el.inner * 100 : undefined, closePath: 'true' });
      const tag = el.kind === 'rect' ? 'DOMRectangleObject' : 'DOMOvalObject';
      return `<${tag}${attrs({ x: r.x, y: r.y, objectWidth: r.w, objectHeight: r.h })}${pr}>${matrixXml(m)}${fill}${stroke}</${tag}>`;
    }
    const sink = new EdgeSink(m);
    buildShape(sink, el);
    const contours = sink.contours.filter((c) => c.segs.length);
    if (!contours.length) return '';
    const variable = el.kind === 'path' && !!el.widths?.length && el.pts.length >= 4;
    const fill: Fill = variable ? el.style.stroke : el.style.fill;
    const stroke = !variable && hasStroke(el.style);
    const fills = fill ? `<fills><FillStyle index="1">${paint(fill, m, bounds)}</FillStyle></fills>` : '';
    const strokes = stroke ? `<strokes><StrokeStyle index="1">${strokeXml(el.style, scale)}</StrokeStyle></strokes>` : '';
    // Which side of each contour is filled: non-zero winding of all closed contours.
    const closed = contours.filter((c) => c.closed || fill);
    const polys = closed.map((c) => polygon(c.segs));
    const edges = contours
      .map((c) => {
        let side: Record<string, number | undefined> = {};
        if (fill) {
          const g = c.segs.reduce((a, b) => (Math.hypot(b.x1 - b.x0, b.y1 - b.y0) > Math.hypot(a.x1 - a.x0, a.y1 - a.y0) ? b : a));
          const mx = (g.x0 + g.x1) / 2 + (g.cx !== undefined ? (g.cx - (g.x0 + g.x1) / 2) / 2 : 0);
          const my = (g.y0 + g.y1) / 2 + (g.cy !== undefined ? (g.cy - (g.y0 + g.y1) / 2) / 2 : 0);
          const len = Math.hypot(g.x1 - g.x0, g.y1 - g.y0) || 1;
          const e = 0.02;
          const nx = (-(g.y1 - g.y0) / len) * e,
            ny = ((g.x1 - g.x0) / len) * e;
          const right = winding(polys, mx + nx, my + ny) !== 0;
          const left = winding(polys, mx - nx, my - ny) !== 0;
          side = { fillStyle0: left ? 1 : undefined, fillStyle1: right ? 1 : undefined };
        }
        if (!side.fillStyle0 && !side.fillStyle1 && !stroke) return '';
        // An open fill closes itself; give the closing edge the fill only.
        let extra = '';
        if (fill && !c.closed) {
          const a = c.segs[0],
            b = c.segs[c.segs.length - 1];
          if (Math.hypot(a.x0 - b.x1, a.y0 - b.y1) > 1e-6) extra = `<Edge${attrs(side)} edges="${edgeString([{ x0: b.x1, y0: b.y1, x1: a.x0, y1: a.y0 }])}"/>`;
        }
        return `<Edge${attrs({ ...side, strokeStyle: stroke ? 1 : undefined })} edges="${edgeString(c.segs)}"/>${extra}`;
      })
      .join('');
    if (!edges) return '';
    return `<DOMShape isDrawingObject="true">${fills}${strokes}<edges>${edges}</edges></DOMShape>`;
  };

  const colorXml = (fx: ColorFx): string => {
    const a = Math.max(0, Math.min(1, fx.alpha));
    if (fx.adv || (fx.tint && fx.tintAmount > 0 && fx.brightness)) {
      const v = fxToAdv(fx);
      return `<color><Color${attrs({ redMultiplier: v[0], greenMultiplier: v[1], blueMultiplier: v[2], alphaMultiplier: v[3] * a, redOffset: v[4], greenOffset: v[5], blueOffset: v[6], alphaOffset: v[7] })}/></color>`;
    }
    if (fx.tint && fx.tintAmount > 0) return `<color><Color${attrs({ tintMultiplier: fx.tintAmount, tintColor: rgbaOf(fx.tint).color, alphaMultiplier: a < 1 ? a : undefined })}/></color>`;
    if (fx.brightness) return `<color><Color${attrs({ brightness: fx.brightness, alphaMultiplier: a < 1 ? a : undefined })}/></color>`;
    if (a < 1) return `<color><Color alphaMultiplier="${n4(a)}"/></color>`;
    return '';
  };

  const filtersXml = (fs: Filter[] | undefined): string => {
    if (!fs?.length) return '';
    const out = fs.map((f) => {
      const on = f.on ? undefined : 'false';
      const stops = (s: { offset: number; color: string; alpha: number }[]) => s.map((g) => `<GradientEntry${attrs({ color: rgbaOf(g.color).color, alpha: g.alpha, ratio: g.offset })}/>`).join('');
      switch (f.kind) {
        case 'blur':
          return `<BlurFilter${attrs({ blurX: f.amount * 2, blurY: f.amount * 2, quality: 2, isEnabled: on })}/>`;
        case 'shadow':
          return `<DropShadowFilter${attrs({ blurX: f.blur * 2, blurY: f.blur * 2, angle: f.angle, distance: f.distance, color: rgbaOf(f.color).color, alpha: f.alpha, strength: 1, quality: 2, isEnabled: on })}/>`;
        case 'glow':
          return `<GlowFilter${attrs({ blurX: f.blur * 2, blurY: f.blur * 2, color: rgbaOf(f.color).color, alpha: f.alpha, strength: f.strength, quality: 2, isEnabled: on })}/>`;
        case 'bevel':
          return `<BevelFilter${attrs({ blurX: f.blur * 2, blurY: f.blur * 2, angle: f.angle, distance: f.distance, strength: f.strength, highlightColor: rgbaOf(f.highlight).color, highlightAlpha: f.highlightAlpha, shadowColor: rgbaOf(f.shadow).color, shadowAlpha: f.shadowAlpha, type: f.type === 'inner' ? undefined : f.type, knockout: f.knockout ? 'true' : undefined, quality: 2, isEnabled: on })}/>`;
        case 'adjust':
          return `<AdjustColorFilter${attrs({ brightness: f.brightness, contrast: f.contrast, saturation: f.saturation, hue: f.hue, isEnabled: on })}/>`;
        case 'gradientGlow':
        case 'gradientBevel': {
          const tag = f.kind === 'gradientGlow' ? 'GradientGlowFilter' : 'GradientBevelFilter';
          return `<${tag}${attrs({ blurX: f.blur * 2, blurY: f.blur * 2, angle: f.angle, distance: f.distance, strength: f.strength, type: f.type === 'outer' && f.kind === 'gradientGlow' ? undefined : f.type, knockout: f.knockout ? 'true' : undefined, quality: 2, isEnabled: on })}>${stops(f.stops)}</${tag}>`;
        }
      }
      return '';
    });
    return `<filters>${out.join('')}</filters>`;
  };

  const BLEND: Record<string, string> = { multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten', add: 'add', difference: 'difference', 'hard-light': 'hardlight' };
  const LOOP: Record<string, string> = { loop: 'loop', once: 'play once', single: 'single frame', reverse: 'loop reverse' };

  const textXml = (el: TextEl, m: Mat): string => {
    const lines = el.text.split('\n');
    const width = Math.max(4, Math.max(...lines.map((l) => l.length)) * el.size * 0.6 + (el.tracking ?? 0) * Math.max(...lines.map((l) => l.length)) + 4);
    const height = lines.length * el.size * el.lineHeight + 4;
    const left = el.align === 'center' ? el.x - width / 2 : el.align === 'right' ? el.x - width + 2 : el.x - 2;
    const face = el.font + (el.bold && el.italic ? '-BoldItalic' : el.bold ? '-Bold' : el.italic ? '-Italic' : '');
    const c = rgbaOf(el.color);
    const ta = attrs({
      alignment: el.align === 'left' ? undefined : el.align,
      aliasText: 'false',
      face,
      size: el.size,
      fillColor: c.color,
      alpha: c.alpha < 0.999 ? c.alpha : undefined,
      bold: el.bold ? 'true' : undefined,
      italic: el.italic ? 'true' : undefined,
      lineSpacing: el.lineHeight * el.size - el.size,
      letterSpacing: el.tracking || undefined,
    });
    return `<DOMStaticText${attrs({ left, width, height, autoExpand: 'true', isSelectable: 'false' })}>${matrixXml(mul(m, translate(0, el.y - 2)))}<textRuns><DOMTextRun><characters>${esc(el.text)}</characters><textAttrs><DOMTextAttrs${ta}/></textAttrs></DOMTextRun></textRuns></DOMStaticText>`;
  };

  const elementXml = (el: Element, parent: Mat, elapsed: number): string => {
    const m = mul(parent, elementMatrix(el.tf));
    switch (el.kind) {
      case 'instance': {
        const sym = item(el.symbolId);
        if (sym?.kind !== 'symbol') return '';
        // Graphic symbols restart at their first frame on every keyframe in Animate.
        let first = Math.round(el.firstFrame);
        const len = Math.max(1, sym.timeline.frameCount);
        if (sym.type === 'graphic' && elapsed) {
          if (el.loop === 'loop') first = (first + elapsed) % len;
          else if (el.loop === 'once') first = Math.min(len - 1, first + elapsed);
          else if (el.loop === 'reverse') first = Math.max(0, first - elapsed);
        }
        const tf = el.tf ?? etf();
        if (el.onClick) notes.add('button click scripts');
        const blend = el.blend && el.blend !== 'normal' ? BLEND[el.blend] : undefined;
        if (el.blend && el.blend !== 'normal' && !blend) notes.add(`blend mode ${el.blend}`);
        const a = attrs({
          libraryItemName: fullName.get(sym.id),
          name: el.instanceName,
          symbolType: sym.type === 'graphic' ? 'graphic' : sym.type === 'button' ? 'button' : undefined,
          loop: sym.type === 'graphic' ? LOOP[el.loop] : undefined,
          firstFrame: sym.type === 'graphic' && first ? first : undefined,
          blendMode: blend,
          rotationX: el.d3?.rx || undefined,
          rotationY: el.d3?.ry || undefined,
          z: el.d3?.z || undefined,
        });
        // The transformation point is in the instance's own space.
        return `<DOMSymbolInstance${a}>${matrixXml(m)}<transformationPoint><Point${attrs({ x: tf.px || undefined, y: tf.py || undefined })}/></transformationPoint>${colorXml(el.fx)}${filtersXml(el.filters)}</DOMSymbolInstance>`;
      }
      case 'bitmap': {
        const b = item(el.assetId);
        if (b?.kind !== 'bitmap') return '';
        if (el.mesh) notes.add('warped bitmaps (saved unwarped)');
        const k = mul(m, [el.w / Math.max(1, b.width), 0, 0, el.h / Math.max(1, b.height), 0, 0]);
        return `<DOMBitmapInstance${attrs({ libraryItemName: fullName.get(b.id) })}>${matrixXml(k)}</DOMBitmapInstance>`;
      }
      case 'group': {
        const members = el.children.map((c) => elementXml(c, m, elapsed)).join('');
        return members ? `<DOMGroup><members>${members}</members></DOMGroup>` : '';
      }
      case 'text':
        return textXml(el, m);
      case 'erase':
        notes.add('eraser marks');
        return '';
      default:
        return shapeXml(el, m);
    }
  };

  // ---- Tweens Animate can express natively
  const acceleration = (t: Tween): number | null => {
    if (t.ease === 'linear') return 0;
    if (t.ease === 'easeIn') return 100;
    if (t.ease === 'easeOut') return -100;
    if (t.ease !== 'custom') return null;
    const c = t.curve;
    const close = (a: number, b: number) => Math.abs(a - b) < 2e-3;
    if (!close(c[0], 1 / 3) || !close(c[2], 2 / 3)) return null;
    const out = c[1] * 3 - 1; // ease out: (1 + s) / 3
    if (out >= -1e-3 && close(c[3], (2 + out) / 3)) return -Math.round(out * 100);
    const inn = 1 - c[1] * 3; // ease in: (1 - s) / 3
    if (inn >= -1e-3 && close(c[3], (2 - inn) / 3)) return Math.round(inn * 100);
    return null;
  };
  const nativeTween = (a: Keyframe, b: Keyframe | undefined): boolean => {
    const t = a.tween;
    if (!t || !b) return true;
    if (t.type === 'motion' || t.path || acceleration(t) === null) return false;
    if (t.type === 'shape') return a.elements.every(isShape) && b.elements.every(isShape) && a.elements.length > 0;
    const [x] = a.elements,
      [y] = b.elements;
    return a.elements.length === 1 && b.elements.length === 1 && x.kind === 'instance' && y.kind === 'instance' && x.symbolId === y.symbolId;
  };
  const identityKey = (k: Keyframe) => {
    const t = k.transform;
    return !t.x && !t.y && !t.rotation && t.scale === 1 && t.alpha === 1;
  };

  // ---- Timelines
  const timelineXml = (tl: Timeline, name: string): string => {
    const top = [...tl.layers].reverse().filter((l) => {
      if (l.type === 'camera') notes.add('camera layers');
      return l.type !== 'camera';
    });
    const index = new Map(top.map((l, i) => [l.id, i]));
    const layers = top.map((layer) => {
      const parentIdx = layer.maskId && index.has(layer.maskId) ? index.get(layer.maskId) : layer.guideId && index.has(layer.guideId) ? index.get(layer.guideId) : layer.folderId && index.has(layer.folderId) ? index.get(layer.folderId) : undefined;
      if (layer.softMask) notes.add('soft masks (saved as ordinary masks)');
      const type = layer.type === 'folder' ? 'folder' : layer.type === 'mask' ? 'mask' : layer.type === 'guide' ? 'guide' : layer.guideId && index.has(layer.guideId) ? 'guided' : undefined;
      const la = attrs({
        name: layer.name,
        color: rgbaOf(layer.color).color,
        layerType: type,
        parentLayerIndex: parentIdx,
        visible: layer.visible ? undefined : 'false',
        locked: layer.locked ? 'true' : undefined,
        outline: layer.outline ? 'true' : undefined,
        open: layer.type === 'folder' ? (layer.collapsed ? 'false' : 'true') : undefined,
      });
      if (layer.type === 'folder') return `<DOMLayer${la}/>`;
      return `<DOMLayer${la}><frames>${framesXml(tl, layer)}</frames></DOMLayer>`;
    });
    return `<DOMTimeline${attrs({ name })}><layers>${layers.join('')}</layers></DOMTimeline>`;
  };

  const framesXml = (tl: Timeline, layer: Layer): string => {
    const end = Math.max(1, tl.frameCount);
    const kfs = layer.keyframes.filter((k) => k.frame < end).sort((a, b) => a.frame - b.frame);
    if (layer.parentId) notes.add('layer parenting (saved frame by frame)');
    const bakeAll = !!layer.parentId || kfs.some((k) => !identityKey(k));
    // Every frame of a span as its own keyframe, the layer's transform applied.
    const frameEls = (f: number): { els: Element[]; m: Mat } => {
      const r = resolveLayer(layer, f, tl);
      const m = bakeAll ? layerMatrix(tl, layer, f) : ID;
      let els = r.elements;
      if (bakeAll && r.transform.alpha < 1) {
        els = els.map((e) => (e.kind === 'instance' ? { ...e, fx: { ...e.fx, alpha: e.fx.alpha * r.transform.alpha } } : e));
        if (els.some((e) => e.kind !== 'instance')) notes.add('layer fades on shapes and text');
      }
      return { els, m };
    };
    const out: string[] = [];
    const frame = (f: number, dur: number, els: Element[], m: Mat, k: Keyframe | null, tween: Tween | null) => {
      const elsXml = els
        .map((e) => {
          let elapsed = 0;
          if (e.kind === 'instance') elapsed = instanceElapsed(layer, f, e.id);
          return elementXml(e, m, elapsed);
        })
        .join('');
      const fa: Record<string, string | number | undefined> = { index: f, duration: dur > 1 ? dur : undefined, keyMode: tween ? (tween.type === 'shape' ? 17922 : 22017) : 9728 };
      if (tween) {
        fa.tweenType = tween.type === 'shape' ? 'shape' : 'motion';
        if (tween.type !== 'shape') {
          fa.motionTweenSnap = 'true';
          fa.motionTweenScale = 'true';
          if (tween.spins) {
            fa.motionTweenRotate = tween.spins > 0 ? 'clockwise' : 'counter-clockwise';
            fa.motionTweenRotateTimes = Math.abs(tween.spins);
          }
          if (tween.orient) fa.motionTweenOrientToPath = 'true';
        }
        const acc = acceleration(tween) ?? 0;
        if (acc) fa.acceleration = acc;
        if (tween.type === 'shape' && k?.hints?.length) notes.add('shape hints');
      }
      if (k?.label) {
        fa.name = k.label;
        fa.labelType = 'name';
      }
      if (k?.sound) {
        const snd = item(k.sound.assetId) as SoundItem | undefined;
        if (snd) {
          fa.soundName = fullName.get(snd.id);
          if (k.sound.sync !== 'event') fa.soundSync = k.sound.sync;
          if (k.sound.loops > 1) {
            fa.soundLoopMode = 'repeat';
            fa.soundLoop = k.sound.loops;
          }
        }
      }
      if (k?.bones?.length) notes.add('bones (the poses are kept)');
      const script = k?.script?.trim() ? `<Actionscript><script>${cdata(k.script)}</script></Actionscript>` : '';
      out.push(`<DOMFrame${attrs(fa)}>${script}<elements>${elsXml}</elements></DOMFrame>`);
    };
    if (bakeAll) {
      // Frame by frame, merging frames that look the same.
      let start = 0;
      let cur = frameEls(0);
      const sig = (f: number, x: { els: Element[]; m: Mat }) => JSON.stringify([x.m.map((v) => Math.round(v * 1e4)), x.els.map((e) => (e.kind === 'instance' ? { ...e, firstFrame: e.firstFrame - instanceElapsed(layer, f, e.id) } : e))]);
      let curSig = sig(0, cur);
      let curKey = kfs.find((k) => k.frame === 0) ?? null;
      for (let f = 1; f <= end; f++) {
        const key = f < end ? kfs.find((k) => k.frame === f) ?? null : null;
        const next = f < end ? frameEls(f) : null;
        const nextSig = next ? sig(f, next) : '';
        if (f === end || key || nextSig !== curSig) {
          frame(start, f - start, cur.els, cur.m, curKey, null);
          if (next) {
            start = f;
            cur = next;
            curSig = nextSig;
            curKey = key;
          }
        }
      }
    } else {
      kfs.forEach((k, i) => {
        const next = kfs[i + 1];
        const stop = next ? next.frame : end;
        if (k.tween && next && !nativeTween(k, next)) {
          frame(k.frame, 1, k.elements, ID, k, null);
          for (let f = k.frame + 1; f < stop; f++) frame(f, 1, resolveLayer(layer, f, tl).elements, ID, null, null);
        } else frame(k.frame, stop - k.frame, k.elements, ID, k, next ? k.tween : null);
      });
    }
    return out.join('');
  };

  // ---- Symbols
  const includes: string[] = [];
  for (const it of doc.library) {
    if (it.kind !== 'symbol') continue;
    const full = fullName.get(it.id) ?? it.name;
    const href = `${full}.xml`;
    const s = it as SymbolItem;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<DOMSymbolItem ${NS}${attrs({ name: full, symbolType: s.type === 'graphic' ? 'graphic' : s.type === 'button' ? 'button' : undefined })}><timeline>${timelineXml(s.timeline, s.name)}</timeline></DOMSymbolItem>`;
    files.set(`LIBRARY/${href}`, enc.encode(xml));
    includes.push(`<Include${attrs({ href, loadImmediate: 'false' })}/>`);
  }

  const folders = new Set<string>();
  for (const it of doc.library) {
    const full = fullName.get(it.id) ?? '';
    const parts = full.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join('/'));
  }

  const bg = rgbaOf(doc.background).color;
  const dom =
    `<?xml version="1.0" encoding="UTF-8"?>\n<DOMDocument ${NS}${attrs({ width: doc.width, height: doc.height, frameRate: doc.fps, backgroundColor: bg, currentTimeline: 1, xflVersion: '2.97', creatorInfo: 'CelLoop', platform: 'Windows', versionInfo: 'Saved by CelLoop', majorVersion: 19 })}>` +
    (folders.size ? `<folders>${[...folders].sort().map((f) => `<DOMFolderItem${attrs({ name: f, isExpanded: 'true' })}/>`).join('')}</folders>` : '') +
    (media.length ? `<media>${media.join('')}</media>` : '') +
    (includes.length ? `<symbols>${includes.join('')}</symbols>` : '') +
    `<timelines>${doc.scenes.map((s) => timelineXml(s.timeline, s.name)).join('')}</timelines></DOMDocument>`;
  files.set('DOMDocument.xml', enc.encode(dom));
  files.set('META-INF/metadata.xml', enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:CreatorTool>CelLoop</xmp:CreatorTool></rdf:Description></rdf:RDF></x:xmpmeta>'));
  if (doc.perspective && (doc.perspective.angle !== 55 || doc.perspective.vx !== undefined)) notes.add('the 3D perspective angle and vanishing point');
  return { files, notes: [...notes] };
}

/** An Animate FLA: the XFL files zipped. */
export async function docToFla(doc: Doc): Promise<{ data: Uint8Array; notes: string[] }> {
  const { files, notes } = await docToXfl(doc);
  // Animate expects the document and its marker first.
  const order = ['DOMDocument.xml', ...[...files.keys()].filter((k) => k !== 'DOMDocument.xml')];
  const data = await writeZip(order.map((path) => ({ path, data: files.get(path) as Uint8Array })));
  return { data, notes };
}

/** The files of an XFL folder (the FLA's contents plus the .xfl marker). */
export async function docToXflFolder(doc: Doc, name: string): Promise<{ files: Map<string, Uint8Array>; notes: string[] }> {
  const r = await docToXfl(doc);
  r.files.set(`${name}.xfl`, enc.encode('PROXY-CS5'));
  return r;
}

// ---------------------------------------------------------------------------
// Media

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'png', 'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/aiff': 'aif', 'audio/x-aiff': 'aif', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };

function dataUrl(src: string): { mime: string; bytes: Uint8Array } | null {
  const m = /^data:([^;,]+)?((?:;[^;,]+)*?)(;base64)?,(.*)$/s.exec(src);
  if (!m) return null;
  const mime = (m[1] || 'application/octet-stream').toLowerCase();
  if (m[3]) {
    const bin = atob(m[4]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { mime, bytes };
  }
  return { mime, bytes: enc.encode(decodeURIComponent(m[4])) };
}

/** Animate's lossless bitmap .dat: header, then zlib chunks of premultiplied ARGB. Needs a browser to decode the picture. */
async function losslessDat(bytes: Uint8Array, mime: string): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined' || typeof CompressionStream === 'undefined') return null;
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
  const w = bmp.width,
    h = bmp.height;
  if (w > 0xffff || h > 0xffff) return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d') as CanvasRenderingContext2D;
  x.drawImage(bmp, 0, 0);
  const px = x.getImageData(0, 0, w, h).data;
  let alpha = false;
  const argb = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = px[i * 4 + 3];
    if (a < 255) alpha = true;
    const k = a / 255;
    argb[i * 4] = a;
    argb[i * 4 + 1] = Math.round(px[i * 4] * k);
    argb[i * 4 + 2] = Math.round(px[i * 4 + 1] * k);
    argb[i * 4 + 3] = Math.round(px[i * 4 + 2] * k);
  }
  const z = new Uint8Array(await new Response(new Blob([argb as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const head = new Uint8Array(26);
  const v = new DataView(head.buffer);
  v.setUint16(0, 0x0503, true);
  v.setUint16(2, w * 4, true);
  v.setUint16(4, w, true);
  v.setUint16(6, h, true);
  v.setUint32(12, w * 20, true);
  v.setUint32(20, h * 20, true);
  head[24] = alpha ? 1 : 0;
  head[25] = 1;
  const parts: Uint8Array[] = [head];
  for (let o = 0; o < z.length; o += 2048) {
    const chunk = z.subarray(o, Math.min(z.length, o + 2048));
    const len = new Uint8Array(2);
    new DataView(len.buffer).setUint16(0, chunk.length, true);
    parts.push(len, chunk);
  }
  parts.push(new Uint8Array(2));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
