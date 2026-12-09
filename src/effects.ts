// Instance effects: filters (blur, drop shadow, glow, adjust colour) and
// blend modes. They are drawn with the canvas `filter` and
// `globalCompositeOperation` properties, so the editor, exports and both
// HTML5 publishes share the same pixels.

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'add'
  | 'difference'
  | 'exclusion'
  | 'hard-light'
  | 'soft-light'
  | 'color-dodge'
  | 'color-burn'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export const BLEND_MODES: [BlendMode, string][] = [
  ['normal', 'Normal'],
  ['multiply', 'Multiply'],
  ['screen', 'Screen'],
  ['overlay', 'Overlay'],
  ['darken', 'Darken'],
  ['lighten', 'Lighten'],
  ['add', 'Add'],
  ['difference', 'Difference'],
  ['exclusion', 'Exclusion'],
  ['hard-light', 'Hard Light'],
  ['soft-light', 'Soft Light'],
  ['color-dodge', 'Colour Dodge'],
  ['color-burn', 'Colour Burn'],
  ['hue', 'Hue'],
  ['saturation', 'Saturation'],
  ['color', 'Colour'],
  ['luminosity', 'Luminosity'],
];

export interface BlurFilter {
  kind: 'blur';
  on: boolean;
  /** Radius in stage pixels. */
  amount: number;
}

export interface ShadowFilter {
  kind: 'shadow';
  on: boolean;
  /** Degrees, 0 = to the right, 90 = down. */
  angle: number;
  distance: number;
  blur: number;
  color: string;
  /** 0..1 */
  alpha: number;
}

export interface GlowFilter {
  kind: 'glow';
  on: boolean;
  blur: number;
  color: string;
  alpha: number;
  /** 1..5: how many times the glow is laid down. */
  strength: number;
}

export interface AdjustFilter {
  kind: 'adjust';
  on: boolean;
  /** -100..100 */
  brightness: number;
  /** -100..100 */
  contrast: number;
  /** -100..100 */
  saturation: number;
  /** -180..180 degrees */
  hue: number;
}

export type BevelType = 'inner' | 'outer' | 'full';

export interface BevelFilter {
  kind: 'bevel';
  on: boolean;
  /** Degrees: the light comes from the opposite side (45 = lit from the top left). */
  angle: number;
  distance: number;
  blur: number;
  /** 0..5, 1 = 100 %. */
  strength: number;
  highlight: string;
  highlightAlpha: number;
  shadow: string;
  shadowAlpha: number;
  type: BevelType;
  /** Hide the artwork and keep only the effect. */
  knockout: boolean;
}

export interface FilterStop {
  /** 0..1 */
  offset: number;
  color: string;
  /** 0..1 */
  alpha: number;
}

export interface GradientGlowFilter {
  kind: 'gradientGlow';
  on: boolean;
  angle: number;
  distance: number;
  blur: number;
  strength: number;
  type: BevelType;
  knockout: boolean;
  /** Left = the outer edge of the glow, right = next to the artwork. */
  stops: FilterStop[];
}

export interface GradientBevelFilter {
  kind: 'gradientBevel';
  on: boolean;
  angle: number;
  distance: number;
  blur: number;
  strength: number;
  type: BevelType;
  knockout: boolean;
  /** Left = the lit edge, middle = flat, right = the shaded edge. */
  stops: FilterStop[];
}

export type Filter = BlurFilter | ShadowFilter | GlowFilter | AdjustFilter | BevelFilter | GradientGlowFilter | GradientBevelFilter;
export type FilterKind = Filter['kind'];
/** Filters drawn by a pixel pass (pixelFilters) rather than a CSS filter. */
export type PixelFilter = BevelFilter | GradientGlowFilter | GradientBevelFilter;

export const FILTER_NAMES: Record<FilterKind, string> = {
  blur: 'Blur',
  shadow: 'Drop Shadow',
  glow: 'Glow',
  bevel: 'Bevel',
  gradientGlow: 'Gradient Glow',
  gradientBevel: 'Gradient Bevel',
  adjust: 'Adjust Colour',
};

