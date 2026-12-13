// Animate FLA / XFL import. An FLA (CS5 and later) is a zip of an XFL folder:
// DOMDocument.xml (scenes, library list), LIBRARY/*.xml (one per symbol),
// LIBRARY/* or bin/*.dat (bitmaps and sounds). Shapes are stored as edge
// lists: each edge has a fill on its left (fillStyle0), a fill on its right
// (fillStyle1) and a stroke; fills are rebuilt by walking the edges around
// each region, as a SWF player does.

import { setMatrix, setPivot } from './evaluate';
import type { Mat } from './geometry';
import type { BlendMode, Filter } from './effects';
import { normBlend } from './effects';
import {
  createLayer,
  defaultFx,
  etf,
  uid,
  type BezierEl,
  type BezierNode,
  type BitmapItem,
  type ColorFx,
  type Doc,
  type Element,
  type Fill,
  type Keyframe,
  type Layer,
  type LayerType,
  type LibraryItem,
  type LoopMode,
  type SoundItem,
  type Style,
  type SymbolItem,
  type SymbolType,
  type Timeline,
  type Tween,
} from './model';
import { DEFAULT_SWATCHES } from './model';
import { fontStyle } from './pdf';

// ---------------------------------------------------------------------------
// A small XML reader (XFL files are plain, namespaced XML)

export interface XNode {
  name: string;
  a: Record<string, string>;
  c: XNode[];
  t: string;
}

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unent = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m));

export function parseXML(src: string): XNode {
  const root: XNode = { name: '#root', a: {}, c: [], t: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.t += m[1];
    else if (m[2]) {
      if (stack.length > 1) stack.pop();
    } else if (m[3]) {
      const a: Record<string, string> = {};
      for (const at of (m[4] ?? '').matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[at[1].replace(/^\w+:/, '')] = unent(at[2] ?? at[3] ?? '');
      const n: XNode = { name: m[3].replace(/^\w+:/, ''), a, c: [], t: '' };
      top.c.push(n);
      // TLF line breaks and tabs keep their place in the surrounding text.
      if (n.name === 'br') top.t += '\u2028';
      else if (n.name === 'tab') top.t += '\t';
      if (!m[5]) stack.push(n);
    } else if (m[6]) top.t += unent(m[6]);
  }
  return root;
}

const kid = (n: XNode | undefined, name: string) => n?.c.find((c) => c.name === name);
const kids = (n: XNode | undefined, name: string) => n?.c.filter((c) => c.name === name) ?? [];
/** First descendant along a path of element names (each step a direct child). */
const at = (n: XNode | undefined, path: string) => path.split('/').reduce<XNode | undefined>((p, s) => kid(p, s), n);
const num = (v: string | undefined, d = 0) => {
  const x = v === undefined ? NaN : Number(v);
  return Number.isFinite(x) ? x : d;
};

function matrixOf(n: XNode | undefined): Mat {
  const m = at(n, 'matrix/Matrix');
  if (!m) return [1, 0, 0, 1, 0, 0];
  return [num(m.a.a, 1), num(m.a.b), num(m.a.c), num(m.a.d, 1), num(m.a.tx), num(m.a.ty)];
}

const hex2 = (v: number) =>
  Math.round(Math.max(0, Math.min(1, v)) * 255)
    .toString(16)
    .padStart(2, '0');
function colour(c: string | undefined, alpha = 1): string {
  let h = (c ?? '#000000').replace('#', '').toLowerCase();
  if (h.length === 3) h = h.replace(/./g, (x) => x + x);
  if (!/^[0-9a-f]{6}$/.test(h)) h = '000000';
  return alpha >= 0.999 ? `#${h}` : `#${h}${hex2(alpha)}`;
}

// ---------------------------------------------------------------------------
// Edges

interface Seg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Quadratic control point, when curved. */
  cx?: number;
  cy?: number;
}

/** Decimal twips, or #hex fixed point (signed 24.8). */
function edgeNum(t: string): number {
  if (t[0] !== '#') return Number(t) / 20;
  const [i, f = '0'] = t.slice(1).split('.');
  let v = parseInt(i, 16);
  if (i.length >= 6 && v >= 0x800000) v -= 0x1000000;
  return (v + parseInt(f, 16) / (f.length === 1 ? 16 : 256)) / 20;
}

export function parseEdges(s: string): Seg[] {
  const out: Seg[] = [];
  const tok = s.match(/[!|/[\]]|S\d+|#?-?[0-9A-Fa-f.]+/g) ?? [];
  let x = 0,
    y = 0;
  for (let i = 0; i < tok.length; ) {
    const t = tok[i++];
    const take = () => edgeNum(tok[i++] ?? '0');
    if (t === '!') {
      x = take();
      y = take();
    } else if (t === '|' || t === '/') {
      const nx = take(),
        ny = take();
      out.push({ x0: x, y0: y, x1: nx, y1: ny });
      x = nx;
      y = ny;
    } else if (t === '[' || t === ']') {
      const cx = take(),
        cy = take(),
        nx = take(),
        ny = take();
      out.push({ x0: x, y0: y, x1: nx, y1: ny, cx, cy });
      x = nx;
      y = ny;
    }
    // S1, S2…: selection marks, ignored. Stray numbers are skipped.
  }
  return out;
}

const rev = (s: Seg): Seg => ({ x0: s.x1, y0: s.y1, x1: s.x0, y1: s.y0, cx: s.cx, cy: s.cy });
const key = (x: number, y: number) => `${Math.round(x * 20)},${Math.round(y * 20)}`;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Nodes for a chain of segments (quadratics become cubic handles). */
function chainNodes(chain: Seg[], closed: boolean): BezierNode[] {
  const nodes: BezierNode[] = [{ x: chain[0].x0, y: chain[0].y0, ix: chain[0].x0, iy: chain[0].y0, ox: chain[0].x0, oy: chain[0].y0 }];
  for (const s of chain) {
    const prev = nodes[nodes.length - 1];
    const n: BezierNode = { x: s.x1, y: s.y1, ix: s.x1, iy: s.y1, ox: s.x1, oy: s.y1 };
    if (s.cx !== undefined && s.cy !== undefined) {
      prev.ox = s.x0 + ((s.cx - s.x0) * 2) / 3;
      prev.oy = s.y0 + ((s.cy - s.y0) * 2) / 3;
      n.ix = s.x1 + ((s.cx - s.x1) * 2) / 3;
      n.iy = s.y1 + ((s.cy - s.y1) * 2) / 3;
    }
    nodes.push(n);
  }
  if (closed && nodes.length > 1) {
    const last = nodes.pop() as BezierNode;
    nodes[0].ix = last.ix;
    nodes[0].iy = last.iy;
  }
  for (const n of nodes) for (const k of ['x', 'y', 'ix', 'iy', 'ox', 'oy'] as const) n[k] = r3(n[k]);
  return nodes;
}

/** Join segments end to start into closed loops (fills). */
export function loops(segs: Seg[]): Seg[][] {
  const byStart = new Map<string, number[]>();
  segs.forEach((s, i) => {
    const k = key(s.x0, s.y0);
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k)?.push(i);
  });
  const used = new Array(segs.length).fill(false);
  const out: Seg[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const chain = [segs[i]];
    const start = key(segs[i].x0, segs[i].y0);
    for (let guard = 0; guard < segs.length; guard++) {
      const end = chain[chain.length - 1];
      const k = key(end.x1, end.y1);
      if (k === start) break;
      const next = byStart.get(k)?.find((j) => !used[j]);
      if (next === undefined) break;
      used[next] = true;
      chain.push(segs[next]);
    }
    out.push(chain);
  }
  return out;
}

