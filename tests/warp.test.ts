import { describe, expect, it } from 'vitest';
import { lerpElement } from '../src/evaluate';
import type { Element, WarpPin } from '../src/model';
import { normalizeDoc } from '../src/model';
import { applyWarp, bindWarp, deformPoint, normPins, removePin, restPoint, solvePose, warpCtx } from '../src/warp';

/** A 200×40 strip of points along y = 0 and y = 40, x from 0 to 200. */
const strip = (): Element => {
  const pts: number[] = [];
  for (let x = 0; x <= 200; x += 10) pts.push(x, 0);
  for (let x = 200; x >= 0; x -= 10) pts.push(x, 40);
  return { id: 's', kind: 'path', pts, closed: true, style: { fill: '#000', stroke: '#000', strokeWidth: 0 } };
};
const at = (el: Element, x: number, y: number) => {
  const p = el as Extract<Element, { kind: 'path' }>;
  for (let i = 0; i < p.pts.length; i += 2) if ((el.warpRest as number[])[i] === x && (el.warpRest as number[])[i + 1] === y) return { x: p.pts[i], y: p.pts[i + 1] };
  throw new Error('no point');
};

describe('Asset Warp rigs', () => {
  it('a pin pulls the artwork near it and leaves the far end alone', () => {
    const el = strip();
    el.pins = [{ x: 200, y: 20 }];
    bindWarp(el);
    el.pins = [{ ...el.pins[0], x: 200, y: 80 }];
    applyWarp(el);
    expect(at(el, 200, 0).y).toBeGreaterThan(40);
    expect(at(el, 200, 0).y).toBeLessThan(61);
    expect(at(el, 0, 0)).toEqual({ x: 0, y: 0 });
  });

  it('a frozen pin holds its side', () => {
    const el = strip();
    el.pins = [{ x: 20, y: 20, frozen: true }, { x: 120, y: 20 }];
    bindWarp(el);
    el.pins[1] = { ...el.pins[1], y: 60 };
    applyWarp(el);
    expect(Math.abs(at(el, 20, 0).y)).toBeLessThan(1);
    expect(at(el, 120, 0).y).toBeGreaterThan(30);
  });

  it('dragging the end of a bone turns it about its frozen root (IK)', () => {
    const pins: WarpPin[] = [
      { x: 0, y: 20, frozen: true },
      { x: 100, y: 20, parent: 0, hard: true },
      { x: 200, y: 20, parent: 1, hard: true },
    ];
    const posed = solvePose(pins, 2, { x: 100, y: 120 });
    // Both bones keep their length.
    expect(Math.hypot(posed[1].x - posed[0].x, posed[1].y - posed[0].y)).toBeCloseTo(100, 3);
    expect(Math.hypot(posed[2].x - posed[1].x, posed[2].y - posed[1].y)).toBeCloseTo(100, 3);
    expect(Math.hypot(posed[2].x - 100, posed[2].y - 120)).toBeLessThan(0.5);
    expect(posed[0]).toMatchObject({ x: 0, y: 20 });
  });

  it('a soft bone stretches to reach, a hard one does not', () => {
    const soft = solvePose([{ x: 0, y: 0, frozen: true }, { x: 100, y: 0, parent: 0 }], 1, { x: 150, y: 0 });
    const hard = solvePose([{ x: 0, y: 0, frozen: true }, { x: 100, y: 0, parent: 0, hard: true }], 1, { x: 150, y: 0 });
    expect(soft[1].x).toBeCloseTo(150);
    expect(hard[1].x).toBeCloseTo(100);
  });

  it('children follow the joint they hang from', () => {
    const pins: WarpPin[] = [{ x: 0, y: 0, frozen: true }, { x: 100, y: 0, parent: 0, hard: true }, { x: 150, y: 0, parent: 1 }];
    const posed = solvePose(pins, 1, { x: 0, y: 100 });
    expect(posed[1].x).toBeCloseTo(0, 3);
    expect(posed[1].y).toBeCloseTo(100, 3);
    expect(posed[2].x).toBeCloseTo(0, 3);
    expect(posed[2].y).toBeCloseTo(150, 3);
  });

  it('a hard bone carries its artwork rigidly, a soft one bends it', () => {
    const bend = (hard: boolean) => {
      const el = strip();
      el.pins = [{ x: 0, y: 20, frozen: true }, { x: 200, y: 20, parent: 0, hard }];
      bindWarp(el);
      el.pins = solvePose(el.pins, 1, { x: 0, y: 220 });
      applyWarp(el);
      return el;
    };
    const h = bend(true);
    // Rigid: the middle of the strip turned a quarter turn with the bone.
    expect(at(h, 100, 0).x).toBeCloseTo(20, 0);
    expect(at(h, 100, 0).y).toBeCloseTo(120, 0);
    const s = bend(false);
    // Soft: the middle lags behind the tip, so it bends.
    expect(at(s, 100, 0).x).toBeGreaterThan(30);
    expect(at(s, 200, 0).x).toBeCloseTo(20, 0);
  });

  it('restPoint inverts the bend', () => {
    const el = strip();
    el.pins = [{ x: 200, y: 20 }];
    bindWarp(el);
    el.pins = [{ ...el.pins[0], y: 50 }];
    const ctx = warpCtx(el.warpRest as number[]);
    const q = restPoint({ x: 180, y: 40 }, el.pins, ctx);
    const back = deformPoint(q, el.pins, ctx);
    expect(back.x).toBeCloseTo(180, 2);
    expect(back.y).toBeCloseTo(40, 2);
  });

  it('removing a joint re-hangs its children', () => {
    const p = removePin([{ x: 0, y: 0 }, { x: 1, y: 0, parent: 0 }, { x: 2, y: 0, parent: 1 }], 1);
    expect(p).toHaveLength(2);
    expect(p[1].parent).toBe(0);
  });

  it('tweening a rig turns the bones instead of shrinking the artwork', () => {
    const a = strip();
    a.pins = [{ x: 0, y: 20, frozen: true }, { x: 200, y: 20, parent: 0, hard: true }];
    bindWarp(a);
    applyWarp(a);
    const b = JSON.parse(JSON.stringify(a)) as Element;
    b.pins = solvePose(b.pins as WarpPin[], 1, { x: 0, y: 220 });
    applyWarp(b);
    const mid = lerpElement(a, b, 0.5);
    // Halfway through a quarter turn the tip is at 45°, at full length.
    const tip = (mid.pins as WarpPin[])[1];
    expect(Math.hypot(tip.x, tip.y - 20)).toBeCloseTo(200, 1);
    expect(tip.x).toBeCloseTo(141.4, 0);
    const p = mid as Extract<Element, { kind: 'path' }>;
    const far = Math.max(...p.pts.map((v, i) => (i % 2 ? 0 : Math.hypot(v, p.pts[i + 1] - 20))));
    expect(far).toBeGreaterThan(150);
  });

  it('pins and the source survive saving', () => {
    expect(normPins([{ x: 1, y: 2, rx: 0, ry: 0, parent: 0, hard: true }, { x: 3, y: 4, parent: 0, frozen: true }, { x: 'a' }])).toEqual([
      { x: 1, y: 2, rx: 0, ry: 0, hard: true },
      { x: 3, y: 4, parent: 0, frozen: true },
    ]);
    const d = normalizeDoc({ scenes: [{ timeline: { layers: [{ keyframes: [{ frame: 0, elements: [{ id: 'p', kind: 'path', pts: [0, 0, 1, 1], closed: false, warpRest: [0, 0, 1, 1], pins: [{ x: 0, y: 0 }] }] }] }] } }] });
    const el = d.scenes[0].timeline.layers[0].keyframes[0].elements[0];
    expect(el.warpRest).toEqual([0, 0, 1, 1]);
    expect(el.pins).toHaveLength(1);
  });
});
