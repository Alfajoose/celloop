// Properties panel (React): Tool, Object, Frame and Doc tabs. The tab follows
// what you're doing (a selection shows Object, a drawing tool shows Tool)
// until you pick one yourself; picking a new selection resets it.

import { useState } from 'react';
import type { App } from '../app';
import { layerMatrix, resolveLayer } from '../evaluate';
import { mul, scale, translate } from '../geometry';
import { t } from '../i18n';
import { defaultTween, findItem, fxToAdv, findSymbol, isShape, keyframeAt, type Doc, type Ease, type InstanceEl, type Space3D, type Keyframe, type LoopMode, type StrokeStyle, type Style, type SymbolType, type Tween } from '../model';
import { EASES, FONTS, fillHex, invertSafe, setRot, setScale, setSkew, TOOL_TITLES, type Services } from '../panels';
import type { Stage } from '../stage';
import { BtnRow, Button, Check, ColorInput, Grid2, Hint, Icon, NumInput, Row, Section, Segmented, Select, Slider, TextArea, TextInput } from './kit';
import { removePin } from '../warp';

type Tab = 'tool' | 'object' | 'frame' | 'doc';
type Props = { app: App; stage: Stage; svc: Services; rev: number };

const CAPS: [NonNullable<Style['cap']>, string][] = [
  ['round', 'Round'],
  ['butt', 'None'],
  ['square', 'Square'],
];
const JOINS: [NonNullable<Style['join']>, string][] = [
  ['round', 'Round'],
  ['bevel', 'Bevel'],
  ['miter', 'Miter'],
];

const DASHES: [StrokeStyle, string][] = [
  ['solid', 'Solid'],
  ['dashed', 'Dashed'],
  ['dotted', 'Dotted'],
  ['rough', 'Rough'],
];
const ALIGN: ['left' | 'center' | 'right', string][] = [
  ['left', 'Left'],
  ['center', 'Centre'],
  ['right', 'Right'],
];
const fontOptions = FONTS.map((f) => [f, f] as [string, string]);

