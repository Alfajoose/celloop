// Editor chrome that isn't a panel: keyboard shortcut editor, Test Movie /
// Debug Movie window, progress overlay and toasts.

import { warmGpu } from './gpuPref';
import { t } from './i18n';
import type { App } from './app';
import { displayShortcut, eventShortcut, type Commands } from './commands';
import { clone, type Doc } from './model';
import { Player } from './runtime';
import { h } from './ui';

// ---------------------------------------------------------------------------
// Toast

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(message: string): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

// ---------------------------------------------------------------------------
// Progress overlay

export function progressOverlay(title: string, cancellable = false): { update(p: number, label?: string): void; close(): void; signal: AbortSignal } {
  const ctrl = new AbortController();
  const bar = h('div', { class: 'progress-fill' });
  const label = h('div', { class: 'progress-label' }, 'Preparing…');
  const box = h(
    'div',
    { class: 'progress-box' },
    h('h3', {}, title),
    h('div', { class: 'progress-bar' }, bar),
    label,
    cancellable ? h('button', { class: 'btn', onclick: () => ctrl.abort() }, 'Cancel') : h('span'),
  );
  const ov = h('div', { class: 'progress-overlay' }, box);
  document.body.append(ov);
  return {
    signal: ctrl.signal,
    update(p, l) {
      bar.style.width = `${Math.round(p * 100)}%`;
      if (l) label.textContent = l;
    },
    close: () => ov.remove(),
  };
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts editor (Edit > Keyboard Shortcuts)

export function shortcutEditor(commands: Commands): void {
  const dlg = h('dialog', { class: 'form-dialog shortcuts-dialog' });
  const filter = h('input', { type: 'search', placeholder: t('Search commands or keys'), class: 'field' });
  const list = h('div', { class: 'sc-list' });
  const note = h('p', { class: 'muted sc-note' }, t('Click a shortcut, then press the new key combination. Backspace clears it, Esc cancels.'));
  let recording: { id: string; cell: HTMLElement } | null = null;

  const build = () => {
    list.replaceChildren();
    const q = filter.value.trim().toLowerCase();
    const byCat = new Map<string, ReturnType<Commands['all']>>();
    for (const c of commands.all()) {
      const sc = commands.shortcut(c.id) ?? '';
      if (q && !c.label.toLowerCase().includes(q) && !t(c.label).toLowerCase().includes(q) && !sc.toLowerCase().includes(q) && !c.category.toLowerCase().includes(q)) continue;
      if (!byCat.has(c.category)) byCat.set(c.category, []);
      byCat.get(c.category)?.push(c);
    }
    for (const [cat, cmds] of byCat) {
      list.append(h('div', { class: 'sc-cat' }, t(cat)));
      for (const c of cmds) {
        const sc = commands.shortcut(c.id);
        const clash = sc ? commands.boundTo(sc).filter((x) => x.id !== c.id) : [];
        const cell = h('button', { class: `sc-key${commands.isCustom(c.id) ? ' custom' : ''}${clash.length ? ' clash' : ''}`, title: clash.length ? `Also used by: ${clash.map((x) => x.label).join(', ')}` : 'Click to change' }, sc ? displayShortcut(sc) : '—');
        cell.addEventListener('click', () => {
          recording?.cell.classList.remove('recording');
          recording = { id: c.id, cell };
          cell.classList.add('recording');
          cell.textContent = 'Press keys…';
        });
        const reset = h('button', { class: 'icon-btn small', title: 'Restore default', onclick: () => (commands.setShortcut(c.id, c.shortcut ?? null), build()) }, '↺');
        list.append(h('div', { class: 'sc-row' }, h('span', { class: 'sc-label' }, t(c.label)), cell, commands.isCustom(c.id) ? reset : h('span')));
      }
    }
  };
  dlg.addEventListener(
    'keydown',
    (e) => {
      if (!recording) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        recording = null;
        build();
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        commands.setShortcut(recording.id, null);
        recording = null;
        build();
        return;
      }
      const s = eventShortcut(e);
      if (!s) return;
      commands.setShortcut(recording.id, s);
      recording = null;
      build();
    },
    true,
  );
  filter.addEventListener('input', build);
  dlg.append(
    h('h2', {}, t('Keyboard Shortcuts')),
    filter,
    note,
    list,
    h(
      'div',
      { class: 'form-buttons' },
      h('button', { class: 'btn', type: 'button', onclick: () => (commands.resetAll(), build()) }, t('Reset all to defaults')),
      h('button', { class: 'btn primary', type: 'button', onclick: () => dlg.close() }, t('Done')),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  build();
  dlg.showModal();
}

// ---------------------------------------------------------------------------
// Test Movie / Debug Movie

export function testMovie(app: App, opts: { debug?: boolean; sceneOnly?: boolean } = {}): void {
  document.querySelector('.test-movie')?.remove();
  app.stop();
  let doc: Doc = clone(app.doc);
  if (opts.sceneOnly) doc = { ...doc, scenes: [doc.scenes.find((s) => s.id === app.scene.id) ?? doc.scenes[0]] };
  const canvas = h('canvas', { class: 'tm-canvas' });
  const info = h('div', { class: 'tm-info' });
  const trace = h('pre', { class: 'tm-trace' });
  const status = h('span', { class: 'tm-status' });
  const renderer = h('span', { class: 'tm-status tm-renderer' });
  let player: Player | undefined;
  let closed = false;
  const log = (m: string, cls = '') => {
    const line = h('div', { class: cls }, m);
    trace.append(line);
    trace.scrollTop = trace.scrollHeight;
    app.log(m);
  };
  const start = async () => {
    player?.destroy();
    trace.replaceChildren();
    const gpu = await warmGpu();
    if (closed) return;
    player?.destroy();
    renderer.textContent = gpu ? `GPU · PixiJS (${gpu.name === 'webgpu' ? 'WebGPU' : 'WebGL'})` : 'Canvas 2D';
    player = new Player(doc, canvas, {
      drawScene: gpu ? (c, tl, f, o) => gpu.scene(c, tl, f, o) : undefined,
      muted: app.muted,
      debug: opts.debug,
      onTrace: (m) => log(m),
      onError: (m) => log(m, 'error'),
      onFrame: (p) => {
        status.textContent = `${p.scene} · frame ${p.frame + 1}${p.playing ? '' : ' (stopped)'}`;
        if (opts.debug) {
          info.replaceChildren(
            h('div', { class: 'tm-sec' }, 'Timelines'),
            h('div', { class: 'tm-clip' }, `_root  ${p.frame + 1}  ${p.playing ? '▶' : '■'}`),
            ...p.clips.map((c) => h('div', { class: 'tm-clip' }, `${'  '.repeat(c.path.split('/').length - 2)}${c.name || '(clip)'}  ${c.frame + 1}  ${c.playing ? '▶' : '■'}`)),
          );
        }
      },
    });
    void player.start();
  };
  const close = () => {
    closed = true;
    player?.destroy();
    ov.remove();
    window.removeEventListener('keydown', onKey, true);
  };
  const toggle = () => {
    if (!player) return;
    const root = player.rootController();
    if (player.playing) root.stop();
    else root.play();
  };
  const step = () => {
    if (!player) return;
    player.playing = false;
    player.tick();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || (e.key === 'w' && (e.ctrlKey || e.metaKey))) close();
    else if (e.key === 'Enter' && !e.ctrlKey) toggle();
    else if (e.key === '.') step();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener('keydown', onKey, true);
  const ov = h(
    'div',
    { class: `test-movie${opts.debug ? ' debug' : ''}` },
    h(
      'div',
      { class: 'tm-window' },
      h(
        'div',
        { class: 'tm-head' },
        h('strong', {}, `${opts.debug ? 'Debug' : 'Test'} Movie — ${app.doc.name}`),
        status,
        renderer,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: toggle, title: 'Play/Pause (Enter)' }, 'Play/Pause'),
        h('button', { class: 'btn', onclick: step, title: 'Step one frame (.)' }, 'Step'),
        h('button', { class: 'btn', onclick: () => void start(), title: 'Restart' }, 'Restart'),
        h('button', { class: 'btn primary', onclick: close, title: 'Close (Esc)' }, 'Close'),
      ),
      h('div', { class: 'tm-body' }, h('div', { class: 'tm-stage' }, canvas), opts.debug ? info : h('span')),
      trace,
    ),
  );
  document.body.append(ov);
  void start();
}
