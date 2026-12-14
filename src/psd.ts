// Photoshop (.psd) reader: 8-bit RGB and greyscale documents, raw or
// RLE-compressed. Gives each pixel layer (position, name, visibility, opacity
// baked into its alpha, blend mode, group), the text of type layers, layer
// styles, and the flattened image for files saved without layers.

import { setMatrix } from './evaluate';
import type { BlendMode, Filter } from './effects';
import { etf, type TextEl } from './model';
import { fontStyle } from './pdf';

export interface PsdText {
  text: string;
  /** PostScript name of the first run's font, e.g. "Arial-BoldMT". */
  font: string;
  size: number;
  /** 0..255 */
  color: [number, number, number, number];
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  /** Line height as a multiple of the size. */
  lineHeight: number;
  /** Letter spacing, 1/1000 em. */
  tracking: number;
  /** Text space -> document: point text has its origin on the first baseline. */
  transform: [number, number, number, number, number, number];
  /** Paragraph text: the box (left, top, right, bottom) in text space. */
  box?: [number, number, number, number];
  /** More than one style inside the text. */
  mixed: boolean;
}

export interface PsdColor {
  r: number;
  g: number;
  b: number;
}

/** Layer styles CelLoop can show (as filters and colour effects). */
export interface PsdEffects {
  shadow?: { color: PsdColor; opacity: number; angle: number; distance: number; size: number };
  glow?: { color: PsdColor; opacity: number; size: number };
  bevel?: { style: 'inner' | 'outer' | 'full'; angle: number; depth: number; size: number; up: boolean; highlight: PsdColor; highlightOpacity: number; shadow: PsdColor; shadowOpacity: number };
  overlay?: { color: PsdColor; opacity: number };
  stroke?: { color: PsdColor; opacity: number; size: number };
  /** Styles there is no equivalent for (names as in Photoshop). */
  other: string[];
}

export interface PsdLayer {
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  hidden: boolean;
  /** RGBA, opacity already applied. */
  rgba: Uint8ClampedArray;
  /** Photoshop blend mode key ('norm', 'mul ', ...). */
  blend: string;
  /** Index into Psd.groups of the group holding this layer. */
  group: number | null;
  text?: PsdText;
  effects?: PsdEffects;
}

export interface PsdGroup {
  name: string;
  hidden: boolean;
  open: boolean;
  parent: number | null;
}

export interface Psd {
  width: number;
  height: number;
  /** Bottom first, like Photoshop's file order. */
  layers: PsdLayer[];
  groups: PsdGroup[];
  /** The flattened image (RGBA). */
  composite: Uint8ClampedArray | null;
}

