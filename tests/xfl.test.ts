import { describe, expect, it } from 'vitest';
import type { BezierEl, InstanceEl, SymbolItem, TextEl } from '../src/model';
import { resolveLayer } from '../src/evaluate';
import { fromActionScript, loops, motionCurves, parseEdges, parseXML, xflToDoc } from '../src/xfl';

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
    // acceleration -50: starts fast, half strength (an exact cubic Bezier).
    expect(k0.tween).toMatchObject({ type: 'classic', ease: 'custom', spins: 1 });
    expect(k0.tween?.curve.map((v) => Math.round(v * 1000) / 1000)).toEqual([0.333, 0.5, 0.667, 0.833]);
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

  it('turns CC motion tweens into keyframes', async () => {
    const kf = (t: number, v: number) => `<Keyframe anchor="0,${v}" next="0,${v}" previous="0,${v}" roving="0" timevalue="${t}"/>`;
    const prop = (id: string, ...k: string[]) => `<Property enabled="1" id="${id}" ignoreTimeMap="0">${k.join('')}</Property>`;
    const dom = `<DOMDocument xmlns="http://ns.adobe.com/xfl/2008/" width="200" height="200" frameRate="24">
      <symbols><Include href="Ball.xml"/></symbols>
      <timelines><DOMTimeline name="Scene 1"><layers><DOMLayer name="L" animationType="motion object"><frames>
        <DOMFrame index="0" duration="11" tweenType="motion object" isMotionObject="true">
          <motionObjectXML><AnimationCore TimeScale="24000" Version="1" duration="11000"><TimeMap strength="0" type="Quadratic"/>
            <PropertyContainer id="headContainer"><PropertyContainer id="Basic_Motion">
              ${prop('Motion_X', kf(0, 0), kf(5000, 50), kf(10000, 50))}${prop('Motion_Y', kf(0, 0), kf(5000, 0), kf(10000, 20))}${prop('Rotation_Z', kf(0, 0), kf(10000, 90))}
            </PropertyContainer><PropertyContainer id="Colors">${prop('Alpha_Amount', kf(0, 100), kf(10000, 0))}</PropertyContainer></PropertyContainer>
          </AnimationCore></motionObjectXML>
          <elements><DOMSymbolInstance libraryItemName="Shapes/Ball"><matrix><Matrix tx="10" ty="20"/></matrix></DOMSymbolInstance></elements>
        </DOMFrame></frames></DOMLayer></layers></DOMTimeline></timelines></DOMDocument>`;
    const { doc, notes } = await xflToDoc(new Map([['DOMDocument.xml', enc(dom)], ['LIBRARY/Ball.xml', enc(BALL)]]));
    expect(notes).toEqual([]);
    const layer = doc.scenes[0].timeline.layers[0];
    // Linear curves: keyframes where any property has one, joined by linear classic tweens.
    expect(layer.keyframes.map((k) => k.frame)).toEqual([0, 5, 10]);
    expect(layer.keyframes[0].tween).toMatchObject({ type: 'classic', ease: 'linear' });
    const at = (f: number) => resolveLayer(layer, f).elements[0] as InstanceEl;
    expect(at(5).tf).toMatchObject({ x: 60, y: 20, r: 45 });
    expect(at(10).tf).toMatchObject({ x: 60, y: 40, r: 90 });
    expect(at(10).fx.alpha).toBe(0);
    expect(at(2).tf?.x).toBeCloseTo(30);
  });

  it('moves along a curved motion path at constant speed', () => {
    // Values Animate published for this path (a real file, checked against its SWF).
    const ac = parseXML(`<AnimationCore TimeScale="24000" duration="510000"><TimeMap strength="0" type="Quadratic"/>
      <PropertyContainer id="headContainer"><PropertyContainer id="Basic_Motion">
        <Property id="Motion_X"><Keyframe anchor="0,0" next="169497,-726.4" previous="0,0" timevalue="0"/><Keyframe anchor="0,-588.05" next="0,-588.05" previous="-169496,-487.65" timevalue="509000"/></Property>
        <Property id="Motion_Y"><Keyframe anchor="0,0" next="169497,-172.05" previous="0,0" timevalue="0"/><Keyframe anchor="0,-372.05" next="0,-372.05" previous="-169496,-208" timevalue="509000"/></Property>
      </PropertyContainer></PropertyContainer></AnimationCore>`);
    const m = motionCurves(ac.c[0], 510);
    expect(m.linear).toBe(false);
    for (const [f, x, y] of [[50, -72.7, -17.55], [250, -360.6, -99.15], [400, -545.45, -216.1]]) {
      const [px, py] = m.pos(f);
      expect(Math.abs(px - x)).toBeLessThan(0.2);
      expect(Math.abs(py - y)).toBeLessThan(0.2);
    }
  });

  it('makes guided layers follow their motion guide', async () => {
    const dom = `<DOMDocument xmlns="http://ns.adobe.com/xfl/2008/" width="200" height="200">
      <symbols><Include href="Ball.xml"/></symbols>
      <timelines><DOMTimeline name="Scene 1"><layers>
        <DOMLayer name="Guide" layerType="guide"><frames><DOMFrame index="0" duration="11"><elements><DOMShape>
          <strokes><StrokeStyle index="1"><SolidStroke weight="1"><fill><SolidColor color="#000000"/></fill></SolidStroke></StrokeStyle></strokes>
          <edges><Edge strokeStyle="1" edges="!0 0|2000 0!2000 0|2000 2000"/></edges>
        </DOMShape></elements></DOMFrame></frames></DOMLayer>
        <DOMLayer name="Ball" layerType="guided" parentLayerIndex="0"><frames>
          <DOMFrame index="0" duration="10" tweenType="motion"><elements><DOMSymbolInstance libraryItemName="Shapes/Ball"/></elements></DOMFrame>
          <DOMFrame index="10"><elements><DOMSymbolInstance libraryItemName="Shapes/Ball"><matrix><Matrix tx="100" ty="100"/></matrix></DOMSymbolInstance></elements></DOMFrame>
        </frames></DOMLayer>
      </layers></DOMTimeline></timelines></DOMDocument>`;
    const { doc, notes } = await xflToDoc(new Map([['DOMDocument.xml', enc(dom)], ['LIBRARY/Ball.xml', enc(BALL)]]));
    expect(notes).toEqual([]);
    const tl = doc.scenes[0].timeline;
    const [ball, guide] = tl.layers;
    expect(guide.type).toBe('guide');
    expect(ball.guideId).toBe(guide.id);
    expect((resolveLayer(ball, 5, tl).elements[0] as InstanceEl).tf).toMatchObject({ x: 100, y: 0 });
  });

  it('keeps advanced colour effects', async () => {
    const dom = `<DOMDocument xmlns="http://ns.adobe.com/xfl/2008/"><symbols><Include href="Ball.xml"/></symbols>
      <timelines><DOMTimeline name="S"><layers><DOMLayer name="L"><frames><DOMFrame index="0"><elements>
        <DOMSymbolInstance libraryItemName="Shapes/Ball"><color><Color redMultiplier="0.6015625" blueMultiplier="0.6015625" greenMultiplier="0.6015625" redOffset="20" greenOffset="102"/></color></DOMSymbolInstance>
      </elements></DOMFrame></frames></DOMLayer></layers></DOMTimeline></timelines></DOMDocument>`;
    const { doc, notes } = await xflToDoc(new Map([['DOMDocument.xml', enc(dom)], ['LIBRARY/Ball.xml', enc(BALL)]]));
    expect(notes).toEqual([]);
    expect((doc.scenes[0].timeline.layers[0].keyframes[0].elements[0] as InstanceEl).fx.adv).toEqual([0.6015625, 0.6015625, 0.6015625, 1, 20, 102, 0, 0]);
  });

  it('reads TLF text, as XML children or as escaped markup', async () => {
    const flow = `<TextFlow xmlns="http://ns.adobe.com/textLayout/2008" fontFamily="Georgia" fontSize="20" color="#336699" lineHeight="150%">
      <p textAlign="center"><span fontWeight="bold">Hello</span><span fontWeight="bold"> TLF</span></p><p><span fontWeight="bold">line<br/>two</span></p></TextFlow>`;
    const esc = flow.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const dom = `<DOMDocument xmlns="http://ns.adobe.com/xfl/2008/"><timelines><DOMTimeline name="S"><layers><DOMLayer name="L"><frames><DOMFrame index="0"><elements>
        <DOMTLFText left="0" top="0" width="200" height="80"><matrix><Matrix tx="10" ty="20"/></matrix><markup><tlfTextObject>${flow}</tlfTextObject></markup></DOMTLFText>
        <DOMTLFText left="0" top="0" width="100" height="80"><markup>${esc}</markup></DOMTLFText>
      </elements></DOMFrame></frames></DOMLayer></layers></DOMTimeline></timelines></DOMDocument>`;
    const { doc, notes } = await xflToDoc(new Map([['DOMDocument.xml', enc(dom)]]));
    expect(notes).toEqual([]);
    const [a, b] = doc.scenes[0].timeline.layers[0].keyframes[0].elements as TextEl[];
    expect(a).toMatchObject({ kind: 'text', text: 'Hello TLF\nline\ntwo', font: 'Georgia', size: 20, color: '#336699', bold: true, align: 'center', x: 100, lineHeight: 1.5 });
    expect(a.tf).toMatchObject({ x: 10, y: 20 });
    expect(b).toMatchObject({ text: 'Hello TLF\nline\ntwo', x: 50 });
  });

  it('explains files that are not XFL', async () => {
    await expect(xflToDoc(new Map([['a.txt', enc('x')]]))).rejects.toThrow(/DOMDocument\.xml/);
  });
});
