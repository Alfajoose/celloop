// SVG export: one movie frame as a standalone SVG document. It walks the
// timeline exactly like render.ts (same evaluator), writing vector paths,
// gradients, text and images, with masks, erasing, colour effects, filters
// and blend modes expressed as SVG masks, filters and mix-blend-mode.

import { compositeOp, isPixelFilter, pixelFilterList, stopAt, type Filter, type FilterStop } from './effects';
import { cameraMatrix, elementMatrix, findLayer, instanceElapsed, layerMatrix, layerVisible, resolveLayer, symbolFrame } from './evaluate';
import { boundsOfPoints, invert, mul, type Mat, type Point, type Rect } from './geometry';
import { advIsIdentity, findItem, findSymbol, gradientFrame, isShape, type BitmapEl, type Doc, type Element, type Fill, type InstanceEl, type Layer, type ShapeEl, type TextEl, type Timeline } from './model';
import { buildShape, isFilledStroke, outlinePoints, PathData } from './shapes';
import { drawElement, elementBounds, meshGrid } from './render';
import { has3D } from './three';

const n = (v: number) => String(Math.round(v * 1000) / 1000);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const mat = (m: Mat) => `matrix(${m.map(n).join(' ')})`;
const isIdentity = (m: Mat) => m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;

export interface SvgOptions {
  /** Leave out the stage colour. */
  transparent?: boolean;
}

class Writer {
  defs: string[] = [];
  private ids = 0;
  constructor(readonly doc: Doc) {}
  id(prefix: string): string {
    return `${prefix}${++this.ids}`;
  }

  // --- paints ---------------------------------------------------------------

