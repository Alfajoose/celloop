// GPU renderer (PixiJS / WebGL) for playback on the stage and in Test Movie.
//
// It walks the timeline exactly like render.ts and builds a PixiJS scene:
// shapes become Graphics (tessellated once, then cached), bitmaps become
// sprites, colour effects become a colour-matrix filter, masks become stencil
// masks. Anything PixiJS can't draw the same way (text, dashed or rough
// strokes, holes and cut-outs, warped bitmaps, filters, blend modes, the
// eraser) is drawn by the Canvas 2D renderer into a texture, so the picture
// matches the editor and the exports.

import { autoDetectRenderer, ColorMatrixFilter, Container, FillGradient, Graphics, GraphicsContext, Matrix, Sprite, Texture, type Renderer } from 'pixi.js';
import { cameraMatrix, elementMatrix, findLayer, instanceElapsed, layerMatrix, layerVisible, resolveLayer, symbolFrame } from './evaluate';
import { boundsOfPoints, mul, scale as scaleM, translate, type Mat, type Rect } from './geometry';
import { getImage } from './media';
import { has3D } from './three';
import { advIsIdentity, findItem, findSymbol, gradientFrame, isBitmapFill, isShape, type Element, type InstanceEl, type Layer, type ShapeEl, type Timeline } from './model';
import { drawElement, drawLayerContent, elementBounds, renderTimeline, textMetrics, type RenderOptions } from './render';
import { buildShape, isFilledStroke, outlinePoints } from './shapes';

interface Env {
  opts: RenderOptions;
  depth: number;
  path: string;
}

const toPixi = (m: Mat) => new Matrix(m[0], m[1], m[2], m[3], m[4], m[5]);
const detScale = (m: Mat) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;

/** Shapes PixiJS draws natively, with the same result as Canvas 2D. */
function nativeShape(s: ShapeEl): boolean {
  if (s.cuts?.length) return false;
  if (isBitmapFill(s.style.fill)) return false; // bitmap fills: drawn by Canvas 2D
  if (s.kind === 'bezier' && s.contours?.length) return false; // holes
  if (s.style.dash === 'dashed' || s.style.dash === 'dotted' || s.style.dash === 'rough') return false;
  return true;
}

function localBounds(s: ShapeEl): Rect {
  return boundsOfPoints(outlinePoints(s)) ?? { x: 0, y: 0, w: 1, h: 1 };
}

function shapeContext(s: ShapeEl): GraphicsContext {
  const g = new GraphicsContext();
  const path = () => {
    g.beginPath();
    buildShape(g, s);
  };
  if (isFilledStroke(s)) {
    path();
    g.fill(s.style.stroke);
    return g;
  }
  if (s.style.fill && s.kind !== 'line') {
    path();
    const f = s.style.fill;
    if (typeof f === 'string') g.fill(f);
    else if (f.type !== 'bitmap') {
      const b = localBounds(s);
      const { cx, cy, r, a } = gradientFrame(f, b);
      const colorStops = f.stops.map((st) => ({ offset: Math.min(1, Math.max(0, st.offset)), color: st.color }));
      let grad: FillGradient;
      if (f.type === 'radial') {
        grad = new FillGradient({ type: 'radial', center: { x: cx, y: cy }, innerRadius: 0, outerCenter: { x: cx, y: cy }, outerRadius: r, colorStops, textureSpace: 'global' });
      } else {
        grad = new FillGradient({ type: 'linear', start: { x: cx - Math.cos(a) * r, y: cy - Math.sin(a) * r }, end: { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r }, colorStops, textureSpace: 'global' });
      }
      g.fill(grad);
    }
  }
  if (s.style.strokeWidth > 0) {
    path();
    g.stroke({ width: s.style.strokeWidth, color: s.style.stroke, cap: s.style.cap ?? 'round', join: s.style.join ?? 'round', miterLimit: s.style.miter ?? 3 });
  }
  return g;
}

/** A small least-recently-used cache, keyed by what an element looks like (tweens make new objects every frame). */
class Lru<T> {
  private map = new Map<string, T>();
  constructor(
    private max: number,
    private drop: (v: T) => void,
  ) {}
  get(key: string, make: () => T): T {
    let v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
      return v;
    }
    v = make();
    this.map.set(key, v);
    if (this.map.size > this.max) {
      const [k, old] = this.map.entries().next().value as [string, T];
      this.map.delete(k);
      this.drop(old);
    }
    return v;
  }
}

/** What an element looks like, without its id and placement. */
const look = (el: Element) => JSON.stringify({ ...el, id: undefined, tf: undefined });

