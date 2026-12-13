// Rendering of timelines and elements. The same code draws the editor stage,
// exports and the published player, so the picture always matches.

import { compositeOp, filterCSS, filterPad, pixelFilterList, pixelFilters } from './effects';
import { has3D, projectGrid, projector } from './three';
import {
  cameraMatrix,
  elementMatrix,
  findLayer,
  instanceElapsed,
  keyMatrix,
  layerMatrix,
  layerVisible,
  resolveLayer,
  symbolFrame,
} from './evaluate';
import { apply, boundsOfPoints, invert, matScale, mul, pointInPolygon, rectCorners, transformRect, unionRects, type Point, type Rect } from './geometry';
import { getImage } from './media';
import {
  findItem,
  findSymbol,
  advIsIdentity,
  isShape,
  type BitmapEl,
  type Doc,
  type Element,
  type Fill,
  type InstanceEl,
  type Layer,
  type ShapeEl,
  type TextEl,
  type Timeline,
  gradientFrame,
} from './model';
import { buildShape, isFilledStroke, outlinePoints } from './shapes';

export interface RenderOptions {
  doc: Doc;
  /** Editor view: guide layers are drawn, outline mode honoured. */
  editor?: boolean;
  /** Runtime hook: frame for a movie clip / button at a nesting path. */
  clipFrame?: (inst: InstanceEl, path: string, fallback: number) => number;
  /** Skip these layers (by id) at the top timeline only. */
  skipLayers?: Set<string>;
  /** Draw everything as outlines in this colour. */
  outline?: string;
}

// ---------------------------------------------------------------------------
// Offscreen canvases for masks, erasing and colour effects

const pool: HTMLCanvasElement[] = [];
function borrow(w: number, h: number): HTMLCanvasElement {
  const c = pool.pop() ?? document.createElement('canvas');
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  } else {
    const x = c.getContext('2d') as CanvasRenderingContext2D;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalCompositeOperation = 'source-over';
    x.globalAlpha = 1;
    x.clearRect(0, 0, w, h);
  }
  return c;
}
const giveBack = (c: HTMLCanvasElement) => pool.length < 16 && pool.push(c);

