import { describe, expect, it } from 'vitest';
import { morphShapes } from '../src/evaluate';
import type { RectEl } from '../src/model';

const sq = (x: number, y: number): RectEl => ({ id: 's', kind: 'rect', x, y, w: 100, h: 100, radius: 0, style: { stroke: '#000000', strokeWidth: 0, fill: '#ff0000' } });

describe('shape hints', () => {
  it('send the hinted point of the start shape to the hinted point of the end shape', () => {
    const a = sq(0, 0);
    const b = sq(200, 0);
    // Top-left of a goes to bottom-right of b.
    const hints = { a: [{ x: 0, y: 0 }], b: [{ x: 300, y: 100 }] };
    const end = morphShapes(a, b, 1, hints);
    const start = morphShapes(a, b, 0, hints);
    // The sample that starts at a's top-left ends at b's bottom-right.
    let i = 0;
    let d = Infinity;
    for (let k = 0; k < start.pts.length; k += 2) {
      const e = Math.hypot(start.pts[k], start.pts[k + 1]);
      if (e < d) {
        d = e;
        i = k;
      }
    }
    expect(end.pts[i]).toBeCloseTo(300, 0);
    expect(end.pts[i + 1]).toBeCloseTo(100, 0);
    // Without hints that corner goes to b's top-left instead.
    const plain = morphShapes(a, b, 1);
    expect(Math.hypot(plain.pts[i] - 200, plain.pts[i + 1])).toBeLessThan(10);
  });
  it('ignores hints that cross over', () => {
    const a = sq(0, 0);
    const b = sq(0, 0);
    const hints = { a: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], b: [{ x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 0 }] };
    const r = morphShapes(a, b, 1, hints);
    expect(r.pts.length).toBe(240);
  });
});
