// Combine Objects: Boolean operations on filled shapes (Union, Intersect,
// Punch, Crop, Exclude), computed with Paper.js path booleans. Results are
// Bézier shapes with extra contours for islands and holes.

import Paper from 'paper/dist/paper-core';
import { elementMatrix } from './evaluate';
import type { Mat } from './geometry';
import { clone, isShape, type BezierEl, type BezierNode, type Element, type ShapeEl } from './model';
import { buildShape, isFilledStroke, PathData } from './shapes';

export type BoolOp = 'union' | 'intersect' | 'punch' | 'crop' | 'exclude';

export const BOOL_OPS: [BoolOp, string][] = [
  ['union', 'Union'],
  ['intersect', 'Intersect'],
  ['punch', 'Punch'],
  ['crop', 'Crop'],
  ['exclude', 'Exclude'],
];

let ready = false;
function scope(): typeof Paper {
  if (!ready) {
    Paper.setup(new Paper.Size(1, 1));
    ready = true;
  }
  return Paper;
}

/** Whether an element has an area that Combine Objects can work on. */
export function combinable(el: Element): el is ShapeEl {
  if (!isShape(el) || el.kind === 'line') return false;
  if (isFilledStroke(el)) return true;
  if (el.kind === 'path' || el.kind === 'bezier') return el.closed && !!el.style.fill;
  return !!el.style.fill;
}

/** The filled area of a shape, in its parent's space, as a Paper.js item. */
function toItem(el: ShapeEl): paper.PathItem {
  const P = scope();
  const m: Mat | null = el.tf ? elementMatrix(el.tf) : null;
  const d = new PathData(m, 4);
  buildShape(d, el);
  let item: paper.PathItem = new P.CompoundPath({ pathData: d.toString(), insert: false });
  if (el.cuts?.length) {
    const cd = new PathData(m, 4);
    for (const c of el.cuts) {
      for (let i = 0; i < c.pts.length; i += 2) (i ? cd.lineTo(c.pts[i], c.pts[i + 1]) : cd.moveTo(c.pts[i], c.pts[i + 1]));
      cd.closePath();
    }
    const cut = new P.CompoundPath({ pathData: cd.toString(), insert: false, fillRule: 'evenodd' });
    item = item.subtract(cut, { insert: false });
  }
  return item;
}

const r = (v: number) => Math.round(v * 1e4) / 1e4;

function toNodes(path: paper.Path): BezierNode[] {
  return path.segments.map((s) => {
    const x = s.point.x;
    const y = s.point.y;
    return { x: r(x), y: r(y), ix: r(x + s.handleIn.x), iy: r(y + s.handleIn.y), ox: r(x + s.handleOut.x), oy: r(y + s.handleOut.y) };
  });
}

/** A Paper.js result as one Bézier shape (or null when nothing is left). */
function toShape(item: paper.PathItem, like: ShapeEl, id: string): BezierEl | null {
  const paths = (item instanceof scope().CompoundPath ? (item.children as paper.Path[]) : [item as paper.Path]).filter((p) => p.segments.length > 1 && Math.abs(p.area) > 1e-3);
  if (!paths.length) return null;
  // Outer contours first, so the first contour is the one the Subselection tool edits.
  paths.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const style = clone(like.style);
  if (isFilledStroke(like)) {
    style.fill = like.style.stroke;
    style.strokeWidth = 0;
  }
  const out: BezierEl = { id, kind: 'bezier', nodes: toNodes(paths[0]), closed: true, style };
  if (paths.length > 1) out.contours = paths.slice(1).map(toNodes);
  if (like.object) out.object = true;
  return out;
}

/**
 * Combine shapes listed bottom to top. Returns the shapes that replace them, in
 * the same stacking order, or null if the operation needs more shapes.
 * Union, Intersect and Exclude make one shape with the top shape's style;
 * Punch and Crop use the top shape on each shape below it, which keep their own style.
 */
export function combineShapes(op: BoolOp, shapes: ShapeEl[], newId: () => string): ShapeEl[] | null {
  if (shapes.length < 2) return null;
  const items = shapes.map(toItem);
  const top = shapes[shapes.length - 1];
  const o = { insert: false };
  if (op === 'punch' || op === 'crop') {
    const cutter = items[items.length - 1];
    const out: ShapeEl[] = [];
    shapes.slice(0, -1).forEach((s, i) => {
      const res = op === 'punch' ? items[i].subtract(cutter, o) : items[i].intersect(cutter, o);
      const b = toShape(res, s, s.id);
      if (b) out.push(b);
    });
    return out;
  }
  let acc = items[0];
  for (const it of items.slice(1)) acc = op === 'union' ? acc.unite(it, o) : op === 'intersect' ? acc.intersect(it, o) : acc.exclude(it, o);
  const b = toShape(acc, top, newId());
  return b ? [b] : [];
}
