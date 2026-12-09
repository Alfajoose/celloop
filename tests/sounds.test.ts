import { describe, expect, it } from 'vitest';
import { resolveSounds } from '../src/export';
import type { SoundItem } from '../src/model';

const snd = (id: string, duration: number) => ({ id, kind: 'sound', name: id, folder: '', src: '', duration, peaks: [] }) as unknown as SoundItem;

describe('sound sync', () => {
  const a = snd('a', 4);
  it('Event plays every time; Start skips while the sound is playing', () => {
    const r = resolveSounds([
      { item: a, at: 0, loops: 1, sync: 'event' as const },
      { item: a, at: 1, loops: 1, sync: 'event' as const },
      { item: a, at: 2, loops: 1, sync: 'start' as const },
      { item: a, at: 5, loops: 1, sync: 'start' as const },
    ]);
    expect(r.map((s) => s.at)).toEqual([0, 1, 5]);
  });
  it('Stop cuts the playing instances short and plays nothing', () => {
    const r = resolveSounds([
      { item: a, at: 0, loops: 2, sync: 'event' as const },
      { item: a, at: 3, loops: 1, sync: 'stop' as const },
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].length).toBe(3);
  });
});

import { createDoc, retimeDoc } from '../src/model';
describe('Scale spans', () => {
  it('keeps the length in seconds when the frame rate changes', () => {
    const d = createDoc();
    const tl = d.scenes[0].timeline;
    tl.frameCount = 48;
    tl.layers[0].keyframes.push({ ...tl.layers[0].keyframes[0], frame: 12, elements: [] }, { ...tl.layers[0].keyframes[0], frame: 13, elements: [] });
    const fps = d.fps;
    retimeDoc(d, fps / 2);
    expect(tl.frameCount).toBe(24);
    expect(tl.layers[0].keyframes.map((k) => k.frame)).toEqual([0, 6, 7]);
  });
});
