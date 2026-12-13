// HTML5 Canvas publishing through CreateJS (EaselJS, TweenJS, SoundJS and
// PreloadJS). The CelLoop document is translated into a `project.js` with one
// `lib.*` MovieClip class per symbol, plus an `index.html` that preloads the
// media and plays the movie.
//
// CelLoop's own evaluator stays the single source of truth: every object's
// state is sampled frame by frame with resolveLayer/layerMatrix, then
// compressed into TweenJS steps. A keyframe span becomes a real Tween.to()
// only when the sampled frames match TweenJS interpolation exactly (checked
// numerically), so anything CreateJS cannot express (shape tweens, motion
// paths, skew tweens, camera moves, parented layers) is baked frame by frame
// instead of drifting.

import { namedEase } from './eases';
import { compositeOp, filterCSS, filterPad, pixelFilterList, pixelFilters } from './effects';
import { projector } from './three';
import createjsSource from 'createjs/builds/1.0.0/createjs.min.js?raw';
import {
  cameraMatrix,
  easeValue,
  elementMatrix,
  findLayer,
  instanceElapsed,
  layerMatrix,
  layerVisible,
  resolveLayer,
  symbolFrame,
} from './evaluate';
import { apply, boundsOfPoints, mul, transformRect, unionRects, type Mat, type Rect } from './geometry';
import { dataUrlBytes } from './media';
import {
  etf,
  findItem,
  findSymbol,
  isBitmapFill,
  advIsIdentity,
  fxToAdv,
  isShape,
  labels as timelineLabels,
  walkElements,
  type BitmapEl,
  type Doc,
  type Element,
  type ETransform,
  type InstanceEl,
  type Layer,
  type ShapeEl,
  type SymbolItem,
  type Timeline,
  type Tween,
  gradientFrame,
} from './model';
import { elementBounds, meshGrid, timelineBounds } from './render';
import { buildShape, isFilledStroke, outlinePoints, type PathSink } from './shapes';

export interface PublishFile {
  path: string;
  data: Uint8Array;
}

export interface CreateJSPublish {
  /** `project.js` source. */
  project: string;
  /** `index.html` source. */
  index: string;
  /** Media files (images/, sounds/). */
  media: PublishFile[];
  /** Compatibility notes, one line each. Empty when everything maps directly. */
  report: string[];
}

export const CREATEJS_LIBRARY = createjsSource;

// ---------------------------------------------------------------------------
// Small code-generation helpers

const ID = [1, 0, 0, 1, 0, 0] as Mat;

/** Number literal rounded for output. */
export function num(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return '0';
  const k = 10 ** digits;
  const r = Math.round(v * k) / k;
  return Object.is(r, -0) ? '0' : String(r);
}

const js = (v: unknown): string =>
  JSON.stringify(v)
    .replace(/</g, '\\u003c')
    .replace(new RegExp('\\u2028', 'g'), '\\u2028')
    .replace(new RegExp('\\u2029', 'g'), '\\u2029');

function identifier(name: string, taken: Set<string>, fallback: string): string {
  let base = name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9_$ ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join('');
  if (!base) base = fallback;
  if (/^[0-9]/.test(base)) base = `_${base}`;
  let out = base;
  for (let i = 2; taken.has(out); i++) out = `${base}_${i}`;
  taken.add(out);
  return out;
}

/** Records path commands as EaselJS Graphics "tiny API" calls, optionally through a matrix. */
class GraphicsWriter implements PathSink {
  parts: string[] = [];
  constructor(private m: Mat | null = null, private dx = 0, private dy = 0) {}
  private p(x: number, y: number): string {
    x += this.dx;
    y += this.dy;
    if (!this.m) return `${num(x)},${num(y)}`;
    const q = apply(this.m, x, y);
    return `${num(q.x)},${num(q.y)}`;
  }
  moveTo(x: number, y: number): void {
    this.parts.push(`.mt(${this.p(x, y)})`);
  }
  lineTo(x: number, y: number): void {
    this.parts.push(`.lt(${this.p(x, y)})`);
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
    this.parts.push(`.qt(${this.p(cx, cy)},${this.p(x, y)})`);
  }
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
    this.parts.push(`.bt(${this.p(c1x, c1y)},${this.p(c2x, c2y)},${this.p(x, y)})`);
  }
  closePath(): void {
    this.parts.push('.cp()');
  }
  add(s: string): void {
    this.parts.push(s);
  }
  toString(): string {
    return `new cjs.Graphics()${this.parts.join('')}`;
  }
}

