// CelLoop desktop shell (Electron main process).
const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

const isMac = process.platform === 'darwin';
const devServer = process.env.CELLOOP_DEV_SERVER;

function createWindow() {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#1d1d1d',
    title: 'CelLoop',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    // Draw our own dark title/menu bar; the OS draws the window buttons over it.
    titleBarStyle: 'hidden',
    titleBarOverlay: isMac ? undefined : { color: '#1d1d1d', symbolColor: '#cfcfcf', height: 36 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  if (devServer) win.loadURL(devServer);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));

  // Never navigate away or open new windows from the editor.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // The page blocks unload when there are unsaved changes; ask the user.
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Discard changes', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Unsaved changes',
      message: 'This animation has unsaved changes. Close anyway?',
    });
    if (choice === 0) e.preventDefault();
  });
  return win;
}

const FILTERS = [
  { name: 'CelLoop animation', extensions: ['celloop'] },
  { name: 'JSON', extensions: ['json'] },
];

ipcMain.handle('open-project', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: FILTERS });
  if (res.canceled || res.filePaths.length === 0) return null;
  const file = res.filePaths[0];
  return { path: file, text: await fs.readFile(file, 'utf8') };
});

ipcMain.handle('save-project', async (event, text, existingPath, suggestedName) => {
  if (typeof text !== 'string') throw new Error('Invalid project data');
  let target = typeof existingPath === 'string' ? existingPath : null;
  if (!target) {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showSaveDialog(win, {
      defaultPath: typeof suggestedName === 'string' ? suggestedName : 'untitled.celloop',
      filters: FILTERS,
    });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
  }
  await fs.writeFile(target, text, 'utf8');
  return target;
});

ipcMain.on('set-title', (event, title) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && typeof title === 'string') win.setTitle(title);
});

ipcMain.on('quit', (event) => BrowserWindow.fromWebContents(event.sender)?.close());

app.whenReady().then(() => {
  // The editor renders its own menu bar. Keep a minimal native menu on macOS only.
  Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
