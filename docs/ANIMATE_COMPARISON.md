# CelLoop compared with Adobe Animate

This compares CelLoop with the *Adobe Animate Detailed Reference Manual* (36 chapters), chapter by chapter.
The drawing tools are checked by `npm run tool-audit`, which uses each tool through the real interface and
looks at the resulting shapes and pixels. The timeline, export and publishing features are checked by `npm run acceptance`.

Status: **Same**: works the way the manual describes. **Different**: works, but not exactly like Animate (the difference is noted).
**Missing**: not in CelLoop yet.

## Foundations (chapters 1–3)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Stage, pasteboard, edit bar, document tabs | Same | Each document keeps its own selection, playhead, history and view. |
| Menus: File, Edit, View, Insert, Modify, Text, Commands, Control, Debug, Window, Help | Same | Every command has one ID, shared by the menu, shortcut and context menu; unavailable commands are greyed out. |
| Context menus for frames, layers, library items | Same | |
| Properties panel (Tool, Object, Frame, Doc) | Same | Follows the selection; shows the document when nothing is selected. |
| Library, Color/Swatches, Align, Transform, Info, Frame Picker, Motion Editor, Scene, Actions, Output, History | Same | |
| Dockable, collapsible, floating panels; Reset Workspace | Same | |

## Drawing (chapters 4–10)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Selection (V): click, marquee, drag, pull an edge of raw art | Same | |
| Subselection (A): anchors and handles, holes | Same | Double-click the outline to add a point; Delete removes one. |
| Lasso (L) and Polygon Lasso | Same | Selects whole objects; Animate can also cut part of a raw shape. |
| Magic Wand | Missing | Needs bitmaps broken apart into colour regions. |
| Free Transform (Q): scale, rotate, skew, move pivot | Same | |
| Gradient Transform (F) | Same | Move the centre, rotate and resize; double-click resets. Radial gradients stay circular (no squash). |
| Pen (P): corners, curves, close, Enter to finish | Same | Fixed in 0.7.1: Enter and Escape did nothing before. |
| Pencil with Straighten / Smooth / Ink | Same | Shortcut is Shift+Y, as in current Animate; the manual lists Y. |
| Line (N) with 45° Shift snap | Same | |
| Rectangle / Oval / PolyStar, primitives keep their settings | Same | Shift constrains, Alt draws from the centre, Escape cancels (fixed in 0.7.1). |
| Classic, Fluid and Paint Brush, tablet pressure | Same | |
| Brush modes: Normal, Fills, Behind, Selection, Inside | Same | Done with real geometry, so the result is editable vector art. |
| Eraser modes: Normal, Fills, Lines, Selected Fills, Inside, Faucet | Same | Erase Normal hides art with an erase mark; the other modes cut the shapes themselves. |
| Paint Bucket (K) with gap closing | Same | |
| Ink Bottle (S), Eyedropper (I) | Same | The Eyedropper switches to the Paint Bucket after sampling a fill, as Animate does. |
| Merge Drawing and Object Drawing (J) | Same | |
| Union, Intersect, Punch, Crop, Exclude | Same | Modify › Combine Objects. |
| Convert Lines to Fills, Expand/Inset Fill, Smooth, Straighten, Optimize Curves | Same | Modify › Shape. |
| Solid, linear and radial gradient fills | Same | |
| Bitmap fills | Missing | |
| Stroke width, dashed/dotted styles | Same | |
| Stroke caps (none, round, square), joins (round, bevel, miter), miter limit | Same | Convert Lines to Fills always uses round ends. |
| Variable-width strokes | Same | Brush pressure; there is no Width tool to edit width afterwards. |
| Text (T): font, size, bold, italic, alignment, line height, letter spacing | Same | CreateJS publishing drops letter spacing and says so in its report. |
| Missing-font warning on open | Missing | |