function withAlpha(color: string, alpha: number): string {
  let m = /^#([0-9a-f]{3})$/i.exec(color);
  if (m) color = `#${m[1].split('').map((c) => c + c).join('')}`;
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (m) {
    const n = parseInt(m[1], 16);
    const a = (m[2] ? parseInt(m[2], 16) / 255 : 1) * alpha;
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${num(a, 4)})`;
  }
  const rgba = /^rgba?\(([^)]+)\)$/i.exec(color);
  if (rgba) {
    const [r, g, b, a = '1'] = rgba[1].split(',').map((s) => s.trim());
    return `rgba(${r},${g},${b},${num(Number(a) * alpha, 4)})`;
  }
  return color;
}

function localBounds(s: ShapeEl): Rect {
  return boundsOfPoints(outlinePoints(s)) ?? { x: 0, y: 0, w: 1, h: 1 };
}

/** EaselJS Graphics source for a shape, drawn like render.ts drawShape. */
export function shapeGraphics(s: ShapeEl): string {
  const g = new GraphicsWriter();
  if (isFilledStroke(s)) {
    g.add(`.f(${js(s.style.stroke)})`);
    buildShape(g, s);
    return g.toString();
  }
  const fill = s.kind === 'line' ? null : s.style.fill;
  if (typeof fill === 'string') g.add(`.f(${js(fill)})`);
  else if (fill?.type === 'bitmap') g.add(`.bf(cl.img(${js(fill.assetId)}),"repeat",cl.bm(${js(fill.assetId)},${fill.m.map((v) => num(v, 4)).join(',')}))`);
  else if (fill) {
    const b = localBounds(s);
    const { cx, cy, r, a } = gradientFrame(fill, b);
    const colors = js(fill.stops.map((st) => st.color));
    const ratios = `[${fill.stops.map((st) => num(Math.min(1, Math.max(0, st.offset)), 4)).join(',')}]`;
    if (fill.type === 'radial') {
      g.add(`.rf(${colors},${ratios},${num(cx)},${num(cy)},0,${num(cx)},${num(cy)},${num(r)})`);
    } else {
      g.add(`.lf(${colors},${ratios},${num(cx - Math.cos(a) * r)},${num(cy - Math.sin(a) * r)},${num(cx + Math.cos(a) * r)},${num(cy + Math.sin(a) * r)})`);
    }
  }
  const w = s.style.strokeWidth;
  const dash = (sw: number) => {
    const k = Math.max(1, sw);
    if (s.style.dash === 'dashed') g.add(`.sd([${num(k * 3)},${num(k * 2)}],0)`);
    else if (s.style.dash === 'dotted') g.add(`.sd([0.01,${num(k * 2)}],0)`);
  };
  if (w > 0) {
    g.add(`.s(${js(s.style.stroke)}).ss(${num(w)},${js(s.style.cap ?? 'round')},${js(s.style.join ?? 'round')}${s.style.join === 'miter' ? `,${num(s.style.miter ?? 3)}` : ''})`);
    dash(w);
  }
  buildShape(g, s);
  if (w > 0 && s.style.dash === 'rough') {
    // Second, lighter pass slightly offset (render.ts draws the same).
    g.add('.ef().es()');
    g.add(`.s(${js(withAlpha(s.style.stroke, 0.5))}).ss(${num(w * 0.6)},"round","round")`);
    dash(w);
    const off = new GraphicsWriter(null, w * 0.35, -w * 0.25);
    buildShape(off, s);
    g.parts.push(...off.parts);
  }
  return g.toString();
}

// ---------------------------------------------------------------------------
// Transforms: CelLoop matrices -> EaselJS display object properties

type Props = Record<string, number>;

const PROP_DEFAULTS: Props = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, skewX: 0, skewY: 0, regX: 0, regY: 0, alpha: 1 };

const DEG = 180 / Math.PI;

function isSimilarity(m: Mat): boolean {
  const det = m[0] * m[3] - m[1] * m[2];
  return det > 0 && Math.abs(m[0] - m[3]) < 1e-9 && Math.abs(m[1] + m[2]) < 1e-9;
}

/** Exact decomposition of any matrix into EaselJS x/y/scale/skew (registration 0). */
export function matrixProps(f: Mat): Props {
  const sx = Math.hypot(f[0], f[1]);
  const sy = Math.hypot(f[2], f[3]);
  const skY = Math.atan2(f[1], f[0]) * DEG;
  const skX = Math.atan2(-f[2], f[3]) * DEG;
  const p: Props = { ...PROP_DEFAULTS, x: f[4], y: f[5], scaleX: sx, scaleY: sy };
  if (Math.abs(skX - skY) < 1e-9) p.rotation = skY;
  else {
    p.skewX = skX;
    p.skewY = skY;
  }
  return p;
}

/**
 * Properties for an element drawn through `outer` (layer, camera) with its own
 * transform and an extra local offset/scale (text baseline, bitmap size). When
 * the outer matrix is a plain rotation+uniform scale and the element has no
 * skew, the result is linear in the element's own transform, so CelLoop tweens
 * map onto TweenJS tweens exactly. Otherwise the matrix is decomposed.
 */
export function elementProps(outer: Mat, tf: ETransform | undefined, dx = 0, dy = 0, kx = 1, ky = 1): Props {
  const t = tf ?? etf();
  if (t.kx === 0 && t.ky === 0 && isSimilarity(outer) && kx > 0 && ky > 0) {
    const s = Math.hypot(outer[0], outer[1]);
    const th = Math.atan2(outer[1], outer[0]) * DEG;
    const o = apply(outer, t.x + t.px, t.y + t.py);
    return {
      ...PROP_DEFAULTS,
      x: o.x,
      y: o.y,
      rotation: th + t.r,
      scaleX: s * t.sx * kx,
      scaleY: s * t.sy * ky,
      regX: (t.px - dx) / kx,
      regY: (t.py - dy) / ky,
    };
  }
  const local: Mat = [kx, 0, 0, ky, dx, dy];
  return matrixProps(mul(mul(outer, elementMatrix(tf)), local));
}

// ---------------------------------------------------------------------------
// Report

class Report {
  private notes = new Map<string, Set<string>>();
  add(message: string, where: string): void {
    let s = this.notes.get(message);
    if (!s) this.notes.set(message, (s = new Set()));
    s.add(where);
  }
  lines(): string[] {
    return [...this.notes.entries()].map(([m, w]) => {
      const list = [...w];
      const shown = list.slice(0, 4).join('; ');
      return `${m} (${shown}${list.length > 4 ? `; +${list.length - 4} more` : ''})`;
    });
  }
}

// ---------------------------------------------------------------------------
// Translation of one timeline into MovieClip constructor code

/** Per-frame state of one display object. */
interface State {
  /** Tweenable numbers. */
  p: Props;
  /** Discrete properties (graphics index, text, startPosition...). Values are JS source. */
  c: Record<string, string>;
  /** Symbol frame shown (graphic instances), for synched prediction. */
  sf?: number;
}

interface SpanInfo {
  start: number;
  end: number;
  tween: Tween | null;
}

interface Obj {
  name: string;
  /** Constructor statements creating the object. */
  decl: string[];
  states: (State | null)[];
  spans: (SpanInfo | null)[];
  /** Graphic instance playback: synched (loop/once) or single-frame. */
  synch?: { len: number; loop: boolean } | 'single';
  /** Statements run after all objects exist (mask assignment, buttons...). */
  after: string[];
  /** Fixed properties that never change (mask shapes stay off-list). */
  fixed?: Record<string, string>;
}

interface Unit {
  /** Name of the MovieClip variable the objects belong to (`this` or a layer clip). */
  owner: string;
  objs: Obj[];
}

interface TlOut {
  decls: string[];
  tweens: string[];
  after: string[];
  actions: Map<number, string[]>;
  labels: { name: string; frame: number }[];
  streams: { id: string; start: number; end: number; loops: number }[];
}

/** Properties and methods of MovieClip (and its bases): object names must not shadow them. */
const RESERVED = new Set(
  (
    'mask alpha x y scaleX scaleY rotation skewX skewY regX regY visible name parent children timeline mode startPosition loop ' +
    'currentFrame paused actionsEnabled autoReset frameBounds framerate labels currentLabel duration totalFrames cursor filters ' +
    'shadow compositeOperation hitArea mouseEnabled mouseChildren tickEnabled tickChildren id stage cacheCanvas cacheID bitmapCache ' +
    'snapToPixel transformMatrix play stop gotoAndPlay gotoAndStop advance draw cache updateCache uncache addChild removeChild ' +
    'getChildAt getChildByName on off dispatchEvent addEventListener removeEventListener initialize constructor prototype toString ' +
    'setTransform getBounds getTransformedBounds hitTest isVisible clone set nominalBounds frame g p'
  ).split(' '),
);

const API_NAMES = ['stop', 'play', 'gotoAndPlay', 'gotoAndStop', 'nextFrame', 'prevFrame', 'trace', 'root', 'playSound', 'stopAllSounds'];

class Translator {
  report = new Report();
  classOf = new Map<string, string>();
  private classNames = new Set<string>(['properties', 'images', 'sounds']);
  private objNames = new Set<string>();
  private graphics: string[] = [];
  private graphicsIndex = new Map<string, number>();
  private boundsCache = new Map<string, Rect | null>();

  constructor(readonly doc: Doc) {}

  className(sym: SymbolItem): string {
    let n = this.classOf.get(sym.id);
    if (!n) this.classOf.set(sym.id, (n = identifier(sym.name, this.classNames, 'Symbol')));
    return n;
  }

  rootName(): string {
    return identifier(this.doc.name, this.classNames, 'Movie');
  }

  /** Symbols reachable from the scenes. */
  usedSymbols(): SymbolItem[] {
    const out: SymbolItem[] = [];
    const seen = new Set<string>();
    const visit = (tl: Timeline) => {
      for (const l of tl.layers)
        for (const k of l.keyframes)
          for (const e of walkElements(k.elements)) {
            if (e.kind !== 'instance' || seen.has(e.symbolId)) continue;
            const s = findSymbol(this.doc, e.symbolId);
            if (!s) continue;
            seen.add(s.id);
            out.push(s);
            visit(s.timeline);
          }
    };
    for (const s of this.doc.scenes) visit(s.timeline);
    return out;
  }

  // --- per-class state -------------------------------------------------------

  private beginClass(): void {
    this.objNames = new Set();
    this.graphics = [];
    this.graphicsIndex = new Map();
  }

  private gref(code: string): string {
    let i = this.graphicsIndex.get(code);
    if (i === undefined) {
      i = this.graphics.length;
      this.graphics.push(code);
      this.graphicsIndex.set(code, i);
    }
    return `g[${i}]`;
  }

  private objName(base: string): string {
    let n = base;
    for (let i = 1; this.objNames.has(n) || RESERVED.has(n); i++) n = `${base}_${i}`;
    this.objNames.add(n);
    return n;
  }

  // --- classes ---------------------------------------------------------------

  /** Source of one `lib.X` class. */
  classSource(name: string, tl: Timeline, kind: 'root' | SymbolItem['type'], where: string): string {
    this.beginClass();
    const parts: TlOut = { decls: [], tweens: [], after: [], actions: new Map(), labels: [], streams: [] };
    let total = tl.frameCount;
    const scenes: { name: string; start: number; n: number; labels: Record<string, number> }[] = [];
    if (kind === 'root') {
      total = this.doc.scenes.reduce((a, s) => a + s.timeline.frameCount, 0);
      let off = 0;
      for (const sc of this.doc.scenes) {
        this.timeline(sc.timeline, off, total, true, sc.name, parts, true);
        const labs: Record<string, number> = {};
        for (const l of timelineLabels(sc.timeline)) if (!(l.name in labs)) labs[l.name] = l.frame;
        scenes.push({ name: sc.name, start: off, n: sc.timeline.frameCount, labels: labs });
        off += sc.timeline.frameCount;
      }
    } else {
      this.timeline(tl, 0, total, false, where, parts, kind === 'movieclip');
    }

    const labels: Record<string, number> = {};
    for (const l of parts.labels) if (!(l.name in labels)) labels[l.name] = l.frame;
    if (kind === 'root') for (const s of scenes) if (!(s.name in labels)) labels[s.name] = s.start;

    const out: string[] = [];
    out.push(`// ${kind === 'root' ? 'Movie' : `${kind === 'movieclip' ? 'Movie clip' : kind === 'button' ? 'Button' : 'Graphic'} symbol`}: ${where.replace(/\n/g, ' ')}`);
    out.push(`(lib.${name} = function(mode, startPosition, loop) {`);
    out.push(`\tif (loop == null) { loop = -1; }`);
    out.push(`\tcjs.MovieClip.call(this, { mode: mode, startPosition: startPosition, loop: loop, labels: ${js(labels)} });`);
    if (kind === 'root') out.push(`\tthis._clScenes = ${js(scenes)};`);
    if (parts.streams.length) out.push(`\tthis._clStreams = ${js(parts.streams)};`);
    if (this.graphics.length) {
      out.push('\tvar g = [');
      out.push(this.graphics.map((s) => `\t\t${s}`).join(',\n'));
      out.push('\t];');
    }
    // Frame actions (scripts and sounds).
    const frames = [...parts.actions.keys()].sort((a, b) => a - b);
    for (const f of frames) {
      out.push(`\tthis.frame_${f} = function() {`);
      for (const line of parts.actions.get(f) ?? []) out.push(`\t\t${line.replace(/\n/g, '\n\t\t')}`);
      out.push('\t};');
    }
    for (const d of parts.decls) out.push(`\t${d.replace(/\n/g, '\n\t')}`);
    for (const a of parts.after) out.push(`\t${a}`);
    if (frames.length) {
      let chain = 'cjs.Tween.get(this)';
      let pos = 0;
      for (const f of frames) {
        chain += `${f - pos ? `.wait(${f - pos})` : ''}.call(this.frame_${f})`;
        pos = f;
      }
      if (total - pos > 0) chain += `.wait(${total - pos})`;
      out.push('\t// Actions');
      out.push(`\tthis.timeline.addTween(${chain});`);
    }
    if (parts.tweens.length === 0) out.push(`\tthis.timeline.addTween(cjs.Tween.get({}).wait(${total}));`);
    for (const t of parts.tweens) out.push(`\t${t}`);
    out.push(`\tthis._renderFirstFrame();`);
    out.push(`}).prototype = p = new cjs.MovieClip();`);
    const b = this.symbolBounds(tl, kind === 'root');
    if (b) out.push(`p.nominalBounds = new cjs.Rectangle(${num(b.x)},${num(b.y)},${num(b.w)},${num(b.h)});`);
    return out.join('\n');
  }

  // --- timelines -------------------------------------------------------------

  /** Layers in drawing order (bottom first), with masked layers placed at their mask. */
  private drawOrder(tl: Timeline): { layer: Layer; mask: Layer | null }[] {
    const out: { layer: Layer; mask: Layer | null }[] = [];
    for (const layer of tl.layers) {
      if (layer.type === 'folder' || layer.type === 'audio' || layer.type === 'camera' || layer.type === 'guide') continue;
      if (!layerVisible(tl, layer)) continue;
      if (layer.maskId && findLayer(tl, layer.maskId)?.type === 'mask') continue;
      if (layer.type === 'mask') {
        for (const m of tl.layers) if (m.maskId === layer.id && layerVisible(tl, m) && m.type !== 'folder' && m.type !== 'audio' && m.type !== 'camera') out.push({ layer: m, mask: layer });
        continue;
      }
      out.push({ layer, mask: null });
    }
    return out;
  }

  private timeline(tl: Timeline, offset: number, total: number, scene: boolean, where: string, out: TlOut, actions: boolean): void {
    const N = tl.frameCount;
    const cams: (Mat | null)[] = [];
    for (let f = 0; f < N; f++) cams.push(scene ? cameraMatrix(this.doc, tl, f) : null);
    if (scene && cams.some((c) => c && cams.some((d) => d && d.some((v, i) => Math.abs(v - c[i]) > 1e-9))))
      this.report.add('Camera moves are baked frame by frame', where);

    // Labels, scripts and sounds.
    for (const l of timelineLabels(tl)) out.labels.push({ name: l.name, frame: l.frame + offset });
    if (actions) {
      const push = (f: number, line: string) => {
        const k = f + offset;
        if (!out.actions.has(k)) out.actions.set(k, []);
        out.actions.get(k)?.push(line);
      };
      if (offset === 0 && scene) push(0, 'if (this.timeline.rawPosition >= this.timeline.duration) cl.stopAll(); // looped back to the start');
      for (const layer of tl.layers)
        layer.keyframes.forEach((kf, i) => {
          if (!kf.sound || kf.frame >= N) return;
          const item = findItem(this.doc, kf.sound.assetId);
          if (item?.kind !== 'sound') return;
          push(kf.frame, kf.sound.sync === 'start' || kf.sound.sync === 'stop' ? `cl.sound(${js(item.id)}, ${kf.sound.loops}, 0, ${js(kf.sound.sync)});` : `cl.sound(${js(item.id)}, ${kf.sound.loops});`);
          if (kf.sound.sync === 'stream') {
            const next = layer.keyframes[i + 1];
            out.streams.push({ id: item.id, start: kf.frame + offset, end: (next ? next.frame : N) + offset, loops: kf.sound.loops });
          }
        });
      for (const layer of tl.layers)
        for (const kf of layer.keyframes) {
          if (!kf.script || kf.frame >= N) continue;
          push(kf.frame, this.script(kf.script, `${where}:${layer.name}:${kf.frame + 1}`, 'this'));
        }
    } else if (tl.layers.some((l) => l.keyframes.some((k) => k.script))) {
      this.report.add('Frame scripts inside graphic and button symbols do not run (same as Test Movie)', where);
    }

    // Display objects, top of the stack first (TweenJS adds them at index 0 in order).
    const order = this.drawOrder(tl).reverse();
    const masks = new Map<string, string>();
    /** Soft masks: the masked layers draw into one clip, composited through the mask's brightness (cl.sm). */
    const soft = new Map<string, string>();
    for (const { layer, mask } of order) {
      let maskName: string | null = null;
      if (mask?.softMask) {
        let lc = soft.get(mask.id);
        if (!lc) {
          lc = this.objName('softMasked');
          const mc = this.objName('softMask');
          soft.set(mask.id, lc);
          this.report.add('Soft masks are composited from cached bitmaps each frame', `${where} › ${mask.name}`);
          out.decls.push(`this.${lc} = new cjs.MovieClip({ mode: "synched", loop: -1 });`, `this.${mc} = new cjs.MovieClip({ mode: "synched", loop: -1 });`);
          const mu = this.layerObjects(tl, mask, cams, `${where} › ${mask.name}`);
          for (const o of mu.objs) {
            out.decls.push(...o.decl, this.tweenSource(o, offset, total, `this.${mc}.timeline`));
            out.after.push(...o.after);
          }
          out.after.push(`cl.sm(this.${lc}, this.${mc});`);
          out.tweens.push(`this.timeline.addTween(cjs.Tween.get(this.${lc}).wait(${total}));`, `this.timeline.addTween(cjs.Tween.get(this.${mc}).wait(${total}));`);
        }
        const unit = this.layerObjects(tl, layer, cams, `${where} › ${layer.name}`);
        for (const o of unit.objs) {
          out.decls.push(...o.decl, this.tweenSource(o, offset, total, `this.${lc}.timeline`));
          out.after.push(...o.after);
        }
        continue;
      }
      if (mask) {
        maskName = masks.get(mask.id) ?? null;
        if (!maskName) {
          maskName = this.maskObject(tl, mask, cams, offset, total, out, `${where} › ${mask.name}`);
          masks.set(mask.id, maskName);
        }
      }
      const unit = this.layerObjects(tl, layer, cams, `${where} › ${layer.name}`);
      const erases = layer.keyframes.some((k) => k.elements.some((e) => e.kind === 'erase'));
      if (erases) {
        // Erasing cuts through the layer only: draw the layer into its own cached clip.
        const lc = this.objName('layerClip');
        this.report.add('Eraser marks are applied in a cached layer clip (bitmap)', `${where} › ${layer.name}`);
        const b = this.layerBounds(tl, layer, cams) ?? { x: 0, y: 0, w: this.doc.width, h: this.doc.height };
        out.decls.push(`this.${lc} = new cjs.MovieClip({ mode: "synched", loop: -1 });`);
        for (const o of unit.objs) {
          out.decls.push(...o.decl);
          out.after.push(...o.after);
        }
        // Erase marks sit above the layer's artwork.
        const tweens = unit.objs.map((o) => this.tweenSource(o, offset, total, `this.${lc}.timeline`));
        for (const t of tweens) out.decls.push(t);
        out.after.push(`cl.live(this.${lc}, ${num(b.x - 4)}, ${num(b.y - 4)}, ${num(b.w + 8)}, ${num(b.h + 8)});`);
        if (maskName) out.after.push(`this.${lc}.mask = this.${maskName};`);
        out.tweens.push(`this.timeline.addTween(cjs.Tween.get(this.${lc}).wait(${total}));`);
        continue;
      }
      for (const o of unit.objs) {
        out.decls.push(...o.decl);
        out.after.push(...o.after);
        if (maskName) out.after.push(`this.${o.name}.mask = this.${maskName};`);
        out.tweens.push(this.tweenSource(o, offset, total, 'this.timeline'));
      }
    }
  }

  /** Mask layer: one off-list Shape whose graphics follow the mask's artwork (fills, in timeline space). */
  private maskObject(tl: Timeline, mask: Layer, cams: (Mat | null)[], offset: number, total: number, out: TlOut, where: string): string {
    const name = this.objName('maskShape');
    const states: (State | null)[] = [];
    for (let f = 0; f < tl.frameCount; f++) {
      const g = new GraphicsWriter();
      const m0 = mul(cams[f] ?? ID, layerMatrix(tl, mask, f));
      const r = resolveLayer(mask, f);
      for (const el of r.elements) this.maskElement(g, el, m0, r.elapsed, mask, f, 0, where);
      const code = g.parts.length ? g.toString() : 'new cjs.Graphics().f("#000").r(-99999,-99999,1,1)';
      states.push({ p: { ...PROP_DEFAULTS }, c: { graphics: this.gref(code) } });
    }
    const o: Obj = { name, decl: [`this.${name} = new cjs.Shape();`, `this.${name}._off = true; // mask shape, never drawn`], states, spans: states.map(() => null), after: [], fixed: { _off: 'true' } };
    out.decls.push(...o.decl);
    out.tweens.push(this.tweenSource(o, offset, total, 'this.timeline'));
    return name;
  }

  private maskElement(g: GraphicsWriter, el: Element, m: Mat, elapsed: number, layer: Layer, frame: number, depth: number, where: string): void {
    if (depth > 12) return;
    const mm = mul(m, elementMatrix(el.tf));
    if (isShape(el)) {
      const filled = isFilledStroke(el) || (el.kind !== 'line' && !!el.style.fill);
      if (!filled) {
        this.report.add('Mask shapes without a fill are ignored (masks use filled areas)', where);
        return;
      }
      const w = new GraphicsWriter(mm);
      buildShape(w, el);
      g.add('.f("#000")');
      g.parts.push(...w.parts);
      return;
    }
    if (el.kind === 'group') {
      for (const c of el.children) this.maskElement(g, c, mm, elapsed, layer, frame, depth + 1, where);
      return;
    }
    if (el.kind === 'instance') {
      const sym = findSymbol(this.doc, el.symbolId);
      if (!sym) return;
      const sf = symbolFrame(el, sym, depth === 0 ? instanceElapsed(layer, frame, el.id) : elapsed);
      for (const l of sym.timeline.layers) {
        if (l.type !== 'normal' || !layerVisible(sym.timeline, l)) continue;
        const r = resolveLayer(l, sf);
        const lm = mul(mm, layerMatrix(sym.timeline, l, sf));
        for (const c of r.elements) this.maskElement(g, c, lm, r.elapsed, l, sf, depth + 1, where);
      }
      return;
    }
    if (el.kind === 'text' || el.kind === 'bitmap') {
      const b = elementBounds({ ...el, tf: undefined } as Element, this.doc);
      if (!b) return;
      this.report.add('Text and bitmaps in mask layers mask by their bounding box', where);
      const w = new GraphicsWriter(mm);
      w.moveTo(b.x, b.y);
      w.lineTo(b.x + b.w, b.y);
      w.lineTo(b.x + b.w, b.y + b.h);
      w.lineTo(b.x, b.y + b.h);
      w.closePath();
      g.add('.f("#000")');
      g.parts.push(...w.parts);
    }
  }

  /** Display objects of one layer, with their per-frame states. */
  private layerObjects(tl: Timeline, layer: Layer, cams: (Mat | null)[], where: string): Unit {
    const N = tl.frameCount;
    // Sample every frame.
    const frames: { key: string; el: Element; m0: Mat; alpha: number; elapsed: number; span: SpanInfo }[][] = [];
    let baked = false;
    for (let f = 0; f < N; f++) {
      const r = resolveLayer(layer, f, tl);
      const lm = layerMatrix(tl, layer, f);
      const m0 = mul(cams[f] ?? ID, lm);
      const next = layer.keyframes[r.keyIndex + 1];
      const span: SpanInfo = { start: r.key.frame, end: next ? next.frame : N, tween: next && r.key.tween ? r.key.tween : null };
      if (span.tween && (span.tween.type === 'shape' || span.tween.path || (layer.guideId && span.tween.type === 'classic'))) baked = true;
      const seen = new Map<string, number>();
      const row: (typeof frames)[number] = [];
      for (const el of r.elements) {
        const n = seen.get(el.id) ?? 0;
        seen.set(el.id, n + 1);
        const elapsed = el.kind === 'instance' ? instanceElapsed(layer, f, el.id) : r.elapsed;
        row.push({ key: n ? `${el.id}#${n}` : el.id, el, m0, alpha: r.transform.alpha, elapsed, span });
      }
      frames.push(row);
    }
    if (baked) this.report.add('Shape tweens and motion-path tweens are baked frame by frame', where);
    if (layer.parentId) this.report.add('Parented layers are baked frame by frame', where);

    const objs = new Map<string, Obj>();
    const orderEdges = new Map<string, Set<string>>();
    for (let f = 0; f < N; f++) {
      const row = frames[f];
      let prevKey: string | null = null;
      for (const item of row) {
        const built = this.state(item.el, item.m0, item.alpha, item.elapsed, where);
        if (!built) continue;
        const key = `${item.key}|${built.ident}`;
        let o = objs.get(key);
        if (!o) {
          o = this.createObject(item.el, built.ident, where);
          o.states = new Array(N).fill(null);
          o.spans = new Array(N).fill(null);
          objs.set(key, o);
        }
        o.states[f] = built.state;
        o.spans[f] = item.span;
        if (prevKey) {
          // prevKey draws below key.
          if (!orderEdges.has(key)) orderEdges.set(key, new Set());
          orderEdges.get(key)?.add(prevKey);
        }
        prevKey = key;
      }
    }
    // Erase marks always draw last (they cut through the layer).
    const keys = [...objs.keys()];
    const sorted = topoTopFirst(keys, orderEdges);
    const erase = sorted.filter((k) => objs.get(k)?.name.startsWith('erase'));
    const rest = sorted.filter((k) => !objs.get(k)?.name.startsWith('erase'));
    return { owner: 'this', objs: [...erase, ...rest].map((k) => objs.get(k) as Obj) };
  }

  /** Identity (what kind of object, for reuse across frames) and the state of an element at a frame. */
  private state(el: Element, m0: Mat, alpha: number, elapsed: number, where: string): { ident: string; state: State } | null {
    switch (el.kind) {
      case 'erase': {
        const g = new GraphicsWriter();
        g.add(`.s("#000").ss(${num(el.size)},"round","round")`);
        for (let i = 0; i < el.pts.length; i += 2) (i ? g.lineTo(el.pts[i], el.pts[i + 1]) : g.moveTo(el.pts[i], el.pts[i + 1]));
        if (el.pts.length === 2) g.lineTo(el.pts[0] + 0.01, el.pts[1]);
        return { ident: 'erase', state: { p: { ...matrixProps(m0), alpha: 1 }, c: { graphics: this.gref(g.toString()) } } };
      }
      case 'path':
      case 'bezier':
      case 'rect':
      case 'oval':
      case 'line':
      case 'star': {
        const code = shapeGraphics(el);
        const p = { ...elementProps(m0, el.tf), alpha };
        if (el.cuts && el.cuts.length) {
          this.report.add('Shapes cut by Merge Drawing are drawn through a cached bitmap', where);
          const cut = new GraphicsWriter();
          for (const c of el.cuts) {
            cut.add('.f("#000")');
            for (let i = 0; i < c.pts.length; i += 2) (i ? cut.lineTo(c.pts[i], c.pts[i + 1]) : cut.moveTo(c.pts[i], c.pts[i + 1]));
            cut.closePath();
          }
          const b = elementBounds({ ...el, tf: undefined } as Element, this.doc) ?? { x: 0, y: 0, w: 1, h: 1 };
          const ident = `cut:${code}|${cut.toString()}|${num(b.x)},${num(b.y)},${num(b.w)},${num(b.h)}`;
          return { ident, state: { p, c: {} } };
        }
        return { ident: 'shape', state: { p, c: { graphics: this.gref(code) } } };
      }
      case 'text': {
        const lh = el.size * el.lineHeight;
        const dy = (el.size * (el.lineHeight - 1)) / 2;
        const p = { ...elementProps(m0, el.tf, el.x, el.y + dy), alpha };
        const font = `${el.italic ? 'italic ' : ''}${el.bold ? 'bold ' : ''}${el.size}px ${JSON.stringify(el.font)}, sans-serif`;
        return { ident: 'text', state: { p, c: { text: js(el.text), font: js(font), color: js(el.color), lineHeight: num(lh), textAlign: js(el.align) } } };
      }
      case 'bitmap': {
        const item = findItem(this.doc, el.assetId);
        if (item?.kind !== 'bitmap') return null;
        if (el.mesh) {
          this.report.add('Asset Warp meshes are drawn as bitmap-filled triangles', where);
          return { ident: 'mesh', state: { p: { ...elementProps(m0, el.tf), alpha }, c: { graphics: this.gref(meshGraphics(el, item.id, item.width, item.height)) } } };
        }
        const kx = el.w / Math.max(1, item.width);
        const ky = el.h / Math.max(1, item.height);
        return { ident: `bitmap:${item.id}`, state: { p: { ...elementProps(m0, el.tf, 0, 0, kx, ky), alpha }, c: {} } };
      }
      case 'group': {
        const ident = `group:${JSON.stringify(el.children)}`;
        if ([...walkElements(el.children)].some((c) => c.kind === 'instance')) this.report.add('Symbols inside groups show a fixed frame', where);
        return { ident, state: { p: { ...elementProps(m0, el.tf), alpha }, c: {} } };
      }
      case 'instance': {
        const sym = findSymbol(this.doc, el.symbolId);
        if (!sym) return null;
        const fx = el.fx;
        // A movie clip in 3D: drawn flat, then laid onto its projected box (cl.p3) with true perspective.
        const d3 = !!el.d3;
        let q3: Props | null = null;
        if (d3) {
          const pad = filterPad(el.filters) + 2;
          const b0 = elementBounds({ ...el, tf: undefined, d3: undefined } as Element, this.doc, elapsed) ?? { x: 0, y: 0, w: 1, h: 1 };
          const b = { x: b0.x - pad, y: b0.y - pad, w: b0.w + pad * 2, h: b0.h + pad * 2 };
          const pr = projector(this.doc, el);
          const q = [pr(b.x, b.y), pr(b.x + b.w, b.y), pr(b.x + b.w, b.y + b.h), pr(b.x, b.y + b.h)];
          q3 = { clBx: b.x, clBy: b.y, clBw: b.w, clBh: b.h };
          q.forEach((v, i) => Object.assign(q3 as Props, { [`clQ${i}x`]: v.x, [`clQ${i}y`]: v.y }));
        }
        const p: Props = { ...(q3 ? { ...matrixProps(m0), ...q3 } : elementProps(m0, el.tf)), alpha: alpha * fx.alpha };
        const live = this.hasFx(el);
        if (live) {
          // Tint, brightness and advanced colour all become multipliers and offsets per channel.
          const a = fxToAdv(fx);
          Object.assign(p, { clRm: a[0], clGm: a[1], clBm: a[2], clAm: a[3], clRo: a[4], clGo: a[5], clBo: a[6], clAo: a[7] });
        }
        const c: Record<string, string> = {};
        const use = this.effectUse(el);
        if (use.filters) {
          c.clFx = js(filterCSS(el.filters, 1));
          c.clPx = JSON.stringify(pixelFilterList(el.filters));
        }
        if (use.blend) c.compositeOperation = js(compositeOp(el.blend));
        let sf: number | undefined;
        if (sym.type === 'graphic') {
          sf = symbolFrame(el, sym, elapsed);
          c.startPosition = String(sf);
        }
        const mode = sym.type === 'graphic' ? (el.loop === 'single' || el.loop === 'reverse' ? 'single' : `synched:${el.loop}`) : 'independent';
        return { ident: `instance:${sym.id}:${mode}:${el.instanceName ?? ''}:${el.onClick ?? ''}:${live ? 'fx' : ''}${use.filters || use.blend ? ':flat' : ''}${d3 ? ':3d' : ''}`, state: { p, c, sf } };
      }
    }
    return null;
  }

  private fxCache = new Map<string, boolean>();
  /** Whether this element id ever carries a tint or brightness (decided per element id). */
  private hasFx(el: InstanceEl): boolean {
    const known = this.fxCache.get(el.id);
    if (known !== undefined) return known;
    let any = false;
    const visit = (tl: Timeline) => {
      for (const l of tl.layers)
        for (const k of l.keyframes)
          for (const e of walkElements(k.elements))
            if (e.kind === 'instance' && e.id === el.id && ((e.fx.tint && e.fx.tintAmount > 0) || e.fx.brightness !== 0 || (e.fx.adv && !advIsIdentity(e.fx.adv)))) any = true;
    };
    for (const s of this.doc.scenes) visit(s.timeline);
    for (const it of this.doc.library) if (it.kind === 'symbol') visit(it.timeline);
    this.fxCache.set(el.id, any);
    return any;
  }

  private effectCache = new Map<string, { filters: boolean; blend: boolean }>();
  /** Whether this element id ever carries filters or a blend mode (decided per element id). */
  private effectUse(el: InstanceEl): { filters: boolean; blend: boolean } {
    const known = this.effectCache.get(el.id);
    if (known) return known;
    const use = { filters: false, blend: false };
    const visit = (tl: Timeline) => {
      for (const l of tl.layers)
        for (const k of l.keyframes)
          for (const e of walkElements(k.elements))
            if (e.kind === 'instance' && e.id === el.id) {
              if (filterCSS(e.filters) || pixelFilterList(e.filters).length) use.filters = true;
              if (e.blend) use.blend = true;
            }
    };
    for (const s of this.doc.scenes) visit(s.timeline);
    for (const it of this.doc.library) if (it.kind === 'symbol') visit(it.timeline);
    this.effectCache.set(el.id, use);
    return use;
  }

  private createObject(el: Element, ident: string, where: string): Obj {
    const after: string[] = [];
    const o: Obj = { name: '', decl: [], states: [], spans: [], after };
    switch (el.kind) {
      case 'erase':
        o.name = this.objName('erase');
        o.decl.push(`this.${o.name} = new cjs.Shape();`, `this.${o.name}.compositeOperation = "destination-out";`);
        break;
      case 'text':
        o.name = this.objName('text');
        o.decl.push(`this.${o.name} = new cjs.Text();`, `this.${o.name}.textBaseline = "top";`);
        break;
      case 'bitmap': {
        if (ident === 'mesh') {
          o.name = this.objName('warp');
          o.decl.push(`this.${o.name} = new cjs.Shape();`);
        } else {
          o.name = this.objName('bitmap');
          o.decl.push(`this.${o.name} = new cjs.Bitmap(cl.img(${js(el.assetId)}));`);
        }
        break;
      }
      case 'group': {
        o.name = this.objName('group');
        o.decl.push(`this.${o.name} = ${this.staticElement({ ...el, tf: undefined }, where)};`);
        break;
      }
      case 'instance': {
        const sym = findSymbol(this.doc, el.symbolId) as SymbolItem;
        const cls = this.className(sym);
        const base = el.instanceName && /^[A-Za-z_$][\w$]*$/.test(el.instanceName) ? el.instanceName : 'instance';
        o.name = this.objName(base);
        let args = '';
        if (sym.type === 'graphic') {
          const single = el.loop === 'single' || el.loop === 'reverse';
          args = single ? `"single", ${Math.round(el.firstFrame)}, 0` : `"synched", ${Math.round(el.firstFrame)}, ${el.loop === 'once' ? 0 : -1}`;
          o.synch = single ? 'single' : { len: Math.max(1, sym.timeline.frameCount), loop: el.loop !== 'once' };
        } else args = `"independent", 0, -1`;
        o.decl.push(`this.${o.name} = new lib.${cls}(${args});`);
        if (el.instanceName) o.decl.push(`this.${o.name}.name = ${js(el.instanceName)};`);
        if (sym.type === 'button') {
          const n = Math.max(1, sym.timeline.frameCount);
          const hasHit = n > 3 && sym.timeline.layers.some((l) => l.keyframes.some((k) => k.frame === 3) && resolveLayer(l, 3).elements.length > 0);
          const click = el.onClick ? this.script(el.onClick, `button ${el.instanceName ?? sym.name}`, 'owner') : null;
          after.push(
            `cl.button(this, this.${o.name}, new lib.${cls}("independent", 0, -1), ${hasHit ? 3 : 0}, ${n}${click ? `, function(owner) {\n\t${click.replace(/\n/g, '\n\t')}\n}` : ''});`,
          );
        }
        if (ident.includes(':fx')) {
          this.report.add('Tint and brightness effects use a ColorFilter on a cached bitmap', where);
          const b = this.symbolBounds(sym.timeline, false) ?? { x: 0, y: 0, w: 1, h: 1 };
          after.push(`cl.live(this.${o.name}, ${num(b.x - 4)}, ${num(b.y - 4)}, ${num(b.w + 8)}, ${num(b.h + 8)}, true);`);
        }
        if (ident.endsWith(':flat')) {
          this.report.add('Filters and blend modes are drawn with the canvas filter and composite properties (browsers without canvas filters show filters off)', where);
          after.push(`cl.fx(this.${o.name});`);
        }
        if (ident.endsWith(':3d')) {
          this.report.add('3D movie clips are drawn in perspective through a projected mesh of the flattened clip', where);
          after.push(`cl.p3(this.${o.name});`);
        }
        break;
      }
      default: {
        if (ident.startsWith('cut:')) {
          const [code, cut, bb] = ident.slice(4).split('|');
          o.name = this.objName('shape');
          o.decl.push(`this.${o.name} = cl.cut(${code}, ${cut}, ${bb});`);
        } else {
          o.name = this.objName('shape');
          o.decl.push(`this.${o.name} = new cjs.Shape();`);
        }
      }
    }
    return o;
  }

  /** Expression creating a static display object for an element (group contents). */
  private staticElement(el: Element, where: string, depth = 0): string {
    const tf = (props: Props) => {
      const p = Object.entries(props).filter(([k, v]) => PROP_DEFAULTS[k] !== v);
      return p.length ? `cl.set(%, {${p.map(([k, v]) => `${k}:${num(v, 5)}`).join(',')}})` : '%';
    };
    const wrap = (expr: string, props: Props) => tf(props).replace('%', expr);
    if (depth > 12) return 'new cjs.Container()';
    if (isShape(el)) return wrap(`new cjs.Shape(${shapeGraphics(el)})`, elementProps(ID, el.tf));
    switch (el.kind) {
      case 'group':
        return wrap(`cl.group([${el.children.filter((c) => c.kind !== 'erase').map((c) => this.staticElement(c, where, depth + 1)).join(', ')}])`, elementProps(ID, el.tf));
      case 'text': {
        if (el.tracking) this.report.add('Letter spacing is not kept by CreateJS text', where);
        const dy = (el.size * (el.lineHeight - 1)) / 2;
        const font = `${el.italic ? 'italic ' : ''}${el.bold ? 'bold ' : ''}${el.size}px ${JSON.stringify(el.font)}, sans-serif`;
        return wrap(`cl.text(${js(el.text)}, ${js(font)}, ${js(el.color)}, ${num(el.size * el.lineHeight)}, ${js(el.align)})`, elementProps(ID, el.tf, el.x, el.y + dy));
      }
      case 'bitmap': {
        const item = findItem(this.doc, el.assetId);
        if (item?.kind !== 'bitmap') return 'new cjs.Container()';
        if (el.mesh) return wrap(`new cjs.Shape(${meshGraphics(el, item.id, item.width, item.height)})`, elementProps(ID, el.tf));
        return wrap(`new cjs.Bitmap(cl.img(${js(item.id)}))`, elementProps(ID, el.tf, 0, 0, el.w / Math.max(1, item.width), el.h / Math.max(1, item.height)));
      }
      case 'instance': {
        const sym = findSymbol(this.doc, el.symbolId);
        if (!sym) return 'new cjs.Container()';
        const args = sym.type === 'graphic' ? `"single", ${symbolFrame(el, sym, 0)}, 0` : '"independent", 0, -1';
        return wrap(`new lib.${this.className(sym)}(${args})`, { ...elementProps(ID, el.tf), alpha: el.fx.alpha });
      }
    }
    return 'new cjs.Container()';
  }

  // --- tween emission --------------------------------------------------------

  /** TweenJS chain for one object over the whole clip (`offset` frames before, padding after). */
  tweenSource(o: Obj, offset: number, total: number, timeline: string): string {
    const N = o.states.length;
    let chain = `cjs.Tween.get(this.${o.name})`;
    const cur: Record<string, string> = {};
    let wait = 0;
    const flush = () => {
      if (wait > 0) chain += `.wait(${wait})`;
      wait = 0;
    };
    const fixed = o.fixed ?? {};
    /** Set properties instantly (a zero-length step); `force` keys are written even when unchanged. */
    const stepTo = (vals: Record<string, string>, force: string[] = []) => {
      const all = { ...vals, ...fixed };
      const diff = Object.entries(all).filter(([k, v]) => cur[k] !== v || force.includes(k));
      if (!diff.length) return;
      flush();
      for (const [k, v] of diff) cur[k] = v;
      chain += `.to({${diff.map(([k, v]) => `${k}:${v}`).join(',')}},0)`;
    };
    const digits = (k: string) => (k.startsWith('scale') ? 5 : 4);
    const fullState = (s: State): Record<string, string> => {
      const out: Record<string, string> = { _off: 'false' };
      for (const [k, v] of Object.entries(s.p)) out[k] = num(v, digits(k));
      return { ...out, ...s.c };
    };
    // A synched graphic restarts its count at every step, so each step states its frame.
    const force = o.synch && o.synch !== 'single' ? ['startPosition'] : [];
    if (offset > 0) {
      stepTo({ _off: 'true' });
      wait += offset;
    }
    let f = 0;
    while (f < N) {
      const s = o.states[f];
      if (!s) {
        let k = f;
        while (k < N && !o.states[k]) k++;
        stepTo({ _off: 'true' });
        wait += k - f;
        f = k;
        continue;
      }
      const span = o.spans[f];
      if (span && span.tween && span.start === f && span.end - f >= 2 && span.end <= N) {
        const end = this.nativeTween(o, f, span.end, span.tween);
        if (end) {
          stepTo(fullState(s), force);
          const target: Record<string, string> = {};
          for (const [k, v] of Object.entries(end)) target[k] = num(v, digits(k));
          const diff = Object.entries(target).filter(([k, v]) => cur[k] !== v);
          if (diff.length) {
            flush();
            for (const [k, v] of diff) cur[k] = v;
            chain += `.to({${diff.map(([k, v]) => `${k}:${v}`).join(',')}},${span.end - f}${easeSource(span.tween)})`;
          } else wait += span.end - f;
          f = span.end;
          continue;
        }
      }
      // Hold for as long as nothing changes (a synched graphic may keep playing).
      let k = f + 1;
      while (k < N && o.states[k] && sameState(o, f, k)) k++;
      stepTo(fullState(s), force);
      wait += k - f;
      f = k;
    }
    const tail = total - offset - N;
    if (tail > 0) {
      stepTo({ _off: 'true' });
      wait += tail;
    }
    flush();
    return `${timeline}.addTween(${chain});`;
  }

  /** End values of a TweenJS tween reproducing frames [f, end) exactly, or null. */
  private nativeTween(o: Obj, f: number, end: number, tw: Tween): Props | null {
    const s0 = o.states[f] as State;
    const d = end - f;
    const keys = Object.keys(s0.p);
    let ref = -1;
    let refE = 0;
    for (let k = f + 1; k < end; k++) {
      const s = o.states[k];
      if (!s || !this.contentSame(o, f, k)) return null;
      if (Object.keys(s.p).length !== keys.length) return null;
      const e = easeValue(tw, (k - f) / d);
      if (Math.abs(e) > 1e-6) {
        ref = k;
        refE = e;
      }
    }
    if (ref < 0) return null;
    const sRef = o.states[ref] as State;
    const out: Props = {};
    for (const key of keys) out[key] = s0.p[key] + (sRef.p[key] - s0.p[key]) / refE;
    for (let k = f + 1; k < end; k++) {
      const s = o.states[k] as State;
      const e = easeValue(tw, (k - f) / d);
      for (const key of keys) {
        const want = s0.p[key] + (out[key] - s0.p[key]) * e;
        const tol = 1e-4 * Math.max(1, Math.abs(out[key]), Math.abs(s0.p[key]));
        if (Math.abs(want - s.p[key]) > tol) return null;
      }
    }
    return out;
  }

  private contentSame(o: Obj, f: number, k: number): boolean {
    const a = o.states[f] as State;
    const b = o.states[k] as State;
    for (const key of new Set([...Object.keys(a.c), ...Object.keys(b.c)])) {
      if (key === 'startPosition') continue;
      if (a.c[key] !== b.c[key]) return false;
    }
    return this.synchedOk(o, f, k);
  }

  /** Whether a graphic instance at frame k shows what CreateJS will show after (k - f) frames from f. */
  private synchedOk(o: Obj, f: number, k: number): boolean {
    const a = o.states[f] as State;
    const b = o.states[k] as State;
    if (a.sf === undefined || b.sf === undefined) return true;
    if (!o.synch || o.synch === 'single') return a.sf === b.sf;
    const step = a.sf + (k - f);
    const want = o.synch.loop ? step % o.synch.len : Math.min(step, o.synch.len - 1);
    return want === b.sf;
  }

  // --- scripts ---------------------------------------------------------------

  /** A call running user code with the CelLoop script API (`this` is the timeline's controller). */
  private script(code: string, where: string, self: string): string {
    try {
      new Function(...API_NAMES, code);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.report.add('Scripts with syntax errors report the error when they run', where);
      return `cl.bad(${js(where)}, ${js(msg)});`;
    }
    const body = code.replace(/\r\n?/g, '\n').trimEnd();
    return `cl.run(${self}, ${js(where)}, function(${API_NAMES.join(', ')}) {\n\t${body.replace(/\n/g, '\n\t')}\n});`;
  }

  // --- bounds ----------------------------------------------------------------

  private symbolBounds(tl: Timeline, scene: boolean): Rect | null {
    if (scene) return { x: 0, y: 0, w: this.doc.width, h: this.doc.height };
    const key = JSON.stringify(tl.layers.map((l) => l.id));
    if (this.boundsCache.has(key)) return this.boundsCache.get(key) ?? null;
    const rects: (Rect | null)[] = [];
    const n = Math.min(tl.frameCount, 400);
    try {
      for (let f = 0; f < n; f++) rects.push(timelineBounds(this.doc, tl, f));
    } catch {
      // Text measuring needs a canvas; without one, skip the bounds.
    }
    const b = unionRects(rects);
    this.boundsCache.set(key, b);
    return b;
  }

  private layerBounds(tl: Timeline, layer: Layer, cams: (Mat | null)[]): Rect | null {
    const rects: (Rect | null)[] = [];
    for (let f = 0; f < tl.frameCount; f++) {
      const r = resolveLayer(layer, f, tl);
      const m = mul(cams[f] ?? ID, layerMatrix(tl, layer, f));
      for (const e of r.elements) {
        if (e.kind === 'erase') continue;
        const b = elementBounds(e, this.doc, r.elapsed);
        if (b) rects.push(transformRect(b, m));
      }
    }
    return unionRects(rects);
  }
}

