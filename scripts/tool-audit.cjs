// Drives every tool and the main frame/symbol commands through the real UI and
// reports which behave like the Animate reference and which do not. Unlike
// acceptance.cjs it does not stop at the first failure.
//
//   npm run build && node scripts/tool-audit.cjs
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 4181;
const results = [];
function check(area, cond, msg) {
  results.push({ area, ok: !!cond, msg });
  console.log(`${cond ? '  ✓' : '  ✗'} [${area}] ${msg}`);
}

async function main() {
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
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(`http://localhost:${PORT}/`);
    await page.waitForFunction(() => !!globalThis.celloop_editor);
    const ed = (fn, arg) => page.evaluate(fn, arg);
    const box = await page.locator('#stage').boundingBox();
    const scr = async (x, y) => {
      const s = await ed(([x, y]) => {
        const m = globalThis.celloop_editor.stage.view();
        return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
      }, [x, y]);
      return { x: box.x + s.x, y: box.y + s.y };
    };
    const move = async (x, y) => {
      const s = await scr(x, y);
      await page.mouse.move(s.x, s.y);
    };
    const drag = async (pts, mods = []) => {
      for (const k of mods) await page.keyboard.down(k);
      await move(...pts[0]);
      await page.mouse.down();
      for (const p of pts.slice(1)) {
        const a = await scr(...p);
        await page.mouse.move(a.x, a.y, { steps: 4 });
      }
      await page.mouse.up();
      for (const k of mods) await page.keyboard.up(k);
      await page.waitForTimeout(80);
    };
    const click = async (x, y, opts = {}) => {
      const s = await scr(x, y);
      await page.mouse.click(s.x, s.y, opts);
      await page.waitForTimeout(80);
    };
    const fresh = async () => {
      await page.keyboard.press('Escape');
      await ed(() => {
        const { app, openDoc } = globalThis.celloop_editor;
        const d = JSON.parse(JSON.stringify(app.doc));
        d.name = 'Audit';
        d.scenes = [d.scenes[0]];
        d.scenes[0].timeline = { frameCount: 24, layers: [{ ...d.scenes[0].timeline.layers[0], type: 'normal', parentId: null, keyframes: [{ frame: 0, elements: [], transform: { x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 }, tween: null }] }] };
        d.library = [];
        openDoc(d);
        app.opts.objectDrawing = false;
        app.setTool('select');
      });
      await page.waitForTimeout(150);
      await page.locator('#stage').click({ position: { x: 5, y: 5 } }).catch(() => {});
      await page.keyboard.press('Escape');
      await ed(() => globalThis.celloop_editor.app.edit('Reset', () => (globalThis.celloop_editor.app.layer.keyframes[0].elements.length = 0)));
    };
    const els = () => ed(() => globalThis.celloop_editor.app.resolved().elements.map((e) => JSON.parse(JSON.stringify(e))));
    const kf = () => ed(() => globalThis.celloop_editor.app.layer.keyframes.map((k) => ({ frame: k.frame, n: k.elements.length, tween: k.tween?.kind ?? k.tween?.type ?? null })));
    const key = (k) => page.keyboard.press(k).then(() => page.waitForTimeout(80));
    const undo = () => key('Control+z');
    const bbox = (e) => ed((e) => globalThis.celloop_editor.app.selectionBounds && (() => {
      const app = globalThis.celloop_editor.app;
      const save = app.selection;
      app.selection = [{ layerId: app.layer.id, id: e.id }];
      const b = app.selectionBounds();
      app.selection = save;
      return b;
    })(), e);

    // ---------------------------------------------------------------- drawing
    console.log('Drawing tools');
    await fresh();
    await key('r');
    await drag([[300, 200], [420, 280]]);
    let e = await els();
    check('Rectangle (R)', e.length === 1 && e[0].kind === 'rect' && Math.abs(e[0].w - 120) < 3 && Math.abs(e[0].h - 80) < 3, `drag makes a 120×80 rectangle (${e.map((x) => `${x.kind} ${Math.round(x.w)}×${Math.round(x.h)}`)})`);
    await drag([[500, 200], [560, 230]], ['Shift']);
    e = await els();
    check('Rectangle (R)', e[1] && Math.abs(e[1].w - e[1].h) < 2, `Shift constrains to a square (${e[1] && `${Math.round(e[1].w)}×${Math.round(e[1].h)}`})`);
    await drag([[700, 300], [740, 330]], ['Alt']);
    e = await els();
    check('Rectangle (R)', e[2] && Math.abs(e[2].x - 660) < 3 && Math.abs(e[2].w - 80) < 3, `Alt draws from the centre (${e[2] && `x ${Math.round(e[2].x)} w ${Math.round(e[2].w)}`})`);
    await move(100, 100);
    await page.mouse.down();
    await move(150, 150);
    await key('Escape');
    await page.mouse.up();
    check('Rectangle (R)', (await els()).length === 3, 'Escape cancels a shape being drawn');
    await click(800, 450);
    check('Rectangle (R)', (await els()).length === 3, 'a click without a drag creates no invisible shape');

    await fresh();
    await key('o');
    await drag([[300, 200], [400, 260]]);
    e = await els();
    check('Oval (O)', e[0]?.kind === 'oval' && Math.abs(e[0].w - 100) < 3, `drag makes an oval (${e[0]?.kind})`);
    await drag([[500, 200], [560, 230]], ['Shift']);
    e = await els();
    check('Oval (O)', e[1] && Math.abs(e[1].w - e[1].h) < 2, 'Shift makes a circle');

    await fresh();
    await key('n');
    await drag([[300, 300], [400, 310]], ['Shift']);
    e = await els();
    const ln = e[0];
    check('Line (N)', ln && (ln.kind === 'line' || ln.kind === 'path'), `drag makes a line (${ln?.kind})`);
    if (ln?.kind === 'line') check('Line (N)', Math.abs(ln.h) < 1, `Shift snaps the angle to 45° steps (rise ${ln.h.toFixed(1)})`);

    await fresh();
    await ed(() => globalThis.celloop_editor.app.setTool('star'));
    await drag([[400, 300], [460, 360]]);
    e = await els();
    check('PolyStar', e[0]?.kind === 'star', `drag makes a polygon or star (${e[0]?.kind})`);

    await fresh();
    await key('Shift+y');
    await drag([[300, 300], [330, 320], [360, 300], [390, 330], [420, 300]]);
    e = await els();
    check('Pencil (Shift+Y)', e.length === 1 && (e[0].kind === 'path' || e[0].kind === 'bezier'), `freehand line recorded (${e[0]?.kind})`);
    await fresh();
    await ed(() => (globalThis.celloop_editor.app.opts.pencilMode = 'straighten'));
    await key('Shift+y');
    await drag([[300, 300], [350, 302], [400, 299], [400, 350], [401, 400]]);
    await page.waitForTimeout(200);
    e = await els();
    check('Pencil (Shift+Y)', e.length === 1 && e[0].kind === 'bezier', `Straighten mode cleans the line into a Bézier (${e[0]?.kind})`);
    await ed(() => (globalThis.celloop_editor.app.opts.pencilMode = 'ink'));
    await fresh();
    await key('b');
    await drag([[300, 300], [350, 320], [400, 300]]);
    e = await els();
    check('Brush (B)', e.length === 1, `brush stroke recorded (${e[0]?.kind})`);
    const pixel = (x, y) => ed(async ([x, y]) => {
      const c = globalThis.celloop_editor;
      const p = await c.framePixels(c.app.doc, c.movieFrames(c.app.doc)[0]);
      return Array.from(p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 3));
    }, [x, y]);
    const brushMode = async (mode) => {
      await fresh();
      await ed(() => Object.assign(globalThis.celloop_editor.app.opts, { fillColor: '#ffff00', strokeColor: '#000000', strokeWidth: 8 }));
      await key('r');
      await drag([[300, 200], [400, 300]]);
      await ed((m) => Object.assign(globalThis.celloop_editor.app.opts, { brushMode: m, brushType: 'classic', brushSize: 20, fillColor: '#0000ff' }), mode);
      await key('b');
      await drag([[350, 250], [450, 250], [550, 250]]);
      await page.waitForTimeout(250);
      return { fill: await pixel(330, 250), edge: await pixel(400, 250), out: await pixel(500, 250) };
    };
    const isBlue = (p) => p[2] > 200 && p[0] < 60 && p[1] < 60;
    let bm = await brushMode('normal');
    check('Brush (B)', isBlue(bm.fill) || isBlue(bm.edge) || isBlue(bm.out), 'Paint Normal paints over everything');
    bm = await brushMode('fills');
    check('Brush (B)', isBlue(bm.out) && !isBlue(bm.edge), `Paint Fills keeps outlines on top (outline pixel ${bm.edge}, empty ${bm.out})`);
    bm = await brushMode('behind');
    check('Brush (B)', isBlue(bm.out) && !isBlue(bm.edge), `Paint Behind paints only empty areas (outline ${bm.edge}, empty ${bm.out})`);
    bm = await brushMode('inside');
    check('Brush (B)', !isBlue(bm.out) && !isBlue(bm.edge), `Paint Inside stays inside the fill it started in (outside ${bm.out})`);
    await fresh();
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await ed(() => globalThis.celloop_editor.app.selectAll());
    await ed(() => Object.assign(globalThis.celloop_editor.app.opts, { brushMode: 'selection', brushType: 'classic', brushSize: 20, fillColor: '#0000ff' }));
    await key('b');
    await drag([[200, 250], [500, 250]]);
    await page.waitForTimeout(250);
    check('Brush (B)', isBlue(await pixel(330, 250)) && !isBlue(await pixel(460, 250)), 'Paint Selection paints only inside the selected fill');
    await ed(() => (globalThis.celloop_editor.app.opts.brushMode = 'normal'));
    await fresh();
    await key('p');
    await click(300, 300);
    await click(400, 300);
    await click(400, 400);
    await click(300, 300);
    e = await els();
    check('Pen (P)', e.length === 1 && e[0].closed, `clicking the first point closes the path (${e[0]?.kind}, closed ${e[0]?.closed})`);
    await key('p');
    await move(500, 300);
    await page.mouse.down();
    await move(540, 260);
    await page.mouse.up();
    await click(600, 300);
    await key('Enter');
    e = await els();
    const curved = e[1]?.nodes?.some((n) => n.hx !== undefined ? Math.hypot((n.hx ?? 0) - n.x, (n.hy ?? 0) - n.y) > 5 : Math.hypot(n.out?.x ?? 0, n.out?.y ?? 0) > 5 || Math.hypot(n.ox ?? 0, n.oy ?? 0) > 5);
    check('Pen (P)', e.length === 2 && e[1].closed === false, `Enter finishes an open path (${e.length} shapes)`);
    check('Pen (P)', !!curved, 'drag on a point makes a smooth curve handle');

    // Selection / transforms
    console.log('Selection and transforms');
    await fresh();
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await key('v');
    await click(350, 250);
    let sel = await ed(() => globalThis.celloop_editor.app.selection.length);
    check('Selection (V)', sel === 1, 'click selects a shape');
    await drag([[350, 250], [450, 250]]);
    e = await els();
    const movedX = e[0].x + (e[0].tf?.x ?? 0);
    check('Selection (V)', Math.abs(movedX - 400) < 4, `drag moves the selection by 100 (x now ${Math.round(movedX)})`);
    await undo();
    e = await els();
    check('Selection (V)', Math.abs(e[0].x + (e[0].tf?.x ?? 0) - 300) < 2, 'Undo puts it back');
    await page.keyboard.press('Escape');
    await drag([[250, 150], [480, 350]]);
    sel = await ed(() => globalThis.celloop_editor.app.selection.length);
    check('Selection (V)', sel === 1, 'marquee drag selects what it encloses');
    await key('Escape');
    await click(600, 600);
    // Reshape an unselected raw edge by pulling it.
    const before = JSON.stringify((await els())[0]);
    await drag([[400, 250], [440, 250]]);
    const after = (await els())[0];
    check('Selection (V)', JSON.stringify(after) !== before && (after.kind === 'bezier' || after.kind === 'path'), `pulling an unselected edge reshapes it (${after.kind})`);

    await fresh();
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await key('v');
    await click(350, 250);
    await key('q');
    // Scale with the right-middle handle.
    await drag([[400, 250], [450, 250]]);
    let b = await ed(() => globalThis.celloop_editor.app.selectionBounds());
    check('Free Transform (Q)', b && Math.abs(b.w - 150) < 6, `side handle scales width (${b && Math.round(b.w)})`);
    await undo();
    // Rotate from outside a corner.
    await drag([[412, 312], [300, 350]]);
    e = await els();
    const rot = e[0].tf?.r ?? 0;
    check('Free Transform (Q)', Math.abs(rot) > 5, `dragging outside a corner rotates (${rot.toFixed(1)}°)`);

    await fresh();
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await key('a');
    await click(300, 200);
    await drag([[300, 200], [280, 180]]);
    e = await els();
    check('Subselection (A)', e[0].kind === 'bezier' || e[0].kind === 'path', `dragging a corner anchor converts and moves it (${e[0].kind})`);

    await fresh();
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await drag([[500, 200], [600, 300]]);
    await key('l');
    await drag([[280, 180], [420, 180], [420, 320], [280, 320], [280, 180]]);
    sel = await ed(() => globalThis.celloop_editor.app.selection.length);
    check('Lasso (L)', sel >= 1, `lasso selects the enclosed shape (${sel} selected)`);
    await key('Escape');
    await ed(() => ((globalThis.celloop_editor.app.opts.lassoMode = 'polygon'), globalThis.celloop_editor.app.deselect()));
    for (const q of [[480, 180], [620, 180], [620, 320]]) await click(...q);
    await click(480, 320);
    await key('Enter');
    sel = await ed(() => globalThis.celloop_editor.app.selection.length);
    check('Lasso (L)', sel === 1, `Polygon Lasso: clicked corners select the second shape (${sel} selected)`);
    await ed(() => (globalThis.celloop_editor.app.opts.lassoMode = 'freehand'));

    // Fills, ink, eyedropper, eraser
    console.log('Paint tools');
    await fresh();
    await ed(() => (globalThis.celloop_editor.app.opts.fillColor = '#ffffff'));
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await ed(() => (globalThis.celloop_editor.app.opts.fillColor = '#00ff00'));
    await key('k');
    await click(350, 250);
    e = await els();
    check('Paint Bucket (K)', JSON.stringify(e).toLowerCase().includes('#00ff00'), 'click inside a shape fills it');
    await fresh();
    await ed(() => (globalThis.celloop_editor.app.opts.fillColor = '#ff00ff'));
    await key('n');
    for (const [a, c] of [[[300, 200], [400, 200]], [[400, 200], [400, 300]], [[400, 300], [300, 300]], [[300, 300], [300, 200]]]) await drag([a, c]);
    await key('k');
    await click(350, 250);
    e = await els();
    check('Paint Bucket (K)', JSON.stringify(e).toLowerCase().includes('#ff00ff'), `fills a region closed by separate lines (${e.length} elements)`);
    await fresh();
    await key('Shift+y');
    await drag([[300, 200], [400, 200], [400, 300], [300, 300], [300, 206]]);
    await ed(() => (globalThis.celloop_editor.app.opts.fillColor = '#123456'));
    await key('k');
    await click(350, 250);
    e = await els();
    check('Paint Bucket (K)', JSON.stringify(e).toLowerCase().includes('#123456'), 'closes a small gap in the outline');

    await fresh();
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await ed(() => {
      const o = globalThis.celloop_editor.app.opts;
      o.strokeColor = '#ff0000';
      o.strokeWidth = 9;
    });
    await key('s');
    await click(300, 250);
    e = await els();
    check('Ink Bottle (S)', e[0].style?.stroke?.toLowerCase() === '#ff0000' && e[0].style.strokeWidth === 9, `click applies stroke colour and size (${e[0].style?.stroke} ${e[0].style?.strokeWidth})`);

    await fresh();
    await ed(() => (globalThis.celloop_editor.app.opts.fillColor = '#abcdef'));
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await ed(() => (globalThis.celloop_editor.app.opts.fillColor = '#000000'));
    await key('i');
    await click(350, 250);
    const picked = await ed(() => globalThis.celloop_editor.app.opts.fillColor);
    check('Eyedropper (I)', picked.toLowerCase() === '#abcdef', `samples the fill (${picked})`);
    const toolAfter = await ed(() => globalThis.celloop_editor.app.tool);
    check('Eyedropper (I)', toolAfter === 'bucket', `switches to the Paint Bucket after sampling a fill (${toolAfter})`);

    await fresh();
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await key('e');
    await drag([[280, 250], [420, 250]]);
    e = await els();
    check('Eraser (E)', JSON.stringify(e) !== '[]' && (e.length !== 1 || e[0].kind !== 'rect' || e.some((x) => x.kind === 'erase')), `erasing across a shape changes it (${e.map((x) => x.kind)})`);
    const eraseMode = async (mode, pts = [[250, 250], [450, 250]]) => {
      await fresh();
      await ed(() => Object.assign(globalThis.celloop_editor.app.opts, { fillColor: '#ffff00', strokeColor: '#000000', strokeWidth: 8 }));
      await key('r');
      await drag([[300, 200], [400, 300]]);
      await ed((m) => Object.assign(globalThis.celloop_editor.app.opts, { eraserMode: m, eraserSize: 30 }), mode);
      await key('e');
      if (mode === 'faucet') await click(...pts[0]);
      else await drag(pts);
      await page.waitForTimeout(250);
      return { fill: await pixel(350, 250), edge: await pixel(301, 250), els: await els() };
    };
    const isYellow = (p) => p[0] > 200 && p[1] > 200 && p[2] < 80;
    const isBlack = (p) => p[0] < 70 && p[1] < 70 && p[2] < 70;
    let em = await eraseMode('fills');
    check('Eraser (E)', !isYellow(em.fill) && isBlack(em.edge), `Erase Fills removes fill but keeps the outline (fill ${em.fill}, outline ${em.edge})`);
    em = await eraseMode('lines');
    check('Eraser (E)', isYellow(em.fill) && !isBlack(em.edge), `Erase Lines removes outline but keeps the fill (fill ${em.fill}, outline ${em.edge})`);
    em = await eraseMode('inside', [[350, 250], [450, 250]]);
    check('Eraser (E)', !isYellow(em.fill) && isBlack(em.edge), 'Erase Inside erases only inside the fill it started in');
    em = await eraseMode('faucet', [[350, 250]]);
    check('Eraser (E)', !isYellow(em.fill) && isBlack(em.edge), `Faucet removes the whole fill with one click (fill ${em.fill})`);
    em = await eraseMode('faucet', [[300, 250]]);
    check('Eraser (E)', isYellow(em.fill) && !isBlack(em.edge), 'Faucet on an outline removes the whole outline');
    await ed(() => (globalThis.celloop_editor.app.opts.eraserMode = 'normal'));

    // Merge vs object drawing
    console.log('Merge and Object Drawing');
    for (const obj of [false, true]) {
      await fresh();
      await ed((o) => (globalThis.celloop_editor.app.opts.objectDrawing = o), obj);
      await ed(() => (globalThis.celloop_editor.app.opts.fillColor = '#0000ff'));
      await key('o');
      await drag([[300, 200], [400, 300]]);
      await ed(() => (globalThis.celloop_editor.app.opts.fillColor = '#ff0000'));
      await key('r');
      await drag([[350, 250], [450, 350]]);
      await key('v');
      await click(440, 340);
      await drag([[440, 340], [640, 340]]);
      const px = await ed(async () => {
        const x = globalThis.celloop_editor;
        const p = await x.framePixels(x.app.doc, x.movieFrames(x.app.doc)[0]);
        const at = (a, b) => Array.from(p.data.slice((b * p.width + a) * 4, (b * p.width + a) * 4 + 3));
        return at(370, 270);
      });
      const blue = px[2] > 200 && px[0] < 60;
      check(obj ? 'Object Drawing (J)' : 'Merge Drawing', obj ? blue : !blue, `${obj ? 'object' : 'merge'} mode: moving the square away ${obj ? 'leaves the circle whole' : 'leaves a cut in the circle'} (pixel ${px})`);
    }

    // Text
    console.log('Text');
    await fresh();
    await key('t');
    await click(300, 300);
    await page.keyboard.type('Hello');
    await key('Escape');
    e = await els();
    check('Text (T)', e.some((x) => x.kind === 'text' && /Hello/.test(x.text)), `click and type creates text (${e.map((x) => x.kind)})`);
    const w0 = await ed(() => { const a = globalThis.celloop_editor.app; a.selectAll(); return a.selectionBounds().w; });
    await ed(() => globalThis.celloop_editor.app.editSelection('Track', (x) => (x.tracking = 10)));
    const w1 = await ed(() => globalThis.celloop_editor.app.selectionBounds().w);
    check('Text (T)', w1 > w0 + 30, `letter spacing widens the text (${Math.round(w0)} → ${Math.round(w1)} px)`);

    // Gradient transform
    await fresh();
    await ed(() => Object.assign(globalThis.celloop_editor.app.opts, { fillColor: { type: 'linear', angle: 0, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }, strokeWidth: 0 }));
    await key('r');
    await drag([[300, 200], [500, 300]]);
    const g0 = await pixel(310, 250);
    await key('f');
    await click(400, 250);
    await drag([[500, 250], [300, 250]]);
    const g1 = await pixel(310, 250);
    check('Gradient Transform (F)', g0[0] > 200 && g1[2] > 200, `dragging the end handle reverses the gradient (left edge ${g0} → ${g1})`);
    await drag([[400, 250], [450, 280]]);
    e = await els();
    check('Gradient Transform (F)', Math.abs(e[0].style.fill.cx - 450) < 2 && Math.abs(e[0].x - 300) < 1, 'dragging the centre moves the gradient, not the shape');
    await undo();
    await undo();
    check('Gradient Transform (F)', (await els())[0].style.fill.cx === undefined, 'Undo restores the gradient');

    // Caps and joins
    await fresh();
    await ed(() => Object.assign(globalThis.celloop_editor.app.opts, { strokeWidth: 30, strokeColor: '#000000', cap: 'butt' }));
    await key('n');
    await drag([[300, 400], [500, 400]]);
    const capPx = await pixel(292, 400);
    check('Stroke caps', !isBlack(capPx), `cap "None" ends the line at its end point (pixel past the end ${capPx})`);
    await ed(() => Object.assign(globalThis.celloop_editor.app.opts, { strokeWidth: 3, cap: 'round' }));

    // Timeline
    console.log('Timeline');
    await fresh();
    await key('r');
    await drag([[300, 200], [400, 300]]);
    await ed(() => globalThis.celloop_editor.app.setFrame(9));
    await key('F6');
    let k = await kf();
    check('Timeline F6', k.length === 2 && k[1].frame === 9 && k[1].n === 1, `Insert Keyframe at frame 10 copies the content (${JSON.stringify(k)})`);
    await ed(() => globalThis.celloop_editor.app.setFrame(14));
    await key('F7');
    k = await kf();
    check('Timeline F7', k.length === 3 && k[2].n === 0, 'Insert Blank Keyframe makes an empty keyframe');
    const fc0 = await ed(() => globalThis.celloop_editor.app.timeline.frameCount);
    await ed(() => globalThis.celloop_editor.app.setFrame(3));
    await key('F5');
    k = await kf();
    check('Timeline F5', k[1].frame === 10, `Insert Frame pushes later keyframes along (${k.map((x) => x.frame)})`);
    await key('Shift+F5');
    k = await kf();
    check('Timeline Shift+F5', k[1].frame === 9, `Remove Frames pulls them back (${k.map((x) => x.frame)})`);
    await ed(() => globalThis.celloop_editor.app.setFrame(9));
    await key('Shift+F6');
    k = await kf();
    check('Timeline Shift+F6', k.length === 2, `Clear Keyframe removes the key, not the time (${k.map((x) => x.frame)})`);
    const fc1 = await ed(() => globalThis.celloop_editor.app.timeline.frameCount);
    check('Timeline Shift+F6', fc1 >= fc0, `frame count kept (${fc0} → ${fc1})`);

    // Tweens
    console.log('Tweens');
    await fresh();
    await key('r');
    await drag([[100, 300], [150, 350]]);
    await key('v');
    await ed(() => globalThis.celloop_editor.app.selectAll());
    await key('F8');
    await page.locator('dialog.form-dialog input').first().fill('Box');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    await ed(() => globalThis.celloop_editor.commands.run('insert.motionTween'));
    await page.waitForTimeout(100);
    await ed(() => globalThis.celloop_editor.app.setFrame(23));
    await ed(() => globalThis.celloop_editor.app.selectAll());
    await drag([[125, 325], [725, 325]]);
    const mid = await ed(() => {
      const { app } = globalThis.celloop_editor;
      app.setFrame(11);
      const el = app.resolved().elements[0];
      return el?.tf?.x ?? null;
    });
    check('Motion tween', mid !== null && mid > 150 && mid < 650, `moving the object at a later frame creates an in-between at frame 12 (x offset ${mid && Math.round(mid)})`);

    await fresh();
    await key('o');
    await drag([[300, 300], [400, 400]]);
    await ed(() => globalThis.celloop_editor.app.setFrame(19));
    await key('F7');
    await key('r');
    await drag([[500, 300], [600, 400]]);
    await ed(() => globalThis.celloop_editor.app.setFrame(5));
    await ed(() => globalThis.celloop_editor.commands.run('insert.shapeTween'));
    await page.waitForTimeout(100);
    const shapeMid = await ed(() => {
      const { app } = globalThis.celloop_editor;
      app.setFrame(10);
      return app.resolved().elements.map((x) => x.kind);
    });
    check('Shape tween', shapeMid.length === 1 && shapeMid[0] !== 'oval' && shapeMid[0] !== 'rect', `circle morphs to a square (frame 11 shows ${shapeMid})`);
    await ed(() => globalThis.celloop_editor.app.setFrame(0));
    await key('Control+Shift+H');
    const hints = await ed(() => globalThis.celloop_editor.app.layer.keyframes.map((k) => k.hints?.length ?? 0));
    check('Shape tween', hints.filter((n) => n === 1).length === 2, `Ctrl+Shift+H adds a shape hint to the start and end keyframes (${hints})`);

    // Symbols
    console.log('Symbols');
    await fresh();
    await key('r');
    await drag([[300, 300], [350, 350]]);
    await ed(() => globalThis.celloop_editor.app.selectAll());
    await key('F8');
    await page.locator('dialog.form-dialog input').first().fill('Btn');
    await page.locator('dialog.form-dialog select').first().selectOption('button');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    const btn = await ed(() => {
      const { app } = globalThis.celloop_editor;
      const s = app.doc.library.find((i) => i.name === 'Btn');
      return s && { type: s.type, frames: s.timeline.frameCount, labels: s.timeline.layers.flatMap((l) => l.keyframes.map((k) => k.label)).filter(Boolean) };
    });
    check('Button symbol', btn?.type === 'button', `Convert to Symbol › Button (${JSON.stringify(btn)})`);
    check('Button symbol', btn && btn.frames >= 4, 'button has Up / Over / Down / Hit frames');

    // 3D
    console.log('3D');
    await fresh();
    await key('r');
    await drag([[300, 300], [380, 360]]);
    await ed(() => globalThis.celloop_editor.app.selectAll());
    await key('F8');
    await page.locator('dialog.form-dialog input').first().fill('Card');
    await page.locator('dialog.form-dialog select').first().selectOption('movieclip');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    await key('Shift+W');
    await drag([[340, 330], [400, 310]]);
    const d3 = (await els())[0]?.d3;
    check('3D Rotation (Shift+W)', d3 && d3.ry > 10 && d3.rx > 1, `dragging a movie clip turns it in 3D (${JSON.stringify(d3)})`);
    await key('g');
    await drag([[340, 330], [340, 380]], ['Shift']);
    const d3z = (await els())[0]?.d3;
    check('3D Translation (G)', d3z && d3z.z > 20, `Shift-drag moves it in depth (z ${d3z?.z})`);
    const persp = await ed(async () => {
      const e = globalThis.celloop_editor;
      const before = await e.framePixels(e.app.doc, e.movieFrames(e.app.doc)[0]);
      const el = e.app.resolved().elements[0];
      return { w: e.app.selectionBounds()?.w, kind: el.kind, filled: before.data.some((v, i) => i % 4 === 0 && v < 200) };
    });
    check('3D Rotation (Shift+W)', persp.filled && persp.w > 0, `drawn in perspective (bounds ${persp.w?.toFixed(1)} px wide)`);
    // Effects panel: the new filters on the same movie clip.
    await ed(() => globalThis.celloop_editor.dock.show('effects'));
    await page.waitForTimeout(150);
    const fx = await ed(() => [...document.querySelectorAll('button')].map((b) => b.textContent.trim()));
    check('Filters', ['Bevel', 'Gradient Glow', 'Gradient Bevel'].every((n) => fx.includes(n)), 'Effects panel offers Bevel, Gradient Glow and Gradient Bevel');

    // Bitmap fills and the Magic Wand
    console.log('Bitmap fill / Magic Wand');
    await fresh();
    await ed(async () => {
      const { app } = globalThis.celloop_editor;
      const c = document.createElement('canvas');
      c.width = 100;
      c.height = 80;
      const x = c.getContext('2d');
      x.fillStyle = '#ff0000';
      x.fillRect(0, 0, 50, 80);
      x.fillStyle = '#0000ff';
      x.fillRect(50, 0, 50, 80);
      app.edit('Import', () => {
        app.doc.library.push({ id: 'bm', kind: 'bitmap', name: 'Pic.png', folder: '', src: c.toDataURL(), width: 100, height: 80 });
        app.layer.keyframes[0].elements.push({ id: 'b1', kind: 'bitmap', assetId: 'bm', w: 200, h: 160, tf: { x: 300, y: 300, r: 0, sx: 1, sy: 1, kx: 0, ky: 0, px: 0, py: 0 } });
      });
      app.selection = [{ layerId: app.layer.id, id: 'b1' }];
      await new Promise((r) => setTimeout(r, 300));
    });
    await key('Control+b');
    let bf = await els();
    check('Break Apart bitmap', bf.length === 1 && bf[0].style?.fill?.type === 'bitmap', `Ctrl+B turns a bitmap into a bitmap-filled shape (${bf[0]?.kind})`);
    await ed(() => {
      const { app } = globalThis.celloop_editor;
      app.setTool('lasso');
      app.opts.lassoMode = 'wand';
      app.emit('ui');
    });
    await click(330, 340);
    await page.waitForTimeout(400);
    bf = await els();
    await key('Delete');
    const afterWand = await els();
    const red = await pixel(330, 340);
    check('Magic Wand', bf.length === 2 && afterWand.length === 1 && !(red[0] > 200 && red[2] < 60), `selects the red half as its own shape; Delete removes it (${bf.length} → ${afterWand.length})`);

    // Edit Multiple Frames
    console.log('Edit Multiple Frames');
    await fresh();
    await ed(() => {
      const { app } = globalThis.celloop_editor;
      const st = { stroke: '#000000', strokeWidth: 0, fill: '#00aa00' };
      app.edit('setup', () => {
        app.layer.keyframes = [0, 1, 2].map((f) => ({ frame: f, elements: [{ id: 'g' + f, kind: 'rect', x: 100 + f * 50, y: 100, w: 40, h: 40, radius: 0, style: st }], transform: { x: 0, y: 0, rotation: 0, scale: 1, alpha: 1, px: 0, py: 0 }, tween: null }));
      });
      app.setFrame(1);
      app.onionBefore = 2;
      app.onionAfter = 2;
      globalThis.celloop_editor.commands.run('view.editMultiple');
      app.selectAll();
    });
    await key('Shift+ArrowDown');
    const multi = await ed(() => globalThis.celloop_editor.app.layer.keyframes.map((k) => k.elements[0].tf?.y ?? 0));
    await ed(() => globalThis.celloop_editor.commands.run('view.editMultiple'));
    check('Edit Multiple Frames', multi.every((y) => y === 10), `nudging moves the artwork in every keyframe of the range (${multi})`);

    // Asset Warp pins
    console.log('Asset Warp pins');
    await fresh();
    await ed(() => {
      const { app } = globalThis.celloop_editor;
      app.edit('setup', () => app.layer.keyframes[0].elements.push({ id: 'w', kind: 'rect', x: 100, y: 100, w: 200, h: 100, radius: 0, style: { stroke: '#000000', strokeWidth: 0, fill: '#0000ff' } }));
      app.setTool('warp');
    });
    await click(110, 150);
    await page.keyboard.down('Alt');
    await click(110, 150);
    await page.keyboard.up('Alt');
    await drag([[290, 150], [290, 250]]);
    const warp = await ed(() => {
      const e = globalThis.celloop_editor.app.layer.keyframes[0].elements[0];
      const near = (x, y) => { let best = null, d = Infinity; for (let i = 0; i < e.warpRest.length; i += 2) { const k = Math.hypot(e.warpRest[i] - x, e.warpRest[i + 1] - y); if (k < d) { d = k; best = { x: e.pts[i], y: e.pts[i + 1] }; } } return best; };
      return { pins: e.pins, left: near(100, 200), right: near(300, 200) };
    });
    check('Asset Warp', warp.pins?.length === 2 && warp.pins[0].frozen && warp.pins[1].parent === 0, `click adds pins, the second joined to the first by a bone; Alt+click freezes one (${warp.pins?.length} pins)`);
    check('Asset Warp', Math.abs(warp.left.y - 200) < 12 && Math.abs(warp.pins[1].x - 290) < 2 && Math.abs(warp.pins[1].y - 250) < 2 && warp.right.y > 240, `the bone turns about the frozen pin: its end follows the pointer, the far corner swings down (${warp.right.y.toFixed(0)}), the frozen side stays (${warp.left.y.toFixed(0)})`);
    // Hard and soft bones: the middle of a soft limb bends, a hard one stays straight.
    const bend = async (hard) => {
      await fresh();
      await ed(() => {
        const { app } = globalThis.celloop_editor;
        app.edit('setup', () => app.layer.keyframes[0].elements.push({ id: 'w', kind: 'rect', x: 100, y: 130, w: 300, h: 40, radius: 0, style: { stroke: '#000000', strokeWidth: 0, fill: '#0000ff' } }));
        app.setTool('warp');
      });
      await click(110, 150);
      await page.keyboard.down('Alt');
      await click(110, 150);
      await page.keyboard.up('Alt');
      await click(390, 150);
      if (hard) {
        await page.keyboard.down('Shift');
        await click(390, 150);
        await page.keyboard.up('Shift');
      }
      await drag([[390, 150], [110, 430]]);
      return ed(() => {
        const e = globalThis.celloop_editor.app.layer.keyframes[0].elements[0];
        let best = 0, d = Infinity;
        for (let i = 0; i < e.warpRest.length; i += 2) { const k = Math.hypot(e.warpRest[i] - 250, e.warpRest[i + 1] - 130); if (k < d) { d = k; best = i; } }
        return { hard: !!e.pins[1].hard, mid: { x: e.pts[best], y: e.pts[best + 1] } };
      });
    };
    const hardB = await bend(true);
    const softB = await bend(false);
    check('Asset Warp', hardB.hard && Math.abs(hardB.mid.x - 130) < 15, `Shift+click makes a hard bone: the limb turns rigidly (middle at x ${hardB.mid.x.toFixed(0)})`);
    check('Asset Warp', !softB.hard && softB.mid.x > hardB.mid.x + 25, `a soft bone bends the limb (middle at x ${softB.mid.x.toFixed(0)})`);
    // Pin propagation: a pin added on one keyframe appears on the other.
    await fresh();
    await ed(() => {
      const { app } = globalThis.celloop_editor;
      app.edit('setup', () => {
        const k0 = app.layer.keyframes[0];
        k0.elements.push({ id: 'w', kind: 'rect', x: 100, y: 100, w: 200, h: 100, radius: 0, style: { stroke: '#000000', strokeWidth: 0, fill: '#0000ff' } });
        app.layer.keyframes.push({ ...JSON.parse(JSON.stringify(k0)), frame: 10 });
      });
      app.setTool('warp');
    });
    await click(120, 150);
    await ed(() => { const a = globalThis.celloop_editor.app; a.frame = 10; a.emit('frame'); });
    const prop = await ed(() => globalThis.celloop_editor.app.layer.keyframes.map((k) => k.elements[0].pins?.length ?? 0));
    check('Asset Warp', prop[0] === 1 && prop[1] === 1, `Pin propagation adds the pin to the asset's other keyframes (${prop})`);
    await undo();
    const prop2 = await ed(() => globalThis.celloop_editor.app.layer.keyframes.map((k) => k.elements[0].pins?.length ?? 0));
    check('Asset Warp', prop2[0] === 0 && prop2[1] === 0, `one undo removes it everywhere (${prop2})`);

    // Illustrator / PDF import: a PDF-compatible file through File › Import to Stage.
    console.log('Illustrator import');
    await fresh();
    {
      const fs = require('node:fs');
      const os = require('node:os');
      const content = 'q 1 0 0 1 50 50 cm 0.2 0.6 0.9 rg 0 0 m 0 100 l 100 100 l 100 0 l h f Q 1 0 0 RG 6 w 200 50 m 260 150 300 50 350 120 c S';
      const pdf = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Contents 4 0 R /Resources << >> >> endobj\n4 0 obj << /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n%%EOF`;
      const file = path.join(os.tmpdir(), 'celloop-audit.ai');
      fs.writeFileSync(file, pdf);
      const [fc] = await Promise.all([page.waitForEvent('filechooser'), ed(() => globalThis.celloop_editor.commands.run('file.importStage'))]);
      await fc.setFiles(file);
      await page.waitForFunction(() => globalThis.celloop_editor.app.doc.library.length > 0, null, { timeout: 10000 }).catch(() => {});
      const ai = await ed(() => {
        const { app } = globalThis.celloop_editor;
        const sym = app.doc.library.find((i) => i.kind === 'symbol');
        const els = sym ? sym.timeline.layers[0].keyframes[0].elements : [];
        return { n: els.length, fills: els.map((e) => e.style?.fill), strokes: els.map((e) => e.style?.stroke), placed: app.layer.keyframes[0].elements.length };
      });
      check('Import .ai', ai.n === 2 && ai.placed === 1 && ai.fills.includes('#3399e6') && ai.strokes.includes('#ff0000'), `an Illustrator (PDF-compatible) file comes in as editable shapes (${ai.n} shapes, fills ${ai.fills.join(' ')})`);
    }

    // Views
    console.log('View');
    await fresh();
    const z0 = await ed(() => globalThis.celloop_editor.stage.view()[0]);
    await key('Control+=');
    const z1 = await ed(() => globalThis.celloop_editor.stage.view()[0]);
    check('Zoom', z1 > z0, `Ctrl+= zooms in (${z0.toFixed(2)} → ${z1.toFixed(2)})`);
    const undoLen = await ed(() => globalThis.celloop_editor.app.history.done.length);
    check('Zoom', undoLen === 0, 'zooming is not an undo step');
    await key('h');
    const v0 = await ed(() => globalThis.celloop_editor.stage.view()[4]);
    await drag([[400, 400], [500, 400]]);
    const v1 = await ed(() => globalThis.celloop_editor.stage.view()[4]);
    check('Hand (H)', Math.abs(v1 - v0) > 20, 'Hand drag pans the view');
    await key('v');
    const s0 = await scr(400, 400);
    await page.keyboard.down('Space');
    await page.mouse.move(s0.x, s0.y);
    await page.mouse.down();
    await page.mouse.move(s0.x + 100, s0.y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    const v2 = await ed(() => globalThis.celloop_editor.stage.view()[4]);
    check('Temporary pan', Math.abs(v2 - v1) > 20, 'Space + drag pans with any tool');
    check('Temporary pan', (await els()).length === 0, 'Space + drag does not draw or move anything');

    check('Console', errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
    const bad = results.filter((r) => !r.ok);
    console.log(`\n${results.length - bad.length} of ${results.length} behave like the reference. Not yet:`);
    for (const r of bad) console.log(`  - [${r.area}] ${r.msg}`);
  } finally {
    await browser.close();
    try {
      if (process.platform === 'win32') server.kill();
      else process.kill(-server.pid);
    } catch {}
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
