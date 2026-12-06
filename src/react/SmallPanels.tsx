// History, Output and Scene panels (React).

import { useEffect, useRef } from 'react';
import type { App } from '../app';
import { icon } from '../icons';
import { clone, createTimeline, uid } from '../model';
import { Button, Hint } from './kit';

export function HistoryPanel({ app }: { app: App; rev: number }) {
  const { done, undone } = app.history;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('.current')?.scrollIntoView({ block: 'nearest' });
  });
  const item = (label: string, n: number, state: 'done' | 'current' | 'undone') => (
    <button key={n} className={`history-item ${state}`} onClick={() => app.historyTo(n)}>
      {label}
    </button>
  );
  return (
    <>
      <div className="btn-row">
        <Button onClick={() => app.undo()}>Undo</Button>
        <Button onClick={() => app.redo()}>Redo</Button>
      </div>
      <div className="history" ref={list}>
        {item('Open document', 0, done.length === 0 ? 'current' : 'done')}
        {done.map((l, i) => item(l, i + 1, i === done.length - 1 ? 'current' : 'done'))}
        {undone.map((l, i) => item(l, done.length + i + 1, 'undone'))}
      </div>
    </>
  );
}

export function OutputPanel({ app }: { app: App; rev: number }) {
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  });
  return (
    <>
      <div className="btn-row">
        <Button onClick={() => ((app.output.length = 0), app.emit('output'))}>Clear</Button>
      </div>
      <pre className="output" ref={pre}>
        {app.output.join('\n')}
      </pre>
    </>
  );
}

export function ScenePanel({ app }: { app: App; rev: number }) {
  const d = app.doc;
  return (
    <>
      <div className="scene-list">
        {d.scenes.map((sc, i) => (
          <div
            key={sc.id}
            className={`scene-item${sc.id === app.scene.id ? ' active' : ''}`}
            onClick={() => app.switchScene(sc.id)}
            onDoubleClick={() => {
              const n = prompt('Scene name', sc.name);
              if (n?.trim()) app.edit('Rename Scene', () => (sc.name = n.trim()));
            }}
          >
            <span dangerouslySetInnerHTML={{ __html: icon('scene', 14) }} />
            <span>{sc.name}</span>
            <button
              className="icon-btn small"
              title="Move up"
              dangerouslySetInnerHTML={{ __html: icon('up', 12) }}
              onClick={(e) => {
                e.stopPropagation();
                app.edit('Move Scene', () => i > 0 && d.scenes.splice(i - 1, 0, ...d.scenes.splice(i, 1)));
              }}
            />
          </div>
        ))}
      </div>
      <div className="btn-row">
        <Button
          onClick={() => {
            const sc = { id: uid('scene'), name: `Scene ${d.scenes.length + 1}`, timeline: createTimeline(24) };
            app.edit('Add Scene', () => d.scenes.push(sc));
            app.switchScene(sc.id);
          }}
        >
          Add
        </Button>
        <Button
          onClick={() => {
            const src = app.scene;
            const sc = { ...clone(src), id: uid('scene'), name: `${src.name} copy` };
            app.edit('Duplicate Scene', () => d.scenes.splice(d.scenes.indexOf(src) + 1, 0, sc));
            app.switchScene(sc.id);
          }}
        >
          Duplicate
        </Button>
        <Button
          onClick={() => {
            if (d.scenes.length < 2) return app.notify('A document needs at least one scene');
            const src = app.scene;
            const next = d.scenes.find((s) => s !== src) as (typeof d.scenes)[0];
            app.switchScene(next.id);
            app.edit('Delete Scene', () => d.scenes.splice(d.scenes.indexOf(src), 1));
          }}
        >
          Delete
        </Button>
      </div>
      <Hint>Scenes play one after another in Test Movie and exports of the whole movie.</Hint>
    </>
  );
}
