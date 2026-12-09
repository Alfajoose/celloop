// Export and publish: PNG frame, PNG sequence (zip), animated GIF, video with
// sound (MP4 or WebM), sprite sheet and HTML5 Canvas publish.
// Every path draws with renderScene, the same code the stage uses, so an
// exported frame matches the editor frame for frame.

import playerSource from '../dist-player/celloop-player.js?raw';
import { layerVisible } from './evaluate';
import { encodeGif } from './gif';
import { audioContext, getSound, preloadImages } from './media';
import { findItem, type BitmapItem, type Doc, type FrameSound, type SoundItem, type Timeline } from './model';
import { renderScene } from './render';
import { safeName, saveBytes } from './storage';
import { textBytes, writeZip, type ZipEntry } from './zip';

export type Progress = (p: number, label?: string) => void;

/** One frame of the movie: scenes play back to back. */
export interface MovieFrame {
  tl: Timeline;
  frame: number;
  scene: number;
}

export function movieFrames(doc: Doc, sceneOnly?: number): MovieFrame[] {
  const out: MovieFrame[] = [];
  doc.scenes.forEach((s, i) => {
    if (sceneOnly !== undefined && sceneOnly !== i) return;
    for (let f = 0; f < s.timeline.frameCount; f++) out.push({ tl: s.timeline, frame: f, scene: i });
  });
  return out;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D is not supported');
  return [canvas, ctx];
}

async function ready(doc: Doc): Promise<void> {
  await preloadImages(doc.library.filter((i): i is BitmapItem => i.kind === 'bitmap'));
}

/** Render one movie frame into a canvas at `scale`. */
export function drawMovieFrame(ctx: CanvasRenderingContext2D, doc: Doc, mf: MovieFrame, transparent = false, scale = 1, scaleY = scale): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(scale, 0, 0, scaleY, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, doc.width, doc.height);
  ctx.clip();
  renderScene(ctx, mf.tl, mf.frame, { doc }, !transparent);
  ctx.restore();
}

const pngBytes = (canvas: HTMLCanvasElement): Promise<Uint8Array> =>
  new Promise((resolve, reject) =>
    canvas.toBlob(async (b) => (b ? resolve(new Uint8Array(await b.arrayBuffer())) : reject(new Error('Could not encode PNG'))), 'image/png'),
  );

/** Pixels of one frame (for tests and the acceptance check). */
export async function framePixels(doc: Doc, mf: MovieFrame, transparent = false): Promise<ImageData> {
  await ready(doc);
  const [, ctx] = makeCanvas(doc.width, doc.height);
  drawMovieFrame(ctx, doc, mf, transparent);
  return ctx.getImageData(0, 0, doc.width, doc.height);
}

export async function exportPNG(doc: Doc, tl: Timeline, frame: number, opts: { transparent?: boolean; scale?: number } = {}): Promise<boolean> {
  await ready(doc);
  const s = opts.scale ?? 1;
  const [canvas, ctx] = makeCanvas(Math.round(doc.width * s), Math.round(doc.height * s));
  drawMovieFrame(ctx, doc, { tl, frame, scene: 0 }, opts.transparent, s);
  return saveBytes(await pngBytes(canvas), `${safeName(doc.name)}-${String(frame + 1).padStart(4, '0')}.png`, 'PNG image', ['png'], 'image/png');
}

export async function exportPNGSequence(doc: Doc, opts: { transparent?: boolean; scale?: number; scene?: number }, progress: Progress): Promise<boolean> {
  await ready(doc);
  const s = opts.scale ?? 1;
  const frames = movieFrames(doc, opts.scene);
  const [canvas, ctx] = makeCanvas(Math.round(doc.width * s), Math.round(doc.height * s));
  const base = safeName(doc.name);
  const files: ZipEntry[] = [];
  for (let i = 0; i < frames.length; i++) {
    drawMovieFrame(ctx, doc, frames[i], opts.transparent, s);
    files.push({ path: `${base}_${String(i + 1).padStart(4, '0')}.png`, data: await pngBytes(canvas) });
    progress((i + 1) / frames.length, `Frame ${i + 1} of ${frames.length}`);
    if (i % 8 === 0) await new Promise((r) => setTimeout(r));
  }
  // PNGs are already compressed: store them.
  return saveBytes(await writeZip(files, false), `${base}-png-sequence.zip`, 'ZIP archive', ['zip'], 'application/zip');
}

