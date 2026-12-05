// Exposes a minimal, safe file API to the editor as window.celloop.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('celloop', {
  openProject: () => ipcRenderer.invoke('open-project'),
  saveProject: (text, path, suggestedName) => ipcRenderer.invoke('save-project', text, path, suggestedName),
  setTitle: (title) => ipcRenderer.send('set-title', title),
  quit: () => ipcRenderer.send('quit'),
});
