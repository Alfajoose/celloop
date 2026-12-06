// Panels: Properties (Tool / Object / Frame / Doc), Color, Swatches, Align,
// Transform, Info, History, Output and Scene.

import { NAMED_EASES, namedEaseLabel } from './eases';
import type { App, ToolId } from './app';
import { elementMatrix, layerMatrix, resolveLayer, setMatrix } from './evaluate';
import { apply, mul, rotate, scale, translate, unionRects, type Mat, type Point } from './geometry';
import { icon } from './icons';
import {
  clone,
  createTimeline,
  defaultTween,
  findItem,
  findSymbol,
  insertKeyframe,
  isShape,
  keyframeAt,
  uid,
  type Ease,
  type Element,
  type Fill,
  type Gradient,
  type InstanceEl,
  type LoopMode,
  type StrokeStyle,
  type SymbolType,
  type Tween,
} from './model';
import { elementBounds } from './render';
import type { Stage } from './stage';
import { button, check, color, h, hint, num, row, section, segmented, select, slider, text } from './ui';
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

const fillHex = (f: Fill): string => (typeof f === 'string' ? f : f ? f.stops[0]?.color ?? '#000000' : '#000000');

// ---------------------------------------------------------------------------
// Properties

export function propertiesPanel(app: App, stage: Stage, svc: Services): PanelDef {
  let tab: 'tool' | 'object' | 'frame' | 'doc' | null = null;
  let lastSel = '';
  return panel('properties', 'Properties', 'menu', (el) => {
    const selKey = app.selection.map((s) => s.id).join();
    if (selKey !== lastSel) {
      tab = null;
      lastSel = selKey;
    }
    const auto = app.selection.length ? 'object' : ['select', 'subselect', 'lasso', 'hand', 'zoom', 'rotateview', 'camera'].includes(app.tool) ? (app.s.frameSel ? 'frame' : 'doc') : 'tool';
    const cur = tab ?? auto;
    el.append(
      segmented(cur, [['tool', 'Tool'], ['object', 'Object'], ['frame', 'Frame'], ['doc', 'Doc']], (v) => {
        tab = v;
        app.emit('ui');
      }),
    );
    if (cur === 'tool') toolProps(app, el);
    else if (cur === 'object') objectProps(app, el, svc);
    else if (cur === 'frame') frameProps(app, el, svc);
    else docProps(app, stage, el);
  });
}

function strokeFill(app: App, el: HTMLElement): void {
  const o = app.opts;
  el.append(
    section(
      'Fill and stroke',
      h(
        'div',
        { class: 'grid2' },
        row('Stroke', color(o.strokeColor, (v) => setOpt(app, () => (o.strokeColor = v)))),
        row('Fill', color(fillHex(o.fillColor), (v) => setOpt(app, () => ((o.fillColor = v), (o.fillOn = true))))),
      ),
      check('Fill shapes', o.fillOn, (v) => setOpt(app, () => (o.fillOn = v))),
      h('div', { class: 'grid2' }, row('Stroke size', num(o.strokeWidth, (v) => setOpt(app, () => (o.strokeWidth = v)), { min: 0, max: 200, step: 0.5 })), row('Style', select(o.dash, [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['rough', 'Rough']], (v) => setOpt(app, () => (o.dash = v as StrokeStyle))))),
    ),
  );
}

function setOpt(app: App, fn: () => void): void {
  fn();
  app.emit('ui');
}

function drawingMode(app: App): HTMLElement {
  const o = app.opts;
  return h(
    'div',
    { class: 'drawing-mode' },
    segmented(o.objectDrawing ? 'object' : 'merge', [['merge', 'Merge Drawing'], ['object', 'Object Drawing']], (v) => setOpt(app, () => (o.objectDrawing = v === 'object'))),
    hint(o.objectDrawing ? 'New shapes stay separate objects.' : 'Overlapping raw shapes cut into each other.'),
  );
}

