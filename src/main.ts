import './style.css';
import { App, type ToolId } from './app';
import { exportPNG, exportSpriteSheet, exportWebM } from './export';
import { translateShape } from './geometry';
import { icon } from './icons';
import { MenuBar, type Menu } from './menubar';
import { createDoc } from './model';
import { Panel, TOOL_NAMES } from './props';
import { sampleDoc } from './sample';
import { Stage } from './stage';
import { desktop, loadAutosave, openProject, resetProjectPath, saveProject } from './storage';
import { Timeline, timelineActions } from './timeline';

const VERSION = '0.1.0';

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const node = document.querySelector<T>(sel);
  if (!node) throw new Error(`Missing ${sel}`);
  return node;
};

const app = new App(loadAutosave() ?? sampleDoc());
document.body.classList.toggle('desktop', !!desktop);

// --- Toast -------------------------------------------------------------------
const toast = $('#toast');
let toastTimer: ReturnType<typeof setTimeout> | undefined;
app.notify = (message) => {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
};

// --- Tool strip --------------------------------------------------------------
const TOOL_GROUPS: [ToolId, string][][] = [
  [
    ['select', 'V'],
    ['transform', 'Q'],
  ],
  [
    ['brush', 'B'],
    ['eraser', 'E'],
    ['rect', 'R'],
    ['ellipse', 'O'],
    ['line', 'N'],
  ],
  [
    ['fill', 'K'],
    ['eyedropper', 'I'],
  ],
  [
    ['hand', 'H'],
    ['zoom', 'Z'],
  ],
];
const toolKeys = new Map(TOOL_GROUPS.flat().map(([id, key]) => [key.toLowerCase(), id]));

const toolbar = $('#toolbar');
const toolButtons = new Map<ToolId, HTMLButtonElement>();
for (const group of TOOL_GROUPS) {
  const g = document.createElement('div');
  g.className = 'tool-group';
  for (const [id, key] of group) {
    const b = document.createElement('button');
    b.className = 'tool';
    b.title = `${TOOL_NAMES[id]} (${key})`;
    b.innerHTML = icon(id);
    b.addEventListener('click', () => app.setTool(id));
    toolButtons.set(id, b);
    g.append(b);
  }
  toolbar.append(g);
}

const colors = document.createElement('div');
colors.className = 'tool-colors';
colors.innerHTML = `
  <button class="mini" data-action="swap-colors" title="Swap stroke and fill (X)">${icon('swap')}</button>
  <div class="color-stack">
    <label class="chip stroke" title="Stroke colour"><input type="color" id="stroke-color"></label>
    <label class="chip fill" title="Fill colour"><input type="color" id="fill-color"></label>
  </div>
  <button class="mini fill-toggle" id="fill-on" title="Fill new rectangles and ovals"></button>`;
toolbar.append(colors);

const strokeInput = $<HTMLInputElement>('#stroke-color');
const fillInput = $<HTMLInputElement>('#fill-color');
const fillOnBtn = $<HTMLButtonElement>('#fill-on');

strokeInput.addEventListener('input', () => {
  app.strokeColor = strokeInput.value;
  app.emit('ui');
});
fillInput.addEventListener('input', () => {
  app.fillColor = fillInput.value;
  app.emit('ui');
});
fillOnBtn.addEventListener('click', () => {
  app.fillOn = !app.fillOn;
  app.emit('ui');
});

function swapColors(): void {
  [app.strokeColor, app.fillColor] = [app.fillColor, app.strokeColor];
  app.emit('ui');
}

function syncToolbar(): void {
  for (const [id, b] of toolButtons) b.classList.toggle('on', app.tool === id);
  strokeInput.value = app.strokeColor;
  fillInput.value = app.fillColor;
  (strokeInput.parentElement as HTMLElement).style.background = app.strokeColor;
  (fillInput.parentElement as HTMLElement).style.background = app.fillColor;
  fillOnBtn.classList.toggle('on', app.fillOn);
  fillOnBtn.textContent = app.fillOn ? 'Fill' : 'No fill';
  $('#stage-wrap').dataset.tool = app.tool;
}

