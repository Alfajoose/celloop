// Effects panel: filters and blend modes for symbol instances.

import type { App } from './app';
import { BLEND_MODES, defaultFilter, FILTER_NAMES, type BlendMode, type Filter, type FilterKind } from './effects';
import type { PanelDef } from './dock';
import type { InstanceEl } from './model';
import { panel } from './panels';
import { button, check, color, h, hint, row, section, select, slider } from './ui';

export function effectsPanel(app: App): PanelDef {
  return panel('effects', 'Effects', 'effects', (el) => {
    const insts = app.selectedElements().filter((x) => x.el.kind === 'instance');
    if (!insts.length) {
      el.append(hint('Select a symbol instance (movie clip, button or graphic) to give it filters and a blend mode.'));
      return;
    }
    const first = insts[0].el as InstanceEl;
    const filters = first.filters ?? [];
    /** Change every selected instance; per-filter edits apply where the same filter sits at the same place. */
    const edit = (label: string, fn: (x: InstanceEl) => void) => app.editSelection(label, (x) => x.kind === 'instance' && fn(x));
    const setF = (i: number, label: string, patch: Partial<Filter>) =>
      edit(label, (x) => {
        const f = x.filters?.[i];
        if (f && f.kind === filters[i].kind) Object.assign(f, patch);
      });
    const tidy = (x: InstanceEl) => {
      if (x.filters && !x.filters.length) delete x.filters;
    };

    el.append(
      section(
        'Blending',
        row(
          'Blend',
          select<BlendMode>(first.blend ?? 'normal', BLEND_MODES, (v) =>
            edit('Blend Mode', (x) => {
              if (v === 'normal') delete x.blend;
              else x.blend = v;
            }),
          ),
        ),
        insts.length > 1 ? hint(`${insts.length} instances selected; changes apply to all of them.`) : null,
      ),
    );

    filters.forEach((f, i) => {
      const body: Node[] = [];
      const pct = (label: string, key: string, v: number, min: number, max: number, unit = '') =>
        slider(label, Math.round(v), min, max, (n) => setF(i, FILTER_NAMES[f.kind], { [key]: n } as Partial<Filter>), 1, unit);
      switch (f.kind) {
        case 'blur':
          body.push(pct('Blur', 'amount', f.amount, 0, 100, ' px'));
          break;
        case 'shadow':
          body.push(
            pct('Distance', 'distance', f.distance, 0, 100, ' px'),
            pct('Angle', 'angle', f.angle, -180, 180, '°'),
            pct('Blur', 'blur', f.blur, 0, 100, ' px'),
            slider('Strength', Math.round(f.alpha * 100), 0, 100, (n) => setF(i, 'Drop Shadow', { alpha: n / 100 }), 1, '%'),
            row('Colour', color(f.color, (v) => setF(i, 'Drop Shadow', { color: v }))),
          );
          break;
        case 'glow':
          body.push(
            pct('Blur', 'blur', f.blur, 0, 100, ' px'),
            slider('Opacity', Math.round(f.alpha * 100), 0, 100, (n) => setF(i, 'Glow', { alpha: n / 100 }), 1, '%'),
            pct('Strength', 'strength', f.strength, 1, 5),
            row('Colour', color(f.color, (v) => setF(i, 'Glow', { color: v }))),
          );
          break;
        case 'adjust':
          body.push(
            pct('Brightness', 'brightness', f.brightness, -100, 100),
            pct('Contrast', 'contrast', f.contrast, -100, 100),
            pct('Saturation', 'saturation', f.saturation, -100, 100),
            pct('Hue', 'hue', f.hue, -180, 180, '°'),
          );
          break;
      }
      const move = (d: number) =>
        edit('Reorder Filters', (x) => {
          const l = x.filters;
          if (!l || i + d < 0 || i + d >= l.length) return;
          [l[i], l[i + d]] = [l[i + d], l[i]];
        });
      body.push(
        h(
          'div',
          { class: 'btn-row' },
          check('Enabled', f.on, (v) => setF(i, v ? 'Enable Filter' : 'Disable Filter', { on: v })),
          button('↑', () => move(-1), { title: 'Move up (applied earlier)' }),
          button('↓', () => move(1), { title: 'Move down (applied later)' }),
          button('Remove', () =>
            edit('Remove Filter', (x) => {
              if (x.filters?.[i]?.kind === f.kind) x.filters.splice(i, 1);
              tidy(x);
            }),
          ),
        ),
      );
      el.append(section(`${i + 1}. ${FILTER_NAMES[f.kind]}${f.on ? '' : ' (off)'}`, ...body));
    });

    const kinds = Object.keys(FILTER_NAMES) as FilterKind[];
    el.append(
      section(
        'Add filter',
        h(
          'div',
          { class: 'btn-row wrap' },
          ...kinds.map((k) => button(FILTER_NAMES[k], () => edit(`Add ${FILTER_NAMES[k]}`, (x) => (x.filters = [...(x.filters ?? []), defaultFilter(k)])))),
        ),
        filters.length
          ? button('Remove all filters', () =>
              edit('Remove Filters', (x) => {
                delete x.filters;
              }),
            )
          : hint('Filters are applied in order, top to bottom. They tween when both keyframes have the same filters.'),
      ),
    );
  });
}