class Reader {
  o = 0;
  readonly v: DataView;
  constructor(readonly b: Uint8Array) {
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  u8 = () => this.b[this.o++];
  u16 = () => ((this.o += 2), this.v.getUint16(this.o - 2));
  i16 = () => ((this.o += 2), this.v.getInt16(this.o - 2));
  u32 = () => ((this.o += 4), this.v.getUint32(this.o - 4));
  i32 = () => ((this.o += 4), this.v.getInt32(this.o - 4));
  /** Skip a block that starts with its u32 length. */
  skipBlock = () => {
    const n = this.u32();
    this.o += n;
  };
  str = (n: number) => String.fromCharCode(...this.b.subarray(this.o, (this.o += n)));
  f64 = () => ((this.o += 8), this.v.getFloat64(this.o - 8));
  ustr = () => {
    const n = this.u32();
    let s = '';
    for (let k = 0; k < n; k++) s += String.fromCharCode(this.u16());
    return s.replace(/\u0000+$/, '');
  };
  /** A descriptor key or class: length-prefixed, or four characters when the length is 0. */
  id = () => {
    const n = this.u32();
    return this.str(n || 4);
  };
}

// ---------------------------------------------------------------------------
// Action descriptors (type layer and layer style data)

export type DValue = number | string | boolean | DValue[] | Descriptor | Uint8Array | { unit: string; value: number } | { type: string; value: string };
export interface Descriptor {
  _class: string;
  [key: string]: DValue;
}

function descriptor(r: Reader, depth = 0): Descriptor {
  if (depth > 32) throw new Error('descriptor nesting too deep');
  r.ustr();
  const d: Descriptor = { _class: r.id() };
  const n = r.u32();
  for (let i = 0; i < n; i++) {
    const key = r.id();
    d[key] = dvalue(r, r.str(4), depth);
  }
  return d;
}

function dvalue(r: Reader, t: string, depth: number): DValue {
  switch (t) {
    case 'Objc':
    case 'GlbO':
      return descriptor(r, depth + 1);
    case 'VlLs': {
      const n = r.u32();
      const out: DValue[] = [];
      for (let i = 0; i < n; i++) out.push(dvalue(r, r.str(4), depth + 1));
      return out;
    }
    case 'doub':
      return r.f64();
    case 'UntF': {
      const unit = r.str(4);
      return { unit, value: r.f64() };
    }
    case 'UnFl': {
      const unit = r.str(4);
      const n = r.u32();
      const vals: DValue[] = [];
      for (let i = 0; i < n; i++) vals.push({ unit, value: r.f64() });
      return vals;
    }
    case 'TEXT':
      return r.ustr();
    case 'enum': {
      const type = r.id();
      return { type, value: r.id() };
    }
    case 'long':
      return r.i32();
    case 'comp':
      return (r.i32() * 2 ** 32) + r.u32();
    case 'bool':
      return r.u8() !== 0;
    case 'type':
    case 'GlbC':
      r.ustr();
      return r.id();
    case 'alis':
    case 'tdta':
    case 'Pth ': {
      const n = r.u32();
      return r.b.slice(r.o, (r.o += n));
    }
    case 'obj ': {
      const n = r.u32();
      const out: DValue[] = [];
      for (let i = 0; i < n; i++) {
        const k = r.str(4);
        if (k === 'prop') (r.ustr(), r.id(), out.push(r.id()));
        else if (k === 'Clss') (r.ustr(), out.push(r.id()));
        else if (k === 'Enmr') (r.ustr(), r.id(), r.id(), out.push(r.id()));
        else if (k === 'rele') (r.ustr(), r.id(), out.push(r.u32()));
        else if (k === 'Idnt' || k === 'indx') out.push(r.u32());
        else if (k === 'name') (r.ustr(), r.id(), out.push(r.ustr()));
        else throw new Error(`unknown reference ${k}`);
      }
      return out;
    }
    default:
      throw new Error(`unknown descriptor value ${t}`);
  }
}

// ---------------------------------------------------------------------------
// EngineData: the text engine's PostScript-like dictionary

type EValue = number | boolean | string | EValue[] | { [k: string]: EValue };

/** Parse EngineData bytes. Strings are UTF-16 (with a byte order mark) or Latin-1. */
export function engineData(b: Uint8Array): EValue {
  let i = 0;
  const ws = () => {
    while (i < b.length && (b[i] <= 32 || b[i] === 0)) i++;
  };
  const value = (depth: number): EValue => {
    if (depth > 64) throw new Error('EngineData nesting too deep');
    ws();
    const c = b[i];
    if (c === 0x3c && b[i + 1] === 0x3c) {
      i += 2;
      const o: { [k: string]: EValue } = {};
      for (;;) {
        ws();
        if (i >= b.length) return o;
        if (b[i] === 0x3e && b[i + 1] === 0x3e) {
          i += 2;
          return o;
        }
        if (b[i] !== 0x2f) {
          i++;
          continue;
        }
        i++;
        let k = '';
        while (i < b.length && b[i] > 32 && !'/<>[]()'.includes(String.fromCharCode(b[i]))) k += String.fromCharCode(b[i++]);
        o[k] = value(depth + 1);
      }
    }
    if (c === 0x5b) {
      i++;
      const a: EValue[] = [];
      for (;;) {
        ws();
        if (i >= b.length) return a;
        if (b[i] === 0x5d) {
          i++;
          return a;
        }
        a.push(value(depth + 1));
      }
    }
    if (c === 0x28) {
      i++;
      const bytes: number[] = [];
      while (i < b.length && b[i] !== 0x29) {
        if (b[i] === 0x5c) {
          i++;
          const e = b[i];
          bytes.push(e === 0x6e ? 10 : e === 0x72 ? 13 : e === 0x74 ? 9 : e);
          i++;
        } else bytes.push(b[i++]);
      }
      i++;
      if (bytes[0] === 0xfe && bytes[1] === 0xff) {
        let s = '';
        for (let k = 2; k + 1 < bytes.length; k += 2) s += String.fromCharCode((bytes[k] << 8) | bytes[k + 1]);
        return s;
      }
      return String.fromCharCode(...bytes);
    }
    if (c === 0x2f) {
      i++;
      let k = '';
      while (i < b.length && b[i] > 32 && !'/<>[]()'.includes(String.fromCharCode(b[i]))) k += String.fromCharCode(b[i++]);
      return k;
    }
    let t = '';
    while (i < b.length && b[i] > 32 && !'/<>[]()'.includes(String.fromCharCode(b[i]))) t += String.fromCharCode(b[i++]);
    if (t === 'true') return true;
    if (t === 'false') return false;
    const n = Number(t);
    if (!t) i++;
    return Number.isFinite(n) ? n : t;
  };
  return value(0);
}

const eget = (v: EValue | undefined, ...path: (string | number)[]): EValue | undefined =>
  path.reduce<EValue | undefined>((o, k) => (o && typeof o === 'object' ? (o as Record<string, EValue>)[k as string] : undefined), v);

/** The text of a type layer ('TySh' block). */
function typeLayer(r: Reader, end: number): PsdText | undefined {
  r.u16();
  const transform = [r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64()] as PsdText['transform'];
  r.u16();
  r.u32();
  const d = descriptor(r);
  void end;
  const raw = typeof d['Txt '] === 'string' ? (d['Txt '] as string) : '';
  const ed = d.EngineData instanceof Uint8Array ? engineData(d.EngineData) : undefined;
  const root = eget(ed, 'EngineDict') ?? ed;
  const runs = eget(root, 'StyleRun', 'RunArray');
  const styles = Array.isArray(runs) ? runs.map((x) => eget(x, 'StyleSheet', 'StyleSheetData') ?? {}) : [];
  const st = (styles[0] ?? {}) as Record<string, EValue>;
  const fonts = eget(ed, 'ResourceDict', 'FontSet') ?? eget(ed, 'DocumentResources', 'FontSet');
  const fontIdx = typeof st.Font === 'number' ? st.Font : 0;
  const font = String(eget(fonts, fontIdx, 'Name') ?? 'ArialMT');
  const size = typeof st.FontSize === 'number' ? st.FontSize : 12;
  const vals = eget(st.FillColor, 'Values');
  const c = Array.isArray(vals) && vals.length >= 4 ? vals.map((v) => Math.round(Math.max(0, Math.min(1, Number(v))) * 255)) : [255, 0, 0, 0];
  const para = eget(root, 'ParagraphRun', 'RunArray', 0, 'ParagraphSheet', 'Properties');
  const just = Number(eget(para, 'Justification') ?? 0);
  const auto = st.AutoLeading !== false;
  const leading = typeof st.Leading === 'number' && !auto ? st.Leading / size : 1.2;
  const shape = eget(root, 'Rendered', 'Shapes', 'Children', 0, 'Cookie', 'Photoshop');
  const box = eget(shape, 'BoxBounds');
  const text = (String(eget(root, 'Editor', 'Text') ?? raw) || raw).replace(/\r\n?|\u0003/g, '\n').replace(/\n$/, '');
  const key = (o: unknown) => JSON.stringify(['Font', 'FontSize', 'FillColor', 'FauxBold', 'FauxItalic'].map((k) => (o as Record<string, unknown>)?.[k]));
  return {
    text,
    font,
    size,
    color: [c[1], c[2], c[3], c[0]],
    bold: st.FauxBold === true,
    italic: st.FauxItalic === true,
    align: just === 2 ? 'center' : just === 1 ? 'right' : 'left',
    lineHeight: Math.max(0.5, leading),
    tracking: typeof st.Tracking === 'number' ? st.Tracking : 0,
    transform,
    box: Number(eget(shape, 'ShapeType')) === 1 && Array.isArray(box) && box.length === 4 ? (box.map(Number) as [number, number, number, number]) : undefined,
    mixed: new Set(styles.map(key)).size > 1,
  };
}

const num = (v: DValue | undefined, d = 0): number => (typeof v === 'number' ? v : v && typeof v === 'object' && 'value' in v && typeof v.value === 'number' ? v.value : d);
const color = (v: DValue | undefined): PsdColor => {
  const o = (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) ? v : {}) as Record<string, DValue>;
  return { r: Math.round(num(o['Rd  '])), g: Math.round(num(o['Grn '])), b: Math.round(num(o['Bl  '])) };
};

