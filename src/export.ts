import type { Doc } from './model';
import { drawFrame } from './render';
import { download, safeName } from './storage';

function frameCanvas(doc: Doc): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = doc.width;
  canvas.height = doc.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not supported');
  return [canvas, ctx];
}

const toBlob = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), 'image/png'),
  );

export async function exportPNG(doc: Doc, frame: number): Promise<void> {
  const [canvas, ctx] = frameCanvas(doc);
  drawFrame(ctx, doc, frame);
  download(await toBlob(canvas), `${safeName(doc.name)}-frame${frame + 1}.png`);
}

/** All frames in a grid, left-to-right, top-to-bottom. */
export async function exportSpriteSheet(doc: Doc): Promise<void> {
  const cols = Math.ceil(Math.sqrt(doc.frameCount));
  const rows = Math.ceil(doc.frameCount / cols);
  const maxSide = 16384;
  const k = Math.min(1, maxSide / (cols * doc.width), maxSide / (rows * doc.height));
  const fw = Math.floor(doc.width * k);
  const fh = Math.floor(doc.height * k);
  const canvas = document.createElement('canvas');
  canvas.width = cols * fw;
  canvas.height = rows * fh;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not supported');
  for (let f = 0; f < doc.frameCount; f++) {
    ctx.setTransform(k, 0, 0, k, (f % cols) * fw, Math.floor(f / cols) * fh);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, doc.width, doc.height);
    ctx.clip();
    drawFrame(ctx, doc, f);
    ctx.restore();
  }
  download(await toBlob(canvas), `${safeName(doc.name)}-sheet-${cols}x${rows}-${fw}x${fh}.png`);
}

/** Record the animation to WebM in real time with MediaRecorder. */
export async function exportWebM(doc: Doc, onProgress: (p: number) => void): Promise<void> {
  if (typeof MediaRecorder === 'undefined') throw new Error('Video recording is not supported in this browser');
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) =>
    MediaRecorder.isTypeSupported(m),
  );
  if (!mime) throw new Error('WebM recording is not supported in this browser');

  const [canvas, ctx] = frameCanvas(doc);
  drawFrame(ctx, doc, 0);
  const stream = canvas.captureStream(doc.fps);
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));

  recorder.start();
  const frameMs = 1000 / doc.fps;
  const t0 = performance.now();
  for (let f = 0; f < doc.frameCount; f++) {
    drawFrame(ctx, doc, f);
    onProgress((f + 1) / doc.frameCount);
    // Wait for this frame's slot in wall-clock time.
    const wait = t0 + (f + 1) * frameMs - performance.now();
    await new Promise((r) => setTimeout(r, Math.max(0, wait)));
  }
  recorder.stop();
  await stopped;
  stream.getTracks().forEach((t) => t.stop());
  download(new Blob(chunks, { type: 'video/webm' }), `${safeName(doc.name)}.webm`);
}
