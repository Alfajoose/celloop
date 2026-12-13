// CelLoop editor: builds the workspace (menus, tools, stage, timeline, docked
// panels), registers every command with its shortcut, and connects saving,
// exporting, Test Movie and the desktop shell.

import { gpuFailed, gpuWanted, setGpuWanted } from './gpuPref';
import './style.css';
import { PropertiesPanel } from './react/PropertiesPanel';
import { EffectsPanel } from './react/EffectsPanel';
import { reactPanel } from './react/host';
import { HistoryPanel, OutputPanel, ScenePanel } from './react/SmallPanels';
import { initTheme, setTheme, theme } from './theme';
import { App, type ToolId } from './app';
import { ASSETS } from './assets';
import { EditorAudio } from './audio';
import type { Container, QualityLevel } from './encode';
import { Commands, displayShortcut, type Command } from './commands';
import { confirmDialog, prompt, showForm } from './dialogs';
import { Dock } from './dock';
import { exportGIF, framePixels, movieFrames, exportPNG, exportPNGSequence, exportSVG, exportSpriteSheet, exportVideo, publishHTML, videoFormats, type Progress } from './export';
import * as F from './frames';
import { rotate, scale } from './geometry';
import { icon } from './icons';
import { autoLipSync } from './lipsync';
import { MenuBar, showContextMenu, type Menu, type MenuEntry, type MenuItem } from './menubar';
import { missingFonts } from './fonts';
import { createDoc, createLayer, fillColor, findSymbol, normalizeDoc, retimeDoc, uid, type Doc, type ShapeEl, type SymbolType } from './model';
import { alignPanel, colorPanel, infoPanel, swatchesPanel, TOOL_TITLES, transformPanel, type Services } from './panels';
import { actionsPanel, assetsPanel, framePickerPanel, importFiles, motionEditorPanel, pickFiles } from './panels2';
import { LibraryPanel } from './react/LibraryPanel';
import { sampleDoc } from './sample';
import { language, LANGUAGES, onLanguage, setLanguage, t } from './i18n';
import { progressOverlay, shortcutEditor, testMovie, toast } from './shell';
import { isTyping, Stage } from './stage';
import { clearRecovery, desktop, download, packDoc, safeName, saveBytes, type UpdateStatus, writeRecovery, openProject, openProjectFolder, readRecovery, saveProject, saveUncompressed, unpackDoc } from './storage';
import { TimelinePanel } from './timeline';
import { readZip, writeZip } from './zip';
import { cameraLayer } from './tools';

initTheme();

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const app = new App([sampleDoc()]);
app.notify = toast;
app.onOpen = (doc) => {
  const missing = missingFonts(doc);
  if (!missing.length) return;
  const msg = `${t('Missing fonts')}: ${missing.join(', ')}. ${t('Text in these fonts is shown with a fallback font until you install them or pick another font in Properties.')}`;
  app.log(msg);
  toast(msg);
};
const audio = new EditorAudio(app);
const commands = new Commands();
const stage = new Stage(app, $<HTMLCanvasElement>('stage'), $('stage-wrap'));
const dock = new Dock($('dock'));
const svc: Services & { playSound(id: string): void } = {
  run: (id) => commands.run(id),
  showPanel: (id) => dock.show(id),
  playSound: (id) => audio.preview(id),
};
const timeline = new TimelinePanel(app, $('timeline'), commands);
void timeline;

for (const p of [
  reactPanel('properties', 'Properties', 'menu', PropertiesPanel, { app, stage, svc }),
  reactPanel('library', 'Library', 'symbol', LibraryPanel, { app, svc }),
  assetsPanel(app),
  colorPanel(app),
  swatchesPanel(app),
  alignPanel(app),
  transformPanel(app),
  reactPanel('effects', 'Effects', 'effects', EffectsPanel, { app }),
  infoPanel(app, stage),
  framePickerPanel(app, svc),
  motionEditorPanel(app),
  actionsPanel(app),
  reactPanel('output', 'Output', 'script', OutputPanel, { app }),
  reactPanel('history', 'History', 'undo', HistoryPanel, { app }),
  reactPanel('scene', 'Scene', 'scene', ScenePanel, { app }),
])
  dock.add(p);
dock.start();

// ---------------------------------------------------------------------------
// File operations

async function guard(label: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return void toast(`${label} cancelled`);
    const msg = err instanceof Error ? err.message : String(err);
    app.log(`${label} failed: ${msg}`);
    toast(`${label} failed: ${msg}`);
  }
}

/** HTML5 Canvas through CreateJS: a folder with index.html, project.js, libs/ and media. */
async function publishCreateJS(): Promise<void> {
  const { createJSFiles } = await import('./createjs');
  const { files, report } = createJSFiles(app.doc);
  const folder = safeName(app.doc.name);
  const entries = files.map((f) => ({ path: `${folder}/${f.path}`, data: f.data }));
  let where: string;
  if (desktop) {
    const dir = await desktop.pickFolder('Publish HTML5 Canvas (CreateJS) into folder');
    if (!dir) return;
    await desktop.writeFiles(dir, entries);
    where = `${dir}${dir.includes('\\') ? '\\' : '/'}${folder}`;
  } else {
    const zip = await writeZip(entries);
    download(new Blob([zip as BlobPart], { type: 'application/zip' }), `${folder}-html5-createjs.zip`);
    where = `${folder}-html5-createjs.zip`;
  }
  app.log(`Published HTML5 Canvas (CreateJS) to ${where}`);
  const text = report.length
    ? `Some features were reproduced differently:\n\n${report.map((l) => `• ${l}`).join('\n')}`
    : 'Every feature in this document maps directly onto CreateJS.';
  await showForm(
    'Published with CreateJS',
    [{ key: 'report', label: 'Compatibility report', type: 'textarea', value: text }],
    'Close',
    `Saved to ${where}. Open index.html to play it. The same report is in compatibility-report.txt.`,
  );
}

async function newDocument(): Promise<void> {
  const v = await showForm('New Document', [
    { key: 'name', label: 'Name', type: 'text', value: 'Untitled' },
    { key: 'width', label: 'Width (px)', type: 'number', value: 1920, min: 16, max: 8192 },
    { key: 'height', label: 'Height (px)', type: 'number', value: 1080, min: 16, max: 8192 },
    { key: 'fps', label: 'Frame rate', type: 'number', value: 24, min: 1, max: 120 },
    { key: 'background', label: 'Stage colour', type: 'color', value: '#ffffff' },
  ], 'Create');
  if (!v) return;
  const doc = createDoc(String(v.name) || 'Untitled');
  doc.width = Number(v.width);
  doc.height = Number(v.height);
  doc.fps = Number(v.fps);
  doc.background = String(v.background);
  app.openDocument(doc);
  stage.fit();
}

async function save(saveAs: boolean): Promise<boolean> {
  let ok = false;
  await guard('Save', async () => {
    const path = await saveProject(app.doc, app.s.path, saveAs);
    if (path === null) return;
    app.markSaved(path || app.s.path);
    toast(path ? `Saved ${path}` : 'Saved (downloaded)');
    ok = true;
  });
  return ok;
}

async function open(folder = false): Promise<void> {
  await guard('Open', async () => {
    const res = folder ? await openProjectFolder() : await openProject();
    if (!res) return;
    app.openDocument(res.doc, res.path);
    app.markSaved(res.path);
    stage.fit();
  });
}

/** Open an Animate document: an FLA file, or an XFL folder. */
async function openAnimate(folder: boolean): Promise<void> {
  await guard('Open Animate Document', async () => {
    let files: Map<string, Uint8Array>;
    let name = 'Imported';
    if (folder) {
      if (desktop) {
        const r = await desktop.openProjectFolder('xfl');
        if (!r) return;
        files = new Map(r.files.map((f) => [f.path, f.data]));
        name = r.path.split(/[\\/]/).filter(Boolean).pop() ?? name;
      } else {
        const picked = await pickFolderFiles();
        if (!picked.length) return;
        files = new Map(await Promise.all(picked.map(async (f) => [f.webkitRelativePath || f.name, new Uint8Array(await f.arrayBuffer())] as [string, Uint8Array])));
        name = (picked[0].webkitRelativePath || '').split('/')[0] || name;
      }
    } else {
      const [f] = await pickFiles('.fla', false);
      if (!f) return;
      files = await readZip(new Uint8Array(await f.arrayBuffer()));
      name = f.name;
    }
    const { xflToDoc } = await import('./xfl');
    const res = await xflToDoc(files, name);
    const { computePeaks, getSound } = await import('./media');
    for (const it of res.doc.library)
      if (it.kind === 'sound')
        try {
          const buf = await getSound(it);
          it.duration = Math.round(buf.duration * 1000) / 1000;
          it.peaks = computePeaks(buf);
        } catch {
          res.notes.push(`sound “${it.name}” could not be decoded`);
        }
    app.openDocument(normalizeDoc(res.doc));
    stage.fit();
    const n = res.doc.library.filter((i) => i.kind === 'symbol').length;
    toast(`Opened ${name}: ${res.doc.scenes.length} scene(s), ${n} symbol(s), ${res.doc.library.length - n} bitmap(s) and sound(s)${res.notes.length ? `. Not carried over: ${res.notes.join('; ')}` : ''}`);
  });
}

/** Browser fallback: choose a folder and get every file in it. */
function pickFolderFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.setAttribute('webkitdirectory', '');
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}

async function closeTab(index: number): Promise<void> {
  const s = app.sessions[index];
  if (s?.dirty) {
    app.switchTo(index);
    if (!(await confirmDialog('Close Document', `“${s.doc.name}” has unsaved changes. Close without saving?`, 'Close without saving'))) return;
  }
  app.closeDocument(index);
}

async function docSettings(): Promise<void> {
  const d = app.doc;
  const v = await showForm('Document Settings', [
    { key: 'name', label: 'Name', type: 'text', value: d.name },
    { key: 'width', label: 'Width (px)', type: 'number', value: d.width, min: 16, max: 8192 },
    { key: 'height', label: 'Height (px)', type: 'number', value: d.height, min: 16, max: 8192 },
    { key: 'fps', label: 'Frame rate', type: 'number', value: d.fps, min: 1, max: 120 },
    { key: 'background', label: 'Stage colour', type: 'color', value: d.background },
    { key: 'scaleContent', label: 'Scale content with stage', type: 'checkbox', value: false },
    { key: 'scaleSpans', label: 'Scale spans (keep the length in seconds when the frame rate changes)', type: 'checkbox', value: false },
  ]);
  if (!v) return;
  app.edit('Document Settings', () => {
    const w = Number(v.width);
    const hh = Number(v.height);
    if (v.scaleContent && (w !== d.width || hh !== d.height)) {
      const k = Math.min(w / d.width, hh / d.height);
      for (const sc of d.scenes)
        for (const l of sc.timeline.layers) {
          if (l.type === 'camera') continue;
          for (const kf of l.keyframes) for (const el of kf.elements) app.applyMatrix(el, [k, 0, 0, k, 0, 0]);
        }
    }
    d.name = String(v.name) || d.name;
    d.width = w;
    d.height = hh;
    if (v.scaleSpans) retimeDoc(d, Number(v.fps));
    else d.fps = Number(v.fps);
    d.background = String(v.background);
  });
  stage.fit();
}

const sceneOptions = (): [string, string][] => [['all', 'All scenes'], ...app.doc.scenes.map((s, i): [string, string] => [String(i), s.name])];
const sceneArg = (v: string | number | boolean) => (v === 'all' ? undefined : Number(v));

async function withProgress(title: string, fn: (p: Progress, signal: AbortSignal) => Promise<boolean>, cancellable = false): Promise<void> {
  const ov = progressOverlay(title, cancellable);
  await guard(title, async () => {
    if (await fn((p, l) => ov.update(p, l), ov.signal)) toast(`${title} done`);
  });
  ov.close();
}

async function exportImage(): Promise<void> {
  const v = await showForm('Export Image', [
    { key: 'scale', label: 'Scale', type: 'number', value: 1, min: 0.1, max: 8, step: 0.1 },
    { key: 'transparent', label: 'Transparent background', type: 'checkbox', value: false },
  ], 'Export', `Exports frame ${app.frame + 1} of ${app.scene.name} as PNG.`);
  if (v) await guard('Export Image', () => exportPNG(app.doc, app.scene.timeline, app.level.kind === 'scene' ? app.frame : app.s.levels[0].frame, { scale: Number(v.scale), transparent: !!v.transparent }));
}

