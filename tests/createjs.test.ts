import { describe, expect, it } from 'vitest';
import { createJSFiles, elementProps, matrixProps, shapeGraphics, translateToCreateJS } from '../src/createjs';
import { elementMatrix } from '../src/evaluate';
import { mul, type Mat } from '../src/geometry';
import { createDoc, defaultTween, etf, normalizeDoc, type Doc, type Element, type ShapeEl, type SymbolItem } from '../src/model';
import { sampleDoc } from '../src/sample';

const rect = (id: string, x: number, more: Partial<ShapeEl> = {}): Element =>
  ({ id, kind: 'rect', x, y: 0, w: 10, h: 20, radius: 0, style: { stroke: '#000000', strokeWidth: 2, fill: '#ff0000' }, ...more }) as Element;

const inst = (id: string, symbolId: string, tf = etf(), more: Record<string, unknown> = {}): Element =>
  ({ id, kind: 'instance', symbolId, loop: 'loop', firstFrame: 0, fx: { alpha: 1, brightness: 0, tint: null, tintAmount: 0 }, tf, ...more }) as Element;

function symbol(id: string, name: string, type: SymbolItem['type'], frames: number, elements: Element[][]): SymbolItem {
  return {
    id,
    kind: 'symbol',
    name,
    type,
    folder: '',
    timeline: {
      frameCount: frames,
      layers: [
        {
          id: `${id}_l`,
          name: 'Layer',
          type: 'normal',
          visible: true,
          locked: false,
          outline: false,
          color: '#fff',
          folderId: null,
          maskId: null,
          parentId: null,
          keyframes: elements.map((els, i) => ({ frame: i, elements: els, transform: { x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 }, tween: null })),
        },
      ],
    },
  };
}

function docWith(elements: Element[], frames = 10, extra: Partial<Doc> = {}): Doc {
  const d = createDoc('Test Movie');
  d.scenes[0].timeline.frameCount = frames;
  d.scenes[0].timeline.layers[0].keyframes[0].elements = elements;
  return normalizeDoc({ ...d, ...extra });
}

const close = (a: Mat, b: Mat) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9));

