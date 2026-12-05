// 2D math helpers shared by the editor, renderer and publish runtime.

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

export const mulAll = (...ms: Mat[]): Mat => ms.reduce((acc, m) => mul(acc, m), IDENT);
export const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
export const scale = (k: number, ky = k): Mat => [k, 0, 0, ky, 0, 0];
export function rotate(deg: number): Mat {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, s, -s, c, 0, 0];
}
/** Skew in degrees (x skews along x as y grows, like CSS skew). */
export function skew(kx: number, ky: number): Mat {
  return [1, Math.tan((ky * Math.PI) / 180), Math.tan((kx * Math.PI) / 180), 1, 0, 0];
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

/** Apply only the linear part (for vectors). */
export const applyVec = (m: Mat, x: number, y: number): Point => ({ x: m[0] * x + m[2] * y, y: m[1] * x + m[3] * y });

/** Average scale factor of a matrix (for stroke widths, hit tolerances). */
export const matScale = (m: Mat): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;

export function rectCorners(r: Rect, m: Mat): Point[] {
  return [apply(m, r.x, r.y), apply(m, r.x + r.w, r.y), apply(m, r.x + r.w, r.y + r.h), apply(m, r.x, r.y + r.h)];
}

export function boundsOfPoints(points: Point[]): Rect | null {
  if (points.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function unionRects(rects: (Rect | null)[]): Rect | null {
  const pts: Point[] = [];
  for (const r of rects) if (r) pts.push({ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y + r.h });
  return boundsOfPoints(pts);
}

export const transformRect = (r: Rect, m: Mat): Rect => boundsOfPoints(rectCorners(r, m)) as Rect;

export function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Decompose a matrix into translation, rotation (deg), scale and skew (deg). */
export function decompose(m: Mat): { x: number; y: number; r: number; sx: number; sy: number; kx: number } {
  const [a, b, c, d, e, f] = m;
  const sx = Math.hypot(a, b);
  const r = Math.atan2(b, a);
  const det = a * d - b * c;
  const sy = det / (sx || 1);
  // skew = angle between transformed axes minus 90°
  const kx = Math.atan2(a * c + b * d, det) * (180 / Math.PI);
  return { x: e, y: f, r: (r * 180) / Math.PI, sx, sy, kx };
}

// --- Bezier helpers ----------------------------------------------------------

export function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

export function quadPoint(p0: Point, p1: Point, p2: Point, t: number): Point {
  const u = 1 - t;
  return { x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y };
}

/** CSS-style cubic-bezier easing: solve x(t) = progress, return y(t). */
export function cubicBezierEase(x1: number, y1: number, x2: number, y2: number, p: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const cx = (t: number) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const cy = (t: number) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  let lo = 0;
  let hi = 1;
  let t = p;
  for (let i = 0; i < 40; i++) {
    const x = cx(t);
    if (Math.abs(x - p) < 1e-6) break;
    if (x < p) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return cy(t);
}

/** Resample a polyline/polygon to `n` points evenly spaced by arc length. */
export function resample(points: Point[], n: number, closed: boolean): Point[] {
  if (points.length === 0) return Array.from({ length: n }, () => ({ x: 0, y: 0 }));
  if (points.length === 1) return Array.from({ length: n }, () => ({ ...points[0] }));
  const pts = closed ? [...points, points[0]] : points;
  const lens = [0];
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = lens[lens.length - 1] || 1;
  const out: Point[] = [];
  const count = closed ? n : n - 1;
  let seg = 1;
  for (let i = 0; i < n; i++) {
    const d = (i / count) * total;
    while (seg < lens.length - 1 && lens[seg] < d) seg++;
    const span = lens[seg] - lens[seg - 1] || 1;
    const t = Math.min(1, Math.max(0, (d - lens[seg - 1]) / span));
    out.push({ x: pts[seg - 1].x + (pts[seg].x - pts[seg - 1].x) * t, y: pts[seg - 1].y + (pts[seg].y - pts[seg - 1].y) * t });
  }
  return out;
}

/** Ramer–Douglas–Peucker simplification on flat point arrays (keeps widths aligned). */
export function simplify(pts: number[], widths: number[] | undefined, epsilon: number): { pts: number[]; widths?: number[] } {
  const n = pts.length / 2;
  if (n <= 2) return { pts, widths };
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop() as [number, number];
    let maxD = 0;
    let idx = -1;
    const a = { x: pts[s * 2], y: pts[s * 2 + 1] };
    const b = { x: pts[e * 2], y: pts[e * 2 + 1] };
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment({ x: pts[i * 2], y: pts[i * 2 + 1] }, a, b);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > epsilon && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  const outPts: number[] = [];
  const outW: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    outPts.push(pts[i * 2], pts[i * 2 + 1]);
    if (widths) outW.push(widths[i]);
  }
  return { pts: outPts, widths: widths ? outW : undefined };
}
