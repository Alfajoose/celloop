// Paint Bucket: fill the enclosed area around a point. The layer's artwork is
// rasterised as barriers, small gaps are closed by thickening the barriers,
// the area is flood-filled, grown back under the lines, and traced into a
// vector outline (holes become cuts).

import { apply, invert, simplify, type Mat, type Point, type Rect } from './geometry';
import { isShape, type Doc, type Element, type Fill, type PathEl } from './model';
import { drawElement } from './render';
import { uid } from './model';

export const GAP_PX: Record<string, number> = { none: 0, small: 2, medium: 5, large: 10 };

/**
 * Trace the filled area at `p` (layer space). `area` is the layer-space region
 * to search (usually the visible stage). Returns null when the point is not
 * inside a closed area.
 */
export function bucketFill(doc: Doc, elements: Element[], p: Point, area: Rect, gap: number, fill: Fill): PathEl | null {
  const maxSide = 1400;
  const k = Math.min(4, maxSide / Math.max(area.w, area.h));
  const w = Math.max(8, Math.ceil(area.w * k));
  const h = Math.max(8, Math.ceil(area.h * k));
  const toRaster: Mat = [k, 0, 0, k, -area.x * k, -area.y * k];
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.setTransform(...toRaster);
  const g = gap / k; // gap in layer units
  const env = { opts: { doc, outline: '#000' }, depth: 0, path: '' };
  for (const el of elements) {
    if (el.kind === 'erase') continue;
    if (isShape(el)) {
      // Lines and outlines are barriers, thickened to close gaps.
      const thick = { ...el, style: { ...el.style, strokeWidth: Math.max(el.style.strokeWidth, 1 / k) + g * 2, fill: null } };
      ctx.save();
      drawSolid(ctx, thick, env);
      ctx.restore();
    } else {
      ctx.save();
      drawSolid(ctx, el, env);
      ctx.restore();
    }
  }
  const data = ctx.getImageData(0, 0, w, h).data;
  const wall = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) wall[i] = data[i * 4 + 3] > 40 ? 1 : 0;

  const s = apply(toRaster, p.x, p.y);
  const sx = Math.floor(s.x);
  const sy = Math.floor(s.y);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h || wall[sy * w + sx]) return null;

  // Scanline flood fill.
  const region = new Uint8Array(w * h);
  const stack: number[] = [sx, sy];
  let touchesEdge = false;
  while (stack.length) {
    const y = stack.pop() as number;
    const x0 = stack.pop() as number;
    let x = x0;
    while (x > 0 && !wall[y * w + x - 1] && !region[y * w + x - 1]) x--;
    let up = false;
    let down = false;
    for (; x < w && !wall[y * w + x] && !region[y * w + x]; x++) {
      region[y * w + x] = 1;
      if (x === 0 || x === w - 1 || y === 0 || y === h - 1) touchesEdge = true;
      if (y > 0) {
        const free = !wall[(y - 1) * w + x] && !region[(y - 1) * w + x];
        if (free && !up) stack.push(x, y - 1);
        up = free;
      }
      if (y < h - 1) {
        const free = !wall[(y + 1) * w + x] && !region[(y + 1) * w + x];
        if (free && !down) stack.push(x, y + 1);
        down = free;
      }
    }
  }
  if (touchesEdge) return null;

  // Grow back under the lines (by the gap thickening plus a pixel to avoid slivers).
  const grow = Math.ceil(gap) + 1;
  const grown = dilate(region, w, h, grow);

  const back = invert(toRaster);
  const toLayer = (pts: number[]) => {
    const out: number[] = [];
    for (let i = 0; i < pts.length; i += 2) {
      const q = apply(back, pts[i], pts[i + 1]);
      out.push(Math.round(q.x * 100) / 100, Math.round(q.y * 100) / 100);
    }
    return out;
  };
  const outer = traceOuter(grown, w, h);
  if (!outer || outer.length < 6) return null;
  const el: PathEl = {
    id: uid('e'),
    kind: 'path',
    pts: toLayer(simplify(outer, undefined, 0.8).pts),
    closed: true,
    style: { stroke: '#000000', strokeWidth: 0, fill },
  };
  const holes = findHoles(grown, w, h);
  if (holes.length) el.cuts = holes.map((hp) => ({ pts: toLayer(simplify(hp, undefined, 0.8).pts) }));
  return el;
}