async function exportSequence(): Promise<void> {
  const v = await showForm('Export PNG Sequence', [
    { key: 'scene', label: 'Scenes', type: 'select', value: 'all', options: sceneOptions() },
    { key: 'scale', label: 'Scale', type: 'number', value: 1, min: 0.1, max: 8, step: 0.1 },
    { key: 'transparent', label: 'Transparent background', type: 'checkbox', value: true },
  ], 'Export', 'One numbered PNG per frame, packed in a zip.');
  if (v) await withProgress('Export PNG Sequence', (p) => exportPNGSequence(app.doc, { scene: sceneArg(v.scene), scale: Number(v.scale), transparent: !!v.transparent }, p));
}

async function exportSvg(): Promise<void> {
  const v = await showForm('Export SVG', [
    { key: 'what', label: 'Frames', type: 'select', value: 'frame', options: [['frame', `Current frame (${app.frame + 1})`], ['all', 'Every frame (zip)']] },
    { key: 'scene', label: 'Scenes', type: 'select', value: 'all', options: sceneOptions() },
    { key: 'transparent', label: 'Transparent background', type: 'checkbox', value: false },
  ], 'Export', 'Vector shapes, gradients, text, bitmaps, masks and effects as SVG (scenes apply to every-frame export).');
  if (!v) return;
  const frame = v.what === 'frame' ? { tl: app.scene.timeline, frame: app.level.kind === 'scene' ? app.frame : app.s.levels[0].frame } : undefined;
  await withProgress('Export SVG', (p) => exportSVG(app.doc, { frame, scene: sceneArg(v.scene), transparent: !!v.transparent }, p));
}

async function exportAnimatedGif(): Promise<void> {
  const v = await showForm('Export Animated GIF', [
    { key: 'scene', label: 'Scenes', type: 'select', value: 'all', options: sceneOptions() },
    { key: 'scale', label: 'Scale', type: 'number', value: 0.5, min: 0.1, max: 4, step: 0.1 },
    { key: 'transparent', label: 'Transparent background', type: 'checkbox', value: false },
    { key: 'loop', label: 'Loop forever', type: 'checkbox', value: true },
  ], 'Export');
  if (v) await withProgress('Export GIF', (p) => exportGIF(app.doc, { scene: sceneArg(v.scene), scale: Number(v.scale), transparent: !!v.transparent, loop: !!v.loop }, p));
}

const CODEC_NAMES: Record<string, string> = { avc: 'H.264', hevc: 'H.265', vp9: 'VP9', vp8: 'VP8', av1: 'AV1', aac: 'AAC', opus: 'Opus', vorbis: 'Vorbis', 'pcm-s16': 'PCM' };
const VIDEO_PREFS = 'celloop.videoExport.v1';

