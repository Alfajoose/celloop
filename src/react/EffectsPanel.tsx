// Effects panel (React): filters and blend modes for symbol instances.

import type { App } from '../app';
import { BLEND_MODES, defaultFilter, FILTER_NAMES, type BevelType, type BlendMode, type Filter, type FilterKind, type FilterStop } from '../effects';
import type { InstanceEl } from '../model';
import { Button, Check, ColorInput, Hint, Row, Section, Select, Slider } from './kit';

const BEVEL_TYPES: [BevelType, string][] = [
  ['inner', 'Inner'],
  ['outer', 'Outer'],
  ['full', 'Full'],
];

/** Gradient stops of a Gradient Glow / Gradient Bevel: colour, opacity and position of each. */
function StopsEditor({ stops, set }: { stops: FilterStop[]; set: (stops: FilterStop[]) => void }) {
  const change = (i: number, p: Partial<FilterStop>) => set(stops.map((s, j) => (j === i ? { ...s, ...p } : { ...s })).sort((a, b) => a.offset - b.offset));
  return (
    <>
      <div className="filter-gradient" style={{ height: 12, borderRadius: 3, margin: '4px 0', background: `linear-gradient(90deg, ${stops.map((s) => `${s.color}${Math.round(s.alpha * 255).toString(16).padStart(2, '0')} ${Math.round(s.offset * 100)}%`).join(', ')}), repeating-conic-gradient(#999 0 25%, #ddd 0 50%) 0 0 / 8px 8px` }} />
      {stops.map((s, i) => (
        <Row key={i} label={`${Math.round(s.offset * 100)}%`}>
          <ColorInput value={s.color} onChange={(v) => change(i, { color: v })} />
          <input type="range" min={0} max={100} value={Math.round(s.alpha * 100)} title="Opacity" onChange={(e) => change(i, { alpha: Number(e.target.value) / 100 })} />
          <input type="number" min={0} max={100} value={Math.round(s.offset * 100)} title="Position" style={{ width: 48 }} onChange={(e) => change(i, { offset: Math.min(1, Math.max(0, Number(e.target.value) / 100)) })} />
          {stops.length > 2 && (
            <Button title="Remove stop" onClick={() => set(stops.filter((_, j) => j !== i))}>
              ×
            </Button>
          )}
        </Row>
      ))}
      {stops.length < 16 && (
        <Button
          onClick={() => {
            // A new stop halfway along the widest gap.
            let gap = 0;
            let at = 0.5;
            for (let i = 0; i + 1 < stops.length; i++) if (stops[i + 1].offset - stops[i].offset > gap) {
              gap = stops[i + 1].offset - stops[i].offset;
              at = (stops[i].offset + stops[i + 1].offset) / 2;
            }
            set([...stops, { offset: at, color: '#ffffff', alpha: 1 }].sort((a, b) => a.offset - b.offset));
          }}
        >
          Add stop
        </Button>
      )}
    </>
  );
}

function FilterControls({ f, set }: { f: Filter; set: (label: string, patch: Partial<Filter>) => void }) {
  const n = (label: string, key: string, v: number, min: number, max: number, unit = '') => (
    <Slider key={key} label={label} value={Math.round(v)} min={min} max={max} unit={unit} onChange={(x) => set(FILTER_NAMES[f.kind], { [key]: x } as Partial<Filter>)} />
  );
  switch (f.kind) {
    case 'blur':
      return n('Blur', 'amount', f.amount, 0, 100, ' px');
    case 'shadow':
      return (
        <>
          {n('Distance', 'distance', f.distance, 0, 100, ' px')}
          {n('Angle', 'angle', f.angle, -180, 180, '°')}
          {n('Blur', 'blur', f.blur, 0, 100, ' px')}
          <Slider label="Strength" value={Math.round(f.alpha * 100)} min={0} max={100} unit="%" onChange={(x) => set('Drop Shadow', { alpha: x / 100 })} />
          <Row label="Colour">
            <ColorInput value={f.color} onChange={(v) => set('Drop Shadow', { color: v })} />
          </Row>
        </>
      );
    case 'glow':
      return (
        <>
          {n('Blur', 'blur', f.blur, 0, 100, ' px')}
          <Slider label="Opacity" value={Math.round(f.alpha * 100)} min={0} max={100} unit="%" onChange={(x) => set('Glow', { alpha: x / 100 })} />
          {n('Strength', 'strength', f.strength, 1, 5)}
          <Row label="Colour">
            <ColorInput value={f.color} onChange={(v) => set('Glow', { color: v })} />
          </Row>
        </>
      );
    case 'bevel':
    case 'gradientGlow':
    case 'gradientBevel': {
      const name = FILTER_NAMES[f.kind];
      return (
        <>
          {n('Blur', 'blur', f.blur, 0, 100, ' px')}
          <Slider label="Strength" value={Math.round(f.strength * 100)} min={0} max={500} unit="%" onChange={(x) => set(name, { strength: x / 100 })} />
          {n('Angle', 'angle', f.angle, -180, 180, '°')}
          {n('Distance', 'distance', f.distance, -100, 100, ' px')}
          <Row label="Type">
            <Select<BevelType> value={f.type} options={BEVEL_TYPES} onChange={(v) => set(name, { type: v })} />
          </Row>
          <Check label="Knockout" value={f.knockout} title="Hide the artwork and keep only the effect" onChange={(v) => set(name, { knockout: v })} />
          {f.kind === 'bevel' ? (
            <>
              <Row label="Highlight">
                <ColorInput value={f.highlight} onChange={(v) => set(name, { highlight: v })} />
              </Row>
              <Slider label="Highlight opacity" value={Math.round(f.highlightAlpha * 100)} min={0} max={100} unit="%" onChange={(x) => set(name, { highlightAlpha: x / 100 })} />
              <Row label="Shadow">
                <ColorInput value={f.shadow} onChange={(v) => set(name, { shadow: v })} />
              </Row>
              <Slider label="Shadow opacity" value={Math.round(f.shadowAlpha * 100)} min={0} max={100} unit="%" onChange={(x) => set(name, { shadowAlpha: x / 100 })} />
            </>
          ) : (
            <StopsEditor stops={f.stops} set={(stops) => set(name, { stops } as Partial<Filter>)} />
          )}
        </>
      );
    }
    case 'adjust':
      return (
        <>
          {n('Brightness', 'brightness', f.brightness, -100, 100)}
          {n('Contrast', 'contrast', f.contrast, -100, 100)}
          {n('Saturation', 'saturation', f.saturation, -100, 100)}
          {n('Hue', 'hue', f.hue, -180, 180, '°')}
        </>
      );
  }
}

