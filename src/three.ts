// 3D Rotation and 3D Translation of movie clips: each instance turns about
// its pivot (X then Y) and moves in depth, then the document's perspective
// projects it back onto the stage, like Animate's 3D tools. Everything here
// works in the instance's parent space.

import { elementMatrix } from './evaluate';
import type { Point } from './geometry';
import type { Doc, Element, InstanceEl, Space3D } from './model';

export { normPerspective, normSpace3D, type Perspective, type Space3D } from './model';

export const has3D = (el: Element): el is InstanceEl & { d3: Space3D } => el.kind === 'instance' && !!el.d3 && (el.d3.rx !== 0 || el.d3.ry !== 0 || el.d3.z !== 0);


/** Focal length and vanishing point of a document. */
export function camera3D(doc: Doc): { f: number; vx: number; vy: number } {
  const p = doc.perspective;
  const angle = p?.angle ?? 55;
  return { f: doc.width / 2 / Math.tan(((angle * Math.PI) / 180) / 2), vx: p?.vx ?? doc.width / 2, vy: p?.vy ?? doc.height / 2 };
}

/** Local point → parent-space point, through the 2D transform, the 3D turn and the perspective. */
export function projector(doc: Doc, el: InstanceEl): (x: number, y: number) => Point {
  const m = elementMatrix(el.tf);
  const d = el.d3 ?? { rx: 0, ry: 0, z: 0 };
  const cx = (el.tf?.x ?? 0) + (el.tf?.px ?? 0);
  const cy = (el.tf?.y ?? 0) + (el.tf?.py ?? 0);
  const ax = (d.rx * Math.PI) / 180;
  const ay = (d.ry * Math.PI) / 180;
  const [sx, cxr, sy, cyr] = [Math.sin(ax), Math.cos(ax), Math.sin(ay), Math.cos(ay)];
  const cam = camera3D(doc);
  return (x, y) => {
    const px = m[0] * x + m[2] * y + m[4] - cx;
    const py = m[1] * x + m[3] * y + m[5] - cy;
    // About X (top edge tips away for positive rx), then about Y.
    const y1 = py * cxr;
    const z1 = py * sx;
    const x2 = px * cyr + z1 * sy;
    const z2 = -px * sy + z1 * cyr;
    const X = cx + x2;
    const Y = cy + y1;
    const Z = z2 + d.z;
    const s = cam.f / Math.max(1, cam.f + Z);
    return { x: cam.vx + (X - cam.vx) * s, y: cam.vy + (Y - cam.vy) * s };
  };
}

/** A grid of local points over a box and where they land (for drawing by triangles). */
export function projectGrid(doc: Doc, el: InstanceEl, b: { x: number; y: number; w: number; h: number }, n = 8): { src: Point[]; dst: Point[]; n: number } {
  const p = projector(doc, el);
  const src: Point[] = [];
  const dst: Point[] = [];
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const x = b.x + (b.w * i) / n;
      const y = b.y + (b.h * j) / n;
      src.push({ x, y });
      dst.push(p(x, y));
    }
  return { src, dst, n };
}
