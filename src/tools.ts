// Stage tools. Each tool receives pointer events with the point in stage,
// timeline (current edit level) and screen space, and draws its own overlay.

import type { App, ToolId } from './app';
import { elementMatrix, layerMatrix, layerLocked, layerVisible, resolveLayer, setMatrix, setPivot } from './evaluate';
import { apply, applyVec, boundsOfPoints, distToSegment, invert, mul, pointInPolygon, rotate, scale, simplify, translate, type Mat, type Point, type Rect } from './geometry';
import {
  clone,
  etf,
  gradientFrame,
  isShape,
  uid,
  type BezierEl,
  type BezierNode,
  type Bone,
  type Element,
  type Gradient,
  type Space3D,
  type InstanceEl,
  findSymbol,
  type BitmapFill,
  findItem,
  isBitmapFill,
  isGradient,
  type Keyframe,
  type Layer,
  type PathEl,
  type ShapeEl,
  type Style,
  type TextEl,
  type WarpPin,
} from './model';
import { bucketFill, GAP_PX } from './paint';
import { applyWarp, bindWarp, deformPoint, removePin, restPoint, solvePose, warpCtx } from './warp';
import { traceMask, wandMask } from './magicWand';
import { has3D } from './three';
import { getImage } from './media';
import { drawElement, elementBounds, elementCorners, hitElement, localBounds, meshGrid, shapePath } from './render';
import { normRect, shapeOutline } from './shapes';

export interface Ptr {
  /** Stage (scene) space. */
  s: Point;
  /** Current timeline (edit level) space. */
  t: Point;
  /** Screen (CSS px relative to the canvas). */
  screen: Point;
  pressure: number;
  pointerType: string;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  button: number;
  time: number;
}

export interface Hit {
  layer: Layer;
  el: Element;
}

export interface StageApi {
  app: App;
  wrap: HTMLElement;
  /** Timeline (edit level) space -> stage space. */
  levelM(): Mat;
  /** Stage -> screen (CSS px). */
  view(): Mat;
  /** Timeline units per screen pixel. */
  unitsPerPx(): number;
  hitTest(t: Point, layers?: Layer[]): Hit | null;
  snapPoint(t: Point, exclude?: Set<string>): Point;
  snapRect(r: Rect, exclude: Set<string>): Point;
  invalidate(): void;
  zoomAt(screen: Point, factor: number): void;
  zoomToRect(r: Rect): void;
  panBy(dx: number, dy: number): void;
  fit(): void;
  rotateView(deg: number): void;
  readPixel(screen: Point): string | null;
  editText(layer: Layer, el: TextEl | null, at: Point): void;
  /** Transient transformation point for multi-selections (timeline space). */
  pivot: Point | null;
}

export interface Tool {
  cursor: string;
  down?(p: Ptr): void;
  drag?(p: Ptr): void;
  up?(p: Ptr): void;
  hover?(p: Ptr): void;
  dbl?(p: Ptr): void;
  /** Return true if handled. */
  key?(e: KeyboardEvent): boolean;
  overlay?(ctx: CanvasRenderingContext2D): void;
  cancel?(): void;
  /** Escape while the pointer is down: drop the stroke or shape being drawn. */
  abort?(): void;
}

const ACCENT = '#2d8ceb';
const HANDLE = 4;

// ---------------------------------------------------------------------------
// Shared helpers

function styleFor(app: App, filled: boolean): Style {
  const o = app.opts;
  const s: Style = { stroke: o.strokeColor, strokeWidth: o.strokeWidth, fill: filled && o.fillOn ? o.fillColor : null, dash: o.dash };
  if (o.cap !== 'round') s.cap = o.cap;
  if (o.join !== 'round') s.join = o.join;
  if (o.join === 'miter') s.miter = o.miter;
  return s;
}

/** Timeline -> layer space for a layer of the current timeline. */
function toLayer(app: App, layer: Layer, t: Point): Point {
  return apply(invert(layerMatrix(app.timeline, layer, app.frame)), t.x, t.y);
}

function layerToScreen(st: StageApi, layer: Layer): Mat {
  return mul(mul(st.view(), st.levelM()), layerMatrix(st.app.timeline, layer, st.app.frame));
}

function canDraw(app: App, layer = app.layer): boolean {
  const tl = app.timeline;
  if (layerLocked(tl, layer)) {
    app.notify(`“${layer.name}” is locked`);
    return false;
  }
  if (!layerVisible(tl, layer)) {
    app.notify(`“${layer.name}” is hidden`);
    return false;
  }
  if (layer.type === 'folder' || layer.type === 'audio' || layer.type === 'camera') {
    app.notify(`Select a drawing layer (this is a ${layer.type} layer)`);
    return false;
  }
  return true;
}

/** Add an element to the active layer as one undo step. */
function commit(app: App, label: string, make: (layer: Layer) => Element | null): string | null {
  const layer = app.layer;
  if (!canDraw(app, layer)) return null;
  let id: string | null = null;
  app.edit(label, () => {
    const kf = app.editTarget(layer);
    const el = kf && make(layer);
    if (!kf || !el) return;
    id = el.id;
    if (isShape(el)) app.commitShape(kf, el);
    else kf.elements.push(el);
  });
  return id;
}

function strokePoly(ctx: CanvasRenderingContext2D, pts: Point[], closed = false): void {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  if (closed) ctx.closePath();
  ctx.stroke();
}

function square(ctx: CanvasRenderingContext2D, p: Point, r = HANDLE, fill = '#fff'): void {
  ctx.fillStyle = fill;
  ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
  ctx.strokeRect(p.x - r, p.y - r, r * 2, r * 2);
}

function circle(ctx: CanvasRenderingContext2D, p: Point, r: number, fill = '#fff'): void {
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.stroke();
}

/** Preview an element (in layer space) on the overlay. */
function previewElement(st: StageApi, ctx: CanvasRenderingContext2D, el: Element, layer: Layer): void {
  const dpr = ctx.getTransform().a;
  ctx.save();
  ctx.setTransform(...(mul([dpr, 0, 0, dpr, 0, 0], layerToScreen(st, layer)) as Mat));
  drawElement(ctx, el, 0, { opts: { doc: st.app.doc, editor: true }, depth: 0, path: '' });
  ctx.restore();
}

/** Convert primitives to editable bezier outlines (for node editing / reshaping). */
export function toBezier(el: ShapeEl): BezierEl | PathEl {
  if (el.kind === 'bezier' || el.kind === 'path') return el;
  const node = (x: number, y: number): BezierNode => ({ x, y, ix: x, iy: y, ox: x, oy: y });
  let nodes: BezierNode[];
  let closed = true;
  if (el.kind === 'line') {
    nodes = [node(el.x, el.y), node(el.x + el.w, el.y + el.h)];
    closed = false;
  } else if (el.kind === 'oval' && el.inner === 0 && el.end - el.start >= 360) {
    const r = normRect(el.x, el.y, el.w, el.h);
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const k = 0.5523;
    const rx = r.w / 2;
    const ry = r.h / 2;
    nodes = [
      { x: cx, y: cy - ry, ix: cx - rx * k, iy: cy - ry, ox: cx + rx * k, oy: cy - ry },
      { x: cx + rx, y: cy, ix: cx + rx, iy: cy - ry * k, ox: cx + rx, oy: cy + ry * k },
      { x: cx, y: cy + ry, ix: cx + rx * k, iy: cy + ry, ox: cx - rx * k, oy: cy + ry },
      { x: cx - rx, y: cy, ix: cx - rx, iy: cy + ry * k, ox: cx - rx, oy: cy - ry * k },
    ];
  } else {
    const out = shapeOutline(el);
    const flat = simplify(out.pts.flatMap((p) => [p.x, p.y]), undefined, 0.5).pts;
    nodes = [];
    for (let i = 0; i < flat.length; i += 2) nodes.push(node(flat[i], flat[i + 1]));
  }
  const b: BezierEl = { id: el.id, kind: 'bezier', nodes, closed, style: clone(el.style), tf: el.tf, object: el.object, cuts: el.cuts };
  if (el.pins) b.pins = el.pins;
  return b;
}

/** Replace an element in a keyframe by id. */
function replaceEl(kf: Keyframe, el: Element): void {
  const i = kf.elements.findIndex((e) => e.id === el.id);
  if (i >= 0) kf.elements[i] = el;
}

function findBone(kf: Keyframe, elementId: string): Bone | undefined {
  return kf.bones?.find((b) => b.elementId === elementId);
}

/** Joint (pivot) of an element in layer space. */
function joint(el: Element): Point {
  const tf = el.tf ?? etf();
  return { x: tf.x + tf.px, y: tf.y + tf.py };
}

function descendants(kf: Keyframe, bone: Bone): Bone[] {
  const out: Bone[] = [];
  const walk = (b: Bone) => {
    for (const c of kf.bones ?? []) if (c.parentId === b.id) {
      out.push(c);
      walk(c);
    }
  };
  walk(bone);
  return out;
}

function rotateSubtree(kf: Keyframe, bone: Bone, deg: number, c: Point): void {
  const m = mul(mul(translate(c.x, c.y), rotate(deg)), translate(-c.x, -c.y));
  for (const b of [bone, ...descendants(kf, bone)]) {
    const el = kf.elements.find((e) => e.id === b.elementId);
    if (!el) continue;
    const tf = (el.tf ??= etf());
    setMatrix(tf, mul(m, elementMatrix(tf)));
  }
}

function translateSubtree(kf: Keyframe, bone: Bone, dx: number, dy: number): void {
  for (const b of [bone, ...descendants(kf, bone)]) {
    const el = kf.elements.find((e) => e.id === b.elementId);
    if (!el) continue;
    el.tf ??= etf();
    el.tf.x += dx;
    el.tf.y += dy;
  }
}

/** Points of a path/bezier/mesh that can be displaced with a soft falloff. */
function displace(el: Element, origin: Element, at: Point, dx: number, dy: number, radius: number, frozen: Point[] = []): void {
  const fall = (x: number, y: number) => {
    const d = Math.hypot(x - at.x, y - at.y) / radius;
    return d >= 1 ? 0 : (1 - d * d) * (1 - d * d);
  };
  // Frozen pins hold still: the pull fades towards them (Shepard weights of the dragged pin against the frozen ones).
  const w = !frozen.length
    ? fall
    : (x: number, y: number) => {
        const d0 = (x - at.x) ** 2 + (y - at.y) ** 2;
        if (d0 < 1e-6) return 1;
        let sum = 1 / d0;
        for (const f of frozen) {
          const df = (x - f.x) ** 2 + (y - f.y) ** 2;
          if (df < 1e-6) return 0;
          sum += 1 / df;
        }
        return 1 / d0 / sum;
      };
  if (el.kind === 'path' && origin.kind === 'path') {
    for (let i = 0; i < el.pts.length; i += 2) {
      const k = w(origin.pts[i], origin.pts[i + 1]);
      el.pts[i] = origin.pts[i] + dx * k;
      el.pts[i + 1] = origin.pts[i + 1] + dy * k;
    }
  } else if (el.kind === 'bezier' && origin.kind === 'bezier') {
    el.nodes = origin.nodes.map((n) => {
      const k = w(n.x, n.y);
      return { x: n.x + dx * k, y: n.y + dy * k, ix: n.ix + dx * k, iy: n.iy + dy * k, ox: n.ox + dx * k, oy: n.oy + dy * k };
    });
  } else if (el.kind === 'bitmap' && origin.kind === 'bitmap' && el.mesh && origin.mesh) {
    for (let i = 0; i < el.mesh.pts.length; i += 2) {
      const k = w(origin.mesh.pts[i], origin.mesh.pts[i + 1]);
      el.mesh.pts[i] = origin.mesh.pts[i] + dx * k;
      el.mesh.pts[i + 1] = origin.mesh.pts[i + 1] + dy * k;
    }
  }
}

// ---------------------------------------------------------------------------
// Selection tool (V): select, move, marquee, reshape edges, pose bones, edit motion paths