/** Export one frame as SVG, or every frame as numbered SVGs in a zip. */
export async function exportSVG(doc: Doc, opts: { frame?: { tl: Timeline; frame: number }; scene?: number; transparent?: boolean }, progress: Progress): Promise<boolean> {
  const { frameSVG } = await import('./svg');
  const base = safeName(doc.name);
  if (opts.frame) {
    const svg = frameSVG(doc, opts.frame.tl, opts.frame.frame, { transparent: opts.transparent });
    return saveBytes(textBytes(svg), `${base}-${String(opts.frame.frame + 1).padStart(4, '0')}.svg`, 'SVG image', ['svg'], 'image/svg+xml');
  }
  const frames = movieFrames(doc, opts.scene);
  const files: ZipEntry[] = [];
  for (let i = 0; i < frames.length; i++) {
    files.push({ path: `${base}_${String(i + 1).padStart(4, '0')}.svg`, data: textBytes(frameSVG(doc, frames[i].tl, frames[i].frame, { transparent: opts.transparent })) });
    progress((i + 1) / frames.length, `Frame ${i + 1} of ${frames.length}`);
    if (i % 8 === 0) await new Promise((r) => setTimeout(r));
  }
  return saveBytes(await writeZip(files, true), `${base}-svg-sequence.zip`, 'ZIP archive', ['zip'], 'application/zip');
}

export async function exportGIF(doc: Doc, opts: { transparent?: boolean; scale?: number; loop?: boolean; scene?: number }, progress: Progress): Promise<boolean> {
  await ready(doc);
  const s = opts.scale ?? 1;
  const w = Math.max(1, Math.round(doc.width * s));
  const h = Math.max(1, Math.round(doc.height * s));
  const [, ctx] = makeCanvas(w, h);
  const frames = movieFrames(doc, opts.scene);
  const out = [];
  for (let i = 0; i < frames.length; i++) {
    drawMovieFrame(ctx, doc, frames[i], opts.transparent, s);
    out.push({ data: ctx.getImageData(0, 0, w, h).data, delay: 1000 / doc.fps });
    progress(((i + 1) / frames.length) * 0.5, `Frame ${i + 1} of ${frames.length}`);
    if (i % 8 === 0) await new Promise((r) => setTimeout(r));
  }
  progress(0.6, 'Encoding GIF');
  await new Promise((r) => setTimeout(r));
  const bytes = encodeGif(w, h, out, { transparent: opts.transparent, loop: opts.loop });
  progress(1);
  return saveBytes(bytes, `${safeName(doc.name)}.gif`, 'GIF image', ['gif'], 'image/gif');
}

export async function exportSpriteSheet(doc: Doc, opts: { scene?: number; transparent?: boolean }): Promise<boolean> {
  await ready(doc);
  const frames = movieFrames(doc, opts.scene);
  const cols = Math.ceil(Math.sqrt(frames.length));
  const rows = Math.ceil(frames.length / cols);
  const k = Math.min(1, 16384 / (cols * doc.width), 16384 / (rows * doc.height));
  const fw = Math.floor(doc.width * k);
  const fh = Math.floor(doc.height * k);
  const [canvas, ctx] = makeCanvas(cols * fw, rows * fh);
  const [cell, cctx] = makeCanvas(fw, fh);
  const meta: { frames: { x: number; y: number; w: number; h: number }[]; fps: number } = { frames: [], fps: doc.fps };
  frames.forEach((mf, i) => {
    drawMovieFrame(cctx, doc, mf, opts.transparent, k);
    const x = (i % cols) * fw;
    const y = Math.floor(i / cols) * fh;
    ctx.drawImage(cell, x, y);
    meta.frames.push({ x, y, w: fw, h: fh });
  });
  const base = safeName(doc.name);
  const files: ZipEntry[] = [
    { path: `${base}-sheet.png`, data: await pngBytes(canvas) },
    { path: `${base}-sheet.json`, data: textBytes(JSON.stringify(meta, null, 1)) },
  ];
  return saveBytes(await writeZip(files, false), `${base}-spritesheet.zip`, 'ZIP archive', ['zip'], 'application/zip');
}

