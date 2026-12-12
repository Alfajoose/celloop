import { describe, expect, it } from 'vitest';
import { retime } from '../src/encode';
import { createDoc, etf, normalizeDoc, type Element } from '../src/model';
import { frameSVG } from '../src/svg';

describe('SVG export', () => {
  it('writes shapes, gradients, masks and effects as SVG', () => {
    const d = createDoc('Svg Test');
    const tl = d.scenes[0].timeline;
    const els: Element[] = [
      { id: 'r', kind: 'rect', x: 10, y: 20, w: 30, h: 40, radius: 0, style: { stroke: '#000000', strokeWidth: 2, fill: { type: 'linear', angle: 0, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }, dash: 'dashed' }, tf: etf(5, 0) },
      { id: 't', kind: 'text', x: 0, y: 0, text: 'A < B', font: 'Arial', size: 20, color: '#333333', align: 'left', lineHeight: 1.2, bold: true, italic: false },
    ] as Element[];
    tl.layers[0].keyframes[0].elements = els;
    d.library.push({ id: 's', kind: 'symbol', name: 'S', type: 'movieclip', folder: '', timeline: { frameCount: 1, layers: [{ ...tl.layers[0], id: 'sl', keyframes: [{ ...tl.layers[0].keyframes[0], elements: [els[0]] }] }] } });
    tl.layers[0].keyframes[0].elements.push({ id: 'i', kind: 'instance', symbolId: 's', loop: 'loop', firstFrame: 0, fx: { alpha: 0.5, brightness: 0, tint: '#00ff00', tintAmount: 0.5 }, filters: [{ kind: 'blur', on: true, amount: 2 }], blend: 'multiply', tf: etf(100, 0) } as Element);
    tl.layers.push({ ...tl.layers[0], id: 'mask', name: 'Mask', type: 'mask', keyframes: [{ ...tl.layers[0].keyframes[0], elements: [{ id: 'm', kind: 'oval', x: 0, y: 0, w: 50, h: 50, start: 0, end: 360, inner: 0, style: { stroke: '#000', strokeWidth: 0, fill: '#000' } } as Element] }] });
    tl.layers[0].maskId = 'mask';
    const svg = frameSVG(normalizeDoc(d), d.scenes[0].timeline, 0);
    expect(svg.startsWith('<?xml')).toBe(true);
    expect(svg).toContain(`viewBox="0 0 ${d.width} ${d.height}"`);
    expect(svg).toContain('<linearGradient');
    expect(svg).toContain('stroke-dasharray="6 4"');
    expect(svg).toContain('M10 20L40 20L40 60L10 60Z');
    expect(svg).toContain('transform="matrix(1 0 0 1 5 0)"');
    expect(svg).toContain('A &lt; B');
    expect(svg).toContain('style="mask-type:alpha"');
    expect(svg).toMatch(/<feFlood flood-color="#00ff00" flood-opacity="0.5"/);
    expect(svg).toMatch(/<feGaussianBlur in="r\d+" stdDeviation="2"/);
    expect(svg).toContain('opacity="0.5" filter="url(#');
    expect(svg).toContain('mix-blend-mode:multiply');
    d.scenes[0].timeline.layers[1].softMask = true;
    expect(frameSVG(d, d.scenes[0].timeline, 0)).toContain('style="mask-type:luminance"');
    expect(normalizeDoc(JSON.parse(JSON.stringify(d))).scenes[0].timeline.layers[1].softMask).toBe(true);
    expect(frameSVG(d, d.scenes[0].timeline, 0, { transparent: true })).not.toContain(`fill="${d.background}"`);
  });
});

describe('Video frame rate', () => {
  it('repeats or skips frames to keep timing', () => {
    expect(retime(4, 24, 24)).toEqual([0, 1, 2, 3]);
    expect(retime(24, 24, 12)).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]);
    expect(retime(12, 12, 24)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11]);
    expect(retime(60, 24, 30).length).toBe(75);
  });
});
