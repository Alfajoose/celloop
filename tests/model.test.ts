import { describe, expect, it } from 'vitest';
import {
  createDoc,
  createLayer,
  ease,
  insertFrame,
  insertKeyframe,
  lerpColor,
  normalizeDoc,
  removeFrame,
  removeKeyframe,
  resolve,
  setTween,
  type BoxShape,
} from '../src/model';
import { apply, invert, transformMatrix } from '../src/geometry';

const box = (x: number): BoxShape => ({
  id: 'b',
  kind: 'rect',
  x,
  y: 0,
  w: 10,
  h: 10,
  style: { stroke: '#000000', strokeWidth: 1, fill: '#ff0000' },
});

describe('easing', () => {
  it('starts at 0 and ends at 1', () => {
    for (const k of ['linear', 'easeIn', 'easeOut', 'easeInOut'] as const) {
      expect(ease(k, 0)).toBeCloseTo(0);
      expect(ease(k, 1)).toBeCloseTo(1);
    }
    expect(ease('easeIn', 0.5)).toBeLessThan(0.5);
    expect(ease('easeOut', 0.5)).toBeGreaterThan(0.5);
  });

  it('interpolates colours', () => {
    expect(lerpColor('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
});

describe('keyframes and tweens', () => {
  it('holds a keyframe across its span', () => {
    const layer = createLayer('L');
    layer.keyframes[0].shapes.push(box(0));
    const r = resolve(layer, 10);
    expect(r.key.frame).toBe(0);
    expect(r.tweening).toBe(false);
  });

  it('copies content (with ids) when inserting a keyframe, and tweens shapes by id', () => {
    const layer = createLayer('L');
    layer.keyframes[0].shapes.push(box(0));
    const kf = insertKeyframe(layer, 10);
    expect(kf.shapes[0].id).toBe('b');
    (kf.shapes[0] as BoxShape).x = 100;
    setTween(layer, 0, 'linear');

    const mid = resolve(layer, 5);
    expect(mid.tweening).toBe(true);
    expect((mid.shapes[0] as BoxShape).x).toBeCloseTo(50);
    expect((resolve(layer, 10).shapes[0] as BoxShape).x).toBe(100);
  });

  it('tweens the keyframe transform', () => {
    const layer = createLayer('L');
    const b = insertKeyframe(layer, 4);
    b.transform.x = 40;
    b.transform.rotation = 90;
    setTween(layer, 0, 'linear');
    const t = resolve(layer, 2).transform;
    expect(t.x).toBeCloseTo(20);
    expect(t.rotation).toBeCloseTo(45);
  });

  it('a blank keyframe starts empty', () => {
    const layer = createLayer('L');
    layer.keyframes[0].shapes.push(box(0));
    expect(insertKeyframe(layer, 3, true).shapes).toHaveLength(0);
  });

  it('removing the first keyframe clears it instead', () => {
    const layer = createLayer('L');
    layer.keyframes[0].shapes.push(box(0));
    removeKeyframe(layer, 0);
    expect(layer.keyframes).toHaveLength(1);
    expect(layer.keyframes[0].shapes).toHaveLength(0);
  });

  it('inserts and removes frames', () => {
    const doc = createDoc();
    const layer = doc.layers[0];
    insertKeyframe(layer, 5);
    insertFrame(doc, layer, 2);
    expect(layer.keyframes.map((k) => k.frame)).toEqual([0, 6]);
    removeFrame(layer, 2);
    expect(layer.keyframes.map((k) => k.frame)).toEqual([0, 5]);
    removeFrame(layer, 5);
    expect(layer.keyframes.map((k) => k.frame)).toEqual([0]);
  });
});

describe('geometry', () => {
  it('inverts keyframe transforms', () => {
    const m = transformMatrix({ x: 30, y: -10, rotation: 33, scale: 1.7, alpha: 1, px: 50, py: 20 });
    const p = apply(m, 12, 34);
    const back = apply(invert(m), p.x, p.y);
    expect(back.x).toBeCloseTo(12);
    expect(back.y).toBeCloseTo(34);
  });
});

describe('loading', () => {
  it('repairs and validates project files', () => {
    const doc = normalizeDoc({ layers: [{ name: 'A', keyframes: [{ frame: 70, shapes: [] }] }], frameCount: 10 });
    expect(doc.layers[0].keyframes[0].frame).toBe(0);
    expect(doc.frameCount).toBe(71);
    expect(() => normalizeDoc({})).toThrow();
  });
});
