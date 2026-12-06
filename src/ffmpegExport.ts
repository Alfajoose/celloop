// FFmpeg export (ffmpeg.wasm, bundled so it works offline): formats the
// built-in WebCodecs encoder can't make — ProRes (including 4444 with
// transparency) for video editors, AVI, and high-quality palette GIFs.
// Frames come from the same renderer as every other export.

import { FFmpeg } from '@ffmpeg/ffmpeg';
// LGPL build of FFmpeg 5.1.4 made by scripts/build-ffmpeg-lgpl.sh (see THIRD_PARTY_NOTICES.md).
import coreURL from '../vendor/ffmpeg-core/ffmpeg-core.js?url';
import wasmURL from '../vendor/ffmpeg-core/ffmpeg-core.wasm?url';
import { mixSoundtrack, presetSize } from './encode';
import { drawMovieFrame, movieFrames, type Progress } from './export';
import { preloadImages } from './media';
import type { BitmapItem, Doc } from './model';

export type FFFormat = 'prores4444' | 'prores422' | 'avi' | 'gif';

export const FF_FORMATS: { id: FFFormat; label: string; ext: string; mime: string; alpha: boolean; audio: boolean }[] = [
  { id: 'prores4444', label: 'ProRes 4444 (.mov, keeps transparency)', ext: 'mov', mime: 'video/quicktime', alpha: true, audio: true },
  { id: 'prores422', label: 'ProRes 422 HQ (.mov)', ext: 'mov', mime: 'video/quicktime', alpha: false, audio: true },
  { id: 'avi', label: 'AVI (Motion JPEG)', ext: 'avi', mime: 'video/x-msvideo', alpha: false, audio: true },
  { id: 'gif', label: 'GIF (FFmpeg palette, best quality)', ext: 'gif', mime: 'image/gif', alpha: true, audio: false },
];

export interface FFSettings {
  format: FFFormat;
  /** 'doc' or an output height in pixels. */
  size: 'doc' | number;
  scene?: number;
  start: number;
  end: number;
  transparent: boolean;
  audio: boolean;
}

/** 16-bit stereo WAV of an AudioBuffer. */
export function wavBytes(buf: AudioBuffer): Uint8Array {
  const ch = Math.min(2, buf.numberOfChannels);
  const n = buf.length;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o: number, s: string) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  out.setUint32(4, 36 + n * ch * 2, true);
  w(8, 'WAVEfmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, ch, true);
  out.setUint32(24, buf.sampleRate, true);
  out.setUint32(28, buf.sampleRate * ch * 2, true);
  out.setUint16(32, ch * 2, true);
  out.setUint16(34, 16, true);
  w(36, 'data');
  out.setUint32(40, n * ch * 2, true);
  const data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, data[c][i]));
      out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  return new Uint8Array(out.buffer);
}

/** The FFmpeg arguments for a format (inputs: frames f%05d.png, optional audio.wav). */
export function ffmpegArgs(s: FFSettings, fps: number, hasAudio: boolean, out: string): string[] {
  const a = ['-framerate', String(fps), '-i', 'f%05d.png'];
  if (hasAudio) a.push('-i', 'audio.wav');
  switch (s.format) {
    case 'prores4444':
      a.push('-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', s.transparent ? 'yuva444p10le' : 'yuv444p10le', '-vendor', 'apl0');
      break;
    case 'prores422':
      a.push('-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', '-vendor', 'apl0');
      break;
    case 'avi':
      a.push('-c:v', 'mjpeg', '-q:v', '2', '-pix_fmt', 'yuvj420p');
      break;
    case 'gif':
      a.push('-filter_complex', `[0:v]split[a][b];[a]palettegen=stats_mode=full${s.transparent ? ':reserve_transparent=1' : ''}[p];[b][p]paletteuse=dither=sierra2_4a${s.transparent ? ':alpha_threshold=128' : ''}`, '-loop', '0');
      break;
  }
  if (hasAudio) a.push('-c:a', 'pcm_s16le', '-shortest');
  a.push('-y', out);
  return a;
}

