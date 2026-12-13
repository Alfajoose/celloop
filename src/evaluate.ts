// Frame evaluation: what each layer shows at an arbitrary frame. Pure and
// deterministic, so jumping straight from frame 200 to 48 gives the same
// picture as playing up to it, and export matches the editor.

import { namedEase } from './eases';
import { lerpFilters } from './effects';
import { cubicBezierEase, decompose, invert, mul, quadPoint, resample, rotate, scale, skew, translate, type Mat, type Point } from './geometry';
import {
  clamp,
  etf,
  fxToAdv,
  isBitmapFill,
  type BitmapFill,
  isShape,
  keyframeIndexAt,
  type ColorFx,
  type Doc,
  type Element,
  type ETransform,
  type InstanceEl,
  type Keyframe,
  type Layer,
  type PathEl,
  type ShapeEl,
  type Style,
  type SymbolItem,
  type Timeline,
  type Transform,
  type Tween,
  type WarpPin,
} from './model';
import { shapeOutline } from './shapes';
import { applyWarp, geometry } from './warp';

// ---------------------------------------------------------------------------
// Matrices

/** Element transform: local -> parent. */
export function elementMatrix(tf: ETransform | undefined): Mat {
  if (!tf) return [1, 0, 0, 1, 0, 0];
  return mul(
    mul(mul(mul(translate(tf.x + tf.px, tf.y + tf.py), rotate(tf.r)), skew(tf.kx, tf.ky)), scale(tf.sx, tf.sy)),
    translate(-tf.px, -tf.py),
  );
}

/** Keyframe transform: layer-local -> timeline space. */
export function keyMatrix(t: Transform): Mat {
  return mul(mul(mul(translate(t.px + t.x, t.py + t.y), rotate(t.rotation)), scale(t.scale)), translate(-t.px, -t.py));
}

/** Move an element's pivot without moving the element. */
export function setPivot(tf: ETransform, px: number, py: number): void {
  const before = elementMatrix(tf);
  tf.px = px;
  tf.py = py;
  const after = elementMatrix(tf);
  tf.x += before[4] - after[4];
  tf.y += before[5] - after[5];
}

/** Set an element transform from a matrix, keeping its pivot. */
export function setMatrix(tf: ETransform, m: Mat): void {
  const d = decompose(m);
  tf.r = d.r;
  tf.sx = d.sx;
  tf.sy = d.sy;
  tf.kx = d.kx;
  tf.ky = 0;
  tf.x = 0;
  tf.y = 0;
  const cur = elementMatrix(tf);
  tf.x = m[4] - cur[4];
  tf.y = m[5] - cur[5];
}

// ---------------------------------------------------------------------------
// Easing & interpolation

