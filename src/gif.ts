// Animated GIF encoder (GIF89a): per-frame palettes, transparency, LZW.

export interface GifFrame {
  data: Uint8ClampedArray;
  delay: number; // milliseconds
}

class Bytes {
  private buf = new Uint8Array(1 << 16);
  length = 0;
  byte(b: number): void {
    if (this.length >= this.buf.length) {
      const n = new Uint8Array(this.buf.length * 2);
      n.set(this.buf);
      this.buf = n;
    }
    this.buf[this.length++] = b;
  }
  word(w: number): void {
    this.byte(w & 0xff);
    this.byte((w >> 8) & 0xff);
  }
  bytes(a: ArrayLike<number>): void {
    for (let i = 0; i < a.length; i++) this.byte(a[i]);
  }
  out(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/** Popularity quantiser on 5-bit channels; index 255 is reserved for transparency. */
function quantise(data: Uint8ClampedArray, transparent: boolean): { palette: number[]; indices: Uint8Array } {
  const counts = new Uint32Array(32768);
  for (let i = 0; i < data.length; i += 4) {
    if (transparent && data[i + 3] < 128) continue;
    counts[((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3)]++;
  }
  const used: number[] = [];
  for (let c = 0; c < 32768; c++) if (counts[c]) used.push(c);
  used.sort((a, b) => counts[b] - counts[a]);
  const max = transparent ? 255 : 256;
  const chosen = used.slice(0, max);
  const palette: number[] = [];
  for (const c of chosen) palette.push(((c >> 10) & 31) * 8 + 4, ((c >> 5) & 31) * 8 + 4, (c & 31) * 8 + 4);
  while (palette.length < 256 * 3) palette.push(0);
  const map = new Int16Array(32768).fill(-1);
  chosen.forEach((c, i) => (map[c] = i));
  const indices = new Uint8Array(data.length / 4);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    if (transparent && data[i + 3] < 128) {
      indices[p] = 255;
      continue;
    }
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    let idx = map[key];
    if (idx < 0) {
      // Nearest chosen colour.
      let best = 1e9;
      idx = 0;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      for (let k = 0; k < chosen.length; k++) {
        const dr = palette[k * 3] - r;
        const dg = palette[k * 3 + 1] - g;
        const db = palette[k * 3 + 2] - b;
        const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
        if (d < best) {
          best = d;
          idx = k;
        }
      }
      map[key] = idx;
    }
    indices[p] = idx;
  }
  return { palette, indices };
}

function lzw(out: Bytes, indices: Uint8Array): void {
  const minCode = 8;
  out.byte(minCode);
  const clear = 1 << minCode;
  const eoi = clear + 1;
  let codeSize = minCode + 1;
  let next = eoi + 1;
  const dict = new Map<number, number>();
  let cur = 0;
  let bits = 0;
  const block: number[] = [];
  const emit = (code: number) => {
    cur |= code << bits;
    bits += codeSize;
    while (bits >= 8) {
      block.push(cur & 0xff);
      cur >>>= 8;
      bits -= 8;
      if (block.length === 255) {
        out.byte(255);
        out.bytes(block);
        block.length = 0;
      }
    }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      dict.clear();
      codeSize = minCode + 1;
      next = eoi + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) block.push(cur & 0xff);
  if (block.length) {
    out.byte(block.length);
    out.bytes(block);
  }
  out.byte(0);
}

export function encodeGif(width: number, height: number, frames: GifFrame[], opts: { transparent?: boolean; loop?: boolean } = {}): Uint8Array {
  const out = new Bytes();
  out.bytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // GIF89a
  out.word(width);
  out.word(height);
  out.byte(0x70); // no global colour table, 8-bit colour resolution
  out.byte(0);
  out.byte(0);
  if (opts.loop !== false) {
    out.bytes([0x21, 0xff, 0x0b]);
    out.bytes([...'NETSCAPE2.0'].map((c) => c.charCodeAt(0)));
    out.bytes([3, 1, 0, 0, 0]);
  }
  for (const f of frames) {
    const { palette, indices } = quantise(f.data, !!opts.transparent);
    // Graphic control extension
    out.bytes([0x21, 0xf9, 4]);
    out.byte(opts.transparent ? 0x09 : 0x04); // dispose: restore to background when transparent
    out.word(Math.max(2, Math.round(f.delay / 10)));
    out.byte(opts.transparent ? 255 : 0);
    out.byte(0);
    // Image descriptor with a local colour table of 256 entries
    out.byte(0x2c);
    out.word(0);
    out.word(0);
    out.word(width);
    out.word(height);
    out.byte(0x87);
    out.bytes(palette);
    lzw(out, indices);
  }
  out.byte(0x3b);
  return out.out();
}