function selectTool(st: StageApi): Tool {
  const app = st.app;
  type Mode =
    | { kind: 'none' }
    | { kind: 'press'; hit: Hit | null; start: Ptr }
    | { kind: 'move'; start: Ptr; orig: Map<string, { x: number; y: number }>; bounds: Rect | null; extra: { layer: Layer; el: Element; x: number; y: number }[] }
    | { kind: 'marquee'; start: Point; cur: Point; add: boolean }
    | { kind: 'reshape'; layer: Layer; id: string; origin: Element; local: Point; seg: { i: number; t: number } | null; node: number; radius: number }
    | { kind: 'pose'; layer: Layer; id: string; grab: Point }
    | { kind: 'path'; layer: Layer; key: Keyframe }
    | { kind: 'hint'; layer: Layer; i: number };
  let mode: Mode = { kind: 'none' };

  /** Shape hints shown on the current keyframe (the start or end of a shape tween), in screen space. */
  const hintHandles = (): { layer: Layer; start: boolean; pts: Point[] } | null => {
    const layer = app.layer;
    const i = layer.keyframes.findIndex((k) => k.frame === app.frame);
    const key = layer.keyframes[i];
    if (!key?.hints?.length) return null;
    const start = key.tween?.type === 'shape' && !!layer.keyframes[i + 1];
    const end = layer.keyframes[i - 1]?.tween?.type === 'shape';
    if (!start && !end) return null;
    const m = mul(st.view(), mul(st.levelM(), layerMatrix(app.timeline, layer, app.frame)));
    return { layer, start, pts: key.hints.map((q) => apply(m, q.x, q.y)) };
  };

  const motionPathHandle = (): { layer: Layer; key: Keyframe; c: Point; a: Point; b: Point } | null => {
    const layer = app.layer;
    const r = app.resolved(layer);
    const key = r.key;
    const next = layer.keyframes[r.keyIndex + 1];
    if (!key.tween || key.tween.type !== 'motion' || !next) return null;
    const ea = key.elements[0];
    const eb = next.elements.find((e) => e.id === ea?.id);
    if (!ea || !eb) return null;
    const a = joint(ea);
    const b = joint(eb);
    const c = key.tween.path ?? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return { layer, key, a, b, c };
  };

  const nearestSegment = (b: BezierEl, q: Point): { i: number; t: number; d: number } => {
    let best = { i: 0, t: 0.5, d: Infinity };
    const n = b.nodes.length;
    const segs = b.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = b.nodes[i];
      const c = b.nodes[(i + 1) % n];
      for (let k = 1; k < 20; k++) {
        const t = k / 20;
        const u = 1 - t;
        const x = u * u * u * a.x + 3 * u * u * t * a.ox + 3 * u * t * t * c.ix + t * t * t * c.x;
        const y = u * u * u * a.y + 3 * u * u * t * a.oy + 3 * u * t * t * c.iy + t * t * t * c.y;
        const d = Math.hypot(x - q.x, y - q.y);
        if (d < best.d) best = { i, t, d };
      }
    }
    return best;
  };

  const onEdge = (hit: Hit, t: Point): boolean => {
    const el = hit.el;
    if (!isShape(el) || el.object || app.isSelected(el.id)) return false;
    const q = toLayer(app, hit.layer, t);
    const lp = el.tf ? apply(invert(elementMatrix(el.tf)), q.x, q.y) : q;
    const tol = 5 * st.unitsPerPx();
    const out = shapeOutline(el);
    const pts = out.pts;
    for (let i = 0; i < pts.length - 1 + (out.closed ? 1 : 0); i++) {
      if (distToSegment(lp, pts[i], pts[(i + 1) % pts.length]) <= tol + (el.kind === 'path' && el.widths ? Math.max(...el.widths) / 2 : el.style.strokeWidth / 2)) return true;
    }
    return false;
  };

  return {
    cursor: 'default',
    down(p) {
      // Shape hints.
      const hh = hintHandles();
      const hi = hh ? hh.pts.findIndex((q) => Math.hypot(q.x - p.screen.x, q.y - p.screen.y) < 9) : -1;
      if (hh && hi >= 0) {
        app.beginGesture('Move Shape Hint');
        mode = { kind: 'hint', layer: hh.layer, i: hi };
        return;
      }
      // Motion path control point.
      const mp = motionPathHandle();
      if (mp) {
        const m = mul(st.view(), mul(st.levelM(), layerMatrix(app.timeline, mp.layer, app.frame)));
        const c = apply(m, mp.c.x, mp.c.y);
        if (Math.hypot(c.x - p.screen.x, c.y - p.screen.y) < 8) {
          app.beginGesture('Edit Motion Path');
          mode = { kind: 'path', layer: mp.layer, key: mp.key };
          return;
        }
      }
      const hit = st.hitTest(p.t);
      if (hit && !p.shift && onEdge(hit, p.t)) {
        // Reshape the edge of an unselected raw shape.
        app.beginGesture('Reshape');
        const kf = app.editTarget(hit.layer, true);
        const cur = kf?.elements.find((e) => e.id === hit.el.id);
        if (!kf || !cur || !isShape(cur)) {
          app.cancelGesture();
          return;
        }
        const editable = toBezier(cur);
        replaceEl(kf, editable);
        const q = toLayer(app, hit.layer, p.t);
        const local = editable.tf ? apply(invert(elementMatrix(editable.tf)), q.x, q.y) : q;
        let seg: { i: number; t: number } | null = null;
        let node = -1;
        let radius = 0;
        if (editable.kind === 'bezier') {
          const tol = 8 * st.unitsPerPx();
          node = editable.nodes.findIndex((n) => Math.hypot(n.x - local.x, n.y - local.y) < tol);
          if (node < 0) seg = nearestSegment(editable, local);
        } else {
          const b = elementBounds({ ...editable, tf: undefined }, app.doc);
          radius = Math.max(12 * st.unitsPerPx(), (b ? Math.hypot(b.w, b.h) : 100) * 0.18);
        }
        mode = { kind: 'reshape', layer: hit.layer, id: editable.id, origin: clone(editable), local, seg, node, radius };
        return;
      }
      if (hit) {
        if (p.shift) {
          app.selection = app.isSelected(hit.el.id) ? app.selection.filter((s) => s.id !== hit.el.id) : [...app.selection, { layerId: hit.layer.id, id: hit.el.id }];
        } else if (!app.isSelected(hit.el.id)) app.selection = [{ layerId: hit.layer.id, id: hit.el.id }];
        if (hit.layer.id !== app.layerId) app.layerId = hit.layer.id;
        app.emit('ui');
        // Bones: drag poses the chain.
        const kf = app.resolved(hit.layer).key;
        if (findBone(kf, hit.el.id) && !p.shift) {
          app.beginGesture('Pose');
          const q = toLayer(app, hit.layer, p.t);
          const local = apply(invert(elementMatrix(hit.el.tf)), q.x, q.y);
          mode = { kind: 'pose', layer: hit.layer, id: hit.el.id, grab: local };
          return;
        }
        mode = { kind: 'press', hit, start: p };
        return;
      }
      mode = { kind: 'marquee', start: p.t, cur: p.t, add: p.shift };
      if (!p.shift) app.deselect();
    },
    drag(p) {
      if (mode.kind === 'press') {
        if (Math.hypot(p.screen.x - mode.start.screen.x, p.screen.y - mode.start.screen.y) < 3) return;
        const start = mode.start;
        app.beginGesture(p.alt ? 'Duplicate' : 'Move');
        if (p.alt) {
          app.copy();
          app.paste(true);
        }
        const orig = new Map<string, { x: number; y: number }>();
        for (const item of app.selection) {
          const el = app.editableElement(item);
          if (el) orig.set(item.id, { x: el.tf?.x ?? 0, y: el.tf?.y ?? 0 });
        }
        const extra = app.multiFrameTargets().map((t) => ({ ...t, x: t.el.tf?.x ?? 0, y: t.el.tf?.y ?? 0 }));
        mode = { kind: 'move', start, orig, bounds: app.selectionBounds(), extra };
      }
      if (mode.kind === 'move') {
        let dx = p.t.x - mode.start.t.x;
        let dy = p.t.y - mode.start.t.y;
        if (p.shift) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
        if (mode.bounds) {
          const b = mode.bounds;
          const snapped = st.snapRect({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h }, new Set(app.selection.map((s) => s.id)));
          dx += snapped.x;
          dy += snapped.y;
        }
        for (const item of app.selection) {
          const layer = app.findLayer(item.layerId);
          const el = app.editableElement(item);
          const o = mode.orig.get(item.id);
          if (!layer || !el || !o) continue;
          const lm = layerMatrix(app.timeline, layer, app.frame);
          const d = applyVec(invert(lm), dx, dy);
          el.tf ??= etf();
          el.tf.x = o.x + d.x;
          el.tf.y = o.y + d.y;
        }
        // Edit Multiple Frames: the same move in the other keyframes.
        for (const t of mode.extra) {
          const d = applyVec(invert(layerMatrix(app.timeline, t.layer, app.frame)), dx, dy);
          t.el.tf ??= etf();
          t.el.tf.x = t.x + d.x;
          t.el.tf.y = t.y + d.y;
        }
        app.emit('frame');
      } else if (mode.kind === 'marquee') {
        mode.cur = p.t;
        st.invalidate();
      } else if (mode.kind === 'reshape') {
        const kf = app.editTarget(mode.layer, true);
        const el = kf?.elements.find((e) => e.id === (mode as { id: string }).id);
        if (!kf || !el) return;
        const q = toLayer(app, mode.layer, p.t);
        const local = el.tf ? apply(invert(elementMatrix(el.tf)), q.x, q.y) : q;
        const dx = local.x - mode.local.x;
        const dy = local.y - mode.local.y;
        const o = mode.origin;
        if (el.kind === 'bezier' && o.kind === 'bezier') {
          el.nodes = clone(o.nodes);
          if (mode.node >= 0) {
            const n = el.nodes[mode.node];
            n.x += dx;
            n.y += dy;
            n.ix += dx;
            n.iy += dy;
            n.ox += dx;
            n.oy += dy;
          } else if (mode.seg) {
            const t = Math.min(0.85, Math.max(0.15, mode.seg.t));
            const k = 1 / (3 * t * (1 - t));
            const a = el.nodes[mode.seg.i];
            const c = el.nodes[(mode.seg.i + 1) % el.nodes.length];
            a.ox += dx * k * (1 - t) * 1.2;
            a.oy += dy * k * (1 - t) * 1.2;
            c.ix += dx * k * t * 1.2;
            c.iy += dy * k * t * 1.2;
          }
        } else displace(el, o, mode.local, dx, dy, mode.radius);
        app.emit('frame');
      } else if (mode.kind === 'pose') {
        const kf = app.editTarget(mode.layer, true);
        if (!kf) return;
        const target = toLayer(app, mode.layer, p.t);
        const bone = findBone(kf, mode.id);
        if (!bone) return;
        if (!bone.parentId) {
          // Root bone: move the whole armature.
          const el = kf.elements.find((e) => e.id === (mode as { id: string }).id);
          if (!el) return;
          const cur = apply(elementMatrix(el.tf), mode.grab.x, mode.grab.y);
          translateSubtree(kf, bone, target.x - cur.x, target.y - cur.y);
        } else {
          // Cyclic coordinate descent from the grabbed bone up to the root.
          const chain: Bone[] = [];
          for (let b: Bone | undefined = bone; b; b = kf.bones?.find((x) => x.id === b?.parentId)) chain.push(b);
          for (let iter = 0; iter < 10; iter++) {
            for (const b of chain) {
              const el = kf.elements.find((e) => e.id === b.elementId);
              const grabEl = kf.elements.find((e) => e.id === (mode as { id: string }).id);
              if (!el || !grabEl) continue;
              const j = joint(el);
              const eff = apply(elementMatrix(grabEl.tf), mode.grab.x, mode.grab.y);
              const a1 = Math.atan2(eff.y - j.y, eff.x - j.x);
              const a2 = Math.atan2(target.y - j.y, target.x - j.x);
              let deg = ((a2 - a1) * 180) / Math.PI;
              if (deg > 180) deg -= 360;
              if (deg < -180) deg += 360;
              rotateSubtree(kf, b, deg * 0.8, j);
            }
          }
        }
        app.emit('frame');
      } else if (mode.kind === 'path') {
        const q = toLayer(app, mode.layer, p.t);
        if (mode.key.tween) mode.key.tween.path = { x: q.x, y: q.y };
        app.emit('frame');
      } else if (mode.kind === 'hint') {
        const q = toLayer(app, mode.layer, p.t);
        const key = mode.layer.keyframes.find((k) => k.frame === app.frame);
        if (key?.hints?.[mode.i]) key.hints[mode.i] = { x: Math.round(q.x * 100) / 100, y: Math.round(q.y * 100) / 100 };
        app.emit('frame');
      }
    },
    up() {
      if (mode.kind === 'move' || mode.kind === 'reshape' || mode.kind === 'pose' || mode.kind === 'path' || mode.kind === 'hint') app.endGesture();
      else if (mode.kind === 'marquee') {
        const r = normRect(mode.start.x, mode.start.y, mode.cur.x - mode.start.x, mode.cur.y - mode.start.y);
        if (r.w > 1 || r.h > 1) {
          const sel = mode.add ? [...app.selection] : [];
          for (const layer of app.timeline.layers) {
            if (layerLocked(app.timeline, layer) || !layerVisible(app.timeline, layer) || layer.type === 'folder' || layer.type === 'audio' || layer.type === 'camera') continue;
            const lm = layerMatrix(app.timeline, layer, app.frame);
            for (const el of resolveLayer(layer, app.frame, app.timeline).elements) {
              if (el.kind === 'erase') continue;
              const b = elementBounds(el, app.doc);
              if (!b) continue;
              const pts = [apply(lm, b.x, b.y), apply(lm, b.x + b.w, b.y + b.h)];
              const bb = boundsOfPoints(pts) as Rect;
              const inter = bb.x < r.x + r.w && bb.x + bb.w > r.x && bb.y < r.y + r.h && bb.y + bb.h > r.y;
              if (inter && !sel.some((s) => s.id === el.id)) sel.push({ layerId: layer.id, id: el.id });
            }
          }
          app.selection = sel;
        }
        app.emit('ui');
      }
      mode = { kind: 'none' };
      st.invalidate();
    },
    dbl(p) {
      const hit = st.hitTest(p.t);
      if (hit?.el.kind === 'instance') app.editInstanceInPlace(hit.layer, hit.el);
      else if (hit?.el.kind === 'text') {
        app.setTool('text');
        st.editText(hit.layer, hit.el, p.t);
      } else if (!hit && app.s.levels.length > 1) app.exitTo(app.s.levels.length - 2);
    },
    overlay(ctx) {
      if (mode.kind === 'marquee') {
        const m = mul(st.view(), st.levelM());
        const a = apply(m, mode.start.x, mode.start.y);
        const b = apply(m, mode.cur.x, mode.cur.y);
        ctx.strokeStyle = ACCENT;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        ctx.setLineDash([]);
      }
      const mp = motionPathHandle();
      if (mp) {
        const m = mul(st.view(), mul(st.levelM(), layerMatrix(app.timeline, mp.layer, app.frame)));
        const a = apply(m, mp.a.x, mp.a.y);
        const b = apply(m, mp.b.x, mp.b.y);
        const c = apply(m, mp.c.x, mp.c.y);
        ctx.strokeStyle = '#7d6ad6';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([3, 3]);
        strokePoly(ctx, [a, c, b]);
        ctx.setLineDash([]);
        ctx.strokeStyle = '#7d6ad6';
        circle(ctx, c, 5, '#fff');
        ctx.lineWidth = 1;
      }
      const hh = hintHandles();
      if (hh) {
        // Start hints yellow, end hints green, lettered a, b, c… like Animate.
        ctx.save();
        ctx.font = 'bold 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        hh.pts.forEach((q, i) => {
          ctx.fillStyle = hh.start ? '#ffd84d' : '#5ad15a';
          ctx.strokeStyle = '#333';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(q.x, q.y, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#222';
          ctx.fillText(String.fromCharCode(97 + i), q.x, q.y + 0.5);
        });
        ctx.restore();
      }
    },
    key(e) {
      if (e.key === 'Escape' && mode.kind !== 'none') {
        app.cancelGesture();
        mode = { kind: 'none' };
        return true;
      }
      return false;
    },
  };
}