/** Draw `fn` into a fresh layer with the same transform, then composite it. */
function offscreen(
  ctx: CanvasRenderingContext2D,
  fn: (o: CanvasRenderingContext2D) => void,
  post?: (o: CanvasRenderingContext2D) => void,
  composite?: { filter: string; op: GlobalCompositeOperation },
): void {
  const { width, height } = ctx.canvas;
  const c = borrow(width, height);
  const o = c.getContext('2d') as CanvasRenderingContext2D;
  o.setTransform(ctx.getTransform());
  fn(o);
  if (post) {
    o.setTransform(ctx.getTransform());
    post(o);
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (composite) {
    if (composite.filter) ctx.filter = composite.filter;
    ctx.globalCompositeOperation = composite.op;
  }
  ctx.drawImage(c, 0, 0);
  ctx.restore();
  giveBack(c);
}

// ---------------------------------------------------------------------------
// Paints

export function localBounds(s: ShapeEl): Rect {
  return boundsOfPoints(outlinePoints(s)) ?? { x: 0, y: 0, w: 1, h: 1 };
}

function paint(ctx: CanvasRenderingContext2D, fill: Fill, bounds: Rect, doc?: Doc): string | CanvasGradient | CanvasPattern {
  if (!fill) return 'transparent';
  if (typeof fill === 'string') return fill;
  if (fill.type === 'bitmap') {
    const item = doc && findItem(doc, fill.assetId);
    const img = item && item.kind === 'bitmap' ? getImage(item) : null;
    if (!img) return 'rgba(128,128,128,0.5)';
    const pat = ctx.createPattern(img, 'repeat');
    if (!pat) return '#808080';
    // The pattern lives in the shape's local space: its matrix, scaled from natural pixels to the item's size.
    const kx = item && item.kind === 'bitmap' && img.naturalWidth ? item.width / img.naturalWidth : 1;
    const ky = item && item.kind === 'bitmap' && img.naturalHeight ? item.height / img.naturalHeight : 1;
    const [a, b, c, d, e, f] = fill.m;
    pat.setTransform(new DOMMatrix([a * kx, b * kx, c * ky, d * ky, e, f]));
    return pat;
  }
  let g: CanvasGradient;
  const { cx, cy, r, a } = gradientFrame(fill, bounds);
  if (fill.type === 'radial') {
    g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  } else {
    g = ctx.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  for (const s of fill.stops) g.addColorStop(Math.min(1, Math.max(0, s.offset)), s.color);
  return g;
}

export function shapePath(s: ShapeEl): Path2D {
  const p = new Path2D();
  buildShape(p, s);
  return p;
}

function applyDash(ctx: CanvasRenderingContext2D, s: ShapeEl): void {
  const w = Math.max(1, s.style.strokeWidth);
  if (s.style.dash === 'dashed') ctx.setLineDash([w * 3, w * 2]);
  else if (s.style.dash === 'dotted') ctx.setLineDash([0.01, w * 2]);
  else ctx.setLineDash([]);
}

function drawShape(ctx: CanvasRenderingContext2D, s: ShapeEl, outline?: string, doc?: Doc): void {
  const path = shapePath(s);
  if (outline) {
    const t = ctx.getTransform();
    ctx.lineWidth = 1 / (Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1);
    ctx.strokeStyle = outline;
    ctx.setLineDash([]);
    ctx.stroke(path);
    return;
  }
  const withCuts = s.cuts && s.cuts.length > 0;
  if (withCuts) {
    ctx.save();
    const clip = new Path2D();
    clip.rect(-1e6, -1e6, 2e6, 2e6);
    for (const c of s.cuts ?? []) {
      for (let i = 0; i < c.pts.length; i += 2) (i ? clip.lineTo(c.pts[i], c.pts[i + 1]) : clip.moveTo(c.pts[i], c.pts[i + 1]));
      clip.closePath();
    }
    ctx.clip(clip, 'evenodd');
  }
  if (isFilledStroke(s)) {
    // Brush strokes with pressure: a filled outline in the stroke colour.
    ctx.fillStyle = s.style.stroke;
    ctx.fill(path);
  } else {
    if (s.style.fill && s.kind !== 'line') {
      ctx.fillStyle = paint(ctx, s.style.fill, localBounds(s), doc);
      ctx.fill(path, 'nonzero');
    }
    if (s.style.strokeWidth > 0) {
      ctx.lineCap = s.style.cap ?? 'round';
      ctx.lineJoin = s.style.join ?? 'round';
      ctx.miterLimit = s.style.miter ?? 3;
      ctx.lineWidth = s.style.strokeWidth;
      ctx.strokeStyle = s.style.stroke;
      applyDash(ctx, s);
      ctx.stroke(path);
      if (s.style.dash === 'rough') {
        ctx.save();
        ctx.globalAlpha *= 0.5;
        ctx.translate(s.style.strokeWidth * 0.35, -s.style.strokeWidth * 0.25);
        ctx.lineWidth = s.style.strokeWidth * 0.6;
        ctx.stroke(path);
        ctx.restore();
      }
      ctx.setLineDash([]);
    }
  }
  if (withCuts) ctx.restore();
}

function textFont(t: TextEl): string {
  return `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${t.size}px ${JSON.stringify(t.font)}, sans-serif`;
}

export function textMetrics(t: TextEl): Rect {
  const ctx = scratchCtx();
  ctx.font = textFont(t);
  ctx.letterSpacing = `${t.tracking ?? 0}px`;
  const lines = t.text.split('\n');
  const w = Math.max(4, ...lines.map((l) => ctx.measureText(l).width));
  const h = lines.length * t.size * t.lineHeight;
  const x = t.align === 'center' ? t.x - w / 2 : t.align === 'right' ? t.x - w : t.x;
  return { x, y: t.y, w, h };
}

function drawText(ctx: CanvasRenderingContext2D, t: TextEl, outline?: string): void {
  ctx.font = textFont(t);
  ctx.textBaseline = 'top';
  ctx.textAlign = t.align;
  ctx.letterSpacing = `${t.tracking ?? 0}px`;
  const lines = t.text.split('\n');
  lines.forEach((line, i) => {
    const y = t.y + i * t.size * t.lineHeight + (t.size * (t.lineHeight - 1)) / 2;
    if (outline) {
      ctx.strokeStyle = outline;
      ctx.lineWidth = 0.6;
      ctx.strokeText(line, t.x, y);
    } else {
      ctx.fillStyle = t.color;
      ctx.fillText(line, t.x, y);
    }
  });
}

/** Draw image triangle (s0,s1,s2) onto (d0,d1,d2). */
function drawTriangle(ctx: CanvasRenderingContext2D, img: CanvasImageSource, s: Point[], d: Point[], pad = 0): void {
  const [s0, s1, s2] = s;
  const [d0, d1, d2] = d;
  const den = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
  if (Math.abs(den) < 1e-9) return;
  const a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / den;
  const b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / den;
  const c = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / den;
  const dd = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / den;
  const e = d0.x - a * s0.x - c * s0.y;
  const f = d0.y - b * s0.x - dd * s0.y;
  ctx.save();
  ctx.beginPath();
  // Slightly enlarge to hide seams.
  const cx = (d0.x + d1.x + d2.x) / 3;
  const cy = (d0.y + d1.y + d2.y) / 3;
  const grow = (p: Point) => {
    // Proportionally, or by a fixed distance (`pad`, in drawing units) for small triangles.
    if (!pad) return { x: p.x + (p.x - cx) * 0.02, y: p.y + (p.y - cy) * 0.02 };
    const l = Math.hypot(p.x - cx, p.y - cy) || 1;
    return { x: p.x + ((p.x - cx) / l) * pad, y: p.y + ((p.y - cy) / l) * pad };
  };
  const [g0, g1, g2] = [grow(d0), grow(d1), grow(d2)];
  ctx.moveTo(g0.x, g0.y);
  ctx.lineTo(g1.x, g1.y);
  ctx.lineTo(g2.x, g2.y);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, dd, e, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

/** Default (unwarped) mesh grid for a bitmap of size w×h. */
export function meshGrid(w: number, h: number, cols: number, rows: number): number[] {
  const pts: number[] = [];
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) pts.push((c / cols) * w, (r / rows) * h);
  return pts;
}

function drawBitmap(ctx: CanvasRenderingContext2D, el: BitmapEl, doc: Doc, outline?: string): void {
  const item = findItem(doc, el.assetId);
  if (outline || !item || item.kind !== 'bitmap') {
    ctx.strokeStyle = outline ?? '#888';
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, el.w, el.h);
    return;
  }
  const img = getImage(item);
  if (!img) return;
  if (!el.mesh) {
    ctx.drawImage(img, 0, 0, el.w, el.h);
    return;
  }
  const { cols, rows, pts } = el.mesh;
  const sx = img.naturalWidth / el.w;
  const sy = img.naturalHeight / el.h;
  const src = meshGrid(el.w, el.h, cols, rows);
  const P = (arr: number[], c: number, r: number, k = 1, ky = 1): Point => {
    const i = (r * (cols + 1) + c) * 2;
    return { x: arr[i] * k, y: arr[i + 1] * ky };
  };
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const s = [P(src, c, r, sx, sy), P(src, c + 1, r, sx, sy), P(src, c + 1, r + 1, sx, sy), P(src, c, r + 1, sx, sy)];
      const d = [P(pts, c, r), P(pts, c + 1, r), P(pts, c + 1, r + 1), P(pts, c, r + 1)];
      drawTriangle(ctx, img, [s[0], s[1], s[2]], [d[0], d[1], d[2]]);
      drawTriangle(ctx, img, [s[0], s[2], s[3]], [d[0], d[2], d[3]]);
    }
}