// --- Stage, timeline, panel --------------------------------------------------
const stage = new Stage(app, $<HTMLCanvasElement>('#stage'), $('#stage-wrap'));
new Timeline(app, $('#timeline'));
const panel = new Panel(app, $('#panel'));

const zoomSelect = $<HTMLSelectElement>('#zoom');
const customZoom = document.createElement('option');
zoomSelect.prepend(customZoom);
stage.onZoom = (z) => {
  const pct = `${Math.round(z * 100)}%`;
  customZoom.textContent = pct;
  customZoom.value = String(z);
  zoomSelect.value = app.zoom === 'fit' ? 'fit' : String(z);
  const preset = [...zoomSelect.options].some((o) => o !== customZoom && o.value === String(z));
  customZoom.hidden = app.zoom === 'fit' || preset;
  if (app.zoom === 'fit') customZoom.textContent = `Fit (${pct})`;
  customZoom.hidden = preset && app.zoom !== 'fit';
  zoomSelect.value = app.zoom === 'fit' ? String(z) : String(z);
};
zoomSelect.addEventListener('change', () => {
  if (zoomSelect.value === 'fit') {
    app.zoom = 'fit';
    stage.fit();
  } else stage.setZoom(Number(zoomSelect.value));
  zoomSelect.blur();
});
stage.layout();

// --- Files & export ----------------------------------------------------------
let exporting = false;

async function runExport(kind: 'webm' | 'png' | 'sheet'): Promise<void> {
  if (exporting) return;
  exporting = true;
  app.stop();
  try {
    if (kind === 'png') await exportPNG(app.doc, app.frame);
    if (kind === 'sheet') await exportSpriteSheet(app.doc);
    if (kind === 'webm') {
      app.notify('Recording video…');
      await exportWebM(app.doc, (p) => app.notify(`Recording video… ${Math.round(p * 100)}%`));
      app.notify('Video exported');
    }
  } catch (err) {
    app.notify(err instanceof Error ? err.message : 'Export failed');
  } finally {
    exporting = false;
  }
}

const confirmDiscard = () => !app.dirty || confirm('Discard unsaved changes to this animation?');

