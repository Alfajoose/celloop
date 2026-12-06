import { describe, expect, it } from 'vitest';
import { combinable, combineShapes } from '../src/boolean';
import { etf, type BezierEl, type ShapeEl } from '../src/model';
import { outlinePoints } from '../src/shapes';
import { boundsOfPoints } from '../src/geometry';

const rect = (id: string, x: number, y: number, w: number, h: number, fill = '#ff0000'): ShapeEl => ({ id, kind: 'rect', x, y, w, h, radius: 0, style: { stroke: '#000000', strokeWidth: 1, fill } });
let n = 0;
const id = () => `new${n++}`;

/** Signed area of the polygonised shape, all contours (non-zero orientation kept). */
function area(s: ShapeEl): number {
  const b = s as BezierEl;
  let total = 0;
  for (const nodes of [b.nodes, ...(b.contours ?? [])]) {
    let a = 0;
    for (let i = 0; i < nodes.length; i++) {
      const p = nodes[i];
      const q = nodes[(i + 1) % nodes.length];
      a += p.x * q.y - q.x * p.y;
    }
    total += a / 2;
  }
  return Math.abs(total);
}

describe('Combine Objects', () => {
  const a = rect('a', 0, 0, 10, 10);
  const b = rect('b', 5, 5, 10, 10, '#0000ff');

  it('unions overlapping shapes into one with the top style', () => {
    const [u, ...rest] = combineShapes('union', [a, b], id) as ShapeEl[];
    expect(rest).toEqual([]);
    expect(u.kind).toBe('bezier');
    expect(area(u)).toBeCloseTo(175, 3);
    expect(u.style.fill).toBe('#0000ff');
  });

  it('intersects, punches and crops', () => {
    expect(area((combineShapes('intersect', [a, b], id) as ShapeEl[])[0])).toBeCloseTo(25, 3);
    const punched = combineShapes('punch', [a, b], id) as ShapeEl[];
    expect(punched.map((s) => s.id)).toEqual(['a']);
    expect(area(punched[0])).toBeCloseTo(75, 3);
    expect(punched[0].style.fill).toBe('#ff0000');
    const cropped = combineShapes('crop', [a, b], id) as ShapeEl[];
    expect(area(cropped[0])).toBeCloseTo(25, 3);
  });

  it('keeps holes as extra contours', () => {
    const outer = rect('o', 0, 0, 30, 30);
    const inner = rect('i', 10, 10, 10, 10);
    const [ring] = combineShapes('punch', [outer, inner], id) as BezierEl[];
    expect(ring.contours?.length).toBe(1);
    expect(area(ring)).toBeCloseTo(800, 3);
    expect(boundsOfPoints(outlinePoints(ring))).toEqual({ x: 0, y: 0, w: 30, h: 30 });
    const ex = combineShapes('exclude', [a, b], id) as BezierEl[];
    expect(area(ex[0])).toBeCloseTo(150, 3);
  });

  it('works in parent space, through element transforms', () => {
    const moved = { ...rect('m', 0, 0, 10, 10), tf: { ...etf(100, 0) } };
    const [u] = combineShapes('union', [a, moved], id) as BezierEl[];
    expect(area(u)).toBeCloseTo(200, 3);
    expect(1 + (u.contours?.length ?? 0)).toBe(2);
  });

  it('only accepts filled areas', () => {
    expect(combinable(a)).toBe(true);
    expect(combinable({ id: 'l', kind: 'line', x: 0, y: 0, w: 5, h: 5, style: { stroke: '#000', strokeWidth: 1, fill: null } })).toBe(false);
    expect(combinable({ ...a, style: { ...a.style, fill: null } })).toBe(false);
    expect(combineShapes('union', [a], id)).toBeNull();
  });
});
