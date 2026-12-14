# CelLoop

A free 2D animation studio for the desktop. You draw with a pen tablet, build symbols with their own timelines, tween, lip-sync, move a camera, and publish to video, GIF, PNG sequences or an HTML5 Canvas page. It runs on Windows, with macOS and Linux builds too, and also in a browser.

![Workspace: menu bar, document tabs, tools, stage with onion skin, docked panels, timeline](docs/screenshot.png)

## What's in it

**Workspace**
- Stage on a pasteboard. You can zoom, pan (Space or middle button) and rotate the view (Alt + wheel, or Shift+H).
- Document tabs, and an edit bar that shows your path (`Scene 1 › Head › Mouth`) as you go into symbols.
- Docked panels. You can regroup them by dragging tabs, tear them off into floating windows, collapse them, or shrink them to icons. CelLoop remembers the layout.
- Resizable timeline and dock, plus rulers, draggable guides and a grid. Snapping works to the grid, guides, objects and the stage.
- Dark and light themes (**View › Theme**). CelLoop remembers your choice.
- **GPU playback** (**View › GPU Rendering for Playback**, on by default): playing on the stage and Test Movie draw with PixiJS on the graphics card. Shapes are tessellated once and reused, so busy scenes play more smoothly. Anything PixiJS can't draw identically (text, dashed strokes, holes, warped bitmaps, filters, blend modes, the eraser) is drawn by the normal renderer into a texture, so playback looks the same as editing and exports. Without WebGL, CelLoop uses its normal renderer.

**Menus**
- File, Edit, View, Insert, Modify, Text, Commands, Control, Debug, Window and Help.
- Every menu item is a command. You can change any shortcut in **Edit › Keyboard Shortcuts**.

**Tools**
- Selection (move, or bend raw edges to reshape them), Subselection (points and handles on every contour, holes included; double-click the outline to add a point), Lasso, Polygon Lasso and Magic Wand (selects a colour region of a broken-apart bitmap), Free Transform, and Gradient Transform (F) to move, rotate and resize a gradient or bitmap fill.
- Drawing: Pen, Pencil and Line, plus Classic, Fluid and Paint brushes. The brushes are pressure-sensitive with a pen tablet such as XP-Pen or Wacom. Brush modes: Paint Normal, Fills, Behind, Selection and Inside. Pencil modes: Straighten, Smooth and Ink.
- Shapes: Rectangle and Oval primitives, and PolyStar.
- Paint Bucket with gap closing, Ink Bottle, Eyedropper, and Text with letter spacing.
- Eraser modes: Erase Normal, Fills, Lines, Selected Fills and Inside, the Faucet (removes a whole fill or outline with one click), and Erase Objects.
- Strokes have caps (none, round, square), joins (round, bevel, miter) and a miter limit.
- Bone (IK), Asset Warp, Hand, Zoom, Rotate View and Camera.
- **Asset Warp rigs:** pins joined by bones bend bitmaps and shapes. Drag a joint and the chain turns about the nearest frozen joint. Soft bones bend the artwork smoothly, hard bones carry it rigidly (Shift+click). Alt+click freezes a joint. Mesh density and pin propagation (adding a pin to every keyframe of the asset) are in Properties. A classic tween between two poses swings the bones instead of squashing the artwork.
- **3D Rotation** (Shift+W) and **3D Translation** (G) for movie clips, with a perspective angle and vanishing point in the Doc properties.
- **Bitmap fills:** fill any shape with a tiled picture (Colour panel › Bitmap fill), or Break Apart a bitmap to get one.
- **View › Snap to Pixels** puts drawing and moving on whole stage pixels.
- Merge Drawing and Object Drawing modes (switch with J).
- **Modify › Combine Objects** (Boolean operations, computed with Paper.js) on two or more filled shapes on one layer:
  - **Union**, **Intersect** and **Exclude** make one shape with the top shape's fill and stroke.
  - **Punch** cuts the top shape out of the shapes below it; **Crop** keeps only the parts under it. Those shapes keep their own fill and stroke.
  - Results keep their curves, and islands and holes stay part of one shape.
