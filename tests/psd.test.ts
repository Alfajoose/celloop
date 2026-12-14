import { describe, expect, it } from 'vitest';
import { engineData, psdBlend, psdEffects, psdTextElement, readPSD, unpackBits } from '../src/psd';
import { elementMatrix } from '../src/evaluate';

/** Bytes for Photoshop tagged blocks and action descriptors. */
class W {
  b: number[] = [];
  u8 = (v: number) => (this.b.push(v & 255), this);
  u16 = (v: number) => this.u8(v >> 8).u8(v);
  u32 = (v: number) => this.u16(v >>> 16).u16(v);
  str = (s: string) => ([...s].forEach((c) => this.u8(c.charCodeAt(0))), this);
  f64 = (v: number) => {
    const d = new DataView(new ArrayBuffer(8));
    d.setFloat64(0, v);
    for (let i = 0; i < 8; i++) this.u8(d.getUint8(i));
    return this;
  };
  ustr = (s: string) => ([...s].reduce((w, c) => w.u16(c.charCodeAt(0)), this.u32(s.length)), this);
  id = (s: string) => (s.length === 4 ? this.u32(0).str(s) : this.u32(s.length).str(s));
  bytes = (x: number[] | Uint8Array) => (x.forEach((v) => this.u8(v)), this);
}
type DV = number | string | boolean | { unit: string; value: number } | { enumType: string; value: string } | { cls: string; items: Record<string, DV> } | DV[] | Uint8Array;
function desc(w: W, cls: string, items: Record<string, DV>): W {
  w.ustr('').id(cls).u32(Object.keys(items).length);
  for (const [k, v] of Object.entries(items)) {
    w.id(k);
    val(w, v);
  }
  return w;
}
function val(w: W, v: DV): void {
  if (typeof v === 'number') w.str('doub').f64(v);
  else if (typeof v === 'string') w.str('TEXT').ustr(v);
  else if (typeof v === 'boolean') w.str('bool').u8(v ? 1 : 0);
  else if (v instanceof Uint8Array) w.str('tdta').u32(v.length).bytes(v);
  else if (Array.isArray(v)) {
    w.str('VlLs').u32(v.length);
    v.forEach((x) => val(w, x));
  } else if ('unit' in v) w.str('UntF').str(v.unit).f64(v.value);
  else if ('enumType' in v) w.str('enum').id(v.enumType).id(v.value);
  else (w.str('Objc'), desc(w, v.cls, v.items));
}
const block = (key: string, body: number[]) => new W().str('8BIM').str(key).u32(body.length).bytes(body).bytes(body.length % 2 ? [0] : []).b;
const rgbc = (r: number, g: number, b: number): DV => ({ cls: 'RGBC', items: { 'Rd  ': r, 'Grn ': g, 'Bl  ': b } });
const pct = (v: number) => ({ unit: '#Prc', value: v });
const px = (v: number) => ({ unit: '#Pxl', value: v });
const ang = (v: number) => ({ unit: '#Ang', value: v });
const utf16 = (s: string) => {
  const out = [0xfe, 0xff];
  for (const c of s) out.push(c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255);
  return out.map((b) => (b === 0x28 || b === 0x29 || b === 0x5c ? `\\${String.fromCharCode(b)}` : String.fromCharCode(b))).join('');
};
const latin = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));


/** A tiny PSD writer (raw channels) for the tests. */
function writePSD(W: number, H: number, layers: { name: string; left: number; top: number; w: number; h: number; rgba: number[]; hidden?: boolean; opacity?: number; blend?: string; extra?: number[] }[]): Uint8Array {
  const out: number[] = [];
  const u8 = (v: number) => out.push(v & 255);
  const u16 = (v: number) => (u8(v >> 8), u8(v));
  const u32 = (v: number) => (u16(v >>> 16), u16(v));
  const str = (s: string) => [...s].forEach((c) => u8(c.charCodeAt(0)));
  str('8BPS');
  u16(1);
  for (let i = 0; i < 6; i++) u8(0);
  u16(4);
  u32(H);
  u32(W);
  u16(8);
  u16(3);
  u32(0);
  u32(0);
  const lm: number[] = [];
  const at = out.length;
  // Build the layer info into `out` after a length placeholder.
  u32(0);
  u32(0);
  u16(layers.length);
  for (const l of layers) {
    u32(l.top);
    u32(l.left);
    u32(l.top + l.h);
    u32(l.left + l.w);
    u16(4);
    for (const id of [-1, 0, 1, 2]) (u16(id & 0xffff), u32(2 + l.w * l.h));
    str('8BIM');
    str(l.blend ?? 'norm');
    u8(l.opacity ?? 255);
    u8(0);
    u8(l.hidden ? 2 : 0);
    u8(0);
    const name = l.name;
    const padded = Math.ceil((name.length + 1) / 4) * 4;
    u32(8 + padded + (l.extra?.length ?? 0));
    u32(0);
    u32(0);
    u8(name.length);
    str(name);
    for (let i = name.length + 1; i < padded; i++) u8(0);
    for (const b of l.extra ?? []) u8(b);
  }
  for (const l of layers)
    for (const c of [3, 0, 1, 2]) {
      u16(0);
      for (let p = 0; p < l.w * l.h; p++) u8(l.rgba[p * 4 + c]);
    }
  const liLen = out.length - at - 8;
  const v = new DataView(new ArrayBuffer(8));
  v.setUint32(0, liLen + 4);
  v.setUint32(4, liLen);
  for (let i = 0; i < 8; i++) out[at + i] = v.getUint8(i);
  void lm;
  // Flattened image: raw, white.
  u16(0);
  for (let c = 0; c < 4; c++) for (let p = 0; p < W * H; p++) u8(255);
  return new Uint8Array(out);
}

