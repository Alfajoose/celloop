// Panels: Library, Assets, Frame Picker, Motion Editor and Actions.

import { easeBezier, isNamedEase } from './eases';
import { tc } from './theme';
import type { App } from './app';
import { addAsset, ASSETS } from './assets';
import { easeValue, resolveLayer } from './evaluate';
import { cubicBezierEase } from './geometry';
import { icon } from './icons';
import { computePeaks, getSound, loadImageSize, readFileAsDataUrl } from './media';
import { showContextMenu } from './menubar';
import { createTimeline, defaultFx, etf, findSymbol, insertKeyframe, keyframeAt, uid, uniqueName, walkElements, type Doc, type Element, type InstanceEl, type Layer, type LibraryItem, type SymbolItem, type Timeline } from './model';
import { findItem } from './model';
import { renderTimeline, timelineBounds } from './render';
import { panel, type Services } from './panels';
import { button, check, h, hint, row, section, select } from './ui';
import type { PanelDef } from './dock';

// ---------------------------------------------------------------------------
// Thumbnails

export function thumbnail(doc: Doc, tl: Timeline, frame: number, w: number, hgt: number, bg = '#00000000'): HTMLCanvasElement {
  const c = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  c.width = w * dpr;
  c.height = hgt * dpr;
  c.style.width = `${w}px`;
  c.style.height = `${hgt}px`;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, c.width, c.height);
  const b = timelineBounds(doc, tl, frame);
  if (!b || b.w <= 0 || b.h <= 0) return c;
  const k = Math.min((w - 8) / b.w, (hgt - 8) / b.h, 4) * dpr;
  ctx.setTransform(k, 0, 0, k, (c.width - b.w * k) / 2 - b.x * k, (c.height - b.h * k) / 2 - b.y * k);
  renderTimeline(ctx, tl, frame, { opts: { doc }, depth: 0, path: '' });
  return c;
}

// ---------------------------------------------------------------------------
// Import