const EFFECT_NAMES: Record<string, string> = { IrSh: 'inner shadow', IrGl: 'inner glow', GrFl: 'gradient overlay', patternFill: 'pattern overlay', ChFX: 'satin', innerShadowMulti: 'inner shadow', innerGlowMulti: 'inner glow', gradientFillMulti: 'gradient overlay' };

/** Layer styles from an 'lfx2' or 'lmfx' block. */
function layerStyles(d: Descriptor, global: number): PsdEffects {
  const fx: PsdEffects = { other: [] };
  const on = (o: DValue | undefined): o is Descriptor => !!o && typeof o === 'object' && !Array.isArray(o) && !(o instanceof Uint8Array) && '_class' in o && (o as Descriptor).enab !== false;
  // Newer files keep lists (several shadows, strokes...): the first enabled one is used.
  const first = (key: string, multi: string): Descriptor | undefined => {
    const list = d[multi];
    if (Array.isArray(list)) return list.find(on) as Descriptor | undefined;
    return on(d[key]) ? (d[key] as Descriptor) : undefined;
  };
  const angle = (o: Descriptor) => (o.uglg === true ? global : num(o.lagl, global));
  const sh = first('DrSh', 'dropShadowMulti');
  if (sh) fx.shadow = { color: color(sh['Clr ']), opacity: num(sh.Opct, 75) / 100, angle: angle(sh), distance: num(sh.Dstn, 5), size: num(sh.blur, 5) };
  const gl = first('OrGl', 'outerGlowMulti');
  if (gl) fx.glow = { color: color(gl['Clr ']), opacity: num(gl.Opct, 75) / 100, size: num(gl.blur, 5) };
  const bv = first('ebbl', 'bevelEmbossMulti');
  if (bv) {
    const style = (bv.bvlS as { value?: string } | undefined)?.value ?? 'InrB';
    fx.bevel = {
      style: style === 'OtrB' ? 'outer' : style === 'Embs' || style === 'PlEb' ? 'full' : 'inner',
      angle: angle(bv),
      depth: num(bv.srgR, 100) / 100,
      size: num(bv.blur, 5),
      up: (bv.bvlD as { value?: string } | undefined)?.value !== 'Out ',
      highlight: color(bv.hglC),
      highlightOpacity: num(bv.hglO, 75) / 100,
      shadow: color(bv.sdwC),
      shadowOpacity: num(bv.sdwO, 75) / 100,
    };
    if (style === 'strokeEmboss') fx.other.push('stroke emboss');
  }
  const so = first('SoFi', 'solidFillMulti');
  if (so) fx.overlay = { color: color(so['Clr ']), opacity: num(so.Opct, 100) / 100 };
  const fr = first('FrFX', 'frameFXMulti');
  if (fr) fx.stroke = { color: color(fr['Clr ']), opacity: num(fr.Opct, 100) / 100, size: num(fr['Sz  '], 3) };
  for (const [k, name] of Object.entries(EFFECT_NAMES)) {
    const v = d[k];
    if ((Array.isArray(v) ? v.some(on) : on(v)) && !fx.other.includes(name)) fx.other.push(name);
  }
  return fx;
}