function sameState(o: Obj, f: number, k: number): boolean {
  const a = o.states[f] as State;
  const b = o.states[k] as State;
  for (const key of Object.keys(a.p)) {
    const dg = key.startsWith('scale') ? 5 : 4;
    if (num(a.p[key], dg) !== num(b.p[key] ?? NaN, dg)) return false;
  }
  if (Object.keys(a.p).length !== Object.keys(b.p).length) return false;
  for (const key of new Set([...Object.keys(a.c), ...Object.keys(b.c)])) {
    if (key === 'startPosition') continue;
    if (a.c[key] !== b.c[key]) return false;
  }
  if (a.sf === undefined) return true;
  if (!o.synch || o.synch === 'single') return a.sf === b.sf;
  const step = a.sf + (k - f);
  return (o.synch.loop ? step % o.synch.len : Math.min(step, o.synch.len - 1)) === b.sf;
}

function easeSource(t: Tween): string {
  switch (t.ease) {
    case 'linear':
      return '';
    case 'easeIn':
      return ',cjs.Ease.quadIn';
    case 'easeOut':
      return ',cjs.Ease.quadOut';
    case 'easeInOut':
      return ',cjs.Ease.quadInOut';
    case 'custom':
      return `,cl.bezier(${t.curve.map((v) => num(v, 4)).join(',')})`;
    default:
      return `,cl.ease(${JSON.stringify(t.ease)})`;
  }
}