// ---------------------------------------------------------------------------
// Elements & timelines

interface Env {
  opts: RenderOptions;
  depth: number;
  path: string;
}

function drawInstance(ctx: CanvasRenderingContext2D, el: InstanceEl, elapsed: number, env: Env): void {
  const sym = findSymbol(env.opts.doc, el.symbolId);
  if (!sym || env.depth > 24) return;
  const path = `${env.path}/${el.id}`;
  let frame = symbolFrame(el, sym, elapsed);
  if (env.opts.clipFrame && (sym.type === 'movieclip' || sym.type === 'button')) frame = env.opts.clipFrame(el, path, frame);
  const fx = el.fx;
  const draw = (c: CanvasRenderingContext2D) =>
    renderTimeline(c, sym.timeline, frame, { ...env, depth: env.depth + 1, path }, sym.type === 'button');
  const adv = fx.adv && !advIsIdentity(fx.adv) ? fx.adv : null;
  const needsFx = !env.opts.outline && (!!adv || (fx.tint && fx.tintAmount > 0) || fx.brightness !== 0);
  ctx.save();
  ctx.globalAlpha *= env.opts.outline ? 1 : fx.alpha;
  let composite: { filter: string; op: GlobalCompositeOperation } | undefined;
  if (!env.opts.outline && (el.filters || el.blend)) {
    const t = ctx.getTransform();
    const filter = filterCSS(el.filters, Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)));
    const op = compositeOp(el.blend);
    if (filter || op !== 'source-over') composite = { filter, op };
  }
  const px = env.opts.outline ? [] : pixelFilterList(el.filters);
  if (px.length && !composite) composite = { filter: '', op: 'source-over' };
  const T0 = ctx.getTransform();
  const kx = Math.sqrt(Math.abs(T0.a * T0.d - T0.b * T0.c));
  if (!needsFx && !composite) draw(ctx);
  else
    offscreen(
      ctx,
      draw,
      needsFx || px.length
        ? (o) => {
            if (!needsFx) {
              pixelFilters(o.canvas, px, kx);
              return;
            }
            o.setTransform(1, 0, 0, 1, 0, 0);
            if (adv) {
              advancedColor(o.canvas, adv);
              if (px.length) pixelFilters(o.canvas, px, kx);
              return;
            }
            o.globalCompositeOperation = 'source-atop';
            if (fx.tint && fx.tintAmount > 0) {
              o.globalAlpha = fx.tintAmount;
              o.fillStyle = fx.tint;
              o.fillRect(0, 0, o.canvas.width, o.canvas.height);
            }
            if (fx.brightness !== 0) {
              o.globalAlpha = Math.min(1, Math.abs(fx.brightness));
              o.fillStyle = fx.brightness > 0 ? '#ffffff' : '#000000';
              o.fillRect(0, 0, o.canvas.width, o.canvas.height);
            }
            o.globalCompositeOperation = 'source-over';
            o.globalAlpha = 1;
            if (px.length) pixelFilters(o.canvas, px, kx);
          }
        : undefined,
      composite,
    );
  ctx.restore();
}

