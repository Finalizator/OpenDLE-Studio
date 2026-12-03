# OpenDLE: Studio
Ver 0.5 goal = Doom 2 fully playable and completable inside of OpenDLE: Studio

**Build worlds. Script visually. Make them playable in your browser.**

OpenDLE: Studio is a **friendly, easy-to-tweak, source-available game engine and visual level
editor** written in plain JavaScript. It is built for any kind of game and tailored to
boomer-shooters: import WAD and PK3 levels as well as Quake, Half-Life and Quake 3 layouts,
edit sectors, brushes and objects in 2D and 3D, assign PBR materials, generate and sculpt
terrain, script gameplay with Construct-inspired event sheets and GDevelop-style
conditions/actions — then play in the browser or export a standalone app.

Doom and GZDoom content is a first-class input rather than the whole point: the engine reads
its maps, artwork and gameplay definitions, and everything it brings is editable in the same
visual tools as a hand-built level.

![The editor workspace: an imported Doom level in 3D with its monsters, the selected object's move gizmo and properties, the project tree and the asset browser](./Docs/editor_overall.png)

*One window for the whole game: edit in 3D or 2D with move gizmos and live properties on the left,
the campaign's levels and objects on the right, and every texture, flat, sprite and material in the
asset browser underneath.*

## See it in action

Every picture below is this editor, on an imported campaign, with nothing mocked up.

| Build gameplay as events | Design the HUD and menus |
| --- | --- |
| ![A visual event sheet: initial stats, movement keys mapped to conditions and actions](./Docs/event_sheets.png) | ![The WYSIWYG HUD designer with the Doom status bar and a pause menu open in the preview](./Docs/hud_designer.png) |
| *No-code event sheets: conditions on the left, actions on the right, nested groups, comments, AND/OR and reusable scriptlets.* | *WYSIWYG HUD and menus: anchored layouts, nine-patch panels, bitmap fonts, clickable elements and a live preview.* |

| Lay out paths and motion in 3D | Time sequences on the timeline |
| --- | --- |
| ![Multi-point path editing in the 3D view, with the asset browser underneath](./Docs/multipurpose_path_system.png) | ![A timesheet with tracks and cues, driving object motion and level timing](./Docs/timeline_editor.png) |
| *Multi-point paths carry a height and a speed per point so objects can follow them, and the path also generates geometry along itself — slopes and ramps today (single, double-sided ridge or a custom cross-section), with roads and other procedural objects next.* | *Timesheets hold tracks and cues that move objects, play sounds and time the level as it runs.* |

| Generate and sculpt terrain | Stack full-screen shader effects |
| --- | --- |
| ![The Terrain tab: recipes and noise layers on the left, the generated world on the right](./Docs/terrain_editor.png) | ![The Shader tab: the effect stack, technique picker and per-technique sliders](./Docs/shader_editor.png) |
| *Procedural recipes, noise layers, sculpting and surface painting, exported into the project as a real level surface.* | *An effect stack of full-screen passes — bloom, SSAO, fog, pixelation and more — each with its own sliders and event control.* |

![Playing the level inside the editor, in the browser, driven by the project's own events](./Docs/ingame_testing.png)

*Play inside the editor or fullscreen in the browser: the level runs on the project's own events and
assets, so there is no separate build between editing and testing.*

## Create without starting from code

For keyboard and mouse controls by editor context, see the
[shortcut reference](./Docs/shortcuts.md).

- **Visual world editing:** build and edit sectors, rooms, materials, lighting
  and objects in 2D and 3D. In the 3D Cut tool, choose **Draw wall shape**,
  click an outline on a Doom wall and press Enter or click the first corner to
  select it. Delete the selected shape to open the wall, or enter a depth and
  choose **Extrude selected wall shape** to create a perpendicular passage.
  Extrusion ends at the requested depth as a capped tunnel, or connects to a
  parallel room wall there; obstructed or overlapping paths are rejected.
  Arbitrary-shaped tunnels cannot connect across multiple far-wall segments.
  Selecting a wall outlines its remaining surface around openings; a portal's
  upper or lower band is highlighted where clicked.
  Alt bypasses grid snapping. Ctrl/Cmd-click or Shift-click brushes and faces to
  toggle them in a selection; Ctrl/Cmd-drag draws a 2D or 3D selection box, and
  Shift-drag or Ctrl/Cmd+Shift-drag adds to the selection. The box previews
  its selection while dragging; Escape restores the previous selection. The 2D
  box intersects projected brush faces; the 3D box uses projected bounds. Face,
  edge and corner boxes affect only the selected brushes. In Edge mode (4) and
  Corner mode (3), Ctrl/Cmd-click, Shift-click or a marquee selects components
  for group movement in 2D, 3D or the inspector. Clicking a brush face picks
  its nearest edge or corner. Switching between faces, edges and corners
  preserves corresponding selections where possible.
  Ctrl/Cmd+A toggles all brushes or all faces, edges or corners of the selected brushes;
  Ctrl/Cmd+I inverts that selection. Drag or push selected faces together
  along their respective normals. Escape cancels a 2D drag before it is
  committed. In Face mode, Shift+E extrudes selected faces outward by a
  specified distance as new convex brushes; their caps remain selected. The
  extrusion controls amend distance, direction and even extend live as one
  undo step. Directions must point outward from every selected face. Undo
  restores the geometry and selection together. Brushes start as convex solids.
  Deleting faces, edges or corners converts them to editable surface meshes:
  deleting an edge removes its adjacent faces, and deleting a corner removes
  it from each face. Open boundaries remain open in rendering and collision.
  Selected edges and corners have 3D axis arrows for constrained movement;
  Alt bypasses grid snapping. Edge mode draws the edited brushes' edges through
  other geometry so occluded edges can be picked. Numeric coordinates in the
  inspector allow precise positioning. **Hollow** replaces a convex brush with
  separate convex wall brushes, selected together so they can be moved as a
  group; individual walls can then be edited separately.
  Face mode offers **Inset selected faces** (Shift+I); Edge mode offers
  **Loop cut** (Shift+R). The inset and loop offset controls update live in
  one undo step. Loop cuts follow triangle and quad strips; inset requires
  planar convex faces. To cut a planar face, select it and choose **Mesh knife**:
  in 3D, click free points or snap to its corners and edges, then press Enter.
  Open paths can end inside the face, triangulating it around the cut. Clicking
  the first point closes an interior loop, whose new face can be deleted to make a window. Paths can
  cross adjacent faces when a point is placed on each shared edge or corner.
  Shift snaps edge points to quarters or the face center; Ctrl/Cmd snaps free
  points to the assigned texture's pixel grid. Escape cancels, Backspace removes
  the last point, and switching tools applies a valid path. Each cut is one undo
  step. Paths must visit each planar face at most once. Alternatively,
  split a face between two selected non-adjacent corners or edge midpoints.
  Select at least three planar corners and use **Create face** (Shift+F) to
  close a boundary; three corners of an existing quad split it instead.
  **Invert selected faces** reverses their normals while preserving texture
  placement.
  Surface meshes can be concave and edited in 2D and 3D, but solid clipping,
  hollowing, CSG and water volumes still require convex brushes.
  Before conversion, partial edge and corner edits are limited to 40 corners
  per brush and are refused if they would merge corners, put one inside the
  solid, remove a selected edge, or exceed 64 faces.
  The brush inspector and context menu offer **Knife: split with a line**:
  click two points in a 2D view, then press Enter to split the solid into two
  brushes, or Escape to cancel. Points follow the grid (Alt bypasses snapping).
  This solid-plane knife is separate from the selected-component mesh knife.
  Ctrl/Cmd-click or Shift-click sector surfaces to select several; their floor
  or ceiling heights move together in 3D and in the inspector, retaining their
  relative heights. Other sector properties edit only the primary sector.
- **Editable gameplay:** attach visual events to objects, use local variables,
  expressions and named signals, and customize imported gameplay. Game-wide and object-local
  scripts are separate authoring scopes; see
  [visual scripting](Docs/visual-scripting.md).
- **Reusable scene nodes:** manipulate models, sprite planes, meshes, sound and
  video surfaces; save groups as portable `.node` files. Build mouse-operated
  terminals directly on 3D surfaces and connect them to configurable sector doors.
  Start with the [node editor and terminal guide](Docs/node-editor.md).
- **Choose the movement:** Doom's thrust-and-friction, or Half-Life / Source
  movement with its air-strafing and surf. The scriptlet installs the rule, and can
  build a new empty map with two surf ramps to try it on; every constant is editable.
- **Bring your worlds along:** import WAD, PK3 and standalone IPK3 resources,
  classic Doom and UDMF game levels, textures, sprites, weapons, sounds,
  MIDI/MUS level music and supported game menus.
  Keep supported original episode menus and editable level-finish screens;
  switch levels in the editor or during play.
- **Design the interface:** edit HUDs and menus with responsive layouts,
  animations and gameplay bindings, including native browser save/load slots.
- **Save what you want, when you want:** rules can write the project variables or
  the whole game to a `.json` save file and load it back — a custom checkpoint
  system with no menu in the way — and **Save files** in the play toolbar
  downloads or imports those documents, so a save outlives the browser.
- **Play with a controller:** PS5, PS4, Xbox and Switch Pro pads work with no setup —
  sticks, triggers, d-pad and menus — and a rule can rumble them.
- **Browser-native rendering:** WebGPU preferred, WebGL2 fallback, Rapier
  physics, portable GLSL effects and a [shader engine](Docs/shader-engine.md)
  ported from *3D Game Shaders For Beginners* with events to drive it at play time.
- **Make water:** a brush type that is a [water body](Docs/water.md) — swim, float and
  submerge, with buoyancy, currents and speed per pool — plus a water shader that ships
  with the engine. Any brush can run a GLSL effect, water or not.
- **Design the sky:** a [skybox designer](Docs/skybox.md) with an angular coverage
  window in degrees, layered pictures with blends, drift and animation, saved
  presets a rule can switch to, and panoramas in PNG, JPEG, TGA, DDS, HDR, EXR or
  TIFF — including `.dds` cubemaps.
- **AI-ready tools:** MCP integration and optional DeepSeek-assisted edits,
  with drafts reviewed before applying.
- **Extend your workflow:** install project addons or add drop-in scriptlet
  generators, and edit any texture, flat, sprite or sky in
  [PixiEditor](Docs/pixieditor.md). See [extensions](Docs/extensions.md) and
  [scriptlets](Docs/scriptlets.md).

## Try it locally

Requires **Node.js 22.12+** and **npm**. The Electron desktop runtime is installed
as a project dependency (its binary downloads on first desktop launch).

```sh
git clone https://github.com/Finalizator/OpenDLE-Studio.git
cd OpenDLE-Studio
npm ci
npm start
```

Studio opens in its **own window**, without browser tabs or an address bar.
It uses a dedicated **Electron desktop shell**, with a separate persistent app profile
instead of your personal browser session. No Chrome/Brave installation is needed.
On Linux/macOS, `./launch.sh` also
handles dependency setup and opens the same Studio window.

On Windows, double-click [launch.bat](./launch.bat) in the downloaded/cloned
engine folder. It installs Node.js LTS through Windows Package Manager (`winget`)
if Node.js 22.12+ or npm is missing, runs `npm ci` if project dependencies are
missing, and opens Studio. Node installation may request administrator approval.
If `winget` is unavailable, install Node.js LTS with npm from
[nodejs.org](https://nodejs.org/) first. Keep the launcher terminal open;
Ctrl+C stops its server. Stop an existing server before launching again on Windows.
Command-line options also work: `launch.bat --browser` or `launch.bat --no-browser`.

Use `npm start -- --browser` for a normal browser tab, or
`npm start -- --no-browser` for the local service only. `npm run serve` starts
only the server without automatically restarting an existing instance.
The editor remains available at **http://127.0.0.1:3000/**.
Project edits autosave to the local project folder after a short idle period,
including large campaigns. Closing the Studio window waits for pending saves;
save failures keep it open with an error. **Save** is still available at any time.
Save any unsaved browser drafts before switching to the Studio window; its
profile does not inherit your browser's local storage or license acceptance.
The launcher prints errors rather than silently falling back to a browser tab
if the desktop runtime cannot start.
Use **Play level** to test the current map or **Play game** to open its menus.
DeepSeek is optional; configure it using [.env.example](./.env.example).

### Running the tests

```sh
npm test                            # the whole suite, four test files at a time
TEST_CONCURRENCY=2 npm test         # on a machine with 16 GB of memory or less
node --test test/runtime.test.js    # one file while working on it
```

The suite imports whole WADs, and one full-game import is a third of a gigabyte of
decoded artwork, so a single test worker can peak near 3 GB. Node runs one test file
per core by default: on a 32-core machine that meant thirty imports at once, which
put the machine out of memory and took the editor down with it. `npm test` therefore
limits itself to four workers (about 70 s for the suite, 108 s at two). Lower
`TEST_CONCURRENCY` if memory is tight.

## Documentation

**The whole documentation as one site:** run `npm run docs` (the studio also builds it on first
start) and open **Menu → Engine docs**, or `/docs/` on the studio's own address. It holds these
guides with a readable layout, plus an auto-generated **module reference** — every module in
`shared/`, `server/` and `public/` with each export's doc comment — and the **event catalogue**,
every condition and action with its fields, read from the engine itself.

- [Node editor, terminals and doors](Docs/node-editor.md): viewport controls,
  reusable node import/export, local variables, signals and a step-by-step code lock.
- [Visual scripting reference](Docs/visual-scripting.md): event scopes, phases,
  conditions/actions and command parameters.
- [Extensions (addons)](Docs/extensions.md): installation, a complete example,
  manifest and JavaScript API, local development and packaging.
- [Adding and writing scriptlets](Docs/scriptlets.md): folder discovery,
  generator lifecycle, authoring helpers, testing and troubleshooting.
- [Editing textures in PixiEditor](Docs/pixieditor.md): opening artwork from the
  asset browser and inspectors, finding the editor, and the export/reload round trip.
- [Shader engine](Docs/shader-engine.md): the pass stack, every technique and its
  parameters, presets, and the events that control it while the game runs.
- [GZDoom compatibility](Docs/gzdoom-parity.md): implementation status and gaps.
- [Development Guide](DEVELOPMENT.md): setup, persistence, architecture, MCP and
  contributor workflows.

The ready-made [Access terminal node](public/examples/access-terminal.node) uses
PIN **1234**, per-instance `digits` and a `submitted` signal. Its door connection
is authored in the destination layout; see the
[setup walkthrough](Docs/node-editor.md#connect-the-terminal-to-one-specific-door).

## Where we're heading

Our goal is full, one-way GZDoom game import into native, editable OpenDLE
projects—with room to build beyond the original engine.

Playtest failures are written to `logs/playtest/` as they happen, one file per
session, and can be read from the Logs tab or by the assistant over MCP.

To play the real Doom 2 in GZDoom for comparison, `npm run gzdoom:fetch` installs a
pinned GZDoom and `./GZDoom.sh` runs it as a normal game, with your own config and
with any arguments passed through. It prints the controls on start, and fills in
the keys GZDoom leaves unbound (its default layout has no arrow keys at all) the
first time it runs.

**This is an early engine, not complete GZDoom compatibility.** Imported enemies
and pickups run their own DECORATE/ZScript state machines, while imported weapons
are translated into editable rules in the Weapons event sheet — the ammo they
spend, the shot they fire and the cadence their frame durations add up to — with
their states still played for the shot sound and the flash. Map line
specials execute natively, and each map's compiled ACS module (`BEHAVIOR`) runs
at Doom's 35 Hz inside the engine, together with the game's `LOADACS` script
libraries. Actor translations, morphs and ANIMDEFS camera textures
(`SetCameraToTexture`) are performed rather than reported. Action functions the
runtime cannot execute are skipped at the frame
that calls them and reported instead of failing silently: in the import notes, as
a note in the Actors tab, in playtest logs and through the `actor_unsupported` MCP
tool. Arbitrary ZScript code, portals, slopes and 3D floors remain
unsupported. Custom
SBARINFO HUDs and MENUDEF menus have editable, partial translation—not yet full
GZDoom interface compatibility. No commercial game data is included; supply
content you have permission to use.

## Source available. Contributions welcome.

You can inspect the source, make private modifications and propose contributions.
Independent redistributed engine forks are restricted. Contributions require
explicit permission for use and relicensing before they are merged.


For setup details, architecture, compatibility notes and contributor workflows,
see the [Development Guide](./DEVELOPMENT.md).