export const isPixelFilter = (f: Filter): f is PixelFilter => f.kind === 'bevel' || f.kind === 'gradientGlow' || f.kind === 'gradientBevel';

/** The pixel-pass filters of a list that are switched on (applied before the CSS ones). */
export function pixelFilterList(filters: Filter[] | undefined): PixelFilter[] {
  return (filters ?? []).filter((f): f is PixelFilter => f.on && isPixelFilter(f) && f.strength > 0);
}

export function defaultFilter(kind: FilterKind): Filter {
  switch (kind) {
    case 'blur':
      return { kind, on: true, amount: 4 };
    case 'shadow':
      return { kind, on: true, angle: 45, distance: 6, blur: 4, color: '#000000', alpha: 0.6 };
    case 'glow':
      return { kind, on: true, blur: 8, color: '#ffcc00', alpha: 1, strength: 2 };
    case 'adjust':
      return { kind, on: true, brightness: 0, contrast: 0, saturation: 0, hue: 0 };
    case 'bevel':
      return { kind, on: true, angle: 45, distance: 5, blur: 5, strength: 1, highlight: '#ffffff', highlightAlpha: 1, shadow: '#000000', shadowAlpha: 1, type: 'inner', knockout: false };
    case 'gradientGlow':
      return { kind, on: true, angle: 45, distance: 0, blur: 10, strength: 1, type: 'outer', knockout: false, stops: [{ offset: 0, color: '#ffffff', alpha: 0 }, { offset: 1, color: '#ff6600', alpha: 1 }] };
    case 'gradientBevel':
      return {
        kind,
        on: true,
        angle: 45,
        distance: 5,
        blur: 5,
        strength: 1,
        type: 'inner',
        knockout: false,
        stops: [{ offset: 0, color: '#ffffff', alpha: 1 }, { offset: 0.5, color: '#ff0000', alpha: 0 }, { offset: 1, color: '#000000', alpha: 1 }],
      };
  }
}

const clamp = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const hex = (v: unknown, d: string) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : d);
const btype = (v: unknown, d: BevelType): BevelType => (v === 'inner' || v === 'outer' || v === 'full' ? v : d);

function normStops(raw: unknown, d: FilterStop[]): FilterStop[] {
  if (!Array.isArray(raw)) return d.map((s) => ({ ...s }));
  const out = raw
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
    .map((s) => ({ offset: clamp(s.offset, 0, 0, 1), color: hex(s.color, '#000000'), alpha: clamp(s.alpha, 1, 0, 1) }))
    .sort((a, b) => a.offset - b.offset);
  return out.length >= 2 ? out.slice(0, 16) : d.map((s) => ({ ...s }));
}

/** Validate a filter list read from a file. */
export function normFilters(raw: unknown): Filter[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Filter[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    if (!(o.kind as string in FILTER_NAMES)) continue;
    const d = defaultFilter(o.kind as FilterKind);
    const on = o.on !== false;
    switch (d.kind) {
      case 'blur':
        out.push({ kind: 'blur', on, amount: clamp(o.amount, d.amount, 0, 200) });
        break;
      case 'shadow':
        out.push({ kind: 'shadow', on, angle: clamp(o.angle, d.angle, -360, 360), distance: clamp(o.distance, d.distance, 0, 500), blur: clamp(o.blur, d.blur, 0, 200), color: hex(o.color, d.color), alpha: clamp(o.alpha, d.alpha, 0, 1) });
        break;
      case 'glow':
        out.push({ kind: 'glow', on, blur: clamp(o.blur, d.blur, 0, 200), color: hex(o.color, d.color), alpha: clamp(o.alpha, d.alpha, 0, 1), strength: Math.round(clamp(o.strength, d.strength, 1, 5)) });
        break;
      case 'adjust':
        out.push({ kind: 'adjust', on, brightness: clamp(o.brightness, 0, -100, 100), contrast: clamp(o.contrast, 0, -100, 100), saturation: clamp(o.saturation, 0, -100, 100), hue: clamp(o.hue, 0, -180, 180) });
        break;
      case 'bevel':
        out.push({
          kind: 'bevel',
          on,
          angle: clamp(o.angle, d.angle, -360, 360),
          distance: clamp(o.distance, d.distance, -500, 500),
          blur: clamp(o.blur, d.blur, 0, 200),
          strength: clamp(o.strength, d.strength, 0, 5),
          highlight: hex(o.highlight, d.highlight),
          highlightAlpha: clamp(o.highlightAlpha, 1, 0, 1),
          shadow: hex(o.shadow, d.shadow),
          shadowAlpha: clamp(o.shadowAlpha, 1, 0, 1),
          type: btype(o.type, d.type),
          knockout: o.knockout === true,
        });
        break;
      case 'gradientGlow':
      case 'gradientBevel':
        out.push({
          kind: d.kind,
          on,
          angle: clamp(o.angle, d.angle, -360, 360),
          distance: clamp(o.distance, d.distance, -500, 500),
          blur: clamp(o.blur, d.blur, 0, 200),
          strength: clamp(o.strength, d.strength, 0, 5),
          type: btype(o.type, d.type),
          knockout: o.knockout === true,
          stops: normStops(o.stops, d.stops),
        } as PixelFilter);
        break;
    }
  }
  return out.length ? out : undefined;
}