/**
 * Animate's Advanced colour effect on a drawn symbol: each channel times its
 * multiplier plus its offset. Pixels the symbol doesn't cover stay empty.
 */
export function advancedColor(canvas: HTMLCanvasElement | OffscreenCanvas, adv: number[]): void {
  const c = canvas.getContext('2d') as CanvasRenderingContext2D | null;
  if (!c || !canvas.width || !canvas.height) return;
  const img = c.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const [rm, gm, bm, am, ro, go, bo, ao] = adv;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    d[i] = d[i] * rm + ro;
    d[i + 1] = d[i + 1] * gm + go;
    d[i + 2] = d[i + 2] * bm + bo;
    d[i + 3] = d[i + 3] * am + ao;
  }
  c.putImageData(img, 0, 0);
}

/** A movie clip turned in 3D: drawn flat into a picture, then laid onto its projected grid by triangles. */
function draw3D(ctx: CanvasRenderingContext2D, el: InstanceEl, elapsed: number, env: Env, outline?: string): void {
  const flat = { ...el, tf: undefined, d3: undefined } as InstanceEl;
  const b0 = elementBounds(flat, env.opts.doc, elapsed);
  if (!b0 || b0.w <= 0 || b0.h <= 0) return;
  const pad = filterPad(el.filters) + 2;
  const b = { x: b0.x - pad, y: b0.y - pad, w: b0.w + pad * 2, h: b0.h + pad * 2 };
  const grid = projectGrid(env.opts.doc, el, b, 10);
  if (outline) {
    ctx.save();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1 / (Math.sqrt(Math.abs(ctx.getTransform().a * ctx.getTransform().d - ctx.getTransform().b * ctx.getTransform().c)) || 1);
    const n = grid.n + 1;
    const ring = [...Array(n).keys()].map((i) => grid.dst[i]).concat([...Array(n).keys()].map((j) => grid.dst[j * n + n - 1]), [...Array(n).keys()].reverse().map((i) => grid.dst[(n - 1) * n + i]), [...Array(n).keys()].reverse().map((j) => grid.dst[j * n]));
    ctx.beginPath();
    ring.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
    return;
  }
  // Resolution: the largest stretch the projection gives, at the current zoom.
  const T = ctx.getTransform();
  const zoom = Math.sqrt(Math.abs(T.a * T.d - T.b * T.c)) || 1;
  const lb = boundsOfPoints(grid.dst) as Rect;
  const k = Math.min(4096 / b.w, 4096 / b.h, Math.max(1, (Math.max(lb.w / b.w, lb.h / b.h) || 1) * zoom));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(b.w * k));
  c.height = Math.max(1, Math.ceil(b.h * k));
  const o = c.getContext('2d') as CanvasRenderingContext2D;
  o.setTransform(k, 0, 0, k, -b.x * k, -b.y * k);
  drawElement(o, flat, elapsed, env);
  const n = grid.n + 1;
  const S = (i: number) => ({ x: (grid.src[i].x - b.x) * k, y: (grid.src[i].y - b.y) * k });
  for (let j = 0; j < grid.n; j++)
    for (let i = 0; i < grid.n; i++) {
      const a = j * n + i;
      const q = [a, a + 1, a + n + 1, a + n];
      drawTriangle(ctx, c, [S(q[0]), S(q[1]), S(q[2])], [grid.dst[q[0]], grid.dst[q[1]], grid.dst[q[2]]], 2 / zoom);
      drawTriangle(ctx, c, [S(q[0]), S(q[2]), S(q[3])], [grid.dst[q[0]], grid.dst[q[2]], grid.dst[q[3]]], 2 / zoom);
    }
}