function toolProps(app: App, el: HTMLElement): void {
  const o = app.opts;
  const t = app.tool;
  el.append(h('div', { class: 'tool-head' }, h('span', { html: icon(t, 18) }), h('b', {}, TOOL_TITLES[t])));
  switch (t) {
    case 'brush':
      el.append(
        section(
          'Brush',
          row('Brush type', select(o.brushType, [['classic', 'Classic Brush'], ['fluid', 'Fluid Brush'], ['paint', 'Paint Brush']], (v) => setOpt(app, () => (o.brushType = v as typeof o.brushType)))),
          slider('Size', o.brushSize, 1, 200, (v) => setOpt(app, () => (o.brushSize = v)), 1, ' px'),
          slider('Smoothing', o.smoothing, 0, 100, (v) => setOpt(app, () => (o.smoothing = v))),
          check('Pressure (pen tablet)', o.pressure, (v) => setOpt(app, () => (o.pressure = v)), 'Use pen pressure from a tablet such as XP-Pen or Wacom'),
          row('Colour', color(fillHex(o.fillColor), (v) => setOpt(app, () => ((o.fillColor = v), (o.fillOn = true))))),
          o.brushType === 'paint' ? row('Stroke style', select(o.dash, [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['rough', 'Rough']], (v) => setOpt(app, () => (o.dash = v as StrokeStyle)))) : null,
          hint('Fluid Brush varies width with pressure (or speed with a mouse). [ and ] change the size.'),
        ),
        drawingMode(app),
      );
      break;
    case 'pencil':
    case 'pen':
    case 'line':
      strokeFill(app, el);
      if (t === 'pencil') el.append(section('Pencil', slider('Smoothing', o.smoothing, 0, 100, (v) => setOpt(app, () => (o.smoothing = v)))));
      if (t === 'pen') el.append(hint('Click to add corners, drag for curves. Click the first point to close; Enter or double-click finishes.'));
      el.append(drawingMode(app));
      break;
    case 'rect':
      strokeFill(app, el);
      el.append(section('Rectangle options', slider('Corner radius', o.rectRadius, 0, 200, (v) => setOpt(app, () => (o.rectRadius = v)))), drawingMode(app), hint('Shift draws a square; Alt draws from the centre.'));
      break;
    case 'oval':
      strokeFill(app, el);
      el.append(
        section(
          'Oval options',
          slider('Start angle', o.ovalStart, 0, 360, (v) => setOpt(app, () => (o.ovalStart = v)), 1, '°'),
          slider('End angle', o.ovalEnd, 0, 360, (v) => setOpt(app, () => (o.ovalEnd = v)), 1, '°'),
          slider('Inner radius', Math.round(o.ovalInner * 100), 0, 99, (v) => setOpt(app, () => (o.ovalInner = v / 100)), 1, '%'),
        ),
        drawingMode(app),
      );
      break;
    case 'star':
      strokeFill(app, el);
      el.append(
        section(
          'Tool settings',
          row('Style', select(o.starStyle, [['star', 'Star'], ['polygon', 'Polygon']], (v) => setOpt(app, () => (o.starStyle = v as 'star' | 'polygon')))),
          slider('Sides', o.starSides, 3, 32, (v) => setOpt(app, () => (o.starSides = v))),
          slider('Star point size', Math.round(o.starDepth * 100), 5, 100, (v) => setOpt(app, () => (o.starDepth = v / 100)), 1, '%'),
        ),
        drawingMode(app),
      );
      break;
    case 'bucket':
      el.append(
        section(
          'Paint Bucket',
          row('Fill', color(fillHex(o.fillColor), (v) => setOpt(app, () => (o.fillColor = v)))),
          row('Gap size', select(o.gap, [['none', "Don't close gaps"], ['small', 'Close small gaps'], ['medium', 'Close medium gaps'], ['large', 'Close large gaps']], (v) => setOpt(app, () => (o.gap = v as typeof o.gap)))),
          hint('Click inside an outline to fill it. Gradients from the Color panel are used too.'),
        ),
      );
      break;
    case 'ink':
      strokeFill(app, el);
      el.append(hint('Click a shape to apply the stroke colour, size and style.'));
      break;
    case 'eraser':
      el.append(
        section(
          'Eraser',
          row('Mode', select(o.eraserMode, [['normal', 'Erase normal'], ['objects', 'Erase objects']], (v) => setOpt(app, () => (o.eraserMode = v as typeof o.eraserMode)))),
          slider('Size', o.eraserSize, 2, 200, (v) => setOpt(app, () => (o.eraserSize = v)), 1, ' px'),
        ),
      );
      break;
    case 'text':
      el.append(
        section(
          'Character',
          row('Font', select(o.font, FONTS.map((f) => [f, f] as [string, string]), (v) => setOpt(app, () => (o.font = v)))),
          h('div', { class: 'grid2' }, row('Size', num(o.fontSize, (v) => setOpt(app, () => (o.fontSize = v)), { min: 4, max: 500 })), row('Colour', color(o.textColor, (v) => setOpt(app, () => (o.textColor = v))))),
          h('div', { class: 'btn-row' }, check('Bold', o.bold, (v) => setOpt(app, () => (o.bold = v))), check('Italic', o.italic, (v) => setOpt(app, () => (o.italic = v)))),
          row('Align', select(o.align, [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], (v) => setOpt(app, () => (o.align = v as typeof o.align)))),
        ),
      );
      break;
    case 'bone':
      el.append(hint('Drag from one piece to another to link them with a bone. Then pose the chain by dragging with the Selection tool; posing on a new frame makes a keyframe.'));
      break;
    case 'warp':
      el.append(hint('Drag on a bitmap or shape to bend it with a soft warp. Break symbols apart first to warp their artwork.'));
      break;
    case 'camera':
      el.append(hint('Drag to move the camera, Shift-drag to rotate, scroll to zoom. Double-click resets. Animate it with keyframes on the Camera layer.'));
      break;
    default:
      el.append(hint('Select objects to see their properties.'));
  }
}

