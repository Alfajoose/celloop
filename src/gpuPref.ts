// The View › GPU Rendering setting. PixiJS loads only when it is on and
// something plays, so the editor starts as fast as before.

import type { GpuRenderer } from './gpu';

const KEY = 'celloop.gpu';
let inst: GpuRenderer | null = null;
let loading: Promise<GpuRenderer | null> | null = null;
let failed = false;

export const gpuWanted = (): boolean => localStorage.getItem(KEY) !== 'off';
export const gpuFailed = (): boolean => failed;

export function setGpuWanted(on: boolean): void {
  localStorage.setItem(KEY, on ? 'on' : 'off');
  if (on) void warmGpu();
}

/** Start PixiJS (once). Resolves with the renderer, or null without WebGL. */
export function warmGpu(): Promise<GpuRenderer | null> {
  if (!gpuWanted()) return Promise.resolve(null);
  if (inst || failed) return Promise.resolve(inst);
  loading ??= import('./gpu')
    .then((m) => m.gpuRenderer())
    .then((g) => {
      inst = g;
      failed = !g;
      return g;
    })
    .catch(() => {
      failed = true;
      return null;
    });
  return loading;
}

/** The renderer to use right now, or null for Canvas 2D (off, failed, or still loading). */
export function activeGpu(): GpuRenderer | null {
  if (!gpuWanted()) return null;
  if (!inst) void warmGpu();
  return inst;
}
