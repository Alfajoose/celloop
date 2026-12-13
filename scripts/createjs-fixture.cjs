// A document that uses (nearly) every feature the CreateJS publish has to
// translate. Built inside the editor page (it needs a canvas for the bitmap).
// Returns plain JSON for normalizeDoc.
module.exports = function buildFixture() {
  const T = (x = 0, y = 0, extra = {}) => ({ x, y, r: 0, sx: 1, sy: 1, kx: 0, ky: 0, px: 0, py: 0, ...extra });
  const id0 = { x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 };
  const kf = (frame, elements, more = {}) => ({ frame, elements, transform: { ...id0 }, tween: null, ...more });
  const tw = (type = 'classic', ease = 'linear', more = {}) => ({ type, ease, curve: [0.42, 0, 0.58, 1], spins: 0, path: null, orient: false, ...more });
  const style = (fill, stroke = '#222222', strokeWidth = 3, dash) => ({ fill, stroke, strokeWidth, ...(dash ? { dash } : {}) });
  const layer = (id, name, keyframes, more = {}) => ({ id, name, type: 'normal', visible: true, locked: false, outline: false, color: '#4fc3f7', folderId: null, maskId: null, parentId: null, keyframes, ...more });
  const inst = (id, symbolId, tf, more = {}) => ({ id, kind: 'instance', symbolId, loop: 'loop', firstFrame: 0, fx: { alpha: 1, brightness: 0, tint: null, tintAmount: 0 }, tf, ...more });

  // Bitmap: a small generated picture.
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 48;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 64, 48);
  g.addColorStop(0, '#3366ff');
  g.addColorStop(1, '#ffcc00');
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 48);
  x.fillStyle = '#ffffff';
  x.fillRect(8, 8, 16, 16);
  const png = c.toDataURL('image/png');

  // Sound: 0.3 s of a 440 Hz tone, 16-bit mono WAV.
  const rate = 8000;
  const n = Math.round(rate * 0.3);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  w(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, 'data');
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin((i / rate) * 2 * Math.PI * 440) * 8000, true);
  let bin = '';
  new Uint8Array(buf).forEach((b) => (bin += String.fromCharCode(b)));
  const wav = `data:audio/wav;base64,${btoa(bin)}`;

  // Symbols -----------------------------------------------------------------
  // Graphic "Blink": 6 frames, a dot that changes size each frame.
  const blink = {
    id: 'sym_blink',
    kind: 'symbol',
    name: 'Blink',
    type: 'graphic',
    folder: '',
    timeline: {
      frameCount: 6,
      layers: [
        layer(
          'bl1',
          'Dot',
          [0, 1, 2, 3, 4, 5].map((f) => kf(f, [{ id: 'dot', kind: 'oval', x: -10, y: -6 + f, w: 20, h: 12 - f * 2, start: 0, end: 360, inner: 0, style: style('#ffffff', '#000000', 2) }])),
        ),
      ],
    },
  };
  // Movie clip "Spinner": a bar rotating with a classic tween over 8 frames.
  const spinner = {
    id: 'sym_spin',
    kind: 'symbol',
    name: 'Spinner',
    type: 'movieclip',
    folder: '',
    timeline: {
      frameCount: 9,
      layers: [
        layer('sp1', 'Bar', [
          kf(0, [{ id: 'bar', kind: 'rect', x: -20, y: -4, w: 40, h: 8, radius: 3, style: style('#7e57c2', '#311b92', 1), tf: T(0, 0) }], { tween: tw('classic', 'linear', { spins: 1 }) }),
          kf(8, [{ id: 'bar', kind: 'rect', x: -20, y: -4, w: 40, h: 8, radius: 3, style: style('#7e57c2', '#311b92', 1), tf: T(0, 0) }]),
        ]),
      ],
    },
  };
  // Head: graphic containing a Blink instance (nesting).
  const head = {
    id: 'sym_head',
    kind: 'symbol',
    name: 'Head',
    type: 'graphic',
    folder: '',
    timeline: {
      frameCount: 12,
      layers: [
        layer('hd1', 'Face', [kf(0, [{ id: 'face', kind: 'oval', x: -40, y: -40, w: 80, h: 80, start: 0, end: 360, inner: 0, style: style({ type: 'radial', angle: 0, stops: [{ offset: 0, color: '#ffe0b2' }, { offset: 1, color: '#ffab40' }] }, '#5d4037', 3) }])]),
        layer('hd2', 'Eyes', [kf(0, [inst('eyeL', 'sym_blink', T(-15, -8)), inst('eyeR', 'sym_blink', T(15, -8), { firstFrame: 3 })])]),
      ],
    },
  };
  // Button: Up / Over / Down / Hit.
  const btnShape = (fill) => ({ id: 'bshape', kind: 'rect', x: 0, y: 0, w: 120, h: 40, radius: 8, style: style(fill, '#1b5e20', 2) });
  const button = {
    id: 'sym_btn',
    kind: 'symbol',
    name: 'Go Button',
    type: 'button',
    folder: '',
    timeline: {
      frameCount: 4,
      layers: [
        layer('bt1', 'Shape', [kf(0, [btnShape('#66bb6a')]), kf(1, [btnShape('#a5d6a7')]), kf(2, [btnShape('#2e7d32')]), kf(3, [btnShape('#000000')])]),
        layer('bt2', 'Label', [kf(0, [{ id: 'blabel', kind: 'text', x: 60, y: 10, text: 'GO', font: 'Arial', size: 18, color: '#ffffff', bold: true, italic: false, align: 'center', lineHeight: 1.2 }]), kf(3, [])]),
      ],
    },
  };

  // Scene 1 ------------------------------------------------------------------
  const N = 24;
  const layers = [];
  // Background art: gradients, dashes, star, bezier, pressure stroke, line, text.
  layers.push(
    layer('l_bg', 'Art', [
      kf(0, [
        { id: 'sky', kind: 'rect', x: 0, y: 0, w: 640, h: 200, radius: 0, style: style({ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#bbdefb' }, { offset: 1, color: '#e3f2fd' }] }, '#000000', 0) },
        { id: 'star', kind: 'star', x: 20, y: 210, w: 70, h: 70, sides: 5, star: true, depth: 0.45, style: style('#ffd54f', '#f57f17', 2, 'dashed') },
        { id: 'poly', kind: 'star', x: 100, y: 210, w: 60, h: 60, sides: 6, star: false, depth: 0.5, style: style('#4db6ac', '#004d40', 3, 'dotted') },
        { id: 'curve', kind: 'bezier', closed: false, nodes: [{ x: 180, y: 260, ix: 180, iy: 260, ox: 200, oy: 200 }, { x: 260, y: 260, ix: 240, iy: 320, ox: 260, oy: 260 }], style: style(null, '#6a1b9a', 4, 'rough') },
        { id: 'brush', kind: 'path', closed: false, pts: [280, 220, 300, 240, 320, 230, 340, 260, 360, 250], widths: [2, 6, 10, 6, 2], style: style(null, '#d81b60', 1) },
        { id: 'line', kind: 'line', x: 380, y: 220, w: 60, h: 40, style: style(null, '#37474f', 5) },
        { id: 'label', kind: 'text', x: 460, y: 215, text: 'Hello\nCreateJS', font: 'Arial', size: 20, color: '#263238', bold: false, italic: true, align: 'left', lineHeight: 1.3 },
        { id: 'pic', kind: 'bitmap', assetId: 'bmp_pic', w: 96, h: 72, tf: T(540, 300) },
        { id: 'bfill', kind: 'rect', x: 0, y: 0, w: 90, h: 50, radius: 8, style: style({ type: 'bitmap', assetId: 'bmp_pic', m: [0.5, 0.2, -0.2, 0.5, 3, 4] }, '#000000', 2), tf: T(20, 400) },
        { id: 'grp', kind: 'group', tf: T(20, 300, { r: 10 }), children: [{ id: 'g1', kind: 'rect', x: 0, y: 0, w: 40, h: 30, radius: 0, style: style('#90caf9', '#0d47a1', 2) }, { id: 'g2', kind: 'oval', x: 30, y: 10, w: 30, h: 30, start: 0, end: 360, inner: 0, style: style('#ef9a9a', '#b71c1c', 2) }] },
        { id: 'cutme', kind: 'rect', x: 80, y: 300, w: 60, h: 50, radius: 0, style: style('#a1887f', '#3e2723', 2), cuts: [{ pts: [100, 310, 130, 310, 130, 340, 100, 340] }] },
        { id: 'pie', kind: 'oval', x: 160, y: 300, w: 60, h: 60, start: 30, end: 300, inner: 0.4, style: style('#ce93d8', '#4a148c', 2) },
      ]),
    ]),
  );
  // Warped bitmap with a tweened mesh (baked).
  const grid = (dx) => {
    const pts = [];
    for (let r = 0; r <= 2; r++) for (let cc = 0; cc <= 2; cc++) pts.push(cc * 48 + (r === 1 && cc === 1 ? dx : 0), r * 36);
    return pts;
  };
  layers.push(
    layer('l_warp', 'Warp', [
      kf(0, [{ id: 'warp', kind: 'bitmap', assetId: 'bmp_pic', w: 96, h: 72, mesh: { cols: 2, rows: 2, pts: grid(0) }, tf: T(420, 300) }], { tween: tw('classic') }),
      kf(12, [{ id: 'warp', kind: 'bitmap', assetId: 'bmp_pic', w: 96, h: 72, mesh: { cols: 2, rows: 2, pts: grid(20) }, tf: T(420, 300) }]),
    ]),
  );
  // Classic tween of a graphic instance: move, rotate, scale, ease in-out (native TweenJS).
  layers.push(
    layer('l_head', 'Head', [
      kf(0, [inst('head1', 'sym_head', T(80, 120, { r: 0, sx: 1, sy: 1 }))], { tween: tw('classic', 'easeInOut') }),
      kf(16, [inst('head1', 'sym_head', T(300, 110, { r: 45, sx: 1.4, sy: 1.2 }))]),
    ]),
  );
  // Graphic loop modes.
  layers.push(
    layer('l_modes', 'Modes', [
      kf(0, [
        inst('mOnce', 'sym_blink', T(360, 40), { loop: 'once', firstFrame: 2 }),
        inst('mSingle', 'sym_blink', T(400, 40), { loop: 'single', firstFrame: 4 }),
        inst('mRev', 'sym_blink', T(440, 40), { loop: 'reverse', firstFrame: 5 }),
        inst('mTint', 'sym_blink', T(480, 40, { sx: 2, sy: 2 }), { fx: { alpha: 0.8, brightness: 0, tint: '#ff0000', tintAmount: 0.6 } }),
      ]),
    ]),
  );
  // Effects: filters and blend modes, one static and one tweening its filters (baked).
  layers.push(
    layer('l_fx', 'Effects', [
      kf(
        0,
        [
          inst('fxA', 'sym_head', T(60, 250), { filters: [{ kind: 'shadow', on: true, angle: 45, distance: 6, blur: 3, color: '#000000', alpha: 0.7 }, { kind: 'glow', on: true, blur: 4, color: '#00e5ff', alpha: 1, strength: 2 }, { kind: 'bevel', on: true, angle: 45, distance: 4, blur: 4, strength: 1, highlight: '#ffffff', highlightAlpha: 1, shadow: '#000000', shadowAlpha: 1, type: 'inner', knockout: false }] }),
          inst('fxB', 'sym_blink', T(160, 270, { sx: 2, sy: 2 }), { blend: 'multiply', filters: [{ kind: 'adjust', on: true, brightness: 0, contrast: 0, saturation: 0, hue: 0 }, { kind: 'blur', on: true, amount: 0 }] }),
        ],
        { tween: tw('classic') },
      ),
      kf(12, [
        inst('fxA', 'sym_head', T(60, 250), { filters: [{ kind: 'shadow', on: true, angle: 45, distance: 6, blur: 3, color: '#000000', alpha: 0.7 }, { kind: 'glow', on: true, blur: 4, color: '#00e5ff', alpha: 1, strength: 2 }, { kind: 'bevel', on: true, angle: 45, distance: 4, blur: 4, strength: 1, highlight: '#ffffff', highlightAlpha: 1, shadow: '#000000', shadowAlpha: 1, type: 'inner', knockout: false }] }),
        inst('fxB', 'sym_blink', T(160, 270, { sx: 2, sy: 2 }), { blend: 'multiply', filters: [{ kind: 'adjust', on: true, brightness: 20, contrast: 30, saturation: -50, hue: 120 }, { kind: 'blur', on: true, amount: 3 }] }),
      ]),
    ]),
  );
  // Movie clip + custom-ease tween with spins.
  layers.push(
    layer('l_clip', 'Clip', [
      kf(0, [inst('spin1', 'sym_spin', T(560, 60), { instanceName: 'spinner' })], { tween: tw('classic', 'custom', { curve: [0.2, 0.8, 0.3, 1] }) }),
      kf(20, [inst('spin1', 'sym_spin', T(600, 140, { sx: 0.5, sy: 0.5 }), { instanceName: 'spinner' })]),
    ]),
  );
  // A movie clip turning and moving in 3D (drawn in perspective).
  layers.push(
    layer('l_3d', '3D', [
      kf(0, [inst('d3a', 'sym_head', T(470, 330), { d3: { rx: 0, ry: 25, z: 0 } })], { tween: tw('classic') }),
      kf(20, [inst('d3a', 'sym_head', T(500, 320), { d3: { rx: 50, ry: -40, z: 120 } })]),
    ]),
  );
  // Motion tween along a path, oriented (baked).
  layers.push(
    layer('l_motion', 'Motion', [
      kf(0, [{ id: 'arrow', kind: 'star', x: -10, y: -10, w: 20, h: 20, sides: 3, star: false, depth: 0.5, style: style('#ff7043', '#bf360c', 1), tf: T(20, 160) }], { tween: tw('motion', 'linear', { path: { x: 160, y: 40 }, orient: true }) }),
      kf(18, [{ id: 'arrow', kind: 'star', x: -10, y: -10, w: 20, h: 20, sides: 3, star: false, depth: 0.5, style: style('#ff7043', '#bf360c', 1), tf: T(300, 160) }]),
    ]),
  );
  // Advanced colour effect (multipliers and offsets), tweening from a tint-like look to an inverted one.
  layers.push(
    layer('l_adv', 'Advanced colour', [
      kf(0, [inst('adv1', 'sym_head', T(400, 110, { sx: 0.6, sy: 0.6 }), { fx: { alpha: 1, brightness: 0, tint: null, tintAmount: 0, adv: [0.6, 0.6, 0.6, 1, 20, 102, 0, 0] } })], { tween: tw('classic') }),
      kf(20, [inst('adv1', 'sym_head', T(420, 110, { sx: 0.6, sy: 0.6 }), { fx: { alpha: 1, brightness: 0, tint: null, tintAmount: 0, adv: [-1, -1, 0, 0.8, 255, 255, 60, 0] } })]),
    ]),
  );
  // Classic motion guide: a guided classic tween follows a curved stroke, oriented (baked).
  layers.push(
    layer('l_guided', 'Guided', [
      kf(0, [inst('gd1', 'sym_spin', T(40, 230, { sx: 0.4, sy: 0.4 }))], { tween: tw('classic', 'easeIn', { orient: true }) }),
      kf(16, [inst('gd1', 'sym_spin', T(200, 260, { sx: 0.4, sy: 0.4 }))]),
    ], { guideId: 'l_guide' }),
  );
  layers.push(
    layer('l_guide', 'Motion guide', [
      kf(0, [{ id: 'gpath', kind: 'bezier', closed: false, nodes: [
        { x: 40, y: 230, ix: 40, iy: 230, ox: 80, oy: 170 },
        { x: 200, y: 260, ix: 160, iy: 320, ox: 200, oy: 260 },
      ], style: style(null, '#90a4ae', 1) }]),
    ], { type: 'guide' }),
  );
  // Shape tween: rectangle into star (baked).
  layers.push(
    layer('l_morph', 'Morph', [
      kf(0, [{ id: 'm', kind: 'rect', x: 250, y: 300, w: 50, h: 50, radius: 0, style: style('#29b6f6', '#01579b', 2) }], { tween: tw('shape', 'easeOut') }),
      kf(14, [{ id: 'm', kind: 'star', x: 330, y: 290, w: 70, h: 70, sides: 5, star: true, depth: 0.4, style: style('#ffee58', '#f9a825', 2) }]),
    ]),
  );
  // Layer keyframe transform tween + alpha (native).
  layers.push(
    layer('l_layerT', 'Layer motion', [
      kf(0, [{ id: 'sq', kind: 'rect', x: 0, y: 0, w: 30, h: 30, radius: 0, style: style('#8d6e63', '#3e2723', 2) }], { transform: { x: 40, y: 400, rotation: 0, scale: 1, alpha: 1, px: 15, py: 15 }, tween: tw('classic', 'back.out') }),
      kf(12, [{ id: 'sq', kind: 'rect', x: 0, y: 0, w: 30, h: 30, radius: 0, style: style('#8d6e63', '#3e2723', 2) }], { transform: { x: 200, y: 400, rotation: 90, scale: 1.5, alpha: 0.4, px: 15, py: 15 } }),
    ]),
  );
  // Eraser marks on their own layer.
  layers.push(
    layer('l_erase', 'Erased', [
      kf(0, [
        { id: 'block', kind: 'rect', x: 480, y: 400, w: 120, h: 60, radius: 0, style: style('#26a69a', '#004d40', 2) },
        { id: 'er', kind: 'erase', pts: [490, 430, 520, 420, 560, 440, 590, 425], size: 14 },
      ]),
    ]),
  );
  // Mask: an animated circle revealing stripes.
  const stripes = [];
  for (let i = 0; i < 8; i++) stripes.push({ id: `st${i}`, kind: 'rect', x: 300 + i * 20, y: 380, w: 10, h: 100, radius: 0, style: style(i % 2 ? '#e91e63' : '#3f51b5', '#000000', 0) });
  layers.push(layer('l_masked', 'Stripes', [kf(0, stripes)], { maskId: 'l_mask' }));
  layers.push(
    layer(
      'l_mask',
      'Mask',
      [
        kf(0, [{ id: 'hole', kind: 'oval', x: 320, y: 390, w: 60, h: 60, start: 0, end: 360, inner: 0, style: style('#000000', '#000000', 0) }], { tween: tw('classic') }),
        kf(15, [{ id: 'hole', kind: 'oval', x: 380, y: 400, w: 80, h: 80, start: 0, end: 360, inner: 0, style: style('#000000', '#000000', 0) }]),
      ],
      { type: 'mask' },
    ),
  );
  // Soft mask: a white-to-black radial gradient fades stripes out (brightness sets opacity).
  const stripes2 = [];
  for (let i = 0; i < 6; i++) stripes2.push({ id: `ss${i}`, kind: 'rect', x: 200 + i * 16, y: 290, w: 8, h: 80, radius: 0, style: style(i % 2 ? '#ff9800' : '#009688', '#000000', 0) });
  layers.push(layer('l_softed', 'Soft stripes', [kf(0, stripes2)], { maskId: 'l_soft' }));
  layers.push(
    layer(
      'l_soft',
      'Soft mask',
      [
        kf(0, [{ id: 'glowhole', kind: 'oval', x: 200, y: 290, w: 90, h: 80, start: 0, end: 360, inner: 0, style: style({ type: 'radial', angle: 0, stops: [{ offset: 0, color: '#ffffff' }, { offset: 0.5, color: '#999999' }, { offset: 1, color: '#000000' }] }, '#000000', 0) }], { tween: tw('classic') }),
        kf(12, [{ id: 'glowhole', kind: 'oval', x: 220, y: 300, w: 70, h: 60, start: 0, end: 360, inner: 0, style: style({ type: 'radial', angle: 0, stops: [{ offset: 0, color: '#ffffff' }, { offset: 0.5, color: '#999999' }, { offset: 1, color: '#000000' }] }, '#000000', 0) }]),
      ],
      { type: 'mask', softMask: true },
    ),
  );
  // Parenting: a hand follows the forearm.
  layers.push(
    layer('l_arm', 'Arm', [
      kf(0, [{ id: 'arm', kind: 'rect', x: 0, y: -5, w: 60, h: 10, radius: 5, style: style('#bcaaa4', '#4e342e', 1), tf: T(560, 220) }], { tween: tw('classic') }),
      kf(10, [{ id: 'arm', kind: 'rect', x: 0, y: -5, w: 60, h: 10, radius: 5, style: style('#bcaaa4', '#4e342e', 1), tf: T(560, 220, { r: -40 }) }]),
    ]),
  );
  layers.push(layer('l_hand', 'Hand', [kf(0, [{ id: 'hand', kind: 'oval', x: 55, y: -8, w: 16, h: 16, start: 0, end: 360, inner: 0, style: style('#ffccbc', '#4e342e', 1), tf: T(560, 220) }])], { parentId: 'l_arm', parentRest: [1, 0, 0, 1, 560, 220] }));
  // Button, guide (not published), hidden layer.
  layers.push(layer('l_btn', 'Button', [kf(0, [inst('btn1', 'sym_btn', T(20, 425), { instanceName: 'goBtn', onClick: 'trace("clicked"); root.gotoAndStop("end");' })])]));
  layers.push(layer('l_guide', 'Guide', [kf(0, [{ id: 'gd', kind: 'rect', x: 0, y: 0, w: 640, h: 480, radius: 0, style: style(null, '#ff00ff', 4) }])], { type: 'guide' }));
  layers.push(layer('l_hidden', 'Hidden', [kf(0, [{ id: 'hid', kind: 'rect', x: 0, y: 0, w: 640, h: 480, radius: 0, style: style('#ff00ff') }])], { visible: false }));
  // Audio + script layers.
  layers.push({ ...layer('l_audio', 'Voice', [kf(0, []), kf(2, [], { sound: { assetId: 'snd_tone', sync: 'stream', loops: 1 } }), kf(10, [])]), type: 'audio' });
  layers.push(layer('l_actions', 'Actions', [kf(0, [], { script: 'trace("frame", currentFrameMarker = 1);' }), kf(5, [], { label: 'five', script: 'trace("at five", this.currentFrame, this.totalFrames);' }), kf(23, [], { label: 'end' })]));
  // Camera: push in during the second half.
  layers.push({
    ...layer('l_cam', 'Camera', [kf(0, [], { tween: null }), kf(12, [], { tween: tw('classic', 'easeInOut') }), kf(23, [], { transform: { x: 40, y: 20, rotation: 5, scale: 0.8, alpha: 1, px: 0, py: 0 } })]),
    type: 'camera',
  });

  // Scene 2: a short hold with text, to check scene sequencing.
  const scene2 = {
    id: 'scene2',
    name: 'Outro',
    timeline: { frameCount: 6, layers: [layer('s2', 'Text', [kf(0, [{ id: 't2', kind: 'text', x: 320, y: 220, text: 'The End', font: 'Georgia', size: 40, color: '#4a148c', bold: true, italic: false, align: 'center', lineHeight: 1 }], { tween: tw('classic') }), kf(5, [{ id: 't2', kind: 'text', x: 320, y: 200, text: 'The End', font: 'Georgia', size: 40, color: '#4a148c', bold: true, italic: false, align: 'center', lineHeight: 1 }])])] },
  };

  return {
    version: 2,
    name: 'CreateJS Fixture',
    width: 640,
    height: 480,
    fps: 24,
    background: '#fafafa',
    scenes: [{ id: 'scene1', name: 'Scene 1', timeline: { frameCount: N, layers } }, scene2],
    library: [blink, spinner, head, button, { id: 'bmp_pic', kind: 'bitmap', name: 'Picture.png', folder: '', src: png, width: 64, height: 48 }, { id: 'snd_tone', kind: 'sound', name: 'Tone', folder: '', src: wav, duration: 0.3, peaks: [] }],
    swatches: [],
  };
};
