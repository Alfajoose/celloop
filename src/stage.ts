// The stage view: pasteboard, zoom/pan/rotate, onion skin, in-place symbol
// editing, camera, rulers & guides, grid, snapping and tool overlays.

import { activeGpu } from './gpuPref';
import { tc } from './theme';
import type { App, ToolId } from './app';
import { cameraMatrix, elementMatrix, layerLocked, layerMatrix, layerVisible, resolveLayer } from './evaluate';
import { apply, invert, mul, rotate, scale, translate, type Mat, type Point, type Rect } from './geometry';
import { findSymbol, uid, type Layer, type TextEl } from './model';
import { elementBounds, elementCorners, hitElement, renderTimeline, shapePath, textMetrics } from './render';
import { onMediaReady } from './media';
import { cameraLayer, createTools, drawBones, zoomCamera, type Hit, type Ptr, type StageApi, type Tool } from './tools';
import { isShape } from './model';

const RULER = 18;
const ONION_BEFORE = '#3d7bff';
const ONION_AFTER = '#2fbf5b';

export class Stage implements StageApi {
  readonly ctx: CanvasRenderingContext2D;
  zoom = 1;
  fitMode = true;
  pan: Point = { x: 0, y: 0 };
  pivot: Point | null = null;
  cursor: Point | null = null;
  cursorStage: Point | null = null;
  readonly tools: Record<ToolId, Tool>;
  private raf = 0;
  private spaceDown = false;
  private down: { tool: Tool; pointerId: number } | null = null;
  private guideDrag: { axis: 'x' | 'y'; index: number } | null = null;
  private textEditor: HTMLTextAreaElement | null = null;
  onViewChange: () => void = () => {};

