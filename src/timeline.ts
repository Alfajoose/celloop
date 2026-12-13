// Timeline panel: layer stack (folders, masks, guides, audio, camera,
// parenting) and the frame grid (scrubbing, keyframes, exposures, tween spans,
// onion skin range, labels, scripts, sound waveforms).

import { t } from './i18n';
import { tc } from './theme';
import type { App } from './app';
import { layerLocked, layerVisible } from './evaluate';
import * as F from './frames';
import { icon } from './icons';
import { showContextMenu, type MenuEntry } from './menubar';
import { clamp, createKeyframe, findItem, keyframeAt, keyframeIndexAt, type Layer, type LayerType, type Timeline as TL } from './model';
import { showForm } from './dialogs';

const ROW = 22;
const RULER_H = 24;

const TWEEN_COLORS: Record<string, string> = { classic: '#7d6ad6', shape: '#5d9e57', motion: '#c7923a' };

const TYPE_ICON: Record<LayerType, string> = {
  normal: 'layer',
  folder: 'folder',
  mask: 'mask',
  guide: 'guide',
  audio: 'audio',
  camera: 'camera',
};

export class TimelinePanel {
  private headRows: HTMLElement;
  private frames: HTMLElement;
  private spacer: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private counter: HTMLInputElement;
  private fpsInput: HTMLInputElement;
  private raf = 0;
  private drag:
    | { kind: 'scrub' }
    | { kind: 'select'; layer: string; start: number; startLayerIdx: number }
    | { kind: 'move-key'; layer: Layer; from: number; to: number; copy: boolean }
    | { kind: 'retime'; layer: Layer; key: number; end: number; to: number }
    | null = null;
  private layerDrag: { id: string; target: { id: string; where: 'above' | 'below' | 'into' } | null } | null = null;

