// Desktop-style menu bar and context menus with submenus.

import { t } from './i18n';

export interface MenuItem {
  label: string;
  /** Show the label as it is (document names, file paths): never translated. */
  raw?: boolean;
  shortcut?: string;
  action?: () => void;
  enabled?: () => boolean;
  checked?: () => boolean;
  submenu?: MenuEntry[] | (() => MenuEntry[]);
}

export type MenuEntry = MenuItem | 'separator';

export interface Menu {
  label: string;
  items: MenuEntry[] | (() => MenuEntry[]);
}

const resolve = (items: MenuEntry[] | (() => MenuEntry[])): MenuEntry[] => (typeof items === 'function' ? items() : items);

/** A stack of popup panels (menu + open submenus). */
class PopupStack {
  private panels: HTMLElement[] = [];
  onClose: () => void = () => {};

  constructor() {
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (this.panels.length && !this.panels.some((p) => p.contains(e.target as Node))) this.close();
      },
      true,
    );
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && this.panels.length) {
          e.stopPropagation();
          e.preventDefault();
          this.close();
        }
      },
      true,
    );
    window.addEventListener('blur', () => this.close());
  }

  get open(): boolean {
    return this.panels.length > 0;
  }

  show(items: MenuEntry[], x: number, y: number, depth = 0): void {
    this.panels.splice(depth).forEach((p) => p.remove());
    const panel = document.createElement('div');
    panel.className = 'menu-popup';
    panel.setAttribute('role', 'menu');
    for (const entry of items) {
      if (entry === 'separator') {
        panel.append(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
        continue;
      }
      const item = document.createElement('button');
      item.className = 'menu-item';
      item.setAttribute('role', 'menuitem');
      const enabled = entry.submenu ? true : entry.enabled ? entry.enabled() : !!entry.action;
      item.disabled = !enabled;
      const check = document.createElement('span');
      check.className = 'menu-check';
      check.textContent = entry.checked?.() ? '✓' : '';
      const label = document.createElement('span');
      label.className = 'menu-label';
      label.textContent = entry.raw ? entry.label : t(entry.label);
      const sc = document.createElement('span');
      sc.className = 'menu-shortcut';
      sc.textContent = entry.submenu ? '▸' : (entry.shortcut ?? '');
      item.append(check, label, sc);
      if (entry.submenu) {
        const open = () => {
          const r = item.getBoundingClientRect();
          this.show(resolve(entry.submenu as MenuEntry[]), r.right - 2, r.top - 4, depth + 1);
        };
        item.addEventListener('mouseenter', open);
        item.addEventListener('click', open);
      } else {
        item.addEventListener('mouseenter', () => this.panels.splice(depth + 1).forEach((p) => p.remove()));
        item.addEventListener('click', () => {
          this.close();
          entry.action?.();
        });
      }
      panel.append(item);
    }
    document.body.append(panel);
    // Keep on screen.
    const r = panel.getBoundingClientRect();
    const left = x + r.width > window.innerWidth ? Math.max(0, (depth ? x - r.width - (this.panels[depth - 1]?.offsetWidth ?? 0) + 4 : window.innerWidth - r.width - 4)) : x;
    const top = y + r.height > window.innerHeight ? Math.max(0, window.innerHeight - r.height - 4) : y;
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    this.panels.push(panel);
  }

  close(): void {
    if (!this.panels.length) return;
    this.panels.forEach((p) => p.remove());
    this.panels = [];
    this.onClose();
  }
}

let stackInstance: PopupStack | null = null;
/** Created on first use so importing this module needs no DOM. */
const popups = (): PopupStack => (stackInstance ??= new PopupStack());

export function showContextMenu(items: MenuEntry[], x: number, y: number): void {
  popups().close();
  popups().show(items, x, y);
}

/** Menu bar: click to open, hover to switch while open, Esc to close. */
export class MenuBar {
  private openIndex: number | null = null;
  private readonly buttons: HTMLButtonElement[] = [];

  constructor(
    bar: HTMLElement,
    private readonly menus: Menu[],
  ) {
    popups().onClose = () => {
      this.openIndex = null;
      this.buttons.forEach((b) => b.classList.remove('open'));
    };
    menus.forEach((menu, i) => {
      const b = document.createElement('button');
      b.className = 'menubar-item';
      b.textContent = t(menu.label);
      b.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        if (this.openIndex === i) popups().close();
        else this.show(i);
      });
      b.addEventListener('mouseenter', () => {
        if (this.openIndex !== null && this.openIndex !== i) this.show(i);
      });
      this.buttons.push(b);
      bar.append(b);
    });
  }

  /** Redraw the menu titles (after the interface language changes). */
  relabel(): void {
    this.buttons.forEach((b, i) => (b.textContent = t(this.menus[i].label)));
  }

  private show(index: number): void {
    popups().close();
    this.openIndex = index;
    this.buttons.forEach((b, i) => b.classList.toggle('open', i === index));
    const r = this.buttons[index].getBoundingClientRect();
    popups().show(resolve(this.menus[index].items), r.left, r.bottom);
    popups().onClose = () => {
      this.openIndex = null;
      this.buttons.forEach((b) => b.classList.remove('open'));
    };
  }
}
