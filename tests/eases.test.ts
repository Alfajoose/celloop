import { describe, expect, it } from 'vitest';
import { NAMED_EASES, easeBezier, isNamedEase, namedEase } from '../src/eases';
import { easeValue } from '../src/evaluate';
import { cubicBezierEase } from '../src/geometry';
import { defaultTween, normalizeDoc, createDoc } from '../src/model';

describe('named eases', () => {
  it('start at 0 and end at 1', () => {
    for (const e of NAMED_EASES) {
      expect(Math.abs(namedEase(e, 0))).toBeLessThan(1e-3);
      expect(Math.abs(namedEase(e, 1) - 1)).toBeLessThan(1e-3);
      expect(Math.abs(namedEase(e, 1e-9))).toBeLessThan(0.01);
      expect(Math.abs(namedEase(e, 1 - 1e-9) - 1)).toBeLessThan(0.01);
    }
  });
  it('out mirrors in, and inOut is symmetric', () => {
    for (const f of ['power2', 'sine', 'expo', 'back', 'elastic', 'bounce']) {
      for (const p of [0.1, 0.3, 0.7]) {
        expect(namedEase(`${f}.out`, p)).toBeCloseTo(1 - namedEase(`${f}.in`, 1 - p), 9);
        expect(namedEase(`${f}.inOut`, p) + namedEase(`${f}.inOut`, 1 - p)).toBeCloseTo(1, 9);
      }
    }
  });
  it('match the textbook values', () => {
    expect(namedEase('power1.in', 0.5)).toBeCloseTo(0.25);
    expect(namedEase('power4.in', 0.5)).toBeCloseTo(1 / 32);
    expect(namedEase('sine.inOut', 0.5)).toBeCloseTo(0.5);
    expect(namedEase('bounce.out', 1 / 2.75)).toBeCloseTo(1);
    expect(Math.min(...Array.from({ length: 50 }, (_, i) => namedEase('back.in', i / 50)))).toBeLessThan(-0.09); // overshoots
    expect(Math.max(...Array.from({ length: 50 }, (_, i) => namedEase('elastic.out', i / 50)))).toBeGreaterThan(1.1);
  });
  it('Bézier starting points stay close to the curve they stand for', () => {
    for (const e of NAMED_EASES.filter((n) => !/elastic|bounce/.test(n))) {
      const b = easeBezier(e);
      let worst = 0;
      for (let i = 1; i < 20; i++) worst = Math.max(worst, Math.abs(cubicBezierEase(b[0], b[1], b[2], b[3], i / 20) - namedEase(e, i / 20)));
      expect(worst, e).toBeLessThan(0.08);
    }
  });
  it('drive tweens and survive loading', () => {
    expect(easeValue(defaultTween('classic', 'back.out'), 0.5)).toBeCloseTo(namedEase('back.out', 0.5));
    const d = createDoc();
    d.scenes[0].timeline.layers[0].keyframes[0].tween = defaultTween('classic', 'elastic.inOut');
    const back = normalizeDoc(JSON.parse(JSON.stringify(d)));
    expect(back.scenes[0].timeline.layers[0].keyframes[0].tween?.ease).toBe('elastic.inOut');
    expect(isNamedEase('wobble.in')).toBe(false);
  });
});