// ---------------------------------------------------------------------------
// Video with sound

interface MovieSound {
  item: SoundItem;
  at: number; // seconds from movie start
  loops: number;
  /** Seconds this instance plays for (cut short by a Stop keyframe). */
  length: number;
}

/**
 * Apply the Start and Stop sync modes to a list of frame sounds (seconds from
 * the start): Start sounds are skipped while the same sound is playing, Stop
 * keyframes cut the instances of their sound that are playing, and neither
 * plays itself. Returns what actually plays, and for how long.
 */
export function resolveSounds<T extends { item: SoundItem; at: number; loops: number; sync: FrameSound['sync'] }>(list: T[]): (T & { length: number })[] {
  const out: (T & { length: number })[] = [];
  for (const s of [...list].sort((a, b) => a.at - b.at)) {
    const playing = out.filter((o) => o.item.id === s.item.id && o.at <= s.at && o.at + o.length > s.at);
    if (s.sync === 'stop') {
      for (const o of playing) o.length = s.at - o.at;
      continue;
    }
    if (s.sync === 'start' && playing.length) continue;
    out.push({ ...s, length: s.item.duration * Math.max(1, s.loops) });
  }
  return out;
}

export function movieSounds(doc: Doc, sceneOnly?: number): MovieSound[] {
  const raw: { item: SoundItem; at: number; loops: number; sync: FrameSound['sync'] }[] = [];
  let offset = 0;
  doc.scenes.forEach((s, i) => {
    if (sceneOnly !== undefined && sceneOnly !== i) return;
    const tl = s.timeline;
    for (const l of tl.layers) {
      if (!layerVisible(tl, l) || l.type === 'guide') continue;
      for (const k of l.keyframes) {
        if (!k.sound) continue;
        const item = findItem(doc, k.sound.assetId);
        if (item?.kind === 'sound') raw.push({ item, at: (offset + k.frame) / doc.fps, loops: Math.max(1, k.sound.loops), sync: k.sound.sync });
      }
    }
    offset += tl.frameCount;
  });
  return resolveSounds(raw).map(({ item, at, loops, length }) => ({ item, at, loops, length }));
}

