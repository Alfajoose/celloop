// Dockable panels: tabbed groups in the right-hand dock that can be
// collapsed, regrouped by dragging tabs, torn off into floating windows,
// or shrunk to an icon strip. The layout is remembered between sessions.

import { t as tr } from './i18n';
import { icon } from './icons';

export interface PanelDef {
  id: string;
  title: string;
  icon: string;
  el: HTMLElement;
  /** Called when the panel becomes visible or the editor changes. */
  update(): void;
}

interface Group {
  id: string;
  tabs: string[];
  active: string;
  collapsed: boolean;
  float?: { x: number; y: number; w: number; h: number };
  flex?: number;
}

interface Layout {
  groups: Group[];
  icons: boolean;
}

const STORE = 'celloop.workspace.v2';

export const DEFAULT_LAYOUT: Layout = {
  icons: false,
  groups: [
    { id: 'g1', tabs: ['properties', 'library', 'assets'], active: 'properties', collapsed: false, flex: 3 },
    { id: 'g2', tabs: ['color', 'swatches', 'align', 'transform', 'effects', 'info'], active: 'color', collapsed: false, flex: 2 },
    { id: 'g3', tabs: ['framepicker', 'motion', 'actions', 'output', 'history', 'scene'], active: 'history', collapsed: false, flex: 2 },
  ],
};

let gid = 10;

export class Dock {
  private panels = new Map<string, PanelDef>();
  private layout: Layout;
  private dragTab: { id: string; ghost: HTMLElement } | null = null;
  onLayout: () => void = () => {};

  constructor(private readonly root: HTMLElement) {
    try {
      this.layout = JSON.parse(localStorage.getItem(STORE) ?? 'null') ?? structuredClone(DEFAULT_LAYOUT);
    } catch {
      this.layout = structuredClone(DEFAULT_LAYOUT);
    }
  }

  add(p: PanelDef): void {
    this.panels.set(p.id, p);
  }

  /** Call after all panels are added. */
  start(): void {
    // Drop unknown panels from the saved layout; add new ones to the last group.
    const known = new Set(this.panels.keys());
    for (const g of this.layout.groups) {
      g.tabs = g.tabs.filter((t) => known.has(t));
      if (!g.tabs.includes(g.active)) g.active = g.tabs[0];
    }
    this.layout.groups = this.layout.groups.filter((g) => g.tabs.length);
    const placed = new Set(this.layout.groups.flatMap((g) => g.tabs));
    const hidden: string[] = (JSON.parse(localStorage.getItem(`${STORE}.hidden`) ?? '[]') as string[]).filter((id) => known.has(id));
    for (const id of known) {
      if (placed.has(id) || hidden.includes(id)) continue;
      if (!this.layout.groups.length) this.layout.groups.push({ id: `g${gid++}`, tabs: [], active: id, collapsed: false });
      this.layout.groups[this.layout.groups.length - 1].tabs.push(id);
    }
    this.build();
  }

  isOpen(id: string): boolean {
    return this.layout.groups.some((g) => g.tabs.includes(id));
  }

  isVisible(id: string): boolean {
    return this.layout.groups.some((g) => g.active === id && !g.collapsed) && (!this.layout.icons || this.layout.groups.some((g) => g.float && g.active === id));
  }

  /** Show (and focus) a panel, opening it if closed. */
  show(id: string): void {
    let g = this.layout.groups.find((x) => x.tabs.includes(id));
    if (!g) {
      g = this.layout.groups.find((x) => !x.float) ?? { id: `g${gid++}`, tabs: [], active: id, collapsed: false };
      if (!this.layout.groups.includes(g)) this.layout.groups.push(g);
      g.tabs.push(id);
    }
    g.active = id;
    g.collapsed = false;
    if (this.layout.icons && !g.float) this.layout.icons = false;
    this.save();
    this.build();
  }

  toggle(id: string): void {
    if (this.isOpen(id)) this.close(id);
    else this.show(id);
  }

  close(id: string): void {
    for (const g of this.layout.groups) {
      g.tabs = g.tabs.filter((t) => t !== id);
      if (g.active === id) g.active = g.tabs[0];
    }
    this.layout.groups = this.layout.groups.filter((g) => g.tabs.length);
    const hidden = new Set(JSON.parse(localStorage.getItem(`${STORE}.hidden`) ?? '[]') as string[]);
    hidden.add(id);
    localStorage.setItem(`${STORE}.hidden`, JSON.stringify([...hidden]));
    this.save();
    this.build();
  }

  get iconMode(): boolean {
    return this.layout.icons;
  }

