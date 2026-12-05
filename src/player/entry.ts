// Standalone player bundled into HTML5 Canvas publishes.
import { normalizeDoc } from '../model';
import { Player } from '../runtime';

const api = {
  mount(raw: unknown, canvas: HTMLCanvasElement): Player {
    const p = new Player(normalizeDoc(raw), canvas, {});
    void p.start();
    return p;
  },
};

(globalThis as unknown as { CelLoopPlayer: typeof api }).CelLoopPlayer = api;
