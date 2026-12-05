import { resolve, type Doc, type Layer, type Shape } from './model';
import { transformMatrix, type Mat } from './geometry';

export function shapePath(s: Shape): Path2D {
  const p = new Path2D();
  switch (s.kind) {
    case 'path': {
      const pts = s.pts;
      const n = pts.length / 2;
      if (n === 0) break;
      if (n === 1) {
        // A single click: a dot. A tiny segment lets round caps draw it.
        p.moveTo(pts[0], pts[1]);
        p.lineTo(pts[0] + 0.01, pts[1]);
        break;
      }
      p.moveTo(pts[0], pts[1]);
      // Smooth curve through the midpoints of the captured points.
      for (let i = 1; i < n - 1; i++) {
        const x = pts[i * 2];
        const y = pts[i * 2 + 1];
        const mx = (x + pts[i * 2 + 2]) / 2;
        const my = (y + pts[i * 2 + 3]) / 2;
        p.quadraticCurveTo(x, y, mx, my);
      }
      p.lineTo(pts[(n - 1) * 2], pts[(n - 1) * 2 + 1]);
      if (s.closed) p.closePath();
      break;
    }
    case 'line':
      p.moveTo(s.x, s.y);
      p.lineTo(s.x + s.w, s.y + s.h);
      break;
    case 'rect':
      p.rect(Math.min(s.x, s.x + s.w), Math.min(s.y, s.y + s.h), Math.abs(s.w), Math.abs(s.h));
      break;
    case 'ellipse':
      p.ellipse(s.x + s.w / 2, s.y + s.h / 2, Math.abs(s.w) / 2, Math.abs(s.h) / 2, 0, 0, Math.PI * 2);
      break;
  }
  return p;
}

export function drawShape(ctx: CanvasRenderingContext2D, s: Shape): void {
  const path = shapePath(s);
  if (s.style.fill && s.kind !== 'line') {
    ctx.fillStyle = s.style.fill;
    ctx.fill(path);
  }
  if (s.style.strokeWidth > 0) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = s.style.strokeWidth;
    ctx.strokeStyle = s.style.stroke;
    ctx.stroke(path);
  }
}

export function drawLayer(ctx: CanvasRenderingContext2D, layer: Layer, frame: number): void {
  if (!layer.visible) return;
  const r = resolve(layer, frame);
  if (r.shapes.length === 0 || r.transform.alpha <= 0) return;
  ctx.save();
  ctx.transform(...transformMatrix(r.transform));
  ctx.globalAlpha *= r.transform.alpha;
  for (const s of r.shapes) drawShape(ctx, s);
  ctx.restore();
}

/** Draw a full frame. The context's current transform maps stage units to pixels. */
export function drawFrame(
  ctx: CanvasRenderingContext2D,
  doc: Doc,
  frame: number,
  background = true,
): void {
  if (background) {
    ctx.fillStyle = doc.background;
    ctx.fillRect(0, 0, doc.width, doc.height);
  }
  for (const layer of doc.layers) drawLayer(ctx, layer, frame);
}

const ONION = [
  { offset: -2, tint: '#e5484d', alpha: 0.16 },
  { offset: -1, tint: '#e5484d', alpha: 0.32 },
  { offset: 1, tint: '#30a46c', alpha: 0.32 },
  { offset: 2, tint: '#30a46c', alpha: 0.16 },
];

/**
 * Draw tinted ghosts of neighbouring frames (red = before, green = after).
 * `scratch` must have the same pixel size as the target canvas.
 */
export function drawOnion(
  ctx: CanvasRenderingContext2D,
  scratch: HTMLCanvasElement,
  doc: Doc,
  frame: number,
  base: Mat,
): void {
  const sctx = scratch.getContext('2d');
  if (!sctx) return;
  for (const o of ONION) {
    const f = frame + o.offset;
    if (f < 0 || f >= doc.frameCount) continue;
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalCompositeOperation = 'source-over';
    sctx.clearRect(0, 0, scratch.width, scratch.height);
    sctx.setTransform(...base);
    drawFrame(sctx, doc, f, false);
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalCompositeOperation = 'source-atop';
    sctx.fillStyle = o.tint;
    sctx.globalAlpha = 0.6;
    sctx.fillRect(0, 0, scratch.width, scratch.height);
    sctx.globalAlpha = 1;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = o.alpha;
    ctx.drawImage(scratch, 0, 0);
    ctx.restore();
  }
}

let hitCtx: CanvasRenderingContext2D | null = null;

/** Topmost shape under (x, y) in shape-local space, or null. */
export function hitTest(shapes: Shape[], x: number, y: number, tolerance: number): Shape | null {
  hitCtx ??= document.createElement('canvas').getContext('2d');
  const ctx = hitCtx;
  if (!ctx) return null;
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    const path = shapePath(s);
    const solid = (s.style.fill && s.kind !== 'line') || s.kind === 'rect' || s.kind === 'ellipse';
    if (solid && ctx.isPointInPath(path, x, y)) return s;
    ctx.lineWidth = s.style.strokeWidth + tolerance * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (ctx.isPointInStroke(path, x, y)) return s;
  }
  return null;
}