export function drawElement(ctx: CanvasRenderingContext2D, el: Element, elapsed: number, env: Env, outline?: string): void {
  if (el.kind === 'erase') return;
  if (has3D(el)) return draw3D(ctx, el, elapsed, env, outline ?? env.opts.outline);
  ctx.save();
  if (el.tf) ctx.transform(...elementMatrix(el.tf));
  if (isShape(el)) drawShape(ctx, el, outline, env.opts.doc);
  else if (el.kind === 'text') drawText(ctx, el, outline);
  else if (el.kind === 'bitmap') drawBitmap(ctx, el, env.opts.doc, outline);
  else if (el.kind === 'group') for (const c of el.children) drawElement(ctx, c, elapsed, env, outline);
  else if (el.kind === 'instance') drawInstance(ctx, el, elapsed, { ...env, opts: outline ? { ...env.opts, outline } : env.opts });
  ctx.restore();
}

function drawEraseMarks(o: CanvasRenderingContext2D, els: Element[]): void {
  o.save();
  o.globalCompositeOperation = 'destination-out';
  o.lineCap = 'round';
  o.lineJoin = 'round';
  o.strokeStyle = '#000';
  for (const e of els) {
    if (e.kind !== 'erase') continue;
    o.lineWidth = e.size;
    o.beginPath();
    for (let i = 0; i < e.pts.length; i += 2) (i ? o.lineTo(e.pts[i], e.pts[i + 1]) : o.moveTo(e.pts[i], e.pts[i + 1]));
    if (e.pts.length === 2) o.lineTo(e.pts[0] + 0.01, e.pts[1]);
    o.stroke();
  }
  o.restore();
}

