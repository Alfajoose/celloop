// Saving and opening projects.
//
// A .celloop file is a ZIP package laid out like an uncompressed project:
//   META.json                 format marker
//   DOMDocument.json          settings, scenes (timelines) and the library index
//   LIBRARY/<name>.json       one file per symbol definition
//   media/<id>.<ext>          bitmaps and sounds as their original files
// "Save as uncompressed" writes the same files into a folder (desktop app).
// Instances in timelines refer to library items by id, so twenty placements
// of a head share one definition.

import { normalizeDoc, type Doc, type LibraryItem } from './model';
import { bytesText, isZip, readZip, textBytes, writeZip, type ZipEntry } from './zip';

/** API exposed by the desktop app's preload script (absent in a browser). */
export interface DesktopBridge {
  openProject(): Promise<{ path: string; data: Uint8Array; folder?: { path: string; data: Uint8Array }[] } | null>;
  openProjectFolder(kind?: 'xfl'): Promise<{ path: string; files: { path: string; data: Uint8Array }[] } | null>;
  saveProject(data: Uint8Array, path: string | null, suggestedName: string): Promise<string | null>;
  saveFolder(files: { path: string; data: Uint8Array }[], suggestedName: string): Promise<string | null>;
  saveFile(data: Uint8Array, suggestedName: string, filterName: string, extensions: string[]): Promise<string | null>;
  pickFolder(title: string): Promise<string | null>;
  writeFiles(dir: string, files: { path: string; data: Uint8Array }[]): Promise<void>;
  readRecovery(): Promise<string | null>;
  writeRecovery(json: string): Promise<void>;
  launchFile(): Promise<{ path: string | null; data: Uint8Array; dirty?: boolean } | null>;
  setTitle(title: string): void;
  quit(): void;
  /** The window wants to close: the editor decides (unsaved changes). */
  onCloseRequest(fn: () => void): void;
  /** A project was opened from the OS while the app is running. */
  onOpenFile(fn: (file: { path: string; data: Uint8Array }) => void): void;
  /** Open another editor window, empty or with a document moved into it. */
  newWindow?(doc?: { path: string | null; data: Uint8Array; dirty: boolean }): Promise<void>;
  /** Exit: every window is asked to close. */
  quitAll?(): void;
  checkUpdates?(): Promise<UpdateStatus>;
  updateStatus?(): Promise<UpdateStatus>;
  installUpdate?(): void;
  openReleases?(): void;
  onUpdate?(fn: (s: UpdateStatus) => void): void;
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'current' | 'downloading' | 'ready' | 'error' | 'unsupported';
  version: string | null;
  percent: number;
  error: string | null;
}

export const desktop: DesktopBridge | undefined = (globalThis as unknown as { celloop?: DesktopBridge }).celloop;

export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeName(name: string): string {
  return name.trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-') || 'untitled';
}

/** Save bytes as a user-visible file (dialog on desktop, download in browser). */
export async function saveBytes(data: Uint8Array, name: string, filterName: string, extensions: string[], mime: string): Promise<boolean> {
  if (desktop) return !!(await desktop.saveFile(data, name, filterName, extensions));
  download(new Blob([data as BlobPart], { type: mime }), name);
  return true;
}

// ---------------------------------------------------------------------------
// Data URLs <-> bytes

function dataUrlToBytes(src: string): { mime: string; data: Uint8Array } {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(src);
  if (!m) return { mime: 'application/octet-stream', data: new Uint8Array() };
  const mime = m[1] ?? 'application/octet-stream';
  if (m[2]) {
    const bin = atob(m[3]);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return { mime, data: out };
  }
  return { mime, data: textBytes(decodeURIComponent(m[3])) };
}

function bytesToDataUrl(data: Uint8Array, mime: string): string {
  let bin = '';
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
};
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));

// ---------------------------------------------------------------------------
// Package layout

export function docToFiles(doc: Doc): ZipEntry[] {
  const files: ZipEntry[] = [{ path: 'META.json', data: textBytes(JSON.stringify({ format: 'celloop', version: 2 })) }];
  const index: Record<string, unknown>[] = [];
  const used = new Set<string>();
  const fileName = (base: string, ext: string) => {
    let n = `${safeName(base)}.${ext}`;
    for (let i = 2; used.has(n); i++) n = `${safeName(base)}-${i}.${ext}`;
    used.add(n);
    return n;
  };
  for (const item of doc.library) {
    if (item.kind === 'symbol') {
      const path = `LIBRARY/${fileName(item.name, 'json')}`;
      files.push({ path, data: textBytes(JSON.stringify(item, null, 1)) });
      index.push({ id: item.id, kind: item.kind, name: item.name, file: path });
    } else {
      const { mime, data } = dataUrlToBytes(item.src);
      const path = `media/${fileName(`${item.name}-${item.id.slice(-6)}`, EXT[mime] ?? 'bin')}`;
      files.push({ path, data });
      const { src: _src, ...meta } = item;
      void _src;
      index.push({ ...meta, file: path, mime });
    }
  }
  const { library: _lib, ...rest } = doc;
  void _lib;
  files.push({ path: 'DOMDocument.json', data: textBytes(JSON.stringify({ ...rest, library: index }, null, 1)) });
  return files;
}