/** PackBits (RLE) decoding of `n` bytes. */
export function unpackBits(src: Uint8Array, at: number, n: number, out: Uint8Array, outAt: number): number {
  let i = at;
  let o = outAt;
  const end = outAt + n;
  while (o < end && i < src.length) {
    const h = src[i++];
    if (h < 128) {
      const len = h + 1;
      out.set(src.subarray(i, i + len), o);
      i += len;
      o += len;
    } else if (h > 128) {
      const len = 257 - h;
      out.fill(src[i++], o, o + len);
      o += len;
    }
  }
  return i;
}

/** One channel's pixels (w × h bytes): `compression` 0 raw, 1 RLE with row byte counts first. */
function channel(b: Uint8Array, at: number, w: number, h: number, compression: number): Uint8Array {
  const out = new Uint8Array(w * h);
  if (compression === 0) out.set(b.subarray(at, at + w * h));
  else if (compression === 1) {
    let p = at + h * 2;
    for (let y = 0; y < h; y++) {
      const n = (b[at + y * 2] << 8) | b[at + y * 2 + 1];
      unpackBits(b, p, w, out, y * w);
      p += n;
    }
  } else throw new Error('ZIP-compressed layers are not supported (save with Maximize Compatibility off, or flatten)');
  return out;
}

