# CelLoop

A free 2D animation studio for the desktop. Draw on a stage, build up frames on a timeline, tween between keyframes and export video. It runs on Windows (with macOS and Linux builds too), and also in a browser.

![Layout: menu bar, tool strip, stage, properties panel, timeline](docs/screenshot.png)

## Features (v0.1)

**Drawing**
- Tools: Selection, Free Transform, Brush, Eraser, Rectangle, Oval, Line, Paint Bucket, Eyedropper, Hand and Zoom.
- Stroke and fill colours, plus stroke size.
- The stage sits on a pasteboard, so you can draw off-stage. Zoom with Ctrl + mouse wheel and pan with Space-drag.

**Timeline**
- Layers: add, delete, reorder, rename, show/hide and lock.
- Frames, keyframes and blank keyframes, with F5 / F6 / F7 shortcuts like other animation tools.
- Classic tweens (linear, ease in, ease out, ease in-out) between keyframes. A tween animates two things:
  - the whole keyframe's position, rotation, scale and opacity;
  - every shape that also appears in the next keyframe. Copy a keyframe with F6, move or recolour shapes on the copy, and they animate.
- Onion skinning: earlier frames show in red, later frames in green.
- Playback with looping, and the timeline shows the frame rate and current frame.

**Files**
- Projects save as `.celloop` files. The browser version also autosaves.
- Export to WebM video, a PNG of the current frame, or a PNG sprite sheet.
- Undo and redo.

Press **?** in the app to see every keyboard shortcut.

## Getting started

```bash
npm install
npm run desktop     # build and launch the desktop app
npm run dev         # or run it in a browser at http://localhost:5173
npm test            # unit tests
```

## Building installers

```bash
npm run dist:win    # Windows installer + portable .exe (run on Windows)
npm run dist:mac    # macOS .dmg (run on macOS)
npm run dist:linux  # Linux AppImage
```

The simplest way to get a Windows installer is GitHub Actions. Open **Actions → Desktop builds → Run workflow** and download the `CelLoop-Windows` artifact when it finishes. Pushing a tag such as `v0.1.0` also publishes a GitHub Release with the installers attached.

The builds are not code-signed yet, so Windows SmartScreen will warn the first time you run one.

## Project layout

| Path | What it does |
|---|---|
| `src/model.ts` | Document model: layers, keyframes, tweens and timeline edits. Pure logic, unit-tested. |
| `src/geometry.ts` | Matrices, bounds and shape transforms. |
| `src/render.ts` | Canvas rendering, onion skin and hit testing. |
| `src/stage.ts` | Stage view (zoom/pan) and the drawing tools. |
| `src/timeline.ts` | Timeline panel and frame/keyframe actions. |
| `src/props.ts` | Properties panel (Tool / Object / Frame / Doc tabs). |
| `src/menubar.ts`, `src/main.ts` | Menu bar, tool strip, shortcuts and app wiring. |
| `src/app.ts`, `src/history.ts` | Editor state, playback and undo/redo. |
| `src/export.ts`, `src/storage.ts` | Export and save/open (native dialogs on desktop). |
| `electron/` | Desktop shell: window, native file dialogs and the safe preload bridge. |

## Roadmap

- [ ] GIF and MP4 export
- [ ] Text tool, pen tool and lasso selection
- [ ] Symbols (reusable graphics and movie clips with their own timelines)
- [ ] Shape tweens between different shapes, plus custom easing curves
- [ ] Dragging keyframes and selecting frame ranges on the timeline
- [ ] Copy/paste of frames and shapes, plus multi-select
- [ ] Audio layers with scrubbing
- [ ] Bone tool and inverse kinematics (IK)
- [ ] Camera layer
- [ ] Library panel for imported images and SVGs
- [ ] Opening `.celloop` files by double-clicking them
- [ ] Code-signed installers and auto-update
