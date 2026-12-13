// CelLoop document model (format version 2).
//
// A document has scenes and a library. Every timeline (a scene's, or a
// symbol's) is a stack of layers; a layer is a sorted list of keyframes, and a
// keyframe holds *elements* and is "exposed" until the next keyframe (or the
// end of the timeline). Elements are vector shapes, text, bitmaps, groups or
// instances of library symbols, each with an optional transform. Nesting
// instances builds hierarchies (body > head > mouth).
//
// Frames are 0-based internally and shown 1-based in the UI.

import { isNamedEase, type NamedEase } from './eases';
import { normBlend, normFilters, type BlendMode, type Filter } from './effects';
import { normPins } from './warp';

// ---------------------------------------------------------------------------
// Styles

export interface GradientStop {
  offset: number;
  color: string;
}

export interface Gradient {
  type: 'linear' | 'radial';
  stops: GradientStop[];
  /** Angle in degrees for linear gradients. */
  angle: number;
  /** Gradient Transform: centre in the shape's local space (default: the middle of its bounds). */
  cx?: number;
  cy?: number;
  /** Gradient Transform: half the length of a linear gradient, or the radius of a radial one. */
  r?: number;
}

/** Where a gradient sits on a shape with local bounds `b`: centre, half-length/radius and angle (radians). */
export function gradientFrame(fill: Gradient, b: { x: number; y: number; w: number; h: number }): { cx: number; cy: number; r: number; a: number } {
  const a = (fill.angle * Math.PI) / 180;
  const auto = fill.type === 'radial' ? Math.max(b.w, b.h) / 2 : (Math.abs(Math.cos(a)) * b.w + Math.abs(Math.sin(a)) * b.h) / 2;
  return { cx: fill.cx ?? b.x + b.w / 2, cy: fill.cy ?? b.y + b.h / 2, r: Math.max(1e-3, fill.r ?? (auto || 1)), a };
}

/** A bitmap fill (Break Apart of a bitmap, or chosen in the Colour panel): the picture tiles across the shape. */
export interface BitmapFill {
  type: 'bitmap';
  assetId: string;
  /** From the picture (at its library size) to the shape's local space. */
  m: [number, number, number, number, number, number];
}

export type Fill = string | Gradient | BitmapFill | null;

export const isBitmapFill = (f: Fill | undefined): f is BitmapFill => !!f && typeof f === 'object' && f.type === 'bitmap';
export const isGradient = (f: Fill | undefined): f is Gradient => !!f && typeof f === 'object' && f.type !== 'bitmap';
/** A plain colour standing in for any fill (first gradient stop; grey for a bitmap). */
export const fillColor = (f: Fill | undefined, d = '#000000'): string => (typeof f === 'string' ? f : isGradient(f) ? f.stops[0]?.color ?? d : f ? '#808080' : d);

export type StrokeStyle = 'solid' | 'dashed' | 'dotted' | 'rough';

export interface Style {
  stroke: string;
  strokeWidth: number;
  fill: Fill;
  dash?: StrokeStyle;
  /** Line ends; round when missing. */
  cap?: 'round' | 'butt' | 'square';
  /** Corners; round when missing. */
  join?: 'round' | 'miter' | 'bevel';
  /** Miter limit for mitred corners. */
  miter?: number;
}

// ---------------------------------------------------------------------------
// Elements

/** Element transform: local -> parent. Pivot (px, py) is in local space. */
// 3D (see three.ts)
export interface Space3D {
  /** Degrees about the horizontal axis. */
  rx: number;
  /** Degrees about the vertical axis. */
  ry: number;
  /** Depth in pixels (positive: further away). */
  z: number;
}

/** Document perspective: field of view and vanishing point (stage pixels; default the middle). */
export interface Perspective {
  angle: number;
  vx?: number;
  vy?: number;
}

export function normSpace3D(raw: unknown): Space3D | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const n = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0);
  const d = { rx: n(o.rx, -36000, 36000), ry: n(o.ry, -36000, 36000), z: n(o.z, -100000, 100000) };
  return d.rx || d.ry || d.z ? d : undefined;
}

export function normPerspective(raw: unknown): Perspective | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const angle = typeof o.angle === 'number' && Number.isFinite(o.angle) ? Math.min(179, Math.max(1, o.angle)) : 55;
  const p: Perspective = { angle };
  if (typeof o.vx === 'number' && Number.isFinite(o.vx)) p.vx = o.vx;
  if (typeof o.vy === 'number' && Number.isFinite(o.vy)) p.vy = o.vy;
  return p;
}