export function readPSD(bytes: Uint8Array): Psd {
  const r = new Reader(bytes);
  if (r.str(4) !== '8BPS') throw new Error('Not a Photoshop file');
  const version = r.u16();
  if (version !== 1) throw new Error('Large Document (.psb) files are not supported');
  r.o += 6;
  const channels = r.u16();
  const height = r.u32();
  const width = r.u32();
  const depth = r.u16();
  const mode = r.u16();
  if (depth !== 8) throw new Error(`${depth}-bit images are not supported: convert to 8 bits per channel`);
  if (mode !== 3 && mode !== 1) throw new Error('Only RGB and greyscale documents are supported: convert to RGB');
  const grey = mode === 1;
  r.skipBlock(); // colour mode data
  // Image resources: only the global light angle (for layer styles) is used.
  let globalAngle = 120;
  {
    const len = r.u32();
    const end = r.o + len;
    while (r.o + 12 <= end) {
      if (r.str(4) !== '8BIM') break;
      const id = r.u16();
      const nl = r.u8();
      r.o += nl + ((nl + 1) % 2);
      const size = r.u32();
      const at = r.o;
      if (id === 1037 && size >= 4) globalAngle = r.i32();
      r.o = at + size + (size % 2);
    }
    r.o = end;
  }
  const lmLen = r.u32();
  const lmEnd = r.o + lmLen;
  const layers: PsdLayer[] = [];
  const groups: PsdGroup[] = [];
  if (lmLen > 0) {
    const liLen = r.u32();
    const liEnd = r.o + liLen;
    if (liLen > 0) {
      const count = Math.abs(r.i16());
      const recs: { name: string; top: number; left: number; w: number; h: number; ch: { id: number; len: number }[]; opacity: number; hidden: boolean; section: number; blend: string; text?: PsdText; effects?: PsdEffects }[] = [];
      for (let i = 0; i < count; i++) {
        const top = r.i32();
        const left = r.i32();
        const bottom = r.i32();
        const right = r.i32();
        const nch = r.u16();
        const ch: { id: number; len: number }[] = [];
        for (let c = 0; c < nch; c++) ch.push({ id: r.i16(), len: r.u32() });
        r.o += 4; // '8BIM'
        const blend = r.str(4);
        const opacity = r.u8();
        r.o += 1; // clipping
        const flags = r.u8();
        r.o += 1;
        const extra = r.u32();
        const exEnd = r.o + extra;
        r.skipBlock(); // layer mask
        r.skipBlock(); // blending ranges
        const nlen = r.u8();
        let name = r.str(nlen);
        r.o += (4 - ((nlen + 1) % 4)) % 4;
        let section = 0;
        let text: PsdText | undefined;
        let effects: PsdEffects | undefined;
        while (r.o + 12 <= exEnd) {
          const sig = r.str(4);
          if (sig !== '8BIM' && sig !== '8B64') break;
          const key = r.str(4);
          const len = r.u32();
          const at = r.o;
          if (key === 'luni') {
            const n = r.u32();
            let s = '';
            for (let k = 0; k < n; k++) s += String.fromCharCode(r.u16());
            name = s;
          } else if (key === 'lsct') section = r.u32();
          else
            try {
              if (key === 'TySh') text = typeLayer(r, at + len);
              else if (key === 'lfx2' || key === 'lmfx') {
                r.u32();
                r.u32();
                effects = layerStyles(descriptor(r), globalAngle);
              }
            } catch {
              // A block CelLoop cannot read: the layer keeps its pixels.
            }
          r.o = at + len + (len % 2);
        }
        r.o = exEnd;
        recs.push({ name, top, left, w: right - left, h: bottom - top, ch, opacity, hidden: (flags & 2) !== 0, section, blend, text, effects });
      }
      // Groups: in file order (bottom first) a group's end marker comes before its layers, its header after them.
      const stack: number[] = [];
      const parentOf: (number | null)[] = [];
      for (const rec of recs) {
        if (rec.section === 3) {
          groups.push({ name: '', hidden: false, open: true, parent: null });
          stack.push(groups.length - 1);
          parentOf.push(null);
        } else if (rec.section === 1 || rec.section === 2) {
          const g = stack.pop();
          if (g !== undefined) Object.assign(groups[g], { name: rec.name || `Group ${g + 1}`, hidden: rec.hidden, open: rec.section === 1, parent: stack.length ? stack[stack.length - 1] : null });
          parentOf.push(null);
        } else parentOf.push(stack.length ? stack[stack.length - 1] : null);
      }
      // Channel image data, in the same order.
      for (const [ri, rec] of recs.entries()) {
        const plane: Record<number, Uint8Array> = {};
        for (const c of rec.ch) {
          const at = r.o;
          if (c.len >= 2 && rec.w > 0 && rec.h > 0 && c.id >= -1) {
            const comp = r.u16();
            plane[c.id] = channel(bytes, r.o, rec.w, rec.h, comp);
          }
          r.o = at + c.len;
        }
        if (rec.section || ((rec.w <= 0 || rec.h <= 0) && !rec.text)) continue;
        const n = rec.w * rec.h;
        const rgba = new Uint8ClampedArray(n * 4);
        const R = plane[0];
        const G = grey ? plane[0] : plane[1];
        const B = grey ? plane[0] : plane[2];
        const A = plane[-1];
        const k = rec.opacity / 255;
        for (let p = 0; p < n; p++) {
          rgba[p * 4] = R?.[p] ?? 0;
          rgba[p * 4 + 1] = G?.[p] ?? 0;
          rgba[p * 4 + 2] = B?.[p] ?? 0;
          rgba[p * 4 + 3] = (A ? A[p] : 255) * k;
        }
        const layer: PsdLayer = { name: rec.name || `Layer ${layers.length + 1}`, left: rec.left, top: rec.top, width: rec.w, height: rec.h, hidden: rec.hidden, rgba, blend: rec.blend, group: parentOf[ri] };
        if (rec.text?.text) layer.text = rec.text;
        if (rec.effects && (rec.effects.shadow || rec.effects.glow || rec.effects.bevel || rec.effects.overlay || rec.effects.stroke || rec.effects.other.length)) layer.effects = rec.effects;
        layers.push(layer);
      }
    }
    r.o = Math.max(r.o, liEnd);
  }
  r.o = lmEnd;
  // Flattened image.
  let composite: Uint8ClampedArray | null = null;
  if (r.o + 2 <= bytes.length) {
    const comp = r.u16();
    const n = width * height;
    const planes: Uint8Array[] = [];
    if (comp === 0) for (let c = 0; c < channels; c++) planes.push(bytes.subarray(r.o + c * n, r.o + (c + 1) * n));
    else if (comp === 1) {
      const counts = r.o;
      let p = r.o + channels * height * 2;
      for (let c = 0; c < channels; c++) {
        const out = new Uint8Array(n);
        for (let y = 0; y < height; y++) {
          const row = c * height + y;
          const len = (bytes[counts + row * 2] << 8) | bytes[counts + row * 2 + 1];
          unpackBits(bytes, p, width, out, y * width);
          p += len;
        }
        planes.push(out);
      }
    }
    if (planes.length) {
      composite = new Uint8ClampedArray(n * 4);
      const alpha = grey ? planes[1] : planes[3];
      for (let p = 0; p < n; p++) {
        composite[p * 4] = planes[0][p];
        composite[p * 4 + 1] = (grey ? planes[0] : planes[1])[p];
        composite[p * 4 + 2] = (grey ? planes[0] : planes[2])[p];
        composite[p * 4 + 3] = alpha ? alpha[p] : 255;
      }
    }
  }
  return { width, height, layers, groups, composite };
}

