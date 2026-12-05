import { History } from './history';
import { boundsOf } from './geometry';
import {
  clamp,
  createDoc,
  insertKeyframe,
  isIdentity,
  keyframeAt,
  resolve,
  type Doc,
  type Keyframe,
  type Layer,
} from './model';
import { writeAutosave } from './storage';

export type ToolId =
  | 'select'
  | 'transform'
  | 'brush'
  | 'eraser'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'fill'
  | 'eyedropper'
  | 'hand'
  | 'zoom';

/** 'doc' = document changed, 'frame' = playhead moved, 'ui' = editor state changed. */
export type ChangeKind = 'doc' | 'frame' | 'ui';

/** Editor state plus the open document. Views subscribe with `on`. */
export class App {
  doc: Doc;
  frame = 0;
  layerId: string;
  tool: ToolId = 'brush';
  /** Id of the selected shape on the active layer. */
  selection: string | null = null;

  strokeColor = '#1f1d2b';
  fillColor = '#ff7a59';
  fillOn = false;
  strokeWidth = 4;

  /** Stage zoom: a factor, or 'fit' to fit the stage in the window. */
  zoom: number | 'fit' = 'fit';

  onion = false;
  loop = true;
  playing = false;
  /** Unsaved changes since the last save/open. */
  dirty = false;

  readonly history = new History();
  notify: (message: string) => void = () => {};

  private listeners: ((kind: ChangeKind) => void)[] = [];
  private gestureSnapshot: string | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private playHandle = 0;

  constructor(doc?: Doc) {
    this.doc = doc ?? createDoc();
    this.layerId = this.doc.layers[this.doc.layers.length - 1].id;
  }

  get layer(): Layer {
    return this.doc.layers.find((l) => l.id === this.layerId) ?? this.doc.layers[0];
  }

  on(fn: (kind: ChangeKind) => void): void {
    this.listeners.push(fn);
  }

  emit(kind: ChangeKind): void {
    if (kind === 'doc') this.dirty = true;
    for (const fn of this.listeners) fn(kind);
    if (kind === 'doc') {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => writeAutosave(this.doc), 400);
    }
  }

  // --- Undoable edits ------------------------------------------------------

  /** Run a discrete edit as one undo step. */
  edit(fn: () => void): void {
    const before = JSON.stringify(this.doc);
    fn();
    if (JSON.stringify(this.doc) !== before) {
      this.history.push(before);
      this.emit('doc');
    }
  }

  /** Start a pointer gesture; everything until endGesture is one undo step. */
  beginGesture(): void {
    this.gestureSnapshot = JSON.stringify(this.doc);
  }

  endGesture(): void {
    const before = this.gestureSnapshot;
    this.gestureSnapshot = null;
    if (before !== null && JSON.stringify(this.doc) !== before) {
      this.history.push(before);
      this.emit('doc');
    }
  }

  undo(): void {
    const s = this.history.undo(JSON.stringify(this.doc));
    if (s) this.restore(s);
  }

  redo(): void {
    const s = this.history.redo(JSON.stringify(this.doc));
    if (s) this.restore(s);
  }

  private restore(snapshot: string): void {
    this.doc = JSON.parse(snapshot) as Doc;
    this.afterDocSwap();
  }

  /** Replace the whole document (new / open). Clears undo history. */
  load(doc: Doc): void {
    this.stop();
    this.doc = doc;
    this.history.clear();
    this.frame = 0;
    this.layerId = doc.layers[doc.layers.length - 1].id;
    this.afterDocSwap();
    this.markSaved();
  }

  markSaved(): void {
    this.dirty = false;
    this.emit('ui');
  }

  private afterDocSwap(): void {
    if (!this.doc.layers.some((l) => l.id === this.layerId)) {
      this.layerId = this.doc.layers[this.doc.layers.length - 1].id;
    }
    this.frame = clamp(this.frame, 0, this.doc.frameCount - 1);
    this.selection = null;
    this.emit('doc');
  }

  // --- Editing helpers -----------------------------------------------------

  /**
   * The keyframe that edits at the current frame should go into. Inside a
   * tween a new keyframe is created (like Animate); otherwise edits apply to
   * the keyframe whose span contains the frame. Call within edit/gesture.
   */
  editTarget(): Keyframe | null {
    const layer = this.layer;
    if (layer.locked) {
      this.notify(`“${layer.name}” is locked`);
      return null;
    }
    if (!layer.visible) {
      this.notify(`“${layer.name}” is hidden`);
      return null;
    }
    const exact = keyframeAt(layer, this.frame);
    if (exact) return exact;
    const r = resolve(layer, this.frame);
    return r.tweening ? insertKeyframe(layer, this.frame) : r.key;
  }

  /** Before transforming a keyframe for the first time, pivot on its content. */
  ensurePivot(kf: Keyframe): void {
    if (!isIdentity(kf.transform)) return;
    const b = boundsOf(kf.shapes);
    kf.transform.px = b ? b.x + b.w / 2 : this.doc.width / 2;
    kf.transform.py = b ? b.y + b.h / 2 : this.doc.height / 2;
  }

  // --- Navigation & playback -----------------------------------------------

  setFrame(f: number): void {
    const next = clamp(Math.round(f), 0, this.doc.frameCount - 1);
    if (next === this.frame) return;
    this.frame = next;
    this.emit('frame');
  }

  setLayer(id: string): void {
    if (id === this.layerId) return;
    this.layerId = id;
    this.selection = null;
    this.emit('ui');
  }

  setTool(tool: ToolId): void {
    this.tool = tool;
    if (tool !== 'select') this.selection = null;
    this.emit('ui');
  }

  togglePlay(): void {
    if (this.playing) this.stop();
    else this.play();
  }

  play(): void {
    if (this.playing) return;
    if (this.frame >= this.doc.frameCount - 1) this.frame = 0;
    this.playing = true;
    this.selection = null;
    let last = performance.now();
    let acc = 0;
    const step = (now: number) => {
      if (!this.playing) return;
      acc += now - last;
      last = now;
      const dur = 1000 / this.doc.fps;
      let moved = false;
      while (acc >= dur) {
        acc -= dur;
        let next = this.frame + 1;
        if (next >= this.doc.frameCount) {
          if (!this.loop) {
            this.stop();
            return;
          }
          next = 0;
        }
        this.frame = next;
        moved = true;
      }
      if (moved) this.emit('frame');
      this.playHandle = requestAnimationFrame(step);
    };
    this.playHandle = requestAnimationFrame(step);
    this.emit('ui');
  }

  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.playHandle);
    this.emit('ui');
  }
}