/** Mask artwork the stencil buffer can use: plain shapes (stencils ignore texture alpha). */
const stencilable = (els: Element[]): boolean => els.every((e) => e.kind === 'erase' || (isShape(e) && nativeShape(e)) || (e.kind === 'group' && stencilable(e.children)));

export class GpuRenderer {
  private root = new Container();
  // Shapes are tessellated by content; frames that need old content again are drawn from memory.
  private shapes = new Lru<GraphicsContext>(3000, (c) => c.destroy());
  private statics = new Lru<{ tex: Texture; x: number; y: number; s: number }>(400, (c) => c.tex.destroy(true));

  private images = new Map<string, Texture>();
  private slots: { canvas: HTMLCanvasElement; tex: Texture }[] = [];
  private used = 0;
  private trash: (Graphics | Sprite | Container)[] = [];
  /** How the last frame was drawn (for the status line and tests). */
  stats = { native: 0, cached: 0, canvas: 0 };

  private constructor(readonly renderer: Renderer) {}

  static async create(): Promise<GpuRenderer | null> {
    try {
      const renderer = await autoDetectRenderer({ preference: 'webgl', width: 2, height: 2, backgroundAlpha: 0, antialias: true, preserveDrawingBuffer: true, autoDensity: false, resolution: 1 });
      // PixiJS's own canvas fallback gains nothing over CelLoop's renderer.
      if (renderer.name !== 'webgl' && renderer.name !== 'webgpu') {
        renderer.destroy();
        return null;
      }
      return new GpuRenderer(renderer);
    } catch {
      return null;
    }
  }

  get name(): string {
    return this.renderer.name;
  }