export function EffectsPanel({ app }: { app: App; rev: number }) {
  const insts = app.selectedElements().filter((x) => x.el.kind === 'instance');
  if (!insts.length) return <Hint>Select a symbol instance (movie clip, button or graphic) to give it filters and a blend mode.</Hint>;
  const first = insts[0].el as InstanceEl;
  const filters = first.filters ?? [];
  /** Change every selected instance; per-filter edits apply where the same filter sits at the same place. */
  const edit = (label: string, fn: (x: InstanceEl) => void) => app.editSelection(label, (x) => x.kind === 'instance' && fn(x));
  const setF = (i: number, label: string, patch: Partial<Filter>) =>
    edit(label, (x) => {
      const f = x.filters?.[i];
      if (f && f.kind === filters[i].kind) Object.assign(f, structuredClone(patch));
    });
  const move = (i: number, d: number) =>
    edit('Reorder Filters', (x) => {
      const l = x.filters;
      if (!l || i + d < 0 || i + d >= l.length) return;
      [l[i], l[i + d]] = [l[i + d], l[i]];
    });
  const kinds = Object.keys(FILTER_NAMES) as FilterKind[];
  return (
    <>
      <Section title="Blending">
        <Row label="Blend">
          <Select<BlendMode>
            value={first.blend ?? 'normal'}
            options={BLEND_MODES}
            onChange={(v) =>
              edit('Blend Mode', (x) => {
                if (v === 'normal') delete x.blend;
                else x.blend = v;
              })
            }
          />
        </Row>
        {insts.length > 1 && <Hint>{insts.length} instances selected; changes apply to all of them.</Hint>}
      </Section>
      {filters.map((f, i) => (
        // Keyed by position and kind, so a slider being dragged keeps its state.
        <Section key={`${i}-${f.kind}`} title={`${i + 1}. ${FILTER_NAMES[f.kind]}${f.on ? '' : ' (off)'}`}>
          <FilterControls f={f} set={(label, patch) => setF(i, label, patch)} />
          <div className="btn-row">
            <Check label="Enabled" value={f.on} onChange={(v) => setF(i, v ? 'Enable Filter' : 'Disable Filter', { on: v })} />
            <Button title="Move up (applied earlier)" onClick={() => move(i, -1)}>
              ↑
            </Button>
            <Button title="Move down (applied later)" onClick={() => move(i, 1)}>
              ↓
            </Button>
            <Button
              onClick={() =>
                edit('Remove Filter', (x) => {
                  if (x.filters?.[i]?.kind === f.kind) x.filters.splice(i, 1);
                  if (x.filters && !x.filters.length) delete x.filters;
                })
              }
            >
              Remove
            </Button>
          </div>
        </Section>
      ))}
      <Section title="Add filter">
        <div className="btn-row wrap">
          {kinds.map((k) => (
            <Button key={k} onClick={() => edit(`Add ${FILTER_NAMES[k]}`, (x) => (x.filters = [...(x.filters ?? []), defaultFilter(k)]))}>
              {FILTER_NAMES[k]}
            </Button>
          ))}
        </div>
        {filters.length ? (
          <Button
            onClick={() =>
              edit('Remove Filters', (x) => {
                delete x.filters;
              })
            }
          >
            Remove all filters
          </Button>
        ) : (
          <Hint>Filters are applied in order, top to bottom. They tween when both keyframes have the same filters.</Hint>
        )}
      </Section>
    </>
  );
}