  setIconMode(on: boolean): void {
    this.layout.icons = on;
    this.save();
    this.build();
  }

  reset(): void {
    this.layout = structuredClone(DEFAULT_LAYOUT);
    localStorage.removeItem(`${STORE}.hidden`);
    this.save();
    this.start();
  }

  panelIds(): { id: string; title: string }[] {
    return [...this.panels.values()].map((p) => ({ id: p.id, title: p.title }));
  }

  private save(): void {
    localStorage.setItem(STORE, JSON.stringify(this.layout));
    const open = new Set(this.layout.groups.flatMap((g) => g.tabs));
    const hidden = [...this.panels.keys()].filter((id) => !open.has(id));
    localStorage.setItem(`${STORE}.hidden`, JSON.stringify(hidden));
  }

  /** Redraw tabs and titles (after the interface language changes). */
  relabel(): void {
    this.build();
  }

  /** Update visible panels. */
  refresh(): void {
    for (const g of this.layout.groups) {
      if (g.collapsed || (this.layout.icons && !g.float)) continue;
      this.panels.get(g.active)?.update();
    }
  }

  private build(): void {
    document.querySelectorAll('.float-group').forEach((e) => e.remove());
    this.root.replaceChildren();
    this.root.classList.toggle('icons', this.layout.icons);
    const strip = document.createElement('div');
    strip.className = 'dock-top';
    const collapseBtn = document.createElement('button');
    collapseBtn.className = 'icon-btn small';
    collapseBtn.title = tr(this.layout.icons ? 'Expand panels' : 'Collapse to icons');
    collapseBtn.innerHTML = icon(this.layout.icons ? 'expand' : 'collapse', 14);
    collapseBtn.addEventListener('click', () => this.setIconMode(!this.layout.icons));
    strip.append(collapseBtn);
    this.root.append(strip);

    if (this.layout.icons) {
      for (const g of this.layout.groups.filter((x) => !x.float)) {
        const col = document.createElement('div');
        col.className = 'dock-icons';
        for (const t of g.tabs) {
          const p = this.panels.get(t);
          if (!p) continue;
          const b = document.createElement('button');
          b.className = 'dock-icon';
          b.title = tr(p.title);
          b.innerHTML = icon(p.icon, 18);
          b.addEventListener('click', () => this.popout(t, b));
          col.append(b);
        }
        this.root.append(col);
      }
    } else {
      for (const g of this.layout.groups.filter((x) => !x.float)) this.root.append(this.groupEl(g));
    }
    for (const g of this.layout.groups.filter((x) => x.float)) document.body.append(this.groupEl(g));
    this.refresh();
    this.onLayout();
  }