export interface ETransform {
  x: number;
  y: number;
  r: number;
  sx: number;
  sy: number;
  kx: number;
  ky: number;
  px: number;
  py: number;
}

interface Base {
  id: string;
  tf?: ETransform;
  /** Drawn in Object Drawing mode (kept separate; never merged/cut). */
  object?: boolean;
  /** Regions cut out of this raw shape by shapes merged on top of it. */
  cuts?: Cut[];
  /** Asset Warp pins (local space); frozen pins hold their part of the artwork still. */
  pins?: WarpPin[];
  /** Asset Warp: the undeformed source geometry (see warp.ts). */
  warpRest?: number[];
}

export interface WarpPin {
  /** Posed position. */
  x: number;
  y: number;
  /** Rest position on the undeformed source (defaults to x, y). */
  rx?: number;
  ry?: number;
  frozen?: boolean;
  /** Index of the pin this one hangs from: the two are joined by a bone. */
  parent?: number;
  /** The bone from the parent is hard (moves its artwork rigidly) rather than soft. */
  hard?: boolean;
}

export interface Cut {
  pts: number[];
}

export interface PathEl extends Base {
  kind: 'path';
  /** Flat points [x0, y0, x1, y1, ...]. */
  pts: number[];
  /** Per-point widths (pressure/velocity brushes). Rendered as a filled outline. */
  widths?: number[];
  closed: boolean;
  style: Style;
}

export interface BezierNode {
  x: number;
  y: number;
  /** Incoming and outgoing handles (absolute, local space). */
  ix: number;
  iy: number;
  ox: number;
  oy: number;
}

export interface BezierEl extends Base {
  kind: 'bezier';
  nodes: BezierNode[];
  closed: boolean;
  style: Style;
  /** More closed sub-paths (islands and holes from Combine Objects), filled non-zero with the first. */
  contours?: BezierNode[][];
}

export interface RectEl extends Base {
  kind: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
  style: Style;
}

export interface OvalEl extends Base {
  kind: 'oval';
  x: number;
  y: number;
  w: number;
  h: number;
  /** Start/end angles in degrees (0..360) and inner radius ratio (0..0.99) for primitives. */
  start: number;
  end: number;
  inner: number;
  style: Style;
}

export interface LineEl extends Base {
  kind: 'line';
  x: number;
  y: number;
  w: number;
  h: number;
  style: Style;
}

export interface StarEl extends Base {
  kind: 'star';
  x: number;
  y: number;
  w: number;
  h: number;
  sides: number;
  star: boolean;
  /** Inner radius ratio for stars. */
  depth: number;
  style: Style;
}

export interface TextEl extends Base {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  font: string;
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
  /** Letter spacing (tracking) in pixels. */
  tracking?: number;
}

export type LoopMode = 'loop' | 'once' | 'single' | 'reverse';

export interface ColorFx {
  alpha: number;
  brightness: number;
  tint: string | null;
  tintAmount: number;
  /**
   * Advanced colour effect, as Animate's: [red, green, blue, alpha multipliers
   * (-1..1), red, green, blue, alpha offsets (-255..255)]. When set it replaces
   * brightness and tint; alpha still multiplies.
   */
  adv?: number[];
}

/** The advanced form of any colour effect: multipliers and offsets per channel. */
export function fxToAdv(fx: ColorFx): number[] {
  if (fx.adv) return [...fx.adv];
  const out = [1, 1, 1, 1, 0, 0, 0, 0];
  if (fx.tint && fx.tintAmount > 0) {
    const n = parseInt(fx.tint.slice(1, 7), 16) || 0;
    const k = fx.tintAmount;
    for (let i = 0; i < 3; i++) out[i] = 1 - k;
    [(n >> 16) & 255, (n >> 8) & 255, n & 255].forEach((c, i) => (out[4 + i] = c * k));
  }
  if (fx.brightness) {
    // Brightness is laid over the tinted colour.
    const b = Math.max(-1, Math.min(1, fx.brightness));
    const k = 1 - Math.abs(b);
    for (let i = 0; i < 3; i++) {
      out[i] *= k;
      out[4 + i] = out[4 + i] * k + (b > 0 ? 255 * b : 0);
    }
  }
  return out;
}

/** True when an advanced effect changes nothing. */
export const advIsIdentity = (a: number[]): boolean => a.every((v, i) => Math.abs(v - (i < 4 ? 1 : 0)) < 1e-6);

