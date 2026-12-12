// End-to-end acceptance shot, driven through the real UI in Chromium:
// draw with a (simulated) pen tablet, convert the head to a symbol, add mouth
// poses and a blink, extend a pause, move the camera, undo, save and reopen,
// jump to a middle frame and compare it with the exported frame, then check
// both HTML5 publishes (CelLoop player and CreateJS), effects, Combine
// Objects, SVG, MOV and transparent video export, and the light theme.
//
//   npm run build && node scripts/acceptance.cjs [outDir]
//
// Starts `vite preview` itself. Exits non-zero on the first failed check.
const { chromium } = require('playwright');
const cjs = require('./createjs-check.cjs');
const buildFixture = require('./createjs-fixture.cjs');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.resolve(process.argv[2] || 'acceptance-out');
const PORT = 4179;
fs.mkdirSync(OUT, { recursive: true });

let step = 0;
function check(cond, msg) {
  step++;
  if (!cond) throw new Error(`Check ${step} failed: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

async function main() {
  // Its own process group, so the preview server (a child of npx) stops with it.
  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: path.join(__dirname, '..'), stdio: 'ignore', detached: process.platform !== 'win32', shell: process.platform === 'win32' });
  for (let i = 0; i < 240; i++) {
    try {
      await fetch(`http://localhost:${PORT}/`);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(`http://localhost:${PORT}/`);
    await page.waitForFunction(() => !!globalThis.celloop_editor);
    const ed = (fn, arg) => page.evaluate(fn, arg);
    const cdp = await ctx.newCDPSession(page);

    // Start from a fresh document.
    await ed(() => {
      const { app, openDoc } = globalThis.celloop_editor;
      const d = JSON.parse(JSON.stringify(app.doc));
      d.name = 'Acceptance';
      d.scenes[0].timeline = { frameCount: 48, layers: [{ ...d.scenes[0].timeline.layers[0], keyframes: [{ frame: 0, elements: [], transform: { x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 }, tween: null }] }] };
      d.library = [];
      openDoc(d);
    });
    await page.waitForTimeout(300);

    console.log('1. Draw with the tablet');
    await page.keyboard.press('b');
    const box = await page.locator('#stage').boundingBox();
    const stageToScreen = (x, y) => ed(([x, y]) => {
      const { stage } = globalThis.celloop_editor;
      const m = stage.view();
      return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
    }, [x, y]);
    const pen = async (type, x, y, force) => {
      const s = await stageToScreen(x, y);
      await cdp.send('Input.dispatchMouseEvent', { type, x: box.x + s.x, y: box.y + s.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force });
    };
    // A circle for the head, pressing harder on the way round.
    const cx = 480, cy = 250, r = 90;
    await pen('mousePressed', cx + r, cy, 0.2);
    for (let i = 1; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      await pen('mouseMoved', cx + Math.cos(a) * r, cy + Math.sin(a) * r, 0.2 + 0.8 * Math.sin((i / 48) * Math.PI));
    }
    await pen('mouseReleased', cx + r, cy, 0);
    const stroke = await ed(() => {
      const { app } = globalThis.celloop_editor;
      const els = app.layer.keyframes[0].elements;
      const p = els.find((e) => e.kind === 'path');
      return p ? { n: els.length, widths: p.widths ?? [] } : null;
    });
    check(stroke && stroke.n >= 1, 'brush stroke recorded');
    check(stroke.widths.length > 4 && Math.max(...stroke.widths) > Math.min(...stroke.widths) * 1.5, 'pen pressure varies the stroke width');

    console.log('2. Convert the head to a symbol');
    await page.keyboard.press('v');
    await ed(() => globalThis.celloop_editor.app.selectAll());
    await page.keyboard.press('F8');
    await page.locator('dialog.form-dialog input').first().fill('Head');
    await page.locator('dialog.form-dialog select').first().selectOption('graphic');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    const head = await ed(() => {
      const { app } = globalThis.celloop_editor;
      const sym = app.doc.library.find((i) => i.name === 'Head');
      const inst = app.layer.keyframes[0].elements.find((e) => e.kind === 'instance');
      return { sym: !!sym, inst: inst?.symbolId === sym?.id };
    });
    check(head.sym && head.inst, 'Head symbol in the library with an instance on stage');

    console.log('3. Add mouth poses and a blink inside the head');
    await page.keyboard.press('Control+e'); // edit symbol
    await page.waitForTimeout(200);
    check((await ed(() => globalThis.celloop_editor.app.crumbs().join(' > '))) === 'Scene 1 > Head', 'edit bar shows Scene 1 > Head');
    await ed(() => globalThis.celloop_editor.dock.show('assets'));
    await page.waitForTimeout(150);
    await page.locator('.asset-card', { hasText: 'Mouth poses' }).dblclick();
    await page.locator('.asset-card', { hasText: 'Blinking eyes' }).dblclick();
    await page.waitForTimeout(150);
    // Eyes up, mouth down.
    await ed(() => {
      const { app } = globalThis.celloop_editor;
      const mouthId = app.doc.library.find((i) => i.name === 'Mouth').id;
      app.edit('Arrange face', () => {
        for (const l of app.timeline.layers)
          for (const e of l.keyframes[0].elements) if (e.kind === 'instance') app.moveElement(e, 0, e.symbolId === mouthId ? 40 : -25);
      });
    });
    // Frame Picker: choose the "O" mouth.
    await ed(() => {
      const { app } = globalThis.celloop_editor;
      const mouth = app.doc.library.find((i) => i.name === 'Mouth');
      const inst = app.layer.keyframes[0].elements.find((e) => e.kind === 'instance' && e.symbolId === mouth.id);
      app.selection = [{ layerId: app.layer.id, id: inst.id }];
      app.emit('ui');
    });
    await ed(() => globalThis.celloop_editor.dock.show('framepicker'));
    await page.waitForTimeout(150);
    await page.locator('.picker-card', { hasText: /^O$/ }).click();
    const mouth = await ed(() => {
      const { app } = globalThis.celloop_editor;
      const els = app.timeline.layers.flatMap((l) => l.keyframes[0].elements);
      const m = els.find((e) => e.kind === 'instance' && e.loop === 'single');
      return { first: m?.firstFrame, count: els.filter((e) => e.kind === 'instance').length };
    });
    check(mouth.first === 3 && mouth.count >= 2, 'mouth set to the "O" pose, eyes placed');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    check((await ed(() => globalThis.celloop_editor.app.s.levels.length)) === 1, 'back on the main timeline');

    console.log('4. Extend a pause');
    const before = await ed(() => globalThis.celloop_editor.app.timeline.frameCount);
    await ed(() => globalThis.celloop_editor.app.setFrame(10));
    for (let i = 0; i < 12; i++) await page.keyboard.press('F5');
    const after = await ed(() => globalThis.celloop_editor.app.timeline.frameCount);
    check(after === before + 12, `pause extended by 12 frames (${before} → ${after})`);

    console.log('5. Move the camera');
    await page.locator('.tl-btn[data-cmd="timeline.newCamera"]').click();
    await ed(() => globalThis.celloop_editor.app.setFrame(40));
    await page.keyboard.press('F6');
    await page.keyboard.press('c');
    const c0 = await stageToScreen(480, 270);
    await page.mouse.move(box.x + c0.x, box.y + c0.y);
    await page.mouse.down();
    await page.mouse.move(box.x + c0.x - 120, box.y + c0.y - 40, { steps: 6 });
    await page.mouse.up();
    await ed(() => globalThis.celloop_editor.app.setFrame(0));
    await ed(() => globalThis.celloop_editor.commands.run('insert.classicTween'));
    const cam = await ed(() => {
      const { app } = globalThis.celloop_editor;
      const l = app.timeline.layers.find((x) => x.type === 'camera');
      return { keys: l.keyframes.map((k) => [k.frame, k.transform.x, k.transform.y]), tween: !!l.keyframes[0].tween };
    });
    check(cam.keys.length === 2 && (cam.keys[1][1] !== 0 || cam.keys[1][2] !== 0) && cam.tween, `camera moves between keys ${JSON.stringify(cam.keys)} with a tween`);

    console.log('6. Undo');
    const doneBefore = await ed(() => globalThis.celloop_editor.app.history.done.length);
    await page.keyboard.press('Control+z');
    const camAfterUndo = await ed(() => !!globalThis.celloop_editor.app.timeline.layers.find((x) => x.type === 'camera').keyframes[0].tween);
    check(!camAfterUndo, 'undo removed the camera tween');
    await page.keyboard.press('Control+y');
    const camAfterRedo = await ed(() => !!globalThis.celloop_editor.app.timeline.layers.find((x) => x.type === 'camera').keyframes[0].tween);
    check(camAfterRedo && (await ed(() => globalThis.celloop_editor.app.history.done.length)) === doneBefore, 'redo restored it');

    console.log('7. Save and reopen');
    // Canonical form: normalised, keys sorted, so only real differences count.
    const canon = () => {
      const sort = (v) => (Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v);
      const { app, normalizeDoc } = globalThis.celloop_editor;
      return JSON.stringify(sort(normalizeDoc(JSON.parse(JSON.stringify(app.doc)))));
    };
    const snapshot = await ed(canon);
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
    const saved = path.join(OUT, 'acceptance.celloop');
    await download.saveAs(saved);
    check(fs.statSync(saved).size > 500, `saved package ${download.suggestedFilename()} (${fs.statSync(saved).size} bytes)`);
    check((await ed(() => globalThis.celloop_editor.app.dirty)) === false, 'document marked saved');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+o')]);
    await chooser.setFiles(saved);
    await page.waitForFunction(() => globalThis.celloop_editor.app.sessions.length === 3);
    const reopened = await ed(canon);
    if (reopened !== snapshot) {
      fs.writeFileSync(path.join(OUT, 'a.json'), JSON.stringify(JSON.parse(snapshot), null, 1));
      fs.writeFileSync(path.join(OUT, 'b.json'), JSON.stringify(JSON.parse(reopened), null, 1));
    }
    check(reopened === snapshot, 'reopened document is identical to what was saved');

    console.log('8. Jump to a middle frame and compare with the exported frame');
    const mid = await ed(() => Math.floor(globalThis.celloop_editor.app.timeline.frameCount / 2));
    await ed((f) => globalThis.celloop_editor.app.setFrame(f), mid);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, 'editor-middle-frame.png') });
    await ed(() => globalThis.celloop_editor.dock.show('properties'));
    const seqPromise = page.waitForEvent('download');
    await ed(() => globalThis.celloop_editor.commands.run('file.exportSequence'));
    await page.locator('dialog.form-dialog input[type=checkbox]').uncheck();
    await page.keyboard.press('Enter');
    const seq = await seqPromise;
    const zipPath = path.join(OUT, 'sequence.zip');
    await seq.saveAs(zipPath);
    const cmp = await ed(async ([bytes, f]) => {
      const { app, readZip, framePixels, movieFrames } = globalThis.celloop_editor;
      const files = await readZip(new Uint8Array(bytes));
      const names = [...files.keys()].sort();
      const png = files.get(names[f]);
      const img = await createImageBitmap(new Blob([png], { type: 'image/png' }));
      const c = new OffscreenCanvas(img.width, img.height);
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const exported = x.getImageData(0, 0, img.width, img.height).data;
      const live = (await framePixels(app.doc, movieFrames(app.doc)[f])).data;
      let diff = 0, nonBg = 0;
      for (let i = 0; i < live.length; i += 4) {
        if (Math.abs(live[i] - exported[i]) > 2 || Math.abs(live[i + 1] - exported[i + 1]) > 2 || Math.abs(live[i + 2] - exported[i + 2]) > 2) diff++;
        if (live[i] < 200) nonBg++;
      }
      return { count: names.length, diff, nonBg, w: img.width };
    }, [[...fs.readFileSync(zipPath)], mid]);
    check(cmp.count === after, `PNG sequence has ${cmp.count} frames`);
    check(cmp.nonBg > 500, 'middle frame shows the character');
    check(cmp.diff === 0, `exported frame ${mid + 1} matches the editor render pixel for pixel`);

    console.log('9. Publish HTML5 Canvas and play it');
    const [pub] = await Promise.all([page.waitForEvent('download'), ed(() => globalThis.celloop_editor.commands.run('file.publish'))]);
    const htmlPath = path.join(OUT, 'acceptance.html');
    await pub.saveAs(htmlPath);
    const p2 = await ctx.newPage();
    const pubErrors = [];
    p2.on('pageerror', (e) => pubErrors.push(e.message));
    await p2.goto(`file://${htmlPath}`);
    await p2.waitForTimeout(800);
    const painted = await p2.evaluate(() => {
      const c = document.getElementById('stage');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 200) n++;
      return n;
    });
    check(pubErrors.length === 0 && painted > 500, 'published page plays without errors');

    console.log('10. Publish HTML5 Canvas with CreateJS and compare the middle frame');
    const [cjsZip] = await Promise.all([page.waitForEvent('download'), ed(() => globalThis.celloop_editor.commands.run('file.publishCreateJS'))]);
    const cjsZipPath = path.join(OUT, cjsZip.suggestedFilename());
    await cjsZip.saveAs(cjsZipPath);
    await page.locator('dialog.form-dialog button', { hasText: 'Close' }).click();
    const cjsDir = path.join(OUT, 'createjs');
    const cjsFiles = await cjs.unzipTo(page, cjsZipPath, cjsDir);
    check(['index.html', 'project.js', 'libs/createjs.min.js', 'compatibility-report.txt'].every((f) => cjsFiles.some((p) => p.endsWith(`/${f}`))), `CreateJS folder written (${cjsFiles.length} files)`);
    const cjPage = await cjs.openPublished(ctx, cjsDir);
    const [midRef] = await cjs.editorFrames(page, [mid]);
    const [jump] = await cjs.compare(cjPage, [midRef], [mid], 'jump');
    await cjs.snapshot(cjPage, path.join(OUT, 'createjs-middle-frame.png'));
    check(jump.within >= 0.98, `CreateJS frame ${mid + 1} matches the editor (${(jump.within * 100).toFixed(2)}% of pixels within 8/255)`);
    check(cjPage.errors.length === 0, 'CreateJS page runs without errors');
    await cjPage.close();

    console.log('11. CreateJS coverage: every frame of a feature-complete document, and a button');
    const fixture = await page.evaluate(`(${buildFixture.toString()})()`);
    const fxDir = path.join(OUT, 'createjs-fixture');
    const fxReport = await cjs.publish(page, fxDir, fixture);
    const fxFrames = [...Array(fixture.scenes.reduce((a, s) => a + s.timeline.frameCount, 0)).keys()];
    const fxRefs = await cjs.editorFrames(page, fxFrames, fixture);
    const fxPage = await cjs.openPublished(ctx, fxDir);
    const played = await cjs.compare(fxPage, fxRefs, fxFrames, 'play');
    const worst = played.reduce((a, b) => (b.within < a.within ? b : a));
    check(worst.within >= 0.98, `all ${fxFrames.length} frames match while playing (worst: frame ${worst.frame + 1}, ${(worst.within * 100).toFixed(2)}%)`);
    check(fxReport.length > 0 && fxReport.every((l) => /baked|cached|ColorFilter|triangles|Filters and blend|3D movie clips/.test(l)), `compatibility report lists ${fxReport.length} approximations`);
    const btn = await cjs.clickButton(fxPage, 'goBtn');
    check(btn.up === 0 && btn.over === 1 && btn.down === 2, 'published button shows Up, Over and Down');
    check(btn.after === 23 && fxPage.traces.includes('clicked'), 'button click runs its script (root.gotoAndStop("end"))');
    check(fxPage.errors.length === 0, 'no errors in the CreateJS page');
    await fxPage.close();

    console.log('12. Effects panel, Combine Objects, SVG export and the light theme');
    const mainTab = await ed(() => globalThis.celloop_editor.app.active);
    await ed((d) => globalThis.celloop_editor.openDoc(globalThis.celloop_editor.normalizeDoc(d)), fixture);
    await page.waitForTimeout(300);
    const pixelsOf = () => ed(async () => {
      const e = globalThis.celloop_editor;
      const px = await e.framePixels(e.app.doc, e.movieFrames(e.app.doc)[0]);
      return Array.from(px.data.filter((_, i) => i % 4 !== 3 && i % 16 === 0));
    });
    const fxBefore = await pixelsOf();
    await ed(() => {
      const { app, dock } = globalThis.celloop_editor;
      app.layerId = 'l_clip';
      app.selection = [{ layerId: 'l_clip', id: 'spin1' }];
      dock.show('effects');
      app.emit('ui');
    });
    await page.waitForTimeout(200);
    await page.locator('.panel-effects button', { hasText: 'Drop Shadow' }).click();
    await page.locator('.panel-effects select').first().selectOption('screen');
    await page.waitForTimeout(200);
    const fxEl = await ed(() => globalThis.celloop_editor.app.selectedElements()[0].el);
    check(fxEl.filters?.[0]?.kind === 'shadow' && fxEl.blend === 'screen', 'Effects panel adds a Drop Shadow and sets the Screen blend mode');
    const fxAfter = await pixelsOf();
    check(fxAfter.some((v, i) => v !== fxBefore[i]), 'the filter changes the rendered frame');
    // React panels: Scene adds a scene, History steps back to before it.
    const scenesBefore = await ed(() => {
      globalThis.celloop_editor.dock.show('scene');
      return globalThis.celloop_editor.app.doc.scenes.length;
    });
    await page.locator('.panel-scene button', { hasText: 'Add' }).click();
    const added = await page.locator('.panel-scene .scene-item').count();
    await ed(() => globalThis.celloop_editor.dock.show('history'));
    const histItems = page.locator('.panel-history .history-item');
    await histItems.nth((await histItems.count()) - 2).click();
    const scenesAfter = await ed(() => globalThis.celloop_editor.app.doc.scenes.length);
    check(added === scenesBefore + 1 && scenesAfter === scenesBefore, `React panels: Scene › Add makes scene ${added}, clicking the step before it in History undoes it`);
    await ed(() => {
      const { app, dock } = globalThis.celloop_editor;
      app.switchScene(app.doc.scenes[0].id);
      dock.show('effects');
    });
    await ed(() => {
      const { app } = globalThis.celloop_editor;
      const layer = app.addLayer('normal', 'Combine');
      app.layerId = layer.id;
      app.edit('Shapes', () => layer.keyframes[0].elements.push(
        { id: 'big', kind: 'rect', x: 500, y: 300, w: 100, h: 100, radius: 0, style: { stroke: '#000000', strokeWidth: 0, fill: '#ff0000' } },
        { id: 'hole', kind: 'oval', x: 525, y: 325, w: 50, h: 50, start: 0, end: 360, inner: 0, style: { stroke: '#000000', strokeWidth: 0, fill: '#0000ff' } },
      ));
      app.selection = [{ layerId: layer.id, id: 'big' }, { layerId: layer.id, id: 'hole' }];
    });
    await page.locator('.menubar-item', { hasText: 'Modify' }).dispatchEvent('pointerdown');
    await page.locator('.menu-popup .menu-item', { hasText: 'Combine Objects' }).hover();
    await page.locator('.menu-popup .menu-item', { hasText: 'Punch' }).click();
    await page.waitForTimeout(200);
    const punched = await ed(() => globalThis.celloop_editor.app.layer.keyframes[0].elements.map((e) => ({ kind: e.kind, contours: e.contours?.length ?? 0 })));
    check(punched.length === 1 && punched[0].kind === 'bezier' && punched[0].contours === 1, 'Modify › Combine Objects › Punch cuts a hole (one shape, one inner contour)');
    const holePx = await ed(async () => {
      const e = globalThis.celloop_editor;
      const px = await e.framePixels(e.app.doc, e.movieFrames(e.app.doc)[0]);
      const at = (x, y) => Array.from(px.data.slice((y * px.width + x) * 4, (y * px.width + x) * 4 + 3));
      return { hole: at(550, 350), ring: at(510, 310) };
    });
    check(holePx.ring[0] > 200 && holePx.ring[2] < 60 && !(holePx.hole[0] > 200 && holePx.hole[2] < 60), 'the punched hole shows what is behind it');
    await ed(() => globalThis.celloop_editor.commands.run('file.exportSvg'));
    await page.waitForSelector('dialog.form-dialog');
    const [svgDl] = await Promise.all([page.waitForEvent('download'), page.locator('dialog.form-dialog button', { hasText: 'Export' }).click()]);
    const svgPath = path.join(OUT, svgDl.suggestedFilename());
    await svgDl.saveAs(svgPath);
    const svgText = fs.readFileSync(svgPath, 'utf8');
    const svgMatch = await ed(async (svg) => {
      const e = globalThis.celloop_editor;
      const doc = e.app.doc;
      const ref = await e.framePixels(doc, e.movieFrames(doc)[0]);
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = doc.width;
      c.height = doc.height;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const a = x.getImageData(0, 0, doc.width, doc.height).data;
      let ok = 0;
      for (let p = 0; p < a.length; p += 4) if (Math.max(...[0, 1, 2, 3].map((k) => Math.abs(a[p + k] - ref.data[p + k]))) <= 16) ok++;
      return ok / (doc.width * doc.height);
    }, svgText);
    check(svgText.includes('<filter') && svgText.includes('mix-blend-mode:screen') && svgText.includes('<mask'), `${svgDl.suggestedFilename()}: vector SVG with filters, blend modes and masks (${(svgText.length / 1024).toFixed(0)} KB)`);
    check(svgMatch >= 0.95, `the SVG renders like the stage (${(svgMatch * 100).toFixed(2)}% of pixels within 16/255)`);
    // SVG import: a hand-written SVG through File › Import to Stage becomes editable shapes.
    const extSvgPath = path.join(OUT, 'import-test.svg');
    fs.writeFileSync(extSvgPath, `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 200 150">
  <defs>
    <linearGradient id="lg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>
    <clipPath id="cp"><circle cx="150" cy="40" r="25"/></clipPath>
  </defs>
  <rect x="0" y="0" width="200" height="150" fill="#fffbe6"/>
  <g transform="translate(20 20) rotate(10)">
    <rect width="60" height="40" rx="6" fill="url(#lg)" stroke="#222" stroke-width="2"/>
    <circle cx="30" cy="70" r="15" fill="#4caf50" opacity="0.6"/>
  </g>
  <path d="M100 100 h60 v40 h-60 z M115 110 h30 v20 h-30 z" fill="#9c27b0" fill-rule="evenodd"/>
  <polyline points="10,140 40,110 70,140" fill="none" stroke="#ff9800" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <g clip-path="url(#cp)"><rect x="120" y="10" width="60" height="60" fill="#03a9f4"/><rect x="150" y="10" width="30" height="60" fill="#e91e63"/></g>
  <ellipse cx="100" cy="40" rx="20" ry="10" fill="none" stroke="#333" stroke-width="1.5" stroke-dasharray="4 3"/>
</svg>`);
    const [svgChooser] = await Promise.all([page.waitForEvent("filechooser"), ed(() => globalThis.celloop_editor.commands.run("file.importStage"))]);
    await svgChooser.setFiles(extSvgPath);
    await page.waitForFunction(() => globalThis.celloop_editor.app.doc.library.some((i) => i.kind === 'symbol' && i.name === 'import-test'), null, { timeout: 10000 });
    const svgIn = await ed(async (svg) => {
      const e = globalThis.celloop_editor;
      const sym = e.app.doc.library.find((i) => i.kind === 'symbol' && i.name === 'import-test');
      const els = sym.timeline.layers[0].keyframes[0].elements;
      const sel = e.app.selection[0];
      const placed = e.app.layer.keyframes.some((k) => k.elements.some((el) => el.id === sel?.id && el.kind === 'instance' && el.symbolId === sym.id));
      const d = JSON.parse(JSON.stringify(e.app.doc));
      d.width = 400;
      d.height = 300;
      d.background = '#ffffff';
      d.scenes = [{ id: 's1', name: 'Scene 1', timeline: { frameCount: 1, layers: [{ ...d.scenes[0].timeline.layers[0], keyframes: [{ frame: 0, elements: els, transform: { x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 }, tween: null }] }] } }];
      const doc = e.normalizeDoc(d);
      const mine = await e.framePixels(doc, e.movieFrames(doc)[0]);
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = 400;
      c.height = 300;
      const x = c.getContext('2d');
      x.fillStyle = '#ffffff';
      x.fillRect(0, 0, 400, 300);
      x.drawImage(img, 0, 0, 400, 300);
      const a = x.getImageData(0, 0, 400, 300).data;
      let ok = 0;
      for (let p = 0; p < a.length; p += 4) if (Math.max(...[0, 1, 2].map((k) => Math.abs(a[p + k] - mine.data[p + k]))) <= 24) ok++;
      return { n: els.length, shapes: els.filter((el) => el.kind === 'bezier').length, holes: els.some((el) => el.contours?.length), placed, within: ok / (400 * 300) };
    }, fs.readFileSync(extSvgPath, 'utf8'));
    check(svgIn.placed && svgIn.shapes === svgIn.n && svgIn.n >= 7 && svgIn.holes, `File › Import to Stage: SVG becomes a graphic symbol of ${svgIn.n} editable shapes, placed and selected`);
    check(svgIn.within >= 0.97, `the imported shapes draw like the browser's SVG (${(svgIn.within * 100).toFixed(2)}% of pixels within 24/255)`);
    await ed(() => globalThis.celloop_editor.commands.run('view.themeLight'));
    await page.waitForTimeout(200);
    const light = await ed(() => ({ cls: document.documentElement.classList.contains('theme-light'), bg: getComputedStyle(document.querySelector('.timeline')).backgroundColor, saved: localStorage.getItem('celloop.theme') }));
    await page.screenshot({ path: path.join(OUT, 'light-theme.png') });
    const lum = (light.bg.match(/\d+/g) || []).slice(0, 3).map(Number);
    check(light.cls && light.saved === 'light' && lum.every((v) => v > 180), `View › Theme › Light applies and is remembered (timeline background ${light.bg})`);
    await ed(() => globalThis.celloop_editor.commands.run('view.themeDark'));
    await ed((i) => globalThis.celloop_editor.app.switchTo(i), mainTab);
    await page.waitForTimeout(200);

    console.log('13. Export video with sound (frame-exact encoder)');
    // A 1 s 440 Hz tone on its own audio layer, starting at frame 7.
    await ed(() => {
      const rate = 48000, n = rate;
      const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
      const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin((i / rate) * 2 * Math.PI * 440) * 20000, true);
      let bin = '';
      const u = new Uint8Array(buf);
      for (let i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
      const { app } = globalThis.celloop_editor;
      app.edit('Add tone', () => app.doc.library.push({ id: 'tone', kind: 'sound', name: 'Tone', folder: '', src: 'data:audio/wav;base64,' + btoa(bin), duration: 1, peaks: [] }));
      const layer = app.addLayer('audio', 'Voice');
      app.edit('Place tone', () => layer.keyframes.push({ frame: 6, elements: [], transform: layer.keyframes[0].transform, tween: null, sound: { assetId: 'tone', sync: 'event', loops: 1 } }));
    });
    const total = await ed(() => globalThis.celloop_editor.movieFrames(globalThis.celloop_editor.app.doc).length);
    await ed(() => globalThis.celloop_editor.commands.run('file.exportVideo'));
    await page.waitForSelector('dialog.form-dialog');
    await page.locator('dialog.form-dialog select').nth(2).selectOption('720');
    const t0 = Date.now();
    const [vid] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.locator('dialog.form-dialog button', { hasText: 'Export' }).click()]);
    const vidPath = path.join(OUT, vid.suggestedFilename());
    await vid.saveAs(vidPath);
    const secs = (Date.now() - t0) / 1000;
    const info = await ed((bytes) => globalThis.celloop_editor.inspectMedia(new Uint8Array(bytes)), [...fs.readFileSync(vidPath)]);
    check(info.frames === total && info.height === 720, `${vid.suggestedFilename()}: ${info.videoCodec} ${info.width}×${info.height}, ${info.frames} of ${total} frames`);
    check(Math.abs(info.duration - total / 24) < 0.1, `duration ${info.duration.toFixed(2)} s matches ${total} frames at 24 fps`);
    check(!!info.audioCodec && info.sampleRate === 48000, `soundtrack encoded (${info.audioCodec}, ${info.sampleRate} Hz)`);
    check(secs < total / 24, `encoded faster than real time (${secs.toFixed(1)} s for ${(total / 24).toFixed(1)} s of movie)`);

    console.log('14. Export MOV at another frame rate, and transparent WebM');
    const exportWith = async (container, fps, transparent) => {
      await ed(() => globalThis.celloop_editor.commands.run('file.exportVideo'));
      await page.waitForSelector('dialog.form-dialog');
      const sel = page.locator('dialog.form-dialog select');
      const options = await sel.nth(0).locator('option').evaluateAll((o) => o.map((x) => x.value));
      if (!options.includes(container)) {
        await page.locator('dialog.form-dialog button', { hasText: 'Cancel' }).click();
        return null;
      }
      await sel.nth(0).selectOption(container);
      await sel.nth(2).selectOption('doc');
      await sel.nth(3).selectOption(fps);
      await page.locator('dialog.form-dialog input[type=checkbox]').nth(0).setChecked(transparent);
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.locator('dialog.form-dialog button', { hasText: 'Export' }).click()]);
      const file = path.join(OUT, `${container}-${fps}-${dl.suggestedFilename()}`);
      await dl.saveAs(file);
      return { name: dl.suggestedFilename(), info: await ed((bytes) => globalThis.celloop_editor.inspectMedia(new Uint8Array(bytes)), [...fs.readFileSync(file)]) };
    };
    const mov = await exportWith('mov', '30', false);
    if (mov) {
      const want = Math.round((total / 24) * 30);
      check(mov.name.endsWith('.mov') && /mov|quicktime/i.test(mov.info.format) && mov.info.frames === want, `${mov.name}: ${mov.info.format}, ${mov.info.videoCodec}, ${mov.info.frames} frames at 30 fps (${want} expected)`);
      check(mov.info.audioCodec === 'pcm-s16' && Math.abs(mov.info.duration - total / 24) < 0.1, `MOV sound is uncompressed PCM and the duration is kept (${mov.info.duration.toFixed(2)} s)`);
    } else console.log('  - no MOV encoder on this machine (H.264/H.265); skipped');
    const alpha = await exportWith('webm', 'doc', true);
    if (alpha) check(alpha.info.transparent && alpha.info.cornerAlpha !== null && alpha.info.cornerAlpha <= 8 && alpha.info.frames === total, `${alpha.name}: transparent ${alpha.info.videoCodec} WebM, ${alpha.info.frames} frames, background alpha ${alpha.info.cornerAlpha}`);

    console.log('15. Export ProRes 4444 with FFmpeg');
    await ed(() => globalThis.celloop_editor.commands.run('file.exportFFmpeg'));
    await page.waitForSelector('dialog.form-dialog');
    const ffSel = page.locator('dialog.form-dialog select');
    await ffSel.nth(0).selectOption('prores4444');
    await ffSel.nth(2).selectOption('doc');
    await page.locator('dialog.form-dialog input[type=checkbox]').nth(0).setChecked(true);
    await page.locator('dialog.form-dialog input[type=checkbox]').nth(1).setChecked(true);
    const ffT0 = Date.now();
    const [ffDl] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), page.locator('dialog.form-dialog button', { hasText: 'Export' }).click()]);
    const ffPath = path.join(OUT, `ffmpeg-${ffDl.suggestedFilename()}`);
    await ffDl.saveAs(ffPath);
    const ffSecs = (Date.now() - ffT0) / 1000;
    const ff = await ed(async (bytes) => {
      const e = globalThis.celloop_editor;
      const doc = e.app.doc;
      const mf = e.movieFrames(doc);
      const k = Math.floor(mf.length / 2);
      const back = await e.ffmpegFrame(new Uint8Array(bytes), 'mov', k);
      const img = await createImageBitmap(new Blob([back.png], { type: 'image/png' }));
      const c = new OffscreenCanvas(img.width, img.height);
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const a = x.getImageData(0, 0, img.width, img.height).data;
      const ref = await e.framePixels(doc, mf[k], true);
      let ok = 0;
      for (let p = 0; p < a.length; p += 4) if (Math.max(...[0, 1, 2, 3].map((q) => Math.abs(a[p + q] - ref.data[p + q]))) <= 24) ok++;
      return { info: back.info, w: img.width, h: img.height, corner: a[3], within: ok / (a.length / 4), frames: (back.info.match(/Duration: (\d+):(\d+):([\d.]+)/) || []).slice(1).map(Number) };
    }, [...fs.readFileSync(ffPath)]);
    check(/prores \(4444\)/.test(ff.info) && /yuva444/.test(ff.info) && ff.corner === 0, `${ffDl.suggestedFilename()}: ProRes 4444 with alpha (background alpha ${ff.corner}), ${ff.w}×${ff.h}, made in ${ffSecs.toFixed(1)} s`);
    check(/Audio: pcm_s16le/.test(ff.info), 'FFmpeg MOV carries the soundtrack as PCM');
    check(ff.within >= 0.98, `decoded ProRes frame matches the editor (${(ff.within * 100).toFixed(2)}% of pixels within 24/255)`);

    console.log('16. GPU rendering (PixiJS)');
    const gpu = await ed(async (fx) => {
      const e = globalThis.celloop_editor;
      const doc = e.normalizeDoc(fx);
      const mf = e.movieFrames(doc);
      let worst = { within: 2, frame: -1 };
      const stats = { native: 0, cached: 0, canvas: 0 };
      let name = '';
      for (let i = 0; i < mf.length; i++) {
        const ref = await e.framePixels(doc, mf[i]);
        const g = await e.gpuFrame(doc, i);
        if (!g) return null;
        name = g.name;
        for (const k of Object.keys(stats)) stats[k] += g.stats[k];
        const a = g.pixels.data;
        let ok = 0;
        for (let p = 0; p < a.length; p += 4) if (Math.max(Math.abs(a[p] - ref.data[p]), Math.abs(a[p + 1] - ref.data[p + 1]), Math.abs(a[p + 2] - ref.data[p + 2])) <= 24) ok++;
        const within = ok / (a.length / 4);
        if (within < worst.within) worst = { within, frame: i };
      }
      return { worst, stats, name, frames: mf.length };
    }, fixture);
    check(!!gpu && gpu.stats.native > gpu.stats.cached + gpu.stats.canvas, gpu ? `PixiJS (${gpu.name}) drew ${gpu.stats.native} objects on the GPU, ${gpu.stats.cached} from cached textures, ${gpu.stats.canvas} through Canvas 2D` : 'WebGL is available');
    check(gpu.worst.within >= 0.98, `all ${gpu.frames} frames of the feature document match the Canvas renderer (worst: frame ${gpu.worst.frame + 1}, ${(gpu.worst.within * 100).toFixed(2)}%)`);

    console.log('17. Test Movie');
    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(500);
    check(await page.locator('.test-movie canvas').isVisible(), 'Test Movie window open');
    await page.waitForFunction(() => /PixiJS/.test(document.querySelector('.tm-renderer')?.textContent ?? ''), null, { timeout: 10000 });
    check(true, `Test Movie draws with ${await page.locator('.tm-renderer').textContent()}`);
    await page.screenshot({ path: path.join(OUT, 'test-movie.png') });
    await page.keyboard.press('Escape');

    console.log('18. Shapes, SVG effects, languages and panels');
    const wasm = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'ffmpeg-core', 'ffmpeg-core.wasm')).toString('latin1');
    check(wasm.includes('Lesser General Public License') && wasm.includes('configuration: --target-os=none') && !wasm.includes('--enable-gpl'), `bundled FFmpeg core is LGPL (${(wasm.length / 1048576).toFixed(1)} MB, no --enable-gpl)`);
    const opt = await ed(() => {
      const { app } = globalThis.celloop_editor;
      const layer = app.addLayer('normal', 'Optimize');
      app.layerId = layer.id;
      const pts = [];
      for (let i = 0; i <= 300; i++) pts.push(300 + i, 300 + Math.sin(i / 20) * 30);
      app.edit('Wobble', () => layer.keyframes[0].elements.push({ id: 'wob', kind: 'path', pts, closed: false, style: { stroke: '#000000', strokeWidth: 3, fill: null } }));
      app.selection = [{ layerId: layer.id, id: 'wob' }];
      return pts.length / 2;
    });
    await ed(() => globalThis.celloop_editor.commands.run('modify.shape.optimize'));
    await page.waitForSelector('dialog.form-dialog');
    await page.locator('dialog.form-dialog button', { hasText: 'OK' }).click();
    await page.waitForTimeout(300);
    const optEl = await ed(() => globalThis.celloop_editor.app.layer.keyframes[0].elements.map((e) => ({ kind: e.kind, nodes: e.nodes?.length ?? 0 })));
    check(optEl.length === 1 && optEl[0].kind === 'bezier' && optEl[0].nodes < opt / 5, `Modify › Shape › Optimize Curves: ${opt} points became ${optEl[0].nodes} Bézier anchors`);
    await ed(() => globalThis.celloop_editor.commands.run('edit.undo'));
    const fxSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><defs><filter id="b"><feGaussianBlur stdDeviation="4"/></filter></defs><rect x="20" y="20" width="80" height="80" fill="#f00" filter="url(#b)"/><circle cx="140" cy="140" r="40" fill="#00f" style="mix-blend-mode:multiply" opacity="0.5"/></svg>';
    const svgFx = await ed(async (t) => {
      const r = await globalThis.celloop_editor.importSVG(t);
      const insts = r.elements.filter((e) => e.kind === 'instance');
      return { symbols: r.symbols.length, filters: insts.flatMap((i) => (i.filters ?? []).map((f) => f.kind)), blends: insts.map((i) => i.blend).filter(Boolean), alpha: insts.map((i) => i.fx?.alpha) };
    }, fxSvg);
    check(svgFx.symbols >= 2 && svgFx.filters.includes('blur') && svgFx.blends.includes('multiply'), `SVG import keeps effects: ${svgFx.symbols} effect symbols, filters [${svgFx.filters}], blend [${svgFx.blends}]`);
    await ed(async () => (await globalThis.celloop_editor.i18n()).setLanguage('de'));
    await page.waitForTimeout(300);
    const deMenu = await page.locator('.menubar-item').allTextContents();
    check(deMenu.some((m) => /Datei/.test(m)) && deMenu.some((m) => /Bearbeiten/.test(m)), `Window › Language › Deutsch relabels the menus (${deMenu.slice(0, 4).join(', ')})`);
    await page.screenshot({ path: path.join(OUT, 'german.png') });
    await ed(async () => (await globalThis.celloop_editor.i18n()).setLanguage('en'));
    await page.waitForTimeout(300);
    check((await page.locator('.menubar-item').allTextContents()).some((m) => /File/.test(m)), 'switching back to English restores the menus');
    await ed(() => globalThis.celloop_editor.dock.show('library'));
    await page.waitForTimeout(300);
    const panels = await ed(() => ({ lib: document.querySelectorAll('.lib-item').length, n: globalThis.celloop_editor.app.doc.library.length }));
    check(panels.lib >= panels.n && panels.n > 0, `React Library panel lists all ${panels.n} items`);
    await ed(() => globalThis.celloop_editor.dock.show('properties'));
    await page.waitForTimeout(200);
    check(await page.locator('.dock-body:visible').filter({ hasText: /Document|Frame rate|Object|Tool/ }).count() > 0, 'React Properties panel renders');

    check(errors.length === 0, `no console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    console.log(`\nAll ${step} checks passed. Output in ${OUT}`);
  } finally {
    await browser.close();
    try {
      if (process.platform === 'win32') server.kill();
      else process.kill(-server.pid);
    } catch {
      // already gone
    }
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
