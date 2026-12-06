// Modify > Shape: Optimize Curves, Smooth, Straighten, Convert Lines to Fills
// and Expand / Inset Fill. Geometry runs through Paper.js in each shape's own
// local space (its transform is kept), and results come back as Bézier shapes
// whose extra contours carry islands and holes.

import Paper from 'paper/dist/paper-core';
import { simplify } from './geometry';
import { clone, type BezierEl, type BezierNode, type ShapeEl } from './model';
import { buildShape, isFilledStroke, PathData } from './shapes';

let ready = false;
function P(): typeof Paper {
  if (!ready) {
    Paper.setup(new Paper.Size(1, 1));
    ready = true;
  }
  return Paper;
}

const r = (v: number) => Math.round(v * 1e4) / 1e4;

function childPaths(item: paper.PathItem): paper.Path[] {
  return item instanceof P().CompoundPath ? (item.children as paper.Path[]) : [item as paper.Path];
}

/** The shape's outline in local space. */
function pathsOf(el: ShapeEl): paper.Path[] {
  const d = new PathData(null, 4);
  buildShape(d, el);
  const item = new (P().CompoundPath)({ pathData: d.toString(), insert: false });
  return childPaths(item).filter((p) => p.segments.length > 1);
}

/** The filled area (cuts removed). */
function areaOf(el: ShapeEl): paper.PathItem {
  const d = new PathData(null, 4);
  buildShape(d, el);
  let item: paper.PathItem = new (P().CompoundPath)({ pathData: d.toString(), insert: false });
  if (el.cuts?.length) {
    const cd = new PathData(null, 4);
    for (const c of el.cuts) {
      for (let i = 0; i < c.pts.length; i += 2) (i ? cd.lineTo(c.pts[i], c.pts[i + 1]) : cd.moveTo(c.pts[i], c.pts[i + 1]));
      cd.closePath();
    }
    item = item.subtract(new (P().CompoundPath)({ pathData: cd.toString(), insert: false, fillRule: 'evenodd' }), { insert: false });
  }
  return item;
}

function nodesOf(path: paper.Path): BezierNode[] {
  return path.segments.map((s) => {
    const x = s.point.x;
    const y = s.point.y;
    return { x: r(x), y: r(y), ix: r(x + s.handleIn.x), iy: r(y + s.handleIn.y), ox: r(x + s.handleOut.x), oy: r(y + s.handleOut.y) };
  });
}

/** Paths back into one Bézier shape, largest contour first (the one Subselection lists first). */
function toBezier(paths: paper.Path[], like: ShapeEl, id: string, style = clone(like.style), closed?: boolean): BezierEl | null {
  const keep = paths.filter((p) => p.segments.length > 1 && (!p.closed || Math.abs(p.area) > 1e-3));
  if (!keep.length) return null;
  keep.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const out: BezierEl = { id, kind: 'bezier', nodes: nodesOf(keep[0]), closed: closed ?? keep[0].closed, style };
  if (keep.length > 1) out.contours = keep.slice(1).map(nodesOf);
  if (like.tf) out.tf = clone(like.tf);
  if (like.object) out.object = true;
  if (like.cuts?.length) out.cuts = clone(like.cuts);
  return out;
}

/** Anchor count, as Optimize Curves reports it. */
export function curveCount(el: ShapeEl): number {
  if (el.kind === 'bezier') return el.nodes.length + (el.contours ?? []).reduce((n, c) => n + c.length, 0);
  if (el.kind === 'path') return el.pts.length / 2;
  return pathsOf(el).reduce((n, p) => n + p.segments.length, 0);
}

/**
 * Optimize Curves: refit the outline with fewer anchors. `amount` 0–100 is the
 * smoothing strength (Paper.js simplify tolerance 0.5–10 px). Corners sharper
 * than ~60° are kept as corners by splitting there before fitting.
 */