export interface InstanceEl extends Base {
  kind: 'instance';
  symbolId: string;
  loop: LoopMode;
  firstFrame: number;
  fx: ColorFx;
  instanceName?: string;
  /** Action script run when a button instance is clicked. */
  onClick?: string;
  /** Effects panel: filters, applied in order. */
  filters?: Filter[];
  /** Effects panel: how the instance blends with what is below it. */
  blend?: BlendMode;
  /** 3D Rotation / 3D Translation (movie clips). */
  d3?: Space3D;
}

export interface BitmapEl extends Base {
  kind: 'bitmap';
  assetId: string;
  w: number;
  h: number;
  /** Optional warp mesh: (cols+1)*(rows+1) points, flat. */
  mesh?: { cols: number; rows: number; pts: number[] };
}

export interface GroupEl extends Base {
  kind: 'group';
  children: Element[];
}

/** Eraser marks: cut through the layer's earlier artwork. */
export interface EraseEl extends Base {
  kind: 'erase';
  pts: number[];
  size: number;
}

export type ShapeEl = PathEl | BezierEl | RectEl | OvalEl | LineEl | StarEl;
export type Element = ShapeEl | TextEl | InstanceEl | BitmapEl | GroupEl | EraseEl;
export type ElementKind = Element['kind'];

export const isShape = (e: Element): e is ShapeEl =>
  e.kind === 'path' || e.kind === 'bezier' || e.kind === 'rect' || e.kind === 'oval' || e.kind === 'line' || e.kind === 'star';

// ---------------------------------------------------------------------------
// Timelines

/** The first four are the classic eases; named eases are GSAP-style (see eases.ts). */
export type Ease = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'custom' | NamedEase;

export interface Tween {
  type: 'classic' | 'shape' | 'motion';
  ease: Ease;
  /** cubic-bezier control points for custom easing (Motion Editor). */
  curve: [number, number, number, number];
  /** Extra full rotations (+cw / -ccw) during the tween. */
  spins: number;
  /** Motion tweens: quadratic path control point (parent space), null = straight. */
  path: { x: number; y: number } | null;
  /** Motion tweens: rotate elements to follow the path. */
  orient: boolean;
}

export interface FrameSound {
  assetId: string;
  /** Event: play from this frame. Start: like Event, unless the same sound is already playing. Stop: stop that sound. Stream: follow the playhead. */
  sync: 'event' | 'start' | 'stop' | 'stream';
  loops: number;
}

/** Keyframe-level transform (camera position, layer motion). */
export interface Transform {
  x: number;
  y: number;
  rotation: number;
  scale: number;
  alpha: number;
  px: number;
  py: number;
}

export interface Bone {
  id: string;
  parentId: string | null;
  /** Element moved by this bone (its pivot is the joint). */
  elementId: string;
}

export interface Keyframe {
  frame: number;
  elements: Element[];
  transform: Transform;
  tween: Tween | null;
  label?: string;
  sound?: FrameSound;
  script?: string;
  bones?: Bone[];
  /** Shape hints (layer space): hint i of a shape tween's start keyframe becomes hint i of its end keyframe. */
  hints?: { x: number; y: number }[];
}

export type LayerType = 'normal' | 'folder' | 'mask' | 'guide' | 'audio' | 'camera';

export interface Layer {
  id: string;
  name: string;
  type: LayerType;
  visible: boolean;
  locked: boolean;
  outline: boolean;
  color: string;
  /** Containing folder layer. */
  folderId: string | null;
  /** Mask layer this layer is masked by. */
  maskId: string | null;
  /** Classic motion guide: a guide layer whose first stroke this layer's classic tweens follow. */
  guideId?: string | null;
  /** Parent layer (parenting) and the parent's matrix when linked. */
  parentId: string | null;
  parentRest?: number[];
  collapsed?: boolean;
  /** Mask layers: the mask's brightness (white shows, black hides) sets the opacity, like an Illustrator opacity mask. */
  softMask?: boolean;
  keyframes: Keyframe[];
}

export interface Timeline {
  layers: Layer[];
  frameCount: number;
}

export interface Scene {
  id: string;
  name: string;
  timeline: Timeline;
}

export type SymbolType = 'graphic' | 'movieclip' | 'button';

export interface SymbolItem {
  id: string;
  kind: 'symbol';
  name: string;
  type: SymbolType;
  folder: string;
  timeline: Timeline;
}

export interface BitmapItem {
  id: string;
  kind: 'bitmap';
  name: string;
  folder: string;
  src: string;
  width: number;
  height: number;
}

export interface SoundItem {
  id: string;
  kind: 'sound';
  name: string;
  folder: string;
  src: string;
  duration: number;
  /** Downsampled peak amplitudes (0..1), ~100 per second, for waveforms and lip-sync. */
  peaks: number[];
}

