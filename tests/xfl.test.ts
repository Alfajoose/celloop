import { describe, expect, it } from 'vitest';
import type { BezierEl, InstanceEl, SymbolItem, TextEl } from '../src/model';
import { fromActionScript, loops, parseEdges, parseXML, xflToDoc } from '../src/xfl';

const enc = (s: string) => new TextEncoder().encode(s);

const DOM = `<?xml version="1.0" encoding="UTF-8"?>
<DOMDocument xmlns="http://ns.adobe.com/xfl/2008/" width="320" height="240" frameRate="30" backgroundColor="#336699">
  <symbols><Include href="Ball.xml"/></symbols>
  <timelines>
    <DOMTimeline name="Main">
      <layers>
        <DOMLayer name="Mask" layerType="mask" color="#FF0000">
          <frames><DOMFrame index="0" duration="10"><elements>
            <DOMShape><fills><FillStyle index="1"><SolidColor color="#000000"/></FillStyle></fills>
              <edges><Edge fillStyle1="1" edges="!0 0|2000 0!2000 0|2000 2000!2000 2000|0 2000!0 2000|0 0"/></edges></DOMShape>
          </elements></DOMFrame></frames>
        </DOMLayer>
        <DOMLayer name="Ball" parentLayerIndex="0">
          <frames>
            <DOMFrame index="0" duration="5" tweenType="motion" acceleration="-50" motionTweenRotate="clockwise" name="start">
              <Actionscript><script><![CDATA[stop();
gotoAndPlay("start");]]></script></Actionscript>
              <elements><DOMSymbolInstance libraryItemName="Shapes/Ball" name="ball1">
                <matrix><Matrix tx="10" ty="20"/></matrix>
                <transformationPoint><Point x="5" y="5"/></transformationPoint>
                <color><Color alphaMultiplier="0.5"/></color>
                <filters><DropShadowFilter angle="90" distance="4" blurX="8" blurY="8"/></filters>
              </DOMSymbolInstance></elements>
            </DOMFrame>
            <DOMFrame index="5" duration="5"><elements><DOMSymbolInstance libraryItemName="Shapes/Ball">
                <matrix><Matrix a="2" d="2" tx="100" ty="20"/></matrix>
              </DOMSymbolInstance></elements></DOMFrame>
          </frames>
        </DOMLayer>
        <DOMLayer name="Text">
          <frames><DOMFrame index="0"><elements>
            <DOMStaticText left="1" width="100" height="20"><matrix><Matrix tx="50" ty="60"/></matrix>
              <textRuns><DOMTextRun><characters>Hi&#xD;there</characters>
                <textAttrs><DOMTextAttrs face="Georgia-Bold" size="18" fillColor="#112233"/></textAttrs></DOMTextRun></textRuns>
            </DOMStaticText>
          </elements></DOMFrame></frames>
        </DOMLayer>
      </layers>
    </DOMTimeline>
  </timelines>
</DOMDocument>`;

const BALL = `<DOMSymbolItem xmlns="http://ns.adobe.com/xfl/2008/" name="Shapes/Ball" symbolType="graphic">
  <timeline><DOMTimeline name="Ball"><layers><DOMLayer name="Layer 1"><frames><DOMFrame index="0"><elements>
    <DOMShape>
      <fills><FillStyle index="1"><RadialGradient><matrix><Matrix a="0.01" d="0.01" tx="5" ty="5"/></matrix>
        <GradientEntry color="#FFFFFF" ratio="0"/><GradientEntry color="#FF0000" ratio="1" alpha="0.5"/></RadialGradient></FillStyle></fills>
      <strokes><StrokeStyle index="1"><SolidStroke weight="2" caps="none"><fill><SolidColor color="#00FF00"/></fill></SolidStroke></StrokeStyle></strokes>
      <edges>
        <Edge fillStyle0="1" strokeStyle="1" edges="!0 0[100 0 200 0!200 0|200 200"/>
        <Edge fillStyle0="1" strokeStyle="1" edges="!200 200|0 200!0 200|0 0"/>
      </edges>
    </DOMShape>
  </elements></DOMFrame></frames></DOMLayer></layers></DOMTimeline></timeline>
</DOMSymbolItem>`;