export function optimizeCurves(el: ShapeEl, amount: number): BezierEl | null {
  if (isFilledStroke(el)) return null; // a variable-width brush mark: its outline is generated
  const tol = 0.5 + (Math.max(0, Math.min(100, amount)) / 100) * 9.5;
  const out: paper.Path[] = [];
  for (const p of pathsOf(el)) {
    const q = p.clone({ insert: false }) as paper.Path;
    q.flatten(0.25);
    out.push(...fitKeepingCorners(q, tol));
  }
  return toBezier(out, el, el.id);
}

/** Simplify each run between sharp corners separately, so corners stay sharp. */
function fitKeepingCorners(flat: paper.Path, tol: number): paper.Path[] {
  const pts = flat.segments.map((s) => s.point);
  const n = pts.length;
  const corner = (i: number) => {
    const a = pts[(i - 1 + n) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const v1 = b.subtract(a);
    const v2 = c.subtract(b);
    if (v1.length < 1e-6 || v2.length < 1e-6) return false;
    return Math.abs(v1.getDirectedAngle(v2)) > 60;
  };
  const corners: number[] = [];
  for (let i = flat.closed ? 0 : 1; i < (flat.closed ? n : n - 1); i++) if (corner(i)) corners.push(i);
  const fit = (seq: paper.Point[]): paper.Segment[] => {
    if (seq.length < 3) return seq.map((p) => new (P().Segment)(p));
    const path = new (P().Path)({ segments: seq, insert: false });
    path.simplify(tol);
    return path.segments.map((s) => s.clone());
  };
  if (!corners.length) {
    const q = new (P().Path)({ segments: pts.map((p) => p.clone()), closed: false, insert: false });
    if (flat.closed) q.add(pts[0].clone());
    q.simplify(tol);
    if (flat.closed) {
      // The duplicated start point becomes the closing segment.
      const first = q.firstSegment;
      const last = q.lastSegment;
      if (q.segments.length > 2 && first.point.getDistance(last.point) < 1e-3) {
        first.handleIn = last.handleIn;
        last.remove();
      }
      q.closed = true;
    }
    return [q];
  }
  // Runs from corner to corner.
  const res = new (P().Path)({ insert: false, closed: flat.closed });
  const runs: [number, number][] = [];
  if (flat.closed) for (let k = 0; k < corners.length; k++) runs.push([corners[k], corners[(k + 1) % corners.length] + (k + 1 === corners.length ? n : 0)]);
  else {
    const stops = [0, ...corners, n - 1];
    for (let k = 0; k + 1 < stops.length; k++) runs.push([stops[k], stops[k + 1]]);
  }
  runs.forEach(([a, b], k) => {
    const seq: paper.Point[] = [];
    for (let i = a; i <= b; i++) seq.push(pts[i % n]);
    const segs = fit(seq);
    segs.forEach((s, j) => {
      if (j === 0 && k > 0) {
        res.lastSegment.handleOut = s.handleOut;
        return;
      }
      res.add(s);
    });
  });
  if (flat.closed && res.segments.length > 1 && res.firstSegment.point.getDistance(res.lastSegment.point) < 1e-3) {
    res.firstSegment.handleIn = res.lastSegment.handleIn;
    res.lastSegment.remove();
  }
  return [res];
}

/** Smooth: gentle refit then continuous tangents through every anchor. */
export function smoothShape(el: ShapeEl): BezierEl | null {
  if (isFilledStroke(el)) return null;
  const out = pathsOf(el).map((p) => {
    const q = p.clone({ insert: false }) as paper.Path;
    q.flatten(0.25);
    q.simplify(2.5);
    q.smooth({ type: 'continuous' });
    return q;
  });
  return toBezier(out, el, el.id);
}

/** Straighten: fewer anchors joined by straight segments. */
export function straightenShape(el: ShapeEl): BezierEl | null {
  if (isFilledStroke(el)) return null;
  const out = pathsOf(el).map((p) => {
    const q = p.clone({ insert: false }) as paper.Path;
    q.flatten(0.25);
    const flat = simplify(q.segments.flatMap((s) => [s.point.x, s.point.y]), undefined, 2.5).pts;
    const segs: paper.Point[] = [];
    for (let i = 0; i < flat.length; i += 2) segs.push(new (P().Point)(flat[i], flat[i + 1]));
    if (q.closed && segs.length > 2 && segs[0].getDistance(segs[segs.length - 1]) < 1e-3) segs.pop();
    return new (P().Path)({ segments: segs, closed: q.closed, insert: false });
  });
  return toBezier(out, el, el.id);
}

// ---------------------------------------------------------------------------
// Stroke outlines (round caps and joins)

function unionAll(items: paper.PathItem[]): paper.PathItem | null {
  if (!items.length) return null;
  let level = items;
  while (level.length > 1) {
    const next: paper.PathItem[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? level[i].unite(level[i + 1], { insert: false }) : level[i]);
    level = next;
  }
  return level[0];
}

/** The area covered by stroking `paths` with width `w` (round caps and joins). */
export function strokeArea(paths: paper.Path[], w: number): paper.PathItem | null {
  const h = w / 2;
  const pieces: paper.PathItem[] = [];
  for (const p of paths) {
    const q = p.clone({ insert: false }) as paper.Path;
    q.flatten(Math.max(0.1, Math.min(0.5, h / 8)));
    const raw = q.segments.flatMap((s) => [s.point.x, s.point.y]);
    if (q.closed && raw.length >= 4) raw.push(raw[0], raw[1]);
    const pts = simplify(raw, undefined, Math.min(0.3, h / 10)).pts;
    for (let i = 0; i < pts.length; i += 2) pieces.push(new (P().Path).Circle({ center: [pts[i], pts[i + 1]], radius: h, insert: false }));
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i];
      const ay = pts[i + 1];
      const bx = pts[i + 2];
      const by = pts[i + 3];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1e-6) continue;
      const nx = (-(by - ay) / len) * h;
      const ny = ((bx - ax) / len) * h;
      pieces.push(
        new (P().Path)({
          segments: [
            [ax + nx, ay + ny],
            [bx + nx, by + ny],
            [bx - nx, by - ny],
            [ax - nx, ay - ny],
          ],
          closed: true,
          insert: false,
        }),
      );
    }
  }
  return unionAll(pieces);
}

