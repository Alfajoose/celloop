import { describe, expect, it } from 'vitest';
import { readPSD, unpackBits } from '../src/psd';

/** A tiny PSD writer (raw channels) for the tests. */
function writePSD(W: number, H: number, layers: { name: string; left: number; top: number; w: number; h: number; rgba: number[]; hidden?: boolean; opacity?: number }[]): Uint8Array {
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
    str('norm');
    u8(l.opacity ?? 255);
    u8(0);
    u8(l.hidden ? 2 : 0);
    u8(0);
    const name = l.name;
    const padded = Math.ceil((name.length + 1) / 4) * 4;
    u32(8 + padded);
    u32(0);
    u32(0);
    u8(name.length);
    str(name);
    for (let i = name.length + 1; i < padded; i++) u8(0);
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
  it('rejects other files', () => {
    expect(() => readPSD(new Uint8Array([1, 2, 3, 4, 5, 6]))).toThrow();
  });
});