/** Draw one layer's content at a frame (in timeline space). */
export function drawLayerContent(ctx: CanvasRenderingContext2D, tl: Timeline, layer: Layer, frame: number, env: Env): void {
  const r = resolveLayer(layer, frame, tl);
  if (r.elements.length === 0) return;
  const outline = env.opts.outline ?? (env.opts.editor && layer.outline ? layer.color : undefined);
  ctx.save();
  ctx.transform(...layerMatrix(tl, layer, frame));
  ctx.globalAlpha *= r.transform.alpha;
  const draw = (c: CanvasRenderingContext2D) => {
    for (const el of r.elements) {
      const elapsed = el.kind === 'instance' ? instanceElapsed(layer, frame, el.id) : r.elapsed;
      drawElement(c, el, elapsed, { ...env, path: `${env.path}/${layer.id}` }, outline);
    }
  };
  const hasErase = !outline && r.elements.some((e) => e.kind === 'erase');
  if (hasErase) offscreen(ctx, (o) => {
    draw(o);
    drawEraseMarks(o, r.elements);
  });
  else draw(ctx);
  ctx.restore();
}

/** A soft mask: each pixel's brightness (times its opacity) becomes its opacity, as SVG luminance masks do. */
export function luminanceToAlpha(c: CanvasRenderingContext2D): void {
  const w = c.canvas.width,
    h = c.canvas.height;
  if (!w || !h) return;
  const img = c.getImageData(0, 0, w, h);
  const d = img.data;
  for (let p = 0; p < d.length; p += 4) {
    if (!d[p + 3]) continue;
    const a = ((0.2125 * d[p] + 0.7154 * d[p + 1] + 0.0721 * d[p + 2]) / 255) * d[p + 3];
    d[p] = d[p + 1] = d[p + 2] = 0;
    d[p + 3] = a;
  }
  c.putImageData(img, 0, 0);
}

/** Draw a timeline at a frame. Buttons skip their Hit frame. */
export function renderTimeline(ctx: CanvasRenderingContext2D, tl: Timeline, frame: number, env: Env, isButton = false): void {
  if (isButton && frame === 3) return;
  const { opts } = env;
  const layers = tl.layers;
  for (const layer of layers) {
    if (env.depth === 0 && opts.skipLayers?.has(layer.id)) continue;
    if (layer.type === 'folder' || layer.type === 'audio' || layer.type === 'camera') continue;
    if (layer.type === 'guide' && !opts.editor) continue;
    if (!layerVisible(tl, layer)) continue;
    if (layer.maskId && findLayer(tl, layer.maskId)?.type === 'mask') continue; // drawn with its mask
    if (layer.type === 'mask') {
      const masked = layers.filter((l) => l.maskId === layer.id && layerVisible(tl, l));
      if (opts.editor && opts.outline === undefined && !layer.visible) continue;
      if (masked.length === 0) continue;
      offscreen(ctx, (o) => {
        for (const m of masked) drawLayerContent(o, tl, m, frame, env);
        // Keep only what lies under the mask's artwork.
        o.globalCompositeOperation = 'destination-in';
        const shape = borrow(o.canvas.width, o.canvas.height);
        const so = shape.getContext('2d') as CanvasRenderingContext2D;
        so.setTransform(o.getTransform());
        drawLayerContent(so, tl, layer, frame, { ...env, opts: { ...opts, outline: undefined } });
        if (layer.softMask) luminanceToAlpha(so);
        o.setTransform(1, 0, 0, 1, 0, 0);
        o.drawImage(shape, 0, 0);
        giveBack(shape);
      });
      continue;
    }
    drawLayerContent(ctx, tl, layer, frame, env);
  }
}