// ---------------------------------------------------------------------------
// To CelLoop

const hex = (c: PsdColor, a = 1) =>
  '#' +
  [c.r, c.g, c.b, ...(a < 0.999 ? [Math.round(Math.max(0, Math.min(1, a)) * 255)] : [])]
    .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
    .join('');

/** A type layer as a CelLoop text element (editable). */
export function psdTextElement(t: PsdText, id: string): TextEl {
  const st = fontStyle(t.font);
  const [l, top, r] = t.box ?? [0, 0, 0, 0];
  // Point text has its origin on the first baseline (left end, middle or right end).
  const x = t.box ? (t.align === 'center' ? (l + r) / 2 : t.align === 'right' ? r : l) : 0;
  const y = t.box ? top : -0.8 * t.size;
  const el: TextEl = {
    id,
    kind: 'text',
    x,
    y,
    text: t.text,
    font: st.family,
    size: t.size,
    color: hex({ r: t.color[0], g: t.color[1], b: t.color[2] }, t.color[3] / 255),
    bold: t.bold || st.bold,
    italic: t.italic || st.italic,
    align: t.align,
    lineHeight: Math.round(t.lineHeight * 1000) / 1000,
    object: true,
  };
  if (t.tracking) el.tracking = Math.round(((t.tracking * t.size) / 1000) * 100) / 100;
  const tf = etf();
  setMatrix(tf, t.transform);
  el.tf = tf;
  return el;
}