/** The matrix EaselJS builds from display object properties (Matrix2D.appendTransform). */
function easelMatrix(p: Record<string, number>): Mat {
  const r = (p.rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  let m: Mat;
  if (p.skewX || p.skewY) {
    const kx = (p.skewX * Math.PI) / 180;
    const ky = (p.skewY * Math.PI) / 180;
    m = mul([Math.cos(ky), Math.sin(ky), -Math.sin(kx), Math.cos(kx), p.x, p.y], [cos * p.scaleX, sin * p.scaleX, -sin * p.scaleY, cos * p.scaleY, 0, 0]);
  } else m = [cos * p.scaleX, sin * p.scaleX, -sin * p.scaleY, cos * p.scaleY, p.x, p.y];
  m[4] -= p.regX * m[0] + p.regY * m[2];
  m[5] -= p.regX * m[1] + p.regY * m[3];
  return m;
}

describe('CreateJS publish: transforms', () => {
  it('reproduces any matrix exactly, including skew and flips', () => {
    for (const m of [
      [1, 0, 0, 1, 5, 6],
      [0.5, 0.8, -0.3, 1.2, 10, -4],
      [-1, 0, 0, 1, 3, 3],
      [0.7, 0.7, 0.7, -0.7, 0, 0],
    ] as Mat[])
      close(easelMatrix(matrixProps(m)), m);
  });

  it('maps an element transform with pivot to rotation/scale/registration that tween linearly', () => {
    const tf = { ...etf(40, 30), r: 30, sx: 1.5, sy: 0.5, px: 12, py: 8 };
    const outer: Mat = [2, 0, 0, 2, 100, 50];
    const p = elementProps(outer, tf);
    expect(p.rotation).toBeCloseTo(30);
    expect(p.scaleX).toBeCloseTo(3);
    expect([p.regX, p.regY]).toEqual([12, 8]);
    close(easelMatrix(p), mul(outer, elementMatrix(tf)));
    // Skewed elements fall back to an exact decomposition.
    const sk = { ...tf, kx: 20 };
    close(easelMatrix(elementProps(outer, sk)), mul(outer, elementMatrix(sk)));
  });
});

describe('CreateJS publish: translation', () => {
  it('turns a vector shape into EaselJS Graphics calls', () => {
    const g = shapeGraphics(rect('a', 5) as ShapeEl);
    expect(g).toBe('new cjs.Graphics().f("#ff0000").s("#000000").ss(2,"round","round").mt(5,0).lt(15,0).lt(15,20).lt(5,20).cp()');
    const grad = shapeGraphics(rect('b', 0, { style: { stroke: '#000000', strokeWidth: 0, fill: { type: 'linear', angle: 0, stops: [{ offset: 0, color: '#fff' }, { offset: 1, color: '#000' }] } } }) as ShapeEl);
    expect(grad).toContain('.lf(["#fff","#000"],[0,1],0,10,10,10)');
    expect(grad).not.toContain('.s(');
    const pressure = shapeGraphics({ id: 'p', kind: 'path', pts: [0, 0, 10, 0, 20, 5], widths: [2, 4, 2], closed: false, style: { stroke: '#123456', strokeWidth: 1, fill: null } });
    expect(pressure.startsWith('new cjs.Graphics().f("#123456").mt(')).toBe(true);
  });

  it('writes a classic tween as a TweenJS Tween.to with the matching ease', () => {
    const d = docWith([rect('a', 0)], 20);
    const l = d.scenes[0].timeline.layers[0];
    l.keyframes[0].tween = defaultTween('classic', 'easeIn');
    l.keyframes.push({ frame: 12, elements: [{ ...rect('a', 0), tf: { ...etf(100, 40), r: 90 } }], transform: l.keyframes[0].transform, tween: null });
    const { project, report } = translateToCreateJS(d);
    expect(project).toContain('.to({x:100,y:40,rotation:90},12,cjs.Ease.quadIn)');
    expect(report).toEqual([]);
  });

  it('bakes what TweenJS cannot express and says so in the report', () => {
    const d = docWith([rect('a', 0)], 20);
    const l = d.scenes[0].timeline.layers[0];
    l.keyframes[0].tween = defaultTween('shape');
    l.keyframes.push({ frame: 10, elements: [{ ...rect('a', 50), h: 60 } as Element], transform: l.keyframes[0].transform, tween: null });
    const { project, report } = translateToCreateJS(d);
    expect(report.some((r) => r.startsWith('Shape tweens and motion-path tweens are baked'))).toBe(true);
    expect((project.match(/\.wait\(1\)/g) ?? []).length).toBeGreaterThanOrEqual(9);
  });

  it('plays graphic symbols synched with the instance start frame and loop', () => {
    const dot = symbol('s_dot', 'Dot', 'graphic', 4, [[rect('d', 0)], [rect('d', 2)], [rect('d', 4)], [rect('d', 6)]]);
    const d = docWith([inst('i1', 's_dot', etf(10, 10), { firstFrame: 2, loop: 'once' })], 8, { library: [dot] } as Partial<Doc>);
    const { project } = translateToCreateJS(d);
    expect(project).toContain('(lib.Dot = function(mode, startPosition, loop)');
    expect(project).toContain('new lib.Dot("synched", 2, 0)');
    expect(project).toMatch(/startPosition:2\}?[,}]/);
  });

  it('wires buttons with ButtonHelper, a hit area and the click script', () => {
    const btn = symbol('s_btn', 'Go Button', 'button', 4, [[rect('b', 0)], [rect('b', 0)], [rect('b', 0)], [rect('b', 0, { w: 40 })]]);
    const d = docWith([inst('b1', 's_btn', etf(), { instanceName: 'go', onClick: 'gotoAndStop(5);' })], 8, { library: [btn] } as Partial<Doc>);
    const { project } = translateToCreateJS(d);
    expect(project).toContain('this.go = new lib.GoButton("independent", 0, -1);');
    expect(project).toContain('cl.button(this, this.go, new lib.GoButton("independent", 0, -1), 3, 4, function(owner) {');
    expect(project).toContain('gotoAndStop(5);');
  });

  it('never names objects after MovieClip properties', () => {
    const d = docWith([rect('a', 0)], 4);
    const tl = d.scenes[0].timeline;
    tl.layers.push({ ...tl.layers[0], id: 'mask1', name: 'Mask', type: 'mask', keyframes: [{ ...tl.layers[0].keyframes[0], elements: [rect('m', 0)] }] });
    tl.layers[0].maskId = 'mask1';
    const sym = symbol('s', 'Thing', 'movieclip', 1, [[rect('t', 0)]]);
    tl.layers[0].keyframes[0].elements.push(inst('i', 's', etf(), { instanceName: 'mask' }));
    const { project } = translateToCreateJS(normalizeDoc({ ...d, library: [sym] }));
    expect(project).not.toMatch(/this\.mask = /);
    expect(project).toContain('this.maskShape = new cjs.Shape();');
    expect(project).toContain('.name = "mask";');
  });

  it('composites soft masks and draws 3D clips in perspective', () => {
    const d = docWith([rect('a', 0)], 4);
    const tl = d.scenes[0].timeline;
    tl.layers.push({ ...tl.layers[0], id: 'soft1', name: 'Soft', type: 'mask', softMask: true, keyframes: [{ ...tl.layers[0].keyframes[0], elements: [rect('m', 0)] }] });
    tl.layers[0].maskId = 'soft1';
    const sym = symbol('s', 'Card', 'movieclip', 1, [[rect('t', 0)]]);
    tl.layers[0].keyframes[0].elements.push(inst('i', 's', etf(50, 50), { d3: { rx: 30, ry: 20, z: 40 } }));
    const { project, report } = translateToCreateJS(normalizeDoc({ ...d, library: [sym] }));
    expect(project).toMatch(/cl\.sm\(this\.softMasked\d*, this\.softMask\d*\);/);
    expect(project).not.toContain('.mask = this.');
    expect(project).toMatch(/cl\.p3\(this\.instance\d*\);/);
    expect(project).toMatch(/clQ2x:/);
    expect(report.join()).toContain('perspective');
    expect(() => new Function(project)).not.toThrow();
  });

  it('keeps syntax errors in scripts from breaking the whole file', () => {
    const d = docWith([], 4);
    d.scenes[0].timeline.layers[0].keyframes[0].script = 'stop(;';
    const { project, report } = translateToCreateJS(d);
    expect(project).toContain('cl.bad(');
    expect(report.some((r) => r.includes('syntax errors'))).toBe(true);
    expect(() => new Function(project)).not.toThrow();
  });

  it('produces the full publish folder with the bundled CreateJS library', () => {
    const { files } = createJSFiles(sampleDoc());
    const paths = files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(['index.html', 'project.js', 'libs/createjs.min.js', 'libs/LICENSE-createjs.txt', 'compatibility-report.txt']));
    const index = new TextDecoder().decode(files.find((f) => f.path === 'index.html')?.data);
    expect(index).toContain('<script src="libs/createjs.min.js"></script>');
    expect(index).not.toMatch(/https?:\/\//);
    const lib = new TextDecoder().decode(files.find((f) => f.path === 'libs/createjs.min.js')?.data);
    expect(lib).toContain('MovieClip');
    expect(lib).toContain('LoadQueue');
    // The generated project parses.
    expect(() => new Function(new TextDecoder().decode(files.find((f) => f.path === 'project.js')?.data))).not.toThrow();
  });
});