  paint(fill: Fill, b: Rect): string {
    if (!fill) return 'none';
    if (typeof fill === 'string') return fill;
    if (fill.type === 'bitmap') {
      const item = findItem(this.doc, fill.assetId);
      if (!item || item.kind !== 'bitmap') return '#808080';
      const id = this.id('p');
      this.defs.push(
        `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${item.width}" height="${item.height}" patternTransform="matrix(${fill.m.map(n).join(' ')})"><image href="${esc(item.src)}" width="${item.width}" height="${item.height}" preserveAspectRatio="none"/></pattern>`,
      );
      return `url(#${id})`;
    }
    const id = this.id('g');
    const { cx, cy, r, a } = gradientFrame(fill, b);
    const stops = fill.stops.map((s) => `<stop offset="${n(Math.min(1, Math.max(0, s.offset)))}" stop-color="${esc(s.color)}"/>`).join('');
    if (fill.type === 'radial') this.defs.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}">${stops}</radialGradient>`);
    else {
      this.defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(cx - Math.cos(a) * r)}" y1="${n(cy - Math.sin(a) * r)}" x2="${n(cx + Math.cos(a) * r)}" y2="${n(cy + Math.sin(a) * r)}">${stops}</linearGradient>`);
    }
    return `url(#${id})`;
  }

  // --- elements -------------------------------------------------------------

  shape(s: ShapeEl): string {
    const d = new PathData();
    buildShape(d, s);
    const path = d.toString();
    if (!path) return '';
    let body = '';
    if (isFilledStroke(s)) body = `<path d="${path}" fill="${esc(s.style.stroke)}"/>`;
    else {
      const fill = s.style.fill && s.kind !== 'line' ? this.paint(s.style.fill, boundsOfPoints(outlinePoints(s)) ?? { x: 0, y: 0, w: 1, h: 1 }) : 'none';
      const w = s.style.strokeWidth;
      let stroke = '';
      if (w > 0) {
        const dash = s.style.dash === 'dashed' ? ` stroke-dasharray="${n(Math.max(1, w) * 3)} ${n(Math.max(1, w) * 2)}"` : s.style.dash === 'dotted' ? ` stroke-dasharray="0.01 ${n(Math.max(1, w) * 2)}"` : '';
        stroke = ` stroke="${esc(s.style.stroke)}" stroke-width="${n(w)}" stroke-linecap="${s.style.cap ?? 'round'}" stroke-linejoin="${s.style.join ?? 'round'}"${s.style.join === 'miter' ? ` stroke-miterlimit="${n(s.style.miter ?? 3)}"` : ''}${dash}`;
      }
      body = `<path d="${path}" fill="${fill}"${stroke}/>`;
      if (w > 0 && s.style.dash === 'rough')
        body += `<path d="${path}" fill="none" stroke="${esc(s.style.stroke)}" stroke-width="${n(w * 0.6)}" stroke-linecap="round" stroke-linejoin="round" opacity="0.5" transform="translate(${n(w * 0.35)} ${n(-w * 0.25)})"/>`;
    }
    if (s.cuts?.length) {
      const id = this.id('c');
      const cd = new PathData();
      cd.moveTo(-1e6, -1e6);
      cd.lineTo(1e6, -1e6);
      cd.lineTo(1e6, 1e6);
      cd.lineTo(-1e6, 1e6);
      cd.closePath();
      for (const c of s.cuts) {
        for (let i = 0; i < c.pts.length; i += 2) (i ? cd.lineTo(c.pts[i], c.pts[i + 1]) : cd.moveTo(c.pts[i], c.pts[i + 1]));
        cd.closePath();
      }
      this.defs.push(`<clipPath id="${id}"><path d="${cd}" clip-rule="evenodd"/></clipPath>`);
      body = `<g clip-path="url(#${id})">${body}</g>`;
    }
    return body;
  }

  text(t: TextEl): string {
    const anchor = t.align === 'center' ? 'middle' : t.align === 'right' ? 'end' : 'start';
    const font = `font-family="${esc(t.font)}, sans-serif" font-size="${n(t.size)}"${t.bold ? ' font-weight="bold"' : ''}${t.italic ? ' font-style="italic"' : ''}${t.tracking ? ` letter-spacing="${n(t.tracking)}"` : ''}`;
    const lines = t.text.split('\n').map((line, i) => {
      const y = t.y + i * t.size * t.lineHeight + (t.size * (t.lineHeight - 1)) / 2;
      return `<text x="${n(t.x)}" y="${n(y)}" dominant-baseline="text-before-edge" text-anchor="${anchor}" fill="${esc(t.color)}" ${font} xml:space="preserve">${esc(line)}</text>`;
    });
    return lines.join('');
  }

  bitmap(el: BitmapEl): string {
    const item = findItem(this.doc, el.assetId);
    if (!item || item.kind !== 'bitmap') return '';
    if (!el.mesh) return `<image href="${esc(item.src)}" x="0" y="0" width="${n(el.w)}" height="${n(el.h)}" preserveAspectRatio="none"/>`;
    // Asset Warp: each grid cell is two image triangles, like the canvas renderer.
    let imgId = this.imageIds.get(item.id);
    if (!imgId) {
      imgId = this.id('i');
      this.imageIds.set(item.id, imgId);
      this.defs.push(`<image id="${imgId}" href="${esc(item.src)}" width="${item.width}" height="${item.height}" preserveAspectRatio="none"/>`);
    }
    const { cols, rows, pts } = el.mesh;
    const sx = item.width / el.w;
    const sy = item.height / el.h;
    const src = meshGrid(el.w, el.h, cols, rows);
    const P = (arr: number[], c: number, r: number, k = 1, ky = 1): Point => {
      const i = (r * (cols + 1) + c) * 2;
      return { x: arr[i] * k, y: arr[i + 1] * ky };
    };
    let out = '';
    const tri = (s: Point[], d: Point[]) => {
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
      const g = (p: Point) => `${n(p.x + (p.x - cx) * 0.02)},${n(p.y + (p.y - cy) * 0.02)}`;
      const id = this.id('t');
      this.defs.push(`<clipPath id="${id}"><polygon points="${g(d0)} ${g(d1)} ${g(d2)}"/></clipPath>`);
      out += `<g clip-path="url(#${id})"><use href="#${imgId}" transform="${mat([a, b, c, dd, e, f])}"/></g>`;
    };
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const s = [P(src, c, r, sx, sy), P(src, c + 1, r, sx, sy), P(src, c + 1, r + 1, sx, sy), P(src, c, r + 1, sx, sy)];
        const d = [P(pts, c, r), P(pts, c + 1, r), P(pts, c + 1, r + 1), P(pts, c, r + 1)];
        tri([s[0], s[1], s[2]], [d[0], d[1], d[2]]);
        tri([s[0], s[2], s[3]], [d[0], d[2], d[3]]);
      }
    return out;
  }
  private imageIds = new Map<string, string>();

  /** An SVG filter for colour effects and Effects-panel filters. `P` is the parent space; `M` the full drawing matrix. */
  filter(el: InstanceEl, P: Mat, M: Mat): string | null {
    const fx = el.fx;
    const parts: string[] = [];
    let last = 'SourceGraphic';
    let k = 0;
    const next = () => `r${++k}`;
    if (fx.adv && !advIsIdentity(fx.adv)) {
      // Advanced colour: a colour matrix, then cut back to the symbol's own pixels
      // so alpha offsets don't fill the empty space around it.
      const [rm, gm, bm, am, ro, go, bo, ao] = fx.adv;
      const c = next();
      const a = next();
      const o = next();
      parts.push(
        `<feColorMatrix in="${last}" type="matrix" values="${[rm, 0, 0, 0, ro / 255, 0, gm, 0, 0, go / 255, 0, 0, bm, 0, bo / 255, 0, 0, 0, am, ao / 255].map(n).join(' ')}" result="${c}"/>`,
        `<feComponentTransfer in="${last}" result="${a}"><feFuncA type="linear" slope="255" intercept="0"/></feComponentTransfer>`,
        `<feComposite in="${c}" in2="${a}" operator="in" result="${o}"/>`,
      );
      last = o;
    } else if (fx.tint && fx.tintAmount > 0) {
      const f = next();
      const o = next();
      parts.push(`<feFlood flood-color="${esc(fx.tint)}" flood-opacity="${n(fx.tintAmount)}" result="${f}"/>`, `<feComposite in="${f}" in2="${last}" operator="atop" result="${o}"/>`);
      last = o;
    }
    if (fx.brightness !== 0 && !(fx.adv && !advIsIdentity(fx.adv))) {
      const f = next();
      const o = next();
      parts.push(`<feFlood flood-color="${fx.brightness > 0 ? '#ffffff' : '#000000'}" flood-opacity="${n(Math.min(1, Math.abs(fx.brightness)))}" result="${f}"/>`, `<feComposite in="${f}" in2="${last}" operator="atop" result="${o}"/>`);
      last = o;
    }
    // Filter lengths are in stage pixels at the full drawing scale; the filter works in the parent space.
    const kM = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));
    const kP = Math.sqrt(Math.abs(P[0] * P[3] - P[1] * P[2])) || 1;
    const Pi = invert(P);
    const len = (v: number) => n((v * kM) / kP);
    const vec = (dx: number, dy: number) => ({ x: Pi[0] * dx * kM + Pi[2] * dy * kM, y: Pi[1] * dx * kM + Pi[3] * dy * kM });
    const shadow = (dx: number, dy: number, blur: number, color: string, alpha: number) => {
      const b = next();
      const off = next();
      const fl = next();
      const sh = next();
      const out = next();
      const v = vec(dx, dy);
      parts.push(
        `<feGaussianBlur in="${last}" stdDeviation="${len(blur / 2)}" result="${b}"/>`,
        `<feOffset in="${b}" dx="${n(v.x)}" dy="${n(v.y)}" result="${off}"/>`,
        `<feFlood flood-color="${esc(color)}" flood-opacity="${n(alpha)}" result="${fl}"/>`,
        `<feComposite in="${fl}" in2="${off}" operator="in" result="${sh}"/>`,
        `<feMerge result="${out}"><feMergeNode in="${sh}"/><feMergeNode in="${last}"/></feMerge>`,
      );
      last = out;
    };
    const transfer = (slope: number, intercept: number) => {
      const o = next();
      const f = `type="linear" slope="${n(slope)}" intercept="${n(intercept)}"`;
      parts.push(`<feComponentTransfer in="${last}" result="${o}"><feFuncR ${f}/><feFuncG ${f}/><feFuncB ${f}/></feComponentTransfer>`);
      last = o;
    };
    // Bevels and gradient glows first, like the other renderers (see pixelFilters).
    for (const f of pixelFilterList(el.filters)) {
      const r = (f.angle * Math.PI) / 180;
      const v = vec(Math.cos(r) * f.distance, Math.sin(r) * f.distance);
      const moved = (sx: number) => {
        const b = next();
        const o = next();
        parts.push(`<feGaussianBlur in="SourceAlpha" stdDeviation="${len(f.blur / 2)}" result="${b}"/>`, `<feOffset in="${b}" dx="${n(v.x * sx)}" dy="${n(v.y * sx)}" result="${o}"/>`);
        return o;
      };
      const layers: string[] = [];
      /** An alpha signal (0..1) coloured through gradient stops: the alpha is copied to RGB, then looked up. */
      const lookup = (sig: string, stops: FilterStop[]) => {
        const m = next();
        const o = next();
        const N = 32;
        const tab = [0, 1, 2, 3].map((ch) => {
          const vals: string[] = [];
          for (let i = 0; i <= N; i++) vals.push(n(stopAt(stops, i / N)[ch]));
          return vals.join(' ');
        });
        parts.push(
          `<feColorMatrix in="${sig}" type="matrix" values="0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0" result="${m}"/>`,
          `<feComponentTransfer in="${m}" result="${o}"><feFuncR type="table" tableValues="${tab[0]}"/><feFuncG type="table" tableValues="${tab[1]}"/><feFuncB type="table" tableValues="${tab[2]}"/><feFuncA type="table" tableValues="${tab[3]}"/></feComponentTransfer>`,
        );
        return o;
      };
      const arith = (a: string, b: string, k2: number, k3: number, k4 = 0) => {
        const o = next();
        parts.push(`<feComposite in="${a}" in2="${b}" operator="arithmetic" k1="0" k2="${n(k2)}" k3="${n(k3)}" k4="${n(k4)}" result="${o}"/>`);
        return o;
      };
      if (f.kind === 'bevel') {
        const L = moved(-1);
        const S = moved(1);
        for (const [a, b, col, al] of [
          [S, L, f.shadow, f.shadowAlpha],
          [L, S, f.highlight, f.highlightAlpha],
        ] as [string, string, string, number][]) {
          const sig = arith(a, b, f.strength, -f.strength);
          const fl = next();
          const o = next();
          parts.push(`<feFlood flood-color="${esc(col)}" flood-opacity="${n(al)}" result="${fl}"/>`, `<feComposite in="${fl}" in2="${sig}" operator="in" result="${o}"/>`);
          layers.push(o);
        }
      } else if (f.kind === 'gradientBevel') {
        const L = moved(-1);
        const S = moved(1);
        // t = (1 - v) / 2 with v = (L - S) · strength, clamped by the filter.
        layers.push(lookup(arith(S, L, f.strength / 2, -f.strength / 2, 0.5), f.stops));
      } else {
        const G = moved(1);
        // Inner glows grow from the edge inwards: 1 - G.
        const sig = f.type === 'inner' ? arith(G, G, -f.strength, 0, f.strength) : arith(G, G, f.strength, 0);
        layers.push(lookup(sig, f.stops));
      }
      // Where the effect shows: inside the artwork, outside it, or both.
      const shown = layers.map((l) => {
        if (f.type === 'full') return l;
        const o = next();
        parts.push(`<feComposite in="${l}" in2="SourceAlpha" operator="${f.type === 'inner' ? 'in' : 'out'}" result="${o}"/>`);
        return o;
      });
      const out = next();
      parts.push(`<feMerge result="${out}">${f.knockout ? '' : `<feMergeNode in="${last}"/>`}${shown.map((l) => `<feMergeNode in="${l}"/>`).join('')}</feMerge>`);
      last = out;
    }
    for (const f of (el.filters ?? []) as Filter[]) {
      if (!f.on || isPixelFilter(f)) continue;
      if (f.kind === 'blur' && f.amount > 0) {
        const o = next();
        parts.push(`<feGaussianBlur in="${last}" stdDeviation="${len(f.amount)}" result="${o}"/>`);
        last = o;
      } else if (f.kind === 'shadow' && f.alpha > 0) {
        const r = (f.angle * Math.PI) / 180;
        shadow(Math.cos(r) * f.distance, Math.sin(r) * f.distance, f.blur, f.color, f.alpha);
      } else if (f.kind === 'glow' && f.alpha > 0) for (let i = 0; i < f.strength; i++) shadow(0, 0, f.blur, f.color, f.alpha);
      else if (f.kind === 'adjust') {
        if (f.brightness) transfer(1 + f.brightness / 100, 0);
        if (f.contrast) transfer(1 + f.contrast / 100, -(0.5 * (1 + f.contrast / 100)) + 0.5);
        if (f.saturation) {
          const o = next();
          parts.push(`<feColorMatrix in="${last}" type="saturate" values="${n(1 + f.saturation / 100)}" result="${o}"/>`);
          last = o;
        }
        if (f.hue) {
          const o = next();
          parts.push(`<feColorMatrix in="${last}" type="hueRotate" values="${n(f.hue)}" result="${o}"/>`);
          last = o;
        }
      }
    }
    if (!parts.length) return null;
    const id = this.id('f');
    // A region covering the stage generously, in the parent space.
    const W = this.doc.width;
    const H = this.doc.height;
    const corners = [
      [-W, -H],
      [2 * W, -H],
      [2 * W, 2 * H],
      [-W, 2 * H],
    ].map(([x, y]) => {
      const D = invert(mul(this.base, P));
      return { x: D[0] * x + D[2] * y + D[4], y: D[1] * x + D[3] * y + D[5] };
    });
    const r = boundsOfPoints(corners) as Rect;
    this.defs.push(
      `<filter id="${id}" filterUnits="userSpaceOnUse" x="${n(r.x)}" y="${n(r.y)}" width="${n(r.w)}" height="${n(r.h)}" color-interpolation-filters="sRGB">${parts.join('')}</filter>`,
    );
    return id;
  }
  /** A movie clip turned in 3D has no SVG equivalent (no perspective): it is embedded as a picture, drawn like the stage. */
  raster3D(el: InstanceEl, elapsed: number, P: Mat, depth: number, path: string): string {
    const b = elementBounds(el, this.doc, elapsed);
    if (!b || b.w <= 0 || b.h <= 0 || typeof document === 'undefined') return '';
    const k = Math.min(2 * Math.sqrt(Math.abs(P[0] * P[3] - P[1] * P[2])) || 2, 4096 / b.w, 4096 / b.h);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(b.w * k));
    c.height = Math.max(1, Math.ceil(b.h * k));
    const x = c.getContext('2d') as CanvasRenderingContext2D;
    x.setTransform(k, 0, 0, k, -b.x * k, -b.y * k);
    drawElement(x, el, elapsed, { opts: { doc: this.doc }, depth, path });
    return `<image x="${n(b.x)}" y="${n(b.y)}" width="${n(c.width / k)}" height="${n(c.height / k)}" preserveAspectRatio="none" href="${c.toDataURL('image/png')}"/>`;
  }
  /** Matrix from root user space to stage pixels (none: the SVG is 1:1). */
  base: Mat = [1, 0, 0, 1, 0, 0];

  element(el: Element, elapsed: number, P: Mat, depth: number, path: string, clipFrame?: SvgFrameHook): string {
    if (el.kind === 'erase') return '';
    if (has3D(el)) return this.raster3D(el, elapsed, P, depth, path);
    const T = elementMatrix(el.tf);
    const M = mul(P, T);
    let body = '';
    if (isShape(el)) body = this.shape(el);
    else if (el.kind === 'text') body = this.text(el);
    else if (el.kind === 'bitmap') body = this.bitmap(el);
    else if (el.kind === 'group') body = el.children.map((c) => this.element(c, elapsed, M, depth, path, clipFrame)).join('');
    else if (el.kind === 'instance') {
      const sym = findSymbol(this.doc, el.symbolId);
      if (!sym || depth > 24) return '';
      const p = `${path}/${el.id}`;
      let frame = symbolFrame(el, sym, elapsed);
      if (clipFrame && (sym.type === 'movieclip' || sym.type === 'button')) frame = clipFrame(el, p, frame);
      const inner = this.timeline(sym.timeline, frame, M, depth + 1, p, sym.type === 'button', clipFrame);
      if (!inner) return '';
      const filter = this.filter(el, P, M);
      const blend = compositeOp(el.blend);
      const mode = blend === 'source-over' ? '' : blend === 'lighter' ? 'plus-lighter' : blend;
      const g = `<g${isIdentity(T) ? '' : ` transform="${mat(T)}"`}>${inner}</g>`;
      const attrs = `${el.fx.alpha < 1 ? ` opacity="${n(el.fx.alpha)}"` : ''}${filter ? ` filter="url(#${filter})"` : ''}${mode ? ` style="mix-blend-mode:${mode}"` : ''}`;
      return attrs ? `<g${attrs}>${g}</g>` : g;
    }
    if (!body) return '';
    return isIdentity(T) ? body : `<g transform="${mat(T)}">${body}</g>`;
  }

  layerContent(tl: Timeline, layer: Layer, frame: number, P: Mat, depth: number, path: string, clipFrame?: SvgFrameHook): string {
    const r = resolveLayer(layer, frame, tl);
    if (!r.elements.length) return '';
    const L = layerMatrix(tl, layer, frame);
    const M = mul(P, L);
    let body = r.elements.map((el) => this.element(el, el.kind === 'instance' ? instanceElapsed(layer, frame, el.id) : r.elapsed, M, depth, `${path}/${layer.id}`, clipFrame)).join('');
    const erase = r.elements.filter((e) => e.kind === 'erase');
    if (erase.length && body) {
      const id = this.id('e');
      const marks = erase
        .map((e) => {
          if (e.kind !== 'erase') return '';
          const pts = e.pts.length === 2 ? [...e.pts, e.pts[0] + 0.01, e.pts[1]] : e.pts;
          const d = pts.reduce((s, v, i) => s + (i % 2 ? `${n(v)}` : `${i ? 'L' : 'M'}${n(v)} `), '');
          return `<path d="${d}" fill="none" stroke="#000" stroke-width="${n(e.size)}" stroke-linecap="round" stroke-linejoin="round"/>`;
        })
        .join('');
      this.defs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000"><rect x="-100000" y="-100000" width="200000" height="200000" fill="#fff"/>${marks}</mask>`);
      body = `<g mask="url(#${id})">${body}</g>`;
    }
    if (!body) return '';
    const attrs = `${isIdentity(L) ? '' : ` transform="${mat(L)}"`}${r.transform.alpha < 1 ? ` opacity="${n(r.transform.alpha)}"` : ''}`;
    return attrs ? `<g${attrs}>${body}</g>` : body;
  }

  timeline(tl: Timeline, frame: number, P: Mat, depth: number, path: string, isButton = false, clipFrame?: SvgFrameHook): string {
    if (isButton && frame === 3) return '';
    let out = '';
    for (const layer of tl.layers) {
      if (layer.type === 'folder' || layer.type === 'audio' || layer.type === 'camera' || layer.type === 'guide') continue;
      if (!layerVisible(tl, layer)) continue;
      if (layer.maskId && findLayer(tl, layer.maskId)?.type === 'mask') continue;
      if (layer.type === 'mask') {
        const masked = tl.layers.filter((l) => l.maskId === layer.id && layerVisible(tl, l));
        if (!masked.length) continue;
        const content = masked.map((m) => this.layerContent(tl, m, frame, P, depth, path, clipFrame)).join('');
        if (!content) continue;
        const shape = this.layerContent(tl, layer, frame, P, depth, path, clipFrame);
        const id = this.id('m');
        this.defs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" style="mask-type:${layer.softMask ? 'luminance' : 'alpha'}">${shape}</mask>`);
        out += `<g mask="url(#${id})">${content}</g>`;
        continue;
      }
      out += this.layerContent(tl, layer, frame, P, depth, path, clipFrame);
    }
    return out;
  }
}

export type SvgFrameHook = (inst: InstanceEl, path: string, fallback: number) => number;

/** One frame of a timeline as an SVG document, seen through the scene camera. */
export function frameSVG(doc: Doc, tl: Timeline, frame: number, opts: SvgOptions = {}): string {
  const w = new Writer(doc);
  const cam = cameraMatrix(doc, tl, frame);
  const C: Mat = cam ?? [1, 0, 0, 1, 0, 0];
  const body = w.timeline(tl, frame, C, 0, '');
  const scene = cam ? `<g transform="${mat(cam)}">${body}</g>` : body;
  const clip = w.id('s');
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${doc.width}" height="${doc.height}" viewBox="0 0 ${doc.width} ${doc.height}">`,
    `<title>${esc(doc.name)}</title>`,
    `<defs><clipPath id="${clip}"><rect width="${doc.width}" height="${doc.height}"/></clipPath>${w.defs.join('')}</defs>`,
    `<g clip-path="url(#${clip})">`,
    opts.transparent ? '' : `<rect width="${doc.width}" height="${doc.height}" fill="${esc(doc.background)}"/>`,
    scene,
    `</g>`,
    `</svg>`,
  ].join('\n');
}