const FONTS = ['Arial', 'Helvetica', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Georgia', 'Times New Roman', 'Courier New', 'Comic Sans MS', 'Impact', 'Segoe UI', 'system-ui'];

function objectProps(app: App, el: HTMLElement, svc: Services): void {
  const items = app.selectedElements();
  if (!items.length) {
    el.append(hint('Nothing selected.'));
    return;
  }
  // Position and size (in the current timeline's space).
  const b = app.selectionBounds();
  if (b) {
    const resize = (w: number | null, hh: number | null) => {
      const sx = w !== null && b.w ? w / b.w : 1;
      const sy = hh !== null && b.h ? hh / b.h : 1;
      const m = mul(mul(translate(b.x, b.y), scale(sx, sy)), translate(-b.x, -b.y));
      app.editSelection('Resize', (e, layer) => {
        const lm = layerMatrix(app.timeline, layer, app.frame);
        app.applyMatrix(e, mul(mul(invertSafe(lm), m), lm));
      });
    };
    el.append(
      section(
        'Position and size',
        h(
          'div',
          { class: 'grid2' },
          row('X', num(b.x, (v) => app.transformSelection('Move', translate(v - b.x, 0)), { step: 0.1 })),
          row('Y', num(b.y, (v) => app.transformSelection('Move', translate(0, v - b.y)), { step: 0.1 })),
          row('W', num(b.w, (v) => resize(v, null), { min: 0.1, step: 0.1 })),
          row('H', num(b.h, (v) => resize(null, v), { min: 0.1, step: 0.1 })),
        ),
      ),
    );
  }
  if (items.length > 1) {
    el.append(hint(`${items.length} objects selected.`));
    return;
  }
  const { el: e, layer } = items[0];
  const tf = e.tf;
  el.append(
    section(
      'Transform',
      h(
        'div',
        { class: 'grid2' },
        row('Rotate', num(tf?.r ?? 0, (v) => app.editSelection('Rotate', (x) => setRot(app, x, v)), { step: 1 })),
        row('Skew', num(tf?.kx ?? 0, (v) => app.editSelection('Skew', (x) => setSkew(app, x, v)), { step: 1 })),
        row('Scale X %', num((tf?.sx ?? 1) * 100, (v) => app.editSelection('Scale', (x) => setScale(app, x, v / 100, null)), { step: 1 })),
        row('Scale Y %', num((tf?.sy ?? 1) * 100, (v) => app.editSelection('Scale', (x) => setScale(app, x, null, v / 100)), { step: 1 })),
      ),
    ),
  );
  if (e.kind === 'instance') instanceProps(app, el, e, layer.id, svc);
  else if (isShape(e)) {
    el.append(h('div', { class: 'tool-head' }, h('b', {}, e.object ? 'Drawing Object' : 'Shape'), h('span', { class: 'muted' }, ` · ${e.kind}`)));
    const st = e.style;
    el.append(
      section(
        'Fill and stroke',
        h(
          'div',
          { class: 'grid2' },
          row('Stroke', color(st.stroke, (v) => app.editSelection('Stroke Colour', (x) => isShape(x) && (x.style.stroke = v)))),
          row('Fill', color(fillHex(st.fill), (v) => app.editSelection('Fill Colour', (x) => isShape(x) && (x.style.fill = v)))),
          row('Stroke size', num(st.strokeWidth, (v) => app.editSelection('Stroke Size', (x) => isShape(x) && (x.style.strokeWidth = v)), { min: 0, step: 0.5 })),
          row('Style', select(st.dash ?? 'solid', [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['rough', 'Rough']], (v) => app.editSelection('Stroke Style', (x) => isShape(x) && (x.style.dash = v as StrokeStyle)))),
        ),
        check('No fill', !st.fill, (v) => app.editSelection('Fill', (x) => isShape(x) && (x.style.fill = v ? null : app.opts.fillColor))),
        check('Object drawing (keep separate)', !!e.object, (v) => app.editSelection('Drawing Object', (x) => (x.object = v))),
      ),
    );
    if (e.kind === 'rect') el.append(section('Rectangle', slider('Corner radius', e.radius, 0, 200, (v) => app.editSelection('Corner Radius', (x) => x.kind === 'rect' && (x.radius = v)))));
    if (e.kind === 'oval') el.append(section('Oval', slider('Start', e.start, 0, 360, (v) => app.editSelection('Oval', (x) => x.kind === 'oval' && (x.start = v))), slider('End', e.end, 0, 360, (v) => app.editSelection('Oval', (x) => x.kind === 'oval' && (x.end = v))), slider('Inner %', Math.round(e.inner * 100), 0, 99, (v) => app.editSelection('Oval', (x) => x.kind === 'oval' && (x.inner = v / 100)))));
    if (e.kind === 'star') el.append(section('PolyStar', slider('Sides', e.sides, 3, 32, (v) => app.editSelection('PolyStar', (x) => x.kind === 'star' && (x.sides = v))), check('Star', e.star, (v) => app.editSelection('PolyStar', (x) => x.kind === 'star' && (x.star = v)))));
  } else if (e.kind === 'text') {
    const ta = h('textarea', { rows: 3 }) as HTMLTextAreaElement;
    ta.value = e.text;
    ta.addEventListener('change', () => app.editSelection('Edit Text', (x) => x.kind === 'text' && (x.text = ta.value)));
    ta.addEventListener('keydown', (ev) => ev.stopPropagation());
    el.append(
      section(
        'Text',
        ta,
        row('Font', select(e.font, FONTS.map((f) => [f, f] as [string, string]), (v) => app.editSelection('Font', (x) => x.kind === 'text' && (x.font = v)))),
        h('div', { class: 'grid2' }, row('Size', num(e.size, (v) => app.editSelection('Font Size', (x) => x.kind === 'text' && (x.size = v)), { min: 2 })), row('Colour', color(e.color, (v) => app.editSelection('Text Colour', (x) => x.kind === 'text' && (x.color = v))))),
        h('div', { class: 'btn-row' }, check('Bold', e.bold, (v) => app.editSelection('Bold', (x) => x.kind === 'text' && (x.bold = v))), check('Italic', e.italic, (v) => app.editSelection('Italic', (x) => x.kind === 'text' && (x.italic = v)))),
        row('Align', select(e.align, [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], (v) => app.editSelection('Align Text', (x) => x.kind === 'text' && (x.align = v as typeof e.align)))),
        row('Line height', num(e.lineHeight, (v) => app.editSelection('Line Height', (x) => x.kind === 'text' && (x.lineHeight = v)), { min: 0.5, max: 4, step: 0.05 })),
      ),
    );
  } else if (e.kind === 'bitmap') {
    const item = findItem(app.doc, e.assetId);
    el.append(section('Bitmap', hint(item ? `${item.name}` : 'Missing bitmap'), e.mesh ? button('Remove warp', () => app.editSelection('Remove Warp', (x) => x.kind === 'bitmap' && delete x.mesh)) : hint('Use Asset Warp (W) to bend it.')));
  } else if (e.kind === 'group') {
    el.append(section('Group', hint(`${e.children.length} items`), button('Ungroup', () => app.ungroup())));
  }
}

function invertSafe(m: Mat): Mat {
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
function setRot(app: App, e: Element, v: number): void {
  ensurePivot(app, e);
  if (e.tf) e.tf.r = v;
}
function setSkew(app: App, e: Element, v: number): void {
  ensurePivot(app, e);
  if (e.tf) e.tf.kx = v;
}
function setScale(app: App, e: Element, sx: number | null, sy: number | null): void {
  ensurePivot(app, e);
  if (!e.tf) return;
  if (sx !== null) e.tf.sx = sx;
  if (sy !== null) e.tf.sy = sy;
}

function instanceProps(app: App, el: HTMLElement, e: InstanceEl, _layerId: string, svc: Services): void {
  const sym = findSymbol(app.doc, e.symbolId);
  const syms = app.doc.library.filter((i) => i.kind === 'symbol');
  el.append(
    h('div', { class: 'tool-head' }, h('span', { html: icon(sym?.type ?? 'symbol', 18) }), h('b', {}, sym?.name ?? 'Missing symbol'), h('span', { class: 'muted' }, ` · ${sym?.type ?? ''}`)),
    section(
      'Instance',
      row('Instance name', text(e.instanceName ?? '', (v) => app.editSelection('Instance Name', (x) => x.kind === 'instance' && (x.instanceName = v.trim() || undefined)), '<Instance name>')),
      row('Swap symbol', select(e.symbolId, syms.map((s) => [s.id, s.name] as [string, string]), (v) => app.editSelection('Swap Symbol', (x) => x.kind === 'instance' && (x.symbolId = v)))),
      row(
        'Behaviour',
        select(sym?.type ?? 'graphic', [['graphic', 'Graphic'], ['movieclip', 'Movie Clip'], ['button', 'Button']], (v) =>
          app.edit('Symbol Type', () => {
            if (sym) {
              sym.type = v as SymbolType;
              if (v === 'button' && sym.timeline.frameCount < 4) sym.timeline.frameCount = 4;
            }
          }),
        ),
      ),
    ),
  );
  if (sym?.type === 'graphic' || !sym) {
    el.append(
      section(
        'Looping',
        row('Loop', select(e.loop, [['loop', 'Loop'], ['once', 'Play once'], ['single', 'Single frame'], ['reverse', 'Play reverse once']], (v) => app.editSelection('Looping', (x) => x.kind === 'instance' && (x.loop = v as LoopMode)))),
        row('First frame', num(e.firstFrame + 1, (v) => app.editSelection('First Frame', (x) => x.kind === 'instance' && (x.firstFrame = Math.max(0, Math.round(v) - 1))), { min: 1, max: sym?.timeline.frameCount ?? 1 })),
        button('Frame Picker…', () => svc.showPanel('framepicker')),
      ),
    );
  }
  if (sym?.type === 'button') {
    el.append(section('Button', hint(e.onClick ? 'Has a click action.' : 'No click action.'), button('Edit click action…', () => svc.showPanel('actions'))));
  }
  const fx = e.fx;
  const mode = fx.tint && fx.tintAmount > 0 ? 'tint' : fx.brightness !== 0 ? 'brightness' : fx.alpha < 1 ? 'alpha' : 'none';
  const effect = section(
    'Colour effect',
    row(
      'Style',
      select(mode, [['none', 'None'], ['alpha', 'Alpha'], ['brightness', 'Brightness'], ['tint', 'Tint']], (v) =>
        app.editSelection('Colour Effect', (x) => {
          if (x.kind !== 'instance') return;
          x.fx = { alpha: v === 'alpha' ? 0.5 : 1, brightness: v === 'brightness' ? 0.3 : 0, tint: v === 'tint' ? '#ff7a59' : null, tintAmount: v === 'tint' ? 0.5 : 0 };
        }),
      ),
    ),
  );
  if (mode === 'alpha') effect.querySelector('.section-body')?.append(slider('Alpha', Math.round(fx.alpha * 100), 0, 100, (v) => app.editSelection('Alpha', (x) => x.kind === 'instance' && (x.fx.alpha = v / 100)), 1, '%'));
  if (mode === 'brightness') effect.querySelector('.section-body')?.append(slider('Brightness', Math.round(fx.brightness * 100), -100, 100, (v) => app.editSelection('Brightness', (x) => x.kind === 'instance' && (x.fx.brightness = v / 100)), 1, '%'));
  if (mode === 'tint')
    effect.querySelector('.section-body')?.append(
      row('Tint colour', color(fx.tint ?? '#ff7a59', (v) => app.editSelection('Tint', (x) => x.kind === 'instance' && (x.fx.tint = v)))),
      slider('Tint amount', Math.round(fx.tintAmount * 100), 0, 100, (v) => app.editSelection('Tint', (x) => x.kind === 'instance' && (x.fx.tintAmount = v / 100)), 1, '%'),
    );
  el.append(effect, section('Filters and blending', hint(e.filters?.length || e.blend ? `${e.filters?.length ?? 0} filter(s)${e.blend ? `, ${e.blend} blend` : ''}.` : 'No filters.'), button('Open Effects panel', () => svc.showPanel('effects'))), button('Edit symbol', () => app.enterSymbol(e.symbolId, null)), button('Edit in place', () => {
    const it = app.selectedElements()[0];
    if (it && it.el.kind === 'instance') app.editInstanceInPlace(it.layer, it.el);
  }));
}

const EASES: [Ease, string][] = [
  ['linear', 'No ease'],
  ['easeIn', 'Ease in'],
  ['easeOut', 'Ease out'],
  ['easeInOut', 'Ease in & out'],
  ['custom', 'Custom (Motion Editor)'],
  ...NAMED_EASES.map((e): [Ease, string] => [e, namedEaseLabel(e)]),
];

function frameProps(app: App, el: HTMLElement, svc: Services): void {
  const layer = app.layer;
  const r = resolveLayer(layer, app.frame);
  const kf = r.key;
  const exact = keyframeAt(layer, app.frame);
  el.append(h('div', { class: 'tool-head' }, h('span', { html: icon('key', 16) }), h('b', {}, `${layer.name} · frame ${app.frame + 1}`)), hint(exact ? 'Keyframe' : `Exposure of the keyframe at frame ${kf.frame + 1}`));
  const edit = (label: string, fn: (k: typeof kf) => void) => app.edit(label, () => fn(kf));
  el.append(
    section(
      'Label',
      row('Name', text(kf.label ?? '', (v) => edit('Frame Label', (k) => (v.trim() ? (k.label = v.trim()) : delete k.label)), 'Frame label')),
    ),
  );
  if (layer.type !== 'audio' && layer.type !== 'folder') {
    const next = layer.keyframes[r.keyIndex + 1];
    const tw = kf.tween;
    const tweenSec = section(
      'Tweening',
      row(
        'Tween',
        select(tw?.type ?? 'none', [['none', 'None'], ['classic', 'Classic'], ['shape', 'Shape'], ['motion', 'Motion']], (v) => {
          if (v === 'none') edit('Remove Tween', (k) => (k.tween = null));
          else {
            if (!next) {
              app.s.frameSel = { layers: [layer.id], start: kf.frame, end: kf.frame };
              svc.run(`insert.${v}Tween`);
            } else edit('Create Tween', (k) => (k.tween = { ...defaultTween(v as Tween['type']), ease: k.tween?.ease ?? 'linear' }));
          }
        }),
      ),
    );
    if (tw) {
      tweenSec.querySelector('.section-body')?.append(
        row('Ease', select(tw.ease, EASES, (v) => edit('Ease', (k) => k.tween && (k.tween.ease = v as Ease)))),
        h('div', { class: 'grid2' }, row('Rotate (spins)', num(tw.spins, (v) => edit('Tween Rotation', (k) => k.tween && (k.tween.spins = Math.round(v))), { min: -20, max: 20 }))),
        tw.type === 'motion' ? check('Orient to path', tw.orient, (v) => edit('Orient to Path', (k) => k.tween && (k.tween.orient = v))) : h('span'),
        tw.type === 'motion' && tw.path ? button('Straighten path', () => edit('Straighten Path', (k) => k.tween && (k.tween.path = null))) : h('span'),
        tw.type === 'motion' ? hint('Drag the purple handle on stage to curve the path.') : h('span'),
        button('Open Motion Editor', () => svc.showPanel('motion')),
      );
      if (!next) tweenSec.querySelector('.section-body')?.append(hint('Add a keyframe later on this layer to give the tween an end.'));
    }
    el.append(tweenSec);
  }
  // Sound
  const sounds = app.doc.library.filter((i) => i.kind === 'sound');
  const snd = kf.sound;
  const soundSec = section(
    'Sound',
    row(
      'Name',
      select(snd?.assetId ?? '', [['', 'None'], ...sounds.map((s) => [s.id, s.name] as [string, string])], (v) =>
        edit('Frame Sound', (k) => {
          if (!v) delete k.sound;
          else k.sound = { assetId: v, sync: k.sound?.sync ?? 'stream', loops: k.sound?.loops ?? 1 };
          const item = findItem(app.doc, v);
          if (item?.kind === 'sound') app.timeline.frameCount = Math.max(app.timeline.frameCount, k.frame + Math.ceil(item.duration * app.doc.fps));
        }),
      ),
    ),
  );
  if (snd) {
    soundSec.querySelector('.section-body')?.append(
      h('div', { class: 'grid2' }, row('Sync', select(snd.sync, [['stream', 'Stream'], ['event', 'Event']], (v) => edit('Sound Sync', (k) => k.sound && (k.sound.sync = v as 'stream' | 'event')))), row('Repeat', num(snd.loops, (v) => edit('Sound Repeat', (k) => k.sound && (k.sound.loops = Math.max(1, Math.round(v)))), { min: 1, max: 99 }))),
      hint('Stream sounds follow the playhead when scrubbing; event sounds play through once triggered.'),
      button('Auto Lip-Sync…', () => svc.run('lipsync')),
    );
  }
  el.append(soundSec);
  // Camera / layer transform
  if (layer.type === 'camera') {
    const t = r.transform;
    const set = (label: string, fn: (k: typeof kf) => void) =>
      app.edit(label, () => {
        const k = app.editTarget(layer);
        if (k) fn(k);
      });
    el.append(
      section(
        'Camera',
        h(
          'div',
          { class: 'grid2' },
          row('X', num(t.x, (v) => set('Camera X', (k) => (k.transform.x = v)))),
          row('Y', num(t.y, (v) => set('Camera Y', (k) => (k.transform.y = v)))),
          row('Zoom %', num(100 / t.scale, (v) => set('Camera Zoom', (k) => (k.transform.scale = 100 / Math.max(1, v))), { min: 1, max: 2000 })),
          row('Rotation', num(t.rotation, (v) => set('Camera Rotation', (k) => (k.transform.rotation = v)))),
        ),
        check('View through camera', app.cameraView, (v) => ((app.cameraView = v), app.emit('ui'))),
      ),
    );
  }
  el.append(section('Actions', hint(kf.script ? kf.script.split('\n')[0].slice(0, 60) : 'No script on this keyframe.'), button('Edit in Actions panel', () => svc.showPanel('actions'))));
}

function docProps(app: App, stage: Stage, el: HTMLElement): void {
  const d = app.doc;
  el.append(
    h('div', { class: 'tool-head' }, h('span', { html: icon('scene', 16) }), h('b', {}, 'Document')),
    section(
      'Document settings',
      row('Name', text(d.name, (v) => app.edit('Rename Document', () => (d.name = v.trim() || d.name)))),
      h(
        'div',
        { class: 'grid2' },
        row('Width', num(d.width, (v) => app.edit('Stage Size', () => (d.width = Math.round(v))), { min: 16, max: 8192 })),
        row('Height', num(d.height, (v) => app.edit('Stage Size', () => (d.height = Math.round(v))), { min: 16, max: 8192 })),
        row('FPS', num(d.fps, (v) => app.edit('Frame Rate', () => (d.fps = Math.round(v))), { min: 1, max: 120 })),
        row('Stage colour', color(d.background, (v) => app.edit('Stage Colour', () => (d.background = v)))),
      ),
      row('Frames in this timeline', num(app.timeline.frameCount, (v) => app.edit('Timeline Length', () => (app.timeline.frameCount = Math.max(1, Math.round(v)))), { min: 1, max: 100000 })),
      h('div', { class: 'btn-row' }, button('Fit stage', () => stage.fit()), button('Center stage', () => stage.centerStage())),
    ),
  );
}

// ---------------------------------------------------------------------------
// Color & Swatches

export function colorPanel(app: App): PanelDef {
  let target: 'stroke' | 'fill' = 'fill';
  return panel('color', 'Color', 'bucket', (el) => {
    const o = app.opts;
    const applyFill = (f: Fill, label = 'Fill Colour') => {
      if (target === 'stroke') {
        const c = typeof f === 'string' ? f : f ? f.stops[0].color : o.strokeColor;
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
      b.style.background = typeof c === 'string' ? c : c ? gradientCss(c) : 'repeating-conic-gradient(#ccc 0 25%, #fff 0 50%) 0 0/8px 8px';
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
    const type = cur === null ? 'none' : typeof cur === 'string' ? 'solid' : cur.type;
    el.append(
      row(
        'Colour type',
        select(type, target === 'stroke' ? [['solid', 'Solid colour']] : [['none', 'None'], ['solid', 'Solid colour'], ['linear', 'Linear gradient'], ['radial', 'Radial gradient']], (v) => {
          if (v === 'none') applyFill(null);
          else if (v === 'solid') applyFill(fillHex(cur));
          else applyFill({ type: v as Gradient['type'], angle: 0, stops: typeof cur === 'object' && cur ? cur.stops : [{ offset: 0, color: fillHex(cur) }, { offset: 1, color: '#ffffff' }] }, 'Gradient');
        }),
      ),
    );
    if (type === 'solid' || target === 'stroke') {
      const hex = fillHex(cur);
      const input = text(hex, (v) => /^#?[0-9a-f]{6}$/i.test(v) && applyFill(v.startsWith('#') ? v : `#${v}`));
      el.append(h('div', { class: 'grid2' }, row('Colour', color(hex, (v) => applyFill(v))), row('Hex', input)));
    } else if (cur && typeof cur === 'object') {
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

export function historyPanel(app: App): PanelDef {
  return panel('history', 'History', 'undo', (el) => {
    const done = app.history.done;
    const undone = app.history.undone;
    el.append(
      h('div', { class: 'btn-row' }, button('Undo', () => app.undo()), button('Redo', () => app.redo())),
    );
    const list = h('div', { class: 'history' });
    const item = (label: string, n: number, state: 'done' | 'current' | 'undone') => {
      const b = h('button', { class: `history-item ${state}` }, label);
      b.addEventListener('click', () => app.historyTo(n));
      return b;
    };
    list.append(item('Open document', 0, done.length === 0 ? 'current' : 'done'));
    done.forEach((l, i) => list.append(item(l, i + 1, i === done.length - 1 ? 'current' : 'done')));
    undone.forEach((l, i) => list.append(item(l, done.length + i + 1, 'undone')));
    el.append(list);
    requestAnimationFrame(() => list.querySelector('.current')?.scrollIntoView({ block: 'nearest' }));
  });
}

export function outputPanel(app: App): PanelDef {
  return panel('output', 'Output', 'script', (el) => {
    el.append(h('div', { class: 'btn-row' }, button('Clear', () => ((app.output.length = 0), app.emit('output')))));
    const pre = h('pre', { class: 'output' }, app.output.join('\n') || '');
    el.append(pre);
    requestAnimationFrame(() => (pre.scrollTop = pre.scrollHeight));
  });
}

export function scenePanel(app: App): PanelDef {
  return panel('scene', 'Scene', 'scene', (el) => {
    const d = app.doc;
    const list = h('div', { class: 'scene-list' });
    d.scenes.forEach((sc, i) => {
      const b = h('div', { class: `scene-item${sc.id === app.scene.id ? ' active' : ''}` });
      const name = h('span', {}, sc.name);
      b.append(h('span', { html: icon('scene', 14) }), name);
      b.addEventListener('click', () => app.switchScene(sc.id));
      b.addEventListener('dblclick', () => {
        const n = prompt('Scene name', sc.name);
        if (n?.trim()) app.edit('Rename Scene', () => (sc.name = n.trim()));
      });
      const up = button('', () => app.edit('Move Scene', () => i > 0 && d.scenes.splice(i - 1, 0, ...d.scenes.splice(i, 1))), { cls: 'icon-btn small', html: icon('up', 12), title: 'Move up' });
      b.append(up);
      list.append(b);
    });
    el.append(
      list,
      h(
        'div',
        { class: 'btn-row' },
        button('Add', () => {
          const sc = { id: uid('scene'), name: `Scene ${d.scenes.length + 1}`, timeline: createTimeline(24) };
          app.edit('Add Scene', () => d.scenes.push(sc));
          app.switchScene(sc.id);
        }),
        button('Duplicate', () => {
          const src = app.scene;
          const sc = { ...clone(src), id: uid('scene'), name: `${src.name} copy` };
          app.edit('Duplicate Scene', () => d.scenes.splice(d.scenes.indexOf(src) + 1, 0, sc));
          app.switchScene(sc.id);
        }),
        button('Delete', () => {
          if (d.scenes.length < 2) return app.notify('A document needs at least one scene');
          const src = app.scene;
          const next = d.scenes.find((s) => s !== src) as (typeof d.scenes)[0];
          app.switchScene(next.id);
          app.edit('Delete Scene', () => d.scenes.splice(d.scenes.indexOf(src), 1));
        }),
      ),
      hint('Scenes play one after another in Test Movie and exports of the whole movie.'),
    );
  });
}

/** Re-export for other panels. */
export { panel, fillHex, insertKeyframe };
