export interface MenuItem {
  label: string;
  shortcut?: string;
  action?: () => void;
  enabled?: () => boolean;
  checked?: () => boolean;
}

export type MenuEntry = MenuItem | 'separator';

export interface Menu {
  label: string;
  items: MenuEntry[];
}

/** A desktop-style menu bar: click to open, hover to switch, Esc to close. */
export class MenuBar {
  private open: number | null = null;
  private readonly buttons: HTMLButtonElement[] = [];

  constructor(
    bar: HTMLElement,
    private readonly popup: HTMLElement,
    private readonly menus: Menu[],
  ) {
    menus.forEach((menu, i) => {
      const b = document.createElement('button');
      b.className = 'menubar-item';
      b.textContent = menu.label;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.open === i) this.close();
        else this.show(i);
      });
      b.addEventListener('mouseenter', () => {
        if (this.open !== null && this.open !== i) this.show(i);
      });
      this.buttons.push(b);
      bar.append(b);
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.open !== null && !popup.contains(e.target as Node) && !bar.contains(e.target as Node)) this.close();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.open !== null) {
        e.stopPropagation();
        this.close();
      }
    }, true);
    window.addEventListener('blur', () => this.close());
  }

  private show(index: number): void {
    this.open = index;
    this.buttons.forEach((b, i) => b.classList.toggle('open', i === index));
    const menu = this.menus[index];
    this.popup.replaceChildren();
    for (const entry of menu.items) {
      if (entry === 'separator') {
        this.popup.append(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
        continue;
      }
      const item = document.createElement('button');
      item.className = 'menu-item';
      const enabled = entry.enabled ? entry.enabled() : !!entry.action;
      item.disabled = !enabled;
      const check = entry.checked ? (entry.checked() ? '✓' : '') : '';
      item.innerHTML = `<span class="menu-check">${check}</span><span class="menu-label"></span><span class="menu-shortcut"></span>`;
      (item.querySelector('.menu-label') as HTMLElement).textContent = entry.label;
      (item.querySelector('.menu-shortcut') as HTMLElement).textContent = entry.shortcut ?? '';
      item.addEventListener('click', () => {
        this.close();
        entry.action?.();
      });
      this.popup.append(item);
    }
    const r = this.buttons[index].getBoundingClientRect();
    this.popup.style.left = `${r.left}px`;
    this.popup.style.top = `${r.bottom}px`;
    this.popup.hidden = false;
  }

  close(): void {
    this.open = null;
    this.popup.hidden = true;
    this.buttons.forEach((b) => b.classList.remove('open'));
  }
}