  constructor(
    private readonly app: App,
    private readonly root: HTMLElement,
    private readonly commands: { run: (id: string) => void },
  ) {
    root.innerHTML = `
      <div class="tl-bar">
        <div class="tl-group">
          <button class="tl-btn" data-cmd="timeline.newLayer" title="New Layer">${icon('layer-add', 16)}</button>
          <button class="tl-btn" data-cmd="timeline.newFolder" title="New Folder">${icon('folder-add', 16)}</button>
          <button class="tl-btn" data-cmd="timeline.newCamera" title="Add Camera">${icon('camera', 16)}</button>
          <button class="tl-btn" data-cmd="timeline.deleteLayer" title="Delete Layer">${icon('trash', 16)}</button>
        </div>
        <div class="tl-group tl-center">
          <button class="tl-btn" data-cmd="control.first" title="Go to first frame (Home)">${icon('first', 16)}</button>
          <button class="tl-btn" data-cmd="control.prev" title="Previous frame (,)">${icon('prev', 16)}</button>
          <button class="tl-btn play" data-cmd="control.play" title="Play (Enter)">${icon('play', 16)}</button>
          <button class="tl-btn" data-cmd="control.next" title="Next frame (.)">${icon('next', 16)}</button>
          <button class="tl-btn" data-cmd="control.last" title="Go to last frame (End)">${icon('last', 16)}</button>
          <button class="tl-btn" data-cmd="control.loop" data-toggle="loop" title="Loop playback">${icon('loop', 16)}</button>
          <label class="tl-counter" title="Current frame"><input class="tl-num" id="tl-frame" type="number" min="1"/></label>
          <label class="tl-counter" title="Frame rate"><input class="tl-num" id="tl-fps" type="number" min="1" max="120"/><sup>fps</sup></label>
          <span class="tl-time" id="tl-time"></span>
        </div>
        <div class="tl-group">
          <button class="tl-btn" data-cmd="view.onion" data-toggle="onion" title="Onion skin">${icon('onion', 16)}</button>
          <button class="tl-btn" data-cmd="view.editMultiple" data-toggle="editMultiple" title="Edit multiple frames">${icon('multi', 16)}</button>
          <button class="tl-btn" data-cmd="insert.keyframe" title="Insert Keyframe (F6)">${icon('key', 16)}</button>
          <button class="tl-btn" data-cmd="insert.blankKeyframe" title="Insert Blank Keyframe (F7)">${icon('key-blank', 16)}</button>
          <button class="tl-btn" data-cmd="insert.frame" title="Insert Frame (F5)">${icon('frame-add', 16)}</button>
          <button class="tl-btn" data-cmd="insert.classicTween" title="Create Classic Tween">${icon('tween', 16)}</button>
          <input type="range" class="tl-zoom" id="tl-zoom" min="6" max="40" title="Frame width"/>
        </div>
      </div>
      <div class="tl-body">
        <div class="tl-heads">
          <div class="tl-heads-top">
            <span class="tl-heads-title">${icon('layers', 14)} ${t('Layers')}</span>
            <button class="tl-col" data-all="visible" title="Show/hide all layers">${icon('eye', 14)}</button>
            <button class="tl-col" data-all="locked" title="Lock/unlock all layers">${icon('lock', 14)}</button>
            <button class="tl-col" data-all="outline" title="Outlines for all layers">${icon('outline', 14)}</button>
          </div>
          <div class="tl-head-rows"></div>
        </div>
        <div class="tl-frames-wrap">
          <div class="tl-frames"><div class="tl-spacer"></div></div>
          <canvas class="tl-canvas"></canvas>
        </div>
      </div>`;
    this.headRows = root.querySelector('.tl-head-rows') as HTMLElement;
    this.frames = root.querySelector('.tl-frames') as HTMLElement;
    this.spacer = root.querySelector('.tl-spacer') as HTMLElement;
    this.canvas = root.querySelector('.tl-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d') as CanvasRenderingContext2D;
    this.counter = root.querySelector('#tl-frame') as HTMLInputElement;
    this.fpsInput = root.querySelector('#tl-fps') as HTMLInputElement;

    root.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((b) => b.addEventListener('click', () => commands.run(b.dataset.cmd as string)));
    this.counter.addEventListener('change', () => app.setFrame(Number(this.counter.value) - 1));
    this.fpsInput.addEventListener('change', () => {
      const v = clamp(Math.round(Number(this.fpsInput.value) || 24), 1, 120);
      app.edit('Frame Rate', () => (app.doc.fps = v));
    });
    const zoom = root.querySelector('#tl-zoom') as HTMLInputElement;
    zoom.value = String(app.frameWidth);
    zoom.addEventListener('input', () => {
      app.frameWidth = Number(zoom.value);
      this.render();
    });
    root.querySelectorAll<HTMLButtonElement>('[data-all]').forEach((b) =>
      b.addEventListener('click', () => {
        const key = b.dataset.all as 'visible' | 'locked' | 'outline';
        const layers = app.timeline.layers;
        const on = key === 'visible' ? layers.some((l) => !l.visible) : !layers.every((l) => l[key]);
        app.edit(key === 'visible' ? 'Show/Hide All' : key === 'locked' ? 'Lock/Unlock All' : 'Outlines', () => layers.forEach((l) => (l[key] = on)));
      }),
    );

    this.frames.addEventListener('scroll', () => {
      this.headRows.scrollTop = this.frames.scrollTop;
      this.draw();
    });
    this.headRows.addEventListener('wheel', (e) => {
      this.frames.scrollTop += e.deltaY;
      e.preventDefault();
    }, { passive: false });
    new ResizeObserver(() => this.render()).observe(this.frames);
    this.bindFrames();
    this.headRows.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const row = (e.target as HTMLElement).closest<HTMLElement>('.tl-head');
      const layer = row && app.findLayer(row.dataset.id as string);
      if (layer) {
        app.setLayer(layer.id);
        this.layerMenu(layer, e.clientX, e.clientY);
      }
    });
    this.headRows.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('application/x-celloop-item')) e.preventDefault();
    });

    app.on((kind) => {
      if (kind === 'output') return;
      if (kind === 'frame') this.updateCounter();
      this.schedule(kind !== 'frame');
    });
    this.render();
  }

  // --- Rows ------------------------------------------------------------------

  /** Layers top to bottom, hiding the contents of collapsed folders. */
  rows(): Layer[] {
    const tl = this.app.timeline;
    const out: Layer[] = [];
    const hidden = (l: Layer): boolean => {
      for (let f = tl.layers.find((x) => x.id === l.folderId); f; f = tl.layers.find((x) => x.id === f?.folderId)) if (f.collapsed) return true;
      return false;
    };
    for (let i = tl.layers.length - 1; i >= 0; i--) if (!hidden(tl.layers[i])) out.push(tl.layers[i]);
    return out;
  }

  private depth(l: Layer): number {
    const tl = this.app.timeline;
    let d = 0;
    for (let f = tl.layers.find((x) => x.id === l.folderId); f && d < 16; f = tl.layers.find((x) => x.id === f?.folderId)) d++;
    if (l.maskId || l.guideId) d++;
    return d;
  }

  private schedule(full: boolean): void {
    if (full) this.headsDirty = true;
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.headsDirty) this.render();
      else this.draw();
    });
  }
  private headsDirty = true;

  private updateCounter(): void {
    const app = this.app;
    if (document.activeElement !== this.counter) this.counter.value = String(app.frame + 1);
    const secs = app.frame / app.doc.fps;
    (this.root.querySelector('#tl-time') as HTMLElement).textContent = `${secs.toFixed(1)}s`;
    this.ensureVisible();
  }

  private ensureVisible(): void {
    const fw = this.app.frameWidth;
    const x = this.app.frame * fw;
    const f = this.frames;
    if (x < f.scrollLeft) f.scrollLeft = x - fw * 2;
    else if (x + fw > f.scrollLeft + f.clientWidth) f.scrollLeft = x - f.clientWidth + fw * 4;
  }

  render(): void {
    this.headsDirty = false;
    const app = this.app;
    const rows = this.rows();
    this.headRows.replaceChildren(...rows.map((l) => this.head(l)));
    const pad = document.createElement('div');
    pad.style.height = '40px';
    this.headRows.append(pad);
    const tl = app.timeline;
    const total = Math.max(tl.frameCount + 60, Math.ceil(this.frames.clientWidth / app.frameWidth) + 1);
    this.spacer.style.width = `${total * app.frameWidth}px`;
    this.spacer.style.height = `${RULER_H + rows.length * ROW + 40}px`;
    this.counter.max = String(tl.frameCount);
    if (document.activeElement !== this.fpsInput) this.fpsInput.value = String(app.doc.fps);
    this.root.querySelectorAll<HTMLButtonElement>('[data-toggle]').forEach((b) => {
      const key = b.dataset.toggle as 'loop' | 'onion' | 'editMultiple';
      b.classList.toggle('on', !!app[key]);
    });
    const play = this.root.querySelector('.tl-btn.play') as HTMLElement;
    play.innerHTML = icon(app.playing ? 'pause' : 'play', 16);
    this.updateCounter();
    this.draw();
  }

  private head(l: Layer): HTMLElement {
    const app = this.app;
    const tl = app.timeline;
    const row = document.createElement('div');
    row.className = 'tl-head';
    row.dataset.id = l.id;
    if (l.id === app.layerId) row.classList.add('active');
    if (l.type !== 'normal') row.classList.add(`type-${l.type}`);
    row.style.paddingLeft = `${4 + this.depth(l) * 14}px`;
    const parent = tl.layers.find((x) => x.id === l.parentId);
    const masked = l.maskId && tl.layers.some((x) => x.id === l.maskId && x.type === 'mask');
    const typeIcon = l.type === 'folder' ? (l.collapsed ? 'folder' : 'folder-open') : masked ? 'masked' : TYPE_ICON[l.type];
    row.innerHTML = `
      ${l.type === 'folder' ? `<button class="tl-twisty" title="Expand/collapse">${l.collapsed ? '▸' : '▾'}</button>` : ''}
      <span class="tl-type" title="${l.type} layer">${icon(typeIcon, 14)}</span>
      <span class="tl-name"></span>
      <button class="tl-icon parent ${parent ? 'on' : ''}" title="${parent ? `Parent: ${parent.name}` : 'Set parent layer'}">${icon('parent', 13)}</button>
      <button class="tl-icon vis ${l.visible ? '' : 'on'}" title="Show/hide">${icon(l.visible ? 'dot' : 'eye-off', 13)}</button>
      <button class="tl-icon lock ${l.locked ? 'on' : ''}" title="Lock/unlock">${icon(l.locked ? 'lock' : 'dot', 13)}</button>
      <button class="tl-icon outline" title="Show as outlines" style="color:${l.color}">${l.outline ? icon('outline', 13) : '<span class="swatch"></span>'}</button>`;
    (row.querySelector('.outline .swatch') as HTMLElement | null)?.style.setProperty('background', l.color);
    (row.querySelector('.tl-name') as HTMLElement).textContent = l.name;
    if (layerLocked(tl, l) && !l.locked) row.classList.add('inherited-lock');
    if (!layerVisible(tl, l) && l.visible) row.classList.add('inherited-hidden');

    const toggle = (key: 'visible' | 'locked' | 'outline', label: string) => (e: Event) => {
      e.stopPropagation();
      app.edit(label, () => (l[key] = !l[key]));
    };
    row.querySelector('.vis')?.addEventListener('click', toggle('visible', 'Show/Hide Layer'));
    row.querySelector('.lock')?.addEventListener('click', toggle('locked', 'Lock/Unlock Layer'));
    row.querySelector('.outline')?.addEventListener('click', toggle('outline', 'Layer Outline'));
    row.querySelector('.tl-twisty')?.addEventListener('click', (e) => {
      e.stopPropagation();
      l.collapsed = !l.collapsed;
      this.render();
    });
    row.querySelector('.parent')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      showContextMenu(
        [
          { label: 'No parent', checked: () => !l.parentId, action: () => F.setLayerParent(app, l, null) },
          'separator',
          ...tl.layers
            .filter((x) => x.id !== l.id && (x.type === 'normal' || x.type === 'guide'))
            .reverse()
            .map((x) => ({ label: x.name, checked: () => l.parentId === x.id, action: () => F.setLayerParent(app, l, x.id) })),
        ],
        r.left,
        r.bottom,
      );
    });
    row.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button, input')) return;
      app.setLayer(l.id);
      app.s.frameSel = null;
      this.startLayerDrag(l, e);
    });
    row.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      if ((e.target as HTMLElement).closest('.tl-type')) return void this.layerProperties(l);
      this.rename(row, l);
    });
    // Drop a sound from the library onto a layer.
    row.addEventListener('drop', (e) => {
      const id = e.dataTransfer?.getData('application/x-celloop-item');
      const item = id ? findItem(app.doc, id) : undefined;
      if (item?.kind !== 'sound') return;
      e.preventDefault();
      this.attachSound(l, item.id);
    });
    return row;
  }

  attachSound(layer: Layer, assetId: string): void {
    const app = this.app;
    const tl = app.timeline;
    app.edit('Add Sound', () => {
      let target = layer;
      if (layer.type !== 'audio') {
        target = app.addLayer('audio');
      }
      const kf = keyframeAt(target, app.frame) ?? (() => {
        const k = createKeyframe(app.frame);
        target.keyframes.push(k);
        target.keyframes.sort((a, b) => a.frame - b.frame);
        return k;
      })();
      kf.sound = { assetId, sync: 'stream', loops: 1 };
      const item = findItem(app.doc, assetId);
      if (item?.kind === 'sound') tl.frameCount = Math.max(tl.frameCount, app.frame + Math.ceil(item.duration * app.doc.fps));
    });
  }

  private rename(row: HTMLElement, l: Layer): void {
    const name = row.querySelector('.tl-name') as HTMLElement;
    const input = document.createElement('input');
    input.className = 'tl-rename';
    input.value = l.name;
    name.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      if (ok && v && v !== l.name) this.app.edit('Rename Layer', () => (l.name = v));
      else this.render();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }

  private startLayerDrag(l: Layer, e: PointerEvent): void {
    const startY = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientY - startY) < 4) return;
      moved = true;
      const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('.tl-head');
      this.headRows.querySelectorAll('.drop-above, .drop-below, .drop-into').forEach((x) => x.classList.remove('drop-above', 'drop-below', 'drop-into'));
      if (!el || el.dataset.id === l.id) {
        this.layerDrag = { id: l.id, target: null };
        return;
      }
      const target = this.app.findLayer(el.dataset.id as string);
      const r = el.getBoundingClientRect();
      const y = (ev.clientY - r.top) / r.height;
      const where = target && (target.type === 'folder' || target.type === 'mask' || target.type === 'guide') && y > 0.25 && y < 0.75 ? 'into' : y < 0.5 ? 'above' : 'below';
      el.classList.add(`drop-${where}`);
      this.layerDrag = { id: l.id, target: { id: el.dataset.id as string, where } };
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const d = this.layerDrag;
      this.layerDrag = null;
      if (moved && d?.target) this.moveLayer(d.id, d.target.id, d.target.where);
      else this.render();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /** Reorder a layer (with a folder's contents) relative to another; 'into' puts it in a folder, under a mask or under a motion guide. */
  moveLayer(id: string, targetId: string, where: 'above' | 'below' | 'into'): void {
    const app = this.app;
    const tl = app.timeline;
    const layer = tl.layers.find((l) => l.id === id);
    const target = tl.layers.find((l) => l.id === targetId);
    if (!layer || !target) return;
    // A folder can't go inside itself.
    for (let f: Layer | undefined = target; f; f = tl.layers.find((x) => x.id === f?.folderId)) if (f.id === layer.id) return;
    app.edit('Move Layer', () => {
      const group = collectGroup(tl, layer);
      tl.layers = tl.layers.filter((l) => !group.includes(l));
      let idx = tl.layers.indexOf(target);
      if (where === 'into') {
        if (target.type === 'folder') {
          layer.folderId = target.id;
          layer.maskId = null;
          layer.guideId = null;
        } else if (target.type === 'guide') {
          layer.folderId = target.folderId;
          layer.maskId = null;
          if (layer.type === 'normal') layer.guideId = target.id;
        } else {
          layer.folderId = target.folderId;
          layer.maskId = target.id;
          layer.guideId = null;
        }
        // Inside goes directly below the folder/mask row (array: before it).
        tl.layers.splice(idx, 0, ...group);
        return;
      }
      layer.folderId = target.folderId;
      layer.maskId = target.maskId;
      layer.guideId = layer.type === 'normal' ? (target.guideId ?? null) : null;
      if (where === 'above') idx += 1;
      else {
        // Below a folder means below all of its contents.
        if (target.type === 'folder') idx = tl.layers.indexOf(collectGroup(tl, target)[0]);
      }
      tl.layers.splice(idx, 0, ...group);
    });
  }

  private layerMenu(l: Layer, x: number, y: number): void {
    const app = this.app;
    const tl = app.timeline;
    const below = tl.layers[tl.layers.indexOf(l) - 1];
    const items: MenuEntry[] = [
      { label: 'Insert Layer', action: () => app.addLayer('normal') },
      { label: 'Insert Folder', action: () => app.addLayer('folder') },
      { label: 'Add Audio Layer', action: () => app.addLayer('audio') },
      { label: 'Delete Layer', action: () => this.commands.run('timeline.deleteLayer') },
      { label: 'Duplicate Layer', action: () => this.commands.run('timeline.duplicateLayer') },
      'separator',
      {
        label: 'Guide',
        checked: () => l.type === 'guide',
        action: () =>
          app.edit('Guide Layer', () => {
            l.type = l.type === 'guide' ? 'normal' : 'guide';
            if (l.type !== 'guide') for (const g of tl.layers) if (g.guideId === l.id) g.guideId = null;
          }),
      },
      { label: 'Add Classic Motion Guide', enabled: () => l.type === 'normal', action: () => this.commands.run('timeline.addMotionGuide') },
      { label: 'Release from Motion Guide', enabled: () => !!l.guideId, action: () => app.edit('Release from Guide', () => (l.guideId = null)) },
      {
        label: 'Mask',
        checked: () => l.type === 'mask',
        action: () =>
          app.edit('Mask Layer', () => {
            if (l.type === 'mask') {
              l.type = 'normal';
              for (const m of tl.layers) if (m.maskId === l.id) m.maskId = null;
            } else {
              l.type = 'mask';
              l.locked = true;
              if (below && below.type === 'normal' && !below.maskId) below.maskId = l.id;
            }
          }),
      },
      { label: 'Remove from Mask', enabled: () => !!l.maskId, action: () => app.edit('Unmask Layer', () => (l.maskId = null)) },
      { label: 'Show Masking', enabled: () => l.type === 'mask' || !!l.maskId, action: () => app.edit('Show Masking', () => {
        const mask = l.type === 'mask' ? l : tl.layers.find((m) => m.id === l.maskId);
        if (!mask) return;
        mask.locked = true;
        for (const m of tl.layers) if (m.maskId === mask.id) m.locked = true;
      }) },
      'separator',
      { label: 'Lock Others', action: () => app.edit('Lock Others', () => tl.layers.forEach((x) => (x.locked = x.id !== l.id))) },
      { label: 'Hide Others', action: () => app.edit('Hide Others', () => tl.layers.forEach((x) => (x.visible = x.id === l.id || x.type === 'folder'))) },
      'separator',
      { label: 'Properties…', action: () => this.layerProperties(l) },
    ];
    showContextMenu(items, x, y);
  }

  async layerProperties(l: Layer): Promise<void> {
    const app = this.app;
    const tl = app.timeline;
    const masks = tl.layers.filter((m) => m.type === 'mask' && m.id !== l.id);
    const guides = tl.layers.filter((m) => m.type === 'guide' && m.id !== l.id);
    const r = await showForm('Layer Properties', [
      { key: 'name', label: 'Name', type: 'text', value: l.name },
      { key: 'type', label: 'Type', type: 'select', value: l.type, options: [['normal', 'Normal'], ['folder', 'Folder'], ['mask', 'Mask'], ['guide', 'Guide'], ['audio', 'Audio'], ['camera', 'Camera']] },
      { key: 'mask', label: 'Masked by', type: 'select', value: l.maskId ?? '', options: [['', 'None'], ...masks.map((m) => [m.id, m.name] as [string, string])] },
      { key: 'guide', label: 'Guided by', type: 'select', value: l.guideId ?? '', options: [['', 'None'], ...guides.map((m) => [m.id, m.name] as [string, string])] },
      { key: 'soft', label: 'Soft mask (brightness sets opacity)', type: 'checkbox', value: !!l.softMask },
      { key: 'color', label: 'Outline color', type: 'color', value: l.color },
      { key: 'outline', label: 'View as outlines', type: 'checkbox', value: l.outline },
      { key: 'visible', label: 'Show', type: 'checkbox', value: l.visible },
      { key: 'locked', label: 'Lock', type: 'checkbox', value: l.locked },
    ]);
    if (!r) return;
    app.edit('Layer Properties', () => {
      l.name = String(r.name).trim() || l.name;
      const wasGuide = l.type === 'guide';
      l.type = r.type as LayerType;
      l.maskId = (r.mask as string) || null;
      l.guideId = l.type === 'normal' ? (r.guide as string) || null : null;
      if (wasGuide && l.type !== 'guide') for (const g of tl.layers) if (g.guideId === l.id) g.guideId = null;
      if (l.type === 'mask' && r.soft) l.softMask = true;
      else delete l.softMask;
      l.color = String(r.color);
      l.outline = !!r.outline;
      l.visible = !!r.visible;
      l.locked = !!r.locked;
    });
  }

  // --- Frames grid -----------------------------------------------------------------

  private cellAt(e: PointerEvent | MouseEvent): { frame: number; row: number; y: number; x: number } {
    const r = this.frames.getBoundingClientRect();
    const x = e.clientX - r.left + this.frames.scrollLeft;
    const y = e.clientY - r.top;
    const fw = this.app.frameWidth;
    const row = y < RULER_H ? -1 : Math.floor((y - RULER_H + this.frames.scrollTop) / ROW);
    return { frame: Math.max(0, Math.floor(x / fw)), row, y, x };
  }

  private bindFrames(): void {
    const app = this.app;
    const el = this.frames;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const c = this.cellAt(e);
      if (e.clientY - el.getBoundingClientRect().top > el.clientHeight) return; // scrollbar
      el.setPointerCapture(e.pointerId);
      if (c.row < 0) {
        this.drag = { kind: 'scrub' };
        app.s.frameSel = null;
        app.setFrame(c.frame);
        this.draw();
        return;
      }
      const rows = this.rows();
      const layer = rows[c.row];
      if (!layer) return;
      app.setLayer(layer.id);
      const tl = app.timeline;
      const fw = app.frameWidth;
      const kf = keyframeAt(layer, c.frame);
      // End of an exposure: drag to retime (extend/shorten the hold).
      const ki = keyframeIndexAt(layer, c.frame);
      const key = layer.keyframes[ki];
      const next = layer.keyframes[ki + 1];
      const spanEnd = (next?.frame ?? tl.frameCount) - 1;
      const nearEnd = c.frame === spanEnd && c.x - c.frame * fw > fw * 0.45 && c.frame < tl.frameCount && !kf;
      if (nearEnd && !e.shiftKey) {
        this.drag = { kind: 'retime', layer, key: key.frame, end: spanEnd, to: spanEnd };
        app.setFrame(c.frame);
        return;
      }
      if (kf && !e.shiftKey && kf.frame > 0) {
        this.drag = { kind: 'move-key', layer, from: kf.frame, to: kf.frame, copy: e.altKey };
      } else if (e.shiftKey && app.s.frameSel) {
        const sel = app.s.frameSel;
        const idxs = sel.layers.map((id) => rows.findIndex((r) => r.id === id)).filter((i) => i >= 0);
        const a = Math.min(...idxs, c.row);
        const b = Math.max(...idxs, c.row);
        app.s.frameSel = { layers: rows.slice(a, b + 1).map((r) => r.id), start: sel.start, end: c.frame };
        this.draw();
        app.emit('ui');
        return;
      } else {
        this.drag = { kind: 'select', layer: layer.id, start: c.frame, startLayerIdx: c.row };
      }
      app.s.frameSel = { layers: [layer.id], start: c.frame, end: c.frame };
      if (c.frame < tl.frameCount) app.setFrame(c.frame);
      else app.emit('ui');
      this.draw();
    });
    el.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d) return;
      const c = this.cellAt(e);
      if (d.kind === 'scrub') app.setFrame(c.frame);
      else if (d.kind === 'select') {
        const rows = this.rows();
        const a = Math.min(d.startLayerIdx, Math.max(0, c.row));
        const b = Math.max(d.startLayerIdx, Math.max(0, c.row));
        app.s.frameSel = { layers: rows.slice(a, b + 1).map((r) => r.id), start: d.start, end: c.frame };
        if (c.frame < app.timeline.frameCount) app.setFrame(c.frame);
      } else if (d.kind === 'move-key') d.to = Math.max(1, c.frame);
      else if (d.kind === 'retime') d.to = Math.max(d.key, c.frame);
      this.draw();
    });
    const up = () => {
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if (d.kind === 'move-key' && d.to !== d.from) {
        const tl = app.timeline;
        app.edit(d.copy ? 'Copy Keyframe' : 'Move Keyframe', () => {
          const kf = d.copy ? null : keyframeAt(d.layer, d.from);
          const moved = d.copy
            ? (() => {
                const src = keyframeAt(d.layer, d.from);
                if (!src || keyframeAt(d.layer, d.to)) return null;
                const c = JSON.parse(JSON.stringify(src));
                c.frame = d.to;
                d.layer.keyframes.push(c);
                d.layer.keyframes.sort((a, b) => a.frame - b.frame);
                return c;
              })()
            : kf && !keyframeAt(d.layer, d.to)
              ? ((kf.frame = d.to), d.layer.keyframes.sort((a, b) => a.frame - b.frame), kf)
              : null;
          if (moved) tl.frameCount = Math.max(tl.frameCount, d.to + 1);
        });
        app.s.frameSel = { layers: [d.layer.id], start: d.to, end: d.to };
        app.setFrame(d.to);
      } else if (d.kind === 'retime' && d.to !== d.end) {
        F.retimeSpan(app, d.layer, d.key, d.to - d.end);
        app.s.frameSel = null;
      }
      this.draw();
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('dblclick', (e) => {
      const c = this.cellAt(e);
      const layer = this.rows()[c.row];
      if (!layer) return;
      // Select the whole span.
      const ki = keyframeIndexAt(layer, c.frame);
      const a = layer.keyframes[ki].frame;
      const b = (layer.keyframes[ki + 1]?.frame ?? app.timeline.frameCount) - 1;
      app.s.frameSel = { layers: [layer.id], start: a, end: b };
      app.emit('ui');
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const c = this.cellAt(e);
      const layer = this.rows()[c.row];
      if (layer) {
        app.setLayer(layer.id);
        const sel = app.s.frameSel;
        const inSel = sel && sel.layers.includes(layer.id) && c.frame >= Math.min(sel.start, sel.end) && c.frame <= Math.max(sel.start, sel.end);
        if (!inSel) app.s.frameSel = { layers: [layer.id], start: c.frame, end: c.frame };
        if (c.frame < app.timeline.frameCount) app.setFrame(c.frame);
      }
      this.frameMenu(e.clientX, e.clientY);
    });
    el.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('application/x-celloop-item')) e.preventDefault();
    });
    el.addEventListener('drop', (e) => {
      const id = e.dataTransfer?.getData('application/x-celloop-item');
      const item = id ? findItem(app.doc, id) : undefined;
      if (item?.kind !== 'sound') return;
      e.preventDefault();
      const c = this.cellAt(e);
      app.setFrame(c.frame);
      this.attachSound(this.rows()[c.row] ?? app.layer, item.id);
    });
  }

  private frameMenu(x: number, y: number): void {
    const run = (id: string) => () => this.commands.run(id);
    showContextMenu(
      [
        { label: 'Create Motion Tween', action: run('insert.motionTween') },
        { label: 'Create Shape Tween', action: run('insert.shapeTween') },
        { label: 'Create Classic Tween', action: run('insert.classicTween') },
        { label: 'Remove Tween', action: run('insert.removeTween') },
        'separator',
        { label: 'Insert Frame', shortcut: 'F5', action: run('insert.frame') },
        { label: 'Remove Frames', shortcut: 'Shift+F5', action: run('timeline.removeFrames') },
        { label: 'Insert Keyframe', shortcut: 'F6', action: run('insert.keyframe') },
        { label: 'Insert Blank Keyframe', shortcut: 'F7', action: run('insert.blankKeyframe') },
        { label: 'Clear Keyframe', shortcut: 'Shift+F6', action: run('timeline.clearKeyframe') },
        { label: 'Convert to Keyframes', action: run('timeline.convertToKeyframes') },
        'separator',
        { label: 'Cut Frames', action: run('timeline.cutFrames') },
        { label: 'Copy Frames', action: run('timeline.copyFrames') },
        { label: 'Paste Frames', enabled: () => F.canPasteFrames(), action: run('timeline.pasteFrames') },
        { label: 'Select All Frames', action: run('timeline.selectAllFrames') },
        { label: 'Reverse Frames', action: run('timeline.reverseFrames') },
        'separator',
        { label: 'Frame Label…', action: run('timeline.label') },
        { label: 'Actions', action: run('window.actions') },
      ],
      x,
      y,
    );
  }

  // --- Drawing ------------------------------------------------------------------

  draw(): void {
    const app = this.app;
    const tl = app.timeline;
    const wrap = this.frames;
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = tc('tl-bg');
    ctx.fillRect(0, 0, w, h);
    const fw = app.frameWidth;
    const sx = wrap.scrollLeft;
    const sy = wrap.scrollTop;
    const f0 = Math.floor(sx / fw);
    const f1 = Math.ceil((sx + w) / fw);
    const rows = this.rows();
    const sel = app.s.frameSel;
    const selA = sel ? Math.min(sel.start, sel.end) : -1;
    const selB = sel ? Math.max(sel.start, sel.end) : -1;
    const X = (f: number) => f * fw - sx;

    // Rows
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_H, w, h - RULER_H);
    ctx.clip();
    rows.forEach((layer, ri) => {
      const y = RULER_H + ri * ROW - sy;
      if (y > h || y + ROW < RULER_H) return;
      const active = layer.id === app.layerId;
      ctx.fillStyle = active ? tc('tl-row-active') : ri % 2 ? tc('tl-row-alt') : tc('tl-row');
      ctx.fillRect(0, y, w, ROW);
      // Frame cells beyond the end are empty.
      for (let f = f0; f <= f1; f++) {
        if (f >= tl.frameCount) {
          ctx.fillStyle = (f + 1) % 5 === 0 ? tc('tl-empty-5') : tc('tl-bg');
          ctx.fillRect(X(f), y, fw, ROW - 1);
        } else if ((f + 1) % 5 === 0) {
          ctx.fillStyle = tc('tl-tick-5');
          ctx.fillRect(X(f), y, fw, ROW - 1);
        }
      }
      if (layer.type === 'folder') {
        ctx.fillStyle = tc('tl-folder');
        ctx.fillRect(X(0), y + 1, tl.frameCount * fw, ROW - 3);
      } else this.drawSpans(ctx, tl, layer, y, X, f0, f1, active);
      // Selection
      if (sel && sel.layers.includes(layer.id)) {
        ctx.fillStyle = 'rgba(45,140,235,0.45)';
        ctx.fillRect(X(selA), y, (selB - selA + 1) * fw, ROW - 1);
      }
      ctx.fillStyle = tc('tl-divider');
      ctx.fillRect(0, y + ROW - 1, w, 1);
    });
    // Drag previews
    const d = this.drag;
    if (d && (d.kind === 'move-key' || d.kind === 'retime')) {
      const ri = rows.indexOf(d.layer);
      const y = RULER_H + ri * ROW - sy;
      ctx.strokeStyle = '#ffcc00';
      ctx.lineWidth = 2;
      if (d.kind === 'move-key') ctx.strokeRect(X(d.to) + 1, y + 1, fw - 2, ROW - 3);
      else {
        ctx.beginPath();
        ctx.moveTo(X(d.to + 1), y);
        ctx.lineTo(X(d.to + 1), y + ROW);
        ctx.stroke();
        ctx.fillStyle = '#ffcc00';
        ctx.font = '10px system-ui';
        const diff = d.to - d.end;
        ctx.fillText(`${diff >= 0 ? '+' : ''}${diff}`, X(d.to + 1) + 4, y + 14);
      }
      ctx.lineWidth = 1;
    }
    ctx.restore();

    // Ruler
    ctx.fillStyle = tc('ruler-bg');
    ctx.fillRect(0, 0, w, RULER_H);
    ctx.fillStyle = tc('ruler-text');
    ctx.strokeStyle = tc('ruler-line');
    ctx.font = '10px system-ui, sans-serif';
    ctx.beginPath();
    for (let f = f0; f <= f1; f++) {
      const x = X(f);
      const major = (f + 1) % 5 === 0 || f === 0;
      ctx.moveTo(x + 0.5, RULER_H);
      ctx.lineTo(x + 0.5, RULER_H - (major ? 8 : 4));
      if (major && fw * 5 >= 30) ctx.fillText(String(f + 1), x + 2, 11);
      if ((f + 1) % app.doc.fps === 0) {
        ctx.fillStyle = tc('ruler-sec');
        ctx.fillText(`${(f + 1) / app.doc.fps}s`, x + 2, 21);
        ctx.fillStyle = tc('ruler-text');
      }
    }
    ctx.stroke();
    // Onion range
    if (app.onion || app.editMultiple) {
      const a = Math.max(0, app.frame - app.onionBefore);
      const b = Math.min(tl.frameCount - 1, app.frame + app.onionAfter);
      ctx.fillStyle = 'rgba(61,123,255,0.25)';
      ctx.fillRect(X(a), 14, (app.frame - a) * fw, 8);
      ctx.fillStyle = 'rgba(47,191,91,0.25)';
      ctx.fillRect(X(app.frame + 1), 14, (b - app.frame) * fw, 8);
    }
    // End of timeline
    ctx.fillStyle = tc('tl-end');
    ctx.fillRect(X(tl.frameCount), 0, 1, h);
    // Playhead
    const px = X(app.frame) + fw / 2;
    ctx.fillStyle = '#2d8ceb';
    ctx.fillRect(px - 0.5, RULER_H, 1, h - RULER_H);
    const label = String(app.frame + 1);
    ctx.font = 'bold 10px system-ui, sans-serif';
    const tw = Math.max(fw, ctx.measureText(label).width + 8);
    ctx.fillRect(px - tw / 2, 2, tw, RULER_H - 6);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, px - ctx.measureText(label).width / 2, 15);
  }

  private drawSpans(ctx: CanvasRenderingContext2D, tl: TL, layer: Layer, y: number, X: (f: number) => number, f0: number, f1: number, active: boolean): void {
    const app = this.app;
    const fw = app.frameWidth;
    const keys = layer.keyframes;
    keys.forEach((k, i) => {
      const end = (keys[i + 1]?.frame ?? tl.frameCount) - 1;
      if (end < f0 || k.frame > f1) return;
      const x0 = X(k.frame);
      const x1 = X(end + 1);
      const hasNext = !!keys[i + 1];
      const tw = k.tween && hasNext ? k.tween : null;
      const camera = layer.type === 'camera';
      const base = tw ? TWEEN_COLORS[tw.type] : camera ? '#6b5440' : layer.type === 'audio' ? '#3c4a5c' : k.elements.length || k.sound ? (active ? tc('tl-key-active') : tc('tl-key')) : active ? tc('tl-blank-active') : tc('tl-blank');
      ctx.fillStyle = base;
      ctx.fillRect(x0, y + 1, x1 - x0 - 1, ROW - 3);
      // Frame separators inside the span
      if (fw >= 8) {
        ctx.fillStyle = 'rgba(0,0,0,0.12)';
        for (let f = Math.max(k.frame + 1, f0); f <= Math.min(end, f1); f++) ctx.fillRect(X(f), y + 1, 1, ROW - 3);
      }
      // Tween arrow
      if (tw && x1 - x0 > fw * 2) {
        ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.beginPath();
        ctx.moveTo(x0 + fw, y + ROW / 2);
        ctx.lineTo(x1 - fw * 0.6, y + ROW / 2);
        ctx.lineTo(x1 - fw * 0.6 - 4, y + ROW / 2 - 3);
        ctx.moveTo(x1 - fw * 0.6, y + ROW / 2);
        ctx.lineTo(x1 - fw * 0.6 - 4, y + ROW / 2 + 3);
        ctx.stroke();
      }
      // Sound waveform
      if (k.sound) {
        const item = findItem(app.doc, k.sound.assetId);
        if (item?.kind === 'sound' && item.peaks.length) {
          ctx.fillStyle = '#7fb2ff';
          const perFrame = 100 / app.doc.fps;
          for (let f = Math.max(k.frame, f0); f <= Math.min(end, f1); f++) {
            const rel = f - k.frame;
            for (let s = 0; s < Math.max(1, fw / 2); s++) {
              const idx = Math.floor((rel + s / Math.max(1, fw / 2)) * perFrame) % (item.peaks.length * Math.max(1, k.sound.loops));
              const v = item.peaks[idx % item.peaks.length] ?? 0;
              if ((rel + s / (fw / 2)) * perFrame >= item.peaks.length * Math.max(1, k.sound.loops)) break;
              const hh = v * (ROW - 6);
              ctx.fillRect(X(f) + s * 2, y + ROW / 2 - hh / 2, 1.2, Math.max(1, hh));
            }
          }
        }
      }
      // Keyframe dot
      if (k.frame >= f0 - 1) {
        const cx = x0 + fw / 2;
        const cy = y + ROW - 7;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.min(3.5, fw / 2.5), 0, Math.PI * 2);
        if (k.elements.length || k.sound || camera) {
          ctx.fillStyle = '#111';
          ctx.fill();
        } else {
          ctx.fillStyle = '#ddd';
          ctx.fill();
          ctx.strokeStyle = '#111';
          ctx.stroke();
        }
      }
      // End-of-exposure marker
      if (end > k.frame && !tw) {
        ctx.strokeStyle = '#222';
        ctx.strokeRect(X(end) + fw * 0.25, y + 5, fw * 0.5, ROW - 11);
      }
      // Label & script marks
      if (k.label) {
        ctx.fillStyle = '#d9534f';
        ctx.fillRect(x0 + 2, y + 3, 2, 9);
        ctx.beginPath();
        ctx.moveTo(x0 + 4, y + 3);
        ctx.lineTo(x0 + 10, y + 5.5);
        ctx.lineTo(x0 + 4, y + 8);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = '10px system-ui';
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, y, x1 - x0, ROW);
        ctx.clip();
        ctx.fillText(k.label, x0 + 12, y + 11);
        ctx.restore();
      }
      if (k.script) {
        ctx.fillStyle = '#ffd54f';
        ctx.font = 'bold 10px system-ui';
        ctx.fillText('a', x0 + fw / 2 - 3, y + 10);
      }
    });
  }
}

function collectGroup(tl: TL, layer: Layer): Layer[] {
  // A layer plus everything nested inside it (folders) or masked by it, in array order.
  const ids = new Set([layer.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of tl.layers) {
      if (ids.has(l.id)) continue;
      if ((l.folderId && ids.has(l.folderId)) || (l.maskId && ids.has(l.maskId)) || (l.guideId && ids.has(l.guideId))) {
        ids.add(l.id);
        grew = true;
      }
    }
  }
  return tl.layers.filter((l) => ids.has(l.id));
}
