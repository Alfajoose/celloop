import { createDoc, createLayer, identity, type Doc, type Shape } from './model';

/** A small bouncing-ball scene shown on first launch. */
export function sampleDoc(): Doc {
  const doc = createDoc('Bouncing ball');
  doc.background = '#fdf6ec';

  const ground = doc.layers[0];
  ground.name = 'Ground';
  ground.keyframes[0].shapes.push({
    id: 'ground',
    kind: 'rect',
    x: 0,
    y: 430,
    w: 960,
    h: 110,
    style: { stroke: '#3b2f2f', strokeWidth: 0, fill: '#c9b79c' },
  });

  const ballLayer = createLayer('Ball');
  const ball = (x: number, y: number, w: number, h: number, fill: string): Shape => ({
    id: 'ball',
    kind: 'ellipse',
    x,
    y,
    w,
    h,
    style: { stroke: '#2b1d1d', strokeWidth: 4, fill },
  });
  const R = 70;
  // Falls with ease-in, squashes on contact, rises with ease-out.
  ballLayer.keyframes = [
    { frame: 0, shapes: [ball(130, 60, R, R, '#ff7a59')], transform: identity(), tween: 'easeIn' },
    { frame: 12, shapes: [ball(400, 430 - R * 0.75, R * 1.3, R * 0.75, '#ff9f43')], transform: identity(), tween: 'easeOut' },
    { frame: 14, shapes: [ball(420, 430 - R, R, R, '#ff9f43')], transform: identity(), tween: 'easeOut' },
    { frame: 30, shapes: [ball(720, 110, R, R, '#ffd166')], transform: identity(), tween: null },
  ];
  doc.layers.push(ballLayer);
  doc.frameCount = 36;
  return doc;
}
