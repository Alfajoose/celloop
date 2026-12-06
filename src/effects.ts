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

export type Filter = BlurFilter | ShadowFilter | GlowFilter | AdjustFilter;
export type FilterKind = Filter['kind'];

export const FILTER_NAMES: Record<FilterKind, string> = { blur: 'Blur', shadow: 'Drop Shadow', glow: 'Glow', adjust: 'Adjust Colour' };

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
  }
}

const clamp = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const hex = (v: unknown, d: string) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : d);

/** Validate a filter list read from a file. */
export function normFilters(raw: unknown): Filter[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Filter[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    if (!['blur', 'shadow', 'glow', 'adjust'].includes(o.kind as string)) continue;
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
    return out as unknown as Filter;
  });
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
  }
  return Math.ceil(pad);
}