async function exportMovie(): Promise<void> {
  const doc = app.doc;
  if (typeof VideoEncoder === 'undefined') return exportMovieRealtime();
  // The encoder (and its muxer) loads only when a video is exported.
  const { encodeMovie, encoderSupport, presetSize } = await import('./encode');
  const support = await encoderSupport(doc.width - (doc.width % 2), doc.height - (doc.height % 2));
  const containers = (['mp4', 'mov', 'webm'] as Container[]).filter((c) => support[c].video);
  if (!containers.length) return exportMovieRealtime();
  const total = movieFrames(doc).length;
  let prefs: Record<string, string | number | boolean> = {};
  try {
    prefs = JSON.parse(localStorage.getItem(VIDEO_PREFS) ?? '{}');
  } catch {
    // ignore
  }
  const label = (c: Container) => `${c.toUpperCase()} (${CODEC_NAMES[support[c].video ?? ''] ?? '?'}${support[c].audio ? ` + ${CODEC_NAMES[support[c].audio ?? '']}` : ', no sound encoder'})`;
  const sizes: [string, string][] = [['doc', `Stage size (${doc.width}×${doc.height})`], ['720', '720p'], ['1080', '1080p (Full HD)'], ['1440', '1440p'], ['2160', '2160p (4K)']];
  const v = await showForm('Export Video', [
    { key: 'container', label: 'Format', type: 'select', value: containers.includes(prefs.container as Container) ? String(prefs.container) : containers[0], options: containers.map((c): [string, string] => [c, label(c)]) },
    { key: 'scene', label: 'Scenes', type: 'select', value: 'all', options: sceneOptions() },
    { key: 'size', label: 'Resolution', type: 'select', value: String(prefs.size ?? 'doc'), options: sizes },
    { key: 'fps', label: 'Frame rate', type: 'select', value: String(prefs.fps ?? 'doc'), options: [['doc', `Document (${doc.fps} fps)`], ...[12, 15, 23.976, 24, 25, 29.97, 30, 50, 60].filter((f) => f !== doc.fps).map((f): [string, string] => [String(f), `${f} fps`])] },
    { key: 'transparent', label: 'Transparent background (WebM, VP9/VP8)', type: 'checkbox', value: prefs.transparent === true },
    { key: 'quality', label: 'Quality', type: 'select', value: String(prefs.quality ?? 'high'), options: [['very-low', 'Very low (smallest file)'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['very-high', 'Very high'], ['custom', 'Custom bitrate']] },
    { key: 'mbps', label: 'Custom bitrate (Mbit/s)', type: 'number', value: Number(prefs.mbps ?? 8), min: 0.2, max: 200, step: 0.5 },
    { key: 'from', label: 'From frame', type: 'number', value: 1, min: 1, max: total },
    { key: 'to', label: 'To frame', type: 'number', value: total, min: 1, max: total },
    { key: 'audio', label: 'Include sound', type: 'checkbox', value: prefs.audio !== false },
  ], 'Export', `Every frame is encoded exactly; this is usually faster than playing the movie. ${total} frames at ${doc.fps} fps (${(total / doc.fps).toFixed(1)} s). Frame numbers count across scenes; with one scene chosen they count within it.`);
  if (!v) return;
  localStorage.setItem(VIDEO_PREFS, JSON.stringify({ container: v.container, size: v.size, fps: v.fps, transparent: v.transparent, quality: v.quality, mbps: v.mbps, audio: v.audio }));
  if (v.transparent && v.container !== 'webm') return void toast('Transparent video needs the WebM format');
  const container = v.container as Container;
  const { width, height } = presetSize(doc, v.size === 'doc' ? 'doc' : Number(v.size));
  const quality = v.quality === 'custom' ? Math.round(Number(v.mbps) * 1e6) : (v.quality as QualityLevel);
  const from = Math.min(Number(v.from), Number(v.to)) - 1;
  const to = Math.max(Number(v.from), Number(v.to)) - 1;
  const t0 = performance.now();
  await withProgress('Export Video', async (p, signal) => {
    const res = await encodeMovie(doc, { container, width, height, quality, start: from, end: to, audio: !!v.audio, scene: sceneArg(v.scene), fps: v.fps === 'doc' ? undefined : Number(v.fps), transparent: !!v.transparent }, p, signal);
    const secs = (performance.now() - t0) / 1000;
    app.log(`Video: ${res.frames} frames, ${width}×${height}, ${CODEC_NAMES[res.videoCodec]}${res.audioCodec ? ` + ${CODEC_NAMES[res.audioCodec]}` : ''}, ${(res.data.length / 1e6).toFixed(1)} MB, encoded in ${secs.toFixed(1)} s`);
    return saveBytes(res.data, `${safeName(doc.name)}.${container}`, container === 'mov' ? 'QuickTime movie' : 'Video', [container], res.mime);
  }, true);
}

const FF_PREFS = 'celloop.ffmpegExport.v1';

/** Formats made with FFmpeg (ProRes, AVI, palette GIF). It loads only when used. */
async function exportFFmpeg(): Promise<void> {
  const doc = app.doc;
  const { FF_FORMATS, ffmpegExport } = await import('./ffmpegExport');
  const total = movieFrames(doc).length;
  let prefs: Record<string, string | number | boolean> = {};
  try {
    prefs = JSON.parse(localStorage.getItem(FF_PREFS) ?? '{}');
  } catch {
    // ignore
  }
  const sizes: [string, string][] = [['doc', `Stage size (${doc.width}×${doc.height})`], ['720', '720p'], ['1080', '1080p (Full HD)'], ['2160', '2160p (4K)']];
  const v = await showForm('Export with FFmpeg', [
    { key: 'format', label: 'Format', type: 'select', value: String(prefs.format ?? 'prores4444'), options: FF_FORMATS.map((f): [string, string] => [f.id, f.label]) },
    { key: 'scene', label: 'Scenes', type: 'select', value: 'all', options: sceneOptions() },
    { key: 'size', label: 'Resolution', type: 'select', value: String(prefs.size ?? 'doc'), options: sizes },
    { key: 'transparent', label: 'Transparent background (ProRes 4444, GIF)', type: 'checkbox', value: prefs.transparent === true },
    { key: 'from', label: 'From frame', type: 'number', value: 1, min: 1, max: total },
    { key: 'to', label: 'To frame', type: 'number', value: total, min: 1, max: total },
    { key: 'audio', label: 'Include sound (uncompressed PCM)', type: 'checkbox', value: prefs.audio !== false },
  ], 'Export', `FFmpeg runs inside CelLoop, offline. It is slower than Export Video, so use it for the formats that one can't make: ProRes for video editing software (4444 keeps transparency), AVI, and GIFs with an optimised palette. ${total} frames at ${doc.fps} fps.`);
  if (!v) return;
  localStorage.setItem(FF_PREFS, JSON.stringify({ format: v.format, size: v.size, transparent: v.transparent, audio: v.audio }));
  const from = Math.min(Number(v.from), Number(v.to)) - 1;
  const to = Math.max(Number(v.from), Number(v.to)) - 1;
  const t0 = performance.now();
  await withProgress('Export with FFmpeg', async (p, signal) => {
    const res = await ffmpegExport(doc, { format: v.format as never, size: v.size === 'doc' ? 'doc' : Number(v.size), scene: sceneArg(v.scene), start: from, end: to, transparent: !!v.transparent, audio: !!v.audio }, p, signal);
    app.log(`FFmpeg: ${res.frames} frames as ${String(v.format)}, ${(res.data.length / 1e6).toFixed(1)} MB in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    return saveBytes(res.data, `${safeName(doc.name)}.${res.ext}`, res.ext.toUpperCase(), [res.ext], res.mime);
  }, true);
}

/** Fallback for systems without WebCodecs: real-time recording. */
async function exportMovieRealtime(): Promise<void> {
  const formats = videoFormats();
  if (!formats.length) return void toast('Video export is not supported on this system');
  const v = await showForm('Export Video', [
    { key: 'format', label: 'Format', type: 'select', value: formats[0].ext, options: formats.map((f): [string, string] => [f.ext, f.label]) },
    { key: 'scene', label: 'Scenes', type: 'select', value: 'all', options: sceneOptions() },
    { key: 'scale', label: 'Scale', type: 'number', value: 1, min: 0.25, max: 4, step: 0.25 },
  ], 'Export', 'This system has no frame encoder, so the movie is recorded in real time with the soundtrack mixed in.');
  if (v) await withProgress('Export Video', (p, signal) => exportVideo(app.doc, { format: String(v.format), scene: sceneArg(v.scene), scale: Number(v.scale) }, p, signal), true);
}

async function exportSheet(): Promise<void> {
  const v = await showForm('Export Sprite Sheet', [
    { key: 'scene', label: 'Scenes', type: 'select', value: 'all', options: sceneOptions() },
    { key: 'transparent', label: 'Transparent background', type: 'checkbox', value: true },
  ], 'Export', 'All frames in a grid, plus a JSON file with frame rectangles.');
  if (v) await guard('Export Sprite Sheet', () => exportSpriteSheet(app.doc, { scene: sceneArg(v.scene), transparent: !!v.transparent }));
}

/** Save a copy as an Animate FLA (zipped XFL). */
async function exportFla(): Promise<void> {
  await guard('Save as Animate FLA', async () => {
    const { docToFla } = await import('./xflExport');
    const { data, notes } = await docToFla(app.doc);
    if (await saveBytes(data, `${safeName(app.doc.name)}.fla`, 'Animate document', ['fla'], 'application/octet-stream'))
      toast(`Saved an Animate FLA${notes.length ? `. Written differently or left out: ${notes.join('; ')}` : ''}`);
  });
}

async function importToStage(toStage: boolean): Promise<void> {
  const files = await pickFiles('image/*,.svg,.psd,.ai,.pdf,audio/*,.celloop', true);
  const projects = files.filter((f) => f.name.endsWith('.celloop'));
  for (const f of projects) {
    // Import a project's library into this document.
    await guard('Import', async () => {
      const other = await unpackDoc(new Uint8Array(await f.arrayBuffer()));
      app.edit('Import Library', () => {
        for (const it of other.library) if (!app.doc.library.some((x) => x.id === it.id)) app.doc.library.push(it);
      });
      toast(`Imported ${other.library.length} library items from ${f.name}`);
    });
  }
  const media = files.filter((f) => !f.name.endsWith('.celloop'));
  if (media.length) await guard('Import', () => importFiles(app, media, toStage));
}

// ---------------------------------------------------------------------------
// Symbols

async function convertToSymbol(): Promise<void> {
  if (!app.selection.length) return void toast('Select something to convert');
  const v = await showForm('Convert to Symbol', [
    { key: 'name', label: 'Name', type: 'text', value: `Symbol ${app.doc.library.filter((i) => i.kind === 'symbol').length + 1}` },
    { key: 'type', label: 'Type', type: 'select', value: 'graphic', options: [['graphic', 'Graphic'], ['movieclip', 'Movie Clip'], ['button', 'Button']] },
    { key: 'reg', label: 'Registration', type: 'select', value: 'center', options: [['center', 'Centre'], ['topleft', 'Top left']] },
  ]);
  if (!v) return;
  const sym = app.convertToSymbol(String(v.name), v.type as SymbolType, v.reg as 'center' | 'topleft');
  if (sym) toast(`Created symbol “${sym.name}”`);
}

async function newSymbol(): Promise<void> {
  const v = await showForm('Create New Symbol', [
    { key: 'name', label: 'Name', type: 'text', value: `Symbol ${app.doc.library.filter((i) => i.kind === 'symbol').length + 1}` },
    { key: 'type', label: 'Type', type: 'select', value: 'graphic', options: [['graphic', 'Graphic'], ['movieclip', 'Movie Clip'], ['button', 'Button']] },
  ]);
  if (v) app.newSymbol(String(v.name), v.type as SymbolType);
}

function editSelectedSymbol(inPlace: boolean): void {
  const it = app.selectedElements().find((x) => x.el.kind === 'instance');
  if (!it || it.el.kind !== 'instance') {
    if (app.s.levels.length > 1) app.exitTo(0);
    return;
  }
  if (inPlace) app.editInstanceInPlace(it.layer, it.el);
  else app.enterSymbol(it.el.symbolId, null);
}

// ---------------------------------------------------------------------------
// Text

function textEdit(label: string, optsFn: () => void, fn: (el: { bold: boolean; italic: boolean; align: 'left' | 'center' | 'right'; size: number; font: string }) => void): void {
  optsFn();
  if (app.selectedElements().some((x) => x.el.kind === 'text')) app.editSelection(label, (el) => el.kind === 'text' && fn(el));
  else app.emit('ui');
}

// ---------------------------------------------------------------------------
// Saved commands (Commands menu): small scripts run against the editor.

interface SavedCommand {
  name: string;
  code: string;
}
const CMD_STORE = 'celloop.commands.v1';
const savedCommands = (): SavedCommand[] => {
  try {
    return JSON.parse(localStorage.getItem(CMD_STORE) ?? '[]') as SavedCommand[];
  } catch {
    return [];
  }
};
function runScript(name: string, code: string): void {
  try {
    app.edit(name, () => {
      new Function('app', 'doc', 'stage', 'trace', code)(app, app.doc, stage, (m: unknown) => app.log(String(m)));
    });
    app.emit('ui');
  } catch (err) {
    app.log(`Command “${name}” failed: ${err instanceof Error ? err.message : String(err)}`);
    dock.show('output');
  }
}
async function editCommand(existing?: SavedCommand): Promise<void> {
  const v = await showForm(existing ? 'Edit Command' : 'New Command', [
    { key: 'name', label: 'Name', type: 'text', value: existing?.name ?? 'My command' },
    { key: 'code', label: 'Script (app, doc, stage, trace)', type: 'textarea', value: existing?.code ?? "// Example: select everything on the current frame\napp.selectAll();\ntrace('Selected ' + app.selection.length + ' items');" },
  ], 'Save');
  if (!v) return;
  const list = savedCommands().filter((c) => c.name !== existing?.name && c.name !== v.name);
  list.push({ name: String(v.name), code: String(v.code) });
  localStorage.setItem(CMD_STORE, JSON.stringify(list));
}

// ---------------------------------------------------------------------------
// Commands

const TOOL_KEYS: [ToolId, string | undefined][] = [
  ['select', 'V'], ['subselect', 'A'], ['lasso', 'L'], ['transform', 'Q'], ['gradient', 'F'], ['rotate3d', 'Shift+W'], ['translate3d', 'G'], ['pen', 'P'], ['pencil', 'Shift+Y'], ['line', 'N'],
  ['brush', 'B'], ['rect', 'R'], ['oval', 'O'], ['star', undefined], ['bucket', 'K'], ['ink', 'S'], ['eyedropper', 'I'],
  ['eraser', 'E'], ['text', 'T'], ['bone', 'M'], ['warp', 'W'], ['hand', 'H'], ['zoom', 'Z'], ['rotateview', 'Shift+H'], ['camera', 'C'],
];

const hasSel = () => app.selection.length > 0;
const nudge = (dx: number, dy: number) => () =>
  app.edit('Nudge', () => {
    const extra = app.multiFrameTargets();
    for (const item of app.selection) {
      const el = app.editableElement(item);
      if (el) app.moveElement(el, dx, dy);
    }
    for (const t of extra) app.moveElement(t.el, dx, dy);
  });
const zoomBy = (k: number) => () => stage.zoomAt({ x: stage.wrap.clientWidth / 2, y: stage.wrap.clientHeight / 2 }, k);
const toggle = (key: 'showGrid' | 'showRulers' | 'snap' | 'snapToGuides' | 'snapToObjects' | 'snapPixels' | 'showGuides' | 'onion' | 'loop' | 'cameraView' | 'muted', label: string) => () => {
  app[key] = !app[key];
  if (key === 'muted' && app.muted) audio.stopAll();
  if (key === 'cameraView' && app.cameraView && !cameraLayer(app)) toast('Add a camera layer to see the camera view');
  toast(`${label} ${app[key] ? 'on' : 'off'}`);
  app.emit('ui');
};
const frameCmd = (fn: () => void) => () => {
  app.stop();
  fn();
};
const panelCmd = (id: string, label: string, shortcut?: string): Command => ({
  id: `window.${id}`,
  label,
  category: 'Window',
  shortcut,
  run: () => dock.toggle(id),
  checked: () => dock.isOpen(id),
});

commands.register([
  // File
  { id: 'file.new', label: 'New…', category: 'File', shortcut: 'Ctrl+N', run: () => void newDocument() },
  { id: 'file.open', label: 'Open…', category: 'File', shortcut: 'Ctrl+O', run: () => void open() },
  { id: 'file.openFolder', label: 'Open Uncompressed Folder…', category: 'File', run: () => void open(true), enabled: () => !!desktop },
  { id: 'file.openFla', label: 'Open Animate File (FLA)…', category: 'File', run: () => void openAnimate(false) },
  { id: 'file.openXfl', label: 'Open Animate Folder (XFL)…', category: 'File', run: () => void openAnimate(true) },
  { id: 'file.close', label: 'Close', category: 'File', shortcut: 'Ctrl+W', run: () => void closeTab(app.active) },
  { id: 'file.save', label: 'Save', category: 'File', shortcut: 'Ctrl+S', run: () => void save(false), global: true },
  { id: 'file.saveAs', label: 'Save As…', category: 'File', shortcut: 'Ctrl+Shift+S', run: () => void save(true) },
  { id: 'file.saveFolder', label: 'Save as Uncompressed Folder…', category: 'File', run: () => void guard('Save', async () => (await saveUncompressed(app.doc)) !== null && toast('Saved uncompressed')) },
  { id: 'file.revert', label: 'Revert', category: 'File', enabled: () => app.dirty && app.history.done.length > 0, run: () => app.historyTo(0) },
  { id: 'file.importStage', label: 'Import to Stage…', category: 'File', shortcut: 'Ctrl+R', run: () => void importToStage(true) },
  { id: 'file.importLibrary', label: 'Import to Library…', category: 'File', run: () => void importToStage(false) },
  { id: 'file.exportImage', label: 'Export Image (PNG)…', category: 'File', run: () => void exportImage() },
  { id: 'file.exportSequence', label: 'Export PNG Sequence…', category: 'File', run: () => void exportSequence() },
  { id: 'file.exportSvg', label: 'Export SVG…', category: 'File', run: () => void exportSvg() },
  { id: 'file.exportGif', label: 'Export Animated GIF…', category: 'File', run: () => void exportAnimatedGif() },
  { id: 'file.exportVideo', label: 'Export Video (with sound)…', category: 'File', shortcut: 'Ctrl+Alt+Shift+S', run: () => void exportMovie() },
  { id: 'file.exportFFmpeg', label: 'Export with FFmpeg (ProRes, AVI, GIF)…', category: 'File', run: () => void exportFFmpeg() },
  { id: 'file.exportSheet', label: 'Export Sprite Sheet…', category: 'File', run: () => void exportSheet() },
  { id: 'file.exportFla', label: 'Save as Animate FLA…', category: 'File', run: () => void exportFla() },
  { id: 'file.publish', label: 'Publish HTML5 Canvas (CelLoop player)…', category: 'File', shortcut: 'Shift+F12', run: () => void guard('Publish', async () => (await publishHTML(app.doc)) && toast('Published HTML5 Canvas page')) },
  { id: 'file.publishCreateJS', label: 'Publish HTML5 Canvas (CreateJS)…', category: 'File', shortcut: 'Ctrl+Shift+F12', run: () => void guard('Publish', publishCreateJS) },
  { id: 'file.settings', label: 'Document Settings…', category: 'File', shortcut: 'Ctrl+J', run: () => void docSettings() },
  { id: 'file.quit', label: 'Exit', category: 'File', shortcut: 'Ctrl+Q', run: () => (desktop?.quitAll ? desktop.quitAll() : void requestQuit()), enabled: () => !!desktop },
  { id: 'file.closeWindow', label: 'Close Window', category: 'File', shortcut: 'Ctrl+Shift+W', run: () => void requestQuit(), enabled: () => !!desktop },
  { id: 'window.new', label: 'New Window', category: 'Window', shortcut: 'Ctrl+Alt+N', run: () => void desktop?.newWindow?.(), enabled: () => !!desktop?.newWindow },
  { id: 'window.moveDoc', label: 'Move Document to New Window', category: 'Window', run: () => void moveToNewWindow(), enabled: () => !!desktop?.newWindow },
  { id: 'help.updates', label: 'Check for Updates…', category: 'Help', run: () => void checkForUpdates() },

  // Edit
  { id: 'edit.undo', label: 'Undo', category: 'Edit', shortcut: 'Ctrl+Z', run: () => app.undo(), enabled: () => app.history.done.length > 0 },
  { id: 'edit.redo', label: 'Redo', category: 'Edit', shortcut: 'Ctrl+Y', run: () => app.redo(), enabled: () => app.history.undone.length > 0 },
  { id: 'edit.redoAlt', label: 'Redo (alternate)', category: 'Edit', shortcut: 'Ctrl+Shift+Z', run: () => app.redo(), enabled: () => app.history.undone.length > 0 },
  { id: 'edit.cut', label: 'Cut', category: 'Edit', shortcut: 'Ctrl+X', run: () => app.copy(true), enabled: hasSel },
  { id: 'edit.copy', label: 'Copy', category: 'Edit', shortcut: 'Ctrl+C', run: () => app.copy(), enabled: hasSel },
  { id: 'edit.paste', label: 'Paste in Center', category: 'Edit', shortcut: 'Ctrl+V', run: () => app.paste(false), enabled: () => app.canPaste },
  { id: 'edit.pasteInPlace', label: 'Paste in Place', category: 'Edit', shortcut: 'Ctrl+Shift+V', run: () => app.paste(true), enabled: () => app.canPaste },
  { id: 'edit.clear', label: 'Clear', category: 'Edit', shortcut: 'Delete', run: () => app.deleteSelection(), enabled: hasSel },
  { id: 'edit.clearAlt', label: 'Clear (Backspace)', category: 'Edit', shortcut: 'Backspace', run: () => app.deleteSelection(), enabled: hasSel },
  { id: 'edit.duplicate', label: 'Duplicate', category: 'Edit', shortcut: 'Ctrl+D', run: () => app.duplicate(), enabled: hasSel },
  { id: 'edit.selectAll', label: 'Select All', category: 'Edit', shortcut: 'Ctrl+A', run: () => app.selectAll() },
  { id: 'edit.deselect', label: 'Deselect All', category: 'Edit', shortcut: 'Ctrl+Shift+A', run: () => app.deselect() },
  { id: 'edit.escape', label: 'Deselect / Exit Symbol', category: 'Edit', shortcut: 'Escape', run: () => (app.selection.length ? app.deselect() : app.s.levels.length > 1 && app.exitTo(app.s.levels.length - 2)) },
  { id: 'edit.editSymbol', label: 'Edit Symbols', category: 'Edit', shortcut: 'Ctrl+E', run: () => editSelectedSymbol(false) },
  { id: 'edit.editInPlace', label: 'Edit in Place', category: 'Edit', run: () => editSelectedSymbol(true), enabled: () => app.selectedElements().some((x) => x.el.kind === 'instance') },
  { id: 'edit.editAll', label: 'Edit All (back to scene)', category: 'Edit', run: () => app.exitTo(0), enabled: () => app.s.levels.length > 1 },
  { id: 'edit.shortcuts', label: 'Keyboard Shortcuts…', category: 'Edit', shortcut: 'Ctrl+Alt+Shift+K', run: () => shortcutEditor(commands) },
  { id: 'edit.nudgeLeft', label: 'Nudge Left', category: 'Edit', shortcut: 'ArrowLeft', run: nudge(-1, 0), enabled: hasSel },
  { id: 'edit.nudgeRight', label: 'Nudge Right', category: 'Edit', shortcut: 'ArrowRight', run: nudge(1, 0), enabled: hasSel },
  { id: 'edit.nudgeUp', label: 'Nudge Up', category: 'Edit', shortcut: 'ArrowUp', run: nudge(0, -1), enabled: hasSel },
  { id: 'edit.nudgeDown', label: 'Nudge Down', category: 'Edit', shortcut: 'ArrowDown', run: nudge(0, 1), enabled: hasSel },
  { id: 'edit.nudgeLeft10', label: 'Nudge Left ×10', category: 'Edit', shortcut: 'Shift+ArrowLeft', run: nudge(-10, 0), enabled: hasSel },
  { id: 'edit.nudgeRight10', label: 'Nudge Right ×10', category: 'Edit', shortcut: 'Shift+ArrowRight', run: nudge(10, 0), enabled: hasSel },
  { id: 'edit.nudgeUp10', label: 'Nudge Up ×10', category: 'Edit', shortcut: 'Shift+ArrowUp', run: nudge(0, -10), enabled: hasSel },
  { id: 'edit.nudgeDown10', label: 'Nudge Down ×10', category: 'Edit', shortcut: 'Shift+ArrowDown', run: nudge(0, 10), enabled: hasSel },

  // View
  { id: 'view.themeDark', label: 'Dark', category: 'View', run: () => (setTheme('dark'), app.emit('ui')), checked: () => theme() === 'dark' },
  { id: 'view.themeLight', label: 'Light', category: 'View', run: () => (setTheme('light'), app.emit('ui')), checked: () => theme() === 'light' },
  { id: 'view.gpu', label: 'GPU Rendering for Playback (PixiJS)', category: 'View', run: () => (setGpuWanted(!gpuWanted()), toast(gpuWanted() ? (gpuFailed() ? 'GPU rendering is not available on this system (no WebGL); Canvas 2D is used' : 'Playback and Test Movie draw with the GPU (PixiJS)') : 'Playback and Test Movie draw with Canvas 2D'), app.emit('ui')), checked: () => gpuWanted() },
  { id: 'view.zoomIn', label: 'Zoom In', category: 'View', shortcut: 'Ctrl+=', run: zoomBy(1.25) },
  { id: 'view.zoomOut', label: 'Zoom Out', category: 'View', shortcut: 'Ctrl+-', run: zoomBy(0.8) },
  { id: 'view.zoom100', label: 'Magnification 100%', category: 'View', shortcut: 'Ctrl+1', run: () => stage.setZoom(1) },
  { id: 'view.fit', label: 'Fit in Window', category: 'View', shortcut: 'Ctrl+2', run: () => stage.fit() },
  { id: 'view.center', label: 'Center Stage', category: 'View', shortcut: 'Ctrl+0', run: () => stage.centerStage() },
  { id: 'view.resetRotation', label: 'Reset View Rotation', category: 'View', run: () => stage.rotateView(-app.viewRotation), enabled: () => app.viewRotation !== 0 },
  { id: 'view.rulers', label: 'Rulers', category: 'View', shortcut: 'Ctrl+Alt+Shift+R', run: toggle('showRulers', 'Rulers'), checked: () => app.showRulers },
  { id: 'view.grid', label: 'Show Grid', category: 'View', shortcut: "Ctrl+'", run: toggle('showGrid', 'Grid'), checked: () => app.showGrid },
  { id: 'view.gridSettings', label: 'Edit Grid…', category: 'View', run: () => void gridSettings() },
  { id: 'view.guides', label: 'Show Guides', category: 'View', shortcut: 'Ctrl+;', run: toggle('showGuides', 'Guides'), checked: () => app.showGuides },
  { id: 'view.clearGuides', label: 'Clear Guides', category: 'View', run: () => ((app.s.guides = { x: [], y: [] }), app.emit('ui')) },
  { id: 'view.snapGrid', label: 'Snap to Grid', category: 'View', shortcut: "Ctrl+Shift+'", run: toggle('snap', 'Snap to grid'), checked: () => app.snap },
  { id: 'view.snapGuides', label: 'Snap to Guides', category: 'View', shortcut: 'Ctrl+Shift+;', run: toggle('snapToGuides', 'Snap to guides'), checked: () => app.snapToGuides },
  { id: 'view.snapObjects', label: 'Snap to Objects', category: 'View', shortcut: 'Ctrl+Shift+/', run: toggle('snapToObjects', 'Snap to objects'), checked: () => app.snapToObjects },
  { id: 'view.snapPixels', label: 'Snap to Pixels', category: 'View', run: toggle('snapPixels', 'Snap to pixels'), checked: () => app.snapPixels },
  { id: 'view.editMultiple', label: 'Edit Multiple Frames', category: 'View', run: () => ((app.editMultiple = !app.editMultiple), app.emit('frame'), app.emit('ui')), checked: () => app.editMultiple },
  { id: 'view.onion', label: 'Onion Skin', category: 'View', shortcut: 'Alt+Shift+O', run: toggle('onion', 'Onion skin'), checked: () => app.onion },
  { id: 'view.onionSettings', label: 'Onion Skin Settings…', category: 'View', run: () => void onionSettings() },
  { id: 'view.camera', label: 'Camera View', category: 'View', run: toggle('cameraView', 'Camera view'), checked: () => app.cameraView },

  // Insert
  { id: 'insert.newSymbol', label: 'New Symbol…', category: 'Insert', shortcut: 'Ctrl+F8', run: () => void newSymbol() },
  { id: 'insert.scene', label: 'Scene', category: 'Insert', run: () => addScene() },
  { id: 'timeline.newLayer', label: 'Layer', category: 'Insert', run: () => app.addLayer('normal') },
  { id: 'timeline.newFolder', label: 'Layer Folder', category: 'Insert', run: () => app.addLayer('folder') },
  { id: 'timeline.newCamera', label: 'Camera', category: 'Insert', run: () => (cameraLayer(app) ? toast('This timeline already has a camera') : (app.addLayer('camera', 'Camera'), (app.cameraView = true), app.emit('ui'))) },
  { id: 'timeline.newAudio', label: 'Audio Layer', category: 'Insert', run: () => app.addLayer('audio') },
  { id: 'insert.motionTween', label: 'Create Motion Tween', category: 'Insert', run: frameCmd(() => F.createTween(app, 'motion')) },
  { id: 'insert.shapeTween', label: 'Create Shape Tween', category: 'Insert', run: frameCmd(() => F.createTween(app, 'shape')) },
  { id: 'insert.classicTween', label: 'Create Classic Tween', category: 'Insert', run: frameCmd(() => F.createTween(app, 'classic')) },
  { id: 'insert.removeTween', label: 'Remove Tween', category: 'Insert', run: frameCmd(() => F.removeTween(app)) },
  { id: 'insert.frame', label: 'Frame', category: 'Insert', shortcut: 'F5', run: frameCmd(() => F.insertFrames(app)) },
  { id: 'insert.keyframe', label: 'Keyframe', category: 'Insert', shortcut: 'F6', run: frameCmd(() => F.insertKeyframes(app, false)) },
  { id: 'insert.blankKeyframe', label: 'Blank Keyframe', category: 'Insert', shortcut: 'F7', run: frameCmd(() => F.insertKeyframes(app, true)) },

  // Timeline (Modify > Timeline)
  { id: 'timeline.removeFrames', label: 'Remove Frames', category: 'Timeline', shortcut: 'Shift+F5', run: frameCmd(() => F.removeFrames(app)) },
  { id: 'timeline.clearKeyframe', label: 'Clear Keyframe', category: 'Timeline', shortcut: 'Shift+F6', run: frameCmd(() => F.clearKeyframes(app)) },
  { id: 'timeline.convertToKeyframes', label: 'Convert to Keyframes', category: 'Timeline', run: frameCmd(() => F.convertToKeyframes(app)) },
  { id: 'timeline.convertToBlank', label: 'Convert to Blank Keyframes', category: 'Timeline', run: frameCmd(() => F.convertToKeyframes(app, true)) },
  { id: 'timeline.cutFrames', label: 'Cut Frames', category: 'Timeline', shortcut: 'Ctrl+Alt+X', run: frameCmd(() => F.copyFrames(app, true)) },
  { id: 'timeline.copyFrames', label: 'Copy Frames', category: 'Timeline', shortcut: 'Ctrl+Alt+C', run: () => F.copyFrames(app) },
  { id: 'timeline.pasteFrames', label: 'Paste Frames', category: 'Timeline', shortcut: 'Ctrl+Alt+V', run: frameCmd(() => F.pasteFrames(app)), enabled: () => F.canPasteFrames() },
  { id: 'timeline.selectAllFrames', label: 'Select All Frames', category: 'Timeline', shortcut: 'Ctrl+Alt+A', run: () => ((app.s.frameSel = { layers: app.timeline.layers.map((l) => l.id), start: 0, end: app.timeline.frameCount - 1 }), app.emit('ui')) },
  { id: 'timeline.reverseFrames', label: 'Reverse Frames', category: 'Timeline', run: frameCmd(() => F.reverseFrames(app)) },
  { id: 'timeline.distribute', label: 'Distribute to Layers', category: 'Timeline', shortcut: 'Ctrl+Shift+D', run: () => F.distributeToLayers(app), enabled: hasSel },
  { id: 'timeline.label', label: 'Frame Label…', category: 'Timeline', run: () => void frameLabel() },
  { id: 'timeline.duplicateLayer', label: 'Duplicate Layer', category: 'Timeline', run: () => duplicateLayer() },
  {
    id: 'timeline.addMotionGuide',
    label: 'Add Classic Motion Guide',
    category: 'Timeline',
    enabled: () => app.layer.type === 'normal',
    run: () => {
      // A guide layer directly above the current layer; draw a stroke on it and the layer's classic tweens follow it.
      const tl = app.timeline;
      const cur = app.layer;
      const guide = createLayer(`Guide: ${cur.name}`, 'guide');
      app.edit('Add Classic Motion Guide', () => {
        guide.folderId = cur.folderId;
        tl.layers.splice(tl.layers.indexOf(cur) + 1, 0, guide);
        cur.guideId = guide.id;
      });
      app.setLayer(guide.id);
    },
  },
  { id: 'timeline.deleteLayer', label: 'Delete Layer', category: 'Timeline', run: () => deleteLayer() },

  // Modify
  { id: 'modify.convert', label: 'Convert to Symbol…', category: 'Modify', shortcut: 'F8', run: () => void convertToSymbol(), enabled: hasSel },
  { id: 'modify.shape.addHint', label: 'Add Shape Hint', category: 'Modify', shortcut: 'Ctrl+Shift+H', run: () => app.addShapeHint() },
  { id: 'modify.shape.removeHints', label: 'Remove All Hints', category: 'Modify', run: () => app.removeShapeHints() },
  { id: 'modify.breakApart', label: 'Break Apart', category: 'Modify', shortcut: 'Ctrl+B', run: () => app.breakApart(), enabled: hasSel },
  { id: 'modify.group', label: 'Group', category: 'Modify', shortcut: 'Ctrl+G', run: () => app.group(), enabled: hasSel },
  ...(
    [
      ['union', 'Union'],
      ['intersect', 'Intersect'],
      ['punch', 'Punch'],
      ['crop', 'Crop'],
      ['exclude', 'Exclude'],
    ] as const
  ).map(([op, label]): Command => ({
    id: `modify.combine.${op}`,
    label,
    category: 'Modify',
    run: () =>
      void guard(label, async () => {
        const b = await import('./boolean');
        app.combineObjects(label, (shapes, newId) => b.combineShapes(op, shapes, newId), b.combinable);
      }),
    enabled: () => app.selection.length > 1,
  })),
  { id: 'modify.shape.optimize', label: 'Optimize Curves…', category: 'Modify', shortcut: 'Ctrl+Alt+Shift+C', run: () => void optimizeCurves(), enabled: hasSel },
  { id: 'modify.shape.smooth', label: 'Smooth', category: 'Modify', run: () => void shapeOp('Smooth', (o) => (el) => wrap(o.smoothShape(el))), enabled: hasSel },
  { id: 'modify.shape.straighten', label: 'Straighten', category: 'Modify', run: () => void shapeOp('Straighten', (o) => (el) => wrap(o.straightenShape(el))), enabled: hasSel },
  { id: 'modify.shape.linesToFills', label: 'Convert Lines to Fills', category: 'Modify', run: () => void shapeOp('Convert Lines to Fills', (o) => (el, id) => o.linesToFills(el, id)), enabled: hasSel },
  { id: 'modify.shape.expand', label: 'Expand Fill…', category: 'Modify', run: () => void expandFill(), enabled: hasSel },
  { id: 'modify.ungroup', label: 'Ungroup', category: 'Modify', shortcut: 'Ctrl+Shift+G', run: () => app.ungroup(), enabled: hasSel },
  { id: 'modify.flipH', label: 'Flip Horizontal', category: 'Modify', run: () => app.transformSelection('Flip Horizontal', scale(-1, 1)), enabled: hasSel },
  { id: 'modify.flipV', label: 'Flip Vertical', category: 'Modify', run: () => app.transformSelection('Flip Vertical', scale(1, -1)), enabled: hasSel },
  { id: 'modify.rotateCW', label: 'Rotate 90° CW', category: 'Modify', shortcut: 'Ctrl+Shift+9', run: () => app.transformSelection('Rotate 90° CW', rotate(90)), enabled: hasSel },
  { id: 'modify.rotateCCW', label: 'Rotate 90° CCW', category: 'Modify', shortcut: 'Ctrl+Shift+7', run: () => app.transformSelection('Rotate 90° CCW', rotate(-90)), enabled: hasSel },
  { id: 'modify.removeTransform', label: 'Remove Transform', category: 'Modify', run: () => app.editSelection('Remove Transform', (el) => el.tf && Object.assign(el.tf, { r: 0, sx: 1, sy: 1, kx: 0, ky: 0 })), enabled: hasSel },
  { id: 'modify.front', label: 'Bring to Front', category: 'Modify', shortcut: 'Ctrl+Shift+ArrowUp', run: () => app.arrange('front'), enabled: hasSel },
  { id: 'modify.forward', label: 'Bring Forward', category: 'Modify', shortcut: 'Ctrl+ArrowUp', run: () => app.arrange('forward'), enabled: hasSel },
  { id: 'modify.backward', label: 'Send Backward', category: 'Modify', shortcut: 'Ctrl+ArrowDown', run: () => app.arrange('backward'), enabled: hasSel },
  { id: 'modify.back', label: 'Send to Back', category: 'Modify', shortcut: 'Ctrl+Shift+ArrowDown', run: () => app.arrange('back'), enabled: hasSel },
  { id: 'modify.swapSymbol', label: 'Swap Symbol…', category: 'Modify', run: () => void swapSymbol(), enabled: () => app.selectedElements().some((x) => x.el.kind === 'instance') },

  // Text
  { id: 'text.bold', label: 'Bold', category: 'Text', shortcut: 'Ctrl+Shift+B', run: () => textEdit('Bold', () => (app.opts.bold = !app.opts.bold), (t) => (t.bold = app.opts.bold)), checked: () => app.opts.bold },
  { id: 'text.italic', label: 'Italic', category: 'Text', shortcut: 'Ctrl+Shift+I', run: () => textEdit('Italic', () => (app.opts.italic = !app.opts.italic), (t) => (t.italic = app.opts.italic)), checked: () => app.opts.italic },
  ...(['left', 'center', 'right'] as const).map((a): Command => ({ id: `text.align.${a}`, label: `Align ${a[0].toUpperCase()}${a.slice(1)}`, category: 'Text', shortcut: `Ctrl+Shift+${a[0].toUpperCase()}`, run: () => textEdit('Text Align', () => (app.opts.align = a), (t) => (t.align = a)), checked: () => app.opts.align === a })),
  { id: 'text.bigger', label: 'Increase Size', category: 'Text', shortcut: 'Ctrl+Shift+.', run: () => textEdit('Text Size', () => (app.opts.fontSize += 2), (t) => (t.size += 2)) },
  { id: 'text.smaller', label: 'Decrease Size', category: 'Text', shortcut: 'Ctrl+Shift+,', run: () => textEdit('Text Size', () => (app.opts.fontSize = Math.max(4, app.opts.fontSize - 2)), (t) => (t.size = Math.max(4, t.size - 2))) },

  // Commands
  { id: 'commands.run', label: 'Run Command…', category: 'Commands', run: () => void runCommandFile() },
  { id: 'commands.new', label: 'New Command…', category: 'Commands', run: () => void editCommand() },
  { id: 'lipsync', label: 'Auto Lip-Sync…', category: 'Commands', shortcut: 'Ctrl+Alt+L', run: () => void autoLipSync(app) },

  // Control
  { id: 'control.play', label: 'Play', category: 'Control', shortcut: 'Enter', run: () => app.togglePlay(), checked: () => app.playing },
  { id: 'control.first', label: 'Rewind', category: 'Control', shortcut: 'Home', run: frameCmd(() => app.setFrame(0)) },
  { id: 'control.last', label: 'Go to End', category: 'Control', shortcut: 'End', run: frameCmd(() => app.setFrame(app.timeline.frameCount - 1)) },
  { id: 'control.prev', label: 'Step Backward One Frame', category: 'Control', shortcut: ',', run: frameCmd(() => app.setFrame(app.frame - 1)) },
  { id: 'control.next', label: 'Step Forward One Frame', category: 'Control', shortcut: '.', run: frameCmd(() => app.setFrame(app.frame + 1)) },
  { id: 'control.loop', label: 'Loop Playback', category: 'Control', run: toggle('loop', 'Loop'), checked: () => app.loop },
  { id: 'control.mute', label: 'Mute Sounds', category: 'Control', run: toggle('muted', 'Mute'), checked: () => app.muted },
  { id: 'control.test', label: 'Test Movie', category: 'Control', shortcut: 'Ctrl+Enter', run: () => testMovie(app), global: true },
  { id: 'control.testScene', label: 'Test Scene', category: 'Control', shortcut: 'Ctrl+Alt+Enter', run: () => testMovie(app, { sceneOnly: true }) },

  // Debug
  { id: 'debug.movie', label: 'Debug Movie', category: 'Debug', shortcut: 'Ctrl+Shift+Enter', run: () => testMovie(app, { debug: true }) },
  { id: 'debug.clearOutput', label: 'Clear Output', category: 'Debug', run: () => ((app.output = []), app.emit('output')) },

  // Window
  panelCmd('properties', 'Properties', 'Ctrl+F3'),
  panelCmd('library', 'Library', 'Ctrl+L'),
  panelCmd('assets', 'Assets'),
  panelCmd('color', 'Color', 'Ctrl+Shift+F9'),
  panelCmd('swatches', 'Swatches', 'Ctrl+F9'),
  panelCmd('align', 'Align', 'Ctrl+K'),
  panelCmd('transform', 'Transform', 'Ctrl+T'),
  panelCmd('effects', 'Effects'),
  panelCmd('info', 'Info', 'Ctrl+I'),
  panelCmd('framepicker', 'Frame Picker'),
  panelCmd('motion', 'Motion Editor'),
  panelCmd('actions', 'Actions', 'F9'),
  panelCmd('output', 'Output', 'F2'),
  panelCmd('history', 'History', 'Ctrl+F10'),
  panelCmd('scene', 'Scene', 'Shift+F2'),
  { id: 'window.timeline', label: 'Timeline', category: 'Window', shortcut: 'Ctrl+Alt+T', run: () => toggleArea('timeline'), checked: () => !document.body.classList.contains('no-timeline') },
  { id: 'window.tools', label: 'Tools', category: 'Window', shortcut: 'Ctrl+F2', run: () => toggleArea('tools'), checked: () => !document.body.classList.contains('no-tools') },
  { id: 'window.iconPanels', label: 'Collapse Panels to Icons', category: 'Window', run: () => dock.setIconMode(!dock.iconMode), checked: () => dock.iconMode },
  { id: 'window.resetWorkspace', label: 'Reset Workspace', category: 'Window', run: () => (dock.reset(), document.body.classList.remove('no-timeline', 'no-tools'), stage.resize()) },
  { id: 'window.nextDoc', label: 'Next Document', category: 'Window', shortcut: 'Ctrl+Tab', run: () => app.switchTo((app.active + 1) % app.sessions.length) },
  { id: 'window.prevDoc', label: 'Previous Document', category: 'Window', shortcut: 'Ctrl+Shift+Tab', run: () => app.switchTo((app.active + app.sessions.length - 1) % app.sessions.length) },

  // Help
  { id: 'help.guide', label: 'Getting Started', category: 'Help', shortcut: 'F1', run: () => helpDialog() },
  { id: 'help.shortcuts', label: 'Keyboard Shortcuts', category: 'Help', run: () => shortcutEditor(commands) },
  { id: 'help.about', label: 'About CelLoop', category: 'Help', run: () => aboutDialog() },

  // Tools and drawing options
  ...TOOL_KEYS.map(([id, key]): Command => ({ id: `tool.${id}`, label: TOOL_TITLES[id], category: 'Tools', shortcut: key, run: () => app.setTool(id), checked: () => app.tool === id })),
  { id: 'tool.paintBrush', label: 'Paint Brush', category: 'Tools', shortcut: 'Y', run: () => ((app.opts.brushType = 'paint'), app.setTool('brush')) },
  { id: 'tool.fluidBrush', label: 'Fluid Brush', category: 'Tools', shortcut: 'Shift+B', run: () => ((app.opts.brushType = 'fluid'), app.setTool('brush')) },
  { id: 'tool.objectDrawing', label: 'Object Drawing Mode', category: 'Tools', shortcut: 'J', run: () => ((app.opts.objectDrawing = !app.opts.objectDrawing), toast(app.opts.objectDrawing ? 'Object Drawing' : 'Merge Drawing'), app.emit('ui')), checked: () => app.opts.objectDrawing },
  { id: 'tool.sizeUp', label: 'Increase Brush Size', category: 'Tools', shortcut: ']', run: () => sizeStep(1.25) },
  { id: 'tool.sizeDown', label: 'Decrease Brush Size', category: 'Tools', shortcut: '[', run: () => sizeStep(0.8) },
  { id: 'tool.swapColors', label: 'Swap Stroke and Fill', category: 'Tools', shortcut: 'X', run: () => swapColors() },
  { id: 'tool.defaultColors', label: 'Black and White', category: 'Tools', shortcut: 'D', run: () => ((app.opts.strokeColor = '#000000'), (app.opts.fillColor = '#ffffff'), app.emit('ui')) },
]);

function sizeStep(k: number): void {
  const o = app.opts;
  if (app.tool === 'eraser') o.eraserSize = Math.max(1, Math.min(200, Math.round(o.eraserSize * k + (k > 1 ? 1 : -1))));
  else if (app.tool === 'brush') o.brushSize = Math.max(1, Math.min(200, Math.round(o.brushSize * k + (k > 1 ? 1 : -1))));
  else o.strokeWidth = Math.max(0.25, Math.min(100, Math.round(o.strokeWidth * k + (k > 1 ? 1 : -1))));
  app.emit('ui');
}

function swapColors(): void {
  const o = app.opts;
  const fill = typeof o.fillColor === 'string' ? o.fillColor : '#ffffff';
  o.fillColor = o.strokeColor;
  o.strokeColor = fill;
  app.emit('ui');
}

function toggleArea(which: 'timeline' | 'tools'): void {
  document.body.classList.toggle(`no-${which}`);
  stage.resize();
}

function addScene(): void {
  const id = uid('scene');
  app.edit('Add Scene', () => app.doc.scenes.push({ id, name: `Scene ${app.doc.scenes.length + 1}`, timeline: { layers: [{ ...createDoc().scenes[0].timeline.layers[0] }], frameCount: 48 } }));
  app.switchScene(id);
}

function duplicateLayer(): void {
  const l = app.layer;
  const tl = app.timeline;
  const copy = { ...JSON.parse(JSON.stringify(l)), id: uid('layer'), name: `${l.name} copy` };
  app.edit('Duplicate Layer', () => tl.layers.splice(tl.layers.indexOf(l), 0, copy));
  app.setLayer(copy.id);
}

function deleteLayer(): void {
  const tl = app.timeline;
  if (tl.layers.length <= 1) return void toast('A timeline needs at least one layer');
  const l = app.layer;
  const doomed = new Set([l.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const x of tl.layers) if (x.folderId && doomed.has(x.folderId) && !doomed.has(x.id)) (doomed.add(x.id), (grew = true));
  }
  if (doomed.size >= tl.layers.length) return void toast('A timeline needs at least one layer');
  app.edit('Delete Layer', () => {
    tl.layers = tl.layers.filter((x) => !doomed.has(x.id));
    for (const x of tl.layers) {
      if (x.maskId && doomed.has(x.maskId)) x.maskId = null;
      if (x.guideId && doomed.has(x.guideId)) x.guideId = null;
      if (x.parentId && doomed.has(x.parentId)) x.parentId = null;
    }
  });
  app.setLayer(tl.layers[0].id);
}

async function frameLabel(): Promise<void> {
  const kf = app.layer.keyframes.filter((k) => k.frame <= app.frame).pop();
  if (!kf) return;
  const name = await prompt('Frame Label', 'Label', kf.label ?? '');
  if (name !== null) app.edit('Frame Label', () => (kf.label = name.trim() || undefined));
}

async function swapSymbol(): Promise<void> {
  const syms = app.doc.library.filter((i) => i.kind === 'symbol');
  const cur = app.selectedElements().find((x) => x.el.kind === 'instance');
  if (!cur || cur.el.kind !== 'instance') return;
  const v = await showForm('Swap Symbol', [{ key: 'id', label: 'Symbol', type: 'select', value: cur.el.symbolId, options: syms.map((s): [string, string] => [s.id, s.name]) }]);
  if (v) app.editSelection('Swap Symbol', (el) => el.kind === 'instance' && (el.symbolId = String(v.id)));
}

async function gridSettings(): Promise<void> {
  const v = await showForm('Grid', [
    { key: 'size', label: 'Spacing (px)', type: 'number', value: app.gridSize, min: 2, max: 500 },
    { key: 'show', label: 'Show grid', type: 'checkbox', value: app.showGrid },
    { key: 'snap', label: 'Snap to grid', type: 'checkbox', value: app.snap },
  ]);
  if (!v) return;
  app.gridSize = Number(v.size);
  app.showGrid = !!v.show;
  app.snap = !!v.snap;
  app.emit('ui');
}

async function onionSettings(): Promise<void> {
  const v = await showForm('Onion Skin', [
    { key: 'on', label: 'Show onion skin', type: 'checkbox', value: app.onion },
    { key: 'before', label: 'Frames before', type: 'number', value: app.onionBefore, min: 0, max: 20 },
    { key: 'after', label: 'Frames after', type: 'number', value: app.onionAfter, min: 0, max: 20 },
  ]);
  if (!v) return;
  app.onion = !!v.on;
  app.onionBefore = Number(v.before);
  app.onionAfter = Number(v.after);
  app.emit('ui');
}

async function runCommandFile(): Promise<void> {
  const [file] = await pickFiles('.js,.txt', false);
  if (file) runScript(file.name, await file.text());
}

function helpDialog(): void {
  const rows = [
    ['Draw', 'Pick the Brush (B) or Pencil (Shift+Y). A pen tablet gives pressure-sensitive width.'],
    ['Keyframes', 'F6 adds a keyframe holding the current drawing, F7 a blank one, F5 extends the exposure.'],
    ['Tweens', 'Right-click a span in the timeline and choose a tween, or use Insert > Create Classic Tween.'],
    ['Symbols', 'Select artwork and press F8. Double-click an instance to edit it in place; Esc goes back.'],
    ['Lip-sync', 'Add Assets > Mouth poses, import a voice clip onto an audio layer, then Commands > Auto Lip-Sync.'],
    ['Camera', 'Insert > Camera adds a camera layer; the Camera tool (C) pans, Shift rotates, wheel zooms.'],
    ['Test', 'Ctrl+Enter plays the movie with scripts, buttons and sound. Ctrl+Shift+Enter opens the debugger.'],
    ['Publish', 'File > Export for video, GIF and PNG sequences; File > Publish HTML5 Canvas for the web.'],
  ];
  void showForm('Getting Started', [], 'Close', rows.map(([a, b]) => `${a}: ${b}`).join('\n'));
}

function aboutDialog(): void {
  void showForm('About CelLoop', [], 'Close', `CelLoop ${__APP_VERSION__}\nA free 2D animation studio.\n${desktop ? 'Desktop edition' : 'Browser edition'}`);
}

// ---------------------------------------------------------------------------
// Menus

function mi(id: string, label?: string): MenuItem {
  const c = commands.get(id);
  if (!c) return { label: label ?? id, enabled: () => false };
  return { label: label ?? c.label, shortcut: displayShortcut(commands.shortcut(id)), action: () => commands.run(id), enabled: c.enabled ?? (() => true), checked: c.checked };
}
const S = 'separator' as const;

const menus: Menu[] = [
  {
    label: 'File',
    items: () => [
      mi('file.new'),
      mi('file.open'),
      mi('file.openFolder'),
      mi('file.openFla'),
      mi('file.openXfl'),
      { label: 'Open Recent', submenu: () => recentItems() },
      S,
      mi('file.close'),
      mi('file.save'),
      mi('file.saveAs'),
      mi('file.saveFolder'),
      mi('file.revert'),
      S,
      { label: 'Import', submenu: [mi('file.importStage'), mi('file.importLibrary')] },
      { label: 'Export', submenu: [mi('file.exportImage'), mi('file.exportSequence'), mi('file.exportSvg'), mi('file.exportGif'), mi('file.exportVideo'), mi('file.exportFFmpeg'), mi('file.exportSheet'), mi('file.exportFla')] },
      { label: 'Publish', submenu: [mi('file.publish'), mi('file.publishCreateJS')] },
      S,
      mi('file.settings'),
      ...(desktop ? [S, mi('file.closeWindow'), mi('file.quit')] : []),
    ],
  },
  {
    label: 'Edit',
    items: () => [
      { ...mi('edit.undo'), label: app.history.done.length ? `Undo ${app.history.done[app.history.done.length - 1]}` : 'Undo' },
      { ...mi('edit.redo'), label: app.history.undone.length ? `Redo ${app.history.undone[0]}` : 'Redo' },
      S,
      mi('edit.cut'),
      mi('edit.copy'),
      mi('edit.paste'),
      mi('edit.pasteInPlace'),
      mi('edit.clear'),
      S,
      mi('edit.duplicate'),
      mi('edit.selectAll'),
      mi('edit.deselect'),
      S,
      { label: 'Timeline', submenu: [mi('timeline.removeFrames'), mi('timeline.cutFrames'), mi('timeline.copyFrames'), mi('timeline.pasteFrames'), mi('timeline.clearKeyframe'), mi('timeline.selectAllFrames'), mi('timeline.reverseFrames')] },
      S,
      mi('edit.editSymbol'),
      mi('edit.editInPlace'),
      mi('edit.editAll'),
      S,
      mi('edit.shortcuts'),
    ],
  },
  {
    label: 'View',
    items: () => [
      { label: 'Go To', submenu: () => app.doc.scenes.map((s) => ({ label: s.name, action: () => app.switchScene(s.id), checked: () => app.scene.id === s.id })) },
      S,
      mi('view.zoomIn'),
      mi('view.zoomOut'),
      { label: 'Magnification', submenu: [...[0.25, 0.5, 1, 2, 4, 8].map((z) => ({ label: `${z * 100}%`, action: () => stage.setZoom(z) })), S, mi('view.fit'), mi('view.center')] },
      mi('view.resetRotation'),
      S,
      mi('view.rulers'),
      { label: 'Grid', submenu: [mi('view.grid'), mi('view.gridSettings')] },
      { label: 'Guides', submenu: [mi('view.guides'), mi('view.clearGuides')] },
      { label: 'Snapping', submenu: [mi('view.snapGrid'), mi('view.snapGuides'), mi('view.snapObjects'), mi('view.snapPixels')] },
      S,
      mi('view.onion'),
      mi('view.editMultiple'),
      mi('view.onionSettings'),
      mi('view.camera'),
      S,
      { label: 'Theme', submenu: [mi('view.themeDark'), mi('view.themeLight')] },
      mi('view.gpu'),
    ],
  },
  {
    label: 'Insert',
    items: () => [
      mi('insert.newSymbol'),
      S,
      mi('insert.motionTween'),
      mi('insert.shapeTween'),
      mi('insert.classicTween'),
      mi('insert.removeTween'),
      S,
      { label: 'Timeline', submenu: [mi('timeline.newLayer'), mi('timeline.newFolder'), mi('timeline.newAudio'), mi('timeline.newCamera'), mi('timeline.addMotionGuide'), S, mi('insert.frame'), mi('insert.keyframe'), mi('insert.blankKeyframe')] },
      mi('insert.scene'),
    ],
  },
  {
    label: 'Modify',
    items: () => [
      mi('file.settings', 'Document…'),
      S,
      mi('modify.convert'),
      mi('modify.swapSymbol'),
      mi('modify.breakApart'),
      S,
      { label: 'Timeline', submenu: [mi('timeline.distribute'), mi('timeline.convertToKeyframes'), mi('timeline.convertToBlank'), mi('timeline.label'), mi('timeline.reverseFrames')] },
      { label: 'Transform', submenu: [mi('tool.transform', 'Free Transform'), S, mi('modify.rotateCW'), mi('modify.rotateCCW'), mi('modify.flipH'), mi('modify.flipV'), S, mi('modify.removeTransform')] },
      { label: 'Arrange', submenu: [mi('modify.front'), mi('modify.forward'), mi('modify.backward'), mi('modify.back')] },
      { label: 'Shape', submenu: [mi('modify.shape.smooth'), mi('modify.shape.straighten'), mi('modify.shape.optimize'), S, mi('modify.shape.linesToFills'), mi('modify.shape.expand'), S, mi('modify.shape.addHint'), mi('modify.shape.removeHints')] },
      { label: 'Combine Objects', submenu: [mi('modify.combine.union'), mi('modify.combine.intersect'), mi('modify.combine.punch'), mi('modify.combine.crop'), S, mi('modify.combine.exclude')] },
      { label: 'Align', submenu: [{ label: 'Open Align Panel', shortcut: displayShortcut(commands.shortcut('window.align')), action: () => dock.show('align') }] },
      S,
      mi('modify.group'),
      mi('modify.ungroup'),
    ],
  },
  {
    label: 'Text',
    items: () => [
      { label: 'Font', submenu: ['Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Verdana', 'Trebuchet MS', 'Courier New', 'Comic Sans MS', 'Impact'].map((f) => ({ label: f, raw: true, checked: () => app.opts.font === f, action: () => textEdit('Font', () => (app.opts.font = f), (t) => (t.font = f)) })) },
      { label: 'Size', submenu: [10, 12, 14, 18, 24, 36, 48, 72, 96].map((s) => ({ label: `${s}`, checked: () => app.opts.fontSize === s, action: () => textEdit('Text Size', () => (app.opts.fontSize = s), (t) => (t.size = s)) })) },
      { label: 'Style', submenu: [mi('text.bold'), mi('text.italic')] },
      { label: 'Align', submenu: [mi('text.align.left'), mi('text.align.center'), mi('text.align.right')] },
      S,
      mi('text.bigger'),
      mi('text.smaller'),
    ],
  },
  {
    label: 'Commands',
    items: () => [
      mi('lipsync'),
      S,
      mi('commands.run'),
      mi('commands.new'),
      {
        label: 'Saved Commands',
        submenu: () => {
          const list = savedCommands();
          if (!list.length) return [{ label: '(none yet)', enabled: () => false }];
          return list.map((c) => ({ label: c.name, submenu: [{ label: 'Run', action: () => runScript(c.name, c.code) }, { label: 'Edit…', action: () => void editCommand(c) }, { label: 'Delete', action: () => localStorage.setItem(CMD_STORE, JSON.stringify(savedCommands().filter((x) => x.name !== c.name))) }] }));
        },
      },
      S,
      { label: 'Add Asset', submenu: ASSETS.map((a) => ({ label: a.name, action: () => dock.show('assets') })) },
    ],
  },
  {
    label: 'Control',
    items: () => [
      mi('control.play', app.playing ? 'Stop' : 'Play'),
      mi('control.first'),
      mi('control.last'),
      mi('control.prev'),
      mi('control.next'),
      S,
      mi('control.test'),
      mi('control.testScene'),
      S,
      mi('control.loop'),
      mi('control.mute'),
    ],
  },
  { label: 'Debug', items: () => [mi('debug.movie'), S, mi('window.output', 'Output Panel'), mi('debug.clearOutput')] },
  {
    label: 'Window',
    items: () => [
      mi('window.new'),
      mi('window.moveDoc'),
      S,
      mi('window.timeline'),
      mi('window.tools'),
      S,
      ...dock.panelIds().map((p) => mi(`window.${p.id}`, p.title)),
      S,
      { label: 'Workspaces', submenu: [mi('window.iconPanels'), mi('window.resetWorkspace')] },
      { label: 'Language', submenu: LANGUAGES.map(([l, name]) => ({ label: name, raw: true, checked: () => language() === l, action: () => setLanguage(l) })) },
      S,
      ...app.sessions.map((s, i) => ({ label: `${s.doc.name}${s.dirty ? ' *' : ''}`, raw: true, checked: () => i === app.active, action: () => app.switchTo(i) })),
    ],
  },
  { label: 'Help', items: () => [mi('help.guide'), mi('help.shortcuts'), S, mi('help.updates'), mi('help.about')] },
];
const menubar = new MenuBar($('menubar'), menus);
// Text in index.html marked data-i18n / data-i18n-title (the English is kept in data-en).
function translateStatic(): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t((el.dataset.en ??= el.textContent ?? ''));
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n-title]')) el.title = t((el.dataset.enTitle ??= el.title));
}
translateStatic();
// A new interface language redraws everything that shows interface text.
onLanguage(() => {
  translateStatic();
  menubar.relabel();
  dock.relabel();
  dock.refresh();
  updateToolbar();
  app.emit('ui');
});

// Recent files (desktop paths, or names in the browser)
const RECENT = 'celloop.recent.v1';
const recent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? '[]') as string[];
  } catch {
    return [];
  }
};
function rememberRecent(path: string | null): void {
  if (!path) return;
  localStorage.setItem(RECENT, JSON.stringify([path, ...recent().filter((p) => p !== path)].slice(0, 10)));
}
function recentItems(): MenuEntry[] {
  const list = recent();
  if (!list.length || !desktop) return [{ label: '(no recent files)', enabled: () => false }];
  return list.map((p) => ({ label: p, raw: true, action: () => void open() }));
}

// ---------------------------------------------------------------------------
// Tool bar

const TOOL_GROUPS: ToolId[][] = [
  ['select', 'subselect', 'lasso', 'transform', 'gradient', 'rotate3d', 'translate3d'],
  ['pen', 'pencil', 'line', 'brush'],
  ['rect', 'oval', 'star'],
  ['bucket', 'ink', 'eyedropper', 'eraser'],
  ['text', 'bone', 'warp'],
  ['hand', 'zoom', 'rotateview', 'camera'],
];
function buildToolbar(): void {
  const bar = $('toolbar');
  bar.replaceChildren();
  for (const group of TOOL_GROUPS) {
    const g = document.createElement('div');
    g.className = 'tool-group';
    for (const id of group) {
      const b = document.createElement('button');
      b.className = 'tool-btn';
      b.dataset.tool = id;
      const sc = commands.shortcut(`tool.${id}`);
      b.title = `${t(TOOL_TITLES[id])}${sc ? ` (${displayShortcut(sc)})` : ''}`;
      b.innerHTML = icon(id, 20);
      b.addEventListener('click', () => app.setTool(id));
      g.append(b);
    }
    bar.append(g);
  }
  const colors = document.createElement('div');
  colors.className = 'tool-colors';
  const stroke = document.createElement('input');
  stroke.type = 'color';
  stroke.className = 'chip stroke';
  stroke.title = 'Stroke colour';
  stroke.addEventListener('input', () => ((app.opts.strokeColor = stroke.value), app.emit('ui')));
  const fill = document.createElement('input');
  fill.type = 'color';
  fill.className = 'chip fill';
  fill.title = 'Fill colour';
  fill.addEventListener('input', () => ((app.opts.fillColor = fill.value), (app.opts.fillOn = true), app.emit('ui')));
  const swap = document.createElement('button');
  swap.className = 'tool-btn small';
  swap.title = 'Swap stroke and fill (X)';
  swap.innerHTML = icon('swap', 14);
  swap.addEventListener('click', swapColors);
  colors.append(stroke, fill, swap);
  bar.append(colors);
  const modes = document.createElement('div');
  modes.className = 'tool-group';
  const obj = document.createElement('button');
  obj.className = 'tool-btn';
  obj.dataset.toggle = 'object';
  obj.addEventListener('click', () => commands.run('tool.objectDrawing'));
  const snap = document.createElement('button');
  snap.className = 'tool-btn';
  snap.dataset.toggle = 'snap';
  snap.title = 'Snap to objects';
  snap.innerHTML = icon('snap', 18);
  snap.addEventListener('click', () => commands.run('view.snapObjects'));
  modes.append(obj, snap);
  bar.append(modes);
}
function updateToolbar(): void {
  const bar = $('toolbar');
  bar.querySelectorAll<HTMLElement>('.tool-btn[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === app.tool));
  const stroke = bar.querySelector<HTMLInputElement>('.chip.stroke');
  const fill = bar.querySelector<HTMLInputElement>('.chip.fill');
  if (stroke) stroke.value = app.opts.strokeColor.slice(0, 7);
  if (fill) {
    const f = app.opts.fillColor;
    fill.value = fillColor(f, '#ffffff').slice(0, 7);
    fill.classList.toggle('off', !app.opts.fillOn);
  }
  const obj = bar.querySelector<HTMLElement>('[data-toggle="object"]');
  if (obj) {
    obj.innerHTML = icon(app.opts.objectDrawing ? 'object' : 'merge', 18);
    obj.title = `${app.opts.objectDrawing ? 'Object Drawing' : 'Merge Drawing'} (J)`;
    obj.classList.toggle('active', app.opts.objectDrawing);
  }
  bar.querySelector('[data-toggle="snap"]')?.classList.toggle('active', app.snapToObjects);
}
buildToolbar();
commands.watch(buildToolbar);

// ---------------------------------------------------------------------------
// Document tabs and edit bar

function updateTabs(): void {
  const bar = $('doctabs');
  bar.replaceChildren();
  app.sessions.forEach((s, i) => {
    const tab = document.createElement('div');
    tab.className = `doctab${i === app.active ? ' active' : ''}`;
    tab.title = s.path ?? s.doc.name;
    const name = document.createElement('span');
    name.className = 'doctab-name';
    name.textContent = `${s.doc.name}${s.dirty ? ' *' : ''}`;
    const x = document.createElement('button');
    x.className = 'doctab-close';
    x.title = 'Close';
    x.innerHTML = icon('close', 12);
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      void closeTab(i);
    });
    tab.addEventListener('pointerdown', (e) => e.button === 1 && void closeTab(i));
    tab.addEventListener('click', () => app.switchTo(i));
    tab.append(name, x);
    bar.append(tab);
  });
  const add = document.createElement('button');
  add.className = 'doctab-add';
  add.title = 'New document (Ctrl+N)';
  add.innerHTML = icon('plus', 14);
  add.addEventListener('click', () => void newDocument());
  bar.append(add);
}

function updateEditBar(): void {
  const crumbs = $('crumbs');
  crumbs.replaceChildren();
  const names = app.crumbs();
  names.forEach((n, i) => {
    if (i > 0) crumbs.append(Object.assign(document.createElement('span'), { className: 'crumb-sep', textContent: '›' }));
    const b = document.createElement('button');
    b.className = `crumb${i === names.length - 1 ? ' current' : ''}`;
    b.innerHTML = `${icon(i === 0 ? 'scene' : 'graphic', 14)}<span></span>`;
    (b.querySelector('span') as HTMLElement).textContent = n;
    b.addEventListener('click', () => app.exitTo(i));
    crumbs.append(b);
  });
  const lv = app.level;
  if (lv.kind === 'symbol' && lv.inPlace) crumbs.append(Object.assign(document.createElement('span'), { className: 'crumb-note', textContent: '(editing in place)' }));
  const zoomSel = $<HTMLSelectElement>('zoom');
  const pct = `${Math.round(stage.zoom * 100)}%`;
  let opt = [...zoomSel.options].find((o) => o.dataset.custom);
  if (!opt) {
    opt = document.createElement('option');
    opt.dataset.custom = '1';
    zoomSel.prepend(opt);
  }
  opt.value = 'custom';
  opt.textContent = pct;
  zoomSel.value = stage.fitMode ? 'fit' : 'custom';
  if (stage.fitMode) opt.textContent = pct;
  const rot = $('rotation');
  rot.hidden = app.viewRotation === 0;
  rot.textContent = `${Math.round(app.viewRotation)}°`;
  $('btn-camera').classList.toggle('active', app.cameraView);
}

$<HTMLSelectElement>('zoom').addEventListener('change', (e) => {
  const v = (e.target as HTMLSelectElement).value;
  if (v === 'fit') stage.fit();
  else if (v !== 'custom') stage.setZoom(Number(v));
});
$('btn-scene').addEventListener('click', (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  showContextMenu([...app.doc.scenes.map((s) => ({ label: s.name, checked: () => s.id === app.scene.id, action: () => app.switchScene(s.id) })), S, { label: 'Add Scene', action: addScene }], r.left, r.bottom);
});
$('btn-symbol').addEventListener('click', (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const syms = app.doc.library.filter((i) => i.kind === 'symbol');
  showContextMenu(syms.length ? syms.map((s) => ({ label: s.name, action: () => (app.exitTo(0), app.enterSymbol(s.id, null)) })) : [{ label: '(no symbols)', enabled: () => false }], r.left, r.bottom);
});
$('btn-camera').addEventListener('click', () => commands.run('view.camera'));
$('btn-center').addEventListener('click', () => stage.centerStage());
$('rotation').addEventListener('click', () => commands.run('view.resetRotation'));
$('btn-test').addEventListener('click', () => commands.run('control.test'));
stage.onViewChange = updateEditBar;

// Stage context menu
stage.onContext = (_p, e) => {
  const hasInst = app.selectedElements().some((x) => x.el.kind === 'instance');
  showContextMenu(
    [
      mi('edit.cut'),
      mi('edit.copy'),
      mi('edit.paste'),
      mi('edit.pasteInPlace'),
      mi('edit.clear'),
      S,
      mi('edit.selectAll'),
      mi('edit.deselect'),
      S,
      mi('modify.convert'),
      ...(hasInst ? [mi('edit.editInPlace'), mi('edit.editSymbol', 'Edit Symbol'), mi('modify.swapSymbol')] : []),
      mi('modify.group'),
      mi('modify.ungroup'),
      mi('modify.breakApart'),
      mi('timeline.distribute'),
      S,
      { label: 'Arrange', submenu: [mi('modify.front'), mi('modify.forward'), mi('modify.backward'), mi('modify.back')] },
      { label: 'Transform', submenu: [mi('modify.rotateCW'), mi('modify.rotateCCW'), mi('modify.flipH'), mi('modify.flipV'), mi('modify.removeTransform')] },
      S,
      mi('insert.motionTween'),
      mi('insert.shapeTween'),
      mi('insert.classicTween'),
      S,
      mi('file.settings', 'Document…'),
    ],
    e.clientX,
    e.clientY,
  );
};

// Splitters: drag the timeline and dock edges.
function splitter(id: string, cssVar: string, axis: 'x' | 'y', invert: boolean, min: number, max: number): void {
  const el = $(id);
  const saved = localStorage.getItem(`celloop.${cssVar}`);
  if (saved) document.documentElement.style.setProperty(`--${cssVar}`, saved);
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    const start = axis === 'x' ? e.clientX : e.clientY;
    const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--${cssVar}`)) || 0;
    const move = (ev: PointerEvent) => {
      const d = (axis === 'x' ? ev.clientX : ev.clientY) - start;
      const v = Math.max(min, Math.min(max, cur + (invert ? -d : d)));
      document.documentElement.style.setProperty(`--${cssVar}`, `${v}px`);
      stage.resize();
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      localStorage.setItem(`celloop.${cssVar}`, getComputedStyle(document.documentElement).getPropertyValue(`--${cssVar}`).trim());
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  });
}
splitter('split-timeline', 'timeline-h', 'y', true, 120, 600);
splitter('split-dock', 'dock-w', 'x', true, 220, 640);

// ---------------------------------------------------------------------------
// Keyboard

window.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]') || document.querySelector('.test-movie')) return;
  if (e.code === 'Space' && !isTyping(e)) {
    e.preventDefault();
    return;
  }
  if (!isTyping(e) && !e.ctrlKey && !e.metaKey && !e.altKey && stage.handleToolKey(e)) {
    e.preventDefault();
    return;
  }
  if (commands.handleKey(e, isTyping(e))) e.preventDefault();
});

