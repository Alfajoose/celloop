import {
  elementMatrix,
  layerLocked,
  layerMatrix,
  layerVisible,
  resolveLayer,
  setMatrix,
  setPivot,
  symbolFrame,
  instanceElapsed,
  type Resolved,
} from './evaluate';
import { apply, invert, mul, translate, unionRects, type Mat, type Point, type Rect } from './geometry';
import { History } from './history';
import {
  clamp,
  clone,
  createDoc,
  createLayer,
  createTimeline,
  defaultFx,
  etf,
  findItem,
  findSymbol,
  insertKeyframe,
  isShape,
  keyframeAt,
  keyframeIndexAt,
  reId,
  symbolDependsOn,
  uid,
  uniqueName,
  walkElements,
  type Doc,
  type Element,
  type Fill,
  type InstanceEl,
  type Keyframe,
  type Layer,
  type LibraryItem,
  type ShapeEl,
  type StrokeStyle,
  type SymbolItem,
  type SymbolType,
  type TextEl,
  type Timeline,
  type WarpPin,
} from './model';
import { applyWarp, bindWarp } from './warp';
import { elementBounds, textMetrics } from './render';
import { shapeOutline } from './shapes';
import { writeRecovery } from './storage';

export type ToolId =
  | 'select'
  | 'subselect'
  | 'lasso'
  | 'transform'
  | 'pen'
  | 'pencil'
  | 'line'
  | 'brush'
  | 'rect'
  | 'oval'
  | 'star'
  | 'bucket'
  | 'ink'
  | 'eyedropper'
  | 'gradient'
  | 'rotate3d'
  | 'translate3d'
  | 'eraser'
  | 'text'
  | 'bone'
  | 'warp'
  | 'hand'
  | 'zoom'
  | 'rotateview'
  | 'camera';

/** 'doc' = content changed, 'frame' = playhead moved, 'ui' = editor state, 'output' = log. */
export type ChangeKind = 'doc' | 'frame' | 'ui' | 'output';

export interface EditLevel {
  kind: 'scene' | 'symbol';
  id: string;
  frame: number;
  layerId: string;
  /** For edit-in-place: symbol space -> parent level space. Null = edit symbol on its own. */
  inPlace: Mat | null;
}

export interface SelItem {
  layerId: string;
  id: string;
}

export class Session {
  readonly id = uid('doc');
  readonly history = new History();
  path: string | null = null;
  dirty = false;
  levels: EditLevel[];
  selection: SelItem[] = [];
  /** Ruler guides in stage space. */
  guides = { x: [] as number[], y: [] as number[] };
  /** Selected frame range in the timeline (layers by id, inclusive frames). */
  frameSel: { layers: string[]; start: number; end: number } | null = null;

  constructor(public doc: Doc) {
    const scene = doc.scenes[0];
    this.levels = [{ kind: 'scene', id: scene.id, frame: 0, layerId: topLayer(scene.timeline).id, inPlace: null }];
  }
}

function topLayer(tl: Timeline): Layer {
  for (let i = tl.layers.length - 1; i >= 0; i--) if (tl.layers[i].type === 'normal') return tl.layers[i];
  return tl.layers[tl.layers.length - 1];
}

export interface ToolOptions {
  strokeColor: string;
  fillColor: Fill;
  fillOn: boolean;
  strokeWidth: number;
  dash: StrokeStyle;
  cap: 'round' | 'butt' | 'square';
  join: 'round' | 'miter' | 'bevel';
  miter: number;
  brushType: 'classic' | 'fluid' | 'paint';
  brushSize: number;
  smoothing: number;
  pressure: boolean;
  objectDrawing: boolean;
  eraserMode: 'normal' | 'fills' | 'lines' | 'selectedFills' | 'inside' | 'faucet' | 'objects';
  brushMode: 'normal' | 'fills' | 'behind' | 'selection' | 'inside';
  pencilMode: 'straighten' | 'smooth' | 'ink';
  lassoMode: 'freehand' | 'polygon' | 'wand';
  /** Magic Wand: how different a colour may be and still be picked (0..200). */
  wandThreshold: number;
  /** Asset Warp: mesh cells across a bitmap, and how finely shapes are divided (2..20). */
  warpDensity: number;
  /** Asset Warp: adding, removing or changing a pin does the same in the asset's other keyframes. */
  warpPropagate: boolean;
  eraserSize: number;
  rectRadius: number;
  ovalStart: number;
  ovalEnd: number;
  ovalInner: number;
  starSides: number;
  starStyle: 'star' | 'polygon';
  starDepth: number;
  gap: 'none' | 'small' | 'medium' | 'large';
  font: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  textColor: string;
  tracking: number;
}

interface Clipboard {
  docId: string;
  elements: Element[];
  library: LibraryItem[];
}

let clipboard: Clipboard | null = null;

