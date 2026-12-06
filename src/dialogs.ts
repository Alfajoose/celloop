// Modal dialogs built from simple field descriptions.

import { t } from './i18n';

export type Field =
  | { key: string; label: string; type: 'text'; value: string }
  | { key: string; label: string; type: 'number'; value: number; min?: number; max?: number; step?: number }
  | { key: string; label: string; type: 'select'; value: string; options: [string, string][] }
  | { key: string; label: string; type: 'checkbox'; value: boolean }
  | { key: string; label: string; type: 'color'; value: string }
  | { key: string; label: string; type: 'textarea'; value: string };

export type FormValues = Record<string, string | number | boolean>;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

/** Show a modal form. Resolves with the values, or null when cancelled. */
export function showForm(title: string, fields: Field[], ok = 'OK', note?: string): Promise<FormValues | null> {
  return new Promise((resolve) => {
    const dlg = el('dialog', 'form-dialog');
    const form = el('form');
    form.method = 'dialog';
    // Values are clamped on submit; browser step validation would silently block it.
    form.noValidate = true;
    form.append(el('h2', '', t(title)));
    if (note) form.append(el('p', 'muted', note));
    const inputs = new Map<string, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>();
    for (const f of fields) {
      const row = el('label', `form-row ${f.type}`);
      row.append(el('span', '', t(f.label)));
      let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
      if (f.type === 'select') {
        const s = el('select');
        for (const [v, l] of f.options) {
          const o = el('option', '', t(l));
          o.value = v;
          s.append(o);
        }
        s.value = f.value;
        input = s;
      } else if (f.type === 'textarea') {
        const t = el('textarea');
        t.value = f.value;
        t.rows = 6;
        t.spellcheck = false;
        input = t;
      } else {
        const i = el('input');
        i.type = f.type;
        if (f.type === 'checkbox') i.checked = f.value;
        else i.value = String(f.value);
        if (f.type === 'number') {
          if (f.min !== undefined) i.min = String(f.min);
          if (f.max !== undefined) i.max = String(f.max);
          i.step = String(f.step ?? 1);
        }
        input = i;
      }
      inputs.set(f.key, input);
      row.append(input);
      form.append(row);
    }
    const buttons = el('div', 'form-buttons');
    const cancel = el('button', 'btn', t('Cancel'));
    cancel.type = 'button';
    cancel.value = 'cancel';
    const okBtn = el('button', 'btn primary', t(ok));
    okBtn.value = 'ok';
    buttons.append(cancel, okBtn);
    form.append(buttons);
    dlg.append(form);
    document.body.append(dlg);

    let result: FormValues | null = null;
    cancel.addEventListener('click', () => dlg.close());
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      result = {};
      for (const f of fields) {
        const i = inputs.get(f.key);
        if (!i) continue;
        if (f.type === 'checkbox') result[f.key] = (i as HTMLInputElement).checked;
        else if (f.type === 'number') {
          const n = Number(i.value);
          result[f.key] = Number.isFinite(n) ? Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, n)) : f.value;
        } else result[f.key] = i.value;
      }
      dlg.close();
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(result);
    });
    dlg.addEventListener('keydown', (e) => e.stopPropagation());
    dlg.showModal();
    const first = inputs.values().next().value;
    if (first instanceof HTMLInputElement && first.type === 'text') first.select();
  });
}

export async function prompt(title: string, label: string, value: string): Promise<string | null> {
  const r = await showForm(title, [{ key: 'v', label, type: 'text', value }]);
  return r ? String(r.v) : null;
}

export function confirmDialog(title: string, message: string, ok = 'OK'): Promise<boolean> {
  return showForm(title, [], ok, message).then((r) => r !== null);
}