// ---------------------------------------------------------------------------
// Change routing

let titleTimer = 0;
function updateTitle(): void {
  const t = `${app.doc.name}${app.dirty ? ' *' : ''} — CelLoop`;
  document.title = t;
  desktop?.setTitle(t);
  $('title-doc').textContent = `${app.doc.name}${app.dirty ? ' *' : ''}`;
}
app.on((kind) => {
  if (kind === 'output') {
    if (dock.isOpen('output')) dock.refresh();
    return;
  }
  dock.refresh();
  if (kind !== 'frame') {
    updateToolbar();
    updateTabs();
    updateEditBar();
  }
  cancelAnimationFrame(titleTimer);
  titleTimer = requestAnimationFrame(updateTitle);
});
dock.onLayout = () => stage.resize();

// ---------------------------------------------------------------------------
// Desktop integration, recovery and start-up

/** Close this window (the desktop app asks every window in turn on Exit). */
async function requestQuit(): Promise<void> {
  const dirty = app.sessions.filter((s) => s.dirty);
  if (dirty.length && !(await confirmDialog('Close Window', `${dirty.length} document(s) in this window have unsaved changes. Close anyway? (They stay in the recovery file.)`, 'Close'))) return;
  if (!dirty.length) clearRecovery();
  desktop?.quit();
}

