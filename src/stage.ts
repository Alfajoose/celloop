import type { App } from './app';
import {
  apply,
  boundsOf,
  invert,
  mul,
  rectCorners,
  scale,
  shapeBounds,
  transformMatrix,
  translate,
  translateShape,
  type Mat,
  type Point,
} from './geometry';
import { resolve, uid, type Keyframe, type Shape, type Style, type Transform } from './model';
import { drawFrame, drawOnion, drawShape, hitTest } from './render';

type Drag =
  | { kind: 'draw'; inv: Mat; origin: Point }
  | { kind: 'move'; shape: Shape; inv: Mat; last: Point }
  | { kind: 'translate' | 'rotate' | 'scale'; t: Transform; start: Point; orig: Transform }
  | { kind: 'erase'; kf: Keyframe; inv: Mat; tolerance: number }
  | { kind: 'pan'; startX: number; startY: number; ox: number; oy: number };

const SELECT_COLOR = '#2d8ceb';
const PASTEBOARD = '#2a2a2a';
const ZOOM_MIN = 0.05;
const ZOOM_MAX = 16;

/** The drawing surface: a pasteboard with the stage on it. Renders frames and runs tools. */
export class Stage {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scratch = document.createElement('canvas');
  private dpr = 1;
  private cssW = 1;
  private cssH = 1;
  /** Current zoom factor and pan offset (CSS px of the stage's top-left corner). */
  private z = 1;
  private ox = 0;
  private oy = 0;
  private draft: Shape | null = null;
  private draftMatrix: Mat = [1, 0, 0, 1, 0, 0];
  private draftTarget: Keyframe | null = null;
  private drag: Drag | null = null;
  private spaceHeld = false;
  private renderQueued = false;
  private laidOutFor = '';

  /** Called whenever the effective zoom changes (for the zoom box). */
  onZoom: (zoom: number) => void = () => {};

