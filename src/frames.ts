// Timeline frame commands (F5, F6, F7, tweens, copy/paste frames, retiming).

import type { App } from './app';
import { elementMatrix, layerLocked, layerMatrix, resolveLayer } from './evaluate';
import { mul } from './geometry';
import {
  clone,
  contentLength,
  createKeyframe,
  defaultTween,
  insertKeyframe,
  keyframeAt,
  keyframeIndexAt,
  removeKeyframe,
  type Keyframe,
  type Layer,
  type Tween,
} from './model';

/** Layers and frames a frame command applies to: the timeline selection, or the current cell. */
export function frameTargets(app: App): { layers: Layer[]; start: number; end: number } {
  const sel = app.s.frameSel;
  const tl = app.timeline;
  if (sel) {
    const layers = sel.layers.map((id) => tl.layers.find((l) => l.id === id)).filter((l): l is Layer => !!l);
    if (layers.length) return { layers, start: Math.min(sel.start, sel.end), end: Math.max(sel.start, sel.end) };
  }
  return { layers: [app.layer], start: app.frame, end: app.frame };
}

const editable = (app: App, l: Layer) => !layerLocked(app.timeline, l) && l.type !== 'folder';

/** F5: insert frames (extends the exposure under the playhead). */
export function insertFrames(app: App): void {
  const { layers, start, end } = frameTargets(app);
  const count = end - start + 1;
  const tl = app.timeline;
  app.edit(count > 1 ? `Insert ${count} Frames` : 'Insert Frame', () => {
    if (start >= tl.frameCount) {
      tl.frameCount = end + 1;
      return;
    }
    for (const l of layers) if (editable(app, l)) for (const k of l.keyframes) if (k.frame > start) k.frame += count;
    tl.frameCount = Math.max(tl.frameCount + count, contentLength(tl));
  });
}

/** Shift+F5: remove frames. */
export function removeFrames(app: App): void {
  const { layers, start, end } = frameTargets(app);
  const tl = app.timeline;
  const count = end - start + 1;
  app.edit(count > 1 ? `Remove ${count} Frames` : 'Remove Frame', () => {
    for (const l of layers) {
      if (!editable(app, l)) continue;
      for (let i = 0; i < count; i++) {
        const f = start;
        const here = keyframeAt(l, f);
        const idx = here ? l.keyframes.indexOf(here) : -1;
        // Removing a keyframe cell keeps the exposure before it.
        if (here && idx > 0) l.keyframes.splice(idx, 1);
        else if (here && idx === 0 && l.keyframes[1]?.frame === f + 1) l.keyframes.splice(0, 1);
        for (const k of l.keyframes) if (k.frame > f) k.frame -= 1;
        if (l.keyframes[0].frame !== 0) l.keyframes[0].frame = 0;
      }
    }
    const others = tl.layers.every((l) => layers.includes(l));
    tl.frameCount = Math.max(contentLength(tl), others ? tl.frameCount - count : tl.frameCount, 1);
  });
  app.setFrame(Math.min(app.frame, tl.frameCount - 1));
}

/** F6 / F7: keyframe (copies what is visible) or blank keyframe. */
export function insertKeyframes(app: App, blank: boolean): void {
  const { layers, start, end } = frameTargets(app);
  const tl = app.timeline;
  app.edit(blank ? 'Insert Blank Keyframe' : 'Insert Keyframe', () => {
    for (const l of layers) {
      if (!editable(app, l) || l.type === 'audio') continue;
      for (const f of start === end ? [start] : [start, end]) {
        if (keyframeAt(l, f)) {
          // F6 on an existing keyframe moves on to the next frame (Animate habit).
          if (start === end && !blank) {
            const next = f + 1;
            if (!keyframeAt(l, next)) insertKeyframe(l, next, false, resolveLayer(l, next, tl), tl);
          }
          continue;
        }
        insertKeyframe(l, f, blank, blank ? null : resolveLayer(l, f, tl), tl);
      }
    }
  });
}

/** Shift+F6: clear keyframes in the selection. */
export function clearKeyframes(app: App): void {
  const { layers, start, end } = frameTargets(app);
  app.edit('Clear Keyframe', () => {
    for (const l of layers) {
      if (!editable(app, l)) continue;
      for (let f = start; f <= end; f++) removeKeyframe(l, f);
    }
  });
}

