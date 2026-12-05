import type { App, ToolId } from './app';
import { icon } from './icons';
import { clamp, keyframeAt, keyframeIndexAt, resolve, type BoxShape, type Ease, type Shape, type Transform } from './model';
import { timelineActions } from './timeline';

export const TOOL_NAMES: Record<ToolId, string> = {
  select: 'Selection',
  transform: 'Free Transform',
  brush: 'Brush',
  eraser: 'Eraser',
  rect: 'Rectangle',
  ellipse: 'Oval',
  line: 'Line',
  fill: 'Paint Bucket',
  eyedropper: 'Eyedropper',
  hand: 'Hand',
  zoom: 'Zoom',
};

const TOOL_HINTS: Record<ToolId, string> = {
  select: 'Click a shape on the active layer to select it, drag to move it. Arrow keys nudge.',
  transform: 'Drag to move the whole keyframe. Shift-drag rotates around the pivot, Alt-drag scales.',
  brush: 'Draw freehand strokes.',
  eraser: 'Drag over shapes to erase them.',
  rect: 'Drag to draw. Hold Shift for a square.',
  ellipse: 'Drag to draw. Hold Shift for a circle.',
  line: 'Drag to draw. Hold Shift to snap to 45°.',
  fill: 'Click a shape to fill it with the fill colour.',
  eyedropper: 'Click any shape to pick up its colours and stroke size.',
  hand: 'Drag to pan the stage. You can also hold Space with any tool.',
  zoom: 'Click to zoom in, Alt-click to zoom out. Ctrl + mouse wheel also zooms.',
};

type Tab = 'tool' | 'object' | 'frame' | 'doc';

interface Binding {
  input: HTMLInputElement | HTMLSelectElement;
  read: () => string;
}

const h = (html: string): HTMLElement => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};

/** Right-hand Properties panel. */
export class Panel {
  private tab: Tab = 'tool';
  private readonly body: HTMLElement;
  private readonly tabButtons = new Map<Tab, HTMLButtonElement>();
  private bindings: Binding[] = [];

  constructor(
    private readonly app: App,
    root: HTMLElement,
  ) {
    root.append(
      h(`<div class="panel-tabs"><span class="active">Properties</span><span class="disabled" title="Coming soon">Library</span></div>`),
    );
    const seg = h(`<div class="segmented"></div>`);
    for (const [id, label] of [
      ['tool', 'Tool'],
      ['object', 'Object'],
      ['frame', 'Frame'],
      ['doc', 'Doc'],
    ] as [Tab, string][]) {
      const b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('click', () => this.show(id));
      this.tabButtons.set(id, b);
      seg.append(b);
    }
    root.append(seg);
    this.body = h(`<div class="panel-body"></div>`);
    root.append(this.body);

    let lastSelection: string | null = null;
    app.on((kind) => {
      // Jump to the Object tab when something gets selected.
      if (app.selection && app.selection !== lastSelection && this.tab === 'tool') this.show('object');
      lastSelection = app.selection;
      void kind;
      this.refresh();
    });
    this.show('tool');
  }

  show(tab: Tab): void {
    this.tab = tab;
    for (const [id, b] of this.tabButtons) b.classList.toggle('active', id === tab);
    this.render();
  }

  // --- Helpers ---------------------------------------------------------------

  private section(title: string, content: HTMLElement[]): HTMLElement {
    const sec = h(`<details class="section" open><summary>${title}</summary><div class="section-body"></div></details>`);
    sec.querySelector('.section-body')?.append(...content);
    return sec;
  }

  private field(
    label: string,
    attrs: string,
    read: () => string,
    write: (value: string) => void,
    live = false,
  ): HTMLElement {
    const row = h(`<label class="field"><span>${label}</span><input ${attrs}></label>`);
    const input = row.querySelector('input') as HTMLInputElement;
    input.value = read();
    input.addEventListener(live ? 'input' : 'change', () => {
      write(input.value);
      if (!live) input.value = read();
    });
    this.bindings.push({ input, read });
    return row;
  }

  private slider(label: string, min: number, max: number, read: () => number, write: (v: number) => void): HTMLElement {
    const row = h(
      `<div class="slider"><div class="slider-head"><span>${label}</span><b></b></div><input type="range" min="${min}" max="${max}"></div>`,
    );
    const input = row.querySelector('input') as HTMLInputElement;
    const out = row.querySelector('b') as HTMLElement;
    const sync = () => {
      out.textContent = String(read());
      return String(read());
    };
    input.value = sync();
    input.addEventListener('input', () => {
      write(Number(input.value));
      sync();
    });
    this.bindings.push({ input, read: sync });
    return row;
  }