/** Editor state: open documents, the edit level, tools and playback. Views subscribe with `on`. */
export class App {
  sessions: Session[] = [];
  active = 0;
  tool: ToolId = 'brush';
  opts: ToolOptions = {
    strokeColor: '#1f1d2b',
    fillColor: '#ff7a59',
    fillOn: true,
    strokeWidth: 3,
    dash: 'solid',
    cap: 'round',
    join: 'round',
    miter: 3,
    brushType: 'fluid',
    brushSize: 8,
    smoothing: 50,
    pressure: true,
    objectDrawing: false,
    eraserMode: 'normal',
    brushMode: 'normal',
    pencilMode: 'ink',
    lassoMode: 'freehand',
    wandThreshold: 20,
    warpDensity: 6,
    warpPropagate: true,
    eraserSize: 16,
    rectRadius: 0,
    ovalStart: 0,
    ovalEnd: 360,
    ovalInner: 0,
    starSides: 5,
    starStyle: 'star',
    starDepth: 0.5,
    gap: 'small',
    font: 'Arial',
    fontSize: 32,
    bold: false,
    italic: false,
    align: 'left',
    textColor: '#1f1d2b',
    tracking: 0,
  };
  /** Stage zoom: a factor, or 'fit'. */
  zoom: number | 'fit' = 'fit';
  viewRotation = 0;
  onion = false;
  /** Edit Multiple Frames: keyframes inside the onion-skin range show at full strength and move with the selection. */
  editMultiple = false;
  /** Asset Warp: the joint the next pin hangs from, and the one Properties edits. */
  warpPin: { layerId: string; id: string; i: number } | null = null;
  onionBefore = 2;
  onionAfter = 2;
  loop = true;
  playing = false;
  showGrid = false;
  showRulers = false;
  snap = false;
  snapToGuides = true;
  snapToObjects = true;
  /** Snap to Pixels: drawing and moving land on whole stage pixels. */
  snapPixels = false;
  showGuides = true;
  gridSize = 20;
  /** Show the stage through the camera layer. */
  cameraView = false;
  muted = false;
  /** Timeline frame cell width in pixels. */
  frameWidth = 14;
  output: string[] = [];

  notify: (message: string) => void = () => {};
  private listeners: ((kind: ChangeKind) => void)[] = [];
  private gesture: { snapshot: string; label: string } | null = null;
  private editDepth = 0;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private playHandle = 0;
  /** Called by audio to start/stop sound with playback. */
  playbackHooks: { start: (frame: number) => void; stop: () => void; scrub: (frame: number) => void } = {
    start: () => {},
    stop: () => {},
    scrub: () => {},
  };

  constructor(docs: Doc[]) {
    for (const d of docs.length ? docs : [createDoc()]) this.sessions.push(new Session(d));
  }

  // --- Accessors ---------------------------------------------------------------

  get s(): Session {
    return this.sessions[this.active];
  }

  get doc(): Doc {
    return this.s.doc;
  }

  get level(): EditLevel {
    return this.s.levels[this.s.levels.length - 1];
  }

  get scene() {
    const sceneLevel = this.s.levels[0];
    return this.doc.scenes.find((sc) => sc.id === sceneLevel.id) ?? this.doc.scenes[0];
  }

  /** The symbol being edited, if any. */
  get symbol(): SymbolItem | undefined {
    return this.level.kind === 'symbol' ? findSymbol(this.doc, this.level.id) : undefined;
  }

  get timeline(): Timeline {
    return this.symbol?.timeline ?? this.scene.timeline;
  }

  get frame(): number {
    return this.level.frame;
  }

  set frame(f: number) {
    this.level.frame = f;
  }

  get layerId(): string {
    return this.level.layerId;
  }

  set layerId(id: string) {
    this.level.layerId = id;
  }

  get layer(): Layer {
    const tl = this.timeline;
    return tl.layers.find((l) => l.id === this.layerId) ?? topLayer(tl);
  }

  get selection(): SelItem[] {
    return this.s.selection;
  }

  set selection(sel: SelItem[]) {
    this.s.selection = sel;
  }

  get history(): History {
    return this.s.history;
  }

  get dirty(): boolean {
    return this.s.dirty;
  }

  resolved(layer: Layer = this.layer): Resolved {
    return resolveLayer(layer, this.frame, this.timeline);
  }

  /** Current timeline space -> scene (stage) space. */
  levelMatrix(): Mat {
    let m: Mat = [1, 0, 0, 1, 0, 0];
    for (const lv of this.s.levels.slice(1)) {
      // In place: nested inside the parent. On its own: registration point at stage centre.
      m = lv.inPlace ? mul(m, lv.inPlace) : translate(this.doc.width / 2, this.doc.height / 2);
    }
    return m;
  }

  /** Layer space -> stage space for a layer of the current timeline. */
  layerToStage(layer: Layer): Mat {
    return mul(this.levelMatrix(), layerMatrix(this.timeline, layer, this.frame));
  }

  findLayer(id: string): Layer | undefined {
    return this.timeline.layers.find((l) => l.id === id);
  }

  /** Selected elements as they appear now, with their layer. */
  selectedElements(): { layer: Layer; el: Element }[] {
    const out: { layer: Layer; el: Element }[] = [];
    for (const item of this.selection) {
      const layer = this.findLayer(item.layerId);
      if (!layer) continue;
      const el = this.resolved(layer).elements.find((e) => e.id === item.id);
      if (el) out.push({ layer, el });
    }
    return out;
  }

  isSelected(id: string): boolean {
    return this.selection.some((s) => s.id === id);
  }

  // --- Events -----------------------------------------------------------------------

  on(fn: (kind: ChangeKind) => void): void {
    this.listeners.push(fn);
  }

