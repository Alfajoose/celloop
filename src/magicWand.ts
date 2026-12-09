// Magic Wand: picks the area of similar colour around a pixel of a bitmap
// fill and traces its outline (with holes) as polygons in pixel corners.

/** Pixels connected to (x, y) whose colour is within `threshold` (0..255 per channel) of it. */
export function wandMask(img: { data: Uint8ClampedArray; width: number; height: number }, x: number, y: number, threshold: number): Uint8Array | null {
  const { data, width: W, height: H } = img;
  if (x < 0 || y < 0 || x >= W || y >= H) return null;
  const i0 = (y * W + x) * 4;
  const r = data[i0];
  const g = data[i0 + 1];
  const b = data[i0 + 2];
  const a = data[i0 + 3];
  const mask = new Uint8Array(W * H);
  const like = (p: number) => {
    const o = p * 4;
    return Math.abs(data[o] - r) <= threshold && Math.abs(data[o + 1] - g) <= threshold && Math.abs(data[o + 2] - b) <= threshold && Math.abs(data[o + 3] - a) <= threshold;
  };
  const stack = [y * W + x];
  mask[y * W + x] = 1;
  while (stack.length) {
    const p = stack.pop() as number;
    const px = p % W;
    const py = (p - px) / W;
    const visit = (q: number) => {
      if (!mask[q] && like(q)) {
        mask[q] = 1;
        stack.push(q);
      }
    };
    if (px > 0) visit(p - 1);
    if (px < W - 1) visit(p + 1);
    if (py > 0) visit(p - W);
    if (py < H - 1) visit(p + W);
  }
  return mask;
}

/**
 * The outline of a mask as closed loops of pixel-corner points (flat x, y
 * lists), outer edges and holes winding opposite ways. Straight runs are
 * merged, so a rectangle is four points.
 */
export function traceMask(mask: Uint8Array, W: number, H: number): number[][] {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && mask[y * W + x] === 1;
  // Directed boundary edges (interior on the right in screen space).
  const ex: number[] = [];
  const out = new Map<number, number[]>();
  const key = (x: number, y: number) => y * (W + 1) + x;
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    const i = ex.length;
    ex.push(x0, y0, x1, y1);
    const k = key(x0, y0);
    const l = out.get(k);
    if (l) l.push(i);
    else out.set(k, [i]);
  };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!mask[y * W + x]) continue;
      if (!at(x, y - 1)) add(x, y, x + 1, y);
      if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!at(x - 1, y)) add(x, y + 1, x, y);
    }
  const used = new Uint8Array(ex.length / 4);
  const loops: number[][] = [];
  for (let s = 0; s < used.length; s++) {
    if (used[s]) continue;
    const pts: number[] = [];
    let e = s;
    while (!used[e]) {
      used[e] = 1;
      const i = e * 4;
      pts.push(ex[i], ex[i + 1]);
      const next = out.get(key(ex[i + 2], ex[i + 3]))?.find((j) => !used[j / 4]);
      if (next === undefined) break;
      e = next / 4;
    }
    // Merge straight runs.
    const n = pts.length / 2;
    const keep: number[] = [];
    for (let j = 0; j < n; j++) {
      const px = pts[((j + n - 1) % n) * 2];
      const py = pts[((j + n - 1) % n) * 2 + 1];
      const cx = pts[j * 2];
      const cy = pts[j * 2 + 1];
      const nx = pts[((j + 1) % n) * 2];
      const ny = pts[((j + 1) % n) * 2 + 1];
      if ((cx - px) * (ny - cy) - (cy - py) * (nx - cx) !== 0) keep.push(cx, cy);
    }
    if (keep.length >= 6) loops.push(keep);
  }
  return loops;
}