export function easeValue(t: Tween, p: number): number {
  switch (t.ease) {
    case 'linear':
      return p;
    case 'easeIn':
      return p * p;
    case 'easeOut':
      return 1 - (1 - p) * (1 - p);
    case 'easeInOut':
      return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    case 'custom':
      return cubicBezierEase(t.curve[0], t.curve[1], t.curve[2], t.curve[3], p);
    default:
      return namedEase(t.ease, p);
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
  return '#' + [0, 1, 2].map((i) => Math.round(lerp(pa[i], pb[i], t)).toString(16).padStart(2, '0')).join('');
}

export function lerpStyle(a: Style, b: Style, t: number): Style {
  return {
    ...a,
    stroke: lerpColor(a.stroke, b.stroke, t),
    strokeWidth: lerp(a.strokeWidth, b.strokeWidth, t),
    fill:
      typeof a.fill === 'string' && typeof b.fill === 'string'
        ? lerpColor(a.fill, b.fill, t)
        : isBitmapFill(a.fill) && isBitmapFill(b.fill) && a.fill.assetId === b.fill.assetId
          ? { ...a.fill, m: a.fill.m.map((v, i) => lerp(v, (b.fill as BitmapFill).m[i], t)) as BitmapFill['m'] }
          : t < 0.5
            ? a.fill
            : b.fill,
  };
}

export function lerpTf(a: ETransform | undefined, b: ETransform | undefined, t: number, spins = 0): ETransform | undefined {
  if (!a && !b) return undefined;
  const x = a ?? etf();
  const y = b ?? etf();
  return {
    x: lerp(x.x, y.x, t),
    y: lerp(x.y, y.y, t),
    r: lerp(x.r, y.r + spins * 360, t),
    sx: lerp(x.sx, y.sx, t),
    sy: lerp(x.sy, y.sy, t),
    kx: lerp(x.kx, y.kx, t),
    ky: lerp(x.ky, y.ky, t),
    px: lerp(x.px, y.px, t),
    py: lerp(x.py, y.py, t),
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

function lerpFx(a: ColorFx, b: ColorFx, t: number): ColorFx {
  if (a.adv || b.adv) {
    // Between an advanced effect and anything else: tween the multipliers and offsets.
    const A = fxToAdv(a);
    const B = fxToAdv(b);
    return { alpha: lerp(a.alpha, b.alpha, t), brightness: 0, tint: null, tintAmount: 0, adv: A.map((v, i) => lerp(v, B[i], t)) };
  }
  return {
    alpha: lerp(a.alpha, b.alpha, t),
    brightness: lerp(a.brightness, b.brightness, t),
    tint: a.tint && b.tint ? lerpColor(a.tint, b.tint, t) : (a.tint ?? b.tint),
    tintAmount: lerp(a.tint ? a.tintAmount : 0, b.tint ? b.tintAmount : 0, t),
  };
}

const lerpArr = (a: number[], b: number[], t: number) => a.map((v, i) => lerp(v, b[i], t));

/** Two poses of the same Asset Warp rig, in between. */
function lerpPose(a: Element, b: Element, t: number): Partial<Element> | null {
  if (!a.warpRest || !b.warpRest || a.warpRest.length !== b.warpRest.length || !a.pins || !b.pins || a.pins.length !== b.pins.length) return null;
  if (a.pins.some((p, i) => p.parent !== b.pins?.[i].parent)) return null;
  // Roots move in a line; bones turn (the short way) and change length, so limbs swing.
  const bp = b.pins;
  const pins: WarpPin[] = [];
  a.pins.forEach((p, i) => {
    const q = bp[i];
    const o: WarpPin = { ...p, rx: lerp(p.rx ?? p.x, q.rx ?? q.x, t), ry: lerp(p.ry ?? p.y, q.ry ?? q.y, t), x: lerp(p.x, q.x, t), y: lerp(p.y, q.y, t) };
    const par = p.parent;
    if (par !== undefined && par < i && a.pins?.[par]) {
      const pa = (a.pins as WarpPin[])[par], pb = bp[par];
      const a0 = Math.atan2(p.y - pa.y, p.x - pa.x), a1 = Math.atan2(q.y - pb.y, q.x - pb.x);
      let da = a1 - a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      const ang = a0 + da * t;
      const len = lerp(Math.hypot(p.x - pa.x, p.y - pa.y), Math.hypot(q.x - pb.x, q.y - pb.y), t);
      o.x = pins[par].x + Math.cos(ang) * len;
      o.y = pins[par].y + Math.sin(ang) * len;
    }
    pins.push(o);
  });
  const rest = lerpArr(a.warpRest, b.warpRest, t);
  const probe = { ...a, pins, warpRest: rest } as Element;
  if (probe.kind === 'bitmap' && probe.mesh) probe.mesh = { ...probe.mesh };
  applyWarp(probe);
  const g = geometry(probe);
  if (!g) return null;
  const out: Record<string, unknown> = { pins, warpRest: rest };
  if (probe.kind === 'path') out.pts = probe.pts;
  else if (probe.kind === 'bezier') out.nodes = probe.nodes;
  else if (probe.kind === 'bitmap') out.mesh = probe.mesh;
  return out as Partial<Element>;
}

/** Interpolate two versions of the same element (classic/motion tween). */
export function lerpElement(a: Element, b: Element, t: number, spins = 0): Element {
  const tf = lerpTf(a.tf, b.tf, t, spins);
  const out = { ...a, tf } as Element;
  if (a.kind !== b.kind) return out;
  const posed = lerpPose(a, b, t);
  if (posed) {
    // Asset Warp rigs tween their pose, then bend the source, so bones turn instead of shrinking.
    Object.assign(out, posed);
    if ('style' in a && 'style' in b) Object.assign(out, { style: lerpStyle(a.style, (b as typeof a).style, t) });
    return out;
  }
  switch (a.kind) {
    case 'path': {
      const bb = b as PathEl;
      if (a.pts.length === bb.pts.length && a.closed === bb.closed) {
        Object.assign(out, { pts: lerpArr(a.pts, bb.pts, t) });
        if (a.widths && bb.widths && a.widths.length === bb.widths.length) Object.assign(out, { widths: lerpArr(a.widths, bb.widths, t) });
      }
      Object.assign(out, { style: lerpStyle(a.style, bb.style, t) });
      break;
    }
    case 'bezier': {
      const bb = b as typeof a;
      if (a.nodes.length === bb.nodes.length) {
        Object.assign(out, {
          nodes: a.nodes.map((n, i) => {
            const m = bb.nodes[i];
            return { x: lerp(n.x, m.x, t), y: lerp(n.y, m.y, t), ix: lerp(n.ix, m.ix, t), iy: lerp(n.iy, m.iy, t), ox: lerp(n.ox, m.ox, t), oy: lerp(n.oy, m.oy, t) };
          }),
        });
      }
      Object.assign(out, { style: lerpStyle(a.style, bb.style, t) });
      break;
    }
    case 'rect':
    case 'oval':
    case 'line':
    case 'star': {
      const bb = b as typeof a;
      const o = out as typeof a;
      o.x = lerp(a.x, bb.x, t);
      o.y = lerp(a.y, bb.y, t);
      o.w = lerp(a.w, bb.w, t);
      o.h = lerp(a.h, bb.h, t);
      o.style = lerpStyle(a.style, bb.style, t);
      if (a.kind === 'rect') (o as typeof a).radius = lerp(a.radius, (bb as typeof a).radius, t);
      if (a.kind === 'oval') {
        const ob = bb as typeof a;
        Object.assign(o, { start: lerp(a.start, ob.start, t), end: lerp(a.end, ob.end, t), inner: lerp(a.inner, ob.inner, t) });
      }
      if (a.kind === 'star') Object.assign(o, { depth: lerp(a.depth, (bb as typeof a).depth, t) });
      break;
    }
    case 'text': {
      const bb = b as typeof a;
      Object.assign(out, { x: lerp(a.x, bb.x, t), y: lerp(a.y, bb.y, t), size: lerp(a.size, bb.size, t), color: lerpColor(a.color, bb.color, t) });
      break;
    }
    case 'instance': {
      Object.assign(out, { fx: lerpFx(a.fx, (b as InstanceEl).fx, t) });
      const filters = lerpFilters(a.filters, (b as InstanceEl).filters, t);
      if (filters) Object.assign(out, { filters });
      const da = a.d3 ?? { rx: 0, ry: 0, z: 0 };
      const db = (b as InstanceEl).d3 ?? { rx: 0, ry: 0, z: 0 };
      if (a.d3 || (b as InstanceEl).d3) Object.assign(out, { d3: { rx: lerp(da.rx, db.rx, t), ry: lerp(da.ry, db.ry, t), z: lerp(da.z, db.z, t) } });
      break;
    }
    case 'bitmap': {
      const bb = b as typeof a;
      if (a.mesh && bb.mesh && a.mesh.pts.length === bb.mesh.pts.length)
        Object.assign(out, { mesh: { ...a.mesh, pts: lerpArr(a.mesh.pts, bb.mesh.pts, t) } });
      break;
    }
    default:
      break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shape tweens

const SHAPE_SAMPLES = 120;

function outlineInParent(s: ShapeEl): { pts: Point[]; closed: boolean } {
  const o = shapeOutline(s);
  if (!s.tf) return o;
  const m = elementMatrix(s.tf);
  return { pts: o.pts.map((p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] })), closed: o.closed };
}

/** Morph one shape into another (any kinds) by resampling both outlines. */
/** Nearest point index of a polyline to q. */
function nearestIndex(pts: Point[], q: Point): number {
  let best = 0;
  let d = Infinity;
  pts.forEach((p, i) => {
    const e = (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
    if (e < d) {
      d = e;
      best = i;
    }
  });
  return best;
}

/**
 * Line up b's outline with a's through shape hints: the stretch of a between
 * two hints becomes the stretch of b between the matching hints. Null when
 * the hints cross over (Animate shows such hints red and ignores them).
 */
function hintedSamples(ra: Point[], ob: Point[], ha: Point[], hb: Point[]): Point[] | null {
  const N = ra.length;
  const M = N * 4;
  const dense = resample(ob, M, true);
  const pairs = ha.map((q, k) => ({ ia: nearestIndex(ra, q), ib: nearestIndex(dense, hb[k]) })).sort((x, y) => x.ia - y.ia);
  // The b hints must go round in the same order.
  let descents = 0;
  for (let k = 0; k < pairs.length; k++) if (pairs[(k + 1) % pairs.length].ib < pairs[k].ib) descents++;
  if (pairs.length > 1 && descents > 1) return null;
  const out: Point[] = new Array(N);
  for (let k = 0; k < pairs.length; k++) {
    const p0 = pairs[k];
    const p1 = pairs[(k + 1) % pairs.length];
    const na = pairs.length === 1 ? N : (p1.ia - p0.ia + N) % N || N;
    const nb = pairs.length === 1 ? M : (p1.ib - p0.ib + M) % M || M;
    const arc: Point[] = [];
    for (let j = 0; j <= nb; j++) arc.push(dense[(p0.ib + j) % M]);
    const seg = resample(arc, na + 1, false);
    for (let j = 0; j < na; j++) out[(p0.ia + j) % N] = seg[j];
  }
  return out.every(Boolean) ? out : null;
}

export function morphShapes(a: ShapeEl, b: ShapeEl, t: number, hints?: { a: Point[]; b: Point[] }): PathEl {
  const oa = outlineInParent(a);
  const ob = outlineInParent(b);
  const closed = oa.closed || ob.closed;
  const ra = resample(oa.pts, SHAPE_SAMPLES, closed);
  let rb = resample(ob.pts, SHAPE_SAMPLES, closed);
  const hinted = closed && hints && hints.a.length ? hintedSamples(ra, ob.pts, hints.a, hints.b) : null;
  if (hinted) rb = hinted;
  else if (closed) {
    // Rotate b so its points line up with a's, minimising travel.
    let best = 0;
    let bestD = Infinity;
    for (let off = 0; off < SHAPE_SAMPLES; off += 2) {
      let d = 0;
      for (let i = 0; i < SHAPE_SAMPLES; i += 6) {
        const q = rb[(i + off) % SHAPE_SAMPLES];
        d += (ra[i].x - q.x) ** 2 + (ra[i].y - q.y) ** 2;
      }
      if (d < bestD) {
        bestD = d;
        best = off;
      }
    }
    rb = rb.map((_, i) => rb[(i + best) % SHAPE_SAMPLES]);
  }
  const pts: number[] = [];
  for (let i = 0; i < SHAPE_SAMPLES; i++) pts.push(lerp(ra[i].x, rb[i].x, t), lerp(ra[i].y, rb[i].y, t));
  const sa = a.style;
  const sb = b.style;
  const fillA = sa.fill ?? (closed ? null : null);
  return {
    id: a.id,
    kind: 'path',
    pts,
    closed,
    style: lerpStyle({ ...sa, fill: fillA }, sb, t),
  };
}

// ---------------------------------------------------------------------------
// Layer resolution

export interface Resolved {
  elements: Element[];
  transform: Transform;
  key: Keyframe;
  keyIndex: number;
  /** True when the frame is an in-between of an active tween. */
  tweening: boolean;
  /** Frames since the keyframe started. */
  elapsed: number;
}

/**
 * What a layer shows at a frame. Pass the layer's timeline so classic tweens on
 * a guided layer can follow their motion guide.
 */
export function resolveLayer(layer: Layer, frame: number, tl?: Timeline): Resolved {
  const i = keyframeIndexAt(layer, frame);
  const a = layer.keyframes[i];
  const b = layer.keyframes[i + 1];
  const elapsed = Math.max(0, frame - a.frame);
  if (!a.tween || !b || frame <= a.frame) {
    return { elements: a.elements, transform: a.transform, key: a, keyIndex: i, tweening: false, elapsed };
  }
  const tw = a.tween;
  const p = easeValue(tw, (frame - a.frame) / (b.frame - a.frame));
  const transform = lerpTransform(a.transform, b.transform, p);
  let elements: Element[];

  if (tw.type === 'shape') {
    const shapesA = a.elements.filter(isShape);
    const shapesB = b.elements.filter(isShape);
    const byId = new Map(b.elements.map((e) => [e.id, e]));
    elements = [];
    let si = 0;
    // Shape hints guide a tween of one shape into one shape.
    const n = Math.min(a.hints?.length ?? 0, b.hints?.length ?? 0);
    const hints = n && shapesA.length === 1 && shapesB.length === 1 ? { a: (a.hints ?? []).slice(0, n), b: (b.hints ?? []).slice(0, n) } : undefined;
    for (const e of a.elements) {
      if (isShape(e)) {
        const other = shapesB[si] ?? shapesB[shapesB.length - 1];
        si++;
        elements.push(other ? morphShapes(e, other, p, hints) : e);
      } else {
        const m = byId.get(e.id);
        elements.push(m ? lerpElement(e, m, p, tw.spins) : e);
      }
    }
    // Extra shapes in the end keyframe grow in from the last start shape.
    for (let k = shapesA.length; k < shapesB.length && shapesA.length; k++) {
      elements.push(morphShapes(shapesA[shapesA.length - 1], shapesB[k], p));
    }
  } else {
    const byId = new Map(b.elements.map((e) => [e.id, e]));
    elements = a.elements.map((e) => {
      const m = byId.get(e.id);
      if (!m) return e;
      const out = lerpElement(e, m, p, tw.spins);
      if (tw.type === 'motion' && tw.path && out.tf) applyMotionPath(e, m, out, tw, p);
      return out;
    });
    const guide = tw.type === 'classic' && layer.guideId && tl ? guidePath(tl, layer.guideId, a.frame) : null;
    if (guide) {
      elements = elements.map((out) => {
        const ea = a.elements.find((x) => x.id === out.id);
        const eb = byId.get(out.id);
        return ea && eb && out.tf ? followGuide(guide, ea, eb, out, tw, p) : out;
      });
    }
  }
  return { elements, transform, key: a, keyIndex: i, tweening: true, elapsed };
}

function applyMotionPath(a: Element, b: Element, out: Element, tw: Tween, p: number): void {
  const ta = a.tf ?? etf();
  const tb = b.tf ?? etf();
  const tf = out.tf as ETransform;
  const pa = { x: ta.x + ta.px, y: ta.y + ta.py };
  const pb = { x: tb.x + tb.px, y: tb.y + tb.py };
  const c = tw.path as Point;
  const q = quadPoint(pa, c, pb, p);
  tf.x = q.x - tf.px;
  tf.y = q.y - tf.py;
  if (tw.orient) {
    const q2 = quadPoint(pa, c, pb, Math.min(1, p + 0.01));
    const q1 = quadPoint(pa, c, pb, Math.max(0, p - 0.01));
    const s0 = quadPoint(pa, c, pb, 0.01);
    const ang = (Math.atan2(q2.y - q1.y, q2.x - q1.x) - Math.atan2(s0.y - pa.y, s0.x - pa.x)) * (180 / Math.PI);
    tf.r += ang;
  }
}

// ---------------------------------------------------------------------------
// Classic motion guides

/** A guide's stroke as a polyline with cumulative lengths, in timeline space. */
export interface GuidePath {
  pts: Point[];
  len: number[];
}

/** The first stroke on a guide layer at a frame (what Animate's motion guide uses). */
export function guidePath(tl: Timeline, guideId: string, frame: number): GuidePath | null {
  const g = tl.layers.find((l) => l.id === guideId && l.type === 'guide');
  if (!g) return null;
  const find = (els: Element[], m: Mat): Point[] | null => {
    for (const e of els) {
      const em = mul(m, elementMatrix(e.tf));
      if (e.kind === 'group') {
        const r = find(e.children, em);
        if (r) return r;
      } else if (isShape(e)) {
        const o = shapeOutline(e);
        if (o.pts.length < 2) continue;
        const pts = o.pts.map((q) => ({ x: em[0] * q.x + em[2] * q.y + em[4], y: em[1] * q.x + em[3] * q.y + em[5] }));
        if (o.closed) pts.push(pts[0]);
        return pts;
      }
    }
    return null;
  };
  const r = resolveLayer(g, frame);
  const pts = find(r.elements, keyMatrix(r.transform));
  if (!pts) return null;
  const len = [0];
  for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  return len[len.length - 1] > 0 ? { pts, len } : null;
}

/** Distance along the guide of the point nearest to p. */
export function guideProject(g: GuidePath, p: Point): number {
  let best = Infinity;
  let at = 0;
  for (let i = 1; i < g.pts.length; i++) {
    const a = g.pts[i - 1];
    const b = g.pts[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    const d = Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
    if (d < best) {
      best = d;
      at = g.len[i - 1] + (g.len[i] - g.len[i - 1]) * t;
    }
  }
  return at;
}

/** Point and direction (degrees) at a distance along the guide. */
export function guideAt(g: GuidePath, s: number): { x: number; y: number; angle: number } {
  const total = g.len[g.len.length - 1];
  const d = Math.max(0, Math.min(total, s));
  let i = 1;
  while (i < g.len.length - 1 && g.len[i] < d) i++;
  const a = g.pts[i - 1];
  const b = g.pts[i];
  const seg = g.len[i] - g.len[i - 1] || 1;
  const t = (d - g.len[i - 1]) / seg;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI };
}

/** Move an element's registration point along the guide, between the points nearest its two keyframes. */
function followGuide(g: GuidePath, a: Element, b: Element, out: Element, tw: Tween, p: number): Element {
  const ta = a.tf ?? etf();
  const tb = b.tf ?? etf();
  const sa = guideProject(g, { x: ta.x + ta.px, y: ta.y + ta.py });
  const sb = guideProject(g, { x: tb.x + tb.px, y: tb.y + tb.py });
  const q = guideAt(g, sa + (sb - sa) * p);
  const tf = { ...(out.tf as ETransform) };
  tf.x = q.x - tf.px;
  tf.y = q.y - tf.py;
  if (tw.orient) {
    let turn = q.angle - guideAt(g, sa).angle;
    turn = ((((turn + 180) % 360) + 360) % 360) - 180;
    tf.r = ta.r + (tb.r - ta.r) * p + turn;
  }
  return { ...out, tf };
}

// ---------------------------------------------------------------------------
// Nested timelines

/**
 * Frames an instance has been continuously on stage at `frame` (it keeps
 * running across keyframes that carry the same instance unchanged).
 */
export function instanceElapsed(layer: Layer, frame: number, id: string): number {
  let i = keyframeIndexAt(layer, frame);
  const cur = layer.keyframes[i].elements.find((e) => e.id === id) as InstanceEl | undefined;
  if (!cur) return frame - layer.keyframes[i].frame;
  while (i > 0) {
    const prev = layer.keyframes[i - 1].elements.find((e) => e.id === id) as InstanceEl | undefined;
    if (!prev || prev.kind !== 'instance' || prev.symbolId !== cur.symbolId || prev.firstFrame !== cur.firstFrame || prev.loop !== cur.loop) break;
    i--;
  }
  return frame - layer.keyframes[i].frame;
}

/** Which frame of its symbol an instance shows after `elapsed` frames. */
export function symbolFrame(inst: InstanceEl, sym: SymbolItem, elapsed: number): number {
  const len = Math.max(1, sym.timeline.frameCount);
  const wrap = (n: number) => ((n % len) + len) % len;
  if (sym.type === 'button') return 0;
  if (sym.type === 'movieclip') return wrap(elapsed);
  const first = clamp(Math.round(inst.firstFrame), 0, len - 1);
  switch (inst.loop) {
    case 'single':
      return first;
    case 'once':
      return Math.min(first + elapsed, len - 1);
    case 'reverse':
      return Math.max(first - elapsed, 0);
    default:
      return wrap(first + elapsed);
  }
}

// ---------------------------------------------------------------------------
// Layer stacks: parenting, masks, camera

export function findLayer(tl: Timeline, id: string | null): Layer | undefined {
  return id ? tl.layers.find((l) => l.id === id) : undefined;
}

/** A layer's anchor matrix used for parenting: its first element's transform plus the keyframe transform. */
export function layerAnchor(layer: Layer, frame: number): Mat {
  const r = resolveLayer(layer, frame);
  const first = r.elements[0];
  return mul(keyMatrix(r.transform), elementMatrix(first?.tf));
}

/** Matrix from a layer's own space to timeline space, following parent layers. */
export function layerMatrix(tl: Timeline, layer: Layer, frame: number, depth = 0): Mat {
  const own = keyMatrix(resolveLayer(layer, frame).transform);
  const parent = findLayer(tl, layer.parentId);
  if (!parent || depth > 16 || parent.id === layer.id) return own;
  const pm = mul(layerMatrix(tl, parent, frame, depth + 1), elementMatrix(resolveLayer(parent, frame).elements[0]?.tf));
  const rest = (layer.parentRest as Mat | undefined) ?? pm;
  return mul(mul(pm, invert(rest)), own);
}

/** True when a layer and all its folders are visible. */
export function layerVisible(tl: Timeline, layer: Layer): boolean {
  let l: Layer | undefined = layer;
  for (let i = 0; l && i < 32; i++) {
    if (!l.visible) return false;
    l = findLayer(tl, l.folderId);
  }
  return true;
}

export function layerLocked(tl: Timeline, layer: Layer): boolean {
  let l: Layer | undefined = layer;
  for (let i = 0; l && i < 32; i++) {
    if (l.locked) return true;
    l = findLayer(tl, l.folderId);
  }
  return false;
}

/** Camera view matrix (timeline space -> picture) for a scene, or identity. */
export function cameraMatrix(doc: Doc, tl: Timeline, frame: number): Mat | null {
  const cam = tl.layers.find((l) => l.type === 'camera' && l.visible);
  if (!cam) return null;
  const t = resolveLayer(cam, frame).transform;
  const cx = doc.width / 2;
  const cy = doc.height / 2;
  // Camera at (x, y) looking with zoom = scale and rotation: invert its placement.
  const place = mul(mul(mul(translate(cx + t.x, cy + t.y), rotate(t.rotation)), scale(1 / Math.max(0.01, t.scale))), translate(-cx, -cy));
  return invert(place);
}
