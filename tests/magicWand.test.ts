import { describe, expect, it } from 'vitest';
import { traceMask, wandMask } from '../src/magicWand';

function image(W: number, H: number, colour: (x: number, y: number) => number[]) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set(colour(x, y), (y * W + x) * 4);
  return { data, width: W, height: H };
}

describe('Magic Wand', () => {
  it('selects the connected area of similar colour', () => {
    // A red 4×4 square with a white 2×2 hole, on blue.
    const img = image(8, 8, (x, y) => (x >= 2 && x < 6 && y >= 2 && y < 6 ? (x >= 3 && x < 5 && y >= 3 && y < 5 ? [255, 255, 255, 255] : [250, 0, 0, 255]) : [0, 0, 255, 255]));
    const m = wandMask(img, 2, 2, 10)!;
    expect(m.reduce((a, b) => a + b, 0)).toBe(12);
    const loops = traceMask(m, 8, 8);
    expect(loops.length).toBe(2);
    expect(loops.map((l) => l.length / 2).sort()).toEqual([4, 4]);
    // The threshold decides what counts as the same colour.
    expect(wandMask(img, 0, 0, 0)!.reduce((a, b) => a + b, 0)).toBe(48);
  });
});
