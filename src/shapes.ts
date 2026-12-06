// Shape geometry: outlines as point lists (shape tweens, hit areas, bucket
// fills, lasso) and construction into canvas paths (rendering).

import { cubicPoint, type Point, type Rect } from './geometry';
import type { BezierEl, BezierNode, ShapeEl, StarEl, OvalEl, RectEl } from './model';

const TAU = Math.PI * 2;

export function normRect(x: number, y: number, w: number, h: number): Rect {
  return { x: Math.min(x, x + w), y: Math.min(y, y + h), w: Math.abs(w), h: Math.abs(h) };
}

function starPoints(s: StarEl): Point[] {
  const r = normRect(s.x, s.y, s.w, s.h);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const rx = r.w / 2;
  const ry = r.h / 2;
  const n = Math.max(3, Math.round(s.sides));
  const out: Point[] = [];
  const steps = s.star ? n * 2 : n;
  for (let i = 0; i < steps; i++) {
    const a = -Math.PI / 2 + (i / steps) * TAU;
    const k = s.star && i % 2 === 1 ? s.depth : 1;
    out.push({ x: cx + Math.cos(a) * rx * k, y: cy + Math.sin(a) * ry * k });
  }
  return out;
}

function ovalPoints(o: OvalEl, segments = 72): Point[] {
  const r = normRect(o.x, o.y, o.w, o.h);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const full = o.end - o.start >= 360 || (o.start === 0 && o.end === 360);
  const a0 = (o.start * Math.PI) / 180;
  const a1 = full ? a0 + TAU : (o.end * Math.PI) / 180 + (o.end <= o.start ? TAU : 0);
  const out: Point[] = [];
  for (let i = 0; i <= segments; i++) {
    if (full && i === segments) break;
    const a = a0 + ((a1 - a0) * i) / segments;
    out.push({ x: cx + (Math.cos(a) * r.w) / 2, y: cy + (Math.sin(a) * r.h) / 2 });
  }
  if (o.inner > 0 || !full) {
    const inner: Point[] = [];
    for (let i = segments; i >= 0; i--) {
      const a = a0 + ((a1 - a0) * i) / segments;
      inner.push({ x: cx + (Math.cos(a) * r.w * o.inner) / 2, y: cy + (Math.sin(a) * r.h * o.inner) / 2 });
    }
    if (o.inner > 0) out.push(...inner);
    else out.push({ x: cx, y: cy });
  }
  return out;
}

function roundRectPoints(rr: RectEl): Point[] {
  const r = normRect(rr.x, rr.y, rr.w, rr.h);
  const rad = Math.min(rr.radius, r.w / 2, r.h / 2);
  if (rad <= 0) return [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h },
    { x: r.x, y: r.y + r.h },
  ];
  const out: Point[] = [];
  const corners = [
    [r.x + r.w - rad, r.y + rad, -Math.PI / 2],
    [r.x + r.w - rad, r.y + r.h - rad, 0],
    [r.x + rad, r.y + r.h - rad, Math.PI / 2],
    [r.x + rad, r.y + rad, Math.PI],
  ];
  for (const [cx, cy, a0] of corners) for (let i = 0; i <= 8; i++) {
    const a = a0 + (i / 8) * (Math.PI / 2);
    out.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad });
  }
  return out;
}

export function bezierPoints(b: BezierEl, perSegment = 16): Point[] {
  const out: Point[] = [];
  const n = b.nodes.length;
  if (n === 0) return out;
  out.push({ x: b.nodes[0].x, y: b.nodes[0].y });
  const segs = b.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = b.nodes[i];
    const c = b.nodes[(i + 1) % n];
    for (let k = 1; k <= perSegment; k++) {
      out.push(cubicPoint({ x: a.x, y: a.y }, { x: a.ox, y: a.oy }, { x: c.ix, y: c.iy }, { x: c.x, y: c.y }, k / perSegment));
    }
  }
  if (b.closed) out.pop();
  return out;
}

/** Outline of a shape in its local space. */
export function shapeOutline(s: ShapeEl): { pts: Point[]; closed: boolean } {
  switch (s.kind) {
    case 'path': {
      const pts: Point[] = [];
      for (let i = 0; i < s.pts.length; i += 2) pts.push({ x: s.pts[i], y: s.pts[i + 1] });
      return { pts, closed: s.closed };
    }
    case 'bezier':
      return { pts: bezierPoints(s), closed: s.closed };
    case 'rect':
      return { pts: roundRectPoints(s), closed: true };
    case 'oval':
      return { pts: ovalPoints(s), closed: true };
    case 'star':
      return { pts: starPoints(s), closed: true };
    case 'line':
      return { pts: [{ x: s.x, y: s.y }, { x: s.x + s.w, y: s.y + s.h }], closed: false };
  }
}

/** Minimal path sink so geometry can be built into Path2D or a CanvasRenderingContext2D. */
export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  closePath(): void;
}

function nodesTo(p: PathSink, nodes: BezierNode[], closed: boolean): void {
  const n = nodes.length;
  if (!n) return;
  p.moveTo(nodes[0].x, nodes[0].y);
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = nodes[i];
    const c = nodes[(i + 1) % n];
    p.bezierCurveTo(a.ox, a.oy, c.ix, c.iy, c.x, c.y);
  }
  if (closed) p.closePath();
}

