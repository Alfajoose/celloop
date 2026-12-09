// Panels: Properties (Tool / Object / Frame / Doc), Color, Swatches, Align,
// Transform, Info, History, Output and Scene.

import { NAMED_EASES, namedEaseLabel } from './eases';
import type { App, ToolId } from './app';
import { elementMatrix, layerMatrix, setMatrix } from './evaluate';
import { apply, mul, rotate, scale, translate, unionRects, type Mat, type Point } from './geometry';
import { icon } from './icons';
import {
  clone,
  fillColor,
  insertKeyframe,
  isBitmapFill,
  isGradient,
  isShape,
  type BitmapItem,
  type Ease,
  type Element,
  type Fill,
  type Gradient,
} from './model';
import { elementBounds } from './render';
import type { Stage } from './stage';
import { button, check, color, h, hint, num, row, section, select, slider, text } from './ui';
import type { PanelDef } from './dock';

export interface Services {
  run(cmd: string): void;
  showPanel(id: string): void;
}

const TOOL_TITLES: Record<ToolId, string> = {
  select: 'Selection',
  subselect: 'Subselection',
  lasso: 'Lasso',
  transform: 'Free Transform',
  pen: 'Pen',
  pencil: 'Pencil',
  line: 'Line',
  brush: 'Brush',
  rect: 'Rectangle',
  oval: 'Oval',
  star: 'PolyStar',
  bucket: 'Paint Bucket',
  ink: 'Ink Bottle',
  eyedropper: 'Eyedropper',
  gradient: 'Gradient Transform',
  rotate3d: '3D Rotation',
  translate3d: '3D Translation',
  eraser: 'Eraser',
  text: 'Text',
  bone: 'Bone',
  warp: 'Asset Warp',
  hand: 'Hand',
  zoom: 'Zoom',
  rotateview: 'Rotate View',
  camera: 'Camera',
};
export { TOOL_TITLES };

/** Keep a panel from rebuilding under the user's cursor while they type in it. */
function busy(el: HTMLElement): boolean {
  const a = document.activeElement;
  return !!a && el.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') && (a as HTMLInputElement).type !== 'range';
}

function panel(id: string, title: string, iconName: string, build: (el: HTMLElement) => void): PanelDef {
  const el = h('div', { class: `panel-body panel-${id}` });
  return {
    id,
    title,
    icon: iconName,
    el,
    update() {
      if (busy(el)) return;
      const scroll = el.scrollTop;
      el.replaceChildren();
      build(el);
      el.scrollTop = scroll;
    },
  };
}

const fillHex = (f: Fill): string => fillColor(f);

// ---------------------------------------------------------------------------
// Properties

