import { describe, expect, it } from 'vitest';
import {
  cameraMatrix,
  easeValue,
  elementMatrix,
  instanceElapsed,
  layerMatrix,
  lerpColor,
  morphShapes,
  resolveLayer,
  setPivot,
  symbolFrame,
} from '../src/evaluate';
import { apply, cubicBezierEase, invert, resample } from '../src/geometry';
import {
  createDoc,
  createLayer,
  createTimeline,
  defaultFx,
  defaultTween,
  etf,
  insertFrames,
  insertKeyframe,
  moveKeyframe,
  normalizeDoc,
  removeFrame,
  removeKeyframe,
  setTween,
  type InstanceEl,
  type OvalEl,
  type RectEl,
  type SymbolItem,
} from '../src/model';

const rect = (x: number, id = 'r'): RectEl => ({
  id,
  kind: 'rect',
  x,
  y: 0,
  w: 10,
  h: 10,
  radius: 0,
  style: { stroke: '#000000', strokeWidth: 1, fill: '#ff0000' },
});

const oval = (id = 'o'): OvalEl => ({
  id,
  kind: 'oval',
  x: 0,
  y: 0,
  w: 20,
  h: 20,
  start: 0,
  end: 360,
  inner: 0,
  style: { stroke: '#000000', strokeWidth: 1, fill: '#00ff00' },
});

const inst = (symbolId: string, extra: Partial<InstanceEl> = {}): InstanceEl => ({
  id: 'i',
  kind: 'instance',
  symbolId,
  loop: 'loop',
  firstFrame: 0,
  fx: defaultFx(),
  tf: etf(),
  ...extra,
});

const symbol = (type: SymbolItem['type'], frames: number): SymbolItem => ({
  id: 'sym',
  kind: 'symbol',
  name: 'S',
  type,
  folder: '',
  timeline: createTimeline(frames),
});