/** Draw a scene frame as the audience sees it (through the camera). */
export function renderScene(
  ctx: CanvasRenderingContext2D,
  tl: Timeline,
  frame: number,
  opts: RenderOptions,
  background = true,
): void {
  const { doc } = opts;
  if (background) {
    ctx.fillStyle = doc.background;
    ctx.fillRect(0, 0, doc.width, doc.height);
  }
  const cam = cameraMatrix(doc, tl, frame);
  ctx.save();
  if (cam) ctx.transform(...cam);
  renderTimeline(ctx, tl, frame, { opts, depth: 0, path: '' });
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Hit testing & bounds

let hit: CanvasRenderingContext2D | null = null;
function scratchCtx(): CanvasRenderingContext2D {
  hit ??= document.createElement('canvas').getContext('2d');
  if (!hit) throw new Error('Canvas 2D is not supported');
  return hit;
}

/** Hit-test one element; (x, y) in the element's parent space. */
export function hitElement(el: Element, x: number, y: number, tol: number, doc: Doc, elapsed = 0, depth = 0): boolean {
  if (el.kind === 'erase' || depth > 24) return false;
  if (has3D(el)) {
    // Inside the projected box.
    const c = elementCorners(el, doc, elapsed);
    return !!c && pointInPolygon({ x, y }, c);
  }
  const m = elementMatrix(el.tf);
  const lp = el.tf ? apply(invert(m), x, y) : { x, y };
  const t = tol / matScale(m);
  const ctx = scratchCtx();
  if (isShape(el)) {
    const path = shapePath(el);
    const solid = isFilledStroke(el) || ((el.style.fill || el.kind === 'rect' || el.kind === 'oval' || el.kind === 'star') && el.kind !== 'line');
    if (solid && ctx.isPointInPath(path, lp.x, lp.y)) return true;
    ctx.lineWidth = (isFilledStroke(el) ? 0 : el.style.strokeWidth) + t * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    return ctx.isPointInStroke(path, lp.x, lp.y);
  }
  if (el.kind === 'text') {
    const r = textMetrics(el);
    return lp.x >= r.x - t && lp.x <= r.x + r.w + t && lp.y >= r.y - t && lp.y <= r.y + r.h + t;
  }
  if (el.kind === 'bitmap') return lp.x >= 0 && lp.y >= 0 && lp.x <= el.w && lp.y <= el.h;
  if (el.kind === 'group') return el.children.some((c) => hitElement(c, lp.x, lp.y, t, doc, elapsed, depth + 1));
  if (el.kind === 'instance') {
    const sym = findSymbol(doc, el.symbolId);
    if (!sym) return false;
    const frame = sym.type === 'button' ? 3 : symbolFrame(el, sym, elapsed);
    // Buttons use their Hit frame if it has content, else Up.
    const tryFrame = (f: number) => {
      for (let i = sym.timeline.layers.length - 1; i >= 0; i--) {
        const layer = sym.timeline.layers[i];
        if (layer.type === 'folder' || layer.type === 'audio' || layer.type === 'guide' || layer.type === 'camera') continue;
        const r = resolveLayer(layer, f, sym.timeline);
        const lm = layerMatrix(sym.timeline, layer, f);
        const q = apply(invert(lm), lp.x, lp.y);
        for (let k = r.elements.length - 1; k >= 0; k--) {
          const e = r.elements[k];
          if (hitElement(e, q.x, q.y, t, doc, e.kind === 'instance' ? instanceElapsed(layer, f, e.id) : r.elapsed, depth + 1)) return true;
        }
      }
      return false;
    };
    if (sym.type === 'button') {
      const hitLayerHasContent = sym.timeline.frameCount > 3 && sym.timeline.layers.some((l) => resolveLayer(l, 3).elements.length > 0 && l.keyframes.some((k) => k.frame === 3));
      return tryFrame(hitLayerHasContent ? 3 : 0);
    }
    return tryFrame(frame);
  }
  return false;
}

/** Bounds of an element in its parent space. */
export function elementBounds(el: Element, doc: Doc, elapsed = 0, depth = 0): Rect | null {
  if (has3D(el)) {
    const b = elementBounds({ ...el, tf: undefined, d3: undefined } as Element, doc, elapsed, depth);
    return b ? boundsOfPoints(projectGrid(doc, el, b, 6).dst) : null;
  }
  const m = elementMatrix(el.tf);
  let local: Rect | null = null;
  if (isShape(el)) {
    const b = boundsOfPoints(outlinePoints(el));
    const pad = isFilledStroke(el) ? Math.max(...(el.kind === 'path' && el.widths ? el.widths : [0])) / 2 : el.style.strokeWidth / 2;
    local = b ? { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 } : null;
  } else if (el.kind === 'text') local = textMetrics(el);
  else if (el.kind === 'bitmap') {
    if (el.mesh) {
      const pts: Point[] = [];
      for (let i = 0; i < el.mesh.pts.length; i += 2) pts.push({ x: el.mesh.pts[i], y: el.mesh.pts[i + 1] });
      local = boundsOfPoints(pts);
    } else local = { x: 0, y: 0, w: el.w, h: el.h };
  } else if (el.kind === 'group') local = unionRects(el.children.map((c) => elementBounds(c, doc, elapsed, depth + 1)));
  else if (el.kind === 'instance') {
    const sym = findSymbol(doc, el.symbolId);
    if (sym && depth < 24) local = timelineBounds(doc, sym.timeline, symbolFrame(el, sym, elapsed), depth + 1);
  } else if (el.kind === 'erase') {
    const pts: Point[] = [];
    for (let i = 0; i < el.pts.length; i += 2) pts.push({ x: el.pts[i], y: el.pts[i + 1] });
    local = boundsOfPoints(pts);
  }
  if (!local) return null;
  return el.tf ? transformRect(local, m) : local;
}

export function timelineBounds(doc: Doc, tl: Timeline, frame: number, depth = 0): Rect | null {
  const rects: (Rect | null)[] = [];
  for (const layer of tl.layers) {
    if (layer.type === 'folder' || layer.type === 'audio' || layer.type === 'guide' || layer.type === 'camera') continue;
    const r = resolveLayer(layer, frame, tl);
    const lm = mul(layerMatrix(tl, layer, frame), [1, 0, 0, 1, 0, 0]);
    for (const e of r.elements) {
      const b = elementBounds(e, doc, e.kind === 'instance' ? instanceElapsed(layer, frame, e.id) : r.elapsed, depth);
      if (b) rects.push(transformRect(b, lm));
    }
  }
  return unionRects(rects);
}

/** Corners of an element's local bounds mapped to parent space (for rotated selection boxes). */
export function elementCorners(el: Element, doc: Doc, elapsed = 0): Point[] | null {
  if (has3D(el)) {
    const b = elementBounds({ ...el, tf: undefined, d3: undefined } as Element, doc, elapsed);
    if (!b) return null;
    const p = projector(doc, el);
    return [p(b.x, b.y), p(b.x + b.w, b.y), p(b.x + b.w, b.y + b.h), p(b.x, b.y + b.h)];
  }
  const copy = { ...el, tf: undefined } as Element;
  const b = elementBounds(copy, doc, elapsed);
  return b ? rectCorners(b, elementMatrix(el.tf)) : null;
}

export { keyMatrix };