  /**
   * Draw a timeline into `ctx` through the GPU, at the context's current
   * transform (the stage view, or the movie's scale).
   */
  drawTimeline(ctx: CanvasRenderingContext2D, tl: Timeline, frame: number, opts: RenderOptions): void {
    const t = ctx.getTransform();
    const base: Mat = [t.a, t.b, t.c, t.d, t.e, t.f];
    const { width, height } = ctx.canvas;
    if (this.renderer.width !== width || this.renderer.height !== height) this.renderer.resize(width, height);
    this.stats = { native: 0, cached: 0, canvas: 0 };
    this.used = 0;
    this.timeline(tl, frame, { opts, depth: 0, path: '' }, base, 1, this.root, false);
    this.renderer.render({ container: this.root, clear: true });
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.renderer.canvas as HTMLCanvasElement, 0, 0);
    ctx.restore();
    this.root.removeChildren();
    for (const o of this.trash) o.destroy({ children: false, context: false, texture: false, textureSource: false } as never);
    this.trash = [];
  }

  /** A whole scene frame (background, camera, timeline), like renderScene. */
  scene(ctx: CanvasRenderingContext2D, tl: Timeline, frame: number, opts: RenderOptions, background = true): void {
    gpuScene(this, ctx, tl, frame, opts, background);
  }

  destroy(): void {
    this.renderer.destroy();
  }

  private keep<T extends Graphics | Sprite | Container>(o: T): T {
    this.trash.push(o);
    return o;
  }

  // --- Walking the timeline (mirrors render.ts) ------------------------------------------

  private timeline(tl: Timeline, frame: number, env: Env, m: Mat, alpha: number, parent: Container, isButton: boolean): void {
    if (isButton && frame === 3) return;
    const { opts } = env;
    for (const layer of tl.layers) {
      if (env.depth === 0 && opts.skipLayers?.has(layer.id)) continue;
      if (layer.type === 'folder' || layer.type === 'audio' || layer.type === 'camera') continue;
      if (layer.type === 'guide' && !opts.editor) continue;
      if (!layerVisible(tl, layer)) continue;
      if (layer.maskId && findLayer(tl, layer.maskId)?.type === 'mask') continue;
      if (layer.type === 'mask') {
        const masked = tl.layers.filter((l) => l.maskId === layer.id && layerVisible(tl, l));
        if (opts.editor && opts.outline === undefined && !layer.visible) continue;
        if (!masked.length) continue;
        if (layer.softMask || !stencilable(resolveLayer(layer, frame, tl).elements)) {
          // Mask artwork with text, bitmaps or symbols: Canvas 2D composites the masked group.
          const only = new Set([layer, ...masked]);
          const sub: Timeline = { ...tl, layers: tl.layers.map((l) => (only.has(l) ? l : { ...l, type: 'guide' as const })) };
          this.canvasDraw(parent, m, alpha, (c) => renderTimeline(c, sub, frame, { ...env, opts: { ...opts, editor: false } }));
          continue;
        }
        const content = this.keep(new Container());
        for (const ml of masked) this.layer(tl, ml, frame, env, m, alpha, content);
        const mask = this.keep(new Container());
        this.layer(tl, layer, frame, { ...env, opts: { ...opts, outline: undefined } }, m, 1, mask);
        parent.addChild(mask, content);
        content.mask = mask;
        continue;
      }
      this.layer(tl, layer, frame, env, m, alpha, parent);
    }
  }

  private layer(tl: Timeline, layer: Layer, frame: number, env: Env, m: Mat, alpha: number, parent: Container): void {
    const r = resolveLayer(layer, frame, tl);
    if (!r.elements.length) return;
    const outline = env.opts.outline ?? (env.opts.editor && layer.outline ? layer.color : undefined);
    if (outline || r.elements.some((e) => e.kind === 'erase')) {
      // Outline view and eraser marks: the Canvas 2D renderer draws the layer.
      this.canvasDraw(parent, m, alpha, (c) => drawLayerContent(c, tl, layer, frame, env));
      return;
    }
    const lm = mul(m, layerMatrix(tl, layer, frame));
    const a = alpha * r.transform.alpha;
    const lenv = { ...env, path: `${env.path}/${layer.id}` };
    for (const el of r.elements) {
      const elapsed = el.kind === 'instance' ? instanceElapsed(layer, frame, el.id) : r.elapsed;
      this.element(el, elapsed, lenv, lm, a, parent);
    }
  }

  private element(el: Element, elapsed: number, env: Env, m: Mat, alpha: number, parent: Container): void {
    if (el.kind === 'erase') return;
    const mm = el.tf ? mul(m, elementMatrix(el.tf)) : m;
    if (isShape(el)) {
      if (!nativeShape(el)) return this.cachedDraw(el, elapsed, env, mm, alpha, parent);
      const ctx = this.shapes.get(look(el), () => shapeContext(el));
      const g = this.keep(new Graphics(ctx));
      g.setFromMatrix(toPixi(mm));
      g.alpha = alpha;
      parent.addChild(g);
      this.stats.native++;
      return;
    }
    if (el.kind === 'text') return this.cachedDraw(el, elapsed, env, mm, alpha, parent);
    if (el.kind === 'bitmap') {
      if (el.mesh) return this.cachedDraw(el, elapsed, env, mm, alpha, parent);
      const item = findItem(env.opts.doc, el.assetId);
      const img = item && item.kind === 'bitmap' ? getImage(item) : null;
      if (!item || !img) return;
      let tex = this.images.get(item.id);
      if (!tex || tex.source.resource !== img) {
        tex = Texture.from(img);
        this.images.set(item.id, tex);
      }
      const s = this.keep(new Sprite(tex));
      s.setFromMatrix(toPixi(mul(mm, scaleM(el.w / tex.width, el.h / tex.height))));
      s.alpha = alpha;
      parent.addChild(s);
      this.stats.native++;
      return;
    }
    if (el.kind === 'group') {
      for (const c of el.children) this.element(c, elapsed, env, mm, alpha, parent);
      return;
    }
    if (el.kind === 'instance') this.instance(el, elapsed, env, m, mm, alpha, parent);
  }

  private instance(el: InstanceEl, elapsed: number, env: Env, m: Mat, mm: Mat, alpha: number, parent: Container): void {
    const sym = findSymbol(env.opts.doc, el.symbolId);
    if (!sym || env.depth > 24) return;
    if (el.filters?.length || el.blend || has3D(el) || (el.fx.adv && !advIsIdentity(el.fx.adv))) {
      // Filters, blend modes, 3D and advanced colour composite the whole symbol: drawn by Canvas 2D.
      this.canvasDraw(parent, m, alpha, (c) => drawElement(c, el, elapsed, env));
      return;
    }
    const path = `${env.path}/${el.id}`;
    let frame = symbolFrame(el, sym, elapsed);
    if (env.opts.clipFrame && (sym.type === 'movieclip' || sym.type === 'button')) frame = env.opts.clipFrame(el, path, frame);
    const fx = el.fx;
    const tint = fx.tint && fx.tintAmount > 0 ? fx.tintAmount : 0;
    let target = parent;
    if (tint || fx.brightness !== 0) {
      // Tint and brightness: one colour matrix over the whole symbol (like source-atop in Canvas 2D).
      const hex = parseInt((fx.tint ?? '#000000').slice(1, 7), 16) || 0;
      const T = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((v) => (v / 255) * tint);
      const k = 1 - tint;
      const b = Math.min(1, Math.abs(fx.brightness));
      const kb = 1 - b;
      const B = fx.brightness > 0 ? b : 0;
      const f = new ColorMatrixFilter();
      f.matrix = [k * kb, 0, 0, 0, T[0] * kb + B, 0, k * kb, 0, 0, T[1] * kb + B, 0, 0, k * kb, 0, T[2] * kb + B, 0, 0, 0, 1, 0];
      target = this.keep(new Container());
      target.filters = [f];
      parent.addChild(target);
    }
    this.timeline(sym.timeline, frame, { ...env, depth: env.depth + 1, path }, mm, alpha * fx.alpha, target, sym.type === 'button');
  }

  // --- Canvas 2D fallbacks ---------------------------------------------------------------

  /** An element drawn once by Canvas 2D into a texture, reused while it doesn't change. */
  private cachedDraw(el: Element, elapsed: number, env: Env, mm: Mat, alpha: number, parent: Container): void {
    const local = { ...el, tf: undefined } as Element;
    let b: Rect | null;
    if (el.kind === 'text') b = textMetrics(el);
    else if (isShape(el)) b = localBounds(el);
    else b = elementBounds(local, env.opts.doc, elapsed);
    if (!b) return;
    const pad = (isShape(el) ? el.style.strokeWidth : 0) + 4;
    // Resolution steps of √2, so zooming doesn't redraw on every frame.
    const s = Math.min(8, Math.pow(Math.SQRT2, Math.ceil(Math.log2(detScale(mm)) * 2)));
    const w = Math.min(4096, Math.ceil((b.w + pad * 2) * s));
    const h = Math.min(4096, Math.ceil((b.h + pad * 2) * s));
    if (w < 1 || h < 1) return;
    const c = this.statics.get(`${s}|${look(el)}`, () => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const x = canvas.getContext('2d') as CanvasRenderingContext2D;
      x.setTransform(s, 0, 0, s, -(b.x - pad) * s, -(b.y - pad) * s);
      drawElement(x, local, elapsed, env);
      return { tex: Texture.from(canvas), x: b.x - pad, y: b.y - pad, s };
    });
    const sp = this.keep(new Sprite(c.tex));
    sp.setFromMatrix(toPixi(mul(mm, mul(translate(c.x, c.y), scaleM(1 / c.s, 1 / c.s)))));
    sp.alpha = alpha;
    parent.addChild(sp);
    this.stats.cached++;
  }

  /** Something drawn by Canvas 2D at full size this frame (filters, blend modes, eraser). */
  private canvasDraw(parent: Container, m: Mat, alpha: number, fn: (c: CanvasRenderingContext2D) => void): void {
    const { width, height } = this.renderer;
    let slot = this.slots[this.used];
    if (!slot) {
      const canvas = document.createElement('canvas');
      slot = { canvas, tex: Texture.EMPTY };
      this.slots.push(slot);
    }
    this.used++;
    if (slot.canvas.width !== width || slot.canvas.height !== height || slot.tex === Texture.EMPTY) {
      slot.canvas.width = width;
      slot.canvas.height = height;
      if (slot.tex !== Texture.EMPTY) slot.tex.destroy(true);
      slot.tex = Texture.from(slot.canvas);
    }
    const x = slot.canvas.getContext('2d') as CanvasRenderingContext2D;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1;
    x.globalCompositeOperation = 'source-over';
    x.clearRect(0, 0, width, height);
    x.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    x.globalAlpha = alpha;
    fn(x);
    slot.tex.source.update();
    const sp = this.keep(new Sprite(slot.tex));
    parent.addChild(sp);
    this.stats.canvas++;
  }
}

let shared: Promise<GpuRenderer | null> | null = null;
/** The one GPU renderer (created on first use; null where WebGL isn't available). */
export const gpuRenderer = (): Promise<GpuRenderer | null> => (shared ??= GpuRenderer.create());

/** renderScene through the GPU: background, camera, then the timeline. */
export function gpuScene(g: GpuRenderer, ctx: CanvasRenderingContext2D, tl: Timeline, frame: number, opts: RenderOptions, background = true): void {
  const { doc } = opts;
  if (background) {
    ctx.fillStyle = doc.background;
    ctx.fillRect(0, 0, doc.width, doc.height);
  }
  const cam = cameraMatrix(doc, tl, frame);
  ctx.save();
  if (cam) ctx.transform(...cam);
  g.drawTimeline(ctx, tl, frame, opts);
  ctx.restore();
}
