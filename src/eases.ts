// Named eases in the GSAP style (power1–4, sine, expo, circ, back, elastic,
// bounce, each .in / .out / .inOut). Written from the standard formulas, so no
// animation library is bundled.

export const EASE_FAMILIES = ['power1', 'power2', 'power3', 'power4', 'sine', 'expo', 'circ', 'back', 'elastic', 'bounce'] as const;
export type EaseFamily = (typeof EASE_FAMILIES)[number];
export type EaseDir = 'in' | 'out' | 'inOut';
export type NamedEase = `${EaseFamily}.${EaseDir}`;

export const NAMED_EASES: NamedEase[] = EASE_FAMILIES.flatMap((f) => (['in', 'out', 'inOut'] as EaseDir[]).map((d) => `${f}.${d}` as NamedEase));

const FAMILY_LABEL: Record<EaseFamily, string> = {
  power1: 'Quad',
  power2: 'Cubic',
  power3: 'Quart',
  power4: 'Quint',
  sine: 'Sine',
  expo: 'Expo',
  circ: 'Circular',
  back: 'Back (overshoot)',
  elastic: 'Elastic',
  bounce: 'Bounce',
};
const DIR_LABEL: Record<EaseDir, string> = { in: 'in', out: 'out', inOut: 'in & out' };

export const isNamedEase = (v: unknown): v is NamedEase => typeof v === 'string' && (NAMED_EASES as string[]).includes(v);

export function namedEaseLabel(e: NamedEase): string {
  const [f, d] = e.split('.') as [EaseFamily, EaseDir];
  return `${FAMILY_LABEL[f]} ${DIR_LABEL[d]}`;
}

/**
 * Progress for a named ease. Self-contained (no outside references), because
 * its source is also written into CreateJS publishes.
 */
export function namedEase(name: string, p: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const dot = name.indexOf('.');
  const fam = name.slice(0, dot);
  const dir = name.slice(dot + 1);
  let inF: (t: number) => number;
  const bounceOut = (t: number): number => {
    const n = 7.5625;
    const d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
    if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
    return n * (t -= 2.625 / d) * t + 0.984375;
  };
  switch (fam) {
    case 'power1':
      inF = (t) => t * t;
      break;
    case 'power2':
      inF = (t) => t * t * t;
      break;
    case 'power3':
      inF = (t) => t * t * t * t;
      break;
    case 'power4':
      inF = (t) => t * t * t * t * t;
      break;
    case 'sine':
      inF = (t) => 1 - Math.cos((t * Math.PI) / 2);
      break;
    case 'expo':
      inF = (t) => (t <= 0 ? 0 : Math.pow(2, 10 * (t - 1)) - 0.001 * (1 - t));
      break;
    case 'circ':
      inF = (t) => 1 - Math.sqrt(1 - t * t);
      break;
    case 'back':
      inF = (t) => t * t * (2.70158 * t - 1.70158);
      break;
    case 'elastic':
      inF = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : -Math.pow(2, 10 * (t - 1)) * Math.sin(((t - 1 - 0.075) * (2 * Math.PI)) / 0.3));
      break;
    case 'bounce':
      inF = (t) => 1 - bounceOut(1 - t);
      break;
    default:
      return p;
  }
  if (dir === 'in') return inF(p);
  if (dir === 'out') return 1 - inF(1 - p);
  return p < 0.5 ? inF(p * 2) / 2 : 1 - inF((1 - p) * 2) / 2;
}

/** A cubic-Bézier starting point for the Motion Editor (close to the named ease where one exists). */
export function easeBezier(name: NamedEase): [number, number, number, number] {
  const B: Partial<Record<NamedEase, [number, number, number, number]>> = {
    'power1.in': [0.11, 0, 0.5, 0], 'power1.out': [0.5, 1, 0.89, 1], 'power1.inOut': [0.45, 0, 0.55, 1],
    'power2.in': [0.32, 0, 0.67, 0], 'power2.out': [0.33, 1, 0.68, 1], 'power2.inOut': [0.65, 0, 0.35, 1],
    'power3.in': [0.5, 0, 0.75, 0], 'power3.out': [0.25, 1, 0.5, 1], 'power3.inOut': [0.76, 0, 0.24, 1],
    'power4.in': [0.64, 0, 0.78, 0], 'power4.out': [0.22, 1, 0.36, 1], 'power4.inOut': [0.83, 0, 0.17, 1],
    'sine.in': [0.12, 0, 0.39, 0], 'sine.out': [0.61, 1, 0.88, 1], 'sine.inOut': [0.37, 0, 0.63, 1],
    'expo.in': [0.7, 0, 0.84, 0], 'expo.out': [0.16, 1, 0.3, 1], 'expo.inOut': [0.87, 0, 0.13, 1],
    'circ.in': [0.55, 0, 1, 0.45], 'circ.out': [0, 0.55, 0.45, 1], 'circ.inOut': [0.85, 0, 0.15, 1],
    'back.in': [0.36, 0, 0.66, -0.56], 'back.out': [0.34, 1.56, 0.64, 1], 'back.inOut': [0.68, -0.6, 0.32, 1.6],
  };
  return B[name] ?? [0.42, 0, 0.58, 1];
}
