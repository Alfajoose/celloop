// CreateJS publish checks shared by the acceptance run and `npm run check:createjs`:
// publish a document through the editor, open the published index.html in
// Chromium and compare frames against the editor's own renderer.
const fs = require('node:fs');
const path = require('node:path');

/** Publish `doc` (or the editor's current document) with CreateJS into `dir`. Returns the report lines. */
async function publish(page, dir, doc) {
  const out = await page.evaluate(async (d) => {
    const ed = globalThis.celloop_editor;
    const r = await ed.createJS(d ? ed.normalizeDoc(d) : ed.app.doc);
    const b64 = (u8) => {
      let s = '';
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return btoa(s);
    };
    return { files: r.files.map((f) => ({ path: f.path, data: b64(f.data) })), report: r.report };
  }, doc ?? null);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const f of out.files) {
    const target = path.join(dir, f.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(f.data, 'base64'));
  }
  return out.report;
}

/** Editor renders of the given movie frames, as PNG data URLs. */
async function editorFrames(page, frames, doc) {
  return page.evaluate(
    async ({ frames, d }) => {
      const ed = globalThis.celloop_editor;
      const doc = d ? ed.normalizeDoc(d) : ed.app.doc;
      const all = ed.movieFrames(doc);
      const c = document.createElement('canvas');
      c.width = doc.width;
      c.height = doc.height;
      const ctx = c.getContext('2d');
      const out = [];
      for (const f of frames) {
        ctx.putImageData(await ed.framePixels(doc, all[f]), 0, 0);
        out.push(c.toDataURL('image/png'));
      }
      return out;
    },
    { frames, d: doc ?? null },
  );
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.txt': 'text/plain' };

/** Serve a folder over http (pixels of file:// images cannot be read back). */
function serve(dir) {
  const http = require('node:http');
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
      const file = path.join(dir, rel);
      if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() }));
  });
}

/** Open the published page over http. Returns the page (with `errors` collected) and closes the server with it. */
async function openPublished(context, dir) {
  const srv = await serve(path.resolve(dir));
  const page = await context.newPage();
  page.on('close', () => srv.close());
  page.errors = [];
  page.traces = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') page.errors.push(m.text());
    else page.traces.push(m.text());
  });
  await page.goto(`${srv.url}index.html`);
  await page.waitForFunction(() => !!window.exportRoot, null, { timeout: 15000 });
  await page.evaluate(() => createjs.Ticker.removeAllEventListeners('tick'));
  return page;
}

/**
 * Compare CreateJS frames with editor renders. mode "play" steps the movie from
 * the start like a viewer sees it; mode "jump" uses exportRoot.gotoAndStop(n).
 * Returns [{frame, within, maxDiff}] where `within` is the share of pixels whose
 * channels all differ by at most `tol`.
 */
async function compare(cj, refs, frames, mode, tol = 8) {
  return cj.evaluate(
    async ({ refs, frames, mode, tol }) => {
      const canvas = document.getElementById('stage');
      const w = lib.properties.width;
      const h = lib.properties.height;
      const ref = document.createElement('canvas');
      ref.width = w;
      ref.height = h;
      const rctx = ref.getContext('2d');
      const out = [];
      if (mode === 'play') {
        stage.removeChild(exportRoot);
        exportRoot = window.exportRoot = new lib[lib.properties.id]();
        stage.addChild(exportRoot);
      }
      let played = -1;
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        if (mode === 'play') {
          while (played < f) {
            stage.update({ delta: 1000 / lib.properties.fps });
            played++;
          }
        } else {
          exportRoot.gotoAndStop(f);
          stage.update();
        }
        const img = new Image();
        img.src = refs[i];
        await img.decode();
        rctx.clearRect(0, 0, w, h);
        rctx.drawImage(img, 0, 0);
        const a = rctx.getImageData(0, 0, w, h).data;
        const b = canvas.getContext('2d').getImageData(0, 0, w, h).data;
        let ok = 0;
        let maxDiff = 0;
        for (let p = 0; p < a.length; p += 4) {
          const d = Math.max(Math.abs(a[p] - b[p]), Math.abs(a[p + 1] - b[p + 1]), Math.abs(a[p + 2] - b[p + 2]), Math.abs(a[p + 3] - b[p + 3]));
          if (d <= tol) ok++;
          if (d > maxDiff) maxDiff = d;
        }
        out.push({ frame: f, within: ok / (w * h), maxDiff });
      }
      return out;
    },
    { refs, frames, mode, tol },
  );
}

/** Save a side-by-side of a frame for inspection. */
async function snapshot(cj, file) {
  const url = await cj.evaluate(() => document.getElementById('stage').toDataURL('image/png'));
  fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
}

module.exports = { serve, publish, editorFrames, openPublished, compare, snapshot };

/**
 * Hover and click a published button instance (found by name on the root).
 * Returns { up, over, down, after, traces } — button frames seen and root frame after the click.
 */
async function clickButton(cj, name) {
  // Browsers block sound until a click: the page shows a gate first.
  const gate = cj.locator('#play');
  const gated = await gate.isVisible();
  if (gated) await gate.click();
  await cj.evaluate(() => {
    exportRoot.gotoAndStop(0);
    stage.update();
  });
  const pt = await cj.evaluate((name) => {
    const b = exportRoot[name] || exportRoot.getChildByName(name);
    const bounds = b.getTransformedBounds();
    const p = b.localToGlobal(10, 10);
    const r = document.getElementById('stage').getBoundingClientRect();
    const k = r.width / stage.canvas.width;
    return { x: r.left + (p.x * k), y: r.top + (p.y * k), frame: b.currentFrame, bounds: !!bounds };
  }, name);
  const frameOf = () => cj.evaluate((name) => (exportRoot[name] || exportRoot.getChildByName(name)).currentFrame, name);
  const up = await frameOf();
  await cj.mouse.move(pt.x, pt.y);
  await cj.evaluate(() => stage.update());
  await cj.waitForTimeout(100);
  const over = await frameOf();
  await cj.mouse.down();
  await cj.waitForTimeout(50);
  const down = await frameOf();
  await cj.mouse.up();
  await cj.waitForTimeout(100);
  await cj.evaluate(() => stage.update());
  const after = await cj.evaluate(() => exportRoot.currentFrame);
  return { gated, up, over, down, after };
}

module.exports.clickButton = clickButton;

/** Unpack a publish zip (read with the editor's own zip reader) into `dir`, dropping the top folder. */
async function unzipTo(page, zipPath, dir) {
  const files = await page.evaluate(async (bytes) => {
    const map = await globalThis.celloop_editor.readZip(new Uint8Array(bytes));
    const b64 = (u8) => {
      let s = '';
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return btoa(s);
    };
    return [...map.entries()].map(([p, d]) => ({ path: p, data: b64(d) }));
  }, [...fs.readFileSync(zipPath)]);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const f of files) {
    const rel = f.path.split('/').slice(1).join('/');
    if (!rel) continue;
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(f.data, 'base64'));
  }
  return files.map((f) => f.path);
}

module.exports.unzipTo = unzipTo;
