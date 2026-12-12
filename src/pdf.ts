// Illustrator (.ai) and PDF import: reads the vector artwork of the first page and turns
// it into SVG, which svgImport.ts then makes into editable CelLoop shapes.
//
// Illustrator saves a PDF copy of the artwork inside every .ai file unless "Create PDF
// Compatible File" was switched off. This reads that copy: paths, fills and strokes
// (grey, RGB, CMYK, ICC, spot colours through their tint functions), opacity, clipping,
// axial and radial gradients, nested forms, and JPEG or 8-bit RGB/grey images.
// Text is skipped (convert it to outlines in Illustrator first).

type Name = { n: string };
type Ref = { r: number };
type Dict = Map<string, Val>;
type Stream = { dict: Dict; raw: Uint8Array };
type Op = { op: string };
type Val = number | string | boolean | null | Name | Ref | Val[] | Dict | Stream | Op | Uint8Array;

const isName = (v: unknown): v is Name => !!v && typeof v === 'object' && 'n' in v;
const isRef = (v: unknown): v is Ref => !!v && typeof v === 'object' && 'r' in v;
const isDict = (v: unknown): v is Dict => v instanceof Map;
const isStream = (v: unknown): v is Stream => !!v && typeof v === 'object' && 'dict' in v && 'raw' in v;
const isOp = (v: unknown): v is Op => !!v && typeof v === 'object' && 'op' in v;

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));

/** Tokenises and parses PDF objects (and content streams) from bytes. */
class Lexer {
  constructor(
    private b: Uint8Array,
    public i = 0,
  ) {}

  private skip(): void {
    const b = this.b;
    for (;;) {
      while (this.i < b.length && WS.has(b[this.i])) this.i++;
      if (b[this.i] === 37) {
        while (this.i < b.length && b[this.i] !== 10 && b[this.i] !== 13) this.i++;
      } else return;
    }
  }

  private word(): string {
    const b = this.b;
    const s = this.i;
    while (this.i < b.length && !WS.has(b[this.i]) && !DELIM.has(b[this.i])) this.i++;
    let out = '';
    for (let k = s; k < this.i; k++) out += String.fromCharCode(b[k]);
    return out;
  }

  /** The next value, or undefined at the end. `>>`, `]` come back as operators. */
  next(): Val | undefined {
    this.skip();
    const b = this.b;
    if (this.i >= b.length) return undefined;
    const c = b[this.i];
    if (c === 47) {
      this.i++;
      return { n: this.word().replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (c === 40) return this.literal();
    if (c === 60) {
      if (b[this.i + 1] === 60) {
        this.i += 2;
        return this.dict();
      }
      this.i++;
      let hex = '';
      while (this.i < b.length && b[this.i] !== 62) hex += String.fromCharCode(b[this.i++]);
      this.i++;
      hex = hex.replace(/\s+/g, '');
      if (hex.length % 2) hex += '0';
      const out = new Uint8Array(hex.length / 2);
      for (let k = 0; k < out.length; k++) out[k] = parseInt(hex.substr(k * 2, 2), 16);
      return out;
    }
    if (c === 62 && b[this.i + 1] === 62) {
      this.i += 2;
      return { op: '>>' };
    }
    if (c === 91) {
      this.i++;
      const arr: Val[] = [];
      for (;;) {
        const v = this.value();
        if (v === undefined || (isOp(v) && v.op === ']')) break;
        arr.push(v);
      }
      return arr;
    }
    if (c === 93) {
      this.i++;
      return { op: ']' };
    }
    if (c === 123 || c === 125) {
      this.i++;
      return { op: String.fromCharCode(c) };
    }
    const w = this.word();
    if (!w) {
      this.i++;
      return this.next();
    }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return parseFloat(w);
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    return { op: w };
  }

  private literal(): Uint8Array {
    const b = this.b;
    this.i++;
    const out: number[] = [];
    let depth = 1;
    while (this.i < b.length) {
      const c = b[this.i++];
      if (c === 92) {
        const e = b[this.i++];
        const map: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };
        if (e in map) out.push(map[e]);
        else if (e >= 48 && e <= 55) {
          let v = e - 48;
          for (let k = 0; k < 2 && b[this.i] >= 48 && b[this.i] <= 55; k++) v = v * 8 + b[this.i++] - 48;
          out.push(v & 255);
        } else if (e === 13) {
          if (b[this.i] === 10) this.i++;
        } else if (e !== 10) out.push(e);
        continue;
      }
      if (c === 40) depth++;
      if (c === 41 && --depth === 0) break;
      out.push(c);
    }
    return Uint8Array.from(out);
  }

  private dict(): Dict {
    const d: Dict = new Map();
    for (;;) {
      const k = this.next();
      if (k === undefined || (isOp(k) && k.op === '>>')) break;
      if (!isName(k)) continue;
      const v = this.value();
      if (v !== undefined) d.set(k.n, v);
    }
    return d;
  }

  /** A value, joining `n g R` into a reference. */
  value(): Val | undefined {
    const v = this.next();
    if (typeof v !== 'number' || !Number.isInteger(v)) return v;
    const save = this.i;
    const g = this.next();
    if (typeof g === 'number' && Number.isInteger(g)) {
      const r = this.next();
      if (isOp(r) && r.op === 'R') return { r: v };
    }
    this.i = save;
    return v;
  }

  /** Skip inline image data after `ID`, up to `EI`. */
  skipInlineImage(): void {
    const b = this.b;
    this.i++;
    while (this.i < b.length - 2) {
      if (b[this.i] === 69 && b[this.i + 1] === 73 && WS.has(b[this.i - 1]) && (this.i + 2 >= b.length || WS.has(b[this.i + 2]))) {
        this.i += 2;
        return;
      }
      this.i++;
    }
  }
}

const latin1 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
};

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const run = async (fmt: 'deflate' | 'deflate-raw', d: Uint8Array) => {
    const ds = new DecompressionStream(fmt);
    const w = ds.writable.getWriter();
    void w.write(d as BufferSource).catch(() => {});
    void w.close().catch(() => {});
    const chunks: Uint8Array[] = [];
    const r = ds.readable.getReader();
    try {
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        chunks.push(value);
      }
    } catch (e) {
      // Trailing bytes after the end of the data: keep what was decoded.
      if (!chunks.length) throw e;
    }
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  };
  try {
    return await run('deflate', data);
  } catch {
    return run('deflate-raw', data.subarray(2));
  }
}

