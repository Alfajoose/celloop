import type { Shape, Transform } from './model';

/** 2D affine matrix in canvas order: [a, b, c, d, e, f]. */
export type Mat = [number, number, number, number, number, number];

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const IDENT: Mat = [1, 0, 0, 1, 0, 0];

export function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
export const scale = (k: number): Mat => [k, 0, 0, k, 0, 0];
export function rotate(deg: number): Mat {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, s, -s, c, 0, 0];
}

export function invert(m: Mat): Mat {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c || 1e-9;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export const apply = (m: Mat, x: number, y: number): Point => ({
  x: m[0] * x + m[2] * y + m[4],
  y: m[1] * x + m[3] * y + m[5],
});

/** Keyframe-local space -> stage space. */
export function transformMatrix(t: Transform): Mat {
  return mul(mul(mul(translate(t.px + t.x, t.py + t.y), rotate(t.rotation)), scale(t.scale)), translate(-t.px, -t.py));
}

export function shapeBounds(s: Shape): Rect {
  const pad = s.style.strokeWidth / 2;
  if (s.kind === 'path') {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < s.pts.length; i += 2) {
      x0 = Math.min(x0, s.pts[i]);
      x1 = Math.max(x1, s.pts[i]);
      y0 = Math.min(y0, s.pts[i + 1]);
      y1 = Math.max(y1, s.pts[i + 1]);
    }
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
  }
  const x = Math.min(s.x, s.x + s.w);
  const y = Math.min(s.y, s.y + s.h);
  return { x: x - pad, y: y - pad, w: Math.abs(s.w) + pad * 2, h: Math.abs(s.h) + pad * 2 };
}

export function boundsOf(shapes: Shape[]): Rect | null {
  if (shapes.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of shapes) {
    const b = shapeBounds(s);
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function translateShape(s: Shape, dx: number, dy: number): void {
  if (s.kind === 'path') {
    for (let i = 0; i < s.pts.length; i += 2) {
      s.pts[i] += dx;
      s.pts[i + 1] += dy;
    }
  } else {
    s.x += dx;
    s.y += dy;
  }
}

/** Corners of a rect mapped through a matrix (for drawing rotated outlines). */
export function rectCorners(r: Rect, m: Mat): Point[] {
  return [
    apply(m, r.x, r.y),
    apply(m, r.x + r.w, r.y),
    apply(m, r.x + r.w, r.y + r.h),
    apply(m, r.x, r.y + r.h),
  ];
}