export async function importFiles(app: App, files: File[], toStage: boolean): Promise<void> {
  for (const file of files) {
    try {
      const src = await readFileAsDataUrl(file);
      const base = file.name.replace(/\.[^.]+$/, '');
      if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
        await importSvgFile(app, file, base, toStage);
      } else if (/\.psd$/i.test(file.name) || file.type === 'image/vnd.adobe.photoshop') {
        await importPsdFile(app, file, base, toStage);
      } else if (/\.(ai|pdf)$/i.test(file.name) || file.type === 'application/postscript' || file.type === 'application/illustrator' || file.type === 'application/pdf') {
        // Illustrator files carry a PDF copy of their artwork: read it as vectors.
        const { pdfToSVG } = await import('./pdf');
        const res = await pdfToSVG(new Uint8Array(await file.arrayBuffer()));
        await importSvgText(app, file.name, res.svg, base, toStage, res.notes, res.layers);
      } else if (file.type.startsWith('image/')) {
        const { width, height } = await loadImageSize(src);
        const item: LibraryItem = { id: uid('bmp'), kind: 'bitmap', name: uniqueName(app.doc, base), folder: '', src, width, height };
        app.edit(`Import ${file.name}`, () => app.doc.library.push(item));
        if (toStage) {
          const at = app.s.levels.length > 1 ? { x: 0, y: 0 } : { x: app.doc.width / 2, y: app.doc.height / 2 };
          app.placeItem(item.id, at);
        }
      } else if (file.type.startsWith('audio/') || /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|aif|aiff|webm)$/i.test(file.name)) {
        const tmp: LibraryItem = { id: uid('snd'), kind: 'sound', name: uniqueName(app.doc, base), folder: '', src, duration: 0, peaks: [] };
        const buf = await getSound(tmp);
        tmp.duration = Math.round(buf.duration * 1000) / 1000;
        tmp.peaks = computePeaks(buf);
        app.edit(`Import ${file.name}`, () => app.doc.library.push(tmp));
        if (toStage) {
          // Sounds go on an audio layer at the playhead.
          app.edit('Add Sound', () => {
            // Reuse the active audio layer only if no sound there is still playing at the playhead.
            const busy = app.layer.type === 'audio' && app.layer.keyframes.some((k) => {
              const snd = k.sound && findItem(app.doc, k.sound.assetId);
              return !!snd && snd.kind === 'sound' && k.frame <= app.frame && app.frame < k.frame + Math.ceil(snd.duration * app.doc.fps);
            });
            const layer = app.layer.type === 'audio' && !busy ? app.layer : app.addLayer('audio', base);
            const kf = keyframeAt(layer, app.frame) ?? insertKeyframe(layer, app.frame, true, null, app.timeline);
            kf.sound = { assetId: tmp.id, sync: 'stream', loops: 1 };
            app.timeline.frameCount = Math.max(app.timeline.frameCount, app.frame + Math.ceil(tmp.duration * app.doc.fps));
          });
        }
      } else app.notify(`${file.name}: not an image or sound`);
    } catch (err) {
      app.notify(`Could not import ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/**
 * Photoshop files come in as a graphic symbol with one timeline layer per
 * Photoshop layer (same order, names, positions and visibility; opacity is
 * baked in), placed where the PSD's canvas sits on the stage. Groups become
 * folders and type layers editable text. A layer with layer styles or a blend
 * mode is wrapped in a movie clip that carries them as filters, a tint and a
 * blend mode, as Animate does.
 */
async function importPsdFile(app: App, file: File, base: string, toStage: boolean): Promise<void> {
  const { readPSD, psdBlend, psdEffects, psdTextElement } = await import('./psd');
  const psd = readPSD(new Uint8Array(await file.arrayBuffer()));
  const pics = psd.layers.length
    ? psd.layers
    : psd.composite
      ? [{ name: base, left: 0, top: 0, width: psd.width, height: psd.height, hidden: false, rgba: psd.composite, blend: 'norm', group: null }]
      : [];
  if (!pics.length) return app.notify(`${file.name}: no pixel layers to import`);
  const folder = uniqueName(app.doc, base);
  const items: LibraryItem[] = [];
  const notes = new Set<string>();
  const tl = createTimeline(1, 'Layer');
  tl.layers = [];
  const owner: (number | null)[] = [];
  for (const l of pics) {
    let el: Element;
    if ('text' in l && l.text) {
      el = psdTextElement(l.text, uid('e'));
      if (l.text.mixed) notes.add('mixed styles inside one text layer (the first style is used)');
    } else {
      if (l.width <= 0 || l.height <= 0) continue;
      const c = document.createElement('canvas');
      c.width = l.width;
      c.height = l.height;
      (c.getContext('2d') as CanvasRenderingContext2D).putImageData(new ImageData(new Uint8ClampedArray(l.rgba), l.width, l.height), 0, 0);
      const item: LibraryItem = { id: uid('bmp'), kind: 'bitmap', name: `${l.name}.png`, folder, src: c.toDataURL('image/png'), width: l.width, height: l.height };
      items.push(item);
      el = { id: uid('e'), kind: 'bitmap', assetId: item.id, w: l.width, h: l.height, tf: etf(l.left, l.top) };
    }
    const fx = 'effects' in l && l.effects ? psdEffects(l.effects) : null;
    const bl = psdBlend(l.blend);
    if (bl.unsupported) notes.add(`blend mode ${bl.unsupported}`);
    fx?.notes.forEach((n) => notes.add(n));
    if (fx?.filters.length || fx?.tint || bl.blend) {
      // A movie clip carries the styles.
      const mc: SymbolItem = { id: uid('sym'), kind: 'symbol', name: uniqueName(app.doc, `${base} ${l.name}`), type: 'movieclip', folder, timeline: createTimeline(1, l.name) };
      mc.timeline.layers[0].keyframes[0].elements = [el];
      items.push(mc);
      const inst: InstanceEl = { id: uid('e'), kind: 'instance', symbolId: mc.id, loop: 'loop', firstFrame: 0, fx: defaultFx(), tf: etf() };
      if (fx?.filters.length) inst.filters = fx.filters;
      if (fx?.tint) {
        inst.fx.tint = fx.tint.color;
        inst.fx.tintAmount = fx.tint.amount;
      }
      if (bl.blend) inst.blend = bl.blend;
      el = inst;
    }
    const layer = createTimeline(1, l.name).layers[0];
    layer.visible = !l.hidden;
    layer.keyframes[0].elements = [el];
    tl.layers.push(layer);
    owner.push(l.group);
  }
  // Groups become folders, each just above the top layer it holds.
  const folders = new Map<number, Layer>();
  for (const [i, g] of psd.groups.entries()) {
    const f = createTimeline(1, g.name).layers[0];
    f.type = 'folder';
    f.keyframes[0].elements = [];
    f.visible = !g.hidden;
    if (!g.open) f.collapsed = true;
    folders.set(i, f);
  }
  const inGroup = (g: number | null, target: number): boolean => {
    for (let k = 0; g !== null && k < 64; k++) {
      if (g === target) return true;
      g = psd.groups[g]?.parent ?? null;
    }
    return false;
  };
  tl.layers.forEach((layer, i) => {
    const g = owner[i];
    if (g !== null && folders.has(g)) layer.folderId = folders.get(g)?.id ?? null;
  });
  // Inner groups first, so outer folders land above them.
  for (const i of [...folders.keys()].sort((a, b) => b - a)) {
    const f = folders.get(i) as Layer;
    const p = psd.groups[i].parent;
    if (p !== null && folders.has(p)) f.folderId = folders.get(p)?.id ?? null;
    let last = -1;
    tl.layers.forEach((layer, k) => {
      const lg = owner[k] ?? null;
      if (layer.type === 'folder' ? [...folders.entries()].some(([gi, fl]) => fl === layer && inGroup(gi, i) && gi !== i) : inGroup(lg, i)) last = k;
    });
    if (last < 0) continue;
    tl.layers.splice(last + 1, 0, f);
    owner.splice(last + 1, 0, null);
  }
  const sym: SymbolItem = { id: uid('sym'), kind: 'symbol', name: uniqueName(app.doc, base), type: 'graphic', folder: '', timeline: tl };
  app.edit(`Import ${file.name}`, () => app.doc.library.push(...items, sym));
  if (toStage) {
    const layer = app.layer;
    const id = uid('i');
    app.edit(`Place ${sym.name}`, () => {
      const kf = app.editTarget(layer);
      if (!kf) return;
      kf.elements.push({ id, kind: 'instance', symbolId: sym.id, loop: 'single', firstFrame: 0, fx: defaultFx(), tf: { ...etf(0, 0), px: psd.width / 2, py: psd.height / 2 } });
    });
    app.selection = [{ layerId: layer.id, id }];
    app.emit('ui');
  }
  if (pics.length > 1 || notes.size) app.notify(`${file.name}: ${pics.length} layers imported into the symbol “${sym.name}”${notes.size ? `. Not carried over exactly: ${[...notes].join('; ')}` : ''}`);
}

/** SVG files come in as editable shapes inside a new graphic symbol. */
async function importSvgFile(app: App, file: File, base: string, toStage: boolean): Promise<void> {
  await importSvgText(app, file.name, await file.text(), base, toStage);
}

async function importSvgText(app: App, fileName: string, text: string, base: string, toStage: boolean, skipped: string[] = [], parts?: { name: string; hidden: boolean; svg: string }[]): Promise<void> {
  const file = { name: fileName };
  const { importSVGText } = await import('./svgImport');
  const tl = createTimeline(1, 'Artwork');
  // Illustrator layers become timeline layers (bottom first, as CelLoop stores them).
  const each = parts?.length ? parts.map((p) => ({ ...p, res: importSVGText(p.svg) })).filter((p) => p.res.elements.length) : [];
  const res = each.length ? { elements: each.flatMap((p) => p.res.elements), bitmaps: each.flatMap((p) => p.res.bitmaps), symbols: each.flatMap((p) => p.res.symbols), notes: [...new Set(each.flatMap((p) => p.res.notes))] } : importSVGText(text);
  res.notes.push(...skipped.filter((n) => !res.notes.includes(n)));
  if (!res.elements.length) return app.notify(`${file.name}: nothing to import${res.notes.length ? ` (not imported: ${res.notes.join(', ')})` : ''}`);
  if (each.length) {
    tl.layers = each.map((p) => {
      const l = createTimeline(1, p.name).layers[0];
      l.visible = !p.hidden;
      l.keyframes[0].elements = p.res.elements;
      return l;
    });
  } else tl.layers[0].keyframes[0].elements = res.elements;
  const sym: SymbolItem = { id: uid('sym'), kind: 'symbol', name: uniqueName(app.doc, base), type: 'graphic', folder: '', timeline: tl };
  // Effect symbols get names after the main one, so they sort beside it.
  for (const s of res.symbols) s.name = uniqueName(app.doc, `${sym.name} ${s.name.toLowerCase()}`);
  app.edit(`Import ${file.name}`, () => app.doc.library.push(...res.bitmaps, ...res.symbols, sym));
  if (toStage) {
    const layer = app.layer;
    const id = uid('i');
    app.edit(`Place ${sym.name}`, () => {
      const kf = app.editTarget(layer);
      if (!kf) return;
      // At the SVG's own coordinates, pivot in the middle of the artwork.
      const b = timelineBounds(app.doc, sym.timeline, 0);
      const tf = etf();
      if (b) {
        tf.px = b.x + b.w / 2;
        tf.py = b.y + b.h / 2;
      }
      const el: InstanceEl = { id, kind: 'instance', symbolId: sym.id, loop: 'loop', firstFrame: 0, fx: defaultFx(), tf };
      kf.elements.push(el);
    });
    app.selection = [{ layerId: layer.id, id }];
  }
  const shapes = [...res.elements, ...res.symbols.flatMap((s) => s.timeline.layers.filter((l) => l.type !== 'mask').flatMap((l) => l.keyframes[0].elements))].filter((e) => e.kind === 'bezier').length;
  const texts = res.elements.filter((e) => e.kind === 'text').length;
  const maskSyms = res.symbols.filter((s) => s.timeline.layers.some((l) => l.softMask)).length;
  const fxSyms = res.symbols.length - maskSyms;
  app.notify(`Imported ${file.name}: ${shapes} shape${shapes === 1 ? '' : 's'}${texts ? `, ${texts} text field${texts === 1 ? '' : 's'}` : ''}${res.bitmaps.length ? `, ${res.bitmaps.length} image(s)` : ''}${fxSyms ? `, ${fxSyms} with effects` : ''}${maskSyms ? `, ${maskSyms} with opacity masks` : ''} ${each.length > 1 ? `on ${each.length} layers ` : ''}as symbol “${sym.name}”${res.notes.length ? `. Not imported: ${res.notes.join(', ')}` : ''}`);
}

export function pickFiles(accept: string, multiple = true): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}

// ---------------------------------------------------------------------------
// Library

export function usage(doc: Doc, id: string): number {
  let n = 0;
  const tls: Timeline[] = [...doc.scenes.map((s) => s.timeline), ...doc.library.filter((i): i is SymbolItem => i.kind === 'symbol').map((s) => s.timeline)];
  for (const tl of tls)
    for (const l of tl.layers)
      for (const k of l.keyframes) {
        if (k.sound?.assetId === id) n++;
        for (const e of walkElements(k.elements)) if ((e.kind === 'instance' && e.symbolId === id) || (e.kind === 'bitmap' && e.assetId === id)) n++;
      }
  return n;
}

export async function libProps(app: App, it: LibraryItem): Promise<void> {
  const { showForm } = await import('./dialogs');
  const fields = [{ key: 'name', label: 'Name', type: 'text' as const, value: it.name }, { key: 'folder', label: 'Folder', type: 'text' as const, value: it.folder }];
  const r = await showForm(`${it.kind === 'symbol' ? 'Symbol' : it.kind === 'bitmap' ? 'Bitmap' : 'Sound'} Properties`, it.kind === 'symbol' ? [...fields, { key: 'type', label: 'Type', type: 'select', value: it.type, options: [['graphic', 'Graphic'], ['movieclip', 'Movie Clip'], ['button', 'Button']] }] : fields);
  if (!r) return;
  app.edit('Item Properties', () => {
    it.name = String(r.name).trim() || it.name;
    it.folder = String(r.folder).trim();
    if (it.kind === 'symbol' && r.type) {
      it.type = r.type as SymbolItem['type'];
      if (it.type === 'button' && it.timeline.frameCount < 4) it.timeline.frameCount = 4;
    }
  });
}

export function deleteItem(app: App, it: LibraryItem): void {
  const n = usage(app.doc, it.id);
  if (n > 0 && !confirm(`“${it.name}” is used ${n} time(s). Delete it and its instances?`)) return;
  if (app.level.kind === 'symbol' && app.s.levels.some((l) => l.id === it.id)) app.exitTo(0);
  app.edit('Delete Item', () => {
    const doc = app.doc;
    doc.library = doc.library.filter((i) => i.id !== it.id);
    const tls = [...doc.scenes.map((s) => s.timeline), ...doc.library.filter((i): i is SymbolItem => i.kind === 'symbol').map((s) => s.timeline)];
    const strip = (els: import('./model').Element[]): import('./model').Element[] =>
      els.filter((e) => !((e.kind === 'instance' && e.symbolId === it.id) || (e.kind === 'bitmap' && e.assetId === it.id))).map((e) => (e.kind === 'group' ? { ...e, children: strip(e.children) } : e));
    for (const tl of tls)
      for (const l of tl.layers)
        for (const k of l.keyframes) {
          k.elements = strip(k.elements);
          if (k.sound?.assetId === it.id) delete k.sound;
        }
  });
}

// ---------------------------------------------------------------------------
// Assets

export function assetsPanel(app: App): PanelDef {
  let filter: 'all' | 'static' | 'animated' = 'all';
  return panel('assets', 'Assets', 'graphic', (el) => {
    el.append(h('div', { class: 'btn-row' }, ...(['all', 'static', 'animated'] as const).map((f) => button(f[0].toUpperCase() + f.slice(1), () => ((filter = f), app.emit('ui')), { cls: `btn${filter === f ? ' primary' : ''}` }))));
    const grid = h('div', { class: 'asset-grid' });
    for (const a of ASSETS.filter((x) => filter === 'all' || x.kind === filter)) {
      const tmpDoc = { ...app.doc, library: [] as LibraryItem[] };
      const main = addAsset(tmpDoc.library, a);
      const sym = tmpDoc.library.find((i) => i.id === main) as SymbolItem;
      const card = h('div', { class: 'asset-card', title: a.description, draggable: 'true' }, thumbnail(tmpDoc, sym.timeline, 0, 116, 70), h('span', {}, a.name), h('span', { class: 'muted' }, a.kind));
      const add = () => {
        let id = '';
        app.edit(`Add ${a.name}`, () => (id = addAsset(app.doc.library, a)));
        return id;
      };
      card.addEventListener('dblclick', () => {
        const id = add();
        app.placeItem(id, app.s.levels.length > 1 ? { x: 0, y: 0 } : { x: app.doc.width / 2, y: app.doc.height / 2 });
      });
      card.addEventListener('dragstart', (e) => {
        // Add on drag so the stage drop can place it.
        const id = add();
        e.dataTransfer?.setData('application/x-celloop-item', id);
      });
      card.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showContextMenu([{ label: 'Add to library', action: () => add() }, { label: 'Add to stage', action: () => card.dispatchEvent(new MouseEvent('dblclick')) }], e.clientX, e.clientY);
      });
      grid.append(card);
    }
    el.append(grid, hint('Double-click or drag an asset onto the stage. It is added to the Library.'));
  });
}

// ---------------------------------------------------------------------------
// Frame Picker

/** The graphic instance the Frame Picker works on: the selection, or the first on the active layer. */
export function pickerTarget(app: App): { layer: Layer; inst: InstanceEl; sym: SymbolItem } | null {
  const sel = app.selectedElements().find((s) => s.el.kind === 'instance');
  const cand = sel ? [sel] : app.resolved().elements.filter((e) => e.kind === 'instance').map((el) => ({ layer: app.layer, el }));
  for (const c of cand) {
    if (c.el.kind !== 'instance') continue;
    const sym = findSymbol(app.doc, c.el.symbolId);
    if (sym && sym.type === 'graphic') return { layer: c.layer, inst: c.el, sym };
  }
  return null;
}

export function framePickerPanel(app: App, svc: Services): PanelDef {
  let createKey = true;
  return panel('framepicker', 'Frame Picker', 'lips', (el) => {
    const t = pickerTarget(app);
    if (!t) {
      el.append(hint('Select a graphic symbol instance (for example a mouth set) to pick which of its frames shows.'));
      return;
    }
    const { layer, inst, sym } = t;
    const current = inst.firstFrame;
    el.append(
      h('div', { class: 'tool-head' }, h('span', { html: icon('graphic', 16) }), h('b', {}, sym.name), h('span', { class: 'muted' }, ` · ${sym.timeline.frameCount} frames`)),
      check('Create keyframe when picking', createKey, (v) => ((createKey = v), app.emit('ui'))),
    );
    const grid = h('div', { class: 'picker-grid' });
    const labelAt = (f: number) => sym.timeline.layers.map((l) => keyframeAt(l, f)?.label).find(Boolean);
    for (let f = 0; f < sym.timeline.frameCount; f++) {
      const lab = labelAt(f);
      // Show labelled frames and keyframes (skip in-betweens of long timelines).
      const isKey = sym.timeline.layers.some((l) => keyframeAt(l, f));
      if (sym.timeline.frameCount > 24 && !isKey && !lab) continue;
      const card = h('button', { class: `picker-card${f === current && inst.loop === 'single' ? ' active' : ''}`, title: `Frame ${f + 1}${lab ? ` (${lab})` : ''}` }, thumbnail(app.doc, sym.timeline, f, 72, 54, '#ffffff'), h('span', {}, lab ?? String(f + 1)));
      card.addEventListener('click', () => {
        app.edit('Frame Picker', () => {
          if (createKey && !keyframeAt(layer, app.frame)) insertKeyframe(layer, app.frame, false, resolveLayer(layer, app.frame, app.timeline), app.timeline);
          const kf = app.editTarget(layer);
          const e = kf?.elements.find((x) => x.id === inst.id);
          if (e?.kind === 'instance') {
            e.firstFrame = f;
            e.loop = 'single';
          }
        });
        app.selection = [{ layerId: layer.id, id: inst.id }];
      });
      grid.append(card);
    }
    el.append(grid, h('div', { class: 'btn-row' }, button('Auto Lip-Sync…', () => svc.run('lipsync'), { cls: 'btn primary' })));
  });
}

// ---------------------------------------------------------------------------
// Motion Editor: easing curve for the tween at the playhead

const PRESETS: [string, [number, number, number, number]][] = [
  ['Linear', [0, 0, 1, 1]],
  ['Ease (default)', [0.25, 0.1, 0.25, 1]],
  ['Quad in', [0.55, 0.085, 0.68, 0.53]],
  ['Quad out', [0.25, 0.46, 0.45, 0.94]],
  ['Cubic in-out', [0.645, 0.045, 0.355, 1]],
  ['Sine in-out', [0.445, 0.05, 0.55, 0.95]],
  ['Back in', [0.6, -0.28, 0.735, 0.045]],
  ['Back out', [0.175, 0.885, 0.32, 1.275]],
  ['Expo out', [0.19, 1, 0.22, 1]],
];

export function motionEditorPanel(app: App): PanelDef {
  return panel('motion', 'Motion Editor', 'tween', (el) => {
    const layer = app.layer;
    const r = resolveLayer(layer, app.frame, app.timeline);
    const kf = r.key;
    const next = layer.keyframes[r.keyIndex + 1];
    const tw = kf.tween;
    if (!tw || !next) {
      el.append(hint('Put the playhead inside a tween span to edit its easing.'));
      return;
    }
    el.append(h('div', { class: 'tool-head' }, h('b', {}, `${tw.type[0].toUpperCase()}${tw.type.slice(1)} tween`), h('span', { class: 'muted' }, ` · frames ${kf.frame + 1}–${next.frame + 1}`)));
    const curve = tw.ease === 'custom' ? [...tw.curve] : tw.ease === 'easeIn' ? [0.42, 0, 1, 1] : tw.ease === 'easeOut' ? [0, 0, 0.58, 1] : tw.ease === 'easeInOut' ? [0.42, 0, 0.58, 1] : isNamedEase(tw.ease) ? easeBezier(tw.ease) : [0, 0, 1, 1];
    // Named eases draw their own curve until a handle is dragged (which makes the ease custom).
    let named = isNamedEase(tw.ease);
    const W = 260;
    const H = 200;
    const pad = 30;
    const c = document.createElement('canvas');
    const dpr = window.devicePixelRatio || 1;
    c.width = W * dpr;
    c.height = H * dpr;
    c.style.width = `${W}px`;
    c.style.height = `${H}px`;
    c.className = 'ease-canvas';
    const ctx = c.getContext('2d') as CanvasRenderingContext2D;
    const toX = (x: number) => pad + x * (W - pad * 2);
    const toY = (y: number) => H - pad - y * (H - pad * 2);
    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = tc('graph-bg');
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = tc('graph-grid');
      for (let i = 0; i <= 4; i++) {
        ctx.beginPath();
        ctx.moveTo(toX(i / 4), toY(0));
        ctx.lineTo(toX(i / 4), toY(1));
        ctx.moveTo(toX(0), toY(i / 4));
        ctx.lineTo(toX(1), toY(i / 4));
        ctx.stroke();
      }
      ctx.strokeStyle = tc('graph-axis');
      ctx.beginPath();
      ctx.moveTo(toX(0), toY(0));
      ctx.lineTo(toX(curve[0]), toY(curve[1]));
      ctx.moveTo(toX(1), toY(1));
      ctx.lineTo(toX(curve[2]), toY(curve[3]));
      ctx.stroke();
      ctx.strokeStyle = '#7d6ad6';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i <= 60; i++) {
        const p = i / 60;
        const y = named ? easeValue(tw, p) : cubicBezierEase(curve[0], curve[1], curve[2], curve[3], p);
        if (i) ctx.lineTo(toX(p), toY(y));
        else ctx.moveTo(toX(p), toY(y));
      }
      ctx.stroke();
      ctx.lineWidth = 1;
      for (const [x, y] of [[curve[0], curve[1]], [curve[2], curve[3]]]) {
        ctx.fillStyle = '#7d6ad6';
        ctx.beginPath();
        ctx.arc(toX(x), toY(y), 5, 0, Math.PI * 2);
        ctx.fill();
      }
      // Playhead position in the tween
      const p = (app.frame - kf.frame) / (next.frame - kf.frame);
      ctx.strokeStyle = '#2d8ceb';
      ctx.beginPath();
      ctx.moveTo(toX(p), toY(0));
      ctx.lineTo(toX(p), toY(1));
      ctx.stroke();
      ctx.fillStyle = tc('graph-text');
      ctx.font = '10px system-ui';
      ctx.fillText('time →', W - pad - 30, H - 10);
      ctx.fillText('progress', 4, pad - 8);
    };
    draw();
    let dragging = -1;
    const pos = (e: PointerEvent) => {
      const b = c.getBoundingClientRect();
      return { x: Math.min(1, Math.max(0, (e.clientX - b.left - pad) / (W - pad * 2))), y: Math.min(1.6, Math.max(-0.6, (H - pad - (e.clientY - b.top)) / (H - pad * 2))) };
    };
    c.addEventListener('pointerdown', (e) => {
      const p = pos(e);
      const d0 = Math.hypot(p.x - curve[0], p.y - curve[1]);
      const d1 = Math.hypot(p.x - curve[2], p.y - curve[3]);
      dragging = d0 < d1 ? 0 : 2;
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      if (dragging < 0) return;
      const p = pos(e);
      curve[dragging] = p.x;
      curve[dragging + 1] = p.y;
      named = false;
      draw();
    });
    c.addEventListener('pointerup', () => {
      if (dragging < 0) return;
      dragging = -1;
      app.edit('Custom Ease', () => {
        if (kf.tween) {
          kf.tween.ease = 'custom';
          kf.tween.curve = curve.map((v) => Math.round(v * 1000) / 1000) as [number, number, number, number];
        }
      });
    });
    el.append(
      c,
      row('Preset', select('', [['', 'Choose a preset…'], ...PRESETS.map(([n], i) => [String(i), n] as [string, string])], (v) => {
        const p = PRESETS[Number(v)];
        if (!p) return;
        app.edit('Ease Preset', () => {
          if (!kf.tween) return;
          kf.tween.ease = 'custom';
          kf.tween.curve = [...p[1]];
        });
      })),
    );
    // Property graphs over the span.
    const props = section('Property curves');
    const graph = document.createElement('canvas');
    graph.width = W * dpr;
    graph.height = 90 * dpr;
    graph.style.width = `${W}px`;
    graph.style.height = '90px';
    const g = graph.getContext('2d') as CanvasRenderingContext2D;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = tc('graph-bg');
    g.fillRect(0, 0, W, 90);
    const id = kf.elements[0]?.id;
    const series: Record<string, number[]> = { x: [], y: [], rotation: [], scale: [] };
    for (let f = kf.frame; f <= next.frame; f++) {
      const e = resolveLayer(layer, f, app.timeline).elements.find((x) => x.id === id);
      series.x.push(e?.tf?.x ?? 0);
      series.y.push(e?.tf?.y ?? 0);
      series.rotation.push(e?.tf?.r ?? 0);
      series.scale.push(e?.tf?.sx ?? 1);
    }
    const colors: Record<string, string> = { x: '#ff6b6b', y: '#4fc3f7', rotation: '#ffd54f', scale: '#aed581' };
    for (const [k, vals] of Object.entries(series)) {
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      if (hi - lo < 1e-6) continue;
      g.strokeStyle = colors[k];
      g.beginPath();
      vals.forEach((v, i) => {
        const x = 6 + (i / Math.max(1, vals.length - 1)) * (W - 12);
        const y = 84 - ((v - lo) / (hi - lo)) * 78;
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      });
      g.stroke();
    }
    props.querySelector('.section-body')?.append(graph, h('div', { class: 'legend' }, ...Object.keys(colors).map((k) => h('span', { style: { color: colors[k] } }, k))));
    el.append(props);
  });
}

// ---------------------------------------------------------------------------
// Actions

const SNIPPETS: [string, string][] = [
  ['stop();', 'Stop this timeline'],
  ['play();', 'Play this timeline'],
  ['gotoAndPlay(1);', 'Go to a frame (number or label) and play'],
  ['gotoAndStop("label");', 'Go to a frame and stop'],
  ['nextFrame();', 'Step forward'],
  ['prevFrame();', 'Step back'],
  ["trace('hello');", 'Write to the Output panel'],
  ["root.gotoAndPlay('intro');", 'Control the main timeline'],
  ["this.getChild('ball').stop();", 'Control a named instance'],
  ["playSound('Sound name');", 'Play a library sound'],
];

export function actionsPanel(app: App): PanelDef {
  return panel('actions', 'Actions', 'script', (el) => {
    const sel = app.selectedElements();
    const button1 = sel.find((s) => s.el.kind === 'instance' && findSymbol(app.doc, s.el.symbolId)?.type === 'button');
    const layer = app.layer;
    const kf = resolveLayer(layer, app.frame, app.timeline).key;
    const targetLabel = button1 ? `Button “${(button1.el as InstanceEl).instanceName ?? findSymbol(app.doc, (button1.el as InstanceEl).symbolId)?.name}” · on click` : `${layer.name} · frame ${kf.frame + 1}`;
    const value = button1 ? ((button1.el as InstanceEl).onClick ?? '') : (kf.script ?? '');
    const ta = h('textarea', { class: 'code', rows: 10, spellcheck: false }) as HTMLTextAreaElement;
    ta.value = value;
    ta.placeholder = button1 ? '// Runs when the button is clicked\ngotoAndPlay("next");' : '// Runs when the playhead enters this keyframe\nstop();';
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Tab') {
        e.preventDefault();
        ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
      }
    });
    const status = h('div', { class: 'hint' });
    const save = () => {
      const v = ta.value.trim();
      if (button1) app.editSelection('Button Action', (x) => x.kind === 'instance' && (v ? (x.onClick = v) : delete x.onClick));
      else
        app.edit('Frame Script', () => {
          const k = keyframeAt(layer, app.frame) ?? (v ? insertKeyframe(layer, app.frame, false, resolveLayer(layer, app.frame, app.timeline), app.timeline) : null);
          if (!k) return;
          if (v) k.script = v;
          else delete k.script;
        });
    };
    ta.addEventListener('change', save);
    el.append(
      h('div', { class: 'tool-head' }, h('span', { html: icon('script', 16) }), h('b', {}, targetLabel)),
      ta,
      h(
        'div',
        { class: 'btn-row' },
        button('Check syntax', () => {
          try {
            new Function(ta.value);
            status.textContent = 'No syntax errors.';
          } catch (err) {
            status.textContent = `Syntax error: ${err instanceof Error ? err.message : String(err)}`;
          }
        }),
        button('Apply', save, { cls: 'btn primary' }),
      ),
      status,
    );
    const snip = section('Code snippets');
    for (const [code, help] of SNIPPETS) {
      const b = button(code, () => {
        ta.setRangeText(`${ta.value && !ta.value.endsWith('\n') ? '\n' : ''}${code}`, ta.selectionEnd, ta.selectionEnd, 'end');
        ta.focus();
      }, { cls: 'snippet', title: help });
      snip.querySelector('.section-body')?.append(b);
    }
    el.append(snip, hint('Scripts run in Test Movie (Ctrl+Enter) and in HTML5 Canvas publishes.'));
  });
}