async function save(saveAs = false): Promise<void> {
  try {
    if (await saveProject(app.doc, saveAs)) {
      app.markSaved();
      app.notify('Saved');
    }
  } catch (err) {
    app.notify(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const file = {
  new: () => {
    if (!confirmDiscard()) return;
    resetProjectPath();
    app.load(createDoc());
  },
  sample: () => {
    if (!confirmDiscard()) return;
    resetProjectPath();
    app.load(sampleDoc());
  },
  open: () => {
    if (!confirmDiscard()) return;
    openProject()
      .then((doc) => doc && app.load(doc))
      .catch((err: Error) => app.notify(`Could not open file: ${err.message}`));
  },
};

function deleteSelection(): boolean {
  const id = app.selection;
  if (!id) return false;
  app.edit(() => {
    const kf = app.editTarget();
    if (kf) kf.shapes = kf.shapes.filter((s) => s.id !== id);
  });
  app.selection = null;
  app.emit('ui');
  return true;
}

function nudge(dx: number, dy: number): void {
  const id = app.selection;
  if (!id) return;
  app.edit(() => {
    const shape = app.editTarget()?.shapes.find((s) => s.id === id);
    if (shape) translateShape(shape, dx, dy);
  });
}

const help = () => $<HTMLDialogElement>('#help').showModal();
const about = () => {
  $('#version').textContent = VERSION;
  $<HTMLDialogElement>('#about').showModal();
};

// --- Menu bar ----------------------------------------------------------------
const tool = (id: ToolId) => ({
  label: TOOL_NAMES[id],
  action: () => app.setTool(id),
  checked: () => app.tool === id,
});

const menus: Menu[] = [
  {
    label: 'File',
    items: [
      { label: 'New', shortcut: 'Ctrl+N', action: file.new },
      { label: 'Open…', shortcut: 'Ctrl+O', action: file.open },
      { label: 'Open Sample', action: file.sample },
      'separator',
      { label: 'Save', shortcut: 'Ctrl+S', action: () => void save() },
      { label: 'Save As…', shortcut: 'Ctrl+Shift+S', action: () => void save(true) },
      'separator',
      { label: 'Export Video (WebM)…', action: () => void runExport('webm') },
      { label: 'Export Frame (PNG)…', action: () => void runExport('png') },
      { label: 'Export Sprite Sheet…', action: () => void runExport('sheet') },
      ...(desktop ? (['separator', { label: 'Exit', shortcut: 'Ctrl+Q', action: () => desktop?.quit() }] as const) : []),
    ],
  },
  {
    label: 'Edit',
    items: [
      { label: 'Undo', shortcut: 'Ctrl+Z', action: () => app.undo(), enabled: () => app.history.canUndo },
      { label: 'Redo', shortcut: 'Ctrl+Y', action: () => app.redo(), enabled: () => app.history.canRedo },
      'separator',
      { label: 'Delete', shortcut: 'Del', action: deleteSelection, enabled: () => !!app.selection },
      { label: 'Deselect All', shortcut: 'Esc', action: () => ((app.selection = null), app.emit('ui')) },
    ],
  },
  {
    label: 'View',
    items: [
      { label: 'Zoom In', shortcut: 'Ctrl+=', action: () => stage.zoomBy(2) },
      { label: 'Zoom Out', shortcut: 'Ctrl+-', action: () => stage.zoomBy(0.5) },
      { label: 'Fit in Window', shortcut: 'Ctrl+1', action: () => ((app.zoom = 'fit'), stage.fit()) },
      { label: '100%', shortcut: 'Ctrl+2', action: () => stage.setZoom(1) },
      'separator',
      { label: 'Onion Skin', action: () => ((app.onion = !app.onion), app.emit('ui')), checked: () => app.onion },
    ],
  },
  {
    label: 'Insert',
    items: [
      { label: 'New Layer', action: () => timelineActions.addLayer(app) },
      'separator',
      { label: 'Frame', shortcut: 'F5', action: () => timelineActions.insertFrame(app) },
      { label: 'Keyframe', shortcut: 'F6', action: () => timelineActions.insertKeyframe(app, false) },
      { label: 'Blank Keyframe', shortcut: 'F7', action: () => timelineActions.insertKeyframe(app, true) },
      'separator',
      { label: 'Classic Tween', action: () => timelineActions.setTween(app, 'linear') },
    ],
  },
  {
    label: 'Modify',
    items: [
      { label: 'Document…', shortcut: 'Ctrl+J', action: () => panel.show('doc') },
      'separator',
      { label: 'Remove Frame', shortcut: 'Shift+F5', action: () => timelineActions.removeFrame(app) },
      { label: 'Clear Keyframe', shortcut: 'Shift+F6', action: () => timelineActions.clearKeyframe(app) },
      { label: 'Remove Tween', action: () => timelineActions.setTween(app, null) },
      'separator',
      { label: 'Move Layer Up', action: () => timelineActions.moveLayer(app, 1) },
      { label: 'Move Layer Down', action: () => timelineActions.moveLayer(app, -1) },
      { label: 'Delete Layer', action: () => timelineActions.deleteLayer(app) },
    ],
  },
  {
    label: 'Tools',
    items: [
      tool('select'),
      tool('transform'),
      'separator',
      tool('brush'),
      tool('eraser'),
      tool('rect'),
      tool('ellipse'),
      tool('line'),
      'separator',
      tool('fill'),
      tool('eyedropper'),
      tool('hand'),
      tool('zoom'),
    ],
  },
  {
    label: 'Control',
    items: [
      { label: 'Play', shortcut: 'Enter', action: () => app.togglePlay(), checked: () => app.playing },
      { label: 'Loop Playback', action: () => ((app.loop = !app.loop), app.emit('ui')), checked: () => app.loop },
      'separator',
      { label: 'Go to First Frame', shortcut: 'Home', action: () => app.setFrame(0) },
      { label: 'Step Forward One Frame', shortcut: '.', action: () => app.setFrame(app.frame + 1) },
      { label: 'Step Backward One Frame', shortcut: ',', action: () => app.setFrame(app.frame - 1) },
      { label: 'Go to Last Frame', shortcut: 'End', action: () => app.setFrame(app.doc.frameCount - 1) },
    ],
  },
  {
    label: 'Help',
    items: [
      { label: 'Keyboard Shortcuts', shortcut: '?', action: help },
      { label: 'About CelLoop', action: about },
    ],
  },
];

new MenuBar($('#menubar'), $('#menu-popup'), menus);

$('[data-action="play"]').innerHTML = icon('play');
$('[data-action="zoom-fit"]').innerHTML = icon('fit');
$('.scene-icon').innerHTML = icon('scene');

document.addEventListener('click', (e) => {
  const action = (e.target as Element).closest<HTMLElement>('[data-action]')?.dataset.action;
  if (action === 'play') app.togglePlay();
  if (action === 'zoom-fit') {
    app.zoom = 'fit';
    stage.fit();
  }
  if (action === 'swap-colors') swapColors();
});

function syncTitle(): void {
  $('#doc-tab-name').textContent = app.doc.name;
  $('#doc-dirty').textContent = app.dirty ? '*' : '';
  const title = `${app.doc.name}${app.dirty ? '*' : ''} · CelLoop`;
  document.title = title;
  desktop?.setTitle(title);
  $('[data-action="play"]').innerHTML = icon(app.playing ? 'pause' : 'play');
}

// --- Keyboard ----------------------------------------------------------------
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('input:not([type=range]):not([type=checkbox]):not([type=color]), select, textarea, dialog')) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key;

  if (mod) {
    const k = key.toLowerCase();
    const map: Record<string, () => void> = {
      z: () => (e.shiftKey ? app.redo() : app.undo()),
      y: () => app.redo(),
      s: () => void save(e.shiftKey),
      o: file.open,
      n: file.new,
      j: () => panel.show('doc'),
      q: () => desktop?.quit(),
      '=': () => stage.zoomBy(2),
      '+': () => stage.zoomBy(2),
      '-': () => stage.zoomBy(0.5),
      '1': () => ((app.zoom = 'fit'), stage.fit()),
      '2': () => stage.setZoom(1),
      enter: () => app.togglePlay(),
    };
    const fn = map[k];
    if (fn) {
      e.preventDefault();
      fn();
    }
    return;
  }

  const handled = (() => {
    switch (key) {
      case 'Enter':
        app.togglePlay();
        return true;
      case ',':
        app.setFrame(app.frame - 1);
        return true;
      case '.':
        app.setFrame(app.frame + 1);
        return true;
      case 'Home':
        app.setFrame(0);
        return true;
      case 'End':
        app.setFrame(app.doc.frameCount - 1);
        return true;
      case 'F5':
        if (e.shiftKey) timelineActions.removeFrame(app);
        else timelineActions.insertFrame(app);
        return true;
      case 'F6':
        if (e.shiftKey) timelineActions.clearKeyframe(app);
        else timelineActions.insertKeyframe(app, false);
        return true;
      case 'F7':
        timelineActions.insertKeyframe(app, true);
        return true;
      case 'Delete':
      case 'Backspace':
        return deleteSelection();
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown': {
        if (!app.selection) {
          if (key === 'ArrowLeft') app.setFrame(app.frame - 1);
          else if (key === 'ArrowRight') app.setFrame(app.frame + 1);
          else return false;
          return true;
        }
        const step = e.shiftKey ? 10 : 1;
        nudge(
          key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0,
          key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0,
        );
        return true;
      }
      case '[':
      case ']':
        app.strokeWidth = Math.max(0, Math.min(60, app.strokeWidth + (key === '[' ? -1 : 1)));
        app.emit('ui');
        return true;
      case '?':
        help();
        return true;
      case 'Escape':
        app.selection = null;
        app.emit('ui');
        return true;
    }
    if (key.toLowerCase() === 'x' && !e.altKey) {
      swapColors();
      return true;
    }
    const id = toolKeys.get(key.toLowerCase());
    if (id && !e.altKey) {
      app.setTool(id);
      return true;
    }
    return false;
  })();
  if (handled) e.preventDefault();
});

window.addEventListener('beforeunload', (e) => {
  // Autosave covers the browser; warn only in the desktop app where files matter.
  if (desktop && app.dirty) e.preventDefault();
});

// --- Boot --------------------------------------------------------------------
app.on((kind) => {
  if (kind !== 'frame') {
    syncToolbar();
    syncTitle();
  }
});
app.dirty = false;
syncToolbar();
syncTitle();
