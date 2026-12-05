import { createDoc, createKeyframe, createLayer, defaultTween, type Doc, type Element } from './model';

/** A small bouncing-ball scene shown on first launch. */
export function sampleDoc(): Doc {
  const doc = createDoc('Bouncing ball');
  doc.background = '#fdf6ec';
  const tl = doc.scenes[0].timeline;
  tl.frameCount = 36;

  const ground = tl.layers[0];
  ground.name = 'Ground';
  ground.keyframes[0].elements.push({
    id: 'ground',
    kind: 'rect',
    x: 0,
    y: 430,
    w: 960,
    h: 110,
    radius: 0,
    style: { stroke: '#3b2f2f', strokeWidth: 0, fill: '#c9b79c' },
  });

  const ballLayer = createLayer('Ball');
  const R = 70;
  const ball = (x: number, y: number, w: number, h: number, fill: string): Element => ({
    id: 'ball',
    kind: 'oval',
    x,
    y,
    w,
    h,
    start: 0,
    end: 360,
    inner: 0,
    object: true,
    style: { stroke: '#2b1d1d', strokeWidth: 4, fill },
  });
  // Falls with ease-in, squashes on contact, rises with ease-out.
  ballLayer.keyframes = [
    { ...createKeyframe(0), elements: [ball(130, 60, R, R, '#ff7a59')], tween: defaultTween('classic', 'easeIn') },
    { ...createKeyframe(12), elements: [ball(400, 430 - R * 0.75, R * 1.3, R * 0.75, '#ff9f43')], tween: defaultTween('classic', 'easeOut') },
    { ...createKeyframe(14), elements: [ball(420, 430 - R, R, R, '#ff9f43')], tween: defaultTween('classic', 'easeOut') },
    { ...createKeyframe(30), elements: [ball(720, 110, R, R, '#ffd166')] },
  ];
  tl.layers.push(ballLayer);
  return doc;
}