// ---------------------------------------------------------------------------
// Subselection (A): edit nodes and handles

/** Contour c of a Bézier shape: 0 is the main outline, 1.. are the extra contours (holes and islands). */
function contourOf(el: BezierEl, c: number): BezierNode[] | undefined {
  return c === 0 ? el.nodes : el.contours?.[c - 1];
}

/** Split segment i→i+1 of a contour at t (de Casteljau), so the curve keeps its shape. */
export function splitSegment(nodes: BezierNode[], i: number, t: number, closed: boolean): number {
  const j = (i + 1) % nodes.length;
  if (!closed && j === 0) return -1;
  const a = nodes[i];
  const b = nodes[j];
  const lerp = (p: Point, q: Point): Point => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  const p0 = { x: a.x, y: a.y };
  const p1 = { x: a.ox, y: a.oy };
  const p2 = { x: b.ix, y: b.iy };
  const p3 = { x: b.x, y: b.y };
  const q0 = lerp(p0, p1);
  const q1 = lerp(p1, p2);
  const q2 = lerp(p2, p3);
  const r0 = lerp(q0, q1);
  const r1 = lerp(q1, q2);
  const m = lerp(r0, r1);
  a.ox = q0.x;
  a.oy = q0.y;
  b.ix = q2.x;
  b.iy = q2.y;
  nodes.splice(i + 1, 0, { x: m.x, y: m.y, ix: r0.x, iy: r0.y, ox: r1.x, oy: r1.y });
  return i + 1;
}

function cubicAt(a: BezierNode, b: BezierNode, t: number): Point {
  const u = 1 - t;
  const k0 = u * u * u;
  const k1 = 3 * u * u * t;
  const k2 = 3 * u * t * t;
  const k3 = t * t * t;
  return { x: k0 * a.x + k1 * a.ox + k2 * b.ix + k3 * b.x, y: k0 * a.y + k1 * a.oy + k2 * b.iy + k3 * b.y };
}

