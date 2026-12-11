// Asset Warp rigs: pins, bones and the deformation of the artwork.
//
// A warped element keeps its undeformed source (`warpRest`, flat coordinates in the
// element's own space) and its pins. Each pin has a rest position (rx, ry) and a posed
// position (x, y). The visible geometry is always computed from the source and the pose,
// so poses can be tweened and bending never accumulates error.
//
// Without bones every pin pulls the artwork near it with a soft falloff; frozen pins
// (and any pin left where it is) hold their part still.
// A pin with a parent makes a bone from the parent to it. Bones rotate, and soft bones
// also stretch, carrying the artwork along: soft bones bend smoothly from their parent's
// pose to their own, hard bones move the artwork next to them rigidly.

import type { BezierEl, Element, WarpPin } from './model';

type P = { x: number; y: number };

const rx = (p: WarpPin) => p.rx ?? p.x;
const ry = (p: WarpPin) => p.ry ?? p.y;

/** The element's warpable coordinates, flat (path points, bezier anchors and handles, or bitmap mesh points). */
export function geometry(el: Element): number[] | null {
  if (el.kind === 'path') return el.pts.slice();
  if (el.kind === 'bezier') return el.nodes.flatMap((n) => [n.x, n.y, n.ix, n.iy, n.ox, n.oy]);
  if (el.kind === 'bitmap' && el.mesh) return el.mesh.pts.slice();
  return null;
}

export function setGeometry(el: Element, g: number[]): void {
  if (el.kind === 'path') el.pts = g;
  else if (el.kind === 'bezier') (el as BezierEl).nodes = el.nodes.map((_, i) => ({ x: g[i * 6], y: g[i * 6 + 1], ix: g[i * 6 + 2], iy: g[i * 6 + 3], ox: g[i * 6 + 4], oy: g[i * 6 + 5] }));
  else if (el.kind === 'bitmap' && el.mesh) el.mesh = { ...el.mesh, pts: g };
}

export const hasBones = (pins: WarpPin[] | undefined): boolean => !!pins?.some((p) => p.parent !== undefined);

/** Size-dependent constants of a rig, from its source geometry. */
export interface WarpCtx {
  radius: number;
  eps: number;
}

export function warpCtx(rest: number[]): WarpCtx {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let i = 0; i < rest.length; i += 2) {
    x0 = Math.min(x0, rest[i]);
    x1 = Math.max(x1, rest[i]);
    y0 = Math.min(y0, rest[i + 1]);
    y1 = Math.max(y1, rest[i + 1]);
  }
  const size = Number.isFinite(x0) ? Math.max(x1 - x0, y1 - y0, 1) : 100;
  return { radius: size * 0.35, eps: (size * 0.03) ** 2 };
}

/** The map of a bone from its rest segment (a→b) to its posed segment (c→d): rotate, and stretch along the bone. */
function boneMap(a: P, b: P, c: P, d: P): (q: P) => P {
  const ux = b.x - a.x,
    uy = b.y - a.y;
  const l0 = Math.hypot(ux, uy) || 1;
  const vx = d.x - c.x,
    vy = d.y - c.y;
  const l1 = Math.hypot(vx, vy);
  const s = l1 / l0;
  const [ax, ay] = [ux / l0, uy / l0];
  const [bx, by] = l1 > 1e-9 ? [vx / l1, vy / l1] : [ax, ay];
  return (q) => {
    const px = q.x - a.x,
      py = q.y - a.y;
    const along = (px * ax + py * ay) * s;
    const perp = -px * ay + py * ax;
    return { x: c.x + along * bx - perp * by, y: c.y + along * by + perp * bx };
  };
}