/** Order keys top-first from "below" edges; ties keep first-seen order. Cycles fall back to first-seen. */
function topoTopFirst(keys: string[], below: Map<string, Set<string>>): string[] {
  const out: string[] = [];
  const state = new Map<string, number>();
  const visit = (k: string): void => {
    const s = state.get(k);
    if (s === 2 || s === 1) return;
    state.set(k, 1);
    for (const b of below.get(k) ?? []) visit(b);
    state.set(k, 2);
    out.push(k);
  };
  for (const k of keys) visit(k);
  return out.reverse();
}

/** Bitmap-filled triangles for a warped bitmap (like render.ts drawTriangle). */
function meshGraphics(el: BitmapEl, assetId: string, nw: number, nh: number): string {
  const mesh = el.mesh;
  if (!mesh) return 'new cjs.Graphics()';
  const { cols, rows, pts } = mesh;
  const sx = nw / el.w;
  const sy = nh / el.h;
  const src = meshGrid(el.w, el.h, cols, rows);
  const P = (arr: number[], c: number, r: number, kx = 1, ky = 1) => {
    const i = (r * (cols + 1) + c) * 2;
    return { x: arr[i] * kx, y: arr[i + 1] * ky };
  };
  const parts: string[] = [];
  const tri = (s: { x: number; y: number }[], d: { x: number; y: number }[]) => {
    const [s0, s1, s2] = s;
    const [d0, d1, d2] = d;
    const den = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
    if (Math.abs(den) < 1e-9) return;
    const a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / den;
    const b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / den;
    const c = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / den;
    const dd = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / den;
    const e = d0.x - a * s0.x - c * s0.y;
    const f = d0.y - b * s0.x - dd * s0.y;
    const cx = (d0.x + d1.x + d2.x) / 3;
    const cy = (d0.y + d1.y + d2.y) / 3;
    const g = (p: { x: number; y: number }) => `${num(p.x + (p.x - cx) * 0.02)},${num(p.y + (p.y - cy) * 0.02)}`;
    parts.push(`.bf(cl.img(${js(assetId)}),"no-repeat",new cjs.Matrix2D(${[a, b, c, dd, e, f].map((v) => num(v, 6)).join(',')})).mt(${g(d0)}).lt(${g(d1)}).lt(${g(d2)}).cp()`);
  };
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const s = [P(src, c, r, sx, sy), P(src, c + 1, r, sx, sy), P(src, c + 1, r + 1, sx, sy), P(src, c, r + 1, sx, sy)];
      const d = [P(pts, c, r), P(pts, c + 1, r), P(pts, c + 1, r + 1), P(pts, c, r + 1)];
      tri([s[0], s[1], s[2]], [d[0], d[1], d[2]]);
      tri([s[0], s[2], s[3]], [d[0], d[2], d[3]]);
    }
  return `new cjs.Graphics()${parts.join('')}`;
}