  private colorRow(label: string, read: () => string, write: (v: string) => void): HTMLElement {
    const row = h(`<label class="field color"><span>${label}</span><input type="color"></label>`);
    const input = row.querySelector('input') as HTMLInputElement;
    input.value = read();
    input.addEventListener('input', () => write(input.value));
    this.bindings.push({ input, read });
    return row;
  }

  private check(label: string, read: () => boolean, write: (v: boolean) => void): HTMLElement {
    const row = h(`<label class="check"><input type="checkbox"><span>${label}</span></label>`);
    const input = row.querySelector('input') as HTMLInputElement;
    input.checked = read();
    input.addEventListener('change', () => write(input.checked));
    return row;
  }

  private note(text: string): HTMLElement {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = text;
    return p;
  }

  private selectedShape(): Shape | undefined {
    const { app } = this;
    if (!app.selection) return undefined;
    return resolve(app.layer, app.frame).shapes.find((s) => s.id === app.selection);
  }

  /** Edit the selected shape on the right keyframe (creating one inside a tween). */
  private editShape(fn: (s: Shape) => void): void {
    const { app } = this;
    const id = app.selection;
    if (!id) return;
    app.edit(() => {
      const s = app.editTarget()?.shapes.find((x) => x.id === id);
      if (s) fn(s);
    });
  }

  // --- Rendering -------------------------------------------------------------

  private renderedKey = '';

  /** What the current tab's structure depends on; values are synced separately. */
  private structureKey(): string {
    const { app } = this;
    const parts: unknown[] = [this.tab];
    if (this.tab === 'tool') parts.push(app.tool);
    if (this.tab === 'object') parts.push(app.selection, app.layerId, this.selectedShape()?.style.fill != null, !!this.selectedShape());
    if (this.tab === 'frame') parts.push(app.layerId, app.frame, app.doc.layers.length, JSON.stringify(app.layer.keyframes.map((k) => k.frame)));
    return JSON.stringify(parts);
  }

  private render(): void {
    this.bindings = [];
    this.body.replaceChildren(...this[this.tab]());
    this.renderedKey = this.structureKey();
  }

  /** Rebuild only when the structure changed; otherwise refresh values (keeps focus and open pickers). */
  private refresh(): void {
    if (this.structureKey() !== this.renderedKey) return this.render();
    for (const b of this.bindings) if (document.activeElement !== b.input) b.input.value = b.read();
  }

  private tool(): HTMLElement[] {
    const { app } = this;
    const head = h(`<div class="tool-head">${icon(app.tool)}<span>${TOOL_NAMES[app.tool]}</span></div>`);
    const out = [head, this.note(TOOL_HINTS[app.tool])];
    if (['brush', 'line', 'rect', 'ellipse', 'fill', 'eraser'].includes(app.tool)) {
      out.push(
        this.section('Color and Style', [
          this.colorRow('Stroke', () => app.strokeColor, (v) => ((app.strokeColor = v), app.emit('ui'))),
          this.colorRow('Fill', () => app.fillColor, (v) => ((app.fillColor = v), app.emit('ui'))),
          this.check('Fill new rectangles and ovals', () => app.fillOn, (v) => ((app.fillOn = v), app.emit('ui'))),
        ]),
        this.section(`${TOOL_NAMES[app.tool]} Options`, [
          this.slider(app.tool === 'eraser' ? 'Eraser size' : 'Size', 0, 60, () => app.strokeWidth, (v) => {
            app.strokeWidth = v;
            app.emit('ui');
          }),
        ]),
      );
    }
    return out;
  }

  private object(): HTMLElement[] {
    const { app } = this;
    const s = this.selectedShape();
    if (!s) return [this.note('Nothing selected. Use the Selection tool (V) to pick a shape on the active layer.')];
    const kindName = { path: 'Brush stroke', rect: 'Rectangle', ellipse: 'Oval', line: 'Line' }[s.kind];
    const out: HTMLElement[] = [h(`<div class="tool-head"><span>${kindName}</span></div>`)];
    const style = [
      this.colorRow('Stroke', () => s.style.stroke, (v) => this.editShape((x) => (x.style.stroke = v))),
      this.field('Stroke size', 'type="number" min="0" max="200"', () => String(Math.round(s.style.strokeWidth * 10) / 10), (v) =>
        this.editShape((x) => (x.style.strokeWidth = clamp(Number(v) || 0, 0, 200))),
      ),
    ];
    if (s.kind !== 'line') {
      style.push(
        this.colorRow('Fill', () => s.style.fill ?? app.fillColor, (v) => this.editShape((x) => (x.style.fill = v))),
        this.check('Filled', () => !!s.style.fill, (v) => this.editShape((x) => (x.style.fill = v ? app.fillColor : null))),
      );
    }
    out.push(this.section('Color and Style', style));
    if (s.kind !== 'path') {
      const box = s as BoxShape;
      const num = (k: 'x' | 'y' | 'w' | 'h', label: string) =>
        this.field(label, 'type="number" step="1"', () => String(Math.round(box[k])), (v) => {
          const n = Number(v);
          if (Number.isFinite(n)) this.editShape((x) => ((x as BoxShape)[k] = n));
        });
      out.push(this.section('Position and Size', [h(`<div class="grid2"></div>`)]));
      out[out.length - 1].querySelector('.grid2')?.append(num('x', 'X'), num('y', 'Y'), num('w', 'W'), num('h', 'H'));
    }
    const del = h(`<button class="btn">Delete shape</button>`);
    del.addEventListener('click', () => {
      const id = app.selection;
      app.edit(() => {
        const kf = app.editTarget();
        if (kf) kf.shapes = kf.shapes.filter((x) => x.id !== id);
      });
      app.selection = null;
      app.emit('ui');
    });
    out.push(del);
    return out;
  }