/** Move one point of the source by the rig's current pose. */
export function deformPoint(q: P, pins: WarpPin[], ctx: WarpCtx): P {
  if (!pins.length) return { ...q };
  if (!hasBones(pins)) {
    // Soft pull: each pin moves the artwork near it, shared with the other pins by inverse distance.
    let inv = 0;
    const d2 = pins.map((p) => (q.x - rx(p)) ** 2 + (q.y - ry(p)) ** 2);
    for (const d of d2) {
      if (d < 1e-9) {
        const p = pins[d2.indexOf(d)];
        return { x: q.x + p.x - rx(p), y: q.y + p.y - ry(p) };
      }
      inv += 1 / d;
    }
    let dx = 0,
      dy = 0;
    pins.forEach((p, i) => {
      const r = Math.sqrt(d2[i]) / ctx.radius;
      if (r >= 1) return;
      const k = (1 - r * r) ** 2 * (1 / d2[i] / inv);
      dx += (p.x - rx(p)) * k;
      dy += (p.y - ry(p)) * k;
    });
    return { x: q.x + dx, y: q.y + dy };
  }
  // Bones: blend the bone maps, weighted by distance to each bone.
  const rest = (i: number): P => ({ x: rx(pins[i]), y: ry(pins[i]) });
  const pose = (i: number): P => ({ x: pins[i].x, y: pins[i].y });
  const incoming = (i: number): ((q: P) => P) => {
    const p = pins[i].parent;
    if (p === undefined || !pins[p]) {
      const dx = pins[i].x - rx(pins[i]),
        dy = pins[i].y - ry(pins[i]);
      return (v) => ({ x: v.x + dx, y: v.y + dy });
    }
    return boneMap(rest(p), rest(i), pose(p), pose(i));
  };
  const children = new Set(pins.map((p) => p.parent).filter((p): p is number => p !== undefined));
  let sx = 0,
    sy = 0,
    sw = 0;
  pins.forEach((pin, i) => {
    const p = pin.parent;
    if (p === undefined || !pins[p]) {
      if (children.has(i)) return; // a root's pose is carried by its bones
      const d = (q.x - rx(pin)) ** 2 + (q.y - ry(pin)) ** 2;
      const w = 1 / (d + ctx.eps) ** 2;
      const m = incoming(i)(q);
      sx += m.x * w;
      sy += m.y * w;
      sw += w;
      return;
    }
    const a = rest(p),
      b = rest(i);
    const ux = b.x - a.x,
      uy = b.y - a.y;
    const l2 = ux * ux + uy * uy || 1;
    const t = Math.max(0, Math.min(1, ((q.x - a.x) * ux + (q.y - a.y) * uy) / l2));
    const d = (q.x - a.x - ux * t) ** 2 + (q.y - a.y - uy * t) ** 2;
    const self = incoming(i)(q);
    let m = self;
    if (!pin.hard) {
      const from = incoming(p)(q);
      const s = t * t * (3 - 2 * t);
      m = { x: from.x + (self.x - from.x) * s, y: from.y + (self.y - from.y) * s };
    }
    const w = (pin.hard ? 4 : 1) / (d + ctx.eps) ** 2;
    sx += m.x * w;
    sy += m.y * w;
    sw += w;
  });
  return sw > 0 ? { x: sx / sw, y: sy / sw } : { ...q };
}

export function deformFlat(rest: number[], pins: WarpPin[], ctx: WarpCtx): number[] {
  const out = new Array<number>(rest.length);
  for (let i = 0; i < rest.length; i += 2) {
    const m = deformPoint({ x: rest[i], y: rest[i + 1] }, pins, ctx);
    out[i] = m.x;
    out[i + 1] = m.y;
  }
  return out;
}

/** The source point that the current pose moves to `target` (for adding a pin to bent artwork). */
export function restPoint(target: P, pins: WarpPin[], ctx: WarpCtx): P {
  let q = { ...target };
  for (let k = 0; k < 24; k++) {
    const m = deformPoint(q, pins, ctx);
    const ex = target.x - m.x,
      ey = target.y - m.y;
    if (ex * ex + ey * ey < 1e-6) break;
    q = { x: q.x + ex, y: q.y + ey };
  }
  return q;
}

/** Make an element a rig: remember its source geometry and give its pins rest positions.
 *  If another tool has reshaped the artwork since, the current shape becomes the new source. */
export function bindWarp(el: Element): boolean {
  const g = geometry(el);
  if (!g) return false;
  const stale = () => {
    const now = deformFlat(el.warpRest as number[], el.pins ?? [], warpCtx(el.warpRest as number[]));
    return now.some((v, i) => Math.abs(v - g[i]) > 0.5);
  };
  if (!el.warpRest || el.warpRest.length !== g.length || stale()) {
    el.warpRest = g;
    if (el.pins) el.pins = el.pins.map((p) => ({ ...p, rx: p.x, ry: p.y }));
  }
  if (el.pins) for (const p of el.pins) if (p.rx === undefined || p.ry === undefined) Object.assign(p, { rx: p.x, ry: p.y });
  return true;
}

/** Recompute an element's geometry from its source and pose. */
export function applyWarp(el: Element): void {
  if (!el.warpRest) return;
  const g = geometry(el);
  if (!g || g.length !== el.warpRest.length) return;
  setGeometry(el, deformFlat(el.warpRest, el.pins ?? [], warpCtx(el.warpRest)));
}

/** The pin's new pose when one pin is dragged to `target`.
 *  Joints up the chain turn (inverse kinematics) about the nearest frozen joint or the root;
 *  everything hanging from them turns with them; frozen pins never move. */