## Timing (chapters 11–16)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Frames, keyframes, blank keyframes (F5, F6, F7) | Same | |
| Remove Frames (Shift+F5), Clear Keyframe (Shift+F6) | Same | |
| Copy, cut, paste and reverse frames; convert to keyframes | Same | |
| Frame labels | Same | |
| Normal, folder, mask, guide, camera and audio layers | Same | |
| Show/hide, lock, outline view, layer parenting | Same | Parenting keeps the child's position on screen. |
| Onion skin with range and tint | Same | Ghost frames are drawn by the editor only and never exported. |
| Edit Multiple Frames | Missing | |
| Motion tweens with editable motion paths, orient to path | Same | |
| Classic tweens and shape tweens | Same | |
| Shape hints | Missing | Shape tweens match the outlines automatically; there are no hint markers to correct them. |
| Easing presets, custom curves, Motion Editor | Same | |
| Changing frame rate while keeping duration | Missing | Changing fps keeps the frame count, so the animation gets longer or shorter. |

## Symbols and assets (chapters 17–18)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Graphic, Movie Clip and Button symbols | Same | Buttons get Up, Over, Down and Hit frames. |
| Convert to Symbol (F8), New Symbol (Ctrl+F8), Edit in Place, Duplicate, Swap | Same | |
| Loop, Play Once, Single Frame, first frame; Frame Picker | Same | |
| Library folders, search, previews, use counts, safe delete | Same | |
| Import to Stage / Library: PNG, JPEG, SVG, audio | Same | SVG keeps blurs, shadows, colour changes and blend modes. |
| Import PSD / AI layers | Missing | |
| Relinking missing media | Missing | Media is stored inside the project file, so nothing can go missing. |
| FLA / XFL | Missing | CelLoop has its own format (.celloop or an uncompressed folder). |

## Characters (chapters 19–21)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Layer parenting and cutout rigs | Same | |
| Asset Warp with bones | Same | |
| Asset Warp joint freezing, hard/soft bones, pin propagation | Missing | |
| Bone tool with IK | Same | |
| Audio on the timeline with waveforms | Same | |
| Sound sync Event and Stream | Same | |
| Sound sync Start and Stop | Missing | |
| Auto lip-sync to a mouth symbol | Same | |

## Production (chapters 22–25)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Camera: pan, zoom, rotate | Same | |
| Layer depth and parallax | Same | |
| 3D Rotation (W) and 3D Translation (G) | Missing | CelLoop uses W for Asset Warp. |
| Layer masks, animated masks, guide layers | Same | |
| Filters: blur, drop shadow, glow, adjust colour | Same | |
| Filters: bevel, gradient glow, gradient bevel | Missing | |
| Colour effects: alpha, brightness, tint | Same | |
| Blend modes (multiply, screen, overlay, lighten, darken, difference, add, subtract, invert and more) | Same | |
| Align, distribute, match size, align to stage | Same | |
| Snap to grid, guides and objects; rulers | Same | |
| Snap to pixels | Missing | |
| Hand, Zoom, Rotate View, Space to pan | Same | Changing the view is never an undo step. |

## Delivery (chapters 26–28)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Frame scripts and button click actions | Same | JavaScript for HTML5; no ActionScript. |
| Authoring commands (like JSFL) | Same | Commands › New Command / Run Command. |
| PNG, PNG sequence, SVG, GIF, MP4, MOV, WebM, ProRes 4444, AVI, sprite sheets | Same | Progress and Cancel for every export. |
| HTML5 Canvas with CreateJS | Same | Lists every feature it had to approximate. |
| SWF / AIR | Missing | Flash is no longer supported by browsers. |

## Shortcuts (chapters 29–30)

All the default shortcuts in the manual match, except:

- **Pencil** is **Shift+Y**, as in current versions of Animate. **Y** opens the Paint Brush.
- **Bone** is **M** and **Asset Warp** is **W**. The manual has no 3D tools to clash with.
- **Redo** is Ctrl+Y, and Ctrl+Shift+Z also works.

Every shortcut can be changed in Edit › Keyboard Shortcuts.

## Bugs found and fixed while comparing (0.7.1)

- Escape didn't cancel a shape or brush stroke you were drawing.
- The Pen tool ignored Enter and Escape, so an open path couldn't be finished from the keyboard.

Both happened because the tool keys were never passed to the tools.

## Still missing

Shape hints, 3D Rotation/Translation, Edit Multiple Frames, Magic Wand, bitmap fills, bevel and gradient filters,
sound sync Start/Stop, Asset Warp joint freezing and pins, snap to pixels, keeping duration when the fps changes,
PSD/AI import, and a missing-font warning. These are candidates for the next versions.