/** Move the current document into a window of its own. */
async function moveToNewWindow(): Promise<void> {
  const open = desktop?.newWindow;
  if (!open) return;
  const s = app.s;
  await guard('Move to New Window', async () => {
    const data = await packDoc(s.doc);
    await open({ path: s.path, data, dirty: s.dirty });
    app.closeDocument(app.sessions.indexOf(s));
  });
}

// --- Updates ---------------------------------------------------------------
let offeredUpdate = '';
function onUpdate(u: UpdateStatus): void {
  if (u.state === 'ready' && u.version && offeredUpdate !== u.version) {
    offeredUpdate = u.version;
    void confirmDialog('Update Ready', `CelLoop ${u.version} has been downloaded. Restart now to install it? Otherwise it installs the next time you quit.`, 'Restart and Install').then((ok) => {
      if (!ok) return;
      if (app.sessions.some((x) => x.dirty)) toast('Save your work first: unsaved documents are kept in the recovery file');
      desktop?.installUpdate?.();
    });
  }
}
async function checkForUpdates(): Promise<void> {
  if (!desktop?.checkUpdates) return void toast('Updates come with the desktop app. Download it from GitHub Releases.');
  toast('Checking for updates…');
  const u = await desktop.checkUpdates();
  if (u.state === 'unsupported') {
    if (await confirmDialog('Check for Updates', `This copy of CelLoop (${__APP_VERSION__}) can't update itself (the portable version). Open the download page?`, 'Open Releases')) desktop.openReleases?.();
  } else if (u.state === 'current') toast(`CelLoop ${__APP_VERSION__} is the latest version`);
  else if (u.state === 'downloading') toast(`Downloading CelLoop ${u.version ?? ''}…`);
  else if (u.state === 'error') toast(`Couldn't check for updates: ${u.error ?? 'no connection'}`);
  else onUpdate(u);
}