/** Runs of segments that follow on from each other (strokes). */
function runs(segs: Seg[]): Seg[][] {
  const out: Seg[][] = [];
  for (const s of segs) {
    const cur = out[out.length - 1];
    const last = cur?.[cur.length - 1];
    if (last && key(last.x1, last.y1) === key(s.x0, s.y0)) cur.push(s);
    else if (last && key(last.x1, last.y1) === key(s.x1, s.y1)) cur.push(rev(s));
    else out.push([s]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// CC motion tweens: an AnimationCore block holds one curve per property
// (Motion_X, Rotation_Z, Alpha_Amount...). Each keyframe has an anchor
// (time offset, value) and Bezier handles `next` / `previous` whose time is
// relative to the keyframe and whose value is absolute.

interface MKey {
  f: number;
  v: number;
  nt: number;
  nv: number;
  pt: number;
  pv: number;
}
export interface MotionCurves {
  /** Frames the tween spans (offsets 0..length-1). */
  length: number;
  /** Frame offsets where any property has a keyframe. */
  keys: number[];
  /** True when every property is linear between `keys` and there is no overall ease. */
  linear: boolean;
  orient: boolean;
  /** Ids of the properties that change. */
  ids: string[];
  has(id: string): boolean;
  value(id: string, f: number, def: number): number;
  /** Motion path position (Motion_X, Motion_Y) at frame offset f. */
  pos(f: number): [number, number];
  spring: boolean;
}

const pair = (s: string | undefined): [number, number] => {
  const [a, b] = (s ?? '0,0').split(',').map(Number);
  return [a || 0, b || 0];
};

function bez(a: number, b: number, c: number, d: number, t: number): number {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
}

export function motionCurves(ac: XNode, frames: number): MotionCurves {
  const length = Math.max(1, frames);
  const last = Math.max(1, length - 1);
  const upf = num(ac.a.duration) > 0 ? num(ac.a.duration) / length : 1000;
  // Overall eases. Quadratic: positive strength eases out, negative eases in.
  // Spring: a damped oscillation that settles near 70% of the change (fitted
  // to what Animate publishes; strength sets how many times it swings).
  const timeMaps = kids(ac, 'TimeMap').map((tm) => {
    const strength = Math.max(-100, Math.min(100, num(tm.a.strength))) / 100;
    if (!strength) return null;
    if (tm.a.type === 'Spring') {
      const w = 7.1 * Math.abs(strength * 100);
      return (f: number) => {
        const t = Math.max(0, Math.min(1, f / last));
        const e = Math.exp(-9.2 * t);
        return (1 - e * (Math.cos(w * t) - 0.1945 * Math.sin(w * t))) * 0.6963 * last;
      };
    }
    return (f: number) => {
      const p = Math.max(0, Math.min(1, f / last));
      const q = strength > 0 ? p * (2 - p) : p * p;
      return (p + (q - p) * Math.abs(strength)) * last;
    };
  });
  const props = new Map<string, { keys: MKey[]; map: ((f: number) => number) | null }>();
  const walk = (n: XNode) => {
    for (const c of n.c) {
      if (c.name === 'PropertyContainer') walk(c);
      else if (c.name === 'Property' && c.a.enabled !== '0' && c.a.id) {
        const keys = kids(c, 'Keyframe').map((k) => {
          const [, v] = pair(k.a.anchor);
          const [nt, nv] = pair(k.a.next);
          const [pt, pv] = pair(k.a.previous);
          return { f: num(k.a.timevalue) / upf, v, nt: nt / upf, nv, pt: pt / upf, pv };
        });
        keys.sort((a, b) => a.f - b.f);
        const map = c.a.ignoreTimeMap === '1' ? null : (timeMaps[num(c.a.TimeMapIndex)] ?? null);
        if (keys.length) props.set(c.a.id, { keys, map });
      }
    }
  };
  walk(ac);
  const isLinear = (a: MKey, b: MKey) => Math.abs(a.nv - a.v) < 1e-9 && Math.abs(b.pv - b.v) < 1e-9;
  const keySet = new Set<number>([0]);
  let linear = true;
  for (const { keys, map } of props.values()) {
    if (map && new Set(keys.map((k) => k.v)).size > 1) linear = false;
    keys.forEach((k, i) => {
      if (k.f <= last + 1e-6) keySet.add(Math.round(k.f * 1000) / 1000);
      if (Math.abs(k.f - Math.round(k.f)) > 1e-6) linear = false;
      if (i && !isLinear(keys[i - 1], k)) linear = false;
    });
  }
  const orient = kid(at(ac, 'metadata'), 'Settings')?.a.orientToPath === '1';
  if (orient) linear = false;
  const segment = (ks: MKey[], t: number): number => {
    if (t <= ks[0].f) return 0;
    if (t >= ks[ks.length - 1].f) return ks.length - 1;
    let i = 1;
    while (ks[i].f < t) i++;
    return i;
  };
  const value = (id: string, f: number, def: number): number => {
    const p = props.get(id);
    if (!p) return def;
    const t = p.map ? p.map(f) : f;
    const ks = p.keys;
    const i = segment(ks, t);
    if (i === 0 || t >= ks[ks.length - 1].f) return ks[i].v;
    const a = ks[i - 1];
    const b = ks[i];
    if (isLinear(a, b)) return a.v + ((b.v - a.v) * (t - a.f)) / (b.f - a.f || 1);
    // Other properties: a Bezier in (time, value); solve its time curve for t.
    const t1 = a.f + Math.max(0, a.nt);
    const t2 = b.f + Math.min(0, b.pt);
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      if (bez(a.f, t1, t2, b.f, mid) < t) lo = mid;
      else hi = mid;
    }
    return bez(a.v, a.nv, b.pv, b.v, (lo + hi) / 2);
  };
  // Motion_X and Motion_Y together are the motion path: between two keyframes
  // the object moves along the Bezier their handles describe, at constant speed.
  const px = props.get('Motion_X');
  const py = props.get('Motion_Y');
  const paired = !!px && !!py && px.keys.length === py.keys.length && px.keys.every((k, i) => Math.abs(k.f - py.keys[i].f) < 1e-6);
  const arcs = new Map<number, Float64Array>();
  const pos = (f: number): [number, number] => {
    if (!paired || !px || !py) return [value('Motion_X', f, 0), value('Motion_Y', f, 0)];
    const t = px.map ? px.map(f) : f;
    const xs = px.keys;
    const ys = py.keys;
    const i = segment(xs, t);
    if (i === 0 || t >= xs[xs.length - 1].f) return [xs[i].v, ys[i].v];
    const a = xs[i - 1];
    const b = xs[i];
    const c = ys[i - 1];
    const d = ys[i];
    const u = (t - a.f) / (b.f - a.f || 1);
    if (isLinear(a, b) && isLinear(c, d)) return [a.v + (b.v - a.v) * u, c.v + (d.v - c.v) * u];
    const N = 256;
    let L = arcs.get(i);
    if (!L) {
      L = new Float64Array(N + 1);
      let qx = a.v;
      let qy = c.v;
      for (let k = 1; k <= N; k++) {
        const s = k / N;
        const x = bez(a.v, a.nv, b.pv, b.v, s);
        const y = bez(c.v, c.nv, d.pv, d.v, s);
        L[k] = L[k - 1] + Math.hypot(x - qx, y - qy);
        qx = x;
        qy = y;
      }
      arcs.set(i, L);
    }
    const want = u * L[N];
    let k = 1;
    while (k < N && L[k] < want) k++;
    const s = (k - 1 + (want - L[k - 1]) / (L[k] - L[k - 1] || 1)) / N;
    return [bez(a.v, a.nv, b.pv, b.v, s), bez(c.v, c.nv, d.pv, d.v, s)];
  };
  return {
    length,
    keys: [...keySet].filter((f) => f >= 0 && f <= last).sort((a, b) => a - b),
    linear,
    orient,
    ids: [...props.entries()].filter(([, p]) => new Set(p.keys.map((k) => k.v)).size > 1).map(([id]) => id),
    has: (id) => props.has(id),
    value,
    pos,
    spring: kids(ac, 'TimeMap').some((tm) => tm.a.type === 'Spring' && num(tm.a.strength) !== 0),
  };
}

// ---------------------------------------------------------------------------
// ActionScript

/**
 * Frame scripts: the timeline calls CelLoop shares with ActionScript (stop, play,
 * gotoAndPlay/Stop with a frame number or label, nextFrame, prevFrame, trace)
 * carry over; anything else stays in the script as a comment.
 */
export function fromActionScript(code: string): { script: string; whole: boolean } {
  const SIMPLE = /^(?:this\.|MovieClip\(root\)\.|root\.|_root\.)?(?:(stop|play|nextFrame|prevFrame)\(\s*\)|(gotoAndPlay|gotoAndStop)\(\s*(\d+|"[^"\\]*"|'[^'\\]*')\s*\)|trace\(\s*("[^"\\]*"|'[^'\\]*'|\d+)\s*\))$/;
  const plain = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const stmts = plain
    .split(/[;\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
  const kept: string[] = [];
  let whole = true;
  for (const st of stmts) {
    const m = SIMPLE.exec(st);
    if (!m) {
      whole = false;
      continue;
    }
    const root = /^(MovieClip\(root\)|root|_root)\./.test(st) ? 'root.' : '';
    kept.push(`${root}${st.replace(/^(this|MovieClip\(root\)|root|_root)\./, '')};`);
  }
  if (whole) return { script: kept.join('\n'), whole };
  const commented = code
    .trim()
    .split(/\r?\n/)
    .map((l) => `// ${l}`)
    .join('\n');
  return { script: `${kept.length ? `${kept.join('\n')}\n` : ''}// ActionScript from Animate (not run):\n${commented}`, whole };
}

// ---------------------------------------------------------------------------
// Import

export interface XflImport {
  doc: Doc;
  notes: string[];
}

type Files = Map<string, Uint8Array>;

const dec = new TextDecoder('utf-8');
const b64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', mp3: 'audio/mpeg', wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', ogg: 'audio/ogg', m4a: 'audio/mp4' };

/** Lossless bitmap .dat (header 03 05): zlib ARGB chunks, premultiplied when it has alpha. */
async function datBitmap(b: Uint8Array): Promise<{ src: string; w: number; h: number } | null> {
  if (b[0] === 0xff && b[1] === 0xd8) return { src: `data:image/jpeg;base64,${b64(b)}`, w: 0, h: 0 };
  if (b[0] !== 0x03 || b[1] !== 0x05 || typeof document === 'undefined') return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const stride = v.getUint16(2, true),
    w = v.getUint16(4, true),
    h = v.getUint16(6, true);
  const alpha = b[24] !== 0;
  const parts: Uint8Array[] = [];
  let p = 26;
  while (p + 2 <= b.length) {
    const n = v.getUint16(p, true);
    p += 2;
    if (!n) break;
    parts.push(b.subarray(p, p + n));
    p += n;
  }
  const z = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
  let o = 0;
  for (const x of parts) {
    z.set(x, o);
    o += x.length;
  }
  const px = new Uint8Array(await new Response(new Blob([z]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d') as CanvasRenderingContext2D;
  const img = x.createImageData(w, h);
  for (let yy = 0; yy < h; yy++)
    for (let xx = 0; xx < w; xx++) {
      const s = yy * stride + xx * 4,
        d = (yy * w + xx) * 4;
      const a = alpha ? px[s] : 255;
      const k = a ? 255 / a : 0;
      img.data[d] = alpha ? px[s + 1] * k : px[s + 1];
      img.data[d + 1] = alpha ? px[s + 2] * k : px[s + 2];
      img.data[d + 2] = alpha ? px[s + 3] * k : px[s + 3];
      img.data[d + 3] = a;
    }
  x.putImageData(img, 0, 0);
  return { src: c.toDataURL('image/png'), w, h };
}

/** Width and height from a PNG or JPEG header. */
function imageSize(b: Uint8Array): { w: number; h: number } | null {
  if (b[0] === 0x89 && b[1] === 0x50) return { w: (b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19], h: (b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23] };
  if (b[0] === 0xff && b[1] === 0xd8)
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1],
        len = (b[i + 2] << 8) | b[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
      i += 2 + len;
    }
  return null;
}

const LOOPS: Record<string, LoopMode> = { loop: 'loop', 'play once': 'once', 'single frame': 'single', 'loop reverse': 'reverse', 'play once reverse': 'reverse' };

/** Build a CelLoop document from the files of an FLA (unzipped) or an XFL folder. */
export async function xflToDoc(input: Files, fallbackName = 'Imported'): Promise<XflImport> {
  // Paths are matched without case and with forward slashes, from the folder holding DOMDocument.xml.
  const all = new Map<string, Uint8Array>();
  for (const [p, b] of input) all.set(p.replace(/\\/g, '/').toLowerCase(), b);
  const domPath = [...all.keys()].filter((p) => p.endsWith('domdocument.xml')).sort((a, b) => a.length - b.length)[0];
  if (!domPath) throw new Error('no DOMDocument.xml: this is not an Animate FLA or XFL folder (files saved by Flash 8 or older use a different format)');
  const base = domPath.slice(0, -'domdocument.xml'.length);
  const file = (p: string) => all.get(base + p.replace(/\\/g, '/').toLowerCase());
  const xml = (p: string) => {
    const b = file(p);
    return b ? parseXML(dec.decode(b).replace(/^﻿/, '')) : undefined;
  };
  const notes = new Set<string>();
  const dom = kid(xml('DOMDocument.xml'), 'DOMDocument');
  if (!dom) throw new Error('DOMDocument.xml could not be read');

  const library: LibraryItem[] = [];
  const byName = new Map<string, LibraryItem>();
  const split = (full: string) => {
    const i = full.lastIndexOf('/');
    return { folder: i < 0 ? '' : full.slice(0, i), name: i < 0 ? full : full.slice(i + 1) };
  };

  // Bitmaps and sounds.
  for (const it of kid(dom, 'media')?.c ?? []) {
    const full = it.a.name ?? 'item';
    const { folder, name } = split(full);
    if (it.name === 'DOMBitmapItem') {
      const href = it.a.href ?? `${full}`;
      const ext = (href.split('.').pop() ?? '').toLowerCase();
      let src = '';
      let w = num(it.a.frameRight) / 20,
        h = num(it.a.frameBottom) / 20;
      const raw = file(`LIBRARY/${href}`);
      if (raw && MIME[ext]) {
        src = `data:${MIME[ext]};base64,${b64(raw)}`;
        const sz = imageSize(raw);
        if (sz && (!w || !h)) ({ w, h } = sz);
      } else if (it.a.bitmapDataHRef) {
        const datBytes = file(`bin/${it.a.bitmapDataHRef}`);
        const d = datBytes ? await datBitmap(datBytes).catch(() => null) : null;
        if (d) {
          src = d.src;
          if (d.w && (!w || !h)) ({ w, h } = d);
          if (!w || !h) {
            const sz = datBytes ? imageSize(datBytes) : null;
            if (sz) ({ w, h } = sz);
          }
        }
      }
      if (!src) {
        notes.add('some bitmaps (their data is in a format CelLoop cannot read)');
        continue;
      }
      const item: BitmapItem = { id: uid('bmp'), kind: 'bitmap', name, folder, src, width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
      library.push(item);
      byName.set(full, item);
    } else if (it.name === 'DOMSoundItem') {
      const href = it.a.href ?? full;
      const ext = (href.split('.').pop() ?? '').toLowerCase();
      const raw = file(`LIBRARY/${href}`);
      if (!raw || !MIME[ext]) {
        notes.add('sounds stored only in the FLA’s own format (keep the original sound files next to the XFL)');
        continue;
      }
      const item: SoundItem = { id: uid('snd'), kind: 'sound', name, folder, src: `data:${MIME[ext]};base64,${b64(raw)}`, duration: 0, peaks: [] };
      library.push(item);
      byName.set(full, item);
    } else if (it.name === 'DOMVideoItem') notes.add('embedded video');
  }

  // Symbols: read all first (instances refer to them by name), then build their timelines.
  const symNodes: { item: SymbolItem; node: XNode }[] = [];
  for (const inc of kids(kid(dom, 'symbols'), 'Include')) {
    const n = kid(xml(`LIBRARY/${inc.a.href}`), 'DOMSymbolItem');
    if (!n) {
      notes.add('missing symbol files');
      continue;
    }
    const full = n.a.name ?? inc.a.href.replace(/\.xml$/i, '');
    const { folder, name } = split(full);
    const type: SymbolType = n.a.symbolType === 'graphic' ? 'graphic' : n.a.symbolType === 'button' ? 'button' : 'movieclip';
    const item: SymbolItem = { id: uid('sym'), kind: 'symbol', name, folder, type, timeline: { frameCount: 1, layers: [] } };
    library.push(item);
    byName.set(full, item);
    symNodes.push({ item, node: n });
  }

  // ---- Styles
  const gradient = (g: XNode): Fill => {
    const m = matrixOf(g);
    const stops = kids(g, 'GradientEntry').map((e) => ({ offset: Math.max(0, Math.min(1, num(e.a.ratio))), color: colour(e.a.color, num(e.a.alpha, 1)) }));
    if (!stops.length) return null;
    const len = 819.2 * Math.hypot(m[0], m[1]);
    if (g.name === 'RadialGradient') return { type: 'radial', stops, angle: 0, cx: r3(m[4]), cy: r3(m[5]), r: r3(Math.max(0.01, (len + 819.2 * Math.hypot(m[2], m[3])) / 2)) };
    return { type: 'linear', stops, angle: r3((Math.atan2(m[1], m[0]) * 180) / Math.PI), cx: r3(m[4]), cy: r3(m[5]), r: r3(Math.max(0.01, len)) };
  };
  const paint = (p: XNode | undefined): Fill => {
    if (!p) return null;
    if (p.name === 'SolidColor') return colour(p.a.color, num(p.a.alpha, 1));
    if (p.name === 'LinearGradient' || p.name === 'RadialGradient') return gradient(p);
    if (p.name === 'BitmapFill') {
      const bmp = byName.get(p.a.bitmapPath ?? '');
      if (bmp?.kind !== 'bitmap') return '#808080';
      let m = matrixOf(p);
      // Bitmap fill matrices are in twips per pixel.
      if (Math.hypot(m[0], m[1]) > 4) m = [m[0] / 20, m[1] / 20, m[2] / 20, m[3] / 20, m[4], m[5]];
      return { type: 'bitmap', assetId: bmp.id, m: m.map(r3) as [number, number, number, number, number, number] };
    }
    return null;
  };
  const fillStyles = (n: XNode) => {
    const map = new Map<number, Fill>();
    for (const fs of kids(kid(n, 'fills'), 'FillStyle')) map.set(num(fs.a.index), paint(fs.c[0]));
    return map;
  };
  const strokeStyle = (s: XNode | undefined): Style | null => {
    if (!s) return null;
    const f = paint(at(s, 'fill')?.c[0]);
    const c = typeof f === 'string' ? f : f && 'stops' in f ? f.stops[0]?.color ?? '#000000' : '#000000';
    const st: Style = { stroke: c, strokeWidth: s.a.solidStyle === 'hairline' ? 0.5 : Math.max(0.1, num(s.a.weight, 1)), fill: null };
    if (s.a.caps === 'none') st.cap = 'butt';
    else if (s.a.caps === 'square') st.cap = 'square';
    if (s.a.joints === 'miter') {
      st.join = 'miter';
      st.miter = num(s.a.miterLimit, 3);
    } else if (s.a.joints === 'bevel') st.join = 'bevel';
    if (s.name === 'DashedStroke') st.dash = 'dashed';
    else if (s.name === 'DottedStroke') st.dash = 'dotted';
    else if (s.name === 'RaggedStroke' || s.name === 'StippleStroke' || s.name === 'HatchedStroke') {
      st.dash = 'rough';
      notes.add('artistic strokes (drawn rough)');
    } else if (s.name === 'VariablePointWidthStroke' || s.a.variablePointWidth) notes.add('variable-width strokes (drawn at even width)');
    return st;
  };

  /** A DOMShape's fills and strokes as CelLoop shapes (fills below strokes). */
  const shape = (n: XNode, object: boolean, ids: (k: string) => string): Element[] => {
    const fills = fillStyles(n);
    const strokes = new Map<number, Style | null>();
    for (const ss of kids(kid(n, 'strokes'), 'StrokeStyle')) strokes.set(num(ss.a.index), strokeStyle(ss.c[0]));
    const perFill = new Map<number, Seg[]>();
    const perStroke = new Map<number, Seg[]>();
    const add = (m: Map<number, Seg[]>, k: number, s: Seg) => {
      if (!m.has(k)) m.set(k, []);
      m.get(k)?.push(s);
    };
    for (const e of kids(kid(n, 'edges'), 'Edge')) {
      if (!e.a.edges) continue;
      const segs = parseEdges(e.a.edges);
      const f0 = num(e.a.fillStyle0),
        f1 = num(e.a.fillStyle1),
        s = num(e.a.strokeStyle);
      for (const sg of segs) {
        if (f1) add(perFill, f1, sg);
        if (f0) add(perFill, f0, rev(sg));
        if (s) add(perStroke, s, sg);
      }
    }
    const out: Element[] = [];
    let k = 0;
    for (const [fi, segs] of [...perFill.entries()].sort((a, b) => a[0] - b[0])) {
      const fill = fills.get(fi);
      if (!fill) continue;
      const contours = loops(segs)
        .filter((c) => c.length > 1 || c[0].cx !== undefined)
        .map((c) => chainNodes(c, true));
      if (!contours.length) continue;
      const el: BezierEl = { id: ids(`f${k++}`), kind: 'bezier', nodes: contours[0], closed: true, style: { stroke: '#000000', strokeWidth: 0, fill } };
      if (contours.length > 1) el.contours = contours.slice(1);
      if (object) el.object = true;
      out.push(el);
    }
    for (const [si, segs] of [...perStroke.entries()].sort((a, b) => a[0] - b[0])) {
      const st = strokes.get(si);
      if (!st) continue;
      for (const chain of runs(segs)) {
        const closed = chain.length > 1 && key(chain[0].x0, chain[0].y0) === key(chain[chain.length - 1].x1, chain[chain.length - 1].y1);
        const el: BezierEl = { id: ids(`s${k++}`), kind: 'bezier', nodes: chainNodes(chain, closed), closed, style: { ...st } };
        if (object) el.object = true;
        out.push(el);
      }
    }
    return out;
  };

  const placeTf = (n: XNode) => {
    const tf = etf();
    setMatrix(tf, matrixOf(n));
    const tp = at(n, 'transformationPoint/Point');
    if (tp) setPivot(tf, num(tp.a.x), num(tp.a.y));
    return tf;
  };
  const identityTf = (tf: ReturnType<typeof etf>) => !tf.x && !tf.y && !tf.r && tf.sx === 1 && tf.sy === 1 && !tf.kx && !tf.ky;

  const colorFx = (n: XNode): ColorFx => {
    const c = at(n, 'color/Color');
    const fx = defaultFx();
    if (!c) return fx;
    fx.alpha = Math.max(0, Math.min(1, num(c.a.alphaMultiplier, 1)));
    fx.brightness = Math.max(-1, Math.min(1, num(c.a.brightness)));
    if (c.a.tintColor) {
      fx.tint = colour(c.a.tintColor);
      fx.tintAmount = Math.max(0, Math.min(1, num(c.a.tintMultiplier)));
    }
    if (!c.a.tintColor && ['redMultiplier', 'greenMultiplier', 'blueMultiplier', 'redOffset', 'greenOffset', 'blueOffset', 'alphaOffset'].some((k) => c.a[k] !== undefined)) {
      // Advanced: multipliers and offsets per channel (alpha included).
      fx.adv = [num(c.a.redMultiplier, 1), num(c.a.greenMultiplier, 1), num(c.a.blueMultiplier, 1), num(c.a.alphaMultiplier, 1), num(c.a.redOffset), num(c.a.greenOffset), num(c.a.blueOffset), num(c.a.alphaOffset)].map((v, i) =>
        i < 4 ? Math.max(-1, Math.min(1, v)) : Math.max(-255, Math.min(255, v)),
      );
      fx.alpha = 1;
      fx.brightness = 0;
    }
    return fx;
  };

  const filtersOf = (n: XNode): Filter[] => {
    const out: Filter[] = [];
    for (const f of kid(n, 'filters')?.c ?? []) {
      const on = f.a.isEnabled !== 'false';
      const blur = (num(f.a.blurX, 5) + num(f.a.blurY, 5)) / 4;
      const angle = num(f.a.angle, 45);
      const dist = num(f.a.distance, 5);
      const strength = num(f.a.strength, 1);
      if (f.a.inner === 'true' || f.a.knockout === 'true' || f.a.hideObject === 'true') notes.add('inner, knockout and hide-object filter options');
      switch (f.name) {
        case 'BlurFilter':
          out.push({ kind: 'blur', on, amount: r3(blur) });
          break;
        case 'DropShadowFilter':
          out.push({ kind: 'shadow', on, angle, distance: dist, blur: r3(blur), color: colour(f.a.color), alpha: Math.max(0, Math.min(1, num(f.a.alpha, 1) * Math.min(1, strength))) });
          break;
        case 'GlowFilter':
          out.push({ kind: 'glow', on, blur: r3(blur), color: colour(f.a.color ?? '#FF0000'), alpha: num(f.a.alpha, 1), strength: Math.max(1, Math.min(5, Math.round(strength))) });
          break;
        case 'BevelFilter':
          out.push({
            kind: 'bevel',
            on,
            angle,
            distance: dist,
            blur: r3(blur),
            strength: Math.max(0, Math.min(5, strength)),
            highlight: colour(f.a.highlightColor ?? '#FFFFFF'),
            highlightAlpha: num(f.a.highlightAlpha, 1),
            shadow: colour(f.a.shadowColor),
            shadowAlpha: num(f.a.shadowAlpha, 1),
            type: f.a.type === 'outer' ? 'outer' : f.a.type === 'full' ? 'full' : 'inner',
            knockout: f.a.knockout === 'true',
          });
          break;
        case 'AdjustColorFilter':
          out.push({ kind: 'adjust', on, brightness: num(f.a.brightness), contrast: num(f.a.contrast), saturation: num(f.a.saturation), hue: num(f.a.hue) });
          break;
        case 'GradientGlowFilter':
        case 'GradientBevelFilter': {
          const stops = kids(f, 'GradientEntry').map((e) => ({ offset: num(e.a.ratio), color: colour(e.a.color), alpha: num(e.a.alpha, 1) }));
          const common = { on, angle, distance: dist, blur: r3(blur), strength: Math.max(0, Math.min(5, strength)), type: (f.a.type === 'inner' ? 'inner' : f.a.type === 'full' ? 'full' : 'outer') as 'inner' | 'outer' | 'full', knockout: f.a.knockout === 'true', stops };
          out.push(f.name === 'GradientGlowFilter' ? { kind: 'gradientGlow', ...common } : { kind: 'gradientBevel', ...common });
          break;
        }
        default:
          notes.add(`${f.name.replace(/Filter$/, '')} filters`);
      }
    }
    return out;
  };

  const text = (n: XNode, ids: (k: string) => string): Element | null => {
    const runsX = kids(kid(n, 'textRuns'), 'DOMTextRun');
    if (!runsX.length) return null;
    const str = runsX
      .map((r) => kid(r, 'characters')?.t ?? '')
      .join('')
      .replace(/\r\n?/g, '\n');
    const ta = at(runsX[0], 'textAttrs/DOMTextAttrs')?.a ?? {};
    const st = fontStyle(ta.face ?? 'Arial');
    const size = num(ta.size, 12);
    const tf = etf();
    setMatrix(tf, matrixOf(n));
    if (runsX.length > 1 && new Set(runsX.map((r) => JSON.stringify(at(r, 'textAttrs/DOMTextAttrs')?.a ?? {}))).size > 1) notes.add('mixed styles inside one text field (the first style is used)');
    const el: Element = {
      id: ids('t'),
      kind: 'text',
      // Flash text fields keep a 2-pixel gutter inside their box.
      x: r3(num(n.a.left) + 2),
      y: 2,
      text: str,
      font: st.family,
      size,
      color: colour(ta.fillColor, num(ta.alpha, 1)),
      bold: ta.bold === 'true' || st.bold,
      italic: ta.italic === 'true' || st.italic,
      align: ta.alignment === 'center' ? 'center' : ta.alignment === 'right' ? 'right' : 'left',
      lineHeight: r3(Math.max(0.5, (size + num(ta.lineSpacing, 2)) / size)),
      object: true,
    };
    if (ta.alignment === 'center') el.x = r3(num(n.a.left) + num(n.a.width) / 2);
    else if (ta.alignment === 'right') el.x = r3(num(n.a.left) + num(n.a.width) - 2);
    if (ta.letterSpacing && num(ta.letterSpacing)) el.tracking = num(ta.letterSpacing);
    if (!identityTf(tf)) el.tf = tf;
    if (n.name === 'DOMInputText') notes.add('input text fields (imported as static text)');
    return el;
  };

  // TLF text: the Text Layout Framework markup (a TextFlow of paragraphs and
  // spans) is stored either as XML children or as escaped markup text.
  const tlfText = (n: XNode, ids: (k: string) => string): Element | null => {
    const find = (x: XNode): XNode | null => {
      if (x.name === 'TextFlow') return x;
      for (const c of x.c) {
        const r = find(c);
        if (r) return r;
      }
      if (x.t.includes('<TextFlow')) return find(parseXML(x.t));
      return null;
    };
    const flow = find(n);
    if (!flow) return null;
    const paras: { p: XNode; spans: XNode[]; text: string }[] = [];
    const walkP = (x: XNode) => {
      for (const c of x.c) {
        if (c.name === 'p') {
          const spans: XNode[] = [];
          let text = '';
          const inline = (y: XNode) => {
            for (const k of y.c) {
              if (k.name === 'span') {
                spans.push(k);
                // Source line breaks are layout; <br/> left a marker in its place.
                text += k.t.replace(/\r\n?|\n/g, '').replace(/\u2028/g, '\n');
              } else if (k.name === 'br') text += '\n';
              else if (k.name === 'tab') text += '\t';
              else if (k.name === 'a' || k.name === 'tcy' || k.name === 'g') inline(k);
            }
          };
          if (!c.c.length && c.t) text = c.t;
          inline(c);
          paras.push({ p: c, spans, text });
        } else if (c.name === 'div' || c.name === 'list' || c.name === 'li') walkP(c);
      }
    };
    walkP(flow);
    const str = paras.map((q) => q.text).join('\n');
    if (!str.trim()) return null;
    const first = paras.find((q) => q.spans.length) ?? paras[0];
    const attr = (k: string) => first?.spans[0]?.a[k] ?? first?.p.a[k] ?? flow.a[k];
    const family = (attr('fontFamily') ?? 'Arial').split(',')[0].replace(/['"]/g, '').trim();
    const st = fontStyle(family);
    const size = num(attr('fontSize'), 12);
    const lh = attr('lineHeight') ?? '120%';
    const lineHeight = lh.endsWith('%') ? num(lh.slice(0, -1), 120) / 100 : num(lh, size * 1.2) / size;
    const align = attr('textAlign') ?? 'start';
    const styles = new Set(paras.flatMap((q) => q.spans.map((sp) => ['fontFamily', 'fontSize', 'color', 'fontWeight', 'fontStyle'].map((k) => sp.a[k] ?? '').join('|'))));
    if (styles.size > 1) notes.add('mixed styles inside one text field (the first style is used)');
    const left = num(n.a.left);
    const width = num(n.a.width, num(n.a.right) - left);
    const tf = etf();
    setMatrix(tf, matrixOf(n));
    const el: Element = {
      id: ids('t'),
      kind: 'text',
      x: r3(left + 2),
      y: r3(num(n.a.top) + 2),
      text: str,
      font: st.family,
      size,
      color: colour(attr('color') ?? '#000000', num(attr('textAlpha'), 1)),
      bold: attr('fontWeight') === 'bold' || st.bold,
      italic: attr('fontStyle') === 'italic' || st.italic,
      align: align === 'center' ? 'center' : align === 'right' || align === 'end' ? 'right' : 'left',
      lineHeight: r3(Math.max(0.5, lineHeight)),
      object: true,
    };
    if (el.align === 'center') el.x = r3(left + width / 2);
    else if (el.align === 'right') el.x = r3(left + width - 2);
    const track = num(attr('trackingRight'));
    if (track) el.tracking = r3((track * size) / 1000);
    if (!identityTf(tf)) el.tf = tf;
    return el;
  };

  const primitive = (n: XNode, ids: (k: string) => string): Element | null => {
    const fill = paint(kid(n, 'fill')?.c[0]);
    const stroke = strokeStyle(kid(n, 'stroke')?.c[0]);
    const style: Style = stroke ? { ...stroke, fill } : { stroke: '#000000', strokeWidth: 0, fill };
    const x = num(n.a.x),
      y = num(n.a.y),
      w = num(n.a.objectWidth),
      h = num(n.a.objectHeight);
    const tf = etf();
    setMatrix(tf, matrixOf(n));
    let el: Element;
    if (n.name === 'DOMRectangleObject') el = { id: ids('r'), kind: 'rect', x, y, w, h, radius: num(n.a.topLeftRadius), style, object: true };
    else el = { id: ids('o'), kind: 'oval', x, y, w, h, start: num(n.a.startAngle), end: n.a.endAngle ? num(n.a.endAngle) : 360, inner: num(n.a.innerRadius) / 100, style, object: true };
    if (!identityTf(tf)) el.tf = tf;
    return el;
  };

  const elements = (list: XNode[], ids: (k: string) => string, depth = 0): Element[] => {
    const out: Element[] = [];
    for (const n of list) {
      if (depth > 40) break;
      switch (n.name) {
        case 'DOMShape':
          out.push(...shape(n, n.a.isDrawingObject === 'true', (k) => ids(`shape${out.length}:${k}`)));
          break;
        case 'DOMGroup': {
          const children = elements(kid(n, 'members')?.c ?? [], (k) => ids(`g${out.length}/${k}`), depth + 1);
          if (children.length) out.push({ id: ids(`g${out.length}`), kind: 'group', children });
          break;
        }
        case 'DOMSymbolInstance': {
          const sym = byName.get(n.a.libraryItemName ?? '');
          if (sym?.kind !== 'symbol') {
            notes.add('instances of missing symbols');
            break;
          }
          const el: Element = {
            id: ids(`i:${n.a.libraryItemName}:${out.filter((e) => e.kind === 'instance' && e.symbolId === sym.id).length}`),
            kind: 'instance',
            symbolId: sym.id,
            loop: LOOPS[n.a.loop ?? ''] ?? (sym.type === 'graphic' ? 'loop' : 'loop'),
            firstFrame: num(n.a.firstFrame),
            fx: colorFx(n),
            tf: placeTf(n),
          };
          if (n.a.name) el.instanceName = n.a.name;
          const filters = filtersOf(n);
          if (filters.length) el.filters = filters;
          if (n.a.blendMode && n.a.blendMode !== 'normal') {
            const b = normBlend(n.a.blendMode === 'hardlight' ? 'hard-light' : n.a.blendMode) as BlendMode | undefined;
            if (b) el.blend = b;
            else notes.add(`blend mode ${n.a.blendMode}`);
          }
          if (n.a.rotationX || n.a.rotationY || n.a.z) el.d3 = { rx: num(n.a.rotationX), ry: num(n.a.rotationY), z: num(n.a.z) };
          if (n.a.isVisible === 'false') el.fx.alpha = 0;
          if (kid(n, 'Actionscript') || kid(n, 'ActionScript')) notes.add('ActionScript on instances (AS2)');
          out.push(el);
          break;
        }
        case 'DOMBitmapInstance': {
          const bmp = byName.get(n.a.libraryItemName ?? '');
          if (bmp?.kind !== 'bitmap') {
            notes.add('instances of missing bitmaps');
            break;
          }
          const tf = etf();
          setMatrix(tf, matrixOf(n));
          out.push({ id: ids(`b:${n.a.libraryItemName}:${out.length}`), kind: 'bitmap', assetId: bmp.id, w: bmp.width, h: bmp.height, tf });
          break;
        }
        case 'DOMStaticText':
        case 'DOMDynamicText':
        case 'DOMInputText': {
          const t = text(n, (k) => ids(`${k}${out.length}`));
          if (t) out.push(t);
          break;
        }
        case 'DOMRectangleObject':
        case 'DOMOvalObject': {
          const p = primitive(n, (k) => ids(`${k}${out.length}`));
          if (p) out.push(p);
          break;
        }
        case 'DOMTLFText': {
          const t = tlfText(n, (k) => ids(`tlf${out.length}:${k}`));
          if (t) out.push(t);
          else notes.add('TLF text that could not be read');
          break;
        }
        case 'DOMCompiledClipInstance':
        case 'DOMComponentInstance':
          notes.add('components and compiled clips');
          break;
        case 'DOMVideoInstance':
          notes.add('video instances');
          break;
        default:
          break;
      }
    }
    return out;
  };

  // A CC motion tween becomes CelLoop keyframes: at the property keyframes with
  // linear classic tweens between them when every curve is linear, otherwise
  // one keyframe per frame so eases, Bezier curves and orient-to-path play exactly.
  const MOTION_IDS = new Set(['Motion_X', 'Motion_Y', 'Rotation_Z', 'Scale_X', 'Scale_Y', 'Skew_X', 'Skew_Y', 'Alpha_Amount', 'Brightness_Amount', 'Tint_Amount', 'Tint_Color']);
  const motionKeys = (first: Keyframe, m: MotionCurves): Keyframe[] => {
    const base = first.elements;
    const frames = m.linear ? m.keys : Array.from({ length: m.length }, (_, i) => i);
    const apply = (f: number): Element[] => {
      const [mx, my] = m.pos(f);
      let rz = m.value('Rotation_Z', f, 0);
      if (m.orient) {
        const d = 0.25;
        const pa = m.pos(Math.max(0, f - d));
        const pb = m.pos(Math.min(m.length - 1, f + d));
        if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) > 1e-6) rz += (Math.atan2(pb[1] - pa[1], pb[0] - pa[0]) * 180) / Math.PI;
      }
      const sx = m.value('Scale_X', f, 100) / 100;
      const sy = m.value('Scale_Y', f, 100) / 100;
      const kx = m.value('Skew_X', f, 0);
      const ky = m.value('Skew_Y', f, 0);
      return base.map((e) => {
        const c = structuredClone(e);
        const t = c.tf ?? etf();
        t.x += mx;
        t.y += my;
        t.r += rz;
        t.sx *= sx;
        t.sy *= sy;
        t.kx += kx;
        t.ky += ky;
        c.tf = t;
        if (c.kind === 'instance') {
          if (m.has('Alpha_Amount')) c.fx.alpha = Math.max(0, Math.min(1, (e as typeof c).fx.alpha * (m.value('Alpha_Amount', f, 100) / 100)));
          if (m.has('Brightness_Amount')) c.fx.brightness = Math.max(-1, Math.min(1, m.value('Brightness_Amount', f, 0) / 100));
          if (m.has('Tint_Amount')) {
            const amt = m.value('Tint_Amount', f, 0) / 100;
            const col = Math.round(m.value('Tint_Color', f, 0));
            c.fx.tint = colour('#' + (col >>> 0).toString(16).padStart(6, '0').slice(-6));
            c.fx.tintAmount = Math.max(0, Math.min(1, amt));
          }
        }
        return c;
      });
    };
    if (m.spring) notes.add('spring eases in motion tweens (approximated)');
    if (m.ids.some((id) => !MOTION_IDS.has(id) && !/ColorXform$/.test(id))) notes.add('filter and advanced colour animation in motion tweens (first values kept)');
    const out: Keyframe[] = [];
    first.elements = apply(0);
    if (frames.length > 1) first.tween = m.linear ? { type: 'classic', ease: 'linear', curve: [0.42, 0, 0.58, 1], spins: 0, path: null, orient: false } : null;
    for (const f of frames) {
      if (f <= 0) continue;
      out.push({ frame: first.frame + f, elements: apply(f), transform: { ...first.transform }, tween: m.linear && f !== frames[frames.length - 1] ? { type: 'classic', ease: 'linear', curve: [0.42, 0, 0.58, 1], spins: 0, path: null, orient: false } : null });
    }
    return out;
  };

  const timeline = (tn: XNode, where: string): Timeline => {
    const layersX = kids(kid(tn, 'layers'), 'DOMLayer');
    const made: Layer[] = [];
    let frameCount = 1;
    layersX.forEach((lx, li) => {
      const t = lx.a.layerType ?? 'normal';
      const type: LayerType = t === 'folder' ? 'folder' : t === 'mask' ? 'mask' : t === 'guide' ? 'guide' : t === 'camera' ? 'camera' : 'normal';
      const layer = createLayer(lx.a.name ?? `Layer ${li + 1}`, type);
      if (lx.a.color) layer.color = colour(lx.a.color);
      layer.visible = lx.a.visible !== 'false';
      layer.locked = lx.a.locked === 'true';
      layer.outline = lx.a.outline === 'true';
      if (t === 'folder' && lx.a.open === 'false') layer.collapsed = true;
      const stable = new Map<string, string>();
      const ids = (k: string) => {
        let v = stable.get(k);
        if (!v) stable.set(k, (v = uid('e')));
        return v;
      };
      const kfs: Keyframe[] = [];
      for (const fx of kids(kid(lx, 'frames'), 'DOMFrame')) {
        const index = num(fx.a.index);
        const dur = Math.max(1, num(fx.a.duration, 1));
        frameCount = Math.max(frameCount, index + dur);
        const kf: Keyframe = { frame: index, elements: elements(kid(fx, 'elements')?.c ?? [], ids), transform: { x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 }, tween: null };
        const tt = fx.a.tweenType;
        if (tt === 'motion' || tt === 'shape') {
          // Animate blends linear with a quadratic ease by |acceleration|/100
          // (negative starts fast and slows down). The blend is exactly a cubic
          // Bezier with control points at thirds.
          const acc = Math.max(-100, Math.min(100, num(fx.a.acceleration))) / 100;
          const s = Math.abs(acc);
          const tw: Tween = {
            type: tt === 'shape' ? 'shape' : 'classic',
            ease: !acc ? 'linear' : acc === -1 ? 'easeOut' : acc === 1 ? 'easeIn' : 'custom',
            curve: acc < 0 ? [1 / 3, (1 + s) / 3, 2 / 3, (2 + s) / 3] : acc > 0 ? [1 / 3, (1 - s) / 3, 2 / 3, (2 - s) / 3] : [0.42, 0, 0.58, 1],
            spins: 0,
            path: null,
            orient: fx.a.motionTweenOrientToPath === 'true',
          };
          const times = num(fx.a.motionTweenRotateTimes, 1);
          if (fx.a.motionTweenRotate === 'clockwise' || fx.a.motionTweenRotate === 'cw') tw.spins = times;
          else if (fx.a.motionTweenRotate === 'counter-clockwise' || fx.a.motionTweenRotate === 'ccw') tw.spins = -times;
          if (kid(fx, 'tweens')?.c.some((c) => c.name === 'CustomEase')) notes.add('custom ease curves (approximated)');
          kf.tween = tw;
        }
        if (fx.a.name) kf.label = fx.a.name;
        if (fx.a.soundName) {
          const snd = byName.get(fx.a.soundName);
          if (snd?.kind === 'sound') kf.sound = { assetId: snd.id, sync: (['event', 'start', 'stop', 'stream'].includes(fx.a.soundSync ?? '') ? fx.a.soundSync : 'event') as 'event', loops: Math.max(1, num(fx.a.soundLoop, 1)) };
        }
        const as = at(fx, 'Actionscript/script') ?? at(fx, 'ActionScript/script');
        if (as?.t.trim()) {
          const r = fromActionScript(as.t);
          kf.script = r.script;
          if (!r.whole) notes.add('ActionScript beyond stop/play/goto/trace (kept in the frame scripts as comments)');
        }
        kfs.push(kf);
        const ac = tt === 'motion object' ? at(fx, 'motionObjectXML/AnimationCore') : undefined;
        if (ac) kfs.push(...motionKeys(kf, motionCurves(ac, dur)));
      }
      if (!kfs.length || kfs[0].frame !== 0) kfs.unshift({ frame: 0, elements: [], transform: { x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 }, tween: null });
      layer.keyframes = kfs;
      made.push(layer);
    });
    // Parents (folders, masks) by index, in Animate's top-first order.
    layersX.forEach((lx, li) => {
      const p = lx.a.parentLayerIndex;
      if (p === undefined) return;
      const parent = made[num(p, -1)];
      if (!parent) return;
      if (parent.type === 'folder') made[li].folderId = parent.id;
      else if (parent.type === 'mask') made[li].maskId = parent.id;
      else if (parent.type === 'guide' && lx.a.layerType === 'guided') made[li].guideId = parent.id;
    });
    // A masked or guided layer inside a folder: Animate lists the mask or guide as parent; folder membership comes from it.
    for (const l of made) if ((l.maskId || l.guideId) && !l.folderId) l.folderId = made.find((m) => m.id === (l.maskId ?? l.guideId))?.folderId ?? null;
    if (!made.length) made.push(createLayer('Layer 1'));
    void where;
    // CelLoop keeps layers bottom first.
    return { frameCount, layers: made.reverse() };
  };

  for (const { item, node } of symNodes) item.timeline = timeline(kid(kid(node, 'timeline'), 'DOMTimeline') ?? { name: 'DOMTimeline', a: {}, c: [], t: '' }, item.name);
  // Buttons need their four frames.
  for (const { item } of symNodes) if (item.type === 'button') item.timeline.frameCount = Math.max(4, item.timeline.frameCount);

  const scenes = kids(kid(dom, 'timelines'), 'DOMTimeline').map((tn, i) => ({ id: uid('scene'), name: tn.a.name ?? `Scene ${i + 1}`, timeline: timeline(tn, tn.a.name ?? '') }));
  if (!scenes.length) throw new Error('the document has no scenes');

  const doc: Doc = {
    version: 2,
    name: (fallbackName || 'Imported').replace(/\.(fla|xfl)$/i, ''),
    width: Math.round(num(dom.a.width, 550)),
    height: Math.round(num(dom.a.height, 400)),
    fps: num(dom.a.frameRate, 24),
    background: colour(dom.a.backgroundColor ?? '#FFFFFF'),
    scenes,
    library,
    swatches: [...DEFAULT_SWATCHES],
  };
  return { doc, notes: [...notes] };
}
