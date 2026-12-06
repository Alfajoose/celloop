// Small DOM helpers for panels.

import { t } from './i18n';

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, unknown>> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = String(v);
    else if (k === 'html') e.innerHTML = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k in e && typeof v !== 'string') (e as unknown as Record<string, unknown>)[k] = v;
    else e.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

export function section(title: string, ...children: (Node | null | false)[]): HTMLElement {
  const d = h('details', { class: 'section', open: true }, h('summary', {}, t(title)));
  d.append(h('div', { class: 'section-body' }, ...children));
  return d;
}

export function row(label: string, ...children: Node[]): HTMLElement {
  return h('label', { class: 'field' }, h('span', {}, t(label)), ...children);
}

export function num(value: number, onChange: (v: number) => void, opts: { min?: number; max?: number; step?: number; title?: string } = {}): HTMLInputElement {
  const i = h('input', { type: 'number', value: String(Math.round(value * 100) / 100), step: String(opts.step ?? 1), title: opts.title ?? '' });
  if (opts.min !== undefined) i.min = String(opts.min);
  if (opts.max !== undefined) i.max = String(opts.max);
  i.addEventListener('change', () => {
    const v = Number(i.value);
    if (Number.isFinite(v)) onChange(Math.min(opts.max ?? Infinity, Math.max(opts.min ?? -Infinity, v)));
  });
  i.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') i.blur();
    e.stopPropagation();
  });
  return i;
}

export function text(value: string, onChange: (v: string) => void, placeholder = ''): HTMLInputElement {
  const i = h('input', { type: 'text', value, placeholder });
  i.addEventListener('change', () => onChange(i.value));
  i.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') i.blur();
    e.stopPropagation();
  });
  return i;
}

export function color(value: string, onChange: (v: string) => void, onInput?: (v: string) => void): HTMLInputElement {
  const i = h('input', { type: 'color', value: toHex6(value) });
  i.addEventListener('change', () => onChange(i.value));
  if (onInput) i.addEventListener('input', () => onInput(i.value));
  return i;
}

export function select<T extends string>(value: T, options: [T, string][], onChange: (v: T) => void): HTMLSelectElement {
  const s = h('select');
  for (const [v, l] of options) s.append(h('option', { value: v }, t(l)));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value as T));
  return s;
}

export function check(label: string, value: boolean, onChange: (v: boolean) => void, title = ''): HTMLElement {
  const i = h('input', { type: 'checkbox' });
  i.checked = value;
  i.addEventListener('change', () => onChange(i.checked));
  return h('label', { class: 'check', title }, i, h('span', {}, t(label)));
}

export function slider(label: string, value: number, min: number, max: number, onChange: (v: number) => void, step = 1, unit = ''): HTMLElement {
  const b = h('b', {}, `${value}${unit}`);
  const i = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
  i.addEventListener('input', () => (b.textContent = `${i.value}${unit}`));
  i.addEventListener('change', () => onChange(Number(i.value)));
  return h('div', { class: 'slider' }, h('div', { class: 'slider-head' }, h('span', {}, t(label)), b), i);
}

export function button(label: string, onClick: () => void, opts: { title?: string; cls?: string; html?: string } = {}): HTMLButtonElement {
  const b = h('button', { class: opts.cls ?? 'btn', title: opts.title ?? '' });
  if (opts.html) b.innerHTML = opts.html;
  else b.textContent = t(label);
  b.addEventListener('click', onClick);
  return b;
}

export function segmented<T extends string>(value: T, options: [T, string][], onChange: (v: T) => void): HTMLElement {
  const d = h('div', { class: 'segmented' });
  for (const [v, l] of options) {
    const b = h('button', { class: v === value ? 'active' : '' }, t(l));
    b.addEventListener('click', () => onChange(v));
    d.append(b);
  }
  return d;
}

export function toHex6(c: string): string {
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (/^#[0-9a-f]{3}$/i.test(c)) return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
  if (/^#[0-9a-f]{8}$/i.test(c)) return c.slice(0, 7);
  return '#000000';
}

export const hint = (s: string): HTMLElement => h('p', { class: 'hint' }, t(s));