- **Modify › Shape:**
  - **Optimize Curves** (Ctrl+Alt+Shift+C) refits outlines with fewer points, keeps sharp corners, and reports how many points it removed.
  - **Smooth** and **Straighten**.
  - **Convert Lines to Fills** turns a stroke into a filled shape; a shape with a fill becomes its fill plus the stroke shape on top.
  - **Expand Fill** grows or insets a filled shape by a distance.
  - **Add Shape Hint** (Ctrl+Shift+H) and **Remove All Hints**: lettered markers that tell a shape tween which points go where.

See [docs/ANIMATE_COMPARISON.md](docs/ANIMATE_COMPARISON.md) for a chapter-by-chapter comparison with Adobe Animate.

**Languages**
- Window › Language: English, Español, Français, Deutsch, Português (Brasil), 日本語 and 简体中文. The menus, commands, tool names, panel tabs and panel controls, dialogs and the shortcut editor switch at once, without restarting. Longer help text and messages are still in English.
- Translations live in `scripts/locales.txt` (one line per string, all languages side by side); `node scripts/locales.cjs` rebuilds `src/locales/`.

**Panels**
- Properties, with Tool, Object, Frame and Doc tabs.
- Library, Assets, Color (solid and gradients), Swatches, Align, Transform and Info.
- **Effects:** filters and blend modes for symbol instances.
  - Filters: Blur, Drop Shadow, Glow, Bevel, Gradient Glow, Gradient Bevel and Adjust Colour (brightness, contrast, saturation and hue). Bevels and glows can be inner, outer or full, with knockout. You can stack them, reorder them and turn each one on or off.
  - Blend modes: Multiply, Screen, Overlay, Darken, Lighten, Add, Difference and the rest of the standard set.
  - Filters tween when both keyframes have the same filters in the same order.
- Frame Picker, Motion Editor (easing curves), Actions, Output, History and Scene.

**Timeline**
- Scrubbing, keyframes and exposures (F5 / F6 / F7).
- Motion, classic and shape tweens with easing: ease in/out, a custom curve in the Motion Editor, and named eases (Quad, Cubic, Quart, Quint, Sine, Expo, Circular, Back, Elastic and Bounce, each in, out or in & out). CreateJS publishes use the same formulas.
- Onion skin: earlier frames show in blue, later frames in green.
- Layers: drag to reorder, show/hide, lock, outlines.
- Layer types: folders, guide, mask, audio and camera layers, plus layer parenting.
- **Soft masks** (Layer Properties): the mask's brightness sets how much shows through, so a white-to-black gradient fades the masked layers out. They look the same on the stage, in exports and in HTML5 Canvas publishing.
- Frame editing: copy and paste frames, reverse frames, labels, and drag a span's end to retime it.
- **Edit Multiple Frames:** moves the selection in every keyframe of the onion-skin range at once.
- Document Settings › **Scale spans** keeps the length in seconds when you change the frame rate.
- Sound sync: Event, Start, Stop and Stream.