  constructor(
    private readonly app: App,
    private readonly canvas: HTMLCanvasElement,
    private readonly wrap: HTMLElement,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not supported');
    this.ctx = ctx;

    new ResizeObserver(() => this.layout()).observe(wrap);
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('pointercancel', (e) => this.onUp(e));
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !(e.target as HTMLElement).closest('input, select, textarea')) {
        if (!this.spaceHeld) {
          this.spaceHeld = true;
          this.wrap.classList.add('panning');
        }
        e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceHeld = false;
        this.wrap.classList.remove('panning');
      }
    });
    app.on((kind) => {
      if (kind === 'doc') this.layoutIfResized();
      if (kind === 'ui' && app.zoom === 'fit') this.fit();
      this.requestRender();
    });
    this.layout();
  }

  // --- View ------------------------------------------------------------------

  private layoutIfResized(): void {
    if (this.laidOutFor !== `${this.app.doc.width}x${this.app.doc.height}`) {
      this.laidOutFor = `${this.app.doc.width}x${this.app.doc.height}`;
      this.fit();
    }
  }

  layout(): void {
    this.dpr = window.devicePixelRatio || 1;
    this.cssW = Math.max(1, this.wrap.clientWidth);
    this.cssH = Math.max(1, this.wrap.clientHeight);
    this.canvas.style.width = `${this.cssW}px`;
    this.canvas.style.height = `${this.cssH}px`;
    this.canvas.width = this.scratch.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = this.scratch.height = Math.round(this.cssH * this.dpr);
    this.laidOutFor = `${this.app.doc.width}x${this.app.doc.height}`;
    if (this.app.zoom === 'fit') this.fit();
    else this.setZoom(this.app.zoom);
  }

  /** Fit the whole stage in the window. */
  fit(): void {
    const { width, height } = this.app.doc;
    const pad = 60;
    this.z = Math.max(ZOOM_MIN, Math.min((this.cssW - pad) / width, (this.cssH - pad) / height));
    this.ox = (this.cssW - width * this.z) / 2;
    this.oy = (this.cssH - height * this.z) / 2;
    this.onZoom(this.z);
    this.requestRender();
  }

  /** Zoom to `z`, keeping the point under (cx, cy) — default: window centre — fixed. */
  setZoom(z: number, cx = this.cssW / 2, cy = this.cssH / 2): void {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
    const sx = (cx - this.ox) / this.z;
    const sy = (cy - this.oy) / this.z;
    this.z = next;
    this.ox = cx - sx * next;
    this.oy = cy - sy * next;
    this.app.zoom = next;
    this.onZoom(next);
    this.requestRender();
  }

  zoomBy(factor: number, cx?: number, cy?: number): void {
    this.setZoom(this.z * factor, cx, cy);
  }

  /** Stage units -> CSS px. */
  private get view(): Mat {
    return mul(translate(this.ox, this.oy), scale(this.z));
  }

  /** Stage units -> device px. */
  private get base(): Mat {
    return mul(scale(this.dpr), this.view);
  }

  requestRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  private render(): void {
    const { ctx, app } = this;
    const { doc } = app;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = PASTEBOARD;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(...this.base);

    // Stage
    ctx.save();
    ctx.shadowColor = '#0008';
    ctx.shadowBlur = 12;
    ctx.fillStyle = doc.background;
    ctx.fillRect(0, 0, doc.width, doc.height);
    ctx.restore();

    if (app.onion && !app.playing) drawOnion(ctx, this.scratch, doc, app.frame, this.base);
    drawFrame(ctx, doc, app.frame, false);

    if (this.draft) {
      ctx.save();
      ctx.transform(...this.draftMatrix);
      drawShape(ctx, this.draft);
      ctx.restore();
    }

    // While playing, show only what will be exported: dim the pasteboard.
    if (app.playing) {
      ctx.save();
      ctx.fillStyle = PASTEBOARD;
      ctx.beginPath();
      ctx.rect(-1e5, -1e5, 2e5, 2e5);
      ctx.rect(0, 0, doc.width, doc.height);
      ctx.fill('evenodd');
      ctx.restore();
    } else {
      this.drawOverlay();
    }
  }

  private outline(points: Point[], color: string, dashed: boolean): void {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.lineWidth = 1.5 / this.z;
    ctx.strokeStyle = color;
    if (dashed) ctx.setLineDash([5 / this.z, 4 / this.z]);
    ctx.stroke();
    ctx.restore();
  }

  private drawOverlay(): void {
    const { app, ctx } = this;
    const layer = app.layer;
    if (!layer.visible) return;
    const r = resolve(layer, app.frame);
    const m = transformMatrix(r.transform);

    if (app.tool === 'select' && app.selection) {
      const s = r.shapes.find((x) => x.id === app.selection);
      if (s) this.outline(rectCorners(shapeBounds(s), m), SELECT_COLOR, true);
    }
    if (app.tool === 'transform') {
      const b = boundsOf(r.shapes);
      if (!b) return;
      const corners = rectCorners(b, m);
      this.outline(corners, SELECT_COLOR, false);
      const k = 4 / this.z;
      ctx.save();
      ctx.lineWidth = 1 / this.z;
      ctx.strokeStyle = SELECT_COLOR;
      ctx.fillStyle = '#fff';
      for (const c of corners) {
        ctx.fillRect(c.x - k, c.y - k, k * 2, k * 2);
        ctx.strokeRect(c.x - k, c.y - k, k * 2, k * 2);
      }
      const t = r.transform;
      const hasPivot = t.px !== 0 || t.py !== 0;
      const pivot = hasPivot ? { x: t.px + t.x, y: t.py + t.y } : apply(m, b.x + b.w / 2, b.y + b.h / 2);
      ctx.beginPath();
      ctx.arc(pivot.x, pivot.y, k * 1.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  // --- Pointer handling ------------------------------------------------------

  private toCss(e: PointerEvent | WheelEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private toStage(e: PointerEvent): Point {
    const c = this.toCss(e);
    return apply(invert(this.view), c.x, c.y);
  }

  private style(withFill: boolean): Style {
    const { app } = this;
    return { stroke: app.strokeColor, strokeWidth: app.strokeWidth, fill: withFill && app.fillOn ? app.fillColor : null };
  }

  /** Hit-test the active layer as it appears now. */
  private hitActive(p: Point, slop = 5): Shape | null {
    const layer = this.app.layer;
    if (!layer.visible) return null;
    const r = resolve(layer, this.app.frame);
    const local = apply(invert(transformMatrix(r.transform)), p.x, p.y);
    return hitTest(r.shapes, local.x, local.y, slop / (this.z * r.transform.scale));
  }

  /** Hit-test every visible layer, top-most first. */
  private hitAny(p: Point): Shape | null {
    const layers = this.app.doc.layers;
    for (let i = layers.length - 1; i >= 0; i--) {
      if (!layers[i].visible) continue;
      const r = resolve(layers[i], this.app.frame);
      const local = apply(invert(transformMatrix(r.transform)), p.x, p.y);
      const hit = hitTest(r.shapes, local.x, local.y, 4 / (this.z * r.transform.scale));
      if (hit) return hit;
    }
    return null;
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const c = this.toCss(e);
    if (e.ctrlKey || e.metaKey) {
      this.zoomBy(Math.exp(-e.deltaY * 0.0015), c.x, c.y);
    } else {
      this.ox -= e.shiftKey ? e.deltaY : e.deltaX;
      this.oy -= e.shiftKey ? 0 : e.deltaY;
      if (this.app.zoom === 'fit') this.app.zoom = this.z;
      this.requestRender();
    }
  }

  private onDown(e: PointerEvent): void {
    const { app } = this;
    if (e.button === 1 || (e.button === 0 && (this.spaceHeld || app.tool === 'hand'))) {
      this.canvas.setPointerCapture(e.pointerId);
      this.drag = { kind: 'pan', startX: e.clientX, startY: e.clientY, ox: this.ox, oy: this.oy };
      this.wrap.classList.add('grabbing');
      return;
    }
    if (e.button !== 0) return;
    app.stop();
    const p = this.toStage(e);
    this.canvas.setPointerCapture(e.pointerId);

    switch (app.tool) {
      case 'zoom': {
        const c = this.toCss(e);
        this.zoomBy(e.altKey ? 0.5 : 2, c.x, c.y);
        return;
      }
      case 'eyedropper': {
        const hit = this.hitAny(p);
        if (!hit) return;
        app.strokeColor = hit.style.stroke;
        app.strokeWidth = Math.round(hit.style.strokeWidth);
        if (hit.style.fill) {
          app.fillColor = hit.style.fill;
          app.fillOn = true;
        }
        app.emit('ui');
        return;
      }
      case 'select': {
        const hit = this.hitActive(p);
        app.selection = hit?.id ?? null;
        app.emit('ui');
        if (!hit) return;
        app.beginGesture();
        const kf = app.editTarget();
        const shape = kf?.shapes.find((s) => s.id === hit.id);
        if (!kf || !shape) return app.endGesture();
        const inv = invert(transformMatrix(kf.transform));
        this.drag = { kind: 'move', shape, inv, last: apply(inv, p.x, p.y) };
        return;
      }
      case 'transform': {
        app.beginGesture();
        const kf = app.editTarget();
        if (!kf) return app.endGesture();
        app.ensurePivot(kf);
        const kind = e.shiftKey ? 'rotate' : e.altKey ? 'scale' : 'translate';
        this.drag = { kind, t: kf.transform, start: p, orig: { ...kf.transform } };
        return;
      }
      case 'fill': {
        const hit = this.hitActive(p);
        if (!hit) return;
        app.edit(() => {
          const shape = app.editTarget()?.shapes.find((s) => s.id === hit.id);
          if (shape && shape.kind !== 'line') shape.style.fill = app.fillColor;
        });
        return;
      }
      case 'eraser': {
        app.beginGesture();
        const kf = app.editTarget();
        if (!kf) return app.endGesture();
        const inv = invert(transformMatrix(kf.transform));
        this.drag = { kind: 'erase', kf, inv, tolerance: Math.max(4, app.strokeWidth) / this.z };
        this.erase(p);
        return;
      }
      case 'brush':
      case 'line':
      case 'rect':
      case 'ellipse': {
        app.beginGesture();
        const kf = app.editTarget();
        if (!kf) return app.endGesture();
        const m = transformMatrix(kf.transform);
        const inv = invert(m);
        const o = apply(inv, p.x, p.y);
        this.draftMatrix = m;
        this.draftTarget = kf;
        this.draft =
          app.tool === 'brush'
            ? { id: uid('s'), kind: 'path', pts: [o.x, o.y], closed: false, style: this.style(false) }
            : { id: uid('s'), kind: app.tool, x: o.x, y: o.y, w: 0, h: 0, style: this.style(app.tool !== 'line') };
        this.drag = { kind: 'draw', inv, origin: o };
        this.requestRender();
      }
    }
  }

  private onMove(e: PointerEvent): void {
    const drag = this.drag;
    if (!drag) return;
    if (drag.kind === 'pan') {
      this.ox = drag.ox + e.clientX - drag.startX;
      this.oy = drag.oy + e.clientY - drag.startY;
      if (this.app.zoom === 'fit') this.app.zoom = this.z;
      this.requestRender();
      return;
    }
    const p = this.toStage(e);
    switch (drag.kind) {
      case 'draw': {
        const d = this.draft;
        if (!d) return;
        const l = apply(drag.inv, p.x, p.y);
        if (d.kind === 'path') {
          const n = d.pts.length;
          const dist = Math.hypot(l.x - d.pts[n - 2], l.y - d.pts[n - 1]);
          if (dist * this.z >= 2) d.pts.push(l.x, l.y);
        } else {
          let w = l.x - drag.origin.x;
          let h = l.y - drag.origin.y;
          if (e.shiftKey) {
            if (d.kind === 'line') {
              // Snap to 45° steps.
              const a = Math.round(Math.atan2(h, w) / (Math.PI / 4)) * (Math.PI / 4);
              const len = Math.hypot(w, h);
              w = Math.cos(a) * len;
              h = Math.sin(a) * len;
            } else {
              const k = Math.max(Math.abs(w), Math.abs(h));
              w = Math.sign(w || 1) * k;
              h = Math.sign(h || 1) * k;
            }
          }
          d.w = w;
          d.h = h;
        }
        break;
      }
      case 'move': {
        const l = apply(drag.inv, p.x, p.y);
        translateShape(drag.shape, l.x - drag.last.x, l.y - drag.last.y);
        drag.last = l;
        this.app.emit('doc');
        break;
      }
      case 'translate': {
        drag.t.x = drag.orig.x + p.x - drag.start.x;
        drag.t.y = drag.orig.y + p.y - drag.start.y;
        this.app.emit('doc');
        break;
      }
      case 'rotate':
      case 'scale': {
        const cx = drag.orig.px + drag.orig.x;
        const cy = drag.orig.py + drag.orig.y;
        if (drag.kind === 'rotate') {
          const a0 = Math.atan2(drag.start.y - cy, drag.start.x - cx);
          const a1 = Math.atan2(p.y - cy, p.x - cx);
          let deg = drag.orig.rotation + ((a1 - a0) * 180) / Math.PI;
          if (e.ctrlKey || e.metaKey) deg = Math.round(deg / 15) * 15;
          drag.t.rotation = Math.round(deg * 10) / 10;
        } else {
          const d0 = Math.hypot(drag.start.x - cx, drag.start.y - cy) || 1;
          const d1 = Math.hypot(p.x - cx, p.y - cy);
          drag.t.scale = Math.max(0.01, Math.round(drag.orig.scale * (d1 / d0) * 100) / 100);
        }
        this.app.emit('doc');
        break;
      }
      case 'erase':
        this.erase(p);
        break;
    }
    this.requestRender();
  }

  private erase(p: Point): void {
    const drag = this.drag;
    if (drag?.kind !== 'erase') return;
    const l = apply(drag.inv, p.x, p.y);
    const hit = hitTest(drag.kf.shapes, l.x, l.y, drag.tolerance);
    if (hit) {
      drag.kf.shapes = drag.kf.shapes.filter((s) => s !== hit);
      this.app.emit('doc');
    }
  }

  private onUp(e: PointerEvent): void {
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.kind === 'pan') {
      this.wrap.classList.remove('grabbing');
      return;
    }
    if (drag.kind === 'draw') {
      const d = this.draft;
      const kf = this.draftTarget;
      this.draft = null;
      this.draftTarget = null;
      const tiny = d && d.kind !== 'path' && Math.abs(d.w) < 1 && Math.abs(d.h) < 1;
      if (d && kf && !tiny) kf.shapes.push(d);
    }
    this.app.endGesture();
    this.requestRender();
  }
}