/** Convert every frame in the selection to a keyframe. */
export function convertToKeyframes(app: App, blank = false): void {
  const { layers, start, end } = frameTargets(app);
  const tl = app.timeline;
  app.edit('Convert to Keyframes', () => {
    for (const l of layers) {
      if (!editable(app, l)) continue;
      const snapshots = new Map<number, ReturnType<typeof resolveLayer>>();
      for (let f = start; f <= end; f++) snapshots.set(f, resolveLayer(l, f, tl));
      for (let f = start; f <= end; f++) {
        const r = snapshots.get(f);
        if (!keyframeAt(l, f) && r) insertKeyframe(l, f, blank, { elements: clone(r.elements), transform: { ...r.transform } }, tl);
      }
      // Baked in-betweens no longer tween.
      for (let f = start; f < end; f++) {
        const k = keyframeAt(l, f);
        if (k) k.tween = null;
      }
    }
  });
}

/** Create a tween on the spans in the selection. */
export function createTween(app: App, type: Tween['type']): void {
  const { layers, start, end } = frameTargets(app);
  const tl = app.timeline;
  app.edit(`Create ${type[0].toUpperCase() + type.slice(1)} Tween`, () => {
    for (const l of layers) {
      if (!editable(app, l) || l.type === 'audio') continue;
      let i = keyframeIndexAt(l, start);
      const last = keyframeIndexAt(l, end);
      for (; i <= last; i++) {
        const kf = l.keyframes[i];
        let next = l.keyframes[i + 1];
        if (!next) {
          // A tween needs an end: add a keyframe at the end of the exposure.
          const endFrame = Math.max(kf.frame + 1, tl.frameCount - 1);
          if (endFrame <= kf.frame) continue;
          next = insertKeyframe(l, endFrame, false, resolveLayer(l, endFrame, tl), tl);
        }
        if (type === 'motion' && kf.elements.length > 1) {
          app.notify('Motion tweens move one object: convert the artwork to a symbol first');
        }
        kf.tween = { ...defaultTween(type), ease: kf.tween?.ease ?? 'linear', curve: kf.tween?.curve ?? [0.42, 0, 0.58, 1] };
      }
    }
  });
}

export function removeTween(app: App): void {
  const { layers, start, end } = frameTargets(app);
  app.edit('Remove Tween', () => {
    for (const l of layers) {
      for (let i = keyframeIndexAt(l, start); i <= keyframeIndexAt(l, end); i++) l.keyframes[i].tween = null;
    }
  });
}

// --- Copy / paste frames --------------------------------------------------------------------

interface FrameClip {
  rows: { keyframes: Keyframe[]; length: number }[];
}
let frameClip: FrameClip | null = null;

export function copyFrames(app: App, cut = false): void {
  const { layers, start, end } = frameTargets(app);
  frameClip = {
    rows: layers.map((l) => {
      const keys: Keyframe[] = [];
      // The frame at the start becomes a keyframe in the copy.
      const r = resolveLayer(l, start, app.timeline);
      const first = keyframeAt(l, start) ?? { ...createKeyframe(start), elements: clone(r.elements), transform: { ...r.transform }, tween: r.key.tween ? clone(r.key.tween) : null };
      keys.push({ ...clone(first), frame: 0 });
      for (const k of l.keyframes) if (k.frame > start && k.frame <= end) keys.push({ ...clone(k), frame: k.frame - start });
      return { keyframes: keys, length: end - start + 1 };
    }),
  };
  if (cut) clearKeyframes(app);
  app.notify(`Copied ${end - start + 1} frame${end > start ? 's' : ''}`);
}

export function canPasteFrames(): boolean {
  return !!frameClip;
}

export function pasteFrames(app: App): void {
  const clip = frameClip;
  if (!clip) return;
  const tl = app.timeline;
  const at = app.frame;
  const startIdx = tl.layers.indexOf(app.layer);
  app.edit('Paste Frames', () => {
    clip.rows.forEach((row, i) => {
      const layer = tl.layers[startIdx - i] ?? app.layer;
      if (!editable(app, layer)) return;
      // Keep what follows the pasted range.
      const after = at + row.length;
      if (!keyframeAt(layer, after) && after < tl.frameCount) insertKeyframe(layer, after, false, resolveLayer(layer, after, tl), tl);
      layer.keyframes = layer.keyframes.filter((k) => k.frame < at || k.frame >= after);
      for (const k of row.keyframes) layer.keyframes.push({ ...clone(k), frame: k.frame + at, elements: clone(k.elements) });
      layer.keyframes.sort((a, b) => a.frame - b.frame);
      if (layer.keyframes[0].frame !== 0) layer.keyframes.unshift(createKeyframe(0));
      tl.frameCount = Math.max(tl.frameCount, after);
    });
  });
}