export function solvePose(pins: WarpPin[], j: number, target: P): WarpPin[] {
  const out = pins.map((p) => ({ ...p }));
  const pin = out[j];
  if (!pin || pin.frozen) return out;
  const old = pins.map((p) => ({ x: p.x, y: p.y }));
  const kids: number[][] = pins.map(() => []);
  pins.forEach((p, i) => p.parent !== undefined && pins[p.parent] && kids[p.parent].push(i));
  const turn = new Array<number>(pins.length).fill(0);
  const moved = new Set<number>();
  // The chain from the dragged pin up to its anchor.
  const chain: number[] = [j];
  let a = pin.parent;
  while (a !== undefined && out[a] && !out[a].frozen && out[a].parent !== undefined && !chain.includes(a)) {
    chain.push(a);
    a = out[a].parent;
  }
  if (pin.parent === undefined || !out[pin.parent]) {
    // A root: move it, and its rig, by the drag.
    pin.x = target.x;
    pin.y = target.y;
    moved.add(j);
  } else {
    // Cyclic coordinate descent: turn each joint so the dragged pin points at the target.
    const joints = chain.slice(1).concat(a !== undefined ? [a] : []);
    for (let it = 0; it < 30; it++) {
      for (const k of joints) {
        const c = out[k];
        const e = out[j];
        const a1 = Math.atan2(e.y - c.y, e.x - c.x);
        const a2 = Math.atan2(target.y - c.y, target.x - c.x);
        const da = a2 - a1;
        if (Math.abs(da) < 1e-6) continue;
        const cos = Math.cos(da),
          sin = Math.sin(da);
        // Turn the part of the chain below k.
        for (const m of k === a ? chain : chain.slice(0, chain.indexOf(k))) {
          const px = out[m].x - c.x,
            py = out[m].y - c.y;
          out[m].x = c.x + px * cos - py * sin;
          out[m].y = c.y + px * sin + py * cos;
        }
      }
      if (Math.hypot(out[j].x - target.x, out[j].y - target.y) < 0.05) break;
    }
    // A soft bone stretches to reach what the chain can't.
    if (!pin.hard) {
      pin.x = target.x;
      pin.y = target.y;
    }
    for (const m of chain) moved.add(m);
  }
  // How much each moved joint's incoming bone turned.
  for (const m of moved) {
    const p = out[m].parent;
    if (p === undefined || !out[p]) continue;
    const before = Math.atan2(old[m].y - old[p].y, old[m].x - old[p].x);
    const after = Math.atan2(out[m].y - out[p].y, out[m].x - out[p].x);
    turn[m] = after - before;
  }
  // Everything hanging from a moved joint follows it rigidly (frozen pins stay).
  const follow = (i: number) => {
    for (const c of kids[i]) {
      if (moved.has(c)) {
        follow(c);
        continue;
      }
      if (out[c].frozen) continue;
      const cos = Math.cos(turn[i]),
        sin = Math.sin(turn[i]);
      const px = old[c].x - old[i].x,
        py = old[c].y - old[i].y;
      out[c].x = out[i].x + px * cos - py * sin;
      out[c].y = out[i].y + px * sin + py * cos;
      turn[c] = turn[i];
      moved.add(c);
      follow(c);
    }
  };
  for (const m of [...moved]) follow(m);
  return out;
}

/** Remove pin i: its children hang from its parent instead. */
export function removePin(pins: WarpPin[], i: number): WarpPin[] {
  const gone = pins[i];
  return pins
    .filter((_, k) => k !== i)
    .map((p) => {
      const q = { ...p };
      if (q.parent === i) q.parent = gone.parent;
      if (q.parent !== undefined && q.parent > i) q.parent--;
      if (q.parent === undefined) delete q.parent;
      return q;
    });
}

/** Normalise saved pins. */
export function normPins(raw: unknown): WarpPin[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const fin = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const out: WarpPin[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    if (!fin(o.x) || !fin(o.y)) continue;
    const p: WarpPin = { x: o.x as number, y: o.y as number };
    if (fin(o.rx) && fin(o.ry)) Object.assign(p, { rx: o.rx, ry: o.ry });
    if (o.frozen === true) p.frozen = true;
    if (o.hard === true) p.hard = true;
    if (Number.isInteger(o.parent)) p.parent = o.parent as number;
    out.push(p);
  }
  // Parents must come earlier (no cycles).
  out.forEach((p, i) => {
    if (p.parent !== undefined && (p.parent < 0 || p.parent >= i)) delete p.parent;
  });
  return out.length ? out : undefined;
}