window.addEventListener('beforeunload', (e) => {
  if (!desktop && app.sessions.some((s) => s.dirty)) e.preventDefault();
});

// Modify > Shape
type ShapeOps = typeof import('./shapeOps');
const wrap = (b: ShapeEl | null): ShapeEl[] | null => (b ? [b] : null);
async function shapeOp(label: string, make: (o: ShapeOps) => (el: ShapeEl, newId: () => string) => ShapeEl[] | null): Promise<number> {
  let n = 0;
  await guard(label, async () => {
    const o = await import('./shapeOps');
    n = app.reshapeSelection(label, make(o));
    if (!n) toast(`${label}: nothing to change`);
  });
  return n;
}
async function optimizeCurves(): Promise<void> {
  const v = await showForm('Optimize Curves', [
    { key: 'amount', label: 'Optimization strength (0–100)', type: 'number', value: Number(localStorage.getItem('celloop.optimize') ?? 50), min: 0, max: 100 },
    { key: 'report', label: 'Show totals message', type: 'checkbox', value: true },
  ]);
  if (!v) return;
  const amount = Number(v.amount);
  localStorage.setItem('celloop.optimize', String(amount));
  let before = 0;
  let after = 0;
  const n = await shapeOp('Optimize Curves', (o) => (el) => {
    const res = o.optimizeCurves(el, amount);
    if (!res) return null;
    before += o.curveCount(el);
    after += o.curveCount(res);
    return [res];
  });
  if (n && v.report) toast(`Original anchors: ${before} · Optimized: ${after} · Reduction: ${before ? Math.round((1 - after / before) * 100) : 0}%`);
}
async function expandFill(): Promise<void> {
  const v = await showForm('Expand Fill', [
    { key: 'distance', label: 'Distance (px)', type: 'number', value: 4, min: 0.1, max: 500, step: 0.5 },
    { key: 'dir', label: 'Direction', type: 'select', value: 'expand', options: [['expand', 'Expand'], ['inset', 'Inset']] },
  ]);
  if (!v) return;
  const d = Number(v.distance) * (v.dir === 'inset' ? -1 : 1);
  await shapeOp(d > 0 ? 'Expand Fill' : 'Inset Fill', (o) => (el) => wrap(o.expandFill(el, d)));
}