/** Layer styles as filters and a colour effect, plus the styles left out. */
export function psdEffects(fx: PsdEffects): { filters: Filter[]; tint?: { color: string; amount: number }; notes: string[] } {
  const filters: Filter[] = [];
  const notes = fx.other.map((n) => `layer style: ${n}`);
  // Photoshop's angle is where the light comes from (counter-clockwise, y up).
  if (fx.shadow) filters.push({ kind: 'shadow', on: true, angle: (((180 - fx.shadow.angle) % 360) + 360) % 360, distance: fx.shadow.distance, blur: fx.shadow.size / 2, color: hex(fx.shadow.color), alpha: fx.shadow.opacity });
  if (fx.glow) filters.push({ kind: 'glow', on: true, blur: fx.glow.size / 2, color: hex(fx.glow.color), alpha: fx.glow.opacity, strength: 1 });
  if (fx.stroke) {
    filters.push({ kind: 'glow', on: true, blur: Math.max(0.5, fx.stroke.size * 0.35), color: hex(fx.stroke.color), alpha: fx.stroke.opacity, strength: 5 });
    notes.push('layer style: stroke (drawn as a hard glow)');
  }
  if (fx.bevel) {
    const b = fx.bevel;
    const [hi, hiA, lo, loA] = b.up ? [b.highlight, b.highlightOpacity, b.shadow, b.shadowOpacity] : [b.shadow, b.shadowOpacity, b.highlight, b.highlightOpacity];
    filters.push({ kind: 'bevel', on: true, angle: (((180 - b.angle) % 360) + 360) % 360, distance: Math.max(1, Math.round(b.size / 3)), blur: b.size / 2, strength: Math.max(0.1, Math.min(5, b.depth)), highlight: hex(hi), highlightAlpha: hiA, shadow: hex(lo), shadowAlpha: loA, type: b.style, knockout: false });
  }
  return { filters, tint: fx.overlay ? { color: hex(fx.overlay.color), amount: fx.overlay.opacity } : undefined, notes };
}

const BLENDS: Record<string, BlendMode> = { 'mul ': 'multiply', scrn: 'screen', over: 'overlay', dark: 'darken', lite: 'lighten', diff: 'difference', smud: 'exclusion', hLit: 'hard-light', sLit: 'soft-light', 'div ': 'color-dodge', idiv: 'color-burn', lddg: 'add', 'hue ': 'hue', 'sat ': 'saturation', colr: 'color', 'lum ': 'luminosity' };

/** A layer's blend mode, when CelLoop has it (undefined for normal and pass-through). */
export function psdBlend(key: string): { blend?: BlendMode; unsupported?: string } {
  if (key === 'norm' || key === 'pass') return {};
  const b = BLENDS[key];
  return b ? { blend: b } : { unsupported: key.trim() };
}
