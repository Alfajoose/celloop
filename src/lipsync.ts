// Auto Lip-Sync: analyse a sound and key a mouth symbol's poses to it.

import type { App } from './app';
import { VISEMES } from './assets';
import { showForm } from './dialogs';
import { resolveLayer } from './evaluate';
import { getSound } from './media';
import { findItem, findSymbol, insertKeyframe, keyframeAt, labels, type InstanceEl, type Layer, type SoundItem } from './model';
import { pickerTarget } from './panels2';

export type Viseme = (typeof VISEMES)[number];

/**
 * Pick a mouth pose for every frame from loudness and simple spectral cues:
 * quiet = rest, very quiet bursts between words = MBP, noisy (high zero
 * crossing rate) = FV/E, loud and dark = A/O, mid = E/U/L.
 */
export function analyse(buf: AudioBuffer, fps: number, frames: number): Viseme[] {
  const data = buf.getChannelData(0);
  const per = buf.sampleRate / fps;
  const out: Viseme[] = [];
  const energies: number[] = [];
  const zcrs: number[] = [];
  for (let f = 0; f < frames; f++) {
    const a = Math.floor(f * per);
    const b = Math.min(data.length, Math.floor((f + 1) * per));
    let e = 0;
    let z = 0;
    for (let i = a; i < b; i++) {
      e += data[i] * data[i];
      if (i > a && (data[i] >= 0) !== (data[i - 1] >= 0)) z++;
    }
    const n = Math.max(1, b - a);
    energies.push(Math.sqrt(e / n));
    zcrs.push(z / n);
  }
  const sorted = [...energies].filter((x) => x > 0).sort((x, y) => x - y);
  const peak = sorted[Math.floor(sorted.length * 0.95)] ?? 1;
  for (let f = 0; f < frames; f++) {
    const e = energies[f] / (peak || 1);
    const z = zcrs[f];
    const prev = energies[f - 1] ?? 0;
    const next = energies[f + 1] ?? 0;
    let v: Viseme;
    if (e < 0.08) v = (prev > peak * 0.2 && next > peak * 0.2) ? 'MBP' : 'rest';
    else if (z > 0.18) v = e > 0.4 ? 'E' : 'FV';
    else if (e > 0.7) v = z < 0.05 ? 'O' : 'A';
    else if (e > 0.4) v = z < 0.06 ? 'U' : 'E';
    else v = z > 0.1 ? 'L' : 'U';
    out.push(v);
  }
  // Hold poses at least two frames so the mouth doesn't flicker.
  for (let f = 1; f < frames - 1; f++) if (out[f] !== out[f - 1] && out[f] !== out[f + 1]) out[f] = out[f - 1];
  return out;
}

export async function autoLipSync(app: App): Promise<void> {
  const target = pickerTarget(app);
  if (!target) return app.notify('Select a graphic symbol instance with mouth poses (e.g. Assets › Mouth poses) first');
  const sounds = app.doc.library.filter((i): i is SoundItem => i.kind === 'sound');
  if (!sounds.length) return app.notify('Import a sound first (File › Import)');
  const { sym } = target;
  // Default sound: the first one on the timeline at or before the playhead.
  let defSound = sounds[0].id;
  let defStart = 0;
  for (const l of app.timeline.layers) for (const k of l.keyframes) if (k.sound && k.frame <= app.frame) {
    defSound = k.sound.assetId;
    defStart = k.frame;
  }
  const symLabels = labels(sym.timeline);
  const frameFor = (v: string) => {
    const lab = symLabels.find((l) => l.name.toLowerCase() === v.toLowerCase());
    return lab ? lab.frame : Math.max(0, VISEMES.indexOf(v as Viseme));
  };
  const fields = [
    { key: 'sound', label: 'Sound', type: 'select' as const, value: defSound, options: sounds.map((s) => [s.id, s.name] as [string, string]) },
    { key: 'start', label: 'Start at frame', type: 'number' as const, value: defStart + 1, min: 1 },
    ...VISEMES.map((v) => ({ key: `v_${v}`, label: `Pose “${v}” = frame`, type: 'number' as const, value: frameFor(v) + 1, min: 1, max: sym.timeline.frameCount })),
  ];
  const r = await showForm('Auto Lip-Sync', fields, 'Sync', `Keys “${sym.name}” on layer “${target.layer.name}” to match the sound.`);
  if (!r) return;
  const item = findItem(app.doc, String(r.sound));
  if (item?.kind !== 'sound') return;
  const buf = await getSound(item);
  const fps = app.doc.fps;
  const start = Math.max(0, Number(r.start) - 1);
  const frames = Math.ceil(buf.duration * fps);
  const poses = analyse(buf, fps, frames);
  const map = Object.fromEntries(VISEMES.map((v) => [v, Math.max(0, Number(r[`v_${v}`]) - 1)])) as Record<Viseme, number>;
  apply(app, target.layer, target.inst, start, poses.map((p) => map[p]));
  app.notify(`Lip-synced ${frames} frames`);
}

/** Write one keyframe per pose change on the layer holding the mouth instance. */
export function apply(app: App, layer: Layer, inst: InstanceEl, start: number, frames: number[]): void {
  const tl = app.timeline;
  app.edit('Auto Lip-Sync', () => {
    tl.frameCount = Math.max(tl.frameCount, start + frames.length + 1);
    let last = -1;
    frames.forEach((f, i) => {
      if (f === last) return;
      last = f;
      const at = start + i;
      const kf = keyframeAt(layer, at) ?? insertKeyframe(layer, at, false, resolveLayer(layer, at), tl);
      kf.tween = null;
      const e = kf.elements.find((x) => x.id === inst.id);
      if (e?.kind === 'instance') {
        e.firstFrame = f;
        e.loop = 'single';
      }
    });
    // Close the mouth after the sound.
    const end = start + frames.length;
    const kf = keyframeAt(layer, end) ?? insertKeyframe(layer, end, false, resolveLayer(layer, end), tl);
    const e = kf.elements.find((x) => x.id === inst.id);
    const sym = e?.kind === 'instance' ? findSymbol(app.doc, e.symbolId) : undefined;
    if (e?.kind === 'instance' && sym) e.firstFrame = labels(sym.timeline).find((l) => l.name === 'rest')?.frame ?? 0;
  });
}
