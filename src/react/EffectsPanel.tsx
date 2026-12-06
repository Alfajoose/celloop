// Effects panel (React): filters and blend modes for symbol instances.

import type { App } from '../app';
import { BLEND_MODES, defaultFilter, FILTER_NAMES, type BlendMode, type Filter, type FilterKind } from '../effects';
import type { InstanceEl } from '../model';
import { Button, Check, ColorInput, Hint, Row, Section, Select, Slider } from './kit';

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
      if (f && f.kind === filters[i].kind) Object.assign(f, patch);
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