function subselectTool(st: StageApi): Tool {
  const app = st.app;
  let drag: { layer: Layer; id: string; c: number; node: number; part: 'node' | 'in' | 'out'; start: Point; orig: BezierEl | PathEl } | null = null;
  let activeNode: { id: string; c: number; node: number } | null = null;
  const isActive = (c: number, node: number) => activeNode?.c === c && activeNode.node === node;

  const target = (): { layer: Layer; el: BezierEl | PathEl } | null => {
    const sel = app.selectedElements();
    if (sel.length !== 1) return null;
    const { layer, el } = sel[0];
    if (!isShape(el)) return null;
    return { layer, el: toBezier(el) };
  };

  const nodesOnScreen = (layer: Layer, el: BezierEl | PathEl) => {
    const m = mul(layerToScreen(st, layer), elementMatrix(el.tf));
    const out: { c: number; node: number; p: Point; i?: Point; o?: Point }[] = [];
    if (el.kind === 'path') {
      const step = Math.max(1, Math.floor(el.pts.length / 2 / 60));
      for (let i = 0; i < el.pts.length / 2; i += step) out.push({ c: 0, node: i, p: apply(m, el.pts[i * 2], el.pts[i * 2 + 1]) });
      return { m, list: out };
    }
    [el.nodes, ...(el.contours ?? [])].forEach((ns, c) => ns.forEach((n, i) => out.push({ c, node: i, p: apply(m, n.x, n.y), i: apply(m, n.ix, n.iy), o: apply(m, n.ox, n.oy) })));
    return { m, list: out };
  };

  /** The closest point on the outline (any contour) within 6 screen pixels. */
  const nearSegment = (layer: Layer, el: BezierEl, screen: Point): { c: number; i: number; t: number } | null => {
    const m = mul(layerToScreen(st, layer), elementMatrix(el.tf));
    let best: { c: number; i: number; t: number; d: number } | null = null;
    [el.nodes, ...(el.contours ?? [])].forEach((ns, c) => {
      const closed = c > 0 || el.closed;
      const segs = closed ? ns.length : ns.length - 1;
      for (let i = 0; i < segs; i++) {
        const a = ns[i];
        const b = ns[(i + 1) % ns.length];
        for (let k = 1; k < 40; k++) {
          const t = k / 40;
          const q = cubicAt(a, b, t);
          const s = apply(m, q.x, q.y);
          const d = Math.hypot(s.x - screen.x, s.y - screen.y);
          if (d < 6 && (!best || d < best.d)) best = { c, i, t, d };
        }
      }
    });
    return best;
  };

  return {
    cursor: 'default',
    down(p) {
      const t = target();
      if (t) {
        const { m, list } = nodesOnScreen(t.layer, t.el);
        for (const n of list) {
          for (const part of ['in', 'out', 'node'] as const) {
            const q = part === 'node' ? n.p : part === 'in' ? n.i : n.o;
            if (!q) continue;
            if (part !== 'node' && !isActive(n.c, n.node)) continue;
            if (Math.hypot(q.x - p.screen.x, q.y - p.screen.y) < 6) {
              app.beginGesture('Edit Points');
              const kf = app.editTarget(t.layer, true);
              const cur = kf?.elements.find((e) => e.id === t.el.id);
              if (!kf || !cur || !isShape(cur)) return app.cancelGesture();
              const ed = toBezier(cur);
              replaceEl(kf, ed);
              drag = { layer: t.layer, id: ed.id, c: n.c, node: n.node, part, start: apply(invert(m), p.screen.x, p.screen.y), orig: clone(ed) };
              activeNode = { id: ed.id, c: n.c, node: n.node };
              st.invalidate();
              return;
            }
          }
        }
      }
      const hit = st.hitTest(p.t);
      activeNode = null;
      if (hit) {
        app.selection = [{ layerId: hit.layer.id, id: hit.el.id }];
        app.layerId = hit.layer.id;
      } else app.selection = [];
      app.emit('ui');
    },
    dbl(p) {
      // Double-click the outline to add an anchor there without changing the curve.
      const t = target();
      if (!t) return;
      const asBez = t.el.kind === 'bezier' ? t.el : null;
      if (!asBez) return;
      const near = nearSegment(t.layer, asBez, p.screen);
      if (!near) return;
      app.edit('Add Point', () => {
        const kf = app.editTarget(t.layer, true);
        const cur = kf?.elements.find((x) => x.id === t.el.id);
        if (!kf || !cur || !isShape(cur)) return;
        const ed = toBezier(cur);
        if (ed.kind !== 'bezier') return;
        const ns = contourOf(ed, near.c);
        if (!ns) return;
        const at = splitSegment(ns, near.i, near.t, near.c > 0 || ed.closed);
        replaceEl(kf, ed);
        if (at >= 0) activeNode = { id: ed.id, c: near.c, node: at };
      });
    },
    drag(p) {
      if (!drag) return;
      const kf = app.editTarget(drag.layer, true);
      const el = kf?.elements.find((e) => e.id === drag?.id);
      if (!el) return;
      const m = mul(layerToScreen(st, drag.layer), elementMatrix(el.tf));
      const q = apply(invert(m), p.screen.x, p.screen.y);
      const dx = q.x - drag.start.x;
      const dy = q.y - drag.start.y;
      if (el.kind === 'path' && drag.orig.kind === 'path') {
        el.pts[drag.node * 2] = drag.orig.pts[drag.node * 2] + dx;
        el.pts[drag.node * 2 + 1] = drag.orig.pts[drag.node * 2 + 1] + dy;
      } else if (el.kind === 'bezier' && drag.orig.kind === 'bezier') {
        const o = contourOf(drag.orig, drag.c)?.[drag.node];
        const n = contourOf(el, drag.c)?.[drag.node];
        if (!o || !n) return;
        if (drag.part === 'node') Object.assign(n, { x: o.x + dx, y: o.y + dy, ix: o.ix + dx, iy: o.iy + dy, ox: o.ox + dx, oy: o.oy + dy });
        else if (drag.part === 'out') {
          n.ox = o.ox + dx;
          n.oy = o.oy + dy;
          if (!p.alt) {
            n.ix = n.x - (n.ox - n.x);
            n.iy = n.y - (n.oy - n.y);
          }
        } else {
          n.ix = o.ix + dx;
          n.iy = o.iy + dy;
          if (!p.alt) {
            n.ox = n.x - (n.ix - n.x);
            n.oy = n.y - (n.iy - n.y);
          }
        }
      }
      app.emit('frame');
    },
    up() {
      if (drag) app.endGesture();
      drag = null;
    },
    key(e) {
      if ((e.key === 'Delete' || e.key === 'Backspace') && activeNode) {
        const sel = app.selection[0];
        const t = target();
        if (!sel || !t) return false;
        app.edit('Delete Point', () => {
          const kf = app.editTarget(t.layer, true);
          const cur = kf?.elements.find((x) => x.id === sel.id);
          if (!kf || !cur || !isShape(cur) || !activeNode) return;
          const ed = toBezier(cur);
          if (ed.kind === 'bezier') {
            const ns = contourOf(ed, activeNode.c);
            if (ns && ns.length > 2) ns.splice(activeNode.node, 1);
            else if (ns && activeNode.c > 0) {
              // Deleting a hole's last points removes the hole.
              ed.contours?.splice(activeNode.c - 1, 1);
              if (!ed.contours?.length) delete ed.contours;
            }
          } else if (ed.kind === 'path' && ed.pts.length > 4) ed.pts.splice(activeNode.node * 2, 2);
          replaceEl(kf, ed);
        });
        activeNode = null;
        return true;
      }
      return false;
    },
    overlay(ctx) {
      const t = target();
      if (!t) return;
      const { m, list } = nodesOnScreen(t.layer, t.el);
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1;
      ctx.save();
      const dpr = ctx.getTransform().a;
      ctx.setTransform(...(mul([dpr, 0, 0, dpr, 0, 0], m) as Mat));
      ctx.lineWidth = 1 / Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]) || 1);
      ctx.stroke(shapePath(t.el));
      ctx.restore();
      for (const n of list) {
        if (isActive(n.c, n.node) && n.i && n.o) {
          strokePoly(ctx, [n.i, n.p, n.o]);
          circle(ctx, n.i, 3, ACCENT);
          circle(ctx, n.o, 3, ACCENT);
        }
        square(ctx, n.p, 3, isActive(n.c, n.node) ? ACCENT : '#fff');
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Lasso (L)

function lassoTool(st: StageApi): Tool {
  const app = st.app;
  let pts: Point[] = [];
  let hover: Point | null = null;
  /** Polygon mode: corners clicked so far. */
  let poly = false;

  const selectInside = (shape: Point[], add: boolean) => {
    const sel = add ? [...app.selection] : [];
    for (const layer of app.timeline.layers) {
      if (layerLocked(app.timeline, layer) || !layerVisible(app.timeline, layer)) continue;
      const lm = layerMatrix(app.timeline, layer, app.frame);
      for (const el of resolveLayer(layer, app.frame, app.timeline).elements) {
        if (el.kind === 'erase') continue;
        const corners = elementCorners(el, app.doc);
        const b = elementBounds(el, app.doc);
        if (!corners || !b) continue;
        const c = apply(lm, b.x + b.w / 2, b.y + b.h / 2);
        const inside = pointInPolygon(c, shape) || corners.some((q) => pointInPolygon(apply(lm, q.x, q.y), shape));
        if (inside && !sel.some((s) => s.id === el.id)) sel.push({ layerId: layer.id, id: el.id });
      }
    }
    app.selection = sel;
    app.emit('ui');
  };
  const finishPoly = (add: boolean) => {
    if (pts.length > 2) selectInside(pts, add);
    pts = [];
    poly = false;
    st.invalidate();
  };

  const wand = (p: Point) => {
    const hit = st.hitTest(p);
    const fill = hit && isShape(hit.el) ? hit.el.style.fill : null;
    if (!hit || !isShape(hit.el) || !isBitmapFill(fill)) {
      app.notify('Magic Wand works on broken-apart bitmaps: select a bitmap and choose Modify › Break Apart');
      return;
    }
    const item = findItem(app.doc, fill.assetId);
    const img = item && item.kind === 'bitmap' ? getImage(item) : null;
    if (!item || item.kind !== 'bitmap' || !img || !img.naturalWidth) return;
    const { layer, el } = hit;
    // Stage → shape space → picture (library size) → image pixels.
    const lm = mul(layerMatrix(app.timeline, layer, app.frame), elementMatrix(el.tf));
    const local = apply(invert(lm), p.x, p.y);
    const pic = apply(invert(fill.m), local.x, local.y);
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    const kx = W / item.width;
    const ky = H / item.height;
    const gx = Math.floor(pic.x * kx);
    const gy = Math.floor(pic.y * ky);
    const tx = Math.floor(gx / W);
    const ty = Math.floor(gy / H);
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const x = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    x.drawImage(img, 0, 0);
    const data = x.getImageData(0, 0, W, H);
    const mask = wandMask(data, gx - tx * W, gy - ty * H, app.opts.wandThreshold);
    if (!mask) return;
    const loops = traceMask(mask, W, H).map((l) => {
      const out: number[] = [];
      for (let i = 0; i < l.length; i += 2) {
        const q = apply(fill.m, (l[i] + tx * W) / kx, (l[i + 1] + ty * H) / ky);
        out.push(q.x, q.y);
      }
      return out;
    });
    void import('./shapeOps').then((o) => {
      const id = uid('e');
      let done = false;
      app.edit('Magic Wand', () => {
        const kf = app.editTarget(layer);
        const idx = kf?.elements.findIndex((e) => e.id === el.id) ?? -1;
        const cur = kf?.elements[idx];
        if (!kf || !cur || !isShape(cur)) return;
        const r = o.splitByRegion(cur, loops, id);
        if (!r) return;
        kf.elements.splice(idx, 1, ...(r.rest ? [r.rest] : []), r.inside);
        done = true;
      });
      if (done) {
        app.selection = [{ layerId: layer.id, id }];
        app.layerId = layer.id;
      }
      app.emit('ui');
    });
  };

  return {
    cursor: 'crosshair',
    down(p) {
      if (app.opts.lassoMode === 'wand') return wand(p.t);
      if (app.opts.lassoMode === 'polygon') {
        if (poly && pts.length > 2) {
          const m = mul(st.view(), st.levelM());
          const f = apply(m, pts[0].x, pts[0].y);
          if (Math.hypot(f.x - p.screen.x, f.y - p.screen.y) < 8) return finishPoly(p.shift);
        }
        if (!poly) {
          poly = true;
          pts = [];
        }
        pts.push(p.t);
        st.invalidate();
        return;
      }
      pts = [p.t];
      if (!p.shift) app.selection = [];
    },
    drag(p) {
      if (app.opts.lassoMode !== 'freehand') return;
      pts.push(p.t);
      st.invalidate();
    },
    hover(p) {
      hover = p.t;
      if (poly) st.invalidate();
    },
    up(p) {
      if (app.opts.lassoMode !== 'freehand') return;
      if (pts.length > 2) selectInside(pts, !!p?.shift || app.selection.length > 0);
      pts = [];
      app.emit('ui');
    },
    dbl(p) {
      if (poly) {
        pts.pop();
        finishPoly(p.shift);
      }
    },
    key(e) {
      if (!poly) return false;
      if (e.key === 'Enter') finishPoly(e.shiftKey);
      else if (e.key === 'Escape') {
        pts = [];
        poly = false;
        st.invalidate();
      } else return false;
      return true;
    },
    cancel() {
      pts = [];
      poly = false;
    },
    overlay(ctx) {
      const shown = poly && hover ? [...pts, hover] : pts;
      if (shown.length < 2) return;
      const m = mul(st.view(), st.levelM());
      ctx.strokeStyle = ACCENT;
      ctx.setLineDash([4, 3]);
      strokePoly(ctx, shown.map((q) => apply(m, q.x, q.y)), true);
      ctx.setLineDash([]);
    },
  };
}

// ---------------------------------------------------------------------------
// Free Transform (Q): scale, rotate, skew, flip by dragging, move the transformation point

interface Box {
  /** Box (unit square) -> timeline space. */
  m: Mat;
  pivot: Point;
  single: { layer: Layer; id: string } | null;
}

function selectionBox(st: StageApi): Box | null {
  const app = st.app;
  const sel = app.selectedElements();
  if (!sel.length) return null;
  if (sel.length === 1) {
    const { layer, el } = sel[0];
    const local = elementBounds({ ...el, tf: undefined } as Element, app.doc);
    if (!local) return null;
    const lm = mul(layerMatrix(app.timeline, layer, app.frame), elementMatrix(el.tf));
    const w = Math.max(local.w, 1e-3);
    const h = Math.max(local.h, 1e-3);
    const m = mul(lm, [w, 0, 0, h, local.x, local.y]);
    const tf = el.tf ?? etf();
    const pivot = apply(layerMatrix(app.timeline, layer, app.frame), tf.x + tf.px, tf.y + tf.py);
    const hasPivot = !!el.tf && (tf.px !== 0 || tf.py !== 0);
    return { m, pivot: hasPivot ? pivot : apply(m, 0.5, 0.5), single: { layer, id: el.id } };
  }
  const b = app.selectionBounds();
  if (!b) return null;
  const m: Mat = [Math.max(b.w, 1e-3), 0, 0, Math.max(b.h, 1e-3), b.x, b.y];
  return { m, pivot: st.pivot ?? apply(m, 0.5, 0.5), single: null };
}

function transformTool(st: StageApi): Tool {
  const app = st.app;
  type Part = 'move' | 'pivot' | 'rotate' | 'skew-x' | 'skew-y' | `scale-${number}-${number}`;
  let drag: { part: Part; box: Box; start: Point; orig: Map<string, string>; u0: Point } | null = null;
  let hoverPart: Part | null = null;

  const partAt = (box: Box, screen: Point): Part | null => {
    const sm = mul(mul(st.view(), st.levelM()), box.m);
    const pv = apply(mul(st.view(), st.levelM()), box.pivot.x, box.pivot.y);
    if (Math.hypot(pv.x - screen.x, pv.y - screen.y) < 7) return 'pivot';
    for (const [u, v] of [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]]) {
      const q = apply(sm, u, v);
      if (Math.hypot(q.x - screen.x, q.y - screen.y) < 7) return `scale-${u}-${v}` as Part;
    }
    const inv = invert(sm);
    const uv = apply(inv, screen.x, screen.y);
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => apply(sm, u, v));
    if (uv.x >= 0 && uv.x <= 1 && uv.y >= 0 && uv.y <= 1) {
      // Near an edge (not a handle): skew.
      const edges = [[0, 1], [1, 2], [2, 3], [3, 0]];
      for (const [a, b] of edges) if (distToSegment(screen, corners[a], corners[b]) < 4) return a % 2 === 0 ? 'skew-x' : 'skew-y';
      return 'move';
    }
    if (corners.some((c) => Math.hypot(c.x - screen.x, c.y - screen.y) < 24)) return 'rotate';
    return null;
  };

  const applyM = (M: Mat) => {
    if (!drag) return;
    for (const item of app.selection) {
      const layer = app.findLayer(item.layerId);
      const el = app.editableElement(item);
      const orig = drag.orig.get(item.id);
      if (!layer || !el || !orig) continue;
      const tf = JSON.parse(orig) as NonNullable<Element['tf']>;
      const lm = layerMatrix(app.timeline, layer, app.frame);
      const local = mul(mul(invert(lm), M), lm);
      el.tf = tf;
      setMatrix(el.tf, mul(local, elementMatrix(tf)));
    }
    app.emit('frame');
  };

  return {
    cursor: 'default',
    hover(p) {
      const box = selectionBox(st);
      hoverPart = box ? partAt(box, p.screen) : null;
      const cursors: Record<string, string> = { move: 'move', pivot: 'crosshair', rotate: 'alias', 'skew-x': 'ew-resize', 'skew-y': 'ns-resize' };
      st.wrap.style.setProperty('--tool-cursor', hoverPart ? (cursors[hoverPart] ?? 'nwse-resize') : 'default');
    },
    down(p) {
      let box = selectionBox(st);
      let part = box ? partAt(box, p.screen) : null;
      if (!part) {
        const hit = st.hitTest(p.t);
        if (hit) {
          app.selection = [{ layerId: hit.layer.id, id: hit.el.id }];
          st.pivot = null;
          app.emit('ui');
          box = selectionBox(st);
          part = 'move';
        } else {
          app.deselect();
          return;
        }
      }
      if (!box || !part) return;
      app.beginGesture(part === 'pivot' ? 'Move Transformation Point' : part === 'move' ? 'Move' : 'Transform');
      // Materialise transforms with a centred pivot first.
      const orig = new Map<string, string>();
      for (const item of app.selection) {
        const el = app.editableElement(item);
        if (!el) continue;
        if (!el.tf || (el.tf.px === 0 && el.tf.py === 0)) {
          el.tf ??= etf();
          const b = elementBounds({ ...el, tf: undefined } as Element, app.doc);
          if (b) setPivot(el.tf, b.x + b.w / 2, b.y + b.h / 2);
        }
        orig.set(item.id, JSON.stringify(el.tf));
      }
      drag = { part, box, start: p.t, orig, u0: apply(invert(box.m), p.t.x, p.t.y) };
    },
    drag(p) {
      if (!drag) return;
      const { box, part } = drag;
      if (part === 'pivot') {
        const q = st.snapPoint(p.t);
        if (box.single) {
          const el = app.editableElement({ layerId: box.single.layer.id, id: box.single.id });
          if (el?.tf) {
            const lm = layerMatrix(app.timeline, box.single.layer, app.frame);
            const lq = apply(invert(mul(lm, elementMatrix(el.tf))), q.x, q.y);
            setPivot(el.tf, lq.x, lq.y);
          }
          app.emit('frame');
        } else {
          st.pivot = q;
          st.invalidate();
        }
        return;
      }
      if (part === 'move') {
        const dx = p.t.x - drag.start.x;
        const dy = p.t.y - drag.start.y;
        applyM(translate(dx, dy));
        return;
      }
      if (part === 'rotate') {
        const c = box.pivot;
        let deg = ((Math.atan2(p.t.y - c.y, p.t.x - c.x) - Math.atan2(drag.start.y - c.y, drag.start.x - c.x)) * 180) / Math.PI;
        if (p.shift) deg = Math.round(deg / 15) * 15;
        applyM(mul(mul(translate(c.x, c.y), rotate(deg)), translate(-c.x, -c.y)));
        return;
      }
      const inv = invert(box.m);
      const uv = apply(inv, p.t.x, p.t.y);
      const pu = apply(inv, box.pivot.x, box.pivot.y);
      if (part === 'skew-x' || part === 'skew-y') {
        const anchorV = p.alt ? pu.y : drag.u0.y < 0.5 ? 1 : 0;
        const anchorU = p.alt ? pu.x : drag.u0.x < 0.5 ? 1 : 0;
        let S: Mat;
        if (part === 'skew-x') {
          const k = (uv.x - drag.u0.x) / ((drag.u0.y - anchorV) || 1);
          S = mul(mul(translate(0, anchorV), [1, 0, k, 1, 0, 0]), translate(0, -anchorV));
        } else {
          const k = (uv.y - drag.u0.y) / ((drag.u0.x - anchorU) || 1);
          S = mul(mul(translate(anchorU, 0), [1, k, 0, 1, 0, 0]), translate(-anchorU, 0));
        }
        applyM(mul(mul(box.m, S), inv));
        return;
      }
      // Scale from the opposite handle (Alt: from the transformation point).
      const [, us, vs] = part.split('-').map(Number);
      const au = p.alt ? pu.x : 1 - us;
      const av = p.alt ? pu.y : 1 - vs;
      let sx = us === 0.5 ? 1 : (uv.x - au) / ((us - au) || 1e-6);
      let sy = vs === 0.5 ? 1 : (uv.y - av) / ((vs - av) || 1e-6);
      if (p.shift && us !== 0.5 && vs !== 0.5) {
        const k = Math.max(Math.abs(sx), Math.abs(sy));
        sx = Math.sign(sx || 1) * k;
        sy = Math.sign(sy || 1) * k;
      }
      const S = mul(mul(translate(au, av), scale(sx, sy)), translate(-au, -av));
      applyM(mul(mul(box.m, S), inv));
    },
    up() {
      if (drag) app.endGesture();
      drag = null;
      st.invalidate();
    },
    overlay(ctx) {
      const box = selectionBox(st);
      if (!box) return;
      const sm = mul(mul(st.view(), st.levelM()), box.m);
      const pts = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => apply(sm, u, v));
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1;
      strokePoly(ctx, pts, true);
      for (const [u, v] of [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]]) square(ctx, apply(sm, u, v), 3.5);
      const pv = apply(mul(st.view(), st.levelM()), box.pivot.x, box.pivot.y);
      ctx.strokeStyle = '#111';
      circle(ctx, pv, 4.5, '#fff');
      ctx.strokeStyle = ACCENT;
    },
  };
}

// ---------------------------------------------------------------------------
// Pen (P)

