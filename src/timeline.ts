import type { App } from './app';
import { icon } from './icons';
import {
  clamp,
  createLayer,
  insertFrame,
  insertKeyframe,
  keyframeAt,
  keyframeIndexAt,
  removeFrame,
  removeKeyframe,
  setTween,
  type Ease,
} from './model';

const CELL = 11;
const HEAD = 290;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function button(iconName: string, title: string, onClick: () => void, cls = 'tl-btn'): HTMLButtonElement {
  const b = el('button', cls);
  b.type = 'button';
  b.title = title;
  b.innerHTML = icon(iconName);
  b.addEventListener('click', onClick);
  return b;
}

/** Timeline actions shared with menus and keyboard shortcuts. */
export const timelineActions = {
  insertKeyframe(app: App, blank: boolean) {
    const layer = app.layer;
    if (layer.locked) return app.notify(`“${layer.name}” is locked`);
    app.edit(() => insertKeyframe(layer, app.frame, blank));
  },
  clearKeyframe(app: App) {
    const layer = app.layer;
    if (!keyframeAt(layer, app.frame)) return app.notify('No keyframe on this frame');
    app.edit(() => removeKeyframe(layer, app.frame));
  },
  insertFrame(app: App) {
    app.edit(() => insertFrame(app.doc, app.layer, app.frame));
  },
  removeFrame(app: App) {
    app.edit(() => removeFrame(app.layer, app.frame));
  },
  setTween(app: App, kind: Ease | null) {
    const layer = app.layer;
    if (kind) {
      const i = keyframeIndexAt(layer, app.frame);
      if (!layer.keyframes[i + 1]) app.notify('Add another keyframe later in this layer for the tween to end on');
    }
    app.edit(() => setTween(layer, app.frame, kind));
  },
  addLayer(app: App) {
    const layer = createLayer(`Layer_${app.doc.layers.length + 1}`);
    app.edit(() => {
      const idx = app.doc.layers.indexOf(app.layer);
      app.doc.layers.splice(idx + 1, 0, layer);
    });
    app.setLayer(layer.id);
  },
  deleteLayer(app: App) {
    if (app.doc.layers.length <= 1) return app.notify('A document needs at least one layer');
    app.edit(() => {
      const idx = app.doc.layers.indexOf(app.layer);
      app.doc.layers.splice(idx, 1);
      app.layerId = app.doc.layers[Math.max(0, idx - 1)].id;
    });
  },
  moveLayer(app: App, dir: 1 | -1) {
    const layers = app.doc.layers;
    const i = layers.indexOf(app.layer);
    const j = i + dir;
    if (j < 0 || j >= layers.length) return;
    app.edit(() => {
      [layers[i], layers[j]] = [layers[j], layers[i]];
    });
  },
};

export class Timeline {
  private readonly scroller: HTMLDivElement;
  private readonly content: HTMLDivElement;
  private readonly playhead: HTMLDivElement;
  private readonly fpsInput: HTMLInputElement;
  private readonly frameInput: HTMLInputElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly loopBtn: HTMLButtonElement;
  private readonly onionBtn: HTMLButtonElement;
  private rebuildQueued = false;