**Symbols and character work**
- Symbol types: graphic, movie clip and button.
- Edit symbols in place.
- Frame Picker for mouth sets.
- Auto Lip-Sync from a voice track.
- Audio layers with scrubbing.
- **Photoshop import:** a `.psd` comes in as a graphic symbol with one layer per Photoshop layer, in order, with their names, opacity and visibility. Groups become folders, type layers editable text, and layer styles (drop shadow, outer glow, bevel, colour overlay, stroke) and blend modes become filters, tints and blend modes.
- **Illustrator and PDF import:** an `.ai` (saved with “Create PDF Compatible File”, Illustrator's default) or `.pdf` comes in as editable artwork: fills, strokes, CMYK and spot colours, gradients, clipping paths and opacity. Text comes in as text fields, each Illustrator layer becomes a timeline layer (hidden ones stay hidden), and opacity masks become soft mask layers.
- **Open Animate files** (File › Open Animate File (FLA) or Open Animate Folder (XFL)): opens an FLA saved by Flash CS5 or later, or an Animate document, as a new CelLoop document. Shapes, gradients and bitmap fills, symbols and their library folders, instances with colour effects, filters and blend modes, bitmaps, sounds, text, layer folders, masks and guides, keyframes, labels, classic and shape tweens, CC motion tweens, classic motion guides, TLF text and advanced colour effects all carry over. Simple ActionScript (stop, play, gotoAndPlay, gotoAndStop, trace) keeps working; other ActionScript stays in the frame scripts as comments. What can't be carried over is listed when the file opens.
- **Save as Animate FLA** (File › Export): writes a copy Animate can open, with symbols, instances, filters, tweens, bitmaps and sounds.
- A ready-made talking head, blinking eyes and mouth poses in Assets.

**Test and publish**
- **Test Movie** (Ctrl+Enter) runs frame scripts, buttons, movie clips and sound. **Debug Movie** (Ctrl+Shift+Enter) adds a live clip tree and a trace output.
- **Video export:** every frame is rendered and encoded exactly, so no frames drop and it's usually much faster than real time. The soundtrack is mixed offline to the exact sample.
  - Formats: MP4 (H.264), MOV (H.264, with uncompressed PCM sound for editing software) or WebM (VP9). MP4 sound is AAC where the system has an encoder, otherwise Opus.
  - Settings: resolution (stage size, 720p, 1080p, 1440p or 4K), output frame rate, quality level or an exact bitrate, frame range, and sound on or off.
  - Transparent video: WebM (VP9) can keep the stage transparent.
- **SVG export** (File › Export › Export SVG): the current frame, or every frame as numbered SVGs in a zip. Shapes, gradients, text, bitmaps, masks, the eraser, colour effects, filters and blend modes become real SVG. Rasterised, it matches the stage on 98% or more of pixels; the rest are antialiased edges.
- **SVG import** (File › Import, or drag an `.svg` onto the stage): paths, basic shapes, groups, transforms, `<use>`, gradients, dashes, clip paths, text and embedded images become editable CelLoop shapes inside a new graphic symbol, placed at the SVG's own coordinates. Filters (blur, drop shadow, glow, saturate, hue-rotate, including CSS `filter:`), `mix-blend-mode` and group opacity become instance effects on a nested symbol; patterns use their first colour. Anything it can't bring in (other filter primitives, masks, linked images) is listed when the import finishes.
- **Export with FFmpeg** (File › Export): FFmpeg runs inside CelLoop, offline, for formats the built-in encoder can't make:
  - ProRes 4444 (.mov), with optional transparency, and ProRes 422 HQ, for video editing software.
  - AVI (Motion JPEG).
  - GIF with an optimised palette.
  - Sound is included as uncompressed PCM. It's slower than Export Video, which stays the quick choice for MP4 and WebM.
  - The FFmpeg inside CelLoop is an LGPL build (no GPL parts), made by `scripts/build-ffmpeg-lgpl.sh`. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Other exports:** PNG sequence (with an optional transparent background), animated GIF, a single PNG, or a sprite sheet.
- **Publish HTML5 Canvas** (File › Publish), two ways:
  - **CelLoop player** (Shift+F12): one self-contained `.html` file. It uses the same renderer as the editor, so every frame matches it pixel for pixel.
  - **CreateJS** (Ctrl+Shift+F12): a folder that web developers can edit. It contains `index.html`, a readable `project.js` with one `lib.*` MovieClip class per symbol, CreateJS 1.0 bundled in `libs/` (EaselJS, TweenJS, SoundJS and PreloadJS, so it works offline), and `images/` and `sounds/`.
    - Classic tweens become real `Tween.to()` calls with matching eases. Graphic symbols play synched, and buttons use `ButtonHelper` with their Hit frame.
    - Frame scripts and button actions keep the CelLoop script API, with frame numbers starting at 1.
    - Anything CreateJS can't express exactly (shape tweens, motion paths, camera moves, parented layers) is baked frame by frame. Tint, the eraser and Merge Drawing cut-outs are drawn through cached bitmaps.
    - Filters and blend modes are drawn with the canvas `filter` and composite properties. Browsers without canvas filters show the movie with filters off.
    - The output is close but not pixel-identical: in testing, 99.5% or more of pixels match the editor on every frame. Every approximation is listed in `compatibility-report.txt` and shown when you publish.

**Files**
- Opening a document whose fonts aren't installed lists them; their text uses a fallback font until you install them or choose another.
- A `.celloop` file is a zip package. You can also **Save as Uncompressed Folder** (`DOMDocument.json`, `LIBRARY/`, `media/`), which works well with version control.
- Crash recovery: unsaved work is written to a recovery file and offered back the next time CelLoop starts.
- In the desktop app, double-clicking a `.celloop` file opens it in CelLoop.

Every frame comes from the same renderer, so the stage, the exports and the published page all show the same picture.

## Default shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| V / A | Selection / Subselection | F5 / Shift+F5 | Insert / remove frame |
| Q | Free Transform | F6 / Shift+F6 | Keyframe / clear keyframe |
| L / P | Lasso / Pen | F7 | Blank keyframe |
| Shift+Y / N | Pencil / Line | F8 / Ctrl+F8 | Convert to / new symbol |
| B / Y | Brush / Paint Brush | Enter | Play / stop |
| R / O | Rectangle / Oval | , / . | Previous / next frame |
| K / S / I | Bucket / Ink / Eyedropper | Ctrl+Enter | Test Movie |
| E / T | Eraser / Text | Ctrl+G / Ctrl+Shift+G | Group / ungroup |
| M / W | Bone / Asset Warp | Ctrl+B | Break apart |
| Shift+W / G | 3D Rotation / 3D Translation | Ctrl+Shift+H | Add shape hint |
| H / Z / C | Hand / Zoom / Camera | Ctrl+Shift+V | Paste in place |
| Space | Temporary hand | Ctrl+L / Ctrl+F3 | Library / Properties |
| | | Shift+F12 / Ctrl+Shift+F12 | Publish (CelLoop player / CreateJS) |
| [ / ] | Brush size | Ctrl+S / Ctrl+Z | Save / undo |

## Getting started

```bash
npm install
npm run desktop     # build and launch the desktop app
npm run dev         # or run it in a browser at http://localhost:5173
npm test            # unit tests
npm run acceptance  # end-to-end acceptance shot in Chromium (needs Playwright)
npm run tool-audit  # uses every tool like a person would and compares it with Animate
```

The acceptance run drives the real UI from start to finish:
1. Draws a head with simulated pen pressure and converts it to a symbol.
2. Adds mouth poses (picking "O") and blinking eyes.
3. Extends a pause and moves the camera with a tween.
4. Undoes and redoes, then saves and reopens.
5. Jumps to a middle frame and checks that the exported PNG matches the editor render pixel for pixel.
6. Plays the published HTML5 page.
7. Publishes with CreateJS and compares the same middle frame.
8. Publishes a document that uses nearly every feature with CreateJS, compares all of its frames during playback, and clicks its button.
9. Adds a filter and blend mode in the Effects panel, punches a hole with Combine Objects, exports SVG and checks that it renders like the stage, imports a hand-written SVG through File › Import and checks it draws like the browser's rendering, and switches to the light theme.
10. Exports an MP4 with a soundtrack and reads it back, checking frame count, length and audio.
11. Exports a MOV at 30 fps (PCM sound) and a transparent WebM, and reads them back.
12. Exports ProRes 4444 with FFmpeg and decodes a frame back to check transparency, sound and pixels.
13. Draws every frame of the feature document with the GPU renderer (PixiJS) and compares it with the normal renderer.
14. Opens Test Movie and checks that it plays on the GPU.
15. Checks that the bundled FFmpeg core is LGPL, runs Optimize Curves on a freehand line, imports an SVG with a blur and a blend mode, switches the interface to German and back, and opens the React Library and Properties panels.

Step 9 also uses the React panels (Scene and History).

## Building installers

```bash
npm run dist:win    # Windows installer + portable .exe (run on Windows)
npm run dist:mac    # macOS .dmg (run on macOS)
npm run dist:linux  # Linux AppImage
```

The simplest way to get a Windows installer is GitHub Actions:
1. Open **Actions → Desktop builds → Run workflow**.
2. When it finishes, download the `CelLoop-Windows` artifact.

Pushing a tag such as `v0.10.0` also publishes a GitHub Release with the installers attached. The builds are not code-signed yet, so Windows SmartScreen will warn the first time you run one.

## Project layout

| Path | What it does |
|---|---|
| `src/model.ts`, `src/evaluate.ts` | Document model (scenes, library, layers, keyframes, tweens) and deterministic frame evaluation. |
| `src/render.ts`, `src/shapes.ts`, `src/geometry.ts` | Renderer shared by the stage, exports and player; shape building; matrices. |
| `src/app.ts`, `src/history.ts` | Editor state, edit levels, selection, undo/redo, playback. |
| `src/stage.ts`, `src/tools.ts`, `src/paint.ts` | Stage view, all drawing tools, bucket fill with gap closing. |
| `src/timeline.ts`, `src/frames.ts` | Timeline panel and frame commands. |
| `src/dock.ts`, `src/panels.ts`, `src/panels2.ts` | Docking workspace and panels. |
| `src/commands.ts`, `src/menubar.ts`, `src/main.ts`, `src/shell.ts` | Commands and shortcuts, menus, app wiring, Test Movie. |
| `src/runtime.ts`, `src/player/` | Movie runtime (scripts, buttons, clips, sound) and the standalone HTML5 player. |
| `src/audio.ts`, `src/lipsync.ts`, `src/assets.ts` | Editor sound, Auto Lip-Sync, built-in assets. |
| `src/export.ts`, `src/encode.ts`, `src/gif.ts` | Export and publish; frame-exact video encoder (WebCodecs + Mediabunny); GIF encoder. |
| `src/createjs.ts` | HTML5 Canvas publish through CreateJS: translates the document into `lib.*` MovieClip classes and TweenJS timelines. |
| `src/effects.ts` | Instance filters and blend modes. |
| `src/react/` | React panels (Effects, History, Output, Scene) and the controls they share; `host.tsx` puts a React component in the dock. |
| `src/eases.ts` | Named eases (power, sine, expo, circ, back, elastic, bounce). |
| `src/gpu.ts`, `src/gpuPref.ts` | GPU renderer with PixiJS for playback and Test Movie, and its View menu setting. |
| `src/ffmpegExport.ts` | Export with FFmpeg (ffmpeg.wasm): ProRes, AVI and palette GIF. |
| `src/boolean.ts` | Combine Objects (Union, Intersect, Punch, Crop, Exclude) with Paper.js. |
| `src/i18n.ts`, `src/locales/` | Interface languages (built from `scripts/locales.txt`). |
| `src/shapeOps.ts` | Modify › Shape: Optimize Curves, Smooth, Straighten, Convert Lines to Fills, Expand Fill. |
| `src/svg.ts` | SVG export, walking the timeline like the renderer. |
| `src/svgImport.ts` | SVG import: parses the file with Paper.js and turns it into editable shapes. |
| `src/theme.ts` | Dark and light themes, including colours for the canvas-drawn UI. |
| `src/storage.ts`, `src/zip.ts` | Project packages, folders and crash recovery. |
| `electron/` | Desktop shell: window, native dialogs, recovery file, file associations, safe preload bridge. |
| `scripts/acceptance.cjs`, `scripts/createjs-*.cjs` | End-to-end acceptance shot; CreateJS publish checks and their test document. |
| `scripts/tool-audit.cjs`, `docs/ANIMATE_COMPARISON.md` | Tool-by-tool check against the Animate reference, and the comparison it feeds. |

## How the parts fit together

| Layer | Used for |
|---|---|
| Electron + TypeScript | Desktop app. The editor is served from `app://celloop/`, so workers and WebAssembly load as they would from a web server. |
| React | Panels in the dock (Effects, History, Output, Scene). Other panels still use small DOM helpers, and React panels can sit alongside them. |
| CelLoop's own engine | Document model, timelines, symbols, keyframes, tweens and easing, undo/redo, and the Canvas 2D renderer shared by the editor and every export. |
| Paper.js | Vector geometry: Combine Objects, Modify › Shape and SVG import. |
| PixiJS | GPU playback on the stage and in Test Movie. |
| Easing | CelLoop's own code, with GSAP-style named eases. GSAP itself isn't used because its free licence doesn't allow visual animation tools that compete with Webflow. |
| WebCodecs + Mediabunny | Fast, frame-exact MP4, MOV and WebM export. |
| FFmpeg (LGPL WebAssembly build) | ProRes, AVI and palette GIF export. |
| CreateJS | Editable HTML5 Canvas publish. |

Licences for the bundled libraries are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Roadmap

- [x] Auto-update
- [x] SVG, Photoshop and Illustrator import
- [x] Multiple document windows
- [ ] Code-signed installers (needs a code-signing certificate)
