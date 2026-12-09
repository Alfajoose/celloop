// Frame-exact video export: every frame is rendered and handed to the
// WebCodecs encoder (no real-time recording), the soundtrack is mixed offline
// with sample accuracy, and Mediabunny writes the MP4, MOV or WebM file.

import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  Input,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
  type AudioCodec,
  type VideoCodec,
} from 'mediabunny';
import { drawMovieFrame, movieFrames, movieSounds } from './export';
import { getSound, preloadImages } from './media';
import type { BitmapItem, Doc } from './model';

export type Container = 'mp4' | 'mov' | 'webm';
export const CONTAINERS: Container[] = ['mp4', 'mov', 'webm'];
export type QualityLevel = 'very-low' | 'low' | 'medium' | 'high' | 'very-high';

export interface VideoSettings {
  container: Container;
  /** Output size in pixels (even numbers). */
  width: number;
  height: number;
  /** A quality level, or an exact bitrate in bits per second. */
  quality: QualityLevel | number;
  /** Movie frame range, 0-based and inclusive, across the chosen scenes. */
  start: number;
  end: number;
  audio: boolean;
  scene?: number;
  /** Seconds between key frames. */
  keyInterval?: number;
  /** Output frame rate; defaults to the document's. Frames are repeated or skipped to keep timing. */
  fps?: number;
  /** Keep the stage transparent (WebM with VP9 or VP8 only). */
  transparent?: boolean;
}

export interface EncodeResult {
  data: Uint8Array;
  videoCodec: VideoCodec;
  audioCodec: AudioCodec | null;
  frames: number;
  mime: string;
}

const VIDEO_CODECS: Record<Container, VideoCodec[]> = { mp4: ['avc', 'hevc', 'vp9', 'av1'], mov: ['avc', 'hevc'], webm: ['vp9', 'vp8', 'av1'] };
/** MOV carries uncompressed 16-bit PCM, as editing software prefers. */
const AUDIO_CODECS: Record<Container, AudioCodec[]> = { mp4: ['aac', 'opus'], mov: ['pcm-s16', 'aac'], webm: ['opus', 'vorbis'] };
const ALPHA_CODECS: VideoCodec[] = ['vp9', 'vp8'];

const MIME: Record<Container, string> = { mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };

/** Movie frame shown at each output frame when the output rate differs (repeats or skips frames). */
export function retime(count: number, fps: number, outFps: number): number[] {
  if (Math.abs(outFps - fps) < 1e-9) return [...Array(count).keys()];
  const n = Math.max(1, Math.round((count / fps) * outFps));
  return [...Array(n).keys()].map((j) => Math.min(count - 1, Math.floor(((j + 1e-6) * fps) / outFps)));
}
export const SAMPLE_RATE = 48000;

export const canEncode = (): boolean => typeof VideoEncoder !== 'undefined';

/** Which codecs this machine can encode for each container at the given size. */
export async function encoderSupport(width: number, height: number): Promise<Record<Container, { video: VideoCodec | null; audio: AudioCodec | null }>> {
  const out = {} as Record<Container, { video: VideoCodec | null; audio: AudioCodec | null }>;
  for (const c of CONTAINERS) {
    out[c] = {
      video: canEncode() ? await getFirstEncodableVideoCodec(VIDEO_CODECS[c], { width, height }) : null,
      audio: typeof AudioEncoder !== 'undefined' ? await getFirstEncodableAudioCodec(AUDIO_CODECS[c], { numberOfChannels: 2, sampleRate: SAMPLE_RATE }) : null,
    };
  }
  return out;
}

/** Output size for a preset: 'doc' keeps the stage size, a number is the target height. */
export function presetSize(doc: Doc, preset: 'doc' | number): { width: number; height: number } {
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  if (preset === 'doc') return { width: even(doc.width), height: even(doc.height) };
  return { width: even((preset * doc.width) / doc.height), height: even(preset) };
}

/** Mix the soundtrack for a frame range offline (sample-accurate). */
export async function mixSoundtrack(doc: Doc, start: number, end: number, scene?: number): Promise<AudioBuffer | null> {
  const sounds = movieSounds(doc, scene);
  if (!sounds.length) return null;
  const t0 = start / doc.fps;
  const duration = (end - start + 1) / doc.fps;
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * SAMPLE_RATE)), SAMPLE_RATE);
  let any = false;
  for (const s of sounds) {
    const buf = await getSound(s.item).catch(() => null);
    if (!buf) continue;
    const total = Math.min(buf.duration * s.loops, s.length);
    const rel = s.at - t0; // when it starts relative to the range
    if (rel >= duration || rel + total <= 0) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = s.loops > 1;
    src.connect(ctx.destination);
    const skip = Math.max(0, -rel);
    src.start(Math.max(0, rel), skip % buf.duration, total - skip);
    any = true;
  }
  return any ? ctx.startRendering() : null;
}

