// Built-in assets (Assets panel): ready-made symbols to drop into a scene.

import { createKeyframe, createTimeline, defaultFx, etf, uid, type Element, type Keyframe, type LibraryItem, type SymbolItem } from './model';

export interface AssetDef {
  id: string;
  name: string;
  kind: 'static' | 'animated';
  description: string;
  build(): { items: SymbolItem[]; main: string };
}

/** Mouth poses used by Frame Picker and Auto Lip-Sync (one labelled frame each). */
export const VISEMES = ['rest', 'A', 'E', 'O', 'U', 'MBP', 'FV', 'L'] as const;

const lip = '#7a2630';
const inside = '#3b0f14';
const teeth = '#ffffff';
const tongue = '#e0707a';

function mouthPose(name: (typeof VISEMES)[number]): Element[] {
  const id = () => uid('e');
  const oval = (x: number, y: number, w: number, h: number, fill: string, stroke = lip, sw = 3): Element => ({ id: id(), kind: 'oval', x, y, w, h, start: 0, end: 360, inner: 0, style: { stroke, strokeWidth: sw, fill }, object: true });
  const line = (x: number, y: number, w: number, h: number, sw = 4): Element => ({ id: id(), kind: 'bezier', closed: false, nodes: [{ x, y, ix: x, iy: y, ox: x + w / 3, oy: y + h }, { x: x + w, y, ix: x + (w * 2) / 3, iy: y + h, ox: x + w, oy: y }], style: { stroke: lip, strokeWidth: sw, fill: null }, object: true });
  switch (name) {
    case 'rest':
      return [line(-28, 0, 56, 6)];
    case 'A':
      return [oval(-26, -18, 52, 38, inside), oval(-12, 6, 24, 10, tongue, tongue, 0)];
    case 'E':
      return [oval(-30, -10, 60, 22, inside), { id: id(), kind: 'rect', x: -22, y: -9, w: 44, h: 7, radius: 3, style: { stroke: teeth, strokeWidth: 0, fill: teeth }, object: true }];
    case 'O':
      return [oval(-15, -17, 30, 34, inside)];
    case 'U':
      return [oval(-10, -10, 20, 20, inside, lip, 4)];
    case 'MBP':
      return [line(-24, 0, 48, 0, 6)];
    case 'FV':
      return [oval(-24, -8, 48, 16, inside), { id: id(), kind: 'rect', x: -18, y: -9, w: 36, h: 8, radius: 2, style: { stroke: teeth, strokeWidth: 0, fill: teeth }, object: true }];
    case 'L':
      return [oval(-24, -14, 48, 28, inside), oval(-8, -12, 16, 12, tongue, tongue, 0)];
  }
}

export function mouthSymbol(): SymbolItem {
  const tl = createTimeline(VISEMES.length, 'Mouth');
  const layer = tl.layers[0];
  layer.keyframes = VISEMES.map((v, i): Keyframe => ({ ...createKeyframe(i), elements: mouthPose(v), label: v }));
  return { id: uid('sym'), kind: 'symbol', name: 'Mouth', type: 'graphic', folder: 'Character', timeline: tl };
}

export function eyesSymbol(): SymbolItem {
  const tl = createTimeline(48, 'Eyes');
  const layer = tl.layers[0];
  const eye = (x: number, open: number): Element[] => [
    { id: `eye${x}`, kind: 'oval', x: x - 14, y: -14 * open, w: 28, h: Math.max(2, 28 * open), start: 0, end: 360, inner: 0, style: { stroke: '#1f1d2b', strokeWidth: 2.5, fill: '#ffffff' }, object: true },
    ...(open > 0.3 ? [{ id: `pupil${x}`, kind: 'oval', x: x - 6, y: -6 * open, w: 12, h: 12 * open, start: 0, end: 360, inner: 0, style: { stroke: '#1f1d2b', strokeWidth: 0, fill: '#1f1d2b' }, object: true } as Element] : []),
  ];
  const pose = (open: number) => [...eye(-24, open), ...eye(24, open)];
  layer.keyframes = [
    { ...createKeyframe(0), elements: pose(1) },
    { ...createKeyframe(40), elements: pose(0.5) },
    { ...createKeyframe(41), elements: pose(0.08) },
    { ...createKeyframe(43), elements: pose(0.5) },
    { ...createKeyframe(44), elements: pose(1) },
  ];
  layer.keyframes[0].label = 'open';
  layer.keyframes[2].label = 'closed';
  return { id: uid('sym'), kind: 'symbol', name: 'Eyes (blink)', type: 'graphic', folder: 'Character', timeline: tl };
}

function headSymbol(mouth: SymbolItem, eyes: SymbolItem): SymbolItem {
  const tl = createTimeline(48, 'Face');
  const face = tl.layers[0];
  face.keyframes[0].elements = [{ id: uid('e'), kind: 'oval', x: -80, y: -95, w: 160, h: 190, start: 0, end: 360, inner: 0, style: { stroke: '#3b2f2f', strokeWidth: 4, fill: '#f6c9a0' }, object: true }];
  const eyesL = { ...createTimeline(1, 'Eyes').layers[0] };
  eyesL.keyframes[0].elements = [{ id: uid('i'), kind: 'instance', symbolId: eyes.id, loop: 'loop', firstFrame: 0, fx: defaultFx(), tf: etf(0, -20) }];
  const mouthL = { ...createTimeline(1, 'Mouth').layers[0] };
  mouthL.keyframes[0].elements = [{ id: uid('i'), kind: 'instance', symbolId: mouth.id, loop: 'single', firstFrame: 0, fx: defaultFx(), tf: etf(0, 45) }];
  tl.layers.push(eyesL, mouthL);
  return { id: uid('sym'), kind: 'symbol', name: 'Head', type: 'graphic', folder: 'Character', timeline: tl };
}

