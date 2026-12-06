// React versions of the panel controls in ui.ts. They render the same markup
// and class names, so React panels look exactly like the others.

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { t } from '../i18n';
import { toHex6 } from '../ui';

export function Section({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <details className="section" open>
      <summary>{t(title)}</summary>
      <div className="section-body">{children}</div>
    </details>
  );
}

export function Row({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <label className="field">
      <span>{t(label)}</span>
      {children}
    </label>
  );
}

export const Hint = ({ children }: { children: ReactNode }) => <p className="hint">{typeof children === 'string' ? t(children) : children}</p>;

export function Button({ children, onClick, title }: { children: ReactNode; onClick: () => void; title?: string }) {
  return (
    <button className="btn" title={title ?? ''} onClick={onClick}>
      {typeof children === 'string' ? t(children) : children}
    </button>
  );
}

export function Select<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {t(l)}
        </option>
      ))}
    </select>
  );
}

export function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>{t(label)}</span>
    </label>
  );
}

/** The DOM `change` event (fires when a slider is released or a colour picker closes); React's onChange fires on every input. */
function useCommit(ref: RefObject<HTMLInputElement | null>, fn: (v: string) => void) {
  const cb = useRef(fn);
  cb.current = fn;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = () => cb.current(el.value);
    el.addEventListener('change', on);
    return () => el.removeEventListener('change', on);
  }, [ref]);
}

/** Commits on release (like the other panels), so one drag is one undo step. */
export function Slider({ label, value, min, max, step = 1, unit = '', onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void }) {
  const [live, setLive] = useState(value);
  useEffect(() => {
    setLive(value);
  }, [value]);
  const ref = useRef<HTMLInputElement>(null);
  useCommit(ref, (v) => onChange(Number(v)));
  return (
    <div className="slider">
      <div className="slider-head">
        <span>{t(label)}</span>
        <b>
          {live}
          {unit}
        </b>
      </div>
      <input ref={ref} type="range" min={min} max={max} step={step} value={live} onChange={(e) => setLive(Number(e.target.value))} />
    </div>
  );
}

export function ColorInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [live, setLive] = useState(toHex6(value));
  useEffect(() => {
    setLive(toHex6(value));
  }, [value]);
  const ref = useRef<HTMLInputElement>(null);
  useCommit(ref, onChange);
  return <input ref={ref} type="color" value={live} onChange={(e) => setLive(e.target.value)} />;
}
