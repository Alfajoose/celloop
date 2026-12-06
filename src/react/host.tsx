// Hosts React components as dock panels. The dock calls update() whenever the
// editor changes; React then re-renders only what changed, so a control being
// typed in or dragged keeps its focus.

import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { ComponentType } from 'react';
import type { PanelDef } from '../dock';

export function reactPanel<P extends object>(id: string, title: string, icon: string, Component: ComponentType<P & { rev: number }>, props: P): PanelDef {
  const el = document.createElement('div');
  el.className = `panel-body panel-${id}`;
  const root = createRoot(el);
  let rev = 0;
  return {
    id,
    title,
    icon,
    el,
    update() {
      rev++;
      // Synchronous, so the panel is current as soon as the edit returns (as the DOM panels are).
      flushSync(() => root.render(<Component {...props} rev={rev} />));
    },
  };
}