const pngOf = (c: HTMLCanvasElement): Promise<Uint8Array> =>
  new Promise((res, rej) => c.toBlob(async (b) => (b ? res(new Uint8Array(await b.arrayBuffer())) : rej(new Error('Could not encode a frame'))), 'image/png'));

/** Render a frame range and encode it with FFmpeg. */
export async function ffmpegExport(doc: Doc, s: FFSettings, progress: Progress, signal?: AbortSignal): Promise<{ data: Uint8Array; ext: string; mime: string; frames: number; log: string[] }> {
  const fmt = FF_FORMATS.find((f) => f.id === s.format);
  if (!fmt) throw new Error(`Unknown format ${s.format}`);
  const transparent = s.transparent && fmt.alpha;
  const all = movieFrames(doc, s.scene);
  const start = Math.max(0, Math.min(s.start, all.length - 1));
  const end = Math.max(start, Math.min(s.end, all.length - 1));
  const frames = all.slice(start, end + 1);
  const { width, height } = presetSize(doc, s.size);

  const ff = new FFmpeg();
  const log: string[] = [];
  ff.on('log', ({ message }) => log.push(message) > 200 && log.shift());
  const abort = () => ff.terminate();
  signal?.addEventListener('abort', abort);
  const check = () => {
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
  };
  try {
    progress(0, 'Starting FFmpeg');
    await ff.load({ coreURL: new URL(coreURL, location.href).href, wasmURL: new URL(wasmURL, location.href).href });
    check();
    await preloadImages(doc.library.filter((i): i is BitmapItem => i.kind === 'bitmap'));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not supported');
    for (let i = 0; i < frames.length; i++) {
      check();
      drawMovieFrame(ctx, doc, frames[i], transparent, width / doc.width, height / doc.height);
      await ff.writeFile(`f${String(i).padStart(5, '0')}.png`, await pngOf(canvas));
      progress(((i + 1) / frames.length) * 0.4, `Rendering frame ${i + 1} of ${frames.length}`);
    }
    let hasAudio = false;
    if (s.audio && fmt.audio) {
      progress(0.4, 'Mixing sound');
      const track = await mixSoundtrack(doc, start, end, s.scene);
      if (track) {
        await ff.writeFile('audio.wav', wavBytes(track));
        hasAudio = true;
      }
    }
    check();
    const out = `out.${fmt.ext}`;
    ff.on('progress', ({ progress: p }) => progress(0.4 + 0.6 * Math.max(0, Math.min(1, p)), `Encoding with FFmpeg (${Math.round(Math.max(0, Math.min(1, p)) * 100)}%)`));
    const code = await ff.exec(ffmpegArgs({ ...s, transparent }, doc.fps, hasAudio, out));
    check();
    if (code !== 0) throw new Error(`FFmpeg failed: ${log.slice(-3).join(' ')}`);
    const data = (await ff.readFile(out)) as Uint8Array;
    progress(1, 'Done');
    return { data, ext: fmt.ext, mime: fmt.mime, frames: frames.length, log };
  } catch (err) {
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    throw err;
  } finally {
    signal?.removeEventListener('abort', abort);
    ff.terminate();
  }
}

/** Decode one frame of a file back to PNG with FFmpeg (used to verify exports). */
export async function ffmpegFramePNG(data: Uint8Array, ext: string, frame = 0): Promise<{ png: Uint8Array; info: string }> {
  const ff = new FFmpeg();
  const log: string[] = [];
  ff.on('log', ({ message }) => log.push(message));
  try {
    await ff.load({ coreURL: new URL(coreURL, location.href).href, wasmURL: new URL(wasmURL, location.href).href });
    await ff.writeFile(`in.${ext}`, data);
    const code = await ff.exec(['-i', `in.${ext}`, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-y', 'frame.png']);
    if (code !== 0) throw new Error(log.slice(-3).join(' '));
    return { png: (await ff.readFile('frame.png')) as Uint8Array, info: log.filter((l) => /Stream #|Duration/.test(l)).join('\n') };
  } finally {
    ff.terminate();
  }
}