// ---------------------------------------------------------------------------
// Runtime shim (`cl`): CelLoop script API, sounds, buttons and cached effects

const RUNTIME = String.raw`var cl = window.cl = {
	/** Scale of cached bitmaps (effects, eraser, Merge Drawing cuts). */
	res: Math.max(2, window.devicePixelRatio || 1),
	onTrace: null,
	trace: function(msg) { if (cl.onTrace) cl.onTrace(msg); console.log(msg); },
	img: function(id) {
		var im = lib.images && lib.images[id];
		if (im) return im;
		var c = document.createElement("canvas"); c.width = c.height = 1; return c;
	},
	/** Bitmap-fill matrix: the fill's matrix, from the library size of the picture to the loaded image's pixels. */
	bm: function(id, a, b, c, d, e, f) {
		var im = cl.img(id), it = lib.bitmapSizes && lib.bitmapSizes[id];
		var kx = it && im.width ? it[0] / im.width : 1, ky = it && im.height ? it[1] / im.height : 1;
		return new cjs.Matrix2D(a * kx, b * kx, c * ky, d * ky, e, f);
	},
	set: function(o, props) { for (var k in props) o[k] = props[k]; return o; },
	group: function(kids) { var c = new cjs.Container(); for (var i = 0; i < kids.length; i++) c.addChild(kids[i]); return c; },
	text: function(text, font, color, lineHeight, align) {
		var t = new cjs.Text(text, font, color); t.textBaseline = "top"; t.lineHeight = lineHeight; t.textAlign = align; return t;
	},
	/** A shape with Merge Drawing cut-outs, drawn through a cached bitmap. */
	cut: function(g, holes, x, y, w, h) {
		var c = new cjs.Container(), s = new cjs.Shape(g), m = new cjs.Shape(holes);
		m.compositeOperation = "destination-out";
		c.addChild(s, m);
		var pad = 4; c.cache(x - pad, y - pad, w + pad * 2, h + pad * 2, cl.res);
		return c;
	},
	/** A colour transform (multipliers and offsets) that leaves empty pixels empty, like Animate's. */
	color: function(v) {
		var f = new cjs.ColorFilter(v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7]);
		f._applyFilter = function(img) {
			var d = img.data;
			for (var i = 0; i < d.length; i += 4) {
				if (!d[i + 3]) continue;
				d[i] = d[i] * v[0] + v[4]; d[i + 1] = d[i + 1] * v[1] + v[5]; d[i + 2] = d[i + 2] * v[2] + v[6]; d[i + 3] = d[i + 3] * v[3] + v[7];
			}
			return true;
		};
		return f;
	},
	/** Cache an object and refresh it every time it draws (filters, erasing). */
	live: function(o, x, y, w, h, fx) {
		o.cache(x, y, w, h, cl.res);
		var draw = o.draw;
		o.draw = function(ctx, ignoreCache) {
			if (!ignoreCache) {
				if (fx) {
					var v = [o.clRm, o.clGm, o.clBm, o.clAm, o.clRo, o.clGo, o.clBo, o.clAo];
					var same = v[0] === 1 && v[1] === 1 && v[2] === 1 && v[3] === 1 && !v[4] && !v[5] && !v[6] && !v[7];
					o.filters = same ? null : [cl.color(v)];
				}
				o.updateCache();
			}
			return draw.call(this, ctx, ignoreCache);
		};
		return o;
	},
	/** Draw an object flattened, then filter it (clFx, a CSS filter in stage pixels) and blend it as one image. */
	pool: [],
	fx: function(o) {
		var draw = o.draw;
		o.draw = function(ctx, ignoreCache) {
			var t = ctx.getTransform(), k = Math.sqrt(Math.abs(t.a * t.d - t.b * t.c));
			var c = cl.pool.pop() || document.createElement("canvas");
			if (c.width !== ctx.canvas.width || c.height !== ctx.canvas.height) { c.width = ctx.canvas.width; c.height = ctx.canvas.height; }
			var x = c.getContext("2d");
			x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, c.width, c.height); x.setTransform(t);
			var r = draw.call(this, x, ignoreCache);
			if (o.clPx && o.clPx.length) cl.px(c, o.clPx, k);
			ctx.save();
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			if (o.clFx && "filter" in ctx) ctx.filter = o.clFx.replace(/(-?[\d.]+)px/g, function(m, v) { return (v * k) + "px"; });
			ctx.drawImage(c, 0, 0);
			ctx.restore();
			cl.pool.push(c);
			return r;
		};
		return o;
	},
	/** Soft mask: the masked clip drawn flat, kept where the mask clip is bright (luminance times opacity). */
	sm: function(lc, mc) {
		var mdraw = mc.draw, draw = lc.draw;
		mc.draw = function() { return true; };
		lc.draw = function(ctx, ignoreCache) {
			var t = ctx.getTransform(), W = ctx.canvas.width, H = ctx.canvas.height;
			var get = function() {
				var c = cl.pool.pop() || document.createElement("canvas");
				if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
				var x = c.getContext("2d", { willReadFrequently: true });
				x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, W, H); x.globalCompositeOperation = "source-over"; x.globalAlpha = 1; x.setTransform(t);
				return c;
			};
			var a = get(), m = get(), ax = a.getContext("2d"), mx = m.getContext("2d");
			draw.call(this, ax, ignoreCache);
			mdraw.call(mc, mx, ignoreCache);
			mx.setTransform(1, 0, 0, 1, 0, 0);
			var img = mx.getImageData(0, 0, W, H), d = img.data;
			for (var p = 0; p < d.length; p += 4) {
				if (!d[p + 3]) continue;
				var v = (0.2125 * d[p] + 0.7154 * d[p + 1] + 0.0721 * d[p + 2]) / 255 * d[p + 3];
				d[p] = d[p + 1] = d[p + 2] = 0; d[p + 3] = v;
			}
			mx.putImageData(img, 0, 0);
			ax.setTransform(1, 0, 0, 1, 0, 0);
			ax.globalCompositeOperation = "destination-in";
			ax.drawImage(m, 0, 0);
			ax.globalCompositeOperation = "source-over";
			ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(a, 0, 0); ctx.restore();
			cl.pool.push(a, m);
			return true;
		};
	},
	/** A movie clip in 3D: drawn flat into a picture, laid onto its projected box (clQ0–3, from clB) by triangles. */
	p3: function(o) {
		var draw = o.draw;
		o.draw = function(ctx, ignoreCache) {
			var bx = o.clBx, by = o.clBy, bw = o.clBw, bh = o.clBh;
			if (!(bw > 0 && bh > 0)) return true;
			var q = [o.clQ0x, o.clQ0y, o.clQ1x, o.clQ1y, o.clQ2x, o.clQ2y, o.clQ3x, o.clQ3y];
			// Unit square to the quad (a projective map, exact for a turned plane).
			var dx1 = q[2] - q[4], dx2 = q[6] - q[4], dx3 = q[0] - q[2] + q[4] - q[6];
			var dy1 = q[3] - q[5], dy2 = q[7] - q[5], dy3 = q[1] - q[3] + q[5] - q[7];
			var den = dx1 * dy2 - dx2 * dy1 || 1e-9;
			var g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den;
			var A = q[2] - q[0] + g * q[2], B = q[6] - q[0] + h * q[6], D = q[3] - q[1] + g * q[3], E = q[7] - q[1] + h * q[7];
			var map = function(u, v) { var w = g * u + h * v + 1; return { x: (A * u + B * v + q[0]) / w, y: (D * u + E * v + q[1]) / w }; };
			var t = ctx.getTransform(), zoom = Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1;
			var qx = Math.max(q[0], q[2], q[4], q[6]) - Math.min(q[0], q[2], q[4], q[6]), qy = Math.max(q[1], q[3], q[5], q[7]) - Math.min(q[1], q[3], q[5], q[7]);
			var k = Math.min(4096 / bw, 4096 / bh, Math.max(1, Math.max(qx / bw, qy / bh) * zoom));
			var c = cl.pool.pop() || document.createElement("canvas");
			var W = Math.max(1, Math.ceil(bw * k)), H = Math.max(1, Math.ceil(bh * k));
			if (c.width < W || c.height < H) { c.width = Math.max(c.width, W); c.height = Math.max(c.height, H); }
			var x = c.getContext("2d");
			x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, c.width, c.height);
			x.setTransform(k, 0, 0, k, -bx * k, -by * k);
			draw.call(this, x, ignoreCache);
			var n = 10, pad = 1.5 / zoom, P = [], S = [];
			for (var j = 0; j <= n; j++) for (var i = 0; i <= n; i++) { P.push(map(i / n, j / n)); S.push({ x: bw * k * i / n, y: bh * k * j / n }); }
			var tri = function(s0, s1, s2, d0, d1, d2) {
				var dn = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
				if (Math.abs(dn) < 1e-9) return;
				var a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / dn, b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / dn;
				var cc = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / dn, dd = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / dn;
				var cx = (d0.x + d1.x + d2.x) / 3, cy = (d0.y + d1.y + d2.y) / 3;
				var gr = function(p) { var l = Math.hypot(p.x - cx, p.y - cy) || 1; return [p.x + (p.x - cx) / l * pad, p.y + (p.y - cy) / l * pad]; };
				var g0 = gr(d0), g1 = gr(d1), g2 = gr(d2);
				ctx.save(); ctx.beginPath(); ctx.moveTo(g0[0], g0[1]); ctx.lineTo(g1[0], g1[1]); ctx.lineTo(g2[0], g2[1]); ctx.closePath(); ctx.clip();
				ctx.transform(a, b, cc, dd, d0.x - a * s0.x - cc * s0.y, d0.y - b * s0.x - dd * s0.y);
				ctx.drawImage(c, 0, 0);
				ctx.restore();
			};
			for (var r = 0; r < n; r++) for (var col = 0; col < n; col++) {
				var a0 = r * (n + 1) + col, a1 = a0 + 1, a2 = a0 + n + 2, a3 = a0 + n + 1;
				tri(S[a0], S[a1], S[a2], P[a0], P[a1], P[a2]);
				tri(S[a0], S[a2], S[a3], P[a0], P[a2], P[a3]);
			}
			cl.pool.push(c);
			return true;
		};
		return o;
	},
	/** Bevel, Gradient Glow and Gradient Bevel on the flattened pixels (the editor's own pass). */
	px: ${pixelFilters.toString()},
	/** Named eases (power, sine, expo, circ, back, elastic, bounce): the editor's own formulas. */
	ease: function(name) { var f = ${namedEase.toString()}; return function(p) { return f(name, p); }; },
	/** Custom easing curve from the Motion Editor (cubic Bézier, like CSS). */
	bezier: function(x1, y1, x2, y2) {
		return function(p) {
			if (p <= 0) return 0; if (p >= 1) return 1;
			var cx = function(t) { return 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t; };
			var cy = function(t) { return 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t; };
			var lo = 0, hi = 1, t = p;
			for (var i = 0; i < 40; i++) { var x = cx(t); if (Math.abs(x - p) < 1e-6) break; if (x < p) lo = t; else hi = t; t = (lo + hi) / 2; }
			return cy(t);
		};
	},
	// --- sound (SoundJS) ---
	muted: false,
	playing: {},
	sound: function(id, loops, offset, sync) {
		if (!cjs.Sound) return null;
		var list = (cl.playing[id] || []).filter(function(s) { return s.playState === cjs.Sound.PLAY_SUCCEEDED; });
		cl.playing[id] = list;
		if (sync === "stop") { list.forEach(function(s) { s.stop(); }); cl.playing[id] = []; return null; }
		if (cl.muted || (sync === "start" && list.length)) return null;
		var inst = cjs.Sound.play(id, { loop: Math.max(0, (loops || 1) - 1), offset: offset || 0 });
		if (inst) list.push(inst);
		return inst;
	},
	stopAll: function() { if (cjs.Sound) cjs.Sound.stop(); },
	// --- buttons ---
	button: function(owner, btn, hit, hitFrame, frames, onClick) {
		hit.gotoAndStop(hitFrame);
		new cjs.ButtonHelper(btn, 0, Math.min(1, frames - 1), Math.min(2, frames - 1), false, hit, null);
		if (onClick) btn.on("click", function() { onClick.call(owner, owner); });
	},
	// --- script API (the same functions Test Movie offers) ---
	root: function(mc) { while (mc.parent && !(mc.parent instanceof cjs.Stage)) mc = mc.parent; return mc; },
	scenes: function(mc) {
		return mc._clScenes || [{ name: mc.name || "", start: 0, n: Math.max(1, mc.timeline.duration), labels: mc.timeline.getLabels().reduce(function(o, l) { o[l.label] = l.position; return o; }, {}) }];
	},
	scene: function(mc) {
		var list = cl.scenes(mc), pos = Math.min(mc.currentFrame, mc.timeline.duration - 1);
		for (var i = list.length - 1; i >= 0; i--) if (pos >= list[i].start) return list[i];
		return list[0];
	},
	go: function(mc, f, play) {
		var sc = cl.scene(mc);
		if (typeof f === "string" && !(f in sc.labels)) {
			var all = cl.scenes(mc);
			for (var i = 0; i < all.length; i++) if (all[i].name === f || f in all[i].labels) { sc = all[i]; if (sc.name === f) f = 1; break; }
		}
		var fr = typeof f === "number" ? Math.max(0, Math.min(sc.n - 1, Math.round(f) - 1)) : sc.labels[f];
		if (fr == null) { cl.trace("No frame labelled “" + f + "”"); return; }
		var abs = sc.start + fr;
		if (play) mc.gotoAndPlay(abs); else mc.gotoAndStop(abs);
		// Stream sounds pick up at the matching point.
		var streams = mc._clStreams || [], fps = lib.properties.fps;
		for (var j = 0; j < streams.length; j++) {
			var s = streams[j];
			if (abs > s.start && abs < s.end) cl.sound(s.id, s.loops, (abs - s.start) * 1000 / fps);
		}
	},
	ctl: function(mc) {
		if (mc._clCtl) return mc._clCtl;
		var c = mc._clCtl = {
			mc: mc,
			stop: function() { mc.stop(); },
			play: function() { mc.play(); },
			gotoAndPlay: function(f) { cl.go(mc, f, true); },
			gotoAndStop: function(f) { cl.go(mc, f, false); },
			nextFrame: function() { cl.go(mc, c.currentFrame + 1, false); },
			prevFrame: function() { cl.go(mc, Math.max(1, c.currentFrame - 1), false); },
			getChild: function(name) {
				var o = mc[name] instanceof cjs.MovieClip ? mc[name] : mc.getChildByName(name);
				if (!(o instanceof cjs.MovieClip)) { cl.trace("No instance named “" + name + "”"); return null; }
				return cl.ctl(o);
			}
		};
		Object.defineProperty(c, "currentFrame", { get: function() { var sc = cl.scene(mc); return Math.min(mc.currentFrame, mc.timeline.duration - 1) - sc.start + 1; } });
		Object.defineProperty(c, "totalFrames", { get: function() { return cl.scene(mc).n; } });
		Object.defineProperty(c, "name", { get: function() { return mc._clScenes ? "root" : (mc.name || ""); } });
		return c;
	},
	run: function(mc, where, fn) {
		var self = cl.ctl(mc);
		try {
			fn.call(self, self.stop, self.play, self.gotoAndPlay, self.gotoAndStop, self.nextFrame, self.prevFrame,
				function() { cl.trace(Array.prototype.map.call(arguments, function(x) { return typeof x === "string" ? x : JSON.stringify(x); }).join(" ")); },
				cl.ctl(cl.root(mc)),
				function(name) { var id = lib.properties.soundNames[name]; if (id) cl.sound(id, 1); else cl.trace("playSound: no sound named “" + name + "”"); },
				cl.stopAll);
		} catch (err) {
			cl.trace("Error in " + where + ": " + (err && err.message ? err.message : String(err)));
		}
	},
	bad: function(where, msg) { cl.trace("Error in " + where + ": " + msg); }
};`;

