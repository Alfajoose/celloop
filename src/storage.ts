import { normalizeDoc, type Doc } from './model';

const AUTOSAVE_KEY = 'celloop.autosave.v1';

/** API exposed by the desktop app's preload script (absent in a browser). */
export interface DesktopBridge {
  openProject(): Promise<{ path: string; text: string } | null>;
  saveProject(text: string, path: string | null, suggestedName: string): Promise<string | null>;
  setTitle(title: string): void;
  quit(): void;
}

export const desktop: DesktopBridge | undefined = (window as unknown as { celloop?: DesktopBridge }).celloop;

/** Path of the open project file (desktop only). */
let currentPath: string | null = null;

export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeName(name: string): string {
  return name.trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-') || 'untitled';
}

/** Save the project. Returns false if the user cancelled. */
export async function saveProject(doc: Doc, saveAs = false): Promise<boolean> {
  const text = JSON.stringify(doc);
  const name = `${safeName(doc.name)}.celloop`;
  if (desktop) {
    const path = await desktop.saveProject(text, saveAs ? null : currentPath, name);
    if (!path) return false;
    currentPath = path;
    return true;
  }
  download(new Blob([text], { type: 'application/json' }), name);
  return true;
}

export async function openProject(): Promise<Doc | null> {
  if (desktop) {
    const file = await desktop.openProject();
    if (!file) return null;
    const doc = normalizeDoc(JSON.parse(file.text));
    currentPath = file.path;
    return doc;
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.celloop,.json,application/json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      try {
        resolve(normalizeDoc(JSON.parse(await file.text())));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    input.click();
  });
}

/** Forget the current file path (after File > New). */
export function resetProjectPath(): void {
  currentPath = null;
}

export function loadAutosave(): Doc | null {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    return raw ? normalizeDoc(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function writeAutosave(doc: Doc): void {
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(doc));
  } catch {
    // Storage full or unavailable: autosave is best-effort.
  }
}
