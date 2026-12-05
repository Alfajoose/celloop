// CelLoop document model.
//
// A document is a stack of layers. Each layer is a sorted list of keyframes;
// a keyframe "spans" every frame until the next keyframe (or the end of the
// document). A keyframe can carry a tween, which interpolates towards the
// next keyframe: the whole-keyframe transform, plus any shape whose id also
// exists in the next keyframe (F6 copies shapes with their ids, so moving a
// shape on a copied keyframe tweens it).
//
// Frames are 0-based internally and shown 1-based in the UI.

export type Ease = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';

export interface Style {
  stroke: string;
  strokeWidth: number;
  fill: string | null;
}

export interface PathShape {
  id: string;
  kind: 'path';
  /** Flat list of points: [x0, y0, x1, y1, ...] in keyframe-local space. */
  pts: number[];
  closed: boolean;
  style: Style;
}

export interface BoxShape {
  id: string;
  kind: 'rect' | 'ellipse' | 'line';
  x: number;
  y: number;
  /** May be negative (a line or box drawn up/left). */
  w: number;
  h: number;
  style: Style;
}

export type Shape = PathShape | BoxShape;

/** Whole-keyframe transform. (px, py) is the pivot in keyframe-local space. */
export interface Transform {
  x: number;
  y: number;
  rotation: number;
  scale: number;
  alpha: number;
  px: number;
  py: number;
}

export interface Keyframe {
  frame: number;
  shapes: Shape[];
  transform: Transform;
  tween: Ease | null;
}

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  keyframes: Keyframe[];
}

export interface Doc {
  version: 1;
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  frameCount: number;
  /** Bottom-most layer first. */
  layers: Layer[];
}

let counter = 0;
export function uid(prefix = 'id'): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export const identity = (): Transform => ({ x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 });

export const isIdentity = (t: Transform): boolean =>
  t.x === 0 && t.y === 0 && t.rotation === 0 && t.scale === 1 && t.alpha === 1;

export const createKeyframe = (frame: number): Keyframe => ({
  frame,
  shapes: [],
  transform: identity(),
  tween: null,
});

export const createLayer = (name: string): Layer => ({
  id: uid('layer'),
  name,
  visible: true,
  locked: false,
  keyframes: [createKeyframe(0)],
});