describe('easing', () => {
  it('starts at 0 and ends at 1', () => {
    for (const ease of ['linear', 'easeIn', 'easeOut', 'easeInOut', 'custom'] as const) {
      const t = defaultTween('classic', ease);
      expect(easeValue(t, 0)).toBeCloseTo(0);
      expect(easeValue(t, 1)).toBeCloseTo(1);
    }
    expect(easeValue(defaultTween('classic', 'easeIn'), 0.5)).toBeLessThan(0.5);
  });

  it('solves custom cubic-bezier curves', () => {
    expect(cubicBezierEase(0, 0, 1, 1, 0.3)).toBeCloseTo(0.3, 3);
    expect(cubicBezierEase(0.42, 0, 1, 1, 0.5)).toBeLessThan(0.5);
  });

  it('interpolates colours', () => {
    expect(lerpColor('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
});

describe('exposure and tweens', () => {
  it('holds a keyframe across its exposure', () => {
    const layer = createLayer('L');
    layer.keyframes[0].elements.push(rect(0));
    const r = resolveLayer(layer, 10);
    expect(r.key.frame).toBe(0);
    expect(r.tweening).toBe(false);
  });

  it('carries content forward on F6 and classic-tweens elements by id', () => {
    const tl = createTimeline(30);
    const layer = tl.layers[0];
    layer.keyframes[0].elements.push(rect(0));
    const kf = insertKeyframe(layer, 10, false, null, tl);
    expect(kf.elements[0].id).toBe('r');
    (kf.elements[0] as RectEl).x = 100;
    setTween(layer, 0, defaultTween());
    expect((resolveLayer(layer, 5).elements[0] as RectEl).x).toBeCloseTo(50);
    expect((resolveLayer(layer, 10).elements[0] as RectEl).x).toBe(100);
  });

  it('tweens element transforms with extra spins', () => {
    const tl = createTimeline(10);
    const layer = tl.layers[0];
    layer.keyframes[0].elements.push({ ...rect(0), tf: etf() });
    const b = insertKeyframe(layer, 4, false, null, tl);
    b.elements[0].tf = { ...etf(40, 0) };
    setTween(layer, 0, { ...defaultTween(), spins: 1 });
    const tf = resolveLayer(layer, 2).elements[0].tf!;
    expect(tf.x).toBeCloseTo(20);
    expect(tf.r).toBeCloseTo(180);
  });

  it('shape-tweens between different shape kinds', () => {
    const m = morphShapes(rect(0), oval(), 0.5);
    expect(m.kind).toBe('path');
    expect(m.closed).toBe(true);
    expect(m.pts.length).toBe(240);
    const tl = createTimeline(10);
    const layer = tl.layers[0];
    layer.keyframes[0].elements.push(rect(0));
    insertKeyframe(layer, 6, true, null, tl).elements.push(oval());
    setTween(layer, 0, defaultTween('shape'));
    expect(resolveLayer(layer, 3).elements[0].kind).toBe('path');
  });

  it('follows a curved motion path', () => {
    const tl = createTimeline(10);
    const layer = tl.layers[0];
    layer.keyframes[0].elements.push({ ...rect(0), tf: etf(0, 0) });
    const b = insertKeyframe(layer, 4, false, null, tl);
    b.elements[0].tf = etf(100, 0);
    setTween(layer, 0, { ...defaultTween('motion'), path: { x: 50, y: 100 } });
    const tf = resolveLayer(layer, 2).elements[0].tf!;
    expect(tf.x).toBeCloseTo(50);
    expect(tf.y).toBeCloseTo(50);
  });

  it('blank keyframes start empty; the first keyframe clears instead of disappearing', () => {
    const tl = createTimeline(10);
    const layer = tl.layers[0];
    layer.keyframes[0].elements.push(rect(0));
    expect(insertKeyframe(layer, 3, true, null, tl).elements).toHaveLength(0);
    removeKeyframe(layer, 0);
    expect(layer.keyframes[0].elements).toHaveLength(0);
  });

  it('inserts, removes and moves frames', () => {
    const tl = createTimeline(10);
    const layer = tl.layers[0];
    insertKeyframe(layer, 5, false, null, tl);
    insertFrames(tl, layer, 2);
    expect(layer.keyframes.map((k) => k.frame)).toEqual([0, 6]);
    expect(tl.frameCount).toBe(11);
    removeFrame(layer, 2);
    expect(layer.keyframes.map((k) => k.frame)).toEqual([0, 5]);
    expect(moveKeyframe(layer, 5, 8)?.frame).toBe(8);
    expect(moveKeyframe(layer, 0, 3)).toBeNull();
    expect(moveKeyframe(layer, 8, 2, true)?.frame).toBe(2);
    expect(layer.keyframes.map((k) => k.frame)).toEqual([0, 2, 8]);
  });
});

describe('symbols', () => {
  it('maps graphic loop modes to symbol frames', () => {
    const sym = symbol('graphic', 4);
    expect(symbolFrame(inst('sym'), sym, 5)).toBe(1);
    expect(symbolFrame(inst('sym', { loop: 'once' }), sym, 9)).toBe(3);
    expect(symbolFrame(inst('sym', { loop: 'single', firstFrame: 2 }), sym, 9)).toBe(2);
    expect(symbolFrame(inst('sym', { loop: 'reverse', firstFrame: 3 }), sym, 1)).toBe(2);
    expect(symbolFrame(inst('sym'), symbol('button', 4), 2)).toBe(0);
    expect(symbolFrame(inst('sym', { loop: 'single' }), symbol('movieclip', 4), 6)).toBe(2);
  });

  it('keeps a graphic running across keyframes that carry it unchanged', () => {
    const tl = createTimeline(20);
    const layer = tl.layers[0];
    layer.keyframes[0].elements.push(inst('sym'));
    insertKeyframe(layer, 5, false, null, tl);
    expect(instanceElapsed(layer, 7, 'i')).toBe(7);
    // Choosing a new pose restarts the count.
    const k2 = insertKeyframe(layer, 10, false, null, tl);
    (k2.elements[0] as InstanceEl).firstFrame = 3;
    expect(instanceElapsed(layer, 12, 'i')).toBe(2);
  });
});

describe('transforms', () => {
  it('moves the pivot without moving the element', () => {
    const tf = { ...etf(10, 20), r: 30, sx: 2, sy: 1.5 };
    const p = apply(elementMatrix(tf), 7, 9);
    setPivot(tf, 50, -40);
    const q = apply(elementMatrix(tf), 7, 9);
    expect(q.x).toBeCloseTo(p.x);
    expect(q.y).toBeCloseTo(p.y);
  });

  it('inverts element matrices', () => {
    const m = elementMatrix({ ...etf(30, -10), r: 33, sx: 1.7, sy: 0.8, kx: 12, px: 50, py: 20 });
    const p = apply(m, 12, 34);
    const back = apply(invert(m), p.x, p.y);
    expect(back.x).toBeCloseTo(12);
    expect(back.y).toBeCloseTo(34);
  });

  it('parenting: a child layer follows its parent after linking', () => {
    const tl = createTimeline(10);
    const arm = tl.layers[0];
    arm.keyframes[0].elements.push({ ...rect(0, 'arm'), tf: etf(0, 0) });
    const hand = createLayer('hand');
    hand.parentId = arm.id;
    hand.parentRest = [1, 0, 0, 1, 0, 0];
    tl.layers.push(hand);
    const k = insertKeyframe(arm, 5, false, null, tl);
    k.elements[0].tf = etf(30, 5);
    const m = layerMatrix(tl, hand, 5);
    expect(m[4]).toBeCloseTo(30);
    expect(m[5]).toBeCloseTo(5);
  });

  it('camera zoom and pan change the composition', () => {
    const doc = createDoc();
    const tl = doc.scenes[0].timeline;
    const cam = createLayer('Camera', 'camera');
    cam.keyframes[0].transform = { x: 100, y: 0, rotation: 0, scale: 2, alpha: 1, px: 0, py: 0 };
    tl.layers.push(cam);
    const m = cameraMatrix(doc, tl, 0)!;
    // The point the camera looks at lands in the centre of the picture.
    const c = apply(m, doc.width / 2 + 100, doc.height / 2);
    expect(c.x).toBeCloseTo(doc.width / 2);
    expect(m[0]).toBeCloseTo(2);
  });

  it('resamples outlines evenly', () => {
    const pts = resample([{ x: 0, y: 0 }, { x: 10, y: 0 }], 11, false);
    expect(pts[5].x).toBeCloseTo(5);
  });
});

describe('loading', () => {
  it('upgrades version 1 projects', () => {
    const doc = normalizeDoc({
      layers: [{ name: 'A', keyframes: [{ frame: 70, shapes: [{ id: 'e', kind: 'ellipse', x: 0, y: 0, w: 5, h: 5, style: {} }], tween: 'easeIn' }] }],
      frameCount: 10,
    });
    const tl = doc.scenes[0].timeline;
    expect(tl.layers[0].keyframes[0].frame).toBe(0);
    expect(tl.layers[0].keyframes[1].elements[0].kind).toBe('oval');
    expect(tl.layers[0].keyframes[1].tween?.ease).toBe('easeIn');
    expect(tl.frameCount).toBe(71);
    expect(() => normalizeDoc({})).toThrow();
  });

  it('round-trips a v2 document', () => {
    const doc = createDoc('X');
    doc.library.push(symbol('movieclip', 3));
    const again = normalizeDoc(JSON.parse(JSON.stringify(doc)));
    expect(again.library[0].kind).toBe('symbol');
    expect(again.scenes[0].name).toBe('Scene 1');
  });
});

describe('classic motion guides', () => {
  const setup = (orient = false) => {
    const tl = createTimeline(11);
    const layer = tl.layers[0];
    const guide = createLayer('Guide', 'guide');
    // An L-shaped stroke: right 100, then down 100 (total length 200).
    guide.keyframes[0].elements = [{ id: 'g', kind: 'path', pts: [0, 0, 100, 0, 100, 100], closed: false, style: { fill: null, stroke: '#000000', strokeWidth: 1 } } as never];
    tl.layers.push(guide);
    layer.guideId = guide.id;
    const inst = (x: number, y: number): InstanceEl => ({ id: 'i', kind: 'instance', symbolId: 's', loop: 'loop', firstFrame: 0, fx: defaultFx(), tf: { ...etf(), x, y } });
    layer.keyframes = [
      { frame: 0, elements: [inst(0, 0)], transform: layer.keyframes[0].transform, tween: { ...defaultTween(), type: 'classic', orient } },
      { frame: 10, elements: [inst(100, 100)], transform: layer.keyframes[0].transform, tween: null },
    ];
    return { tl, layer, guide };
  };

  it('moves the registration point along the guide stroke', () => {
    const { tl, layer } = setup();
    const at = (f: number) => (resolveLayer(layer, f, tl).elements[0] as InstanceEl).tf;
    expect(at(5)).toMatchObject({ x: 100, y: 0 }); // halfway along the path is the corner
    expect(at(3)?.x).toBeCloseTo(60);
    expect(at(8)?.y).toBeCloseTo(60);
    // Without the timeline (or the guide) it tweens straight.
    expect((resolveLayer(layer, 5).elements[0] as InstanceEl).tf).toMatchObject({ x: 50, y: 50 });
  });

  it('turns with the path when orienting to it', () => {
    const { tl, layer } = setup(true);
    expect((resolveLayer(layer, 2, tl).elements[0] as InstanceEl).tf?.r).toBeCloseTo(0);
    expect((resolveLayer(layer, 8, tl).elements[0] as InstanceEl).tf?.r).toBeCloseTo(90);
  });

  it('keeps guides valid when loading', () => {
    const doc = createDoc();
    const { tl, guide } = setup();
    doc.scenes[0].timeline = tl;
    expect(normalizeDoc(JSON.parse(JSON.stringify(doc))).scenes[0].timeline.layers[0].guideId).toBe(guide.id);
    guide.type = 'normal';
    expect(normalizeDoc(JSON.parse(JSON.stringify(doc))).scenes[0].timeline.layers[0].guideId).toBeUndefined();
  });
});

describe('advanced colour effect', () => {
  it('expresses tint and brightness as multipliers and offsets', async () => {
    const { fxToAdv } = await import('../src/model');
    expect(fxToAdv({ ...defaultFx(), tint: '#ff0000', tintAmount: 0.5 })).toEqual([0.5, 0.5, 0.5, 1, 127.5, 0, 0, 0]);
    expect(fxToAdv({ ...defaultFx(), brightness: 0.4 }).map((v) => Math.round(v * 100) / 100)).toEqual([0.6, 0.6, 0.6, 1, 102, 102, 102, 0]);
    expect(fxToAdv({ ...defaultFx(), brightness: -1 })).toEqual([0, 0, 0, 1, 0, 0, 0, 0]);
  });

  it('tweens between an advanced effect and a tint, and survives loading', () => {
    const tl = createTimeline(11);
    const layer = tl.layers[0];
    const inst = (fx: InstanceEl['fx']): InstanceEl => ({ id: 'i', kind: 'instance', symbolId: 's', loop: 'loop', firstFrame: 0, fx, tf: etf() });
    layer.keyframes = [
      { frame: 0, elements: [inst({ ...defaultFx(), adv: [1, 1, 1, 1, 100, 0, 0, 0] })], transform: layer.keyframes[0].transform, tween: defaultTween() },
      { frame: 10, elements: [inst({ ...defaultFx(), tint: '#0000ff', tintAmount: 1 })], transform: layer.keyframes[0].transform, tween: null },
    ];
    expect((resolveLayer(layer, 5).elements[0] as InstanceEl).fx.adv).toEqual([0.5, 0.5, 0.5, 1, 50, 0, 127.5, 0]);
    const doc = createDoc();
    doc.scenes[0].timeline = tl;
    const back = normalizeDoc(JSON.parse(JSON.stringify(doc))).scenes[0].timeline.layers[0].keyframes[0].elements[0] as InstanceEl;
    expect(back.fx.adv).toEqual([1, 1, 1, 1, 100, 0, 0, 0]);
  });
});