  emit(kind: ChangeKind): void {
    if (kind === 'doc') this.s.dirty = true;
    for (const fn of this.listeners) fn(kind);
    if (kind === 'doc') {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => writeRecovery(this.sessions.map((s) => ({ doc: s.doc, path: s.path, dirty: s.dirty }))), 800);
    }
  }

  log(message: string): void {
    this.output.push(message);
    if (this.output.length > 500) this.output.shift();
    this.emit('output');
  }

  // --- Undoable edits -------------------------------------------------------------

  /** Run a discrete edit as one undo step. */
  edit(label: string, fn: () => void): void {
    if (this.gesture || this.editDepth > 0) {
      fn();
      return;
    }
    const before = JSON.stringify(this.doc);
    this.editDepth++;
    try {
      fn();
    } finally {
      this.editDepth--;
    }
    if (JSON.stringify(this.doc) !== before) {
      this.history.push(before, label);
      this.pruneSelection();
      this.emit('doc');
    }
  }

  /** Change the selected Asset Warp joint, in this keyframe and (with pin propagation) the asset's other keyframes. */
  editWarpPin(label: string, op: (pins: WarpPin[], i: number) => WarpPin[], at = this.warpPin): void {
    if (!at) return;
    const layer = this.findLayer(at.layerId);
    if (!layer) return;
    this.edit(label, () => {
      const here = this.editTarget(layer, true);
      const kfs = this.opts.warpPropagate ? layer.keyframes : here ? [here] : [];
      for (const kf of kfs)
        for (const el of kf.elements) {
          if (el.id !== at.id || !el.pins || at.i >= el.pins.length) continue;
          bindWarp(el);
          const pins = op(el.pins, at.i);
          if (pins.length) el.pins = pins;
          else delete el.pins;
          applyWarp(el);
        }
    });
    this.emit('ui');
  }

  beginGesture(label: string): void {
    this.gesture = { snapshot: JSON.stringify(this.doc), label };
  }

  endGesture(): void {
    const g = this.gesture;
    this.gesture = null;
    if (g && JSON.stringify(this.doc) !== g.snapshot) {
      this.history.push(g.snapshot, g.label);
      this.emit('doc');
    }
  }

  cancelGesture(): void {
    const g = this.gesture;
    this.gesture = null;
    if (g) this.restore(g.snapshot);
  }

  undo(): void {
    const s = this.history.undo(JSON.stringify(this.doc));
    if (s) this.restore(s);
  }

  redo(): void {
    const s = this.history.redo(JSON.stringify(this.doc));
    if (s) this.restore(s);
  }

  /** Jump to a point in history: n = number of done steps to keep. */
  historyTo(n: number): void {
    while (this.history.done.length > n && this.history.canUndo) this.undo();
    while (this.history.done.length < n && this.history.canRedo) this.redo();
  }

  private restore(snapshot: string): void {
    this.s.doc = JSON.parse(snapshot) as Doc;
    this.validateLevels();
    this.pruneSelection();
    this.emit('doc');
  }

  private validateLevels(): void {
    const s = this.s;
    const keep: EditLevel[] = [];
    for (const lv of s.levels) {
      if (lv.kind === 'scene' && !this.doc.scenes.some((sc) => sc.id === lv.id)) break;
      if (lv.kind === 'symbol' && !findSymbol(this.doc, lv.id)) break;
      keep.push(lv);
    }
    if (keep.length === 0) {
      const sc = this.doc.scenes[0];
      keep.push({ kind: 'scene', id: sc.id, frame: 0, layerId: topLayer(sc.timeline).id, inPlace: null });
    }
    s.levels = keep;
    const tl = this.timeline;
    if (!tl.layers.some((l) => l.id === this.layerId)) this.layerId = topLayer(tl).id;
    this.frame = clamp(this.frame, 0, tl.frameCount - 1);
  }

  private pruneSelection(): void {
    this.selection = this.selection.filter((it) => {
      const layer = this.findLayer(it.layerId);
      return layer && this.resolved(layer).elements.some((e) => e.id === it.id);
    });
  }

  // --- Documents ------------------------------------------------------------------

  openDocument(doc: Doc, path: string | null = null): void {
    this.stop();
    this.warpPin = null;
    const s = new Session(doc);
    s.path = path;
    // Replace a pristine untitled tab instead of piling up empties.
    const cur = this.s;
    if (cur && !cur.dirty && !cur.path && cur.history.done.length === 0 && this.sessions.length === 1 && cur.doc.name === 'Untitled') {
      this.sessions[this.active] = s;
    } else {
      this.sessions.push(s);
      this.active = this.sessions.length - 1;
    }
    this.emit('ui');
    this.emit('frame');
    this.onOpen(doc);
  }

  /** Called after a document opens (the editor checks its fonts). */
  onOpen: (doc: Doc) => void = () => {};

  switchTo(index: number): void {
    if (index === this.active || !this.sessions[index]) return;
    this.stop();
    this.active = index;
    this.emit('ui');
    this.emit('frame');
  }

  closeDocument(index: number): void {
    this.stop();
    this.sessions.splice(index, 1);
    if (this.sessions.length === 0) this.sessions.push(new Session(createDoc()));
    this.active = clamp(this.active >= index ? this.active - 1 : this.active, 0, this.sessions.length - 1);
    this.emit('ui');
    this.emit('frame');
  }

  markSaved(path?: string | null): void {
    if (path !== undefined) this.s.path = path;
    this.s.dirty = false;
    this.emit('ui');
  }

  // --- Edit levels (scenes & symbols) ---------------------------------------------

  switchScene(id: string): void {
    const sc = this.doc.scenes.find((x) => x.id === id);
    if (!sc) return;
    this.stop();
    this.s.levels = [{ kind: 'scene', id, frame: 0, layerId: topLayer(sc.timeline).id, inPlace: null }];
    this.selection = [];
    this.emit('ui');
    this.emit('frame');
  }

  /** Edit a symbol: in place (inside its instance) or on its own. */
  enterSymbol(symbolId: string, inPlace: Mat | null, frame = 0): void {
    const sym = findSymbol(this.doc, symbolId);
    if (!sym) return;
    this.stop();
    this.s.levels.push({ kind: 'symbol', id: symbolId, frame: clamp(frame, 0, sym.timeline.frameCount - 1), layerId: topLayer(sym.timeline).id, inPlace });
    this.selection = [];
    this.emit('ui');
    this.emit('frame');
  }

  /** Return to an edit level (0 = scene). */
  exitTo(index: number): void {
    if (index >= this.s.levels.length - 1) return;
    this.s.levels = this.s.levels.slice(0, index + 1);
    this.selection = [];
    this.emit('ui');
    this.emit('frame');
  }

  /** Breadcrumbs for the edit bar: Scene 1 > Presenter > Head > Mouth. */
  crumbs(): string[] {
    return this.s.levels.map((lv) =>
      lv.kind === 'scene' ? (this.doc.scenes.find((s) => s.id === lv.id)?.name ?? 'Scene') : (findSymbol(this.doc, lv.id)?.name ?? 'Symbol'),
    );
  }

  /** Edit the instance under the selection in place (double-click). */
  editInstanceInPlace(layer: Layer, inst: InstanceEl): void {
    const sym = findSymbol(this.doc, inst.symbolId);
    if (!sym) return;
    const m = mul(layerMatrix(this.timeline, layer, this.frame), elementMatrix(inst.tf));
    const frame = symbolFrame(inst, sym, instanceElapsed(layer, this.frame, inst.id));
    this.enterSymbol(inst.symbolId, m, frame);
  }

  // --- Editing helpers ---------------------------------------------------------------

  /**
   * The keyframe edits at the current frame go into (for a layer). Inside a
   * tween a new keyframe is created; otherwise edits apply to the keyframe
   * whose exposure contains the frame. Call within edit/gesture.
   */
  editTarget(layer: Layer = this.layer, quiet = false): Keyframe | null {
    const tl = this.timeline;
    if (layerLocked(tl, layer)) {
      if (!quiet) this.notify(`“${layer.name}” is locked`);
      return null;
    }
    if (!layerVisible(tl, layer)) {
      if (!quiet) this.notify(`“${layer.name}” is hidden`);
      return null;
    }
    if (layer.type === 'folder' || layer.type === 'audio') {
      if (!quiet) this.notify(`Can't draw on a ${layer.type} layer`);
      return null;
    }
    const exact = keyframeAt(layer, this.frame);
    if (exact) return exact;
    const r = this.resolved(layer);
    return r.tweening ? insertKeyframe(layer, this.frame, false, r, tl) : r.key;
  }

  /** Editable copy of a selected element (inside edit/gesture). */
  editableElement(item: SelItem): Element | undefined {
    const layer = this.findLayer(item.layerId);
    if (!layer) return undefined;
    return this.editTarget(layer, true)?.elements.find((e) => e.id === item.id);
  }

  /** Apply a change to every selected element (one undo step). */
  editSelection(label: string, fn: (el: Element, layer: Layer) => void): void {
    this.edit(label, () => {
      for (const item of this.selection) {
        const layer = this.findLayer(item.layerId);
        const el = this.editableElement(item);
        if (layer && el) fn(el, layer);
      }
    });
  }

  /**
   * Add a newly drawn shape to a keyframe. In Merge Drawing mode a filled raw
   * shape cuts into the raw shapes beneath it on the same layer.
   */
  commitShape(kf: Keyframe, el: ShapeEl): void {
    if (!this.opts.objectDrawing) {
      const filled = !!el.style.fill && el.kind !== 'line' && el.kind !== 'path';
      const top = shapeOutline(el).pts.map((p) => (el.tf ? apply(elementMatrix(el.tf), p.x, p.y) : p));
      if (filled && top.length > 2) {
        for (const below of kf.elements) {
          if (!isShape(below) || below.object) continue;
          const inv = below.tf ? invert(elementMatrix(below.tf)) : null;
          const local = top.map((p) => (inv ? apply(inv, p.x, p.y) : p));
          const bb = elementBounds(below, this.doc);
          const nb = elementBounds(el, this.doc);
          if (!bb || !nb || bb.x > nb.x + nb.w || nb.x > bb.x + bb.w || bb.y > nb.y + nb.h || nb.y > bb.y + bb.h) continue;
          below.cuts = [...(below.cuts ?? []), { pts: local.flatMap((p) => [p.x, p.y]) }];
        }
      }
    } else el.object = true;
    kf.elements.push(el);
  }

  // --- Selection operations -------------------------------------------------------

  selectAll(): void {
    const sel: SelItem[] = [];
    for (const layer of this.timeline.layers) {
      if (layerLocked(this.timeline, layer) || !layerVisible(this.timeline, layer)) continue;
      for (const e of this.resolved(layer).elements) if (e.kind !== 'erase') sel.push({ layerId: layer.id, id: e.id });
    }
    this.selection = sel;
    this.emit('ui');
  }

  deselect(): void {
    if (!this.selection.length) return;
    this.selection = [];
    this.emit('ui');
  }

  deleteSelection(): void {
    if (!this.selection.length) return;
    const sel = this.selection;
    this.edit('Delete', () => {
      for (const item of sel) {
        const layer = this.findLayer(item.layerId);
        const kf = layer && this.editTarget(layer, true);
        if (kf) kf.elements = kf.elements.filter((e) => e.id !== item.id);
      }
    });
    this.selection = [];
    this.emit('ui');
  }

  /** Bounds of the selection in current-timeline space. */
  selectionBounds(): Rect | null {
    return unionRects(
      this.selectedElements().map(({ layer, el }) => {
        const b = elementBounds(el, this.doc, el.kind === 'instance' ? instanceElapsed(layer, this.frame, el.id) : 0);
        if (!b) return null;
        const m = layerMatrix(this.timeline, layer, this.frame);
        const pts = [apply(m, b.x, b.y), apply(m, b.x + b.w, b.y + b.h), apply(m, b.x + b.w, b.y), apply(m, b.x, b.y + b.h)];
        return unionRects(pts.map((p) => ({ x: p.x, y: p.y, w: 0, h: 0 })));
      }),
    );
  }

  copy(cut = false): void {
    const items = this.selectedElements();
    if (!items.length) return;
    const elements = items.map(({ el }) => clone(el));
    const symIds = new Set<string>();
    const collect = (els: Element[]) => {
      for (const e of walkElements(els)) {
        if (e.kind === 'instance' && !symIds.has(e.symbolId)) {
          symIds.add(e.symbolId);
          const s = findSymbol(this.doc, e.symbolId);
          if (s) for (const l of s.timeline.layers) for (const k of l.keyframes) collect(k.elements);
        }
        if (e.kind === 'bitmap') symIds.add(e.assetId);
      }
    };
    collect(elements);
    for (const l of this.timeline.layers) for (const k of l.keyframes) if (k.sound) symIds.add(k.sound.assetId);
    clipboard = { docId: this.s.id, elements, library: this.doc.library.filter((i) => symIds.has(i.id)).map((i) => clone(i)) };
    if (cut) {
      this.deleteSelection();
      this.notify('Cut');
    }
  }

  get canPaste(): boolean {
    return !!clipboard;
  }

  paste(inPlace: boolean): void {
    const cb = clipboard;
    if (!cb) return;
    const layer = this.layer;
    const ids: string[] = [];
    this.edit(inPlace ? 'Paste in Place' : 'Paste', () => {
      const kf = this.editTarget(layer);
      if (!kf) return;
      if (cb.docId !== this.s.id) {
        for (const item of cb.library) if (!this.doc.library.some((i) => i.id === item.id)) this.doc.library.push(clone(item));
      }
      const els = cb.elements.map((e) => reId(e));
      if (!inPlace) {
        // Paste in the centre of the stage.
        const b = unionRects(els.map((e) => elementBounds(e, this.doc)));
        const target = this.level.kind === 'scene' ? { x: this.doc.width / 2, y: this.doc.height / 2 } : { x: 0, y: 0 };
        if (b) for (const e of els) this.moveElement(e, target.x - (b.x + b.w / 2), target.y - (b.y + b.h / 2));
      }
      for (const e of els) {
        kf.elements.push(e);
        ids.push(e.id);
      }
    });
    this.selection = ids.map((id) => ({ layerId: layer.id, id }));
    this.emit('ui');
  }

  duplicate(): void {
    this.copy();
    const cb = clipboard;
    if (!cb) return;
    this.paste(true);
    this.editSelection('Duplicate', (el) => this.moveElement(el, 10, 10));
  }

  /**
   * Edit Multiple Frames: the elements in the other keyframes of the onion
   * range that follow the selection — the same element (same id), or every
   * element of a layer whose current keyframe is wholly selected.
   * Call inside an edit or gesture.
   */
  multiFrameTargets(): { layer: Layer; el: Element }[] {
    if (!this.editMultiple) return [];
    const out: { layer: Layer; el: Element }[] = [];
    const lo = this.frame - this.onionBefore;
    const hi = this.frame + this.onionAfter;
    const byLayer = new Map<string, Set<string>>();
    for (const s of this.selection) {
      const set = byLayer.get(s.layerId) ?? new Set<string>();
      set.add(s.id);
      byLayer.set(s.layerId, set);
    }
    for (const [lid, ids] of byLayer) {
      const layer = this.findLayer(lid);
      if (!layer || layerLocked(this.timeline, layer)) continue;
      const cur = layer.keyframes[keyframeIndexAt(layer, this.frame)];
      const all = !!cur && cur.elements.length > 0 && cur.elements.every((e) => e.kind === 'erase' || ids.has(e.id));
      for (const k of layer.keyframes) {
        if (k === cur || k.frame < lo || k.frame > hi) continue;
        for (const e of k.elements) if (e.kind !== 'erase' && (all || ids.has(e.id))) out.push({ layer, el: e });
      }
    }
    return out;
  }

  moveElement(el: Element, dx: number, dy: number): void {
    el.tf ??= etf();
    el.tf.x += dx;
    el.tf.y += dy;
  }

  // --- Arrange, group, transform --------------------------------------------------

  arrange(mode: 'front' | 'forward' | 'backward' | 'back'): void {
    this.edit('Arrange', () => {
      for (const layer of this.timeline.layers) {
        const ids = new Set(this.selection.filter((s) => s.layerId === layer.id).map((s) => s.id));
        if (!ids.size) continue;
        const kf = this.editTarget(layer, true);
        if (!kf) continue;
        const sel = kf.elements.filter((e) => ids.has(e.id));
        const rest = kf.elements.filter((e) => !ids.has(e.id));
        if (mode === 'front') kf.elements = [...rest, ...sel];
        else if (mode === 'back') kf.elements = [...sel, ...rest];
        else {
          const els = kf.elements;
          const order = mode === 'forward' ? [...els.keys()].reverse() : [...els.keys()];
          for (const i of order) {
            const j = mode === 'forward' ? i + 1 : i - 1;
            if (j < 0 || j >= els.length || !ids.has(els[i].id) || ids.has(els[j].id)) continue;
            [els[i], els[j]] = [els[j], els[i]];
          }
        }
      }
    });
  }

  /** Apply a matrix (in each element's parent space) around the selection centre. */
  transformSelection(label: string, m: Mat): void {
    const b = this.selectionBounds();
    if (!b) return;
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const around = mul(mul(translate(cx, cy), m), translate(-cx, -cy));
    this.editSelection(label, (el, layer) => {
      const lm = layerMatrix(this.timeline, layer, this.frame);
      const local = mul(mul(invert(lm), around), lm);
      this.applyMatrix(el, local);
    });
  }

  /** Pre-multiply an element's transform by m (keeps its pivot). */
  applyMatrix(el: Element, m: Mat): void {
    const tf = (el.tf ??= etf());
    if (tf.px === 0 && tf.py === 0) {
      const b = elementBounds({ ...el, tf: undefined } as Element, this.doc);
      if (b) setPivot(tf, b.x + b.w / 2, b.y + b.h / 2);
    }
    setMatrix(tf, mul(m, elementMatrix(tf)));
  }

  group(): void {
    const items = this.selectedElements();
    if (items.length < 1) return;
    const layer = items[0].layer;
    if (items.some((i) => i.layer !== layer)) return this.notify('Group works on one layer at a time');
    const id = uid('g');
    this.edit('Group', () => {
      const kf = this.editTarget(layer);
      if (!kf) return;
      const ids = new Set(items.map((i) => i.el.id));
      const children = kf.elements.filter((e) => ids.has(e.id));
      const at = kf.elements.findIndex((e) => ids.has(e.id));
      kf.elements = kf.elements.filter((e) => !ids.has(e.id));
      kf.elements.splice(at, 0, { id, kind: 'group', children, object: true });
    });
    this.selection = [{ layerId: layer.id, id }];
    this.emit('ui');
  }

  ungroup(): void {
    this.breakApart(true);
  }

  /**
   * Modify › Combine Objects. `combine` gets the selected filled shapes bottom to
   * top and returns their replacements (see boolean.ts).
   */
  combineObjects(label: string, combine: (shapes: ShapeEl[], newId: () => string) => ShapeEl[] | null, usable: (el: Element) => boolean): void {
    const items = this.selectedElements();
    const layer = items[0]?.layer;
    if (!layer) return;
    if (items.some((i) => i.layer !== layer)) return this.notify(`${label} works on shapes on one layer`);
    const kf0 = keyframeAt(layer, this.frame);
    const ordered = (kf0?.elements ?? []).filter((e) => items.some((i) => i.el.id === e.id));
    if (ordered.length < 2 || !ordered.every(usable)) return this.notify(`${label} needs two or more filled shapes (not lines, text, symbols or groups)`);
    let result: ShapeEl[] | null = null;
    this.edit(label, () => {
      const kf = this.editTarget(layer);
      if (!kf) return;
      const ids = new Set(ordered.map((e) => e.id));
      const shapes = kf.elements.filter((e) => ids.has(e.id)) as ShapeEl[];
      result = combine(shapes, () => uid('e'));
      if (!result) return;
      const at = kf.elements.findIndex((e) => ids.has(e.id));
      kf.elements = kf.elements.filter((e) => !ids.has(e.id));
      kf.elements.splice(at, 0, ...result);
    });
    const res = result as ShapeEl[] | null;
    if (!res) return;
    if (!res.length) this.notify(`${label}: nothing is left`);
    this.selection = res.map((e) => ({ layerId: layer.id, id: e.id }));
    this.emit('ui');
  }

  /** Replace each selected shape with the shapes `fn` returns (null leaves it alone). Returns how many changed. */
  reshapeSelection(label: string, fn: (el: ShapeEl, newId: () => string) => ShapeEl[] | null): number {
    const items = this.selectedElements().filter((i) => isShape(i.el));
    if (!items.length) {
      this.notify(`${label} works on shapes (break symbols, groups and text apart first)`);
      return 0;
    }
    const sel: SelItem[] = [];
    let changed = 0;
    this.edit(label, () => {
      for (const { layer, el } of items) {
        const kf = this.editTarget(layer, true);
        const idx = kf ? kf.elements.findIndex((e) => e.id === el.id) : -1;
        if (!kf || idx < 0) continue;
        const cur = kf.elements[idx];
        const out = isShape(cur) ? fn(cur, () => uid('e')) : null;
        if (!out) {
          sel.push({ layerId: layer.id, id: el.id });
          continue;
        }
        changed++;
        kf.elements.splice(idx, 1, ...out);
        for (const e of out) sel.push({ layerId: layer.id, id: e.id });
      }
    });
    this.selection = sel;
    this.emit('ui');
    return changed;
  }

  /** The shape tween the playhead is in on the active layer: its start and end keyframes. */
  shapeTweenAt(): { a: Keyframe; b: Keyframe } | null {
    const l = this.layer;
    const i = keyframeIndexAt(l, this.frame);
    const a = l.keyframes[i];
    const b = l.keyframes[i + 1];
    if (a?.tween?.type === 'shape' && b) return { a, b };
    // On the end keyframe: the tween that ends here.
    const p = l.keyframes[i - 1];
    if (a?.frame === this.frame && p?.tween?.type === 'shape') return { a: p, b: a };
    return null;
  }

  /** Modify › Shape › Add Shape Hint (Ctrl+Shift+H): a new hint in the middle of the start and end shapes. */
  addShapeHint(): void {
    const tw = this.shapeTweenAt();
    if (!tw) {
      this.notify('Shape hints need a shape tween: put the playhead on its first keyframe');
      return;
    }
    if ((tw.a.hints?.length ?? 0) >= 26) return;
    const centre = (k: Keyframe) => {
      const b = unionRects(k.elements.filter(isShape).map((e) => elementBounds(e, this.doc)));
      return b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : { x: 0, y: 0 };
    };
    this.edit('Add Shape Hint', () => {
      const n = Math.min(tw.a.hints?.length ?? 0, tw.b.hints?.length ?? 0);
      for (const k of [tw.a, tw.b]) {
        const c = centre(k);
        k.hints = (k.hints ?? []).slice(0, n);
        k.hints.push({ x: c.x + n * 4, y: c.y + n * 4 });
      }
    });
    this.frame = tw.a.frame;
    if (this.tool !== 'select') this.setTool('select');
    this.emit('frame');
    this.emit('ui');
  }

  /** Modify › Shape › Remove All Hints. */
  removeShapeHints(): void {
    const tw = this.shapeTweenAt();
    if (!tw || (!tw.a.hints && !tw.b.hints)) return;
    this.edit('Remove All Hints', () => {
      delete tw.a.hints;
      delete tw.b.hints;
    });
  }

  /** Break apart instances/groups/text into their parts (Ctrl+B); groups only when `groupsOnly`. */
  breakApart(groupsOnly = false): void {
    const items = this.selectedElements();
    if (!items.length) return;
    const newSel: SelItem[] = [];
    this.edit(groupsOnly ? 'Ungroup' : 'Break Apart', () => {
      for (const { layer, el } of items) {
        const kf = this.editTarget(layer, true);
        if (!kf) continue;
        const idx = kf.elements.findIndex((e) => e.id === el.id);
        if (idx < 0) continue;
        const cur = kf.elements[idx];
        let parts: Element[] | null = null;
        const outer = elementMatrix(cur.tf);
        const place = (e: Element, m: Mat) => {
          const c = clone(e);
          c.id = uid('e');
          c.tf = etf();
          setMatrix(c.tf, mul(m, elementMatrix(e.tf)));
          return c;
        };
        if (cur.kind === 'group') parts = cur.children.map((c) => place(c, outer));
        else if (groupsOnly) continue;
        else if (cur.kind === 'instance') {
          const sym = findSymbol(this.doc, cur.symbolId);
          if (!sym) continue;
          const f = symbolFrame(cur, sym, instanceElapsed(layer, this.frame, cur.id));
          parts = [];
          for (const l of sym.timeline.layers) {
            if (l.type !== 'normal' && l.type !== 'mask') continue;
            const r = resolveLayer(l, f, sym.timeline);
            const lm = mul(outer, layerMatrix(sym.timeline, l, f));
            for (const e of r.elements) if (e.kind !== 'erase') parts.push(place(e, lm));
          }
        } else if (cur.kind === 'text' && cur.text.length > 1) parts = this.splitText(cur);
        else if (cur.kind === 'bitmap' && !cur.mesh) {
          // A bitmap becomes a shape filled with the picture (Magic Wand and the Gradient Transform tool work on it).
          const item = findItem(this.doc, cur.assetId);
          if (!item || item.kind !== 'bitmap') continue;
          const shape: Element = {
            id: uid('e'),
            kind: 'rect',
            x: 0,
            y: 0,
            w: cur.w,
            h: cur.h,
            radius: 0,
            style: { stroke: '', strokeWidth: 0, fill: { type: 'bitmap', assetId: item.id, m: [cur.w / Math.max(1, item.width), 0, 0, cur.h / Math.max(1, item.height), 0, 0] } },
          };
          if (cur.tf) shape.tf = clone(cur.tf);
          parts = [shape];
        }
        if (!parts) continue;
        kf.elements.splice(idx, 1, ...parts);
        newSel.push(...parts.map((p) => ({ layerId: layer.id, id: p.id })));
      }
    });
    if (newSel.length) {
      this.selection = newSel;
      this.emit('ui');
    }
  }

  private splitText(t: TextEl): TextEl[] {
    const out: TextEl[] = [];
    const lines = t.text.split('\n');
    const full = textMetrics(t);
    lines.forEach((line, li) => {
      let x = full.x;
      for (const ch of line) {
        const piece: TextEl = { ...clone(t), id: uid('e'), text: ch, align: 'left' };
        const w = textMetrics({ ...piece, x: 0, y: 0 }).w;
        piece.x = x;
        piece.y = t.y + li * t.size * t.lineHeight;
        x += w;
        if (ch.trim()) out.push(piece);
      }
    });
    return out;
  }

  // --- Symbols --------------------------------------------------------------------

  /** Convert the selection on the active layer into a symbol instance (F8). */
  convertToSymbol(name: string, type: SymbolType, registration: 'center' | 'topleft'): SymbolItem | null {
    const items = this.selectedElements();
    if (!items.length) {
      this.notify('Select some artwork first');
      return null;
    }
    const layer = items[0].layer;
    if (items.some((i) => i.layer !== layer)) {
      this.notify('Select artwork on one layer to convert it');
      return null;
    }
    const b = unionRects(items.map(({ el }) => elementBounds(el, this.doc)));
    if (!b) return null;
    const reg: Point = registration === 'center' ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : { x: b.x, y: b.y };
    const sym: SymbolItem = {
      id: uid('sym'),
      kind: 'symbol',
      name: uniqueName(this.doc, name || 'Symbol'),
      type,
      folder: '',
      timeline: createTimeline(type === 'button' ? 4 : 1),
    };
    const instId = uid('i');
    this.edit('Convert to Symbol', () => {
      const kf = this.editTarget(layer);
      if (!kf) return;
      const ids = new Set(items.map((i) => i.el.id));
      const at = kf.elements.findIndex((e) => ids.has(e.id));
      const moved = kf.elements.filter((e) => ids.has(e.id));
      kf.elements = kf.elements.filter((e) => !ids.has(e.id));
      for (const e of moved) this.moveElement(e, -reg.x, -reg.y);
      sym.timeline.layers[0].keyframes[0].elements = moved;
      if (type === 'button') {
        // Up, Over, Down, Hit all start with the same art.
        const l = sym.timeline.layers[0];
        for (const f of [1, 2, 3]) insertKeyframe(l, f, false, null, sym.timeline);
        l.keyframes[0].label = 'Up';
        l.keyframes[1].label = 'Over';
        l.keyframes[2].label = 'Down';
        l.keyframes[3].label = 'Hit';
      }
      this.doc.library.push(sym);
      const tf = etf(reg.x, reg.y);
      // Transformation point at the centre of the artwork.
      tf.px = b.x + b.w / 2 - reg.x;
      tf.py = b.y + b.h / 2 - reg.y;
      tf.x = reg.x;
      tf.y = reg.y;
      const inst: InstanceEl = { id: instId, kind: 'instance', symbolId: sym.id, loop: 'loop', firstFrame: 0, fx: defaultFx(), tf };
      kf.elements.splice(Math.max(0, at), 0, inst);
    });
    this.selection = [{ layerId: layer.id, id: instId }];
    this.emit('ui');
    return sym;
  }

  /** Create an empty symbol and start editing it (Ctrl+F8). */
  newSymbol(name: string, type: SymbolType): void {
    const sym: SymbolItem = {
      id: uid('sym'),
      kind: 'symbol',
      name: uniqueName(this.doc, name || 'Symbol'),
      type,
      folder: '',
      timeline: createTimeline(type === 'button' ? 4 : 1),
    };
    this.edit('New Symbol', () => this.doc.library.push(sym));
    this.enterSymbol(sym.id, null);
  }

  /** Place a library symbol/bitmap on the stage at a point (current timeline space). */
  placeItem(itemId: string, at: Point): void {
    const item = this.doc.library.find((i) => i.id === itemId);
    if (!item || item.kind === 'sound') return;
    if (item.kind === 'symbol' && this.symbol && symbolDependsOn(this.doc, item.id, this.symbol.id)) {
      this.notify("A symbol can't contain itself");
      return;
    }
    const layer = this.layer;
    const id = uid('i');
    this.edit(`Place ${item.name}`, () => {
      const kf = this.editTarget(layer);
      if (!kf) return;
      const inv = invert(layerMatrix(this.timeline, layer, this.frame));
      const p = apply(inv, at.x, at.y);
      if (item.kind === 'symbol') {
        const b = elementBounds({ id: 'tmp', kind: 'instance', symbolId: item.id, loop: 'loop', firstFrame: 0, fx: defaultFx() }, this.doc);
        const tf = etf(p.x, p.y);
        if (b) {
          tf.px = b.x + b.w / 2;
          tf.py = b.y + b.h / 2;
        }
        kf.elements.push({ id, kind: 'instance', symbolId: item.id, loop: 'loop', firstFrame: 0, fx: defaultFx(), tf });
      } else {
        const tf = etf(p.x - item.width / 2, p.y - item.height / 2);
        tf.px = item.width / 2;
        tf.py = item.height / 2;
        kf.elements.push({ id, kind: 'bitmap', assetId: item.id, w: item.width, h: item.height, tf, object: true });
      }
    });
    this.selection = [{ layerId: layer.id, id }];
    this.emit('ui');
  }

  // --- Layers -----------------------------------------------------------------

  addLayer(type: Layer['type'] = 'normal', name?: string): Layer {
    const tl = this.timeline;
    const count = tl.layers.filter((l) => l.type === type).length + 1;
    const defaults: Record<Layer['type'], string> = {
      normal: `Layer_${tl.layers.length + 1}`,
      folder: `Folder ${count}`,
      mask: `Mask ${count}`,
      guide: `Guide ${count}`,
      audio: `Audio ${count}`,
      camera: 'Camera',
    };
    const layer = createLayer(name ?? defaults[type], type);
    this.edit(`New ${type === 'normal' ? 'Layer' : type[0].toUpperCase() + type.slice(1)}`, () => {
      if (type === 'camera') {
        tl.layers.push(layer);
        return;
      }
      const cur = this.layer;
      const idx = tl.layers.indexOf(cur);
      layer.folderId = cur.type === 'folder' ? cur.id : cur.folderId;
      tl.layers.splice(idx + 1, 0, layer);
    });
    this.layerId = layer.id;
    this.emit('ui');
    return layer;
  }

  // --- Navigation & playback -----------------------------------------------------

  setFrame(f: number): void {
    const next = clamp(Math.round(f), 0, this.timeline.frameCount - 1);
    if (next === this.frame) return;
    this.frame = next;
    this.pruneSelection();
    if (!this.playing) this.playbackHooks.scrub(next);
    this.emit('frame');
  }

  setLayer(id: string): void {
    if (id === this.layerId) return;
    this.layerId = id;
    this.emit('ui');
  }

  setTool(tool: ToolId): void {
    if (tool !== this.tool) this.warpPin = null;
    this.tool = tool;
    this.emit('ui');
  }

  togglePlay(): void {
    if (this.playing) this.stop();
    else this.play();
  }

  play(): void {
    if (this.playing) return;
    if (this.frame >= this.timeline.frameCount - 1) this.frame = 0;
    this.playing = true;
    const startFrame = this.frame;
    const t0 = performance.now();
    this.playbackHooks.start(startFrame);
    const step = (now: number) => {
      if (!this.playing) return;
      const len = this.timeline.frameCount;
      const elapsed = Math.floor(((now - t0) / 1000) * this.doc.fps);
      let next = startFrame + elapsed;
      if (next >= len) {
        if (!this.loop) {
          this.frame = len - 1;
          this.stop();
          this.emit('frame');
          return;
        }
        // Restart in sync with the sound.
        this.stop();
        this.frame = 0;
        this.play();
        return;
      }
      next = clamp(next, 0, len - 1);
      if (next !== this.frame) {
        this.frame = next;
        this.emit('frame');
      }
      this.playHandle = requestAnimationFrame(step);
    };
    this.playHandle = requestAnimationFrame(step);
    this.emit('ui');
  }

  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.playHandle);
    this.playbackHooks.stop();
    this.emit('ui');
  }
}