// ---------------------------------------------------------------------------
// Media

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/x-m4a': 'm4a',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/aiff': 'aif',
  'audio/x-aiff': 'aif',
};

function fileStem(name: string, taken: Set<string>): string {
  let base = name
    .normalize('NFKD')
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'asset';
  const b = base;
  for (let i = 2; taken.has(base.toLowerCase()); i++) base = `${b}_${i}`;
  taken.add(base.toLowerCase());
  return base;
}

// ---------------------------------------------------------------------------
// Public entry

export function translateToCreateJS(doc: Doc): CreateJSPublish {
  const t = new Translator(doc);
  const rootName = t.rootName();
  const symbols = t.usedSymbols();
  for (const s of symbols) t.className(s);

  // Media actually used.
  const usedBitmaps = new Set<string>();
  const usedSounds = new Set<string>();
  const scanTl = (tl: Timeline) => {
    for (const l of tl.layers)
      for (const k of l.keyframes) {
        if (k.sound) usedSounds.add(k.sound.assetId);
        for (const e of walkElements(k.elements)) {
          if (e.kind === 'bitmap') usedBitmaps.add(e.assetId);
          const bf = isShape(e) ? e.style.fill : null;
          if (isBitmapFill(bf)) usedBitmaps.add(bf.assetId);
        }
      }
  };
  for (const s of doc.scenes) scanTl(s.timeline);
  for (const s of symbols) scanTl(s.timeline);
  const scriptText = [...doc.scenes.map((s) => s.timeline), ...symbols.map((s) => s.timeline)]
    .flatMap((tl) => tl.layers.flatMap((l) => l.keyframes.map((k) => k.script ?? '').concat(l.keyframes.flatMap((k) => k.elements.map((e) => (e.kind === 'instance' ? (e.onClick ?? '') : ''))))))
    .join('\n');
  const soundNames: Record<string, string> = {};
  for (const it of doc.library) {
    if (it.kind !== 'sound') continue;
    if (scriptText.includes(it.name)) usedSounds.add(it.id);
    if (!(it.name in soundNames)) soundNames[it.name] = it.id;
  }

  const media: PublishFile[] = [];
  const manifest: { src: string; id: string }[] = [];
  const taken = new Set<string>();
  for (const it of doc.library) {
    if (!((it.kind === 'bitmap' && usedBitmaps.has(it.id)) || (it.kind === 'sound' && usedSounds.has(it.id)))) continue;
    const folder = it.kind === 'bitmap' ? 'images' : 'sounds';
    const mime = /^data:([^;,]+)/.exec(it.src)?.[1]?.toLowerCase();
    if (!mime) {
      t.report.add('Media that is not embedded in the project is linked by its original address', it.name);
      manifest.push({ src: it.src, id: it.id });
      continue;
    }
    const ext = EXT[mime] ?? (mime.split('/')[1] || 'bin').replace(/[^a-z0-9]/g, '');
    const path = `${folder}/${fileStem(it.name, taken)}.${ext}`;
    media.push({ path, data: new Uint8Array(dataUrlBytes(it.src)) });
    manifest.push({ src: path, id: it.id });
  }

  const classes: string[] = [];
  for (const s of symbols) classes.push(t.classSource(t.className(s), s.timeline, s.type, s.name));
  classes.push(t.classSource(rootName, doc.scenes[0].timeline, 'root', doc.name));

  const properties = {
    id: rootName,
    width: doc.width,
    height: doc.height,
    fps: doc.fps,
    color: doc.background,
    opacity: 1,
    manifest,
    soundNames,
  };

  const project = `// ${doc.name} — published with CelLoop (HTML5 Canvas, CreateJS).
// lib.${rootName} is the movie; every symbol is a lib.* MovieClip class.
// Frame scripts use the CelLoop script API (stop, play, gotoAndPlay(frame or label), trace, ...);
// frame numbers in scripts start at 1, like in the editor.
(function (cjs, lib) {

${RUNTIME}

var p; // shortcut to the prototype of each class

lib.properties = ${js(properties)};
lib.images = lib.images || {};
lib.bitmapSizes = ${js(Object.fromEntries(doc.library.flatMap((it) => (it.kind === 'bitmap' ? [[it.id, [it.width, it.height]]] : []))))};

${classes.join('\n\n')}

})(createjs, window.lib = window.lib || {});
`;

  return { project, index: indexHtml(doc, rootName, manifest.some((m) => usedSounds.has(m.id))), media, report: t.report.lines() };
}