function ascii85(d: Uint8Array): Uint8Array {
  const s = latin1(d).replace(/\s+/g, '').replace(/^<~/, '').replace(/~>.*$/, '');
  const out: number[] = [];
  let tuple: number[] = [];
  for (const ch of s) {
    if (ch === 'z' && !tuple.length) {
      out.push(0, 0, 0, 0);
      continue;
    }
    tuple.push(ch.charCodeAt(0) - 33);
    if (tuple.length === 5) {
      const v = tuple.reduce((a, c) => a * 85 + c, 0);
      out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
      tuple = [];
    }
  }
  if (tuple.length) {
    const n = tuple.length;
    while (tuple.length < 5) tuple.push(84);
    const v = tuple.reduce((a, c) => a * 85 + c, 0);
    out.push(...[(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].slice(0, n - 1));
  }
  return Uint8Array.from(out);
}

/** A parsed PDF: its objects by number. */
class Pdf {
  objs = new Map<number, Val>();
  private decoded = new Map<Stream, Uint8Array>();

  constructor(b: Uint8Array) {
    const text = latin1(b);
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const lx = new Lexer(b, m.index + m[0].length);
      const v = lx.value();
      if (v === undefined) continue;
      let val: Val = v;
      const after = text.indexOf('stream', lx.i);
      if (isDict(v) && after >= 0 && /^\s*$/.test(text.slice(lx.i, after))) {
        let s = after + 6;
        if (text[s] === '\r') s++;
        if (text[s] === '\n') s++;
        const len = v.get('Length');
        let e = typeof len === 'number' && /^\s*endstream/.test(text.slice(s + len, s + len + 24)) ? s + len : -1;
        if (e < 0) {
          e = text.indexOf('endstream', s);
          while (e > s && (text[e - 1] === '\n' || text[e - 1] === '\r')) e--;
        }
        if (e < 0) continue;
        val = { dict: v, raw: b.subarray(s, e) };
        re.lastIndex = e;
      } else re.lastIndex = lx.i;
      this.objs.set(Number(m[1]), val);
    }
  }

  get(v: Val | undefined, depth = 0): Val | undefined {
    if (isRef(v) && depth < 32) return this.get(this.objs.get(v.r), depth + 1);
    return v;
  }

  dict(v: Val | undefined): Dict | undefined {
    const d = this.get(v);
    if (isDict(d)) return d;
    if (isStream(d)) return d.dict;
    return undefined;
  }

  num(v: Val | undefined, def = 0): number {
    const d = this.get(v);
    return typeof d === 'number' ? d : def;
  }

  arr(v: Val | undefined): Val[] {
    const d = this.get(v);
    return Array.isArray(d) ? d : [];
  }

  async data(s: Stream): Promise<Uint8Array> {
    const hit = this.decoded.get(s);
    if (hit) return hit;
    let d = s.raw;
    const f = this.get(s.dict.get('Filter'));
    const filters = (Array.isArray(f) ? f : f ? [f] : []).map((x) => (isName(this.get(x)) ? (this.get(x) as Name).n : ''));
    for (const name of filters) {
      if (name === 'FlateDecode' || name === 'Fl') d = await inflate(d);
      else if (name === 'ASCII85Decode' || name === 'A85') d = ascii85(d);
      else if (name === 'ASCIIHexDecode' || name === 'AHx') {
        const h = latin1(d).replace(/[^0-9a-fA-F]/g, '');
        d = Uint8Array.from({ length: Math.floor(h.length / 2) }, (_, k) => parseInt(h.substr(k * 2, 2), 16));
      } else if (name === 'DCTDecode' || name === 'DCT') break;
      else throw new Error(`unsupported stream filter ${name}`);
    }
    this.decoded.set(s, d);
    return d;
  }

  /** Objects packed in object streams (PDF 1.5+). */
  async unpackObjectStreams(): Promise<void> {
    for (const v of [...this.objs.values()]) {
      if (!isStream(v) || !isName(v.dict.get('Type')) || (v.dict.get('Type') as Name).n !== 'ObjStm') continue;
      let d: Uint8Array;
      try {
        d = await this.data(v);
      } catch {
        continue;
      }
      const n = this.num(v.dict.get('N'));
      const first = this.num(v.dict.get('First'));
      const head = new Lexer(d);
      const pairs: [number, number][] = [];
      for (let k = 0; k < n; k++) pairs.push([head.next() as number, head.next() as number]);
      for (const [num, off] of pairs) {
        if (this.objs.has(num)) continue;
        const val = new Lexer(d, first + off).value();
        if (val !== undefined) this.objs.set(num, val);
      }
    }
  }

  /** The first page, following the page tree from the catalog. */
  firstPage(): Dict | undefined {
    let catalog: Dict | undefined;
    for (const v of this.objs.values()) {
      const d = isDict(v) ? v : isStream(v) ? v.dict : undefined;
      const t = d?.get('Type');
      if (d && isName(t) && t.n === 'Catalog') catalog = d;
    }
    let node = catalog ? this.dict(catalog.get('Pages')) : undefined;
    for (let depth = 0; node && depth < 32; depth++) {
      const t = node.get('Type');
      if (isName(t) && t.n === 'Page') return node;
      node = this.dict(this.arr(node.get('Kids'))[0]);
    }
    for (const v of this.objs.values()) {
      const t = isDict(v) ? v.get('Type') : undefined;
      if (isDict(v) && isName(t) && t.n === 'Page') return v;
    }
    return undefined;
  }

  /** A page attribute, inherited from the page tree. */
  inherited(page: Dict, key: string): Val | undefined {
    for (let d: Dict | undefined = page, k = 0; d && k < 32; d = this.dict(d.get('Parent')), k++) if (d.has(key)) return d.get(key);
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// PostScript calculator functions (type 4), used by spot colours

type PSProg = (string | number | PSProg)[];

function postscript(src: string): PSProg | null {
  const toks = src.match(/[{}]|[^\s{}]+/g) ?? [];
  let i = 0;
  const block = (): PSProg => {
    const out: PSProg = [];
    while (i < toks.length) {
      const t = toks[i++];
      if (t === '{') out.push(block());
      else if (t === '}') return out;
      else out.push(/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t) ? parseFloat(t) : t);
    }
    return out;
  };
  while (i < toks.length && toks[i] !== '{') i++;
  if (i >= toks.length) return null;
  i++;
  return block();
}

function execPS(prog: PSProg, st: (number | boolean)[]): void {
  const num = () => Number(st.pop());
  for (const t of prog) {
    if (typeof t === 'number' || Array.isArray(t)) {
      st.push(t as unknown as number);
      continue;
    }
    switch (t) {
      case 'add': {
        const b = num();
        st.push(num() + b);
        break;
      }
      case 'sub': {
        const b = num();
        st.push(num() - b);
        break;
      }
      case 'mul':
        st.push(num() * num());
        break;
      case 'div': {
        const b = num();
        st.push(num() / (b || 1e-9));
        break;
      }
      case 'idiv': {
        const b = num();
        st.push(Math.trunc(num() / (b || 1)));
        break;
      }
      case 'mod': {
        const b = num();
        st.push(num() % (b || 1));
        break;
      }
      case 'neg':
        st.push(-num());
        break;
      case 'abs':
        st.push(Math.abs(num()));
        break;
      case 'ceiling':
        st.push(Math.ceil(num()));
        break;
      case 'floor':
        st.push(Math.floor(num()));
        break;
      case 'round':
        st.push(Math.round(num()));
        break;
      case 'truncate':
      case 'cvi':
        st.push(Math.trunc(num()));
        break;
      case 'cvr':
        break;
      case 'sqrt':
        st.push(Math.sqrt(num()));
        break;
      case 'exp': {
        const e = num();
        st.push(num() ** e);
        break;
      }
      case 'ln':
        st.push(Math.log(num()));
        break;
      case 'log':
        st.push(Math.log10(num()));
        break;
      case 'sin':
        st.push(Math.sin((num() * Math.PI) / 180));
        break;
      case 'cos':
        st.push(Math.cos((num() * Math.PI) / 180));
        break;
      case 'atan': {
        const b = num();
        st.push(((Math.atan2(num(), b) * 180) / Math.PI + 360) % 360);
        break;
      }
      case 'dup':
        st.push(st[st.length - 1]);
        break;
      case 'pop':
        st.pop();
        break;
      case 'exch': {
        const b = st.pop() as number;
        const a = st.pop() as number;
        st.push(b, a);
        break;
      }
      case 'copy': {
        const n = num();
        st.push(...st.slice(st.length - n));
        break;
      }
      case 'index': {
        const n = num();
        st.push(st[st.length - 1 - n]);
        break;
      }
      case 'roll': {
        const j = num(),
          n = num();
        if (n > 0) {
          const part = st.splice(st.length - n, n);
          const k = ((j % n) + n) % n;
          st.push(...part.slice(n - k), ...part.slice(0, n - k));
        }
        break;
      }
      case 'true':
        st.push(true);
        break;
      case 'false':
        st.push(false);
        break;
      case 'eq':
        st.push(st.pop() === st.pop());
        break;
      case 'ne':
        st.push(st.pop() !== st.pop());
        break;
      case 'gt': {
        const b = num();
        st.push(num() > b);
        break;
      }
      case 'ge': {
        const b = num();
        st.push(num() >= b);
        break;
      }
      case 'lt': {
        const b = num();
        st.push(num() < b);
        break;
      }
      case 'le': {
        const b = num();
        st.push(num() <= b);
        break;
      }
      case 'and': {
        const b = st.pop();
        const a = st.pop();
        st.push(typeof a === 'boolean' ? a && (b as boolean) : (a as number) & (b as number));
        break;
      }
      case 'or': {
        const b = st.pop();
        const a = st.pop();
        st.push(typeof a === 'boolean' ? a || (b as boolean) : (a as number) | (b as number));
        break;
      }
      case 'not': {
        const a = st.pop();
        st.push(typeof a === 'boolean' ? !a : ~(a as number));
        break;
      }
      case 'if': {
        const p = st.pop() as unknown as PSProg;
        if (st.pop()) execPS(p, st);
        break;
      }
      case 'ifelse': {
        const q = st.pop() as unknown as PSProg;
        const p = st.pop() as unknown as PSProg;
        execPS(st.pop() ? p : q, st);
        break;
      }
      default:
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Content streams to SVG

type M = [number, number, number, number, number, number];
const mul = (a: M, b: M): M => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];
const ap = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const f = (v: number) => (Math.round(v * 1000) / 1000).toString();

type Space = { kind: 'gray' | 'rgb' | 'cmyk' | 'pattern' | 'tint'; n: number; tint?: (t: number[]) => number[]; alt?: Space };
type Paint = { css: string } | { gradient: string };

interface GState {
  ctm: M;
  fill: Paint;
  stroke: Paint;
  fillSpace: Space;
  strokeSpace: Space;
  fa: number;
  sa: number;
  /** Opacity of the group (form) being drawn. */
  ga: number;
  lw: number;
  cap: number;
  join: number;
  miter: number;
  dash: string;
  clips: string[];
  /** Soft mask (opacity mask) in force, as an SVG mask id. */
  mask: string | null;
  text: TextState;
}

interface TextState {
  font: PFont | null;
  size: number;
  /** Character and word spacing, horizontal scale (1 = 100%), leading, rise, render mode. */
  tc: number;
  tw: number;
  th: number;
  tl: number;
  rise: number;
  mode: number;
}

const GRAY: Space = { kind: 'gray', n: 1 };
const RGB: Space = { kind: 'rgb', n: 3 };
const CMYK: Space = { kind: 'cmyk', n: 4 };

const hex2 = (v: number) =>
  Math.round(Math.max(0, Math.min(1, v)) * 255)
    .toString(16)
    .padStart(2, '0');

/** CMYK to screen RGB the way PDF viewers show it (a press profile, not 1 − C): a cubic
 *  fitted to colours rendered by Poppler, within about 1/255 on average. */
const CMYK_FIT = [
  [1.00390, -1.00647, -0.07882, -0.00633, -0.86888, -0.00290, 0.26209, 0.01398, 0.86850, -0.00208, 0.01751, 0.09143, -0.00251, -0.01626, -0.00183, 0.00268, -0.00100, -0.00014, 0.00387, 0.00430, 0.00487, -0.28185, -0.00186, 0.00241, 0.00473, 0.00050, -0.00014, -0.00022, -0.00201, -0.00828, -0.00079, 0.00301, 0.00007, 0.00194, -0.00067],
  [0.99614, -0.31214, -0.99109, -0.04095, -0.86916, -0.00226, 0.49758, 0.00411, 0.23867, -0.00337, 0.14075, 0.85282, 0.00176, 0.00955, -0.00204, 0.00134, 0.00036, -0.00014, 0.00072, -0.00308, -0.07449, -0.41271, 0.00043, 0.04964, 0.00158, 0.00234, -0.00065, 0.00523, 0.00065, -0.10104, 0.00351, -0.00234, 0.00251, 0.00022, 0.00033],
  [0.98166, -0.02684, -0.41624, -0.95860, -0.83508, 0.00875, 0.00762, 0.29670, -0.00296, 0.00893, 0.50997, 0.24374, -0.00491, 0.78899, -0.00258, -0.00452, -0.00014, -0.00208, 0.00186, -0.00201, -0.15601, 0.06827, 0.00036, -0.22869, -0.00287, -0.00452, 0.00014, 0.00079, 0.00086, -0.30253, -0.00007, 0.00284, 0.00229, 0.00344, 0.00234],
];

function cmykToRGB(c: number, m: number, y: number, k: number): [number, number, number] {
  const v = [c, m, y, k].map((x) => Math.max(0, Math.min(1, x)));
  const terms = [1, ...v];
  for (let a = 0; a < 4; a++) for (let b = a; b < 4; b++) terms.push(v[a] * v[b]);
  for (let a = 0; a < 4; a++) for (let b = a; b < 4; b++) for (let d = b; d < 4; d++) terms.push(v[a] * v[b] * v[d]);
  const ch = (row: number[]) => Math.max(0, Math.min(1, row.reduce((s, w, i) => s + w * terms[i], 0)));
  return [ch(CMYK_FIT[0]), ch(CMYK_FIT[1]), ch(CMYK_FIT[2])];
}

function toRGB(space: Space, c: number[]): [number, number, number] {
  if (space.kind === 'tint' && space.tint && space.alt) return toRGB(space.alt, space.tint(c));
  if (space.kind === 'gray' || c.length === 1) return [c[0] ?? 0, c[0] ?? 0, c[0] ?? 0];
  if (space.kind === 'cmyk' || c.length === 4) return cmykToRGB(c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 0);
  return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0];
}
const css = (space: Space, c: number[]) => {
  const [r, g, b] = toRGB(space, c);
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
};


// ---------------------------------------------------------------------------
// Text: fonts, their codes and widths

interface PFont {
  /** Bytes per character code. */
  bytes: 1 | 2;
  uni: Map<number, string>;
  /** Advance of a code in 1/1000 of the font size. */
  width: (code: number) => number;
  family: string;
  bold: boolean;
  italic: boolean;
}

/** Windows-1252 codes 128–159 (WinAnsi), the rest being Latin-1. */
const WIN = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
/** Glyph names (Adobe Glyph List) seen in Differences arrays, beyond single letters. */
const GLYPHS: Record<string, string> = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", quoteright: '’', quoteleft: '‘',
  parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', minus: '−', period: '.', slash: '/', colon: ':', semicolon: ';',
  less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_',
  grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6',
  seven: '7', eight: '8', nine: '9', endash: '–', emdash: '—', bullet: '•', ellipsis: '…', quotedblleft: '“', quotedblright: '”', quotesinglbase: '‚',
  quotedblbase: '„', copyright: '©', registered: '®', trademark: '™', degree: '°', section: '§', paragraph: '¶', dagger: '†', daggerdbl: '‡',
  fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', Euro: '€', sterling: '£', yen: '¥', cent: '¢', nbspace: ' ', exclamdown: '¡', questiondown: '¿',
  guillemotleft: '«', guillemotright: '»', multiply: '×', divide: '÷', plusminus: '±', germandbls: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', oslash: 'ø', Oslash: 'Ø',
  dotlessi: 'ı', periodcentered: '·', florin: 'ƒ', perthousand: '‰', onehalf: '½', onequarter: '¼', threequarters: '¾',
};
const ACCENTS: Record<string, string> = { acute: '́', grave: '̀', circumflex: '̂', dieresis: '̈', tilde: '̃', ring: '̊', cedilla: '̧', caron: '̌' };
function glyphChar(name: string): string | undefined {
  if (GLYPHS[name]) return GLYPHS[name];
  if (/^[A-Za-z]$/.test(name)) return name;
  let m = /^uni([0-9A-Fa-f]{4,})$/.exec(name);
  if (m) return String.fromCodePoint(...(m[1].match(/.{4}/g) ?? []).map((h) => parseInt(h, 16)));
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  m = /^([A-Za-z])(acute|grave|circumflex|dieresis|tilde|ring|cedilla|caron)$/.exec(name);
  if (m) return (m[1] + ACCENTS[m[2]]).normalize('NFC');
  m = /^(.+)\.\w+$/.exec(name); // a.sc, one.oldstyle
  return m ? glyphChar(m[1]) : undefined;
}

const utf16 = (hex: string) => {
  let s = '';
  for (let i = 0; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  return s;
};

/** Code → text from a ToUnicode CMap (bfchar and bfrange). */
function parseToUnicode(text: string, uni: Map<number, string>): void {
  for (const blk of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) uni.set(parseInt(m[1], 16), utf16(m[2]));
  for (const blk of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const m of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1], 16),
        hi = Math.min(parseInt(m[2], 16), lo + 65535);
      if (m[3].startsWith('[')) {
        const list = [...m[3].matchAll(/<([0-9A-Fa-f]*)>/g)].map((x) => utf16(x[1]));
        for (let c = lo; c <= hi && c - lo < list.length; c++) uni.set(c, list[c - lo]);
      } else {
        const hex = m[3].slice(1, -1);
        const base = parseInt(hex.slice(-4) || '0', 16);
        const pre = utf16(hex.slice(0, -4));
        for (let c = lo; c <= hi; c++) uni.set(c, pre + String.fromCharCode(base + c - lo));
      }
    }
}