describe('FLA / XFL import', () => {
  it('reads XML with namespaces, entities and CDATA', () => {
    const r = parseXML('<a:x b:k="1 &amp; 2"><y><![CDATA[<raw>]]></y>t&lt;</a:x>');
    const x = r.c[0];
    expect(x.name).toBe('x');
    expect(x.a.k).toBe('1 & 2');
    expect(x.c[0].t).toBe('<raw>');
    expect(x.t).toBe('t<');
  });

  it('decodes edge strings in twips and hex fixed point', () => {
    const s = parseEdges('!20 40|#14.00 40[0 0 -20 0S2');
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ x0: 1, y0: 2, x1: 1, y1: 2 });
    expect(s[1]).toMatchObject({ cx: 0, cy: 0, x1: -1, y1: 0 });
    // A square given edge by edge closes into one loop.
    expect(loops(parseEdges('!0 0|20 0!20 0|20 20!20 20|0 20!0 20|0 0'))).toHaveLength(1);
  });

  it('builds the document: scenes, symbols, fills, strokes, tweens, masks, text and scripts', async () => {
    const files = new Map([
      ['My Movie/DOMDocument.xml', enc(DOM)],
      ['My Movie/LIBRARY/Ball.xml', enc(BALL)],
    ]);
    const { doc, notes } = await xflToDoc(files, 'My Movie.fla');
    expect(doc).toMatchObject({ name: 'My Movie', width: 320, height: 240, fps: 30, background: '#336699' });
    expect(notes).toEqual([]);
    const tl = doc.scenes[0].timeline;
    expect(doc.scenes[0].name).toBe('Main');
    expect(tl.frameCount).toBe(10);
    // Animate lists layers top first; CelLoop keeps them bottom first.
    expect(tl.layers.map((l) => l.name)).toEqual(['Text', 'Ball', 'Mask']);
    const [text, ball, mask] = tl.layers;
    expect(mask.type).toBe('mask');
    expect(ball.maskId).toBe(mask.id);

    const sym = doc.library.find((i) => i.kind === 'symbol') as SymbolItem;
    expect(sym).toMatchObject({ name: 'Ball', folder: 'Shapes', type: 'graphic' });
    const [fill, stroke] = sym.timeline.layers[0].keyframes[0].elements as BezierEl[];
    expect(fill.closed).toBe(true);
    expect(fill.nodes).toHaveLength(4); // the curved top edge keeps its handles
    expect(fill.style.fill).toMatchObject({ type: 'radial', cx: 5, cy: 5, stops: [{ color: '#ffffff' }, { color: '#ff000080' }] });
    expect(stroke.style).toMatchObject({ stroke: '#00ff00', strokeWidth: 2, cap: 'butt', fill: null });

    const k0 = ball.keyframes[0];
    expect(k0.tween).toMatchObject({ type: 'classic', ease: 'easeIn', spins: 1 });
    expect(k0.label).toBe('start');
    expect(k0.script).toBe('stop();\ngotoAndPlay("start");');
    const i0 = k0.elements[0] as InstanceEl;
    const i1 = ball.keyframes[1].elements[0] as InstanceEl;
    // Same id in both keyframes, so the classic tween pairs them.
    expect(i1.id).toBe(i0.id);
    expect(i0).toMatchObject({ instanceName: 'ball1', fx: { alpha: 0.5 } });
    expect(i0.tf).toMatchObject({ x: 10, y: 20, px: 5, py: 5 });
    expect(i0.filters?.[0]).toMatchObject({ kind: 'shadow', angle: 90, distance: 4, blur: 4 });
    expect(i1.tf).toMatchObject({ sx: 2, sy: 2 });

    const t = text.keyframes[0].elements[0] as TextEl;
    expect(t).toMatchObject({ text: 'Hi\nthere', font: 'Georgia', bold: true, size: 18, color: '#112233', x: 3, y: 2, tf: { x: 50, y: 60 } });
  });

  it('keeps simple ActionScript and comments out the rest', () => {
    expect(fromActionScript('this.stop();\n// done')).toEqual({ script: 'stop();', whole: true });
    expect(fromActionScript('MovieClip(root).gotoAndStop(3)')).toEqual({ script: 'root.gotoAndStop(3);', whole: true });
    const r = fromActionScript('stop();\nbtn.addEventListener(MouseEvent.CLICK, go);');
    expect(r.whole).toBe(false);
    expect(r.script.startsWith('stop();\n// ActionScript from Animate (not run):\n// stop();')).toBe(true);
  });

  it('explains files that are not XFL', async () => {
    await expect(xflToDoc(new Map([['a.txt', enc('x')]]))).rejects.toThrow(/DOMDocument\.xml/);
  });
});
