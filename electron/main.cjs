// CelLoop desktop shell (Electron main process): window, file dialogs,
// project packages and folders, crash-recovery file and file associations.
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

const isMac = process.platform === 'darwin';
const devServer = process.env.CELLOOP_DEV_SERVER;
const PROJECT_FILTERS = [
  { name: 'CelLoop animation', extensions: ['celloop'] },
  { name: 'JSON', extensions: ['json'] },
];

// The editor is served from app://celloop/ rather than file://, so workers,
// WebAssembly (the FFmpeg exporter) and fetch behave as on a web server.
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const DIST = path.join(__dirname, '..', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };

function serveApp() {
  protocol.handle('app', async (req) => {
    const u = new URL(req.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(u.pathname)));
    if (u.host !== 'celloop' || (file !== DIST && !file.startsWith(DIST + path.sep))) return new Response('Not found', { status: 404 });
    try {
      const body = await fs.readFile(file);
      return new Response(body, { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

let mainWindow = null;
let allowClose = false;
/** A file passed on the command line or by the OS before the window was ready. */
let pendingLaunch = fileFromArgs(process.argv);

function fileFromArgs(argv) {
  return argv.slice(1).find((a) => /\.celloop$/i.test(a) && !a.startsWith('-')) || null;
}

const recoveryPath = () => path.join(app.getPath('userData'), 'recovery.json');

function createWindow() {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#1e1e1e',
    title: 'CelLoop',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    // Draw our own dark title/menu bar; the OS draws the window buttons over it.
    titleBarStyle: 'hidden',
    titleBarOverlay: isMac ? undefined : { color: '#1e1e1e', symbolColor: '#cfcfcf', height: 32 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  if (devServer) win.loadURL(devServer);
  else win.loadURL('app://celloop/index.html');

  // Never navigate away or open new windows from the editor.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // The editor decides about unsaved work; it calls quit() when ready.
  win.on('close', (e) => {
    if (allowClose || win.webContents.isCrashed()) return;
    e.preventDefault();
    win.webContents.send('close-request');
  });
  win.webContents.on('render-process-gone', () => (allowClose = true));
  win.on('unresponsive', () => (allowClose = true));
  win.on('closed', () => (mainWindow = null));
  return win;
}

const winOf = (event) => BrowserWindow.fromWebContents(event.sender);

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  throw new Error('Invalid data');
}

/** Relative, forward-slash path that cannot escape its folder. */
function safeRelative(p) {
  if (typeof p !== 'string' || !p) throw new Error('Invalid path');
  const norm = path.posix.normalize(p.replace(/\\/g, '/'));
  if (norm.startsWith('../') || norm === '..' || path.isAbsolute(norm) || /^[a-zA-Z]:/.test(norm)) throw new Error(`Unsafe path: ${p}`);
  return norm;
}

async function writeAtomic(target, data) {
  const tmp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, target);
}

async function writeTree(dir, files) {
  if (!Array.isArray(files)) throw new Error('Invalid files');
  for (const f of files) {
    const rel = safeRelative(f.path);
    const target = path.join(dir, ...rel.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, toBytes(f.data));
  }
}

async function readTree(dir, base = dir, out = []) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await readTree(full, base, out);
    else if (entry.isFile()) out.push({ path: path.relative(base, full).split(path.sep).join('/'), data: new Uint8Array(await fs.readFile(full)) });
  }
  return out;
}

async function readProjectFile(file) {
  return { path: file, data: new Uint8Array(await fs.readFile(file)) };
}

ipcMain.handle('open-project', async (event) => {
  const res = await dialog.showOpenDialog(winOf(event), { properties: ['openFile'], filters: PROJECT_FILTERS });
  if (res.canceled || res.filePaths.length === 0) return null;
  return readProjectFile(res.filePaths[0]);
});

ipcMain.handle('open-project-folder', async (event) => {
  const res = await dialog.showOpenDialog(winOf(event), { title: 'Open uncompressed project folder', properties: ['openDirectory'] });
  if (res.canceled || res.filePaths.length === 0) return null;
  const dir = res.filePaths[0];
  const files = await readTree(dir);
  if (!files.some((f) => f.path === 'DOMDocument.json')) throw new Error('That folder has no DOMDocument.json');
  return { path: dir, files };
});

ipcMain.handle('save-project', async (event, data, existingPath, suggestedName) => {
  let target = typeof existingPath === 'string' && /\.celloop$/i.test(existingPath) ? existingPath : null;
  if (!target) {
    const res = await dialog.showSaveDialog(winOf(event), {
      defaultPath: typeof suggestedName === 'string' ? suggestedName : 'untitled.celloop',
      filters: [PROJECT_FILTERS[0]],
    });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
  }
  await writeAtomic(target, toBytes(data));
  app.addRecentDocument(target);
  return target;
});

ipcMain.handle('save-folder', async (event, files, suggestedName) => {
  const res = await dialog.showSaveDialog(winOf(event), {
    title: 'Save as uncompressed folder',
    defaultPath: typeof suggestedName === 'string' ? suggestedName : 'untitled',
    buttonLabel: 'Save folder',
  });
  if (res.canceled || !res.filePath) return null;
  await fs.mkdir(res.filePath, { recursive: true });
  await writeTree(res.filePath, files);
  return res.filePath;
});

ipcMain.handle('save-file', async (event, data, suggestedName, filterName, extensions) => {
  const exts = Array.isArray(extensions) ? extensions.filter((e) => typeof e === 'string') : [];
  const res = await dialog.showSaveDialog(winOf(event), {
    defaultPath: typeof suggestedName === 'string' ? suggestedName : 'export',
    filters: exts.length ? [{ name: String(filterName || 'File'), extensions: exts }] : [],
  });
  if (res.canceled || !res.filePath) return null;
  await writeAtomic(res.filePath, toBytes(data));
  return res.filePath;
});

ipcMain.handle('pick-folder', async (event, title) => {
  const res = await dialog.showOpenDialog(winOf(event), { title: String(title || 'Choose folder'), properties: ['openDirectory', 'createDirectory'] });
  return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
});

ipcMain.handle('write-files', async (_event, dir, files) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('Invalid folder');
  await writeTree(dir, files);
});

ipcMain.handle('read-recovery', async () => {
  try {
    return await fs.readFile(recoveryPath(), 'utf8');
  } catch {
    return null;
  }
});

ipcMain.handle('write-recovery', async (_event, json) => {
  if (typeof json !== 'string') return;
  await fs.mkdir(path.dirname(recoveryPath()), { recursive: true });
  if (json === '[]') await fs.rm(recoveryPath(), { force: true });
  else await writeAtomic(recoveryPath(), json);
});

ipcMain.handle('launch-file', async () => {
  const file = pendingLaunch;
  pendingLaunch = null;
  if (!file) return null;
  try {
    return await readProjectFile(path.resolve(file));
  } catch {
    return null;
  }
});

ipcMain.on('set-title', (event, title) => {
  const win = winOf(event);
  if (win && typeof title === 'string') win.setTitle(title);
});

ipcMain.on('quit', (event) => {
  allowClose = true;
  winOf(event)?.close();
});

async function sendOpenFile(file) {
  if (!mainWindow) {
    pendingLaunch = file;
    return;
  }
  try {
    mainWindow.webContents.send('open-file', await readProjectFile(path.resolve(file)));
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } catch {
    // unreadable file: ignore
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const file = fileFromArgs(argv);
    if (file) void sendOpenFile(file);
    else if (mainWindow) mainWindow.focus();
  });
  // macOS: double-clicked documents arrive here.
  app.on('open-file', (e, file) => {
    e.preventDefault();
    void sendOpenFile(file);
  });

  app.whenReady().then(() => {
    // The editor renders its own menu bar. Keep a minimal native menu on macOS only.
    Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null);
    serveApp();
    mainWindow = createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });
}