function cloudSymbol(): SymbolItem {
  const tl = createTimeline(1, 'Cloud');
  const puff = (x: number, y: number, r: number): Element => ({ id: uid('e'), kind: 'oval', x: x - r, y: y - r, w: r * 2, h: r * 2, start: 0, end: 360, inner: 0, style: { stroke: '#ffffff', strokeWidth: 0, fill: '#ffffff' } });
  tl.layers[0].keyframes[0].elements = [puff(-50, 10, 30), puff(-15, -10, 40), puff(30, 0, 34), puff(60, 15, 22), { id: uid('e'), kind: 'rect', x: -80, y: 10, w: 160, h: 30, radius: 15, style: { stroke: '#fff', strokeWidth: 0, fill: '#ffffff' } }];
  return { id: uid('sym'), kind: 'symbol', name: 'Cloud', type: 'graphic', folder: 'Props', timeline: tl };
}

function spinnerSymbol(): SymbolItem {
  const tl = createTimeline(24, 'Star');
  const star: Element = { id: 'spin', kind: 'star', x: -40, y: -40, w: 80, h: 80, sides: 5, star: true, depth: 0.45, style: { stroke: '#b36b00', strokeWidth: 3, fill: '#ffcc33' }, object: true, tf: etf(0, 0) };
  const l = tl.layers[0];
  l.keyframes[0].elements = [star];
  l.keyframes[0].tween = { type: 'classic', ease: 'linear', curve: [0.42, 0, 0.58, 1], spins: 1, path: null, orient: false };
  l.keyframes.push({ ...createKeyframe(23), elements: [{ ...star, tf: etf(0, 0) }] });
  return { id: uid('sym'), kind: 'symbol', name: 'Spinning star', type: 'movieclip', folder: 'Props', timeline: tl };
}

function buttonSymbol(): SymbolItem {
  const tl = createTimeline(4, 'Button');
  const l = tl.layers[0];
  const shape = (fill: string, dy = 0): Element[] => [
    { id: uid('e'), kind: 'rect', x: -60, y: -22 + dy, w: 120, h: 44, radius: 22, style: { stroke: '#1d5fa8', strokeWidth: 2, fill }, object: true },
    { id: uid('e'), kind: 'text', x: 0, y: -12 + dy, text: 'Play', font: 'Arial', size: 20, color: '#ffffff', bold: true, italic: false, align: 'center', lineHeight: 1.2, object: true },
  ];
  l.keyframes = [
    { ...createKeyframe(0), elements: shape('#2d8ceb'), label: 'Up' },
    { ...createKeyframe(1), elements: shape('#4aa3ff'), label: 'Over' },
    { ...createKeyframe(2), elements: shape('#1d6fc4', 2), label: 'Down' },
    { ...createKeyframe(3), elements: [{ id: uid('e'), kind: 'rect', x: -60, y: -22, w: 120, h: 44, radius: 22, style: { stroke: '#000', strokeWidth: 0, fill: '#000' } }], label: 'Hit' },
  ];
  return { id: uid('sym'), kind: 'symbol', name: 'Play button', type: 'button', folder: 'Interface', timeline: tl };
}

export const ASSETS: AssetDef[] = [
  { id: 'mouth', name: 'Mouth poses', kind: 'static', description: 'Eight labelled mouth shapes for Frame Picker and Auto Lip-Sync.', build: () => { const m = mouthSymbol(); return { items: [m], main: m.id }; } },
  { id: 'eyes', name: 'Blinking eyes', kind: 'animated', description: 'A pair of eyes that blink every two seconds.', build: () => { const e = eyesSymbol(); return { items: [e], main: e.id }; } },
  { id: 'head', name: 'Talking head', kind: 'animated', description: 'Head with nested blinking eyes and a mouth set.', build: () => { const m = mouthSymbol(); const e = eyesSymbol(); const hd = headSymbol(m, e); return { items: [m, e, hd], main: hd.id }; } },
  { id: 'cloud', name: 'Cloud', kind: 'static', description: 'A soft white cloud.', build: () => { const c = cloudSymbol(); return { items: [c], main: c.id }; } },
  { id: 'spinner', name: 'Spinning star', kind: 'animated', description: 'A movie clip that spins on its own timeline.', build: () => { const s = spinnerSymbol(); return { items: [s], main: s.id }; } },
  { id: 'button', name: 'Play button', kind: 'static', description: 'A button with Up, Over, Down and Hit states.', build: () => { const b = buttonSymbol(); return { items: [b], main: b.id }; } },
];

/** Add an asset's symbols to a library, renaming on clashes. Returns the main symbol id. */
export function addAsset(library: LibraryItem[], def: AssetDef): string {
  const { items, main } = def.build();
  const names = new Set(library.map((i) => i.name));
  for (const it of items) {
    let n = it.name;
    for (let k = 2; names.has(n); k++) n = `${it.name} ${k}`;
    it.name = n;
    names.add(n);
    library.push(it);
  }
  return main;
}