async function openBytes(path: string | null, data: Uint8Array): Promise<void> {
  await guard('Open', async () => {
    const doc = await unpackDoc(data);
    app.openDocument(doc, path);
    app.markSaved(path);
    if (path) rememberRecent(path);
    stage.fit();
  });
}

// Track saved/opened paths for Open Recent.
const markSaved = app.markSaved.bind(app);
const syncRecovery = () => writeRecovery(app.sessions.map((s) => ({ doc: s.doc, path: s.path, dirty: s.dirty })));
app.markSaved = (path?: string | null) => {
  markSaved(path);
  rememberRecent(app.s.path);
  syncRecovery();
};
const closeDocument = app.closeDocument.bind(app);
app.closeDocument = (index: number) => {
  closeDocument(index);
  syncRecovery();
};

async function startup(): Promise<void> {
  if (desktop) document.body.classList.add('desktop');
  updateToolbar();
  updateTabs();
  updateEditBar();
  updateTitle();
  dock.refresh();
  stage.fit();
  if (desktop) {
    desktop.onCloseRequest(() => void requestQuit());
    desktop.onOpenFile((f) => void openBytes(f.path, f.data));
    desktop.onUpdate?.(onUpdate);
    void desktop.updateStatus?.().then(onUpdate);
  }
  const rec = await readRecovery();
  if (rec.length && (await confirmDialog('Recover Documents', `CelLoop closed with ${rec.length} unsaved document(s). Recover ${rec.length === 1 ? 'it' : 'them'}?`, 'Recover'))) {
    for (const r of rec) {
      app.openDocument(r.doc, r.path);
      app.s.dirty = true;
    }
    app.emit('ui');
    toast('Recovered unsaved work');
  } else if (rec.length) clearRecovery();
  const launch = await desktop?.launchFile();
  if (launch) {
    const sample = app.sessions[0];
    await openBytes(launch.path, launch.data);
    // A window opened for a document doesn't keep the untouched sample beside it.
    const i = app.sessions.indexOf(sample);
    if (app.sessions.length > 1 && i >= 0 && !sample.dirty && !sample.path && !sample.history.canUndo) app.closeDocument(i);
    if (launch.dirty) {
      app.s.dirty = true;
      app.emit('ui');
    }
  }
}
void startup();

