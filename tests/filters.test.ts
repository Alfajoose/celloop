import { describe, expect, it } from 'vitest';
import { defaultFilter, filterCSS, filterPad, lerpFilters, normFilters, pixelFilterList, stopAt, type GradientBevelFilter } from '../src/effects';

describe('bevel and gradient filters', () => {
  it('survive a file round trip and reject bad values', () => {
    const list = [defaultFilter('bevel'), defaultFilter('gradientGlow'), defaultFilter('gradientBevel')];
    expect(normFilters(JSON.parse(JSON.stringify(list)))).toEqual(list);
    const bad = normFilters([{ kind: 'gradientBevel', type: 'sideways', strength: 99, stops: [{ offset: 2, color: 'red' }] }])!;
    const f = bad[0] as GradientBevelFilter;
    expect(f.type).toBe('inner');
    expect(f.strength).toBe(5);
    expect(f.stops.length).toBe(3); // too few valid stops: the default gradient
  });
  it('are drawn by the pixel pass, not the CSS filter', () => {
    const list = [defaultFilter('bevel'), defaultFilter('blur')];
    expect(pixelFilterList(list).map((f) => f.kind)).toEqual(['bevel']);
    expect(filterCSS(list)).toBe('blur(4px)');
    expect(filterPad([defaultFilter('bevel')])).toBe(5 + 15);
  });
  it('tween their gradient stops', () => {
    const a = defaultFilter('gradientGlow');
    const b = { ...defaultFilter('gradientGlow'), stops: [{ offset: 0, color: '#000000', alpha: 0 }, { offset: 1, color: '#000000', alpha: 0 }] };
    const [m] = lerpFilters([a], [b], 0.5) as GradientBevelFilter[];
    expect(m.stops[1].alpha).toBeCloseTo(0.5);
    expect(m.stops[1].color).toBe('#803300');
  });
  it('looks up stop colours', () => {
    const s = [{ offset: 0, color: '#000000', alpha: 0 }, { offset: 1, color: '#ffffff', alpha: 1 }];
    expect(stopAt(s, 0.5).map((v) => Math.round(v * 100) / 100)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(stopAt(s, -1)[3]).toBe(0);
  });
});