function indexHtml(doc: Doc, root: string, hasSound: boolean): string {
  const title = doc.name.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="CelLoop">
<title>${title}</title>
<style>
html,body{margin:0;height:100%;background:#222;display:flex;align-items:center;justify-content:center;overflow:hidden}
#stage{display:block;max-width:100vw;max-height:100vh;width:${doc.width}px;height:${doc.height}px;object-fit:contain;background:${doc.background}}
#loading{position:fixed;left:50%;top:50%;width:240px;margin-left:-120px;height:6px;background:#444;border-radius:3px;overflow:hidden}
#loading div{height:100%;width:0;background:#4fc3f7}
#play{position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.4);color:#fff;font:600 20px system-ui,sans-serif;cursor:pointer}
#errors{position:fixed;left:8px;bottom:8px;color:#ffb4a8;font:12px system-ui,sans-serif;white-space:pre}
</style>
<script src="libs/createjs.min.js"></script>
<script src="project.js"></script>
</head>
<body>
<canvas id="stage" width="${doc.width}" height="${doc.height}"></canvas>
<div id="loading"><div></div></div>
<div id="play">Click to play with sound</div>
<div id="errors"></div>
<script>
var stage, exportRoot;
(function () {
	var cjs = createjs, props = lib.properties;
	var canvas = document.getElementById("stage");
	var errors = [];

	// High-DPI: draw at device resolution, display at document size.
	var dpr = window.devicePixelRatio || 1;
	canvas.width = props.width * dpr;
	canvas.height = props.height * dpr;

	stage = new cjs.Stage(canvas);
	stage.scaleX = stage.scaleY = dpr;
	stage.enableMouseOver(20);
	if (cjs.Touch.isSupported()) cjs.Touch.enable(stage);

	if (cjs.Sound) {
		// WebAudio needs http(s); pages opened from disk use HTML audio.
		cjs.Sound.registerPlugins(location.protocol === "file:" ? [cjs.HTMLAudioPlugin] : [cjs.WebAudioPlugin, cjs.HTMLAudioPlugin]);
		cjs.Sound.alternateExtensions = ["mp3", "ogg"];
	}

	var queue = new cjs.LoadQueue(false);
	if (cjs.Sound) queue.installPlugin(cjs.Sound);
	queue.on("fileload", function (e) { if (e.item.type === "image") lib.images[e.item.id] = e.result; });
	queue.on("progress", function (e) { document.querySelector("#loading div").style.width = Math.round(e.progress * 100) + "%"; });
	queue.on("error", function (e) {
		var src = e.data && e.data.src ? e.data.src : (e.item && e.item.src) || "a file";
		errors.push("Missing or unreadable: " + src);
		console.warn("CelLoop: could not load " + src);
	});
	queue.on("complete", start);
	if (props.manifest.length) queue.loadManifest(props.manifest);
	else start();

	var started = false;
	function start() {
		if (started) return;
		started = true;
		document.getElementById("loading").style.display = "none";
		document.getElementById("errors").textContent = errors.join("\\n");
		var bg = new cjs.Shape();
		bg.graphics.f(props.color).r(0, 0, props.width, props.height);
		stage.addChild(bg);
		mount();
		cjs.Ticker.timingMode = cjs.Ticker.RAF_SYNCHED;
		cjs.Ticker.framerate = props.fps;
		cjs.Ticker.on("tick", stage);
		${hasSound ? 'gate();' : ''}
	}

	function mount() {
		if (exportRoot) stage.removeChild(exportRoot);
		exportRoot = window.exportRoot = new lib.${root}();
		stage.addChild(exportRoot);
	}

	// Browsers block sound until the viewer clicks: offer a click to start with sound.
	function gate() {
		var ctx = cjs.WebAudioPlugin && cjs.WebAudioPlugin.context;
		var blocked = ctx ? ctx.state === "suspended" : false;
		if (!ctx) {
			try {
				var AC = window.AudioContext || window.webkitAudioContext, probe = new AC();
				blocked = probe.state === "suspended";
				probe.close();
			} catch (e) {}
		}
		if (!blocked) return;
		var el = document.getElementById("play");
		el.style.display = "flex";
		el.onclick = function () {
			el.style.display = "none";
			if (ctx) ctx.resume();
			cl.stopAll();
			mount();
		};
	}
})();
</script>
</body>
</html>
`;
}

/** Every file of a CreateJS publish, relative to the output folder. */
export function createJSFiles(doc: Doc): { files: PublishFile[]; report: string[] } {
  const enc = new TextEncoder();
  const out = translateToCreateJS(doc);
  const report = out.report.length
    ? ['CelLoop HTML5 Canvas (CreateJS) publish', '', 'These features were reproduced differently:', ...out.report.map((l) => `- ${l}`), '']
    : ['CelLoop HTML5 Canvas (CreateJS) publish', '', 'Every feature in this document maps directly onto CreateJS.', ''];
  return {
    files: [
      { path: 'index.html', data: enc.encode(out.index) },
      { path: 'project.js', data: enc.encode(out.project) },
      { path: 'libs/createjs.min.js', data: enc.encode(CREATEJS_LIBRARY) },
      { path: 'libs/LICENSE-createjs.txt', data: enc.encode(CREATEJS_LICENSE) },
      { path: 'compatibility-report.txt', data: enc.encode(report.join('\n')) },
      ...out.media,
    ],
    report: out.report,
  };
}

const CREATEJS_LICENSE = `CreateJS (EaselJS, TweenJS, SoundJS, PreloadJS) 1.0
Copyright (c) 2011-2015 gskinner.com, inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
`;