const STD14: Record<string, string> = { Helvetica: 'Arial', Times: 'Times New Roman', 'Times-Roman': 'Times New Roman', Courier: 'Courier New', ZapfDingbats: 'Wingdings' };
/** Family and style from a font's PostScript name, e.g. ABCDEF+MyriadPro-BoldIt. */
export function fontStyle(baseFont: string, family?: string): { family: string; bold: boolean; italic: boolean } {
  const ps = baseFont.replace(/^[A-Z]{6}\+/, '');
  const cut = ps.search(/[-,]/);
  const fam0 = cut < 0 ? ps : ps.slice(0, cut);
  const st = cut < 0 ? '' : ps.slice(cut + 1).toLowerCase();
  const bold = /bold|black|heavy|semibold|demi|^bd$/.test(st) || /(Bold|Black|Heavy)$/.test(fam0);
  const italic = /italic|oblique|it$/.test(st);
  const fam =
    family ||
    STD14[fam0] ||
    fam0
      .replace(/(Bold|Black|Heavy)$/, '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\s*(PS)?MT$/, '')
      .trim();
  return { family: fam || 'Arial', bold, italic };
}

const pdfText = (v: Val | undefined): string | undefined => (v instanceof Uint8Array ? (v[0] === 0xfe && v[1] === 0xff ? utf16([...v.subarray(2)].map((b) => b.toString(16).padStart(2, '0')).join('')) : latin1(v)) : undefined);

async function loadFont(pdf: Pdf, d: Dict): Promise<PFont> {
  const sub = pdf.get(d.get('Subtype'));
  const type0 = isName(sub) && sub.n === 'Type0';
  const base = pdf.get(d.get('BaseFont'));
  const desc0 = type0 ? pdf.dict(pdf.arr(d.get('DescendantFonts'))[0]) : d;
  const desc = pdf.dict(desc0?.get('FontDescriptor'));
  const st = fontStyle(isName(base) ? base.n : 'Arial', pdfText(pdf.get(desc?.get('FontFamily'))));
  const weight = pdf.num(desc?.get('FontWeight'), 0);
  const flags = pdf.num(desc?.get('Flags'), 0);
  if (weight >= 600 || flags & (1 << 18)) st.bold = true;
  if (pdf.num(desc?.get('ItalicAngle'), 0) !== 0 || flags & (1 << 6)) st.italic = true;
  const uni = new Map<number, string>();
  let width: (c: number) => number;
  if (type0) {
    const dw = pdf.num(desc0?.get('DW'), 1000);
    const w = new Map<number, number>();
    const W = pdf.arr(desc0?.get('W'));
    for (let i = 0; i < W.length; ) {
      const c0 = pdf.num(W[i]);
      const nx = pdf.get(W[i + 1]);
      if (Array.isArray(nx)) {
        nx.forEach((v, k) => w.set(c0 + k, pdf.num(v)));
        i += 2;
      } else {
        const c1 = pdf.num(nx),
          v = pdf.num(W[i + 2]);
        for (let c = c0; c <= c1 && c - c0 < 65536; c++) w.set(c, v);
        i += 3;
      }
    }
    width = (c) => w.get(c) ?? dw;
  } else {
    const first = pdf.num(d.get('FirstChar'), 0);
    const ws = pdf.arr(d.get('Widths')).map((v) => pdf.num(v));
    const miss = pdf.num(desc?.get('MissingWidth'), 500);
    width = (c) => ws[c - first] ?? miss;
    // Built-in encoding first, then the Differences over it.
    for (let c = 32; c < 256; c++) uni.set(c, c >= 128 && c < 160 ? WIN[c - 128] : String.fromCharCode(c));
    const enc = pdf.get(d.get('Encoding'));
    const diffs = isDict(enc) ? pdf.arr(enc.get('Differences')) : [];
    let code = 0;
    for (const v of diffs) {
      const x = pdf.get(v);
      if (typeof x === 'number') code = x;
      else if (isName(x)) {
        const ch = glyphChar(x.n);
        if (ch !== undefined) uni.set(code, ch);
        code++;
      }
    }
  }
  const tu = pdf.get(d.get('ToUnicode'));
  if (isStream(tu))
    try {
      parseToUnicode(latin1(await pdf.data(tu)), uni);
    } catch {
      /* keep the encoding */
    }
  return { bytes: type0 ? 2 : 1, uni, width, ...st };
}

export interface PdfLayer {
  name: string;
  hidden: boolean;
  svg: string;
}

export interface PdfSvg {
  svg: string;
  notes: string[];
  /** The artwork split by Illustrator layer (optional content), bottom layer first; absent when the file has none. */
  layers?: PdfLayer[];
}

/** Read the first page of a PDF or PDF-compatible .ai file as SVG. */
export async function pdfToSVG(bytes: Uint8Array): Promise<PdfSvg> {
  const head = latin1(bytes.subarray(0, 1024));
  if (!head.includes('%PDF')) {
    if (head.includes('%!PS-Adobe')) throw new Error('this Illustrator file has no PDF-compatible copy. In Illustrator, save it again with “Create PDF Compatible File” on, or export SVG');
    throw new Error('not a PDF or Illustrator file');
  }
  const pdf = new Pdf(bytes);
  await pdf.unpackObjectStreams();
  const page = pdf.firstPage();
  if (!page) throw new Error('no page found');
  const box = pdf.arr(pdf.inherited(page, 'CropBox') ?? pdf.inherited(page, 'MediaBox')).map((v) => pdf.num(v));
  const [x0, y0, x1, y1] = box.length === 4 ? [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])] : [0, 0, 612, 792];
  const notes = new Set<string>();
  const defs: string[] = [];
  const body: string[] = [];
  let ids = 0;
  const id = (p: string) => `${p}${++ids}`;

  // PDF functions (types 0, 2, 3) for spot colours and gradients.
  const fn = async (v: Val | undefined): Promise<((t: number[]) => number[]) | null> => {
    const o = pdf.get(v);
    if (Array.isArray(o)) {
      const fs = await Promise.all(o.map((x) => fn(x)));
      if (fs.some((x) => !x)) return null;
      return (t) => fs.flatMap((g) => (g as (t: number[]) => number[])(t));
    }
    const d = pdf.dict(o);
    if (!d) return null;
    const type = pdf.num(d.get('FunctionType'));
    const dom = pdf.arr(d.get('Domain')).map((x) => pdf.num(x));
    const clampD = (t: number) => Math.max(dom[0] ?? 0, Math.min(dom[1] ?? 1, t));
    if (type === 2) {
      const c0 = pdf.arr(d.get('C0')).map((x) => pdf.num(x));
      const c1 = pdf.arr(d.get('C1')).map((x) => pdf.num(x));
      const N = pdf.num(d.get('N'), 1);
      const C0 = c0.length ? c0 : [0];
      const C1 = c1.length ? c1 : [1];
      return (t) => {
        const x = clampD(t[0]) ** N;
        return C0.map((a, i) => a + x * ((C1[i] ?? 0) - a));
      };
    }
    if (type === 3) {
      const fs = await Promise.all(pdf.arr(d.get('Functions')).map((x) => fn(x)));
      if (fs.some((x) => !x)) return null;
      const bounds = pdf.arr(d.get('Bounds')).map((x) => pdf.num(x));
      const enc = pdf.arr(d.get('Encode')).map((x) => pdf.num(x));
      return (t) => {
        const x = clampD(t[0]);
        let k = 0;
        while (k < bounds.length && x >= bounds[k]) k++;
        const lo = k === 0 ? (dom[0] ?? 0) : bounds[k - 1];
        const hi = k === bounds.length ? (dom[1] ?? 1) : bounds[k];
        const e0 = enc[k * 2] ?? 0,
          e1 = enc[k * 2 + 1] ?? 1;
        const u = hi > lo ? e0 + ((x - lo) / (hi - lo)) * (e1 - e0) : e0;
        return (fs[k] as (t: number[]) => number[])([u]);
      };
    }
    if (type === 4 && isStream(o)) {
      const prog = postscript(latin1(await pdf.data(o)));
      const range = pdf.arr(d.get('Range')).map((x) => pdf.num(x));
      if (!prog) return null;
      return (t) => {
        const st = t.map((v, i) => Math.max(dom[i * 2] ?? 0, Math.min(dom[i * 2 + 1] ?? 1, v)));
        execPS(prog, st);
        const n = range.length / 2;
        const out = st.slice(-n);
        return out.map((v, i) => Math.max(range[i * 2], Math.min(range[i * 2 + 1], Number(v))));
      };
    }
    if (type === 0 && isStream(o)) {
      const size = pdf.arr(d.get('Size')).map((x) => pdf.num(x));
      const bps = pdf.num(d.get('BitsPerSample'), 8);
      const range = pdf.arr(d.get('Range')).map((x) => pdf.num(x));
      const n = range.length / 2;
      if (size.length !== 1 || bps !== 8) return null;
      const data = await pdf.data(o);
      return (t) => {
        const x = (clampD(t[0]) - (dom[0] ?? 0)) / ((dom[1] ?? 1) - (dom[0] ?? 0) || 1);
        const i = Math.min(size[0] - 1, Math.round(x * (size[0] - 1)));
        return Array.from({ length: n }, (_, k) => range[k * 2] + (data[i * n + k] / 255) * (range[k * 2 + 1] - range[k * 2]));
      };
    }
    return null;
  };

  const spaceOf = async (v: Val | undefined, res: Dict | undefined): Promise<Space> => {
    let o = pdf.get(v);
    if (isName(o)) {
      if (o.n === 'DeviceGray' || o.n === 'G' || o.n === 'CalGray') return GRAY;
      if (o.n === 'DeviceRGB' || o.n === 'RGB' || o.n === 'CalRGB') return RGB;
      if (o.n === 'DeviceCMYK' || o.n === 'CMYK') return CMYK;
      if (o.n === 'Pattern') return { kind: 'pattern', n: 0 };
      const named = pdf.dict(res?.get('ColorSpace'))?.get(o.n);
      if (named === undefined) return RGB;
      o = pdf.get(named);
    }
    if (Array.isArray(o) && isName(pdf.get(o[0]))) {
      const kind = (pdf.get(o[0]) as Name).n;
      if (kind === 'ICCBased') {
        const n = pdf.num(pdf.dict(o[1])?.get('N'), 3);
        return n === 1 ? GRAY : n === 4 ? CMYK : RGB;
      }
      if (kind === 'CalRGB' || kind === 'Lab') return RGB;
      if (kind === 'CalGray') return GRAY;
      if (kind === 'Pattern') return { kind: 'pattern', n: 0 };
      if (kind === 'Separation' || kind === 'DeviceN') {
        const names = kind === 'Separation' ? 1 : pdf.arr(o[1]).length;
        const alt = await spaceOf(o[2], res);
        const tint = await fn(o[3]);
        if (tint) return { kind: 'tint', n: names, tint, alt };
        notes.add('some spot colours');
        return { kind: 'tint', n: names, tint: (t) => [1 - (t[0] ?? 0)], alt: GRAY };
      }
      if (kind === 'Indexed') {
        notes.add('indexed colours');
        return RGB;
      }
    }
    return RGB;
  };

  /** A shading as an SVG gradient (in page space, through matrix m). */
  const gradient = async (sh: Val | undefined, m: M): Promise<string | null> => {
    const d = pdf.dict(sh);
    if (!d) return null;
    const type = pdf.num(d.get('ShadingType'));
    if (type !== 2 && type !== 3) {
      notes.add('mesh gradients');
      return null;
    }
    const space = await spaceOf(d.get('ColorSpace'), undefined);
    const func = await fn(d.get('Function'));
    if (!func) {
      notes.add('some gradients');
      return null;
    }
    const dom = pdf.arr(d.get('Domain')).map((x) => pdf.num(x));
    const t0 = dom[0] ?? 0,
      t1 = dom[1] ?? 1;
    const stops: string[] = [];
    for (let k = 0; k <= 16; k++) {
      const t = k / 16;
      stops.push(`<stop offset="${f(t)}" stop-color="${css(space, func([t0 + (t1 - t0) * t]))}"/>`);
    }
    const c = pdf.arr(d.get('Coords')).map((x) => pdf.num(x));
    const gid = id('g');
    // Baked into page space (sheared gradients come out as the nearest unsheared one).
    if (type === 2) {
      const [a1, b1] = ap(m, c[0], c[1]),
        [a2, b2] = ap(m, c[2], c[3]);
      defs.push(`<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${f(a1)}" y1="${f(b1)}" x2="${f(a2)}" y2="${f(b2)}">${stops.join('')}</linearGradient>`);
    } else {
      const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
      const [fx, fy] = ap(m, c[0], c[1]),
        [ccx, ccy] = ap(m, c[3], c[4]);
      defs.push(`<radialGradient id="${gid}" gradientUnits="userSpaceOnUse" fx="${f(fx)}" fy="${f(fy)}" cx="${f(ccx)}" cy="${f(ccy)}" r="${f(c[5] * k)}">${stops.join('')}</radialGradient>`);
    }
    return gid;
  };

  const image = async (s: Stream, ctm: M) => {
    const d = s.dict;
    const w = pdf.num(d.get('Width')),
      h = pdf.num(d.get('Height'));
    const filt = pdf.get(d.get('Filter'));
    const last = Array.isArray(filt) ? pdf.get(filt[filt.length - 1]) : filt;
    let href: string | null = null;
    if (isName(last) && (last.n === 'DCTDecode' || last.n === 'DCT')) {
      const data = await pdf.data(s);
      href = `data:image/jpeg;base64,${btoa(latin1(data))}`;
    } else if (typeof document !== 'undefined') {
      const space = await spaceOf(d.get('ColorSpace'), undefined);
      const bpc = pdf.num(d.get('BitsPerComponent'), 8);
      const parms = pdf.dict(d.get('DecodeParms'));
      if (bpc !== 8 || (space.kind !== 'rgb' && space.kind !== 'gray' && space.kind !== 'cmyk') || pdf.num(parms?.get('Predictor'), 1) > 1) {
        notes.add('some images');
        return;
      }
      const data = await pdf.data(s);
      const n = space.n;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d') as CanvasRenderingContext2D;
      const img = x.createImageData(w, h);
      for (let p = 0; p < w * h; p++) {
        const comps = Array.from({ length: n }, (_, k) => data[p * n + k] / 255);
        const [r, g, b] = toRGB(space, comps);
        img.data.set([r * 255, g * 255, b * 255, 255], p * 4);
      }
      x.putImageData(img, 0, 0);
      href = c.toDataURL('image/png');
    }
    if (!href) return;
    // Images fill the unit square, top row first.
    const m = mul([1 / w, 0, 0, -1 / h, 0, 1], ctm);
    put(wrap(`<image width="${w}" height="${h}" preserveAspectRatio="none" transform="matrix(${m.map(f).join(' ')})" href="${href}"/>`));
  };

  const wrap = (el: string) => {
    const inner = gs.clips.reduceRight((acc, c) => `<g clip-path="url(#${c})">${acc}</g>`, el);
    return gs.mask ? `<g mask="url(#${gs.mask})">${inner}</g>` : inner;
  };
  /** Where drawing goes: the page, or a mask being built. */
  let out = body;
  /** The Illustrator layer each piece of the page belongs to. */
  const bodyLayer: number[] = [];
  const layerList: { name: string; hidden: boolean }[] = [{ name: '', hidden: false }];
  let layer = 0;
  const put = (s: string) => {
    out.push(s);
    if (out === body) bodyLayer.push(layer);
  };
  const fonts = new Map<unknown, Promise<PFont>>();
  /** Marked content: true where an Illustrator layer (optional content) is hidden. */
  const hiddenOC = new Set<number>();
  for (const v of pdf.objs.values()) {
    const d = isDict(v) ? v : undefined;
    const t = d?.get('Type');
    if (!d || !isName(t) || t.n !== 'Catalog') continue;
    const off = pdf.arr(pdf.dict(pdf.dict(d.get('OCProperties'))?.get('D'))?.get('OFF'));
    for (const r of off) if (isRef(r)) hiddenOC.add(r.r);
  }
  const paintAttr = (p: Paint) => ('css' in p ? p.css : `url(#${p.gradient})`);

  let gs: GState = {
    ctm: [1, 0, 0, 1, 0, 0],
    fill: { css: '#000000' },
    stroke: { css: '#000000' },
    fillSpace: GRAY,
    strokeSpace: GRAY,
    fa: 1,
    sa: 1,
    ga: 1,
    lw: 1,
    cap: 0,
    join: 0,
    miter: 10,
    dash: '',
    clips: [],
    mask: null,
    text: { font: null, size: 12, tc: 0, tw: 0, th: 1, tl: 0, rise: 0, mode: 0 },
  };

  /** An opacity mask (PDF soft mask) as an SVG mask: its group is drawn into the mask. */
  const softMask = async (sm: Dict, res: Dict | undefined, depth: number): Promise<string | null> => {
    const g = pdf.get(sm.get('G'));
    if (!isStream(g) || depth > 10) return null;
    const saved = gs;
    const savedOut = out;
    const content: string[] = [];
    out = content;
    gs = { ...saved, clips: [], mask: null, fill: { css: '#000000' }, stroke: { css: '#000000' }, fillSpace: GRAY, strokeSpace: GRAY, fa: 1, sa: 1, ga: 1, lw: 1, dash: '' };
    const fm = pdf.arr(g.dict.get('Matrix')).map((x) => pdf.num(x));
    if (fm.length === 6) gs.ctm = mul(fm as M, gs.ctm);
    try {
      await run(await pdf.data(g), pdf.dict(g.dict.get('Resources')) ?? res, depth + 1);
    } catch {
      notes.add('some opacity masks');
    } finally {
      gs = saved;
      out = savedOut;
    }
    const type = pdf.get(sm.get('S'));
    const alpha = isName(type) && type.n === 'Alpha';
    const mid = id('m');
    defs.push(`<mask id="${mid}" maskUnits="userSpaceOnUse" x="${f(x0)}" y="${f(y0)}" width="${f(x1 - x0)}" height="${f(y1 - y0)}"${alpha ? ' style="mask-type:alpha"' : ''}>${content.join('')}</mask>`);
    masked = true;
    return mid;
  };
  let masked = false;

  const run = async (content: Uint8Array, res: Dict | undefined, depth: number): Promise<void> => {
    const lx = new Lexer(content);
    const stack: GState[] = [];
    const args: Val[] = [];
    let d = '';
    let pendingClip: string | null = null;
    let inText = false;
    const marked: { off: boolean; layer?: number }[] = [];
    const hidden = () => marked.some((m) => m.off);
    let tm: M = [1, 0, 0, 1, 0, 0],
      tlm: M = [1, 0, 0, 1, 0, 0];
    /** Text shown so far that may run on into the next piece on the same line. */
    let pending: { key: string; str: string; m: M; size: number; endX: number; attrs: string } | null = null;
    const flushText = () => {
      if (!pending) return;
      const p = pending;
      pending = null;
      const text = p.str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      if (p.str.trim()) put(wrap(`<text transform="matrix(${mul([1, 0, 0, -1, 0, 0], p.m).map(f).join(' ')})" font-size="${f(p.size)}"${p.attrs} xml:space="preserve">${text}</text>`));
    };
    const showText = (items: Val[]) => {
      const t = gs.text;
      const font = t.font;
      if (!font) {
        notes.add('some text');
        return;
      }
      const start = tm;
      let str = '';
      for (const it of items) {
        if (typeof it === 'number') {
          tm = mul([1, 0, 0, 1, (-it / 1000) * t.size * t.th, 0], tm);
          // A wide gap stands for a space.
          if (it < -200 && str && !str.endsWith(' ')) str += ' ';
          continue;
        }
        if (!(it instanceof Uint8Array)) continue;
        for (let i = 0; i + font.bytes <= it.length; i += font.bytes) {
          const code = font.bytes === 2 ? (it[i] << 8) | it[i + 1] : it[i];
          str += font.uni.get(code) ?? (font.bytes === 1 ? String.fromCharCode(code) : '');
          const w = (font.width(code) / 1000) * t.size + t.tc + (font.bytes === 1 && code === 32 ? t.tw : 0);
          tm = mul([1, 0, 0, 1, w * t.th, 0], tm);
        }
      }
      const mode = t.mode & 3;
      if (mode === 3 || hidden()) return;
      if (t.mode >= 4) notes.add('text used as a clipping mask');
      const full = mul(mul([t.th, 0, 0, 1, 0, t.rise], start), gs.ctm);
      const k = Math.hypot(full[2], full[3]) || 1;
      const m: M = [full[0] / k, full[1] / k, full[2] / k, full[3] / k, full[4], full[5]];
      const size = t.size * k;
      const paintOf = mode === 1 ? gs.stroke : gs.fill;
      const op = (mode === 1 ? gs.sa : gs.fa) * gs.ga;
      const attrs = ` font-family="${font.family.replace(/"/g, '')}" fill="${'css' in paintOf ? paintOf.css : '#000000'}"${op < 1 ? ` fill-opacity="${f(op)}"` : ''}${font.bold ? ' font-weight="bold"' : ''}${font.italic ? ' font-style="italic"' : ''}`;
      const key = `${attrs}|${f(size)}|${m.slice(0, 4).map((v) => f(v)).join(',')}|${gs.clips.join(',')}|${gs.mask}`;
      // Where this piece starts and ends along the line of the one before.
      const end = ap(mul(mul([t.th, 0, 0, 1, 0, t.rise], tm), gs.ctm), 0, 0);
      const local = (p: M, x: number, y: number) => {
        const det = p[0] * p[3] - p[1] * p[2] || 1;
        const dx = x - p[4],
          dy = y - p[5];
        return [(p[3] * dx - p[2] * dy) / det, (-p[1] * dx + p[0] * dy) / det];
      };
      if (pending && pending.key === key) {
        const [sx, sy] = local(pending.m, m[4], m[5]);
        const gap = sx - pending.endX;
        if (Math.abs(sy) < size * 0.1 && gap > -size * 0.3 && gap < size * 1.5) {
          if (gap > size * 0.15 && !pending.str.endsWith(' ') && !str.startsWith(' ')) pending.str += ' ';
          pending.str += str;
          pending.endX = local(pending.m, end[0], end[1])[0];
          return;
        }
      }
      flushText();
      pending = { key, str, m, size, endX: local(m, end[0], end[1])[0], attrs };
    };
    const pt = (x: number, y: number) => ap(gs.ctm, x, y);
    const n = (k: number) => (typeof args[k] === 'number' ? (args[k] as number) : 0);
    const nums = () => args.filter((a): a is number => typeof a === 'number');
    const paint = (fill: boolean, stroke: boolean, evenOdd: boolean) => {
      flushText();
      if (d && !inText && !hidden()) {
        const sc = Math.sqrt(Math.abs(gs.ctm[0] * gs.ctm[3] - gs.ctm[1] * gs.ctm[2])) || 1;
        const a = [`d="${d.trim()}"`, `fill="${fill ? paintAttr(gs.fill) : 'none'}"`];
        if (fill && gs.fa * gs.ga < 1) a.push(`fill-opacity="${f(gs.fa * gs.ga)}"`);
        if (fill && evenOdd) a.push('fill-rule="evenodd"');
        if (stroke) {
          a.push(`stroke="${paintAttr(gs.stroke)}"`, `stroke-width="${f(Math.max(gs.lw, 0.1) * sc)}"`);
          if (gs.sa * gs.ga < 1) a.push(`stroke-opacity="${f(gs.sa * gs.ga)}"`);
          if (gs.cap) a.push(`stroke-linecap="${['butt', 'round', 'square'][gs.cap] ?? 'butt'}"`);
          if (gs.join) a.push(`stroke-linejoin="${['miter', 'round', 'bevel'][gs.join] ?? 'miter'}"`);
          if (gs.dash)
            a.push(
              `stroke-dasharray="${gs.dash
                .split(' ')
                .map((v) => f(Number(v) * sc))
                .join(' ')}"`,
            );
        }
        put(wrap(`<path ${a.join(' ')}/>`));
      }
      if (pendingClip !== null && d) {
        const cid = id('c');
        defs.push(`<clipPath id="${cid}" clipPathUnits="userSpaceOnUse"><path d="${d.trim()}"${pendingClip === 'evenodd' ? ' clip-rule="evenodd"' : ''}/></clipPath>`);
        gs.clips = [...gs.clips, cid];
      }
      pendingClip = null;
      d = '';
    };
    let cx = 0,
      cy = 0;
    for (;;) {
      const v = lx.value();
      if (v === undefined) break;
      if (!isOp(v)) {
        args.push(v);
        continue;
      }
      const op = v.op;
      switch (op) {
        case 'q':
          stack.push({ ...gs, clips: [...gs.clips], text: { ...gs.text } });
          break;
        case 'Q':
          if (stack.length) gs = stack.pop() as GState;
          break;
        case 'cm':
          gs.ctm = mul([n(0), n(1), n(2), n(3), n(4), n(5)], gs.ctm);
          break;
        case 'm': {
          const [x, y] = pt(n(0), n(1));
          d += `M${f(x)} ${f(y)} `;
          [cx, cy] = [n(0), n(1)];
          break;
        }
        case 'l': {
          const [x, y] = pt(n(0), n(1));
          d += `L${f(x)} ${f(y)} `;
          [cx, cy] = [n(0), n(1)];
          break;
        }
        case 'c':
        case 'v':
        case 'y': {
          const a = nums();
          const c1 = op === 'v' ? [cx, cy] : [a[0], a[1]];
          const c2 = op === 'v' ? [a[0], a[1]] : op === 'y' ? [a[2], a[3]] : [a[2], a[3]];
          const e = op === 'c' ? [a[4], a[5]] : [a[2], a[3]];
          const p1 = pt(c1[0], c1[1]),
            p2 = pt(op === 'y' ? e[0] : c2[0], op === 'y' ? e[1] : c2[1]),
            p3 = pt(e[0], e[1]);
          d += `C${f(p1[0])} ${f(p1[1])} ${f(p2[0])} ${f(p2[1])} ${f(p3[0])} ${f(p3[1])} `;
          [cx, cy] = e;
          break;
        }
        case 'h':
          d += 'Z ';
          break;
        case 're': {
          const [x, y, w, h] = [n(0), n(1), n(2), n(3)];
          const p = [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)];
          d += `M${f(p[0][0])} ${f(p[0][1])} L${f(p[1][0])} ${f(p[1][1])} L${f(p[2][0])} ${f(p[2][1])} L${f(p[3][0])} ${f(p[3][1])} Z `;
          [cx, cy] = [x, y];
          break;
        }
        case 'f':
        case 'F':
          paint(true, false, false);
          break;
        case 'f*':
          paint(true, false, true);
          break;
        case 'S':
          paint(false, true, false);
          break;
        case 's':
          d += 'Z ';
          paint(false, true, false);
          break;
        case 'B':
          paint(true, true, false);
          break;
        case 'B*':
          paint(true, true, true);
          break;
        case 'b':
          d += 'Z ';
          paint(true, true, false);
          break;
        case 'b*':
          d += 'Z ';
          paint(true, true, true);
          break;
        case 'n':
          paint(false, false, false);
          break;
        case 'W':
          pendingClip = 'nonzero';
          break;
        case 'W*':
          pendingClip = 'evenodd';
          break;
        case 'w':
          gs.lw = n(0);
          break;
        case 'J':
          gs.cap = n(0);
          break;
        case 'j':
          gs.join = n(0);
          break;
        case 'M':
          gs.miter = n(0);
          break;
        case 'd':
          gs.dash = pdf
            .arr(args[0])
            .map((x) => pdf.num(x))
            .join(' ');
          break;
        case 'g':
          gs.fillSpace = GRAY;
          gs.fill = { css: css(GRAY, [n(0)]) };
          break;
        case 'G':
          gs.strokeSpace = GRAY;
          gs.stroke = { css: css(GRAY, [n(0)]) };
          break;
        case 'rg':
          gs.fillSpace = RGB;
          gs.fill = { css: css(RGB, nums()) };
          break;
        case 'RG':
          gs.strokeSpace = RGB;
          gs.stroke = { css: css(RGB, nums()) };
          break;
        case 'k':
          gs.fillSpace = CMYK;
          gs.fill = { css: css(CMYK, nums()) };
          break;
        case 'K':
          gs.strokeSpace = CMYK;
          gs.stroke = { css: css(CMYK, nums()) };
          break;
        case 'cs':
        case 'CS': {
          const sp = await spaceOf(args[0], res);
          const init = { css: css(sp.kind === 'pattern' ? GRAY : sp, sp.kind === 'cmyk' ? [0, 0, 0, 1] : sp.kind === 'tint' ? Array(sp.n).fill(1) : [0, 0, 0]) };
          if (op === 'cs') [gs.fillSpace, gs.fill] = [sp, init];
          else [gs.strokeSpace, gs.stroke] = [sp, init];
          break;
        }
        case 'sc':
        case 'scn':
        case 'SC':
        case 'SCN': {
          const fillOp = op === 'sc' || op === 'scn';
          const sp = fillOp ? gs.fillSpace : gs.strokeSpace;
          let p: Paint | null = null;
          const last = args[args.length - 1];
          if (sp.kind === 'pattern' && isName(last)) {
            const pat = pdf.dict(pdf.dict(res?.get('Pattern'))?.get(last.n));
            if (pat && pdf.num(pat.get('PatternType')) === 2) {
              const pm = pdf.arr(pat.get('Matrix')).map((x) => pdf.num(x));
              // Pattern space maps to the default space of the page (or the form that uses it).
              const g = await gradient(pat.get('Shading'), (pm.length === 6 ? pm : [1, 0, 0, 1, 0, 0]) as M);
              if (g) p = { gradient: g };
            } else notes.add('pattern fills');
            if (!p) p = { css: '#808080' };
          } else p = { css: css(sp, nums()) };
          if (fillOp) gs.fill = p;
          else gs.stroke = p;
          break;
        }
        case 'gs': {
          const e = isName(args[0]) ? pdf.dict(pdf.dict(res?.get('ExtGState'))?.get(args[0].n)) : undefined;
          if (e) {
            if (e.has('ca')) gs.fa = pdf.num(e.get('ca'), 1);
            if (e.has('CA')) gs.sa = pdf.num(e.get('CA'), 1);
            if (e.has('LW')) gs.lw = pdf.num(e.get('LW'), 1);
            const bm = pdf.get(e.get('BM'));
            if (isName(bm) && bm.n !== 'Normal' && bm.n !== 'Compatible') notes.add('blending modes');
            const sm = pdf.get(e.get('SMask'));
            if (isName(sm) && sm.n === 'None') gs.mask = null;
            else if (isDict(sm)) gs.mask = await softMask(sm, res, depth);
          }
          break;
        }
        case 'sh': {
          const s = isName(args[0]) ? pdf.dict(res?.get('Shading'))?.get(args[0].n) : undefined;
          const g = await gradient(s, gs.ctm);
          if (g) {
            put(
              wrap(`<rect x="${f(x0)}" y="${f(y0)}" width="${f(x1 - x0)}" height="${f(y1 - y0)}" fill="url(#${g})"${gs.fa * gs.ga < 1 ? ` fill-opacity="${f(gs.fa * gs.ga)}"` : ''}/>`),
            );
          }
          break;
        }
        case 'Do': {
          const xo = isName(args[0]) ? pdf.get(pdf.dict(res?.get('XObject'))?.get(args[0].n)) : undefined;
          if (!isStream(xo)) break;
          const sub = xo.dict.get('Subtype');
          if (isName(sub) && sub.n === 'Form' && depth < 12) {
            const saved = { ...gs, clips: [...gs.clips], text: { ...gs.text } };
            // The form draws as a group with the current opacity.
            gs.ga *= gs.fa;
            gs.fa = 1;
            gs.sa = 1;
            const fm = pdf.arr(xo.dict.get('Matrix')).map((x) => pdf.num(x));
            if (fm.length === 6) gs.ctm = mul(fm as M, gs.ctm);
            const bb = pdf.arr(xo.dict.get('BBox')).map((x) => pdf.num(x));
            if (bb.length === 4) {
              const p = [pt(bb[0], bb[1]), pt(bb[2], bb[1]), pt(bb[2], bb[3]), pt(bb[0], bb[3])];
              const cid = id('c');
              defs.push(`<clipPath id="${cid}" clipPathUnits="userSpaceOnUse"><path d="M${p.map((q) => `${f(q[0])} ${f(q[1])}`).join(' L')} Z"/></clipPath>`);
              gs.clips = [...gs.clips, cid];
            }
            try {
              await run(await pdf.data(xo), pdf.dict(xo.dict.get('Resources')) ?? res, depth + 1);
            } catch {
              notes.add('some groups');
            }
            gs = saved;
          } else if (isName(sub) && sub.n === 'Image') {
            try {
              await image(xo, gs.ctm);
            } catch {
              notes.add('some images');
            }
          }
          break;
        }
        case 'BDC':
        case 'BMC': {
          let off = false;
          let ly: number | undefined;
          if (op === 'BDC' && isName(args[0]) && args[0].n === 'OC' && isName(args[1])) {
            const ref = pdf.dict(res?.get('Properties'))?.get(args[1].n);
            off = isRef(ref) && hiddenOC.has(ref.r);
            // An outermost layer on the page: kept as its own layer, hidden ones included.
            if (depth === 0 && out === body && !marked.length) {
              flushText();
              const name = pdfText(pdf.get(pdf.dict(ref)?.get('Name'))) ?? args[1].n;
              let i = layerList.findIndex((l) => l.name === name);
              if (i < 0) i = layerList.push({ name, hidden: off }) - 1;
              ly = layer;
              layer = i;
              off = false;
            }
          }
          marked.push({ off, layer: ly });
          break;
        }
        case 'EMC': {
          const m = marked.pop();
          if (m?.layer !== undefined) {
            flushText();
            layer = m.layer;
          }
          break;
        }
        case 'BT':
          inText = true;
          tm = tlm = [1, 0, 0, 1, 0, 0];
          break;
        case 'ET':
          inText = false;
          flushText();
          break;
        case 'Tf': {
          const fd = isName(args[0]) ? pdf.get(pdf.dict(res?.get('Font'))?.get(args[0].n)) : undefined;
          const key = isName(args[0]) ? (pdf.dict(res?.get('Font'))?.get(args[0].n) as unknown) : undefined;
          gs.text.size = n(1);
          if (isDict(fd)) {
            const ck = isRef(key) ? key.r : fd;
            if (!fonts.has(ck)) fonts.set(ck, loadFont(pdf, fd));
            try {
              gs.text.font = await (fonts.get(ck) as Promise<PFont>);
            } catch {
              gs.text.font = null;
            }
          }
          break;
        }
        case 'Tc':
          gs.text.tc = n(0);
          break;
        case 'Tw':
          gs.text.tw = n(0);
          break;
        case 'Tz':
          gs.text.th = n(0) / 100;
          break;
        case 'TL':
          gs.text.tl = n(0);
          break;
        case 'Ts':
          gs.text.rise = n(0);
          break;
        case 'Tr':
          gs.text.mode = n(0);
          break;
        case 'Td':
        case 'TD':
          if (op === 'TD') gs.text.tl = -n(1);
          tm = tlm = mul([1, 0, 0, 1, n(0), n(1)], tlm);
          break;
        case 'Tm':
          tm = tlm = [n(0), n(1), n(2), n(3), n(4), n(5)];
          break;
        case 'T*':
          tm = tlm = mul([1, 0, 0, 1, 0, -gs.text.tl], tlm);
          break;
        case 'Tj':
          showText([args[0]]);
          break;
        case 'TJ':
          showText(Array.isArray(args[0]) ? args[0] : []);
          break;
        case "'":
          tm = tlm = mul([1, 0, 0, 1, 0, -gs.text.tl], tlm);
          showText([args[0]]);
          break;
        case '"':
          gs.text.tw = n(0);
          gs.text.tc = n(1);
          tm = tlm = mul([1, 0, 0, 1, 0, -gs.text.tl], tlm);
          showText([args[2]]);
          break;
        case 'BI':
          break;
        case 'ID':
          lx.skipInlineImage();
          notes.add('inline images');
          break;
        default:
          break;
      }
      args.length = 0;
    }
    flushText();
  };

  const contents = pdf.get(page.get('Contents'));
  const parts = Array.isArray(contents) ? contents.map((c) => pdf.get(c)) : [contents];
  const chunks: Uint8Array[] = [];
  for (const c of parts) if (isStream(c)) chunks.push(await pdf.data(c), Uint8Array.of(10));
  const all = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  await run(all, pdf.dict(pdf.inherited(page, 'Resources')), 0);
  const w = x1 - x0,
    h = y1 - y0;
  // PDF y runs up from the bottom of the page; SVG y runs down.
  const doc = (parts: string[]) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f(w)}" height="${f(h)}" viewBox="0 0 ${f(w)} ${f(h)}"><defs>${defs.join('')}</defs><g transform="matrix(1 0 0 -1 ${f(-x0)} ${f(y1)})">${parts.join('')}</g></svg>`;
  const finish = async (svg: string) => (masked ? await rasterMasks(svg, x0, y1, notes) : svg);
  const res: PdfSvg = { svg: await finish(doc(body)), notes: [] };
  const used = layerList.map((_, i) => i).filter((i) => bodyLayer.includes(i));
  if (layerList.length > 1 && used.length)
    res.layers = await Promise.all(
      used.map(async (i) => ({ name: layerList[i].name || 'Artwork', hidden: layerList[i].hidden, svg: await finish(doc(body.filter((_, k) => bodyLayer[k] === i))) })),
    );
  res.notes = [...notes];
  return res;
}