export function createDoc(name = 'Untitled'): Doc {
  return {
    version: 1,
    name,
    width: 960,
    height: 540,
    fps: 24,
    background: '#ffffff',
    frameCount: 48,
    layers: [createLayer('Layer 1')],
  };
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

// ---------------------------------------------------------------------------
// Interpolation

export function ease(kind: Ease, t: number): number {
  switch (kind) {
    case 'linear':
      return t;
    case 'easeIn':
      return t * t;
    case 'easeOut':
      return 1 - (1 - t) * (1 - t);
    case 'easeInOut':
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function parseHex(c: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function lerpColor(a: string, b: string, t: number): string {
  const pa = parseHex(a);
  const pb = parseHex(b);
  if (!pa || !pb) return t < 0.5 ? a : b;
  return (
    '#' +
    [0, 1, 2]
      .map((i) => Math.round(lerp(pa[i], pb[i], t)).toString(16).padStart(2, '0'))
      .join('')
  );
}

export function lerpStyle(a: Style, b: Style, t: number): Style {
  return {
    stroke: lerpColor(a.stroke, b.stroke, t),
    strokeWidth: lerp(a.strokeWidth, b.strokeWidth, t),
    fill: a.fill && b.fill ? lerpColor(a.fill, b.fill, t) : t < 0.5 ? a.fill : b.fill,
  };
}

export function lerpTransform(a: Transform, b: Transform, t: number): Transform {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    rotation: lerp(a.rotation, b.rotation, t),
    scale: lerp(a.scale, b.scale, t),
    alpha: lerp(a.alpha, b.alpha, t),
    px: lerp(a.px, b.px, t),
    py: lerp(a.py, b.py, t),
  };
}

/** Interpolate two shapes; returns `a` unchanged when they are not compatible. */
export function lerpShape(a: Shape, b: Shape, t: number): Shape {
  if (a.kind === 'path' && b.kind === 'path') {
    if (a.pts.length !== b.pts.length || a.closed !== b.closed) return a;
    return { ...a, pts: a.pts.map((v, i) => lerp(v, b.pts[i], t)), style: lerpStyle(a.style, b.style, t) };
  }
  if (a.kind !== 'path' && b.kind !== 'path' && a.kind === b.kind) {
    return {
      ...a,
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      w: lerp(a.w, b.w, t),
      h: lerp(a.h, b.h, t),
      style: lerpStyle(a.style, b.style, t),
    };
  }
  return a;
}

// ---------------------------------------------------------------------------
// Queries

/** Index of the keyframe whose span contains `frame`. */
export function keyframeIndexAt(layer: Layer, frame: number): number {
  let idx = 0;
  for (let i = 0; i < layer.keyframes.length; i++) {
    if (layer.keyframes[i].frame <= frame) idx = i;
    else break;
  }
  return idx;
}

export function keyframeAt(layer: Layer, frame: number): Keyframe | undefined {
  return layer.keyframes.find((k) => k.frame === frame);
}

export interface Resolved {
  shapes: Shape[];
  transform: Transform;
  /** The keyframe whose span contains the frame. */
  key: Keyframe;
  /** True when the frame is an in-between of an active tween. */
  tweening: boolean;
}

/** What a layer looks like at `frame`. */
export function resolve(layer: Layer, frame: number): Resolved {
  const i = keyframeIndexAt(layer, frame);
  const a = layer.keyframes[i];
  const b = layer.keyframes[i + 1];
  if (!a.tween || !b || frame <= a.frame) {
    return { shapes: a.shapes, transform: a.transform, key: a, tweening: false };
  }
  const p = ease(a.tween, (frame - a.frame) / (b.frame - a.frame));
  const byId = new Map(b.shapes.map((s) => [s.id, s]));
  return {
    shapes: a.shapes.map((s) => {
      const match = byId.get(s.id);
      return match ? lerpShape(s, match, p) : s;
    }),
    transform: lerpTransform(a.transform, b.transform, p),
    key: a,
    tweening: true,
  };
}

// ---------------------------------------------------------------------------
// Timeline edits (mutate in place)

/**
 * Insert a keyframe at `frame`. A normal keyframe copies what is visible there
 * (keeping shape ids so tweens line up); a blank keyframe starts empty.
 * Returns the existing keyframe if there already is one.
 */
export function insertKeyframe(layer: Layer, frame: number, blank = false): Keyframe {
  const existing = keyframeAt(layer, frame);
  if (existing) return existing;
  const r = resolve(layer, frame);
  const kf: Keyframe = blank
    ? createKeyframe(frame)
    : { frame, shapes: clone(r.shapes), transform: { ...r.transform }, tween: r.key.tween };
  layer.keyframes.push(kf);
  layer.keyframes.sort((x, y) => x.frame - y.frame);
  return kf;
}

/** Turn a keyframe back into a regular frame. The first keyframe is cleared instead. */
export function removeKeyframe(layer: Layer, frame: number): boolean {
  const kf = keyframeAt(layer, frame);
  if (!kf) return false;
  if (frame === 0) {
    kf.shapes = [];
    kf.transform = identity();
    kf.tween = null;
  } else {
    layer.keyframes.splice(layer.keyframes.indexOf(kf), 1);
  }
  return true;
}

/** Insert one frame after `frame` in a layer, pushing later keyframes right. */
export function insertFrame(doc: Doc, layer: Layer, frame: number): void {
  for (const k of layer.keyframes) if (k.frame > frame) k.frame += 1;
  const last = layer.keyframes[layer.keyframes.length - 1];
  doc.frameCount = Math.max(doc.frameCount, last.frame + 1, frame >= doc.frameCount - 1 ? doc.frameCount + 1 : 0);
}

/** Remove the frame at `frame` from a layer, pulling later keyframes left. */
export function removeFrame(layer: Layer, frame: number): void {
  const here = keyframeAt(layer, frame);
  if (here && (frame > 0 || keyframeAt(layer, frame + 1))) {
    layer.keyframes.splice(layer.keyframes.indexOf(here), 1);
  }
  for (const k of layer.keyframes) if (k.frame > frame) k.frame -= 1;
}

/** Set (or clear) the tween on the keyframe whose span contains `frame`. */
export function setTween(layer: Layer, frame: number, kind: Ease | null): void {
  layer.keyframes[keyframeIndexAt(layer, frame)].tween = kind;
}

// ---------------------------------------------------------------------------
// Loading

const EASES: Ease[] = ['linear', 'easeIn', 'easeOut', 'easeInOut'];

/** Validate and repair a parsed project file. Throws on anything unusable. */
export function normalizeDoc(raw: unknown): Doc {
  if (!raw || typeof raw !== 'object') throw new Error('Not a CelLoop project');
  const d = raw as Partial<Doc>;
  if (!Array.isArray(d.layers) || d.layers.length === 0) throw new Error('Project has no layers');
  const num = (v: unknown, fallback: number, lo: number, hi: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(Math.round(v), lo, hi) : fallback;

  const doc: Doc = {
    version: 1,
    name: typeof d.name === 'string' ? d.name : 'Untitled',
    width: num(d.width, 960, 16, 8192),
    height: num(d.height, 540, 16, 8192),
    fps: num(d.fps, 24, 1, 120),
    background: typeof d.background === 'string' ? d.background : '#ffffff',
    frameCount: num(d.frameCount, 48, 1, 10000),
    layers: [],
  };

  for (const l of d.layers) {
    if (!l || !Array.isArray(l.keyframes)) throw new Error('Invalid layer');
    const keyframes = l.keyframes
      .filter((k) => k && typeof k.frame === 'number' && Array.isArray(k.shapes))
      .map((k) => ({
        frame: Math.max(0, Math.round(k.frame)),
        shapes: k.shapes,
        transform: { ...identity(), ...(k.transform ?? {}) },
        tween: k.tween && EASES.includes(k.tween) ? k.tween : null,
      }))
      .sort((a, b) => a.frame - b.frame)
      .filter((k, i, arr) => i === 0 || k.frame !== arr[i - 1].frame);
    if (keyframes.length === 0 || keyframes[0].frame !== 0) keyframes.unshift(createKeyframe(0));
    doc.layers.push({
      id: typeof l.id === 'string' ? l.id : uid('layer'),
      name: typeof l.name === 'string' ? l.name : 'Layer',
      visible: l.visible !== false,
      locked: l.locked === true,
      keyframes,
    });
  }
  const lastKey = Math.max(...doc.layers.map((l) => l.keyframes[l.keyframes.length - 1].frame));
  doc.frameCount = Math.max(doc.frameCount, lastKey + 1);
  return doc;
}