// Expose for scripting, automated checks and the Commands menu.
(globalThis as unknown as { celloop_editor: unknown }).celloop_editor = { app, stage, commands, dock, findSymbol, i18n: async () => { const m = await import('./i18n'); return m; }, openDoc: (d: Doc) => app.openDocument(d), framePixels, movieFrames, readZip, normalizeDoc, inspectMedia: async (d: Uint8Array) => (await import('./encode')).inspectMedia(d), createJS: async (d: Doc) => (await import('./createjs')).createJSFiles(d), importSVG: async (t: string) => (await import('./svgImport')).importSVGText(t), gpuFrame: async (d: Doc, i: number, transparent = false) => {
    const { gpuRenderer, gpuScene } = await import('./gpu');
    const g = await gpuRenderer();
    if (!g) return null;
    await framePixels(d, movieFrames(d)[i]); // loads the bitmaps
    const mf = movieFrames(d)[i];
    const c = document.createElement('canvas');
    c.width = d.width;
    c.height = d.height;
    const x = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    x.save();
    x.beginPath();
    x.rect(0, 0, d.width, d.height);
    x.clip();
    gpuScene(g, x, mf.tl, mf.frame, { doc: d }, !transparent);
    x.restore();
    return { pixels: x.getImageData(0, 0, d.width, d.height), stats: { ...g.stats }, name: g.name };
  }, ffmpeg: async (d: Doc, o: import('./ffmpegExport').FFSettings) => (await import('./ffmpegExport')).ffmpegExport(d, o, () => {}), ffmpegFrame: async (b: Uint8Array, ext: string, f?: number) => (await import('./ffmpegExport')).ffmpegFramePNG(b, ext, f), pdfToSVG: async (b: Uint8Array) => (await import('./pdf')).pdfToSVG(b), xflToDoc: async (files: Map<string, Uint8Array>, name: string) => (await import('./xfl')).xflToDoc(files, name), docToFla: async (d: Doc) => (await import('./xflExport')).docToFla(d), svg: async (d: Doc, f: number) => {
  const mf = movieFrames(d)[f];
  return (await import('./svg')).frameSVG(d, mf.tl, mf.frame);
} };
