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
| Magic Wand | Same | Lasso › Magic Wand mode, with a Threshold. Works on bitmaps broken apart with Ctrl+B. |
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
| Bitmap fills | Same | Colour panel › Bitmap fill, or Break Apart a bitmap. The Gradient Transform tool (F) moves, scales and rotates the tile. |
| Stroke width, dashed/dotted styles | Same | |
| Stroke caps (none, round, square), joins (round, bevel, miter), miter limit | Same | Convert Lines to Fills always uses round ends. |
| Variable-width strokes | Same | Brush pressure; there is no Width tool to edit width afterwards. |
| Text (T): font, size, bold, italic, alignment, line height, letter spacing | Same | CreateJS publishing drops letter spacing and says so in its report. |
| Missing-font warning on open | Same | Lists the fonts and draws their text with a fallback font. |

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
| Edit Multiple Frames | Same | Timeline button. Moving or nudging the selection moves it in every keyframe inside the onion-skin range. |
| Motion tweens with editable motion paths, orient to path | Same | |
| Classic tweens and shape tweens | Same | |
| Shape hints | Same | Modify › Shape › Add Shape Hint (Ctrl+Shift+H), up to 26 lettered hints. Hints that cross over are ignored, as in Animate. |
| Easing presets, custom curves, Motion Editor | Same | |
| Changing frame rate while keeping duration | Same | Document Settings › Scale spans. |

## Symbols and assets (chapters 17–18)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Graphic, Movie Clip and Button symbols | Same | Buttons get Up, Over, Down and Hit frames. |
| Convert to Symbol (F8), New Symbol (Ctrl+F8), Edit in Place, Duplicate, Swap | Same | |
| Loop, Play Once, Single Frame, first frame; Frame Picker | Same | |
| Library folders, search, previews, use counts, safe delete | Same | |
| Import to Stage / Library: PNG, JPEG, SVG, audio | Same | SVG keeps blurs, shadows, colour changes and blend modes. |
| Import PSD / AI layers | Different | PSD (8-bit RGB or greyscale) comes in as a graphic symbol with one layer per Photoshop layer. Groups become folders and type layers editable text. Drop shadow, outer glow, bevel, colour overlay and stroke become filters and a tint on a movie clip per layer, with its blend mode; adjustment layers and other layer styles (inner shadow and glow, gradient and pattern overlay, satin) are flattened or reported. AI (and PDF) files come in as editable shapes from the PDF copy Illustrator saves inside them: fills, strokes, CMYK and spot colours, gradients, clipping, opacity and hidden layers. Text comes in as text fields, AI layers become timeline layers (hidden ones stay hidden), and opacity masks become soft mask layers. Files saved without “Create PDF Compatible File” can't be read. |
| Relinking missing media | Missing | Media is stored inside the project file, so nothing can go missing. |
| FLA / XFL | Same | File › Open Animate File (FLA) and Open Animate Folder (XFL) open documents saved by Flash CS5 or later and Animate: shapes, symbols, bitmaps, sounds, text (including TLF), layers (folders, masks, guides, classic motion guides), labels, classic and shape tweens, and CC motion tweens (eases and curved paths play as in Animate; spring eases are approximated). Components are skipped, and only simple ActionScript (stop, play, goto, trace) runs. File › Export › Save as Animate FLA writes a document Animate opens: classic and shape tweens stay tweens; eases Animate has no classic form for, motion paths, layer transforms and parenting are written frame by frame. |

## Characters (chapters 19–21)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Layer parenting and cutout rigs | Same | |
| Asset Warp with bones | Same | |
| Asset Warp joint freezing, hard/soft bones, pin propagation | Same | With a pin selected, a click adds a joint joined to it by a bone. Dragging a joint turns the chain about the nearest frozen joint (inverse kinematics). Shift+click switches a bone between soft (bends the artwork) and hard (carries it rigidly); Alt+click freezes a joint. Pin propagation and mesh density are in Properties. Classic tweens between two poses turn the bones. |
| Bone tool with IK | Same | |
| Audio on the timeline with waveforms | Same | |
| Sound sync Event and Stream | Same | |
| Sound sync Start and Stop | Same | |
| Auto lip-sync to a mouth symbol | Same | |

## Production (chapters 22–25)

| Animate feature | CelLoop | Notes |
|---|---|---|
| Camera: pan, zoom, rotate | Same | |
| Layer depth and parallax | Same | |
| 3D Rotation (W) and 3D Translation (G) | Different | 3D Rotation is Shift+W, because W is Asset Warp. Works on movie clips with perspective angle and vanishing point. HTML5 Canvas publishing draws 3D clips in true perspective. |
| Layer masks, animated masks, guide layers, classic motion guides | Same | CelLoop also has soft masks: a mask whose brightness sets the opacity (Layer Properties), which Animate only offers through code. |
| Filters: blur, drop shadow, glow, adjust colour | Same | |
| Filters: bevel, gradient glow, gradient bevel | Same | Inner, outer and full, with knockout. Gradient stops are editable. Tweens between keyframes. |
| Colour effects: alpha, brightness, tint, advanced | Same | |
| Blend modes (multiply, screen, overlay, lighten, darken, difference, add, subtract, invert and more) | Same | |
| Align, distribute, match size, align to stage | Same | |
| Snap to grid, guides and objects; rulers | Same | |
| Snap to pixels | Same | View › Snap to Pixels. |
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
- **Bone** is **M** and **Asset Warp** is **W**, so **3D Rotation** is **Shift+W**. **3D Translation** is **G**.
- **Redo** is Ctrl+Y, and Ctrl+Shift+Z also works.

Every shortcut can be changed in Edit › Keyboard Shortcuts.

## Bugs found and fixed while comparing (0.7.1)

- Escape didn't cancel a shape or brush stroke you were drawing.
- The Pen tool ignored Enter and Escape, so an open path couldn't be finished from the keyboard.

Both happened because the tool keys were never passed to the tools.

## Still missing

SWF and AIR publishing: Flash is no longer supported by browsers. CelLoop opens FLA/XFL files and can save a copy as an FLA.
Relinking media isn't needed, because media is stored inside the project file.