  constructor(
    readonly app: App,
    readonly canvas: HTMLCanvasElement,
    readonly wrap: HTMLElement,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not supported');
    this.ctx = ctx;
    this.tools = createTools(this);
    new ResizeObserver(() => this.resize()).observe(wrap);
    onMediaReady(() => this.invalidate());
    app.on((kind) => {
      if (kind !== 'output') this.invalidate();
      if (kind === 'ui') {
        this.wrap.dataset.tool = app.tool;
        if (this.textEditor && app.tool !== 'text' && app.tool !== 'select') this.textEditor.blur();
      }
    });
    this.bindPointer();
    this.bindDrop();
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !isTyping(e)) {
        this.spaceDown = true;
        wrap.classList.add('panning');
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceDown = false;
        wrap.classList.remove('panning');
      }
    });
    this.resize();
  }

  /** Keys for the active tool: Enter/Escape for the Pen, Escape to drop a shape mid-drag. */
  handleToolKey(e: KeyboardEvent): boolean {
    if (e.key === 'Escape' && this.down) {
      const tool = this.down.tool;
      this.down = null;
      if (tool.key?.(e)) {
        this.invalidate();
        return true;
      }
      if (tool.abort) tool.abort();
      else tool.up?.(this.ptr(new PointerEvent('pointerup')));
      this.invalidate();
      return true;
    }
    return this.tool.key?.(e) ?? false;
  }

  // --- View --------------------------------------------------------------------------

  get tool(): Tool {
    return this.tools[this.app.tool];
  }

  private size(): { w: number; h: number } {
    return { w: this.wrap.clientWidth, h: this.wrap.clientHeight };
  }

  /** Stage space -> screen (CSS px). */
  view(): Mat {
    const { w, h } = this.size();
    const d = this.app.doc;
    return mul(
      mul(mul(translate(w / 2 + this.pan.x, h / 2 + this.pan.y), rotate(this.app.viewRotation)), scale(this.zoom)),
      translate(-d.width / 2, -d.height / 2),
    );
  }

  /** Camera transform applied to scene content in the editor (when viewing through the camera). */
  private cam(): Mat | null {
    if (!this.app.cameraView || this.app.s.levels.length > 1) return null;
    return cameraMatrix(this.app.doc, this.app.scene.timeline, this.app.s.levels[0].frame);
  }

  levelM(): Mat {
    const cam = this.cam();
    const lm = this.app.levelMatrix();
    return cam ? mul(cam, lm) : lm;
  }

  unitsPerPx(): number {
    const m = mul(this.view(), this.levelM());
    return 1 / (Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1);
  }

  fitZoom(): number {
    const { w, h } = this.size();
    const d = this.app.doc;
    return Math.max(0.05, Math.min((w - 60) / d.width, (h - 60) / d.height));
  }

  fit(): void {
    this.fitMode = true;
    this.pan = { x: 0, y: 0 };
    this.zoom = this.fitZoom();
    this.viewChanged();
  }

  setZoom(z: number): void {
    this.fitMode = false;
    this.zoom = Math.min(32, Math.max(0.05, z));
    this.viewChanged();
  }

  zoomAt(screen: Point, factor: number): void {
    const before = apply(invert(this.view()), screen.x, screen.y);
    this.fitMode = false;
    this.zoom = Math.min(32, Math.max(0.05, this.zoom * factor));
    const after = apply(this.view(), before.x, before.y);
    this.pan.x += screen.x - after.x;
    this.pan.y += screen.y - after.y;
    this.viewChanged();
  }

  zoomToRect(r: Rect): void {
    const { w, h } = this.size();
    if (r.w < 1 || r.h < 1) return;
    this.fitMode = false;
    this.zoom = Math.min(32, Math.max(0.05, Math.min(w / r.w, h / r.h) * 0.9));
    const c = apply(this.view(), r.x + r.w / 2, r.y + r.h / 2);
    this.pan.x += w / 2 - c.x;
    this.pan.y += h / 2 - c.y;
    this.viewChanged();
  }

  panBy(dx: number, dy: number): void {
    this.pan.x += dx;
    this.pan.y += dy;
    this.fitMode = false;
    this.viewChanged();
  }

  rotateView(deg: number): void {
    this.app.viewRotation = ((this.app.viewRotation + deg + 540) % 360) - 180;
    if (Math.abs(this.app.viewRotation) < 0.01) this.app.viewRotation = 0;
    this.viewChanged();
  }

  centerStage(): void {
    this.pan = { x: 0, y: 0 };
    this.viewChanged();
  }

  private viewChanged(): void {
    this.invalidate();
    this.onViewChange();
  }

  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = this.size();
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    if (this.fitMode) this.zoom = this.fitZoom();
    this.render();
    this.onViewChange();
  }

  invalidate(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  // --- Rendering ---------------------------------------------------------------------

  render(): void {
    const { ctx, app } = this;
    const doc = app.doc;
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = this.size();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = tc('pasteboard');
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const base = mul([dpr, 0, 0, dpr, 0, 0], this.view());
    const levels = app.s.levels;
    const inSymbolAlone = levels.length > 1 && !levels.slice(1).every((l) => l.inPlace);
    const cam = this.cam();

    // Stage rectangle
    ctx.setTransform(...base);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 18 * this.zoom;
    ctx.fillStyle = doc.background;
    ctx.globalAlpha = inSymbolAlone ? 0.25 : 1;
    ctx.fillRect(0, 0, doc.width, doc.height);
    ctx.restore();

    const opts = { doc, editor: true };
    if (levels.length > 1 && !inSymbolAlone) {
      // Editing in place: the rest of the scene is dimmed behind.
      ctx.save();
      ctx.globalAlpha = 0.3;
      if (cam) ctx.transform(...cam);
      renderTimeline(ctx, app.scene.timeline, levels[0].frame, { opts, depth: 0, path: '' });
      ctx.restore();
    }

    const tl = app.timeline;
    const lm = this.levelM();
    ctx.setTransform(...mul(base, lm));
    if (app.editMultiple && !app.playing) this.drawMultiple(ctx, mul(base, lm));
    else if (app.onion && !app.playing) this.drawOnion(ctx, mul(base, lm));
    // While playing, the GPU (PixiJS) draws the frame when View › GPU Rendering is on.
    const gpu = app.playing ? activeGpu() : null;
    if (gpu) gpu.drawTimeline(ctx, tl, app.frame, opts);
    else renderTimeline(ctx, tl, app.frame, { opts, depth: 0, path: '' });

    // Overlays in screen space
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 1;
    if (inSymbolAlone) this.drawCross(apply(this.view(), ...xy(apply(app.levelMatrix(), 0, 0))));
    if (app.showGrid) this.drawGrid();
    if (!app.cameraView && levels.length === 1) this.drawCameraFrame();
    if (cam) {
      // Outside the camera frame is dimmed.
      ctx.save();
      ctx.setTransform(...base);
      ctx.fillStyle = 'rgba(30,30,30,0.6)';
      ctx.beginPath();
      ctx.rect(-1e5, -1e5, 2e5, 2e5);
      ctx.rect(0, 0, doc.width, doc.height);
      ctx.fill('evenodd');
      ctx.restore();
    }
    this.drawSelection();
    drawBones(this, ctx);
    if (app.showGuides) this.drawGuides();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.tool.overlay?.(ctx);
    if (app.showRulers) this.drawRulers(w, h);
  }

  /** Edit Multiple Frames: the other keyframes of the onion range, at full strength. */
  private drawMultiple(ctx: CanvasRenderingContext2D, m: Mat): void {
    const app = this.app;
    const tl = app.timeline;
    const lo = Math.max(0, app.frame - app.onionBefore);
    const hi = Math.min(tl.frameCount - 1, app.frame + app.onionAfter);
    const skip = new Set(tl.layers.filter((l) => layerLocked(tl, l)).map((l) => l.id));
    const keys = new Set<number>();
    for (const l of tl.layers) for (const k of l.keyframes) if (k.frame >= lo && k.frame <= hi && k.frame !== app.frame) keys.add(k.frame);
    for (const f of keys) {
      ctx.save();
      ctx.setTransform(...m);
      renderTimeline(ctx, tl, f, { opts: { doc: app.doc, editor: true, skipLayers: skip }, depth: 0, path: '' });
      ctx.restore();
    }
  }

  private drawOnion(ctx: CanvasRenderingContext2D, m: Mat): void {
    const app = this.app;
    const tl = app.timeline;
    const frames: { f: number; color: string; a: number }[] = [];
    for (let i = app.onionBefore; i >= 1; i--) if (app.frame - i >= 0) frames.push({ f: app.frame - i, color: ONION_BEFORE, a: 0.5 - (i - 1) * (0.35 / Math.max(1, app.onionBefore)) });
    for (let i = app.onionAfter; i >= 1; i--) if (app.frame + i < tl.frameCount) frames.push({ f: app.frame + i, color: ONION_AFTER, a: 0.5 - (i - 1) * (0.35 / Math.max(1, app.onionAfter)) });
    const off = document.createElement('canvas');
    off.width = this.canvas.width;
    off.height = this.canvas.height;
    const o = off.getContext('2d') as CanvasRenderingContext2D;
    const skip = new Set(tl.layers.filter((l) => layerLocked(tl, l)).map((l) => l.id));
    for (const { f, color, a } of frames) {
      o.setTransform(1, 0, 0, 1, 0, 0);
      o.globalCompositeOperation = 'source-over';
      o.clearRect(0, 0, off.width, off.height);
      o.setTransform(...m);
      renderTimeline(o, tl, f, { opts: { doc: app.doc, editor: true, skipLayers: skip }, depth: 0, path: '' });
      o.setTransform(1, 0, 0, 1, 0, 0);
      o.globalCompositeOperation = 'source-atop';
      o.globalAlpha = 0.65;
      o.fillStyle = color;
      o.fillRect(0, 0, off.width, off.height);
      o.globalAlpha = 1;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = Math.max(0.08, a);
      ctx.drawImage(off, 0, 0);
      ctx.restore();
    }
  }

  private drawCross(p: Point): void {
    const ctx = this.ctx;
    ctx.strokeStyle = '#111';
    ctx.beginPath();
    ctx.moveTo(p.x - 8, p.y);
    ctx.lineTo(p.x + 8, p.y);
    ctx.moveTo(p.x, p.y - 8);
    ctx.lineTo(p.x, p.y + 8);
    ctx.stroke();
  }

  private drawGrid(): void {
    const { ctx, app } = this;
    const d = app.doc;
    const v = mul(this.view(), this.cam() ?? [1, 0, 0, 1, 0, 0]);
    const step = app.gridSize;
    if (step * this.zoom < 4) return;
    ctx.strokeStyle = 'rgba(80, 120, 200, 0.25)';
    ctx.beginPath();
    for (let x = 0; x <= d.width; x += step) {
      const a = apply(v, x, 0);
      const b = apply(v, x, d.height);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    for (let y = 0; y <= d.height; y += step) {
      const a = apply(v, 0, y);
      const b = apply(v, d.width, y);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }

  private drawCameraFrame(): void {
    const cam = cameraLayer(this.app);
    if (!cam || !cam.visible) return;
    const m = cameraMatrix(this.app.doc, this.app.scene.timeline, this.app.frame);
    if (!m) return;
    const place = mul(this.view(), invert(m));
    const d = this.app.doc;
    const pts = [apply(place, 0, 0), apply(place, d.width, 0), apply(place, d.width, d.height), apply(place, 0, d.height)];
    const ctx = this.ctx;
    ctx.strokeStyle = '#ff7a59';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 4]);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.fillStyle = '#ff7a59';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('Camera', pts[0].x + 4, pts[0].y - 5);
  }

  private drawSelection(): void {
    const { ctx, app } = this;
    if (app.tool === 'transform' || app.tool === 'subselect') return;
    const base = mul(this.view(), this.levelM());
    for (const { layer, el } of app.selectedElements()) {
      const m = mul(base, layerMatrix(app.timeline, layer, app.frame));
      if (isShape(el) && !el.object) {
        // Raw shapes: dotted outline of the artwork.
        ctx.save();
        const dpr = window.devicePixelRatio || 1;
        const em = mul(m, elementMatrix(el.tf));
        ctx.setTransform(...mul([dpr, 0, 0, dpr, 0, 0], em));
        ctx.lineWidth = 2.5 / (Math.sqrt(Math.abs(em[0] * em[3] - em[1] * em[2])) || 1);
        ctx.strokeStyle = 'rgba(45,140,235,0.9)';
        ctx.setLineDash([ctx.lineWidth * 1.2, ctx.lineWidth * 1.2]);
        ctx.stroke(shapePath(el));
        ctx.restore();
        continue;
      }
      const corners = elementCorners(el, app.doc);
      if (!corners) continue;
      const pts = corners.map((p) => apply(m, p.x, p.y));
      ctx.strokeStyle = el.kind === 'instance' ? '#2d8ceb' : '#3cc3ff';
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
      if (el.tf && (el.tf.px || el.tf.py)) {
        const pv = apply(m, el.tf.x + el.tf.px, el.tf.y + el.tf.py);
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(pv.x, pv.y, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  private drawGuides(): void {
    const { ctx } = this;
    const g = this.app.s.guides;
    const v = this.view();
    const { w, h } = this.size();
    ctx.strokeStyle = '#2bd4c5';
    ctx.beginPath();
    const inv = invert(v);
    const span = [apply(inv, 0, 0), apply(inv, w, 0), apply(inv, w, h), apply(inv, 0, h)];
    const minX = Math.min(...span.map((p) => p.x)) - 10;
    const maxX = Math.max(...span.map((p) => p.x)) + 10;
    const minY = Math.min(...span.map((p) => p.y)) - 10;
    const maxY = Math.max(...span.map((p) => p.y)) + 10;
    for (const x of g.x) {
      const a = apply(v, x, minY);
      const b = apply(v, x, maxY);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    for (const y of g.y) {
      const a = apply(v, minX, y);
      const b = apply(v, maxX, y);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }

  private drawRulers(w: number, h: number): void {
    const { ctx } = this;
    const v = this.view();
    ctx.fillStyle = tc('stage-ruler');
    ctx.fillRect(0, 0, w, RULER);
    ctx.fillRect(0, 0, RULER, h);
    ctx.strokeStyle = tc('stage-ruler-line');
    ctx.fillStyle = tc('stage-ruler-text');
    ctx.font = '9px system-ui, sans-serif';
    const k = this.zoom;
    const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
    const step = steps.find((s) => s * k >= 50) ?? 1000;
    const inv = invert(v);
    const x0 = apply(inv, 0, 0).x;
    const x1 = apply(inv, w, 0).x;
    ctx.beginPath();
    for (let x = Math.floor(Math.min(x0, x1) / step) * step; x <= Math.max(x0, x1); x += step / 5) {
      const sx = apply(v, x, 0).x - apply(v, 0, 0).x + apply(v, 0, 0).x;
      const major = Math.abs(x / step - Math.round(x / step)) < 1e-6;
      ctx.moveTo(sx + 0.5, RULER);
      ctx.lineTo(sx + 0.5, major ? 4 : 13);
      if (major) ctx.fillText(String(Math.round(x)), sx + 2, 10);
    }
    const y0 = apply(inv, 0, 0).y;
    const y1 = apply(inv, 0, h).y;
    for (let y = Math.floor(Math.min(y0, y1) / step) * step; y <= Math.max(y0, y1); y += step / 5) {
      const sy = apply(v, 0, y).y;
      const major = Math.abs(y / step - Math.round(y / step)) < 1e-6;
      ctx.moveTo(RULER, sy + 0.5);
      ctx.lineTo(major ? 4 : 13, sy + 0.5);
      if (major) {
        ctx.save();
        ctx.translate(10, sy + 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(String(Math.round(y)), 0, 0);
        ctx.restore();
      }
    }
    ctx.stroke();
    if (this.cursor) {
      ctx.strokeStyle = '#ff7a59';
      ctx.beginPath();
      ctx.moveTo(this.cursor.x + 0.5, 0);
      ctx.lineTo(this.cursor.x + 0.5, RULER);
      ctx.moveTo(0, this.cursor.y + 0.5);
      ctx.lineTo(RULER, this.cursor.y + 0.5);
      ctx.stroke();
    }
    ctx.fillStyle = tc('stage-ruler-corner');
    ctx.fillRect(0, 0, RULER, RULER);
  }

  // --- Hit testing & snapping ------------------------------------------------------------

  hitTest(t: Point, layers?: Layer[]): Hit | null {
    const app = this.app;
    const tl = app.timeline;
    const list = layers ?? tl.layers;
    const tol = 4 * this.unitsPerPx();
    for (let i = list.length - 1; i >= 0; i--) {
      const layer = list[i];
      if (layer.type === 'folder' || layer.type === 'audio' || layer.type === 'camera') continue;
      if (layerLocked(tl, layer) || !layerVisible(tl, layer)) continue;
      const r = resolveLayer(layer, app.frame, tl);
      const q = apply(invert(layerMatrix(tl, layer, app.frame)), t.x, t.y);
      for (let k = r.elements.length - 1; k >= 0; k--) {
        const el = r.elements[k];
        if (el.kind === 'erase') continue;
        if (hitElement(el, q.x, q.y, tol, app.doc, r.elapsed)) return { layer, el };
      }
    }
    return null;
  }

  private snapTargets(exclude?: Set<string>): { xs: number[]; ys: number[] } {
    const app = this.app;
    const xs: number[] = [];
    const ys: number[] = [];
    const toT = invert(app.levelMatrix());
    if (app.snapToGuides && app.showGuides) {
      for (const gx of app.s.guides.x) xs.push(apply(toT, gx, 0).x);
      for (const gy of app.s.guides.y) ys.push(apply(toT, 0, gy).y);
    }
    if (app.snapToObjects) {
      const tl = app.timeline;
      for (const layer of tl.layers) {
        if (!layerVisible(tl, layer) || layer.type === 'folder' || layer.type === 'audio' || layer.type === 'camera') continue;
        const lm = layerMatrix(tl, layer, app.frame);
        for (const el of resolveLayer(layer, app.frame, tl).elements) {
          if (exclude?.has(el.id) || el.kind === 'erase') continue;
          const b = elementBounds(el, app.doc);
          if (!b) continue;
          const a = apply(lm, b.x, b.y);
          const c = apply(lm, b.x + b.w, b.y + b.h);
          xs.push(a.x, (a.x + c.x) / 2, c.x);
          ys.push(a.y, (a.y + c.y) / 2, c.y);
        }
      }
      if (app.s.levels.length === 1) {
        xs.push(0, app.doc.width / 2, app.doc.width);
        ys.push(0, app.doc.height / 2, app.doc.height);
      }
    }
    return { xs, ys };
  }

  snapPoint(t: Point, exclude?: Set<string>): Point {
    const app = this.app;
    const tol = 8 * this.unitsPerPx();
    let { x, y } = t;
    let bx = tol;
    let by = tol;
    if (app.snap) {
      const g = app.gridSize;
      const gx = Math.round(x / g) * g;
      const gy = Math.round(y / g) * g;
      if (Math.abs(gx - x) < bx) {
        bx = Math.abs(gx - x);
        x = gx;
      }
      if (Math.abs(gy - y) < by) {
        by = Math.abs(gy - y);
        y = gy;
      }
    }
    const { xs, ys } = this.snapTargets(exclude);
    for (const sx of xs) if (Math.abs(sx - t.x) < bx) {
      bx = Math.abs(sx - t.x);
      x = sx;
    }
    for (const sy of ys) if (Math.abs(sy - t.y) < by) {
      by = Math.abs(sy - t.y);
      y = sy;
    }
    return app.snapPixels ? this.toPixel({ x, y }) : { x, y };
  }

  /** Round a point (edit-level space) to whole stage pixels. */
  private toPixel(p: Point): Point {
    const lm = this.levelM();
    const s = apply(lm, p.x, p.y);
    return apply(invert(lm), Math.round(s.x), Math.round(s.y));
  }

  /** Offset that snaps a moving rectangle's edges/centre. */
  snapRect(r: Rect, exclude: Set<string>): Point {
    const app = this.app;
    const tol = 8 * this.unitsPerPx();
    const { xs, ys } = this.snapTargets(exclude);
    if (app.snap) {
      const g = app.gridSize;
      xs.push(Math.round(r.x / g) * g);
      ys.push(Math.round(r.y / g) * g);
    }
    let dx = 0;
    let dy = 0;
    let bx = tol;
    let by = tol;
    for (const px of [r.x, r.x + r.w / 2, r.x + r.w]) for (const sx of xs) if (Math.abs(sx - px) < bx) {
      bx = Math.abs(sx - px);
      dx = sx - px;
    }
    for (const py of [r.y, r.y + r.h / 2, r.y + r.h]) for (const sy of ys) if (Math.abs(sy - py) < by) {
      by = Math.abs(sy - py);
      dy = sy - py;
    }
    if (app.snapPixels) {
      // Keep the top-left corner on a whole pixel.
      const q = this.toPixel({ x: r.x + dx, y: r.y + dy });
      if (bx === tol) dx = q.x - r.x;
      if (by === tol) dy = q.y - r.y;
    }
    return { x: dx, y: dy };
  }

  readPixel(screen: Point): string | null {
    const dpr = window.devicePixelRatio || 1;
    const d = this.ctx.getImageData(Math.round(screen.x * dpr), Math.round(screen.y * dpr), 1, 1).data;
    return `#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  }

  // --- Text editing ------------------------------------------------------------------

  editText(layer: Layer, el: TextEl | null, at: Point): void {
    this.textEditor?.blur();
    const app = this.app;
    const o = app.opts;
    const lm = layerMatrix(app.timeline, layer, app.frame);
    const pos = el ? apply(lm, ...xy(apply(elementMatrix(el.tf), textMetrics(el).x, el.y))) : at;
    const screen = apply(mul(this.view(), this.levelM()), pos.x, pos.y);
    const k = 1 / this.unitsPerPx();
    const ta = document.createElement('textarea');
    ta.className = 'text-editor';
    ta.value = el?.text ?? '';
    const size = (el?.size ?? o.fontSize) * k;
    Object.assign(ta.style, {
      left: `${screen.x}px`,
      top: `${screen.y}px`,
      font: `${el?.italic ?? o.italic ? 'italic ' : ''}${el?.bold ?? o.bold ? 'bold ' : ''}${size}px ${JSON.stringify(el?.font ?? o.font)}, sans-serif`,
      color: el?.color ?? o.textColor,
      lineHeight: String(el?.lineHeight ?? 1.2),
      letterSpacing: `${(el?.tracking ?? o.tracking) * k}px`,
      textAlign: el?.align ?? o.align,
    });
    this.wrap.append(ta);
    this.textEditor = ta;
    const fit = () => {
      ta.style.width = '0px';
      ta.style.height = '0px';
      ta.style.width = `${Math.max(40, ta.scrollWidth + 8)}px`;
      ta.style.height = `${ta.scrollHeight + 2}px`;
    };
    fit();
    ta.addEventListener('input', fit);
    let cancelled = false;
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        cancelled = !el && !ta.value;
        ta.blur();
      }
    });
    ta.addEventListener('blur', () => {
      if (this.textEditor === ta) this.textEditor = null;
      ta.remove();
      if (cancelled) return;
      const text = ta.value.replace(/\s+$/, '');
      if (el) {
        app.edit('Edit Text', () => {
          const kf = app.editTarget(layer);
          const t = kf?.elements.find((e) => e.id === el.id);
          if (!kf || !t || t.kind !== 'text') return;
          if (!text) kf.elements = kf.elements.filter((e) => e.id !== el.id);
          else t.text = text;
        });
      } else if (text) {
        const id = uid('e');
        app.edit('Text', () => {
          const kf = app.editTarget(layer);
          if (!kf) return;
          const q = apply(invert(lm), at.x, at.y);
          kf.elements.push({ id, kind: 'text', x: q.x, y: q.y, text, font: o.font, size: o.fontSize, color: o.textColor, bold: o.bold, italic: o.italic, align: o.align, lineHeight: 1.2, ...(o.tracking ? { tracking: o.tracking } : {}), object: true });
        });
        app.selection = [{ layerId: layer.id, id }];
        app.emit('ui');
      }
    });
    requestAnimationFrame(() => ta.focus());
  }

  get editingText(): boolean {
    return !!this.textEditor;
  }

  // --- Input -----------------------------------------------------------------------

  private ptr(e: PointerEvent | MouseEvent): Ptr {
    const r = this.canvas.getBoundingClientRect();
    const screen = { x: e.clientX - r.left, y: e.clientY - r.top };
    const s = apply(invert(this.view()), screen.x, screen.y);
    const cam = this.cam();
    const sc = cam ? apply(invert(cam), s.x, s.y) : s;
    const t = apply(invert(this.app.levelMatrix()), sc.x, sc.y);
    return {
      s: sc,
      t,
      screen,
      pressure: 'pressure' in e ? e.pressure : 0.5,
      pointerType: 'pointerType' in e ? e.pointerType : 'mouse',
      shift: e.shiftKey,
      alt: e.altKey,
      ctrl: e.ctrlKey || e.metaKey,
      button: e.button,
      time: e.timeStamp,
    };
  }

  private bindPointer(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (this.textEditor) {
        this.textEditor.blur();
        if (this.app.tool === 'text') return;
      }
      const p = this.ptr(e);
      c.setPointerCapture(e.pointerId);
      // Rulers: drag out a guide.
      if (this.app.showRulers && (p.screen.y < RULER || p.screen.x < RULER)) {
        const axis = p.screen.y < RULER ? 'y' : 'x';
        this.app.s.guides[axis].push(axis === 'x' ? p.s.x : p.s.y);
        this.app.showGuides = true;
        this.guideDrag = { axis, index: this.app.s.guides[axis].length - 1 };
        return;
      }
      // Grab an existing guide with the selection tool.
      if (this.app.showGuides && (this.app.tool === 'select' || this.app.tool === 'transform')) {
        const g = this.guideAt(p);
        if (g && !this.hitTest(p.t)) {
          this.guideDrag = g;
          return;
        }
      }
      const temp = this.spaceDown || e.button === 1 ? this.tools.hand : this.tool;
      if (e.button === 2) return;
      this.down = { tool: temp, pointerId: e.pointerId };
      temp.down?.(p);
      this.invalidate();
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.ptr(e);
      this.cursor = p.screen;
      this.cursorStage = p.t;
      if (this.guideDrag) {
        const g = this.guideDrag;
        this.app.s.guides[g.axis][g.index] = g.axis === 'x' ? Math.round(p.s.x) : Math.round(p.s.y);
        this.invalidate();
        return;
      }
      if (this.down) {
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        if (events.length > 1) for (const ce of events) this.down.tool.drag?.(this.ptr(ce));
        else this.down.tool.drag?.(p);
      } else this.tool.hover?.(p);
      if (this.app.showRulers || this.app.tool === 'eraser' || this.app.tool === 'pen') this.invalidate();
      this.onPointer(p);
    });
    const end = (e: PointerEvent) => {
      if (this.guideDrag) {
        const g = this.guideDrag;
        const p = this.ptr(e);
        // Dropped back on the ruler: remove it.
        if (p.screen.x < RULER || p.screen.y < RULER) this.app.s.guides[g.axis].splice(g.index, 1);
        this.guideDrag = null;
        this.invalidate();
        return;
      }
      if (!this.down) return;
      const tool = this.down.tool;
      this.down = null;
      tool.up?.(this.ptr(e));
      this.invalidate();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', () => {
      this.cursor = null;
      this.invalidate();
    });
    c.addEventListener('dblclick', (e) => this.tool.dbl?.(this.ptr(e)));
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.onContext(this.ptr(e), e);
    });
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const p = this.ptr(e);
        if (this.app.tool === 'camera' && !e.ctrlKey) {
          zoomCamera(this.app, e.deltaY < 0 ? 1.1 : 1 / 1.1);
          return;
        }
        if (e.ctrlKey || e.metaKey) this.zoomAt(p.screen, Math.exp(-e.deltaY * 0.0025));
        else if (e.altKey) this.rotateView(e.deltaY * 0.05);
        else this.panBy(-(e.shiftKey ? e.deltaY : e.deltaX), -(e.shiftKey ? 0 : e.deltaY));
      },
      { passive: false },
    );
  }

  /** Hook for the Info panel. */
  onPointer: (p: Ptr) => void = () => {};
  /** Hook for the stage context menu. */
  onContext: (p: Ptr, e: MouseEvent) => void = () => {};

  private guideAt(p: Ptr): { axis: 'x' | 'y'; index: number } | null {
    const g = this.app.s.guides;
    const tol = 4 / this.zoom;
    const ix = g.x.findIndex((x) => Math.abs(x - p.s.x) < tol);
    if (ix >= 0) return { axis: 'x', index: ix };
    const iy = g.y.findIndex((y) => Math.abs(y - p.s.y) < tol);
    if (iy >= 0) return { axis: 'y', index: iy };
    return null;
  }

  private bindDrop(): void {
    this.wrap.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('application/x-celloop-item') || e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    });
    this.wrap.addEventListener('drop', (e) => {
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /^(image|audio)\//.test(f.type) || /\.svg$/i.test(f.name));
      if (files.length) {
        // Images, SVGs and sounds dragged in from the desktop.
        e.preventDefault();
        void import('./panels2').then((m) => m.importFiles(this.app, files, true)).catch((err) => this.app.notify(`Import failed: ${err instanceof Error ? err.message : err}`));
        return;
      }
      const id = e.dataTransfer?.getData('application/x-celloop-item');
      if (!id) return;
      e.preventDefault();
      const p = this.ptr(e);
      this.app.placeItem(id, p.t);
    });
  }

  /** The instance whose symbol is being edited in place (for the dimmed context). */
  get editingSymbolName(): string | null {
    const lv = this.app.level;
    return lv.kind === 'symbol' ? (findSymbol(this.app.doc, lv.id)?.name ?? null) : null;
  }
}

function xy(p: Point): [number, number] {
  return [p.x, p.y];
}

export function isTyping(e: Event): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  if (tag === 'TEXTAREA' || t.isContentEditable) return true;
  if (tag === 'INPUT') {
    const type = (t as HTMLInputElement).type;
    return !['checkbox', 'radio', 'range', 'color', 'button'].includes(type);
  }
  return tag === 'SELECT';
}