/** Every outline point of a shape, including extra contours (for bounds). */
export function outlinePoints(s: ShapeEl): Point[] {
  const pts = [...shapeOutline(s).pts];
  if (s.kind === 'bezier' && s.contours) for (const c of s.contours) pts.push(...bezierPoints({ ...s, nodes: c, closed: true, contours: undefined }));
  return pts;
}

/** A path sink that writes SVG path data, optionally through a matrix. */
export class PathData implements PathSink {
  d: string[] = [];
  constructor(
    private readonly m: [number, number, number, number, number, number] | null = null,
    private readonly digits = 3,
  ) {}
  private pt(x: number, y: number): string {
    const m = this.m;
    const X = m ? m[0] * x + m[2] * y + m[4] : x;
    const Y = m ? m[1] * x + m[3] * y + m[5] : y;
    const k = 10 ** this.digits;
    return `${Math.round(X * k) / k} ${Math.round(Y * k) / k}`;
  }
  moveTo(x: number, y: number): void {
    this.d.push(`M${this.pt(x, y)}`);
  }
  lineTo(x: number, y: number): void {
    this.d.push(`L${this.pt(x, y)}`);
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
    this.d.push(`Q${this.pt(cx, cy)} ${this.pt(x, y)}`);
  }
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
    this.d.push(`C${this.pt(c1x, c1y)} ${this.pt(c2x, c2y)} ${this.pt(x, y)}`);
  }
  closePath(): void {
    this.d.push('Z');
  }
  toString(): string {
    return this.d.join('');
  }
}

function polyTo(p: PathSink, pts: Point[], closed: boolean): void {
  pts.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y)));
  if (closed) p.closePath();
}

/** Smooth curve through flat points using midpoint quadratics. */
export function smoothTo(p: PathSink, pts: number[], closed: boolean): void {
  const n = pts.length / 2;
  if (n === 0) return;
  p.moveTo(pts[0], pts[1]);
  if (n === 1) {
    p.lineTo(pts[0] + 0.01, pts[1]);
    return;
  }
  for (let i = 1; i < n - 1; i++) {
    const x = pts[i * 2];
    const y = pts[i * 2 + 1];
    p.quadraticCurveTo(x, y, (x + pts[i * 2 + 2]) / 2, (y + pts[i * 2 + 3]) / 2);
  }
  p.lineTo(pts[(n - 1) * 2], pts[(n - 1) * 2 + 1]);
  if (closed) p.closePath();
}

/**
 * Outline polygon of a variable-width stroke (pressure brushes): left edge
 * forward, round cap, right edge back.
 */
export function variableWidthOutline(pts: number[], widths: number[]): Point[] {
  const n = pts.length / 2;
  const left: Point[] = [];
  const right: Point[] = [];
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2];
    const y = pts[i * 2 + 1];
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(n - 1, i + 1);
    let dx = pts[i1 * 2] - pts[i0 * 2];
    let dy = pts[i1 * 2 + 1] - pts[i0 * 2 + 1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const w = Math.max(0.3, (widths[i] ?? widths[widths.length - 1] ?? 1) / 2);
    left.push({ x: x - dy * w, y: y + dx * w });
    right.push({ x: x + dy * w, y: y - dx * w });
  }
  const cap = (c: Point, from: Point, to: Point): Point[] => {
    const r = Math.hypot(from.x - c.x, from.y - c.y);
    const a0 = Math.atan2(from.y - c.y, from.x - c.x);
    let a1 = Math.atan2(to.y - c.y, to.x - c.x);
    if (a1 > a0) a1 -= TAU;
    const out: Point[] = [];
    for (let k = 1; k < 8; k++) {
      const a = a0 + ((a1 - a0) * k) / 8;
      out.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
    }
    return out;
  };
  const end = { x: pts[(n - 1) * 2], y: pts[(n - 1) * 2 + 1] };
  const start = { x: pts[0], y: pts[1] };
  return [
    ...left,
    ...cap(end, left[n - 1], right[n - 1]),
    ...right.reverse(),
    ...cap(start, right[right.length - 1], left[0]),
  ];
}

/** Build the geometry of a shape. Variable-width paths become a filled outline. */
export function buildShape(p: PathSink, s: ShapeEl): void {
  switch (s.kind) {
    case 'path':
      if (s.widths && s.widths.length && s.pts.length >= 4) polyTo(p, variableWidthOutline(s.pts, s.widths), true);
      else smoothTo(p, s.pts, s.closed);
      break;
    case 'bezier': {
      nodesTo(p, s.nodes, s.closed);
      for (const c of s.contours ?? []) nodesTo(p, c, true);
      break;
    }
    case 'line':
      p.moveTo(s.x, s.y);
      p.lineTo(s.x + s.w, s.y + s.h);
      break;
    default:
      polyTo(p, shapeOutline(s).pts, true);
  }
}

/** True when the shape is drawn as a filled area only (no separate stroke). */
export const isFilledStroke = (s: ShapeEl): boolean => s.kind === 'path' && !!s.widths && s.widths.length > 0 && s.pts.length >= 4;
