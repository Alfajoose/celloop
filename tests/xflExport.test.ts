import { describe, expect, it } from 'vitest';
import { elementMatrix, resolveLayer } from '../src/evaluate';
import { createDoc, createKeyframe, createLayer, defaultFx, etf, normalizeDoc, type BezierEl, type Doc, type InstanceEl, type Layer, type SymbolItem, type TextEl, type Tween } from '../src/model';
import { outlinePoints } from '../src/shapes';
import { xflToDoc } from '../src/xfl';
import { docToXfl, rgbaOf } from '../src/xflExport';

const tween = (over: Partial<Tween> = {}): Tween => ({ type: 'classic', ease: 'linear', curve: [0.42, 0, 0.58, 1], spins: 0, path: null, orient: false, ...over });

function sample(): Doc {
  const doc = createDoc('Round trip');
  doc.width = 400;
  doc.height = 300;
  doc.fps = 30;
  doc.background = '#336699';
  const sym: SymbolItem = { id: 'sym_ball', kind: 'symbol', name: 'Ball', folder: 'Parts', type: 'graphic', timeline: { frameCount: 6, layers: [createLayer('art')] } };
  sym.timeline.layers[0].keyframes[0].elements = [
    { id: 'r1', kind: 'rect', x: -10, y: -10, w: 20, h: 20, radius: 4, style: { stroke: '#000000', strokeWidth: 2, fill: { type: 'linear', stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff80' }], angle: 30 } } },
  ];
  doc.library.push(sym);
  const tl = doc.scenes[0].timeline;
  tl.frameCount = 20;

  const inst = (id: string, x: number, y: number, extra: Partial<InstanceEl> = {}): InstanceEl => ({ id, kind: 'instance', symbolId: sym.id, loop: 'loop', firstFrame: 0, fx: defaultFx(), tf: { ...etf(x, y), px: 3, py: 4 }, ...extra });

  // Classic tween with an Animate-style ease (exact) and a spin.
  const classic = tl.layers[0];
  classic.name = 'classic';
  classic.keyframes = [
    { ...createKeyframe(0), elements: [inst('a', 10, 20, { fx: { ...defaultFx(), tint: '#00ff00', tintAmount: 0.5, alpha: 0.8 }, filters: [{ kind: 'shadow', on: true, angle: 45, distance: 4, blur: 3, color: '#000000', alpha: 0.5 }], blend: 'multiply', instanceName: 'ball' })], tween: tween({ ease: 'custom', curve: [1 / 3, 1.5 / 3, 2 / 3, 2.5 / 3], spins: 1 }), label: 'go', script: 'stop();' },
    { ...createKeyframe(10), elements: [inst('a', 200, 120, { fx: { ...defaultFx(), tint: '#00ff00', tintAmount: 0.5, alpha: 0.8 }, filters: [{ kind: 'shadow', on: true, angle: 45, distance: 4, blur: 3, color: '#000000', alpha: 0.5 }], blend: 'multiply', instanceName: 'ball' })] },
  ];

  // A GSAP-style ease Animate has no classic equivalent for: written frame by frame.
  const baked = createLayer('baked');
  baked.keyframes = [
    { ...createKeyframe(0), elements: [inst('b', 0, 0, { fx: { ...defaultFx(), adv: [0.5, 1, 1, 1, 100, 0, 0, 0] } })], tween: tween({ ease: 'bounceOut' as Tween['ease'] }) },
    { ...createKeyframe(8), elements: [inst('b', 80, 40, { fx: { ...defaultFx(), adv: [0.5, 1, 1, 1, 100, 0, 0, 0] } })] },
  ];

  // Shapes, text and a shape tween.
  const art = createLayer('art');
  const star: BezierEl = {
    id: 's1',
    kind: 'bezier',
    closed: true,
    nodes: [
      { x: 0, y: 0, ix: 0, iy: 0, ox: 30, oy: -20 },
      { x: 60, y: 0, ix: 60, iy: -20, ox: 60, oy: 0 },
      { x: 30, y: 50, ix: 30, iy: 50, ox: 30, oy: 50 },
    ],
    contours: [[{ x: 20, y: 10, ix: 20, iy: 10, ox: 20, oy: 10 }, { x: 30, y: 30, ix: 30, iy: 30, ox: 30, oy: 30 }, { x: 40, y: 10, ix: 40, iy: 10, ox: 40, oy: 10 }]],
    style: { stroke: '#112233', strokeWidth: 3, fill: '#ffcc00', cap: 'butt', join: 'miter', miter: 4 },
    tf: { ...etf(100, 100), r: 30, sx: 2 },
  };
  const text: TextEl = { id: 't1', kind: 'text', x: 50, y: 200, text: 'Hello\nCelLoop', font: 'Arial', size: 20, color: '#ff000080', bold: true, italic: false, align: 'left', lineHeight: 1.3, tracking: 2 };
  art.keyframes = [{ ...createKeyframe(0), elements: [star, text] }];

  const shapeT = createLayer('shape tween');
  shapeT.keyframes = [
    { ...createKeyframe(0), elements: [{ id: 'o1', kind: 'oval', x: 0, y: 0, w: 40, h: 40, start: 0, end: 360, inner: 0, style: { stroke: '#000000', strokeWidth: 0, fill: '#00ff00' } }], tween: { ...tween(), type: 'shape' } },
    { ...createKeyframe(10), elements: [{ id: 'o1', kind: 'rect', x: 100, y: 0, w: 40, h: 40, radius: 0, style: { stroke: '#000000', strokeWidth: 0, fill: '#0000ff' } }] },
  ];

  // A mask over the classic layer, and a layer moved by its keyframe transform.
  const mask = createLayer('mask', 'mask');
  mask.keyframes[0].elements = [{ id: 'm1', kind: 'rect', x: 0, y: 0, w: 300, h: 200, radius: 0, style: { stroke: '#000000', strokeWidth: 0, fill: '#000000' } }];
  classic.maskId = mask.id;
  const moved = createLayer('moved');
  moved.keyframes = [
    { ...createKeyframe(0), elements: [inst('c', 0, 0)], transform: { x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 }, tween: tween() },
    { ...createKeyframe(5), elements: [inst('c', 0, 0)], transform: { x: 50, y: 10, rotation: 0, scale: 1, alpha: 0.5, px: 0, py: 0 } },
  ];
  // Bottom first.
  tl.layers = [moved, shapeT, art, baked, classic, mask];
  return normalizeDoc(doc);
}

async function roundTrip(doc: Doc) {
  const out = await docToXfl(doc);
  const back = await xflToDoc(out.files, 'Round trip.fla');
  return { out, back: normalizeDoc(back.doc), notes: back.notes };
}

const layer = (d: Doc, name: string) => d.scenes[0].timeline.layers.find((l) => l.name === name) as Layer;
const instAt = (l: Layer, f: number) => resolveLayer(l, f).elements.find((e) => e.kind === 'instance') as InstanceEl;
const close = (a: number[], b: number[], eps = 0.02) => a.every((v, i) => Math.abs(v - b[i]) < eps);

describe('Save as FLA / XFL', () => {
  it('writes an XFL that imports back with the same document settings, layers and library', async () => {
    const doc = sample();
    const { out, back } = await roundTrip(doc);
    expect([...out.files.keys()]).toContain('DOMDocument.xml');
    expect([...out.files.keys()]).toContain('LIBRARY/Parts/Ball.xml');
    expect(back.width).toBe(400);
    expect(back.height).toBe(300);
    expect(back.fps).toBe(30);
    expect(back.background).toBe('#336699');
    const tl = back.scenes[0].timeline;
    expect(tl.frameCount).toBe(20);
    expect(tl.layers.map((l) => l.name)).toEqual(['moved', 'shape tween', 'art', 'baked', 'classic', 'mask']);
    expect(layer(back, 'classic').maskId).toBe(layer(back, 'mask').id);
    const sym = back.library.find((i) => i.kind === 'symbol') as SymbolItem;
    expect(sym.name).toBe('Ball');
    expect(sym.folder).toBe('Parts');
    expect(sym.type).toBe('graphic');
    expect(sym.timeline.frameCount).toBe(6);
  });

  it('keeps classic tweens, eases, labels, scripts and instance effects', async () => {
    const doc = sample();
    const { back } = await roundTrip(doc);
    const a = layer(doc, 'classic'),
      b = layer(back, 'classic');
    expect(b.keyframes.map((k) => k.frame)).toEqual([0, 10]);
    expect(b.keyframes[0].tween?.spins).toBe(1);
    expect(b.keyframes[0].label).toBe('go');
    expect(b.keyframes[0].script).toContain('stop()');
    for (const f of [0, 3, 7, 10]) expect(close(elementMatrix(instAt(b, f).tf), elementMatrix(instAt(a, f).tf))).toBe(true);
    const i = instAt(b, 0);
    expect(i.instanceName).toBe('ball');
    expect(i.blend).toBe('multiply');
    expect(i.fx.tint).toBe('#00ff00');
    expect(i.fx.tintAmount).toBeCloseTo(0.5);
    expect(i.fx.alpha).toBeCloseTo(0.8);
    expect(i.filters?.[0]).toMatchObject({ kind: 'shadow', angle: 45, distance: 4, blur: 3 });
    expect(i.filters?.[0].kind === 'shadow' && i.filters[0].alpha).toBeCloseTo(0.5);
    expect(i.tf?.px).toBeCloseTo(3);
  });

  it('writes eases and layer motion Animate cannot express frame by frame, so they play the same', async () => {
    const doc = sample();
    const { back } = await roundTrip(doc);
    for (const name of ['baked', 'moved']) {
      const a = layer(doc, name),
        b = layer(back, name);
      for (let f = 0; f < 12; f++) {
        const ia = instAt(a, f);
        const ib = instAt(b, f);
        const ka = resolveLayer(a, f).transform;
        const ma = elementMatrix(ia.tf);
        const want = name === 'moved' ? [ma[0], ma[1], ma[2], ma[3], ma[4] + ka.x, ma[5] + ka.y] : ma;
        expect(close(elementMatrix(ib.tf), want), `${name} frame ${f}`).toBe(true);
        if (name === 'moved') expect(ib.fx.alpha).toBeCloseTo(ka.alpha, 2);
      }
    }
    expect(instAt(layer(back, 'baked'), 3).fx.adv).toEqual([0.5, 1, 1, 1, 100, 0, 0, 0]);
  });

  it('keeps shapes in place: fills, holes, strokes, gradients, primitives and text', async () => {
    const doc = sample();
    const { back } = await roundTrip(doc);
    const els = layer(back, 'art').keyframes[0].elements;
    const fill = els.find((e) => e.kind === 'bezier' && e.style.fill) as BezierEl;
    expect(fill.style.fill).toBe('#ffcc00');
    expect(fill.contours?.length).toBe(1);
    const stroke = els.find((e) => e.kind === 'bezier' && !e.style.fill) as BezierEl;
    expect(stroke.style).toMatchObject({ stroke: '#112233', cap: 'butt', join: 'miter', miter: 4 });
    // The bezier was scaled 2x by its transform: the stroke keeps its look.
    expect(stroke.style.strokeWidth).toBeCloseTo(3 * Math.sqrt(2), 1);
    // Same outline, in stage space.
    const src = layer(doc, 'art').keyframes[0].elements[0] as BezierEl;
    const m = elementMatrix(src.tf);
    const bb = (pts: { x: number; y: number }[]) => [Math.min(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y))];
    const want = bb(outlinePoints(src).map((p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] })));
    const got = bb(outlinePoints(fill));
    expect(close(got, want, 0.3)).toBe(true);
    const t = els.find((e) => e.kind === 'text') as TextEl;
    expect(t).toMatchObject({ text: 'Hello\nCelLoop', font: 'Arial', size: 20, bold: true, color: '#ff000080', tracking: 2 });
    expect(t.lineHeight).toBeCloseTo(1.3);
    const tm = elementMatrix(t.tf);
    expect(t.x + tm[4]).toBeCloseTo(50);
    expect(t.y + tm[5]).toBeCloseTo(200);
    // Symbol art: a rounded rectangle primitive with its gradient.
    const sym = back.library.find((i) => i.kind === 'symbol') as SymbolItem;
    const r = sym.timeline.layers[0].keyframes[0].elements[0];
    expect(r).toMatchObject({ kind: 'rect', x: -10, y: -10, w: 20, h: 20, radius: 4 });
    const g = r.kind === 'rect' ? r.style.fill : null;
    expect(g && typeof g === 'object' && g.type === 'linear' && g.angle).toBeCloseTo(30);
    expect(g && typeof g === 'object' && g.type === 'linear' && g.stops[1].color).toBe('#0000ff80');
  });

  it('keeps shape tweens', async () => {
    const { back } = await roundTrip(sample());
    const l = layer(back, 'shape tween');
    expect(l.keyframes.map((k) => k.frame)).toEqual([0, 10]);
    expect(l.keyframes[0].tween?.type).toBe('shape');
  });

  it('reads CelLoop colours', () => {
    expect(rgbaOf('#ff000080')).toEqual({ color: '#FF0000', alpha: 128 / 255 });
    expect(rgbaOf('rgba(0, 128, 255, 0.25)')).toEqual({ color: '#0080FF', alpha: 0.25 });
    expect(rgbaOf('#abc')).toEqual({ color: '#AABBCC', alpha: 1 });
  });
});
