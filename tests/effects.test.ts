import { describe, expect, it } from 'vitest';
import { compositeOp, defaultFilter, filterCSS, lerpFilters, normBlend, normFilters, type Filter } from '../src/effects';
import { lerpElement } from '../src/evaluate';
import { normalizeDoc, createDoc, type InstanceEl } from '../src/model';
import { translateToCreateJS } from '../src/createjs';

describe('Effects', () => {
  it('turns filters into a canvas filter, scaled with the drawing', () => {
    const f: Filter[] = [
      { kind: 'blur', on: true, amount: 4 },
      { kind: 'shadow', on: true, angle: 90, distance: 5, blur: 2, color: '#ff0000', alpha: 0.5 },
      { kind: 'glow', on: true, blur: 3, color: '#00ff00', alpha: 1, strength: 2 },
      { kind: 'adjust', on: true, brightness: 50, contrast: -20, saturation: 0, hue: 90 },
    ];
    expect(filterCSS(f, 2)).toBe('blur(8px) drop-shadow(0px 10px 4px rgba(255,0,0,0.5)) drop-shadow(0px 0px 6px rgba(0,255,0,1)) drop-shadow(0px 0px 6px rgba(0,255,0,1)) brightness(1.5) contrast(0.8) hue-rotate(90deg)');
    expect(filterCSS([{ ...f[0], on: false }])).toBe('');
  });

  it('maps blend modes to composite operations', () => {
    expect(compositeOp(undefined)).toBe('source-over');
    expect(compositeOp('add')).toBe('lighter');
    expect(compositeOp('multiply')).toBe('multiply');
    expect(normBlend('normal')).toBeUndefined();
    expect(normBlend('bogus')).toBeUndefined();
  });

  it('validates filters from files', () => {
    expect(normFilters([{ kind: 'blur', amount: 999 }, { kind: 'nope' }, 4])).toEqual([{ kind: 'blur', on: true, amount: 200 }]);
    expect(normFilters([])).toBeUndefined();
    const d = createDoc('x');
    d.scenes[0].timeline.layers[0].keyframes[0].elements = [{ id: 'i', kind: 'instance', symbolId: 's', loop: 'loop', firstFrame: 0, fx: { alpha: 1, brightness: 0, tint: null, tintAmount: 0 }, filters: [{ kind: 'glow' }], blend: 'screen' } as unknown as InstanceEl];
    const el = normalizeDoc(d).scenes[0].timeline.layers[0].keyframes[0].elements[0] as InstanceEl;
    expect(el.filters).toEqual([defaultFilter('glow')]);
    expect(el.blend).toBe('screen');
  });

  it('tweens matching filter lists', () => {
    const a: Filter[] = [{ kind: 'shadow', on: true, angle: 0, distance: 0, blur: 0, color: '#000000', alpha: 0 }];
    const b: Filter[] = [{ kind: 'shadow', on: true, angle: 90, distance: 10, blur: 4, color: '#ffffff', alpha: 1 }];
    expect(lerpFilters(a, b, 0.5)).toEqual([{ kind: 'shadow', on: true, angle: 45, distance: 5, blur: 2, color: '#808080', alpha: 0.5 }]);
    expect(lerpFilters(a, [defaultFilter('blur')], 0.5)).toBe(a);
    const ia = { id: 'i', kind: 'instance', symbolId: 's', loop: 'loop', firstFrame: 0, fx: { alpha: 1, brightness: 0, tint: null, tintAmount: 0 }, filters: a } as InstanceEl;
    expect((lerpElement(ia, { ...ia, filters: b }, 0.5) as InstanceEl).filters?.[0]).toMatchObject({ distance: 5 });
  });

  it('publishes filters and blend modes to CreateJS', () => {
    const d = createDoc('x');
    d.library.push({ id: 's', kind: 'symbol', name: 'Dot', type: 'movieclip', folder: '', timeline: { frameCount: 1, layers: [{ ...d.scenes[0].timeline.layers[0], id: 'sl', keyframes: [{ ...d.scenes[0].timeline.layers[0].keyframes[0], elements: [] }] }] } });
    d.scenes[0].timeline.layers[0].keyframes[0].elements = [{ id: 'i', kind: 'instance', symbolId: 's', loop: 'loop', firstFrame: 0, fx: { alpha: 1, brightness: 0, tint: null, tintAmount: 0 }, filters: [{ kind: 'blur', on: true, amount: 3 }], blend: 'multiply' } as InstanceEl];
    const { project, report } = translateToCreateJS(normalizeDoc(d));
    expect(project).toContain('clFx:"blur(3px)"');
    expect(project).toContain('compositeOperation:"multiply"');
    expect(project).toMatch(/cl\.fx\(this\.instance\w*\);/);
    expect(report.some((r) => r.startsWith('Filters and blend modes'))).toBe(true);
  });
});
