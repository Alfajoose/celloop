// Editor sound: plays frame sounds with the playhead, scrubs stream sounds,
// and previews library sounds.

import type { App } from './app';
import { layerVisible } from './evaluate';
import { audioContext, getSound } from './media';
import { resolveSounds } from './export';
import { findItem, type FrameSound, type SoundItem, type Timeline } from './model';

export class EditorAudio {
  private playing: AudioBufferSourceNode[] = [];
  private scrubNode: AudioBufferSourceNode | null = null;

  constructor(private readonly app: App) {
    app.playbackHooks = {
      start: (f) => this.start(f),
      stop: () => this.stopAll(),
      scrub: (f) => this.scrub(f),
    };
  }

  /** The sounds that play, with Start and Stop keyframes applied; `length` is in seconds. */
  private sounds(tl: Timeline): { item: SoundItem; start: number; loops: number; sync: FrameSound['sync']; length: number }[] {
    const fps = this.app.doc.fps;
    const out: { item: SoundItem; start: number; at: number; loops: number; sync: FrameSound['sync'] }[] = [];
    for (const l of tl.layers) {
      if (!layerVisible(tl, l)) continue;
      for (const k of l.keyframes) {
        if (!k.sound) continue;
        const item = findItem(this.app.doc, k.sound.assetId);
        if (item?.kind === 'sound') out.push({ item, start: k.frame, at: k.frame / fps, loops: Math.max(1, k.sound.loops), sync: k.sound.sync });
      }
    }
    return resolveSounds(out);
  }

  start(frame: number): void {
    this.stopAll();
    if (this.app.muted) return;
    const ac = audioContext();
    void ac.resume();
    const fps = this.app.doc.fps;
    const now = ac.currentTime + 0.02;
    for (const s of this.sounds(this.app.timeline)) {
      const total = s.length;
      const offset = (frame - s.start) / fps;
      if (offset >= total) continue;
      // Event and Start sounds only start when their keyframe is reached.
      if (offset > 0 && s.sync !== 'stream') continue;
      void getSound(s.item).then((buf) => {
        if (!this.app.playing) return;
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.loop = s.loops > 1;
        src.connect(ac.destination);
        const when = offset < 0 ? now - offset : now;
        const off = Math.max(0, offset) % buf.duration;
        src.start(Math.max(ac.currentTime, when), off, Math.max(0.01, total - Math.max(0, offset)));
        this.playing.push(src);
      });
    }
  }

  stopAll(): void {
    for (const s of this.playing) {
      try {
        s.stop();
      } catch {
        // not started yet
      }
    }
    this.playing = [];
  }

  /** Play a short slice of stream sounds under the playhead. */
  scrub(frame: number): void {
    if (this.app.muted) return;
    const ac = audioContext();
    const fps = this.app.doc.fps;
    for (const s of this.sounds(this.app.timeline)) {
      if (s.sync !== 'stream') continue;
      const offset = (frame - s.start) / fps;
      if (offset < 0 || offset >= s.length) continue;
      void ac.resume();
      void getSound(s.item).then((buf) => {
        try {
          this.scrubNode?.stop();
        } catch {
          // ignore
        }
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.connect(ac.destination);
        src.start(0, offset % buf.duration, Math.max(0.06, 1 / fps));
        this.scrubNode = src;
      });
    }
  }

  preview(id: string): void {
    const item = findItem(this.app.doc, id);
    if (item?.kind !== 'sound') return;
    const ac = audioContext();
    void ac.resume();
    void getSound(item).then((buf) => {
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.connect(ac.destination);
      src.start();
      this.playing.push(src);
    });
  }
}