/** Reverse the order of keyframes in the selection. */
export function reverseFrames(app: App): void {
  const { layers, start, end } = frameTargets(app);
  if (end <= start) return app.notify('Select a range of frames to reverse');
  const tl = app.timeline;
  app.edit('Reverse Frames', () => {
    for (const l of layers) {
      if (!editable(app, l)) continue;
      if (!keyframeAt(l, start)) insertKeyframe(l, start, false, resolveLayer(l, start, tl), tl);
      if (end + 1 < tl.frameCount && !keyframeAt(l, end + 1)) insertKeyframe(l, end + 1, false, resolveLayer(l, end + 1, tl), tl);
      const inside = l.keyframes.filter((k) => k.frame >= start && k.frame <= end);
      // Each keyframe keeps its exposure length, mirrored inside the range.
      const spans = inside.map((k, i) => ({ k, len: (inside[i + 1]?.frame ?? end + 1) - k.frame }));
      let f = start;
      for (const s of spans.reverse()) {
        s.k.frame = f;
        f += s.len;
      }
      l.keyframes.sort((a, b) => a.frame - b.frame);
    }
  });
}

/**
 * Change how long the exposure starting at keyframe `kfFrame` lasts (drag the
 * end of a span): later keyframes on the layer move by `delta`.
 */
export function retimeSpan(app: App, layer: Layer, kfFrame: number, delta: number): void {
  if (!delta) return;
  const tl = app.timeline;
  const idx = layer.keyframes.findIndex((k) => k.frame === kfFrame);
  if (idx < 0) return;
  const next = layer.keyframes[idx + 1];
  const curLen = (next?.frame ?? tl.frameCount) - kfFrame;
  const d = Math.max(1 - curLen, delta);
  app.edit(d > 0 ? 'Extend Exposure' : 'Shorten Exposure', () => {
    for (const k of layer.keyframes) if (k.frame > kfFrame) k.frame += d;
    if (!next) tl.frameCount = Math.max(contentLength(tl), tl.frameCount + d, 1);
    else tl.frameCount = Math.max(contentLength(tl), tl.frameCount + (d > 0 ? d : 0));
  });
}

/** Distribute the selected elements to their own layers. */
export function distributeToLayers(app: App): void {
  const items = app.selectedElements();
  if (!items.length) return;
  const tl = app.timeline;
  app.edit('Distribute to Layers', () => {
    for (const { layer, el } of items) {
      const kf = app.editTarget(layer, true);
      if (!kf) continue;
      kf.elements = kf.elements.filter((e) => e.id !== el.id);
      const name = el.kind === 'instance' ? (app.doc.library.find((i) => i.id === el.symbolId)?.name ?? 'Layer') : `Layer_${tl.layers.length + 1}`;
      const nl: Layer = { ...clone(layer), id: `${layer.id}_${el.id}`, name, keyframes: [createKeyframe(0)], parentId: null };
      nl.keyframes[0].elements = [clone(el)];
      nl.keyframes[0].transform = { ...resolveLayer(layer, app.frame).transform };
      tl.layers.splice(tl.layers.indexOf(layer) + 1, 0, nl);
    }
  });
}

/** Link a layer to a parent so it follows it, keeping its current placement. */
export function setLayerParent(app: App, layer: Layer, parentId: string | null): void {
  const tl = app.timeline;
  if (parentId) {
    // Refuse cycles.
    for (let p = tl.layers.find((l) => l.id === parentId); p; p = tl.layers.find((l) => l.id === p?.parentId)) {
      if (p.id === layer.id) return app.notify("A layer can't be parented to its own child");
    }
  }
  app.edit(parentId ? 'Set Layer Parent' : 'Remove Layer Parent', () => {
    layer.parentId = parentId;
    const parent = tl.layers.find((l) => l.id === parentId);
    if (parent) {
      const r = resolveLayer(parent, app.frame);
      const m = mul(layerMatrix(tl, parent, app.frame), elementMatrix(r.elements[0]?.tf));
      layer.parentRest = m;
    } else delete layer.parentRest;
  });
}
