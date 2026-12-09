// Modify > Shape: Optimize Curves, Smooth, Straighten, Convert Lines to Fills
// and Expand / Inset Fill. Geometry runs through Paper.js in each shape's own
// local space (its transform is kept), and results come back as Bézier shapes
// whose extra contours carry islands and holes.

import Paper from 'paper/dist/paper-core';
import { elementMatrix } from './evaluate';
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

// ---------------------------------------------------------------------------
// Eraser and brush painting modes. Everything here works in the layer's space:
// each shape's own transform is applied on the way in and undone on the way out.

export type EraseMode = 'fills' | 'lines' | 'selectedFills' | 'inside';
export type PaintMode = 'normal' | 'fills' | 'behind' | 'selection' | 'inside';

function paperMatrix(el: ShapeEl): paper.Matrix {
  const m = el.tf ? elementMatrix(el.tf) : [1, 0, 0, 1, 0, 0];
  return new (P().Matrix)(m[0], m[1], m[2], m[3], m[4], m[5]);
}

/** A shape's filled area, in layer space (null when it has none). */
function fillAreaIn(el: ShapeEl): paper.PathItem | null {
  if (el.kind === 'line') return null;
  if (!isFilledStroke(el)) {
    if (!el.style.fill) return null;
    if ((el.kind === 'path' || el.kind === 'bezier') && !el.closed) return null;
  }
  const a = areaOf(el);
  a.transform(paperMatrix(el));
  return a;
}

/** A shape's stroke as an area, in layer space (null when it has none). */
function strokeAreaIn(el: ShapeEl): paper.PathItem | null {
  if (isFilledStroke(el) || !el.style.stroke || el.style.strokeWidth <= 0) return null;
  const a = strokeArea(pathsOf(el), el.style.strokeWidth);
  a?.transform(paperMatrix(el));
  return a;
}

/** The area swept by an eraser or brush of diameter `size` along `pts` (layer space). */
export function sweepArea(pts: number[], size: number): paper.PathItem | null {
  if (pts.length < 2) return null;
  const path = new (P().Path)({ insert: false });
  for (let i = 0; i < pts.length; i += 2) path.add(new (P().Point)(pts[i], pts[i + 1]));
  if (pts.length === 2) path.add(new (P().Point)(pts[0] + 0.01, pts[1]));
  return strokeArea([path], size);
}

/** Back from layer space into a Bézier shape shaped like `like` (its transform kept). */
function fromLayer(area: paper.PathItem, like: ShapeEl, id: string, style: ShapeEl['style']): BezierEl | null {
  const a = area.clone({ insert: false }) as paper.PathItem;
  a.transform(paperMatrix(like).inverted());
  const out = toBezier(childPaths(a), like, id, style, true);
  if (out) delete out.cuts;
  return out;
}

const overlaps = (a: paper.PathItem, b: paper.PathItem) => a.bounds.intersects(b.bounds);
const empty = (a: paper.PathItem | null) => !a || Math.abs((a as paper.Path).area ?? 0) < 0.5;
const noStroke = (s: ShapeEl['style']) => ({ ...clone(s), stroke: '', strokeWidth: 0 });

/**
 * Geometric eraser modes. Fills: erase only filled areas, leaving outlines.
 * Lines: erase only outlines. Selected fills: fills of the selected shapes.
 * Inside: only the fill the stroke started in. Returns the new element list,
 * or null when nothing changed.
 */
export function eraseShapes<E extends { id: string; kind: string }>(
  els: E[],
  pts: number[],
  size: number,
  mode: EraseMode,
  opts: { selected?: Set<string>; start?: { x: number; y: number }; newId: () => string },
): E[] | null {
  const cutter = sweepArea(pts, size);
  if (!cutter) return null;
  let insideId: string | null = null;
  if (mode === 'inside' && opts.start) {
    const pt = new (P().Point)(opts.start.x, opts.start.y);
    for (let i = els.length - 1; i >= 0 && !insideId; i--) {
      const el = els[i] as unknown as ShapeEl;
      if (!isShapeLike(el)) continue;
      const a = fillAreaIn(el);
      if (a?.contains(pt)) insideId = el.id;
    }
    if (!insideId) return null;
  }
  let changed = false;
  const out: E[] = [];
  for (const e of els) {
    const el = e as unknown as ShapeEl;
    if (!isShapeLike(el)) {
      out.push(e);
      continue;
    }
    const wantsFill = mode === 'fills' || (mode === 'selectedFills' && opts.selected?.has(el.id)) || (mode === 'inside' && el.id === insideId);
    if (wantsFill) {
      const fill = fillAreaIn(el);
      if (!fill || !overlaps(fill, cutter)) {
        out.push(e);
        continue;
      }
      changed = true;
      const rest = fill.subtract(cutter, { insert: false });
      const style = isFilledStroke(el) ? { stroke: '', strokeWidth: 0, fill: el.style.stroke } : noStroke(el.style);
      const kept = empty(rest) ? null : fromLayer(rest, el, el.id, style);
      if (kept) out.push(kept as unknown as E);
      if (!isFilledStroke(el) && el.style.stroke && el.style.strokeWidth > 0) {
        const line = clone(el);
        line.id = kept ? opts.newId() : el.id;
        line.style.fill = null;
        delete line.cuts;
        out.push(line as unknown as E);
      }
      continue;
    }
    if (mode === 'lines') {
      const line = strokeAreaIn(el);
      if (!line || !overlaps(line, cutter)) {
        out.push(e);
        continue;
      }
      changed = true;
      const hasFill = !!fillAreaIn(el);
      if (hasFill) {
        const f = clone(el);
        f.style = noStroke(el.style);
        out.push(f as unknown as E);
      }
      const rest = line.subtract(cutter, { insert: false });
      const kept = empty(rest) ? null : fromLayer(rest, el, hasFill ? opts.newId() : el.id, { stroke: '', strokeWidth: 0, fill: el.style.stroke });
      if (kept) out.push(kept as unknown as E);
      continue;
    }
    out.push(e);
  }
  return changed ? out : null;
}

