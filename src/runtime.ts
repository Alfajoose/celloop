// Movie runtime: plays a document with movie clips running on their own
// timelines, buttons (Up/Over/Down/Hit), frame scripts, button actions and
// sounds. Used by Test Movie and by HTML5 Canvas publishing.

import { cameraMatrix, elementMatrix, instanceElapsed, layerMatrix, layerVisible, resolveLayer, symbolFrame } from './evaluate';
import { apply, invert, mul, type Mat } from './geometry';
import { audioContext, getSound, preloadImages } from './media';
import { findItem, findSymbol, keyframeAt, labels, type BitmapItem, type Doc, type FrameSound, type InstanceEl, type SoundItem, type Timeline } from './model';
import { hitElement, renderScene, type RenderOptions } from './render';

export interface PlayerOptions {
  onTrace?: (message: string) => void;
  onError?: (message: string) => void;
  /** Called after every rendered frame (debugging). */
  onFrame?: (info: PlayerInfo) => void;
  debug?: boolean;
  muted?: boolean;
  /** Restart the movie at the end (default true, like a browser publish). */
  loop?: boolean;
  /** Draw frames with another renderer (the GPU in Test Movie); renderScene by default. */
  drawScene?: (ctx: CanvasRenderingContext2D, tl: Timeline, frame: number, opts: RenderOptions) => void;
}

export interface PlayerInfo {
  scene: string;
  frame: number;
  playing: boolean;
  clips: { path: string; name: string; frame: number; playing: boolean }[];
}

interface ClipState {
  symbolId: string;
  frame: number;
  playing: boolean;
  seen: boolean;
  entered: number;
  name: string;
}

export interface Controller {
  stop(): void;
  play(): void;
  gotoAndPlay(frame: number | string): void;
  gotoAndStop(frame: number | string): void;
  nextFrame(): void;
  prevFrame(): void;
  readonly currentFrame: number;
  readonly totalFrames: number;
  getChild(name: string): Controller | null;
  readonly name: string;
}

export class Player {
  sceneIndex = 0;
  frame = 0;
  playing = true;
  private clips = new Map<string, ClipState>();
  private timer = 0;
  private last = 0;
  private acc = 0;
  private hover: string | null = null;
  private pressed: string | null = null;
  private enteredRoot = -1;
  private sounds: AudioBufferSourceNode[] = [];
  private gain: GainNode | null = null;
  private ctx: CanvasRenderingContext2D;
  private destroyed = false;
  private buttonPaths: { path: string; inst: InstanceEl; parentPath: string }[] = [];

  constructor(
    readonly doc: Doc,
    readonly canvas: HTMLCanvasElement,
    readonly opts: PlayerOptions = {},
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not supported');
    this.ctx = ctx;
    canvas.width = doc.width;
    canvas.height = doc.height;
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointerleave', this.onLeave);
  }

  get scene() {
    return this.doc.scenes[this.sceneIndex];
  }

  get timeline(): Timeline {
    return this.scene.timeline;
  }