export type LibraryItem = SymbolItem | BitmapItem | SoundItem;

export interface Doc {
  version: 2;
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  scenes: Scene[];
  library: LibraryItem[];
  swatches: string[];
  /** 3D perspective (field of view, vanishing point) for movie clips with 3D rotation or depth. */
  perspective?: Perspective;
}

// ---------------------------------------------------------------------------
// Factories

let counter = 0;
export function uid(prefix = 'id'): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export const identity = (): Transform => ({ x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 });
export const isIdentity = (t: Transform): boolean =>
  t.x === 0 && t.y === 0 && t.rotation === 0 && t.scale === 1 && t.alpha === 1;

export const etf = (x = 0, y = 0): ETransform => ({ x, y, r: 0, sx: 1, sy: 1, kx: 0, ky: 0, px: 0, py: 0 });
export const defaultFx = (): ColorFx => ({ alpha: 1, brightness: 0, tint: null, tintAmount: 0 });

export const defaultTween = (type: Tween['type'] = 'classic', ease: Ease = 'linear'): Tween => ({
  type,
  ease,
  curve: [0.42, 0, 0.58, 1],
  spins: 0,
  path: null,
  orient: false,
});

export const createKeyframe = (frame: number): Keyframe => ({ frame, elements: [], transform: identity(), tween: null });

const LAYER_COLORS = ['#4fc3f7', '#ff8a65', '#aed581', '#ba68c8', '#ffd54f', '#4db6ac', '#f06292', '#9575cd'];
let colorIndex = 0;

export function createLayer(name: string, type: LayerType = 'normal'): Layer {
  colorIndex = (colorIndex + 1) % LAYER_COLORS.length;
  return {
    id: uid('layer'),
    name,
    type,
    visible: true,
    locked: false,
    outline: false,
    color: LAYER_COLORS[colorIndex],
    folderId: null,
    maskId: null,
    parentId: null,
    keyframes: [createKeyframe(0)],
  };
}

export const createTimeline = (frameCount = 1, layerName = 'Layer_1'): Timeline => ({
  layers: [createLayer(layerName)],
  frameCount,
});

export const DEFAULT_SWATCHES = [
  '#000000', '#333333', '#666666', '#999999', '#cccccc', '#ffffff',
  '#ff0000', '#ff7a59', '#ffcc00', '#00cc66', '#00ccff', '#0066ff',
  '#6633ff', '#cc33cc', '#ff3399', '#8b5a2b', '#f5deb3', '#2b1d1d',
];