function drawSolid(ctx: CanvasRenderingContext2D, el: Element, env: { opts: { doc: Doc; outline: string }; depth: number; path: string }): void {
  // Outline mode draws strokes only; for filled pieces (text, bitmaps, instances) draw normally in black.
  if (isShape(el)) {
    ctx.save();
    const solid = { ...el, style: { ...el.style, stroke: '#000', fill: el.style.fill ? '#000' : null } } as Element;
    drawElement(ctx, solid, 0, { opts: { doc: env.opts.doc }, depth: 0, path: '' });
    ctx.restore();
  } else {
    drawElement(ctx, el, 0, { opts: { doc: env.opts.doc }, depth: 0, path: '' });
  }
}

function dilate(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return src;
  // Separable square dilation (two passes).
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = -1e9;
    for (let x = 0; x < w; x++) {
      if (src[y * w + x]) run = x;
      if (x - run <= r) tmp[y * w + x] = 1;
    }
    run = 1e9;
    for (let x = w - 1; x >= 0; x--) {
      if (src[y * w + x]) run = x;
      if (run - x <= r) tmp[y * w + x] = 1;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let run = -1e9;
    for (let y = 0; y < h; y++) {
      if (tmp[y * w + x]) run = y;
      if (y - run <= r) out[y * w + x] = 1;
    }
    run = 1e9;
    for (let y = h - 1; y >= 0; y--) {
      if (tmp[y * w + x]) run = y;
      if (run - y <= r) out[y * w + x] = 1;
    }
  }
  return out;
}

const DIRS = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

/** Moore-neighbour boundary trace from the first set pixel in raster order. */
function traceFrom(mask: Uint8Array, w: number, h: number, start: number): number[] {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
  const sx = start % w;
  const sy = Math.floor(start / w);
  const pts: number[] = [sx + 0.5, sy + 0.5];
  let x = sx;
  let y = sy;
  let dir = 7; // came from the west
  const limit = w * h * 4;
  for (let n = 0; n < limit; n++) {
    let found = false;
    for (let i = 0; i < 8; i++) {
      const d = (dir + 6 + i) % 8; // start left of the previous direction
      const nx = x + DIRS[d][0];
      const ny = y + DIRS[d][1];
      if (at(nx, ny)) {
        x = nx;
        y = ny;
        dir = d;
        found = true;
        break;
      }
    }
    if (!found || (x === sx && y === sy)) break;
    pts.push(x + 0.5, y + 0.5);
  }
  return pts;
}

function traceOuter(mask: Uint8Array, w: number, h: number): number[] | null {
  const start = mask.indexOf(1);
  return start < 0 ? null : traceFrom(mask, w, h, start);
}

/** Enclosed empty areas inside the region, each traced as a polygon. */
function findHoles(region: Uint8Array, w: number, h: number): number[][] {
  // Empty pixels connected to the border are outside; the rest are holes.
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!region[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (stack.length) {
    const i = stack.pop() as number;
    const x = i % w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < w * (h - 1)) push(i + w);
  }
  const hole = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) hole[i] = !region[i] && !outside[i] ? 1 : 0;
  const holes: number[][] = [];
  const seen = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!hole[i] || seen[i]) continue;
    // Mark the component, then trace it.
    const comp: number[] = [i];
    seen[i] = 1;
    let size = 0;
    while (comp.length) {
      const j = comp.pop() as number;
      size++;
      const x = j % w;
      for (const n of [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, j - w, j + w]) {
        if (n >= 0 && n < w * h && hole[n] && !seen[n]) {
          seen[n] = 1;
          comp.push(n);
        }
      }
    }
    if (size > 6) holes.push(traceFrom(hole, w, h, i));
    if (holes.length > 64) break;
  }
  return holes;
}
