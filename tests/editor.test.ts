import { describe, expect, it } from 'vitest';
import { App } from '../src/app';
import * as F from '../src/frames';
import { encodeGif } from '../src/gif';
import { analyse } from '../src/lipsync';
import { createDoc, keyframeAt, normalizeDoc, type Doc } from '../src/model';
import { sampleDoc } from '../src/sample';
import { docToFiles, filesToDoc } from '../src/storage';
import { readZip, writeZip } from '../src/zip';

const rect = (id: string, x: number) => ({ id, kind: 'rect' as const, x, y: 0, w: 10, h: 10, radius: 0, style: { stroke: '#000', strokeWidth: 1, fill: '#f00' } });

function appWith(doc: Doc = createDoc()): App {
  return new App([doc]);
}

describe('timeline frame commands', () => {
  it('F5 extends the exposure and pushes later keyframes along', () => {
    const app = appWith();
    const l = app.layer;
    l.keyframes.push({ frame: 10, elements: [], transform: l.keyframes[0].transform, tween: null });
    const before = app.timeline.frameCount;
    app.setFrame(5);
    F.insertFrames(app);
    F.insertFrames(app);
    expect(l.keyframes.map((k) => k.frame)).toEqual([0, 12]);
    expect(app.timeline.frameCount).toBe(before + 2);
  });

  it('F6 copies the drawing, F7 makes a blank keyframe, Shift+F6 clears', () => {
    const app = appWith();
    app.layer.keyframes[0].elements.push(rect('a', 0));
    app.setFrame(8);
    F.insertKeyframes(app, false);
    expect(keyframeAt(app.layer, 8)?.elements.length).toBe(1);
    app.setFrame(12);
    F.insertKeyframes(app, true);
    expect(keyframeAt(app.layer, 12)?.elements.length).toBe(0);
    F.clearKeyframes(app);
    expect(keyframeAt(app.layer, 12)).toBeUndefined();
  });

  it('every frame command is one undo step', () => {
    const app = appWith();
    app.setFrame(4);
    F.insertKeyframes(app, true);
    expect(app.layer.keyframes.length).toBe(2);
    app.undo();
    expect(app.layer.keyframes.length).toBe(1);
    app.redo();
    expect(app.layer.keyframes.length).toBe(2);
  });

  it('creates and removes a classic tween', () => {
    const app = appWith();
    app.layer.keyframes[0].elements.push(rect('a', 0));
    app.setFrame(10);
    F.insertKeyframes(app, false);
    app.setFrame(3);
    F.createTween(app, 'classic');
    expect(app.layer.keyframes[0].tween?.type).toBe('classic');
    F.removeTween(app);
    expect(app.layer.keyframes[0].tween).toBeNull();
  });

  it('copy and paste frames keeps the drawing', () => {
    const app = appWith();
    app.layer.keyframes[0].elements.push(rect('a', 0));
    app.s.frameSel = { layers: [app.layer.id], start: 0, end: 0 };
    F.copyFrames(app);
    expect(F.canPasteFrames()).toBe(true);
    app.s.frameSel = { layers: [app.layer.id], start: 20, end: 20 };
    app.setFrame(20);
    F.pasteFrames(app);
    expect(keyframeAt(app.layer, 20)?.elements.length).toBe(1);
  });
});

describe('symbols', () => {
  it('converts the selection to a graphic symbol with one instance', () => {
    const app = appWith();
    app.layer.keyframes[0].elements.push(rect('a', 100), rect('b', 140));
    app.selectAll();
    const sym = app.convertToSymbol('Head', 'graphic', 'center');
    expect(sym?.type).toBe('graphic');
    const els = app.layer.keyframes[0].elements;
    expect(els).toHaveLength(1);
    expect(els[0].kind === 'instance' && els[0].symbolId).toBe(sym?.id);
    app.undo();
    expect(app.layer.keyframes[0].elements).toHaveLength(2);
  });
});

describe('project package', () => {
  it('round-trips a document through the zip package', async () => {
    const doc = sampleDoc();
    doc.library.push({ id: 'snd1', kind: 'sound', name: 'Voice', folder: '', src: 'data:audio/wav;base64,UklGRg==', duration: 1, peaks: [0.5] });
    const zip = await writeZip(docToFiles(doc));
    const back = filesToDoc(await readZip(zip));
    expect(back.scenes).toEqual(normalizeDoc(JSON.parse(JSON.stringify(doc))).scenes);
    expect(back.library[0]).toMatchObject({ id: 'snd1', kind: 'sound', src: 'data:audio/wav;base64,UklGRg==' });
  });
});

describe('GIF encoder', () => {
  it('writes a valid animated GIF89a', () => {
    const w = 8;
    const h = 6;
    const frame = (r: number) => {
      const d = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < d.length; i += 4) d.set([r, (i / 4) * 5, 40, 255], i);
      return { data: d, delay: 1000 / 24 };
    };
    const gif = encodeGif(w, h, [frame(0), frame(200)], { loop: true });
    expect(String.fromCharCode(...gif.slice(0, 6))).toBe('GIF89a');
    expect(gif[6] | (gif[7] << 8)).toBe(w);
    expect(gif[gif.length - 1]).toBe(0x3b);
    // Two image descriptors.
    let images = 0;
    for (let i = 0; i < gif.length - 10; i++) if (gif[i] === 0x21 && gif[i + 1] === 0xf9) images++;
    expect(images).toBe(2);
  });
});

describe('auto lip-sync analysis', () => {
  it('rests in silence and opens the mouth on loud voiced sound', () => {
    const rate = 24000;
    const data = new Float32Array(rate); // 1 s
    for (let i = rate / 4; i < (rate * 3) / 4; i++) data[i] = 0.8 * Math.sin((i / rate) * 2 * Math.PI * 150);
    const buf = { sampleRate: rate, length: data.length, getChannelData: () => data } as unknown as AudioBuffer;
    const v = analyse(buf, 24, 24);
    expect(v[1]).toBe('rest');
    expect(v[22]).toBe('rest');
    expect(['A', 'O']).toContain(v[12]);
  });
});

describe('video export sizes', () => {
  it('keeps the stage aspect ratio and even dimensions', async () => {
    const { presetSize } = await import('../src/encode');
    const doc = createDoc();
    expect(presetSize(doc, 'doc')).toEqual({ width: 960, height: 540 });
    expect(presetSize(doc, 1080)).toEqual({ width: 1920, height: 1080 });
    doc.width = 1001;
    doc.height = 777;
    const s = presetSize(doc, 720);
    expect(s.height).toBe(720);
    expect(s.width % 2).toBe(0);
    expect(Math.abs(s.width / s.height - 1001 / 777)).toBeLessThan(0.01);
  });
});

describe('embedded media', () => {
  it('decodes data: URLs without fetch (blocked by the app CSP)', async () => {
    const { dataUrlBytes } = await import('../src/media');
    expect([...new Uint8Array(dataUrlBytes('data:audio/wav;base64,UklGRg=='))]).toEqual([82, 73, 70, 70]);
    expect([...new Uint8Array(dataUrlBytes('data:text/plain,hi%21'))]).toEqual([104, 105, 33]);
  });
});
