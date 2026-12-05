// Caches decoded images and sounds from library items.

import type { BitmapItem, SoundItem } from './model';

const images = new Map<string, HTMLImageElement>();
const listeners = new Set<() => void>();

/** Called when a bitmap finishes loading (so views can redraw). */
export function onMediaReady(fn: () => void): void {
  listeners.add(fn);
}

export function getImage(item: BitmapItem): HTMLImageElement | null {
  let img = images.get(item.src);
  if (!img) {
    img = new Image();
    img.onload = () => listeners.forEach((fn) => fn());
    img.src = item.src;
    images.set(item.src, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

/** Wait until every bitmap is decoded (before exporting). */
export async function preloadImages(items: BitmapItem[]): Promise<void> {
  await Promise.all(
    items.map(
      (it) =>
        new Promise<void>((resolve) => {
          const img = getImage(it);
          if (img) return resolve();
          const el = images.get(it.src);
          if (!el) return resolve();
          el.addEventListener('load', () => resolve(), { once: true });
          el.addEventListener('error', () => resolve(), { once: true });
        }),
    ),
  );
}

let audioCtx: AudioContext | null = null;
const buffers = new Map<string, Promise<AudioBuffer>>();

export function audioContext(): AudioContext {
  audioCtx ??= new AudioContext();
  return audioCtx;
}

/** Bytes of a data: URL, decoded in place (fetch() of data: URLs is blocked by the app's CSP). */
export function dataUrlBytes(src: string): ArrayBuffer {
  const comma = src.indexOf(',');
  if (!src.startsWith('data:') || comma < 0) throw new Error('Sound data is not embedded');
  const meta = src.slice(5, comma);
  const body = src.slice(comma + 1);
  if (meta.endsWith(';base64')) {
    const bin = atob(body);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  return new TextEncoder().encode(decodeURIComponent(body)).buffer as ArrayBuffer;
}

export function decodeDataUrl(src: string, ctx: BaseAudioContext = audioContext()): Promise<AudioBuffer> {
  return ctx.decodeAudioData(dataUrlBytes(src));
}

export function getSound(item: SoundItem): Promise<AudioBuffer> {
  let p = buffers.get(item.src);
  if (!p) {
    p = decodeDataUrl(item.src);
    buffers.set(item.src, p);
  }
  return p;
}

/** ~100 peaks per second (max |amplitude|), normalised to 0..1. */
export function computePeaks(buf: AudioBuffer, perSecond = 100): number[] {
  const data = buf.getChannelData(0);
  const step = Math.max(1, Math.floor(buf.sampleRate / perSecond));
  const peaks: number[] = [];
  let max = 0;
  for (let i = 0; i < data.length; i += step) {
    let m = 0;
    for (let j = i; j < Math.min(i + step, data.length); j++) m = Math.max(m, Math.abs(data[j]));
    peaks.push(m);
    max = Math.max(max, m);
  }
  return peaks.map((p) => Math.round((p / (max || 1)) * 1000) / 1000);
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('Could not read file'));
    r.readAsDataURL(file);
  });
}

export function loadImageSize(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('Not a supported image'));
    img.src = src;
  });
}
