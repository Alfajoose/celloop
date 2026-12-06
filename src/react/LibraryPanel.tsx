// Library panel (React): preview, folders, search, use counts, drag to stage
// and the item context menu (edit, rename, duplicate, place, play, move, delete).

import { useEffect, useMemo, useRef, useState } from 'react';
import type { App } from '../app';
import { t } from '../i18n';
import { showContextMenu } from '../menubar';
import { clone, uid, uniqueName, type LibraryItem } from '../model';
import { prompt } from '../dialogs';
import { deleteItem, importFiles, libProps, pickFiles, thumbnail, usage } from '../panels2';
import type { Services } from '../panels';
import { Button, Hint, Icon } from './kit';

type Props = { app: App; svc: Services & { playSound(id: string): void }; rev: number };

/** A canvas made outside React (thumbnails, waveforms), mounted into a div. */
function Mount({ make, deps }: { make: () => HTMLElement; deps: unknown[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.replaceChildren(make());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return <div ref={ref} className="lib-mount" />;
}

function waveform(peaks: number[]): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 520;
  c.height = 120;
  c.style.width = '260px';
  c.style.height = '60px';
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#7fb2ff';
  const n = peaks.length;
  for (let x = 0; x < 520; x++) {
    const v = peaks[Math.floor((x / 520) * n)] ?? 0;
    ctx.fillRect(x, 60 - v * 55, 1, Math.max(1, v * 110));
  }
  return c;
}

export function LibraryPanel({ app, svc, rev }: Props) {
  const doc = app.doc;
  const [selected, setSelected] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const item = doc.library.find((i) => i.id === selected) ?? null;
  const counts = useMemo(() => new Map(doc.library.map((i) => [i.id, usage(doc, i.id)])), [doc, rev]);
  const q = query.trim().toLowerCase();
  const visible = (i: LibraryItem) => !q || i.name.toLowerCase().includes(q) || i.folder.toLowerCase().includes(q);
  const folders = [...new Set(doc.library.filter(visible).map((i) => i.folder).filter(Boolean))].sort();

  const menu = (it: LibraryItem, x: number, y: number) => {
    setSelected(it.id);
    showContextMenu(
      [
        { label: 'Edit', enabled: () => it.kind === 'symbol', action: () => app.enterSymbol(it.id, null) },
        {
          label: 'Rename…',
          action: async () => {
            const n = await prompt('Rename', 'Name', it.name);
            if (n?.trim()) app.edit('Rename Item', () => (it.name = n.trim()));
          },
        },
        {
          label: 'Duplicate',
          enabled: () => it.kind === 'symbol',
          action: () => {
            const copy = { ...clone(it), id: uid('sym'), name: uniqueName(doc, `${it.name} copy`) };
            app.edit('Duplicate Symbol', () => doc.library.push(copy));
          },
        },
        { label: 'Place on stage', enabled: () => it.kind !== 'sound', action: () => app.placeItem(it.id, app.s.levels.length > 1 ? { x: 0, y: 0 } : { x: doc.width / 2, y: doc.height / 2 }) },
        { label: 'Play', enabled: () => it.kind === 'sound', action: () => svc.playSound(it.id) },
        {
          label: 'Move to folder…',
          action: async () => {
            const n = await prompt('Move to folder', 'Folder (empty = root)', it.folder);
            if (n !== null) app.edit('Move to Folder', () => (it.folder = n.trim()));
          },
        },
        'separator',
        { label: `${t('Uses')}: ${counts.get(it.id) ?? 0}`, raw: true, enabled: () => false },
        { label: 'Properties…', action: () => void libProps(app, it) },
        { label: 'Delete', action: () => deleteItem(app, it) },
      ],
      x,
      y,
    );
  };

  const row = (it: LibraryItem, depth: number) => (
    <div
      key={it.id}
      className={`lib-item${it.id === selected ? ' active' : ''}`}
      draggable
      style={{ paddingLeft: `${6 + depth * 14}px` }}
      onClick={() => setSelected(it.id)}
      onDoubleClick={() => {
        if (it.kind === 'symbol') app.enterSymbol(it.id, null);
        else if (it.kind === 'sound') svc.playSound(it.id);
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-celloop-item', it.id);
        e.dataTransfer.setData('text/plain', it.name);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        menu(it, e.clientX, e.clientY);
      }}
    >
      <Icon name={it.kind === 'symbol' ? it.type : it.kind} size={14} />
      <span className="lib-name">{it.name}</span>
      <span className="lib-count" title={t('Uses')}>
        {counts.get(it.id) ?? 0}
      </span>
    </div>
  );

  return (
    <>
      <div className="lib-preview">
        {item?.kind === 'symbol' && <Mount make={() => thumbnail(doc, item.timeline, 0, 260, 120)} deps={[item, rev]} />}
        {item?.kind === 'bitmap' && <img src={item.src} alt={item.name} />}
        {item?.kind === 'sound' && (
          <>
            <Mount make={() => waveform(item.peaks)} deps={[item]} />
            <Button cls="icon-btn lib-play" title="Play sound" onClick={() => svc.playSound(item.id)}>
              <Icon name="play" size={14} />
            </Button>
          </>
        )}
        {!item && <p className="hint">{`${doc.library.length} ${t('items')}`}</p>}
      </div>
      <div className="icon-row lib-tools">
        <Button cls="icon-btn" title="New Symbol (Ctrl+F8)" onClick={() => svc.run('insert.newSymbol')}>
          <Icon name="symbol" />
        </Button>
        <Button
          cls="icon-btn"
          title="Put the selected item in a new folder"
          onClick={async () => {
            const name = await prompt('New folder', 'Folder name', 'Folder');
            if (!name?.trim()) return;
            if (item) app.edit('Move to Folder', () => (item.folder = name.trim()));
            else app.notify('Select an item to put in the new folder');
          }}
        >
          <Icon name="folder-add" />
        </Button>
        <Button cls="icon-btn" title="Import to library" onClick={async () => importFiles(app, await pickFiles('image/*,audio/*,.svg'), false)}>
          <Icon name="plus" />
        </Button>
        <Button cls="icon-btn" title="Properties" onClick={() => item && void libProps(app, item)}>
          <Icon name="menu" />
        </Button>
        <Button cls="icon-btn" title="Delete" onClick={() => item && deleteItem(app, item)}>
          <Icon name="trash" />
        </Button>
      </div>
      {doc.library.length > 6 && (
        <input className="lib-search" type="search" placeholder={t('Search library')} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      )}
      <div className="lib-list">
        {folders.map((f) => {
          const open = !collapsed.has(f) || !!q;
          return (
            <div key={`folder:${f}`}>
              <div
                className="lib-item folder"
                onClick={() =>
                  setCollapsed((c) => {
                    const n = new Set(c);
                    if (n.has(f)) n.delete(f);
                    else n.add(f);
                    return n;
                  })
                }
              >
                <span>{open ? '▾' : '▸'}</span>
                <Icon name={open ? 'folder-open' : 'folder'} size={14} />
                <span className="lib-name">{f}</span>
              </div>
              {open && doc.library.filter((i) => i.folder === f && visible(i)).map((i) => row(i, 1))}
            </div>
          );
        })}
        {doc.library.filter((i) => !i.folder && visible(i)).map((i) => row(i, 0))}
        {!doc.library.length && <Hint>Convert artwork with F8, import images and sounds, or add ready-made symbols from Assets. Drag items onto the stage.</Hint>}
        {!!doc.library.length && q && !doc.library.some(visible) && <Hint>No matching items.</Hint>}
      </div>
    </>
  );
}