export function createDoc(name = 'Untitled'): Doc {
  return {
    version: 2,
    name,
    width: 960,
    height: 540,
    fps: 24,
    background: '#ffffff',
    scenes: [{ id: uid('scene'), name: 'Scene 1', timeline: createTimeline(48) }],
    library: [],
    swatches: [...DEFAULT_SWATCHES],
  };
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Deep-copy elements with fresh ids (for paste/duplicate). */
export function reId<T extends Element>(el: T): T {
  const c = clone(el);
  const walk = (e: Element) => {
    e.id = uid('e');
    if (e.kind === 'group') e.children.forEach(walk);
  };
  walk(c);
  return c;
}

// ---------------------------------------------------------------------------
// Library

export function findItem(doc: Doc, id: string): LibraryItem | undefined {
  return doc.library.find((i) => i.id === id);
}

export function findSymbol(doc: Doc, id: string): SymbolItem | undefined {
  const s = findItem(doc, id);
  return s?.kind === 'symbol' ? s : undefined;
}

export function uniqueName(doc: Doc, base: string): string {
  const names = new Set(doc.library.map((i) => i.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** Symbol ids reachable from a symbol (to prevent recursive nesting). */
export function symbolDependsOn(doc: Doc, symbolId: string, target: string, seen = new Set<string>()): boolean {
  if (symbolId === target) return true;
  if (seen.has(symbolId)) return false;
  seen.add(symbolId);
  const s = findSymbol(doc, symbolId);
  if (!s) return false;
  for (const l of s.timeline.layers)
    for (const k of l.keyframes)
      for (const e of walkElements(k.elements))
        if (e.kind === 'instance' && symbolDependsOn(doc, e.symbolId, target, seen)) return true;
  return false;
}

export function* walkElements(els: Element[]): Generator<Element> {
  for (const e of els) {
    yield e;
    if (e.kind === 'group') yield* walkElements(e.children);
  }
}

// ---------------------------------------------------------------------------
// Timeline queries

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

/** Frame labels of a timeline, in order. */
export function labels(tl: Timeline): { name: string; frame: number }[] {
  const out: { name: string; frame: number }[] = [];
  for (const l of tl.layers) for (const k of l.keyframes) if (k.label) out.push({ name: k.label, frame: k.frame });
  return out.sort((a, b) => a.frame - b.frame);
}

// ---------------------------------------------------------------------------
// Timeline edits (mutate in place)

/**
 * Insert a keyframe at `frame`. A normal keyframe carries the visible content
 * forward (shape ids are kept so tweens line up); a blank keyframe starts empty.
 * `resolved` is what is visible there (from evaluate.resolveLayer).
 */
export function insertKeyframe(
  layer: Layer,
  frame: number,
  blank: boolean,
  resolved: { elements: Element[]; transform: Transform } | null,
  tl: Timeline,
): Keyframe {
  const existing = keyframeAt(layer, frame);
  if (existing) return existing;
  const key = layer.keyframes[keyframeIndexAt(layer, frame)];
  const kf: Keyframe = blank
    ? createKeyframe(frame)
    : {
        frame,
        elements: clone(resolved?.elements ?? key.elements),
        transform: { ...(resolved?.transform ?? key.transform) },
        tween: key.tween ? clone(key.tween) : null,
      };
  layer.keyframes.push(kf);
  layer.keyframes.sort((x, y) => x.frame - y.frame);
  if (frame >= tl.frameCount) tl.frameCount = frame + 1;
  return kf;
}

/** Turn a keyframe back into a regular frame. The first keyframe is cleared instead. */
export function removeKeyframe(layer: Layer, frame: number): boolean {
  const kf = keyframeAt(layer, frame);
  if (!kf) return false;
  if (layer.keyframes.indexOf(kf) === 0) {
    kf.elements = [];
    kf.transform = identity();
    kf.tween = null;
    delete kf.sound;
    delete kf.label;
    delete kf.script;
  } else {
    layer.keyframes.splice(layer.keyframes.indexOf(kf), 1);
  }
  return true;
}

/** Insert `count` frames after `frame` in a layer, pushing later keyframes right. */
export function insertFrames(tl: Timeline, layer: Layer, frame: number, count = 1): void {
  for (const k of layer.keyframes) if (k.frame > frame) k.frame += count;
  // Extending an exposure lengthens the timeline so nothing gets pushed off the end.
  tl.frameCount = Math.max(tl.frameCount + count, contentLength(tl));
}

/** Remove `count` frames from the end of a timeline if no keyframe lives there. */
export function trimTimeline(tl: Timeline, count = 1): void {
  tl.frameCount = Math.max(contentLength(tl), tl.frameCount - count, 1);
}

/** Remove the frame at `frame` from a layer, pulling later keyframes left. */
export function removeFrame(layer: Layer, frame: number): void {
  const here = keyframeAt(layer, frame);
  if (here && (frame > 0 || keyframeAt(layer, frame + 1))) {
    layer.keyframes.splice(layer.keyframes.indexOf(here), 1);
  }
  for (const k of layer.keyframes) if (k.frame > frame) k.frame -= 1;
}

/** Move a keyframe to another frame (if free). The first keyframe cannot move. */
export function moveKeyframe(layer: Layer, from: number, to: number, copy = false): Keyframe | null {
  const kf = keyframeAt(layer, from);
  if (!kf || to < 0 || keyframeAt(layer, to)) return null;
  if (!copy && layer.keyframes.indexOf(kf) === 0) return null;
  const target = copy ? clone(kf) : kf;
  target.frame = to;
  if (copy) layer.keyframes.push(target);
  layer.keyframes.sort((a, b) => a.frame - b.frame);
  if (layer.keyframes[0].frame !== 0) layer.keyframes.unshift(createKeyframe(0));
  return target;
}

export function setTween(layer: Layer, frame: number, tween: Tween | null): void {
  layer.keyframes[keyframeIndexAt(layer, frame)].tween = tween;
}

/** Last frame used by any layer of a timeline (+1). */
export function contentLength(tl: Timeline): number {
  let n = 1;
  for (const l of tl.layers) n = Math.max(n, l.keyframes[l.keyframes.length - 1].frame + 1);
  return n;
}

// ---------------------------------------------------------------------------
// Loading & migration

const EASES: Ease[] = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'custom'];
const isEase = (v: unknown): v is Ease => EASES.includes(v as Ease) || isNamedEase(v);
const LAYER_TYPES: LayerType[] = ['normal', 'folder', 'mask', 'guide', 'audio', 'camera'];

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object';
const num = (v: unknown, fallback: number, lo = -Infinity, hi = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);

function normStyle(s: unknown): Style {
  const r = isObj(s) ? s : {};
  const fill = r.fill;
  return {
    stroke: str(r.stroke, '#000000'),
    strokeWidth: num(r.strokeWidth, 1, 0, 500),
    fill:
      typeof fill === 'string' || (isObj(fill) && Array.isArray(fill.stops))
        ? (fill as Fill)
        : isObj(fill) && fill.type === 'bitmap' && typeof fill.assetId === 'string'
          ? { type: 'bitmap', assetId: fill.assetId, m: Array.isArray(fill.m) && fill.m.length === 6 && fill.m.every((v) => typeof v === 'number' && Number.isFinite(v)) ? (fill.m as BitmapFill['m']) : [1, 0, 0, 1, 0, 0] }
          : null,
    dash: (['solid', 'dashed', 'dotted', 'rough'] as const).includes(r.dash as StrokeStyle) ? (r.dash as StrokeStyle) : undefined,
    ...((['butt', 'square'] as const).includes(r.cap as 'butt') ? { cap: r.cap as Style['cap'] } : {}),
    ...((['miter', 'bevel'] as const).includes(r.join as 'miter') ? { join: r.join as Style['join'] } : {}),
    ...(r.join === 'miter' ? { miter: num(r.miter, 3, 1, 60) } : {}),
  };
}

function normElement(raw: unknown): Element | null {
  if (!isObj(raw) || typeof raw.kind !== 'string') return null;
  const e = { ...raw } as Raw;
  e.id = str(e.id, uid('e'));
  if (e.kind === 'ellipse') {
    // v1 shape
    e.kind = 'oval';
  }
  if ('style' in e || ['path', 'bezier', 'rect', 'oval', 'line', 'star'].includes(e.kind as string)) e.style = normStyle(e.style);
  switch (e.kind) {
    case 'path':
      if (!Array.isArray(e.pts)) return null;
      e.closed = e.closed === true;
      break;
    case 'bezier':
      if (!Array.isArray(e.nodes)) return null;
      e.closed = e.closed === true;
      if (Array.isArray(e.contours) && e.contours.every((c) => Array.isArray(c))) e.contours = (e.contours as unknown[][]).filter((c) => c.length > 1);
      else delete e.contours;
      if (Array.isArray(e.contours) && !e.contours.length) delete e.contours;
      break;
    case 'rect':
      e.radius = num(e.radius, 0, 0);
      break;
    case 'oval':
      e.start = num(e.start, 0, 0, 360);
      e.end = num(e.end, 360, 0, 360);
      e.inner = num(e.inner, 0, 0, 0.99);
      break;
    case 'line':
      break;
    case 'star':
      e.sides = num(e.sides, 5, 3, 64);
      e.star = e.star !== false;
      e.depth = num(e.depth, 0.5, 0.05, 1);
      break;
    case 'text':
      e.text = str(e.text, '');
      e.font = str(e.font, 'Arial');
      e.size = num(e.size, 24, 1, 1000);
      e.color = str(e.color, '#000000');
      e.align = ['left', 'center', 'right'].includes(e.align as string) ? e.align : 'left';
      e.lineHeight = num(e.lineHeight, 1.2, 0.5, 5);
      if (e.tracking !== undefined) e.tracking = num(e.tracking, 0, -50, 200);
      if (!e.tracking) delete e.tracking;
      e.bold = e.bold === true;
      e.italic = e.italic === true;
      break;
    case 'instance':
      if (typeof e.symbolId !== 'string') return null;
      e.loop = ['loop', 'once', 'single', 'reverse'].includes(e.loop as string) ? e.loop : 'loop';
      e.firstFrame = num(e.firstFrame, 0, 0);
    {
      const fx: ColorFx = { ...defaultFx(), ...(isObj(e.fx) ? e.fx : {}) };
      const adv: unknown = fx.adv;
      if (Array.isArray(adv) && adv.length === 8 && adv.every((v) => typeof v === 'number' && isFinite(v))) fx.adv = adv.map((v: number, i) => (i < 4 ? Math.max(-1, Math.min(1, v)) : Math.max(-255, Math.min(255, v))));
      else delete fx.adv;
      e.fx = fx;
    }
      e.filters = normFilters(e.filters);
      e.blend = normBlend(e.blend);
      if (!e.filters) delete e.filters;
      if (!e.blend) delete e.blend;
      e.d3 = normSpace3D(e.d3);
      if (!e.d3) delete e.d3;
      break;
    case 'bitmap':
      if (typeof e.assetId !== 'string') return null;
      break;
    case 'group':
      e.children = Array.isArray(e.children) ? (e.children.map(normElement).filter(Boolean) as Element[]) : [];
      break;
    case 'erase':
      if (!Array.isArray(e.pts)) return null;
      e.size = num(e.size, 10, 1);
      break;
    default:
      return null;
  }
  if (e.tf !== undefined) e.tf = { ...etf(), ...(isObj(e.tf) ? e.tf : {}) };
  if (e.pins !== undefined) {
    e.pins = normPins(e.pins);
    if (!e.pins) delete e.pins;
  }
  if (e.warpRest !== undefined && !(Array.isArray(e.warpRest) && e.warpRest.every((v) => typeof v === 'number' && Number.isFinite(v)))) delete e.warpRest;
  return e as unknown as Element;
}

function normTween(t: unknown): Tween | null {
  if (!t) return null;
  // v1: tween was just an ease name.
  if (typeof t === 'string') return isEase(t) ? defaultTween('classic', t) : null;
  if (!isObj(t)) return null;
  const base = defaultTween();
  return {
    type: ['classic', 'shape', 'motion'].includes(t.type as string) ? (t.type as Tween['type']) : 'classic',
    ease: isEase(t.ease) ? t.ease : 'linear',
    curve: Array.isArray(t.curve) && t.curve.length === 4 ? (t.curve.map(Number) as Tween['curve']) : base.curve,
    spins: num(t.spins, 0, -20, 20),
    path: isObj(t.path) ? { x: num(t.path.x, 0), y: num(t.path.y, 0) } : null,
    orient: t.orient === true,
  };
}

function normTimeline(raw: unknown, fallbackLength: number): Timeline {
  const r = isObj(raw) ? raw : {};
  const layers = Array.isArray(r.layers) ? r.layers : [];
  const tl: Timeline = { layers: [], frameCount: num(r.frameCount, fallbackLength, 1, 100000) };
  for (const lr of layers) {
    if (!isObj(lr) || !Array.isArray(lr.keyframes)) continue;
    const keyframes = (lr.keyframes as unknown[])
      .filter(isObj)
      .filter((k) => typeof k.frame === 'number')
      .map((k) => {
        const els = Array.isArray(k.elements) ? k.elements : Array.isArray(k.shapes) ? k.shapes : [];
        const kf: Keyframe = {
          frame: Math.max(0, Math.round(k.frame as number)),
          elements: (els as unknown[]).map(normElement).filter(Boolean) as Element[],
          transform: { ...identity(), ...(isObj(k.transform) ? k.transform : {}) },
          tween: normTween(k.tween),
        };
        if (typeof k.label === 'string' && k.label) kf.label = k.label;
        if (typeof k.script === 'string' && k.script) kf.script = k.script;
        if (isObj(k.sound) && typeof k.sound.assetId === 'string')
          kf.sound = { assetId: k.sound.assetId, sync: (['stream', 'start', 'stop'] as const).includes(k.sound.sync as 'stream') ? (k.sound.sync as FrameSound['sync']) : 'event', loops: num(k.sound.loops, 1, 1, 999) };
        if (Array.isArray(k.bones)) kf.bones = k.bones as Bone[];
        if (Array.isArray(k.hints)) {
          const h = (k.hints as unknown[]).filter((q): q is Raw => isObj(q) && typeof q.x === 'number' && typeof q.y === 'number').slice(0, 26).map((q) => ({ x: q.x as number, y: q.y as number }));
          if (h.length) kf.hints = h;
        }
        return kf;
      })
      .sort((a, b) => a.frame - b.frame)
      .filter((k, i, arr) => i === 0 || k.frame !== arr[i - 1].frame);
    if (keyframes.length === 0 || keyframes[0].frame !== 0) keyframes.unshift(createKeyframe(0));
    const layer = createLayer(str(lr.name, 'Layer'), LAYER_TYPES.includes(lr.type as LayerType) ? (lr.type as LayerType) : 'normal');
    Object.assign(layer, {
      id: str(lr.id, layer.id),
      visible: lr.visible !== false,
      locked: lr.locked === true,
      outline: lr.outline === true,
      color: str(lr.color, layer.color),
      folderId: typeof lr.folderId === 'string' ? lr.folderId : null,
      maskId: typeof lr.maskId === 'string' ? lr.maskId : null,
      parentId: typeof lr.parentId === 'string' ? lr.parentId : null,
      collapsed: lr.collapsed === true,
      keyframes,
    });
    if (lr.softMask === true && layer.type === 'mask') layer.softMask = true;
    if (typeof lr.guideId === 'string' && layer.type === 'normal') layer.guideId = lr.guideId;
    if (Array.isArray(lr.parentRest) && lr.parentRest.length === 6) layer.parentRest = lr.parentRest.map(Number);
    tl.layers.push(layer);
  }
  if (tl.layers.length === 0) tl.layers.push(createLayer('Layer_1'));
  for (const l of tl.layers) if (l.guideId && !tl.layers.some((g) => g.id === l.guideId && g.type === 'guide')) delete l.guideId;
  tl.frameCount = Math.max(tl.frameCount, contentLength(tl));
  return tl;
}

/** Validate, repair and upgrade a parsed project (v1 or v2). Throws on anything unusable. */
export function normalizeDoc(raw: unknown): Doc {
  if (!isObj(raw)) throw new Error('Not a CelLoop project');
  const doc: Doc = {
    version: 2,
    name: str(raw.name, 'Untitled'),
    width: Math.round(num(raw.width, 960, 16, 8192)),
    height: Math.round(num(raw.height, 540, 16, 8192)),
    fps: Math.round(num(raw.fps, 24, 1, 120)),
    background: str(raw.background, '#ffffff'),
    scenes: [],
    library: [],
    swatches: Array.isArray(raw.swatches) ? raw.swatches.filter((s): s is string => typeof s === 'string') : [...DEFAULT_SWATCHES],
  };
  const persp = normPerspective(raw.perspective);
  if (persp) doc.perspective = persp;
  if (Array.isArray(raw.scenes)) {
    for (const s of raw.scenes) {
      if (!isObj(s)) continue;
      doc.scenes.push({ id: str(s.id, uid('scene')), name: str(s.name, 'Scene'), timeline: normTimeline(s.timeline, 1) });
    }
  } else if (Array.isArray(raw.layers)) {
    // v1: one implicit scene
    doc.scenes.push({
      id: uid('scene'),
      name: 'Scene 1',
      timeline: normTimeline({ layers: raw.layers, frameCount: raw.frameCount }, 48),
    });
  }
  if (doc.scenes.length === 0) throw new Error('Project has no scenes');

  if (Array.isArray(raw.library)) {
    for (const it of raw.library) {
      if (!isObj(it) || typeof it.id !== 'string') continue;
      const folder = str(it.folder, '');
      if (it.kind === 'symbol') {
        doc.library.push({
          id: it.id,
          kind: 'symbol',
          name: str(it.name, 'Symbol'),
          type: ['graphic', 'movieclip', 'button'].includes(it.type as string) ? (it.type as SymbolType) : 'graphic',
          folder,
          timeline: normTimeline(it.timeline, 1),
        });
      } else if (it.kind === 'bitmap' && typeof it.src === 'string') {
        doc.library.push({ id: it.id, kind: 'bitmap', name: str(it.name, 'Bitmap'), folder, src: it.src, width: num(it.width, 1, 1), height: num(it.height, 1, 1) });
      } else if (it.kind === 'sound' && typeof it.src === 'string') {
        doc.library.push({
          id: it.id,
          kind: 'sound',
          name: str(it.name, 'Sound'),
          folder,
          src: it.src,
          duration: num(it.duration, 0, 0),
          peaks: Array.isArray(it.peaks) ? it.peaks.map(Number) : [],
        });
      }
    }
  }
  return doc;
}


/**
 * Change the frame rate and keep the same duration in seconds: every keyframe,
 * timeline length and graphic first frame is rescaled. Keyframes that would
 * land on the same frame are pushed apart so none is lost.
 */
export function retimeDoc(doc: Doc, fps: number): void {
  const k = fps / doc.fps;
  if (!Number.isFinite(k) || k <= 0 || k === 1) {
    doc.fps = fps;
    return;
  }
  const map = (f: number) => Math.round(f * k);
  const timelines: Timeline[] = [...doc.scenes.map((s) => s.timeline), ...doc.library.filter((i): i is SymbolItem => i.kind === 'symbol').map((s) => s.timeline)];
  for (const tl of timelines) {
    for (const layer of tl.layers) {
      let last = -1;
      for (const kf of layer.keyframes) {
        kf.frame = Math.max(map(kf.frame), last + 1);
        last = kf.frame;
        for (const el of kf.elements) if (el.kind === 'instance') el.firstFrame = map(el.firstFrame);
      }
    }
    tl.frameCount = Math.max(1, map(tl.frameCount), contentLength(tl));
  }
  doc.fps = fps;
}