function penTool(st: StageApi): Tool {
  const app = st.app;
  let nodes: BezierNode[] = [];
  let hover: Point | null = null;
  let dragging = false;

  const finish = (closed: boolean) => {
    if (nodes.length >= 2) {
      const layer = app.layer;
      const inv = invert(layerMatrix(app.timeline, layer, app.frame));
      const ln = nodes.map((n) => {
        const p = apply(inv, n.x, n.y);
        const i = apply(inv, n.ix, n.iy);
        const o = apply(inv, n.ox, n.oy);
        return { x: p.x, y: p.y, ix: i.x, iy: i.y, ox: o.x, oy: o.y };
      });
      commit(app, 'Pen', () => ({ id: uid('e'), kind: 'bezier', nodes: ln, closed, style: styleFor(app, closed) }));
    }
    nodes = [];
    st.invalidate();
  };

  return {
    cursor: 'crosshair',
    down(p) {
      if (!canDraw(app)) return;
      const q = st.snapPoint(p.t);
      if (nodes.length >= 2) {
        const f = nodes[0];
        const m = mul(st.view(), st.levelM());
        const fs = apply(m, f.x, f.y);
        if (Math.hypot(fs.x - p.screen.x, fs.y - p.screen.y) < 8) return finish(true);
      }
      nodes.push({ x: q.x, y: q.y, ix: q.x, iy: q.y, ox: q.x, oy: q.y });
      dragging = true;
      st.invalidate();
    },
    drag(p) {
      if (!dragging) return;
      const n = nodes[nodes.length - 1];
      n.ox = p.t.x;
      n.oy = p.t.y;
      n.ix = n.x - (p.t.x - n.x);
      n.iy = n.y - (p.t.y - n.y);
      st.invalidate();
    },
    up() {
      dragging = false;
    },
    hover(p) {
      hover = p.t;
      if (nodes.length) st.invalidate();
    },
    dbl() {
      nodes.pop();
      finish(false);
    },
    key(e) {
      if (!nodes.length) return false;
      if (e.key === 'Enter') {
        finish(false);
        return true;
      }
      if (e.key === 'Escape') {
        nodes = [];
        st.invalidate();
        return true;
      }
      return false;
    },
    cancel() {
      finish(false);
    },
    overlay(ctx) {
      if (!nodes.length) return;
      const m = mul(st.view(), st.levelM());
      const P = (x: number, y: number) => apply(m, x, y);
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      const f = P(nodes[0].x, nodes[0].y);
      ctx.moveTo(f.x, f.y);
      for (let i = 1; i < nodes.length; i++) {
        const a = nodes[i - 1];
        const b = nodes[i];
        const c1 = P(a.ox, a.oy);
        const c2 = P(b.ix, b.iy);
        const e = P(b.x, b.y);
        ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, e.x, e.y);
      }
      if (hover && !dragging) {
        const l = nodes[nodes.length - 1];
        const c1 = P(l.ox, l.oy);
        const h = P(hover.x, hover.y);
        ctx.quadraticCurveTo(c1.x, c1.y, h.x, h.y);
      }
      ctx.stroke();
      ctx.lineWidth = 1;
      const last = nodes[nodes.length - 1];
      strokePoly(ctx, [P(last.ix, last.iy), P(last.x, last.y), P(last.ox, last.oy)]);
      for (const n of nodes) square(ctx, P(n.x, n.y), 3);
    },
  };
}

// ---------------------------------------------------------------------------
// Freehand: pencil (Shift+Y) and brushes (B)