  constructor(
    private readonly app: App,
    root: HTMLElement,
  ) {
    const tabs = el('div', 'tl-tabs');
    tabs.innerHTML = '<span class="active">Timeline</span><span class="disabled">Output</span>';

    const bar = el('div', 'tl-bar');
    const left = el('div', 'tl-group');
    left.append(
      button('layer-add', 'New layer', () => timelineActions.addLayer(app)),
      button('trash', 'Delete layer', () => timelineActions.deleteLayer(app)),
      button('up', 'Move layer up', () => timelineActions.moveLayer(app, 1)),
      button('down', 'Move layer down', () => timelineActions.moveLayer(app, -1)),
    );

    const counters = el('div', 'tl-group tl-counters');
    this.fpsInput = el('input', 'tl-num');
    this.fpsInput.title = 'Frame rate';
    this.fpsInput.addEventListener('change', () => {
      const n = Number(this.fpsInput.value);
      if (Number.isFinite(n)) app.edit(() => (app.doc.fps = clamp(Math.round(n), 1, 120)));
      this.syncFrame();
    });
    this.frameInput = el('input', 'tl-num accent');
    this.frameInput.title = 'Current frame';
    this.frameInput.addEventListener('change', () => {
      const n = Number(this.frameInput.value);
      if (Number.isFinite(n)) app.setFrame(n - 1);
      this.syncFrame();
    });
    for (const input of [this.fpsInput, this.frameInput]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') input.blur();
      });
    }
    const fpsWrap = el('label', 'tl-counter');
    fpsWrap.append(this.fpsInput, el('sup', '', 'FPS'));
    const frameWrap = el('label', 'tl-counter');
    frameWrap.append(this.frameInput, el('sup', '', 'F'));
    counters.append(fpsWrap, frameWrap);

    const keys = el('div', 'tl-group tl-center');
    this.onionBtn = button('onion', 'Onion skin', () => {
      app.onion = !app.onion;
      app.emit('ui');
    });
    keys.append(
      button('key', 'Insert keyframe (F6)', () => timelineActions.insertKeyframe(app, false)),
      button('key-blank', 'Insert blank keyframe (F7)', () => timelineActions.insertKeyframe(app, true)),
      button('key-clear', 'Clear keyframe (Shift+F6)', () => timelineActions.clearKeyframe(app)),
      button('frame-add', 'Insert frame (F5)', () => timelineActions.insertFrame(app)),
      button('frame-remove', 'Remove frame (Shift+F5)', () => timelineActions.removeFrame(app)),
      button('tween', 'Create classic tween', () => timelineActions.setTween(app, 'linear')),
      this.onionBtn,
    );

    const play = el('div', 'tl-group');
    this.playBtn = button('play', 'Play / pause (Enter)', () => app.togglePlay());
    this.loopBtn = button('loop', 'Loop playback', () => {
      app.loop = !app.loop;
      app.emit('ui');
    });
    play.append(
      this.loopBtn,
      button('first', 'Go to first frame (Home)', () => app.setFrame(0)),
      button('prev', 'Step back one frame (,)', () => app.setFrame(app.frame - 1)),
      this.playBtn,
      button('next', 'Step forward one frame (.)', () => app.setFrame(app.frame + 1)),
      button('last', 'Go to last frame (End)', () => app.setFrame(app.doc.frameCount - 1)),
    );

    bar.append(left, counters, keys, el('div', 'spacer'), play);

    this.scroller = el('div', 'tl-scroll');
    this.content = el('div', 'tl-content');
    this.playhead = el('div', 'tl-playhead');
    this.scroller.append(this.content);
    // Delegated: rows are rebuilt between the two clicks of a double-click.
    this.content.addEventListener('dblclick', (e) => {
      const name = (e.target as Element).closest<HTMLElement>('.tl-name');
      if (name?.dataset.layer) this.rename(name, name.dataset.layer);
    });
    root.append(tabs, bar, this.scroller);

    app.on((kind) => {
      if (kind === 'frame') this.syncFrame();
      else this.queueRebuild();
    });
    this.rebuild();
  }

  private queueRebuild(): void {
    if (this.rebuildQueued) return;
    this.rebuildQueued = true;
    requestAnimationFrame(() => {
      this.rebuildQueued = false;
      this.rebuild();
    });
  }

  // --- Rendering -------------------------------------------------------------

  private rebuild(): void {
    const { app } = this;
    const { doc } = app;
    // Show some empty frames past the end, like a real timeline.
    const shown = Math.max(doc.frameCount + 40, Math.ceil(this.scroller.clientWidth / CELL));
    const cellsWidth = shown * CELL;
    this.content.replaceChildren();
    this.content.style.width = `${HEAD + cellsWidth}px`;
    this.content.style.setProperty('--cell', `${CELL}px`);

    // Header row: layer column header + ruler
    const ruler = el('div', 'tl-row tl-ruler');
    const corner = el('div', 'tl-head');
    corner.innerHTML = `<span class="tl-corner-icon">${icon('layers')}</span><span class="spacer"></span>`;
    const allEye = button('eye', 'Show / hide all layers', () => {
      const show = doc.layers.some((l) => !l.visible);
      app.edit(() => doc.layers.forEach((l) => (l.visible = show)));
    }, 'tl-icon');
    const allLock = button('lock', 'Lock / unlock all layers', () => {
      const lock = doc.layers.some((l) => !l.locked);
      app.edit(() => doc.layers.forEach((l) => (l.locked = lock)));
    }, 'tl-icon');
    corner.append(allEye, allLock);

    const marks = el('div', 'tl-cells tl-marks');
    marks.style.width = `${cellsWidth}px`;
    for (let f = 0; f < shown; f++) {
      const n = f + 1;
      if (n % 5 === 0) {
        const m = el('span', 'tl-num-mark', String(n));
        m.style.left = `${f * CELL}px`;
        marks.append(m);
      }
      if (f > 0 && f % doc.fps === 0) {
        const s = el('span', 'tl-sec', `${f / doc.fps}s`);
        s.style.left = `${f * CELL}px`;
        marks.append(s);
      }
    }
    const end = el('div', 'tl-end');
    end.style.left = `${doc.frameCount * CELL}px`;
    marks.append(end);
    this.bindScrub(marks, null);
    ruler.append(corner, marks);
    this.content.append(ruler);

    // Layers, top-most first
    for (let li = doc.layers.length - 1; li >= 0; li--) {
      const layer = doc.layers[li];
      const active = layer.id === app.layerId;
      const row = el('div', `tl-row${active ? ' active' : ''}`);

      const head = el('div', 'tl-head');
      head.addEventListener('pointerdown', (e) => {
        if (!(e.target as Element).closest('button')) app.setLayer(layer.id);
      });
      const kind = el('span', 'tl-layer-icon');
      kind.innerHTML = icon('layer');
      const name = el('span', 'tl-name', layer.name);
      name.title = 'Double-click to rename';
      name.dataset.layer = layer.id;
      const pencil = el('span', 'tl-pencil');
      if (active) pencil.innerHTML = layer.locked ? icon('lock') : icon('pencil');
      const eye = button(layer.visible ? 'dot' : 'eye-off', layer.visible ? 'Hide layer' : 'Show layer', () =>
        app.edit(() => (layer.visible = !layer.visible)),
        `tl-icon${layer.visible ? '' : ' on'}`,
      );
      const lock = button(layer.locked ? 'lock' : 'dot', layer.locked ? 'Unlock layer' : 'Lock layer', () =>
        app.edit(() => (layer.locked = !layer.locked)),
        `tl-icon${layer.locked ? ' on' : ''}`,
      );
      head.append(kind, name, pencil, eye, lock);

      const cells = el('div', 'tl-cells tl-frames');
      cells.style.width = `${cellsWidth}px`;
      const kfs = layer.keyframes;
      for (let i = 0; i < kfs.length; i++) {
        const k = kfs[i];
        const next = kfs[i + 1];
        if (k.frame >= doc.frameCount) break;
        const last = Math.min((next?.frame ?? doc.frameCount) - 1, doc.frameCount - 1);
        const span = el('div', `tl-span${k.tween ? (next ? ' tween' : ' tween broken') : ''}`);
        span.style.left = `${k.frame * CELL}px`;
        span.style.width = `${(last - k.frame + 1) * CELL}px`;
        span.append(el('span', `tl-key${k.shapes.length ? ' full' : ''}`));
        if (last > k.frame) span.append(el('span', 'tl-span-end'));
        cells.append(span);
      }
      this.bindScrub(cells, layer.id);
      row.append(head, cells);
      this.content.append(row);
    }

    // Filler so the layer column continues to the bottom
    const filler = el('div', 'tl-filler');
    filler.append(el('div', 'tl-head'));
    this.content.append(filler);

    this.content.append(this.playhead);
    this.syncFrame();
    this.syncControls();
  }

  private rename(span: HTMLElement, layerId: string): void {
    const layer = this.app.doc.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const input = el('input', 'tl-rename');
    input.value = layer.name;
    span.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const commit = (save: boolean) => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      if (save && value && value !== layer.name) this.app.edit(() => (layer.name = value));
      else this.rebuild();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') commit(true);
      if (e.key === 'Escape') commit(false);
    });
    input.addEventListener('blur', () => commit(true));
  }

  private bindScrub(target: HTMLElement, layerId: string | null): void {
    const frameAt = (e: PointerEvent) => Math.floor((e.clientX - target.getBoundingClientRect().left) / CELL);
    target.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.app.stop();
      if (layerId) this.app.setLayer(layerId);
      this.app.setFrame(frameAt(e));
      target.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => this.app.setFrame(frameAt(ev));
      const up = () => {
        target.removeEventListener('pointermove', move);
        target.removeEventListener('pointerup', up);
      };
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', up);
    });
  }

  private syncFrame(): void {
    const { app } = this;
    const x = HEAD + app.frame * CELL;
    this.playhead.style.left = `${x}px`;
    if (document.activeElement !== this.frameInput) this.frameInput.value = String(app.frame + 1);
    if (document.activeElement !== this.fpsInput) this.fpsInput.value = app.doc.fps.toFixed(2);
    const view = this.scroller;
    if (x < view.scrollLeft + HEAD || x + CELL > view.scrollLeft + view.clientWidth) {
      view.scrollLeft = Math.max(0, x - HEAD - (view.clientWidth - HEAD) / 3);
    }
  }

  private syncControls(): void {
    const { app } = this;
    this.playBtn.innerHTML = icon(app.playing ? 'pause' : 'play');
    this.playBtn.classList.toggle('on', app.playing);
    this.loopBtn.classList.toggle('on', app.loop);
    this.onionBtn.classList.toggle('on', app.onion);
  }
}