export function filesToDoc(files: Map<string, Uint8Array>): Doc {
  const main = files.get('DOMDocument.json');
  if (!main) throw new Error('Package has no DOMDocument.json');
  const raw = JSON.parse(bytesText(main)) as Record<string, unknown>;
  const library: LibraryItem[] = [];
  for (const entry of (raw.library as Record<string, unknown>[]) ?? []) {
    const file = files.get(String(entry.file));
    if (!file) continue;
    if (entry.kind === 'symbol') library.push(JSON.parse(bytesText(file)) as LibraryItem);
    else {
      const ext = String(entry.file).split('.').pop() ?? '';
      const mime = String(entry.mime ?? MIME[ext] ?? 'application/octet-stream');
      library.push({ ...(entry as object), src: bytesToDataUrl(file, mime) } as LibraryItem);
    }
  }
  return normalizeDoc({ ...raw, library });
}

export const packDoc = (doc: Doc): Promise<Uint8Array> => writeZip(docToFiles(doc));

export async function unpackDoc(data: Uint8Array): Promise<Doc> {
  if (isZip(data)) return filesToDoc(await readZip(data));
  // Plain JSON (v1 files and simple exports).
  return normalizeDoc(JSON.parse(bytesText(data)));
}

// ---------------------------------------------------------------------------
// Save / open

/** Save the project. Returns the path (desktop), '' (browser download) or null if cancelled. */
export async function saveProject(doc: Doc, path: string | null, saveAs: boolean): Promise<string | null> {
  const data = await packDoc(doc);
  const name = `${safeName(doc.name)}.celloop`;
  if (desktop) return desktop.saveProject(data, saveAs ? null : path, name);
  download(new Blob([data as BlobPart], { type: 'application/zip' }), name);
  return '';
}

export async function saveUncompressed(doc: Doc): Promise<string | null> {
  const files = docToFiles(doc);
  if (desktop) return desktop.saveFolder(files, safeName(doc.name));
  // Browsers can't write folders: offer the same files as a zip.
  download(new Blob([(await writeZip(files, false)) as BlobPart], { type: 'application/zip' }), `${safeName(doc.name)}-uncompressed.zip`);
  return '';
}

export async function openProject(): Promise<{ doc: Doc; path: string | null } | null> {
  if (desktop) {
    const file = await desktop.openProject();
    if (!file) return null;
    return { doc: await unpackDoc(file.data), path: file.path };
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.celloop,.json,.zip';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      try {
        resolve({ doc: await unpackDoc(new Uint8Array(await file.arrayBuffer())), path: null });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    input.click();
  });
}

export async function openProjectFolder(): Promise<{ doc: Doc; path: string | null } | null> {
  if (!desktop) return null;
  const res = await desktop.openProjectFolder();
  if (!res) return null;
  return { doc: filesToDoc(new Map(res.files.map((f) => [f.path.replace(/\\/g, '/'), f.data]))), path: null };
}

// ---------------------------------------------------------------------------
// Crash recovery

const RECOVERY_KEY = 'celloop.recovery.v2';

export interface RecoveryEntry {
  doc: Doc;
  path: string | null;
  dirty: boolean;
}

export function writeRecovery(entries: RecoveryEntry[]): void {
  const json = JSON.stringify(entries.filter((e) => e.dirty));
  if (desktop) void desktop.writeRecovery(json);
  else {
    try {
      localStorage.setItem(RECOVERY_KEY, json);
    } catch {
      // Storage full (large media): recovery is best-effort in the browser.
    }
  }
}

export async function readRecovery(): Promise<RecoveryEntry[]> {
  try {
    const raw = desktop ? await desktop.readRecovery() : localStorage.getItem(RECOVERY_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as RecoveryEntry[];
    return list.map((e) => ({ ...e, doc: normalizeDoc(e.doc) }));
  } catch {
    return [];
  }
}

export function clearRecovery(): void {
  writeRecovery([]);
}
