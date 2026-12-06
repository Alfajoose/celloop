import { describe, expect, it } from 'vitest';
import { boundsOfPoints } from '../src/geometry';
import type { BezierEl, PathEl, ShapeEl } from '../src/model';
import { outlinePoints } from '../src/shapes';
import { curveCount, expandFill, linesToFills, optimizeCurves, smoothShape, straightenShape } from '../src/shapeOps';
import { splitSegment } from '../src/tools';

const rect = (w = 100, h = 60, stroke = '#000000', sw = 4): ShapeEl => ({ id: 'r', kind: 'rect', x: 0, y: 0, w, h, radius: 0, style: { stroke, strokeWidth: sw, fill: '#ff0000' } });
const bounds = (s: ShapeEl) => boundsOfPoints(outlinePoints(s))!;
/** A wobbly freehand line with many points. */
const wobble = (): PathEl => {
  const pts: number[] = [];
  for (let i = 0; i <= 200; i++) pts.push(i, Math.sin(i / 15) * 20 + (i % 2 ? 0.3 : -0.3));
  return { id: 'p', kind: 'path', pts, closed: false, style: { stroke: '#000000', strokeWidth: 2, fill: null } };
};
let k = 0;
const newId = () => `n${k++}`;

describe('Modify > Shape', () => {
  it('Optimize Curves cuts anchors but keeps the line where it was', () => {
    const p = wobble();
    const o = optimizeCurves(p, 50) as BezierEl;
    expect(o.kind).toBe('bezier');
    expect(o.closed).toBe(false);
    expect(curveCount(o)).toBeLessThan(curveCount(p) / 5);
    const a = bounds(p);
    const b = bounds(o);
    expect(Math.abs(a.x - b.x) + Math.abs(a.w - b.w)).toBeLessThan(3);
    expect(Math.abs(a.h - b.h)).toBeLessThan(4);
  });
  it('Optimize Curves keeps rectangle corners', () => {
    const o = optimizeCurves(rect(), 100) as BezierEl;
    const b = bounds(o);
    expect(b.w).toBeCloseTo(100, 0);
    expect(b.h).toBeCloseTo(60, 0);
    expect(o.nodes.length).toBeGreaterThanOrEqual(4);
  });
  it('Smooth and Straighten produce Bézier shapes', () => {
    expect(smoothShape(wobble())?.kind).toBe('bezier');
    const s = straightenShape(wobble()) as BezierEl;
    expect(s.nodes.every((n) => n.ix === n.x && n.ox === n.x)).toBe(true);
  });
  it('Convert Lines to Fills splits fill and stroke', () => {
    const out = linesToFills(rect(), newId) as ShapeEl[];
    expect(out).toHaveLength(2);
    expect(out[0].style.strokeWidth).toBe(0);
    const ring = out[1] as BezierEl;
    expect(ring.style.fill).toBe('#000000');
    expect(ring.contours?.length).toBe(1); // the hole inside the stroke ring
    const b = bounds(ring);
    expect(b.w).toBeCloseTo(104, 0);
  });
  it('Expand and inset fill', () => {
    expect(bounds(expandFill(rect(), 5)!).w).toBeCloseTo(110, 0);
    expect(bounds(expandFill(rect(), -5)!).w).toBeCloseTo(90, 0);
  });
  it('splitting a segment keeps the curve', () => {
    const nodes = [
      { x: 0, y: 0, ix: 0, iy: 0, ox: 30, oy: -40 },
      { x: 100, y: 0, ix: 70, iy: -40, ox: 100, oy: 0 },
    ];
    const at = splitSegment(nodes, 0, 0.5, false);
    expect(at).toBe(1);
    expect(nodes).toHaveLength(3);
    expect(nodes[1].x).toBeCloseTo(50);
    expect(nodes[1].y).toBeCloseTo(-30);
  });
});