function freehandTool(st: StageApi, kind: 'pencil' | 'brush'): Tool {
  const app = st.app;
  let pts: number[] = [];
  let widths: number[] = [];
  let last: { x: number; y: number; t: number } | null = null;
  let active = false;
  let pressureSeen = false;

  const widthFor = (p: Ptr): number => {
    const o = app.opts;
    const size = o.brushSize;
    if (kind === 'pencil' || o.brushType === 'classic') return size;
    let k = 1;
    if (p.pointerType === 'pen' && o.pressure) {
      pressureSeen = true;
      k = 0.15 + 0.85 * Math.max(0, Math.min(1, p.pressure || 0.5));
    } else if (o.brushType === 'fluid' && last) {
      // Mouse: thinner when moving fast.
      const v = Math.hypot(p.t.x - last.x, p.t.y - last.y) / Math.max(1, p.time - last.t);
      k = Math.max(0.35, 1 - v * st.unitsPerPx() ** -1 * 0.04);
    }
    return size * k;
  };

  return {
    cursor: 'crosshair',
    down(p) {
      if (!canDraw(app)) return;
      active = true;
      pressureSeen = false;
      pts = [p.t.x, p.t.y];
      last = { x: p.t.x, y: p.t.y, t: p.time };
      widths = [widthFor(p)];
    },
    drag(p) {
      if (!active) return;
      const lx = pts[pts.length - 2];
      const ly = pts[pts.length - 1];
      if (Math.hypot(p.t.x - lx, p.t.y - ly) < 0.6 * st.unitsPerPx()) return;
      const w = widthFor(p);
      // Smooth width changes.
      widths.push(widths[widths.length - 1] * 0.6 + w * 0.4);
      pts.push(p.t.x, p.t.y);
      last = { x: p.t.x, y: p.t.y, t: p.time };
      st.invalidate();
    },
    up() {
      if (!active) return;
      active = false;
      const layer = app.layer;
      const inv = invert(layerMatrix(app.timeline, layer, app.frame));
      const local: number[] = [];
      for (let i = 0; i < pts.length; i += 2) {
        const q = apply(inv, pts[i], pts[i + 1]);
        local.push(q.x, q.y);
      }
      const eps = (0.2 + (app.opts.smoothing / 100) * 2.5) * st.unitsPerPx();
      const isBrush = kind === 'brush';
      const variable = isBrush && app.opts.brushType !== 'paint';
      const s = simplify(local, variable ? widths : undefined, eps);
      // Taper the ends of pressure-less fluid strokes.
      let w = s.widths;
      if (variable && w && app.opts.brushType === 'fluid' && !pressureSeen && w.length > 4) {
        w = w.map((x, i) => x * Math.min(1, 0.35 + Math.min(i, w!.length - 1 - i) * 0.25));
      }
      const n = s.pts.length;
      const closed = !isBrush && n > 6 && Math.hypot(s.pts[0] - s.pts[n - 2], s.pts[1] - s.pts[n - 1]) < 6 * st.unitsPerPx();
      const mode = isBrush ? app.opts.brushMode : 'normal';
      const pencil = kind === 'pencil' ? app.opts.pencilMode : 'ink';
      if (mode !== 'normal' || pencil !== 'ink') {
        const make = (): PathEl => {
          const style: Style = isBrush
            ? { stroke: app.opts.fillOn && app.opts.brushType !== 'paint' ? (typeof app.opts.fillColor === 'string' ? app.opts.fillColor : app.opts.strokeColor) : app.opts.strokeColor, strokeWidth: variable ? 0 : app.opts.brushSize, fill: null, dash: app.opts.brushType === 'paint' ? app.opts.dash : 'solid' }
            : { stroke: app.opts.strokeColor, strokeWidth: app.opts.strokeWidth, fill: null, dash: app.opts.dash };
          const el: PathEl = { id: uid('e'), kind: 'path', pts: s.pts, closed, style };
          if (variable) el.widths = (w ?? s.pts.map(() => app.opts.brushSize)).map((x) => Math.round(x * 100) / 100);
          return el;
        };
        const selected = new Set(app.selection.filter((q) => q.layerId === layer.id).map((q) => q.id));
        const start = { x: local[0], y: local[1] };
        pts = [];
        widths = [];
        void import('./shapeOps').then((o) => {
          if (!canDraw(app, layer)) return;
          app.edit(kind === 'pencil' ? 'Pencil' : 'Brush', () => {
            const kf = app.editTarget(layer);
            if (!kf) return;
            let el: ShapeEl | null = make();
            if (pencil === 'straighten') el = o.straightenShape(el) ?? el;
            else if (pencil === 'smooth') el = o.smoothShape(el) ?? el;
            if (mode !== 'normal') {
              // A fixed-width Paint Brush stroke becomes a filled mark first.
              if (!(el.kind === 'path' && el.widths?.length) && el.style.strokeWidth > 0) el = o.linesToFills(el, () => uid('e'))?.[0] ?? el;
              el = o.clipPaint(el, kf.elements, mode, { selected, start, newId: () => uid('e') });
            }
            if (!el) return;
            if (mode === 'behind') kf.elements.unshift(el);
            else app.commitShape(kf, el);
          });
          st.invalidate();
        });
        st.invalidate();
        return;
      }
      commit(app, kind === 'pencil' ? 'Pencil' : 'Brush', () => {
        const style: Style = isBrush
          ? { stroke: app.opts.fillOn && app.opts.brushType !== 'paint' ? (typeof app.opts.fillColor === 'string' ? app.opts.fillColor : app.opts.strokeColor) : app.opts.strokeColor, strokeWidth: variable ? 0 : app.opts.brushSize, fill: null, dash: app.opts.brushType === 'paint' ? app.opts.dash : 'solid' }
          : { stroke: app.opts.strokeColor, strokeWidth: app.opts.strokeWidth, fill: null, dash: app.opts.dash };
        const el: PathEl = { id: uid('e'), kind: 'path', pts: s.pts, closed, style };
        if (variable) el.widths = (w ?? s.pts.map(() => app.opts.brushSize)).map((x) => Math.round(x * 100) / 100);
        return el;
      });
      pts = [];
      widths = [];
      st.invalidate();
    },
    abort() {
      active = false;
      pts = [];
      widths = [];
      st.invalidate();
    },
    overlay(ctx) {
      if (!active || pts.length < 2) return;
      const m = mul(st.view(), st.levelM());
      const k = 1 / st.unitsPerPx();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const color = kind === 'brush' && app.opts.fillOn && app.opts.brushType !== 'paint' && typeof app.opts.fillColor === 'string' ? app.opts.fillColor : app.opts.strokeColor;
      ctx.strokeStyle = color;
      for (let i = 2; i < pts.length; i += 2) {
        const a = apply(m, pts[i - 2], pts[i - 1]);
        const b = apply(m, pts[i], pts[i + 1]);
        ctx.lineWidth = Math.max(1, (kind === 'brush' ? widths[i / 2] : app.opts.strokeWidth) * k);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.lineWidth = 1;
    },
  };
}

// ---------------------------------------------------------------------------
// Line (N), rectangle (R), oval (O), polystar

function shapeTool(st: StageApi, kind: 'line' | 'rect' | 'oval' | 'star'): Tool {
  const app = st.app;
  let start: Point | null = null;
  let cur: Point | null = null;
  let mods = { shift: false, alt: false };

  const build = (layer: Layer): ShapeEl | null => {
    if (!start || !cur) return null;
    const inv = invert(layerMatrix(app.timeline, layer, app.frame));
    let a = start;
    let b = cur;
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    if (mods.shift) {
      if (kind === 'line') {
        const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(dx, dy);
        dx = Math.cos(ang) * len;
        dy = Math.sin(ang) * len;
      } else {
        const s = Math.max(Math.abs(dx), Math.abs(dy));
        dx = Math.sign(dx || 1) * s;
        dy = Math.sign(dy || 1) * s;
      }
    }
    if (mods.alt && kind !== 'line') a = { x: a.x - dx, y: a.y - dy };
    b = { x: start.x + dx, y: start.y + dy };
    const la = apply(inv, a.x, a.y);
    const lb = apply(inv, b.x, b.y);
    const o = app.opts;
    const id = uid('e');
    if (kind === 'line') return { id, kind: 'line', x: la.x, y: la.y, w: lb.x - la.x, h: lb.y - la.y, style: styleFor(app, false) };
    const r = normRect(la.x, la.y, lb.x - la.x, lb.y - la.y);
    if (r.w < 1 && r.h < 1) return null;
    if (kind === 'rect') return { id, kind: 'rect', ...r, radius: o.rectRadius, style: styleFor(app, true) };
    if (kind === 'oval') return { id, kind: 'oval', ...r, start: o.ovalStart, end: o.ovalEnd, inner: o.ovalInner, style: styleFor(app, true) };
    return { id, kind: 'star', ...r, sides: o.starSides, star: o.starStyle === 'star', depth: o.starDepth, style: styleFor(app, true) };
  };

  return {
    cursor: 'crosshair',
    down(p) {
      if (!canDraw(app)) return;
      start = st.snapPoint(p.t);
      cur = start;
    },
    drag(p) {
      if (!start) return;
      cur = st.snapPoint(p.t);
      mods = { shift: p.shift, alt: p.alt };
      st.invalidate();
    },
    up() {
      if (start && cur && (Math.abs(cur.x - start.x) > 0.5 || Math.abs(cur.y - start.y) > 0.5)) {
        const label = { line: 'Line', rect: 'Rectangle', oval: 'Oval', star: 'PolyStar' }[kind];
        commit(app, label, (layer) => build(layer));
      }
      start = cur = null;
      st.invalidate();
    },
    abort() {
      start = cur = null;
      st.invalidate();
    },
    overlay(ctx) {
      const el = build(app.layer);
      if (el) previewElement(st, ctx, el, app.layer);
    },
  };
}

// ---------------------------------------------------------------------------
// Paint Bucket (K), Ink Bottle (S), Eyedropper (I)

function bucketTool(st: StageApi): Tool {
  const app = st.app;
  return {
    cursor: 'crosshair',
    down(p) {
      const layer = app.layer;
      if (!canDraw(app, layer)) return;
      const q = toLayer(app, layer, p.t);
      const r = app.resolved(layer);
      // Clicked inside an existing filled shape: recolour it.
      for (let i = r.elements.length - 1; i >= 0; i--) {
        const el = r.elements[i];
        if (el.kind === 'erase') continue;
        if (!hitElement(el, q.x, q.y, 0, app.doc)) continue;
        if (isShape(el) && (el.style.fill || el.kind === 'path' && el.closed) && !(el.kind === 'path' && el.widths)) {
          app.edit('Paint Bucket', () => {
            const t = app.editTarget(layer)?.elements.find((e) => e.id === el.id);
            if (t && isShape(t)) t.style.fill = app.opts.fillColor;
          });
          return;
        }
        if (el.kind === 'text') {
          app.edit('Paint Bucket', () => {
            const t = app.editTarget(layer)?.elements.find((e) => e.id === el.id);
            if (t?.kind === 'text' && typeof app.opts.fillColor === 'string') t.color = app.opts.fillColor;
          });
          return;
        }
        break;
      }
      // Otherwise fill the enclosed area formed by the strokes.
      const inv = invert(layerMatrix(app.timeline, layer, app.frame));
      const vm = invert(mul(st.view(), st.levelM()));
      const rect = st.wrap.getBoundingClientRect();
      const view = [apply(vm, 0, 0), apply(vm, rect.width, 0), apply(vm, rect.width, rect.height), apply(vm, 0, rect.height)].map((c) => apply(inv, c.x, c.y));
      const area = boundsOfPoints(view) as Rect;
      const gap = GAP_PX[app.opts.gap] ?? 0;
      const fill = bucketFill(app.doc, r.elements, q, area, gap, app.opts.fillColor);
      if (!fill) {
        app.notify('No closed area here (try a larger gap size)');
        return;
      }
      app.edit('Paint Bucket', () => {
        const kf = app.editTarget(layer);
        if (!kf) return;
        if (app.opts.objectDrawing) fill.object = true;
        kf.elements.unshift(fill);
      });
    },
  };
}

function inkTool(st: StageApi): Tool {
  const app = st.app;
  return {
    cursor: 'crosshair',
    down(p) {
      const hit = st.hitTest(p.t, [app.layer]) ?? st.hitTest(p.t);
      if (!hit || !isShape(hit.el)) return;
      app.edit('Ink Bottle', () => {
        const el = app.editTarget(hit.layer)?.elements.find((e) => e.id === hit.el.id);
        if (!el || !isShape(el)) return;
        el.style.stroke = app.opts.strokeColor;
        el.style.strokeWidth = app.opts.strokeWidth;
        el.style.dash = app.opts.dash;
        if (el.kind === 'path' && el.widths) {
          delete el.widths;
          el.style.strokeWidth = app.opts.strokeWidth;
        }
      });
    },
  };
}

function eyedropperTool(st: StageApi): Tool {
  const app = st.app;
  return {
    cursor: 'crosshair',
    down(p) {
      const hit = st.hitTest(p.t);
      if (hit && isShape(hit.el)) {
        const el = hit.el;
        const q = toLayer(app, hit.layer, p.t);
        const lp = el.tf ? apply(invert(elementMatrix(el.tf)), q.x, q.y) : q;
        const inFill = !!el.style.fill && hitElement({ ...el, tf: undefined, style: { ...el.style, strokeWidth: 0 } } as Element, lp.x, lp.y, 0, app.doc);
        if (inFill && el.style.fill) {
          app.opts.fillColor = clone(el.style.fill);
          app.opts.fillOn = true;
          app.setTool('bucket');
        } else {
          app.opts.strokeColor = el.style.stroke;
          app.opts.strokeWidth = el.style.strokeWidth || app.opts.strokeWidth;
          if (el.kind === 'path' && el.widths) {
            app.opts.fillColor = el.style.stroke;
            app.setTool('brush');
          } else app.setTool('ink');
        }
        return;
      }
      if (hit?.el.kind === 'text') {
        app.opts.textColor = hit.el.color;
        app.opts.fillColor = hit.el.color;
        app.emit('ui');
        return;
      }
      const c = st.readPixel(p.screen);
      if (c) {
        if (p.shift) app.opts.strokeColor = c;
        else app.opts.fillColor = c;
        app.emit('ui');
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Gradient Transform (F): move, rotate and size a gradient fill without moving the shape.

function gradientTool(st: StageApi): Tool {
  const app = st.app;
  let drag: { item: { layerId: string; id: string }; part: 'center' | 'end'; m: Mat } | null = null;
  const editable = (el: Element): el is ShapeEl => isShape(el) && !!el.style.fill && typeof el.style.fill !== 'string';
  const sizeOf = (f: BitmapFill) => {
    const it = findItem(app.doc, f.assetId);
    return it && it.kind === 'bitmap' ? { w: it.width, h: it.height } : { w: 100, h: 100 };
  };
  /** Centre, end handle and (for linear gradients) start, in the shape's local space. */
  const frame = (el: ShapeEl): { c: Point; e: Point; s: Point; radial: boolean; box?: Point[] } => {
    const g = el.style.fill as Gradient | BitmapFill;
    if (g.type === 'bitmap') {
      const { w, h } = sizeOf(g);
      const c = apply(g.m, w / 2, h / 2);
      return { c, e: apply(g.m, w, h / 2), s: apply(g.m, 0, h / 2), radial: false, box: [apply(g.m, 0, 0), apply(g.m, w, 0), apply(g.m, w, h), apply(g.m, 0, h)] };
    }
    const f = gradientFrame(g, localBounds(el));
    return { c: { x: f.cx, y: f.cy }, e: { x: f.cx + Math.cos(f.a) * f.r, y: f.cy + Math.sin(f.a) * f.r }, s: { x: f.cx - Math.cos(f.a) * f.r, y: f.cy - Math.sin(f.a) * f.r }, radial: g.type === 'radial' };
  };
  const target = (): { layer: Layer; el: ShapeEl; m: Mat } | null => {
    const sel = app.selectedElements();
    if (sel.length !== 1) return null;
    const { layer, el } = sel[0];
    if (!editable(el)) return null;
    return { layer, el, m: mul(layerToScreen(st, layer), elementMatrix(el.tf)) };
  };
  const handles = (t: { el: ShapeEl; m: Mat }) => {
    const f = frame(t.el);
    return { c: apply(t.m, f.c.x, f.c.y), e: apply(t.m, f.e.x, f.e.y), s: apply(t.m, f.s.x, f.s.y), radial: f.radial, box: f.box?.map((q) => apply(t.m, q.x, q.y)) };
  };

  return {
    cursor: 'default',
    down(p) {
      const t = target();
      if (t) {
        const h = handles(t);
        const part = Math.hypot(p.screen.x - h.e.x, p.screen.y - h.e.y) < 9 ? 'end' : Math.hypot(p.screen.x - h.c.x, p.screen.y - h.c.y) < 9 ? 'center' : null;
        if (part) {
          drag = { item: app.selection[0], part, m: invert(t.m) };
          app.beginGesture(isBitmapFill(t.el.style.fill) ? 'Bitmap Fill Transform' : 'Gradient Transform');
          return;
        }
      }
      const hit = st.hitTest(p.t);
      if (hit && editable(hit.el)) {
        app.selection = [{ layerId: hit.layer.id, id: hit.el.id }];
        app.layerId = hit.layer.id;
      } else {
        app.selection = [];
        if (hit) app.notify('Gradient Transform works on shapes with a gradient or bitmap fill');
      }
      app.emit('ui');
    },
    drag(p) {
      if (!drag) return;
      const el = app.editableElement(drag.item);
      if (!el || !editable(el)) return;
      const g = el.style.fill as Gradient | BitmapFill;
      const q = apply(drag.m, p.screen.x, p.screen.y);
      const f = frame(el);
      if (g.type === 'bitmap') {
        const m = g.m;
        if (drag.part === 'center') {
          m[4] += q.x - f.c.x;
          m[5] += q.y - f.c.y;
        } else {
          // Rotate and scale about the centre: the complex ratio of the new end to the old one.
          const ux = f.e.x - f.c.x;
          const uy = f.e.y - f.c.y;
          const vx = q.x - f.c.x;
          const vy = q.y - f.c.y;
          const d = ux * ux + uy * uy || 1;
          const zr = (vx * ux + vy * uy) / d;
          const zi = (vy * ux - vx * uy) / d;
          const [a, b, c, dd] = m;
          m[0] = a * zr - b * zi;
          m[1] = a * zi + b * zr;
          m[2] = c * zr - dd * zi;
          m[3] = c * zi + dd * zr;
          const { w, h } = sizeOf(g);
          const nc = apply(m, w / 2, h / 2);
          m[4] += f.c.x - nc.x;
          m[5] += f.c.y - nc.y;
        }
      } else if (drag.part === 'center') {
        g.cx = q.x;
        g.cy = q.y;
      } else {
        g.cx = f.c.x;
        g.cy = f.c.y;
        g.r = Math.max(1, Math.hypot(q.x - f.c.x, q.y - f.c.y));
        g.angle = Math.round(((Math.atan2(q.y - f.c.y, q.x - f.c.x) * 180) / Math.PI) * 10) / 10;
      }
      app.emit('frame');
    },
    up() {
      if (!drag) return;
      drag = null;
      app.endGesture();
    },
    abort() {
      if (!drag) return;
      drag = null;
      app.cancelGesture();
    },
    dbl() {
      // Double-click: back to the automatic fit.
      const t = target();
      if (!t) return;
      app.editSelection('Reset Gradient', (el) => {
        if (!isShape(el)) return;
        const g = el.style.fill;
        if (isBitmapFill(g)) g.m = [1, 0, 0, 1, 0, 0];
        else if (isGradient(g)) {
          delete g.cx;
          delete g.cy;
          delete g.r;
        }
      });
    },
    overlay(ctx) {
      const t = target();
      if (!t) return;
      const h = handles(t);
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1;
      if (h.box) strokePoly(ctx, [...h.box, h.box[0]]);
      else if (h.radial) {
        ctx.beginPath();
        ctx.arc(h.c.x, h.c.y, Math.hypot(h.e.x - h.c.x, h.e.y - h.c.y), 0, Math.PI * 2);
        ctx.stroke();
      } else {
        // The two edges of the gradient, across its direction.
        const nx = -(h.e.y - h.c.y);
        const ny = h.e.x - h.c.x;
        for (const q of [h.s, h.e]) strokePoly(ctx, [{ x: q.x - nx, y: q.y - ny }, { x: q.x + nx, y: q.y + ny }]);
        ctx.setLineDash([3, 3]);
        strokePoly(ctx, [h.s, h.e]);
        ctx.setLineDash([]);
      }
      circle(ctx, h.c, 5);
      circle(ctx, h.e, 6, '#ffd84d');
    },
  };
}

// ---------------------------------------------------------------------------
// Eraser (E)

function eraserTool(st: StageApi): Tool {
  const app = st.app;
  let pts: number[] = [];
  let active = false;
  let cursor: Point | null = null;

  const eraseObjectsAt = (t: Point) => {
    const layer = app.layer;
    const kf = app.editTarget(layer, true);
    if (!kf) return;
    const q = toLayer(app, layer, t);
    const tol = (app.opts.eraserSize / 2) * st.unitsPerPx();
    kf.elements = kf.elements.filter((e) => e.kind === 'erase' || !hitElement(e, q.x, q.y, tol, app.doc));
  };

  /** Faucet: remove the whole fill or outline under the pointer. */
  const faucet = (t: Point) => {
    const layer = app.layer;
    const q = toLayer(app, layer, t);
    const tol = 3 * st.unitsPerPx();
    void import('./shapeOps').then((o) => {
      app.edit('Faucet', () => {
        const kf = app.editTarget(layer);
        if (!kf) return;
        for (let i = kf.elements.length - 1; i >= 0; i--) {
          const el = kf.elements[i];
          if (!isShape(el)) continue;
          const part = o.partAt(el, q, tol);
          if (!part) continue;
          const filledStroke = el.kind === 'path' && !!el.widths?.length;
          if (filledStroke || el.kind === 'line') kf.elements.splice(i, 1);
          else if (part === 'stroke') {
            if (el.style.fill) {
              el.style.stroke = '';
              el.style.strokeWidth = 0;
            } else kf.elements.splice(i, 1);
          } else if (el.style.stroke && el.style.strokeWidth > 0) el.style.fill = null;
          else kf.elements.splice(i, 1);
          return;
        }
      });
    });
  };

  return {
    cursor: 'none',
    down(p) {
      if (!canDraw(app)) return;
      if (app.opts.eraserMode === 'faucet') return void faucet(p.t);
      active = true;
      app.beginGesture('Erase');
      if (app.opts.eraserMode === 'objects') eraseObjectsAt(p.t);
      else pts = [p.t.x, p.t.y];
      app.emit('frame');
    },
    drag(p) {
      cursor = p.screen;
      if (!active) return;
      if (app.opts.eraserMode === 'objects') eraseObjectsAt(p.t);
      else pts.push(p.t.x, p.t.y);
      app.emit('frame');
    },
    hover(p) {
      cursor = p.screen;
      st.invalidate();
    },
    abort() {
      if (!active) return;
      active = false;
      pts = [];
      app.cancelGesture();
      app.emit('frame');
    },
    up() {
      if (!active) return;
      active = false;
      const mode = app.opts.eraserMode;
      if (mode !== 'normal' && mode !== 'objects' && mode !== 'faucet' && pts.length) {
        const layer = app.layer;
        const inv = invert(layerMatrix(app.timeline, layer, app.frame));
        const local: number[] = [];
        for (let i = 0; i < pts.length; i += 2) {
          const q = apply(inv, pts[i], pts[i + 1]);
          local.push(q.x, q.y);
        }
        const size = app.opts.eraserSize * st.unitsPerPx();
        const selected = new Set(app.selection.filter((s) => s.layerId === layer.id).map((s) => s.id));
        pts = [];
        void import('./shapeOps').then((o) => {
          const kf = app.editTarget(layer);
          const res = kf && o.eraseShapes(kf.elements, simplify(local, undefined, 0.3 * st.unitsPerPx()).pts, size, mode, { selected, start: { x: local[0], y: local[1] }, newId: () => uid('e') });
          if (kf && res) kf.elements = res;
          else if (mode === 'selectedFills' && !selected.size) app.notify('Select the fills to erase first');
          app.endGesture();
          st.invalidate();
        });
        return;
      }
      if (mode !== 'objects' && pts.length) {
        const layer = app.layer;
        const kf = app.editTarget(layer);
        if (kf) {
          const inv = invert(layerMatrix(app.timeline, layer, app.frame));
          const local: number[] = [];
          for (let i = 0; i < pts.length; i += 2) {
            const q = apply(inv, pts[i], pts[i + 1]);
            local.push(q.x, q.y);
          }
          kf.elements.push({ id: uid('x'), kind: 'erase', pts: simplify(local, undefined, 0.3 * st.unitsPerPx()).pts, size: app.opts.eraserSize * st.unitsPerPx() });
        }
      }
      pts = [];
      app.endGesture();
    },
    overlay(ctx) {
      const m = mul(st.view(), st.levelM());
      if (pts.length > 1) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = app.opts.eraserSize;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const sp: Point[] = [];
        for (let i = 0; i < pts.length; i += 2) sp.push(apply(m, pts[i], pts[i + 1]));
        strokePoly(ctx, sp);
        ctx.restore();
      }
      if (cursor) {
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cursor.x, cursor.y, app.opts.eraserSize / 2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = '#fff';
        ctx.beginPath();
        ctx.arc(cursor.x, cursor.y, app.opts.eraserSize / 2 + 1, 0, Math.PI * 2);
        ctx.stroke();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Text (T)

function textTool(st: StageApi): Tool {
  const app = st.app;
  return {
    cursor: 'text',
    down(p) {
      const hit = st.hitTest(p.t);
      if (hit?.el.kind === 'text') {
        app.selection = [{ layerId: hit.layer.id, id: hit.el.id }];
        app.layerId = hit.layer.id;
        st.editText(hit.layer, hit.el, p.t);
        return;
      }
      if (!canDraw(app)) return;
      st.editText(app.layer, null, p.t);
    },
  };
}

// ---------------------------------------------------------------------------
// Bone (M): link pieces into a chain; pose them with the Selection tool

function boneTool(st: StageApi): Tool {
  const app = st.app;
  let from: { hit: Hit; t: Point } | null = null;
  let cur: Point | null = null;
  return {
    cursor: 'crosshair',
    down(p) {
      const hit = st.hitTest(p.t);
      if (!hit) return app.notify('Start a bone on a symbol instance or shape');
      from = { hit, t: p.t };
      cur = p.t;
    },
    drag(p) {
      cur = p.t;
      st.invalidate();
    },
    up(p) {
      if (!from) return;
      const start = from;
      from = null;
      cur = null;
      const hit = st.hitTest(p.t);
      st.invalidate();
      if (!hit || hit.el.id === start.hit.el.id) return;
      if (hit.layer.id !== start.hit.layer.id) return app.notify('Bones link pieces on the same layer');
      const layer = hit.layer;
      app.edit('Add Bone', () => {
        const kf = app.editTarget(layer);
        if (!kf) return;
        const a = kf.elements.find((e) => e.id === start.hit.el.id);
        const b = kf.elements.find((e) => e.id === hit.el.id);
        if (!a || !b) return;
        kf.bones ??= [];
        let ba = findBone(kf, a.id);
        if (!ba) {
          ba = { id: uid('bone'), parentId: null, elementId: a.id };
          kf.bones.push(ba);
          const q = toLayer(app, layer, start.t);
          a.tf ??= etf();
          const lp = apply(invert(elementMatrix(a.tf)), q.x, q.y);
          setPivot(a.tf, lp.x, lp.y);
        }
        if (findBone(kf, b.id)) return app.notify('That piece already has a bone');
        kf.bones.push({ id: uid('bone'), parentId: ba.id, elementId: b.id });
        // The child's joint is where the bone ends.
        const q = toLayer(app, layer, p.t);
        b.tf ??= etf();
        const lp = apply(invert(elementMatrix(b.tf)), q.x, q.y);
        setPivot(b.tf, lp.x, lp.y);
      });
    },
    overlay(ctx) {
      if (!from || !cur) return;
      const m = mul(st.view(), st.levelM());
      const a = apply(m, from.t.x, from.t.y);
      const b = apply(m, cur.x, cur.y);
      ctx.strokeStyle = '#ffcc00';
      ctx.lineWidth = 3;
      strokePoly(ctx, [a, b]);
      ctx.lineWidth = 1;
    },
  };
}

/** Draw the bones of the current frame. */
export function drawBones(st: StageApi, ctx: CanvasRenderingContext2D): void {
  const app = st.app;
  for (const layer of app.timeline.layers) {
    if (!layerVisible(app.timeline, layer)) continue;
    const r = app.resolved(layer);
    const bones = r.key.bones;
    if (!bones?.length) continue;
    const m = layerToScreen(st, layer);
    const pos = new Map<string, Point>();
    for (const el of r.elements) pos.set(el.id, apply(m, joint(el).x, joint(el).y));
    for (const b of bones) {
      const p = pos.get(b.elementId);
      const parent = bones.find((x) => x.id === b.parentId);
      const q = parent && pos.get(parent.elementId);
      if (!p) continue;
      if (q) {
        const ang = Math.atan2(p.y - q.y, p.x - q.x);
        const w = 5;
        ctx.fillStyle = 'rgba(255, 204, 0, 0.55)';
        ctx.strokeStyle = '#b38f00';
        ctx.beginPath();
        ctx.moveTo(q.x + Math.cos(ang + Math.PI / 2) * w, q.y + Math.sin(ang + Math.PI / 2) * w);
        ctx.lineTo(p.x, p.y);
        ctx.lineTo(q.x + Math.cos(ang - Math.PI / 2) * w, q.y + Math.sin(ang - Math.PI / 2) * w);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.strokeStyle = '#b38f00';
      circle(ctx, p, 3.5, '#ffcc00');
    }
  }
}

// ---------------------------------------------------------------------------
// Asset Warp (W): pins and bones that bend bitmaps and shapes

/** Make an element warpable: bitmaps get a mesh, shapes become dense enough outlines to bend smoothly. */
function warpable(el: Element, density: number): Element | null {
  if (el.kind === 'bitmap') {
    if (!el.mesh) {
      const cols = Math.max(2, Math.round(density * (el.w >= el.h ? 1 : el.w / el.h)));
      const rows = Math.max(2, Math.round(density * (el.h > el.w ? 1 : el.h / el.w)));
      return { ...el, mesh: { cols, rows, pts: meshGrid(el.w, el.h, cols, rows) } };
    }
    return el;
  }
  if (!isShape(el)) return null;
  let ed: BezierEl | PathEl = toBezier(el);
  if (ed.kind === 'bezier' && ed.nodes.length < 12 && !ed.contours) {
    // A few corners bend badly: divide the outline into short segments.
    const pts = shapeOutline(ed).pts;
    const closed = ed.closed;
    const b = localBounds(ed);
    const step = b ? Math.max(b.w, b.h) / (Math.max(2, density) * 3) : 10;
    const flat: number[] = [];
    pts.forEach((q, i) => {
      flat.push(q.x, q.y);
      const n = pts[(i + 1) % pts.length];
      if (i === pts.length - 1 && !closed) return;
      const k = Math.floor(Math.hypot(n.x - q.x, n.y - q.y) / step);
      for (let j = 1; j <= k; j++) flat.push(q.x + ((n.x - q.x) * j) / (k + 1), q.y + ((n.y - q.y) * j) / (k + 1));
    });
    ed = { id: ed.id, kind: 'path', pts: flat, closed: ed.closed, style: ed.style, tf: ed.tf, object: ed.object, cuts: ed.cuts, pins: ed.pins };
  }
  return ed;
}

function warpTool(st: StageApi): Tool {
  const app = st.app;
  let drag: { layer: Layer; id: string; pin: number; start: WarpPin[]; moved: boolean } | null = null;
  /** The pins of an element on screen. */
  const pinsOnScreen = (layer: Layer, el: Element) => {
    const m = mul(layerToScreen(st, layer), elementMatrix(el.tf));
    return (el.pins ?? []).map((q) => apply(m, q.x, q.y));
  };
  const pinAt = (screen: Point): { layer: Layer; el: Element; i: number } | null => {
    for (const { layer, el } of app.selectedElements()) {
      const i = pinsOnScreen(layer, el).findIndex((q) => Math.hypot(q.x - screen.x, q.y - screen.y) < 8);
      if (i >= 0) return { layer, el, i };
    }
    return null;
  };
  const activate = (layer: Layer, id: string, i: number) => {
    app.warpPin = { layerId: layer.id, id, i };
    app.selection = [{ layerId: layer.id, id }];
    app.emit('ui');
  };
  /** Add a pin (rest position r, hanging from `parent`) to the same asset in the layer's other keyframes. */
  const propagateAdd = (layer: Layer, here: Keyframe, id: string, r: Point, parent: number | undefined, count: number) => {
    if (!app.opts.warpPropagate) return;
    for (const kf of layer.keyframes) {
      if (kf === here) continue;
      const i = kf.elements.findIndex((e) => e.id === id);
      if (i < 0) continue;
      const e = warpable(kf.elements[i], app.opts.warpDensity);
      if (!e || !bindWarp(e)) continue;
      const pins = e.pins ?? [];
      // Only rigs that match this one pin for pin.
      if (pins.length !== count || (parent !== undefined && !pins[parent])) continue;
      const pos = deformPoint(r, pins, warpCtx(e.warpRest as number[]));
      e.pins = [...pins, { x: pos.x, y: pos.y, rx: r.x, ry: r.y, ...(parent !== undefined ? { parent } : {}) }];
      applyWarp(e);
      kf.elements[i] = e;
    }
  };
  return {
    cursor: 'crosshair',
    down(p) {
      const onPin = pinAt(p.screen);
      if (onPin && (p.alt || p.shift)) {
        // Alt+click a pin: freeze or unfreeze it. Shift+click: make the bone to it hard or soft.
        activate(onPin.layer, onPin.el.id, onPin.i);
        const pin = onPin.el.pins?.[onPin.i];
        if (p.shift && pin?.parent === undefined) return app.notify('Shift+click a joint that hangs from another to switch its bone between soft and hard');
        if (p.alt) app.editWarpPin(pin?.frozen ? 'Unfreeze Pin' : 'Freeze Pin', (pins, i) => pins.map((q, k) => (k === i ? { ...q, frozen: !pin?.frozen || undefined } : q)));
        else app.editWarpPin(pin?.hard ? 'Soft Bone' : 'Hard Bone', (pins, i) => pins.map((q, k) => (k === i ? { ...q, hard: !pin?.hard || undefined } : q)));
        return;
      }
      const hit = onPin ? { layer: onPin.layer, el: onPin.el } : (st.hitTest(p.t, [app.layer]) ?? st.hitTest(p.t));
      if (!hit) {
        // A click away from the artwork: the next pin starts a new rig instead of hanging from this one.
        app.warpPin = null;
        app.emit('ui');
        return;
      }
      if (hit.el.kind !== 'bitmap' && !isShape(hit.el)) return app.notify('Asset Warp works on bitmaps and shapes (break instances apart first)');
      app.beginGesture('Asset Warp');
      const kf = app.editTarget(hit.layer, true);
      const idx = kf ? kf.elements.findIndex((e) => e.id === hit.el.id) : -1;
      const el = kf && idx >= 0 ? warpable(kf.elements[idx], app.opts.warpDensity) : null;
      if (!kf || !el || !bindWarp(el)) return app.cancelGesture();
      kf.elements[idx] = el;
      el.pins ??= [];
      let pin = onPin ? onPin.i : -1;
      if (pin < 0) {
        // A click adds a pin. With a joint selected on the same asset, the new one hangs from it: a bone joins them.
        const q = toLayer(app, hit.layer, p.t);
        const local = apply(invert(elementMatrix(el.tf)), q.x, q.y);
        const count = el.pins.length;
        const r = count ? restPoint(local, el.pins, warpCtx(el.warpRest as number[])) : local;
        const w = app.warpPin;
        const parent = w && w.layerId === hit.layer.id && w.id === el.id && w.i < count ? w.i : undefined;
        const round = (v: number) => Math.round(v * 100) / 100;
        el.pins.push({ x: round(local.x), y: round(local.y), rx: round(r.x), ry: round(r.y), ...(parent !== undefined ? { parent } : {}) });
        pin = el.pins.length - 1;
        applyWarp(el);
        propagateAdd(hit.layer, kf, el.id, r, parent, count);
      } else if (el.pins[pin]?.frozen) {
        app.notify('Frozen pins hold still: Alt+click to unfreeze');
      }
      activate(hit.layer, el.id, pin);
      drag = { layer: hit.layer, id: el.id, pin, start: clone(el.pins), moved: false };
    },
    drag(p) {
      if (!drag) return;
      const el = app.editTarget(drag.layer, true)?.elements.find((e) => e.id === drag?.id);
      if (!el) return;
      const q = toLayer(app, drag.layer, p.t);
      const local = apply(invert(elementMatrix(el.tf)), q.x, q.y);
      el.pins = solvePose(drag.start, drag.pin, local);
      applyWarp(el);
      drag.moved = true;
      app.emit('frame');
    },
    up() {
      if (drag) app.endGesture();
      drag = null;
    },
    abort() {
      if (!drag) return;
      drag = null;
      app.cancelGesture();
    },
    key(e) {
      if (e.key !== 'Escape' || !app.warpPin) return false;
      app.warpPin = null;
      app.emit('ui');
      return true;
    },
    dbl(p) {
      // Double-click a pin: remove it (its children hang from its parent).
      const onPin = pinAt(p.screen);
      if (!onPin) return;
      app.editWarpPin('Remove Pin', (pins, i) => removePin(pins, i), { layerId: onPin.layer.id, id: onPin.el.id, i: onPin.i });
      app.warpPin = null;
      app.emit('ui');
    },
    overlay(ctx) {
      for (const { layer, el } of app.selectedElements()) {
        if (el.kind === 'bitmap' && el.mesh) {
          const m = mul(layerToScreen(st, layer), elementMatrix(el.tf));
          ctx.strokeStyle = 'rgba(45,140,235,0.7)';
          const { cols, rows, pts } = el.mesh;
          const P = (c: number, r: number) => {
            const i = (r * (cols + 1) + c) * 2;
            return apply(m, pts[i], pts[i + 1]);
          };
          for (let r = 0; r <= rows; r++) strokePoly(ctx, Array.from({ length: cols + 1 }, (_, c) => P(c, r)));
          for (let c = 0; c <= cols; c++) strokePoly(ctx, Array.from({ length: rows + 1 }, (_, r) => P(c, r)));
        }
        const pins = pinsOnScreen(layer, el);
        // Bones: soft ones thin and white, hard ones thick and orange.
        (el.pins ?? []).forEach((q, i) => {
          if (q.parent === undefined || !pins[q.parent]) return;
          ctx.lineWidth = q.hard ? 4 : 2;
          ctx.strokeStyle = q.hard ? 'rgba(255,160,40,0.95)' : 'rgba(255,255,255,0.85)';
          strokePoly(ctx, [pins[q.parent], pins[i]]);
        });
        ctx.lineWidth = 1;
        const w = app.warpPin;
        pins.forEach((q, i) => {
          if (el.pins?.[i]?.frozen) square(ctx, q, 5, '#ff5a5a');
          else circle(ctx, q, 5, '#fff');
          if (w && w.id === el.id && w.layerId === layer.id && w.i === i) {
            ctx.strokeStyle = '#2d8ceb';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(q.x, q.y, 9, 0, Math.PI * 2);
            ctx.stroke();
            ctx.lineWidth = 1;
          }
        });
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 3D Rotation (Shift+W) and 3D Translation (G): movie clips in perspective.

function tool3D(st: StageApi, kind: 'rotate' | 'translate'): Tool {
  const app = st.app;
  let drag: { item: { layerId: string; id: string }; start: Ptr; d3: Space3D; x: number; y: number; r: number; m: Mat } | null = null;
  const target = () => {
    const sel = app.selectedElements();
    if (sel.length !== 1 || sel[0].el.kind !== 'instance') return null;
    const sym = findSymbol(app.doc, sel[0].el.symbolId);
    return sym?.type === 'movieclip' ? (sel[0] as { layer: Layer; el: InstanceEl }) : null;
  };
  return {
    cursor: kind === 'rotate' ? 'grab' : 'move',
    down(p) {
      const hit = st.hitTest(p.t);
      if (hit && hit.el.kind === 'instance' && findSymbol(app.doc, hit.el.symbolId)?.type === 'movieclip') {
        if (!app.selection.some((s) => s.id === hit.el.id)) {
          app.selection = [{ layerId: hit.layer.id, id: hit.el.id }];
          app.layerId = hit.layer.id;
          app.emit('ui');
        }
      } else if (!target()) {
        if (hit) app.notify('The 3D tools work on movie clip instances');
        return;
      }
      const t = target();
      if (!t) return;
      app.beginGesture(kind === 'rotate' ? '3D Rotation' : '3D Translation');
      const el = app.editableElement(app.selection[0]) as InstanceEl | null;
      if (!el) return app.cancelGesture();
      drag = {
        item: app.selection[0],
        start: p,
        d3: { ...(el.d3 ?? { rx: 0, ry: 0, z: 0 }) },
        x: el.tf?.x ?? 0,
        y: el.tf?.y ?? 0,
        r: el.tf?.r ?? 0,
        m: invert(layerMatrix(app.timeline, t.layer, app.frame)),
      };
    },
    drag(p) {
      if (!drag) return;
      const el = app.editableElement(drag.item) as InstanceEl | null;
      if (!el) return;
      const dx = p.screen.x - drag.start.screen.x;
      const dy = p.screen.y - drag.start.screen.y;
      const d = { ...drag.d3 };
      el.tf ??= etf();
      if (kind === 'rotate') {
        // Drag sideways: turn about Y; up and down: about X; Shift: about Z (the 2D rotation).
        if (p.shift) el.tf.r = Math.round((drag.r + dx * 0.5) * 10) / 10;
        else {
          d.ry = Math.round((drag.d3.ry + dx * 0.5) * 10) / 10;
          d.rx = Math.round((drag.d3.rx - dy * 0.5) * 10) / 10;
        }
      } else if (p.shift) d.z = Math.round(drag.d3.z + dy * 2);
      else {
        // Move in the layer's space.
        const v = applyVec(drag.m, p.t.x - drag.start.t.x, p.t.y - drag.start.t.y);
        el.tf.x = drag.x + v.x;
        el.tf.y = drag.y + v.y;
      }
      if (d.rx || d.ry || d.z) el.d3 = d;
      else delete el.d3;
      app.emit('frame');
    },
    up() {
      if (drag) app.endGesture();
      drag = null;
    },
    abort() {
      if (!drag) return;
      drag = null;
      app.cancelGesture();
    },
    dbl() {
      // Double-click: back to flat.
      if (!target()) return;
      app.editSelection(kind === 'rotate' ? 'Reset 3D Rotation' : 'Reset Z', (e) => {
        if (e.kind !== 'instance' || !e.d3) return;
        if (kind === 'rotate') e.d3 = { ...e.d3, rx: 0, ry: 0 };
        else e.d3 = { ...e.d3, z: 0 };
        if (!has3D(e)) delete e.d3;
      });
    },
    overlay(ctx) {
      const t = target();
      if (!t) return;
      // The projected box, and the axes through the pivot: red X, green Y, blue Z.
      const L = layerToScreen(st, t.layer);
      const tf = t.el.tf ?? etf();
      const c = apply(L, tf.x + tf.px, tf.y + tf.py);
      const corners = elementCorners(t.el, app.doc);
      if (corners) {
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 1;
        strokePoly(ctx, [...corners.map((q) => apply(L, q.x, q.y)), apply(L, corners[0].x, corners[0].y)]);
      }
      const d = t.el.d3 ?? { rx: 0, ry: 0, z: 0 };
      const ax = (d.rx * Math.PI) / 180;
      const ay = (d.ry * Math.PI) / 180;
      const R = 40;
      const axis = (x: number, y: number, z: number) => {
        // About X then Y, drawn without perspective.
        const y1 = y * Math.cos(ax) - z * Math.sin(ax);
        const z1 = y * Math.sin(ax) + z * Math.cos(ax);
        return { x: c.x + (x * Math.cos(ay) + z1 * Math.sin(ay)) * R, y: c.y + y1 * R };
      };
      ctx.lineWidth = 2;
      for (const [v, col] of [
        [[1, 0, 0], '#e5484d'],
        [[0, 1, 0], '#30a46c'],
        [[0, 0, 1], '#3e63dd'],
      ] as [number[], string][]) {
        ctx.strokeStyle = col;
        strokePoly(ctx, [c, axis(v[0], v[1], v[2])]);
      }
      ctx.lineWidth = 1;
      circle(ctx, c, 4, '#fff');
    },
  };
}

// ---------------------------------------------------------------------------
// View tools: Hand (H), Zoom (Z), Rotate View (Shift+H), Camera (C)

function handTool(st: StageApi): Tool {
  let last: Point | null = null;
  return {
    cursor: 'grab',
    down(p) {
      last = p.screen;
      st.wrap.classList.add('grabbing');
    },
    drag(p) {
      if (!last) return;
      st.panBy(p.screen.x - last.x, p.screen.y - last.y);
      last = p.screen;
    },
    up() {
      last = null;
      st.wrap.classList.remove('grabbing');
    },
    dbl() {
      st.fit();
    },
  };
}

function zoomTool(st: StageApi): Tool {
  let start: Point | null = null;
  let cur: Point | null = null;
  return {
    cursor: 'zoom-in',
    down(p) {
      start = p.screen;
      cur = p.screen;
    },
    drag(p) {
      cur = p.screen;
      st.invalidate();
    },
    up(p) {
      if (start && cur && Math.hypot(cur.x - start.x, cur.y - start.y) > 6) {
        const inv = invert(st.view());
        const a = apply(inv, start.x, start.y);
        const b = apply(inv, cur.x, cur.y);
        st.zoomToRect(normRect(a.x, a.y, b.x - a.x, b.y - a.y));
      } else st.zoomAt(p.screen, p.alt ? 0.5 : 2);
      start = cur = null;
      st.invalidate();
    },
    overlay(ctx) {
      if (!start || !cur) return;
      ctx.strokeStyle = '#fff';
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(Math.min(start.x, cur.x), Math.min(start.y, cur.y), Math.abs(cur.x - start.x), Math.abs(cur.y - start.y));
      ctx.setLineDash([]);
    },
  };
}

function rotateViewTool(st: StageApi): Tool {
  let last: number | null = null;
  const angle = (p: Ptr) => {
    const r = st.wrap.getBoundingClientRect();
    return (Math.atan2(p.screen.y - r.height / 2, p.screen.x - r.width / 2) * 180) / Math.PI;
  };
  return {
    cursor: 'alias',
    down(p) {
      last = angle(p);
    },
    drag(p) {
      if (last === null) return;
      const a = angle(p);
      st.rotateView(a - last);
      last = a;
    },
    up() {
      last = null;
    },
    dbl() {
      st.rotateView(-st.app.viewRotation);
    },
  };
}

export function cameraLayer(app: App): Layer | undefined {
  return app.scene.timeline.layers.find((l) => l.type === 'camera');
}

function cameraTool(st: StageApi): Tool {
  const app = st.app;
  let last: Point | null = null;
  const ensure = (): Layer | null => {
    if (app.s.levels.length > 1) {
      app.notify('The camera belongs to the scene: return to the scene to use it');
      return null;
    }
    let cam = cameraLayer(app);
    if (!cam) {
      cam = app.addLayer('camera');
      app.notify('Camera layer added');
    }
    app.cameraView = true;
    return cam;
  };
  return {
    cursor: 'move',
    down(p) {
      const cam = ensure();
      if (!cam) return;
      if (cam.locked) return app.notify('The camera layer is locked');
      app.beginGesture(p.shift ? 'Rotate Camera' : 'Move Camera');
      last = p.screen;
    },
    drag(p) {
      const cam = cameraLayer(app);
      if (!last || !cam) return;
      const kf = app.editTarget(cam, true);
      if (!kf) return;
      const t = kf.transform;
      const dx = p.screen.x - last.x;
      const dy = p.screen.y - last.y;
      const k = st.unitsPerPx();
      if (p.shift) t.rotation += dx * 0.3;
      else {
        // Grab the scene: the camera moves the other way (scaled by its zoom).
        const v = applyVec(rotate(t.rotation), -dx * k * t.scale, -dy * k * t.scale);
        t.x += v.x;
        t.y += v.y;
      }
      last = p.screen;
      app.emit('frame');
    },
    up() {
      if (last) app.endGesture();
      last = null;
    },
    dbl() {
      const cam = ensure();
      if (!cam) return;
      app.edit('Reset Camera', () => {
        const kf = app.editTarget(cam);
        if (kf) kf.transform = { ...kf.transform, x: 0, y: 0, rotation: 0, scale: 1 };
      });
    },
  };
}

/** Zoom the camera (mouse wheel with the Camera tool). */
export function zoomCamera(app: App, factor: number): void {
  const cam = cameraLayer(app);
  if (!cam || app.s.levels.length > 1) return;
  app.edit('Zoom Camera', () => {
    const kf = app.editTarget(cam, true);
    if (kf) kf.transform.scale = Math.min(20, Math.max(0.05, kf.transform.scale / factor));
  });
}

// ---------------------------------------------------------------------------

export function createTools(st: StageApi): Record<ToolId, Tool> {
  return {
    select: selectTool(st),
    subselect: subselectTool(st),
    lasso: lassoTool(st),
    transform: transformTool(st),
    pen: penTool(st),
    gradient: gradientTool(st),
    pencil: freehandTool(st, 'pencil'),
    brush: freehandTool(st, 'brush'),
    line: shapeTool(st, 'line'),
    rect: shapeTool(st, 'rect'),
    oval: shapeTool(st, 'oval'),
    star: shapeTool(st, 'star'),
    bucket: bucketTool(st),
    ink: inkTool(st),
    eyedropper: eyedropperTool(st),
    eraser: eraserTool(st),
    text: textTool(st),
    bone: boneTool(st),
    warp: warpTool(st),
    rotate3d: tool3D(st, 'rotate'),
    translate3d: tool3D(st, 'translate'),
    hand: handTool(st),
    zoom: zoomTool(st),
    rotateview: rotateViewTool(st),
    camera: cameraTool(st),
  };
}

export { selectionBox };
