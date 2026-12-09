// Photoshop (.psd) reader: 8-bit RGB and greyscale documents, raw or
// RLE-compressed. Gives each pixel layer (position, name, visibility, opacity
// baked into its alpha) and the flattened image for files saved without layers.

export interface PsdLayer {
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  hidden: boolean;
  /** RGBA, opacity already applied. */
  rgba: Uint8ClampedArray;
}

export interface Psd {
  width: number;
  height: number;
  /** Bottom first, like Photoshop's file order. */
  layers: PsdLayer[];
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
  r.skipBlock(); // image resources
  const lmLen = r.u32();
  const lmEnd = r.o + lmLen;
  const layers: PsdLayer[] = [];
  if (lmLen > 0) {
    const liLen = r.u32();
    const liEnd = r.o + liLen;
    if (liLen > 0) {
      const count = Math.abs(r.i16());
      const recs: { name: string; top: number; left: number; w: number; h: number; ch: { id: number; len: number }[]; opacity: number; hidden: boolean; divider: boolean }[] = [];
      for (let i = 0; i < count; i++) {
        const top = r.i32();
        const left = r.i32();
        const bottom = r.i32();
        const right = r.i32();
        const nch = r.u16();
        const ch: { id: number; len: number }[] = [];
        for (let c = 0; c < nch; c++) ch.push({ id: r.i16(), len: r.u32() });
        r.o += 4; // '8BIM'
        r.o += 4; // blend mode key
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
        let divider = false;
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
          } else if (key === 'lsct') divider = r.u32() > 0;
          r.o = at + len + (len % 2);
        }
        r.o = exEnd;
        recs.push({ name, top, left, w: right - left, h: bottom - top, ch, opacity, hidden: (flags & 2) !== 0, divider });
      }
      // Channel image data, in the same order.
      for (const rec of recs) {
        const plane: Record<number, Uint8Array> = {};
        for (const c of rec.ch) {
          const at = r.o;
          if (c.len >= 2 && rec.w > 0 && rec.h > 0 && c.id >= -1) {
            const comp = r.u16();
            plane[c.id] = channel(bytes, r.o, rec.w, rec.h, comp);
          }
          r.o = at + c.len;
        }
        if (rec.divider || rec.w <= 0 || rec.h <= 0) continue;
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
        layers.push({ name: rec.name || `Layer ${layers.length + 1}`, left: rec.left, top: rec.top, width: rec.w, height: rec.h, hidden: rec.hidden, rgba });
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
  return { width, height, layers, composite };
}