function isShapeLike(el: { kind: string }): el is ShapeEl {
  return ['path', 'bezier', 'rect', 'oval', 'line', 'star'].includes(el.kind);
}

/** Which part of a shape is at `p` (layer space): its stroke, its fill, or neither. */
export function partAt(el: ShapeEl, p: { x: number; y: number }, tol: number): 'stroke' | 'fill' | null {
  const pt = new (P().Point)(p.x, p.y);
  const s = strokeAreaIn(el);
  if (s && (s.contains(pt) || s.getNearestPoint(pt).getDistance(pt) <= tol)) return 'stroke';
  if (fillAreaIn(el)?.contains(pt)) return 'fill';
  return null;
}

/**
 * Brush painting modes. The brush mark `mark` (a filled stroke in layer space)
 * is clipped against the artwork already on the keyframe:
 * Fills paints over fills and empty areas but not outlines, Behind paints only
 * empty areas, Selection only inside the selected fills, Inside only inside the
 * fill the stroke started in. Returns the clipped mark, or null for nothing left.
 */
export function clipPaint(mark: ShapeEl, others: { id: string; kind: string }[], mode: PaintMode, opts: { selected?: Set<string>; start?: { x: number; y: number }; newId: () => string }): ShapeEl | null {
  if (mode === 'normal') return mark;
  let area = fillAreaIn(mark);
  if (!area) return mark;
  const shapes = others.filter(isShapeLike) as ShapeEl[];
  const unite = (items: (paper.PathItem | null)[]) => unionAll(items.filter((x): x is paper.PathItem => !!x && overlaps(x, area!)));
  if (mode === 'fills') {
    const lines = unite(shapes.map(strokeAreaIn));
    if (lines) area = area.subtract(lines, { insert: false });
  } else if (mode === 'behind') {
    const all = unite(shapes.flatMap((s) => [fillAreaIn(s), strokeAreaIn(s)]));
    if (all) area = area.subtract(all, { insert: false });
  } else if (mode === 'selection') {
    const sel = unite(shapes.filter((s) => opts.selected?.has(s.id)).map(fillAreaIn));
    if (!sel) return null;
    area = area.intersect(sel, { insert: false });
  } else if (mode === 'inside') {
    const pt = opts.start && new (P().Point)(opts.start.x, opts.start.y);
    let target: paper.PathItem | null = null;
    for (let i = shapes.length - 1; i >= 0 && pt && !target; i--) {
      const a = fillAreaIn(shapes[i]);
      if (a?.contains(pt)) target = a;
    }
    if (target) area = area.intersect(target, { insert: false });
    else {
      // Started in an empty area: paint only the empty area.
      const all = unite(shapes.flatMap((s) => [fillAreaIn(s), strokeAreaIn(s)]));
      if (all) area = area.subtract(all, { insert: false });
    }
  }
  if (empty(area)) return null;
  const fill = isFilledStroke(mark) ? mark.style.stroke : mark.style.fill;
  return fromLayer(area, { ...mark, tf: undefined } as ShapeEl, mark.id, { stroke: '', strokeWidth: 0, fill });
}

/**
 * Magic Wand: split a shape's fill by a region (closed loops in the shape's
 * local space, flat x, y lists). Returns the part inside the region (new id)
 * and what is left (keeps the shape's id; null when nothing is left).
 */
export function splitByRegion(el: ShapeEl, loops: number[][], newId: string): { inside: BezierEl; rest: ShapeEl | null } | null {
  if (!loops.length) return null;
  const d = new PathData(null, 4);
  for (const l of loops) {
    for (let i = 0; i < l.length; i += 2) (i ? d.lineTo(l[i], l[i + 1]) : d.moveTo(l[i], l[i + 1]));
    d.closePath();
  }
  const region = new (P().CompoundPath)({ pathData: d.toString(), insert: false, fillRule: 'evenodd' });
  const area = areaOf(el);
  const inPart = area.intersect(region, { insert: false });
  if (empty(inPart)) return null;
  const restPart = area.subtract(region, { insert: false });
  const style = noStroke(el.style);
  const inside = toBezier(childPaths(inPart), el, newId, style, true);
  if (!inside) return null;
  delete inside.cuts;
  let rest: ShapeEl | null = empty(restPart) ? null : toBezier(childPaths(restPart), el, el.id, clone(el.style), true);
  if (rest) delete rest.cuts;
  if (!rest && el.style.stroke && el.style.strokeWidth > 0) {
    // The fill is gone but the outline stays.
    rest = clone(el);
    rest.style.fill = null;
  }
  return { inside, rest };
}