export const FONTS = ['Arial', 'Helvetica', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Georgia', 'Times New Roman', 'Courier New', 'Comic Sans MS', 'Impact', 'Segoe UI', 'system-ui'];

export function invertSafe(m: Mat): Mat {
  const det = m[0] * m[3] - m[1] * m[2] || 1;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

function ensurePivot(app: App, e: Element): void {
  e.tf ??= { x: 0, y: 0, r: 0, sx: 1, sy: 1, kx: 0, ky: 0, px: 0, py: 0 };
  if (e.tf.px === 0 && e.tf.py === 0) {
    const b = elementBounds({ ...e, tf: undefined } as Element, app.doc);
    if (b) {
      const before = elementMatrix(e.tf);
      e.tf.px = b.x + b.w / 2;
      e.tf.py = b.y + b.h / 2;
      const after = elementMatrix(e.tf);
      e.tf.x += before[4] - after[4];
      e.tf.y += before[5] - after[5];
    }
  }
}
export function setRot(app: App, e: Element, v: number): void {
  ensurePivot(app, e);
  if (e.tf) e.tf.r = v;
}
export function setSkew(app: App, e: Element, v: number): void {
  ensurePivot(app, e);
  if (e.tf) e.tf.kx = v;
}
export function setScale(app: App, e: Element, sx: number | null, sy: number | null): void {
  ensurePivot(app, e);
  if (!e.tf) return;
  if (sx !== null) e.tf.sx = sx;
  if (sy !== null) e.tf.sy = sy;
}

export const EASES: [Ease, string][] = [
  ['linear', 'No ease'],
  ['easeIn', 'Ease in'],
  ['easeOut', 'Ease out'],
  ['easeInOut', 'Ease in & out'],
  ['custom', 'Custom (Motion Editor)'],
  ...NAMED_EASES.map((e): [Ease, string] => [e, namedEaseLabel(e)]),
];

// ---------------------------------------------------------------------------
// Color & Swatches

export function colorPanel(app: App): PanelDef {
  let target: 'stroke' | 'fill' = 'fill';
  return panel('color', 'Color', 'bucket', (el) => {
    const o = app.opts;
    const applyFill = (f: Fill, label = 'Fill Colour') => {
      if (target === 'stroke') {
        const c = f ? fillColor(f) : o.strokeColor;
        o.strokeColor = c;
        if (app.selection.length) app.editSelection('Stroke Colour', (x) => isShape(x) && (x.style.stroke = c));
      } else {
        o.fillColor = f;
        o.fillOn = f !== null;
        if (app.selection.length)
          app.editSelection(label, (x) => {
            if (isShape(x) && !(x.kind === 'path' && x.widths)) x.style.fill = clone(f);
            else if (x.kind === 'path' && x.widths && typeof f === 'string') x.style.stroke = f;
            else if (x.kind === 'text' && typeof f === 'string') x.color = f;
          });
      }
      app.emit('ui');
    };
    const chip = (which: 'stroke' | 'fill') => {
      const b = h('button', { class: `chip ${which}${target === which ? ' active' : ''}`, title: which === 'stroke' ? 'Stroke colour' : 'Fill colour' });
      const c = which === 'stroke' ? o.strokeColor : o.fillColor;
      b.style.background = typeof c === 'string' ? c : isGradient(c) ? gradientCss(c) : isBitmapFill(c) ? bitmapCss(app, c.assetId) : 'repeating-conic-gradient(#ccc 0 25%, #fff 0 50%) 0 0/8px 8px';
      b.addEventListener('click', () => {
        target = which;
        app.emit('ui');
      });
      return b;
    };
    el.append(
      h(
        'div',
        { class: 'color-head' },
        chip('stroke'),
        chip('fill'),
        button('', () => {
          const s = o.strokeColor;
          o.strokeColor = typeof o.fillColor === 'string' ? o.fillColor : o.strokeColor;
          o.fillColor = s;
          app.emit('ui');
        }, { cls: 'icon-btn', html: icon('swap', 16), title: 'Swap stroke and fill (X)' }),
        button('', () => {
          o.strokeColor = '#000000';
          o.fillColor = '#ffffff';
          app.emit('ui');
        }, { cls: 'icon-btn', html: '<span class="bw"></span>', title: 'Black and white' }),
      ),
    );
    const cur = target === 'stroke' ? o.strokeColor : o.fillColor;
    const bitmaps = app.doc.library.filter((i): i is BitmapItem => i.kind === 'bitmap');
    const type = cur === null ? 'none' : typeof cur === 'string' ? 'solid' : cur.type;
    el.append(
      row(
        'Colour type',
        select(
          type,
          target === 'stroke'
            ? [['solid', 'Solid colour']]
            : [['none', 'None'], ['solid', 'Solid colour'], ['linear', 'Linear gradient'], ['radial', 'Radial gradient'], ...(bitmaps.length ? ([['bitmap', 'Bitmap fill']] as [string, string][]) : [])],
          (v) => {
            if (v === 'none') applyFill(null);
            else if (v === 'solid') applyFill(fillHex(cur));
            else if (v === 'bitmap') applyFill({ type: 'bitmap', assetId: bitmaps[0].id, m: [1, 0, 0, 1, 0, 0] }, 'Bitmap Fill');
            else applyFill({ type: v as Gradient['type'], angle: 0, stops: isGradient(cur) ? cur.stops : [{ offset: 0, color: fillHex(cur) }, { offset: 1, color: '#ffffff' }] }, 'Gradient');
          },
        ),
      ),
    );
    if (type === 'solid' || target === 'stroke') {
      const hex = fillHex(cur);
      const input = text(hex, (v) => /^#?[0-9a-f]{6}$/i.test(v) && applyFill(v.startsWith('#') ? v : `#${v}`));
      el.append(h('div', { class: 'grid2' }, row('Colour', color(hex, (v) => applyFill(v))), row('Hex', input)));
    } else if (isBitmapFill(cur)) {
      el.append(
        row(
          'Bitmap',
          select(cur.assetId, bitmaps.map((b): [string, string] => [b.id, b.name]), (v) => applyFill({ ...clone(cur), assetId: v }, 'Bitmap Fill')),
        ),
        hint('The picture tiles across the shape. Move, scale and rotate it with the Gradient Transform tool (F).'),
      );
    } else if (isGradient(cur)) {
      const g = clone(cur);
      const bar = h('div', { class: 'gradient-bar' });
      bar.style.background = `linear-gradient(90deg, ${g.stops.map((s) => `${s.color} ${s.offset * 100}%`).join(', ')})`;
      el.append(bar);
      g.stops.forEach((s, i) => {
        el.append(
          h(
            'div',
            { class: 'stop-row' },
            color(s.color, (v) => ((g.stops[i].color = v), applyFill(g, 'Gradient'))),
            h('input', {
              type: 'range',
              min: '0',
              max: '100',
              value: String(Math.round(s.offset * 100)),
              onchange: (ev: Event) => ((g.stops[i].offset = Number((ev.target as HTMLInputElement).value) / 100), g.stops.sort((a, b) => a.offset - b.offset), applyFill(g, 'Gradient')),
            }),
            g.stops.length > 2 ? button('', () => (g.stops.splice(i, 1), applyFill(g, 'Gradient')), { cls: 'icon-btn small', html: icon('close', 12), title: 'Remove stop' }) : h('span'),
          ),
        );
      });
      el.append(
        h('div', { class: 'btn-row' }, button('Add stop', () => (g.stops.push({ offset: 0.5, color: '#888888' }), g.stops.sort((a, b) => a.offset - b.offset), applyFill(g, 'Gradient')))),
        g.type === 'linear' ? slider('Angle', g.angle, -180, 180, (v) => ((g.angle = v), applyFill(g, 'Gradient')), 1, '°') : h('span'),
      );
    }
    el.append(hint(app.selection.length ? 'Changes apply to the selection and new shapes.' : 'Changes apply to new shapes.'));
  });
}

function bitmapCss(app: App, id: string): string {
  const it = app.doc.library.find((i) => i.id === id);
  return it && it.kind === 'bitmap' ? `url("${it.src}") center / cover` : '#808080';
}

function gradientCss(g: Gradient): string {
  const stops = g.stops.map((s) => `${s.color} ${s.offset * 100}%`).join(', ');
  return g.type === 'radial' ? `radial-gradient(circle, ${stops})` : `linear-gradient(${g.angle + 90}deg, ${stops})`;
}

export function swatchesPanel(app: App): PanelDef {
  return panel('swatches', 'Swatches', 'bucket', (el) => {
    const grid = h('div', { class: 'swatches' });
    app.doc.swatches.forEach((c, i) => {
      const b = h('button', { class: 'swatch', title: `${c} — click: fill, Shift+click: stroke, right-click: remove` });
      b.style.background = c;
      b.addEventListener('click', (e) => {
        if (e.shiftKey) {
          app.opts.strokeColor = c;
          if (app.selection.length) app.editSelection('Stroke Colour', (x) => isShape(x) && (x.style.stroke = c));
        } else {
          app.opts.fillColor = c;
          app.opts.fillOn = true;
          if (app.selection.length) app.editSelection('Fill Colour', (x) => (isShape(x) ? (x.kind === 'path' && x.widths ? (x.style.stroke = c) : (x.style.fill = c)) : x.kind === 'text' && (x.color = c)));
        }
        app.emit('ui');
      });
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        app.edit('Remove Swatch', () => app.doc.swatches.splice(i, 1));
      });
      grid.append(b);
    });
    const add = h('button', { class: 'swatch add', title: 'Add the current fill colour', html: icon('plus', 12) });
    add.addEventListener('click', () => {
      const c = fillHex(app.opts.fillColor);
      if (!app.doc.swatches.includes(c)) app.edit('Add Swatch', () => app.doc.swatches.push(c));
    });
    grid.append(add);
    el.append(grid);
  });
}

// ---------------------------------------------------------------------------
// Align

export function alignPanel(app: App): PanelDef {
  let toStage = false;
  return panel('align', 'Align', 'align-left', (el) => {
    const doAlign = (mode: string) => {
      const items = app.selectedElements();
      if (!items.length) return app.notify('Select objects to align');
      const boxes = items.map(({ layer, el: e }) => {
        const b = elementBounds(e, app.doc);
        const lm = layerMatrix(app.timeline, layer, app.frame);
        if (!b) return null;
        const p = [apply(lm, b.x, b.y), apply(lm, b.x + b.w, b.y + b.h)];
        return { x: Math.min(p[0].x, p[1].x), y: Math.min(p[0].y, p[1].y), w: Math.abs(p[1].x - p[0].x), h: Math.abs(p[1].y - p[0].y) };
      });
      const ref = toStage || items.length === 1 ? stageRect(app) : unionRects(boxes);
      if (!ref) return;
      const sorted = (axis: 'x' | 'y') => boxes.map((b, i) => ({ b, i })).filter((x) => x.b).sort((a, b) => (a.b?.[axis] ?? 0) - (b.b?.[axis] ?? 0));
      const moves: Point[] = boxes.map(() => ({ x: 0, y: 0 }));
      boxes.forEach((b, i) => {
        if (!b) return;
        const m = moves[i];
        if (mode === 'left') m.x = ref.x - b.x;
        if (mode === 'hcenter') m.x = ref.x + ref.w / 2 - (b.x + b.w / 2);
        if (mode === 'right') m.x = ref.x + ref.w - (b.x + b.w);
        if (mode === 'top') m.y = ref.y - b.y;
        if (mode === 'vcenter') m.y = ref.y + ref.h / 2 - (b.y + b.h / 2);
        if (mode === 'bottom') m.y = ref.y + ref.h - (b.y + b.h);
      });
      if (mode === 'dist-h' || mode === 'dist-v' || mode === 'space-h' || mode === 'space-v') {
        const axis = mode.endsWith('h') ? 'x' : 'y';
        const size = axis === 'x' ? 'w' : 'h';
        const list = sorted(axis);
        if (list.length < 3 && !toStage) return app.notify('Select three or more objects to distribute');
        const first = list[0].b as NonNullable<(typeof boxes)[0]>;
        const last = list[list.length - 1].b as NonNullable<(typeof boxes)[0]>;
        if (mode.startsWith('dist')) {
          const c0 = first[axis] + first[size] / 2;
          const c1 = last[axis] + last[size] / 2;
          list.forEach((x, k) => {
            const b = x.b as NonNullable<(typeof boxes)[0]>;
            moves[x.i][axis] = c0 + ((c1 - c0) * k) / (list.length - 1) - (b[axis] + b[size] / 2);
          });
        } else {
          const total = list.reduce((s, x) => s + (x.b as NonNullable<(typeof boxes)[0]>)[size], 0);
          const gap = (last[axis] + last[size] - first[axis] - total) / (list.length - 1);
          let pos = first[axis];
          list.forEach((x) => {
            const b = x.b as NonNullable<(typeof boxes)[0]>;
            moves[x.i][axis] = pos - b[axis];
            pos += b[size] + gap;
          });
        }
      }
      if (mode === 'match-w' || mode === 'match-h' || mode === 'match-both') {
        const target = toStage ? ref : { w: Math.max(...boxes.map((b) => b?.w ?? 0)), h: Math.max(...boxes.map((b) => b?.h ?? 0)) };
        app.edit('Match Size', () => {
          items.forEach(({ layer, el: e }, i) => {
            const b = boxes[i];
            const ed = app.editableElement({ layerId: layer.id, id: e.id });
            if (!b || !ed) return;
            const sx = mode !== 'match-h' && b.w ? target.w / b.w : 1;
            const sy = mode !== 'match-w' && b.h ? target.h / b.h : 1;
            const lm = layerMatrix(app.timeline, layer, app.frame);
            const m = mul(mul(translate(b.x, b.y), scale(sx, sy)), translate(-b.x, -b.y));
            app.applyMatrix(ed, mul(mul(invertSafe(lm), m), lm));
          });
        });
        return;
      }
      app.edit('Align', () => {
        items.forEach(({ layer, el: e }, i) => {
          const ed = app.editableElement({ layerId: layer.id, id: e.id });
          if (!ed) return;
          const lm = layerMatrix(app.timeline, layer, app.frame);
          const d = invertSafe(lm);
          const v = { x: d[0] * moves[i].x + d[2] * moves[i].y, y: d[1] * moves[i].x + d[3] * moves[i].y };
          app.moveElement(ed, v.x, v.y);
        });
      });
    };
    const btn = (mode: string, ic: string, title: string) => button('', () => doAlign(mode), { cls: 'icon-btn', html: icon(ic, 18), title });
    el.append(
      section('Align', h('div', { class: 'icon-row' }, btn('left', 'align-left', 'Align left edge'), btn('hcenter', 'align-hcenter', 'Align horizontal centre'), btn('right', 'align-right', 'Align right edge'), btn('top', 'align-top', 'Align top edge'), btn('vcenter', 'align-vcenter', 'Align vertical centre'), btn('bottom', 'align-bottom', 'Align bottom edge'))),
      section('Distribute', h('div', { class: 'icon-row' }, btn('dist-h', 'dist-h', 'Distribute horizontal centres'), btn('dist-v', 'dist-v', 'Distribute vertical centres'), btn('space-h', 'dist-h', 'Space evenly horizontally'), btn('space-v', 'dist-v', 'Space evenly vertically'))),
      section('Match size', h('div', { class: 'btn-row' }, button('Width', () => doAlign('match-w')), button('Height', () => doAlign('match-h')), button('Both', () => doAlign('match-both')))),
      check('Align to stage', toStage, (v) => ((toStage = v), app.emit('ui'))),
    );
  });
}

function stageRect(app: App) {
  if (app.s.levels.length > 1) return { x: -app.doc.width / 2, y: -app.doc.height / 2, w: app.doc.width, h: app.doc.height };
  return { x: 0, y: 0, w: app.doc.width, h: app.doc.height };
}

// ---------------------------------------------------------------------------
// Transform

export function transformPanel(app: App): PanelDef {
  let sx = 100;
  let sy = 100;
  let constrain = true;
  let rot = 0;
  let kx = 0;
  let ky = 0;
  return panel('transform', 'Transform', 'transform', (el) => {
    const matrix = (): Mat => {
      const sk: Mat = [1, Math.tan((ky * Math.PI) / 180), Math.tan((kx * Math.PI) / 180), 1, 0, 0];
      return mul(mul(rotate(rot), sk), scale(sx / 100, sy / 100));
    };
    el.append(
      section(
        'Scale',
        h('div', { class: 'grid2' }, row('Width %', num(sx, (v) => ((sx = v), constrain && (sy = v), app.emit('ui')))), row('Height %', num(sy, (v) => ((sy = v), constrain && (sx = v), app.emit('ui'))))),
        check('Constrain', constrain, (v) => ((constrain = v), app.emit('ui'))),
      ),
      section('Rotate and skew', row('Rotate °', num(rot, (v) => ((rot = v), app.emit('ui')))), h('div', { class: 'grid2' }, row('Skew H °', num(kx, (v) => ((kx = v), app.emit('ui')))), row('Skew V °', num(ky, (v) => ((ky = v), app.emit('ui')))))),
      h(
        'div',
        { class: 'btn-row' },
        button('Apply', () => app.transformSelection('Transform', matrix())),
        button('Copy and apply', () => {
          app.duplicate();
          app.transformSelection('Transform Copy', matrix());
        }),
      ),
      h(
        'div',
        { class: 'icon-row' },
        button('', () => app.transformSelection('Flip Horizontal', scale(-1, 1)), { cls: 'icon-btn', html: icon('flip-h', 18), title: 'Flip horizontal' }),
        button('', () => app.transformSelection('Flip Vertical', scale(1, -1)), { cls: 'icon-btn', html: icon('flip-v', 18), title: 'Flip vertical' }),
        button('Reset', () => app.editSelection('Remove Transform', (e) => {
          if (!e.tf) return;
          const b = elementBounds(e, app.doc);
          const cx = b ? b.x + b.w / 2 : 0;
          const cy = b ? b.y + b.h / 2 : 0;
          const px = e.tf.px;
          const py = e.tf.py;
          setMatrix(e.tf, [1, 0, 0, 1, 0, 0]);
          e.tf.px = px;
          e.tf.py = py;
          const nb = elementBounds(e, app.doc);
          if (nb) app.moveElement(e, cx - (nb.x + nb.w / 2), cy - (nb.y + nb.h / 2));
        }), { title: 'Remove transform' }),
      ),
    );
  });
}

// ---------------------------------------------------------------------------
// Info, History, Output, Scene

export function infoPanel(app: App, stage: Stage): PanelDef {
  const def = panel('info', 'Info', 'help', (el) => {
    const b = app.selectionBounds();
    const c = stage.cursorStage;
    const px = stage.cursor ? stage.readPixel(stage.cursor) : null;
    el.append(
      section(
        'Selection',
        b ? h('div', { class: 'grid2 info' }, h('span', {}, `X: ${b.x.toFixed(1)}`), h('span', {}, `Y: ${b.y.toFixed(1)}`), h('span', {}, `W: ${b.w.toFixed(1)}`), h('span', {}, `H: ${b.h.toFixed(1)}`)) : hint('Nothing selected'),
      ),
      section('Cursor', c ? h('div', { class: 'grid2 info' }, h('span', {}, `X: ${c.x.toFixed(1)}`), h('span', {}, `Y: ${c.y.toFixed(1)}`)) : hint('Move over the stage'), px ? h('div', { class: 'info-color' }, h('span', { class: 'swatch', style: { background: px } }), h('span', {}, px.toUpperCase())) : null),
      section('Playhead', hint(`Frame ${app.frame + 1} of ${app.timeline.frameCount} · ${(app.frame / app.doc.fps).toFixed(2)} s · ${app.crumbs().join(' › ')}`)),
    );
  });
  let pending = false;
  stage.onPointer = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (def.el.isConnected) def.update();
    });
  };
  return def;
}

/** Re-export for other panels. */
export { panel, fillHex, insertKeyframe };