/**
 * Convert Lines to Fills: the stroke becomes a filled shape of the stroke colour.
 * A shape with a fill splits into its fill (no stroke) and the new stroke shape on top.
 */
export function linesToFills(el: ShapeEl, newId: () => string): ShapeEl[] | null {
  if (isFilledStroke(el) || !el.style.stroke || el.style.strokeWidth <= 0) return null;
  const area = strokeArea(pathsOf(el), el.style.strokeWidth);
  if (!area) return null;
  const stroke = toBezier(childPaths(area), el, newId(), { stroke: '', strokeWidth: 0, fill: el.style.stroke }, true);
  if (!stroke) return null;
  const hasFill = el.kind !== 'line' && !!el.style.fill && (el.kind !== 'path' && el.kind !== 'bezier' ? true : el.closed);
  if (!hasFill) {
    stroke.id = el.id;
    return [stroke];
  }
  const fill = clone(el);
  fill.style.strokeWidth = 0;
  fill.style.stroke = '';
  return [fill, stroke];
}

/** Expand (d > 0) or inset (d < 0) a filled shape by d pixels. */
export function expandFill(el: ShapeEl, d: number): BezierEl | null {
  if (!d) return null;
  if (el.kind === 'line' || (!isFilledStroke(el) && !el.style.fill) || ((el.kind === 'path' || el.kind === 'bezier') && !el.closed && !isFilledStroke(el))) return null;
  const area = areaOf(el);
  const ring = strokeArea(childPaths(area), Math.abs(d) * 2);
  if (!ring) return null;
  const res = d > 0 ? area.unite(ring, { insert: false }) : area.subtract(ring, { insert: false });
  const style = clone(el.style);
  if (isFilledStroke(el)) {
    style.fill = el.style.stroke;
    style.strokeWidth = 0;
  }
  const out = toBezier(childPaths(res), el, el.id, style, true);
  if (out) delete out.cuts;
  return out;
}