  /** In icon mode: show one panel as a flyout next to the strip. */
  private popout(id: string, anchor: HTMLElement): void {
    document.querySelectorAll('.dock-flyout').forEach((e) => e.remove());
    const p = this.panels.get(id);
    if (!p) return;
    const fly = document.createElement('div');
    fly.className = 'dock-flyout';
    const r = anchor.getBoundingClientRect();
    fly.style.top = `${Math.min(r.top, window.innerHeight - 420)}px`;
    fly.style.right = `${window.innerWidth - r.left + 4}px`;
    const head = document.createElement('div');
    head.className = 'dock-tabs';
    head.innerHTML = `<span class="dock-tab active">${tr(p.title)}</span>`;
    fly.append(head, p.el);
    document.body.append(fly);
    p.update();
    const close = (e: PointerEvent) => {
      if (fly.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
      fly.remove();
      document.removeEventListener('pointerdown', close, true);
    };
    document.addEventListener('pointerdown', close, true);
  }

  private groupEl(g: Group): HTMLElement {
    const el = document.createElement('section');
    el.className = `dock-group${g.collapsed ? ' collapsed' : ''}${g.float ? ' float-group' : ''}`;
    el.dataset.group = g.id;
    if (g.float) {
      Object.assign(el.style, { left: `${g.float.x}px`, top: `${g.float.y}px`, width: `${g.float.w}px`, height: g.collapsed ? 'auto' : `${g.float.h}px` });
      new ResizeObserver(() => {
        if (!g.float || g.collapsed) return;
        g.float.w = el.offsetWidth;
        g.float.h = el.offsetHeight;
        this.save();
      }).observe(el);
    } else if (g.flex) el.style.flex = g.collapsed ? '0 0 auto' : `${g.flex} 1 0`;
    const tabs = document.createElement('div');
    tabs.className = 'dock-tabs';
    for (const t of g.tabs) {
      const p = this.panels.get(t);
      if (!p) continue;
      const b = document.createElement('button');
      b.className = `dock-tab${t === g.active ? ' active' : ''}`;
      b.textContent = tr(p.title);
      b.dataset.panel = t;
      b.addEventListener('click', () => {
        if (g.active === t && !g.collapsed) return;
        g.active = t;
        g.collapsed = false;
        this.save();
        this.build();
      });
      b.addEventListener('pointerdown', (e) => this.startTabDrag(e, t));
      tabs.append(b);
    }
    const spacer = document.createElement('div');
    spacer.className = 'dock-tabs-space';
    spacer.title = tr(g.float ? 'Drag to move · double-click to collapse' : 'Double-click to collapse');
    spacer.addEventListener('dblclick', () => {
      g.collapsed = !g.collapsed;
      this.save();
      this.build();
    });
    if (g.float) spacer.addEventListener('pointerdown', (e) => this.startFloatMove(e, g, el));
    tabs.append(spacer);
    const menu = document.createElement('button');
    menu.className = 'icon-btn small';
    menu.title = tr(g.float ? 'Dock this group' : g.collapsed ? 'Expand' : 'Collapse');
    menu.innerHTML = icon(g.float ? 'collapse' : g.collapsed ? 'down' : 'up', 12);
    menu.addEventListener('click', () => {
      if (g.float) {
        delete g.float;
        this.layout.groups = [...this.layout.groups.filter((x) => x !== g), g];
      } else g.collapsed = !g.collapsed;
      this.save();
      this.build();
    });
    tabs.append(menu);
    el.append(tabs);
    if (!g.collapsed) {
      const body = document.createElement('div');
      body.className = 'dock-body';
      const p = this.panels.get(g.active);
      if (p) body.append(p.el);
      el.append(body);
    }
    return el;
  }

  private startFloatMove(e: PointerEvent, g: Group, el: HTMLElement): void {
    if (!g.float) return;
    const f = g.float;
    const sx = e.clientX - f.x;
    const sy = e.clientY - f.y;
    const move = (ev: PointerEvent) => {
      f.x = Math.max(0, Math.min(window.innerWidth - 60, ev.clientX - sx));
      f.y = Math.max(0, Math.min(window.innerHeight - 30, ev.clientY - sy));
      el.style.left = `${f.x}px`;
      el.style.top = `${f.y}px`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      this.save();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  private startTabDrag(e: PointerEvent, id: string): void {
    const x0 = e.clientX;
    const y0 = e.clientY;
    let started = false;
    const move = (ev: PointerEvent) => {
      if (!started && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      if (!started) {
        started = true;
        const ghost = document.createElement('div');
        ghost.className = 'dock-ghost';
        ghost.textContent = tr(this.panels.get(id)?.title ?? id);
        document.body.append(ghost);
        this.dragTab = { id, ghost };
      }
      const gh = this.dragTab?.ghost;
      if (gh) {
        gh.style.left = `${ev.clientX + 8}px`;
        gh.style.top = `${ev.clientY + 8}px`;
      }
      document.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.dock-group, .dock');
      over?.classList.add('drop-target');
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));
      if (!started) return;
      this.dragTab?.ghost.remove();
      this.dragTab = null;
      this.dropTab(id, ev.clientX, ev.clientY);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  private dropTab(id: string, x: number, y: number): void {
    const target = document.elementFromPoint(x, y);
    const groupEl = target?.closest<HTMLElement>('.dock-group');
    const from = this.layout.groups.find((g) => g.tabs.includes(id));
    if (!from) return;
    const remove = () => {
      from.tabs = from.tabs.filter((t) => t !== id);
      if (from.active === id) from.active = from.tabs[0];
    };
    if (groupEl) {
      const to = this.layout.groups.find((g) => g.id === groupEl.dataset.group);
      if (!to || to === from) return;
      remove();
      to.tabs.push(id);
      to.active = id;
      to.collapsed = false;
    } else if (target?.closest('.dock')) {
      remove();
      this.layout.groups.push({ id: `g${gid++}`, tabs: [id], active: id, collapsed: false, flex: 2 });
    } else {
      // Tear off into a floating window.
      remove();
      this.layout.groups.push({ id: `g${gid++}`, tabs: [id], active: id, collapsed: false, float: { x: Math.max(0, x - 120), y: Math.max(0, y - 14), w: 280, h: 360 } });
    }
    this.layout.groups = this.layout.groups.filter((g) => g.tabs.length);
    this.save();
    this.build();
  }
}
