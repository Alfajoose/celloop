// Exposes a minimal, safe file API to the editor as window.celloop
// (see DesktopBridge in src/storage.ts).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('celloop', {
  openProject: () => ipcRenderer.invoke('open-project'),
  openProjectFolder: (kind) => ipcRenderer.invoke('open-project-folder', kind),
  saveProject: (data, path, suggestedName) => ipcRenderer.invoke('save-project', data, path, suggestedName),
  saveFolder: (files, suggestedName) => ipcRenderer.invoke('save-folder', files, suggestedName),
  saveFile: (data, suggestedName, filterName, extensions) => ipcRenderer.invoke('save-file', data, suggestedName, filterName, extensions),
  pickFolder: (title) => ipcRenderer.invoke('pick-folder', title),
  writeFiles: (dir, files) => ipcRenderer.invoke('write-files', dir, files),
  readRecovery: () => ipcRenderer.invoke('read-recovery'),
  writeRecovery: (json) => ipcRenderer.invoke('write-recovery', json),
  launchFile: () => ipcRenderer.invoke('launch-file'),
  setTitle: (title) => ipcRenderer.send('set-title', title),
  quit: () => ipcRenderer.send('quit'),
  onCloseRequest: (fn) => ipcRenderer.on('close-request', () => fn()),
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
  newWindow: (doc) => ipcRenderer.invoke('new-window', doc || null),
  quitAll: () => ipcRenderer.send('quit-all'),
  checkUpdates: () => ipcRenderer.invoke('update-check'),
  updateStatus: () => ipcRenderer.invoke('update-status'),
  installUpdate: () => ipcRenderer.send('update-install'),
  openReleases: () => ipcRenderer.send('open-releases'),
  onUpdate: (fn) => ipcRenderer.on('update-status', (_e, s) => fn(s)),
});