describe('PSD import', () => {
  it('reads layers with position, name, visibility and opacity', () => {
    const red = Array.from({ length: 4 }, () => [255, 0, 0, 255]).flat();
    const psd = readPSD(
      writePSD(8, 6, [
        { name: 'Back', left: 0, top: 0, w: 2, h: 2, rgba: red },
        { name: 'Ghost', left: 3, top: 2, w: 2, h: 2, rgba: red, hidden: true, opacity: 128 },
      ]),
    );
    expect(psd.width).toBe(8);
    expect(psd.height).toBe(6);
    expect(psd.layers.map((l) => [l.name, l.left, l.top, l.width, l.hidden])).toEqual([
      ['Back', 0, 0, 2, false],
      ['Ghost', 3, 2, 2, true],
    ]);
    expect(Array.from(psd.layers[0].rgba.slice(0, 4))).toEqual([255, 0, 0, 255]);
    expect(psd.layers[1].rgba[3]).toBe(128);
    expect(psd.composite?.length).toBe(8 * 6 * 4);
  });
  it('decodes PackBits runs', () => {
    const src = new Uint8Array([2, 1, 2, 3, 0xfe, 9]);
    const out = new Uint8Array(6);
    unpackBits(src, 0, 6, out, 0);
    expect(Array.from(out)).toEqual([1, 2, 3, 9, 9, 9]);
  });
  it('reads type layers as editable text', () => {
    const ed = latin(`<<
  /EngineDict << /Editor << /Text (${utf16('Hi (there)\rline two\r')}) >>
    /ParagraphRun << /RunArray [ << /ParagraphSheet << /Properties << /Justification 2 >> >> >> ] >>
    /StyleRun << /RunArray [ << /StyleSheet << /StyleSheetData << /Font 1 /FontSize 24.0 /AutoLeading false /Leading 36.0 /Tracking 50 /FillColor << /Type 1 /Values [ 1.0 1.0 0.5 0.0 ] >> >> >> >> ] >> >>
  /ResourceDict << /FontSet [ << /Name (${utf16('AdobeInvisFont')}) >> << /Name (${utf16('Arial-BoldMT')}) >> ] >>
>>`);
    const ty = new W().u16(1).f64(2).f64(0).f64(0).f64(2).f64(100).f64(50).u16(50).u32(16);
    desc(ty, 'TxLr', { 'Txt ': 'Hi (there)\rline two', EngineData: ed });
    const psd = readPSD(writePSD(200, 100, [{ name: 'Title', left: 90, top: 30, w: 1, h: 1, rgba: [0, 0, 0, 0], extra: block('TySh', ty.b) }]));
    const t = psd.layers[0].text;
    expect(t).toMatchObject({ text: 'Hi (there)\nline two', font: 'Arial-BoldMT', size: 24, color: [255, 128, 0, 255], align: 'center', tracking: 50 });
    expect(t?.lineHeight).toBeCloseTo(1.5);
    const el = psdTextElement(t as NonNullable<typeof t>, 'e1');
    expect(el).toMatchObject({ kind: 'text', font: 'Arial', bold: true, size: 24, color: '#ff8000', align: 'center', x: 0, tracking: 1.2 });
    // First baseline at the type layer's origin, scaled 2x.
    const m = elementMatrix(el.tf);
    expect(m[0]).toBeCloseTo(2);
    expect(m[4] + m[0] * el.x).toBeCloseTo(100);
    expect(m[5] + m[3] * (el.y + 0.8 * el.size)).toBeCloseTo(50);
  });

  it('parses EngineData', () => {
    expect(engineData(latin('<< /A 1.5 /B [ 1 2 /x ] /C true /D << /E (abc) >> >>'))).toEqual({ A: 1.5, B: [1, 2, 'x'], C: true, D: { E: 'abc' } });
  });

  it('reads layer styles as filters and a tint', () => {
    const fx = new W().u32(0).u32(16);
    desc(fx, 'null', {
      'Scl ': pct(100),
      DrSh: { cls: 'DrSh', items: { enab: true, 'Clr ': rgbc(0, 0, 255), Opct: pct(50), uglg: false, lagl: ang(120), Dstn: px(6), blur: px(8) } },
      OrGl: { cls: 'OrGl', items: { enab: true, 'Clr ': rgbc(255, 255, 0), Opct: pct(80), blur: px(10) } },
      ebbl: { cls: 'ebbl', items: { enab: true, bvlS: { enumType: 'BESl', value: 'OtrB' }, bvlD: { enumType: 'BESs', value: 'In  ' }, srgR: pct(200), blur: px(6), uglg: true, hglC: rgbc(255, 255, 255), hglO: pct(75), sdwC: rgbc(0, 0, 0), sdwO: pct(60) } },
      SoFi: { cls: 'SoFi', items: { enab: true, 'Clr ': rgbc(0, 255, 0), Opct: pct(40) } },
      IrSh: { cls: 'IrSh', items: { enab: true } },
      FrFX: { cls: 'FrFX', items: { enab: false, 'Sz  ': px(3) } },
    });
    const psd = readPSD(writePSD(8, 8, [{ name: 'Styled', left: 0, top: 0, w: 1, h: 1, rgba: [255, 0, 0, 255], blend: 'mul ', extra: block('lfx2', fx.b) }]));
    const l = psd.layers[0];
    expect(psdBlend(l.blend)).toEqual({ blend: 'multiply' });
    expect(psdBlend('pass')).toEqual({});
    expect(psdBlend('vLit')).toEqual({ unsupported: 'vLit' });
    const r = psdEffects(l.effects as NonNullable<typeof l.effects>);
    expect(r.filters[0]).toEqual({ kind: 'shadow', on: true, angle: 60, distance: 6, blur: 4, color: '#0000ff', alpha: 0.5 });
    expect(r.filters[1]).toMatchObject({ kind: 'glow', blur: 5, color: '#ffff00', alpha: 0.8 });
    // The global light (120 degrees when the file sets none) is lit from the top left.
    expect(r.filters[2]).toMatchObject({ kind: 'bevel', type: 'outer', angle: 60, strength: 2, highlight: '#ffffff', shadow: '#000000', shadowAlpha: 0.6 });
    expect(r.tint).toEqual({ color: '#00ff00', amount: 0.4 });
    expect(r.notes).toEqual(['layer style: inner shadow']);
  });

  it('reads groups', () => {
    const sec = (t: number) => block('lsct', new W().u32(t).b);
    const dot = [0, 0, 0, 255];
    const psd = readPSD(
      writePSD(8, 8, [
        { name: '</Layer group>', left: 0, top: 0, w: 0, h: 0, rgba: [], extra: sec(3) },
        { name: 'inside', left: 0, top: 0, w: 1, h: 1, rgba: dot },
        { name: '</Layer group>', left: 0, top: 0, w: 0, h: 0, rgba: [], extra: sec(3) },
        { name: 'deeper', left: 0, top: 0, w: 1, h: 1, rgba: dot },
        { name: 'Inner', left: 0, top: 0, w: 0, h: 0, rgba: [], extra: sec(2) },
        { name: 'Outer', left: 0, top: 0, w: 0, h: 0, rgba: [], extra: sec(1), hidden: true },
        { name: 'top', left: 0, top: 0, w: 1, h: 1, rgba: dot },
      ]),
    );
    expect(psd.layers.map((l) => [l.name, l.group])).toEqual([
      ['inside', 0],
      ['deeper', 1],
      ['top', null],
    ]);
    expect(psd.groups).toEqual([
      { name: 'Outer', hidden: true, open: true, parent: null },
      { name: 'Inner', hidden: false, open: false, parent: 0 },
    ]);
  });

  it('rejects other files', () => {
    expect(() => readPSD(new Uint8Array([1, 2, 3, 4, 5, 6]))).toThrow();
  });
});