/** CelLoop shapes have no opacity masks: draw each masked part exactly and bring it in as a picture. */
async function rasterMasks(svg: string, x0: number, y1: number, notes: Set<string>): Promise<string> {
  if (typeof document === 'undefined' || typeof DOMParser === 'undefined') {
    notes.add('opacity masks');
    return svg;
  }
  const dom = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = dom.documentElement;
  const defs = root.querySelector('defs');
  const flip = root.querySelector('svg > g');
  const W = Number(root.getAttribute('width')), H = Number(root.getAttribute('height'));
  const groups = [...root.querySelectorAll('g[mask]')].filter((g) => !g.parentElement?.closest('g[mask]'));
  const k = Math.min(3, 4096 / Math.max(W, H, 1));
  const ser = new XMLSerializer();
  for (const g of groups) {
    const one = `<svg xmlns="http://www.w3.org/2000/svg" width="${W * k}" height="${H * k}" viewBox="0 0 ${W} ${H}">${defs ? ser.serializeToString(defs) : ''}<g transform="${flip?.getAttribute('transform') ?? ''}">${ser.serializeToString(g)}</g></svg>`;
    const img = new Image();
    img.src = URL.createObjectURL(new Blob([one], { type: 'image/svg+xml' }));
    try {
      await img.decode();
    } catch {
      continue;
    }
    const c = document.createElement('canvas');
    c.width = Math.ceil(W * k);
    c.height = Math.ceil(H * k);
    const x = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    x.drawImage(img, 0, 0);
    URL.revokeObjectURL(img.src);
    // Trim to the painted pixels.
    const px = x.getImageData(0, 0, c.width, c.height).data;
    let l = c.width, t = c.height, r = -1, b = -1;
    for (let yy = 0; yy < c.height; yy++)
      for (let xx = 0; xx < c.width; xx++)
        if (px[(yy * c.width + xx) * 4 + 3]) {
          if (xx < l) l = xx;
          if (xx > r) r = xx;
          if (yy < t) t = yy;
          if (yy > b) b = yy;
        }
    if (r < 0) {
      g.remove();
      continue;
    }
    const cw = r - l + 1, ch = b - t + 1;
    const crop = document.createElement('canvas');
    crop.width = cw;
    crop.height = ch;
    (crop.getContext('2d') as CanvasRenderingContext2D).drawImage(c, l, t, cw, ch, 0, 0, cw, ch);
    const im = dom.createElementNS('http://www.w3.org/2000/svg', 'image');
    // Placed in SVG pixels, undoing the page flip of the group it sits in.
    im.setAttribute('transform', `matrix(1 0 0 -1 ${x0} ${y1})`);
    im.setAttribute('x', String(l / k));
    im.setAttribute('y', String(t / k));
    im.setAttribute('width', String(cw / k));
    im.setAttribute('height', String(ch / k));
    im.setAttribute('preserveAspectRatio', 'none');
    im.setAttribute('href', crop.toDataURL('image/png'));
    g.replaceWith(im);
  }
  // The masks are drawn into the pictures now.
  if (!root.querySelector('g[mask]')) for (const m of [...root.querySelectorAll('mask')]) m.remove();
  return ser.serializeToString(dom);
}