export function videoFormats(): { label: string; mime: string; ext: string }[] {
  if (typeof MediaRecorder === 'undefined') return [];
  const list = [
    { label: 'MP4 (H.264)', mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
    { label: 'MP4', mime: 'video/mp4', ext: 'mp4' },
    { label: 'WebM (VP9)', mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
    { label: 'WebM (VP8)', mime: 'video/webm;codecs=vp8,opus', ext: 'webm' },
    { label: 'WebM', mime: 'video/webm', ext: 'webm' },
  ];
  const seen = new Set<string>();
  return list.filter((f) => MediaRecorder.isTypeSupported(f.mime) && !seen.has(f.ext) && seen.add(f.ext));
}

/** Record the movie in real time with its soundtrack mixed in. */
export async function exportVideo(doc: Doc, opts: { format?: string; scene?: number; scale?: number }, progress: Progress, signal?: AbortSignal): Promise<boolean> {
  const formats = videoFormats();
  const fmt = formats.find((f) => f.ext === opts.format) ?? formats[0];
  if (!fmt) throw new Error('Video recording is not supported on this system');
  await ready(doc);
  const s = opts.scale ?? 1;
  const w = Math.round((doc.width * s) / 2) * 2;
  const h = Math.round((doc.height * s) / 2) * 2;
  const frames = movieFrames(doc, opts.scene);
  const [canvas, ctx] = makeCanvas(w, h);
  drawMovieFrame(ctx, doc, frames[0], false, s);

  const video = canvas.captureStream(0);
  const track = video.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  const ac = audioContext();
  await ac.resume();
  const dest = ac.createMediaStreamDestination();
  const sounds = movieSounds(doc, opts.scene);
  const buffers = await Promise.all(sounds.map((m) => getSound(m.item).catch(() => null)));
  const stream = new MediaStream([...video.getVideoTracks(), ...(sounds.length ? dest.stream.getAudioTracks() : [])]);
  const recorder = new MediaRecorder(stream, { mimeType: fmt.mime, videoBitsPerSecond: 10_000_000, audioBitsPerSecond: 192_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
  const sources: AudioBufferSourceNode[] = [];

  recorder.start(250);
  const t0 = ac.currentTime + 0.05;
  sounds.forEach((m, i) => {
    const buf = buffers[i];
    if (!buf) return;
    const src = ac.createBufferSource();
    src.buffer = buf;
    src.loop = m.loops > 1;
    src.connect(dest);
    src.start(t0 + m.at, 0, buf.duration * m.loops);
    sources.push(src);
  });
  const frameMs = 1000 / doc.fps;
  const start = performance.now() + 50;
  for (let i = 0; i < frames.length; i++) {
    if (signal?.aborted) break;
    const wait = start + i * frameMs - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    drawMovieFrame(ctx, doc, frames[i], false, s);
    track.requestFrame();
    progress((i + 1) / frames.length, `Recording frame ${i + 1} of ${frames.length}`);
  }
  await new Promise((r) => setTimeout(r, frameMs));
  recorder.stop();
  await stopped;
  sources.forEach((src) => {
    try {
      src.stop();
    } catch {
      // already ended
    }
  });
  stream.getTracks().forEach((t) => t.stop());
  if (signal?.aborted) return false;
  const bytes = new Uint8Array(await new Blob(chunks, { type: fmt.mime }).arrayBuffer());
  return saveBytes(bytes, `${safeName(doc.name)}.${fmt.ext}`, 'Video', [fmt.ext], fmt.mime.split(';')[0]);
}

// ---------------------------------------------------------------------------
// HTML5 Canvas publish: one self-contained HTML file with the runtime.

export function publishHTMLText(doc: Doc): string {
  const json = JSON.stringify(doc).replace(/</g, '\\u003c');
  const title = doc.name.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const runtime = playerSource.replace(/<\/script/gi, '<\\/script');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="CelLoop">
<title>${title}</title>
<style>
html,body{margin:0;height:100%;background:#222;display:flex;align-items:center;justify-content:center;overflow:hidden}
canvas{max-width:100vw;max-height:100vh;object-fit:contain;background:${doc.background}}
#play{position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.4);color:#fff;font:600 20px system-ui;cursor:pointer}
</style>
</head>
<body>
<canvas id="stage" width="${doc.width}" height="${doc.height}"></canvas>
<div id="play">Click to play with sound</div>
<script>${runtime}</script>
<script id="celloop-doc" type="application/json">${json}</script>
<script>
(function(){
  var doc = JSON.parse(document.getElementById('celloop-doc').textContent);
  var canvas = document.getElementById('stage');
  var player = CelLoopPlayer.mount(doc, canvas);
  var gate = document.getElementById('play');
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    var probe = new AC();
    if (probe.state === 'suspended') gate.style.display = 'flex';
    probe.close();
  } catch (e) {}
  gate.onclick = function(){ gate.style.display = 'none'; player.destroy(); player = CelLoopPlayer.mount(doc, canvas); };
})();
</script>
</body>
</html>
`;
}

export async function publishHTML(doc: Doc): Promise<boolean> {
  return saveBytes(textBytes(publishHTMLText(doc)), `${safeName(doc.name)}.html`, 'HTML page', ['html'], 'text/html');
}