export function PropertiesPanel({ app, stage, svc }: Props) {
  const selKey = app.selection.map((s) => s.id).join();
  // A tab the user picked, remembered for the selection it was picked with.
  const [picked, setPicked] = useState<{ key: string; tab: Tab } | null>(null);
  const auto: Tab = app.selection.length ? 'object' : ['select', 'subselect', 'lasso', 'hand', 'zoom', 'rotateview', 'camera'].includes(app.tool) ? (app.s.frameSel ? 'frame' : 'doc') : 'tool';
  const tab = picked?.key === selKey ? picked.tab : auto;
  return (
    <>
      <Segmented
        value={tab}
        options={[
          ['tool', 'Tool'],
          ['object', 'Object'],
          ['frame', 'Frame'],
          ['doc', 'Doc'],
        ]}
        onChange={(v) => setPicked({ key: selKey, tab: v })}
      />
      {tab === 'tool' && <ToolProps app={app} />}
      {tab === 'object' && <ObjectProps app={app} svc={svc} />}
      {tab === 'frame' && <FrameProps app={app} svc={svc} />}
      {tab === 'doc' && <DocProps app={app} stage={stage} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Tool

function useOpt(app: App) {
  return (fn: () => void) => {
    fn();
    app.emit('ui');
  };
}

function DrawingMode({ app }: { app: App }) {
  const o = app.opts;
  const set = useOpt(app);
  return (
    <div className="drawing-mode">
      <Segmented
        value={o.objectDrawing ? 'object' : 'merge'}
        options={[
          ['merge', 'Merge Drawing'],
          ['object', 'Object Drawing'],
        ]}
        onChange={(v) => set(() => (o.objectDrawing = v === 'object'))}
      />
      <Hint>{o.objectDrawing ? 'New shapes stay separate objects.' : 'Overlapping raw shapes cut into each other.'}</Hint>
    </div>
  );
}

function StrokeFill({ app }: { app: App }) {
  const o = app.opts;
  const set = useOpt(app);
  return (
    <Section title="Fill and stroke">
      <Grid2>
        <Row label="Stroke">
          <ColorInput value={o.strokeColor} onChange={(v) => set(() => (o.strokeColor = v))} />
        </Row>
        <Row label="Fill">
          <ColorInput value={fillHex(o.fillColor)} onChange={(v) => set(() => ((o.fillColor = v), (o.fillOn = true)))} />
        </Row>
      </Grid2>
      <Check label="Fill shapes" value={o.fillOn} onChange={(v) => set(() => (o.fillOn = v))} />
      <Grid2>
        <Row label="Stroke size">
          <NumInput value={o.strokeWidth} min={0} max={200} step={0.5} onChange={(v) => set(() => (o.strokeWidth = v))} />
        </Row>
        <Row label="Style">
          <Select value={o.dash} options={DASHES} onChange={(v) => set(() => (o.dash = v))} />
        </Row>
        <Row label="Cap">
          <Select value={o.cap} options={CAPS} onChange={(v) => set(() => (o.cap = v))} />
        </Row>
        <Row label="Join">
          <Select value={o.join} options={JOINS} onChange={(v) => set(() => (o.join = v))} />
        </Row>
      </Grid2>
      {o.join === 'miter' && <Slider label="Miter limit" value={o.miter} min={1} max={60} onChange={(v) => set(() => (o.miter = v))} />}
    </Section>
  );
}

function ToolProps({ app }: { app: App }) {
  const o = app.opts;
  const tool = app.tool;
  const set = useOpt(app);
  const head = (
    <div className="tool-head">
      <Icon name={tool} size={18} />
      <b>{t(TOOL_TITLES[tool])}</b>
    </div>
  );
  let body: React.ReactNode;
  switch (tool) {
    case 'brush':
      body = (
        <>
          <Section title="Brush">
            <Row label="Brush type">
              <Select
                value={o.brushType}
                options={[
                  ['classic', 'Classic Brush'],
                  ['fluid', 'Fluid Brush'],
                  ['paint', 'Paint Brush'],
                ]}
                onChange={(v) => set(() => (o.brushType = v))}
              />
            </Row>
            <Row label="Brush mode">
              <Select
                value={o.brushMode}
                options={[
                  ['normal', 'Paint Normal'],
                  ['fills', 'Paint Fills'],
                  ['behind', 'Paint Behind'],
                  ['selection', 'Paint Selection'],
                  ['inside', 'Paint Inside'],
                ]}
                onChange={(v) => set(() => (o.brushMode = v))}
              />
            </Row>
            <Slider label="Size" value={o.brushSize} min={1} max={200} unit=" px" onChange={(v) => set(() => (o.brushSize = v))} />
            <Slider label="Smoothing" value={o.smoothing} min={0} max={100} onChange={(v) => set(() => (o.smoothing = v))} />
            <Check label="Pressure (pen tablet)" title="Use pen pressure from a tablet such as XP-Pen or Wacom" value={o.pressure} onChange={(v) => set(() => (o.pressure = v))} />
            <Row label="Colour">
              <ColorInput value={fillHex(o.fillColor)} onChange={(v) => set(() => ((o.fillColor = v), (o.fillOn = true)))} />
            </Row>
            {o.brushType === 'paint' && (
              <Row label="Stroke style">
                <Select value={o.dash} options={DASHES} onChange={(v) => set(() => (o.dash = v))} />
              </Row>
            )}
            <Hint>Fluid Brush varies width with pressure (or speed with a mouse). [ and ] change the size.</Hint>
          </Section>
          <DrawingMode app={app} />
        </>
      );
      break;
    case 'pencil':
    case 'pen':
    case 'line':
      body = (
        <>
          <StrokeFill app={app} />
          {tool === 'pencil' && (
            <Section title="Pencil">
              <Row label="Pencil mode">
                <Select
                  value={o.pencilMode}
                  options={[
                    ['straighten', 'Straighten'],
                    ['smooth', 'Smooth'],
                    ['ink', 'Ink'],
                  ]}
                  onChange={(v) => set(() => (o.pencilMode = v))}
                />
              </Row>
              <Slider label="Smoothing" value={o.smoothing} min={0} max={100} onChange={(v) => set(() => (o.smoothing = v))} />
            </Section>
          )}
          {tool === 'pen' && <Hint>Click to add corners, drag for curves. Click the first point to close; Enter or double-click finishes.</Hint>}
          <DrawingMode app={app} />
        </>
      );
      break;
    case 'rect':
      body = (
        <>
          <StrokeFill app={app} />
          <Section title="Rectangle options">
            <Slider label="Corner radius" value={o.rectRadius} min={0} max={200} onChange={(v) => set(() => (o.rectRadius = v))} />
          </Section>
          <DrawingMode app={app} />
          <Hint>Shift draws a square; Alt draws from the centre.</Hint>
        </>
      );
      break;
    case 'oval':
      body = (
        <>
          <StrokeFill app={app} />
          <Section title="Oval options">
            <Slider label="Start angle" value={o.ovalStart} min={0} max={360} unit="°" onChange={(v) => set(() => (o.ovalStart = v))} />
            <Slider label="End angle" value={o.ovalEnd} min={0} max={360} unit="°" onChange={(v) => set(() => (o.ovalEnd = v))} />
            <Slider label="Inner radius" value={Math.round(o.ovalInner * 100)} min={0} max={99} unit="%" onChange={(v) => set(() => (o.ovalInner = v / 100))} />
          </Section>
          <DrawingMode app={app} />
        </>
      );
      break;
    case 'star':
      body = (
        <>
          <StrokeFill app={app} />
          <Section title="Tool settings">
            <Row label="Style">
              <Select
                value={o.starStyle}
                options={[
                  ['star', 'Star'],
                  ['polygon', 'Polygon'],
                ]}
                onChange={(v) => set(() => (o.starStyle = v))}
              />
            </Row>
            <Slider label="Sides" value={o.starSides} min={3} max={32} onChange={(v) => set(() => (o.starSides = v))} />
            <Slider label="Star point size" value={Math.round(o.starDepth * 100)} min={5} max={100} unit="%" onChange={(v) => set(() => (o.starDepth = v / 100))} />
          </Section>
          <DrawingMode app={app} />
        </>
      );
      break;
    case 'bucket':
      body = (
        <Section title="Paint Bucket">
          <Row label="Fill">
            <ColorInput value={fillHex(o.fillColor)} onChange={(v) => set(() => (o.fillColor = v))} />
          </Row>
          <Row label="Gap size">
            <Select
              value={o.gap}
              options={[
                ['none', "Don't close gaps"],
                ['small', 'Close small gaps'],
                ['medium', 'Close medium gaps'],
                ['large', 'Close large gaps'],
              ]}
              onChange={(v) => set(() => (o.gap = v))}
            />
          </Row>
          <Hint>Click inside an outline to fill it. Gradients from the Color panel are used too.</Hint>
        </Section>
      );
      break;
    case 'lasso':
      body = (
        <Section title="Lasso">
          <Row label="Mode">
            <Select
              value={o.lassoMode}
              options={[
                ['freehand', 'Lasso'],
                ['polygon', 'Polygon Lasso'],
                ['wand', 'Magic Wand'],
              ]}
              onChange={(v) => set(() => (o.lassoMode = v))}
            />
          </Row>
          {o.lassoMode === 'wand' ? (
            <>
              <Slider label="Threshold" value={o.wandThreshold} min={0} max={200} onChange={(v) => set(() => (o.wandThreshold = v))} />
              <Hint>Magic Wand: click a broken-apart bitmap (Modify › Break Apart) to select the area of similar colour as its own shape. Delete it, or give it a new fill.</Hint>
            </>
          ) : (
            <Hint>Polygon Lasso: click the corners, then click the first point, double-click or press Enter. Shift adds to the selection.</Hint>
          )}
        </Section>
      );
      break;
    case 'rotate3d':
    case 'translate3d':
      body = (
        <Section title={tool === 'rotate3d' ? '3D Rotation' : '3D Translation'}>
          <Hint>
            {tool === 'rotate3d'
              ? 'Drag a movie clip sideways to turn it about its vertical (Y) axis and up or down to turn it about X. Shift-drag turns it flat (Z). Double-click resets.'
              : 'Drag a movie clip to move it, Shift-drag up or down to move it nearer or further (Z). Double-click resets Z.'}
          </Hint>
          <Perspective3D app={app} />
        </Section>
      );
      break;
    case 'gradient':
      body = <Hint>Click a shape with a gradient or bitmap fill. Drag the centre to move the fill and the yellow handle to rotate and resize it. Double-click to reset.</Hint>;
      break;
    case 'ink':
      body = (
        <>
          <StrokeFill app={app} />
          <Hint>Click a shape to apply the stroke colour, size and style.</Hint>
        </>
      );
      break;
    case 'eraser':
      body = (
        <Section title="Eraser">
          <Row label="Mode">
            <Select
              value={o.eraserMode}
              options={[
                ['normal', 'Erase normal'],
                ['fills', 'Erase fills'],
                ['lines', 'Erase lines'],
                ['selectedFills', 'Erase selected fills'],
                ['inside', 'Erase inside'],
                ['faucet', 'Faucet (whole fill or line)'],
                ['objects', 'Erase objects'],
              ]}
              onChange={(v) => set(() => (o.eraserMode = v))}
            />
          </Row>
          <Slider label="Size" value={o.eraserSize} min={2} max={200} unit=" px" onChange={(v) => set(() => (o.eraserSize = v))} />
        </Section>
      );
      break;
    case 'text':
      body = (
        <Section title="Character">
          <Row label="Font">
            <Select value={o.font} options={fontOptions} onChange={(v) => set(() => (o.font = v))} />
          </Row>
          <Grid2>
            <Row label="Size">
              <NumInput value={o.fontSize} min={4} max={500} onChange={(v) => set(() => (o.fontSize = v))} />
            </Row>
            <Row label="Colour">
              <ColorInput value={o.textColor} onChange={(v) => set(() => (o.textColor = v))} />
            </Row>
          </Grid2>
          <BtnRow>
            <Check label="Bold" value={o.bold} onChange={(v) => set(() => (o.bold = v))} />
            <Check label="Italic" value={o.italic} onChange={(v) => set(() => (o.italic = v))} />
          </BtnRow>
          <Row label="Align">
            <Select value={o.align} options={ALIGN} onChange={(v) => set(() => (o.align = v))} />
          </Row>
          <Row label="Letter spacing">
            <NumInput value={o.tracking} min={-50} max={200} step={0.5} onChange={(v) => set(() => (o.tracking = v))} />
          </Row>
        </Section>
      );
      break;
    case 'bone':
      body = <Hint>Drag from one piece to another to link them with a bone. Then pose the chain by dragging with the Selection tool; posing on a new frame makes a keyframe.</Hint>;
      break;
    case 'warp':
      body = <WarpOptions app={app} />;
      break;
    case 'camera':
      body = <Hint>Drag to move the camera, Shift-drag to rotate, scroll to zoom. Double-click resets. Animate it with keyframes on the Camera layer.</Hint>;
      break;
    default:
      body = <Hint>Select objects to see their properties.</Hint>;
  }
  return (
    <>
      {head}
      {body}
    </>
  );
}

// ---------------------------------------------------------------------------
// Object

function ObjectProps({ app, svc }: { app: App; svc: Services }) {
  const items = app.selectedElements();
  if (!items.length) return <Hint>Nothing selected.</Hint>;
  const b = app.selectionBounds();
  const resize = (w: number | null, hh: number | null) => {
    if (!b) return;
    const sx = w !== null && b.w ? w / b.w : 1;
    const sy = hh !== null && b.h ? hh / b.h : 1;
    const m = mul(mul(translate(b.x, b.y), scale(sx, sy)), translate(-b.x, -b.y));
    app.editSelection('Resize', (e, layer) => {
      const lm = layerMatrix(app.timeline, layer, app.frame);
      app.applyMatrix(e, mul(mul(invertSafe(lm), m), lm));
    });
  };
  const pos = b && (
    <Section title="Position and size">
      <Grid2>
        <Row label="X">
          <NumInput value={b.x} step={0.1} onChange={(v) => app.transformSelection('Move', translate(v - b.x, 0))} />
        </Row>
        <Row label="Y">
          <NumInput value={b.y} step={0.1} onChange={(v) => app.transformSelection('Move', translate(0, v - b.y))} />
        </Row>
        <Row label="W">
          <NumInput value={b.w} min={0.1} step={0.1} onChange={(v) => resize(v, null)} />
        </Row>
        <Row label="H">
          <NumInput value={b.h} min={0.1} step={0.1} onChange={(v) => resize(null, v)} />
        </Row>
      </Grid2>
    </Section>
  );
  if (items.length > 1)
    return (
      <>
        {pos}
        <Hint>{`${items.length} ${t('objects selected.')}`}</Hint>
      </>
    );
  const { el: e } = items[0];
  const tf = e.tf;
  const ed = app.editSelection.bind(app);
  return (
    <>
      {pos}
      <Section title="Transform">
        <Grid2>
          <Row label="Rotate">
            <NumInput value={tf?.r ?? 0} onChange={(v) => ed('Rotate', (x) => setRot(app, x, v))} />
          </Row>
          <Row label="Skew">
            <NumInput value={tf?.kx ?? 0} onChange={(v) => ed('Skew', (x) => setSkew(app, x, v))} />
          </Row>
          <Row label="Scale X %">
            <NumInput value={(tf?.sx ?? 1) * 100} onChange={(v) => ed('Scale', (x) => setScale(app, x, v / 100, null))} />
          </Row>
          <Row label="Scale Y %">
            <NumInput value={(tf?.sy ?? 1) * 100} onChange={(v) => ed('Scale', (x) => setScale(app, x, null, v / 100))} />
          </Row>
        </Grid2>
      </Section>
      {e.kind === 'instance' && <InstanceProps app={app} e={e} svc={svc} />}
      {isShape(e) && (
        <>
          <div className="tool-head">
            <b>{t(e.object ? 'Drawing Object' : 'Shape')}</b>
            <span className="muted">{` · ${e.kind}`}</span>
          </div>
          <Section title="Fill and stroke">
            <Grid2>
              <Row label="Stroke">
                <ColorInput value={e.style.stroke} onChange={(v) => ed('Stroke Colour', (x) => isShape(x) && (x.style.stroke = v))} />
              </Row>
              <Row label="Fill">
                <ColorInput value={fillHex(e.style.fill)} onChange={(v) => ed('Fill Colour', (x) => isShape(x) && (x.style.fill = v))} />
              </Row>
              <Row label="Stroke size">
                <NumInput value={e.style.strokeWidth} min={0} step={0.5} onChange={(v) => ed('Stroke Size', (x) => isShape(x) && (x.style.strokeWidth = v))} />
              </Row>
              <Row label="Style">
                <Select value={e.style.dash ?? 'solid'} options={DASHES} onChange={(v) => ed('Stroke Style', (x) => isShape(x) && (x.style.dash = v))} />
              </Row>
              <Row label="Cap">
                <Select value={e.style.cap ?? 'round'} options={CAPS} onChange={(v) => ed('Stroke Cap', (x) => isShape(x) && (v === 'round' ? delete x.style.cap : (x.style.cap = v)))} />
              </Row>
              <Row label="Join">
                <Select value={e.style.join ?? 'round'} options={JOINS} onChange={(v) => ed('Stroke Join', (x) => isShape(x) && (v === 'round' ? delete x.style.join : (x.style.join = v)))} />
              </Row>
            </Grid2>
            {e.style.join === 'miter' && <Slider label="Miter limit" value={e.style.miter ?? 3} min={1} max={60} onChange={(v) => ed('Miter Limit', (x) => isShape(x) && (x.style.miter = v))} />}
            <Check label="No fill" value={!e.style.fill} onChange={(v) => ed('Fill', (x) => isShape(x) && (x.style.fill = v ? null : app.opts.fillColor))} />
            <Check label="Object drawing (keep separate)" value={!!e.object} onChange={(v) => ed('Drawing Object', (x) => (x.object = v))} />
          </Section>
          {e.kind === 'rect' && (
            <Section title="Rectangle">
              <Slider label="Corner radius" value={e.radius} min={0} max={200} onChange={(v) => ed('Corner Radius', (x) => x.kind === 'rect' && (x.radius = v))} />
            </Section>
          )}
          {e.kind === 'oval' && (
            <Section title="Oval">
              <Slider label="Start" value={e.start} min={0} max={360} onChange={(v) => ed('Oval', (x) => x.kind === 'oval' && (x.start = v))} />
              <Slider label="End" value={e.end} min={0} max={360} onChange={(v) => ed('Oval', (x) => x.kind === 'oval' && (x.end = v))} />
              <Slider label="Inner %" value={Math.round(e.inner * 100)} min={0} max={99} onChange={(v) => ed('Oval', (x) => x.kind === 'oval' && (x.inner = v / 100))} />
            </Section>
          )}
          {e.kind === 'star' && (
            <Section title="PolyStar">
              <Slider label="Sides" value={e.sides} min={3} max={32} onChange={(v) => ed('PolyStar', (x) => x.kind === 'star' && (x.sides = v))} />
              <Check label="Star" value={e.star} onChange={(v) => ed('PolyStar', (x) => x.kind === 'star' && (x.star = v))} />
            </Section>
          )}
          {(e.kind === 'bezier' || e.kind === 'path') && (
            <Section title="Shape">
              <BtnRow>
                <Button onClick={() => svc.run('modify.shape.optimize')}>Optimize Curves…</Button>
                <Button onClick={() => svc.run('modify.shape.smooth')}>Smooth</Button>
              </BtnRow>
            </Section>
          )}
        </>
      )}
      {e.kind === 'text' && (
        <Section title="Text">
          <TextArea value={e.text} onChange={(v) => ed('Edit Text', (x) => x.kind === 'text' && (x.text = v))} />
          <Row label="Font">
            <Select value={e.font} options={fontOptions} onChange={(v) => ed('Font', (x) => x.kind === 'text' && (x.font = v))} />
          </Row>
          <Grid2>
            <Row label="Size">
              <NumInput value={e.size} min={2} onChange={(v) => ed('Font Size', (x) => x.kind === 'text' && (x.size = v))} />
            </Row>
            <Row label="Colour">
              <ColorInput value={e.color} onChange={(v) => ed('Text Colour', (x) => x.kind === 'text' && (x.color = v))} />
            </Row>
          </Grid2>
          <BtnRow>
            <Check label="Bold" value={e.bold} onChange={(v) => ed('Bold', (x) => x.kind === 'text' && (x.bold = v))} />
            <Check label="Italic" value={e.italic} onChange={(v) => ed('Italic', (x) => x.kind === 'text' && (x.italic = v))} />
          </BtnRow>
          <Row label="Align">
            <Select value={e.align} options={ALIGN} onChange={(v) => ed('Align Text', (x) => x.kind === 'text' && (x.align = v))} />
          </Row>
          <Row label="Line height">
            <NumInput value={e.lineHeight} min={0.5} max={4} step={0.05} onChange={(v) => ed('Line Height', (x) => x.kind === 'text' && (x.lineHeight = v))} />
          </Row>
          <Row label="Letter spacing">
            <NumInput value={e.tracking ?? 0} min={-50} max={200} step={0.5} onChange={(v) => ed('Letter Spacing', (x) => x.kind === 'text' && (v ? (x.tracking = v) : delete x.tracking))} />
          </Row>
        </Section>
      )}
      {e.kind === 'bitmap' && (
        <Section title="Bitmap">
          <p className="hint">{findItem(app.doc, e.assetId)?.name ?? t('Missing bitmap')}</p>
          {e.mesh ? <Button onClick={() => ed('Remove Warp', (x) => x.kind === 'bitmap' && delete x.mesh)}>Remove warp</Button> : <Hint>Use Asset Warp (W) to bend it.</Hint>}
        </Section>
      )}
      {e.kind === 'group' && (
        <Section title="Group">
          <p className="hint">{`${e.children.length} ${t('items')}`}</p>
          <Button onClick={() => app.ungroup()}>Ungroup</Button>
        </Section>
      )}
    </>
  );
}

/** 3D position and rotation of a movie clip, and the document's perspective. */
function Props3D({ app, e }: { app: App; e: InstanceEl }) {
  const d = e.d3 ?? { rx: 0, ry: 0, z: 0 };
  const set = (label: string, patch: Partial<Space3D>) =>
    app.editSelection(label, (x) => {
      if (x.kind !== 'instance') return;
      const n = { ...(x.d3 ?? { rx: 0, ry: 0, z: 0 }), ...patch };
      if (n.rx || n.ry || n.z) x.d3 = n;
      else delete x.d3;
    });
  return (
    <Section title="3D Position and View">
      <div className="grid3">
        <Row label="Z">
          <NumInput value={Math.round(d.z * 10) / 10} onChange={(v) => set('3D Position', { z: v })} />
        </Row>
        <Row label="Rotation X">
          <NumInput value={Math.round(d.rx * 10) / 10} onChange={(v) => set('3D Rotation', { rx: v })} />
        </Row>
        <Row label="Rotation Y">
          <NumInput value={Math.round(d.ry * 10) / 10} onChange={(v) => set('3D Rotation', { ry: v })} />
        </Row>
      </div>
      <Perspective3D app={app} />
    </Section>
  );
}

function Perspective3D({ app }: { app: App }) {
  const p = app.doc.perspective;
  const setP = (patch: Partial<NonNullable<Doc['perspective']>>) =>
    app.edit('Perspective', () => {
      app.doc.perspective = { angle: 55, ...(app.doc.perspective ?? {}), ...patch };
    });
  return (
    <>
      <Slider label="Perspective angle" value={Math.round(p?.angle ?? 55)} min={1} max={179} unit="°" onChange={(v) => setP({ angle: v })} />
      <div className="grid2">
        <Row label="Vanishing X">
          <NumInput value={Math.round(p?.vx ?? app.doc.width / 2)} onChange={(v) => setP({ vx: v })} />
        </Row>
        <Row label="Vanishing Y">
          <NumInput value={Math.round(p?.vy ?? app.doc.height / 2)} onChange={(v) => setP({ vy: v })} />
        </Row>
      </div>
    </>
  );
}

function InstanceProps({ app, e, svc }: { app: App; e: InstanceEl; svc: Services }) {
  const sym = findSymbol(app.doc, e.symbolId);
  const syms = app.doc.library.filter((i) => i.kind === 'symbol');
  const ed = app.editSelection.bind(app);
  const fx = e.fx;
  const mode = fx.adv ? 'advanced' : fx.tint && fx.tintAmount > 0 ? 'tint' : fx.brightness !== 0 ? 'brightness' : fx.alpha < 1 ? 'alpha' : 'none';
  return (
    <>
      <div className="tool-head">
        <Icon name={sym?.type ?? 'symbol'} size={18} />
        <b>{sym?.name ?? t('Missing symbol')}</b>
        <span className="muted">{` · ${sym?.type ?? ''}`}</span>
      </div>
      <Section title="Instance">
        <Row label="Instance name">
          <TextInput value={e.instanceName ?? ''} placeholder="<Instance name>" onChange={(v) => ed('Instance Name', (x) => x.kind === 'instance' && (x.instanceName = v.trim() || undefined))} />
        </Row>
        <Row label="Swap symbol">
          <select value={e.symbolId} onChange={(ev) => ed('Swap Symbol', (x) => x.kind === 'instance' && (x.symbolId = ev.target.value))}>
            {syms.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Behaviour">
          <Select
            value={sym?.type ?? 'graphic'}
            options={[
              ['graphic', 'Graphic'],
              ['movieclip', 'Movie Clip'],
              ['button', 'Button'],
            ]}
            onChange={(v) =>
              app.edit('Symbol Type', () => {
                if (!sym) return;
                sym.type = v as SymbolType;
                if (v === 'button' && sym.timeline.frameCount < 4) sym.timeline.frameCount = 4;
              })
            }
          />
        </Row>
      </Section>
      {sym?.type === 'movieclip' && <Props3D app={app} e={e} />}
      {(sym?.type === 'graphic' || !sym) && (
        <Section title="Looping">
          <Row label="Loop">
            <Select
              value={e.loop}
              options={[
                ['loop', 'Loop'],
                ['once', 'Play once'],
                ['single', 'Single frame'],
                ['reverse', 'Play reverse once'],
              ]}
              onChange={(v) => ed('Looping', (x) => x.kind === 'instance' && (x.loop = v as LoopMode))}
            />
          </Row>
          <Row label="First frame">
            <NumInput value={e.firstFrame + 1} min={1} max={sym?.timeline.frameCount ?? 1} onChange={(v) => ed('First Frame', (x) => x.kind === 'instance' && (x.firstFrame = Math.max(0, Math.round(v) - 1)))} />
          </Row>
          <Button onClick={() => svc.showPanel('framepicker')}>Frame Picker…</Button>
        </Section>
      )}
      {sym?.type === 'button' && (
        <Section title="Button">
          <Hint>{e.onClick ? 'Has a click action.' : 'No click action.'}</Hint>
          <Button onClick={() => svc.showPanel('actions')}>Edit click action…</Button>
        </Section>
      )}
      <Section title="Colour effect">
        <Row label="Style">
          <Select
            value={mode}
            options={[
              ['none', 'None'],
              ['alpha', 'Alpha'],
              ['brightness', 'Brightness'],
              ['tint', 'Tint'],
              ['advanced', 'Advanced'],
            ]}
            onChange={(v) =>
              ed('Colour Effect', (x) => {
                if (x.kind !== 'instance') return;
                // Advanced starts from what the current effect does, so switching keeps the look.
                if (v === 'advanced') x.fx = { alpha: 1, brightness: 0, tint: null, tintAmount: 0, adv: fxToAdv(x.fx).map((n, i) => (i === 3 ? x.fx.alpha : n)) };
                else x.fx = { alpha: v === 'alpha' ? 0.5 : 1, brightness: v === 'brightness' ? 0.3 : 0, tint: v === 'tint' ? '#ff7a59' : null, tintAmount: v === 'tint' ? 0.5 : 0 };
              })
            }
          />
        </Row>
        {mode === 'advanced' &&
          (['Red', 'Green', 'Blue', 'Alpha'] as const).map((ch, i) => (
            <Row key={ch} label={ch}>
              <NumInput value={Math.round((fx.adv?.[i] ?? 1) * 100)} min={-100} max={100} onChange={(v) => ed('Advanced Colour', (x) => x.kind === 'instance' && x.fx.adv && (x.fx.adv[i] = Math.max(-1, Math.min(1, v / 100))))} />
              <span className="muted">{`% ×${ch[0]} +`}</span>
              <NumInput value={Math.round(fx.adv?.[4 + i] ?? 0)} min={-255} max={255} onChange={(v) => ed('Advanced Colour', (x) => x.kind === 'instance' && x.fx.adv && (x.fx.adv[4 + i] = Math.max(-255, Math.min(255, Math.round(v)))))} />
            </Row>
          ))}
        {mode === 'alpha' && <Slider label="Alpha" value={Math.round(fx.alpha * 100)} min={0} max={100} unit="%" onChange={(v) => ed('Alpha', (x) => x.kind === 'instance' && (x.fx.alpha = v / 100))} />}
        {mode === 'brightness' && <Slider label="Brightness" value={Math.round(fx.brightness * 100)} min={-100} max={100} unit="%" onChange={(v) => ed('Brightness', (x) => x.kind === 'instance' && (x.fx.brightness = v / 100))} />}
        {mode === 'tint' && (
          <>
            <Row label="Tint colour">
              <ColorInput value={fx.tint ?? '#ff7a59'} onChange={(v) => ed('Tint', (x) => x.kind === 'instance' && (x.fx.tint = v))} />
            </Row>
            <Slider label="Tint amount" value={Math.round(fx.tintAmount * 100)} min={0} max={100} unit="%" onChange={(v) => ed('Tint', (x) => x.kind === 'instance' && (x.fx.tintAmount = v / 100))} />
          </>
        )}
      </Section>
      <Section title="Filters and blending">
        <p className="hint">{e.filters?.length || e.blend ? `${e.filters?.length ?? 0} ${t('filter(s)')}${e.blend ? `, ${e.blend}` : ''}` : t('No filters.')}</p>
        <Button onClick={() => svc.showPanel('effects')}>Open Effects panel</Button>
      </Section>
      <Button onClick={() => app.enterSymbol(e.symbolId, null)}>Edit symbol</Button>
      <Button
        onClick={() => {
          const it = app.selectedElements()[0];
          if (it && it.el.kind === 'instance') app.editInstanceInPlace(it.layer, it.el);
        }}
      >
        Edit in place
      </Button>
    </>
  );
}

// ---------------------------------------------------------------------------
// Frame

function FrameProps({ app, svc }: { app: App; svc: Services }) {
  const layer = app.layer;
  const r = resolveLayer(layer, app.frame, app.timeline);
  const kf = r.key;
  const exact = keyframeAt(layer, app.frame);
  const edit = (label: string, fn: (k: Keyframe) => void) => app.edit(label, () => fn(kf));
  const next = layer.keyframes[r.keyIndex + 1];
  const tw = kf.tween;
  const sounds = app.doc.library.filter((i) => i.kind === 'sound');
  const snd = kf.sound;
  const cam = layer.type === 'camera' ? r.transform : null;
  const setCam = (label: string, fn: (k: Keyframe) => void) =>
    app.edit(label, () => {
      const k = app.editTarget(layer);
      if (k) fn(k);
    });
  return (
    <>
      <div className="tool-head">
        <Icon name="key" />
        <b>{`${layer.name} · ${t('frame')} ${app.frame + 1}`}</b>
      </div>
      <p className="hint">{exact ? t('Keyframe') : `${t('Exposure of the keyframe at frame')} ${kf.frame + 1}`}</p>
      <Section title="Label">
        <Row label="Name">
          <TextInput value={kf.label ?? ''} placeholder="Frame label" onChange={(v) => edit('Frame Label', (k) => (v.trim() ? (k.label = v.trim()) : delete k.label))} />
        </Row>
      </Section>
      {layer.type !== 'audio' && layer.type !== 'folder' && (
        <Section title="Tweening">
          <Row label="Tween">
            <Select
              value={tw?.type ?? 'none'}
              options={[
                ['none', 'None'],
                ['classic', 'Classic'],
                ['shape', 'Shape'],
                ['motion', 'Motion'],
              ]}
              onChange={(v) => {
                if (v === 'none') edit('Remove Tween', (k) => (k.tween = null));
                else if (!next) {
                  app.s.frameSel = { layers: [layer.id], start: kf.frame, end: kf.frame };
                  svc.run(`insert.${v}Tween`);
                } else edit('Create Tween', (k) => (k.tween = { ...defaultTween(v as Tween['type']), ease: k.tween?.ease ?? 'linear' }));
              }}
            />
          </Row>
          {tw && (
            <>
              <Row label="Ease">
                <Select value={tw.ease} options={EASES} onChange={(v) => edit('Ease', (k) => k.tween && (k.tween.ease = v as Ease))} />
              </Row>
              <Grid2>
                <Row label="Rotate (spins)">
                  <NumInput value={tw.spins} min={-20} max={20} onChange={(v) => edit('Tween Rotation', (k) => k.tween && (k.tween.spins = Math.round(v)))} />
                </Row>
              </Grid2>
              {tw.type === 'motion' && <Check label="Orient to path" value={tw.orient} onChange={(v) => edit('Orient to Path', (k) => k.tween && (k.tween.orient = v))} />}
              {tw.type === 'motion' && tw.path && <Button onClick={() => edit('Straighten Path', (k) => k.tween && (k.tween.path = null))}>Straighten path</Button>}
              {tw.type === 'motion' && <Hint>Drag the purple handle on stage to curve the path.</Hint>}
              <Button onClick={() => svc.showPanel('motion')}>Open Motion Editor</Button>
              {!next && <Hint>Add a keyframe later on this layer to give the tween an end.</Hint>}
            </>
          )}
        </Section>
      )}
      <Section title="Sound">
        <Row label="Name">
          <select
            value={snd?.assetId ?? ''}
            onChange={(ev) => {
              const v = ev.target.value;
              edit('Frame Sound', (k) => {
                if (!v) delete k.sound;
                else k.sound = { assetId: v, sync: k.sound?.sync ?? 'stream', loops: k.sound?.loops ?? 1 };
                const item = findItem(app.doc, v);
                if (item?.kind === 'sound') app.timeline.frameCount = Math.max(app.timeline.frameCount, k.frame + Math.ceil(item.duration * app.doc.fps));
              });
            }}
          >
            <option value="">{t('None')}</option>
            {sounds.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Row>
        {snd && (
          <>
            <Grid2>
              <Row label="Sync">
                <Select
                  value={snd.sync}
                  options={[
                    ['stream', 'Stream'],
                    ['event', 'Event'],
                    ['start', 'Start'],
                    ['stop', 'Stop'],
                  ]}
                  onChange={(v) => edit('Sound Sync', (k) => k.sound && (k.sound.sync = v))}
                />
              </Row>
              <Row label="Repeat">
                <NumInput value={snd.loops} min={1} max={99} onChange={(v) => edit('Sound Repeat', (k) => k.sound && (k.sound.loops = Math.max(1, Math.round(v))))} />
              </Row>
            </Grid2>
            <Hint>Stream sounds follow the playhead when scrubbing; event sounds play through once triggered. Start is like Event but does not play the sound again while it is still playing; Stop stops it.</Hint>
            <Button onClick={() => svc.run('lipsync')}>Auto Lip-Sync…</Button>
          </>
        )}
      </Section>
      {cam && (
        <Section title="Camera">
          <Grid2>
            <Row label="X">
              <NumInput value={cam.x} onChange={(v) => setCam('Camera X', (k) => (k.transform.x = v))} />
            </Row>
            <Row label="Y">
              <NumInput value={cam.y} onChange={(v) => setCam('Camera Y', (k) => (k.transform.y = v))} />
            </Row>
            <Row label="Zoom %">
              <NumInput value={100 / cam.scale} min={1} max={2000} onChange={(v) => setCam('Camera Zoom', (k) => (k.transform.scale = 100 / Math.max(1, v)))} />
            </Row>
            <Row label="Rotation">
              <NumInput value={cam.rotation} onChange={(v) => setCam('Camera Rotation', (k) => (k.transform.rotation = v))} />
            </Row>
          </Grid2>
          <Check label="View through camera" value={app.cameraView} onChange={(v) => ((app.cameraView = v), app.emit('ui'))} />
        </Section>
      )}
      <Section title="Actions">
        <p className="hint">{kf.script ? kf.script.split('\n')[0].slice(0, 60) : t('No script on this keyframe.')}</p>
        <Button onClick={() => svc.showPanel('actions')}>Edit in Actions panel</Button>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Doc

function DocProps({ app, stage }: { app: App; stage: Stage }) {
  const d = app.doc;
  return (
    <>
      <div className="tool-head">
        <Icon name="scene" />
        <b>{t('Document')}</b>
      </div>
      <Section title="Document settings">
        <Row label="Name">
          <TextInput value={d.name} onChange={(v) => app.edit('Rename Document', () => (d.name = v.trim() || d.name))} />
        </Row>
        <Grid2>
          <Row label="Width">
            <NumInput value={d.width} min={16} max={8192} onChange={(v) => app.edit('Stage Size', () => (d.width = Math.round(v)))} />
          </Row>
          <Row label="Height">
            <NumInput value={d.height} min={16} max={8192} onChange={(v) => app.edit('Stage Size', () => (d.height = Math.round(v)))} />
          </Row>
          <Row label="FPS">
            <NumInput value={d.fps} min={1} max={120} onChange={(v) => app.edit('Frame Rate', () => (d.fps = Math.round(v)))} />
          </Row>
          <Row label="Stage colour">
            <ColorInput value={d.background} onChange={(v) => app.edit('Stage Colour', () => (d.background = v))} />
          </Row>
        </Grid2>
        <Row label="Frames in this timeline">
          <NumInput value={app.timeline.frameCount} min={1} max={100000} onChange={(v) => app.edit('Timeline Length', () => (app.timeline.frameCount = Math.max(1, Math.round(v))))} />
        </Row>
        <BtnRow>
          <Button onClick={() => stage.fit()}>Fit stage</Button>
          <Button onClick={() => stage.centerStage()}>Center stage</Button>
        </BtnRow>
      </Section>
    </>
  );
}

/** Asset Warp: mesh density, pin propagation and the selected joint. */
function WarpOptions({ app }: { app: App }) {
  const o = app.opts;
  const set = (fn: () => void) => {
    fn();
    app.emit('ui');
  };
  const w = app.warpPin;
  const layer = w ? app.findLayer(w.layerId) : undefined;
  const pin = w && layer ? app.resolved(layer).elements.find((e) => e.id === w.id)?.pins?.[w.i] : undefined;
  return (
    <>
      <Section title="Asset Warp">
        <Slider label="Mesh density" value={o.warpDensity} min={2} max={20} onChange={(v) => set(() => (o.warpDensity = v))} />
        <Check label="Pin propagation" title="Adding, removing or changing a pin does the same in the asset's other keyframes" value={o.warpPropagate} onChange={(v) => set(() => (o.warpPropagate = v))} />
      </Section>
      {pin && w ? (
        <Section title="Joint">
          <Check label="Frozen" value={!!pin.frozen} onChange={(v) => app.editWarpPin(v ? 'Freeze Pin' : 'Unfreeze Pin', (pins, i) => pins.map((q, k) => (k === i ? { ...q, frozen: v || undefined } : q)))} />
          {pin.parent !== undefined ? (
            <Row label="Bone">
              <Select
                value={pin.hard ? 'hard' : 'soft'}
                options={[
                  ['soft', 'Soft'],
                  ['hard', 'Hard'],
                ]}
                onChange={(v) => app.editWarpPin(v === 'hard' ? 'Hard Bone' : 'Soft Bone', (pins, i) => pins.map((q, k) => (k === i ? { ...q, hard: v === 'hard' || undefined } : q)))}
              />
            </Row>
          ) : null}
          <BtnRow>
            <Button onClick={() => app.editWarpPin('Remove Pin', (pins, i) => removePin(pins, i))}>Remove pin</Button>
          </BtnRow>
        </Section>
      ) : null}
      <Hint>Click the artwork to add a pin; with a pin selected, the next click adds one joined to it by a bone. Drag a pin to bend: bones turn about the nearest frozen joint. Alt+click freezes a pin, Shift+click switches its bone between soft (bends) and hard (stays rigid), double-click removes it, Esc starts a new chain. Break symbols apart first to warp their artwork.</Hint>
    </>
  );
}
