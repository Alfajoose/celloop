// Frame-exact video export: every frame is rendered and handed to the
// WebCodecs encoder (no real-time recording), the soundtrack is mixed offline
// with sample accuracy, and Mediabunny writes the MP4 or WebM file.

import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSource,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  Input,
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

export type Container = 'mp4' | 'webm';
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
}

export interface EncodeResult {
  data: Uint8Array;
  videoCodec: VideoCodec;
  audioCodec: AudioCodec | null;
  frames: number;
  mime: string;
}

const VIDEO_CODECS: Record<Container, VideoCodec[]> = { mp4: ['avc', 'hevc', 'vp9', 'av1'], webm: ['vp9', 'vp8', 'av1'] };
const AUDIO_CODECS: Record<Container, AudioCodec[]> = { mp4: ['aac', 'opus'], webm: ['opus', 'vorbis'] };
export const SAMPLE_RATE = 48000;

export const canEncode = (): boolean => typeof VideoEncoder !== 'undefined';

/** Which codecs this machine can encode for each container at the given size. */
export async function encoderSupport(width: number, height: number): Promise<Record<Container, { video: VideoCodec | null; audio: AudioCodec | null }>> {
  const out = {} as Record<Container, { video: VideoCodec | null; audio: AudioCodec | null }>;
  for (const c of ['mp4', 'webm'] as Container[]) {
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
    const total = buf.duration * s.loops;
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

  const videoCodec = await getFirstEncodableVideoCodec(VIDEO_CODECS[container], { width, height, quality: quality(settings.quality) });
  if (!videoCodec) throw new Error(`No ${container.toUpperCase()} video encoder is available at ${width}×${height}`);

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
    format: container === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });
  const video = new CanvasSource(canvas, { codec: videoCodec, quality: quality(settings.quality), keyFrameInterval: settings.keyInterval ?? 2 });
  output.addVideoTrack(video, { frameRate: doc.fps });
  const audio = soundtrack && audioCodec ? new AudioBufferSource({ codec: audioCodec, quality: quality(settings.quality === 'very-low' || settings.quality === 'low' ? 'medium' : 'high') }) : null;
  if (audio) output.addAudioTrack(audio);
  await output.start();

  try {
    const dt = 1 / doc.fps;
    let audioPos = 0; // samples already handed to the encoder
    for (let i = 0; i < frames.length; i++) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      // Sizes are rounded to even numbers, so stretch by that sub-pixel to fill the frame.
      drawMovieFrame(ctx, doc, frames[i], false, width / doc.width, height / doc.height);
      await video.add(i * dt, dt);
      // Feed sound up to the end of this frame, one second at a time.
      if (audio && soundtrack) {
        const until = Math.min(soundtrack.length, Math.round((i + 1) * dt * SAMPLE_RATE));
        if (until - audioPos >= SAMPLE_RATE || i === frames.length - 1) {
          await audio.add(slice(soundtrack, audioPos, until));
          audioPos = until;
        }
      }
      progress((i + 1) / frames.length, `Encoding frame ${i + 1} of ${frames.length}`);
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
  return { data: new Uint8Array(buffer), videoCodec, audioCodec, frames: frames.length, mime: container === 'mp4' ? 'video/mp4' : 'video/webm' };
}

/** Read back an exported file (used to verify exports). */
export async function inspectMedia(data: Uint8Array): Promise<{ duration: number; videoCodec: string | null; width: number; height: number; frames: number; audioCodec: string | null; sampleRate: number }> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([data as BlobPart])) });
  const v = await input.getPrimaryVideoTrack();
  const a = await input.getPrimaryAudioTrack();
  return {
    duration: await input.computeDuration(),
    videoCodec: v?.codec ?? null,
    width: v?.displayWidth ?? 0,
    height: v?.displayHeight ?? 0,
    frames: v ? (await v.computePacketStats()).packetCount : 0,
    audioCodec: a?.codec ?? null,
    sampleRate: a?.sampleRate ?? 0,
  };
}