export function normBlend(raw: unknown): BlendMode | undefined {
  return BLEND_MODES.some(([m]) => m === raw) && raw !== 'normal' ? (raw as BlendMode) : undefined;
}

function rgb(c: string): [number, number, number] {
  let s = c.replace('#', '');
  if (s.length === 3 || s.length === 4) s = [...s].map((x) => x + x).join('');
  const n = parseInt(s.slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixHex(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Interpolate two filter lists for a tween. Lists with the same filters in the
 * same order blend every value; anything else holds the first list.
 */
export function lerpFilters(a: Filter[] | undefined, b: Filter[] | undefined, t: number): Filter[] | undefined {
  if (!a?.length && !b?.length) return undefined;
  if (!a || !b || a.length !== b.length || a.some((f, i) => f.kind !== b[i].kind)) return a;
  return a.map((f, i) => {
    const g = b[i] as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = { ...f };
    for (const [k, v] of Object.entries(f)) {
      if (typeof v === 'number' && typeof g[k] === 'number') out[k] = v + ((g[k] as number) - v) * t;
      else if (k === 'color' && typeof g[k] === 'string') out[k] = mixHex(v as string, g[k] as string, t);
    }
    if (f.kind === 'glow') out.strength = Math.round(out.strength as number);
    if (f.kind === 'bevel' && typeof g.highlight === 'string') {
      out.highlight = mixHex(f.highlight, g.highlight, t);
      out.shadow = mixHex(f.shadow, g.shadow as string, t);
    }
    if ((f.kind === 'gradientGlow' || f.kind === 'gradientBevel') && Array.isArray(g.stops) && g.stops.length === f.stops.length) {
      const gs = g.stops as FilterStop[];
      out.stops = f.stops.map((s, j) => ({ offset: s.offset + (gs[j].offset - s.offset) * t, color: mixHex(s.color, gs[j].color, t), alpha: s.alpha + (gs[j].alpha - s.alpha) * t }));
    }
    return out as unknown as Filter;
  });
}

/** The colour of gradient stops at t (0..1), as [r, g, b, a] in 0..1. */
export function stopAt(stops: FilterStop[], t: number): [number, number, number, number] {
  const st = [...stops].sort((a, b) => a.offset - b.offset);
  let j = 0;
  while (j < st.length - 2 && st[j + 1].offset < t) j++;
  const a = st[j];
  const b = st[Math.min(st.length - 1, j + 1)];
  const span = b.offset - a.offset;
  const u = t <= a.offset ? 0 : t >= b.offset ? 1 : span > 0 ? (t - a.offset) / span : 0;
  const x = rgb(a.color);
  const y = rgb(b.color);
  return [(x[0] + (y[0] - x[0]) * u) / 255, (x[1] + (y[1] - x[1]) * u) / 255, (x[2] + (y[2] - x[2]) * u) / 255, a.alpha + (b.alpha - a.alpha) * u];
}

const n = (v: number) => String(Math.round(v * 1000) / 1000);

function rgba(c: string, a: number): string {
  const [r, g, b] = rgb(c);
  return `rgba(${r},${g},${b},${n(a)})`;
}

/**
 * The CSS filter string for a filter list, with lengths multiplied by `k`
 * (the drawing scale, so effects zoom with the stage). '' when nothing applies.
 */
export function filterCSS(filters: Filter[] | undefined, k = 1): string {
  if (!filters) return '';
  const parts: string[] = [];
  for (const f of filters) {
    if (!f.on) continue;
    switch (f.kind) {
      case 'blur':
        if (f.amount > 0) parts.push(`blur(${n(f.amount * k)}px)`);
        break;
      case 'shadow': {
        if (f.alpha <= 0) break;
        const r = (f.angle * Math.PI) / 180;
        parts.push(`drop-shadow(${n(Math.cos(r) * f.distance * k)}px ${n(Math.sin(r) * f.distance * k)}px ${n(f.blur * k)}px ${rgba(f.color, f.alpha)})`);
        break;
      }
      case 'glow':
        if (f.alpha <= 0) break;
        for (let i = 0; i < f.strength; i++) parts.push(`drop-shadow(0px 0px ${n(f.blur * k)}px ${rgba(f.color, f.alpha)})`);
        break;
      case 'adjust':
        if (f.brightness) parts.push(`brightness(${n(1 + f.brightness / 100)})`);
        if (f.contrast) parts.push(`contrast(${n(1 + f.contrast / 100)})`);
        if (f.saturation) parts.push(`saturate(${n(1 + f.saturation / 100)})`);
        if (f.hue) parts.push(`hue-rotate(${n(f.hue)}deg)`);
        break;
    }
  }
  return parts.join(' ');
}

/** The canvas globalCompositeOperation for a blend mode. */
export function compositeOp(b: BlendMode | undefined): GlobalCompositeOperation {
  if (!b || b === 'normal') return 'source-over';
  if (b === 'add') return 'lighter';
  return b;
}

/** How far filters reach outside the artwork, in stage pixels (for bounds and caches). */
export function filterPad(filters: Filter[] | undefined): number {
  let pad = 0;
  for (const f of filters ?? []) {
    if (!f.on) continue;
    if (f.kind === 'blur') pad = Math.max(pad, f.amount * 3);
    if (f.kind === 'shadow') pad = Math.max(pad, f.distance + f.blur * 3);
    if (f.kind === 'glow') pad = Math.max(pad, f.blur * 3);
    if (isPixelFilter(f)) pad = Math.max(pad, Math.abs(f.distance) + f.blur * 3);
  }
  return Math.ceil(pad);
}

/**
 * Bevel, Gradient Glow and Gradient Bevel, worked out on the pixels of a
 * canvas holding the flattened artwork (in place). `list` comes from
 * pixelFilterList; `k` is the drawing scale. Self-contained (no outside
 * names), so the CreateJS publish ships this same function as source.
 */
export function pixelFilters(c: HTMLCanvasElement, list: PixelFilter[], k: number): void {
  const W = c.width;
  const H = c.height;
  if (!W || !H || !list.length) return;
  const ctx = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  const tmp = document.createElement('canvas');
  tmp.width = W;
  tmp.height = H;
  const tc = tmp.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  /** Alpha (0..1) of the artwork blurred and moved by (ox, oy). */
  const alphaOf = (src: HTMLCanvasElement, ox: number, oy: number, blur: number): Float32Array => {
    tc.setTransform(1, 0, 0, 1, 0, 0);
    tc.clearRect(0, 0, W, H);
    tc.filter = blur > 0.01 ? 'blur(' + blur / 2 + 'px)' : 'none';
    tc.drawImage(src, ox, oy);
    tc.filter = 'none';
    const d = tc.getImageData(0, 0, W, H).data;
    const a = new Float32Array(W * H);
    for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3] / 255;
    return a;
  };
  const rgbOf = (h: string): number[] => {
    let s = h.replace('#', '');
    if (s.length < 6) s = s.split('').map((x) => x + x).join('');
    const v = parseInt(s.slice(0, 6), 16) || 0;
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  };
  /** A 256-entry RGBA lookup of gradient stops. */
  const table = (stops: FilterStop[]): Float32Array => {
    const t = new Float32Array(256 * 4);
    const st = stops.slice().sort((a, b) => a.offset - b.offset);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      let j = 0;
      while (j < st.length - 2 && st[j + 1].offset < x) j++;
      const a = st[j];
      const b = st[Math.min(st.length - 1, j + 1)];
      const span = b.offset - a.offset;
      const u = x <= a.offset ? 0 : x >= b.offset ? 1 : span > 0 ? (x - a.offset) / span : 0;
      const ca = rgbOf(a.color);
      const cb = rgbOf(b.color);
      t[i * 4] = ca[0] + (cb[0] - ca[0]) * u;
      t[i * 4 + 1] = ca[1] + (cb[1] - ca[1]) * u;
      t[i * 4 + 2] = ca[2] + (cb[2] - ca[2]) * u;
      t[i * 4 + 3] = a.alpha + (b.alpha - a.alpha) * u;
    }
    return t;
  };
  for (const f of list) {
    const r = (f.angle * Math.PI) / 180;
    const dx = Math.cos(r) * f.distance * k;
    const dy = Math.sin(r) * f.distance * k;
    const blur = f.blur * k;
    const img = ctx.getImageData(0, 0, W, H);
    const px = img.data;
    const A = new Float32Array(W * H);
    for (let i = 0; i < A.length; i++) A[i] = px[i * 4 + 3] / 255;
    // The effect layer: colour (0..255) and alpha (0..1) per pixel.
    const er = new Float32Array(W * H);
    const eg = new Float32Array(W * H);
    const eb = new Float32Array(W * H);
    const ea = new Float32Array(W * H);
    if (f.kind === 'gradientGlow') {
      const G = alphaOf(c, dx, dy, blur);
      const T = table(f.stops);
      for (let i = 0; i < A.length; i++) {
        const g = Math.min(1, (f.type === 'inner' ? 1 - G[i] : G[i]) * f.strength);
        if (g <= 0) continue;
        const ti = Math.round(g * 255) * 4;
        er[i] = T[ti];
        eg[i] = T[ti + 1];
        eb[i] = T[ti + 2];
        ea[i] = T[ti + 3];
      }
    } else {
      const L = alphaOf(c, -dx, -dy, blur);
      const S = alphaOf(c, dx, dy, blur);
      const T = f.kind === 'gradientBevel' ? table(f.stops) : null;
      const hi = f.kind === 'bevel' ? rgbOf(f.highlight) : [0, 0, 0];
      const sh = f.kind === 'bevel' ? rgbOf(f.shadow) : [0, 0, 0];
      for (let i = 0; i < A.length; i++) {
        const v = Math.max(-1, Math.min(1, (L[i] - S[i]) * f.strength));
        if (T) {
          const ti = Math.round(((1 - v) / 2) * 255) * 4;
          er[i] = T[ti];
          eg[i] = T[ti + 1];
          eb[i] = T[ti + 2];
          ea[i] = T[ti + 3];
        } else if (v !== 0) {
          const c3 = v > 0 ? hi : sh;
          if (f.kind !== 'bevel') continue;
          er[i] = c3[0];
          eg[i] = c3[1];
          eb[i] = c3[2];
          ea[i] = Math.abs(v) * (v > 0 ? f.highlightAlpha : f.shadowAlpha);
        }
      }
    }
    for (let i = 0; i < A.length; i++) {
      // Where the effect shows: inside the artwork, outside it, or both.
      const m = f.type === 'inner' ? A[i] : f.type === 'outer' ? 1 - A[i] : 1;
      const e = ea[i] * m;
      const o = i * 4;
      const sa = f.knockout ? 0 : A[i];
      const a = e + sa * (1 - e);
      if (a <= 0) {
        px[o + 3] = 0;
        continue;
      }
      px[o] = (er[i] * e + px[o] * sa * (1 - e)) / a;
      px[o + 1] = (eg[i] * e + px[o + 1] * sa * (1 - e)) / a;
      px[o + 2] = (eb[i] * e + px[o + 2] * sa * (1 - e)) / a;
      px[o + 3] = a * 255;
    }
    ctx.putImageData(img, 0, 0);
  }
}