function slice(buf: AudioBuffer, from: number, to: number): AudioBuffer {
  const len = Math.max(1, to - from);
  const out = new AudioBuffer({ length: len, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
  for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(buf.getChannelData(c).subarray(from, from + len), c);
  return out;
}

const quality = (q: QualityLevel | number): Quality => new Quality(q);

/** Render and encode a frame range. Resolves with the finished file. */
export async function encodeMovie(doc: Doc, settings: VideoSettings, progress: (p: number, label?: string) => void, signal?: AbortSignal): Promise<EncodeResult> {
  if (!canEncode()) throw new Error('This system has no video encoder (WebCodecs)');
  const { width, height, container } = settings;
  const all = movieFrames(doc, settings.scene);
  const start = Math.max(0, Math.min(settings.start, all.length - 1));
  const end = Math.max(start, Math.min(settings.end, all.length - 1));
  const frames = all.slice(start, end + 1);

  const transparent = !!settings.transparent;
  if (transparent && container !== 'webm') throw new Error('Transparent video needs the WebM format');
  const videoCodec = await getFirstEncodableVideoCodec(transparent ? ALPHA_CODECS : VIDEO_CODECS[container], { width, height, quality: quality(settings.quality) });
  if (!videoCodec) throw new Error(`No ${transparent ? 'transparent ' : ''}${container.toUpperCase()} video encoder is available at ${width}×${height}`);
  const outFps = settings.fps && settings.fps > 0 ? settings.fps : doc.fps;
  const order = retime(frames.length, doc.fps, outFps);

  await preloadImages(doc.library.filter((i): i is BitmapItem => i.kind === 'bitmap'));
  progress(0, 'Mixing sound');
  const soundtrack = settings.audio ? await mixSoundtrack(doc, start, end, settings.scene) : null;
  const audioCodec = soundtrack ? await getFirstEncodableAudioCodec(AUDIO_CODECS[container], { numberOfChannels: 2, sampleRate: SAMPLE_RATE }) : null;
  if (soundtrack && !audioCodec) throw new Error(`No ${container.toUpperCase()} audio encoder is available; export without sound or choose another format`);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not supported');

  const output = new Output({
    format: container === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : container === 'mov' ? new MovOutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });
  const video = new CanvasSource(canvas, { codec: videoCodec, quality: quality(settings.quality), keyFrameInterval: settings.keyInterval ?? 2, alpha: transparent ? 'keep' : 'discard' });
  output.addVideoTrack(video, { frameRate: outFps });
  const audio = soundtrack && audioCodec ? new AudioBufferSource({ codec: audioCodec, quality: quality(settings.quality === 'very-low' || settings.quality === 'low' ? 'medium' : 'high') }) : null;
  if (audio) output.addAudioTrack(audio);
  await output.start();

  try {
    const dt = 1 / outFps;
    let audioPos = 0; // samples already handed to the encoder
    let drawn = -1;
    for (let i = 0; i < order.length; i++) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      // Sizes are rounded to even numbers, so stretch by that sub-pixel to fill the frame.
      if (order[i] !== drawn) drawMovieFrame(ctx, doc, frames[order[i]], transparent, width / doc.width, height / doc.height);
      drawn = order[i];
      await video.add(i * dt, dt);
      // Feed sound up to the end of this frame, one second at a time.
      if (audio && soundtrack) {
        const until = Math.min(soundtrack.length, Math.round((i + 1) * dt * SAMPLE_RATE));
        if (until - audioPos >= SAMPLE_RATE || i === order.length - 1) {
          await audio.add(slice(soundtrack, audioPos, until));
          audioPos = until;
        }
      }
      progress((i + 1) / order.length, `Encoding frame ${i + 1} of ${order.length}`);
    }
    if (audio && soundtrack && audioPos < soundtrack.length) await audio.add(slice(soundtrack, audioPos, soundtrack.length));
    progress(1, 'Finishing file');
    await output.finalize();
  } catch (err) {
    await output.cancel().catch(() => {});
    throw err;
  }
  const buffer = (output.target as BufferTarget).buffer;
  if (!buffer) throw new Error('The encoder produced no data');
  return { data: new Uint8Array(buffer), videoCodec, audioCodec, frames: order.length, mime: MIME[container] };
}

/** Read back an exported file (used to verify exports). */
export async function inspectMedia(data: Uint8Array): Promise<{ format: string; transparent: boolean; cornerAlpha: number | null; duration: number; videoCodec: string | null; width: number; height: number; frames: number; audioCodec: string | null; sampleRate: number }> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([data as BlobPart])) });
  const v = await input.getPrimaryVideoTrack();
  const a = await input.getPrimaryAudioTrack();
  // Alpha of the top-left pixel of the first frame (transparent videos).
  let cornerAlpha: number | null = null;
  if (v && (await v.canBeTransparent())) {
    const frame = await new CanvasSink(v, { alpha: true }).getCanvas(await v.getFirstTimestamp());
    const c = frame?.canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (c) cornerAlpha = c.getImageData(0, 0, 1, 1).data[3];
  }
  return {
    cornerAlpha,
    format: (await input.getFormat()).name,
    transparent: v ? await v.canBeTransparent() : false,
    duration: await input.computeDuration(),
    videoCodec: v?.codec ?? null,
    width: v?.displayWidth ?? 0,
    height: v?.displayHeight ?? 0,
    frames: v ? (await v.computePacketStats()).packetCount : 0,
    audioCodec: a?.codec ?? null,
    sampleRate: a?.sampleRate ?? 0,
  };
}