  async start(): Promise<void> {
    await preloadImages(this.doc.library.filter((i): i is BitmapItem => i.kind === 'bitmap'));
    // Decode sounds up front so they start on time.
    await Promise.all(this.doc.library.filter((i): i is SoundItem => i.kind === 'sound').map((s) => getSound(s).catch(() => null)));
    if (this.destroyed) return;
    this.enterRoot();
    this.render();
    this.last = performance.now();
    const loop = (now: number) => {
      if (this.destroyed) return;
      const step = 1000 / this.doc.fps;
      this.acc += Math.min(250, now - this.last);
      this.last = now;
      while (this.acc >= step) {
        this.acc -= step;
        this.tick();
      }
      this.timer = requestAnimationFrame(loop);
    };
    this.timer = requestAnimationFrame(loop);
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.timer);
    this.stopSounds();
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointerleave', this.onLeave);
  }

  /** Advance one frame (also used by the debugger's Step). */
  tick(): void {
    // Movie clips advance on their own.
    for (const [path, st] of this.clips) {
      if (!st.seen) {
        this.clips.delete(path);
        continue;
      }
      const sym = findSymbol(this.doc, st.symbolId);
      if (!sym) continue;
      if (st.playing && sym.type === 'movieclip') {
        st.frame = (st.frame + 1) % Math.max(1, sym.timeline.frameCount);
        this.enterClip(path, st);
      }
    }
    if (this.playing) {
      const len = this.timeline.frameCount;
      if (this.frame + 1 >= len) {
        if (this.sceneIndex + 1 < this.doc.scenes.length) {
          this.sceneIndex++;
          this.frame = 0;
          this.clips.clear();
        } else if (this.opts.loop !== false) {
          this.sceneIndex = 0;
          this.frame = 0;
          this.clips.clear();
          this.stopSounds();
        } else this.playing = false;
      } else this.frame++;
      if (this.playing || this.frame !== this.enteredRoot) this.enterRoot();
    }
    this.render();
  }

  // --- Frame entry: scripts and sounds -------------------------------------------------

  private enterRoot(): void {
    if (this.enteredRoot === this.frame) return;
    this.enteredRoot = this.frame;
    const tl = this.timeline;
    if (this.opts.debug) this.trace(`[${this.scene.name}] frame ${this.frame + 1}`);
    for (const layer of tl.layers) {
      const kf = keyframeAt(layer, this.frame);
      if (!kf) continue;
      if (kf.sound) this.frameSound(kf.sound);
    }
    for (const layer of tl.layers) {
      const kf = keyframeAt(layer, this.frame);
      if (kf?.script) this.run(kf.script, this.rootController(), `${this.scene.name}:${layer.name}:${this.frame + 1}`);
    }
  }

  private enterClip(path: string, st: ClipState): void {
    if (st.entered === st.frame) return;
    st.entered = st.frame;
    const sym = findSymbol(this.doc, st.symbolId);
    if (!sym) return;
    for (const layer of sym.timeline.layers) {
      const kf = keyframeAt(layer, st.frame);
      if (kf?.sound) this.frameSound(kf.sound);
      if (kf?.script) this.run(kf.script, this.clipController(path), `${sym.name}:${layer.name}:${st.frame + 1}`);
    }
  }

  private run(code: string, self: Controller, where: string): void {
    const api = {
      stop: () => self.stop(),
      play: () => self.play(),
      gotoAndPlay: (f: number | string) => self.gotoAndPlay(f),
      gotoAndStop: (f: number | string) => self.gotoAndStop(f),
      nextFrame: () => self.nextFrame(),
      prevFrame: () => self.prevFrame(),
      trace: (...a: unknown[]) => this.trace(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
      root: this.rootController(),
      playSound: (name: string) => {
        const s = this.doc.library.find((i) => i.kind === 'sound' && i.name === name);
        if (s) this.playSound(s.id, 1);
        else this.trace(`playSound: no sound named “${name}”`);
      },
      stopAllSounds: () => this.stopSounds(),
    };
    try {
      const fn = new Function(...Object.keys(api), code) as (...args: unknown[]) => void;
      fn.apply(self, Object.values(api));
    } catch (err) {
      const msg = `Error in ${where}: ${err instanceof Error ? err.message : String(err)}`;
      if (this.opts.onError) this.opts.onError(msg);
      else this.trace(msg);
    }
  }

  private trace(msg: string): void {
    if (this.opts.onTrace) this.opts.onTrace(msg);
    else console.log(msg);
  }

  // --- Controllers ---------------------------------------------------------------

  private resolveFrame(tl: Timeline, f: number | string): number {
    if (typeof f === 'number') return Math.max(0, Math.min(tl.frameCount - 1, Math.round(f) - 1));
    const lab = labels(tl).find((l) => l.name === f);
    if (!lab) this.trace(`No frame labelled “${f}”`);
    return lab ? lab.frame : -1;
  }

  rootController(): Controller {
    const p = this;
    const go = (f: number | string, play: boolean) => {
      let tl = p.timeline;
      if (typeof f === 'string' && !labels(tl).some((l) => l.name === f)) {
        // A label in another scene, or a scene name.
        const si = p.doc.scenes.findIndex((s) => s.name === f || labels(s.timeline).some((l) => l.name === f));
        if (si >= 0) {
          p.sceneIndex = si;
          p.clips.clear();
          tl = p.timeline;
          if (p.doc.scenes[si].name === f) f = 1;
        }
      }
      const fr = p.resolveFrame(tl, f);
      if (fr < 0) return;
      p.frame = fr;
      p.playing = play;
      p.enteredRoot = -1;
      p.enterRoot();
    };
    return {
      stop: () => (p.playing = false),
      play: () => (p.playing = true),
      gotoAndPlay: (f) => go(f, true),
      gotoAndStop: (f) => go(f, false),
      nextFrame: () => go(p.frame + 2, false),
      prevFrame: () => go(Math.max(1, p.frame), false),
      get currentFrame() {
        return p.frame + 1;
      },
      get totalFrames() {
        return p.timeline.frameCount;
      },
      getChild: (name) => p.findChild('', p.timeline, p.frame, name),
      name: 'root',
    };
  }

  private clipController(path: string): Controller {
    const p = this;
    const st = () => p.clips.get(path);
    const sym = () => {
      const s = st();
      return s ? findSymbol(p.doc, s.symbolId) : undefined;
    };
    const go = (f: number | string, play: boolean) => {
      const s = st();
      const sy = sym();
      if (!s || !sy) return;
      const fr = p.resolveFrame(sy.timeline, f);
      if (fr < 0) return;
      s.frame = fr;
      s.playing = play;
      s.entered = -1;
      p.enterClip(path, s);
    };
    return {
      stop: () => {
        const s = st();
        if (s) s.playing = false;
      },
      play: () => {
        const s = st();
        if (s) s.playing = true;
      },
      gotoAndPlay: (f) => go(f, true),
      gotoAndStop: (f) => go(f, false),
      nextFrame: () => go((st()?.frame ?? 0) + 2, false),
      prevFrame: () => go(Math.max(1, st()?.frame ?? 0), false),
      get currentFrame() {
        return (st()?.frame ?? 0) + 1;
      },
      get totalFrames() {
        return sym()?.timeline.frameCount ?? 1;
      },
      getChild: (name) => {
        const s = st();
        const sy = sym();
        return s && sy ? p.findChild(path, sy.timeline, s.frame, name) : null;
      },
      get name() {
        return st()?.name ?? '';
      },
    };
  }

  private findChild(path: string, tl: Timeline, frame: number, name: string): Controller | null {
    for (const layer of tl.layers) {
      for (const el of resolveLayer(layer, frame, tl).elements) {
        if (el.kind !== 'instance' || el.instanceName !== name) continue;
        const childPath = `${path}/${layer.id}/${el.id}`;
        const sym = findSymbol(this.doc, el.symbolId);
        if (!sym) continue;
        if (!this.clips.has(childPath)) this.clips.set(childPath, { symbolId: sym.id, frame: 0, playing: true, seen: true, entered: -1, name });
        return this.clipController(childPath);
      }
    }
    this.trace(`No instance named “${name}”`);
    return null;
  }

  // --- Sounds -----------------------------------------------------------------------

  /** A keyframe's sound, following its sync mode. */
  private frameSound(s: FrameSound): void {
    const mine = this.sounds.filter((n) => this.soundIds.get(n) === s.assetId);
    if (s.sync === 'stop') {
      for (const n of mine) {
        try {
          n.stop();
        } catch {
          // already stopped
        }
      }
      return;
    }
    if (s.sync === 'start' && mine.length) return;
    this.playSound(s.assetId, s.loops);
  }

  private soundIds = new WeakMap<AudioBufferSourceNode, string>();

  private playSound(assetId: string, loops: number): void {
    if (this.opts.muted) return;
    const item = findItem(this.doc, assetId);
    if (item?.kind !== 'sound') return;
    const ac = audioContext();
    void ac.resume();
    if (!this.gain) {
      this.gain = ac.createGain();
      this.gain.connect(ac.destination);
    }
    const gain = this.gain;
    void getSound(item).then((buf) => {
      if (this.destroyed) return;
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.loop = loops > 1;
      src.connect(gain);
      src.start(0, 0, loops > 1 ? buf.duration * loops : undefined);
      this.soundIds.set(src, assetId);
      this.sounds.push(src);
      src.onended = () => (this.sounds = this.sounds.filter((s) => s !== src));
    });
  }

  stopSounds(): void {
    for (const s of this.sounds) {
      try {
        s.stop();
      } catch {
        // already stopped
      }
    }
    this.sounds = [];
  }

  // --- Rendering & input ---------------------------------------------------------------

  render(): void {
    for (const st of this.clips.values()) st.seen = false;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const ropts: RenderOptions = {
      doc: this.doc,
      clipFrame: (inst, path, fallback) => this.clipFrame(inst, path, fallback),
    };
    if (this.opts.drawScene) this.opts.drawScene(ctx, this.timeline, this.frame, ropts);
    else renderScene(ctx, this.timeline, this.frame, ropts);
    this.collectButtons();
    this.opts.onFrame?.(this.info());
  }

  info(): PlayerInfo {
    return {
      scene: this.scene.name,
      frame: this.frame,
      playing: this.playing,
      clips: [...this.clips.entries()].map(([path, s]) => ({ path, name: s.name || (findSymbol(this.doc, s.symbolId)?.name ?? ''), frame: s.frame, playing: s.playing })),
    };
  }

  private clipFrame(inst: InstanceEl, path: string, fallback: number): number {
    const sym = findSymbol(this.doc, inst.symbolId);
    if (!sym) return fallback;
    if (sym.type === 'button') {
      const n = sym.timeline.frameCount;
      const f = this.pressed === path && this.hover === path ? 2 : this.hover === path ? 1 : 0;
      return Math.min(f, n - 1);
    }
    let st = this.clips.get(path);
    if (!st || st.symbolId !== sym.id) {
      st = { symbolId: sym.id, frame: 0, playing: true, seen: true, entered: -1, name: inst.instanceName ?? '' };
      this.clips.set(path, st);
      this.enterClip(path, st);
    }
    st.seen = true;
    return st.frame;
  }

  /** Find every button on screen with its matrix (for hit testing). */
  private collectButtons(): void {
    const out: { path: string; inst: InstanceEl; parentPath: string; m: Mat }[] = [];
    const cam = cameraMatrix(this.doc, this.timeline, this.frame) ?? [1, 0, 0, 1, 0, 0];
    const walk = (tl: Timeline, frame: number, m: Mat, path: string, depth: number) => {
      if (depth > 12) return;
      for (const layer of tl.layers) {
        if (layer.type === 'folder' || layer.type === 'audio' || layer.type === 'guide' || layer.type === 'camera' || !layerVisible(tl, layer)) continue;
        const r = resolveLayer(layer, frame, tl);
        const lm = mul(m, layerMatrix(tl, layer, frame));
        for (const el of r.elements) {
          if (el.kind !== 'instance') continue;
          const sym = findSymbol(this.doc, el.symbolId);
          if (!sym) continue;
          const p = `${path}/${layer.id}/${el.id}`;
          if (sym.type === 'button') out.push({ path: p, inst: el, parentPath: path, m: lm });
          else {
            const f = sym.type === 'movieclip' ? (this.clips.get(p)?.frame ?? 0) : symbolFrame(el, sym, instanceElapsed(layer, frame, el.id));
            walk(sym.timeline, f, mul(lm, elementMatrix(el.tf)), p, depth + 1);
          }
        }
      }
    };
    walk(this.timeline, this.frame, cam, '', 0);
    this.buttonPaths = out;
    this.buttonMats = out.map((b) => b.m);
  }
  private buttonMats: Mat[] = [];

  private buttonAt(e: PointerEvent): number {
    const r = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * this.canvas.width;
    const y = ((e.clientY - r.top) / r.height) * this.canvas.height;
    for (let i = this.buttonPaths.length - 1; i >= 0; i--) {
      const q = apply(invert(this.buttonMats[i]), x, y);
      if (hitElement(this.buttonPaths[i].inst, q.x, q.y, 0, this.doc)) return i;
    }
    return -1;
  }

  private onMove = (e: PointerEvent) => {
    const i = this.buttonAt(e);
    const path = i >= 0 ? this.buttonPaths[i].path : null;
    this.canvas.style.cursor = path ? 'pointer' : 'default';
    if (path !== this.hover) {
      this.hover = path;
      this.render();
    }
  };

  private onDown = (e: PointerEvent) => {
    void audioContext().resume();
    const i = this.buttonAt(e);
    this.pressed = i >= 0 ? this.buttonPaths[i].path : null;
    this.render();
  };

  private onUp = (e: PointerEvent) => {
    const i = this.buttonAt(e);
    const b = i >= 0 ? this.buttonPaths[i] : null;
    if (b && b.path === this.pressed && b.inst.onClick) {
      const ctl = b.parentPath === '' ? this.rootController() : this.clipController(b.parentPath);
      this.run(b.inst.onClick, ctl, `button ${b.inst.instanceName ?? ''}`);
    }
    this.pressed = null;
    this.render();
  };

  private onLeave = () => {
    this.hover = null;
    this.pressed = null;
    this.render();
  };
}