  private frame(): HTMLElement[] {
    const { app } = this;
    const layer = app.layer;
    const exact = keyframeAt(layer, app.frame);
    const r = resolve(layer, app.frame);
    const info = exact
      ? `Keyframe at frame ${app.frame + 1} on “${layer.name}”.`
      : r.tweening
        ? `In-between frame of a tween on “${layer.name}”. Editing here adds a keyframe.`
        : `Frame ${app.frame + 1} on “${layer.name}” holds keyframe ${r.key.frame + 1}.`;

    const key = layer.keyframes[keyframeIndexAt(layer, app.frame)];
    const tween = h(`<label class="field"><span>Tween</span><select>
        <option value="">None</option><option value="linear">Classic, linear</option>
        <option value="easeIn">Classic, ease in</option><option value="easeOut">Classic, ease out</option>
        <option value="easeInOut">Classic, ease in-out</option></select></label>`);
    const sel = tween.querySelector('select') as HTMLSelectElement;
    sel.value = key.tween ?? '';
    sel.addEventListener('change', () => timelineActions.setTween(app, (sel.value || null) as Ease | null));
    this.bindings.push({ input: sel, read: () => layer.keyframes[keyframeIndexAt(layer, app.frame)].tween ?? '' });

    const t = (k: keyof Transform, label: string, pct = false) =>
      this.field(
        label,
        `type="number" step="1"${pct ? ' min="0"' : ''}`,
        () => {
          const v = resolve(app.layer, app.frame).transform[k];
          return String(pct ? Math.round(v * 100) : Math.round(v * 10) / 10);
        },
        (value) => {
          const n = Number(value);
          if (!Number.isFinite(n)) return;
          app.edit(() => {
            const kf = app.editTarget();
            if (!kf) return;
            app.ensurePivot(kf);
            kf.transform[k] = pct ? (k === 'alpha' ? clamp(n / 100, 0, 1) : Math.max(0.01, n / 100)) : n;
          });
        },
      );
    const grid = h(`<div class="grid2"></div>`);
    grid.append(t('x', 'X offset'), t('y', 'Y offset'), t('rotation', 'Rotation °'), t('scale', 'Scale %', true));

    const actions = h(`<div class="btn-row"></div>`);
    const btn = (label: string, fn: () => void) => {
      const b = h(`<button class="btn">${label}</button>`);
      b.addEventListener('click', fn);
      actions.append(b);
    };
    btn('Keyframe', () => timelineActions.insertKeyframe(app, false));
    btn('Blank', () => timelineActions.insertKeyframe(app, true));
    btn('Clear', () => timelineActions.clearKeyframe(app));

    return [
      this.note(info),
      this.section('Tweening', [tween]),
      this.section('Keyframe Transform', [grid, t('alpha', 'Opacity %', true)]),
      this.section('Keyframes', [actions]),
    ];
  }

  private doc(): HTMLElement[] {
    const { app } = this;
    const num = (k: 'width' | 'height' | 'fps' | 'frameCount', label: string, lo: number, hi: number) =>
      this.field(label, `type="number" min="${lo}" max="${hi}"`, () => String(app.doc[k]), (v) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return;
        app.edit(() => (app.doc[k] = clamp(Math.round(n), lo, hi)));
        if (k === 'frameCount') app.setFrame(app.frame);
      });
    const grid = h(`<div class="grid2"></div>`);
    grid.append(num('width', 'Width', 16, 8192), num('height', 'Height', 16, 8192));
    return [
      this.section('Document Settings', [
        this.field('Name', 'type="text"', () => app.doc.name, (v) => app.edit(() => (app.doc.name = v.trim() || 'Untitled'))),
        grid,
        this.colorRow('Stage colour', () => app.doc.background, (v) => app.edit(() => (app.doc.background = v))),
        num('fps', 'Frame rate (FPS)', 1, 120),
        num('frameCount', 'Length (frames)', 1, 10000),
      ]),
    ];
  }
}
